import { randomBytes, sign as edSign } from 'node:crypto';
import { isPack } from '@researchbase/domain/folder/state';
import { GROUP_SCOPE, keyOf, RECOVERY, type Pack, type Tips } from '@researchbase/domain/folder/types';
import type { FolderCutPlan } from '@researchbase/domain/groups';
import type { FolderFs } from './folderFs';
import { idOf, newRecoveryCode, publicOf, recoveryBox, recoveryKey, type PublicKeys } from './identity';
import { checkCode, decodeInvitation, encodeInvitation, newInvitationId, newSecret, requestKey, sameCheckCode, type Invitation } from './invitation';
import { MARKER, pathOf, placeOf } from './layout';
import { readReplica, verifiedKeys, type HeldKeys, type ReplicaView } from './replica';
import { emptyMemory, noteUnsent, type ScanMemory } from './scan';
import { charterCommitment, commitment, deriveKeys, openObject } from './seal';
import { requestOf } from './wire';
import { openWrap, sealWrap, wrapHeaderOf, type WrapPayload } from './wrap';
import { publish, sealPack, sealRequest, sealStatement, signPack, signRequest, signStatement, type Author, type Published } from './write';

/**
 * The group flows of a folder group (ADR 0062 §7): create, invite, join, approve, and a device's keys. They compose the
 * writer, the scan and the replica; what they write is what the executable model judges valid (the tests judge it).
 *
 * The main process holds every private key (§8) behind `KeyPort`. A device keeps no other store of the group's keys:
 * its wrap in the folder holds the charter key and the epoch keys, and is opened by the main process when needed (the
 * founder writes one for itself too). The local record (`GroupRecord`) holds no private key; it holds the secrets of the
 * invitations this device wrote, which let it open their requests, and nothing that approves one without the joiner's
 * check code.
 */

export interface KeyPort {
  make(group: string): Promise<{ device: string; keys: PublicKeys }>;
  sign(device: string, text: Buffer): Promise<string>;
  unwrap(device: string, wrap: Uint8Array): Promise<WrapPayload | null>;
}

export interface GroupRecord {
  v: 1;
  group: string;
  found: string;
  device: string;
  keys: PublicKeys;
  /** The device's own last statement, and its last pack per scope (one chain each, §1). */
  last: string | null;
  packs: Record<string, { id: string; seq: number }>;
  /** The statement granting the authority to invite and approve (§3.2): `found` for the owner's devices; null for others. */
  authority: string | null;
  /** The role grant its packs are written under (§1.3): `found` for the owner, a member's admission; null for a reader. */
  writes: string | null;
  /** Invitations this device wrote, by invitation id. */
  invitations: Record<string, { secret: string; invite: string; role: 'member' | 'reader' | 'device' }>;
  /** While joining: what the request answered, until the wrap arrives. */
  joining?: { invitation: string; invite: string; request: string };
  memory: ScanMemory;
  /**
   * Scopes waiting for a new epoch from this device (§5.2, R6-3-05), by scope: since when (ms) and the random delay
   * chosen then. `none`: no current epoch; `unheld`: a current epoch none of whose keys this device holds.
   */
  waits?: Record<string, { kind: 'none' | 'unheld'; since: number; delay: number }>;
  /** When `keep` last looked while a wait was open: a start counts the waits on from there, not the time off (R6-3c-09). */
  seenAt?: number;
  /** Since when each epoch whose writer's knowledge this computer lacks has been so; only for the bound of `keep` (R6-3d-01). */
  unknownSince?: Record<string, number>;
  /** Set on a computer that recovered ownership with the code (§8.6). */
  recovered?: true;
  /**
   * The owner's computers recorded as lost when this computer recovered, until they are cut (R6-3b-08): its window offers
   * the cut of these, never of a computer added afterwards.
   */
  lost?: string[];
}

export interface Ports {
  keys: KeyPort;
  folder: FolderFs;
  cache: FolderFs;
}

const author = (p: Ports, r: Pick<GroupRecord, 'group' | 'device' | 'keys'>): Author => ({ group: r.group, device: r.device, keys: r.keys, sign: (text) => p.keys.sign(r.device, text) });
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));
const remember = (r: GroupRecord, out: Published): GroupRecord => (out.folder === 'written' || out.folder === 'present' ? r : { ...r, memory: noteUnsent(r.memory, out.place, out.name) });
const MARKER_FORMAT = 'researchbase-group/1';

export class GroupError extends Error {
  constructor(readonly code: 'not-this-group' | 'bad-code' | 'no-request' | 'check-code' | 'already-admitted' | 'spent' | 'no-authority' | 'no-keys' | 'keys-to-come' | 'not-read-yet' | 'not-in-project' | 'not-whole' | 'not-removable' | 'not-written', message: string) {
    super(message);
  }
}

/** Creates a group in an empty shared folder (§7.1). The recovery code is returned once, to be shown and typed back. */
export async function createGroup(p: Ports, f: { groupName: string; personName: string }): Promise<{ record: GroupRecord; recoveryCode: string }> {
  const group = `g-${randomBytes(12).toString('base64url')}`;
  const me = await p.keys.make(group);
  // Every failure after the key is made names the group, so that the caller can forget the key (R6-3d-04).
  try {
    return await founded(p, f, group, me);
  } catch (e) {
    throw e !== null && typeof e === 'object' && !('group' in e) ? Object.assign(e, { group }) : e;
  }
}

async function founded(p: Ports, f: { groupName: string; personName: string }, group: string, me: Awaited<ReturnType<Ports['keys']['make']>>): Promise<{ record: GroupRecord; recoveryCode: string }> {
  const a = author(p, { group, ...me });
  const code = newRecoveryCode();
  const recovery = publicOf(recoveryKey(code)!);
  const charter = new Uint8Array(randomBytes(32));
  const epochKey = new Uint8Array(randomBytes(32));
  const req = await signRequest(a, { name: f.personName });
  const found = await signStatement(a, { prev: null, under: null, body: { kind: 'found', recovery, founder: req.object, name: f.groupName, charter: charterCommitment(charter) } });
  const epoch = await signStatement(a, { prev: found.id, under: found.id, body: { kind: 'epoch', scope: GROUP_SCOPE, follows: [], recipients: [me.device], key: commitment(epochKey) }, after: [] });
  let record: GroupRecord = { v: 1, group, found: found.id, device: me.device, keys: me.keys, last: epoch.id, packs: {}, authority: found.id, writes: found.id, invitations: {}, memory: emptyMemory() };
  const founded = await publish(p.cache, p.folder, 'charter', sealStatement(charter, found.object));
  // Without the founding statement in the folder the folder is not the group's (§9): nothing would ever be written
  // there, and no look could repair it (R6-3c-10). Refused, with what to check.
  if (founded.folder !== 'written' && founded.folder !== 'present') {
    throw new GroupError('not-written', 'ResearchBase could not write into this folder, so the group was not created. Check that your storage provider\u2019s application is running and that you may change this folder, then create the group again.');
  }
  record = remember(record, founded);
  record = remember(record, await publish(p.cache, p.folder, 'charter', sealStatement(charter, epoch.object)));
  const wrap = sealWrap(me.keys.box, { device: me.device, group, scope: GROUP_SCOPE }, { charter: b64(charter), epochs: { [epoch.id]: b64(epochKey) } });
  record = remember(record, await publish(p.cache, p.folder, 'keys', wrap));
  // The recovery wrap (§8.6): the charter key and the founding statement's id (R6-3-02), for a computer that recovers
  // ownership with the code. Only the code gives its box key, so no one else can write such a wrap.
  record = remember(record, await publish(p.cache, p.folder, 'keys', sealWrap(publicOf(recoveryBox(code)!), { device: RECOVERY, group, scope: GROUP_SCOPE }, { charter: b64(charter), epochs: {}, found: found.id })));
  // If the marker cannot be written now, the next look writes it again (`writeMarker`): the founding statement's file
  // already makes the folder the group's (§9, R6-3b-09).
  await writeMarker(p, record).catch(() => undefined);
  return { record, recoveryCode: code };
}

/**
 * Writes the group's marker into its folder (§9). Called when the folder holds the founding statement's file but no
 * marker: the founding file proves the folder is the group's, so the marker can be written again without asking
 * (R6-3b-09). Never replaces a marker that is there.
 */
export async function writeMarker(p: Ports, r: GroupRecord): Promise<void> {
  await p.folder.write(MARKER, new TextEncoder().encode(JSON.stringify({ format: MARKER_FORMAT, found: r.found, group: r.group })));
}

/**
 * The keys this device holds: every wrap addressed to it in its cache, opened by the main process, and only what checks
 * against the group's own commitments (R6-3-01): a wrap anyone with this device's box key can write gives nothing else.
 */
/**
 * Wraps already opened, by device and wrap name (R6-3-09): a wrap's name is the hash of its bytes, so what it gave once
 * it gives again; each is read and unwrapped over the host's bridge once. `null`: not this device's, or not opened.
 */
const unwrapped = new Map<string, { scope: string; payload: WrapPayload } | null>();

/** Drops what was opened for a group: called when the group is taken off this computer and its keys are forgotten. */
export function forgetOpened(group: string): void {
  for (const k of [...unwrapped.keys()]) if (k.startsWith(`${group}\u0000`)) unwrapped.delete(k);
}

export async function heldKeys(p: Ports, r: GroupRecord): Promise<HeldKeys> {
  const charters = new Map<string, Uint8Array>();
  const epochs = new Map<string, Map<string, Uint8Array>>();
  for (const e of await p.cache.list('keys')) {
    const at = placeOf(`keys/${e.name}`);
    if (!at) continue;
    const memoKey = `${r.group}\u0000${r.device}\u0000${at.name}`;
    let got = unwrapped.get(memoKey);
    if (got === undefined) {
      const bytes = await p.cache.read(pathOf('keys', at.name));
      const head = wrapHeaderOf(bytes);
      const opened = head && head.device === r.device && head.group === r.group ? await p.keys.unwrap(r.device, bytes) : null;
      got = head && opened ? { scope: head.scope, payload: opened } : null;
      // A wrap the key port could not open now (keys not yet available) is tried again; one not for us never.
      if (got || !head || head.device !== r.device || head.group !== r.group) unwrapped.set(memoKey, got);
    }
    if (!got) continue;
    const h = { scope: got.scope };
    const payload = got.payload;
    charters.set(payload.charter, unb64(payload.charter));
    for (const [epoch, k] of Object.entries(payload.epochs)) {
      const at = keyOf(h.scope, epoch);
      if (!epochs.has(at)) epochs.set(at, new Map());
      epochs.get(at)!.set(k, unb64(k));
    }
  }
  return verifiedKeys(p.cache, { charters: [...charters.values()], epochs: new Map([...epochs].map(([k, m]) => [k, [...m.values()]])) }, r.found);
}

