import { createHash, randomUUID, webcrypto } from 'node:crypto';
import { isTalkKind, SYNC_KINDS, type PushOp, type ServerView, type SyncKind } from '@researchbase/domain/sync/client';
import { canonical, mergeFields, type FieldConflict } from '@researchbase/domain/sync/merge';
import { REVOKED_CODE, statementText, type RevocationStatement, type VerifySignature } from '@researchbase/domain/sync/revocation';
import { isPack, type RecordState } from '@researchbase/domain/folder/state';
import { GROUP_SCOPE, type Op, type Pack } from '@researchbase/domain/folder/types';
import type { SyncReply, SyncTransport } from '../net/syncRoute';
import { readView } from '../service/syncEngine';
import type { ReplicaView } from './replica';
import type { FileSharingPolicy } from '@researchbase/domain/types';
import { internalReadingProjects, READING_RULE, readingRuleId } from './projectRules';

/** A `GroupError`'s code, read without importing the flows (which use this module). */
const codeOf = (e: unknown): string | undefined => (e !== null && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : undefined);

/**
 * The folder link (D-181): a group workspace's server, played on this computer by the folder group's replica. The
 * workspace's sync engine and stores stay as they are for a server (ADR 0017); what a server decides, the model decides
 * here (ADR 0062), and this module only translates:
 *
 * - **Records.** A record of the workspace is a record of the group scope whose operations carry `{ kind, project, body,
 *   at }`. A push is answered from the replica as a server would answer it, and an accepted change is written as one
 *   pack before it is answered. Nothing is accepted that was not written to the cache.
 * - **Versions are this computer's.** A server numbers a record's states; the folder has heads instead. The link gives a
 *   record a new version whenever what it shows changes, on this computer only, kept in `LinkState`. They never leave
 *   this computer and are never compared between computers.
 * - **Several heads** (changes made apart): what is shown is the head the model shows, with every field that only another
 *   head changed merged in over the heads' common earlier state; a field changed differently on two heads keeps the
 *   shown head's value and is given to the person as a conflict, with both values (`takeConflicts`). Nothing is dropped:
 *   every head stays in the folder until a later change replaces them all.
 * - **Access.** The projects every member reaches are those of the group scope. A device the charter no longer counts as
 *   active is answered as a server answers a removed member, with the statement signed by this link's own key, which
 *   the workspace is given to check (`verify`). That key lives in memory for one opening; nothing durable depends on it.
 */

/**
 * A folder group has no administrator's rule for files yet (ADR 0062 §8.3): its projects allow files to any audience,
 * and what decides is the person's own rights basis and confirmation, as on a server (`decideFileSharing`). The window
 * reads this from the directory, and the folder's answer to a share (`files.ts`) applies the same rule.
 */
export const FOLDER_FILE_POLICY: FileSharingPolicy = 'any-audience';

export interface LinkState {
  v: 1;
  /** The position of the last change given out; a pull's cursor is a position. */
  seq: number;
  /** The access epoch (`VerifiedScope.epoch`): raised whenever the projects reached change. */
  epoch: number;
  /** Projects reached, with the epoch they were given at. */
  reach: Record<string, number>;
  /**
   * Each record's version here, the signature of what is shown, and whether it had more than one head (`split`, absent
   * in states written before it was kept: then taken as one head).
   */
  records: Record<string, { version: number; sig: string; seq: number; kind: SyncKind; project: string | null; split?: boolean }>;
  /** Restricted projects this computer no longer reads, with the epoch at which that was seen: told to the workspace as
   *  signed scope reductions, so it removes what it held of them (§6.2). */
  reduced?: Record<string, number>;
}

export const emptyLinkState = (): LinkState => ({ v: 1, seq: 0, epoch: 0, reach: {}, records: {} });

export interface LinkPorts {
  workspaceId: string;
  /** This device in the folder group. */
  device: string;
  /** The replica as it is now. */
  view(): Promise<ReplicaView>;
  /** Writes one pack of these operations in a scope (the group's by default); its id. Throws a `GroupError` when it cannot. */
  write(ops: Op[], scope?: string): Promise<string>;
  load(): LinkState | null;
  save(s: LinkState): void;
  now?: () => string;
}

