import { hkdfSync, randomBytes, scrypt } from 'node:crypto';
import { base32 } from './seal';

/**
 * An invitation's code (ADR 0062 §7.2) and a request's check code (§7.3 step 5).
 *
 * The code carries what a joiner needs and the folder must not: the group id, the founding statement's id (the joiner's
 * firm check, D-177), the invitation id, the invite statement's id (M2: a request names the invite it answers) and a
 * 32-byte secret, from which the key that seals its request is derived. It travels outside the folder. Written as
 * `rbg1.` and base64url of a canonical JSON object, so that it can be copied whole, checked and refused whole.
 */

export interface Invitation {
  group: string;
  found: string;
  invitation: string;
  invite: string;
  /** 32 bytes, base64url. */
  secret: string;
}

const PREFIX = 'rbg1.';
const B64_32 = /^[A-Za-z0-9_-]{43}$/;
const ID = /^[0-9a-f]{64}$/;
const SHORT = /^[A-Za-z0-9_-]{1,80}$/;

export const newSecret = (): string => randomBytes(32).toString('base64url');
export const newInvitationId = (): string => randomBytes(16).toString('base64url');

export function encodeInvitation(i: Invitation): string {
  const o = { found: i.found, group: i.group, invitation: i.invitation, invite: i.invite, secret: i.secret };
  if (!isInvitation(o)) throw new Error('not an invitation');
  return PREFIX + Buffer.from(JSON.stringify(o), 'utf8').toString('base64url');
}

function isInvitation(o: unknown): o is Invitation {
  if (typeof o !== 'object' || o === null || Array.isArray(o)) return false;
  const x = o as Record<string, unknown>;
  const keys = Object.keys(x).sort().join(',');
  return keys === 'found,group,invitation,invite,secret' && typeof x.group === 'string' && SHORT.test(x.group) && typeof x.found === 'string' && ID.test(x.found)
    && typeof x.invite === 'string' && ID.test(x.invite) && typeof x.invitation === 'string' && SHORT.test(x.invitation) && typeof x.secret === 'string' && B64_32.test(x.secret);
}

/** The invitation a code gives, or null: whitespace a mail program added is ignored; anything else changed refuses it. */
export function decodeInvitation(typed: string): Invitation | null {
  const s = typed.replace(/\s+/g, '');
  if (!s.startsWith(PREFIX)) return null;
  const body = s.slice(PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) return null;
  let o: unknown;
  try {
    o = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!isInvitation(o)) return null;
  // The canonical form only: a code changed in any way, even to an equal object, is not the code that was given.
  return encodeInvitation(o) === s ? o : null;
}

/** The key that seals requests under an invitation (§7.3 step 4): the folder learns nothing a code-holder did not give. */
export const requestKey = (secret: string): Uint8Array => new Uint8Array(hkdfSync('sha256', Buffer.from(secret, 'base64url'), Buffer.alloc(0), 'rb-folder-request-seal/1', 32));

/** scrypt's cost: about a second on a current computer (§7.3 step 5); tests pass a lower one. */
export const CHECK_COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

/**
 * The check code a joiner reads out and the approver types (§7.3 step 5): 60 bits of scrypt over the request's id, the
 * group id and the invitation id, as 12 base32 characters shown in groups of four. A request replaced in the folder
 * gives another code, so approving it needs the joiner's word.
 */
export function checkCode(requestId: string, group: string, invitation: string, cost = CHECK_COST): Promise<string> {
  return new Promise((resolve, reject) => {
    scrypt(`${requestId}\n${group}\n${invitation}`, 'rb-folder-check/1', 8, cost, (err, key) => {
      if (err) return reject(err);
      const code = base32(key).slice(0, 12);
      resolve(code.match(/.{4}/g)!.join('-'));
    });
  });
}

/** Whether a typed check code is this one: case, spaces and dashes ignored. */
export const sameCheckCode = (typed: string, code: string): boolean => typed.toLowerCase().replace(/[\s-]/g, '') === code.replace(/-/g, '');
