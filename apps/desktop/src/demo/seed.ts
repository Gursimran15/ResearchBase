import { KIND_COLOURS } from '@researchbase/domain/library/marks';
import { emptyServer, applyOp } from '@researchbase/domain/sync/ops';
import type { AppSettings } from '@researchbase/domain/client';
import type { ReaderState, SyncSettings, WikiPage, Work } from '@researchbase/domain/types';
import { AI_SEED, DOCUMENTS, EDGES, VERSIONS, WORKS } from './fixtures/papers';
import {
  ACTIVITY, AUDIT, COLLECTIONS, DISCUSSIONS, IDEAS, INVITATIONS, LAB, LAB_ID, MEMBERS, NOW, PERSONAL_PROJECTS, PERSONAS, PROBLEMS, PROJECTS,
  SESSIONS, TAGS, WIKI, WORKSPACE_MEMBERS, initialGrants, personalWorkspace, placeWorks,
} from './fixtures/world';
import { generate } from './simAi';
import type { DemoState, DeviceState, GroupData, PersonalData } from './state';
import { STATE_VERSION } from './state';

export const DEFAULT_SETTINGS: Omit<AppSettings, 'theme' | 'density'> = {
  aiEnabled: true,
  aiMode: 'local-only',
  aiProvider: { kind: 'local', label: 'Simulated local model', endpoint: 'simulated://local (no network)' },
  pass1Defaults: { topFew: 10, randomBelowCut: 5, outsideInterests: 5 },
  highlightColors: KIND_COLOURS,
  markKinds: [],
  firstSteps: { marked: true, cited: false, closed: true },
  zotero: { connected: false, mode: 'one-time', lastImport: null },
  microsoft: { connected: false, onedriveBackup: false, lastError: null, clientId: '', builtIn: false, tenant: 'common', account: null, keyKept: false, keep: 5, lastCopy: null, busy: null },
  backup: { lastBackup: null, location: 'Documents\\ResearchBase backups (simulated)', encrypted: true },
  backupFolder: { path: '', sameDisk: false, auto: true, keyKept: false, keep: 5, lastCopy: null, lastError: null, busy: null },
  backupReminder: 14,
  onboarded: true,
  discoveryProviders: { openalex: true, crossref: true, arxiv: true, unpaywall: false, semanticscholar: false, dblp: false },
  lookupAfterImport: false,
  identifierLookup: true,
  webSearch: { kind: 'none', address: '' },
  discoveryKeys: { openalex: false, semanticscholar: false },
  crossrefMailto: '',
  lookupAgent: null,
  example: null,
  trashDays: null,
};

const ALL_CLASSES: SyncSettings['contentClasses'] = { metadata: true, pdfs: true, supplements: false, notes: true, annotations: true, wiki: true, ideas: true, ai: false, progress: false };

function clone<T>(x: T): T {
  return structuredClone(x);
}

function serverWiki(pages: WikiPage[]) {
  let records = emptyServer();
  const meta: WikiPage[] = [];
  for (const p of pages) {
    // Replay a short history so versions and history are realistic.
    const bodies = [...p.history.map((h) => h.body), p.body];
    for (let i = 0; i < bodies.length; i++) {
      const by = p.history[i]?.authorId ?? p.updatedBy;
      const op = i === 0
        ? { opId: `seed-${p.id}-${i}`, by, recordId: p.id, baseVersion: 0 as const, kind: 'create' as const, body: bodies[i]! }
        : { opId: `seed-${p.id}-${i}`, by, recordId: p.id, baseVersion: i, kind: 'edit' as const, body: bodies[i]! };
      records = applyOp(records, op, true).state;
    }
    meta.push({ ...p, body: '', serverVersion: records.records[p.id]!.version });
  }
  return { records: { ...records, applied: {} }, meta };
}

/** The papers of the demonstration are invented, and so is who confirmed what they are. */
const said = (w: Work): Work => (w.status === 'unknown' ? w : { ...w, statusConfirmed: { status: w.status, at: w.addedAt } });