/** What the record body of an operation written through the link carries. */
interface Carried {
  kind: string;
  project: string | null;
  body: Record<string, unknown>;
  /** The writer's clock, shown as a talk record's time; never used to decide. */
  at: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const carried = (op: Op | undefined): Carried | null => {
  const b = op?.body;
  if (!isObject(b) || typeof b.kind !== 'string' || !(b.project === null || typeof b.project === 'string') || !isObject(b.body) || typeof b.at !== 'string') return null;
  return b as unknown as Carried;
};
/** The identifiers a workspace takes (`syncEngine.ts`). */
const ID = /^[A-Za-z0-9_-]{8,64}$/;
/** A person's id for the workspace: their stable key (R6-2c-05), or its digest when it is not an identifier. */
export const memberIdOf = (personKey: string): string => (ID.test(personKey) ? personKey : createHash('sha256').update(personKey).digest('base64url'));

/** A person's name: the one their admission carries, not a further computer's (§7.4). */
export const personName = (v: ReplicaView, p: { id: string; devices: readonly string[] }): string | null =>
  [...p.devices].sort((x, y) => Number(v.state!.charter.devices.get(y)?.admits.includes(p.id)) - Number(v.state!.charter.devices.get(x)?.admits.includes(p.id))).map((d) => v.names.get(d)).find((n) => !!n) ?? null;

const answer = (status: number, json: unknown): SyncReply => ({ kind: 'answer', status, contentType: 'application/json', json, retryAfterMs: null });

const KIND_ORDER: readonly SyncKind[] = ['work', 'collection', 'membership', ...SYNC_KINDS.filter((k) => k !== 'work' && k !== 'collection' && k !== 'membership')];

interface Derived {
  /** The scope the record lives in: the group's, or a restricted project's (§6.2). */
  scope: string;
  view: ServerView;
  heads: string[];
  conflicts: FieldConflict[];
}

/** A signing key for one opening of a folder workspace, and the check the workspace is given for it. */
export async function linkKey(): Promise<{ sign: (text: string) => Promise<string>; verify: VerifySignature }> {
  const pair = (await webcrypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])) as unknown as webcrypto.CryptoKeyPair;
  return {
    sign: async (text) => Buffer.from(await webcrypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new TextEncoder().encode(text))).toString('base64url'),
    verify: async (text, signature) => webcrypto.subtle.verify({ name: 'Ed25519' }, pair.publicKey, Buffer.from(signature, 'base64url'), new TextEncoder().encode(text)),
  };
}

export class FolderLink implements SyncTransport {
  /** Identifiers held in two restricted projects this computer reads, shown in neither (R6-3-03). */
  ambiguous: string[] = [];
  /**
   * Every record not shown because its identifier is in another scope too (R6-3-03, R6-3b-06): the scopes whose copy is
   * hidden, the scope shown (null when none is), and the names of those who wrote the hidden copies. The window says so.
   */
  /** Records held under one identifier in two scopes: where each is hidden, where it is shown, and who wrote any copy. */
  hidden: { id: string; hiddenIn: string[]; shownIn: string | null; by: string[] }[] = [];
  private conflicts = new Map<string, FieldConflict[]>();
  private settled = new Set<string>();

  constructor(private readonly p: LinkPorts, private readonly signer: { sign: (text: string) => Promise<string> }) {}

  /** Conflicts between heads seen since the last call, by record; and records whose heads became one again. */
  takeConflicts(): { open: Map<string, FieldConflict[]>; settled: Set<string> } {
    const out = { open: this.conflicts, settled: this.settled };
    this.conflicts = new Map();
    this.settled = new Set();
    return out;
  }

  /**
   * Makes a project of the group (§1.3: its name lives in a `project` record of the group scope). Members and the owner
   * may; a reader may not. Its id is new and random; it is reached by every member at their next exchange.
   */
  async createProject(name: string): Promise<string> {
    const clean = name.trim().slice(0, 300);
    if (!clean) throw new Error('A project needs a name.');
    const id = `project-${randomUUID()}`;
    await this.p.write([{ record: id, body: { kind: 'project', project: id, body: { name: clean }, at: (this.p.now ?? (() => new Date().toISOString()))() } satisfies Carried }]);
    return id;
  }

