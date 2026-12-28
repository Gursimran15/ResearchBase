import { mergeFields, sameValue, type FieldConflict } from './merge';

/**
 * The client's side of record synchronization (V02_PLAN increment 9, ADR 0014), as pure functions over plain data.
 * A store (the desktop core's SQLite) keeps, per synchronized record, its local data, whether it is deleted, the
 * server version it last agreed with, and the server body of that version (`base`). With these, the client:
 *
 * - **pushes** each record's present state as one operation, with the identifier of its latest queued change
 *   (`planPush`). The store keeps the operations exactly as planned until each is answered and sends the same ones
 *   again after a lost answer; nothing new is planned and nothing is pulled before that. The server takes an
 *   identifier only for the same content, so a change merged or edited meanwhile must not go out under one already
 *   used (review M21-02);
 * - **reads each answer** (`readAnswer`): accepted, a conflict merged field by field over the agreed base, or a
 *   refusal kept aside in quarantine with its reason, never dropped;
 * - **takes in what it pulls** (`takePulled`): a record with no change waiting is replaced by the server's; one with a
 *   change waiting, or refused and kept aside, is merged and keeps its change.
 *
 * Clocks never decide. A deletion is never undone by an edit: an edit that meets a deletion on the server is kept,
 * marked (`deletedThere`), and nothing of it is sent until the person restores the record or lets it go (D-42).
 */

/** The shared work of a project (ADR 0021): annotations shared by their author, pages, discussions, comments, reading sessions. */
export type TalkKind = 'shared-annotation' | 'page' | 'discussion' | 'comment' | 'session';
export const TALK_KINDS: readonly TalkKind[] = ['shared-annotation', 'page', 'discussion', 'comment', 'session'];
export type SyncKind = 'work' | 'membership' | 'collection' | TalkKind;
export const SYNC_KINDS: readonly SyncKind[] = ['work', 'membership', 'collection', ...TALK_KINDS];
export const isTalkKind = (kind: string): kind is TalkKind => (TALK_KINDS as readonly string[]).includes(kind);

/** A paper's fields that travel; the others (tags, review marks, import source, local counts) stay on the device. */
export const WORK_FIELDS = [
  'title', 'entryType', 'authors', 'year', 'venue', 'volume', 'number', 'pages', 'publisher', 'series', 'editors', 'doi', 'arxiv', 'url', 'abstract',
  'citationKey', 'keyAliases', 'keySource', 'status', 'statusConfirmed',
] as const;

type Data = Readonly<Record<string, unknown>>;

/** The fields of each kind's server body this version knows. */
const KNOWN: Record<SyncKind, readonly string[]> = { work: WORK_FIELDS, membership: ['workId', 'collectionId'], collection: ['name', 'parentId'],
  'shared-annotation': ['workId', 'category', 'text', 'quote', 'page'], page: ['title', 'text', 'workId', 'handout', 'idea'], discussion: ['title', 'workId', 'settled'],
  comment: ['onKind', 'on', 'text'], session: ['workId', 'date', 'presenterId', 'handoutPageId', 'archived', 'questions'],
};

/** What the server takes: the size of one record's body, and of one request with room for its frame (1 MiB there). */
export const BODY_MAX = 262_144;
export const PUSH_BYTES = 900_000;

/** A synchronized record as the store holds it. */
export interface LocalRecord {
  id: string;
  kind: SyncKind;
  data: Data;
  deleted: boolean;
  /** The server version this record last agreed with; null if it was never accepted by the server. */
  serverVersion: number | null;
  /** The server body of that version, which a merge starts from; null with `serverVersion`. */
  base: Data | null;
  /** Whether the server's version is deleted. A record here that is not deleted while this holds was restored here. */
  baseDeleted: boolean;
  /**
   * The server deleted the record while it was changed here, and the person has not decided yet. Set by the
   * `deleted-there` outcomes; cleared when the person restores the record or lets it go, or someone else restores it.
   */
  deletedThere?: boolean;
  /** Its version is from before the server was restored from a backup, and the restored server has not said yet what it holds (ADR 0022). */
  beforeRestore?: boolean;
}

/** A change queued by the store, oldest first. */
export interface QueuedChange {
  seq: number;
  opId: string;
  recordId: string;
}

/** The operation the server takes (`packages/server/src/records.ts`, `PushOp`). */
export interface PushOp {
  opId: string;
  action: 'create' | 'edit' | 'delete' | 'restore';
  kind: SyncKind;
  id: string;
  baseVersion: number;
  body?: Record<string, unknown>;
  projectId?: string;
  place?: { id: string; projectId: string; collectionId: string | null };
}