/** The group as this device sees it now, from its cache. A joiner whose wrap names another group is refused here. */
export async function view(p: Ports, r: GroupRecord): Promise<ReplicaView> {
  return readReplica(p.cache, await heldKeys(p, r), r.group, r.found);
}

/**
 * The statements a signer wrote, as this replica holds them (R6-3b-01): never one the model takes as a stray. A malformed
 * statement keeps the `signer` and `prev` it claims (wire.ts gives the model its id), and anyone holding the charter key
 * can seal one claiming any device; trusting it would name a forged tip in a cut, or chain this device after a forgery.
 * A statement that is not a stray holds its signer's own signature (wire.ts), so only that signer can add one.
 */
export function ownStatements(v: ReplicaView, signer: string): ReplicaView['statements'] {
  const strays = v.state?.charter.malformed;
  return v.statements.filter((s) => s.signer === signer && (s.body as { kind?: unknown }).kind !== 'malformed' && !strays?.has(s.id));
}

/** The statements of a replica that are not strays, by id. */
function realStatements(v: ReplicaView): Map<string, ReplicaView['statements'][number]> {
  const strays = v.state?.charter.malformed;
  return new Map(v.statements.filter((s) => (s.body as { kind?: unknown }).kind !== 'malformed' && !strays?.has(s.id)).map((s) => [s.id, s]));
}

/**
 * What a statement's writer knew (R6-3b-02): the tip of every chain of statements this replica holds that the charter
 * counts (valid or void: signed inside an admitted signer's accepted set). An epoch carries it in `after`, which the
 * model reads for display only and the core reads to decide whom it may give the key to. Statements the charter does
 * not count (unauthorized or set aside) are left out (R6-3c-03): anyone could plant one whose `prev` no one holds, and
 * naming it would keep every later epoch's key from being passed on, for good. A counted statement may still stand
 * above a gap (a void statement can wait for what never arrives, R6-3d-01): `afterOf` marks the gap.
 */
export function frontierOf(v: ReplicaView): string[] {
  const ch = v.state?.charter;
  const real = [...realStatements(v).values()].filter((s) => ch?.valid.has(s.id) || ch?.void.has(s.id));
  const followed = new Set(real.map((s) => s.prev).filter((x): x is string => x !== null));
  return real.map((s) => s.id).filter((id) => !followed.has(id)).sort();
}

/** How `after` marks a statement its writer did not hold, below a tip it names (R6-3d-01). */
export const GAP = 'gap:';

/**
 * What a new epoch's `after` holds (R6-3b-02, R6-3d-01): `frontierOf`'s tips, and, where the walk down from a tip meets a
 * statement this replica does not hold (or holds only as a stray), that statement's id marked with `GAP`. A reader then
 * needs what the writer held, not more: a planted statement above a gap no one can fill, or a lost computer's last
 * statement whose predecessor never arrived, no longer makes the epoch unknown everywhere for good.
 */
export function afterOf(v: ReplicaView): string[] {
  const real = realStatements(v);
  const tips = frontierOf(v);
  const gaps = new Set<string>();
  for (const tip of tips) {
    const seen = new Set<string>();
    let at: string | null = tip;
    while (at !== null && !seen.has(at)) {
      const s = real.get(at);
      if (!s) { gaps.add(at); break; }
      seen.add(at);
      at = s.prev;
    }
  }
  return [...tips, ...[...gaps].sort().map((x) => `${GAP}${x}`)];
}

/**
 * The valid epochs, of any scope, whose writer's knowledge this replica does not hold whole (R6-3c-02). While there is
 * one, this replica may count as a reader a device that a removal it has not received took off (of the group, so of
 * every project too). Renewing by itself then waits, up to the ten minutes of §5.2; it is never held for good, since an
 * epoch's writer could name in `after` what no one holds. A key it does give that way stops qualifying as soon as the
 * removal arrives (an epoch qualifies only while every holder still reads its scope), and is renewed.
 */
export function unknownEpochs(v: ReplicaView): string[] {
  const knows = knowsAllBefore(v);
  return [...(v.state?.charter.epochs.values() ?? [])].flatMap((e) => e.valid.filter((x) => !knows(x))).sort();
}

/**
 * Whether this replica holds, without a gap, all that an epoch's writer knew when writing it (R6-3b-02): the writer's own
 * chain up to the epoch, and each chain its `after` names, up to the tip named. Only then may this device give the
 * epoch's key to a device that is not yet a holder: a removal is in one of those chains (the remover's own, before the
 * epoch it writes; or a chain a later renewer knew), so a device that has not received the removal, by the provider's
 * order of delivery or because a removed person deleted its file, gives the removed person nothing written after it.
 */
export function knowsAllBefore(v: ReplicaView): (epoch: string) => boolean {
  const real = realStatements(v);
  const whole = new Map<string, boolean>();
  const gapless = (from: string | null): boolean => {
    const path: string[] = [];
    let at = from;
    let ok = true;
    while (at !== null) {
      const known = whole.get(at);
      if (known !== undefined) { ok = known; break; }
      const s = real.get(at);
      if (!s || path.includes(at)) { ok = false; break; }
      path.push(at);
      at = s.prev;
    }
    for (const id of path) whole.set(id, ok);
    return ok;
  };
  // A walk that may also end at a gap the epoch's writer marked (R6-3d-01): the writer did not hold it either.
  const upTo = (gaps: ReadonlySet<string>) => (from: string | null): boolean => {
    const seen = new Set<string>();
    let at = from;
    while (at !== null) {
      if (gaps.has(at)) return true;
      const s = real.get(at);
      if (!s || seen.has(at)) return false;
      seen.add(at);
      at = s.prev;
    }
    return true;
  };
  return (epoch) => {
    const s = real.get(epoch);
    const after = (s as { after?: unknown } | undefined)?.after;
    if (!s || !Array.isArray(after) || !after.every((x) => typeof x === 'string')) return false;
    const gaps = new Set((after as string[]).filter((x) => x.startsWith(GAP)).map((x) => x.slice(GAP.length)));
    const walk = gaps.size ? upTo(gaps) : gapless;
    return walk(s.prev) && (after as string[]).filter((x) => !x.startsWith(GAP)).every((x) => walk(x));
  };
}

/**
 * This device's own chains as the cache holds them (§14.2, R6-3-08): from the statement and the packs the record names,
 * forward over this device's own statements and packs that follow them. A flow interrupted after it published (an
 * exception, a quit, a crash) saved no record; without this, the next statement or pack would repeat a `prev` and fork
 * the device's own chain. Where two follow one (an earlier fork), the lowest is taken, as `tipsOf` names it.
 */
export function caughtUpWith(v: ReplicaView, r: GroupRecord): GroupRecord {
  const walk = <T extends { id: string; prev: string | null }>(mine: readonly T[], from: string | null): { id: string | null; steps: number } => {
    let at = from;
    let steps = 0;
    const seen = new Set<string>();
    for (;;) {
      const next = mine.filter((x) => x.prev === at && !seen.has(x.id)).map((x) => x.id).sort()[0];
      if (!next) return { id: at, steps };
      seen.add(next);
      at = next;
      steps += 1;
    }
  };
  const statements = ownStatements(v, r.device);
  const last = walk(statements, r.last).id;
  const packs = { ...r.packs };
  const mine = v.packs.filter((x): x is Pack => isPack(x) && x.device === r.device);
  for (const scope of new Set(mine.map((x) => x.scope))) {
    const chain = r.packs[scope];
    const w = walk(mine.filter((x) => x.scope === scope), chain?.id ?? null);
    if (w.steps) packs[scope] = { id: w.id!, seq: (chain?.seq ?? 0) + w.steps };
  }
  const moved = last !== r.last || Object.keys(packs).some((s) => packs[s]!.id !== r.packs[s]?.id);
  return moved ? { ...r, last, packs } : r;
}

/** `caughtUpWith` over this device's current view; the application calls it at the start of every turn. */
export async function caughtUp(p: Ports, r: GroupRecord): Promise<GroupRecord> {
  if (r.joining) return r;
  return caughtUpWith(await view(p, r), r);
}

/** Writes an invitation (§7.2): an `invite` statement, and the code that travels outside the folder. */
export async function invite(p: Ports, r: GroupRecord, role: 'member' | 'reader'): Promise<{ record: GroupRecord; code: string }> {
  if (!r.authority) throw new GroupError('no-authority', 'this device cannot invite');
  const keys = await heldKeys(p, r);
  if (!keys.charter) throw new GroupError('no-keys', 'this device holds no charter key yet');
  const invitation = newInvitationId();
  const st = await signStatement(author(p, r), { prev: r.last, under: r.authority, body: { kind: 'invite', invitation, role } });
  let record: GroupRecord = { ...r, last: st.id, invitations: { ...r.invitations, [invitation]: { secret: newSecret(), invite: st.id, role } } };
  record = remember(record, await publish(p.cache, p.folder, 'charter', sealStatement(keys.charter, st.object)));
  const inv: Invitation = { group: r.group, found: r.found, invitation, invite: st.id, secret: record.invitations[invitation]!.secret };
  return { record, code: encodeInvitation(inv) };
}

/**
 * Invites another computer of this device's person (§7.4): an `invite` naming the person, under this device's own
 * admission. Only that person's new computer is added by it, as the same person: name, role, membership, authorship.
 */
export async function inviteDevice(p: Ports, r: GroupRecord): Promise<{ record: GroupRecord; code: string }> {
  const keys = await heldKeys(p, r);
  if (!keys.charter) throw new GroupError('no-keys', 'this device holds no charter key yet');
  const v = await readReplica(p.cache, keys, r.group, r.found);
  const me = v.state?.charter.devices.get(r.device);
  if (!me || me.state !== 'active') throw new GroupError('no-authority', 'this device is not in the group');
  const invitation = newInvitationId();
  const st = await signStatement(author(p, r), { prev: r.last, under: me.admit, body: { kind: 'invite', invitation, person: me.person } });
  let record: GroupRecord = { ...r, last: st.id, invitations: { ...r.invitations, [invitation]: { secret: newSecret(), invite: st.id, role: 'device' } } };
  record = remember(record, await publish(p.cache, p.folder, 'charter', sealStatement(keys.charter, st.object)));
  const inv: Invitation = { group: r.group, found: r.found, invitation, invite: st.id, secret: record.invitations[invitation]!.secret };
  return { record, code: encodeInvitation(inv) };
}

