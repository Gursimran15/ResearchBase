/**
 * The objects of a group kept in a shared folder (ADR 0062 revision 2, §1, §3.3): statements, packs and operations, as the
 * pure model sees them once a file has been opened and its signature and id checked by the core. In the model a signer is
 * authentic and an id is given; the core computes ids from canonical bytes and refuses anything else (§1.2, §9).
 *
 * What the core (M3) owes the model, so that the model's results hold for the product (R6-2b-06):
 * 1. Signatures: a statement's own signature by its signer, and, for every admitting statement (`found`,
 *    `add-owner-device`, `add-person`, `add-device`) whoever signed it, admitted or not, the signature of the request
 *    it carries by the key that request names, and that key's device id. A statement that fails either is passed to
 *    the model as malformed, never dropped silently and never passed as valid.
 * 2. Request identity (R6-2c-04): two requests are the same request iff they name the same key, group, invitation and
 *    invite, as the model's (device, invitation, invite) does. The device name the person gave is shown, not part of
 *    the identity: requests that differ only in it are one request, shown with the name of the lowest admitting
 *    statement's copy. Two different requests by one key are contested: listed, and the key goes to the first
 *    admission reached, unless the owner reserved it (`settle-key`, a grant's devices, an adopted statement's signer).
 * 3. Unstable ids: a person's shown id (`PersonInfo.id`) and a device's `DeviceInfo.admit` change when a lower
 *    duplicate admission or a grant arrives. Nothing durable (local lists, settings, what a user selected) is keyed
 *    on them; use `PersonInfo.key`, `DeviceInfo.personKey` and the device id.
 * 4. Totality: `judge` and `replicaState` take any JSON values read from the folder; what is not a well-shaped
 *    statement or pack is malformed (`Charter.malformed`, `ReplicaState.malformedPacks`), never an exception.
 * 5. One request per key (R6-2c-04): a joining device makes a new key for each attempt and never signs a second request
 *    with a key; an approving core refuses a request whose key any admitting statement it holds already names
 *    (admitted, left, removed or contested), so an honest approver never moves a key it knows to be admitted (one that
 *    has not yet received the earlier admission can, ADR 0062 §10). When the charter lists a key as contested, the
 *    owner's window says which person holds it and offers `settle-key`.
 * 6. A complete read before an automatic confirmation (R6-2c-04): a replica judges a leave "the plain case" (ADR 0062
 *    §14.2) only after it has read every file the folder lists, with no placeholder still downloading.
 * 7. Automatic confirmation only in the plain case (ADR 0062 §14.2, R6-2b-02, R6-2b-03); the recovery code is asked
 *    for when the leaving owner device is one others rest on.
 * 8. The window's grants and settlements (R6-2d-06): a grant lists and adopts only what the charter classes valid for
 *    that person; a grant never lists a contested key before it is settled; a `settle-key` that corrects another names
 *    it in `replaces`; a `settle-key` whose person has not arrived is shown as waiting.
 * 9. The timing rules the model leaves out (§5.2's ten minutes, §14.2's 0 to 120 seconds), and packs behind a gap or
 *    an unknown key, tested in the core.
 */

export type Id = string;
export type DeviceId = string;
/** `group`, or the id of a restricted project's scope. */
export type ScopeId = string;

export const GROUP_SCOPE = 'group';
/** The signer of what the recovery key signs (stratum S0). */
export const RECOVERY = 'recovery';

export type Role = 'member' | 'reader';

/**
 * Where a cut ends one device's chains (§3.4): the last statement kept, and the last pack kept in each scope. `null` keeps
 * nothing of that chain; a scope that is not named keeps nothing of it either (the remover could not read it) and is
 * listed so that a member of that scope can accept it (R6-1-02).
 */
export interface Tips {
  statements?: Id | null;
  packs?: Readonly<Record<ScopeId, Id | null>>;
}

/** A new device's own request, signed by its new key (§3.3, §7.3): it binds the key to the group, the invitation and
 * the invite statement it answers (`invite`, from the invitation code), so that no one else can replay it under an
 * invitation of their own (M2). Admitting statements that carry the same request are one admission (R6-2-01). A key
 * that signed two different requests is contested: it is listed, and it goes to the person the owner reserved it for,
 * else to the first admission the judgement reaches; any other admission of it into another person is void (R6-2b-01,
 * R6-2c-01). */
