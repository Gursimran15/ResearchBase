import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * The handshake between the extension's script and the core's listener (ADR 0051 §2). Each side sends a nonce and proves
 * that it holds the token of this run by an HMAC over both nonces and the pipe's name; the token itself never crosses
 * the pipe. The script proves first and sends no call before the server's proof holds, so a program that took the
 * pipe's name learns nothing it can use and can feed nothing.
 */
export const PROTOCOL = 1;
export const nonce = (): string => randomBytes(16).toString('hex');
export const newToken = (): string => randomBytes(32).toString('hex');

/**
 * `self`: ResearchBase's own *Test connection*, proven with a key of this run that is kept in memory and never written to
 * the connection file (review R5-3-03): its calls are not an application's, so they are neither recorded nor counted.
 */
export function proof(token: string, side: 'client' | 'server' | 'self', serverNonce: string, clientNonce: string, pipe: string): string {
  return createHmac('sha256', Buffer.from(token, 'hex')).update(`${side}\n${serverNonce}\n${clientNonce}\n${pipe}`).digest('hex');
}

/** Whether a proof is the one expected, compared in constant time; anything malformed is no. */
export function proves(expected: string, given: unknown): boolean {
  if (typeof given !== 'string' || !/^[0-9a-f]{64}$/.test(given)) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(given, 'hex'));
}

export const isNonce = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