/**
 * Asks to join with a code (§7.3 steps 2 to 4). The plain marker gives a quick refusal of a folder that names another
 * group; it decides nothing (D-177). A new key is made for this attempt; the request is sealed under the invitation's key.
 */
export async function requestToJoin(p: Ports, typedCode: string, name: string, cost?: Parameters<typeof checkCode>[3]): Promise<{ record: GroupRecord; checkCode: Promise<string> }> {
  const inv = decodeInvitation(typedCode);
  if (!inv) throw new GroupError('bad-code', 'this is not an invitation code, or it was changed');
  const marker = await p.folder.read(MARKER).then((b) => { try { return JSON.parse(new TextDecoder().decode(b)) as unknown; } catch { return null; } }, () => null);
  if (marker && typeof marker === 'object' && ((marker as { group?: unknown }).group !== inv.group || (marker as { found?: unknown }).found !== inv.found)) {
    throw new GroupError('not-this-group', 'This folder is not the group your invitation is for');
  }
  const me = await p.keys.make(inv.group);
  const req = await signRequest(author(p, { group: inv.group, ...me }), { name, invitation: inv.invitation, invite: inv.invite });
  let record: GroupRecord = { v: 1, group: inv.group, found: inv.found, device: me.device, keys: me.keys, last: null, packs: {}, authority: null, writes: null, invitations: {}, joining: { invitation: inv.invitation, invite: inv.invite, request: req.id }, memory: emptyMemory() };
  record = remember(record, await publish(p.cache, p.folder, 'requests', sealRequest(requestKey(inv.secret), req.object)));
  return { record, checkCode: checkCode(req.id, inv.group, inv.invitation, cost) };
}

export interface PendingRequest {
  /** The request's file name in `requests/`. */
  file: string;
  id: string;
  invitation: string;
  name: string;
  device: string;
  role: 'member' | 'reader' | 'device';
  /** Its key is named by an admitting statement this device holds, effective or not (contract 5): approving is refused. */
  admitted: boolean;
  /**
   * Its invitation was already used (R6-3-07), by an admitting statement the judged charter counts, or by one in this
   * device's own chain (the model's rule, `spentBefore`); an unauthorized statement naming it spends nothing (R6-3b-05),
   * or anyone holding the charter key could refuse every invitation.
   */
  spent: boolean;
}

/** The device an admitting statement admits, and the invitation its request carries. */
function admitting(s: { body: unknown }): { device: string; invitation: string | null } | null {
  const b = s.body as { kind?: unknown; founder?: { device?: unknown; invitation?: unknown }; device?: { device?: unknown; invitation?: unknown } };
  const req = b.kind === 'found' ? b.founder : b.kind === 'add-person' || b.kind === 'add-device' || b.kind === 'add-owner-device' ? b.device : undefined;
  if (!req || typeof req.device !== 'string') return null;
  const invitation = b.kind === 'add-person' ? (b as { invitation?: unknown }).invitation : req.invitation;
  return { device: req.device, invitation: typeof invitation === 'string' ? invitation : null };
}

/**
 * The requests in the cache that answer this device's invitations, each marked from this device's current view
 * (contract 5, R6-3-04): never from what a caller passes.
 */
export async function pendingRequests(p: Ports, r: GroupRecord): Promise<PendingRequest[]> {
  const out: PendingRequest[] = [];
  const v = await view(p, r);
  const admits = v.statements.flatMap((s) => { const a = admitting(s); return a ? [{ ...a, s }] : []; });
  const named = new Set(admits.map((a) => a.device));
  const mine = new Set(ownStatements(v, r.device).map((s) => s.id));
  const counts = (id: string) => mine.has(id) || !!v.state?.charter.valid.has(id);
  const used = new Set(admits.flatMap((a) => (a.invitation && counts(a.s.id) ? [a.invitation] : [])));
  for (const e of await p.cache.list('requests')) {
    const at = placeOf(`requests/${e.name}`);
    if (!at) continue;
    const bytes = await p.cache.read(pathOf('requests', at.name));
    for (const [invitation, i] of Object.entries(r.invitations)) {
      const o = openObject(deriveKeys(requestKey(i.secret)), bytes);
      const req = o?.kind === 'request' ? requestOf(o.object, r.group) : null;
      if (!o || !req || req.request.invitation !== invitation || req.request.invite !== i.invite) continue;
      out.push({ file: at.name, id: idOf('request', o.object as Record<string, unknown>), invitation, name: req.name, device: req.request.device, role: i.role, admitted: named.has(req.request.device), spent: used.has(invitation) });
    }
  }
  return out;
}

/**
 * Approves a request (§7.3 steps 5 and 6): only with the check code the joiner reads out, and never a key an admitting
 * statement this device holds already names (contract 5). Writes `add-person`, the new device's wrap and its key grant.
 */
/** The request as this device's current view marks it; refused if its key is admitted or its invitation spent. */
async function stillPending(p: Ports, r: GroupRecord, request: PendingRequest): Promise<PendingRequest> {
  const now = (await pendingRequests(p, r)).find((x) => x.id === request.id && x.file === request.file);
  if (!now) throw new GroupError('no-request', 'the request is no longer in the folder');
  if (now.admitted) throw new GroupError('already-admitted', 'this computer is already in the group');
  if (now.spent) throw new GroupError('spent', 'this invitation was already used');
  return now;
}

export async function approve(p: Ports, r: GroupRecord, asked: PendingRequest, typedCheckCode: string, cost?: Parameters<typeof checkCode>[3]): Promise<GroupRecord> {
  if (asked.role === 'device') return approveDevice(p, r, asked, typedCheckCode, cost);
  if (!r.authority) throw new GroupError('no-authority', 'this device cannot approve');
  const request = await stillPending(p, r, asked);
  const code = await checkCode(request.id, r.group, request.invitation, cost);
  if (!sameCheckCode(typedCheckCode, code)) throw new GroupError('check-code', 'the check code does not match');
  const keys = await heldKeys(p, r);
  if (!keys.charter) throw new GroupError('no-keys', 'this device holds no charter key');
  const i = r.invitations[request.invitation]!;
  const bytes = await p.cache.read(pathOf('requests', request.file));
  const opened = openObject(deriveKeys(requestKey(i.secret)), bytes);
  if (!opened) throw new GroupError('no-request', 'the request cannot be read');
  // The request was checked when listed; checked again before anything is written, since the file is read again.
  const req = requestOf(opened.object, r.group);
  if (!req || req.request.device !== request.device) throw new GroupError('no-request', 'the request changed since it was listed');
  const a = author(p, r);
  const add = await signStatement(a, { prev: r.last, under: r.authority, body: { kind: 'add-person', role: request.role, invitation: request.invitation, device: opened.object as Record<string, unknown> } });
  let record: GroupRecord = remember({ ...r, last: add.id }, await publish(p.cache, p.folder, 'charter', sealStatement(keys.charter, add.object)));
  // No key leaves this computer for a device the group does not admit (R6-3-07).
  const now = (await readReplica(p.cache, keys, r.group, r.found)).state?.charter;
  const judged = now?.devices.get(request.device);
  if (!now || !judged || judged.state !== 'active') throw new GroupError('spent', 'the group does not admit this request');
  // Only epochs the judged charter counts valid (R6-3b-11, as `grantScope`); the wrap before the grant (R6-3b-03).
  const valid = new Set(now.epochs.get(GROUP_SCOPE)?.valid ?? []);
  const epochs = [...keys.epochs.keys()].filter((k) => k.startsWith(`${GROUP_SCOPE}\u0000`)).map((k) => k.slice(GROUP_SCOPE.length + 1)).filter((e) => valid.has(e)).sort();
  const box = (opened.object as { keys: PublicKeys }).keys.box;
  const payload: WrapPayload = { charter: b64(keys.charter), epochs: Object.fromEntries(epochs.map((e) => [e, b64(keys.epochs.get(keyOf(GROUP_SCOPE, e))!)])) };
  record = remember(record, await publish(p.cache, p.folder, 'keys', sealWrap(box, { device: request.device, group: r.group, scope: GROUP_SCOPE }, payload)));
  // A key grant is signed under the signer's own admission (§3.2), also on an administrator's computer (R6-4-06).
  const admit = now.devices.get(r.device)?.admit ?? r.authority;
  const grant = await signStatement(a, { prev: add.id, under: admit, body: { kind: 'key-grant', scope: GROUP_SCOPE, epochs, device: request.device } });
  record = remember({ ...record, last: grant.id }, await publish(p.cache, p.folder, 'charter', sealStatement(keys.charter, grant.object)));
  return record;
}

/**
 * Approves another computer of this device's person (§7.4): with the check code, `add-device` (`add-owner-device` for the
 * owner) under this device's own admission, then this device's key grant and its wrap of every key it holds (R6-1-07).
 */
async function approveDevice(p: Ports, r: GroupRecord, asked: PendingRequest, typedCheckCode: string, cost?: Parameters<typeof checkCode>[3]): Promise<GroupRecord> {
  const request = await stillPending(p, r, asked);
  const code = await checkCode(request.id, r.group, request.invitation, cost);
  if (!sameCheckCode(typedCheckCode, code)) throw new GroupError('check-code', 'the check code does not match');
  const keys = await heldKeys(p, r);
  if (!keys.charter) throw new GroupError('no-keys', 'this device holds no charter key');
  const v = await readReplica(p.cache, keys, r.group, r.found);
  const me = v.state?.charter.devices.get(r.device);
  if (!me || me.state !== 'active') throw new GroupError('no-authority', 'this device is not in the group');
  const i = r.invitations[request.invitation]!;
  const opened = openObject(deriveKeys(requestKey(i.secret)), await p.cache.read(pathOf('requests', request.file)));
  const req = opened ? requestOf(opened.object, r.group) : null;
  if (!opened || !req || req.request.device !== request.device) throw new GroupError('no-request', 'the request changed since it was listed');
  const a = author(p, r);
  const add = await signStatement(a, { prev: r.last, under: me.admit, body: { kind: me.owner ? 'add-owner-device' : 'add-device', device: opened.object as Record<string, unknown> } });
  let record: GroupRecord = { ...r, last: add.id };
  record = remember(record, await publish(p.cache, p.folder, 'charter', sealStatement(keys.charter, add.object)));
  // No key leaves this computer for a device the group does not admit (R6-3-07).
  const now = (await readReplica(p.cache, keys, r.group, r.found)).state?.charter;
  const judged = now?.devices.get(request.device);
  if (!now || !judged || judged.state !== 'active') throw new GroupError('spent', 'the group does not admit this request');
  const box = (opened.object as { keys: PublicKeys }).keys.box;
  // Every scope this device reads: its valid epochs (R6-3b-11) are wrapped, then granted (R6-3b-03), to the new computer.
  const scopes = [...new Set([...keys.epochs.keys()].map((k) => k.slice(0, k.indexOf('\u0000'))))].sort();
  for (const scope of scopes) {
    const valid = new Set(now.epochs.get(scope)?.valid ?? []);
    const epochs = [...keys.epochs.keys()].filter((k) => k.startsWith(`${scope}\u0000`)).map((k) => k.slice(scope.length + 1)).filter((e) => valid.has(e)).sort();
    if (!epochs.length) continue;
    const payload: WrapPayload = { charter: b64(keys.charter), epochs: Object.fromEntries(epochs.map((e) => [e, b64(keys.epochs.get(keyOf(scope, e))!)])) };
    record = remember(record, await publish(p.cache, p.folder, 'keys', sealWrap(box, { device: request.device, group: r.group, scope }, payload)));
    const grant = await signStatement(a, { prev: record.last, under: me.admit, body: { kind: 'key-grant', scope, epochs, device: request.device } });
    record = remember({ ...record, last: grant.id }, await publish(p.cache, p.folder, 'charter', sealStatement(keys.charter, grant.object)));
  }
  return record;
}

