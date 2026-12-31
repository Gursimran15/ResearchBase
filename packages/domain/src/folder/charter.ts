import { GROUP_SCOPE, RECOVERY, type Body, type DeviceId, type Id, type Kind, type Request, type Role, type ScopeId, type Statement, type Tips } from './types';

/**
 * The charter of a group in a shared folder (ADR 0062 revision 2, §3 to §5): who belongs, with which devices and roles,
 * which statements take effect, which epochs of keys are current. A pure function of the set of statements and the
 * founding id the invitation carries; it never depends on their order, on `after`, on `claimed`, or on the keys a
 * replica holds (§2).
 *
 * Authority lies in strata (§3.1), and a cut comes only from a stratum above its target's, so each step reads only
 * what earlier steps decided (§3.7):
 *
 * 1. Shapes, the founding statement, contested keys (a key that signed two different requests: listed, never
 *    excluded, R6-2b-01).
 * 2. Leaves, by signature.
 * 3. S0, the recovery key: always valid.
 * 4. S1, the owner's devices: two least fixed points from the founder device (R6-2c-02), the first with no
 *    confirmation, the second with the confirmations of leaves that the first's owner devices signed; their accepted
 *    sets come from S0's cuts and from those confirmations.
 * 5. Administration grants, the protected people (anyone ever named by a grant) and what grants adopt (§3.6); the
 *    owner's reservations of keys (`settle-key` heads, grants' lists, adopted statements' signers, R6-2c-01, R6-2d);
 *    then the owner's own admissions of people take their keys.
 * 6. S2: the protected devices (adopted, or added by a protected device after the grant's tip) and the administrators
 *    acting through them; their accepted sets come from S1 and from adopted statements only. An add of a protected
 *    person's device that does not protect it waits for step 7 (R6-2d-02). An unreserved key goes to the first
 *    admission reached in steps 4 to 7: a procedure, round by round, `add-person`s then `add-device`s, in id order.
 * 7. S3: every other device, with cuts from S1 and S2.
 * 8. Roles, projects, readers, epochs; what each statement is (valid, void, set aside, unauthorized, pending).
 */

/** Deliberately broken variants of single rules, for the tests and the mutation check only (§15). Only `judgeVariant`
 * takes one; `judge`, which the product calls, passes none, and a test checks that no file outside the tests uses it. */
export interface Variant {
  /** R6-1-01: an administrator's statement about a protected person stands without adoption. */
  unprotected?: boolean;
  /** R6-1-01, revision 1 and the first text of revision 2: every device of a protected person is protected, timelessly. */
  allDevicesProtected?: boolean;
  /** R6-1-01: grants adopt nothing. */
  noAdoption?: boolean;
  /** R6-2-02: what a grant adopts is not accepted for its signer, so a later leave of that signer can withdraw it. */
  noPins?: boolean;
  /** R6-2-02: confirmations of leaves count for nothing. */
  noConfirm?: boolean;
  /** R6-1-04: forked leaves count only if they lie on one chain (revision 1's reading); otherwise none counts. */
  leavesOnOneChain?: boolean;
  /** R6-1-05: an administration grant is a writing grant. */
  adminWrites?: boolean;
  /** R6-1-07: an epoch is disqualified only by a device named in a removal statement, not by leaves or cascades. */
  epochsByRemovalOnly?: boolean;
  /** R6-2-03: an epoch's writer is not among its holders. */
  holdersWithoutWriter?: boolean;
  /** R6-2-03: a key grant counts whoever signed it. */
  grantsFromAnyone?: boolean;
  /** R6-1-06: an exclusion from the group disqualifies every scope's epochs, not only those its device could read. */
  exclusionsStallAllScopes?: boolean;
  /** R6-1-06: a removal from a project ends every add of that person, not only those it names. */
  removalEndsAllAdds?: boolean;
  /** R6-1-08: any `found` is taken, not only the one the invitation names. */
  anyFound?: boolean;
  /** A request is not bound to the invite statement it answers, so it can be replayed under another invite. */
  unboundRequests?: boolean;
  /** R6-2-01: two admitting statements naming one device contest it, and exclude it, even with the same request. */
  duplicatesContest?: boolean;
  /** R6-2b-01, the rule at a9854cb: a key that signed two different requests is admitted by none. */
  contestExcludes?: boolean;
  /** R6-2b-03: confirmations of a device's leaves combine by union, so a later confirmed leave widens the set. */
  confirmsWiden?: boolean;
  /** R6-2b-04: on a device S1 has cut or confirmed, S2's cuts and confirmations count beside S1's. */
  s2OverridesS1?: boolean;
  /** R6-2b-01: the owner's own admissions of people wait for step 7, where a lower id of an administrator's wins. */
  ownerAdmissionsLater?: boolean;
  /** R6-2c-02: confirmations of owner devices' leaves count from every owner device, in the one fixed point. */
  confirmsInOnePass?: boolean;
  /** R6-2c-01: grants and `settle-key` reserve no key: an earlier admission into another person takes it. */
  noReservations?: boolean;
  /** R6-2d-03: only `settle-key` and grants' lists reserve; a statement a grant adopts does not reserve its signer. */
  reserveListedOnly?: boolean;
  /** R6-2d-05: among `settle-key`s of one key the lowest id decides; `replaces` is not read. */
  settleLowestId?: boolean;
  /** R6-2d-02: in step 6 any add-device of a protected person takes its key, also one that does not protect it. */
  stepSixTakesAny?: boolean;
  /** R6-2b-05: step 6 lets cuts signed under any grant reach protected devices before it knows who administers. */
  stratumLeak?: boolean;
  /** §7.3: an invitation may be spent twice from one device's chain. */
  spendTwice?: boolean;
  /** R5-4b-01, §3.1: owner devices may cut each other. */
  peersCut?: boolean;
  /** §6.3: a reader's role grant is a writing grant. */
  readersWrite?: boolean;
  /** R6-2-04: a pack is not held to its device's cuts and leaves. */
  packsIgnoreCuts?: boolean;
  /** R6-2-04: a pack is not held to the tips of the `set-role` that replaced its grant. */
  packsIgnoreGrantTips?: boolean;
  /** R6-1-06: a pack is not held to the tips of its person's removal from the project. */
  packsIgnoreProjectTips?: boolean;
  /** R6-2-04: a pack may name a valid epoch of any scope. */
  packsAnyEpoch?: boolean;
  /** R6-2-04: a pack may name any person's writing grant. */
  packsAnyGrant?: boolean;
  /** R6-2-04: an `accept` restores no pack. */
  noPackAccept?: boolean;
  /** R6-3c-01: among claims of one id the lowest canonical form wins whatever its shape, so an ill-shaped copy (a broken
   *  signature keeps the id) can displace the statement. */
  copiesDisplace?: boolean;
}

export type Accepted = ReadonlySet<Id> | 'all';
/** How an accepted set is made (§3.4): every chain; the union of cuts' closures; the meet of leaves' closures; or, for
 * cuts with confirmations, the union of the removals' closures and of the meet of the confirmed leaves' (R6-2b-03). */
export type Rule = { mode: 'all' } | { mode: 'union' | 'meet'; tips: readonly (Id | null)[] } | { mode: 'cut'; union: readonly (Id | null)[]; meet: readonly (Id | null)[] };
const ALL: Rule = { mode: 'all' };
const NONE: ReadonlySet<Id> = new Set();

export type DeviceState = 'active' | 'removed' | 'left';
export interface DeviceInfo {
  id: DeviceId;
  person: Id;
  /** The stable key of its person (`PersonInfo.key`): what durable state is keyed on (R6-2c-05). */
  personKey: string;
  /** The lowest of the statements that admitted it; `admits` lists them all (one admission, R6-2-01). It can change
   *  when a lower duplicate arrives: nothing durable is keyed on it (R6-2b-06). */
  admit: Id;
  admits: readonly Id[];
  owner: boolean;
  protected: boolean;
  state: DeviceState;
}
export type ShownRole = 'owner' | Role | 'unsettled';
export interface PersonInfo {
  /** The id shown: the lowest statement that admitted the person. It can change when a lower duplicate or a grant
   *  arrives, so nothing durable is keyed on it (R6-2b-06); `key` is stable. */
  id: Id;
  /** The person's stable key: the founding statement's id for the owner, else the identity of the request of the
   *  device first admitted as that person (§3.3). The same in every replica and every later judgement. */
  key: string;
  owner: boolean;
  admin: boolean;
  protected: boolean;
  removed: boolean;
  /** Role statements that no valid role statement replaces (§3.6). */
  roleHeads: readonly Id[];
  role: ShownRole;
  devices: readonly DeviceId[];
}
export interface ScopeEpochs {
  valid: readonly Id[];
  qualifying: readonly Id[];
  current: readonly Id[];
  holders: ReadonlyMap<Id, ReadonlySet<DeviceId>>;
}