  /**
   * Turns a project's *Internal Research Group Reading* on or off (D-235, ADR 0063 §4): a record of its own beside the
   * project's, which the other computers count only when an owner or administrator wrote it (`projectRules.ts`).
   */
  async setInternalReading(projectId: string, on: boolean): Promise<void> {
    const v = await this.p.view();
    if (v.standing.kind !== 'ready' || !v.state) throw new Error('The group folder is not readable yet. Wait until its files have arrived on this computer, then try again.');
    const me = v.state.charter.devices.get(this.p.device);
    const person = me ? v.state.charter.persons.get(me.person) : undefined;
    if (!me || me.state !== 'active' || !person || person.removed || !(person.owner || person.admin)) throw new Error('Only an owner or administrator of the group decides which files its projects share.');
    const restricted = v.state.charter.projects.has(projectId);
    const scope = restricted ? projectId : GROUP_SCOPE;
    const r = v.state.records.get(`${scope}/${projectId}`);
    const shown = r && !r.shown.deleted ? carried(this.ops(v).get(r.shown.op)?.op) : null;
    if (!r || shown?.kind !== 'project') throw new Error(restricted ? 'This restricted project’s name has not arrived on this computer yet, or you are not in it. Exchange with the group, then try again.' : 'This project is not in the group (any more). Exchange with the group, then try again.');
    // Its own record (`projectRules.ts`), replacing every head of it, so that this is the only one.
    const rule = v.state.records.get(`${scope}/${readingRuleId(projectId)}`);
    const at = (this.p.now ?? (() => new Date().toISOString()))();
    await this.p.write([{
      record: readingRuleId(projectId), body: { kind: READING_RULE, project: restricted ? projectId : null, body: { projectId, on }, at },
      ...(rule ? { replaces: [...rule.heads] } : {}),
    }], scope);
  }

  async send(method: 'GET' | 'POST', path: string, body?: unknown): Promise<SyncReply> {
    const base = `/v1/workspaces/${encodeURIComponent(this.p.workspaceId)}`;
    const url = new URL(path, 'folder://link');
    if (!url.pathname.startsWith(`${base}/`)) return answer(404, { code: 'not-found' });
    const rest = url.pathname.slice(base.length);
    const v = await this.p.view();
    if (v.standing.kind !== 'ready' || !v.state) return { kind: 'unreachable', reason: 'The group folder is not readable yet. Wait until its files have arrived on this computer; ResearchBase tries again by itself.' };
    const me = v.state.charter.devices.get(this.p.device);
    if (!me || me.state !== 'active') return this.removed(v);
    if (rest === '/records' && method === 'GET') return this.pull(v, url.searchParams.get('cursor'));
    if (rest === '/records' && method === 'POST') return this.push(v, body);
    if (rest === '/projects' && method === 'GET') return answer(200, { projects: this.projects(v) });
    if (rest === '/members' && method === 'GET') return answer(200, { members: this.members(v) });
    return answer(404, { code: 'not-found' });
  }

  // ------------------------------------------------------------------ deriving

  private ops(v: ReplicaView): Map<string, { op: Op; pack: Pack }> {
    const valid = v.state!.validPacks;
    const out = new Map<string, { op: Op; pack: Pack }>();
    for (const raw of v.packs) {
      if (!isPack(raw) || !valid.has(raw.id)) continue;
      raw.ops.forEach((op, i) => out.set(`${raw.id}:${i}`, { op, pack: raw }));
    }
    return out;
  }