/**
 * A joiner after its wrap arrives (§7.3 step 6): the firm check, then its admission becomes its authority to write.
 * Returns the view; a group that fails the check is refused and nothing is written.
 */
export async function completeJoin(p: Ports, r: GroupRecord): Promise<{ record: GroupRecord; view: ReplicaView }> {
  const v = await view(p, r);
  if (v.standing.kind === 'not-this-group') throw new GroupError('not-this-group', `This folder is not the group your invitation is for (${v.standing.why})`);
  if (v.standing.kind !== 'ready' || !r.joining) return { record: r, view: v };
  const me = v.state!.charter.devices.get(r.device);
  if (!me || me.state !== 'active') return { record: r, view: v };
  const person = v.state!.charter.persons.get(me.person);
  const { joining: _done, ...rest } = r;
  // Another computer of the owner (§7.4) has the owner's authority; one of a member or an administrator writes; a reader's does not.
  const owner = me.owner || person?.owner === true;
  const writes = owner || person?.admin === true || person?.role === 'member' ? me.admit : null;
  return { record: { ...rest, authority: owner ? me.admit : null, writes }, view: v };
}

/** Writes one pack of operations in the group scope under the newest epoch this device holds (§1.3). */
export async function writePack(p: Ports, given: GroupRecord, ops: readonly unknown[], scope: string = GROUP_SCOPE): Promise<{ record: GroupRecord; id: string }> {
  // Who writes is the judgement's to say now (a role may have changed since joining), not what was saved then.
  const keys = await heldKeys(p, given);
  const v = await readReplica(p.cache, keys, given.group, given.found);
  const r = caughtUpWith(v, given);
  const current = v.state?.charter.epochs.get(scope)?.current ?? [];
  const epoch = [...current].sort().find((e) => keys.epochs.has(keyOf(scope, e)));
  if (!epoch) throw new GroupError('no-keys', 'this device holds no current epoch key');
  if (scope !== GROUP_SCOPE && !v.state!.charter.readers.get(scope)?.has(r.device)) throw new GroupError('no-authority', 'this device does not read this project');
  // The grant a pack is written under (§1.3), from the judgement now: an owner device's own admission; anyone else's
  // current role grant (`add-person` or the `set-role` that replaced it), the same for each of the person's computers.
  const me = v.state?.charter.devices.get(r.device);
  const person = me ? v.state!.charter.persons.get(me.person) : undefined;
  const under = me?.owner ? me.admit : person && person.role !== 'reader' && !person.removed ? [...person.roleHeads].sort()[0] : undefined;
  if (!me || me.state !== 'active' || !under) throw new GroupError('no-authority', 'this device does not write in this group');
  const chain = r.packs[scope];
  const pack = await signPack(author(p, r), { scope, epoch, prev: chain?.id ?? null, seq: (chain?.seq ?? 0) + 1, under, ops });
  let record: GroupRecord = { ...r, packs: { ...r.packs, [scope]: { id: pack.id, seq: (chain?.seq ?? 0) + 1 } } };
  record = remember(record, await publish(p.cache, p.folder, 'ops', sealPack(keys.epochs.get(keyOf(scope, epoch))!, { scope, epoch }, pack.object)));
  return { record, id: pack.id };
}

/**
 * What of a person's writing this computer cannot read yet (R6-3-08): packs it cannot open, under valid epochs one of
 * the person's computers is a recorded holder of and this computer holds no key of, in the scopes given (every scope
 * without). A cut's tips are named from the packs this computer opened, so a cut made now sets such packs aside.
 * `waiting`: under epochs another remaining computer (active, neither the person's nor this one) holds, whose keys can
 * still come; `outside`: the same, in a scope this computer does not read (a restricted project it is not in), whose
 * keys are given to its readers only and so never come here, however long it waits (R6-4f-01); `never`: under epochs no
 * one else holds, which no one remaining can read in any case.
 */
export function unreadOf(v: ReplicaView, held: HeldKeys, devices: readonly string[], me: string, scopes?: readonly string[]): { waiting: number; outside: number; never: number } {
  const c = v.state!.charter;
  const theirs = new Set(devices);
  // Only a computer that reads a scope gives its keys (`keep`): a holder taken off a project gives none (R6-4g-05). One
  // exception: an owner's or an administrator's computer that still holds a project's keys gives them when it adds
  // someone to the project (`addProjectMember`). That is an act, not something to wait for, and no one who reads the
  // project now can read those changes either: they are counted as `never` (R6-4h-04).
  const others = (scope: string) => [...(c.readers.get(scope) ?? [])].filter((d) => !theirs.has(d) && d !== me);
  let waiting = 0;
  let outside = 0;
  let never = 0;
  for (const [scope, e] of c.epochs) {
    if (scopes && !scopes.includes(scope)) continue;
    const reads = c.readers.get(scope)?.has(me) ?? false;
    const givers = others(scope);
    for (const x of e.valid) {
      const n = v.unreadable.get(keyOf(scope, x)) ?? 0;
      if (!n || held.epochs.has(keyOf(scope, x)) || !devices.some((d) => e.holders.get(x)?.has(d))) continue;
      if (!givers.some((d) => e.holders.get(x)?.has(d))) never += n;
      else if (reads) waiting += n;
      else outside += n;
    }
  }
  return { waiting, outside, never };
}

/**
 * Refuses a flow that would set aside what this computer cannot read of someone's: keys that can still come are waited
 * for; what is in a restricted project this computer is not in is said so, as waiting does not help there (R6-4f-01),
 * with the ways to keep it: be added to the project, or, for a target an administrator may act on, have an owner or
 * administrator in the project do it (R6-4g-01; the owner alone acts on a protected person's computers).
 */
function mustHaveRead(unread: { waiting: number; outside: number }, now: boolean | undefined, target: { protected: boolean }): void {
  if (now) return;
  if (unread.waiting) throw new GroupError('not-read-yet', `this computer cannot read ${unread.waiting} changes yet that may be theirs`);
  // Its own code, so that the window tells it from keys that can come without reading the words (R6-3b-15, R6-4g-05).
  if (unread.outside) throw new GroupError('not-in-project', outsideWords(unread.outside, target.protected));
}

/**
 * The words for changes in a restricted project this computer is not in (R6-4f-01, R6-4g-01), as the window says them.
 * Every flow refused so is an owner's or an administrator's, who can add themselves to the project: that way exists even
 * when no one with authority is in it (R6-4h-01). Its keys then come from any of its members' computers (`keep`).
 */
export function outsideWords(n: number, targetProtected: boolean): string {
  const one = n === 1;
  return `${one ? 'One change' : `${n} changes`} that may be theirs ${one ? 'is' : 'are'} in a restricted project this computer is not in. Its keys come only to the project\u2019s members, so waiting does not help: going on now sets ${one ? 'it' : 'them'} aside for everyone. To keep ${one ? 'it' : 'them'}, add yourself in Restricted projects to the restricted projects they are in and you are not (or have an owner or an administrator add you), wait until this computer has exchanged with the group, and do this again${targetProtected ? '' : '; or ask an owner or an administrator who is in those projects to do this instead'}.`;
}

/** The tips of a device as this replica holds them (§3.4): its last statement, and its last pack in each scope. */
function tipsOf(v: ReplicaView, device: string): Tips {
  const tip = <T extends { id: string; prev: string | null }>(xs: readonly T[]): string | null => {
    const followed = new Set(xs.map((x) => x.prev).filter((x): x is string => x !== null));
    // A fork has two: the lowest is named, and what the other holds is offered for acceptance (§14.2).
    return xs.filter((x) => !followed.has(x.id)).map((x) => x.id).sort()[0] ?? null;
  };
  const packs: Record<string, string | null> = {};
  const mine = v.packs.filter((x): x is Pack => isPack(x) && x.device === device);
  for (const scope of new Set(mine.map((x) => x.scope))) packs[scope] = tip(mine.filter((x) => x.scope === scope));
  return { statements: tip(ownStatements(v, device)), packs };
}

/**
 * Removes a person from the group (§3.3, §5.2): a `remove-person` naming the tips of each of their devices as this
 * replica holds them, then, as the remover must (R6-1-07), a new epoch of the group scope for every device that still
 * reads it, wrapped to each with every epoch key this device holds and recorded by a key grant. What the person wrote up to
 * the tips stays; what they write after is set aside by every replica. A removed person who keeps access to the folder
 * itself can still read statements written later (§10); the folder's own sharing is the provider's to end.
 */