export interface Charter {
  group: string | null;
  found: Id | null;
  devices: ReadonlyMap<DeviceId, DeviceInfo>;
  /** Keys that signed two different requests (§3.3), listed for administrators; each still goes to the first admission
   *  the steps reach, and none is excluded (R6-2b-01). */
  contested: ReadonlySet<DeviceId>;
  persons: ReadonlyMap<Id, PersonInfo>;
  /** Each `add-person` id that carries an admitted person's request, mapped to the id that person is shown under: the
   *  duplicates of one admission (R6-2-01), and replays that are not themselves valid, since a request names its person. */
  aliases: ReadonlyMap<Id, Id>;
  /** Statements that take effect. */
  valid: ReadonlySet<Id>;
  /** Signed with the authority they need, but without effect by a rule (an administrator's cut on a protected person
   * that no grant adopts, a duplicate, a key grant from someone who holds no key...): the owner's window lists them. */
  void: ReadonlySet<Id>;
  /** Signed by an admitted device or the recovery key without the authority or outside the signer's accepted set:
   * kept, published, applied by none, acceptable by someone who may cut the signer (§3.4). */
  setAside: ReadonlySet<Id>;
  /** Signed by a key no valid statement admits. */
  unauthorized: ReadonlySet<Id>;
  /** Not a statement of any kind's shape, or a reserved id (R6-2-11): strays. */
  malformed: ReadonlySet<Id>;
  /** Not valid, and waiting for statements this replica does not hold (named directly or through what they rest on). */
  pending: ReadonlyMap<Id, readonly Id[]>;
  /** Restricted projects (scope id: the `restrict-project` statement's id), with their current members. */
  projects: ReadonlyMap<ScopeId, ReadonlySet<Id>>;
  readers: ReadonlyMap<ScopeId, ReadonlySet<DeviceId>>;
  epochs: ReadonlyMap<ScopeId, ScopeEpochs>;
  /** For packs (state.ts): the rules the charter decided, per device, grant, person and scope. */
  rules: PackRules;
}

export interface PackRules {
  /** A device's pack chain in a scope: cuts, else leaves, else everything. */
  device(device: DeviceId, scope: ScopeId): Rule;
  /** The role grant a pack names, if it is a valid writing grant for that device's person. */
  writingGrant(device: DeviceId, under: Id): boolean;
  /** Packs under a role grant that a `set-role` replaced: up to its tips. */
  grant(under: Id, device: DeviceId, scope: ScopeId): Rule;
  /** A restricted project: a current member writes; a member taken off keeps packs up to the removal's tips. */
  project(device: DeviceId, scope: ScopeId): Rule;
  /** Pack ids accepted for a device by someone who may cut it and reads the scope (§3.4, R6-2-12). */
  accepted(device: DeviceId, scope: ScopeId): ReadonlySet<Id>;
  /** Epochs of a scope that packs may be sealed under. */
  epochs(scope: ScopeId): ReadonlySet<Id>;
}

// Shapes (R6-2-11). Lookups by keys an author chose use own properties only.
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === 'string';
const optStr = (x: unknown) => x === undefined || isStr(x);
const idOrNull = (x: unknown) => x === null || isStr(x);
const strs = (x: unknown) => Array.isArray(x) && x.every(isStr);
const recordOf = (x: unknown, f: (v: unknown) => boolean) => isObj(x) && Object.values(x).every(f);
const isRole = (x: unknown) => x === 'member' || x === 'reader';
const isRequest = (x: unknown) => isObj(x) && isStr(x.device) && optStr(x.invitation) && optStr(x.invite);
const isTips = (x: unknown) => isObj(x) && (x.statements === undefined || idOrNull(x.statements)) && (x.packs === undefined || recordOf(x.packs, idOrNull));
const BODY: Readonly<Record<Kind, (b: Record<string, unknown>) => boolean>> = {
  found: (b) => isStr(b.recovery) && isRequest(b.founder),
  'add-owner-device': (b) => isRequest(b.device),
  'remove-owner-device': (b) => isStr(b.target) && isTips(b.tips),
  'settle-key': (b) => isStr(b.device) && isStr(b.person) && strs(b.replaces),
  'grant-admin': (b) => isStr(b.person) && recordOf(b.devices, idOrNull) && strs(b.adopts),
  'revoke-admin': (b) => strs(b.grants) && recordOf(b.tips, idOrNull),
  invite: (b) => isStr(b.invitation) && (b.role === undefined || isRole(b.role)) && optStr(b.person),
  'add-person': (b) => isRole(b.role) && isStr(b.invitation) && isRequest(b.device),
  'set-role': (b) => isStr(b.person) && isRole(b.role) && strs(b.replaces) && recordOf(b.tips, (t) => recordOf(t, idOrNull)),
  'remove-person': (b) => isStr(b.person) && recordOf(b.tips, isTips),
  'add-device': (b) => isRequest(b.device),
  'remove-device': (b) => isStr(b.target) && isTips(b.tips),
  leave: (b) => isTips(b.tips),
  'confirm-leave': (b) => isStr(b.target) && isStr(b.leave),
  'restrict-project': () => true,
  'add-project-member': (b) => isStr(b.project) && isStr(b.person),
  'remove-project-member': (b) => isStr(b.project) && isStr(b.person) && strs(b.ends) && recordOf(b.tips, idOrNull),
  accept: (b) => strs(b.ids),
  epoch: (b) => isStr(b.scope) && strs(b.follows) && strs(b.recipients),
  'key-grant': (b) => isStr(b.scope) && strs(b.epochs) && isStr(b.device),
};
/** Whether a value has a statement's shape and a usable id (R6-2-11). */
export function wellShaped(x: unknown): x is Statement {
  if (!isObj(x) || !isStr(x.id) || x.id === '' || x.id === GROUP_SCOPE || x.id === RECOVERY) return false;
  if (!isStr(x.group) || !isStr(x.signer) || !idOrNull(x.prev) || !idOrNull(x.under) || !isObj(x.body)) return false;
  const kind = x.body.kind;
  return isStr(kind) && Object.hasOwn(BODY, kind) && BODY[kind as Kind](x.body);
}
/** An own property only: keys chosen by a statement's author never reach the prototype (R6-2-11). */
export const own = <T>(rec: Readonly<Record<string, T>> | undefined, key: string): T | undefined => (rec !== undefined && Object.hasOwn(rec, key) ? rec[key] : undefined);

const STATEMENTS = 'statements';
const tipFor = (t: Tips | undefined, chain: string): Id | null => {
  if (!t) return null;
  if (chain === STATEMENTS) return own(t as Record<string, Id | null | undefined>, 'statements') ?? null;
  return own(t.packs, chain.slice(5)) ?? null;
};
export const packChain = (scope: ScopeId): string => `pack:${scope}`;

/** A pure fold over a chain: the tip and its `prev` ancestors that are present and signed by the same signer. */
export function closureOf<T extends { id: Id; prev: Id | null }>(byId: ReadonlyMap<Id, T>, tip: Id | null, same: (x: T) => boolean): Set<Id> {
  const out = new Set<Id>();
  let cur = tip;
  while (cur !== null && !out.has(cur)) {
    const x = byId.get(cur);
    if (!x || !same(x)) break;
    out.add(cur);
    cur = x.prev;
  }
  return out;
}

export function evalRule(rule: Rule, closure: (tip: Id | null) => Set<Id>): Accepted {
  if (rule.mode === 'all') return 'all';
  if (rule.mode === 'cut') {
    const met = rule.meet.length ? evalRule({ mode: 'meet', tips: rule.meet }, closure) : new Set<Id>();
    return new Set([...rule.union.flatMap((t) => [...closure(t)]), ...(met === 'all' ? [] : met)]);
  }
  const sets = rule.tips.map(closure);
  if (rule.mode === 'union') return new Set(sets.flatMap((s) => [...s]));
  const [first, ...rest] = sets;
  return new Set([...(first ?? [])].filter((id) => rest.every((s) => s.has(id))));
}
export const holds = (a: Accepted, id: Id): boolean => a === 'all' || a.has(id);

