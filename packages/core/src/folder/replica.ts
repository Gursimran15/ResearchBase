import { createHash } from 'node:crypto';
import { replicaState, type ReplicaState } from '@researchbase/domain/folder/state';
import { keyOf } from '@researchbase/domain/folder/types';
import type { FolderFs } from './folderFs';
import { pathOf, placeOf, type Place } from './layout';
import { isPublicKeys } from './identity';
import { charterCommitment, commitment, deriveKeys, headerOf, openObject, type SealKeys } from './seal';
import { readPack, readStatement, requestOf, type ReadStatement } from './wire';
import type { Statement } from '@researchbase/domain/folder/types';

/**
 * A replica's view of a folder group, read from its own cache (ADR 0062 §2, §9): never from the shared folder, which
 * `scan` copies into the cache under names the bytes give. Statements open under the charter key, packs under the epoch
 * keys held; the model judges them (`replicaState`). The core's part is to give the model what contracts 1 to 4 say:
 * a statement or pack whose signatures fail reaches it as malformed, with its id, and nothing here throws on what a
 * file holds.
 *
 * **The joiner's firm check (§7.3, D-177):** the founding statement whose id the invitation code carries must be held,
 * open under the charter key and name the code's group, before anything of the group is shown or written. Until it is
 * held the view waits; a founding statement naming another group refuses the folder.
 */

/** The keys a replica holds, raw (32 bytes each); epochs by `keyOf(scope, epoch)`. */
export interface HeldKeys {
  charter: Uint8Array | null;
  epochs: ReadonlyMap<string, Uint8Array>;
  /** Charter keys given that could not be checked yet: the founding statement is not held under any of them. */
  unverified?: number;
}

/** Keys as wraps give them, before any is checked: every candidate kept, none displacing another. */
export interface KeyCandidates {
  charters: readonly Uint8Array[];
  epochs: ReadonlyMap<string, readonly Uint8Array[]>;
}

/**
 * The keys a replica may use (§5.1, R6-3-01). A wrap authenticates no sender, so what it gives is a candidate only:
 * the charter key is the one under which the pinned founding statement opens, with its signature holding, and commits
 * to that very key; an epoch key is the candidate its epoch statement, read under that charter key, commits to. A wrap
 * with another charter key, or a wrong key for an epoch, is ignored whatever its name, and never displaces a good one.
 */
/**
 * Reading again what was read (R6-3-09). The cache is content-addressed: a file's name is the hash of its bytes, so the
 * names a place holds say exactly what it holds. A result is kept per cache and kind with the names and keys it was
 * made from, and given again while they are the same. `replicaRuns` counts the reads actually made, for tests.
 */
export const replicaRuns = { views: 0, keys: 0 };
const memo = new WeakMap<FolderFs, Map<string, { sig: string; value: unknown }>>();

async function namesIn(cache: FolderFs, place: Place): Promise<string> {
  // A cache only this process writes counts its changes: nothing to list (R6-3b-12).
  if (cache.changes) return `#${cache.changes(place)}`;
  const spread = place === 'ops' || place === 'files';
  const dirs = spread ? (await cache.list(place)).filter((e) => e.kind === 'folder').map((e) => `${place}/${e.name}`).sort() : [place];
  const out: string[] = [];
  for (const dir of dirs) for (const e of await cache.list(dir)) if (e.kind === 'file') out.push(`${dir}/${e.name}`);
  return out.sort().join('\n');
}

const digest = (...parts: (string | Uint8Array)[]): string => {
  const h = createHash('sha256');
  for (const p of parts) h.update(typeof p === 'string' ? p : Buffer.from(p)).update('\u0000');
  return h.digest('hex');
};

async function once<T>(cache: FolderFs, kind: string, sig: string, make: () => Promise<T>): Promise<T> {
  let kept = memo.get(cache);
  if (!kept) memo.set(cache, (kept = new Map()));
  const was = kept.get(kind);
  if (was && was.sig === sig) return was.value as T;
  const value = await make();
  kept.set(kind, { sig, value });
  return value;
}

export async function verifiedKeys(cache: FolderFs, given: KeyCandidates, foundId: string): Promise<HeldKeys> {
  if (!given.charters.length) return { charter: null, epochs: new Map() };
  const candidates = [...given.charters.map((k) => digest('c', k)), ...[...given.epochs].flatMap(([e, ks]) => ks.map((k) => digest('e', e, k)))].sort();
  const sig = digest(foundId, await namesIn(cache, 'charter'), ...candidates);
  return once(cache, `keys:${foundId}`, sig, () => {
    replicaRuns.keys += 1;
    return checkKeys(cache, given, foundId);
  });
}