  /** Every record of the group scope the workspace can take, as a server would show it, with its heads. */
  private derive(v: ReplicaView): Map<string, Derived> {
    const ops = this.ops(v);
    const out = new Map<string, Derived>();
    const ancestors = (id: string): Set<string> => {
      const seen = new Set<string>();
      const walk = [...(ops.get(id)?.op.replaces ?? [])];
      while (walk.length) {
        const a = walk.pop()!;
        if (seen.has(a)) continue;
        seen.add(a);
        walk.push(...(ops.get(a)?.op.replaces ?? []));
      }
      return seen;
    };
    const personOf = (device: string) => v.state!.charter.devices.get(device)?.personKey;
    const reads = this.readable(v);
    const restricted = new Set(v.state!.charter.projects.keys());
    // A record speaks for its own scope only (R6-3-03): one of a restricted project names that project; one of the group
    // names no restricted project, and is not a restricted project's name. Anyone who writes may write in the group's
    // scope, so a record there that names a restricted project is someone's who is not in it.
    const fits = (scope: string, id: string, shown: Carried): boolean =>
      scope === GROUP_SCOPE ? !(shown.project && restricted.has(shown.project)) && !(shown.kind === 'project' && restricted.has(id)) : shown.kind === 'work' || shown.project === scope;
    const candidates: [string, string, string, RecordState][] = [];
    const scopesOf = new Map<string, Set<string>>();
    for (const [key, r] of v.state!.records) {
      const cut = key.indexOf('/');
      const scope = key.slice(0, cut);
      const id = key.slice(cut + 1);
      if (scope !== GROUP_SCOPE && !reads.has(scope)) continue;
      const shown = carried(ops.get(r.shown.op)?.op);
      if (!shown || !(SYNC_KINDS as readonly string[]).includes(shown.kind) || !fits(scope, id, shown)) continue;
      candidates.push([key, scope, id, r]);
      if (!scopesOf.has(id)) scopesOf.set(id, new Set());
      scopesOf.get(id)!.add(scope);
    }
    // An honest writer puts a record in one scope only (a paper lives where it is first placed). An identifier held in
    // two is someone's copy of a record they once read. In the group's scope and one restricted project it is the
    // project's: anyone who writes may write in the group's scope, so the copy there is hidden, and a person taken off a
    // project cannot hide its records from those in it (R6-3b-06). In two restricted projects nothing says which is the
    // copy: shown in neither, whatever the order, so that no change of this computer's goes to a scope it should not
    // (R6-3-03).
    const hiddenKeys = new Set<string>();
    const hidden: FolderLink['hidden'] = [];
    for (const [id, scopes] of [...scopesOf].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (scopes.size < 2) continue;
      const projects = [...scopes].filter((s) => s !== GROUP_SCOPE).sort();
      const shownIn = projects.length === 1 ? projects[0]! : null;
      const hiddenIn = [...scopes].filter((s) => s !== shownIn).sort();
      for (const s of hiddenIn) hiddenKeys.add(`${s}/${id}`);
      // Whoever wrote any copy involved: which one is the copy is not known here (R6-3c-07), so all are named.
      const by = new Set<string>();
      for (const s of scopes) {
        const r = v.state!.records.get(`${s}/${id}`);
        const device = r ? ops.get(r.shown.op)?.pack.device : undefined;
        if (device) by.add(v.names.get(device) ?? 'someone');
      }
      hidden.push({ id, hiddenIn, shownIn, by: [...by].sort() });
    }
    this.hidden = hidden;
    this.ambiguous = hidden.filter((h) => h.shownIn === null).map((h) => h.id);
    for (const [key, scope, id, r] of candidates.sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (hiddenKeys.has(key)) continue;
      const shown = carried(ops.get(r.shown.op)?.op)!;
      const kind = shown.kind as SyncKind;
      let body = { ...shown.body };
      const conflicts: FieldConflict[] = [];
      const live = r.heads.filter((h) => h !== r.shown.op && ops.get(h)?.op.deleted !== true);
      if (!r.shown.deleted && live.length) {
        // The common earlier state: the latest operation every head replaced.
        const sets = r.heads.map(ancestors);
        const common = [...sets[0]!].filter((a) => sets.every((s) => s.has(a)));
        const latest = common.filter((a) => !common.some((b) => b !== a && ancestors(b).has(a))).sort()[0];
        const base = carried(latest ? ops.get(latest)?.op : undefined)?.body ?? {};
        for (const h of live.sort()) {
          const other = carried(ops.get(h)?.op);
          if (!other || other.kind !== kind) continue;
          const m = mergeFields(base, other.body, body);
          body = m.merged;
          // Offered to the person whose change is not shown, on their computers only (ADR 0062 §8.7; M4 scenario).
          if (personOf(ops.get(h)!.pack.device) === personOf(this.p.device)) conflicts.push(...m.conflicts);
        }
      }
      // A talk record's author and time are those of the operation that made it.
      const first = [r.shown.op, ...ancestors(r.shown.op)].filter((x) => ops.has(x) && !(ops.get(x)!.op.replaces ?? []).length).sort()[0] ?? r.shown.op;
      const made = ops.get(first);
      const view: ServerView = {
        kind, id, projectId: shown.project, version: 0, deleted: r.shown.deleted, body,
        ...(isTalkKind(kind) ? { authorId: memberIdOf(personOf(made?.pack.device ?? '') ?? 'unknown'), createdAt: carried(made?.op)?.at ?? shown.at } : {}),
      };
      out.set(id, { scope, view, heads: [...r.heads].sort(), conflicts });
    }
    return out;
  }

