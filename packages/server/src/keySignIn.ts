import { canInvite, redeemDecision } from '@researchbase/domain/policy/membership';
import type { Role } from '@researchbase/domain/types';
import {
  B64URL_32, B64URL_64, codeHash, fingerprint, fromB64url, KEY_ISSUER, keySignInText, memberNameProblem, plainText, toB64url, type Digest,
} from '@researchbase/domain/keyAccounts';
import { first, type RecordDb, type Statement } from './db';
import { verify as verifySignature } from './keys';
import type { RateLimiter } from './rateLimit';
import { AuthError, boundNonce, DEVICE_NAME_MAX, newId, tokenHash, type SessionTokens, type SignedIn } from './sessions';

/** SHA-256 as the domain's helpers take it. */
export const sha256: Digest = async (d) => new Uint8Array(await crypto.subtle.digest('SHA-256', d));

/** The codes this server was given (ADR 0052 §3), as hashes. */
export interface KeyCodes {
  creatorCodeHash?: string;
  ownerRecovery?: { hash: string; workspaceId: string };
}

/** Why a computer without an account may make one (ADR 0052 §1): exactly one of these. */
export type KeyReason = { invitation: string; commitment: string } | { creatorCode: string } | { recoveryCode: string; commitment: string };

export interface KeySignInRequest {
  publicKey: string;
  signature: string;
  challenge: string;
  deviceName: string;
  reason?: KeyReason;
  /** The name the group will see, for a first sign-in. */
  name?: string;
  /** The session this computer opened last on this server, kept beside its key (ADR52R-05). */
  lastSession?: string;
}

/** What a key sign-in did besides opening a session. */
export interface KeySignedIn extends SignedIn {
  /** The membership an invitation made, now or by the same request earlier. */
  joined?: { workspaceId: string; memberId: string; status: 'active' | 'pending' };
  /** Owner of this group through the recovery code. */
  owner?: { workspaceId: string; memberId: string };
  /** This account may create groups: it holds the creator's code configured now. */
  creator?: boolean;
  /**
   * A session of this key opened after the one this computer named was used: another computer signed in with this key
   * (ADR52S-01, review W5S1-03), whether it is still signed in or not. Shown on this computer, with when and the
   * device name the latest sign-in gave.
   */
  usedElsewhere?: { at: string; deviceName: string | null };
}

/** How often a sign-in that lost a race with another sign-in of the same key decides again (review W5S1-03). */
const TRIES = 3;

export const KEY_USED_ELSEWHERE_MESSAGE = 'This group was opened with your key on another computer. If that was not you, tell an owner.';

export interface KeySignInContext {
  db: RecordDb;
  now: () => string;
  origin: string;
  loopbackAliases: string[];
  publicKey: string;
  codes: KeyCodes;
  identityLimiter?: RateLimiter;
  challengeExpiry: (challenge: string) => Promise<number | null>;
  issue: (sessionId: string) => Promise<{ tokens: SessionTokens; statements: Statement[] }>;
  audit: (action: string, actor: string | null, target: string | null, outcome: string) => Promise<void>;
}

