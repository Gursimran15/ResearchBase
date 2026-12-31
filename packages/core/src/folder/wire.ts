import type { Pack, Request, Statement } from '@researchbase/domain/folder/types';
import { RECOVERY } from '@researchbase/domain/folder/types';
import { B64URL_32, deviceIdOf, idOf, isPublicKeys, signatureHolds, type PublicKeys } from './identity';

/**
 * The forms written to a folder group's files (ADR 0062 §1.2, §1.3, §3.3, §7.3), and what the model is given for each.
 * What the core owes the model (`packages/domain/src/folder/types.ts`):
 *
 * - **Contract 1:** a statement's own signature, by the key its `signer` names, and the signature of every request an
 *   admitting statement carries, by the key that request names, whoever signed the statement. A statement that fails
 *   either reaches the model as malformed (`MALFORMED`), never dropped and never as valid.
 * - **Contract 2:** a request's identity is (key, group, invitation, invite). Its `name` is shown, not part of it: the
 *   model's request is `{device, invitation, invite}`, and a request for another group makes its statement malformed.
 * - **Contract 4:** anything read reaches the model as JSON; nothing here throws on what a folder holds.
 *
 * Names (a person's, a computer's, the group's) travel inside the signed forms for display only; the model never sees
 * them, so they decide nothing.
 */

/** A new device's request (§7.3), signed by its new key with the `request` form. */
export interface SignedRequest {
  group: string;
  invitation?: string;
  invite?: string;
  /** The person's name for `found` and `add-person`; the computer's name for a device. Shown only. */
  name: string;
  keys: PublicKeys;
  sig: string;
}

/** The recovery key's public half alone: it has no box key (§1.1). */
export interface RecoveryKeys {
  sign: string;
}

/** A statement as written: the model's fields, the signer's public keys and its signature; requests signed. */
export interface WireStatement {
  v: 1;
  group: string;
  signer: string;
  keys: PublicKeys | RecoveryKeys;
  prev: string | null;
  under: string | null;
  after?: readonly string[];
  claimed?: number;
  body: Record<string, unknown> & { kind: string };
  sig: string;
}

/** A pack as written, inside its seal (§1.3). */
export interface WirePack {
  v: 1;
  device: string;
  keys: PublicKeys;
  scope: string;
  epoch: string;
  prev: string | null;
  seq: number;
  under: string;
  heads?: readonly string[];
  ops: readonly unknown[];
  claimed?: number;
  sig: string;
}

/** The body the model is given for a statement that fails a signature or a request check: no kind has this shape. */
export const MALFORMED = { kind: 'malformed' } as const;

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const optStr = (x: unknown) => x === undefined || typeof x === 'string';

/** The model's request for a signed one, or null when its signature, keys or group fail (contracts 1 and 2). */
export function requestOf(r: unknown, group: string): { request: Request; name: string } | null {
  if (!isObject(r) || !isPublicKeys(r.keys) || r.group !== group || !optStr(r.invitation) || !optStr(r.invite) || typeof r.name !== 'string') return null;
  if (!signatureHolds('request', r)) return null;
  const request: Request = { device: deviceIdOf(r.keys), ...(r.invitation !== undefined ? { invitation: r.invitation as string } : {}), ...(r.invite !== undefined ? { invite: r.invite as string } : {}) };
  return { request, name: r.name };
}

/** The field of each admitting kind that carries a request. */
const REQUEST_FIELD: Record<string, string> = { found: 'founder', 'add-owner-device': 'device', 'add-person': 'device', 'add-device': 'device' };

/** What a statement file gives: its id, the statement the model is given, why it is malformed if it is, and its names. */
export interface ReadStatement {
  id: string;
  statement: Statement;
  /** Why the model is given `MALFORMED`, for diagnostics; null when the signatures hold. */
  problem: string | null;
  /** The name a carried request gives, by the device it admits. */
  names: Record<string, string>;
  /** For `found`: the group's name. */
  groupName?: string;
}

/**
 * Reads a statement object opened from the folder. `recovery` is the recovery public key that the founding statement
 * names, once known: a statement signed `recovery` holds only with that key. Returns null for what is not a statement at
 * all (no id can be given to it): the caller keeps it as a stray.
 */
export function readStatement(o: unknown, recovery: string | null): ReadStatement | null {
  if (!isObject(o) || o.v !== 1 || typeof o.group !== 'string' || typeof o.signer !== 'string' || !isObject(o.body) || typeof o.body.kind !== 'string') return null;
  if (!isObject(o.keys) || typeof o.sig !== 'string') return null;
  const id = idOf('statement', o);
  const base = { id, group: o.group, signer: o.signer, prev: (o.prev ?? null) as string | null, under: (o.under ?? null) as string | null };
  const malformed = (problem: string): ReadStatement => ({ id, statement: { ...base, body: MALFORMED } as unknown as Statement, problem, names: {} });
  if (!signatureHolds('statement', o)) return malformed('its signature does not hold');
  if (o.signer === RECOVERY) {
    const own = (o.body.kind === 'found' ? o.body.recovery : recovery) as unknown;
    if (typeof own !== 'string' || !B64URL_32.test(own) || o.keys.sign !== own) return malformed('not signed by the recovery key the founding statement names');
  } else if (!isPublicKeys(o.keys) || deviceIdOf(o.keys) !== o.signer) {
    return malformed('its keys are not its signer\u2019s');
  }
  const body: Record<string, unknown> = { ...o.body };
  const names: Record<string, string> = {};
  const field = REQUEST_FIELD[o.body.kind];
  if (field !== undefined) {
    const r = requestOf(o.body[field], o.group);
    if (!r) return malformed('the request it carries does not hold');
    body[field] = r.request;
    names[r.request.device] = r.name;
  }
  let groupName: string | undefined;
  if (o.body.kind === 'found') {
    groupName = typeof o.body.name === 'string' ? o.body.name : undefined;
    delete body.name;
  }
  const statement = { ...base, body, ...(Array.isArray(o.after) ? { after: o.after } : {}), ...(typeof o.claimed === 'number' ? { claimed: o.claimed } : {}) } as unknown as Statement;
  return { id, statement, problem: null, names, ...(groupName !== undefined ? { groupName } : {}) };
}

/** What a pack file gives: the pack the model is given, or why it is malformed. */
export interface ReadPack {
  id: string;
  pack: Pack | { id: string; malformed: string };
  problem: string | null;
}

/** Reads a pack object opened from the folder under the epoch its header names; null when no id can be given to it. */
export function readPack(o: unknown, header: { scope: string; epoch: string }): ReadPack | null {
  if (!isObject(o) || o.v !== 1 || typeof o.sig !== 'string') return null;
  const id = idOf('pack', o);
  const bad = (problem: string): ReadPack => ({ id, pack: { id, malformed: problem }, problem });
  if (!signatureHolds('pack', o)) return bad('its signature does not hold');
  if (!isPublicKeys(o.keys) || deviceIdOf(o.keys) !== o.device) return bad('its keys are not its device\u2019s');
  if (o.scope !== header.scope || o.epoch !== header.epoch) return bad('its plain header names another scope or epoch');
  if (typeof o.under !== 'string' || !Array.isArray(o.ops) || !(o.prev === null || typeof o.prev === 'string') || typeof o.seq !== 'number') return bad('not a pack');
  const pack: Pack = { id, device: o.device as string, scope: o.scope as string, epoch: o.epoch as string, prev: o.prev as string | null, under: o.under, ops: o.ops as Pack['ops'] };
  return { id, pack, problem: null };
}