  /** Gives each record whose shown state changed a new version and position, and the projects reached their epochs. */
  private settle(v: ReplicaView): { state: LinkState; derived: Map<string, Derived> } {
    const s = this.p.load() ?? emptyLinkState();
    const derived = this.derive(v);
    const next: LinkState = { ...s, records: { ...s.records }, reach: { ...s.reach } };
    // Papers and folders before the places that name them, and those before what is said about them.
    const order = [...derived].sort(([x, a], [y, b]) => KIND_ORDER.indexOf(a.view.kind) - KIND_ORDER.indexOf(b.view.kind) || (x < y ? -1 : x > y ? 1 : 0));
    for (const [id, d] of order) {
      const sig = canonical({ deleted: d.view.deleted, body: d.view.body, heads: d.heads, project: d.view.projectId, author: d.view.authorId ?? null });
      const was = next.records[id];
      if (was?.sig === sig) continue;
      next.seq++;
      const split = d.heads.length > 1;
      next.records[id] = { version: (was?.version ?? 0) + 1, sig, seq: next.seq, kind: d.view.kind, project: d.view.projectId, split };
      if (split && d.conflicts.length) this.conflicts.set(id, d.conflicts);
      // Settled only when its heads were several and are one again. Any other change of a record with one head settles
      // nothing: a conflict the person was given for a refused change of theirs stays theirs to decide (R6-4b, tutorial 20).
      // A state written before `split` was kept is taken as one head: what it held stays for the person (R6-4c-05).
      else if (was?.split === true && !split) this.settled.add(id);
    }
    // A record whose every operation was set aside (a removed member's, say) is gone: shown as deleted.
    for (const [id, r] of Object.entries(s.records)) {
      if (derived.has(id) || r.sig === 'gone') continue;
      next.seq++;
      next.records[id] = { ...r, version: r.version + 1, sig: 'gone', seq: next.seq };
    }
    const reads = this.readable(v);
    const restricted = new Set(v.state!.charter.projects.keys());
    const projects = new Set([...derived.values()].filter((d) => d.view.kind === 'collection' || d.view.projectId).map((d) => d.view.projectId).filter((p): p is string => !!p));
    for (const p of this.projectRecords(v)) projects.add(p.id);
    for (const s of reads) projects.add(s);
    // A restricted project is reached only while this computer reads it; one it no longer reads is reduced (§6.2).
    for (const p of [...projects]) if (restricted.has(p) && !reads.has(p)) projects.delete(p);
    const reached = Object.keys(next.reach).sort().join();
    next.reduced = { ...(s.reduced ?? {}) };
    for (const p of Object.keys(next.reach)) {
      if (projects.has(p)) continue;
      delete next.reach[p];
      next.reduced[p] = next.epoch + 1;
    }
    for (const p of projects) {
      if (p in next.reach) continue;
      next.reach[p] = next.epoch + 1;
      delete next.reduced[p];
    }
    if (Object.keys(next.reach).sort().join() !== reached) next.epoch++;
    return { state: next, derived };
  }

  private viewOf(s: LinkState, d: Derived | undefined, id: string): ServerView {
    const r = s.records[id]!;
    if (!d) return { kind: r.kind, id, projectId: r.project, version: r.version, deleted: true, body: {}, ...(isTalkKind(r.kind) ? { withheld: true as const } : {}) };
    return { ...d.view, version: r.version };
  }

  // ------------------------------------------------------------------ pull

  private async pull(v: ReplicaView, cursor: string | null): Promise<SyncReply> {
    const { state, derived } = this.settle(v);
    const from = cursor === null ? 0 : Number(cursor);
    if (!Number.isSafeInteger(from) || from < 0 || from > state.seq) return answer(400, { code: 'invalid-cursor' });
    this.p.save(state);
    const records: ServerView[] = [];
    for (const [id, r] of Object.entries(state.records)) {
      if (r.seq <= from) continue;
      const view = this.viewOf(state, derived.get(id), id);
      // A record of a shape this version cannot show is left out rather than stopping every exchange.
      if (readView(view)) records.push(view);
    }
    records.sort((a, b) => state.records[a.id]!.seq - state.records[b.id]!.seq);
    return answer(200, { records, cursor: String(state.seq), more: false, scope: { epoch: state.epoch, projects: state.reach, statements: await this.reductions(v, state) } });
  }