type Of<K extends Kind> = Statement & { body: Extract<Body, { kind: K }> };
const is = <K extends Kind>(s: Statement, k: K): s is Of<K> => s.body.kind === k;
const byId = (a: { id: Id }, b: { id: Id }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const defined = <T>(x: T | undefined | null): x is T => x !== undefined && x !== null;
/** An admission's identity: the request it carries (R6-2-01). */
const reqKey = (r: Request) => JSON.stringify([r.device, r.invitation ?? null, r.invite ?? null]);
const requestOf = (s: Statement): Request | null =>
  is(s, 'found') ? s.body.founder : is(s, 'add-owner-device') || is(s, 'add-person') || is(s, 'add-device') ? s.body.device : null;

/**
 * One statement per id; when two files claim one id with different contents, a well-shaped claim before an ill-shaped
 * one (a copy whose signature fails is given as ill-shaped with the real statement's id, R6-3c-01), then the lowest
 * canonical form (order-free).
 */
function unique(input: readonly unknown[], variant: Variant = {}): { statements: Map<Id, Statement>; malformed: Set<Id> } {
  const best = new Map<Id, { key: string; x: unknown; shaped: boolean }>();
  const unreadable = new Set<Id>();
  for (const x of input) {
    if (!isObj(x) || !isStr(x.id)) continue;
    let key: string;
    try {
      key = JSON.stringify(x);
    } catch {
      unreadable.add(x.id);
      continue;
    }
    const shaped = wellShaped(x);
    const had = best.get(x.id);
    const better = !had || (variant.copiesDisplace ? key < had.key : (shaped && !had.shaped) || (shaped === had.shaped && key < had.key));
    if (better) best.set(x.id, { key, x, shaped });
  }
  const statements = new Map<Id, Statement>();
  const malformed = new Set<Id>(unreadable);
  for (const [id, { x, shaped }] of best) {
    if (unreadable.has(id)) continue;
    if (shaped) statements.set(id, x as Statement);
    else malformed.add(id);
  }
  return { statements, malformed };
}

const S1_KINDS = new Set<Kind>(['add-owner-device', 'grant-admin', 'revoke-admin', 'settle-key', 'invite', 'add-person', 'set-role', 'remove-person', 'remove-device', 'confirm-leave', 'restrict-project', 'add-project-member', 'remove-project-member', 'accept', 'epoch', 'key-grant']);
const S2_KINDS = new Set<Kind>(['invite', 'add-person', 'set-role', 'remove-person', 'remove-device', 'confirm-leave', 'restrict-project', 'add-project-member', 'remove-project-member', 'accept']);
/** What a device does on its own person, under its own admission (§3.2). */
const SELF_KINDS = new Set<Kind>(['invite', 'epoch', 'key-grant']);

const PRODUCT: Variant = {};

/** The charter (§3.7). What the product calls. */
export function judge(statements: readonly unknown[], foundId: Id): Charter {
  return judgeVariant(statements, foundId, PRODUCT);
}

function emptyCharter(malformed: ReadonlySet<Id>): Charter {
  return {
    group: null, found: null, devices: new Map(), contested: new Set(), persons: new Map(), aliases: new Map(), valid: new Set(), void: new Set(), setAside: new Set(), unauthorized: new Set(), malformed, pending: new Map(), projects: new Map(), readers: new Map(), epochs: new Map(),
    rules: { device: () => ALL, writingGrant: () => false, grant: () => ALL, project: () => ALL, accepted: () => NONE, epochs: () => NONE },
  };
}

/** `judge` under a deliberately broken variant: for `testing/` and the mutation check only (§15, R6-2-10). */
/** The product's judgement visiting statements in reverse id order, for the property that the order changes nothing
 * (R6-2d-06): under a mutant it is that mutant's own judgement, so the property compares two orders of one rule.
 * **Only for steps 1 to 4** (R6-3-15): from step 5 on, reservations and settlements are taken first-wins in the order
 * visited, so this reversed visit can give another answer there. No property may compare it past step 4. */
export const judgeReversed = (statements: readonly unknown[], foundId: Id): Charter => judgeVariant(statements, foundId, PRODUCT, 'descending');

export function judgeVariant(input: readonly unknown[], foundId: Id, variant: Variant, visit: 'ascending' | 'descending' = 'ascending'): Charter {
  const { statements: all, malformed } = unique(input, variant);
  let found = all.get(foundId);
  if (variant.anyFound) found = [...all.values()].filter((s) => is(s, 'found')).sort(byId)[0];
  if (!found || !is(found, 'found') || found.signer !== found.body.founder.device || found.prev !== null) return emptyCharter(malformed);
  const founding: Of<'found'> = found;
  const group = founding.group;
  const founderDevice = founding.body.founder.device;
  const S = new Map([...all].filter(([, s]) => s.group === group));
  // A well-shaped statement of another group is a stray too (R6-2b-07).
  const strays = new Set([...malformed, ...[...all].filter(([, s]) => s.group !== group).map(([id]) => id)]);
  // The order the loops visit statements in; `descending` only for the test that steps 1 to 4 do not depend on it.
  const list = [...S.values()].sort(byId);
  if (visit === 'descending') list.reverse();
  // Any other `found` is dropped (R6-1-08): void, and read by no rule.
  const otherFounds = new Set(list.filter((s) => is(s, 'found') && s.id !== founding.id).map((s) => s.id));
  const live = list.filter((s) => !otherFounds.has(s.id));
  const of = <K extends Kind>(k: K) => live.filter((s): s is Of<K> => is(s, k));
  const get = <K extends Kind>(id: Id | null | undefined, k: K): Of<K> | undefined => {
    if (!defined(id) || otherFounds.has(id)) return undefined;
    const s = S.get(id);
    return s && is(s, k) ? s : undefined;
  };

  const closure = (signer: string) => (tip: Id | null) => closureOf(S, tip, (x) => x.signer === signer);
  /** Whether an earlier statement of the same chain satisfies `ancestor` (for "spent once", §7.3). */
  const spentBefore = (s: Statement, ancestor: (x: Statement) => boolean): boolean => {
    if (variant.spendTwice) return false;
    let cur = s.prev;
    const seen = new Set<Id>();
    while (cur !== null && !seen.has(cur)) {
      seen.add(cur);
      const x = S.get(cur);
      if (!x || x.signer !== s.signer) return false;
      if (ancestor(x)) return true;
      cur = x.prev;
    }
    return false;
  };
  /** A person's internal key: the request of its admission, so that duplicate `add-person`s are one person (R6-2-01). */
  const pk = (id: Id): string => {
    const s = get(id, 'add-person');
    return s ? `P:${reqKey(s.body.device)}` : id;
  };

  // Step 1: contested keys, from requests alone (§3.3, R6-2-01, R6-2b-01). Requests are signed by the device's own key,
  // so only its key holder can make two different ones. They are listed for administrators and exclude nothing: a key
  // goes to the first admission the steps reach (the stratum, then the fixed point's order, then the id), and an
  // admission of an admitted key into another person is void. A second request therefore does nothing unless an
  // admitter of the same or a higher stratum admits it, and a cut on that admitter from above undoes it.
  const requestsOf = new Map<DeviceId, Set<string>>();
  const admittingOf = new Map<DeviceId, Set<Id>>();
  for (const s of live) {
    const r = requestOf(s);
    if (!r) continue;
    requestsOf.set(r.device, (requestsOf.get(r.device) ?? new Set()).add(reqKey(r)));
    admittingOf.set(r.device, (admittingOf.get(r.device) ?? new Set()).add(s.id));
  }
  const contested = new Set<DeviceId>([...requestsOf].filter(([, keys]) => keys.size > 1).map(([d]) => d));
  const excluded = new Set<DeviceId>();
  for (const [d, keys] of requestsOf) {
    if (d === founderDevice) continue;
    if ((variant.contestExcludes && keys.size > 1) || (variant.duplicatesContest && admittingOf.get(d)!.size > 1)) excluded.add(d);
  }

  // Step 2: leaves count by signature alone (R6-1-04).
  const leavesOf = new Map<DeviceId, Of<'leave'>[]>();
  for (const l of of('leave')) leavesOf.set(l.signer, [...(leavesOf.get(l.signer) ?? []), l]);
  const leaveRule = (d: DeviceId, chain: string): Rule | null => {
    const ls = leavesOf.get(d) ?? [];
    if (!ls.length) return null;
    if (variant.leavesOnOneChain) {
      const c = closure(d);
      if (!ls.every((a) => ls.every((b) => a === b || c(a.id).has(b.id) || c(b.id).has(a.id)))) return null;
    }
    return { mode: 'meet', tips: ls.map((l) => tipFor(l.body.tips, chain)) };
  };
  const confirmedLeave = (c: Of<'confirm-leave'>): Of<'leave'> | undefined => {
    const l = get(c.body.leave, 'leave');
    return l && l.signer === c.body.target ? l : undefined;
  };

  const admits = new Map<DeviceId, Set<Id>>();
  const personOf = new Map<DeviceId, string>();
  const owners = new Set<DeviceId>();
  /** Admits `d` for `person` by `by`: a further statement of the same admission joins it; returns whether `d` is new. */
  // Keys the owner reserved for a person (R6-2c-01), filled at step 5: from then on no admission of such a key into
  // another person takes effect.
  const reserved = new Map<DeviceId, string>();
  const taker = (adm: Map<DeviceId, Set<Id>>, ppl: Map<DeviceId, string>) => (d: DeviceId, by: Id, person: string): boolean => {
    if (excluded.has(d)) return false;
    const r = reserved.get(d);
    if (r !== undefined && r !== person) return false;
    const had = ppl.get(d);
    if (had !== undefined) {
      if (had === person) adm.get(d)!.add(by);
      return false;
    }
    adm.set(d, new Set([by]));
    ppl.set(d, person);
    return true;
  };
  const take = taker(admits, personOf);
  const acceptedBy = (d: DeviceId, rule: (d: DeviceId, chain: string) => Rule, accepts: ReadonlySet<Id>) => {
    const a = evalRule(rule(d, STATEMENTS), closure(d));
    return (id: Id) => holds(a, id) || accepts.has(id);
  };
  const underOwn = (adm: ReadonlyMap<DeviceId, ReadonlySet<Id>>, s: Statement) => s.under !== null && (adm.get(s.signer)?.has(s.under) ?? false);

  // Step 3: S0, the recovery key.
  const s0 = live.filter((s) => s.signer === RECOVERY && (is(s, 'add-owner-device') || is(s, 'remove-owner-device') || is(s, 'accept')));
  const s0Set = new Set(s0.map((s) => s.id));
  const acceptsIn = (stmts: readonly Statement[]) => stmts.filter((s): s is Of<'accept'> => is(s, 'accept'));
  const s0Accepts = new Set(acceptsIn(s0).flatMap((s) => s.body.ids));

  // Step 4: S1, the owner's devices. Their accepted sets: S0's cuts and confirmations of their leaves, else their
  // leaves, else everything; S0's accepts. Two least fixed points (R6-2c-02): first the owner devices judged without any
  // confirmation; then, with the confirmations those devices signed (each inside its signer's set as that first pass
  // judges it) held fixed, the owner devices again. A confirmation narrows by meet, so counting confirmations inside one
  // fixed point would let a confirmation cut what its own signer rests on.
  const peerCutsBy = (own: ReadonlySet<DeviceId>) => (d: DeviceId) =>
    variant.peersCut ? of('remove-device').filter((s) => s.body.target === d && own.has(s.signer) && s.signer !== d) : [];
  const ownerRuleWith = (own: ReadonlySet<DeviceId>, confirms: ReadonlyMap<DeviceId, Of<'confirm-leave'>[]>) => (d: DeviceId, chain: string): Rule => {
    const removals = [
      ...s0.filter((s): s is Of<'remove-owner-device'> => is(s, 'remove-owner-device') && s.body.target === d).map((s) => tipFor(s.body.tips, chain)),
      ...peerCutsBy(own)(d).map((s) => tipFor(s.body.tips, chain)),
    ];
    const meet = (confirms.get(d) ?? []).map((c) => tipFor(confirmedLeave(c)?.body.tips, chain));
    if (!removals.length && !meet.length) return leaveRule(d, chain) ?? ALL;
    return variant.confirmsWiden ? { mode: 'union', tips: [...removals, ...meet] } : { mode: 'cut', union: removals, meet };
  };
  const boundInvites = (r: Request): Of<'invite'>[] => (variant.unboundRequests ? of('invite').filter((i) => i.body.invitation === r.invitation) : [get(r.invite, 'invite')].filter(defined));
  const ownerFixedPoint = (confirms: ReadonlyMap<DeviceId, Of<'confirm-leave'>[]>, adm: Map<DeviceId, Set<Id>>, ppl: Map<DeviceId, string>, own: Set<DeviceId>) => {
    const tk = taker(adm, ppl);
    const rule = ownerRuleWith(own, confirms);
    const ok = (s: Statement) => s.signer !== RECOVERY && own.has(s.signer) && underOwn(adm, s) && acceptedBy(s.signer, rule, s0Accepts)(s.id);
    // An owner device adds a further owner device only by answering an owner's device invitation (§7.4, R6-2-01).
    const inviteOk = (s: Of<'add-owner-device'>): boolean => {
      const r = s.body.device;
      return (
        boundInvites(r).some((i) => i.body.invitation === r.invitation && defined(i.body.person) && pk(i.body.person) === founding.id && ok(i)) &&
        !spentBefore(s, (x) => is(x, 'add-owner-device') && x.body.device.invitation === r.invitation)
      );
    };
    tk(founderDevice, founding.id, founding.id);
    own.add(founderDevice);
    for (const s of s0) {
      if (!is(s, 'add-owner-device') || s.body.device.device === founderDevice) continue;
      const d = s.body.device.device;
      tk(d, s.id, founding.id);
      if (ppl.get(d) === founding.id) own.add(d);
    }
    for (let grew = true; grew; ) {
      grew = false;
      for (const s of of('add-owner-device')) {
        if (s.signer === RECOVERY) continue;
        const d = s.body.device.device;
        if (d === founderDevice || !ok(s) || !inviteOk(s)) continue;
        if (tk(d, s.id, founding.id)) grew = true;
        if (ppl.get(d) === founding.id && !own.has(d)) {
          own.add(d);
          grew = true;
        }
      }
    }
    return { rule, ok };
  };
  const firstOwners = new Set<DeviceId>();
  const first = ownerFixedPoint(new Map(), new Map(), new Map(), firstOwners);
  const confirmsOn = new Map<DeviceId, Of<'confirm-leave'>[]>();
  if (!variant.noConfirm) {
    for (const c of of('confirm-leave')) {
      if (c.signer === c.body.target || !confirmedLeave(c) || !first.ok(c)) continue;
      confirmsOn.set(c.body.target, [...(confirmsOn.get(c.body.target) ?? []), c]);
    }
  }
  const { rule: ownerRule, ok: ownerOk } = ownerFixedPoint(confirmsOn, admits, personOf, owners);
  if (variant.confirmsInOnePass) {
    // The rule at 4411da1: a confirmation counts once its signer is an owner device, whatever that signer rests on.
    const raw = ownerRuleWith(owners, new Map());
    for (const c of of('confirm-leave')) {
      if (c.signer === c.body.target || !confirmedLeave(c) || !owners.has(c.signer) || (confirmsOn.get(c.body.target) ?? []).includes(c)) continue;
      if (underOwn(admits, c) && acceptedBy(c.signer, raw, s0Accepts)(c.id)) confirmsOn.set(c.body.target, [...(confirmsOn.get(c.body.target) ?? []), c]);
    }
  }
  const peerCuts = peerCutsBy(owners);
  const s1 = live.filter((s) => S1_KINDS.has(s.body.kind) && ownerOk(s));
  const s1Set = new Set(s1.map((s) => s.id));

  // Step 5: administration grants, protection and adoption (§3.6).
  const grants = s1.filter((s): s is Of<'grant-admin'> => is(s, 'grant-admin'));
  const revokes = s1.filter((s): s is Of<'revoke-admin'> => is(s, 'revoke-admin'));
  const protectedPeople = new Set([founding.id, ...grants.map((g) => pk(g.body.person))]);
  // A grant adopts what it lists: the owner, who could make each of those statements, vouches for them. What it adopts
  // stands as the owner's (§3.6) and is accepted for its signer (pinned), so no later leave of that signer withdraws
  // it (R6-2-02).
  const adopts = new Set(variant.noAdoption ? [] : grants.flatMap((g) => g.body.adopts));
  const adopted = (s: Statement) => adopts.has(s.id);
  const adoptedDevices = new Map<string, Set<DeviceId>>();
  for (const g of grants) adoptedDevices.set(pk(g.body.person), new Set([...(adoptedDevices.get(pk(g.body.person)) ?? []), ...Object.keys(g.body.devices)]));
  // Since when a device protects what it adds: after its last statement named by a grant that adopts it, or always for
  // a device that a protected device added later (§3.6, R6-1-01).
  const since = new Map<DeviceId, (Id | null)[] | 'always'>();
  for (const g of grants) {
    for (const [d, tip] of Object.entries(g.body.devices)) {
      const had = since.get(d);
      if (had !== 'always') since.set(d, [...(had ?? []), tip]);
    }
  }
  const addsProtected = (adder: DeviceId, s: Statement): boolean => {
    if (owners.has(adder)) return true;
    const v = since.get(adder);
    return v === 'always' || (!!v && v.some((tip) => !closure(adder)(tip).has(s.id)));
  };
  const grantRule = (g: Id, d: DeviceId): Rule => {
    const ends = revokes.filter((r) => r.body.grants.includes(g));
    return ends.length ? { mode: 'union', tips: ends.map((r) => own(r.body.tips, d) ?? null) } : ALL;
  };
  const s1Accepts = new Set([...acceptsIn(s1).flatMap((s) => s.body.ids), ...(variant.noPins ? [] : adopts)]);

  // Cuts on a device or its person, from the strata allowed to make them (§3.1), with the person map of the step.
  const protectedDevices = new Set<DeviceId>(owners);
  const guessedS2: ReadonlySet<Id> = new Set(variant.stratumLeak ? live.filter((s) => S2_KINDS.has(s.body.kind) && grants.some((g) => g.id === s.under)).map((s) => s.id) : []);
  const stands = (s: Statement, targetProtected: boolean, s2Valid: ReadonlySet<Id>) =>
    s1Set.has(s.id) || (targetProtected ? adopted(s) || ((variant.unprotected === true || (variant.stratumLeak === true && s2Valid === guessedS2)) && s2Valid.has(s.id)) : s2Valid.has(s.id));
  const cutsOn = (d: DeviceId, s2Valid: ReadonlySet<Id>, ppl: ReadonlyMap<DeviceId, string>): Statement[] => {
    if (owners.has(d)) return [];
    const p = ppl.get(d);
    const prot = protectedDevices.has(d);
    const pProt = p !== undefined && protectedPeople.has(p);
    const byDevice = of('remove-device').filter((s) => s.body.target === d && stands(s, prot, s2Valid));
    const byConfirm = variant.noConfirm ? [] : of('confirm-leave').filter((s) => s.body.target === d && confirmedLeave(s) && stands(s, prot, s2Valid));
    const byPerson = p === undefined || p === founding.id ? [] : of('remove-person').filter((s) => pk(s.body.person) === p && stands(s, pProt, s2Valid));
    return [...byDevice, ...byConfirm, ...byPerson];
  };
  const cutTips = (s: Statement, d: DeviceId, chain: string): Id | null => {
    if (is(s, 'remove-device') || is(s, 'remove-owner-device')) return tipFor(s.body.tips, chain);
    if (is(s, 'confirm-leave')) return tipFor(confirmedLeave(s)?.body.tips, chain);
    if (is(s, 'remove-person')) return tipFor(own(s.body.tips, d), chain);
    return null;
  };
  // A device's base set (§3.4): from the cuts on it, else its leaves, else everything. Once S1 has cut or confirmed it,
  // only S1's cuts and confirmations count (R6-2b-04). Removals combine by union; confirmations by meet, so a later
  // confirmed leave never widens what an earlier one kept (R6-2b-03).
  // The cuts that count on a device: once S1 has cut or confirmed it, S1's and those a grant adopted (they stand as the
  // owner's, §3.6; R6-2c-05); else every standing one.
  const countingCuts = (d: DeviceId, s2Valid: ReadonlySet<Id>, ppl: ReadonlyMap<DeviceId, string>): Statement[] => {
    const all = cutsOn(d, s2Valid, ppl);
    return !variant.s2OverridesS1 && all.some((c) => s1Set.has(c.id)) ? all.filter((c) => s1Set.has(c.id) || adopted(c)) : all;
  };
  const deviceRuleWith = (s2Valid: ReadonlySet<Id>, ppl: ReadonlyMap<DeviceId, string>) => (d: DeviceId, chain: string): Rule => {
    if (owners.has(d)) return ownerRule(d, chain);
    const cuts = countingCuts(d, s2Valid, ppl);
    if (!cuts.length) return leaveRule(d, chain) ?? ALL;
    if (variant.confirmsWiden) return { mode: 'union', tips: cuts.map((c) => cutTips(c, d, chain)) };
    return { mode: 'cut', union: cuts.filter((c) => !is(c, 'confirm-leave')).map((c) => cutTips(c, d, chain)), meet: cuts.filter((c) => is(c, 'confirm-leave')).map((c) => cutTips(c, d, chain)) };
  };
  // Who may accept for a device: S0 for owner devices; S1 alone for protected devices and for devices S1 cut (an
  // administrator's accept never overrides the owner's cut, R6-2-12); S1 and S2 otherwise.
  const s1Cut = (d: DeviceId, ppl: ReadonlyMap<DeviceId, string>) => cutsOn(d, NONE, ppl).some((c) => s1Set.has(c.id));
  const acceptStrata = (d: DeviceId, ppl: ReadonlyMap<DeviceId, string>): 0 | 1 | 2 => (owners.has(d) ? 0 : protectedDevices.has(d) || s1Cut(d, ppl) ? 1 : 2);
  const acceptsFor = (d: DeviceId, s2Accepts: ReadonlySet<Id>, ppl: ReadonlyMap<DeviceId, string>): ReadonlySet<Id> => {
    const k = acceptStrata(d, ppl);
    return k === 0 ? s0Accepts : k === 1 ? s1Accepts : new Set([...s1Accepts, ...s2Accepts]);
  };

  // Invitations (§7.2, §7.3): the invite the request names, by the same person, the same role, spent once per chain.
  const inviteOk = (s: Of<'add-person'>, ok: (x: Statement) => boolean, ppl: ReadonlyMap<DeviceId, string>): boolean => {
    const r = s.body.device;
    if (r.invitation !== s.body.invitation) return false;
    const person = ppl.get(s.signer);
    const fits = boundInvites(r).some((i) => i.body.invitation === s.body.invitation && i.body.person === undefined && i.body.role === s.body.role && person !== undefined && ppl.get(i.signer) === person && ok(i));
    return fits && !spentBefore(s, (x) => is(x, 'add-person') && x.body.invitation === s.body.invitation);
  };
  const deviceInviteOk = (s: Of<'add-device'>, person: string, ok: (x: Statement) => boolean, ppl: ReadonlyMap<DeviceId, string>): boolean => {
    const r = s.body.device;
    const fits = boundInvites(r).some((i) => i.body.invitation === r.invitation && defined(i.body.person) && pk(i.body.person) === person && ppl.get(i.signer) === person && ok(i));
    return fits && !spentBefore(s, (x) => is(x, 'add-device') && x.body.device.invitation === r.invitation);
  };

  // Step 5, reservations (R6-2c-01): a key the owner settled with `settle-key` is that person's; else a key a grant
  // lists as one of its person's devices is that person's; else a key that signed a statement a grant adopts. Where the owner's statements disagree, the lowest id. Keys
  // already admitted in step 4 (owner devices) are not affected.
  if (!variant.noReservations) {
    // Of the settlements of one key, those no other replaces decide, the lowest id among them first (R6-2d-05): a
    // settlement made in error is corrected by one that replaces it.
    const settles = s1.filter((s): s is Of<'settle-key'> => is(s, 'settle-key'));
    const replacedSettles = new Set(variant.settleLowestId ? [] : settles.flatMap((s) => s.body.replaces.filter((r) => get(r, 'settle-key')?.body.device === s.body.device)));
    for (const s of settles) if (!replacedSettles.has(s.id) && !reserved.has(s.body.device)) reserved.set(s.body.device, pk(s.body.person));
    for (const g of grants) for (const d of Object.keys(g.body.devices)) if (!reserved.has(d)) reserved.set(d, pk(g.body.person));
    // The signer of a statement a grant adopts, for the person its `under` names, read from the statements alone: a
    // grant's person; the person an add-person admits; the person a device invitation names; the owner.
    const underPerson = (s: Statement): string | undefined => {
      const g = get(s.under, 'grant-admin');
      if (g) return pk(g.body.person);
      const ap = get(s.under, 'add-person');
      if (ap) return pk(ap.id);
      const ad = get(s.under, 'add-device');
      const inv = ad ? get(ad.body.device.invite, 'invite') : undefined;
      if (inv && defined(inv.body.person)) return pk(inv.body.person);
      if (s.under === founding.id || get(s.under, 'add-owner-device')) return founding.id;
      return undefined;
    };
    for (const s of variant.reserveListedOnly ? [] : live) {
      if (!adopts.has(s.id) || s.signer === RECOVERY || reserved.has(s.signer)) continue;
      const p = underPerson(s);
      if (p !== undefined) reserved.set(s.signer, p);
    }
    for (const d of owners) reserved.delete(d);
  }

  // End of step 5 (R6-2b-01): the owner's own admissions of people take their keys before any administrator's or self
  // add, so that a second request for a key the owner admitted changes nothing. They depend on S1 alone.
  if (!variant.ownerAdmissionsLater) {
    const s1Ok = (x: Statement) => s1Set.has(x.id);
    for (const s of of('add-person')) if (s1Set.has(s.id) && inviteOk(s, s1Ok, personOf)) take(s.body.device.device, s.id, pk(s.id));
  }

  // Step 6: S2. The protected people's devices, judged against S1's cuts and adopted statements only, with the step's
  // own maps, so that whether an administrator's device belongs never depends on an administrator's cut (§3.1). A
  // protected person's device that no grant adopts and that no protected device added stays unprotected and is judged
  // again in S3. Administrators act only through protected devices.
  const admitsA = new Map([...admits].map(([d, ids]) => [d, new Set(ids)]));
  const personA = new Map(personOf);
  const takeA = taker(admitsA, personA);
  const ruleA = deviceRuleWith(variant.stratumLeak ? guessedS2 : NONE, personA);
  const protectedOk = (s: Statement): boolean => protectedDevices.has(s.signer) && admitsA.has(s.signer) && acceptedBy(s.signer, ruleA, s1Accepts)(s.id);
  const actorOk = (s: Statement): boolean => {
    if (owners.has(s.signer) || !protectedOk(s)) return false;
    const p = personA.get(s.signer)!;
    const g = grants.find((x) => x.id === s.under && pk(x.body.person) === p);
    return !!g && (holds(evalRule(grantRule(g.id, s.signer), closure(s.signer)), s.id) || s1Accepts.has(s.id));
  };
  const authority = (s: Statement) => s1Set.has(s.id) || actorOk(s);
  const selfOkA = (s: Statement) => underOwn(admitsA, s) && acceptedBy(s.signer, ruleA, s1Accepts)(s.id);
  for (let grew = true; grew; ) {
    grew = false;
    for (const s of of('add-person')) {
      const p = pk(s.id);
      if (!protectedPeople.has(p) || !authority(s) || !inviteOk(s, authority, personA)) continue;
      const d = s.body.device.device;
      if (takeA(d, s.id, p)) grew = true;
      if (personA.get(d) === p && (adoptedDevices.get(p)?.has(d) || variant.allDevicesProtected) && !protectedDevices.has(d)) {
        protectedDevices.add(d);
        grew = true;
      }
    }
    for (const s of of('add-device')) {
      const p = personA.get(s.signer);
      if (p === undefined || !protectedPeople.has(p) || owners.has(s.signer) || !selfOkA(s) || !deviceInviteOk(s, p, selfOkA, personA)) continue;
      const d = s.body.device.device;
      const protects = (protectedDevices.has(s.signer) && addsProtected(s.signer, s)) || variant.allDevicesProtected === true;
      // Only an add that protects the device, or of a device the person's grant lists, is decided here; any other add of
      // a protected person's device is judged in step 7 with every cut, so a take that ends void or set aside there has
      // had no effect here (R6-2d-02).
      if (!variant.stepSixTakesAny && !protects && !adoptedDevices.get(p)?.has(d)) continue;
      if (takeA(d, s.id, p)) grew = true;
      if (personA.get(d) !== p || !admitsA.get(d)!.has(s.id)) continue;
      if ((protects || adoptedDevices.get(p)?.has(d)) && !protectedDevices.has(d)) {
        protectedDevices.add(d);
        grew = true;
      }
      if (protects && since.get(d) !== 'always') {
        since.set(d, 'always');
        grew = true;
      }
    }
  }
  // Only the protected devices carry over; the others of protected people are judged in S3 with every cut.
  for (const d of protectedDevices) if (!owners.has(d) && admitsA.has(d)) for (const id of admitsA.get(d)!) take(d, id, personA.get(d)!);
  const s2 = live.filter((s) => S2_KINDS.has(s.body.kind) && actorOk(s));
  const s2Set = new Set(s2.map((s) => s.id));
  const s2Accepts = new Set(acceptsIn(s2).flatMap((s) => s.body.ids));
  const stmtAuthority = (s: Statement) => s1Set.has(s.id) || s2Set.has(s.id);

  // Step 7: S3, everyone else.
  const rule = deviceRuleWith(s2Set, personOf);
  const selfOk = (s: Statement) => underOwn(admits, s) && acceptedBy(s.signer, rule, acceptsFor(s.signer, s2Accepts, personOf))(s.id);
  for (let grew = true; grew; ) {
    grew = false;
    for (const s of of('add-person')) {
      if (!stmtAuthority(s) || !inviteOk(s, stmtAuthority, personOf)) continue;
      if (take(s.body.device.device, s.id, pk(s.id))) grew = true;
    }
    for (const s of of('add-device')) {
      if (!admits.has(s.signer) || owners.has(s.signer) || !selfOk(s)) continue;
      const p = personOf.get(s.signer)!;
      if (!deviceInviteOk(s, p, selfOk, personOf)) continue;
      if (take(s.body.device.device, s.id, p)) grew = true;
    }
  }
  // A device's own `invite` is a device invitation for its own person; a person invitation needs administration (R6-2b-07).
  const ownInvite = (s: Statement) => !is(s, 'invite') || (defined(s.body.person) && pk(s.body.person) === personOf.get(s.signer));
  const selfValid = new Set(live.filter((s) => SELF_KINDS.has(s.body.kind) && s.signer !== RECOVERY && !owners.has(s.signer) && ownInvite(s) && selfOk(s)).map((s) => s.id));
  const admitting = new Set([...admits.values()].flatMap((ids) => [...ids]));

  // Step 8: people, roles and devices.
  const subjectValid = (s: Statement, p: string) => s1Set.has(s.id) || (protectedPeople.has(p) ? adopted(s) || (variant.unprotected === true && s2Set.has(s.id)) : s2Set.has(s.id));
  const removedPeople = new Set(of('remove-person').filter((s) => pk(s.body.person) !== founding.id && subjectValid(s, pk(s.body.person))).map((s) => pk(s.body.person)));
  const setRoles = of('set-role').filter((s) => subjectValid(s, pk(s.body.person)));
  const internal = new Set([founding.id, ...personOf.values()]);
  // The id a person is shown under: the founding id, else the lowest admitting `add-person` a grant names, else the
  // lowest admitting `add-person` (R6-2-01). References to any of them resolve to it.
  const addsOf = new Map<string, Of<'add-person'>[]>();
  for (const s of of('add-person')) if (admitting.has(s.id)) addsOf.set(pk(s.id), [...(addsOf.get(pk(s.id)) ?? []), s]);
  const named = new Set(grants.map((g) => g.body.person));
  const ext = (p: string): Id => {
    if (p === founding.id) return founding.id;
    const adds = addsOf.get(p) ?? [];
    return (adds.find((s) => named.has(s.id)) ?? adds[0])?.id ?? p;
  };
  // A person is their request (§3.3): any `add-person` carrying it names them, a set-aside replay included, since the
  // request is public and naming someone gives no authority over them.
  const aliases = new Map<Id, Id>();
  for (const s of of('add-person')) if (addsOf.has(pk(s.id))) aliases.set(s.id, ext(pk(s.id)));
  const roleIn = (s: Statement): Role => (is(s, 'add-person') || is(s, 'set-role') ? s.body.role : 'reader');
  const headsOf = (p: string): Statement[] => {
    if (p === founding.id) return [];
    const rep = S.get(ext(p));
    const mine = setRoles.filter((s) => pk(s.body.person) === p);
    const replaced = new Set(mine.flatMap((s) => s.body.replaces.map((r) => (pk(r) === p && get(r, 'add-person') ? ext(p) : r))));
    return [...(rep ? [rep] : []), ...mine].filter((s) => !replaced.has(s.id));
  };
  const everWrites = (p: string) => p === founding.id || [...(addsOf.get(p) ?? []), ...setRoles.filter((s) => pk(s.body.person) === p)].some((s) => roleIn(s) === 'member');
  const writesNow = (p: string) => p === founding.id || headsOf(p).some((s) => roleIn(s) === 'member');
  const stateOf = (d: DeviceId): DeviceState => {
    const removed =
      removedPeople.has(personOf.get(d)!) ||
      (owners.has(d)
        ? s0.some((s) => is(s, 'remove-owner-device') && s.body.target === d) || peerCuts(d).length > 0
        : countingCuts(d, s2Set, personOf).some((s) => is(s, 'remove-device')));
    return removed ? 'removed' : leavesOf.has(d) ? 'left' : 'active';
  };
  const devices = new Map<DeviceId, DeviceInfo>();
  for (const [d, ids] of admits) {
    const sorted = [...ids].sort();
    devices.set(d, { id: d, person: ext(personOf.get(d)!), personKey: personOf.get(d)!, admit: sorted[0]!, admits: sorted, owner: owners.has(d), protected: protectedDevices.has(d), state: stateOf(d) });
  }
  const persons = new Map<Id, PersonInfo>();
  for (const p of internal) {
    const isOwner = p === founding.id;
    const heads = headsOf(p);
    const roles = new Set(heads.map(roleIn));
    const role: ShownRole = isOwner ? 'owner' : roles.size === 1 ? [...roles][0]! : roles.size === 0 ? 'reader' : 'unsettled';
    const admin = !isOwner && grants.some((g) => pk(g.body.person) === p && !revokes.some((r) => r.body.grants.includes(g.id)));
    const mine = [...devices.values()].filter((x) => personOf.get(x.id) === p).map((x) => x.id).sort();
    persons.set(ext(p), { id: ext(p), key: p, owner: isOwner, admin, protected: protectedPeople.has(p), removed: removedPeople.has(p), roleHeads: heads.map((s) => s.id).sort(), role, devices: mine });
  }

  // Restricted projects and their members (§6.2). A project's scope id is its statement's id (R6-2-06).
  const projectIds = new Set(of('restrict-project').filter(stmtAuthority).map((s) => s.id));
  const projectAdds = of('add-project-member').filter((s) => stmtAuthority(s) && projectIds.has(s.body.project));
  const projectRemovals = of('remove-project-member').filter((s) => projectIds.has(s.body.project) && subjectValid(s, pk(s.body.person)));
  const ended = new Set(
    variant.removalEndsAllAdds
      ? projectRemovals.flatMap((r) => projectAdds.filter((a) => a.body.project === r.body.project && pk(a.body.person) === pk(r.body.person)).map((a) => a.id))
      : projectRemovals.flatMap((s) => s.body.ends),
  );
  const membersOf = (project: ScopeId) => new Set(projectAdds.filter((s) => s.body.project === project && !ended.has(s.id) && !removedPeople.has(pk(s.body.person)) && internal.has(pk(s.body.person))).map((s) => pk(s.body.person)));
  const projects = new Map<ScopeId, Set<Id>>();
  for (const p of projectIds) projects.set(p, new Set([...membersOf(p)].map(ext)));

  // Readers of each scope now (§5.2): active devices of people who may read it.
  const active = [...devices.values()].filter((d) => d.state === 'active' && !removedPeople.has(personOf.get(d.id)!));
  const readers = new Map<ScopeId, Set<DeviceId>>([[GROUP_SCOPE, new Set(active.map((d) => d.id))]]);
  for (const p of projectIds) {
    const members = membersOf(p);
    readers.set(p, new Set(active.filter((d) => members.has(personOf.get(d.id)!)).map((d) => d.id)));
  }

  // Epochs (§5, R6-2-03). An epoch is valid if its writer's person may write and has read the scope; it qualifies if
  // its writer and every recorded holder read the scope now and the writer's person writes now. Recorded holders: the
  // writer, the recipients, and every device a key grant names when its signer holds that epoch (any key grant: a key
  // given is given, whatever else its signer's chain holds).
  const everReads = (p: string, scope: ScopeId) => scope === GROUP_SCOPE || projectAdds.some((s) => s.body.project === scope && pk(s.body.person) === p);
  const isScope = (scope: ScopeId) => scope === GROUP_SCOPE || projectIds.has(scope);
  const scopeOf = (s: Of<'epoch'> | Of<'key-grant'>) => s.body.scope;
  const keyAuthorized = (s: Of<'epoch'> | Of<'key-grant'>) => admits.has(s.signer) && isScope(scopeOf(s)) && everReads(personOf.get(s.signer)!, scopeOf(s)) && (owners.has(s.signer) ? s1Set.has(s.id) : selfValid.has(s.id));
  const epochStatements = of('epoch').filter((e) => keyAuthorized(e) && everWrites(personOf.get(e.signer)!));
  const epochById = new Map(epochStatements.map((e) => [e.id, e]));
  const holders = new Map<Id, Set<DeviceId>>();
  for (const e of epochStatements) holders.set(e.id, new Set([...(variant.holdersWithoutWriter ? [] : [e.signer]), ...e.body.recipients]));
  const counted = new Set<Id>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const k of of('key-grant')) {
      for (const e of k.body.epochs) {
        const h = holders.get(e);
        if (!h || epochById.get(e)!.body.scope !== k.body.scope) continue;
        if (!(variant.grantsFromAnyone ? keyAuthorized(k) : h.has(k.signer))) continue;
        counted.add(k.id);
        if (!h.has(k.body.device)) {
          h.add(k.body.device);
          grew = true;
        }
      }
    }
  }
  const removedByStatement = new Set([...of('remove-device').filter((s) => s1Set.has(s.id) || s2Set.has(s.id)).map((s) => s.body.target), ...of('remove-owner-device').map((s) => s.body.target)]);
  const groupHoldersRead = () => epochStatements.filter((e) => e.body.scope === GROUP_SCOPE).every((e) => [...holders.get(e.id)!].every((d) => readers.get(GROUP_SCOPE)!.has(d)));
  const epochs = new Map<ScopeId, ScopeEpochs>();
  for (const scope of [GROUP_SCOPE, ...projectIds]) {
    const es = epochStatements.filter((e) => e.body.scope === scope);
    const now = readers.get(scope) ?? new Set();
    const qualifies = (e: Of<'epoch'>) => {
      const h = [...holders.get(e.id)!];
      if (variant.epochsByRemovalOnly) return h.every((d) => !removedByStatement.has(d) && !removedPeople.has(personOf.get(d) ?? ''));
      if (variant.exclusionsStallAllScopes && scope !== GROUP_SCOPE && !groupHoldersRead()) return false;
      return h.every((d) => now.has(d)) && writesNow(personOf.get(e.signer)!);
    };
    const qualifying = es.filter(qualifies).map((e) => e.id);
    const ancestry = (e: Id): Set<Id> => {
      const out = new Set<Id>();
      const walk = [...(epochById.get(e)?.body.follows ?? [])];
      while (walk.length) {
        const f = walk.pop()!;
        if (out.has(f)) continue;
        out.add(f);
        walk.push(...(epochById.get(f)?.body.follows ?? []));
      }
      return out;
    };
    const superseded = new Set(qualifying.flatMap((e) => [...ancestry(e)]));
    const scopeHolders = new Map<Id, ReadonlySet<DeviceId>>();
    for (const e of es) scopeHolders.set(e.id, holders.get(e.id)!);
    epochs.set(scope, { valid: es.map((e) => e.id), qualifying, current: qualifying.filter((e) => !superseded.has(e)), holders: scopeHolders });
  }

  // What each statement is (R6-2-07): valid when it takes effect; void when signed with authority but without effect.
  // A cut takes effect if it counts (R6-2c-05: an administrator's cut on a device S1 cut is void, not valid).
  const stoodCut = (s: Statement, target: DeviceId) => admits.has(target) && countingCuts(target, s2Set, personOf).some((c) => c.id === s.id);
  const effective = (s: Statement): boolean => {
    const b = s.body;
    switch (b.kind) {
      case 'found': return s.id === founding.id;
      case 'add-owner-device': case 'add-person': case 'add-device': return admitting.has(s.id);
      case 'remove-owner-device': return s0Set.has(s.id);
      case 'grant-admin': case 'revoke-admin': case 'settle-key': return s1Set.has(s.id);
      case 'invite': return s1Set.has(s.id) || s2Set.has(s.id) || selfValid.has(s.id);
      case 'set-role': return setRoles.some((x) => x.id === s.id);
      case 'remove-person': return pk(b.person) !== founding.id && subjectValid(s, pk(b.person));
      case 'remove-device': return stoodCut(s, b.target);
      case 'confirm-leave': return (owners.has(b.target) && (confirmsOn.get(b.target) ?? []).some((x) => x.id === s.id)) || stoodCut(s, b.target);
      case 'leave': return admits.has(s.signer);
      case 'restrict-project': return projectIds.has(s.id);
      case 'add-project-member': return projectAdds.some((x) => x.id === s.id);
      case 'remove-project-member': return projectRemovals.some((x) => x.id === s.id);
      case 'accept': return s0Set.has(s.id) || s1Set.has(s.id) || s2Set.has(s.id);
      case 'epoch': return epochById.has(s.id);
      case 'key-grant': return counted.has(s.id) && keyAuthorized(s as Of<'key-grant'>);
    }
  };
  const authorized = (s: Statement) => s0Set.has(s.id) || s1Set.has(s.id) || s2Set.has(s.id) || selfValid.has(s.id) || (is(s, 'leave') && admits.has(s.signer)) || (is(s, 'add-device') && admits.has(s.signer) && selfOk(s));
  const valid = new Set<Id>();
  const void_ = new Set<Id>(otherFounds);
  const setAside = new Set<Id>();
  const unauthorized = new Set<Id>();
  for (const s of live) {
    if (effective(s)) valid.add(s.id);
    else if (authorized(s)) void_.add(s.id);
    else if (s.signer === RECOVERY || admits.has(s.signer)) setAside.add(s.id);
    else unauthorized.add(s.id);
  }

  // Pending (§3.7 step 8, R6-1-10, R6-2-07): waiting for a statement this replica does not hold, named directly (its
  // `prev`, `under`, the invite its request answers, the leave it confirms, the epochs it grants, the person or project
  // it names), or through what it rests on (a pending statement it names, a pending admission of its signer, a cut on
  // its signer whose tip never arrived).
  const namedBy = (s: Statement): Id[] => {
    const b = s.body;
    return [
      s.prev,
      s.under,
      requestOf(s)?.invite,
      b.kind === 'confirm-leave' ? b.leave : undefined,
      ...(b.kind === 'key-grant' ? b.epochs : []),
      b.kind === 'set-role' || b.kind === 'remove-person' || b.kind === 'add-project-member' || b.kind === 'remove-project-member' || b.kind === 'grant-admin' || b.kind === 'settle-key' ? b.person : undefined,
      b.kind === 'add-project-member' || b.kind === 'remove-project-member' ? b.project : undefined,
    ].filter(defined);
  };
  const waits = new Map<Id, Set<Id>>();
  const wait = (id: Id, missing: Iterable<Id>): boolean => {
    const had = waits.get(id) ?? new Set<Id>();
    const n = had.size;
    for (const m of missing) had.add(m);
    if (had.size) waits.set(id, had);
    return had.size !== n;
  };
  const missingTips = (d: DeviceId): Id[] => {
    const cuts: Statement[] = owners.has(d) ? [...s0.filter((s) => is(s, 'remove-owner-device') && s.body.target === d), ...(confirmsOn.get(d) ?? [])] : countingCuts(d, s2Set, personOf);
    return cuts.map((c) => cutTips(c, d, STATEMENTS)).filter((t): t is Id => t !== null && !S.has(t));
  };
  const notValid = live.filter((s) => !valid.has(s.id));
  for (const s of notValid) {
    wait(s.id, namedBy(s).filter((id) => !S.has(id)));
    if (admits.has(s.signer)) wait(s.id, missingTips(s.signer));
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (const s of notValid) {
      for (const id of namedBy(s)) if (waits.has(id) && wait(s.id, waits.get(id)!)) grew = true;
      if (!admits.has(s.signer)) for (const a of admittingOf.get(s.signer) ?? []) if (waits.has(a) && wait(s.id, waits.get(a)!)) grew = true;
    }
  }
  const pending = new Map<Id, readonly Id[]>();
  for (const s of notValid) if (waits.has(s.id)) pending.set(s.id, [...waits.get(s.id)!].sort());

  // Rules for packs (§4.3).
  const roleStatements: Statement[] = [...[...addsOf.values()].flat(), ...setRoles];
  const roleGrants = new Set(roleStatements.filter((s) => roleIn(s) === 'member' || variant.readersWrite === true).map((s) => s.id));
  const sameGrant = (a: Id, b: Id) => a === b || (!!get(a, 'add-person') && !!get(b, 'add-person') && pk(a) === pk(b));
  const acceptersOf = (k: 0 | 1 | 2) => (k === 0 ? acceptsIn(s0) : k === 1 ? acceptsIn(s1) : [...acceptsIn(s1), ...acceptsIn(s2)]);
  const rules: PackRules = {
    device: (d, scope) => (variant.packsIgnoreCuts ? ALL : rule(d, packChain(scope))),
    writingGrant: (d, under) => {
      if (!devices.has(d)) return false;
      if (owners.has(d)) return admits.get(d)!.has(under);
      const p = personOf.get(d)!;
      const s = S.get(under);
      if (variant.adminWrites && s && is(s, 'grant-admin') && grants.some((g) => g.id === under) && pk(s.body.person) === p) return true;
      if (!s || !roleGrants.has(under)) return false;
      if (variant.packsAnyGrant) return true;
      return is(s, 'add-person') ? pk(s.id) === p : is(s, 'set-role') && pk(s.body.person) === p;
    },
    grant: (under, d, scope) => {
      if (variant.packsIgnoreGrantTips) return ALL;
      const replacing = setRoles.filter((s) => s.body.replaces.some((r) => sameGrant(r, under)));
      return replacing.length ? { mode: 'union', tips: replacing.map((s) => own(own(s.body.tips, d), scope) ?? null) } : ALL;
    },
    project: (d, scope) => {
      if (scope === GROUP_SCOPE || variant.packsIgnoreProjectTips) return ALL;
      const p = personOf.get(d);
      if (p === undefined) return { mode: 'union', tips: [] };
      const mine = projectAdds.filter((s) => s.body.project === scope && pk(s.body.person) === p);
      // A person removed from the group is held to that removal's tips by the device rule, not here.
      if (mine.some((s) => !ended.has(s.id))) return ALL;
      const removals = projectRemovals.filter((s) => s.body.project === scope && pk(s.body.person) === p);
      return { mode: 'union', tips: removals.map((s) => own(s.body.tips, d) ?? null) };
    },
    accepted: (d, scope) => {
      if (variant.noPackAccept || !devices.has(d)) return NONE;
      const reads = (a: Statement) => a.signer === RECOVERY || (admits.has(a.signer) && everReads(personOf.get(a.signer)!, scope));
      return new Set(acceptersOf(acceptStrata(d, personOf)).filter(reads).flatMap((a) => a.body.ids));
    },
    epochs: (scope) => new Set((variant.packsAnyEpoch ? epochStatements : epochStatements.filter((e) => e.body.scope === scope)).map((e) => e.id)),
  };
  return { group, found: founding.id, devices, contested, persons, aliases, valid, void: void_, setAside, unauthorized, malformed: strays, pending, projects, readers, epochs, rules };
}