async function checkKeys(cache: FolderFs, given: KeyCandidates, foundId: string): Promise<HeldKeys> {
  const files = await filesOf(cache, 'charter');
  for (const key of given.charters) {
    const sk = deriveKeys(key);
    const opened = files.map((f) => openObject(sk, f.bytes)).flatMap((o) => (o && o.kind === 'statement' ? [o.object] : []));
    // A copy with a broken signature has the founding statement's id (the id leaves out `sig`): only a reading that
    // holds is taken, whatever the files' order (R6-3c-01).
    const founding = opened.find((o) => {
      const r = readStatement(o, null);
      return r?.id === foundId && !r.problem;
    });
    const read = founding === undefined ? null : readStatement(founding, null);
    const body = (founding as { body?: { kind?: unknown; charter?: unknown; recovery?: unknown } } | undefined)?.body;
    if (!read || read.problem || body?.kind !== 'found' || body.charter !== charterCommitment(key)) continue;
    const recovery = typeof body.recovery === 'string' ? body.recovery : null;
    const committed = new Map<string, string>();
    for (const o of opened) {
      const b = (o as { body?: { kind?: unknown; scope?: unknown; key?: unknown } }).body;
      if (b?.kind !== 'epoch' || typeof b.scope !== 'string' || typeof b.key !== 'string') continue;
      const r = readStatement(o, recovery);
      if (r && !r.problem) committed.set(keyOf(b.scope, r.id), b.key);
    }
    const epochs = new Map<string, Uint8Array>();
    for (const [k, candidates] of given.epochs) {
      const want = committed.get(k);
      const good = want === undefined ? undefined : candidates.find((raw) => commitment(raw) === want);
      if (good) epochs.set(k, good);
    }
    return { charter: key, epochs };
  }
  return { charter: null, epochs: new Map(), unverified: given.charters.length };
}

export type Standing =
  | { kind: 'ready' }
  /** The charter key is not held yet (a joiner before approval): nothing can be judged. */
  | { kind: 'no-key' }
  /** The founding statement the code names is not in the cache yet. */
  | { kind: 'waiting-for-founding' }
  /** The founding statement does not hold, or names another group: this is not the group of the invitation. */
  | { kind: 'not-this-group'; why: string };

export interface ReplicaView {
  standing: Standing;
  /** The model's judgement and the records it gives; null unless `ready`. */
  state: ReplicaState | null;
  groupName: string | null;
  /** Names carried by requests, by device: shown, never deciding (contract 2). */
  names: ReadonlyMap<string, string>;
  /** Statements and packs given to the model as malformed, and why (contract 1). */
  problems: readonly { id: string; problem: string }[];
  /** Files of the cache that open under no key held or hold nothing readable: kept and published, applied by none. */
  unopened: readonly { place: Place; name: string; why: string }[];
  /** Packs this replica cannot open, counted by scope and epoch from their plain header (§12). */
  unreadable: ReadonlyMap<string, number>;
  /** The packs it opened, as given to the model; which are valid is `state.validPacks`. */
  packs: readonly unknown[];
  /** The statements given to the model. */
  statements: readonly Statement[];
  /** Each device's box key, from the requests that statements without problems carry: what a wrap for it is sealed to. */
  boxes: ReadonlyMap<string, string>;
  /** The name of the file in `charter/` that holds the founding statement, once read: with the marker, what makes a folder the group's (§9, R6-3b-09). */
  foundingFile: string | null;
}