export async function removePerson(p: Ports, given: GroupRecord, personKey: string, o: { now?: boolean } = {}): Promise<GroupRecord> {
  if (!given.authority) throw new GroupError('no-authority', 'this device cannot remove anyone');
  const keys = await heldKeys(p, given);
  const v = await readReplica(p.cache, keys, given.group, given.found);
  const r = caughtUpWith(v, given);
  if (!v.state || !keys.charter) throw new GroupError('no-keys', 'this device cannot read the group yet');
  const charter = v.state.charter;
  const target = [...charter.persons.values()].find((x) => x.key === personKey);
  if (!target || target.owner || target.removed) throw new GroupError('not-removable', 'This person cannot be removed: they are the group\u2019s owner, or already removed. Choose someone else.');
  const me = charter.devices.get(r.device);
  if (!me || me.state !== 'active') throw new GroupError('no-authority', 'this device is not active in the group');
  overProtected(me, target, 'remove');
  // Checked after this computer's own standing, so that a computer no longer in the group is told so (R6-4g-05).
  const unread = unreadOf(v, keys, target.devices, r.device);
  mustHaveRead(unread, o.now, target);
  const a = author(p, r);
  const tips = Object.fromEntries(target.devices.map((d) => [d, tipsOf(v, d)]));
  const removal = await signStatement(a, { prev: r.last, under: r.authority, body: { kind: 'remove-person', person: target.id, tips } });
  // Every device that still reads the group scope: active, of a person not removed, other than the one removed.
  const recipients = [...charter.devices.values()].filter((d) => d.state === 'active' && d.personKey !== target.key && !charter.persons.get(d.person)?.removed).map((d) => d.id).sort();
  const current = [...(charter.epochs.get(GROUP_SCOPE)?.current ?? [])].sort();
  const epochKey = new Uint8Array(randomBytes(32));
  const epoch = await signStatement(a, { prev: removal.id, under: me.admit, body: { kind: 'epoch', scope: GROUP_SCOPE, follows: current, recipients, key: commitment(epochKey) }, after: afterOf(v) });
  let last = epoch.id;
  let record: GroupRecord = r;
  const valid = new Set(charter.epochs.get(GROUP_SCOPE)?.valid ?? []);
  const held = [...keys.epochs].filter(([k]) => k.startsWith(`${GROUP_SCOPE}\u0000`) && valid.has(k.slice(GROUP_SCOPE.length + 1))).map(([k, raw]) => [k.slice(GROUP_SCOPE.length + 1), raw] as const);
  // Others are given an earlier key only where this device knows all its writer had read (R6-3c-02); itself, every one.
  const knows = knowsAllBefore(v);
  const own = Object.fromEntries([...held, [epoch.id, epochKey] as const].map(([e, raw]) => [e, b64(raw)]));
  const epochs = Object.fromEntries([...held.filter(([e]) => knows(e)), [epoch.id, epochKey] as const].map(([e, raw]) => [e, b64(raw)]));
  const statements = [removal, epoch];
  const wraps: Uint8Array[] = [];
  // Delivered before it is announced (R6-3-05): this device's own wrap of the new key first.
  record = remember(record, await publish(p.cache, p.folder, 'keys', sealWrap(r.keys.box, { device: r.device, group: r.group, scope: GROUP_SCOPE }, { charter: b64(keys.charter), epochs: own })));
  for (const d of recipients) {
    const box = v.boxes.get(d);
    if (d === r.device || !box) continue;
    const grant = await signStatement(a, { prev: last, under: me.admit, body: { kind: 'key-grant', scope: GROUP_SCOPE, epochs: Object.keys(epochs).sort(), device: d } });
    last = grant.id;
    statements.push(grant);
    wraps.push(sealWrap(box, { device: d, group: r.group, scope: GROUP_SCOPE }, { charter: b64(keys.charter), epochs }));
  }
  // Every recipient's wrap before the statements that announce it (R6-3b-03): a flow stopped between them leaves no
  // recorded holder without its key, which no later grant would repeat.
  for (const w of wraps) record = remember(record, await publish(p.cache, p.folder, 'keys', w));
  for (const s of statements) record = remember({ ...record, last: s.id }, await publish(p.cache, p.folder, 'charter', sealStatement(keys.charter, s.object)));
  // The restricted projects the person read lose their current epoch: renewed now, by the remover where it reads them.
  return keep(p, { ...record, last }, { atOnce: true });
}

/**
 * Cuts one computer of a person who stays in the group (§3.3, §14.3, D-15 for a member's computer, K-111 (9)): a
 * `remove-device` naming its tips as this replica holds them, signed by an owner's computer (S1) for any computer but an
 * owner's, or by an administrator's (S2) for a computer that is not protected. What it wrote up to the tips stays; what it
 * writes after is set aside by every replica. The epochs it held stop qualifying (it reads no scope any more), and this
 * computer renews them at once (`keep`), so what is written next is sealed under keys it does not hold. The owner's own
 * computers are cut with the recovery code (`cutLost`). A person's last computer is not cut: with none left, no
 * computer of theirs could add another, so the person is removed and invited again instead.
 */
export async function removeDevice(p: Ports, given: GroupRecord, device: string, o: { now?: boolean } = {}): Promise<GroupRecord> {
  if (!given.authority) throw new GroupError('no-authority', 'this device cannot cut a computer');
  const keys = await heldKeys(p, given);
  const v = await readReplica(p.cache, keys, given.group, given.found);
  const r = caughtUpWith(v, given);
  if (!v.state || !keys.charter) throw new GroupError('no-keys', 'this device cannot read the group yet');
  const charter = v.state.charter;
  const me = charter.devices.get(r.device);
  if (!me || me.state !== 'active') throw new GroupError('no-authority', 'this device is not active in the group');
  const target = charter.devices.get(device);
  const person = target && charter.persons.get(target.person);
  if (!target || !person || target.state !== 'active' || person.removed || device === r.device) {
    throw new GroupError('not-removable', 'This computer cannot be cut: it is no longer in the group, or it is this computer. Close this window and look again.');
  }
  if (target.owner) throw new GroupError('not-removable', 'The owner’s computers are cut from the group’s entry with the recovery code: choose Cut my lost computers… there.');
  if (!me.owner && (target.protected || person.owner || person.protected)) throw new GroupError('not-removable', 'An administrator cannot cut a computer of the owner, of an administrator or of a former administrator. Ask the group’s owner to do it.');
  const rest = person.devices.filter((d) => d !== device && charter.devices.get(d)?.state === 'active');
  if (!rest.length) throw new GroupError('not-removable', 'This is the person’s only computer in the group: with none left, they could not add another. Remove the person instead, then invite them again.');
  const unread = unreadOf(v, keys, [device], r.device);
  mustHaveRead(unread, o.now, { protected: target.protected || person.protected });
  const out = await writeStatements(p, r, keys.charter, [{ under: r.authority!, body: { kind: 'remove-device', target: device, tips: tipsOf(v, device) } }]);
  return keep(p, out.record, { atOnce: true });
}

// ---------------------------------------------------------------------------------------------- projects and keys

interface Ctx { keys: HeldKeys; v: ReplicaView; charter: NonNullable<ReplicaView['state']>['charter']; me: NonNullable<ReturnType<NonNullable<ReplicaView['state']>['charter']['devices']['get']>> }

async function contextOf(p: Ports, r: GroupRecord): Promise<Ctx> {
  const keys = await heldKeys(p, r);
  const v = await readReplica(p.cache, keys, r.group, r.found);
  if (!v.state || !keys.charter) throw new GroupError('no-keys', 'this device cannot read the group yet');
  const me = v.state.charter.devices.get(r.device);
  if (!me || me.state !== 'active') throw new GroupError('no-authority', 'this device is not active in the group');
  return { keys, v, charter: v.state.charter, me };
}

/** The epoch keys of a scope this device holds, raw, by epoch. */
const heldIn = (keys: HeldKeys, scope: string): [string, Uint8Array][] =>
  [...keys.epochs].filter(([k]) => k.startsWith(`${scope}\u0000`)).map(([k, raw]) => [k.slice(scope.length + 1), raw]);

/** Signs and publishes statements in order, each following the last; the record's `last` follows them. */
async function writeStatements(p: Ports, r: GroupRecord, charterKey: Uint8Array, bodies: { under: string; body: Record<string, unknown> & { kind: string } }[]): Promise<{ record: GroupRecord; ids: string[] }> {
  const a = author(p, r);
  let record = r;
  const ids: string[] = [];
  for (const b of bodies) {
    const st = await signStatement(a, { prev: record.last, under: b.under, body: b.body });
    record = remember({ ...record, last: st.id }, await publish(p.cache, p.folder, 'charter', sealStatement(charterKey, st.object)));
    ids.push(st.id);
  }
  return { record, ids };
}

/** Grants and wraps every epoch of a scope this device holds to these devices (§5.3); a device whose box key is unknown waits. */
async function grantScope(p: Ports, r: GroupRecord, c: Ctx, scope: string, devices: readonly string[], extra: [string, Uint8Array][] = [], only?: readonly string[], wrapped = false): Promise<GroupRecord> {
  // Only keys of epochs the judged charter counts as valid for the scope (R6-3-01); `extra` is an epoch just written;
  // `only`, when given, the epochs to give.
  const valid = new Set(c.charter.epochs.get(scope)?.valid ?? []);
  const all = [...heldIn(c.keys, scope).filter(([e]) => valid.has(e) && (!only || only.includes(e))), ...extra];
  if (!all.length) return r;
  const epochs = Object.fromEntries(all.map(([e, raw]) => [e, b64(raw)]));
  let record = r;
  for (const d of devices) {
    const box = d === r.device ? r.keys.box : c.v.boxes.get(d);
    if (!box) continue;
    // The wrap before the grant that records the device as a holder (R6-3b-03); `wrapped`: written already.
    if (!wrapped) record = remember(record, await publish(p.cache, p.folder, 'keys', sealWrap(box, { device: d, group: r.group, scope }, { charter: b64(c.keys.charter!), epochs })));
    if (d !== r.device) record = (await writeStatements(p, record, c.keys.charter!, [{ under: c.me.admit, body: { kind: 'key-grant', scope, epochs: Object.keys(epochs).sort(), device: d } }])).record;
  }
  return record;
}

/**
 * A new epoch of a scope (§5.2) for its readers now, following its current and valid heads this device holds (every
 * current one with `followAll`, §5.2's renewal of an epoch nobody here can use); wrapped to each of them with every
 * earlier valid key held. **Delivered before it is announced** (R6-3-05): this device's own wrap of the new key is
 * written before the epoch statement, so the epoch never stands without a holder who has its key.
 */