  /** Each restricted project this computer no longer reads, as a scope reduction signed by this link's key (§6.2). */
  private async reductions(v: ReplicaView, s: LinkState): Promise<unknown[]> {
    const me = v.state!.charter.devices.get(this.p.device)!;
    const out: unknown[] = [];
    for (const [project, epoch] of Object.entries(s.reduced ?? {}).sort()) {
      const statement: RevocationStatement = {
        v: 1, kind: 'scope-reduced', workspaceId: this.p.workspaceId, memberId: memberIdOf(me.personKey), deviceId: this.p.device, epoch, removedProjectIds: [project], issuedAt: (this.p.now ?? (() => new Date().toISOString()))(),
      };
      out.push({ statement, signature: await this.signer.sign(statementText(statement)) });
    }
    return out;
  }

  // ------------------------------------------------------------------ push

  private async push(v: ReplicaView, body: unknown): Promise<SyncReply> {
    if (!isObject(body) || !Array.isArray(body.ops)) return answer(400, { code: 'invalid' });
    const ops = body.ops as PushOp[];
    const me = v.state!.charter.devices.get(this.p.device)!;
    const person = [...v.state!.charter.persons.values()].find((p) => p.key === me.personKey);
    const { state, derived } = this.settle(v);
    const answers: unknown[] = [];
    const writes: { op: Op; scope: string; answer: number }[] = [];
    const accepted: { id: string; kind: SyncKind; project: string | null; deleted: boolean; body: Record<string, unknown>; index: number }[] = [];
    const reads = this.readable(v);
    const restricted = new Set(v.state!.charter.projects.keys());
    /** A new record lives in its project's scope when that project is restricted; else in the group's. */
    const scopeFor = (project: string | null | undefined): string | false => (project && restricted.has(project) ? (reads.has(project) ? project : false) : GROUP_SCOPE);
    const at = (this.p.now ?? (() => new Date().toISOString()))();
    const touched = new Set<string>();
    // Why something waits, for the person (R6-4-10, R6-4b-08): a server's words would not fit a folder.
    let note: string | null = null;
    for (const op of ops) {
      if (!isObject(op) || typeof op.opId !== 'string' || typeof op.id !== 'string') return answer(400, { code: 'invalid' });
      if (person?.role === 'reader' || person?.role === 'unsettled') {
        answers.push({ opId: op.opId, status: 'forbidden', reason: 'Your role in this group is reader: you see its records and do not change them. Ask an administrator to make you a member.' });
        continue;
      }
      // One change of a record per pack: a second waits for the next exchange.
      if (touched.has(op.id)) {
        answers.push({ opId: op.opId, status: 'retry' });
        note ??= 'A second change of the same record goes to the group folder at the next exchange, on its own.';
        continue;
      }
      const d = derived.get(op.id);
      const r = state.records[op.id];
      const current = r ? this.viewOf(state, d, op.id) : null;
      const conflict = () => answers.push({ opId: op.opId, status: 'conflict', current });
      const write = (deleted: boolean, b: Record<string, unknown>, project: string | null, kind: SyncKind, scope: string) => {
        touched.add(op.id);
        writes.push({ scope, answer: answers.length, op: { record: op.id, body: { kind, project, body: b, at } satisfies Carried, ...(deleted ? { deleted: true } : {}), ...(d ? { replaces: d.heads } : {}) } });
        accepted.push({ id: op.id, kind, project, deleted, body: b, index: answers.length });
        answers.push({ opId: op.opId, status: 'accepted', version: 0 });
      };
      if (op.action === 'create') {
        if (op.baseVersion !== 0) { answers.push({ opId: op.opId, status: 'invalid', reason: 'A new record is based on version 0. Tell the ResearchBase project if this stays: no window sends such a change.' }); continue; }
        if (current && !current.deleted) { conflict(); continue; }
        if (current) { answers.push({ opId: op.opId, status: 'invalid', reason: 'This record identifier is taken. Choose another.' }); continue; }
        const project = op.kind === 'work' ? null : (op.projectId ?? null);
        // A paper lives where it is first placed: in a restricted project, it is that project's alone (§6.2).
        const scope = scopeFor(op.kind === 'work' ? op.place?.projectId : project);
        if (scope === false) { answers.push({ opId: op.opId, status: 'forbidden', reason: 'You are not in this project (any more). Ask an owner of the group to add you to it.' }); continue; }
        write(false, op.body ?? {}, project, op.kind, scope);
        if (op.kind === 'work' && op.place) {
          const place = op.place;
          touched.add(place.id);
          writes.push({ scope, answer: -1, op: { record: place.id, body: { kind: 'membership', project: place.projectId, body: { workId: op.id, collectionId: place.collectionId }, at } satisfies Carried } });
          accepted.push({ id: place.id, kind: 'membership', project: place.projectId, deleted: false, body: { workId: op.id, collectionId: place.collectionId }, index: -1 });
        }
        continue;
      }
      if (!current || current.kind !== op.kind || (current.deleted && !d)) { answers.push({ opId: op.opId, status: 'not-found' }); continue; }
      if (r!.version !== op.baseVersion) { conflict(); continue; }
      // A person's words (§8.7): only their author changes a comment; only the author, an owner or an administrator removes or
      // brings back a comment or a discussion. The author is the person whose signed pack made the record.
      if (isTalkKind(current.kind) && current.authorId !== undefined && current.authorId !== memberIdOf(me.personKey)) {
        const words = current.kind === 'comment' || current.kind === 'discussion';
        const moderates = !!person && !person.removed && (person.owner || person.admin);
        if (op.action === 'edit' && current.kind === 'comment') { answers.push({ opId: op.opId, status: 'forbidden', reason: 'Only the author can change this comment. Ask them, or write a comment of your own.' }); continue; }
        if ((op.action === 'delete' || op.action === 'restore') && words && !moderates) { answers.push({ opId: op.opId, status: 'forbidden', reason: 'Only its author, or an owner or administrator of the group, can remove this or bring it back. Ask one of them.' }); continue; }
      }
      const scope = d?.scope ?? GROUP_SCOPE;
      if (op.action === 'edit') {
        if (current.deleted) { conflict(); continue; }
        write(false, op.body ?? {}, current.projectId, current.kind, scope);
      } else if (op.action === 'delete') {
        if (current.deleted) { conflict(); continue; }
        write(true, current.body, current.projectId, current.kind, scope);
      } else if (op.action === 'restore') {
        if (!current.deleted) { conflict(); continue; }
        write(false, op.body ?? current.body, current.projectId, current.kind, scope);
      } else answers.push({ opId: op.opId, status: 'invalid', reason: 'Not an operation this group knows. Update ResearchBase on this computer: a newer version may have sent it.' });
    }
    if (writes.length) {
      // One pack per scope. A scope whose pack could not be written leaves its changes to go again later, word for word.
      for (const scope of [...new Set(writes.map((w) => w.scope))].sort()) {
        const these = writes.filter((w) => w.scope === scope);
        try {
          await this.p.write(these.map((w) => w.op), scope);
        } catch (e) {
          note = codeOf(e) === 'no-keys'
            ? 'This computer waits for the group\u2019s new keys, after someone was removed or a project\u2019s members changed. Another computer of the group that holds them gives them at its next exchange: ask its person to open ResearchBase. If none has within about ten minutes, this computer makes new keys itself once the folder\u2019s files have all arrived here. Your changes stay on this computer and are written then.'
            : codeOf(e) === 'no-authority'
              ? 'Your role in the group no longer lets you change this. Your changes stay on this computer; ask the group\u2019s owner or an administrator.'
              : e instanceof Error ? e.message : 'The change could not be written to the group folder.';
          for (const w of these) if (w.answer >= 0) answers[w.answer] = { opId: (answers[w.answer] as { opId: string }).opId, status: 'retry' };
          for (const w of these) { const i = accepted.findIndex((a) => a.id === w.op.record); if (i >= 0) accepted.splice(i, 1); }
        }
      }
      if (note !== null && !accepted.length) return answer(200, { answers, note });
      // What was written is what this computer shows now: its version is given here, and the next pull finds it unchanged.
      const after = this.settle(await this.p.view());
      this.p.save(after.state);
      for (const a of accepted) {
        const version = after.state.records[a.id]?.version;
        if (a.index >= 0) (answers[a.index] as { version: number }).version = version ?? 1;
      }
    }
    // Also when some were written: what waits is said in the folder's words (R6-4b-08).
    return answer(200, note !== null ? { answers, note } : { answers });
  }