/** A record as the server sends it. */
export interface ServerView {
  kind: SyncKind;
  id: string;
  projectId: string | null;
  version: number;
  deleted: boolean;
  body: Record<string, unknown>;
  /** For shared work: whose words it is, since when, and who removed it, as the server noted it. */
  authorId?: string;
  createdAt?: string;
  removedBy?: string;
  /** It was removed, and what it said is not given to this reader any more: the body is empty. */
  withheld?: true;
  /** On a server restored from a backup: the version the record had in it. */
  restoredFrom?: number;
  /** Only on a record changed since that restore: its body in the backup, or null if the server does not give it. */
  restoredBody?: Record<string, unknown> | null;
}

export type ServerAnswer =
  | { opId: string; status: 'accepted' | 'duplicate'; version: number }
  | { opId: string; status: 'conflict'; current: ServerView }
  | { opId: string; status: 'forbidden' | 'invalid'; reason: string }
  | { opId: string; status: 'not-found' | 'retry' };

/**
 * The server body of a record's local data, and the project it belongs to (a place or a folder). Fields of the agreed
 * `base` this version does not know, which a later one wrote, go with it unchanged: the server replaces a body
 * whole, so leaving them out would delete them for everyone (review M21-05).
 */
export function serverBody(kind: SyncKind, data: Data, base: Data | null = null): { body: Record<string, unknown>; projectId: string | null } {
  const body: Record<string, unknown> = {};
  for (const [f, v] of Object.entries(base ?? {})) if (!KNOWN[kind].includes(f)) body[f] = v;
  if (kind === 'work') {
    for (const f of WORK_FIELDS) if (data[f] !== undefined) body[f] = data[f];
    return { body, projectId: null };
  }
  if (isTalkKind(kind)) {
    for (const f of KNOWN[kind]) if (data[f] !== undefined) body[f] = data[f];
    return { body, projectId: str(data.projectId) };
  }
  if (kind === 'membership') return { body: { ...body, workId: data.workId, collectionId: data.collectionId ?? null }, projectId: str(data.projectId) };
  // A folder's restriction is refused by the server until it enforces it (review M19-07): it is not sent.
  return { body: { ...body, name: data.name, parentId: data.parentId ?? null }, projectId: str(data.projectId) };
}

/** The record's present state as the server would hold it. */
const bodyOf = (r: LocalRecord): Record<string, unknown> => serverBody(r.kind, r.data, r.base).body;

/** The size of a value's JSON in UTF-8 (the domain has no TextEncoder). */
export function jsonBytes(v: unknown): number {
  const s = JSON.stringify(v);
  let n = s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    // A surrogate pair is two units and four bytes, so one more for each half; other units above U+07FF take three.
    if (c >= 0x80) n += c < 0x800 || (c >= 0xd800 && c <= 0xdfff) ? 1 : 2;
  }
  return n;
}

/**
 * Local data for a record the server sent: its body over the fields of the local record that do not travel, so a
 * pulled paper keeps its tags and review marks on this device.
 */