async function filesOf(cache: FolderFs, place: Place): Promise<{ name: string; bytes: Uint8Array }[]> {
  const spread = place === 'ops' || place === 'files';
  const dirs = spread ? (await cache.list(place)).filter((e) => e.kind === 'folder').map((e) => `${place}/${e.name}`) : [place];
  const out: { name: string; bytes: Uint8Array }[] = [];
  for (const dir of dirs) {
    for (const e of await cache.list(dir)) {
      const at = placeOf(`${dir}/${e.name}`);
      if (e.kind !== 'file' || !at || at.place !== place) continue;
      out.push({ name: at.name, bytes: await cache.read(pathOf(place, at.name)) });
    }
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const isPackHeader = (h: unknown): h is { scope: string; epoch: string } =>
  typeof h === 'object' && h !== null && typeof (h as { scope?: unknown }).scope === 'string' && typeof (h as { epoch?: unknown }).epoch === 'string';

/** Reads the cache into the model's judgement, for a group whose code names `group` and founding statement `foundId`. */
export async function readReplica(cache: FolderFs, keys: HeldKeys, group: string, foundId: string): Promise<ReplicaView> {
  const held = [...keys.epochs].map(([k, raw]) => digest(k, raw)).sort();
  const sig = digest(group, foundId, keys.charter ?? '', String(keys.unverified ?? 0), await namesIn(cache, 'charter'), await namesIn(cache, 'ops'), ...held);
  return once(cache, `view:${group}`, sig, () => {
    replicaRuns.views += 1;
    return readAll(cache, keys, group, foundId);
  });
}

async function readAll(cache: FolderFs, keys: HeldKeys, group: string, foundId: string): Promise<ReplicaView> {
  const unopened: { place: Place; name: string; why: string }[] = [];
  const problems: { id: string; problem: string }[] = [];
  const names = new Map<string, string>();
  const empty = (standing: Standing): ReplicaView => ({ standing, state: null, groupName: null, names, problems, unopened, unreadable: new Map(), packs: [], statements: [], boxes: new Map(), foundingFile: null });
  // A charter key that cannot be checked yet: the founding statement has not arrived (or the key is not the group's).
  if (!keys.charter) return empty(keys.unverified ? { kind: 'waiting-for-founding' } : { kind: 'no-key' });
  const charterKeys = deriveKeys(keys.charter);

  // Statements: opened objects first, then read once the recovery key the founding statement names is known.
  const objects: { name: string; object: unknown }[] = [];
  for (const f of await filesOf(cache, 'charter')) {
    const o = openObject(charterKeys, f.bytes);
    if (!o || o.kind !== 'statement') unopened.push({ place: 'charter', name: f.name, why: o ? 'not a statement' : 'does not open under the charter key' });
    else objects.push({ name: f.name, object: o.object });
  }
  let found: ReadStatement | null = null;
  let foundingFile: string | null = null;
  for (const { name, object } of objects) {
    const r = readStatement(object, null);
    if (r?.id === foundId && !r.problem) {
      found = r;
      foundingFile ??= name;
    } else if (r?.id === foundId && !found) found = r;
  }
  if (!found) return empty({ kind: 'waiting-for-founding' });
  const body = found.statement.body as { kind: string; recovery?: unknown };
  if (found.problem) return empty({ kind: 'not-this-group', why: `its founding statement ${found.problem}` });
  if (body.kind !== 'found') return empty({ kind: 'not-this-group', why: 'the statement the invitation names does not found a group' });
  if (found.statement.group !== group) return empty({ kind: 'not-this-group', why: 'its founding statement names another group' });
  const recovery = typeof body.recovery === 'string' ? body.recovery : null;

  const statements: Statement[] = [];
  const boxes = new Map<string, string>();
  const readings = objects.map(({ name, object }) => ({ name, object, r: readStatement(object, recovery) }));
  // A statement's id leaves out its signature, so a copy with another signature has the same id. Where one id is read
  // both with and without a problem, the model is given only the reading that holds; the other is listed (R6-3c-01).
  const holding = new Set(readings.flatMap(({ r }) => (r && !r.problem ? [r.id] : [])));
  for (const { name, object, r } of readings) {
    if (!r) {
      unopened.push({ place: 'charter', name, why: 'not a statement' });
      continue;
    }
    if (r.problem) problems.push({ id: r.id, problem: r.problem });
    if (r.problem && holding.has(r.id)) continue;
    for (const [device, n] of Object.entries(r.names)) if (!names.has(device)) names.set(device, n);
    statements.push(r.statement);
    if (!r.problem) {
      const b = (object as { body?: Record<string, unknown> }).body ?? {};
      for (const carried of [b.founder, b.device]) {
        const req = requestOf(carried, group);
        const keys = (carried as { keys?: unknown } | undefined)?.keys;
        if (req && isPublicKeys(keys) && !boxes.has(req.request.device)) boxes.set(req.request.device, keys.box);
      }
    }
  }
  // An epoch key is used only if an epoch statement of its scope commits to it (§5.1): a wrap cannot slip in another.
  const committed = new Set<string>();
  for (const { object } of objects) {
    const o = object as { body?: { kind?: unknown; scope?: unknown; key?: unknown } };
    const r = readStatement(object, recovery);
    if (r && !r.problem && o.body?.kind === 'epoch' && typeof o.body.scope === 'string' && typeof o.body.key === 'string') committed.add(`${keyOf(o.body.scope, r.id)}\u0000${o.body.key}`);
  }

  // Packs: those whose epoch key is held are opened; the others are counted by their plain header.
  const packs: unknown[] = [];
  const keyring = new Set<string>();
  const unreadable = new Map<string, number>();
  const sealKeys = new Map<string, SealKeys>();
  for (const [k, raw] of keys.epochs) {
    if (!committed.has(`${k}\u0000${commitment(raw)}`)) {
      problems.push({ id: k.replace('\u0000', ':'), problem: 'a key given for this epoch is not the key its statement commits to: not used' });
      continue;
    }
    keyring.add(k);
    sealKeys.set(k, deriveKeys(raw));
  }
  for (const f of await filesOf(cache, 'ops')) {
    const h = headerOf(f.bytes);
    if (!h || h.kind !== 'pack' || !isPackHeader(h.header)) {
      unopened.push({ place: 'ops', name: f.name, why: 'not a pack' });
      continue;
    }
    const k = keyOf(h.header.scope, h.header.epoch);
    const sk = sealKeys.get(k);
    if (!sk) {
      unreadable.set(k, (unreadable.get(k) ?? 0) + 1);
      continue;
    }
    const o = openObject(sk, f.bytes);
    if (!o) {
      unopened.push({ place: 'ops', name: f.name, why: 'does not open under the epoch key its header names' });
      continue;
    }
    const r = readPack(o.object, h.header);
    if (!r) {
      unopened.push({ place: 'ops', name: f.name, why: 'not a pack' });
      continue;
    }
    if (r.problem) problems.push({ id: r.id, problem: r.problem });
    packs.push(r.pack);
  }

  const state = replicaState({ statements, packs }, keyring, foundId);
  return { standing: { kind: 'ready' }, state, groupName: found.groupName ?? null, names, problems, unopened, unreadable, packs, statements, boxes, foundingFile };
}
