import { createCipheriv, createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from 'node:crypto';
import { canonical } from '@researchbase/domain/sync/merge';
import { B64URL_32, publicOf } from './identity';

/**
 * Wrap files (ADR 0062 §5.3, kept from ADR 0058): a scope's epoch keys and the charter key, sealed for one device. An
 * ephemeral X25519 key agrees a secret with the device's box key; HKDF-SHA256 over that secret, both public keys and
 * `rb-folder-wrap/1` gives an AES-256-GCM key; the group, the device and the scope are bound as additional data.
 *
 * Layout: `RBW1` ‖ header length (2 bytes, big-endian) ‖ header (canonical JSON `{device, group, scope}`, plain) ‖
 * ephemeral public key (32) ‖ nonce (12) ‖ ciphertext ‖ tag (16). The plain header lets a replica find its own wraps
 * without trying each; it shows a device id and a scope id to anyone who can read the folder, which the charter's
 * statements do not (they are sealed): a cost stated with §10's.
 *
 * Wraps are not deterministic (a fresh ephemeral key and nonce each time); several for one device are allowed, each
 * named by its bytes, and junk is ignored.
 */

const MAGIC = Buffer.from('RBW1', 'ascii');
const LABEL = Buffer.from('rb-folder-wrap/1');

export interface WrapHeader {
  group: string;
  device: string;
  scope: string;
}

/** What a wrap gives: the charter key and the scope's epoch keys the wrapper holds, by epoch id (raw 32 bytes, base64url). */
export interface WrapPayload {
  charter: string;
  epochs: Record<string, string>;
  /** The recovery wrap only (§8.6, R6-3-02): the founding statement's id, so the marker is never trusted for it. */
  found?: string;
}

const x25519Public = (b64: string): KeyObject => createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: b64 }, format: 'jwk' });

function wrapKey(secret: Buffer, ephemeral: string, recipient: string): Buffer {
  const salt = Buffer.concat([Buffer.from(ephemeral, 'base64url'), Buffer.from(recipient, 'base64url')]);
  return Buffer.from(hkdfSync('sha256', secret, salt, LABEL, 32));
}

const isPayload = (x: unknown): x is WrapPayload => {
  if (typeof x !== 'object' || x === null) return false;
  const p = x as Record<string, unknown>;
  return typeof p.charter === 'string' && B64URL_32.test(p.charter) && (p.found === undefined || (typeof p.found === 'string' && p.found.length > 0 && p.found.length <= 200)) && typeof p.epochs === 'object' && p.epochs !== null && !Array.isArray(p.epochs) && Object.values(p.epochs).every((k) => typeof k === 'string' && B64URL_32.test(k));
};

/** Seals a payload for the device whose box key is `recipientBox`. */
export function sealWrap(recipientBox: string, header: WrapHeader, payload: WrapPayload): Uint8Array {
  if (!B64URL_32.test(recipientBox)) throw new Error('not a box key');
  const eph = generateKeyPairSync('x25519');
  const ephPublic = publicOf(eph.publicKey);
  const key = wrapKey(diffieHellman({ privateKey: eph.privateKey, publicKey: x25519Public(recipientBox) }), ephPublic, recipientBox);
  const h = Buffer.from(canonical({ device: header.device, group: header.group, scope: header.scope }), 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(h.length);
  const aad = Buffer.concat([MAGIC, len, h]);
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(aad);
  const body = Buffer.concat([c.update(Buffer.from(canonical(payload), 'utf8')), c.final()]);
  return Buffer.concat([aad, Buffer.from(ephPublic, 'base64url'), nonce, body, c.getAuthTag()]);
}

/** The plain header of a wrap, readable without a key, or null if it is not a wrap. */
export function wrapHeaderOf(bytes: Uint8Array): WrapHeader | null {
  const b = Buffer.from(bytes);
  if (b.length < 6 || !b.subarray(0, 4).equals(MAGIC)) return null;
  const n = b.readUInt16BE(4);
  if (b.length < 6 + n + 32 + 12 + 16) return null;
  try {
    const h = JSON.parse(b.subarray(6, 6 + n).toString('utf8')) as Record<string, unknown>;
    if (typeof h !== 'object' || h === null || typeof h.group !== 'string' || typeof h.device !== 'string' || typeof h.scope !== 'string') return null;
    if (canonical({ device: h.device, group: h.group, scope: h.scope }) !== b.subarray(6, 6 + n).toString('utf8')) return null;
    return { group: h.group, device: h.device, scope: h.scope };
  } catch {
    return null;
  }
}

/** Opens a wrap with the device's private box key (main only, §8), or null: not for this key, changed, or not a payload. */
export function openWrap(boxPrivate: KeyObject, bytes: Uint8Array): { header: WrapHeader; payload: WrapPayload } | null {
  const header = wrapHeaderOf(bytes);
  if (!header) return null;
  const b = Buffer.from(bytes);
  const n = b.readUInt16BE(4);
  const aad = b.subarray(0, 6 + n);
  const ephPublic = b.subarray(6 + n, 6 + n + 32).toString('base64url');
  const nonce = b.subarray(6 + n + 32, 6 + n + 44);
  const tag = b.subarray(b.length - 16);
  const ct = b.subarray(6 + n + 44, b.length - 16);
  try {
    const key = wrapKey(diffieHellman({ privateKey: boxPrivate, publicKey: x25519Public(ephPublic) }), ephPublic, publicOf(boxPrivate));
    const d = createDecipheriv('aes-256-gcm', key, nonce);
    d.setAAD(aad);
    d.setAuthTag(tag);
    const text = Buffer.concat([d.update(ct), d.final()]).toString('utf8');
    const payload = JSON.parse(text) as unknown;
    if (!isPayload(payload) || canonical(payload) !== text) return null;
    return { header, payload };
  } catch {
    return null;
  }
}
