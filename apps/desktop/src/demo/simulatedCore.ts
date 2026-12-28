/**
 * SimulatedCore: a CoreClient over synthetic data for the interactive
 * prototype. It simulates one group server and one device per persona in
 * memory. Policy decisions (authorization, AI visibility, sync scope, rights,
 * conflicts, revocation) are delegated to the real policy modules in
 * src/core, so the prototype demonstrates the intended behaviour. Storage,
 * network, AI, Zotero, Microsoft and discovery providers are simulated.
 */
import type { MarkPatch, NewMark } from '@researchbase/domain/client';
import { markStamp, newMark, patchedMark } from '@researchbase/domain/library/marks';
import type { DetectedMetadata } from '@researchbase/domain/pdfmeta';
import { MATCH_END, MATCH_START } from '@researchbase/domain/client';
import { folderAndBelow, folderMoveProblem, folderName, planFolderDelete } from '@researchbase/domain/library/folders';
import { checkSavedSearch, type PaperFilter, type SavedSearch } from '@researchbase/domain/library/savedSearch';
import { mergeWorks, type MergeChoices } from '@researchbase/domain/library/mergeWorks';
import type { PublicationStatus } from '@researchbase/domain/types';
import type { AiRequest, AppSettings, BackupListing, CoreClient, DetailsReadAgain, SurveyView, TriageView, CoreSnapshot, ErasurePreview, ImportPreviewItem, ShareFileRequest, WorkView, ZoteroLibraryNode, ZoteroOptions, WorkPatch, NewComparison, NewLink, NewNugget, Pass1Patch, Pass3Patch, WikiPageChange, WikiPageInput, TableInput } from '@researchbase/domain/client';
import { survey, type SurveyPaper } from '@researchbase/domain/discovery/survey';
import { Interests, person, triage } from '@researchbase/domain/library/triage';
import { emptyFields, linkedAfter, noveltyAfter, type IdeaLinks } from '@researchbase/domain/ideas/idea';
import { changeCell, changeTable, tableProblem, withoutNugget, type CellChange, type TableChange } from '@researchbase/domain/ideas/table';
import { pieceText, type PaperDocument } from '@researchbase/domain/document';
import type { PaperLinks, Similar } from '@researchbase/domain/graph/links';
import { authorize, canSeeCollection, canSeeProject, projectWork, visibleMemberships, type Action, type Target } from '@researchbase/domain/policy/access';
import { decideFileSharing } from '@researchbase/domain/sharing/rights';
import { applySignal, INITIAL_ACCESS, quarantineOutbox, unsignedRevocationForSimulation } from '@researchbase/domain/sync/revocation';
import { effectiveSync, describeScope } from '@researchbase/domain/sync/scope';
import { renameLinks } from '@researchbase/domain/wiki/links';
import { applyOp } from '@researchbase/domain/sync/ops';
import { proposeKey } from '@researchbase/domain/biblio/bibtex';
import type {
  AiFragment, Annotation, Collection, ComparisonTable, ContentClass, ExternalWork, FileGrant, Id, Idea, IdeaField, IdeaStatus, Membership, Nugget, NuggetLink, OpenProblem,
  PieceState, Project, ReaderState, ReadingMode, ReadingSession, Role, SyncRule, SyncSettings, WikiPage, Work, WorkVersion,
} from '@researchbase/domain/types';
import { AI_SEED, DOCUMENTS, EXTERNAL, ZOTERO_FIXTURE, type ZoteroCollectionNode } from './fixtures/papers';
import { PERSONAS } from './fixtures/world';
import { applyGroupOp, policyWorld } from './groupOps';
import { buildInitialState, emptyReader } from './seed';
import { generate } from './simAi';
import { STATE_VERSION, type DemoState, type DeviceState, type GroupData, type GroupOp, type GroupOpKind } from './state';
import { paperPage, projectPage, type GeneratedPage, type PageOf } from '@researchbase/domain/wiki/generated';
import { pagesOnPapers } from '@researchbase/domain/wiki/links';

const STORAGE_KEY = 'researchbase.prototype.state';

type Listener = () => void;

function clone<T>(x: T): T {
  return structuredClone(x);
}

/** Lines of `text` that do not occur in `base`: the separable part a member wrote. */
function addedLines(base: string, text: string): string {
  const baseLines = new Set(base.split('\n').map((l) => l.trim()).filter(Boolean));
  return text.split('\n').filter((l) => l.trim() && !baseLines.has(l.trim())).join('\n');
}

export class SimulatedCore implements CoreClient {
  /** Operations the server accepted in the last push (for honest messages). */
  private lastAccepted = 0;