async function renew(p: Ports, r: GroupRecord, c: Ctx, scope: string, recipients: readonly string[], followAll = false): Promise<GroupRecord> {
  const e = c.charter.epochs.get(scope);
  const held = [...new Set([...(e?.current ?? []), ...(e?.valid ?? [])])].filter((x) => c.keys.epochs.has(keyOf(scope, x)));
  const follows = [...new Set([...held, ...(followAll ? (e?.current ?? []) : [])])].sort();
  const key = new Uint8Array(randomBytes(32));
  const st = await signStatement(author(p, r), { prev: r.last, under: c.me.admit, body: { kind: 'epoch', scope, follows, recipients: [...recipients].sort(), key: commitment(key) }, after: afterOf(c.v) });
  const valid = new Set(e?.valid ?? []);
  const mine = Object.fromEntries([...heldIn(c.keys, scope).filter(([x]) => valid.has(x)), [st.id, key] as [string, Uint8Array]].map(([x, raw]) => [x, b64(raw)]));
  // Others are given an earlier key only where this device knows all its writer had read (R6-3c-02).
  const knows = knowsAllBefore(c.v);
  const given = Object.fromEntries(Object.entries(mine).filter(([x]) => x === st.id || knows(x)));
  let record = remember(r, await publish(p.cache, p.folder, 'keys', sealWrap(r.keys.box, { device: r.device, group: r.group, scope }, { charter: b64(c.keys.charter!), epochs: mine })));
  // Every recipient's wrap, too, before the epoch is announced (R6-3b-03).
  const others = recipients.filter((d) => d !== r.device && c.v.boxes.has(d));
  for (const d of others) record = remember(record, await publish(p.cache, p.folder, 'keys', sealWrap(c.v.boxes.get(d)!, { device: d, group: r.group, scope }, { charter: b64(c.keys.charter!), epochs: given })));
  record = remember({ ...record, last: st.id }, await publish(p.cache, p.folder, 'charter', sealStatement(c.keys.charter!, st.object)));
  // The grants name exactly the keys the wraps hold (R6-3b-03).
  return grantScope(p, record, c, scope, others, [[st.id, key]], Object.keys(given).filter((x) => x !== st.id), true);
}

/** Whether this device's person writes now (owner, administrator or member, not removed). */
const writesNow = (c: Ctx): boolean => {
  const person = c.charter.persons.get(c.me.person);
  return c.me.owner || (!!person && !person.removed && (person.admin || person.role === 'member'));
};

/**
 * Makes a restricted project (§6.2): `restrict-project`, whose id is the project's scope; the restricter's own
 * `add-project-member`; a first epoch for its readers; then its name, written in its own scope. Owners (and, later,
 * administrators) only. Its id and its members' names are visible to every member; its name and contents are not.
 */
export async function restrictProject(p: Ports, r: GroupRecord, name: string): Promise<{ record: GroupRecord; scope: string }> {
  if (!r.authority) throw new GroupError('no-authority', 'this device cannot restrict projects');
  const c = await contextOf(p, r);
  const made = await writeStatements(p, r, c.keys.charter!, [{ under: r.authority, body: { kind: 'restrict-project' } }]);
  const scope = made.ids[0]!;
  const added = await writeStatements(p, made.record, c.keys.charter!, [{ under: r.authority, body: { kind: 'add-project-member', project: scope, person: c.me.person } }]);
  const c2 = await contextOf(p, added.record);
  let record = await renew(p, added.record, c2, scope, [...(c2.charter.readers.get(scope) ?? [r.device])]);
  const w = await writePack(p, record, [{ record: scope, body: { kind: 'project', project: scope, body: { name: name.trim().slice(0, 300) }, at: new Date().toISOString() } }], scope);
  record = w.record;
  return { record, scope };
}

const personByKey = (c: Ctx, personKey: string) => [...c.charter.persons.values()].find((x) => x.key === personKey);

/**
 * An administrator's statement about a protected person (the owner, an administrator, a former one) is void (§3.6): an
 * administrator's computer does not write one. Only an owner's computer changes, removes or takes such a person off.
 */
function overProtected(me: { owner: boolean }, target: { protected: boolean; owner: boolean }, what: string): void {
  if (!me.owner && (target.protected || target.owner)) throw new GroupError('not-removable', `An administrator cannot ${what} the owner, an administrator or a former administrator. Ask the group\u2019s owner to do it.`);
}

/**
 * The grant this device signs under as an administrator (§3.2, K-110): the lowest valid `grant-admin` naming its person
 * that no valid `revoke-admin` ends, for an active device the model counts as protected (adopted by a grant, or added
 * after it by a protected device). Null for every other device: an owner's computer signs under its admission.
 */
export function adminGrantOf(v: ReplicaView, device: string): string | null {
  const ch = v.state?.charter;
  const me = ch?.devices.get(device);
  if (!ch || !me || me.state !== 'active' || me.owner || !me.protected) return null;
  const person = ch.persons.get(me.person);
  if (!person || !person.admin || person.removed) return null;
  const named = (x: string) => (ch.aliases.get(x) ?? x) === person.id;
  const revoked = new Set(v.statements.flatMap((s) => (s.body.kind === 'revoke-admin' && ch.valid.has(s.id) ? s.body.grants : [])));
  return v.statements.filter((s) => s.body.kind === 'grant-admin' && ch.valid.has(s.id) && named(s.body.person) && !revoked.has(s.id)).map((s) => s.id).sort()[0] ?? null;
}

/** What admitted a device, back to its person's admission (§3.6): each admitting statement and the invite it answers. */
function admissionOf(c: Ctx, device: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const byId = new Map(c.v.statements.map((s) => [s.id, s]));
  let at: string | null = device;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    const d = c.charter.devices.get(at);
    let next: string | null = null;
    for (const id of d?.admits ?? []) {
      const s = byId.get(id);
      if (!s) continue;
      out.push(id);
      const b = s.body;
      const invite = b.kind === 'add-device' || b.kind === 'add-owner-device' || b.kind === 'add-person' ? b.device.invite : undefined;
      if (invite) out.push(invite);
      if (b.kind === 'add-device') next = s.signer;
    }
    at = next;
  }
  return out;
}

/**
 * Makes a person an administrator (§3.2, §3.6, K-110), from an owner's computer: a `grant-admin` adopting the person's
 * active computers, each with its last statement, their admissions and the person's, and the statements about the person
 * that take effect now (role changes, a project's taking off, a computer's cut). The person is protected from then on,
 * also after a revocation; their computers sign under the grant at their next look.
 */
export async function grantAdmin(p: Ports, r: GroupRecord, personKey: string): Promise<GroupRecord> {
  if (!r.authority) throw new GroupError('no-authority', 'this device cannot make administrators');
  const c = await contextOf(p, r);
  if (!c.me.owner) throw new GroupError('no-authority', 'Only the owner\u2019s computers make administrators. Ask the group\u2019s owner.');
  const target = personByKey(c, personKey);
  if (!target || target.owner || target.removed) throw new GroupError('not-removable', 'This person cannot be made an administrator: they are the group\u2019s owner, or no longer in the group. Choose someone else.');
  // Already one: nothing to write. A computer of theirs the grant missed (not yet received here) is protected by their own
  // protected computer that added it (§3.6 step 6), so it acts as an administrator's all the same (R6-4-07, admins.test).
  if (target.admin) return r;
  const devices = target.devices.filter((d) => c.charter.devices.get(d)?.state === 'active');
  if (!devices.length) throw new GroupError('not-removable', 'This person has no computer in the group yet, so they cannot be made an administrator. Wait until their computer has joined, then try again.');
  const named = (x: string) => (c.charter.aliases.get(x) ?? x) === target.id;
  const mine = new Set(target.devices);
  // Only statements that take effect now: adopting a void one (an administrator's earlier cut of a former one) would
  // make it stand.
  const about = c.v.statements.filter((s) => c.charter.valid.has(s.id) && (
    ((s.body.kind === 'set-role' || s.body.kind === 'remove-project-member') && named(s.body.person)) ||
    (s.body.kind === 'remove-device' && mine.has(s.body.target)))).map((s) => s.id);
  const adopts = [...new Set([...about, ...devices.flatMap((d) => admissionOf(c, d))])].sort();
  const body = { kind: 'grant-admin' as const, person: target.id, devices: Object.fromEntries(devices.map((d) => [d, tipsOf(c.v, d).statements])), adopts };
  const out = await writeStatements(p, r, c.keys.charter!, [{ under: r.authority, body }]);
  return keep(p, out.record, { atOnce: true });
}

/**
 * Ends a person's administration (§3.6, K-110), from an owner's computer: a `revoke-admin` ending every grant that names
 * them, with each of their computers' last statements, so that what they signed as an administrator up to then stands
 * and nothing after. Their role and their writing are untouched, and they stay protected.
 */
export async function revokeAdmin(p: Ports, r: GroupRecord, personKey: string): Promise<GroupRecord> {
  if (!r.authority) throw new GroupError('no-authority', 'this device cannot end administration');
  const c = await contextOf(p, r);
  if (!c.me.owner) throw new GroupError('no-authority', 'Only the owner\u2019s computers end someone\u2019s administration. Ask the group\u2019s owner.');
  const target = personByKey(c, personKey);
  if (!target || target.owner) throw new GroupError('not-removable', 'This person is not an administrator, so there is nothing to end. Close this window.');
  const named = (x: string) => (c.charter.aliases.get(x) ?? x) === target.id;
  const revoked = new Set(c.v.statements.flatMap((s) => (s.body.kind === 'revoke-admin' && c.charter.valid.has(s.id) ? s.body.grants : [])));
  const grants = c.v.statements.filter((s) => s.body.kind === 'grant-admin' && c.charter.valid.has(s.id) && named(s.body.person) && !revoked.has(s.id)).map((s) => s.id).sort();
  if (!grants.length) return r;
  const body = { kind: 'revoke-admin' as const, grants, tips: Object.fromEntries(target.devices.map((d) => [d, tipsOf(c.v, d).statements])) };
  const out = await writeStatements(p, r, c.keys.charter!, [{ under: r.authority, body }]);
  return keep(p, out.record, { atOnce: true });
}

/** Adds a person to a restricted project; their computers are given its keys now if this device holds them, else by a computer that does (`keep`). */
export async function addProjectMember(p: Ports, r: GroupRecord, scope: string, personKey: string): Promise<GroupRecord> {
  if (!r.authority) throw new GroupError('no-authority', 'this device cannot change who is in a project');
  const c = await contextOf(p, r);
  const target = personByKey(c, personKey);
  if (!target || target.removed || !c.charter.projects.has(scope)) throw new GroupError('not-removable', 'This person or this project is no longer in the group. Close this window and look again.');
  if (c.charter.projects.get(scope)!.has(target.id)) return r;
  const out = await writeStatements(p, r, c.keys.charter!, [{ under: r.authority, body: { kind: 'add-project-member', project: scope, person: target.id } }]);
  const c2 = await contextOf(p, out.record);
  // Only keys whose writer's knowledge this device holds whole (R6-3c-02, R6-3d-02): a computer that has not received a
  // removal gives the person nothing written after it; a holder gives the rest later (`keep`).
  const knows = knowsAllBefore(c2.v);
  const only = heldIn(c2.keys, scope).map(([e]) => e).filter((e) => knows(e));
  return grantScope(p, out.record, c2, scope, target.devices.filter((d) => c.charter.devices.get(d)?.state === 'active'), [], only);
}

