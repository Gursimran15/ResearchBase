import { createHash, createPrivateKey, createPublicKey, hkdfSync, randomBytes, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';
import { canonical } from '@researchbase/domain/sync/merge';
import { base32 } from './seal';

/**
 * Who signed what in a folder group (ADR 0062 §1.1, §1.2, §8): the labelled forms a device signs, the ids of
 * statements, packs and requests, device ids, and the recovery key. A device's private keys live in the main process
 * (`apps/desktop/electron/folderKeys.ts`), which signs only these forms; everything here that needs no private key is
 * shared by the core and main, so both read a form the same way.
 *
 * A signed object is a JSON object with `keys` (the signer's public keys) and `sig`. What is signed, and what its id is
 * the SHA-256 of, is the same text: the label, a line feed, and the canonical spelling of the object without `sig`
 * (§1.2: Ed25519 is deterministic, so one object has one signature and one id).
 */

export const LABEL = { statement: 'rb-folder-statement/1', pack: 'rb-folder-pack/1', request: 'rb-folder-request/1' } as const;
export type Form = keyof typeof LABEL;

/** A device's public keys, raw 32 bytes each in base64url: Ed25519 to sign, X25519 to receive wrapped keys. */
export interface PublicKeys {
  sign: string;
  box: string;
}

export const B64URL_32 = /^[A-Za-z0-9_-]{43}$/;
const B64URL_64 = /^[A-Za-z0-9_-]{86}$/;
const raw = (b64: string) => Buffer.from(b64, 'base64url');
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

export const isPublicKeys = (x: unknown): x is PublicKeys => isObject(x) && typeof x.sign === 'string' && B64URL_32.test(x.sign) && typeof x.box === 'string' && B64URL_32.test(x.box);

/** Device id = SHA-256("rb-folder-device/1" ‖ sign public key ‖ box public key), in hex (§1.1). */
export function deviceIdOf(keys: PublicKeys): string {
  return createHash('sha256').update('rb-folder-device/1').update(raw(keys.sign)).update(raw(keys.box)).digest('hex');
}

/** The object without its signature. */
export function unsigned(o: Record<string, unknown>): Record<string, unknown> {
  const { sig: _sig, ...rest } = o;
  return rest;
}

/** The bytes signed and hashed for an object of a form: label, line feed, canonical spelling without `sig`. */
export function signedText(form: Form, o: Record<string, unknown>): Buffer {
  return Buffer.from(`${LABEL[form]}\n${canonical(unsigned(o))}`, 'utf8');
}

/** An object's id: the SHA-256 of its signed text, in hex. Never `group`, `recovery` or empty. */
export const idOf = (form: Form, o: Record<string, unknown>): string => createHash('sha256').update(signedText(form, o)).digest('hex');

/** The label a signed text begins with, and the object it spells, or null when it is not exactly a labelled form. */
export function formOf(text: Buffer): { form: Form; object: Record<string, unknown> } | null {
  const s = text.toString('utf8');
  const nl = s.indexOf('\n');
  if (nl < 0) return null;
  const form = (Object.keys(LABEL) as Form[]).find((f) => LABEL[f] === s.slice(0, nl));
  if (!form) return null;
  let object: unknown;
  try {
    object = JSON.parse(s.slice(nl + 1));
  } catch {
    return null;
  }
  if (!isObject(object) || 'sig' in object || canonical(object) !== s.slice(nl + 1)) return null;
  return { form, object };
}

const signPublic = (b64: string): KeyObject => createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64 }, format: 'jwk' });

/** Whether `o.sig` is the signature of `o`'s signed text by `o.keys.sign`. Never throws. */
export function signatureHolds(form: Form, o: unknown): boolean {
  if (!isObject(o) || typeof o.sig !== 'string' || !B64URL_64.test(o.sig) || !isObject(o.keys) || typeof o.keys.sign !== 'string' || !B64URL_32.test(o.keys.sign)) return false;
  try {
    return edVerify(null, signedText(form, o), signPublic(o.keys.sign), raw(o.sig));
  } catch {
    return false;
  }
}

/** Signs a form with a private key held here (the recovery key while its code is typed; tests' devices). */
export function signWith(key: KeyObject, form: Form, o: Record<string, unknown>): string {
  return edSign(null, signedText(form, o), key).toString('base64url');
}

/** The raw public key of an Ed25519 or X25519 key object, base64url. */
export const publicOf = (key: KeyObject): string => ((key.type === 'public' ? key : createPublicKey(key)).export({ format: 'jwk' }) as { x: string }).x;

// The recovery key (§1.1): 26 base32 characters, 130 bits from the system's random source; never stored.

const ED25519_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');

/** A new recovery code, grouped in fives for writing down; spaces and case are ignored when it is typed. */
export function newRecoveryCode(): string {
  const code = base32(randomBytes(17)).slice(0, 26);
  return code.match(/.{1,5}/g)!.join('-');
}

/** The code as typed, normalized, or null when it is not 26 base32 characters. */
export function normalizeRecoveryCode(typed: string): string | null {
  const s = typed.toLowerCase().replace(/[\s-]/g, '');
  return /^[a-z2-7]{26}$/.test(s) ? s : null;
}

const X25519_PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');

/** The recovery box key from its code (ADR 0062 §8.6): seed = HKDF-SHA256(code, "rb-folder-recovery-box/1"); the recovery wrap is sealed to it. */
export function recoveryBox(typed: string): KeyObject | null {
  const code = normalizeRecoveryCode(typed);
  if (!code) return null;
  const seed = Buffer.from(hkdfSync('sha256', Buffer.from(code, 'utf8'), Buffer.alloc(0), Buffer.from('rb-folder-recovery-box/1'), 32));
  return createPrivateKey({ key: Buffer.concat([X25519_PKCS8, seed]), format: 'der', type: 'pkcs8' });
}

/** The recovery key from its code: seed = HKDF-SHA256(code, "rb-folder-recovery/1"). */
export function recoveryKey(typed: string): KeyObject | null {
  const code = normalizeRecoveryCode(typed);
  if (!code) return null;
  const seed = Buffer.from(hkdfSync('sha256', Buffer.from(code, 'utf8'), Buffer.alloc(0), Buffer.from('rb-folder-recovery/1'), 32));
  return createPrivateKey({ key: Buffer.concat([ED25519_PKCS8, seed]), format: 'der', type: 'pkcs8' });
}
