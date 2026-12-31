import { closureOf, evalRule, holds, judge, type Charter } from './charter';
import { keyOf, type DeviceId, type Id, type Keyring, type Op, type Pack, type ScopeId, type Statement } from './types';

/**
 * The state of one replica (ADR 0062 revision 2, §2):
 *
 *   state(files, keys) = records(validPacks(judge(statements(files)), readablePacks(files, keys)))
 *
 * Statements are all readable to a member (one charter key, §5.1), so the charter never depends on the keys held. Packs
 * open only under an epoch key the replica holds; the others are counted by scope and epoch from their plain header
 * (§1.3) and never guessed at.
 */

export interface Files {
  statements: readonly Statement[];
  /** Packs as read from the folder: anything that is not a well-shaped pack is malformed, never an error (R6-2b-06). */
  packs: readonly unknown[];
}

const str = (x: unknown): x is string => typeof x === 'string';
const isOp = (x: unknown): x is Op => {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return false;
  const o = x as Record<string, unknown>;
  return str(o.record) && (o.deleted === undefined || typeof o.deleted === 'boolean') && (o.replaces === undefined || (Array.isArray(o.replaces) && o.replaces.every(str)));
};
/** Whether a value read from the folder has the shape of a pack (§1.3). */
export function isPack(x: unknown): x is Pack {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return false;
  const p = x as Record<string, unknown>;
  return str(p.id) && str(p.device) && str(p.scope) && str(p.epoch) && str(p.under) && (p.prev === null || str(p.prev)) && Array.isArray(p.ops) && p.ops.every(isOp);
}

/** One pack per id: when two files claim one id with different contents, the lowest canonical form (R6-2-12). */
export function uniquePacks(packs: readonly Pack[]): Map<Id, Pack> {
  const byId = new Map<Id, Pack>();
  for (const p of packs) {
    const had = byId.get(p.id);
    if (!had || JSON.stringify(p) < JSON.stringify(had)) byId.set(p.id, p);
  }
  return byId;
}

/** A pack is valid iff every condition of §4.3 holds. An `accept` from someone who may cut its device and reads its
 * scope overrides the conditions of accepted sets (the device's cuts and leaves, a replaced grant's tips), never who
 * may write, which epochs exist, or who is in a restricted project (R6-2-12). */
export function validPacks(charter: Charter, packs: readonly Pack[]): Set<Id> {
  const byId = uniquePacks(packs);
  const closure = (device: DeviceId, scope: ScopeId) => (tip: Id | null) => closureOf(byId, tip, (x) => x.device === device && x.scope === scope);
  const cache = new Map<string, ReturnType<typeof evalRule>>();
  const memo = (key: string, f: () => ReturnType<typeof evalRule>) => {
    const had = cache.get(key);
    if (had) return had;
    const v = f();
    cache.set(key, v);
    return v;
  };
  const out = new Set<Id>();
  for (const p of byId.values()) {
    const d = charter.devices.get(p.device);
    if (!d || !charter.persons.has(d.person)) continue;
    if (!charter.rules.epochs(p.scope).has(p.epoch)) continue;
    if (!charter.rules.writingGrant(p.device, p.under)) continue;
    const c = closure(p.device, p.scope);
    const inDevice = holds(memo(`d|${p.device}|${p.scope}`, () => evalRule(charter.rules.device(p.device, p.scope), c)), p.id);
    const inGrant = d.owner || holds(memo(`g|${p.under}|${p.device}|${p.scope}`, () => evalRule(charter.rules.grant(p.under, p.device, p.scope), c)), p.id);
    const inProject = holds(memo(`p|${p.device}|${p.scope}`, () => evalRule(charter.rules.project(p.device, p.scope), c)), p.id);
    if (inProject && ((inDevice && inGrant) || charter.rules.accepted(p.device, p.scope).has(p.id))) out.add(p.id);
  }
  return out;
}

export interface RecordState {
  /** The head shown: the only head; for a conflict a head that is not a deletion when there is one (a deletion
   * concurrent with an edit keeps the edit, B-6), the lowest id among those. Chosen from the heads alone. */
  shown: { op: string; body?: unknown; deleted: boolean };
  /** Every head; more than one is a conflict, shown beside `shown`. */
  heads: readonly string[];
}

const opId = (p: Pack, i: number) => `${p.id}:${i}`;
/** A record's key: its scope and its id within the scope, so that no record spans two scopes (R6-2-05). */
export const recordKey = (scope: ScopeId, record: string) => `${scope}/${record}`;