/**
 * Takes a person off a restricted project (§6.2): `remove-project-member` ending their adds, with their pack tips there;
 * then a new epoch for those who still read it, written here if this device reads it, else by a member's computer (`keep`).
 */
export async function removeProjectMember(p: Ports, r: GroupRecord, scope: string, personKey: string, o: { now?: boolean } = {}): Promise<GroupRecord> {
  if (!r.authority) throw new GroupError('no-authority', 'this device cannot change who is in a project');
  const c = await contextOf(p, r);
  const found = personByKey(c, personKey);
  if (!found || !c.charter.projects.get(scope)?.has(found.id)) throw new GroupError('not-removable', 'This person is not in this project. Close this window and look again.');
  overProtected(c.me, found, 'take off a project');
  const target = found;
  const unread = unreadOf(c.v, c.keys, target.devices, r.device, [scope]);
  mustHaveRead(unread, o.now, target);
  const named = (x: string) => (c.charter.aliases.get(x) ?? x) === target.id || x === target.key;
  const ends = c.v.statements.filter((s) => s.body.kind === 'add-project-member' && s.body.project === scope && named(s.body.person) && c.charter.valid.has(s.id)).map((s) => s.id).sort();
  const tips = Object.fromEntries(target.devices.map((d) => [d, tipsOf(c.v, d).packs?.[scope] ?? null]));
  const out = await writeStatements(p, r, c.keys.charter!, [{ under: r.authority, body: { kind: 'remove-project-member', project: scope, person: target.id, ends, tips } }]);
  return keep(p, out.record, { atOnce: true });
}

export interface KeepOptions {
  /** The clock (ms); tests advance it. */
  now?: number;
  /** Chooses the delay before a renewal (§5.2: 0 to 120 seconds). */
  random?: () => number;
  /** The device that made the change renews at once, without the delay (§5.2: the remover writes it with the removal). */
  atOnce?: boolean;
}
/** §5.2: a renewal waits a random 0 to 120 seconds, unless an epoch appears meanwhile. */
export const RENEW_DELAY_MS = 120_000;
/** §5.2 (R6-2-08): a current epoch none of whose keys this device has held for this long is renewed. */
export const UNHELD_MS = 10 * 60_000;
/**
 * How long an epoch whose writer's knowledge this computer lacks delays its renewals (R6-3d-01): past the 30 minutes in
 * which a missing file is published again (§9), and a margin. Its key is still given only once it is known.
 */
export const UNKNOWN_MS = 45 * 60_000;

/**
 * What a computer does for its group's keys on each look (§5.2, §5.3, §7.4), for each scope it reads:
 *
 * - **No current epoch** (a reader left, was removed or taken off): a device whose person writes, and that holds a key
 *   of the scope (or is an owner's computer alone in it, §8.6), writes a new epoch for its readers after a random
 *   delay of up to two minutes, or at once if it made the change (`atOnce`).
 * - **A current epoch none of whose keys this device holds** (its writer never delivered it, or a reader was left out):
 *   after ten minutes and the delay, a device whose person writes writes a new epoch following every current one.
 * - **Grants, idempotent** (R6-3-05): a reader is given exactly the valid epochs this device holds and is a recorded
 *   holder of, and the reader is not; never this device itself. A grant makes the reader a recorded holder, so the next
 *   look gives nothing again.
 */
export async function keep(p: Ports, r: GroupRecord, o: KeepOptions = {}): Promise<GroupRecord> {
  const now = o.now ?? Date.now();
  const random = o.random ?? Math.random;
  let record = r;
  let c: Ctx;
  try {
    c = await contextOf(p, r);
  } catch {
    return r;
  }
  // A wait never begins later than now (a clock set back, R6-3d-03).
  const waits: NonNullable<GroupRecord['waits']> = Object.fromEntries(Object.entries(r.waits ?? {}).map(([s, w]) => [s, w.since > now ? { ...w, since: now } : w]));
  const waiting = new Set<string>();
  // The epochs this computer cannot vouch for, and since when; past UNKNOWN_MS one no longer delays renewals (R6-3d-01).
  const unknownSince: Record<string, number> = {};
  for (const x of unknownEpochs(c.v)) unknownSince[x] = Math.min(r.unknownSince?.[x] ?? now, now);
  const blocking = Object.values(unknownSince).some((t) => now - t < UNKNOWN_MS);
  for (const [scope] of [...c.charter.readers].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const readers = c.charter.readers.get(scope);
    if (!readers?.has(r.device)) continue;
    const e = c.charter.epochs.get(scope);
    const current = e?.current ?? [];
    const held = heldIn(c.keys, scope).length > 0;
    const alone = [...readers].every((d) => d === r.device);
    // No current epoch: a writer renews, after the random delay when it holds a key of the scope (or is the owner,
    // alone in it), and otherwise after the longer wait, so that a holder can give it the keys first (R6-3b-04).
    const quick = held || (c.me.owner && alone);
    const need: 'none' | 'unheld' | null = !current.length ? 'none' : current.some((x) => c.keys.epochs.has(keyOf(scope, x))) ? null : 'unheld';
    if (need && writesNow(c)) {
      waiting.add(scope);
      const w = waits[scope]?.kind === need ? waits[scope]! : { kind: need, since: now, delay: Math.floor(random() * RENEW_DELAY_MS) };
      waits[scope] = w;
      // While this computer lacks what an epoch's writer had read, it waits the longer wait in any case (R6-3c-02).
      const due = need === 'none' && quick && !blocking ? (o.atOnce || alone ? w.since : w.since + w.delay) : w.since + UNHELD_MS + w.delay;
      if (now < due) continue;
      record = await renew(p, record, c, scope, [...readers], need === 'unheld');
      delete waits[scope];
      waiting.delete(scope);
      c = await contextOf(p, record);
      continue;
    }
    // Holders give the valid epochs they hold, whether or not one is current (R6-3b-04), and only those whose writer's
    // knowledge this device holds whole (R6-3b-02).
    if (!e) continue;
    const knows = knowsAllBefore(c.v);
    const mine = e.valid.filter((x) => c.keys.epochs.has(keyOf(scope, x)) && e.holders.get(x)?.has(r.device) && knows(x));
    for (const d of [...readers].filter((x) => x !== r.device && c.v.boxes.has(x)).sort()) {
      const missing = mine.filter((x) => !e.holders.get(x)?.has(d));
      if (missing.length) record = await grantScope(p, record, c, scope, [d], [], missing);
    }
  }
  for (const s of Object.keys(waits)) if (!waiting.has(s)) delete waits[s];
  const changed = JSON.stringify(waits) !== JSON.stringify(r.waits ?? {}) || JSON.stringify(unknownSince) !== JSON.stringify(r.unknownSince ?? {});
  // While a wait is open or an epoch unknown, when this computer last looked, at most every half minute (R6-3c-09).
  const open = Object.keys(waits).length > 0 || Object.keys(unknownSince).length > 0;
  const seen = open && now - (r.seenAt ?? 0) >= 30_000;
  // An administrator's computer signs under its person's grant while one stands, and under nothing once it is ended
  // (K-110); an owner's computer keeps its admission.
  const authority = c.me.owner ? record.authority : adminGrantOf(c.v, r.device);
  if (!(changed || seen || record !== r || authority !== record.authority)) return record;
  const { unknownSince: _old, ...rest } = record;
  return { ...rest, authority, waits, ...(Object.keys(unknownSince).length ? { unknownSince } : {}), ...(open ? { seenAt: now } : {}) };
}

/**
 * Changes a person's role (§3.2): `set-role`, replacing their current role grants, with their computers' pack tips, so
 * what they wrote before counts and what they write after under the old grant does not. An epoch a person who no longer
 * writes keeps current stops qualifying; `keep` renews it.
 */
export async function setRole(p: Ports, r: GroupRecord, personKey: string, role: 'member' | 'reader', o: { now?: boolean } = {}): Promise<GroupRecord> {
  if (!r.authority) throw new GroupError('no-authority', 'this device cannot change roles');
  const c = await contextOf(p, r);
  const target = personByKey(c, personKey);
  if (!target || target.owner || target.removed) throw new GroupError('not-removable', 'This person\u2019s role cannot be changed: they are the group\u2019s owner, or no longer in the group. Choose someone else.');
  overProtected(c.me, target, 'change the role of');
  if (target.role === role) return r;
  // Making a reader a member sets nothing aside: a reader's packs count for no one, and the statement bounds only the
  // reader's grants it replaces (§3.2, R6-4g-05). So nothing is waited for when every head it replaces is a reader's.
  const headRoles = target.roleHeads.map((id) => (c.v.statements.find((s) => s.id === id)?.body as { role?: string } | undefined)?.role);
  const promotion = role === 'member' && headRoles.length > 0 && headRoles.every((x) => x === 'reader');
  if (!promotion) mustHaveRead(unreadOf(c.v, c.keys, target.devices, r.device), o.now, target);
  const tips = Object.fromEntries(target.devices.map((d) => [d, { ...(tipsOf(c.v, d).packs ?? {}) }]));
  const out = await writeStatements(p, r, c.keys.charter!, [{ under: r.authority, body: { kind: 'set-role', person: target.id, role, replaces: [...target.roleHeads].sort(), tips } }]);
  return keep(p, out.record, { atOnce: true });
}

