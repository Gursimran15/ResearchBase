/**
 * Accounts made from a computer's own key (ADR 0052): what the desktop and the server must compute alike. Pure; the
 * digest (SHA-256) is passed in, so that the server's WebCrypto and the desktop's Node give the same results, which the
 * test vectors of `keyAccounts.test.ts` hold both to.
 */

/** The issuer of every key account; its subject is the key's fingerprint. */
export const KEY_ISSUER = 'researchbase:key';
/** What a key signs to sign in: this label, then the nonce bound to the server's address (`boundNonce`). */
export const KEY_SIGN_IN_LABEL = 'researchbase-key-sign-in/1';
/** What a server signs to prove its pinned key for the address the desktop connects to (ADR52R-04). */
export const SERVER_PROOF_LABEL = 'researchbase-server-proof/1';
/** The label of the check code (ADR52R-01). */
export const CHECK_LABEL = 'researchbase-check/1';

export type Digest = (data: Uint8Array) => Promise<Uint8Array>;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** UTF-8 bytes of a text, without the platform's encoder (this package is pure). */
export function utf8(text: string): Uint8Array {
  const out: number[] = [];
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

export function toB64url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    s += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) s += ALPHABET[(n >> 6) & 63]!;
    if (i + 2 < bytes.length) s += ALPHABET[n & 63]!;
  }
  return s;
}

/** 32 bytes as base64url: a public key, a random value, a commitment, a code. */
export const B64URL_32 = /^[A-Za-z0-9_-]{43}$/;
/** 64 bytes as base64url: a signature. */
export const B64URL_64 = /^[A-Za-z0-9_-]{86}$/;
/** A SHA-256 in hexadecimal, as the settings of the creator's code and of recovery carry it. */
export const HEX_SHA256 = /^[0-9a-f]{64}$/;

export const keySignInText = (bound: string): string => `${KEY_SIGN_IN_LABEL}\n${bound}`;
export const serverProofText = (origin: string, value: string): string => `${SERVER_PROOF_LABEL}\n${origin}\n${value}`;

/** A key's fingerprint: the base64url SHA-256 of its 32 raw bytes, given as base64url. */
export async function fingerprint(digest: Digest, publicKey: string): Promise<string> {
  return toB64url(await digest(fromB64url(publicKey)));
}

/** What the desktop commits to before the server names the membership: the base64url SHA-256 of its value's text. */
export async function commitmentOf(digest: Digest, value: string): Promise<string> {
  return toB64url(await digest(utf8(value)));
}

/** The SHA-256 of a code, in hexadecimal, as the server's settings hold it. */
export async function codeHash(digest: Digest, code: string): Promise<string> {
  return Array.from(await digest(utf8(code)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function fromB64url(text: string): Uint8Array {
  const out: number[] = [];
  let n = 0;
  let bits = 0;
  for (const ch of text) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new Error('not base64url');
    n = (n << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; out.push((n >> bits) & 255); }
  }
  return Uint8Array.from(out);
}

export interface CheckInput {
  origin: string;
  workspaceId: string;
  memberId: string;
  publicKey: string;
  /** The desktop's value, sent only after the server named the membership. */
  value: string;
}

/**
 * The check code a pending member reads out and an approver types (ADR 0052 §2): four groups of four digits, 53 bits,
 * from a labelled hash over the address, the group, the member, the key and the desktop's committed value. Neither
 * side can steer it: the server named the member before it saw the value, and the desktop committed to the value before
 * it saw the member. Digits, not words: no word list to license, and read aloud alike in every language.
 */
export async function checkCode(digest: Digest, c: CheckInput): Promise<string> {
  const h = await digest(utf8([CHECK_LABEL, c.origin, c.workspaceId, c.memberId, c.publicKey, c.value].join('\n')));
  let n = 0n;
  for (let i = 0; i < 8; i++) n = (n << 8n) | BigInt(h[i]!);
  const digits = (n % 10_000_000_000_000_000n).toString().padStart(16, '0');
  return digits.match(/\d{4}/g)!.join('-');
}

/** The digits of a code as typed, with spaces, dashes or none: equal when the sixteen digits are. */
export function sameCheckCode(typed: string, code: string): boolean {
  const digits = typed.replace(/[\s-]/g, '');
  return /^\d{16}$/.test(digits) && digits === code.replace(/-/g, '');
}

/**
 * Control characters, the direction marks and overrides that can make a name read as another, and the separators of
 * lines. The joiners some scripts need in names (U+200C, U+200D) are allowed (ADR52S-06).
 */
const CONTROL = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\u2028\u2029\uFEFF]/u;

/** The text without control or direction characters, for a name shown to other people (review W5S1-09). */
export function plainText(text: string): string {
  return text.replace(new RegExp(CONTROL.source, 'gu'), '');
}

/** Why a member's name cannot be used, or null: 1 to 60 characters, no control or direction characters. */
export function memberNameProblem(name: string): string | null {
  const n = name.trim();
  if (!n) return 'Write the name the group will see.';
  if ([...n].length > 60) return 'The name is longer than 60 characters. Use a shorter one.';
  if (CONTROL.test(n)) return 'The name holds a character that cannot be shown. Type it again without it.';
  return null;
}
