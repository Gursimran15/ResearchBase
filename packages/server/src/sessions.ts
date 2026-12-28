import type { Context, MiddlewareHandler } from 'hono';
import { first, type RecordDb, type Statement } from './db';
import { CLOCK_TOLERANCE_S, IdentityError, ProviderUnavailableError, type IdentityVerifier, type VerifiedIdentity } from './identity';
import { verify as verifySignature, type ServerKeys } from './keys';
import type { RateLimiter } from './rateLimit';
import { NOT_FOUND_MESSAGE } from './messages';
import { keySignIn, KEY_USED_ELSEWHERE_MESSAGE, type KeyCodes, type KeySignedIn, type KeySignInRequest } from './keySignIn';

/**
 * Sign-in, devices and sessions (docs/V02_PLAN.md, increment 2; D-41).
 *
 * - **Sign-in challenge, bound to the server (review M14-01; ADR 0012).** The desktop asks the server for a challenge:
 *   a value the server signs with its own key and an expiry, stored nowhere until it is used. The desktop puts
 *   `boundNonce(challenge, origin)` into its OpenID request as the nonce, where `origin` is the server's address as the
 *   desktop itself connects to it, and posts the ID token with the challenge. The server accepts it only if its own
 *   signature and expiry hold, the token's nonce equals the hash over the challenge and the server's configured public
 *   origin, and the challenge was not used before, which it records in the same statement that checks it. A server
 *   that hands a person another server's challenge therefore gets a token the other server refuses: the person's
 *   desktop bound it to the origin it was talking to. Because nothing is stored before a valid ID token arrives, asking
 *   for challenges fills no table.
 * - **Tokens.** Access and refresh tokens are opaque random strings; the server stores only their SHA-256 hashes. An
 *   access token lasts 15 minutes; a refresh token 30 days, and is replaced at each use. Presenting a refresh token
 *   already used ends its session (reuse detection), because one of the two holders is not the device.
 * - **Devices.** Each sign-in registers a device of the account; signing out marks it signed out. A device can revoke
 *   itself at any time, and another device of the account only when the provider authenticated the person within
 *   `FRESH_SIGN_IN_S` (the ID token's `auth_time`, kept with the session), so neither a stolen session nor a stolen
 *   computer still signed in at the provider can remove the owner's other computers (reviews M14-04, M15-03); its
 *   sessions end at once. Its token hashes are kept for `REVOKED_RETENTION_S` (the longest offline period), so a revoked device
 *   that comes back is told it was revoked rather than merely signed out; increment 3 answers it with the signed
 *   statement of B-07 for each workspace. Revocation by a workspace's administrators comes with workspaces.
 * - **Session age.** A session ends `SESSION_MAX_S` after its sign-in, however often it refreshes, so an account
 *   closed at the provider loses its sessions within that time (review M14-07).
 * - **Cleanup.** Used challenges once expired, tokens of open sessions once expired, sessions whose refresh tokens all
 *   expired, the hashes of revoked devices once their retention has passed, and records of refused attempts after
 *   `REFUSED_AUDIT_RETENTION_S`, as sign-ins happen.
 */

export const CHALLENGE_TTL_S = 10 * 60;
export const ACCESS_TTL_S = 15 * 60;
export const REFRESH_TTL_S = 30 * 24 * 60 * 60;
/** The longest a session lasts from its sign-in, refreshed or not. */
export const SESSION_MAX_S = 90 * 24 * 60 * 60;
/** How recent a sign-in must be for its device to revoke another device of the account. */
export const FRESH_SIGN_IN_S = 10 * 60;
/** How long the audit keeps refused attempts (successful actions are kept). */
export const REFUSED_AUDIT_RETENTION_S = 90 * 24 * 60 * 60;
/** The longest challenge accepted in a request. */
export const CHALLENGE_MAX = 200;
const CHALLENGE_LABEL = 'researchbase-challenge/1';
const NONCE_LABEL = 'researchbase-sign-in/1';
export const DEVICE_NAME_MAX = 80;
/** How long a revoked device's token hashes are kept: the longest offline period a project may set (D-56). */
export const REVOKED_RETENTION_S = 90 * 24 * 60 * 60;

