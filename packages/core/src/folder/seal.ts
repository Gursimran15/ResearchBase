import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync } from 'node:crypto';
import { canonical } from '@researchbase/domain/sync/merge';

/**
 * Sealing of the small objects of a folder group: statements, packs, requests (ADR 0062 §1.2, §1.3, §5.1, §9; kept
 * from ADR 0058 §2 and §4). Deterministic: one object under one key is one file, so publishing again or two devices
 * writing the same object make the same bytes and no conflict copy. A file opens only if it is exactly what sealing its
 * plaintext would make: its nonce, its padding and (for `openCanonical`) its canonical spelling; anything else is a
 * stray. Nothing here decides authority.
 *
 * Layout: `RBF1` ‖ kind (1 byte) ‖ header length (2 bytes, big-endian) ‖ header (canonical JSON, plain) ‖ nonce (12)
 * ‖ ciphertext ‖ tag (16). The additional data is everything before the nonce, so the plain header (a pack's scope and
 * epoch, §1.3) is bound to the seal.
 */

export type ObjectKind = 'statement' | 'pack' | 'request' | 'file';
const KIND_BYTE: Record<ObjectKind, number> = { statement: 1, pack: 2, request: 3, file: 4 };
const MAGIC = Buffer.from('RBF1', 'ascii');
const NONCE = 12;
const TAG = 16;

/** Padding blocks (§9): packs to 4 KB; statements and requests to 1 KB; papers' files to 64 KB. */
export const BLOCK: Record<ObjectKind, number> = { statement: 1024, pack: 4096, request: 1024, file: 65_536 };

export interface SealKeys {
  seal: Buffer;
  name: Buffer;
  nonce: Buffer;
}

/** The sealing, naming and nonce keys of a 32-byte scope or charter key (HKDF-SHA256, §5.1). */
export function deriveKeys(key: Uint8Array): SealKeys {
  if (key.length !== 32) throw new Error('a scope key is 32 bytes');
  const k = (label: string) => Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), label, 32));
  return { seal: k('rb-folder-seal/1'), name: k('rb-folder-name/1'), nonce: k('rb-folder-nonce/1') };
}

/** The charter key's commitment (§5.1, R6-3-01): what the founding statement names, so that no wrap can slip in another key. */
export const charterCommitment = (key: Uint8Array): string => createHash('sha256').update('rb-folder-charter/1').update(key).digest('hex');
/** An epoch's commitment to its key (§5.1): what an `epoch` statement names. */
export const commitment = (key: Uint8Array): string => createHash('sha256').update('rb-folder-epoch/1').update(key).digest('hex');

/** ISO/IEC 7816-4 padding to a multiple of `block`: 0x80, then zeros; always at least one byte. */
export function pad(bytes: Uint8Array, block: number): Uint8Array {
  const len = (Math.floor(bytes.length / block) + 1) * block;
  const out = new Uint8Array(len);
  out.set(bytes);
  out[bytes.length] = 0x80;
  return out;
}