export function buildServer(): GroupData {
  const labWorks = WORKS.filter((w) => w.workspaceId === LAB_ID);
  const labWorkIds = new Set(labWorks.map((w) => w.id));
  const versions = VERSIONS.filter((v) => labWorkIds.has(v.workId));
  const grants = initialGrants(versions.map((v) => v.id));
  const usedMb = grants.filter((g) => g.state === 'shared').reduce((s, g) => s + (versions.find((v) => v.id === g.versionId)?.sizeMb ?? 0), 0);
  const { records, meta } = serverWiki(WIKI.filter((p) => p.workspaceId === LAB_ID));
  return {
    workspace: clone(LAB),
    members: clone(MEMBERS),
    workspaceMembers: clone(WORKSPACE_MEMBERS),
    projects: clone(PROJECTS),
    collections: clone(COLLECTIONS.filter((c) => PROJECTS.some((p) => p.id === c.projectId))),
    memberships: placeWorks(labWorks),
    works: clone(labWorks).map(said),
    versions: clone(versions),
    grants,
    annotations: [
      {
        id: 'an-shared-1', workId: 'w-lattice', authorId: 'm-ben', category: 'question', body: 'Is 10 minutes long enough to see drift in our traces?',
        audience: { kind: 'project', projectId: 'p-cache' }, createdAt: '2026-12-14T11:00:00.000Z',
        anchor: anchorFor('w-lattice', 'stationary'),
        replies: [{ id: 'rp1', authorId: 'm-ada', body: 'Good question; I added it to the reading-group questions.', createdAt: '2026-12-14T15:20:00.000Z' }],
      },
    ],
    wiki: meta,
    wikiRecords: records,
    ideas: clone(IDEAS),
    problems: clone(PROBLEMS),
    discussions: clone(DISCUSSIONS),
    sessions: clone(SESSIONS),
    edges: clone(EDGES.filter((e) => labWorkIds.has(e.from) && labWorkIds.has(e.to))),
    activity: clone(ACTIVITY),
    audit: clone(AUDIT),
    invitations: clone(INVITATIONS),
    storage: { usedMb: +usedMb.toFixed(1), limitMb: 10_240, reservedMb: 0 },
    importedExternal: [],
  };
}

/** Anchor on the first sentence containing `needle`, so the seed stays valid if text changes. */
function anchorFor(workId: string, needle: string) {
  const doc = DOCUMENTS.find((d) => d.workId === workId);
  for (const piece of doc?.pieces ?? []) {
    for (const b of piece.blocks) {
      if (b.kind !== 'p') continue;
      const i = b.text.indexOf(needle);
      if (i >= 0) {
        const start = Math.max(0, b.text.lastIndexOf('. ', i) + 2);
        const endDot = b.text.indexOf('.', i);
        const end = endDot < 0 ? b.text.length : endDot + 1;
        const quote = b.text.slice(start, end);
        return { versionId: doc!.versionId, pieceId: piece.id, quote, prefix: b.text.slice(Math.max(0, start - 30), start), suffix: b.text.slice(end, end + 30), start, end, page: piece.page };
      }
    }
  }
  const first = doc?.pieces[0];
  return { versionId: doc?.versionId ?? '', pieceId: first?.id ?? '', quote: '', prefix: '', suffix: '', start: 0, end: 0, page: 1 };
}

function emptyPersonal(memberId: string): PersonalData {
  return { workspace: personalWorkspace(memberId), projects: [], collections: [], memberships: [], works: [], versions: [], wiki: [], ideas: [], problems: [], edges: [] };
}

function adaPersonal(): PersonalData {
  const ws = personalWorkspace('m-ada');
  const works = WORKS.filter((w) => w.workspaceId === ws.id);
  const ids = new Set(works.map((w) => w.id));
  return {
    workspace: ws,
    projects: clone(PERSONAL_PROJECTS),
    collections: clone(COLLECTIONS.filter((c) => c.projectId === 'p-thesis')),
    memberships: placeWorks(works),
    works: clone(works).map(said),
    versions: clone(VERSIONS.filter((v) => ids.has(v.workId))),
    wiki: clone(WIKI.filter((p) => p.workspaceId === ws.id)),
    ideas: [],
    problems: [],
    edges: clone(EDGES.filter((e) => ids.has(e.from) && ids.has(e.to))),
  };
}

export function emptyReader(readerId: string, workId: string): ReaderState {
  return {
    readerId, workId, status: 'unread', lastPiece: null, mode: 'standard', pieces: {}, showAiHighlights: true, updatedAt: NOW,
    pass1: {
      background: {},
      fiveCs: { category: { text: '', checked: false }, context: { text: '', checked: false }, correctness: { text: '', checked: false }, contributions: { text: '', checked: false }, clarity: { text: '', checked: false } },
      considered: { credentials: '', audience: '', overt: '', covert: '' },
      decision: 'undecided', plan: [], neighbours: [],
    },
    pass3: { rebuild: '', rebuildFinished: false, hintsUsed: 0 },
  };
}

function device(memberId: string, deviceId: string, personal: PersonalData, server: GroupData, rules: SyncSettings['rules'], onboarded = true): DeviceState {
  return {
    memberId, deviceId, online: true, cache: clone(server), knownEpoch: server.workspace.revocationEpoch,
    personal, privateAnnotations: [], readers: [], ai: [], nuggets: [],
    settings: { ...clone(DEFAULT_SETTINGS), onboarded },
    sync: {
      settings: { rules, contentClasses: { ...ALL_CLASSES }, frequency: 'automatic', intervalMinutes: 5 },
      outbox: [], conflicts: [], transfers: [], lastSuccess: NOW, downloaded: [], deviceFreeMb: 2_048,
      locked: { workspaceIds: [], projectIds: [], message: null }, quarantined: [],
    },
    trash: [], tagOverlay: {}, tags: clone(TAGS), backup: null,
  };
}