export interface Auth {
  accountId: string;
  deviceId: string;
  sessionId: string;
}

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 32 random bytes, base64url: 256 bits, not guessable. */
export function randomToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export function newId(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(16)));
}

export async function tokenHash(token: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(token)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The nonce a desktop puts into its OpenID request for a challenge of the server at `origin` (scheme, host and port,
 * as the desktop connects to it; `URL.origin`). The desktop computes it itself; it never takes a nonce from a server.
 */
export async function boundNonce(challenge: string, origin: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${NONCE_LABEL}\n${origin}\n${challenge}`))));
}

/** A server's public origin as configured: an http: or https: URL reduced to its origin, or an error. */
export function publicOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('The server’s public address is not a URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The server’s public address must be an http: or https: URL.');
  // Plain http only on this computer; elsewhere the address is behind TLS (HOSTING). Nothing but the origin may be
  // given, so a mistyped path is reported, not dropped (review M15-04).
  if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname)) throw new Error('The server’s public address must use https:, except on this computer (127.0.0.1, localhost or [::1]).');
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) throw new Error('The server’s public address is an origin only, such as https://research.example.org, without a path.');
  if (url.port === '0') throw new Error('The server’s public address needs the port desktops connect to.');
  return url.origin;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The same loopback address under its other names, for telling a person which one to use. */
function loopbackAliases(origin: string): string[] {
  const url = new URL(origin);
  if (!LOOPBACK.has(url.hostname)) return [];
  return [...LOOPBACK].filter((h) => h !== url.hostname).map((h) => `${url.protocol}//${h}${url.port ? `:${url.port}` : ''}`);
}

/** A refusal the client can act on. `code` is stable; the message is for people. */
export class AuthError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface SessionTokens {
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  refreshExpiresAt: number;
}

export interface SignedIn extends SessionTokens {
  accountId: string;
  deviceId: string;
  sessionId: string;
}

export interface Sessions {
  challenge(): Promise<{ challenge: string; expiresAt: number }>;
  signIn(idToken: string, challenge: string, deviceName: string): Promise<SignedIn>;
  /** Sign-in with a computer's own key (ADR 0052 §1), where the server takes it. */
  signInWithKey(request: KeySignInRequest): Promise<KeySignedIn>;
  /**
   * Issues new tokens for a refresh token. `audit: false` writes no audit row for a refusal: the caller passes it once
   * the client's address has used its allowance of failures, so a refusal loop adds no rows (review M16-04).
   */
  refresh(refreshToken: string, opts?: { audit?: boolean }): Promise<SessionTokens & { sessionId: string }>;
  authenticate(accessToken: string): Promise<Auth | null>;
  /**
   * The account and device of a token whose device was revoked, while its hashes are kept (REVOKED_RETENTION_S),
   * expired or not: such a device is answered with its signed revocation statement (B-07). Null otherwise.
   */
  revokedDevice(token: string): Promise<{ accountId: string; deviceId: string } | null>;
  end(auth: Auth): Promise<void>;
  revokeDevice(auth: Auth, deviceId: string): Promise<void>;
  me(auth: Auth): Promise<{ account: { id: string; issuer: string; email: string | null; emailVerified: boolean; name: string | null }; deviceId: string; devices: { id: string; name: string; createdAt: string; signedOutAt: string | null; revokedAt: string | null; current: boolean }[] }>;
}

export interface SessionOptions {
  /** This server's public origin, as desktops connect to it (`publicOrigin`). */
  origin: string;
  /** Signs challenges; the server's own key. */
  keys: ServerKeys;
  /** Limits successful sign-ins per account (devices created), if given (V02_PLAN: per identity and per address). */
  identityLimiter?: RateLimiter;
  /** Whether a computer's own key signs in (ADR 0052), and the codes the server was given. */
  key?: KeyCodes;
}

const INSERT_TOKEN =
  "INSERT INTO token (hash, session_id, kind, expires_at) SELECT ?, ?, '$kind', ? WHERE EXISTS (SELECT 1 FROM session WHERE id = ? AND ended_at IS NULL)";

export function sessions(db: RecordDb, verifier: IdentityVerifier | null, now: () => string, opts: SessionOptions): Sessions {
  const seconds = () => Math.floor(Date.parse(now()) / 1000);
  const origin = publicOrigin(opts.origin);
  const refused = () => new AuthError(401, 'sign-in-failed', 'Sign-in could not be verified. Sign in again.');

  /** The challenge's expiry when the server signed it and it has not expired; otherwise null. */
  async function challengeExpiry(challenge: string): Promise<number | null> {
    if (challenge.length > CHALLENGE_MAX) return null;
    const m = /^(\d{1,12})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{86})$/.exec(challenge);
    if (!m) return null;
    const exp = Number(m[1]);
    if (exp <= seconds() || exp > seconds() + CHALLENGE_TTL_S) return null;
    return (await verifySignature(opts.keys.publicKey, `${CHALLENGE_LABEL}.${m[1]}.${m[2]}`, m[3]!)) ? exp : null;
  }

  const auditAs = (action: string, actor: string | null, target: string | null, outcome: string) => audit(action, actor, target, outcome);
  async function audit(action: string, actor: string | null, target: string | null, outcome: string) {
    await db.run('INSERT INTO audit (at, workspace_id, actor, action, target, outcome) VALUES (?, NULL, ?, ?, ?, ?)', [now(), actor, action, target, outcome]);
  }

  async function issue(sessionId: string): Promise<{ tokens: SessionTokens; statements: Statement[] }> {
    const t = seconds();
    const tokens: SessionTokens = { accessToken: randomToken(), accessExpiresAt: t + ACCESS_TTL_S, refreshToken: randomToken(), refreshExpiresAt: t + REFRESH_TTL_S };
    return {
      tokens,
      statements: [
        // Each insert re-checks that the session is still open, in the same atomic batch: a session ended
        // meanwhile gets no new tokens.
        { sql: INSERT_TOKEN.replace('$kind', 'access'), params: [await tokenHash(tokens.accessToken), sessionId, tokens.accessExpiresAt, sessionId] },
        { sql: INSERT_TOKEN.replace('$kind', 'refresh'), params: [await tokenHash(tokens.refreshToken), sessionId, tokens.refreshExpiresAt, sessionId] },
      ],
    };
  }

  async function cleanup() {
    const t = seconds();
    const revokedBefore = new Date((t - REVOKED_RETENTION_S) * 1000).toISOString();
    await db.batch([
      { sql: 'DELETE FROM sign_in_challenge WHERE expires_at <= ?', params: [t] },
      // Sessions whose refresh tokens have all expired, used or not, are over. A refresh under way keeps its used
      // token, which expires later, so it is never ended here mid-way.
      {
        sql: "UPDATE session SET ended_at = ?, ended_reason = 'expired' WHERE ended_at IS NULL AND NOT EXISTS (SELECT 1 FROM token WHERE token.session_id = session.id AND kind = 'refresh' AND expires_at > ?)",
        params: [now(), t],
      },
      { sql: "DELETE FROM audit WHERE outcome LIKE 'refused:%' AND at < ?", params: [new Date((t - REFUSED_AUDIT_RETENTION_S) * 1000).toISOString()] },
      // Expired tokens of open sessions: used refresh tokens and old access tokens.
      { sql: 'DELETE FROM token WHERE expires_at <= ? AND session_id IN (SELECT id FROM session WHERE ended_at IS NULL)', params: [t] },
      // Every token of a session that ended, except a revoked device's while it is kept to answer that device: the
      // statement above ends sessions as expired with their last tokens (review M15-04).
      // A session ended because its key signed in elsewhere keeps its refresh token too, so that computer is told why (ADR52R-05).
      { sql: "DELETE FROM token WHERE session_id IN (SELECT id FROM session WHERE ended_at IS NOT NULL AND ended_reason NOT IN ('device-revoked', 'key-used-elsewhere'))" },
      { sql: "DELETE FROM token WHERE session_id IN (SELECT id FROM session WHERE ended_reason IN ('device-revoked', 'key-used-elsewhere') AND ended_at <= ?)", params: [revokedBefore] },
    ]);
  }

  async function endSession(sessionId: string, reason: string) {
    await db.batch([
      { sql: 'UPDATE session SET ended_at = ?, ended_reason = ? WHERE id = ? AND ended_at IS NULL', params: [now(), reason, sessionId] },
      { sql: 'DELETE FROM token WHERE session_id = ?', params: [sessionId] },
    ]);
  }

  return {
    async challenge() {
      await cleanup();
      const expiresAt = seconds() + CHALLENGE_TTL_S;
      const r = randomToken();
      const challenge = `${expiresAt}.${r}.${await opts.keys.sign(`${CHALLENGE_LABEL}.${expiresAt}.${r}`)}`;
      return { challenge, expiresAt };
    },

    async signInWithKey(request) {
      if (!opts.key) throw new AuthError(503, 'sign-in-not-configured', 'This server does not take sign-in with a computer’s key. Ask the group’s administrator.');
      await cleanup();
      return keySignIn(
        {
          db, now, origin, loopbackAliases: loopbackAliases(origin), publicKey: opts.keys.publicKey, codes: opts.key,
          ...(opts.identityLimiter ? { identityLimiter: opts.identityLimiter } : {}), challengeExpiry, issue, audit,
        },
        request,
      );
    },

    async signIn(idToken, challenge, deviceName) {
      if (!verifier) throw new AuthError(503, 'sign-in-not-configured', 'This server has no sign-in provider set up. Join with an invitation link instead.');
      const name = deviceName.trim().slice(0, DEVICE_NAME_MAX);
      if (!name) throw new AuthError(400, 'invalid', 'Name this device.');
      const expiresAt = await challengeExpiry(challenge);
      if (expiresAt === null) {
        await audit('sign-in', null, null, 'refused:challenge');
        throw refused();
      }
      let who: VerifiedIdentity;
      try {
        who = await verifier.verify(idToken, Date.parse(now()));
      } catch (e) {
        await audit('sign-in', null, null, `refused:${e instanceof IdentityError ? e.reason : 'error'}`);
        if (e instanceof ProviderUnavailableError) throw new AuthError(503, 'provider-unavailable', 'The sign-in provider could not be reached. Try again in a few minutes.');
        throw refused();
      }
      // The nonce must be bound to this server's origin: a token obtained for another server's address is refused,
      // and the challenge stays unused.
      if (who.nonce !== (await boundNonce(challenge, origin))) {
        await audit('sign-in', null, null, 'refused:nonce');
        // On this computer, the same server under another of its loopback names: say which one to use.
        for (const alias of loopbackAliases(origin)) {
          if (who.nonce === (await boundNonce(challenge, alias))) throw new AuthError(401, 'wrong-address', `Connect to this server at ${origin}.`);
        }
        throw refused();
      }
      // Recorded as used in one statement: of two requests with the same challenge, one wins.
      const used = await db.run('INSERT OR IGNORE INTO sign_in_challenge (nonce, expires_at) VALUES (?, ?)', [await tokenHash(challenge), expiresAt]);
      if (used.changes !== 1) {
        await audit('sign-in', null, null, 'refused:challenge-used');
        throw refused();
      }
      // Counted after the challenge is spent, so a replayed pair does not use the account's allowance (review M15-04).
      if (opts.identityLimiter && !(await opts.identityLimiter.take(`${who.issuer}\n${who.subject}`, Date.parse(now())))) {
        await audit('sign-in', null, null, 'refused:identity-rate');
        throw new AuthError(429, 'busy', 'Too many sign-ins for this account. Try again later.');
      }
      await db.run('INSERT OR IGNORE INTO account (id, issuer, subject, email, email_verified, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [newId(), who.issuer, who.subject, who.email, who.emailVerified ? 1 : 0, who.name, now()]);
      const account = (await first<{ id: string }>(db, 'SELECT id FROM account WHERE issuer = ? AND subject = ?', [who.issuer, who.subject]))!;
      const deviceId = newId();
      const sessionId = newId();
      const { tokens, statements } = await issue(sessionId);
      await db.batch([
        // The provider's current email and name; the account is the issuer and subject, never the email.
        // Whether the provider verified the email is kept with it: an invitation is never matched to an unverified one.
        { sql: 'UPDATE account SET email = ?, email_verified = ?, name = ? WHERE id = ?', params: [who.email, who.emailVerified ? 1 : 0, who.name, account.id] },
        { sql: 'INSERT INTO device (id, account_id, name, created_at) VALUES (?, ?, ?, ?)', params: [deviceId, account.id, name, now()] },
        { sql: 'INSERT INTO session (id, device_id, account_id, created_at, auth_time) VALUES (?, ?, ?, ?, ?)', params: [sessionId, deviceId, account.id, now(), who.authTime] },
        ...statements,
      ]);
      await audit('sign-in', account.id, deviceId, 'ok');
      return { ...tokens, accountId: account.id, deviceId, sessionId };
    },

    async refresh(refreshToken, opts = {}) {
      // Past the address's allowance only the refusals that can repeat without limit go unrecorded (a revoked device,
      // an ended session). Reuse and an expired session end the session, so each is recorded once, always: a stolen
      // token is never left out of the audit (review M17-05).
      const repeatable = opts.audit === false ? async (..._: unknown[]) => {} : auditAs;
      const audit = auditAs;
      const hash = await tokenHash(refreshToken);
      const row = await first<{ session_id: string; expires_at: number; used_at: number | null; ended_at: string | null; ended_reason: string | null; revoked_at: string | null; account_id: string; created_at: string }>(
        db,
        `SELECT t.session_id, t.expires_at, t.used_at, s.ended_at, s.ended_reason, d.revoked_at, s.account_id, s.created_at
           FROM token t JOIN session s ON s.id = t.session_id JOIN device d ON d.id = s.device_id
          WHERE t.hash = ? AND t.kind = 'refresh'`,
        [hash],
      );
      const ended = new AuthError(401, 'session-ended', 'Your session has ended. Sign in again.');
      // A revoked device is told so, whatever the age of its token, for as long as its hashes are kept.
      if (row?.revoked_at) {
        await repeatable('refresh', row.account_id, row.session_id, 'refused:device-revoked');
        throw new AuthError(401, 'device-revoked', 'This device was removed from your account. Sign in again to use it.');
      }
      if (!row) throw ended;
      // Told why, and not signed in again by itself: the person reads it and chooses (ADR 0052 §1).
      if (row.ended_reason === 'key-used-elsewhere') {
        await repeatable('refresh', row.account_id, row.session_id, 'refused:key-used-elsewhere');
        throw new AuthError(401, 'key-used-elsewhere', KEY_USED_ELSEWHERE_MESSAGE);
      }
      if (row.ended_at || row.expires_at <= seconds()) {
        await repeatable('refresh', row.account_id, row.session_id, 'refused:ended');
        throw ended;
      }
      if (Date.parse(row.created_at) / 1000 + SESSION_MAX_S <= seconds()) {
        await endSession(row.session_id, 'too-old');
        await audit('refresh', row.account_id, row.session_id, 'refused:too-old');
        throw ended;
      }
      // Marked used only if still unused: of two uses, the second is reuse.
      const marked = row.used_at === null ? await db.run('UPDATE token SET used_at = ? WHERE hash = ? AND used_at IS NULL', [seconds(), hash]) : { changes: 0 };
      if (marked.changes !== 1) {
        await endSession(row.session_id, 'refresh-reuse');
        await audit('refresh-reuse', row.account_id, row.session_id, 'session-ended');
        throw ended;
      }
      const { tokens, statements } = await issue(row.session_id);
      const results = await db.batch([{ sql: "DELETE FROM token WHERE session_id = ? AND kind = 'access'", params: [row.session_id] }, ...statements]);
      if (results.slice(1).some((r) => r.changes !== 1)) throw ended;
      return { ...tokens, sessionId: row.session_id };
    },

    async authenticate(accessToken) {
      const row = await first<{ session_id: string; device_id: string; account_id: string; first_used_at: string | null }>(
        db,
        `SELECT s.id AS session_id, s.device_id, s.account_id, s.first_used_at
           FROM token t JOIN session s ON s.id = t.session_id JOIN device d ON d.id = s.device_id
          WHERE t.hash = ? AND t.kind = 'access' AND t.expires_at > ? AND s.ended_at IS NULL AND d.revoked_at IS NULL`,
        [await tokenHash(accessToken), seconds()],
      );
      if (!row) return null;
      // Once per session: whether it was used tells a lost answer's retry from another computer (ADR52S-01).
      if (row.first_used_at === null) await db.run('UPDATE session SET first_used_at = ? WHERE id = ? AND first_used_at IS NULL', [now(), row.session_id]);
      return { accountId: row.account_id, deviceId: row.device_id, sessionId: row.session_id };
    },

    async revokedDevice(token) {
      const row = await first<{ device_id: string; account_id: string }>(
        db,
        `SELECT s.device_id, s.account_id FROM token t JOIN session s ON s.id = t.session_id JOIN device d ON d.id = s.device_id
          WHERE t.hash = ? AND s.ended_reason = 'device-revoked' AND d.revoked_at IS NOT NULL`,
        [await tokenHash(token)],
      );
      return row ? { accountId: row.account_id, deviceId: row.device_id } : null;
    },

    async end(auth) {
      await endSession(auth.sessionId, 'signed-out');
      // The device stays listed, marked signed out, so the account's list tells it from one still in use.
      await db.run('UPDATE device SET signed_out_at = COALESCE(signed_out_at, ?) WHERE id = ?', [now(), auth.deviceId]);
      await audit('sign-out', auth.accountId, auth.deviceId, 'ok');
    },

    async revokeDevice(auth, deviceId) {
      // Only the account's own devices; another account's device is not found, not forbidden.
      const device = await first<{ id: string }>(db, 'SELECT id FROM device WHERE id = ? AND account_id = ?', [deviceId, auth.accountId]);
      if (!device) throw new AuthError(404, 'not-found', NOT_FOUND_MESSAGE);
      // A key account is one computer; an owner or admin removes the member instead (ADR 0052 §1).
      if (await first(db, "SELECT 1 AS x FROM account WHERE id = ? AND issuer = 'researchbase:key'", [auth.accountId])) throw new AuthError(403, 'key-account', 'This account is this computer’s key, which cannot be removed on its own. Ask an owner or admin of the group to remove the member.');
      // Another device only after the provider authenticated the person within FRESH_SIGN_IN_S (its `auth_time`):
      // whoever holds a stolen session, or a stolen computer whose browser is still signed in at the provider (a
      // single sign-on keeps the earlier time), cannot remove the owner's other computers (reviews M14-04, M15-03).
      // The desktop asks for this sign-in with max_age=0. A token without auth_time is not fresh.
      if (deviceId !== auth.deviceId) {
        const session = await first<{ auth_time: number | null }>(db, 'SELECT auth_time FROM session WHERE id = ?', [auth.sessionId]);
        const at = session?.auth_time ?? null;
        const fresh = at !== null && at + FRESH_SIGN_IN_S + CLOCK_TOLERANCE_S >= seconds() && at <= seconds() + CLOCK_TOLERANCE_S;
        if (!fresh) {
          await audit('revoke-device', auth.accountId, deviceId, at === null ? 'refused:no-auth-time' : 'refused:not-fresh');
          throw new AuthError(403, 'sign-in-again', 'Sign in again on this computer first, then remove the other device.');
        }
      }
      // The sessions end at once; their token hashes stay (REVOKED_RETENTION_S) and no longer authenticate. Each
      // workspace the account is an active member of advances its epoch and records the device's revocation, which
      // the device is answered with, signed (B-07). Only the first revocation does: the conditions read the device
      // before the statement that marks it.
      const at = now();
      const notYet = 'EXISTS (SELECT 1 FROM device WHERE id = ? AND revoked_at IS NULL)';
      await db.batch([
        {
          sql: `UPDATE workspace SET revocation_epoch = revocation_epoch + 1
                WHERE id IN (SELECT workspace_id FROM workspace_member WHERE account_id = ? AND status = 'active') AND ${notYet}`,
          params: [auth.accountId, deviceId],
        },
        {
          sql: `INSERT INTO revocation (workspace_id, member_id, device_id, kind, epoch, issued_at)
                SELECT m.workspace_id, m.id, ?, 'device-revoked', w.revocation_epoch, ?
                FROM workspace_member m JOIN workspace w ON w.id = m.workspace_id
                WHERE m.account_id = ? AND m.status = 'active' AND ${notYet}`,
          params: [deviceId, at, auth.accountId, deviceId],
        },
        { sql: 'UPDATE device SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?', params: [at, deviceId] },
        { sql: "UPDATE session SET ended_at = ?, ended_reason = 'device-revoked' WHERE device_id = ? AND ended_at IS NULL", params: [now(), deviceId] },
      ]);
      await audit('revoke-device', auth.accountId, deviceId, 'ok');
    },

    async me(auth) {
      const a = (await first<{ id: string; issuer: string; email: string | null; email_verified: number; name: string | null }>(db, 'SELECT id, issuer, email, email_verified, name FROM account WHERE id = ?', [auth.accountId]))!;
      const devices = await db.all<{ id: string; name: string; created_at: string; signed_out_at: string | null; revoked_at: string | null }>(
        'SELECT id, name, created_at, signed_out_at, revoked_at FROM device WHERE account_id = ? ORDER BY created_at, id',
        [auth.accountId],
      );
      return {
        account: { id: a.id, issuer: a.issuer, email: a.email, emailVerified: a.email_verified === 1, name: a.name },
        deviceId: auth.deviceId,
        devices: devices.map((d) => ({ id: d.id, name: d.name, createdAt: d.created_at, signedOutAt: d.signed_out_at, revokedAt: d.revoked_at, current: d.id === auth.deviceId })),
      };
    },
  };
}

/** The bearer token of a request, or null. */
export function bearer(c: Context): string | null {
  const h = c.req.header('authorization');
  const m = h && /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(h);
  return m ? m[1]! : null;
}

export function requireAuth(s: Sessions): MiddlewareHandler<{ Variables: { auth: Auth } }> {
  return async (c, next) => {
    const token = bearer(c);
    const auth = token ? await s.authenticate(token) : null;
    if (!auth) return c.json({ code: 'session-ended', message: 'Your session has ended. Sign in again.' }, 401, { 'www-authenticate': 'Bearer' });
    c.set('auth', auth);
    await next();
  };
}