export function localData(view: ServerView, existing: Data | null): Record<string, unknown> {
  if (view.kind === 'work') {
    const out: Record<string, unknown> = { ...(existing ?? {}) };
    for (const f of WORK_FIELDS) {
      if (Object.hasOwn(view.body, f)) out[f] = view.body[f];
      else delete out[f];
    }
    out.id = view.id;
    return out;
  }
  if (isTalkKind(view.kind)) {
    // Nothing of it stays on this device but what the server sent: removed words go from here too.
    const who = { authorId: view.authorId ?? existing?.authorId ?? '', createdAt: view.createdAt ?? existing?.createdAt ?? '' };
    return { ...view.body, ...who, projectId: view.projectId, ...(view.removedBy ? { removedBy: view.removedBy } : {}), ...(view.withheld ? { withheld: true } : {}) };
  }
  if (view.kind === 'membership') {
    return { ...(existing ?? {}), workId: view.body.workId, collectionId: view.body.collectionId ?? null, projectId: view.projectId };
  }
  return { ...(existing ?? {}), id: view.id, name: view.body.name, parentId: view.body.parentId ?? null, projectId: view.projectId, restrictedTo: existing?.restrictedTo ?? null };
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The records a new one builds on. */
function needs(r: LocalRecord): (string | null)[] {
  switch (r.kind) {
    case 'work': return [];
    case 'membership': return [str(r.data.workId), str(r.data.collectionId)];
    case 'collection': return [str(r.data.parentId)];
    case 'comment': return [str(r.data.on)];
    case 'session': return [str(r.data.workId), str(r.data.handoutPageId)];
    default: return [str(r.data.workId)];
  }
}

/** What a push sends, and which queued changes each operation answers for. */
export interface PushPlan {
  ops: PushOp[];
  /** The queued changes each operation settles once the server has it, by operation identifier. */
  covers: Record<string, number[]>;
  /** Queued changes with nothing left to send (a record created and deleted before it was ever sent). */
  settled: number[];
  /** Changes of records deleted on the server meanwhile: to be held until the person decides, never sent (M21-01). */
  held: { recordId: string; changes: number[] }[];
  /** Changes the server would refuse unread, and with them the whole request: to be kept aside, not sent (M21-06). */
  unsendable: { recordId: string; changes: number[]; reason: string }[];
}

/**
 * The operations for the changes queued, at most `max` and `maxBytes` of JSON (a single larger one goes alone), one
 * per record, from each record's present state. A paper not yet on the server is sent with its first place, a place
 * waiting to be sent in the same batch; a paper with no place waiting stays queued, since the server takes no paper
 * without one. A place or folder whose paper or parent folder is not on the server yet waits for it.
 */
export function planPush(queue: readonly QueuedChange[], recordOf: (id: string) => LocalRecord | null, max = 200, maxBytes = PUSH_BYTES): PushPlan {
  const byRecord = new Map<string, QueuedChange[]>();
  for (const q of queue) {
    const list = byRecord.get(q.recordId);
    if (list) list.push(q);
    else byRecord.set(q.recordId, [q]);
  }
  const ops: PushOp[] = [];
  const covers: Record<string, number[]> = {};
  const settled: number[] = [];
  const held: PushPlan['held'] = [];
  const unsendable: PushPlan['unsendable'] = [];
  const claimed = new Set<string>();
  const inBatch = new Set<string>();
  let bytes = '{"ops":[]}'.length;
  let full = false;
  /** Records that are on the server, or will be once this batch is taken in order. */
  const known = (id: string | null | undefined): boolean => {
    if (!id) return true;
    const r = recordOf(id);
    return r !== null && (r.serverVersion !== null || inBatch.has(id));
  };
  const add = (op: PushOp, changes: QueuedChange[]) => {
    const size = jsonBytes(op) + 1;
    // Later operations may build on earlier ones: what does not fit waits with everything after it.
    if (ops.length && bytes + size > maxBytes) {
      full = true;
      return;
    }
    bytes += size;
    ops.push(op);
    inBatch.add(op.id);
    if (op.place) inBatch.add(op.place.id);
    covers[op.opId] = changes.map((c) => c.seq);
  };
  /** New places queued, by their paper; read once, when the first new paper asks (review M21-08). */
  let places: Map<string, LocalRecord[]> | null = null;
  const placesOf = (workId: string): LocalRecord[] => {
    if (!places) {
      places = new Map();
      for (const id of byRecord.keys()) {
        const m = recordOf(id);
        if (!m || m.kind !== 'membership' || m.serverVersion !== null || m.deleted || !str(m.data.projectId)) continue;
        const w = str(m.data.workId) ?? '';
        const list = places.get(w);
        if (list) list.push(m);
        else places.set(w, [m]);
      }
    }
    return places.get(workId) ?? [];
  };
  /** A paper's new place in a project goes before what was said about the paper there. */
  const waitsForPlace = (r: LocalRecord, projectId: string | null): boolean =>
    isTalkKind(r.kind) && placesOf(str(r.data.workId) ?? '').some((m) => m.data.projectId === projectId && !inBatch.has(m.id));
  for (const [id, changes] of byRecord) {
    if (full || ops.length >= max) break;
    if (claimed.has(id)) continue;
    const r = recordOf(id);
    const latest = changes[changes.length - 1]!;
    const seqs = changes.map((c) => c.seq);
    if (!r) {
      settled.push(...seqs);
      continue;
    }
    if (r.deletedThere) {
      // Deleted on both sides: agreed. Otherwise no change of it, however new, may bring it back.
      if (r.deleted) settled.push(...seqs);
      else held.push({ recordId: id, changes: seqs });
      continue;
    }
    const { body, projectId } = serverBody(r.kind, r.data, r.base);
    if (!r.deleted && JSON.stringify(body).length > BODY_MAX) {
      unsendable.push({ recordId: id, changes: seqs, reason: 'This is larger than the server takes. Make it smaller, then try again.' });
      continue;
    }
    if (!r.deleted && r.kind !== 'work' && !projectId) {
      unsendable.push({ recordId: id, changes: seqs, reason: 'This belongs to no project, so it cannot be shared. Add it to a project first.' });
      continue;
    }
    if (r.serverVersion === null) {
      if (r.deleted) {
        settled.push(...changes.map((c) => c.seq));
        continue;
      }
      if (r.kind === 'work') {
        const place = placesOf(id).find((m) => known(str(m.data.collectionId)));
        if (!place) continue;
        claimed.add(place.id);
        const pp = serverBody('membership', place.data);
        add(
          { opId: latest.opId, action: 'create', kind: 'work', id, baseVersion: 0, body, place: { id: place.id, projectId: pp.projectId!, collectionId: (pp.body.collectionId as string | null) ?? null } },
          [...changes, ...(byRecord.get(place.id) ?? [])],
        );
        continue;
      }
      // A place needs its paper and folder; a folder its parent; what is said, its paper in that project.
      if (!needs(r).every((n) => known(n)) || waitsForPlace(r, projectId)) continue;
      add({ opId: latest.opId, action: 'create', kind: r.kind, id, baseVersion: 0, body, ...(projectId ? { projectId } : {}) }, changes);
      continue;
    }
    if (r.deleted) {
      if (r.baseDeleted) settled.push(...changes.map((c) => c.seq));
      // The server keeps a paper's last place: where a new one still waits for its folder, the old one goes after it.
      else if (r.kind === 'membership' && placesOf(str(r.data.workId) ?? '').some((m) => !inBatch.has(m.id))) continue;
      else add({ opId: latest.opId, action: 'delete', kind: r.kind, id, baseVersion: r.serverVersion }, changes);
      continue;
    }
    if (r.baseDeleted) {
      // Restored here by the person: the server restores its deleted version first; a changed body follows as an
      // edit (`readAnswer` says so, review M21-03).
      add({ opId: latest.opId, action: 'restore', kind: r.kind, id, baseVersion: r.serverVersion }, changes);
      continue;
    }
    if (r.base && sameValue(r.base, body)) {
      settled.push(...changes.map((c) => c.seq));
      continue;
    }
    if (r.kind === 'session' && !known(str(r.data.handoutPageId))) continue;
    add({ opId: latest.opId, action: 'edit', kind: r.kind, id, baseVersion: r.serverVersion, body }, changes);
  }
  return { ops, covers, settled, held, unsendable };
}

/**
 * A record changed here and deleted there. `data` is ours merged with what others changed before the deletion, over
 * the deleted version as the new base: restored later, it differs from that version by our own changes only, so no
 * one's earlier change is taken back with it (review M22-01).
 */
export interface DeletedThere {
  kind: 'deleted-there';
  serverVersion: number;
  base: Record<string, unknown>;
  data: Record<string, unknown>;
  conflicts: FieldConflict[];
}

/** What the store does with an answer to one operation. */
export type AnswerOutcome =
  /**
   * The server has it: record the version and the body sent as the new base; the changes it covers are done. `place`
   * is the paper's first place, now on the server with it. `pending`: a restored record was changed here too; unless
   * a change of it is queued already, queue one under a new identifier.
   */
  | { kind: 'agreed'; serverVersion: number; base: Record<string, unknown>; baseDeleted: boolean; pending: boolean; place?: { id: string; serverVersion: number; base: Record<string, unknown> } }
  /**
   * Another change reached the server first. The record takes the server's version as its base and `data` as its
   * local state; `pending` says whether something of ours is still to send. `conflicts` lists fields both sides
   * changed differently: the server's value was kept and ours is reported, never silently lost. When the operation
   * created a paper, its place did not go with it: the place's own changes stay queued. `deleted` is the local state.
   */
  | { kind: 'rebased'; serverVersion: number; base: Record<string, unknown>; baseDeleted: boolean; data: Record<string, unknown>; deleted: boolean; pending: boolean; conflicts: FieldConflict[] }
  /** An edit met a deletion on the server. Our text is kept; the person restores the record or lets it go. */
  | DeletedThere
  /**
   * Refused: kept aside with the reason, not sent again by itself. It still counts as waiting for `takePulled`, so
   * the text typed is not replaced by the next version pulled (review M21-04).
   */
  | { kind: 'quarantined'; reason: string }
  /** Access changed while it was decided: sent again later, unchanged. */
  | { kind: 'later' };

export function readAnswer(answer: ServerAnswer, op: PushOp, local: LocalRecord): AnswerOutcome {
  switch (answer.status) {
    case 'accepted':
    case 'duplicate': {
      const base = { ...(op.body ?? local.base ?? bodyOf(local)) };
      return {
        kind: 'agreed', serverVersion: answer.version, base, baseDeleted: op.action === 'delete',
        pending: op.action === 'restore' && !local.deleted && !sameValue(base, bodyOf(local)),
        ...(op.place ? { place: { id: op.place.id, serverVersion: 1, base: { workId: op.id, collectionId: op.place.collectionId } } } : {}),
      };
    }
    case 'retry':
      return { kind: 'later' };
    case 'forbidden':
    case 'invalid':
      return { kind: 'quarantined', reason: answer.reason };
    case 'not-found':
      return { kind: 'quarantined', reason: 'The server does not show this record to you: it may have left your projects. Ask the project’s owner if you need it.' };
    case 'conflict':
      // The version the edit was based on is still the current one: the server refuses a move that would put a folder
      // inside itself this way. Merging gives the same move again, for ever.
      if (op.action === 'edit' && !answer.current.deleted && answer.current.version === op.baseVersion) {
        return { kind: 'quarantined', reason: 'This would put a folder inside itself, with the changes others made. Choose another place for it.' };
      }
      return rebase(answer.current, local);
  }
}

/**
 * The answers to a push, in its order, where an operation refused as `not-found` only because it builds on one the
 * server asked to have again (`retry`) is to be sent again with it (review M21-08). Operations without an answer are
 * left out.
 */
export function deferDependents(ops: readonly PushOp[], answers: readonly ServerAnswer[]): ServerAnswer[] {
  const byOp = new Map(answers.map((a) => [a.opId, a]));
  const later = new Set<string>();
  const out: ServerAnswer[] = [];
  for (const op of ops) {
    let a = byOp.get(op.opId);
    const on = [op.body?.workId, op.body?.collectionId, op.body?.parentId, op.place?.collectionId, op.body?.on, op.body?.handoutPageId];
    if (a?.status === 'not-found' && on.some((n) => typeof n === 'string' && later.has(n))) a = { opId: op.opId, status: 'retry' };
    if (!a || a.status === 'retry') {
      later.add(op.id);
      if (op.place) later.add(op.place.id);
    }
    if (a) out.push(a);
  }
  return out;
}

/**
 * Our state over another server version of the same record. Whenever the agreed base moves, the local data is merged
 * with it, whatever is deleted on either side: a base moved alone would make every change of others since the old one
 * look like ours, and a later restore would take it back (review M22-01). `ours`: something of ours is in it.
 */
function merged(current: ServerView, local: LocalRecord): { data: Record<string, unknown>; changed: boolean; ours: boolean; conflicts: FieldConflict[] } {
  const m = mergeFields(local.base ?? {}, bodyOf(local), current.body);
  // Two people who confirm a status at once do not disagree. The server's stays, and counts only for the status it names.
  m.conflicts = m.conflicts.filter((c) => !(current.kind === 'work' && c.field === 'statusConfirmed'));
  return { data: localData({ ...current, body: m.merged }, local.data), changed: m.changed, ours: m.changed || m.conflicts.length > 0, conflicts: m.conflicts };
}

/** A conflict's newer server version, with our state merged over it. */
function rebase(current: ServerView, local: LocalRecord): AnswerOutcome {
  const m = merged(current, local);
  const at = { serverVersion: current.version, base: { ...current.body }, data: m.data, conflicts: m.conflicts };
  // An edit meets a deletion: it never brings the record back by itself.
  if (current.deleted && !local.deleted && m.ours) return { kind: 'deleted-there', ...at };
  // Deleted there, and here too or with nothing of ours left in it: both agree. Our deletion that met an edit is sent
  // again against the new version (the edit stays recoverable there).
  return { kind: 'rebased', ...at, baseDeleted: current.deleted, deleted: local.deleted || current.deleted, pending: !current.deleted && (local.deleted || m.changed) };
}

/** What the store does with a pulled record. */
export type PulledOutcome =
  | { kind: 'ignore' }
  /** Write `data` with the server's version as base; nothing of ours waits (any queued change is settled). */
  | { kind: 'replace'; data: Record<string, unknown>; deleted: boolean; serverVersion: number; base: Record<string, unknown>; conflicts: FieldConflict[] }
  /**
   * Ours waits to be sent, or was refused and is kept aside: write the merge over the new base and keep the change
   * as it was. `pending` false: nothing of ours is left in it, and its changes are done. A record marked
   * `deletedThere` was restored by someone: the mark goes.
   */
  | { kind: 'merge'; data: Record<string, unknown>; serverVersion: number; base: Record<string, unknown>; pending: boolean; conflicts: FieldConflict[] }
  /** Ours waits, and the server deleted the record: keep ours, mark it, and hold its changes (`deletedThere`). */
  | DeletedThere
  /**
   * The server went back to a backup, and something here is not in it, whoever wrote it. It stays, merged with what the
   * server was sent since the restore, and the person decides whether it goes to the server again (ADR 0022).
   */
  | { kind: 'newer-here'; data: Record<string, unknown>; serverVersion: number; base: Record<string, unknown>; conflicts: FieldConflict[] };

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/**
 * What the backup held of a record: the server's state, unless it was changed since the restore (review M28-01). Where
 * that is not known, two values stand against each other as a conflict, and one stands against none.
 */
function inBackup(view: ServerView, mine: Record<string, unknown>): Record<string, unknown> {
  if (view.restoredFrom !== undefined && view.restoredBody === undefined) return view.body;
  if (view.restoredBody) return view.restoredBody;
  return Object.fromEntries([...new Set([...Object.keys(mine), ...Object.keys(view.body)])].flatMap((f) => (isEmpty(mine[f]) ? [[f, mine[f]]] : isEmpty(view.body[f]) ? [[f, view.body[f]]] : [])));
}

/** `waiting`: a change of this record is queued, held for the person, or kept aside after a refusal. */
export function takePulled(view: ServerView, local: LocalRecord | null, waiting: boolean): PulledOutcome {
  // The versions of a restored server say nothing about which state is newer: the version in its backup does.
  if (local?.beforeRestore && local.serverVersion !== null && !view.withheld && (view.restoredFrom === undefined || local.serverVersion > view.restoredFrom)) {
    const m = merged(view, { ...local, base: inBackup(view, bodyOf(local)) });
    const at = { serverVersion: view.version, base: { ...view.body }, data: m.data, conflicts: m.conflicts };
    if (local.deleted) return view.deleted ? { kind: 'replace', ...at, deleted: true } : { kind: 'newer-here', ...at, data: { ...local.data }, conflicts: [] };
    // Brought back from Trash and changed after the backup (review M28-06), or deleted by someone since the restore.
    if (view.deleted) return m.ours ? { kind: 'deleted-there', ...at } : { kind: 'replace', ...at, deleted: true };
    return m.changed ? { kind: 'newer-here', ...at } : { kind: 'replace', ...at, deleted: false };
  }
  // The same version says something new of shared work: removed words given to a new admin, or taken from a former one
  // (review M27-01), and the server's time instead of this computer's (M27-04).
  const wasHidden = local !== null && (local.data.withheld === true || local.data.gone === true);
  const given = local !== null && isTalkKind(view.kind) && view.version === local.serverVersion &&
    (wasHidden !== (view.withheld === true) || (!view.withheld && view.createdAt !== undefined && view.createdAt !== local.data.createdAt));
  if (local && local.serverVersion !== null && view.version <= local.serverVersion && !given) return { kind: 'ignore' };
  // Removed by someone else while it was changed here: there is nothing to merge with, and what was typed stays until
  // the person lets it go. `gone`: then nothing of it is kept (`SyncStore.discard`).
  if (local && waiting && view.withheld && !local.deleted && !sameValue(local.base ?? {}, bodyOf(local))) {
    return { kind: 'deleted-there', serverVersion: view.version, base: { ...(local.base ?? {}) }, data: { ...local.data, gone: true }, conflicts: [] };
  }
  if (!local || !waiting || view.withheld) {
    return { kind: 'replace', data: localData(view, local?.data ?? null), deleted: view.deleted, serverVersion: view.version, base: { ...view.body }, conflicts: [] };
  }
  const m = merged(view, local);
  const at = { serverVersion: view.version, base: { ...view.body }, data: m.data, conflicts: m.conflicts };
  if (!view.deleted) return { kind: 'merge', ...at, pending: local.deleted || m.changed };
  if (!local.deleted && m.ours) return { kind: 'deleted-there', ...at };
  // Deleted on both sides, or only something that never travels was changed here (a tag): the deletion stands.
  return { kind: 'replace', ...at, deleted: true };
}