/** Two strings compared without stopping at the first difference. */
export function sameText(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/**
 * Signs in with a computer's own key (ADR 0052 §1). The signature is over the nonce bound to this server's address,
 * with a label of its own. An account is made only in the batch that spends its reason: an invitation, the creator's
 * code or a recovery code. Each key account has one device, and one open session: a sign-in elsewhere ends the earlier
 * one as `key-used-elsewhere`, which that computer is told.
 */
export async function keySignIn(x: KeySignInContext, r: KeySignInRequest): Promise<KeySignedIn> {
  const refused = () => new AuthError(401, 'sign-in-failed', 'Sign-in could not be verified. Sign in again.');
  // Shown to other people (the approver, and `usedElsewhere`): no control or direction characters (review W5S1-09).
  const deviceName = plainText(r.deviceName).trim().slice(0, DEVICE_NAME_MAX);
  if (!deviceName) throw new AuthError(400, 'invalid', 'Name this device.');
  if (!B64URL_32.test(r.publicKey) || !B64URL_64.test(r.signature)) throw new AuthError(400, 'invalid', 'Send a key of 32 bytes and a signature of 64, in base64url.');
  // One text for each key: base64url has four for the same 32 bytes (review W5S1-09).
  const publicKey = toB64url(fromB64url(r.publicKey));
  if (r.lastSession !== undefined && !/^[A-Za-z0-9_-]{22}$/.test(r.lastSession)) throw new AuthError(400, 'invalid', 'Send the identifier of the last session this server gave, or none.');
  const expiresAt = await x.challengeExpiry(r.challenge);
  if (expiresAt === null) {
    await x.audit('sign-in-key', null, null, 'refused:challenge');
    throw refused();
  }
  if (!(await verifySignature(publicKey, keySignInText(await boundNonce(r.challenge, x.origin)), r.signature))) {
    await x.audit('sign-in-key', null, null, 'refused:signature');
    for (const alias of x.loopbackAliases) {
      if (await verifySignature(publicKey, keySignInText(await boundNonce(r.challenge, alias)), r.signature)) throw new AuthError(401, 'wrong-address', `Connect to this server at ${x.origin}.`);
    }
    throw refused();
  }
  const used = await x.db.run('INSERT OR IGNORE INTO sign_in_challenge (nonce, expires_at) VALUES (?, ?)', [await tokenHash(r.challenge), expiresAt]);
  if (used.changes !== 1) {
    await x.audit('sign-in-key', null, null, 'refused:challenge-used');
    throw refused();
  }
  const subject = await fingerprint(sha256, publicKey);
  if (x.identityLimiter && !(await x.identityLimiter.take(`${KEY_ISSUER}\n${subject}`, Date.parse(x.now())))) {
    await x.audit('sign-in-key', null, null, 'refused:identity-rate');
    throw new AuthError(429, 'busy', 'Too many sign-ins for this key. Try again later.');
  }
  const k = { ...r, publicKey };
  const known = await accountOf(x, subject);
  return known ? again(x, k, known, deviceName) : firstSignIn(x, k, subject, deviceName);
}

/** The key account whose subject is this fingerprint: found by its account, so a restore that lost its key row still finds it (review W5S1-02). */
async function accountOf(x: KeySignInContext, subject: string): Promise<{ id: string; hasKey: boolean } | null> {
  const row = await first<{ id: string; public_key: string | null }>(
    x.db, 'SELECT a.id, k.public_key FROM account a LEFT JOIN account_key k ON k.account_id = a.id WHERE a.issuer = ? AND a.subject = ?', [KEY_ISSUER, subject],
  );
  return row ? { id: row.id, hasKey: row.public_key !== null } : null;
}

/**
 * A key that has an account: its one device, a new session, the earlier ones ended; a reason only if it is a code.
 * Everything is written only while the key's latest session is still the one read, so two sign-ins at once leave one
 * open session; the one that lost decides again (review W5S1-03).
 */
async function again(x: KeySignInContext, r: KeySignInRequest, account: { id: string; hasKey: boolean }, deviceName: string, tries = 1): Promise<KeySignedIn> {
  const accountId = account.id;
  const at = x.now();
  const extra: Partial<KeySignedIn> = {};
  const statements: Statement[] = [];
  // The signature proved the key, and its fingerprint is the account's subject: a key row a restore lost is written again.
  if (!account.hasKey) statements.push({ sql: 'INSERT OR IGNORE INTO account_key (account_id, public_key, last_session, last_device) VALUES (?, ?, NULL, NULL)', params: [accountId, r.publicKey] });
  const key = (await first<{ last_session: string | null; last_device: string | null }>(x.db, 'SELECT last_session, last_device FROM account_key WHERE account_id = ?', [accountId])) ?? { last_session: null, last_device: null };
  const still = { sql: 'EXISTS (SELECT 1 FROM account_key WHERE account_id = ? AND last_session IS ?)', params: [accountId, key.last_session] as (string | null)[] };
  let codeGuard: { sql: string; params: (string | number)[] } | null = null;
  if (r.reason && 'invitation' in r.reason) {
    // The same request again (ADR52R-07): the invitation this account spent is answered as done.
    const row = await first<{ workspace_id: string; id: string; status: 'active' | 'pending' }>(
      x.db,
      `SELECT m.workspace_id, m.id, m.status FROM invitation i JOIN workspace_member m ON m.invitation_id = i.id AND m.account_id = i.consumed_by
        WHERE i.verifier = ? AND i.consumed_by = ? AND m.status != 'removed'`,
      [await tokenHash(r.reason.invitation), accountId],
    );
    if (!row) {
      await x.audit('sign-in-key', accountId, null, 'refused:reason-not-spent');
      throw new AuthError(409, 'account-exists', 'This computer already has an account on this server. Sign in without the invitation, then join with it.');
    }
    extra.joined = { workspaceId: row.workspace_id, memberId: row.id, status: row.status };
  } else if (r.reason) {
    const spent = await spendCode(x, r.reason, accountId, statements, null, null, still);
    Object.assign(extra, spent.extra);
    codeGuard = spent.guard;
  }
  const device = await first<{ id: string; revoked_at: string | null }>(x.db, 'SELECT id, revoked_at FROM device WHERE account_id = ? ORDER BY created_at, id LIMIT 1', [accountId]);
  if (device?.revoked_at) {
    // Only an older server's revocation, or a restored ledger, can leave one (ADR52S-04): this key opens nothing here.
    await x.audit('sign-in-key', accountId, device.id, 'refused:device-revoked');
    throw new AuthError(403, 'device-revoked', 'This computer was removed from this server. Ask an owner of your group for a new invitation.');
  }
  const deviceId = device?.id ?? newId();
  // Another computer used this key when a session opened after the one this computer named was used, whether that
  // session is still open or not (review W5S1-03). A session never used is the retry of a lost answer, and is quiet.
  // Without a named session this computer knows of, nothing is said: it lost the file kept beside its key.
  const named = r.lastSession ? await first<{ created_at: string }>(x.db, 'SELECT created_at FROM session WHERE id = ? AND account_id = ?', [r.lastSession, accountId]) : null;
  const used = named
    ? await first<{ created_at: string }>(
        x.db,
        'SELECT created_at FROM session WHERE account_id = ? AND id != ? AND first_used_at IS NOT NULL AND (created_at > ? OR (created_at = ? AND id > ?)) ORDER BY created_at DESC, id DESC LIMIT 1',
        [accountId, r.lastSession!, named.created_at, named.created_at, r.lastSession!],
      )
    : null;
  if (used) extra.usedElsewhere = { at: used.created_at, deviceName: key.last_device };
  // Every open session ends. One this computer named, or one never used, ends quietly; one in use elsewhere keeps its
  // refresh token, so that that computer is told why at its next refresh (REVOKED_RETENTION_S).
  const open = await x.db.all<{ id: string; first_used_at: string | null }>('SELECT id, first_used_at FROM session WHERE account_id = ? AND ended_at IS NULL', [accountId]);
  const elsewhere: string[] = [];
  for (const s of open) {
    const quiet = s.id === r.lastSession || s.first_used_at === null;
    statements.push(
      { sql: `UPDATE session SET ended_at = ?, ended_reason = ? WHERE id = ? AND ended_at IS NULL AND ${still.sql}`, params: [at, quiet ? 'replaced' : 'key-used-elsewhere', s.id, ...still.params] },
      quiet
        ? { sql: `DELETE FROM token WHERE session_id = ? AND ${still.sql}`, params: [s.id, ...still.params] }
        : { sql: `DELETE FROM token WHERE session_id = ? AND kind = 'access' AND ${still.sql}`, params: [s.id, ...still.params] },
    );
    if (!quiet) elsewhere.push(s.id);
  }
  const sessionId = newId();
  const { tokens, statements: tokenStatements } = await x.issue(sessionId);
  const guard = codeGuard ? `${still.sql} AND ${codeGuard.sql}` : still.sql;
  const guardParams = codeGuard ? [...still.params, ...codeGuard.params] : still.params;
  const batch: Statement[] = [
    ...statements,
    // The device keeps the name of its first sign-in, which the approver saw: a later sign-in giving another name does
    // not rename it (review R4-W5S2-08). Where the key was used last is `last_device`, below.
    device
      ? { sql: 'UPDATE device SET signed_out_at = NULL WHERE id = ?', params: [deviceId] }
      : { sql: 'INSERT INTO device (id, account_id, name, created_at) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM device WHERE account_id = ?)', params: [deviceId, accountId, deviceName, at, accountId] },
    { sql: `INSERT INTO session (id, device_id, account_id, created_at, auth_time) SELECT ?, ?, ?, ?, NULL WHERE ${guard}`, params: [sessionId, deviceId, accountId, at, ...guardParams] },
  ];
  const opened = batch.length - 1;
  batch.push({ sql: 'UPDATE account_key SET last_session = ?, last_device = ? WHERE account_id = ? AND EXISTS (SELECT 1 FROM session WHERE id = ?)', params: [sessionId, deviceName, accountId, sessionId] }, ...tokenStatements);
  const results = await x.db.batch(batch);
  if (results[opened]!.changes !== 1) {
    // A code another account took meanwhile is refused. Another sign-in of this key meanwhile, also one that used the
    // same code, is decided again: then as the same request again (review W5S1-09).
    const by = codeGuard ? await first<{ account_id: string }>(x.db, 'SELECT account_id FROM code_use WHERE kind = ? AND code_hash = ?', [codeGuard.params[0]!, codeGuard.params[1]!]) : null;
    if (by && by.account_id !== accountId) {
      await x.audit('sign-in-key', accountId, null, 'refused:spent');
      throw new AuthError(403, 'used-elsewhere', 'This code was already used by another computer. Ask the server’s administrator for a new one.');
    }
    if (tries < TRIES) return again(x, r, { id: accountId, hasKey: true }, deviceName, tries + 1);
    throw new AuthError(409, 'busy', 'This computer’s key is signing in elsewhere at this moment. Try again.');
  }
  for (const id of elsewhere) await x.audit('key-used-elsewhere', accountId, id, 'session-ended');
  await x.audit('sign-in-key', accountId, deviceId, 'ok');
  return { ...tokens, accountId, deviceId, sessionId, ...extra, ...(await creatorNow(x, accountId)) };
}

/** A key without an account: its reason is spent in the batch that makes the account, its device and its session. */
async function firstSignIn(x: KeySignInContext, r: KeySignInRequest, subject: string, deviceName: string): Promise<KeySignedIn> {
  if (!r.reason) {
    await x.audit('sign-in-key', null, null, 'refused:no-reason');
    throw new AuthError(403, 'reason-needed', 'This computer is not a member of a group on this server. Join with an invitation.');
  }
  const name = (r.name ?? '').trim();
  const problem = memberNameProblem(name);
  if (problem) throw new AuthError(400, 'invalid', problem);
  const at = x.now();
  const accountId = newId();
  const deviceId = newId();
  const sessionId = newId();
  const spend: Statement[] = [];
  let guard: { sql: string; params: (string | number)[] };
  const extra: Partial<KeySignedIn> = {};
  if ('invitation' in r.reason) {
    if (!B64URL_32.test(r.reason.commitment)) throw new AuthError(400, 'invalid', 'Send the commitment of the check code.');
    const inv = await first<{ id: string; workspace_id: string; role: Role; created_at: string; expires_at: string; consumed_at: string | null; revoked_at: string | null; bound_issuer: string | null; bound_email: string | null; created_by: string }>(
      x.db,
      'SELECT id, workspace_id, role, created_at, expires_at, consumed_at, revoked_at, bound_issuer, bound_email, created_by FROM invitation WHERE verifier = ?',
      [await tokenHash(r.reason.invitation)],
    );
    const creator = inv ? await first<{ id: string; role: Role; status: 'active' | 'pending' | 'removed' }>(x.db, 'SELECT id, role, status FROM workspace_member WHERE id = ?', [inv.created_by]) : null;
    const decision = redeemDecision(
      inv ? { id: inv.id, workspaceId: inv.workspace_id, role: inv.role, createdAt: inv.created_at, expiresAt: inv.expires_at, consumedAt: inv.consumed_at, revokedAt: inv.revoked_at, boundTo: inv.bound_issuer && inv.bound_email ? { issuer: inv.bound_issuer, email: inv.bound_email } : null } : undefined,
      { issuer: KEY_ISSUER, email: null, emailVerified: false }, at, undefined,
    );
    const ok = decision.ok && canInvite(creator ?? undefined, inv!.role).ok;
    if (!ok || !inv) {
      const code = decision.ok ? 'not-found' : decision.code;
      await x.audit('sign-in-key', null, null, `refused:invitation-${decision.ok ? 'creator' : decision.code}`);
      throw new AuthError(code === 'used' || code === 'expired' || code === 'identity' ? 403 : 404, code === 'identity' ? 'identity' : code, decision.ok ? 'This invitation is not valid. Ask for a new one.' : decision.message);
    }
    const creatorMay = `EXISTS (SELECT 1 FROM workspace_member WHERE id = ? AND status = 'active' AND (role = 'owner' OR (role = 'admin' AND ? != 'owner')))`;
    const open = `EXISTS (SELECT 1 FROM invitation WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ? AND ${creatorMay})`;
    spend.push(
      { sql: `INSERT INTO account (id, issuer, subject, email, email_verified, name, created_at) SELECT ?, ?, ?, NULL, 0, ?, ? WHERE ${open}`, params: [accountId, KEY_ISSUER, subject, name, at, inv.id, at, inv.created_by, inv.role] },
      { sql: `UPDATE invitation SET consumed_at = ?, consumed_by = ? WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ? AND ${creatorMay}`, params: [at, accountId, inv.id, at, inv.created_by, inv.role] },
    );
    guard = { sql: 'EXISTS (SELECT 1 FROM invitation WHERE id = ? AND consumed_by = ? AND consumed_at = ?)', params: [inv.id, accountId, at] };
    const memberId = newId();
    spend.push(
      { sql: `INSERT INTO workspace_member (id, workspace_id, account_id, role, status, created_at, joined_at, invitation_id) SELECT ?, ?, ?, ?, 'pending', ?, NULL, ? WHERE ${guard.sql}`, params: [memberId, inv.workspace_id, accountId, inv.role, at, inv.id, ...guard.params] },
      { sql: `INSERT INTO member_check (member_id, commitment, value, name) SELECT ?, ?, NULL, ? WHERE ${guard.sql}`, params: [memberId, r.reason.commitment, name, ...guard.params] },
      // The group's record shows who joined by its invitation, as the redeeming route writes (review W5S1-09).
      { sql: `INSERT INTO audit (at, workspace_id, actor, action, target, outcome) SELECT ?, ?, ?, 'redeem-invitation', ?, 'ok:pending' WHERE ${guard.sql}`, params: [at, inv.workspace_id, memberId, inv.id, ...guard.params] },
    );
    extra.joined = { workspaceId: inv.workspace_id, memberId, status: 'pending' };
  } else {
    const kind = 'creatorCode' in r.reason ? 'creator' : 'recovery';
    const hash = await checkedCode(x, r.reason, null);
    spend.push({ sql: `INSERT INTO account (id, issuer, subject, email, email_verified, name, created_at) SELECT ?, ?, ?, NULL, 0, ?, ? WHERE NOT EXISTS (SELECT 1 FROM code_use WHERE kind = ? AND code_hash = ?)`, params: [accountId, KEY_ISSUER, subject, name, at, kind, hash] });
    const spent = await spendCode(x, r.reason, accountId, spend, hash, name);
    Object.assign(extra, spent.extra);
    guard = spent.guard!;
  }
  const { tokens, statements } = await x.issue(sessionId);
  const batch: Statement[] = [
    ...spend,
    { sql: `INSERT INTO account_key (account_id, public_key, last_session, last_device) SELECT ?, ?, ?, ? WHERE ${guard.sql}`, params: [accountId, r.publicKey, sessionId, deviceName, ...guard.params] },
    { sql: `INSERT INTO device (id, account_id, name, created_at) SELECT ?, ?, ?, ? WHERE ${guard.sql}`, params: [deviceId, accountId, deviceName, at, ...guard.params] },
    { sql: `INSERT INTO session (id, device_id, account_id, created_at, auth_time) SELECT ?, ?, ?, ?, NULL WHERE ${guard.sql}`, params: [sessionId, deviceId, accountId, at, ...guard.params] },
  ];
  const opened = batch.length - 1;
  batch.push(...statements);
  let results: { changes: number }[];
  try {
    results = await x.db.batch(batch);
  } catch (e) {
    // The same key's first sign-in with another reason at the same moment made its account: answered as for that
    // account (review W5S1-09). Anything else is not ours to explain.
    const known = await accountOf(x, subject);
    if (!known) throw e;
    return again(x, r, known, deviceName);
  }
  if (results[opened]!.changes !== 1) {
    // The same key's other request made its account meanwhile: answered as for that account, not as another computer.
    const known = await accountOf(x, subject);
    if (known) return again(x, r, known, deviceName);
    // Spent meanwhile by another request: said as it is.
    await x.audit('sign-in-key', null, null, 'refused:spent');
    throw 'invitation' in r.reason
      ? new AuthError(403, 'used', 'This invitation has already been used. Ask for a new one.')
      : new AuthError(403, 'used-elsewhere', 'This code was already used by another computer. Ask the server’s administrator for a new one.');
  }
  await x.audit('sign-in-key', accountId, deviceId, `ok:${'invitation' in r.reason ? 'invitation' : 'creatorCode' in r.reason ? 'creator' : 'recovery'}`);
  return { ...tokens, accountId, deviceId, sessionId, ...extra, ...(await creatorNow(x, accountId)) };
}

/** The hash of a code if it is the one configured now; a refusal otherwise. */
async function checkedCode(x: KeySignInContext, reason: { creatorCode: string } | { recoveryCode: string; commitment: string }, accountId: string | null): Promise<string> {
  const creator = 'creatorCode' in reason;
  const code = creator ? reason.creatorCode : reason.recoveryCode;
  const configured = creator ? x.codes.creatorCodeHash : x.codes.ownerRecovery?.hash;
  if (!configured) {
    await x.audit('sign-in-key', accountId, null, `refused:${creator ? 'creator' : 'recovery'}-not-set`);
    throw new AuthError(403, 'no-code', creator ? 'This server takes no creator’s code. Ask its administrator.' : 'This server has no owner recovery set up. Ask its administrator.');
  }
  const hash = typeof code === 'string' && code.length <= 200 ? await codeHash(sha256, code) : '';
  if (!sameText(hash, configured)) {
    await x.audit('sign-in-key', accountId, null, `refused:${creator ? 'creator' : 'recovery'}-code`);
    throw new AuthError(403, 'wrong-code', 'This code is not the one the server was given. Check it, or ask its administrator.');
  }
  return hash;
}

/**
 * Adds the statements that spend a code for `accountId` (ADR 0052 §3): the creator's code records its use; a recovery
 * code records its use and makes the account an active owner of its group, once (review W5S1-01). Another account is
 * refused. The same account again: the creator's code is done; a recovery code is done only while that account is
 * still an active owner of that group, and refused otherwise, so a recovered owner who was demoted or removed stays so.
 * `guard` holds where this request recorded the use, or is null when nothing is written. `hash` is given when already
 * checked; `name` is the member's name for a first sign-in; `also`, a further condition of every statement: for an
 * existing account, that its latest session is still the one read, since two of its requests may share a time.
 */
async function spendCode(
  x: KeySignInContext, reason: { creatorCode: string } | { recoveryCode: string; commitment: string }, accountId: string, statements: Statement[], hash: string | null, name: string | null = null,
  also: { sql: string; params: (string | null)[] } | null = null,
): Promise<{ extra: Partial<KeySignedIn>; guard: { sql: string; params: (string | number)[] } | null }> {
  const creator = 'creatorCode' in reason;
  if (!creator && !B64URL_32.test(reason.commitment)) throw new AuthError(400, 'invalid', 'Send the commitment of the check code.');
  const kind = creator ? 'creator' : 'recovery';
  const h = hash ?? (await checkedCode(x, reason, accountId));
  const workspaceId = creator ? null : x.codes.ownerRecovery!.workspaceId;
  const usedBy = await first<{ account_id: string; workspace_id: string | null }>(x.db, 'SELECT account_id, workspace_id FROM code_use WHERE kind = ? AND code_hash = ?', [kind, h]);
  if (usedBy && usedBy.account_id !== accountId) {
    await x.audit('sign-in-key', hash ? null : accountId, null, `refused:${kind}-used-elsewhere`);
    throw new AuthError(403, 'used-elsewhere', 'This code was already used by another computer. Ask the server’s administrator for a new one.');
  }
  if (usedBy) {
    if (creator) return { extra: {}, guard: null };
    // The same request again, after a lost answer: answered from what exists, and nothing is written.
    const owner = usedBy.workspace_id === workspaceId
      ? await first<{ id: string }>(x.db, "SELECT id FROM workspace_member WHERE workspace_id = ? AND account_id = ? AND role = 'owner' AND status = 'active'", [workspaceId!, accountId])
      : null;
    if (!owner) {
      await x.audit('sign-in-key', accountId, null, 'refused:recovery-used');
      throw new AuthError(403, 'used', 'This recovery code was already used. Ask the server’s administrator for a new one.');
    }
    return { extra: { owner: { workspaceId: workspaceId!, memberId: owner.id } }, guard: null };
  }
  const at = x.now();
  // Only for an account that exists by then: a first sign-in whose account was not made writes nothing here either.
  const more = also ? ` AND ${also.sql}` : '';
  const moreParams = (also?.params ?? []) as (string | number)[];
  statements.push({ sql: `INSERT OR IGNORE INTO code_use (kind, code_hash, account_id, workspace_id, used_at) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM account WHERE id = ?)${more}`, params: [kind, h, accountId, workspaceId, at, accountId, ...moreParams] });
  // Written by this request: the use recorded with its own time, for this account and group, and `also`.
  const guard = { sql: `EXISTS (SELECT 1 FROM code_use WHERE kind = ? AND code_hash = ? AND account_id = ? AND used_at = ? AND workspace_id IS ?)${more}`, params: [kind, h, accountId, at, workspaceId, ...moreParams] as (string | number)[] };
  if (creator) return { extra: {}, guard };
  const ws = await first<{ id: string }>(x.db, 'SELECT id FROM workspace WHERE id = ?', [workspaceId!]);
  if (!ws) {
    await x.audit('sign-in-key', hash ? null : accountId, null, 'refused:recovery-no-group');
    throw new AuthError(404, 'not-found', 'The group this recovery names is not on this server. Ask its administrator.');
  }
  const member = await first<{ id: string }>(x.db, "SELECT id FROM workspace_member WHERE workspace_id = ? AND account_id = ? AND status != 'removed'", [workspaceId!, accountId]);
  const memberId = member?.id ?? newId();
  const g = guard.sql;
  const gp = guard.params;
  statements.push(
    member
      ? { sql: `UPDATE workspace_member SET role = 'owner', status = 'active', joined_at = COALESCE(joined_at, ?) WHERE id = ? AND ${g}`, params: [at, memberId, ...gp] }
      : { sql: `INSERT INTO workspace_member (id, workspace_id, account_id, role, status, created_at, joined_at, invitation_id) SELECT ?, ?, ?, 'owner', 'active', ?, ?, NULL WHERE ${g} AND NOT EXISTS (SELECT 1 FROM workspace_member WHERE workspace_id = ? AND account_id = ? AND status != 'removed')`, params: [memberId, workspaceId!, accountId, at, at, ...gp, workspaceId!, accountId] },
    // A recovered owner can be approved again after a restore like any key member (ADR52S-02); a member that had a
    // commitment keeps it, and its name.
    { sql: `INSERT OR IGNORE INTO member_check (member_id, commitment, value, name) SELECT ?, ?, NULL, COALESCE(?, (SELECT name FROM account WHERE id = ?)) WHERE ${g} AND EXISTS (SELECT 1 FROM workspace_member WHERE id = ?)`, params: [memberId, (reason as { commitment: string }).commitment, name, accountId, ...gp, memberId] },
    { sql: `INSERT INTO audit (at, workspace_id, actor, action, target, outcome) SELECT ?, ?, ?, 'owner-recovery', ?, 'ok' WHERE ${g}`, params: [at, workspaceId!, `account:${accountId}`, memberId, ...gp] },
  );
  return { extra: { owner: { workspaceId: workspaceId!, memberId } }, guard };
}

/** Whether the account holds the creator's code configured now: replacing the secret ends an earlier creator's right. */
export async function creatorNow(x: { db: RecordDb; codes: KeyCodes }, accountId: string): Promise<{ creator?: true }> {
  const h = x.codes.creatorCodeHash;
  if (!h) return {};
  const row = await first(x.db, "SELECT 1 AS x FROM code_use WHERE kind = 'creator' AND code_hash = ? AND account_id = ?", [h, accountId]);
  return row ? { creator: true } : {};
}