  private s: DemoState;
  private listeners = new Set<Listener>();
  private snap: CoreSnapshot | null = null;
  private notices: CoreSnapshot['notices'] = [];
  private persist: boolean;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: { persist?: boolean; state?: DemoState } = {}) {
    this.persist = opts.persist ?? false;
    this.s = opts.state ?? (this.persist ? this.load() : null) ?? buildInitialState();
  }

  // ------------------------------------------------------------ plumbing

  private load(): DemoState | null {
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as DemoState;
      return parsed.version === STATE_VERSION ? parsed : null;
    } catch {
      return null;
    }
  }

  private save(): void {
    if (!this.persist) return;
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(this.s));
    } catch {
      /* storage full or unavailable: the demo keeps working in memory */
    }
  }

  /** Advance simulated transfers. Started by the demo boot, not by tests. */
  startClock(intervalMs = 350): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), intervalMs);
  }

  stopClock(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): CoreSnapshot {
    if (!this.snap) this.snap = this.buildSnapshot();
    return this.snap;
  }

  private changed(): void {
    this.s.rev++;
    this.snap = null;
    this.save();
    for (const l of this.listeners) l();
  }

  private notify(kind: CoreSnapshot['notices'][number]['kind'], text: string, undo?: { trashed: Id[] }): void {
    this.notices = [...this.notices.slice(-4), { id: this.id('n'), kind, text, ...(undo ? { undo } : {}) }];
  }

  dismissNotice(id: Id): void {
    this.notices = this.notices.filter((n) => n.id !== id);
    this.changed();
  }

  private id(prefix: string): Id {
    this.s.seq++;
    return `${prefix}-${this.s.seq.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  }

  private now(): string {
    return new Date().toISOString();
  }

  private get dev(): DeviceState {
    return this.s.devices[this.s.active]!;
  }

  private get principal() {
    return { memberId: this.dev.memberId, deviceId: this.dev.deviceId };
  }

  /** Group data as this device sees it: its last pulled copy, unless locked. */
  private get group(): GroupData | null {
    const d = this.dev;
    if (d.sync.locked.workspaceIds.length > 0) return null;
    return d.cache;
  }

  private isPersonal(workspaceId: Id): boolean {
    return workspaceId === this.dev.personal.workspace.id;
  }

  // ------------------------------------------------------------ snapshot

  private buildSnapshot(): CoreSnapshot {
    const d = this.dev;
    const g = this.group;
    const server = this.s.server;
    const meMember = (g ?? server).members.find((m) => m.id === d.memberId) ?? server.members.find((m) => m.id === d.memberId)!;
    const device = meMember.devices.find((x) => x.id === d.deviceId) ?? { id: d.deviceId, label: 'This device', state: 'active' as const, lastSeen: this.now() };
    const pw = g ? policyWorld(g) : null;
    const member = pw?.members.find((m) => m.id === d.memberId && m.status === 'active');
    const lockedProjects = new Set(d.sync.locked.projectIds);

    const groupProjects = g && member ? g.projects.filter((p) => canSeeProject(pw!, member, p) && !lockedProjects.has(p.id)) : [];
    const groupProjectIds = new Set(groupProjects.map((p) => p.id));
    const groupCollections = g && member ? g.collections.filter((c) => groupProjectIds.has(c.projectId) && canSeeCollection(pw!, member, c)) : [];
    const projects = [...d.personal.projects, ...groupProjects];
    const collections = [...d.personal.collections, ...groupCollections];
    const trash = new Set(d.trash);

    const labelFor = (rule: SyncRule) => {
      const sc = rule.scope;
      const names = {
        project: sc.kind === 'project' ? projects.find((p) => p.id === sc.projectId)?.name : undefined,
        collection: sc.kind === 'collection' ? collections.find((c) => c.id === sc.collectionId)?.name : undefined,
        paper: sc.kind === 'paper' ? (g?.works.find((w) => w.id === sc.workId)?.title ?? '').slice(0, 40) : undefined,
        workspace: g?.workspace.name,
      };
      return `${describeScope(sc, names)}: ${rule.residency === 'excluded' ? 'excluded' : rule.residency}`;
    };

    const works: WorkView[] = [];
    const memberships: Membership[] = [...d.personal.memberships.filter((m) => !trash.has(m.workId))];
    for (const w of d.personal.works) {
      if (trash.has(w.id)) continue;
      works.push({
        work: this.withTags(w),
        projectIds: d.personal.memberships.filter((m) => m.workId === w.id).map((m) => m.projectId),
        collectionIds: d.personal.memberships.filter((m) => m.workId === w.id && m.collectionId).map((m) => m.collectionId!),
        versions: d.personal.versions.filter((v) => v.workId === w.id).map((version) => ({ version, fileAvailable: true, grant: null, downloaded: true })),
        sync: { residency: 'offline', because: 'Personal workspace: stored on this computer only', ruleId: null, cappedByPolicy: false },
        reader: d.readers.find((r) => r.workId === w.id) ?? null,
        locked: false,
      });
    }
    if (g && member && pw) {
      for (const w of g.works) {
        const paths = visibleMemberships(pw, member, w.id).filter((m) => !lockedProjects.has(m.projectId));
        if (paths.length === 0) continue;
        const proj = projectWork(pw, this.principal, w.id)!;
        const sync = effectiveSync({ projects: g.projects, collections: g.collections, memberships: g.memberships }, d.sync.settings.rules, w.id, paths, labelFor);
        memberships.push(...paths);
        works.push({
          work: this.withTags(w),
          projectIds: [...new Set(paths.map((p) => p.projectId))],
          collectionIds: paths.filter((p) => p.collectionId).map((p) => p.collectionId!),
          versions: proj.versions.map((v) => {
            // The holder of an unshared file sees and opens their own copy (R2-03).
            const held = (d.sync.localOnly ?? []).includes(v.version.id) && !v.fileAvailable;
            const raw = held ? g.versions.find((x) => x.id === v.version.id) : undefined;
            return raw ? { ...v, version: raw, fileAvailable: true, downloaded: true, localOnly: true } : { ...v, downloaded: d.sync.downloaded.includes(v.version.id) };
          }),
          sync,
          reader: d.readers.find((r) => r.workId === w.id) ?? null,
          locked: false,
        });
      }
    }
    const visibleWorkIds = new Set(works.map((w) => w.work.id));

    const sharedAnnotations = g && pw ? g.annotations.filter((a) => visibleWorkIds.has(a.workId) && authorize(pw, this.principal, 'read', { kind: 'annotation', id: a.id }).allow) : [];
    const annotations = [...d.privateAnnotations.filter((a) => visibleWorkIds.has(a.workId)), ...sharedAnnotations.filter((a) => a.authorId !== d.memberId || !d.privateAnnotations.some((p) => p.id === a.id))];

    const pendingWiki = new Map<Id, GroupOp>();
    for (const op of d.sync.outbox) if (op.kind.startsWith('wiki-')) pendingWiki.set(op.recordId, op);
    const groupWiki: WikiPage[] = g
      ? g.wiki
          .filter((p) => p.audience.kind === 'project' && groupProjectIds.has(p.audience.projectId))
          .map((p) => {
            const rec = g.wikiRecords.records[p.id];
            const pending = pendingWiki.get(p.id);
            return { ...p, body: rec?.body ?? '', serverVersion: rec?.version ?? 0, history: (rec?.history ?? []).filter((h) => !h.deleted).map((h) => ({ at: p.updatedAt, authorId: h.by, body: h.body })), _deleted: rec?.deleted ?? false, _pending: !!pending } as WikiPage & { _deleted: boolean; _pending: boolean };
          })
          .filter((p) => !(p as WikiPage & { _deleted: boolean })._deleted)
      : [];

    const visibleProject = (pid: Id | null) => pid === null || groupProjectIds.has(pid) || d.personal.projects.some((p) => p.id === pid);
    const isAdmin = member?.role === 'owner' || member?.role === 'admin';
    const deleted = g
      ? g.wiki
          .filter((p) => g.wikiRecords.records[p.id]?.deleted && p.audience.kind === 'project' && groupProjectIds.has(p.audience.projectId))
          .map((p) => ({ id: p.id, title: p.title, deletedBy: g.wikiRecords.records[p.id]!.updatedBy, at: p.updatedAt }))
      : [];

    return {
      rev: this.s.rev,
      me: meMember,
      device,
      personas: PERSONAS.map((p) => server.members.find((m) => m.id === p.memberId)!),
      workspaces: [d.personal.workspace, ...(g && member ? [g.workspace] : [])],
      members: g ? g.members : [],
      projects,
      collections,
      memberships,
      works,
      tags: d.tags,
      savedSearches: d.savedSearches ?? [],
      annotations,
      aiFragments: d.ai.filter((f) => visibleWorkIds.has(f.workId)),
      // New objects: the pages are changed in place here, and what is worked out from one is kept with it.
      wikiPages: [...d.personal.wiki, ...groupWiki].map((p) => ({ ...p })),
      deletedPages: (d.personal.deletedWiki ?? []).map((p) => ({ id: p.id, title: p.title, at: p.updatedAt })),
      mergedPapers: [],
      sharedKeys: [],
      ideas: [...d.personal.ideas, ...(g ? g.ideas.filter((i) => visibleProject(i.projectId)) : [])],
      problems: [...d.personal.problems, ...(g ? g.problems.filter((p) => visibleProject(p.projectId)) : [])],
      nuggets: d.nuggets,
      nuggetLinks: d.nuggetLinks ?? [],
      tables: d.tables ?? [],
      // The demonstration has no model to compare an idea with.
      ideaComparisons: [],
      discussions: g ? g.discussions.filter((x) => groupProjectIds.has(x.projectId) && (!x.workId || visibleWorkIds.has(x.workId))) : [],
      sessions: g ? g.sessions.filter((x) => groupProjectIds.has(x.projectId) && visibleWorkIds.has(x.workId)) : [],
      citationsRev: 0,
      activity: g ? g.activity.filter((a) => visibleProject(a.projectId)).sort((a, b) => b.at.localeCompare(a.at)) : [],
      audit: g && isAdmin ? [...g.audit].sort((a, b) => b.at.localeCompare(a.at)) : [],
      invitations: g && isAdmin ? g.invitations : [],
      settings: { ...d.settings, theme: this.s.ui.theme, density: this.s.ui.density } as AppSettings,
      sync: {
        online: d.online,
        serverReachable: d.online,
        settings: d.sync.settings,
        outbox: d.sync.outbox,
        conflicts: d.sync.conflicts,
        transfers: d.sync.transfers,
        lastSuccess: d.sync.lastSuccess,
        quota: { usedMb: server.storage.usedMb, limitMb: server.storage.limitMb, reservedMb: server.storage.reservedMb },
        deviceFreeMb: d.sync.deviceFreeMb,
        locked: d.sync.locked,
        quarantined: d.sync.quarantined,
        deleted,
      },
      notices: this.notices,
    };
  }

  private withTags(w: Work): Work {
    const overlay = this.dev.tagOverlay[w.id];
    return overlay ? { ...w, tags: overlay } : w;
  }

  // ------------------------------------------------------------ group operations

  /** Queue a change for the group server. Returns false when it was refused locally (nothing changed). */
  private queue(kind: GroupOpKind, recordId: Id, payload: unknown, summary: string, baseVersion = 0): boolean {
    const d = this.dev;
    if (!d.cache || d.sync.locked.workspaceIds.length) {
      this.notify('error', 'The group workspace is locked on this device. The change was not made.');
      return false;
    }
    const op: GroupOp = { opId: this.id('op'), kind, recordKind: kindToRecord(kind), recordId, baseVersion, summary, createdAt: this.now(), payload, state: 'pending', by: d.memberId, deviceId: d.deviceId };
    // Optimistic local apply on the device's copy.
    const local = applyGroupOp(d.cache, op);
    if (local.result.status === 'rejected') {
      this.notify('error', local.result.reason);
      return false;
    }
    d.cache = local.data;
    // Unsent edits of one page are coalesced into one operation on the last
    // server version this device saw, so a later local edit can never be based
    // on a local-only version that happens to equal another member's (P0-3).
    const prior = kind === 'wiki-edit' ? d.sync.outbox.find((o) => o.kind === 'wiki-edit' && o.recordId === recordId && o.state === 'pending') : undefined;
    if (prior) {
      prior.payload = payload;
      prior.summary = summary;
      prior.opId = op.opId;
      prior.createdAt = op.createdAt;
    } else {
      if (kind === 'wiki-edit') op.baseVersion = this.serverBaseOf(recordId, baseVersion);
      d.sync.outbox.push(op);
    }
    if (d.online && d.sync.settings.frequency === 'automatic') this.pushPull();
    return true;
  }

  /** The server version a page edit is based on: the version last pulled, not a local optimistic one. */
  private serverBaseOf(recordId: Id, fallback: number): number {
    const d = this.dev;
    return d.pulledVersions?.[recordId] ?? fallback;
  }

  /** Push the outbox to the simulated server, then pull an authorized copy. */
  private pushPull(): void {
    const d = this.dev;
    if (!d.online) return;
    const server = this.s.server;
    // The server refuses everything from a removed member or revoked device.
    const signal = this.accessSignal(d);
    if (signal) {
      this.applySignal(d, signal);
      return;
    }
    const sent: GroupOp[] = [];
    this.lastAccepted = 0;
    for (const op of d.sync.outbox) {
      // A grant waits until its file is uploaded and verified (P1-14).
      if (op.state === 'sending') continue;
      const r = applyGroupOp(this.s.server, op);
      if (r.result.status === 'accepted' || r.result.status === 'duplicate') {
        this.s.server = r.data;
        sent.push(op);
        this.lastAccepted++;
        if (op.kind !== 'wiki-edit') this.logActivity(op);
      } else if (r.result.status === 'conflict') {
        const page = server.wiki.find((p) => p.id === op.recordId);
        // The base is read from the server as it is now, after earlier ops of this push (C2-01).
        const baseText = this.s.server.wikiRecords.records[op.recordId]?.history.find((h) => h.version === op.baseVersion)?.body;
        const base = baseText ?? '';
        d.sync.conflicts.push({
          ...(baseText === undefined ? { baseUnknown: true } : {}),
          id: this.id('cf'), recordKind: 'wiki', recordId: op.recordId, title: page?.title ?? 'Page', mine: String((op.payload as { body?: string }).body ?? ''),
          theirs: r.result.currentBody, theirAuthorId: r.result.currentBy, base, detectedAt: this.now(), kind: r.result.currentDeleted ? 'edit-after-delete' : 'concurrent-edit',
        });
        sent.push(op);
        this.notify('warning', `“${page?.title ?? 'A page'}” was changed by someone else while you were offline. Both versions are kept: review the conflict in Sync.`);
      } else {
        sent.push(op);
        const refused = op.kind === 'annotation-add' ? (op.payload as { annotation?: Annotation } | null)?.annotation : undefined;
        if (refused) {
          // The member's note is never lost: a refused share becomes a private note again (R2-01).
          d.privateAnnotations = [...d.privateAnnotations.filter((a) => a.id !== refused.id), { ...refused, audience: { kind: 'private' } }];
          this.notify('warning', `The group server did not accept sharing your note (${r.result.reason}). It is kept as a private note.`);
        } else {
          this.notify('error', `Not applied by the group server: ${op.summary}. ${r.result.reason}`);
        }
      }
    }
    d.sync.outbox = d.sync.outbox.filter((o) => !sent.includes(o));
    this.pull(d);
  }

  /** The text this member wrote in an operation, without shared content (P0-4). */
  private ownContribution(d: DeviceState, op: GroupOp): string {
    const p = op.payload as Record<string, unknown> | null;
    switch (op.kind) {
      case 'wiki-edit': {
        const mine = String((p as { body?: string } | null)?.body ?? '');
        const rec = d.cache?.wikiRecords.records[op.recordId];
        const base = rec?.history.find((h) => h.version === op.baseVersion)?.body;
        // Fail closed: without the base the shared text cannot be separated, so nothing is kept (R2-06).
        if (base === undefined) return op.baseVersion === 0 ? mine : '';
        return addedLines(base, mine);
      }
      case 'annotation-update': {
        const patch = (p as { patch?: Partial<Annotation> } | null)?.patch;
        return String(patch?.body ?? '');
      }
      case 'idea-save':
      case 'problem-save': {
        const { item, prev } = (p ?? {}) as { item?: Idea | OpenProblem; prev?: Idea | OpenProblem | null };
        if (!item) return '';
        const text = (x: Idea | OpenProblem): string =>
          'fields' in x ? [x.title, ...Object.values(x.fields)].join('\n') : [x.title, x.whyItMatters].join('\n');
        // `prev` is the record as this device saw it before the change (the cache already holds the change).
        if (prev === undefined) return '';
        return prev ? addedLines(text(prev), text(item)) : text(item);
      }
      case 'wiki-create':
        return String((p as { body?: string } | null)?.body ?? '');
      case 'annotation-add':
        // The note body, without the quoted passage of the shared file.
        return String(((p as { annotation?: Annotation } | null)?.annotation)?.body ?? '');
      case 'annotation-reply':
      case 'discussion-reply':
      case 'discussion-post':
        return String((p as { body?: string } | null)?.body ?? (p as { discussion?: { messages?: { body: string }[] } } | null)?.discussion?.messages?.[0]?.body ?? '');
      default:
        return '';
    }
  }

  private accessSignal(d: DeviceState) {
    const server = this.s.server;
    const m = server.members.find((x) => x.id === d.memberId);
    if (!m || m.status !== 'active') return { kind: 'membership-removed' as const, workspaceId: server.workspace.id, epoch: server.workspace.revocationEpoch };
    const dv = m.devices.find((x) => x.id === d.deviceId);
    if (!dv || dv.state !== 'active') return { kind: 'device-revoked' as const, workspaceId: server.workspace.id, epoch: server.workspace.revocationEpoch };
    return null;
  }

  private applySignal(d: DeviceState, signal: NonNullable<ReturnType<SimulatedCore['accessSignal']>>): void {
    // The demonstration holds the whole workspace; only device and membership revocations are simulated.
    // The simulated server's revocations carry no signature; a real one goes through verifiedStatement.
    const { action } = applySignal({ ...INITIAL_ACCESS, appliedEpoch: d.knownEpoch }, unsignedRevocationForSimulation(signal));
    if (action.action !== 'lock') {
      this.notify('info', action.message);
      return;
    }
    // The lock covers the whole group workspace, so every queued group change is held back,
    // including ideas, problems, sessions and grants (R2-06).
    const lockedIds = new Set<Id>([
      ...(d.cache?.wiki.map((w) => w.id) ?? []), ...(d.cache?.annotations.map((a) => a.id) ?? []), ...(d.cache?.discussions.map((x) => x.id) ?? []), ...(d.cache?.works.map((w) => w.id) ?? []),
      ...d.sync.outbox.map((o) => o.recordId),
    ]);
    const { keep, quarantined } = quarantineOutbox(d.sync.outbox, lockedIds);
    d.sync.outbox = keep as GroupOp[];
    // Only the separable own contribution is kept: never the shared text it was written into.
    const own = (quarantined as GroupOp[]).map((op) => ({ ...op, payload: { body: this.ownContribution(d, op) } }));
    // An unresolved conflict holds the whole shared page twice; keep only the member's added lines (R1-01).
    const fromConflicts: GroupOp[] = d.sync.conflicts.map((c) => ({
      opId: this.id('op'), kind: 'wiki-edit', recordKind: 'wiki', recordId: c.recordId, baseVersion: 0, by: d.memberId, deviceId: d.deviceId, createdAt: c.detectedAt,
      summary: `your text from an unresolved conflict on “${c.title}”`, state: 'quarantined', payload: { body: c.baseUnknown ? '' : addedLines(c.base, c.mine) },
    }));
    d.sync.conflicts = [];
    d.sync.quarantined = [...d.sync.quarantined, ...own, ...fromConflicts];
    d.sync.locked = { workspaceIds: [this.s.server.workspace.id], projectIds: [], message: action.message };
    // Content and everything derived from it is removed from the device.
    const groupWorkIds = new Set(d.cache?.works.map((w) => w.id) ?? []);
    d.sync.downloaded = d.sync.downloaded.filter((v) => !d.cache?.versions.some((x) => x.id === v));
    d.sync.localOnly = [];
    d.readers = d.readers.filter((r) => !groupWorkIds.has(r.workId));
    d.ai = d.ai.filter((f) => !groupWorkIds.has(f.workId));
    d.privateAnnotations = d.privateAnnotations.filter((a) => !groupWorkIds.has(a.workId));
    d.cache = null;
    d.knownEpoch = signal.epoch;
    this.notify('warning', action.message);
  }

  private pull(d: DeviceState): void {
    const before = new Set(this.authorizedVersionIds(d));
    d.cache = clone(this.s.server);
    d.pulledVersions = Object.fromEntries(Object.entries(this.s.server.wikiRecords.records).map(([id, r]) => [id, r.version]));
    d.knownEpoch = this.s.server.workspace.revocationEpoch;
    // A held file that is now shared becomes an ordinary cached copy of the server's file.
    const nowShared = (d.sync.localOnly ?? []).filter((v) => this.s.server.grants.some((gr) => gr.versionId === v && gr.state === 'shared'));
    if (nowShared.length) {
      d.sync.localOnly = (d.sync.localOnly ?? []).filter((v) => !nowShared.includes(v));
      d.sync.downloaded = [...new Set([...d.sync.downloaded, ...nowShared])];
    }
    d.sync.lastSuccess = this.now();
    // Remove local copies of files this member may no longer open (partial revocation).
    const after = new Set(this.authorizedVersionIds(d));
    const lost = d.sync.downloaded.filter((v) => before.has(v) && !after.has(v) && !d.personal.versions.some((p) => p.id === v));
    if (lost.length) {
      d.sync.downloaded = d.sync.downloaded.filter((v) => !lost.includes(v));
      this.notify('warning', `Access to ${lost.length} file${lost.length > 1 ? 's' : ''} ended. The local cop${lost.length > 1 ? 'ies were' : 'y was'} removed from this computer.`);
    }
    this.autoDownload(d);
  }

  private authorizedVersionIds(d: DeviceState): Id[] {
    if (!d.cache) return [];
    const pw = policyWorld(d.cache);
    return d.cache.versions.filter((v) => authorize(pw, { memberId: d.memberId, deviceId: d.deviceId }, 'download-file', { kind: 'version', id: v.id }).allow).map((v) => v.id);
  }

  /** Files whose effective residency is offline are fetched automatically. */
  private autoDownload(d: DeviceState): void {
    if (!d.cache || !d.online || !d.sync.settings.contentClasses.pdfs) return;
    const snap = this.buildSnapshot();
    for (const wv of snap.works) {
      if (wv.sync.residency !== 'offline') continue;
      for (const v of wv.versions) {
        if (!v.fileAvailable || v.downloaded) continue;
        if (v.version.kind === 'supplement' && !d.sync.settings.contentClasses.supplements) continue;
        if (d.sync.transfers.some((t) => t.versionId === v.version.id && t.state !== 'done')) continue;
        if (d.sync.deviceFreeMb < v.version.sizeMb) {
          this.notify('error', `Not enough disk space to keep “${wv.work.title.slice(0, 40)}” offline. It stays available on demand.`);
          continue;
        }
        d.sync.transfers.push({ id: this.id('tr'), label: wv.work.title, direction: 'download', versionId: v.version.id, totalMb: v.version.sizeMb, doneMb: 0, state: 'running' });
      }
    }
  }

  private logActivity(op: GroupOp): void {
    const text: Partial<Record<GroupOpKind, string>> = {
      'wiki-create': `created a page`,
      'annotation-add': 'shared an annotation',
      'discussion-post': 'started a discussion',
      'discussion-reply': 'replied in a discussion',
      'grant-add': 'shared a file',
      'work-add': 'added a paper',
      'idea-save': 'updated an idea',
      'session-add': 'scheduled a reading session',
    };
    const t = text[op.kind];
    if (!t) return;
    const projectId = (op.payload as { projectId?: Id; membership?: Membership; discussion?: { projectId: Id }; grant?: FileGrant; session?: ReadingSession })?.projectId
      ?? (op.payload as { membership?: Membership }).membership?.projectId
      ?? (op.payload as { discussion?: { projectId: Id } }).discussion?.projectId
      ?? (op.payload as { grant?: FileGrant }).grant?.projectId
      ?? (op.payload as { session?: ReadingSession }).session?.projectId
      ?? null;
    this.s.server.activity = [{ id: this.id('ev'), at: op.createdAt, actorId: op.by, workspaceId: this.s.server.workspace.id, projectId, text: `${t}: ${op.summary}` }, ...this.s.server.activity].slice(0, 60);
    if (op.kind === 'grant-add' || op.kind.startsWith('member') || op.kind === 'device-revoke') {
      this.s.server.audit = [{ id: this.id('au'), at: op.createdAt, actorId: op.by, action: op.kind, detail: op.summary }, ...this.s.server.audit];
    }
  }

  private tick(): void {
    let any = false;
    for (const d of Object.values(this.s.devices)) {
      for (const t of d.sync.transfers) {
        if (t.state !== 'running') continue;
        if (!d.online) {
          t.state = 'paused';
          t.error = 'Waiting for the network. Parts already sent are kept.';
          any = true;
          continue;
        }
        t.doneMb = Math.min(t.totalMb, +(t.doneMb + Math.max(0.4, t.totalMb / 8)).toFixed(2));
        any = true;
        if (t.doneMb >= t.totalMb) this.finishTransfer(d, t.id);
      }
    }
    if (any) this.changed();
  }

  private finishTransfer(d: DeviceState, id: Id): void {
    const t = d.sync.transfers.find((x) => x.id === id);
    if (!t) return;
    t.state = 'done';
    if (t.direction === 'download') {
      if (!d.sync.downloaded.includes(t.versionId)) d.sync.downloaded.push(t.versionId);
      d.sync.deviceFreeMb = +(d.sync.deviceFreeMb - t.totalMb).toFixed(1);
    } else {
      // The grant is published only after the whole file is verified (P1-14).
      const pending = d.sync.outbox.find((o) => o.kind === 'grant-add' && (o.payload as { grant: FileGrant }).grant.versionId === t.versionId && o.state === 'sending');
      const s = this.s.server.storage;
      this.s.server.storage = { ...s, reservedMb: Math.max(0, +(s.reservedMb - t.totalMb).toFixed(1)) };
      if (pending) {
        pending.state = 'pending';
        const grantId = (pending.payload as { grant: FileGrant }).grant.id;
        const prev = this.s.active;
        this.s.active = d.memberId;
        if (d.online) this.pushPull();
        this.s.active = prev;
        const published = this.s.server.grants.some((g) => g.id === grantId && g.state === 'shared');
        t.published = published;
        if (published) this.notify('success', `Upload verified (SHA-256 matched). “${t.label.slice(0, 50)}” is now shared.`);
        else if (d.sync.outbox.includes(pending)) this.notify('info', `Upload verified. “${t.label.slice(0, 50)}” is published at the next synchronization.`);
      }
    }
  }

  // ------------------------------------------------------------ CoreClient: documents

  /** The synthetic document behind a record (a copy shows its source's pages). */
  private docOf(workId: Id): Id {
    return this.s.docAliases?.[workId] ?? workId;
  }

  // The demonstration's papers are authored as structured documents, not PDFs.
  async readTextMap(): Promise<null> { return null; }
  /** The demonstration holds every annotation; nothing to do. */
  focusWorks(): void {}
  readVersion(): Promise<{ bytes: Uint8Array; fileName: string }> { return Promise.reject(new Error('The demonstration has no PDF files.')); }
  /** The papers whose text contains the query, as the real core's `searchIds` (review M3-02). */
  async searchText(query: string, limit = 200): Promise<Id[]> {
    return this.textHits(query, limit).map((h) => h.workId);
  }

  /** Snippets for the papers given (the rows shown), as the real core's `searchSnippets`. */
  async searchSnippets(query: string, workIds: readonly Id[]): Promise<{ workId: Id; snippet: string }[]> {
    const hits = new Map(this.textHits(query, 200).map((h) => [h.workId, h.snippet]));
    return workIds.slice(0, 60).flatMap((id) => (hits.has(id) ? [{ workId: id, snippet: hits.get(id)! }] : []));
  }

  private textHits(query: string, limit: number): { workId: Id; snippet: string }[] {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const out: { workId: Id; snippet: string }[] = [];
    for (const w of this.getSnapshot().works) {
      const opened = this.openDocument(w.work.id);
      if (!('doc' in opened)) continue;
      const text = opened.doc.pieces.map(pieceText).join(' ');
      const at = text.toLowerCase().indexOf(q);
      if (at < 0) continue;
      out.push({ workId: w.work.id, snippet: `…${text.slice(Math.max(0, at - 40), at)}${MATCH_START}${text.slice(at, at + q.length)}${MATCH_END}${text.slice(at + q.length, at + q.length + 40)}…` });
      if (out.length >= limit) break;
    }
    return out;
  }

  openDocument(workId: Id, versionId?: Id): { doc: PaperDocument; versionId: Id } | { error: string } {
    const snap = this.getSnapshot();
    const wv = snap.works.find((w) => w.work.id === workId);
    if (!wv) return { error: 'Not found or not shared with you.' };
    const pdfs = wv.versions.filter((v) => v.version.kind === 'pdf');
    const v = versionId ? pdfs.find((x) => x.version.id === versionId) : ([...pdfs].reverse().find((x) => x.fileAvailable) ?? pdfs[pdfs.length - 1]);
    if (!v) return { error: 'This paper has no PDF in the library. Open the source link instead.' };
    if (!v.fileAvailable) return { error: v.grant === null || v.grant.state === 'link-only' ? 'The file is not shared with your projects. You see its metadata and source link only.' : 'The file is not available.' };
    if (!v.downloaded && !this.isPersonal(wv.work.workspaceId)) {
      if (!this.dev.online) return { error: 'This file is not stored on this computer and you are offline. Make it available offline when you reconnect.' };
      // On-demand: fetched now (simulated). Online only, by project policy or by the member's setting, keeps no
      // persistent copy (D-47).
      const onlineOnly = wv.projectIds.some((pid) => snap.projects.find((p) => p.id === pid)?.onlineOnly) || wv.sync.residency === 'online-only';
      if (!onlineOnly && wv.sync.residency !== 'metadata' && !this.dev.sync.downloaded.includes(v.version.id)) this.dev.sync.downloaded.push(v.version.id);
    }
    const doc = DOCUMENTS.find((x) => x.workId === this.docOf(workId));
    if (!doc) return { error: 'The prototype has no page text for this synthetic paper. Its metadata, notes and links work; open one of the sample papers to read.' };
    return { doc, versionId: v.version.id };
  }

  // ------------------------------------------------------------ identity and settings

  async switchPersona(memberId: Id): Promise<void> {
    if (!this.s.devices[memberId]) return;
    this.s.active = memberId;
    const d = this.dev;
    if (d.online && d.sync.settings.frequency === 'automatic') this.pushPull();
    this.changed();
  }

  async completeOnboarding(choice: 'local' | 'join' | 'create' | 'zotero' | 'microsoft' | 'server'): Promise<void> {
    this.dev.settings.onboarded = true;
    const msg: Record<typeof choice, string> = {
      local: 'Working locally. Nothing is sent anywhere; you can join a group later in Settings.',
      join: 'You are a member of Synthetic Systems Lab (simulated sign-in, no account was created).',
      create: 'Creating a group needs an owner-approved server. In the prototype this is simulated; see Settings > Group server.',
      zotero: 'Open Library > Import from Zotero to choose collections.',
      microsoft: 'Microsoft is optional. In the prototype the connection is simulated; see Settings > Microsoft.',
      server: 'Connecting to a server is simulated in the prototype.',
    };
    this.notify('info', msg[choice]);
    this.changed();
  }

  async updateSettings(patch: Partial<AppSettings>): Promise<void> {
    const { theme, density, ...rest } = patch;
    if (theme) this.s.ui.theme = theme;
    if (density) this.s.ui.density = density;
    Object.assign(this.dev.settings, rest);
    if (patch.microsoft?.connected === false) this.dev.settings.microsoft.onedriveBackup = false;
    this.changed();
  }

  async setOnline(online: boolean): Promise<void> {
    const d = this.dev;
    d.online = online;
    if (online) {
      for (const t of d.sync.transfers) if (t.state === 'paused' && !t.error?.startsWith('Connection lost')) { t.state = 'running'; t.error = undefined; }
      this.pushPull();
      // A lock quarantines the outbox: nothing was sent, and the lock message says so (C2-02).
      if (this.dev.sync.locked.workspaceIds.length > 0) {
        this.changed();
        return;
      }
      // Count only what the server accepted; conflicts and refusals have their own messages, and
      // grants waiting for their upload stay queued (R3-01, C2-02).
      const n = this.lastAccepted;
      const waiting = this.dev.sync.outbox.filter((op) => op.state === 'sending').length;
      this.notify('success', `${n ? `Back online. ${n} queued change${n > 1 ? 's were' : ' was'} sent.` : 'Back online. Up to date.'}${waiting ? ` ${waiting} file share${waiting > 1 ? 's wait' : ' waits'} for its upload to finish.` : ''}`);
    } else {
      this.notify('info', 'Offline. Everything on this computer keeps working; changes to shared content are queued.');
    }
    this.changed();
  }

  async resetDemo(): Promise<void> {
    this.s = buildInitialState();
    this.notices = [];
    this.notify('info', 'The demonstration was reset to its synthetic starting state.');
    this.changed();
  }

  // ------------------------------------------------------------ library

  private projectWorkspace(projectId: Id): Id | null {
    if (this.dev.personal.projects.some((p) => p.id === projectId)) return this.dev.personal.workspace.id;
    return this.group?.projects.some((p) => p.id === projectId) ? this.group.workspace.id : null;
  }

  async createProject(input: { workspaceId: Id; name: string; description: string; visibility: Project['visibility']; parentProjectId?: Id | null }): Promise<Id> {
    const id = this.id('p');
    const project: Project = {
      id, workspaceId: input.workspaceId, name: input.name.trim() || 'Untitled project', description: input.description, goal: '', ownerId: this.dev.memberId,
      visibility: this.isPersonal(input.workspaceId) ? 'private' : input.visibility, selectedMemberIds: input.visibility === 'selected' ? [this.dev.memberId] : [], roleOverrides: {},
      // D-46: no files until the project's administrator allows them (project settings, "Sharing files").
      aiPolicy: 'local-only', onlineOnly: false, fileSharing: 'none', createdAt: this.now(), color: ['#2f6f9f', '#7a4fa0', '#a0522d', '#3d7a4f', '#8a6d1f'][this.s.seq % 5]!,
    };
    const collections: Collection[] = [{ id: this.id('c'), projectId: id, parentId: null, name: 'Papers', restrictedTo: null }];
    if (this.isPersonal(input.workspaceId)) {
      this.dev.personal.projects.push(project);
      this.dev.personal.collections.push(...collections);
    } else {
      this.queue('project-create', id, { project, collections }, `project “${project.name}”`);
    }
    this.changed();
    return id;
  }

  async updateProject(projectId: Id, patch: Partial<Pick<Project, 'name' | 'description' | 'goal' | 'visibility' | 'selectedMemberIds' | 'aiPolicy' | 'onlineOnly' | 'fileSharing' | 'searches'>>): Promise<void> {
    const personal = this.dev.personal.projects.find((p) => p.id === projectId);
    if (personal) Object.assign(personal, patch);
    else this.queue('project-update', projectId, { patch }, `project settings (${Object.keys(patch).join(', ')})`);
    this.changed();
  }

  async createCollection(projectId: Id, parentId: Id | null, name: string): Promise<Id> {
    const c: Collection = { id: this.id('c'), projectId, parentId, name: name.trim() || 'New folder', restrictedTo: null };
    if (this.dev.personal.projects.some((p) => p.id === projectId)) this.dev.personal.collections.push(c);
    else this.queue('collection-create', c.id, { collection: c }, `folder “${c.name}”`);
    this.changed();
    return c.id;
  }

  /** Folder changes of a personal project. A group project's folders are changed only through the group server (not simulated). */
  private personalFolder(collectionId: Id): Collection {
    const c = this.dev.personal.collections.find((x) => x.id === collectionId);
    if (c) return c;
    if (this.dev.cache?.collections.some((x) => x.id === collectionId)) throw new Error('Renaming, moving and deleting folders of a group project is not part of this demonstration.');
    throw new Error('Unknown folder.');
  }

  async renameCollection(collectionId: Id, name: string): Promise<void> {
    const c = this.personalFolder(collectionId);
    const n = folderName(name);
    if (!n) throw new Error('Name the folder.');
    this.dev.personal.collections = this.dev.personal.collections.map((x) => (x.id === c.id ? { ...x, name: n } : x));
    this.changed();
  }

  async moveCollection(collectionId: Id, parentId: Id | null): Promise<void> {
    const c = this.personalFolder(collectionId);
    const problem = folderMoveProblem(this.dev.personal.collections, c.id, parentId);
    if (problem) throw new Error(problem);
    this.dev.personal.collections = this.dev.personal.collections.map((x) => (x.id === c.id ? { ...x, parentId } : x));
    this.changed();
  }

  async deleteCollection(collectionId: Id): Promise<void> {
    const c = this.personalFolder(collectionId);
    const p = this.dev.personal;
    const rows = p.memberships.map((m, i) => ({ recordId: String(i), m }));
    const plan = planFolderDelete(p.collections, rows, c.id);
    const moved = new Map(plan.move.map((x) => [x.recordId, x.m]));
    const dropped = new Set(plan.drop);
    p.memberships = rows.filter((r) => !dropped.has(r.recordId)).map((r) => moved.get(r.recordId) ?? r.m);
    const gone = new Set(plan.removeFolders);
    p.collections = p.collections.filter((x) => !gone.has(x.id));
    this.changed();
  }

  async deleteProject(projectId: Id): Promise<void> {
    const p = this.dev.personal;
    if (!p.projects.some((x) => x.id === projectId)) {
      throw new Error(this.dev.cache?.projects.some((x) => x.id === projectId) ? 'Deleting a group project is not part of this demonstration.' : 'Unknown project.');
    }
    p.projects = p.projects.filter((x) => x.id !== projectId);
    p.collections = p.collections.filter((x) => x.projectId !== projectId);
    p.memberships = p.memberships.filter((x) => x.projectId !== projectId);
    p.ideas = p.ideas.map((x) => (x.projectId === projectId ? { ...x, projectId: null } : x));
    p.problems = p.problems.map((x) => (x.projectId === projectId ? { ...x, projectId: null } : x));
    this.changed();
  }

  async saveSearch(input: { name: string; filter: PaperFilter }): Promise<Id> {
    const checked = checkSavedSearch(input);
    if (!checked.ok) throw new Error(checked.reason);
    const s: SavedSearch = { id: this.id('ss'), ownerId: this.dev.memberId, name: checked.name, filter: checked.filter, createdAt: this.now() };
    this.dev.savedSearches = [...(this.dev.savedSearches ?? []), s];
    this.changed();
    return s.id;
  }

  async deleteSavedSearch(id: Id): Promise<void> {
    if (!(this.dev.savedSearches ?? []).some((x) => x.id === id)) throw new Error('Unknown saved search.');
    this.dev.savedSearches = this.dev.savedSearches!.filter((x) => x.id !== id);
    this.changed();
  }

  async addToProject(workIds: Id[], projectId: Id, collectionId: Id | null): Promise<void> {
    const targetWs = this.projectWorkspace(projectId);
    if (!targetWs) return;
    let copied = 0;
    for (const workId of workIds) {
      const personalWork = this.dev.personal.works.find((w) => w.id === workId);
      const sameWorkspace = personalWork ? this.isPersonal(targetWs) : !this.isPersonal(targetWs);
      const ms: Membership = { workId, projectId, collectionId, addedBy: this.dev.memberId, addedAt: this.now() };
      if (sameWorkspace) {
        if (this.isPersonal(targetWs)) {
          if (!this.dev.personal.memberships.some((m) => m.workId === workId && m.projectId === projectId && m.collectionId === collectionId)) this.dev.personal.memberships.push(ms);
        } else {
          this.queue('membership-add', workId, { membership: ms, projectId }, `paper added to a folder`);
        }
        continue;
      }
      // Crossing a workspace boundary creates a new record with an explicit field list (P1-5).
      const src = personalWork ?? this.group?.works.find((w) => w.id === workId);
      if (!src) continue;
      const newId = this.id('w');
      this.s.docAliases = { ...(this.s.docAliases ?? {}), [newId]: this.docOf(src.id) };
      const copy: Work = { ...clone(src), id: newId, workspaceId: targetWs, addedAt: this.now(), addedBy: this.dev.memberId, importedFrom: 'shared', tags: [] };
      if (this.isPersonal(targetWs)) {
        this.dev.personal.works.push(copy);
        this.dev.personal.memberships.push({ ...ms, workId: newId });
      } else {
        // The file stays on this computer, not shared: it crosses into the group only
        // through an explicit, rights-checked grant (P0-2). The version record lets
        // members who may share files see that it exists, without its hash.
        const versions: WorkVersion[] = personalWork ? this.dev.personal.versions.filter((v) => v.workId === workId).map((v) => ({ ...clone(v), id: this.id('v'), workId: newId })) : [];
        if (!this.queue('work-add', newId, { work: copy, versions, membership: { ...ms, workId: newId }, projectId }, `“${copy.title.slice(0, 50)}” (file not shared)`)) continue;
        this.dev.sync.localOnly = [...new Set([...(this.dev.sync.localOnly ?? []), ...versions.map((v) => v.id)])];
      }
      copied++;
    }
    if (copied) this.notify('info', `${copied} paper${copied > 1 ? 's were' : ' was'} copied across workspaces as new records. Private notes were not copied, and files stay on this computer until you share them with “Share file” in the details of a paper.`);
    this.changed();
  }

  async removeFromCollection(workIds: Id[], projectId: Id, collectionId: Id | null = null): Promise<void> {
    for (const workId of workIds) {
      const mine = this.dev.personal;
      if (mine.projects.some((p) => p.id === projectId)) {
        const places = mine.memberships.filter((m) => m.workId === workId && m.projectId === projectId);
        const folders = collectionId === null ? null : folderAndBelow(mine.collections, collectionId);
        const out = places.filter((m) => !folders || (m.collectionId !== null && folders.has(m.collectionId)));
        mine.memberships = mine.memberships.filter((m) => !out.includes(m));
        if (collectionId !== null && out.length && out.length === places.length) mine.memberships.push({ ...out[0]!, collectionId: null });
      }
      else this.queue('membership-remove', workId, { workId, projectId }, 'paper removed from a project');
    }
    this.changed();
  }

  async setTags(workIds: Id[], tagNames: string[]): Promise<void> {
    const d = this.dev;
    const ids = tagNames.map((n) => {
      const name = n.trim();
      let t = d.tags.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (!t) {
        t = { id: this.id('t'), name };
        d.tags.push(t);
      }
      return t.id;
    });
    for (const w of workIds) d.tagOverlay[w] = [...new Set([...(this.getSnapshot().works.find((x) => x.work.id === w)?.work.tags ?? []), ...ids])];
    this.changed();
  }

  private retag(change: (tags: Id[]) => Id[], only?: readonly Id[]): void {
    for (const { work } of this.getSnapshot().works) if (!only || only.includes(work.id)) this.dev.tagOverlay[work.id] = [...new Set(change(work.tags))];
    this.changed();
  }
  async removeTag(workIds: Id[], tagId: Id): Promise<void> { this.retag((t) => t.filter((x) => x !== tagId), workIds); }
  async renameTag(tagId: Id, name: string): Promise<void> {
    const same = this.dev.tags.find((t) => t.id !== tagId && t.name.toLowerCase() === name.trim().toLowerCase());
    if (same) { this.retag((t) => t.map((x) => (x === tagId ? same.id : x))); return this.deleteTag(tagId); }
    this.dev.tags = this.dev.tags.map((t) => (t.id === tagId ? { ...t, name: name.trim() } : t));
    this.changed();
  }
  async deleteTag(tagId: Id): Promise<void> {
    this.retag((t) => t.filter((x) => x !== tagId));
    this.dev.tags = this.dev.tags.filter((t) => t.id !== tagId);
    this.changed();
  }
  async saveDetails(changes: { workId: Id; patch: WorkPatch }[]): Promise<void> { for (const c of changes) await this.updateWork(c.workId, c.patch); }
  async readDetails(_workId: Id): Promise<DetectedMetadata | null> { return null; }
  async readDetailsAgain(workIds: Id[]): Promise<DetailsReadAgain> { return { changed: [], same: 0, noText: workIds.length, checked: 0 }; }
  async takeOffPdf(_versionId: Id): Promise<Id> { throw new Error('The demonstration has no files of its own.'); }

  private reader(workId: Id): ReaderState {
    let r = this.dev.readers.find((x) => x.workId === workId);
    if (!r) {
      r = emptyReader(this.dev.memberId, workId);
      this.dev.readers.push(r);
    }
    return r;
  }

  async setReadingStatus(workIds: Id[], status: ReaderState['status']): Promise<void> {
    for (const w of workIds) {
      const r = this.reader(w);
      r.status = status;
      r.updatedAt = this.now();
    }
    this.changed();
  }

  async setPublicationStatus(workIds: Id[], status: PublicationStatus | null): Promise<void> {
    for (const id of workIds) {
      const w = this.getSnapshot().works.find((x) => x.work.id === id)?.work;
      const said = status ?? w?.status;
      if (said && (status || said !== 'unknown')) await this.updateWork(id, { status: said });
    }
  }

  async updateWork(workId: Id, patch: WorkPatch): Promise<void> {
    const pw = this.dev.personal.works.find((w) => w.id === workId);
    const apply = (w: Work): Work => {
      const next = { ...w, ...patch };
      if (patch.status === 'unknown') delete next.statusConfirmed;
      else if (patch.status) next.statusConfirmed = { status: patch.status, at: new Date().toISOString() };
      if (Object.keys(patch).some((k) => k !== 'citationKey' && k !== 'status')) delete next.metadataReview;
      if (patch.citationKey && patch.citationKey !== w.citationKey && w.citationKey) next.keyAliases = [...new Set([...w.keyAliases, w.citationKey])];
      if (patch.citationKey) next.keySource = 'user';
      return next;
    };
    if (pw) { const next = apply(pw); if (!next.metadataReview) delete pw.metadataReview; if (!next.statusConfirmed) delete pw.statusConfirmed; Object.assign(pw, next); }
    else {
      const gw = this.group?.works.find((w) => w.id === workId);
      if (gw) this.queue('work-update', workId, { patch: apply(gw) }, `details of “${gw.title.slice(0, 40)}”`);
    }
    this.changed();
  }

  async settleSharedKey(): Promise<void> { throw new Error('The demonstration has no library of an earlier version.'); }

  async persistProposedKeys(keys: Record<Id, string>): Promise<void> {
    for (const [id, key] of Object.entries(keys)) {
      const pw = this.dev.personal.works.find((w) => w.id === id);
      if (pw) {
        pw.citationKey = key;
        pw.keySource = 'researchbase';
      } else if (this.group?.works.some((w) => w.id === id)) {
        this.queue('work-update', id, { patch: { citationKey: key, keySource: 'researchbase' } }, 'stored a proposed citation key');
      }
    }
    this.changed();
  }

  async mergeDuplicates(keepId: Id, mergeId: Id, choices: MergeChoices = {}): Promise<void> {
    const d = this.dev;
    const keep = d.personal.works.find((w) => w.id === keepId);
    const merge = d.personal.works.find((w) => w.id === mergeId);
    if (!keep || !merge) {
      this.notify('warning', 'Only duplicates inside your personal workspace can be merged here. Shared duplicates are merged by a project researcher.');
      this.changed();
      return;
    }
    // Keep all memberships; keep the merged key as an alias so existing documents still resolve.
    for (const m of d.personal.memberships.filter((x) => x.workId === mergeId)) {
      if (!d.personal.memberships.some((x) => x.workId === keepId && x.projectId === m.projectId && x.collectionId === m.collectionId)) d.personal.memberships.push({ ...m, workId: keepId });
    }
    Object.assign(keep, mergeWorks(keep, merge, choices, new Date().toISOString()).work);
    for (const v of d.personal.versions) if (v.workId === mergeId) v.workId = keepId;
    d.trash.push(mergeId);
    this.notify('success', `Merged. “${merge.citationKey}” now resolves to the kept paper. Undo by restoring it from Trash.`);
    this.changed();
  }

  async trashWorks(workIds: Id[]): Promise<void> {
    const d = this.dev;
    let personal = 0;
    for (const id of workIds) {
      if (d.personal.works.some((w) => w.id === id)) {
        if (!d.trash.includes(id)) d.trash.push(id);
        personal++;
      }
    }
    if (personal) this.notify('info', `Moved ${personal} paper${personal > 1 ? 's' : ''} to Trash. Restore from Library › Trash, or from a backup.`, { trashed: [...workIds] });
    if (personal < workIds.length) this.notify('warning', 'Shared papers are not deleted from the group. Remove them from a project instead.');
    this.changed();
  }

  async retryExtraction(_versionId: Id): Promise<void> {}
  async restoreFromTrash(workId: Id): Promise<void> {
    this.dev.trash = this.dev.trash.filter((x) => x !== workId);
    this.notify('success', 'Restored from Trash.');
    this.changed();
  }

  async restoreWorks(workIds: Id[]): Promise<void> {
    this.dev.trash = this.dev.trash.filter((x) => !workIds.includes(x));
    this.notify('success', `Restored ${workIds.length} paper${workIds.length === 1 ? '' : 's'} from Trash.`);
    this.changed();
  }
  async previewErasure(workIds: Id[]): Promise<ErasurePreview> {
    const files = this.dev.personal.versions.filter((v) => workIds.includes(v.workId));
    return { papers: workIds.length, notes: 0, nuggets: 0, problems: 0, files: files.length, megabytes: files.reduce((n, v) => n + v.sizeMb, 0), merged: 0, along: 0 };
  }
  async previewTrashPeriod(): Promise<{ papers: number; merged: number }> { return { papers: 0, merged: 0 }; }
  async eraseWorks(workIds: Id[]): Promise<void> {
    const d = this.dev;
    d.trash = d.trash.filter((x) => !workIds.includes(x));
    d.personal.works = d.personal.works.filter((w) => !workIds.includes(w.id));
    d.personal.versions = d.personal.versions.filter((v) => !workIds.includes(v.workId));
    this.notify('info', `Deleted ${workIds.length} paper${workIds.length === 1 ? '' : 's'} for good.`);
    this.changed();
  }

  trashedWorks(): Work[] {
    const t = new Set(this.dev.trash);
    return this.dev.personal.works.filter((w) => t.has(w.id));
  }

  can(action: Action, target: Target): boolean {
    const g = this.group;
    if (!g) return false;
    return authorize(policyWorld(g), { memberId: this.dev.memberId, deviceId: this.dev.deviceId }, action, target).allow;
  }

  zoteroTree(): { libraries: ZoteroLibraryNode[] } {
    return { libraries: ZOTERO_FIXTURE.libraries };
  }

  previewImport(source: Parameters<CoreClient['previewImport']>[0]): ImportPreviewItem[] {
    const snap = this.getSnapshot();
    const findDup = (title: string, doi?: string) => snap.works.find((w) => (doi && w.work.doi === doi) || w.work.title.toLowerCase() === title.toLowerCase())?.work.id ?? null;
    if (source.kind === 'files') {
      return source.names.map((name, i) => {
        const base = name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ');
        const known = snap.works.find((w) => base.toLowerCase().includes(w.work.title.toLowerCase().split(':')[0]!.slice(0, 18)));
        const title = known?.work.title ?? base.replace(/\b\w/g, (c) => c.toUpperCase());
        const year = known?.work.year ?? 2024 - (i % 4);
        return { id: this.id('imp'), title, authors: known ? known.work.authors.map((a) => a.family).join(', ') : 'Unknown (check)', year, confidence: known ? 0.95 : 0.55 - (i % 3) * 0.1, duplicateOf: known?.work.id ?? null, citationKey: known?.work.citationKey ?? proposeKey({ authors: [{ given: '', family: 'unknown' }], year, title }), keyNote: known ? null : 'Proposed key; edit before importing if needed.', hasPdf: true, decision: known ? 'skip' : 'import' };
      });
    }
    if (source.kind === 'identifier') {
      const v = source.value.trim();
      const ext = EXTERNAL.find((e) => (e.doi && v.includes(e.doi)) || (e.arxiv && v.includes(e.arxiv)));
      const title = ext?.title ?? 'Metadata for this identifier (simulated lookup)';
      return [{ id: this.id('imp'), title, authors: ext ? ext.authors.map((a) => a.family).join(', ') : 'Unknown', year: ext?.year ?? 2025, confidence: ext ? 0.98 : 0.4, duplicateOf: findDup(title, ext?.doi), citationKey: ext ? proposeKey(ext) : 'unknown2025', keyNote: ext ? null : 'Nothing matched in the simulated provider; check before importing.', hasPdf: ext?.openAccess === 'open', decision: 'import' }];
    }
    // Zotero: selected collections with all descendants; an item in two collections is listed once.
    const lib = ZOTERO_FIXTURE.libraries;
    const chosen = new Set<string>();
    const walk = (nodes: ZoteroCollectionNode[], on: boolean) => {
      for (const n of nodes) {
        const sel = on || source.collectionKeys.includes(n.key);
        if (sel) n.itemKeys.forEach((k) => chosen.add(k));
        walk(n.children, sel);
      }
    };
    for (const l of lib) walk(l.collections, false);
    return ZOTERO_FIXTURE.items
      .filter((it) => chosen.has(it.key))
      .map((it) => {
        const differ = it.bbtKey && it.bbtKey !== it.citationKey;
        const key = differ && source.options.keyPolicy === 'prefer-bbt' ? it.bbtKey! : it.citationKey;
        const dup = it.duplicateOfWorkId && snap.works.some((w) => w.work.id === it.duplicateOfWorkId) ? it.duplicateOfWorkId : null;
        return {
          id: `zot-${it.key}`, title: it.title, authors: it.authors.map((a) => a.family).join(', '), year: it.year, confidence: 1, duplicateOf: dup, citationKey: key,
          keyNote: differ ? `Zotero key “${it.citationKey}” and Better BibTeX key “${it.bbtKey}” differ. Using “${key}”; the other is kept as an alias.` : null,
          hasPdf: it.hasPdf && source.options.pdfs, decision: dup ? 'merge' : 'import',
        } satisfies ImportPreviewItem;
      });
  }

  async commitImport(items: ImportPreviewItem[], destination: { projectId: Id | null; collectionId: Id | null }, source: string): Promise<Id[]> {
    const d = this.dev;
    const projectId = destination.projectId;
    const ws = projectId ? this.projectWorkspace(projectId) : d.personal.workspace.id;
    if (!ws) return [];
    const created: Id[] = [];
    for (const it of items) {
      if (it.decision === 'skip') continue;
      if (it.decision === 'merge' && it.duplicateOf) {
        if (projectId) await this.addToProject([it.duplicateOf], projectId, destination.collectionId);
        continue;
      }
      const zot = ZOTERO_FIXTURE.items.find((z) => `zot-${z.key}` === it.id);
      const ext = EXTERNAL.find((e) => e.title === it.title);
      const id = this.id('w');
      const work: Work = {
        id, workspaceId: ws, entryType: zot?.entryType ?? 'article', title: it.title,
        authors: zot?.authors ?? ext?.authors ?? it.authors.split(',').map((f) => ({ given: '', family: f.trim() })),
        year: it.year, venue: zot?.venue ?? ext?.venue ?? '', doi: zot?.doi ?? ext?.doi, arxiv: ext?.arxiv, abstract: 'Imported in the prototype; no abstract in the synthetic source.',
        citationKey: it.citationKey, keyAliases: zot?.bbtKey && zot.bbtKey !== it.citationKey ? [zot.bbtKey] : zot && it.citationKey !== zot.citationKey ? [zot.citationKey] : [],
        keySource: zot ? (it.citationKey === zot.bbtKey ? 'better-bibtex' : zot.keySource) : 'researchbase', status: 'published', tags: [], addedAt: this.now(), addedBy: d.memberId,
        importedFrom: source.startsWith('zotero') ? 'zotero' : source === 'identifier' ? 'doi' : source === 'discover' ? 'discover' : 'pdf', hasBody: false, citationCount: ext?.citationCount ?? 0, topics: ext?.topics ?? [],
      };
      const versions: WorkVersion[] = it.hasPdf ? [{ id: this.id('v'), workId: id, label: 'v1', fileHash: 'sim'.padEnd(64, '0'), pages: 12, sizeMb: 1.6, addedAt: this.now(), kind: 'pdf', fileName: `${it.citationKey}.pdf` }] : [];
      const ms: Membership = { workId: id, projectId: projectId ?? '', collectionId: destination.collectionId, addedBy: d.memberId, addedAt: this.now() };
      if (this.isPersonal(ws)) {
        d.personal.works.push(work);
        d.personal.versions.push(...versions);
        if (projectId) d.personal.memberships.push(ms);
      } else {
        // Files stay on this computer until shared through a rights decision.
        if (versions.length) {
          d.personal.versions.push(...versions);
        }
        this.queue('work-add', id, { work, versions, membership: ms, projectId }, `“${work.title.slice(0, 50)}”`);
        if (versions.length) d.sync.downloaded.push(...versions.map((v) => v.id));
      }
      created.push(id);
    }
    if (source.startsWith('zotero')) d.settings.zotero = { ...d.settings.zotero, connected: true, lastImport: this.now() };
    this.notify('success', `Imported ${created.length} paper${created.length === 1 ? '' : 's'} (simulated). Duplicates were merged or skipped as you chose.`);
    this.changed();
    return created;
  }

  async addExample(): Promise<void> { throw new Error('This demonstration is an example already.'); }
  async removeExample(): Promise<void> { throw new Error('This demonstration is an example already.'); }

  async runBackup(): Promise<void> {
    const d = this.dev;
    d.backup = { personal: clone(d.personal), readers: clone(d.readers), privateAnnotations: clone(d.privateAnnotations), at: this.now() };
    d.settings.backup.lastBackup = d.backup.at;
    this.notify('success', 'Backup written (simulated): a consistent snapshot of your personal workspace, reading state and private notes, encrypted.');
    this.changed();
  }

  async listBackups(): Promise<BackupListing[]> {
    const b = this.dev.backup;
    return b ? [{ name: 'backup-simulated', createdAt: b.at, application: 'demonstration', files: 0, bytes: 0, otherLibrary: false, problem: null }] : [];
  }

  async restoreBackup(_name?: string): Promise<void> {
    const d = this.dev;
    if (!d.backup) {
      this.notify('warning', 'No backup has been made on this device yet. Run a backup first.');
      this.changed();
      return;
    }
    d.personal = clone(d.backup.personal);
    d.readers = clone(d.backup.readers);
    d.privateAnnotations = clone(d.backup.privateAnnotations);
    d.trash = d.trash.filter((id) => !d.personal.works.some((w) => w.id === id));
    this.notify('success', `Restored the backup from ${new Date(d.backup.at).toLocaleString()}. It was staged and verified before replacing current data (simulated). Shared content comes from the group server, not from this backup.`);
    this.changed();
  }

  // ------------------------------------------------------------ reading

  async setMode(workId: Id, mode: ReadingMode): Promise<void> {
    const r = this.reader(workId);
    r.mode = mode;
    if (r.status === 'unread') r.status = 'reading';
    r.updatedAt = this.now();
    this.changed();
  }

  async setPieceState(workId: Id, pieceId: Id, state: PieceState): Promise<void> {
    const r = this.reader(workId);
    r.pieces = { ...r.pieces, [pieceId]: state };
    r.lastPiece = pieceId;
    r.updatedAt = this.now();
    if (r.status === 'unread') r.status = 'reading';
    this.changed();
  }

  async setShowAiHighlights(workId: Id, show: boolean): Promise<void> {
    this.reader(workId).showAiHighlights = show;
    this.changed();
  }

  async restoreWikiPage(id: Id): Promise<void> {
    const p = this.dev.personal;
    const page = p.deletedWiki?.find((x) => x.id === id);
    if (!page) return;
    p.deletedWiki = p.deletedWiki!.filter((x) => x.id !== id);
    p.wiki.push(page);
    this.changed();
  }

  async eraseWikiPage(id: Id): Promise<void> {
    const p = this.dev.personal;
    p.deletedWiki = p.deletedWiki?.filter((x) => x.id !== id) ?? [];
    this.changed();
  }

  async updatePass1(workId: Id, { fiveCs, considered, ...patch }: Pass1Patch): Promise<void> {
    const r = this.reader(workId);
    r.pass1 = { ...r.pass1, ...patch, fiveCs: { ...r.pass1.fiveCs, ...fiveCs }, considered: { ...r.pass1.considered, ...considered } };
    if (patch.decision === 'later') r.status = 'later';
    if (patch.decision === 'reference') r.status = 'reference';
    if (patch.decision === 'stop' || patch.decision === 'skip') r.status = 'stopped';
    if (patch.decision === 'continue') r.status = 'reading';
    this.changed();
  }

  async updatePass3(workId: Id, { own, ...patch }: Pass3Patch): Promise<void> {
    const r = this.reader(workId);
    r.pass3 = { ...r.pass3, ...patch, ...(own ? { own: { leftOut: '', added: '', notChallenged: '', ...r.pass3.own, ...own } } : {}) };
    this.changed();
  }

  setLastPiece(workId: Id, pieceId: Id): void {
    const r = this.reader(workId);
    if (r.lastPiece === pieceId) return;
    r.lastPiece = pieceId;
    this.save();
    this.snap = null;
  }

  async addAnnotation(input: NewMark): Promise<Id> {
    const proposal = input.proposal ? (this.getSnapshot().aiFragments.find((f) => f.id === input.proposal) ?? null) : null;
    const a = newMark(input, proposal, { id: this.id('an'), authorId: this.dev.memberId, createdAt: this.now(), audience: input.audience });
    if (proposal) await this.decideFragment(proposal.id, 'accepted');
    if (a.audience.kind === 'private') this.dev.privateAnnotations.push(a);
    else if (!this.queue('annotation-add', a.id, { annotation: a }, 'annotation shared with the project')) {
      // Refused: keep it as a private note rather than lose it.
      this.dev.privateAnnotations.push({ ...a, audience: { kind: 'private' } });
      this.notify('info', 'The note was kept private on this computer because it could not be shared.');
    }
    this.changed();
    return a.id;
  }

  async confirmAnnotationPlace(id: Id, place: { versionId: Id; page: number; start: number; end: number }): Promise<void> {
    // The demonstration's papers have no PDF text maps, so no note is ever found again in another version.
    void id;
    void place;
    throw new Error('Confirming a note’s place needs a PDF, which the demonstration does not have.');
  }

  async withdrawAnnotationPlace(id: Id, versionId: Id): Promise<void> {
    void id;
    void versionId;
    throw new Error('Confirming a note’s place needs a PDF, which the demonstration does not have.');
  }

  /** As the core: a stale stamp refuses (Run 5 M2). */
  private expectMark(a: Annotation, expect: string | undefined): void {
    if (expect !== undefined && markStamp(a) !== expect) throw new Error('This mark was changed since, in another place, so nothing was done to it. Change it by hand if you still want to.');
  }

  async updateAnnotation(id: Id, patch: MarkPatch, expect?: string): Promise<void> {
    const d = this.dev;
    const priv = d.privateAnnotations.find((a) => a.id === id);
    if (priv) {
      this.expectMark(priv, expect);
      if (patch.audience && patch.audience.kind === 'project') {
        // Sharing publishes an explicit copy; the private one is replaced only once the copy is accepted.
        if (this.queue('annotation-add', id, { annotation: { ...patchedMark(priv, patch), audience: patch.audience } }, 'annotation shared with the project')) {
          d.privateAnnotations = d.privateAnnotations.filter((a) => a.id !== id);
        } else {
          this.notify('info', 'The note stays private on this computer.');
        }
      } else d.privateAnnotations = d.privateAnnotations.map((a) => (a.id === id ? patchedMark(a, patch) : a));
    } else {
      this.queue('annotation-update', id, { patch }, 'annotation edited');
    }
    this.changed();
  }

  async deleteAnnotation(id: Id, opts: { expect?: string; takenBack?: boolean } = {}): Promise<void> {
    const d = this.dev;
    const own = d.privateAnnotations.find((a) => a.id === id);
    if (own) {
      this.expectMark(own, opts.expect);
      this.removedMarks.set(id, opts.takenBack ? { ...own, takenBack: true } : own);
      d.privateAnnotations = d.privateAnnotations.filter((a) => a.id !== id);
    } else this.queue('annotation-delete', id, {}, 'annotation deleted');
    this.changed();
  }

  private readonly removedMarks = new Map<Id, Annotation>();
  async restoreAnnotation(id: Id, expect?: string): Promise<void> {
    const found = this.removedMarks.get(id);
    if (!found) {
      if (expect !== undefined && this.dev.privateAnnotations.some((a) => a.id === id)) throw new Error('This mark was changed since, in another place, so nothing was done to it. Change it by hand if you still want to.');
      throw new Error('A mark that was shared cannot be brought back in the demonstration.');
    }
    this.expectMark(found, expect);
    const { takenBack: _t, ...a } = found;
    this.removedMarks.delete(id);
    this.dev.privateAnnotations.push(a);
    this.changed();
  }

  async deletedMarks(workId: Id): Promise<Annotation[]> {
    return [...this.removedMarks.values()].filter((a) => a.workId === workId && !a.takenBack).reverse();
  }

  async replyAnnotation(id: Id, body: string): Promise<void> {
    this.queue('annotation-reply', id, { body }, 'reply on an annotation');
    this.changed();
  }

  // ------------------------------------------------------------ simulated AI

  async generateAi(workId: Id, request: AiRequest): Promise<{ ok: true; fragmentIds: Id[] } | { ok: false; reason: string }> {
    const d = this.dev;
    const snap = this.getSnapshot();
    const wv = snap.works.find((w) => w.work.id === workId);
    if (!wv) return { ok: false, reason: 'Not found or not shared with you.' };
    const projectPolicies = wv.projectIds.map((pid) => snap.projects.find((p) => p.id === pid)?.aiPolicy ?? 'local-only');
    // Strictest applicable rule: any project forbidding AI forbids it for this paper.
    if (projectPolicies.includes('disabled')) return { ok: false, reason: 'AI is disabled for a project containing this paper. No request was made.' };
    const opened = this.openDocument(workId);
    if ('error' in opened) return { ok: false, reason: opened.error };
    const reader = this.reader(workId);
    const neighbours = snap.works.filter((w) => w.work.id !== workId && w.projectIds.some((p) => wv.projectIds.includes(p))).slice(0, 4).map((w) => ({ id: w.work.id, title: w.work.title, abstract: w.work.abstract }));
    const result = generate(request, {
      doc: opened.doc, seed: AI_SEED[this.docOf(workId)], reader, readerId: d.memberId,
      ai: { aiEnabled: d.settings.aiEnabled && d.settings.aiMode !== 'disabled', mode: reader.mode, pieces: reader.pieces, showAiHighlights: reader.showAiHighlights },
      existing: d.ai.filter((f) => f.workId === workId), newId: () => this.id('ai'), now: this.now(), neighbours,
      projects: snap.projects.filter((p) => wv.projectIds.includes(p.id) || p.workspaceId === d.personal.workspace.id).map((p) => ({ id: p.id, name: p.name })),
    });
    if (!result.ok) {
      this.changed();
      return result;
    }
    d.ai.push(...result.fragments);
    if (request.kind === 'rebuild-hint') reader.pass3.hintsUsed++;
    if (result.notice) this.notify('info', result.notice);
    this.changed();
    return { ok: true, fragmentIds: result.fragments.map((f) => f.id) };
  }

  async decideFragment(id: Id, decision: AiFragment['decision'], editedText?: string): Promise<void> {
    const f = this.dev.ai.find((x) => x.id === id);
    if (!f) return;
    f.decision = decision;
    if (editedText !== undefined) f.text = editedText;
    if (f.kind === 'nugget' && (decision === 'accepted' || decision === 'edited')) {
      if (!this.dev.nuggets.some((n) => n.id === `ng-${f.id}`)) {
        this.dev.nuggets.push({ id: `ng-${f.id}`, workId: f.workId, kind: (f.meta?.nuggetKind as Nugget['kind']) ?? 'claim', text: f.text, quote: f.quote?.text ?? '', pieceId: f.pieceIds[0] ?? '', ownerId: this.dev.memberId, checked: f.checked, fragmentId: f.id, model: f.model });
      }
    }
    if (f.kind === 'link' && (decision === 'accepted' || decision === 'edited') && !this.dev.nuggetLinks?.some((l) => l.id === `nl-${f.id}`)) {
      this.dev.nuggetLinks = [...(this.dev.nuggetLinks ?? []), { id: `nl-${f.id}`, workId: f.workId, nuggetId: f.meta?.nuggetId === undefined ? null : String(f.meta.nuggetId), target: { kind: f.meta?.targetKind === 'project' ? 'project' : 'work', id: String(f.meta?.targetId) }, relation: f.meta?.relation as NuggetLink['relation'], there: '', text: f.text, remark: '', ownerId: this.dev.memberId, createdAt: this.now(), fragmentId: f.id, model: f.model }];
    }
    if (f.kind === 'open-problem' && (decision === 'accepted' || decision === 'edited')) {
      await this.saveProblem({ title: f.text, whyItMatters: String(f.meta?.why ?? ''), workId: f.workId, nuggetId: null });
    }
    this.changed();
  }

  async setFragmentChecked(id: Id, checked: boolean): Promise<void> {
    const f = this.dev.ai.find((x) => x.id === id);
    if (f) f.checked = checked;
    this.changed();
  }

  // ------------------------------------------------------------ knowledge

  async changeWikiPage(id: Id, { addTag, removeTag, ...change }: WikiPageChange): Promise<void> {
    const p = this.getSnapshot().wikiPages.find((x) => x.id === id);
    if (!p) throw new Error('This page is not there any more.');
    const tags = [...new Set([...p.tags.filter((t) => t !== removeTag), ...(addTag ? [addTag] : [])])];
    await this.saveWikiPage({ id, title: p.title, body: p.body, parentId: p.parentId, audience: p.audience, workspaceId: p.workspaceId, ...change, tags });
  }
  async saveWikiPage(input: WikiPageInput): Promise<Id> {
    const d = this.dev;
    const now = this.now();
    if (input.audience.kind === 'private') {
      const existing = d.personal.wiki.find((p) => p.id === input.id);
      if (existing) {
        if (input.was !== undefined && existing.body !== input.was && existing.body !== input.body) throw new Error('The page was changed in another place while this was written.');
        if (existing.body !== input.body) existing.history = [...existing.history, { at: existing.updatedAt, authorId: existing.updatedBy, body: existing.body }].slice(-20);
        Object.assign(existing, { title: input.title, body: input.body, tags: input.tags, parentId: input.parentId, updatedAt: now, updatedBy: d.memberId });
        this.changed();
        return existing.id;
      }
      const about = input.about;
      const had = about && d.personal.wiki.find((p) => p.about?.kind === about.kind && p.about.id === about.id);
      if (had) return had.id;
      const page: WikiPage = { id: input.id ?? this.id('wk'), workspaceId: d.personal.workspace.id, title: input.title, body: input.body, tags: input.tags, parentId: input.parentId, audience: input.audience, history: [], updatedAt: now, updatedBy: d.memberId, serverVersion: 0, ...(about ? { about: { ...about } } : {}) };
      d.personal.wiki.push(page);
      this.changed();
      return page.id;
    }
    const g = this.group;
    const existing = g?.wiki.find((p) => p.id === input.id);
    if (existing && g) {
      const rec = g.wikiRecords.records[existing.id];
      this.queue('wiki-edit', existing.id, { body: input.body, title: input.title, tags: input.tags }, `page “${input.title}”`, rec?.version ?? existing.serverVersion);
      this.changed();
      return existing.id;
    }
    const id = input.id ?? this.id('wk');
    const page: WikiPage = { id, workspaceId: this.s.server.workspace.id, title: input.title, body: '', tags: input.tags, parentId: input.parentId, audience: input.audience, history: [], updatedAt: now, updatedBy: d.memberId, serverVersion: 0 };
    this.queue('wiki-create', id, { page, body: input.body, title: input.title, tags: input.tags }, `new page “${input.title}”`);
    this.changed();
    return id;
  }

  async paperLinks(workIds: readonly Id[], similar: Similar): Promise<PaperLinks> {
    const { works, projects, settings } = this.getSnapshot();
    const here = new Map(works.map((w) => [w.work.id, w]));
    const asked = new Set(workIds);
    // Stored AI suggestions are AI content: hidden whenever AI is off for the reader or a project holding either paper (READ-MODE-05).
    const off = (id: Id) => here.get(id)!.projectIds.some((p) => projects.find((x) => x.id === p)?.aiPolicy === 'disabled');
    const edges = [...this.dev.personal.edges, ...(this.group?.edges ?? [])].filter((e) => here.has(e.from) && here.has(e.to) && (asked.has(e.from) || asked.has(e.to))
      && (e.kind !== 'similar' || similar === 'around' || (similar === 'among' && asked.has(e.from) && asked.has(e.to))) && (e.kind !== 'ai-suggested' || (settings.aiEnabled && settings.aiMode !== 'disabled' && !off(e.from) && !off(e.to))));
    // The demonstration knows the references of every paper that cites one.
    return { edges, listed: [...new Set(edges.filter((e) => e.kind === 'cites' && asked.has(e.from)).map((e) => e.from))] };
  }

  /** The rules of the application, on the demonstration's papers. */
  async triage(workIds: readonly Id[]): Promise<TriageView> {
    const { works, projects, problems, tags, settings } = this.getSnapshot();
    const names = new Map(tags.map((t) => [t.id, t.name]));
    const topics = (w: (typeof works)[number]) => [...w.work.topics, ...w.work.tags.flatMap((t) => names.get(t) ?? [])];
    const read = works.filter((w) => ['read', 'skimmed', 'reading', 'reference'].includes(w.reader?.status ?? 'unread'));
    const interests = new Interests([
      ...read.map((w) => ({ kind: 'read' as const, id: w.work.id, title: w.work.title, text: w.work.abstract, topics: topics(w), authors: w.work.authors })),
      ...projects.map((p) => ({ kind: 'project' as const, id: p.id, title: p.name, text: `${p.description} ${p.goal}`, topics: [], authors: [] })),
      ...problems.map((p) => ({ kind: 'problem' as const, id: p.id, title: p.title, text: p.whyItMatters, topics: [], authors: [] })),
    ]);
    const { edges } = await this.paperLinks(workIds, 'no');
    const d = settings.pass1Defaults;
    const { ranked, ...hidden } = triage(works.filter((w) => workIds.includes(w.work.id)).map((w) => ({
      id: w.work.id, title: w.work.title, abstract: w.work.abstract, topics: topics(w), authors: w.work.authors, citations: w.work.citationCount,
      links: edges.flatMap((e): { to: Id; how: 'cites' | 'cited' }[] => (e.kind !== 'cites' ? [] : e.from === w.work.id ? [{ to: e.to, how: 'cites' }] : e.to === w.work.id ? [{ to: e.from, how: 'cited' }] : [])),
    })), interests, { cut: d.topFew, far: d.outsideInterests, below: d.randomBelowCut, random: () => 0 });
    return { ranked: ranked.map(({ id, ...r }) => ({ workId: id, ...r })), cut: d.topFew, ...hidden, asked: { far: d.outsideInterests, below: d.randomBelowCut }, against: { read: read.length, projects: projects.length, problems: problems.length } };
  }

  async surveyLibrary(workIds: readonly Id[]): Promise<SurveyView> {
    const { works } = this.getSnapshot();
    const { edges } = await this.paperLinks(workIds, 'no');
    const of = (id: Id): SurveyPaper | undefined => {
      const w = works.find((x) => x.work.id === id)?.work;
      return w && { id, cites: edges.filter((e) => e.kind === 'cites' && e.from === id).map((e) => e.to), authors: w.authors.flatMap((a) => { const k = person(a); return k ? [{ id: k, name: `${a.given} ${a.family}` }] : []; }), venue: w.venue ? { id: w.venue, name: w.venue } : null };
    };
    const s = survey(workIds.flatMap((id) => of(id) ?? []), of);
    const n = ({ papers, ...x }: { id: string; name: string; papers: Id[] }) => ({ ...x, papers: papers.length });
    return { shared: s.shared.map((x) => ({ id: x.id, title: works.find((w) => w.work.id === x.id)!.work.title, by: x.by.length })), waiting: 0, authors: s.authors.map(n), venues: s.venues.map(n) };
  }

  async readWikiRevision(pageId: Id, index: number): Promise<string> {
    const page = this.getSnapshot().wikiPages.find((p) => p.id === pageId);
    const h = page?.history[index];
    if (!h) throw new Error('That version is not kept.');
    return h.body;
  }

  async renameWikiPage(id: Id, title: string): Promise<void> {
    const snap = this.getSnapshot();
    const page = snap.wikiPages.find((p) => p.id === id);
    if (!page) return;
    const links = renameLinks(snap.wikiPages, id, title);
    const changed = links.filter((c) => c.id !== id);
    if (page.audience.kind === 'private') {
      const p = this.dev.personal.wiki.find((x) => x.id === id);
      if (p) { p.title = title; p.body = links.find((c) => c.id === id)?.body ?? p.body; }
    } else this.queue('wiki-rename', id, { title }, `renamed “${page.title}” to “${title}”`);
    for (const c of changed) await this.saveWikiPage({ id: c.id, title: c.title, body: c.body, tags: c.tags, parentId: c.parentId, audience: c.audience, workspaceId: c.workspaceId });
    this.notify('success', `Renamed. ${changed.length} page${changed.length === 1 ? '' : 's'} linking to it ${changed.length === 1 ? 'was' : 'were'} updated.`);
    this.changed();
  }

  async deleteWikiPage(id: Id): Promise<void> {
    const d = this.dev;
    const own = d.personal.wiki.find((p) => p.id === id);
    if (own) {
      for (const p of d.personal.wiki) if (p.parentId === id) p.parentId = own.parentId;
      d.personal.wiki = d.personal.wiki.filter((p) => p.id !== id);
      d.personal.deletedWiki = [{ ...own, updatedAt: this.now() }, ...(d.personal.deletedWiki ?? [])];
    } else {
      const rec = this.group?.wikiRecords.records[id];
      this.queue('wiki-delete', id, {}, 'page deleted (recoverable)', rec?.version ?? 0);
      this.notify('info', 'Page deleted. Members can restore it from Sync > Deleted items.');
    }
    this.changed();
  }

  async linkIdea(id: Id, change: IdeaLinks): Promise<void> {
    const idea = this.getSnapshot().ideas.find((i) => i.id === id);
    if (!idea) throw new Error('Unknown idea.');
    await this.saveIdea({ id, ...linkedAfter(idea, change) });
  }
  async saveIdea(idea: Partial<Idea>): Promise<Id> {
    const d = this.dev;
    const snap = this.getSnapshot();
    const existing = snap.ideas.find((i) => i.id === idea.id);
    const title = idea.title ?? existing?.title ?? '';
    if (!title.trim()) throw new Error('An idea needs a title.');
    const fields = { ...emptyFields(), ...(existing?.fields ?? {}), ...(idea.fields ?? {}) };
    const full: Idea = {
      id: idea.id ?? this.id('idea'), title, status: idea.status ?? existing?.status ?? 'proposed', projectId: idea.projectId !== undefined ? idea.projectId : (existing?.projectId ?? null),
      ownerId: existing?.ownerId ?? d.memberId, contributors: idea.contributors ?? existing?.contributors ?? [], fromProblemId: idea.fromProblemId ?? existing?.fromProblemId ?? null,
      linkedWorkIds: idea.linkedWorkIds ?? existing?.linkedWorkIds ?? [], nuggetIds: idea.nuggetIds ?? existing?.nuggetIds ?? [], updatedAt: this.now(),
      fields, ...noveltyAfter(existing, { title, fields }, idea.noveltyVerified, this.now()),
    };
    const personal = !full.projectId || d.personal.projects.some((p) => p.id === full.projectId);
    if (personal) {
      d.personal.ideas = d.personal.ideas.some((i) => i.id === full.id) ? d.personal.ideas.map((i) => (i.id === full.id ? full : i)) : [...d.personal.ideas, full];
    } else this.queue('idea-save', full.id, { item: full, projectId: full.projectId, prev: existing ?? null }, `idea “${full.title}”`);
    this.changed();
    return full.id;
  }

  async setIdeaStatus(id: Id, status: IdeaStatus): Promise<void> {
    const idea = this.getSnapshot().ideas.find((i) => i.id === id);
    if (idea) await this.saveIdea({ ...idea, status });
  }

  async setIdeaField(id: Id, field: IdeaField, value: string): Promise<void> {
    const idea = this.getSnapshot().ideas.find((i) => i.id === id);
    if (idea) await this.saveIdea({ ...idea, fields: { ...idea.fields, [field]: value } });
  }

  async deleteIdea(id: Id): Promise<void> {
    const p = this.dev.personal;
    const idea = p.ideas.find((i) => i.id === id);
    p.ideas = p.ideas.filter((i) => i.id !== id);
    if (idea?.fromProblemId && !this.getSnapshot().ideas.some((i) => i.id !== id && i.fromProblemId === idea.fromProblemId)) p.problems = p.problems.map((x) => (x.id === idea.fromProblemId && x.status === 'promoted' ? { ...x, status: 'open' } : x));
    this.changed();
  }

  async saveTable(t: TableInput): Promise<Id> {
    const table: ComparisonTable = { ...t, id: this.id('table'), title: t.title.trim(), ownerId: this.dev.memberId, cells: {}, createdAt: this.now(), updatedAt: this.now() };
    const problem = tableProblem(table);
    if (problem) throw new Error(problem);
    this.dev.tables = [...(this.dev.tables ?? []), table];
    this.changed();
    return table.id;
  }

  /** The rules are the ones of the real core: both ask the same functions (review M38-04). */
  private putTable(id: Id, next: (t: ComparisonTable) => ComparisonTable | string): void {
    const was = (this.dev.tables ?? []).find((x) => x.id === id);
    if (!was) throw new Error('Unknown table.');
    const table = next(was);
    const problem = typeof table === 'string' ? table : tableProblem(table, was.workIds.length);
    if (typeof table === 'string' || problem) throw new Error(problem!);
    this.dev.tables = this.dev.tables!.map((x) => (x.id === id ? { ...table, updatedAt: this.now() } : x));
    this.changed();
  }
  async changeTable(id: Id, change: TableChange): Promise<void> { this.putTable(id, (t) => changeTable(t, change)); }
  async saveTableCell(tableId: Id, workId: Id, columnId: Id, change: CellChange): Promise<void> {
    this.putTable(tableId, (t) => changeCell(t, workId, columnId, change, new Map(this.getSnapshot().nuggets.map((n) => [n.id, n]))));
  }
  /** As the real core: the page made from the demonstration's data (Run 4 W9). */
  async generatedPage(of: PageOf): Promise<GeneratedPage | null> {
    const snap = this.getSnapshot();
    // As the real core: every page of theirs about it, the oldest first (review R4-2-03). Merges are not followed here.
    const mine = snap.wikiPages.filter((p) => p.about?.kind === of.kind && p.about.id === of.id).sort((a, b) => (a.id < b.id ? -1 : 1));
    const own = mine[0]?.id ?? null;
    const alsoOwn = mine.slice(1).map((p) => p.id);
    if (of.kind === 'project') {
      const project = snap.projects.find((p) => p.id === of.id);
      if (!project) return null;
      const papers = snap.works.filter((w) => w.projectIds.includes(project.id));
      const ids = new Set(papers.map((w) => w.work.id));
      return projectPage({
        project, own, alsoOwn,
        papers: papers.map((w) => ({ id: w.work.id, title: w.work.title, status: w.reader?.status ?? 'unread', marks: snap.annotations.filter((a) => a.workId === w.work.id && !a.removedBy).length })),
        ideas: snap.ideas.filter((i) => i.projectId === project.id),
        problems: snap.problems.filter((x) => x.projectId === project.id),
        pages: pagesOnPapers(snap.wikiPages, ids).filter((p) => !mine.includes(p)),
      });
    }
    const here = snap.works.find((w) => w.work.id === of.id);
    if (!here) return null;
    const named = (id: Id) => { const w = snap.works.find((x) => x.work.id === id); return w ? [{ id, title: w.work.title }] : []; };
    const cites = (await this.paperLinks([of.id], 'no')).edges.filter((e) => e.kind === 'cites');
    return paperPage({
      work: here.work, reader: here.reader, own, alsoOwn,
      marks: snap.annotations.filter((a) => a.workId === of.id),
      ownKinds: snap.settings.markKinds,
      nuggets: snap.nuggets.filter((n) => n.workId === of.id),
      cites: [...new Set(cites.filter((e) => e.from === of.id).map((e) => e.to))].flatMap(named),
      citedBy: [...new Set(cites.filter((e) => e.to === of.id).map((e) => e.from))].flatMap(named),
      library: snap.works.filter((w) => !w.group).map((w) => w.work),
      mentions: pagesOnPapers(snap.wikiPages, new Set([of.id])).filter((p) => !mine.includes(p)),
      projects: snap.projects.filter((p) => here.projectIds.includes(p.id)),
    });
  }

  async remarks(workIds: readonly Id[]): Promise<Annotation[]> {
    const { annotations, me } = this.getSnapshot();
    return annotations.filter((a) => workIds.includes(a.workId) && a.authorId === me.id && a.body.trim() !== '');
  }

  async deleteTable(id: Id): Promise<void> {
    this.dev.tables = (this.dev.tables ?? []).filter((t) => t.id !== id);
    this.changed();
  }

  async saveProblem(p: Partial<OpenProblem> & { title: string }): Promise<Id> {
    const d = this.dev;
    const existing = this.getSnapshot().problems.find((x) => x.id === p.id);
    const full: OpenProblem = { id: p.id ?? this.id('op'), title: p.title, whyItMatters: p.whyItMatters ?? existing?.whyItMatters ?? '', nuggetId: p.nuggetId ?? existing?.nuggetId ?? null, workId: p.workId ?? existing?.workId ?? null, projectId: p.projectId !== undefined ? p.projectId : (existing?.projectId ?? null), ownerId: existing?.ownerId ?? d.memberId, status: p.status ?? existing?.status ?? 'open' };
    const personal = !full.projectId || d.personal.projects.some((x) => x.id === full.projectId);
    if (personal) d.personal.problems = d.personal.problems.some((x) => x.id === full.id) ? d.personal.problems.map((x) => (x.id === full.id ? full : x)) : [...d.personal.problems, full];
    else this.queue('problem-save', full.id, { item: full, projectId: full.projectId, prev: existing ?? null }, `open problem “${full.title}”`);
    this.changed();
    return full.id;
  }

  async promoteProblem(problemId: Id): Promise<Id> {
    const pr = this.getSnapshot().problems.find((p) => p.id === problemId);
    if (!pr) return '';
    const id = await this.saveIdea({
      title: pr.title, projectId: pr.projectId, fromProblemId: pr.id, linkedWorkIds: pr.workId ? [pr.workId] : [], nuggetIds: pr.nuggetId ? [pr.nuggetId] : [],
      fields: { ...emptyFields(), problem: pr.title, motivation: pr.whyItMatters },
    });
    await this.saveProblem({ ...pr, status: 'promoted' });
    this.notify('success', 'Idea created from the open problem. Its source paper and reasoning were carried over.');
    this.changed();
    return id;
  }

  async removeProblem(id: Id): Promise<void> {
    this.dev.personal.problems = this.dev.personal.problems.filter((p) => p.id !== id);
    this.changed();
  }

  async updateNugget(id: Id, patch: Partial<Pick<Nugget, 'text' | 'kind'>>): Promise<void> {
    this.dev.nuggets = this.dev.nuggets.map(({ model, ...n }) => (n.id === id ? { ...n, ...patch, ...(model && !patch.text ? { model } : {}) } : { ...n, ...(model ? { model } : {}) }));
    this.changed();
  }

  async removeNugget(id: Id): Promise<void> {
    this.dev.nuggets = this.dev.nuggets.filter((n) => n.id !== id);
    this.dev.nuggetLinks = (this.dev.nuggetLinks ?? []).filter((l) => l.nuggetId !== id);
    this.dev.tables = (this.dev.tables ?? []).map((t) => withoutNugget(t, id));
    this.dev.ai = this.dev.ai.map((f) => (id === `ng-${f.id}` ? { ...f, decision: 'rejected' } : f));
    this.changed();
  }

  async saveLink(l: NewLink): Promise<Id> {
    const id = l.id ?? this.id('nl');
    const all = this.dev.nuggetLinks ?? [];
    const n = this.dev.nuggets.find((x) => x.id === l.nuggetId);
    this.dev.nuggetLinks = all.some((x) => x.id === id) ? all.map((x) => (x.id === id ? { ...x, remark: l.remark } : x)) : [...all, { ...l, id, workId: n?.workId ?? '', text: '', ownerId: this.dev.memberId, createdAt: this.now() }];
    this.changed();
    return id;
  }

  async compareWith(c: NewComparison): Promise<Id> {
    const id = this.id('nl');
    this.dev.nuggetLinks = [...(this.dev.nuggetLinks ?? []), { id, workId: c.workId, nuggetId: null, here: { text: c.here }, target: { kind: 'work', id: c.otherId }, relation: c.relation, there: c.there, remark: c.remark, text: '', ownerId: this.dev.memberId, createdAt: this.now() }];
    this.changed();
    return id;
  }

  async changeRelation(linkId: Id, relation: NuggetLink['relation']): Promise<void> {
    this.dev.nuggetLinks = (this.dev.nuggetLinks ?? []).map((l) => (l.id === linkId ? { ...l, relation } : l));
    this.changed();
  }

  async removeLink(id: Id): Promise<void> {
    this.dev.nuggetLinks = (this.dev.nuggetLinks ?? []).filter((l) => l.id !== id);
    this.dev.ai = this.dev.ai.map((f) => (id === `nl-${f.id}` ? { ...f, decision: 'rejected' } : f));
    this.changed();
  }

  async saveNugget(n: NewNugget): Promise<Id> {
    const id = this.id('ng');
    this.dev.nuggets.push({ ...n, id, ownerId: this.dev.memberId });
    this.changed();
    return id;
  }

  // ------------------------------------------------------------ group work

  async postDiscussion(input: { projectId: Id; workId: Id | null; title: string; body: string }): Promise<Id> {
    const id = this.id('disc');
    this.queue('discussion-post', id, { discussion: { id, projectId: input.projectId, workId: input.workId, title: input.title, resolved: false, messages: [{ id: this.id('dm'), authorId: this.dev.memberId, body: input.body, createdAt: this.now() }] }, projectId: input.projectId }, `“${input.title}”`);
    this.changed();
    return id;
  }

  async replyDiscussion(id: Id, body: string): Promise<void> {
    this.queue('discussion-reply', id, { body }, 'reply');
    this.changed();
  }

  async scheduleSession(input: Omit<ReadingSession, 'id' | 'state'>): Promise<Id> {
    const id = this.id('rs');
    this.queue('session-add', id, { session: { ...input, id, state: 'upcoming' }, projectId: input.projectId }, 'reading session');
    this.changed();
    return id;
  }

  async publishHandout(workId: Id, projectId: Id, body: string): Promise<Id> {
    const title = `Handout: ${this.getSnapshot().works.find((w) => w.work.id === workId)?.work.title.split(':')[0] ?? 'paper'}`;
    const id = await this.saveWikiPage({ title, body, tags: ['handout'], parentId: null, audience: { kind: 'project', projectId }, workspaceId: this.s.server.workspace.id });
    this.notify('success', 'Handout published to the project wiki. The next reader in the group starts from it.');
    return id;
  }

  // ------------------------------------------------------------ sharing and access

  async shareFile(req: ShareFileRequest): Promise<{ outcome: 'file' | 'link-only' | 'blocked' | 'needs-confirmation'; explanation: string }> {
    const d = this.dev;
    const g = this.group;
    const project = g?.projects.find((p) => p.id === req.projectId);
    const snapWork = this.getSnapshot().works.find((w) => w.versions.some((v) => v.version.id === req.versionId));
    const version = g?.versions.find((v) => v.id === req.versionId) ?? d.personal.versions.find((v) => v.id === req.versionId);
    if (!g || !project || !version) return { outcome: 'blocked', explanation: 'Choose a shared project in the group workspace.' };
    const allowed = authorize(policyWorld(g), { memberId: d.memberId, deviceId: d.deviceId }, 'grant-file', { kind: 'project', id: project.id });
    if (!allowed.allow) {
      this.notify('error', `Not shared: ${allowed.reason}`);
      this.changed();
      return { outcome: 'blocked', explanation: allowed.reason };
    }
    const audience = project.visibility === 'group' ? 'group' : 'selected';
    // D-46: the administrator's policy and the uploader's confirmation are inputs; the server checks them again.
    const decision = decideFileSharing({ basis: req.basis, licence: req.licence, audience, unpublished: snapWork?.work.status === 'unpublished', institutionApprovedExternalStore: false, projectPolicy: project.fileSharing, uploaderConfirmed: req.confirmed === true });
    if (decision.share === 'blocked' || decision.share === 'needs-confirmation') {
      this.notify('warning', decision.explanation);
      this.changed();
      return { outcome: decision.share, explanation: decision.explanation };
    }
    const grant: FileGrant = {
      id: this.id('g'), versionId: req.versionId, projectId: req.projectId, state: decision.share === 'file' ? 'shared' : 'link-only', rightsBasis: req.basis, licence: req.licence, approvedBy: d.memberId, approvedAt: this.now(), note: req.note,
      decidedOn: { policy: project.fileSharing ?? 'none', audience, uploaderConfirmed: req.confirmed === true },
    };
    if (decision.share === 'link-only') {
      this.queue('grant-add', grant.id, { grant, projectId: req.projectId }, `source link for “${snapWork?.work.title.slice(0, 40)}” (no file uploaded)`);
      this.changed();
      return { outcome: 'link-only', explanation: decision.explanation };
    }
    // Bytes can only be uploaded from a computer that holds them.
    if (!d.sync.downloaded.includes(version.id) && !(d.sync.localOnly ?? []).includes(version.id) && !d.personal.versions.some((v) => v.id === version.id)) {
      const msg = 'This file is not on this computer, so it cannot be uploaded from here. Download it first, or share from the computer that has it.';
      this.notify('error', msg);
      this.changed();
      return { outcome: 'blocked', explanation: msg };
    }
    // The version record must exist on the server before bytes are published.
    if (!g.versions.some((v) => v.id === version.id) && snapWork) {
      this.s.server.versions.push(version);
      if (d.cache) d.cache.versions.push(version);
    }
    const already = this.s.server.grants.some((x) => x.versionId === version.id && x.state === 'shared');
    const s = this.s.server.storage;
    if (!already && s.usedMb + s.reservedMb + version.sizeMb > s.limitMb) {
      const msg = 'Upload paused: the group server’s storage limit is reached. Your file is kept on this computer and will be sent when space is available.';
      this.notify('error', msg);
      this.changed();
      return { outcome: 'blocked', explanation: msg };
    }
    const op: GroupOp = { opId: this.id('op'), kind: 'grant-add', recordKind: 'grant', recordId: grant.id, baseVersion: 0, summary: `“${snapWork?.work.title.slice(0, 40)}” ${version.label} with ${project.name} (${req.licence})`, createdAt: this.now(), payload: { grant, projectId: req.projectId }, state: already ? 'pending' : 'sending', by: d.memberId, deviceId: d.deviceId };
    d.sync.outbox.push(op);
    if (already) {
      if (d.online) this.pushPull();
    } else {
      // Reserve quota before the upload starts; release it when publication completes or fails.
      this.s.server.storage = { ...s, reservedMb: +(s.reservedMb + version.sizeMb).toFixed(1) };
      d.sync.transfers.push({ id: this.id('tr'), label: snapWork?.work.title ?? version.fileName, direction: 'upload', versionId: version.id, totalMb: version.sizeMb, doneMb: 0, state: d.online ? 'running' : 'paused', error: d.online ? undefined : 'Waiting for the network. Parts already sent are kept.' });
    }
    this.changed();
    return { outcome: 'file', explanation: decision.explanation };
  }

  async withdrawGrant(grantId: Id): Promise<void> {
    this.queue('grant-withdraw', grantId, {}, 'file sharing withdrawn');
    this.notify('info', 'Sharing withdrawn. Members can no longer download it; copies already downloaded cannot be recalled.');
    this.changed();
  }

  async inviteMember(input: { email: string; role: Role; projectIds: Id[] }): Promise<Id> {
    const id = this.id('inv');
    const expires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    this.queue('member-invite', id, { invitation: { id, workspaceId: this.s.server.workspace.id, intendedEmail: input.email.trim(), role: input.role, projectIds: input.projectIds, expiresAt: expires, state: 'pending', createdBy: this.dev.memberId } }, `invited ${input.email} as ${input.role}`);
    this.notify('success', `Invitation created for ${input.email}. It is single-use, expires in 7 days and only works for that identity (simulated; no e-mail was sent).`);
    this.changed();
    return id;
  }

  async revokeInvitation(id: Id): Promise<void> {
    this.queue('invite-revoke', id, {}, 'invitation revoked');
    this.changed();
  }

  async setMemberRole(memberId: Id, role: Role): Promise<void> {
    this.queue('member-role', memberId, { role }, `role changed to ${role}`);
    this.changed();
  }

  async removeMember(memberId: Id): Promise<void> {
    this.queue('member-remove', memberId, {}, 'member removed');
    this.notify('info', 'Member removed. The server refuses them immediately; their devices lock shared content at next contact.');
    this.changed();
  }

  async revokeDevice(memberId: Id, deviceId: Id): Promise<void> {
    this.queue('device-revoke', memberId, { deviceId }, `device revoked`);
    this.notify('info', 'Device revoked. It can no longer sync; it locks shared content at its next contact. Copies already on it cannot be recalled while it stays offline.');
    this.changed();
  }

  async setProjectOverride(projectId: Id, memberId: Id, role: Role | null): Promise<void> {
    this.queue('project-override', projectId, { memberId, role }, role ? `project role ${role}` : 'project role override removed');
    this.changed();
  }

  // ------------------------------------------------------------ synchronization

  async addSyncRule(rule: Omit<SyncRule, 'id'>): Promise<void> {
    const d = this.dev;
    const same = (r: SyncRule) => JSON.stringify(r.scope) === JSON.stringify(rule.scope);
    d.sync.settings.rules = [...d.sync.settings.rules.filter((r) => !same(r)), { ...rule, id: this.id('r') }];
    if (d.online) this.autoDownload(d);
    this.evictUnneeded(d);
    this.changed();
  }

  async removeSyncRule(id: Id): Promise<void> {
    const d = this.dev;
    d.sync.settings.rules = d.sync.settings.rules.filter((r) => r.id !== id);
    this.evictUnneeded(d);
    this.changed();
  }

  /** Narrowing evicts clean cached files only; nothing on the server and no unsent work is removed. */
  private evictUnneeded(d: DeviceState): void {
    this.snap = null;
    const snap = this.buildSnapshot();
    const keep = new Set<Id>();
    for (const w of snap.works) if (w.sync.residency === 'offline' || w.reader?.status === 'reading') w.versions.forEach((v) => keep.add(v.version.id));
    const before = d.sync.downloaded.length;
    d.sync.downloaded = d.sync.downloaded.filter((v) => keep.has(v) || d.personal.versions.some((p) => p.id === v));
    const evicted = before - d.sync.downloaded.length;
    if (evicted) this.notify('info', `${evicted} cached file${evicted > 1 ? 's were' : ' was'} removed from this computer. They stay on the group server and open on demand.`);
  }

  async setContentClass(cls: ContentClass, on: boolean): Promise<void> {
    this.dev.sync.settings.contentClasses[cls] = on;
    if (on && this.dev.online) this.autoDownload(this.dev);
    this.changed();
  }

  async setSyncFrequency(f: SyncSettings['frequency'], intervalMinutes?: number): Promise<void> {
    this.dev.sync.settings.frequency = f;
    if (intervalMinutes) this.dev.sync.settings.intervalMinutes = intervalMinutes;
    this.changed();
  }

  async syncNow(): Promise<void> {
    if (!this.dev.online) {
      this.notify('warning', 'You are offline. Changes stay queued on this computer.');
    } else {
      const n = this.dev.sync.outbox.length;
      this.pushPull();
      if (!this.dev.sync.locked.workspaceIds.length) this.notify('success', n ? `Synchronized: ${n} change${n > 1 ? 's' : ''} sent, latest changes received.` : 'Synchronized. Up to date.');
    }
    this.changed();
  }

  async resolveConflict(id: Id, choice: 'mine' | 'theirs' | 'both'): Promise<void> {
    const d = this.dev;
    const c = d.sync.conflicts.find((x) => x.id === id);
    if (!c) return;
    if (d.sync.locked.workspaceIds.length > 0 || !this.group) {
      this.notify('error', 'This computer no longer has access to the group, so the conflict cannot be resolved here.');
      return;
    }
    d.sync.conflicts = d.sync.conflicts.filter((x) => x.id !== id);
    const page = this.group?.wiki.find((p) => p.id === c.recordId);
    const keepPrivateCopy = () => {
      // Nothing is discarded silently: the losing text becomes a private page on this computer.
      const d2 = this.dev;
      const title = `Conflict copy: ${c.title} (${this.now().slice(0, 10)})`;
      d2.personal.wiki.push({ id: this.id('wk'), workspaceId: d2.personal.workspace.id, title, body: c.mine, tags: ['conflict-copy'], parentId: null, audience: { kind: 'private' }, history: [], updatedAt: this.now(), updatedBy: d2.memberId, serverVersion: 0 });
      return title;
    };
    if (choice === 'theirs' && c.kind !== 'edit-after-delete') {
      const t = keepPrivateCopy();
      this.notify('info', `Kept their version. Your text was saved as the private page “${t}”.`);
    } else if (page) {
      const rec = this.group!.wikiRecords.records[c.recordId];
      const body = choice === 'mine' ? c.mine : choice === 'both' ? `${c.theirs}\n\n---\n*Conflict copy kept from your offline edit:*\n\n${c.mine}` : c.theirs;
      if (c.kind === 'edit-after-delete' && choice === 'theirs') {
        const t = keepPrivateCopy();
        this.notify('info', `The deletion stands. Your edit was saved as the private page “${t}”.`);
      } else {
        this.queue('wiki-edit', c.recordId, { body, title: page.title, tags: page.tags }, `resolved conflict on “${page.title}”`, rec?.version ?? 0);
        this.notify('success', c.kind === 'edit-after-delete' ? 'The page was restored with your edit, by your explicit choice.' : 'Conflict resolved.');
      }
    }
    this.changed();
  }

  async restoreDeleted(id: Id): Promise<void> {
    const rec = this.group?.wikiRecords.records[id];
    const page = this.group?.wiki.find((p) => p.id === id);
    if (!rec || !page) return;
    const lastLive = [...rec.history].reverse().find((h) => !h.deleted);
    this.queue('wiki-edit', id, { body: lastLive?.body ?? rec.body, title: page.title, tags: page.tags }, `restored “${page.title}”`, rec.version);
    this.notify('success', `Restored “${page.title}”.`);
    this.changed();
  }

  async retryTransfer(id: Id): Promise<void> {
    const t = this.dev.sync.transfers.find((x) => x.id === id);
    if (t) {
      t.state = this.dev.online ? 'running' : 'paused';
      t.error = this.dev.online ? undefined : 'Waiting for the network. Parts already sent are kept.';
    }
    this.changed();
  }

  async downloadVersion(versionId: Id): Promise<void> {
    const d = this.dev;
    const snap = this.getSnapshot();
    const wv = snap.works.find((w) => w.versions.some((v) => v.version.id === versionId));
    const v = wv?.versions.find((x) => x.version.id === versionId);
    if (!wv || !v?.fileAvailable) {
      this.notify('error', 'This file is not shared with your projects.');
    } else if (!d.online) {
      this.notify('warning', 'Offline: the download will start when you reconnect.');
    } else if (wv.projectIds.some((pid) => snap.projects.find((p) => p.id === pid)?.onlineOnly)) {
      this.notify('warning', 'This project is online-only: files open on demand and are not kept on this computer.');
    } else if (wv.sync.residency === 'online-only') {
      this.notify('warning', 'This paper is set to online only: its files open with a connection and are not kept. Change its setting on the Sync screen to keep a copy.');
    } else if (d.sync.deviceFreeMb < v.version.sizeMb) {
      this.notify('error', 'Not enough disk space on this computer. Free some space or keep it on demand.');
    } else if (!v.downloaded && !d.sync.transfers.some((t) => t.versionId === versionId && t.state === 'running')) {
      d.sync.transfers.push({ id: this.id('tr'), label: wv.work.title, direction: 'download', versionId, totalMb: v.version.sizeMb, doneMb: 0, state: 'running' });
    }
    this.changed();
  }

  async evictVersion(versionId: Id): Promise<void> {
    const d = this.dev;
    if (d.personal.versions.some((v) => v.id === versionId)) {
      this.notify('warning', 'Personal files are stored only on this computer and cannot be evicted.');
    } else if ((d.sync.localOnly ?? []).includes(versionId)) {
      this.notify('warning', 'This is the only copy: the file is on this computer and not shared, so it is not removed.');
    } else {
      d.sync.downloaded = d.sync.downloaded.filter((v) => v !== versionId);
      this.notify('info', 'Removed the local copy. It stays on the group server and opens on demand.');
    }
    this.changed();
  }

  /** Another member (Chandra, on another device) edits a page this device may have edited offline. */
  async simulateRemoteEdit(): Promise<void> {
    const d = this.dev;
    const pending = d.sync.outbox.find((o) => o.kind === 'wiki-edit');
    const target = pending?.recordId ?? 'wk-admission';
    const rec = this.s.server.wikiRecords.records[target];
    if (!rec) return;
    const by = d.memberId === 'm-chandra' ? 'm-ben' : 'm-chandra';
    const body = `${rec.body.trimEnd()}\n\n> Note from ${by === 'm-chandra' ? 'Chandra' : 'Ben'}: added on another device while you were working.\n`;
    const r = applyGroupOp(this.s.server, { opId: this.id('op'), kind: 'wiki-edit', recordKind: 'wiki', recordId: target, baseVersion: rec.version, summary: 'remote edit', createdAt: this.now(), payload: { body }, state: 'pending', by, deviceId: by === 'm-chandra' ? 'dev-chandra-laptop' : 'dev-ben-laptop' });
    this.s.server = r.data;
    this.notify('info', `Simulated: ${by === 'm-chandra' ? 'Chandra' : 'Ben'} edited “${this.s.server.wiki.find((p) => p.id === target)?.title}” on another device.`);
    if (d.online && d.sync.settings.frequency === 'automatic') this.pushPull();
    this.changed();
  }

  async simulateTransferInterruption(): Promise<void> {
    const t = this.dev.sync.transfers.find((x) => x.state === 'running');
    if (!t) {
      this.notify('info', 'No transfer is running. Share a file or download one first.');
    } else {
      t.state = 'failed';
      t.error = `Connection lost at ${t.doneMb.toFixed(1)} of ${t.totalMb} MB. Parts received so far are kept; Retry resumes from there. The file is not published until it is complete and verified.`;
    }
    this.changed();
  }

  /** Replay the last accepted operation as if its acknowledgement was lost (P0-3 idempotency). */
  async simulateLostAck(): Promise<string> {
    const applied = Object.entries(this.s.server.wikiRecords.applied);
    const last = applied[applied.length - 1];
    if (!last) {
      this.notify('info', 'Edit a shared wiki page first, then replay it.');
      this.changed();
      return 'none';
    }
    const [opId, entry] = last;
    const rec = Object.values(this.s.server.wikiRecords.records).find((r) => r.history.length >= 0 && entry.result.status === 'accepted' && r.version >= (entry.result as { version: number }).version);
    const before = this.s.server.wikiRecords.seq;
    // Replaying the identical operation returns the stored result without a second effect.
    const body = rec ? (JSON.parse(entry.payloadKey)[3] as string | null) : null;
    const res = applyOp(this.s.server.wikiRecords, { opId, by: entry.by, recordId: JSON.parse(entry.payloadKey)[1], baseVersion: JSON.parse(entry.payloadKey)[2], kind: JSON.parse(entry.payloadKey)[0], body: body ?? '' } as never, true);
    const same = res.state.seq === before;
    this.notify(same ? 'success' : 'error', same ? `Replayed operation ${opId.slice(0, 12)}…: the server returned the stored result (${res.result.status}); no second change was made.` : 'Replay changed the server state: this would be a defect.');
    this.changed();
    return res.result.status;
  }

  // ------------------------------------------------------------ discovery (simulated providers)

  async discover(seedIds: Id[], relations: ExternalWork['relation'][]): Promise<{ results: ExternalWork[]; page: number; pages: number; provider: string }> {
    if (!this.dev.online) throw new Error('Discover needs a network connection. The Local scope works offline.');
    const imported = new Set(this.s.server.importedExternal);
    const snap = this.getSnapshot();
    const known = new Set(snap.works.map((w) => w.work.id));
    const base = EXTERNAL.filter((e) => !imported.has(e.id)).map((e) => ({ ...e, duplicateOf: e.duplicateOf && known.has(e.duplicateOf) ? e.duplicateOf : null }));
    const main = base.filter((e) => relations.includes(e.relation) && (seedIds.length === 0 || e.connectsTo.some((c) => seedIds.includes(c)))).sort((a, b) => b.score - a.score);
    // The echo-chamber guards are always returned and cannot be hidden silently (READ-TRI-03).
    const guards = base.filter((e) => e.relation === 'outside-interests' || e.relation === 'random-below-cut');
    const results = [...main.filter((e) => e.relation !== 'outside-interests' && e.relation !== 'random-below-cut'), ...guards];
    return { results, page: 1, pages: Math.max(1, Math.ceil(results.length / 8)), provider: 'OpenAlex and Crossref (simulated, no network)' };
  }

  async importDiscovered(ids: Id[], destination: { projectId: Id; collectionId: Id | null }): Promise<Id[]> {
    const items: ImportPreviewItem[] = EXTERNAL.filter((e) => ids.includes(e.id)).map((e) => ({
      id: e.id, title: e.title, authors: e.authors.map((a) => a.family).join(', '), year: e.year ?? 0, confidence: 1, duplicateOf: e.duplicateOf, citationKey: proposeKey(e), keyNote: null,
      hasPdf: false, decision: e.duplicateOf ? 'merge' : 'import',
    }));
    const created = await this.commitImport(items, destination, 'discover');
    this.s.server.importedExternal.push(...ids);
    this.notify('info', 'Discovered papers were imported as metadata with source links. PDFs are added only where access permits.');
    this.changed();
    return created;
  }
}

function kindToRecord(kind: GroupOpKind): GroupOp['recordKind'] {
  if (kind.startsWith('wiki')) return 'wiki';
  if (kind.startsWith('annotation')) return 'annotation';
  if (kind.startsWith('discussion')) return 'discussion';
  if (kind.startsWith('grant')) return 'grant';
  if (kind.startsWith('idea') || kind.startsWith('problem')) return 'idea';
  return 'membership';
}

export type { ZoteroOptions };