export function buildInitialState(): DemoState {
  const server = buildServer();
  const ada = device('m-ada', 'dev-ada-laptop', adaPersonal(), server, [
    { id: 'r-all', scope: { kind: 'all' }, residency: 'metadata' },
    { id: 'r-cache', scope: { kind: 'project', projectId: 'p-cache' }, residency: 'offline' },
    { id: 'r-routing', scope: { kind: 'project', projectId: 'p-routing' }, residency: 'on-demand' },
    { id: 'r-drafts', scope: { kind: 'collection', collectionId: 'c-cache-drafts', includeDescendants: true }, residency: 'excluded' },
  ]);
  ada.sync.downloaded = ['v-lattice-2', 'v-lattice-1', 'v-hashring-1'];
  ada.settings.backup.lastBackup = '2026-12-16T18:00:00.000Z';
  ada.settings.zotero = { connected: true, mode: 'one-time', lastImport: '2026-11-02T10:00:00.000Z' };

  // Ada has finished Pass 1 of Lattice and is part-way through Pass 2.
  const rs = emptyReader('m-ada', 'w-lattice');
  const doc = DOCUMENTS.find((d) => d.workId === 'w-lattice');
  rs.mode = 'pass1';
  rs.status = 'reading';
  let n = 0;
  const newId = () => `ai-seed-${++n}`;
  if (doc) {
    for (const kind of ['pass1-highlights', 'pass1-background', 'pass1-fivecs', 'pass1-plan'] as const) {
      const r = generate({ kind }, { doc, seed: AI_SEED['w-lattice'], reader: rs, readerId: 'm-ada', ai: { aiEnabled: true, mode: 'pass1', pieces: {}, showAiHighlights: true }, existing: ada.ai, newId, now: NOW, neighbours: [], projects: [] });
      if (r.ok) ada.ai.push(...r.fragments.map((f) => ({ ...f, decision: kind === 'pass1-highlights' ? 'accepted' as const : f.decision })));
    }
    for (const f of ada.ai.filter((x) => x.kind === 'five-c')) {
      const c = f.meta?.c as keyof ReaderState['pass1']['fiveCs'];
      rs.pass1.fiveCs[c] = { text: f.text, checked: c !== 'clarity' };
    }
    for (const f of ada.ai.filter((x) => x.kind === 'background')) rs.pass1.background[String(f.meta?.bgId)] = f.meta?.needed ? 'lookup' : 'known';
    rs.pass1.decision = 'continue';
    rs.pass1.plan = ada.ai.filter((x) => x.kind === 'plan').map((x) => x.text);
    rs.pass1.considered = { credentials: 'Two authors with prior caching papers; one industry co-author.', audience: 'CDN operators and systems researchers.', overt: 'Learned admission is practical at the edge.', covert: 'Positions the industry trace as representative.' };
    rs.mode = 'pass2';
    const pieces = doc.pieces;
    if (pieces[0]) rs.pieces[pieces[0].id] = 'clear';
    if (pieces[1]) rs.pieces[pieces[1].id] = 'clear';
    if (pieces[2]) rs.pieces[pieces[2].id] = 'read';
    rs.lastPiece = pieces[2]?.id ?? null;
  }
  ada.readers.push(rs);
  const r2 = emptyReader('m-ada', 'w-hashring');
  r2.status = 'read';
  r2.mode = 'standard';
  ada.readers.push(r2);
  const r3 = emptyReader('m-ada', 'w-rov');
  r3.status = 'skimmed';
  r3.mode = 'pass1';
  ada.readers.push(r3);

  ada.privateAnnotations.push({
    id: 'an-private-1', workId: 'w-lattice', authorId: 'm-ada', category: 'assumption', body: 'Private: check this against our own trace before the reading group.',
    audience: { kind: 'private' }, createdAt: '2026-12-15T10:00:00.000Z', anchor: anchorFor('w-lattice', 'object sizes'), replies: [],
  });

  const ben = device('m-ben', 'dev-ben-laptop', emptyPersonal('m-ben'), server, [{ id: 'r-ben-all', scope: { kind: 'all' }, residency: 'metadata' }], false);
  const chandra = device('m-chandra', 'dev-chandra-laptop', emptyPersonal('m-chandra'), server, [{ id: 'r-ch-all', scope: { kind: 'all' }, residency: 'on-demand' }]);
  chandra.sync.downloaded = ['v-rov-1'];
  // Whoever added a paper holds its PDF on their own computer until it is shared.
  for (const dev of [ada, ben, chandra]) {
    for (const v of server.versions) {
      const work = server.works.find((w) => w.id === v.workId);
      const granted = server.grants.some((g) => g.versionId === v.id && g.state === 'shared');
      if (work?.addedBy === dev.memberId && !granted) dev.sync.localOnly = [...(dev.sync.localOnly ?? []), v.id];
    }
  }

  return {
    version: STATE_VERSION,
    rev: 1,
    active: PERSONAS[0].memberId,
    ui: { theme: 'light', density: 'compact' },
    server,
    devices: { 'm-ada': ada, 'm-ben': ben, 'm-chandra': chandra },
    seq: 100,
  };
}