/** The one plaintext `pad` would have made this from, or null: a length not a whole number of blocks, a wrong marker, or more padding than one block. */
export function unpad(bytes: Uint8Array, block: number): Uint8Array | null {
  if (bytes.length === 0 || bytes.length % block !== 0) return null;
  let i = bytes.length - 1;
  while (i >= 0 && bytes[i] === 0) i--;
  if (i < 0 || bytes[i] !== 0x80 || bytes.length - i > block) return null;
  return bytes.subarray(0, i);
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/** Lowercase base32 (RFC 4648 alphabet, no padding). */
export function base32(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** A sealed file's name (§9): the SHA-256 of its sealed bytes in base32, 52 characters; anyone can check it without a key. */
export const nameOf = (sealed: Uint8Array): string => base32(createHash('sha256').update(sealed).digest());

/** A PDF's name under a scope's epoch: a keyed hash of its plaintext's SHA-256, never the plaintext digest itself. */
export const fileName = (keys: SealKeys, plaintextSha256: Uint8Array): string => base32(createHmac('sha256', keys.name).update(plaintextSha256).digest());

function preamble(kind: ObjectKind, header: unknown): Buffer {
  const h = Buffer.from(canonical(header), 'utf8');
  if (h.length > 0xffff) throw new Error('header too long');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(h.length);
  return Buffer.concat([MAGIC, Buffer.from([KIND_BYTE[kind]]), len, h]);
}

const nonceOf = (keys: SealKeys, aad: Uint8Array, padded: Uint8Array) => createHmac('sha256', keys.nonce).update(aad).update(padded).digest().subarray(0, NONCE);

/** Seals `plaintext` with a plain `header` (any JSON value, written canonically and bound as additional data). */
export function seal(keys: SealKeys, kind: ObjectKind, header: unknown, plaintext: Uint8Array): Uint8Array {
  const aad = preamble(kind, header);
  const padded = pad(plaintext, BLOCK[kind]);
  const nonce = nonceOf(keys, aad, padded);
  const c = createCipheriv('aes-256-gcm', keys.seal, nonce);
  c.setAAD(aad);
  const body = Buffer.concat([c.update(padded), c.final()]);
  return new Uint8Array(Buffer.concat([aad, nonce, body, c.getAuthTag()]));
}

/** The plain header of a sealed file, readable without a key (a pack's scope and epoch, §1.3), or null if malformed. */
export function headerOf(sealed: Uint8Array): { kind: ObjectKind; header: unknown; aadLength: number } | null {
  const b = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.length);
  if (b.length < MAGIC.length + 3 || !b.subarray(0, 4).equals(MAGIC)) return null;
  const kind = (Object.keys(KIND_BYTE) as ObjectKind[]).find((k) => KIND_BYTE[k] === b[4]);
  if (!kind) return null;
  const len = b.readUInt16BE(5);
  const aadLength = 7 + len;
  if (b.length < aadLength + NONCE + TAG) return null;
  const text = b.subarray(7, aadLength).toString('utf8');
  let header: unknown;
  try {
    header = JSON.parse(text);
  } catch {
    return null;
  }
  if (canonical(header) !== text) return null;
  return { kind, header, aadLength };
}

/**
 * Whether a sealed file has the shape `seal` gives, readable without a key: a header, a nonce, a body of whole blocks of
 * its kind, a tag. A file cut short by a provider's partial delivery almost never has it; `open` decides the rest.
 */
export function wellFormed(sealed: Uint8Array): boolean {
  const h = headerOf(sealed);
  if (!h) return false;
  const body = sealed.length - h.aadLength - NONCE - TAG;
  return body > 0 && body % BLOCK[h.kind] === 0;
}

/** Opens a sealed file, or returns null (a stray): a wrong key, a changed byte, a nonce not derived, padding not the one `pad` makes. */
export function open(keys: SealKeys, sealed: Uint8Array): { kind: ObjectKind; header: unknown; plaintext: Uint8Array } | null {
  const h = headerOf(sealed);
  if (!h) return null;
  const b = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.length);
  const aad = b.subarray(0, h.aadLength);
  const nonce = b.subarray(h.aadLength, h.aadLength + NONCE);
  const body = b.subarray(h.aadLength + NONCE, b.length - TAG);
  let padded: Buffer;
  try {
    const d = createDecipheriv('aes-256-gcm', keys.seal, nonce);
    d.setAAD(aad);
    d.setAuthTag(b.subarray(b.length - TAG));
    padded = Buffer.concat([d.update(body), d.final()]);
  } catch {
    return null;
  }
  if (!nonceOf(keys, aad, padded).equals(nonce)) return null;
  const plaintext = unpad(padded, BLOCK[h.kind]);
  if (!plaintext) return null;
  return { kind: h.kind, header: h.header, plaintext: new Uint8Array(plaintext) };
}

/** Seals a JSON object written canonically (§1.2). */
export const sealObject = (keys: SealKeys, kind: ObjectKind, header: unknown, object: unknown): Uint8Array =>
  seal(keys, kind, header, Buffer.from(canonical(object), 'utf8'));

/** Opens a sealed object, or null if it is not exactly the canonical spelling of a JSON value (§1.2: any other is a stray). */
export function openObject(keys: SealKeys, sealed: Uint8Array): { kind: ObjectKind; header: unknown; object: unknown } | null {
  const o = open(keys, sealed);
  if (!o) return null;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(o.plaintext);
  } catch {
    return null;
  }
  let object: unknown;
  try {
    object = JSON.parse(text);
  } catch {
    return null;
  }
  if (canonical(object) !== text) return null;
  return { kind: o.kind, header: o.header, object };
}