/** The recovery key's author, the charter key from the recovery wrap, and the replica read with it (§8.6). */
async function byRecoveryCode(p: Ports, code: string, group: string, keys?: HeldKeys): Promise<{ author: Author; charter: Uint8Array; found: string; v: ReplicaView; tip: string | null }> {
  const signKey = recoveryKey(code);
  const box = recoveryBox(code);
  if (!signKey || !box) throw new GroupError('bad-code', 'This is not a recovery code. It has 26 letters and digits, in groups of five, as it was shown when the group was made.');
  const refused = () => new GroupError('bad-code', 'This recovery code does not open this group. Check each letter of it, and that you chose the group\u2019s folder.');
  // The founding statement's id comes from the recovery wrap, which only the code's holder could write (R6-3-02).
  let opened: WrapPayload | null = null;
  for (const e of await p.cache.list('keys')) {
    const at = placeOf(`keys/${e.name}`);
    if (!at) continue;
    const bytes = await p.cache.read(pathOf('keys', at.name));
    const h = wrapHeaderOf(bytes);
    if (!h || h.device !== RECOVERY || h.group !== group) continue;
    opened = openWrap(box, bytes)?.payload ?? null;
    if (opened?.found) break;
  }
  if (!opened?.found) throw refused();
  const found = opened.found;
  const checked = keys ?? (await verifiedKeys(p.cache, { charters: [unb64(opened.charter)], epochs: new Map() }, found));
  const charter = checked.charter;
  if (!charter) throw new GroupError('no-keys', 'The group\u2019s files have not all arrived on this computer yet. Wait until your storage provider has finished copying the folder, then try again.');
  const v = await readReplica(p.cache, checked, group, found);
  if (!v.state) throw new GroupError('no-keys', 'the group\'s files have not all arrived on this computer yet');
  const founding = v.statements.find((s) => s.id === found);
  const recovery = publicOf(signKey);
  if (!founding || (founding.body as { recovery?: unknown }).recovery !== recovery) throw new GroupError('bad-code', 'This recovery code does not open this group. Check each letter of it, and that you chose the group\u2019s folder.');
  const own = ownStatements(v, RECOVERY);
  const followed = new Set(own.map((s) => s.prev));
  const tip = own.map((s) => s.id).filter((id) => !followed.has(id)).sort()[0] ?? null;
  const author: Author = { group, device: RECOVERY, keys: { sign: recovery } as unknown as PublicKeys, sign: async (text) => edSign(null, text, signKey).toString('base64url') };
  return { author, charter, found, v, tip };
}

/** The owner computers other than this one that are still active: those a recovery takes to be lost, and those an owner's computer can cut. */
const lostOf = (v: ReplicaView, device: string) => [...v.state!.charter.devices.values()].filter((d) => d.owner && d.state === 'active' && d.id !== device).map((d) => d.id).sort();

/**
 * What cutting the lost owner computers would do now (§8.6, R6-3-06), decided scope by scope. For each scope, the
 * valid epochs a lost computer is a recorded holder of: those this computer holds are fine; those another remaining
 * computer holds (an active computer, neither lost nor this one) can still come, so the scope is **waiting**; those no
 * remaining computer holds can never come, so the scope is **unreachable**: what was written under them stays
 * unreadable to everyone remaining, cut or not, and does not hold the cut back.
 */
export type CutPlan = FolderCutPlan;

function planCut(v: ReplicaView, held: HeldKeys, device: string, targets?: readonly string[]): CutPlan {
  const c = v.state!.charter;
  const others = lostOf(v, device);
  const lost = targets ? others.filter((d) => targets.includes(d)) : others;
  const lostSet = new Set(lost);
  const remaining = [...c.devices.values()].filter((d) => d.state === 'active' && !lostSet.has(d.id) && d.id !== device).map((d) => d.id);
  const waiting: string[] = [];
  const unreachable: CutPlan['unreachable'] = [];
  for (const [scope, e] of [...c.epochs].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const missing = e.valid.filter((x) => lost.some((d) => e.holders.get(x)?.has(d)) && !held.epochs.has(keyOf(scope, x)));
    if (!missing.length) continue;
    // As in `unreadOf` (R6-4h-04): only a computer that reads the scope gives its keys (`keep`). A holder taken off a
    // project gives none, so it does not hold the cut back. (The cutting computer is the owner's, as the lost ones are, so
    // it reads the projects they read; a recovering one may not be counted as a reader yet when this is first asked.)
    const givers = remaining.filter((d) => c.readers.get(scope)?.has(d));
    if (missing.some((x) => givers.some((d) => e.holders.get(x)?.has(d)))) waiting.push(scope);
    else unreachable.push({ scope, packs: missing.reduce((n, x) => n + (v.unreadable.get(keyOf(scope, x)) ?? 0), 0) });
  }
  return { lost, waiting, unreachable, computers: others.map((d) => ({ device: d, name: v.names.get(d) ?? 'A computer of yours' })) };
}

/**
 * The cut's plan on an owner's computer now (R6-3b-08): of the computers `devices` names, or by default of those recorded
 * as lost when this computer recovered. Null on a computer that is not the owner's; null by default when none recorded
 * is left to cut.
 */
export async function lostComputers(p: Ports, r: GroupRecord, devices?: readonly string[]): Promise<CutPlan | null> {
  if (r.joining || (!devices && !r.lost?.length)) return null;
  const held = await heldKeys(p, r);
  const v = await readReplica(p.cache, held, r.group, r.found);
  if (!v.state || !v.state.charter.devices.get(r.device)?.owner) return null;
  const plan = planCut(v, held, r.device, devices ?? r.lost);
  return devices || plan.lost.length ? plan : null;
}

/** How many other computers of the owner's still count, on an owner's computer; 0 elsewhere. */
export function ownComputersIn(v: ReplicaView, device: string): number {
  return v.state?.charter.devices.get(device)?.owner ? lostOf(v, device).length : 0;
}

/** Signs statements with the recovery key in its chain, publishes them sealed under the charter key. */
async function writeByCode(p: Ports, r: GroupRecord, k: { author: Author; charter: Uint8Array; tip: string | null }, bodies: (Record<string, unknown> & { kind: string })[]): Promise<{ record: GroupRecord; ids: string[] }> {
  let prev = k.tip;
  let record = r;
  const ids: string[] = [];
  for (const body of bodies) {
    const st = await signStatement(k.author, { prev, under: null, body });
    prev = st.id;
    ids.push(st.id);
    record = remember(record, await publish(p.cache, p.folder, 'charter', sealStatement(k.charter, st.object)));
  }
  return { record, ids };
}

/**
 * Recovers ownership with the recovery code (§7.4, §8.6), in a computer whose cache holds what the folder holds: the
 * recovery wrap gives the charter key; an `add-owner-device` signed by the recovery key admits this computer as the
 * owner's. The lost owner computers are cut by `cutLost` once this computer holds the keys they held, so the cut names
 * their packs' tips and what they wrote stays valid; in a group no one else is in, no one can give those keys, and they
 * are cut at once (what they wrote is not readable any more). `lost` lists those still to cut.
 */
export async function recoverOwnership(p: Ports, f: { code: string; name: string; whole?: boolean }): Promise<{ record: GroupRecord; view: ReplicaView; lost: string[] }> {
  // The marker names the group only for a quick refusal; its founding id is never used (R6-3-02).
  const marker = await p.folder.read(MARKER).then((b) => { try { return JSON.parse(new TextDecoder().decode(b)) as { group?: unknown }; } catch { return null; } }, () => null);
  if (!marker || typeof marker.group !== 'string') throw new GroupError('not-this-group', 'this folder holds no group');
  const group = marker.group;
  const k = await byRecoveryCode(p, f.code, group);
  const found = k.found;
  const me = await p.keys.make(group);
  const req = await signRequest(author(p, { group, ...me }), { name: f.name });
  // The lost computers are cut at once unless some scope's keys can still come from another computer (R6-3-06): this
  // one holds no key yet, so every scope they held keys of is either waiting or unreachable.
  // Never on a read of the folder that is not whole (R6-4-03, `whole` false): what the lost computers wrote last may not
  // have arrived, and a cut would set it aside for everyone; the cut is then the group's entry's, once it has.
  const plan = planCut(k.v, { charter: k.charter, epochs: new Map() }, me.device);
  const cut = !plan.waiting.length && f.whole !== false;
  const bodies: (Record<string, unknown> & { kind: string })[] = [{ kind: 'add-owner-device', device: req.object }, ...(cut ? plan.lost.map((d) => ({ kind: 'remove-owner-device', target: d, tips: tipsOf(k.v, d) })) : [])];
  const base: GroupRecord = { v: 1, group, found, device: me.device, keys: me.keys, last: null, packs: {}, authority: null, writes: null, invitations: {}, memory: emptyMemory(), recovered: true, ...(!cut && plan.lost.length ? { lost: plan.lost } : {}) };
  const out = await writeByCode(p, base, k, bodies);
  const admit = out.ids[0]!;
  let record = remember({ ...out.record, authority: admit, writes: admit }, await publish(p.cache, p.folder, 'keys', sealWrap(me.keys.box, { device: me.device, group, scope: GROUP_SCOPE }, { charter: b64(k.charter), epochs: {} })));
  record = await keep(p, record, { atOnce: true });
  const v = await view(p, record);
  return { record, view: v, lost: lostOf(v, me.device) };
}

/**
 * Cuts the lost owner computers (§8.6), with the recovery code typed again (it is never kept). By default only once no
 * scope is waiting (`planCut`): each scope's keys are held here or can never come, so the cut's tips name all this
 * computer could ever read of what they wrote. With `now`, at once: what they wrote under keys still to come, and not
 * yet seen here, is set aside for everyone (R6-3-06).
 */
export async function cutLost(p: Ports, r: GroupRecord, code: string, o: { now?: boolean; devices?: readonly string[] } = {}): Promise<GroupRecord> {
  const keys = await heldKeys(p, r);
  const k = await byRecoveryCode(p, code, r.group, keys);
  if (k.found !== r.found) throw new GroupError('bad-code', 'This recovery code does not open this group. Check each letter of it.');
  if (!k.v.state?.charter.devices.get(r.device)?.owner) throw new GroupError('no-authority', 'Only one of the owner\u2019s computers can cut the owner\u2019s other computers. Open the group on one of them.');
  const targets = o.devices ?? r.lost ?? [];
  const plan = planCut(k.v, keys, r.device, targets);
  if (plan.lost.length !== new Set(targets).size) throw new GroupError('not-removable', 'One of the chosen computers is not another computer of the owner\u2019s that still counts. Close this window and choose again.');
  const rest = (left: GroupRecord): GroupRecord => {
    const lost = (r.lost ?? []).filter((d) => !plan.lost.includes(d));
    const { lost: _was, ...without } = left;
    return lost.length ? { ...without, lost } : without;
  };
  if (!plan.lost.length) return rest(r);
  if (plan.waiting.length && !o.now) throw new GroupError('keys-to-come', 'Not yet: another computer of the group still holds keys your lost computers held. Wait until it has exchanged with the group, then try again, or cut them now.');
  const out = await writeByCode(p, r, k, plan.lost.map((d) => ({ kind: 'remove-owner-device', target: d, tips: tipsOf(k.v, d) })));
  return keep(p, rest(out.record), { atOnce: true });
}