/** The merge (§6.1, kept from ADR 0058): heads by replacement within a record, transitive through set-aside operations. */
export function records(valid: readonly Pack[], setAside: readonly Pack[] = []): Map<string, RecordState> {
  const ops = new Map<string, { record: string; op: Op; valid: boolean }>();
  for (const p of valid) p.ops.forEach((op, i) => ops.set(opId(p, i), { record: recordKey(p.scope, op.record), op, valid: true }));
  for (const p of setAside) p.ops.forEach((op, i) => { if (!ops.has(opId(p, i))) ops.set(opId(p, i), { record: recordKey(p.scope, op.record), op, valid: false }); });
  const replaced = new Set<string>();
  for (const [, o] of ops) {
    if (!o.valid) continue;
    const walk = [...(o.op.replaces ?? [])];
    while (walk.length) {
      const r = walk.pop()!;
      const target = ops.get(r);
      if (replaced.has(r) || (target && target.record !== o.record)) continue;
      replaced.add(r);
      // Through a set-aside operation: what it replaced is replaced too.
      if (target && !target.valid) walk.push(...(target.op.replaces ?? []));
    }
  }
  const byRecord = new Map<string, string[]>();
  for (const [id, o] of ops) if (o.valid && !replaced.has(id)) byRecord.set(o.record, [...(byRecord.get(o.record) ?? []), id]);
  const out = new Map<string, RecordState>();
  for (const [record, heads] of [...byRecord].sort(([a], [b]) => (a < b ? -1 : 1))) {
    heads.sort();
    const kept = heads.filter((h) => ops.get(h)!.op.deleted !== true);
    const shownId = (kept.length ? kept : heads)[0]!;
    const first = ops.get(shownId)!.op;
    out.set(record, { shown: { op: shownId, body: first.body, deleted: first.deleted === true }, heads });
  }
  return out;
}

/** A folder record's body (§6.1): its parent is another record of the same scope, or none. */
export interface FolderBody { folder: true; parent: string | null }
const isFolder = (b: unknown): b is FolderBody => typeof b === 'object' && b !== null && (b as FolderBody).folder === true && ((b as FolderBody).parent === null || typeof (b as FolderBody).parent === 'string');

export interface FolderPlace {
  /** The parent the folder is shown under (a record key), or null for the scope's top. */
  parent: string | null;
  /** The parent its own record names (a record id in its scope); kept even when missing, deleted or breaking a cycle. */
  named: string | null;
  /** Shown at the top because its parent is missing, deleted or not a folder (the reference is kept). */
  missingParent: boolean;
  /** Shown at the top to break a cycle: the highest key of each cycle (§6.1, B-6). */
  breaksCycle: boolean;
}

/** Folders as shown: every folder reachable from its scope's top, cycles broken at the highest key (§6.1, B-6). */
export function folderTree(state: ReadonlyMap<string, RecordState>): Map<string, FolderPlace> {
  const folders = new Map<string, string | null>();
  for (const [key, r] of state) {
    if (r.shown.deleted || !isFolder(r.shown.body)) continue;
    const scope = key.slice(0, key.indexOf('/'));
    folders.set(key, r.shown.body.parent === null ? null : recordKey(scope, r.shown.body.parent));
  }
  const out = new Map<string, FolderPlace>();
  for (const [key, parent] of folders) {
    const missing = parent !== null && !folders.has(parent);
    out.set(key, { parent: missing ? null : parent, named: parent === null ? null : parent.slice(parent.indexOf('/') + 1), missingParent: missing, breaksCycle: false });
  }
  // The parent links form a functional graph, so its cycles are disjoint: each is found once and broken at its
  // highest key, whatever order the folders are visited in.
  const done = new Set<string>();
  for (const start of [...out.keys()].sort()) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let cur: string | null = start;
    while (cur !== null && !done.has(cur) && !onPath.has(cur)) {
      path.push(cur);
      onPath.add(cur);
      cur = out.get(cur)!.parent;
    }
    if (cur !== null && onPath.has(cur)) {
      const cycle = path.slice(path.indexOf(cur));
      const top = cycle.reduce((a, b) => (a > b ? a : b));
      out.set(top, { ...out.get(top)!, parent: null, breaksCycle: true });
    }
    for (const k of path) done.add(k);
  }
  return out;
}

export interface ReplicaState {
  charter: Charter;
  validPacks: ReadonlySet<Id>;
  /** Ids of what claimed to be a pack and is not well shaped: applied by none (R6-2b-06). */
  malformedPacks: ReadonlySet<Id>;
  /** Packs this replica opened that are not valid: kept, published again, applied by none. */
  setAsidePacks: ReadonlySet<Id>;
  /** Packs it cannot open, by scope and epoch (§12). */
  unreadable: ReadonlyMap<string, number>;
  records: ReadonlyMap<string, RecordState>;
}

/** A replica's state from a charter already judged (the tests pass one judged under a variant). */
export function replicaStateOf(charter: Charter, files: Files, keys: Keyring): ReplicaState {
  const shaped = files.packs.filter(isPack);
  const malformedPacks = new Set(files.packs.filter((x) => !isPack(x) && typeof x === 'object' && x !== null && str((x as { id?: unknown }).id)).map((x) => (x as { id: string }).id));
  for (const p of shaped) malformedPacks.delete(p.id);
  const unique = [...uniquePacks(shaped).values()];
  const readable = unique.filter((p) => keys.has(keyOf(p.scope, p.epoch)));
  const unreadable = new Map<string, number>();
  for (const p of unique) if (!keys.has(keyOf(p.scope, p.epoch))) unreadable.set(keyOf(p.scope, p.epoch), (unreadable.get(keyOf(p.scope, p.epoch)) ?? 0) + 1);
  const ok = validPacks(charter, readable);
  const valid = readable.filter((p) => ok.has(p.id));
  const aside = readable.filter((p) => !ok.has(p.id));
  return { charter, validPacks: ok, malformedPacks, setAsidePacks: new Set(aside.map((p) => p.id)), unreadable, records: records(valid, aside) };
}

export function replicaState(files: Files, keys: Keyring, foundId: Id): ReplicaState {
  return replicaStateOf(judge(files.statements, foundId), files, keys);
}