  // ------------------------------------------------------------------ the directory

  private projectRecords(v: ReplicaView): { id: string; name: string; restricted: boolean }[] {
    const ops = this.ops(v);
    const out: { id: string; name: string; restricted: boolean }[] = [];
    const reads = this.readable(v);
    for (const [key, r] of v.state!.records) {
      const cut = key.indexOf('/');
      const scope = key.slice(0, cut);
      const id = key.slice(cut + 1);
      if (r.shown.deleted || (scope !== GROUP_SCOPE && (!reads.has(scope) || id !== scope))) continue;
      // A restricted project's name is written in its own scope only; one of the group's with its id is not (R6-3-03).
      if (scope === GROUP_SCOPE && v.state!.charter.projects.has(id)) continue;
      const c = carried(ops.get(r.shown.op)?.op);
      if (c?.kind !== 'project' || typeof c.body.name !== 'string') continue;
      out.push({ id, name: c.body.name, restricted: scope !== GROUP_SCOPE });
    }
    // A restricted project this computer reads before its name has arrived is still listed.
    for (const s of reads) if (!out.some((x) => x.id === s)) out.push({ id: s, name: 'Restricted project', restricted: true });
    return out.sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  /** The restricted projects (their scopes) this computer reads now. */
  private readable(v: ReplicaView): Set<string> {
    const out = new Set<string>();
    for (const [scope, readers] of v.state!.charter.readers) if (scope !== GROUP_SCOPE && v.state!.charter.projects.has(scope) && readers.has(this.p.device)) out.add(scope);
    return out;
  }

  private roleOf(p: { owner: boolean; admin: boolean; role: string }): string {
    return p.owner ? 'owner' : p.admin ? 'admin' : p.role === 'member' ? 'researcher' : 'viewer';
  }

  private projects(v: ReplicaView): unknown[] {
    const ownerKey = [...v.state!.charter.persons.values()].find((p) => p.owner)?.key ?? 'owner';
    const me = v.state!.charter.devices.get(this.p.device)!;
    const person = [...v.state!.charter.persons.values()].find((p) => p.key === me.personKey);
    const role = person ? this.roleOf(person) : 'viewer';
    const reading = internalReadingProjects(v, this.ops(v));
    return this.projectRecords(v).map((p) => ({ id: p.id, name: p.name, canRead: true, ownerId: memberIdOf(ownerKey), visibility: p.restricted ? 'selected' : 'group', role, filePolicy: FOLDER_FILE_POLICY, internalReading: reading.has(p.id) }));
  }

  private members(v: ReplicaView): unknown[] {
    const out: unknown[] = [];
    for (const p of v.state!.charter.persons.values()) {
      out.push({ id: memberIdOf(p.key), name: personName(v, p), role: this.roleOf(p), status: p.removed ? 'removed' : 'active' });
    }
    return out;
  }

  // ------------------------------------------------------------------ removal

  private async removed(v: ReplicaView): Promise<SyncReply> {
    const me = v.state!.charter.devices.get(this.p.device);
    const person = me && [...v.state!.charter.persons.values()].find((p) => p.key === me.personKey);
    const s = this.p.load() ?? emptyLinkState();
    const statement: RevocationStatement = {
      v: 1, kind: person && !person.removed ? 'device-revoked' : 'membership-removed', workspaceId: this.p.workspaceId,
      memberId: memberIdOf(me?.personKey ?? 'unknown'), deviceId: this.p.device, epoch: s.epoch + 1, removedProjectIds: [], issuedAt: (this.p.now ?? (() => new Date().toISOString()))(),
    };
    return { kind: 'answer', status: 403, contentType: 'application/json', json: { code: REVOKED_CODE, statement, signature: await this.signer.sign(statementText(statement)) }, retryAfterMs: null };
  }
}