export interface Request {
  device: DeviceId;
  invitation?: Id;
  invite?: Id;
}

export type Body =
  | { kind: 'found'; recovery: string; founder: Request }
  | { kind: 'add-owner-device'; device: Request }
  | { kind: 'remove-owner-device'; target: DeviceId; tips: Tips }
  /** `devices`: each device adopted, with its last statement at the promotion; only devices it adds later are protected
   * without being adopted themselves (§3.6). */
  | { kind: 'grant-admin'; person: Id; devices: Readonly<Record<DeviceId, Id | null>>; adopts: readonly Id[] }
  | { kind: 'revoke-admin'; grants: readonly Id[]; tips: Readonly<Record<DeviceId, Id | null>> }
  /** The owner settles which person a key belongs to (R6-2c-01): from step 5 on, no admission of that key into another
   * person takes effect. For a key that signed two requests, listed as contested. */
  | { kind: 'settle-key'; device: DeviceId; person: Id; replaces: readonly Id[] }
  | { kind: 'invite'; invitation: Id; role?: Role; person?: Id }
  | { kind: 'add-person'; role: Role; invitation: Id; device: Request }
  | { kind: 'set-role'; person: Id; role: Role; replaces: readonly Id[]; tips: Readonly<Record<DeviceId, Readonly<Record<ScopeId, Id | null>>>> }
  | { kind: 'remove-person'; person: Id; tips: Readonly<Record<DeviceId, Tips>> }
  | { kind: 'add-device'; device: Request }
  | { kind: 'remove-device'; target: DeviceId; tips: Tips }
  | { kind: 'leave'; tips: Tips }
  /** A cut from someone who may cut the target (a peer owner device for an owner device) that names one of the target's
   * leaves and keeps exactly what that leave kept: later leaves of that key change nothing (R6-2-02, §3.5). */
  | { kind: 'confirm-leave'; target: DeviceId; leave: Id }
  /** A restricted project; its scope id is this statement's id, so no project can take a reserved id (R6-2-06). */
  | { kind: 'restrict-project' }
  | { kind: 'add-project-member'; project: ScopeId; person: Id }
  | { kind: 'remove-project-member'; project: ScopeId; person: Id; ends: readonly Id[]; tips: Readonly<Record<DeviceId, Id | null>> }
  | { kind: 'accept'; ids: readonly Id[] }
  | { kind: 'epoch'; scope: ScopeId; follows: readonly Id[]; recipients: readonly DeviceId[] }
  | { kind: 'key-grant'; scope: ScopeId; epochs: readonly Id[]; device: DeviceId };

export type Kind = Body['kind'];

/**
 * A statement (§1.2). `after` and `claimed` are carried for display only and decide nothing.
 *
 * Contract (R6-2-11): the model takes any value. Anything whose fields do not fit its kind's shape (`wellShaped` in
 * charter.ts), or whose id is a reserved word (`group`, `recovery`), is a stray: listed as malformed and judged no
 * further. The core refuses such files before they reach the model (M3) and tests that it does.
 */
export interface Statement {
  id: Id;
  group: string;
  signer: DeviceId | typeof RECOVERY;
  /** The signer's previous statement: one statement chain per device. */
  prev: Id | null;
  /** The statement granting the authority used (§3.2). */
  under: Id | null;
  body: Body;
  after?: readonly Id[];
  claimed?: number;
}

/** One change of one record (kept from ADR 0058 §1). Its id is the pack's id and its place in the pack. */
export interface Op {
  record: string;
  body?: unknown;
  deleted?: boolean;
  /** Ids of earlier operations of the same record that this one replaces. */
  replaces?: readonly string[];
}

/** A device's batch of operations in one scope, sealed under one epoch (§1.3). One pack chain per device and scope. */
export interface Pack {
  id: Id;
  device: DeviceId;
  scope: ScopeId;
  epoch: Id;
  prev: Id | null;
  /** The role grant it writes under: an `add-person` or `set-role` giving `member`, or an owner device's admission. */
  under: Id;
  ops: readonly Op[];
}

/** The keys a replica holds: the epochs it can open, by scope (§2). The charter never depends on them. */
export type Keyring = ReadonlySet<string>;
export const keyOf = (scope: ScopeId, epoch: Id): string => `${scope}\u0000${epoch}`;
