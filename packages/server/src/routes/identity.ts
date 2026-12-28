import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { RecordDb } from '../db';
import type { IdentityVerifier } from '../identity';
import type { ServerKeys } from '../keys';
import type { RateLimiter } from '../rateLimit';
import { AuthError, CHALLENGE_MAX, requireAuth, sessions, type Auth } from '../sessions';
import { B64URL_32, serverProofText } from '@researchbase/domain/keyAccounts';
import type { KeyCodes, KeyReason } from '../keySignIn';

/** The longest ID token or refresh token accepted in a request. */
export const TOKEN_MAX = 16 * 1024;

export interface IdentityRouteEnv {
  db: RecordDb;
  now: () => string;
  /** The trusted OpenID providers; without them, sign-in answers that it is not set up. */
  identity?: IdentityVerifier;
  /** This server's public origin, which desktops bind their sign-in to (review M14-01). */
  origin: string;
  /** The server's key, which signs challenges. */
  keys: ServerKeys;
  /** Limits challenges and sign-ins per client. */
  limiter: RateLimiter;
  /** Limits failed refreshes per client; valid ones are not counted (review M14-02). */
  refreshFailures: RateLimiter;
  /** Limits successful sign-ins per account. */
  identityLimiter?: RateLimiter;
  /** The key a client's attempts are counted under: its network address, as the adapter knows it. */
  clientKey: (c: Context) => string;
  /** Sign-in with a computer's own key (ADR 0052), with the codes the server was given; absent where it is not taken. */
  key?: KeyCodes;
}

/** A key sign-in's reason as sent, or null when it is not one of the three forms (ADR 0052 §1). */
function reasonOf(v: unknown): KeyReason | null | undefined {
  if (v === undefined) return undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const keys = Object.keys(r).sort().join(',');
  if (keys === 'commitment,invitation' && typeof r.invitation === 'string' && r.invitation.length <= 200 && typeof r.commitment === 'string') return { invitation: r.invitation, commitment: r.commitment };
  if (keys === 'creatorCode' && typeof r.creatorCode === 'string' && r.creatorCode.length <= 200) return { creatorCode: r.creatorCode };
  if (keys === 'commitment,recoveryCode' && typeof r.recoveryCode === 'string' && r.recoveryCode.length <= 200 && typeof r.commitment === 'string') return { recoveryCode: r.recoveryCode, commitment: r.commitment };
  return null;
}

/** A JSON object body, or null when the body is not one. */
async function jsonBody(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const v: unknown = await c.req.json();
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);

/** An AuthError as its JSON answer; anything else goes on to the application's error handler. */
function answer(c: Context, e: unknown) {
  if (!(e instanceof AuthError)) throw e;
  return c.json({ code: e.code, message: e.message }, e.status, e.status === 401 ? { 'www-authenticate': 'Bearer' } : {});
}

/**
 * Sign-in, sessions and devices (docs/V02_PLAN.md, increment 2; D-41):
 * - `GET /v1/identity/providers`: the OpenID providers this server trusts, and the desktop's client identifier there;
 * - `POST /v1/identity/challenge`: a one-time nonce for the OpenID request;
 * - `POST /v1/session` `{ idToken, deviceName }`: signs in and registers a device;
 * - `POST /v1/session/refresh` `{ refreshToken }`: new tokens, the old refresh token spent;
 * - `POST /v1/session/end`, `GET /v1/me`, `POST /v1/devices/:id/revoke`: with an access token.
 */
/** What the other routes need from sign-in: the middleware requiring a session, and the revoked-device lookup. */
export interface SignedInRoutes {
  auth: MiddlewareHandler;
  revokedDevice: (token: string) => Promise<{ accountId: string; deviceId: string } | null>;
}

/** Adds the identity routes. */
export function identityRoutes(app: Hono, env: IdentityRouteEnv): SignedInRoutes {
  const limited = async (c: Context) =>
    (await env.limiter.take(env.clientKey(c), Date.parse(env.now())))
      ? null
      : c.json({ code: 'busy', message: 'Too many sign-in attempts from this address. Try again in a few minutes.' }, 429, { 'retry-after': '600' });
  const bad = (c: Context, message: string) => c.json({ code: 'invalid', message }, 400);
  if (!env.identity && !env.key) {
    // Both ways are named, and `ways` answers too, so that a desktop of either kind says the same (review W5S1-09).
    const off = (c: Context) => c.json({ code: 'sign-in-not-configured', message: 'This server has no way to sign in set up: neither a sign-in provider nor sign-in with a computer’s key. Ask the group’s administrator to set one up, as the setup guide says.' }, 503);
    // Every identity route says so, signed-in ones too: without a provider there are no sessions.
    for (const p of ['/v1/identity/challenge', '/v1/session', '/v1/session/refresh', '/v1/session/end', '/v1/devices/:id/revoke']) app.post(p, off);
    app.get('/v1/me', off);
    app.get('/v1/identity/providers', off);
    app.get('/v1/identity/ways', off);
    return { auth: async (c) => off(c), revokedDevice: async () => null };
  }
  const s = sessions(env.db, env.identity ?? null, env.now, { origin: env.origin, keys: env.keys, ...(env.identityLimiter ? { identityLimiter: env.identityLimiter } : {}), ...(env.key ? { key: env.key } : {}) });
  const auth = requireAuth(s);
  const who = (c: Context) => c.get('auth' as never) as Auth;

  // Public by design: every sign-in page address shows both values.
  const providers = (env.identity?.issuers ?? []).map(({ issuer, clientId }) => ({ issuer, clientId }));
  // How people sign in here (ADR 0052 §6): a desktop offers only these.
  const signIn = [...(env.identity ? ['provider'] : []), ...(env.key ? ['key'] : [])];
  // Its answer stays as rc.2 desktops read it. A server without a provider says so, and why, in a refusal they show,
  // since a list with no provider would be "not understood" there (ADR52S-06). New desktops ask `/v1/identity/ways`.
  app.get('/v1/identity/providers', (c) =>
    env.identity ? c.json({ providers }) : c.json({ code: 'key-sign-in', message: 'This group’s server signs in with each computer’s own key. Update ResearchBase to join it.' }, 409));
  app.get('/v1/identity/ways', (c) => c.json({ providers, signIn }));
  // The server proves its key for the address the desktop connects to, before the desktop signs or sends anything
  // (ADR52R-04): a server that relays another's answers cannot, because the proof names its own configured origin.
  app.post('/v1/identity/prove', async (c) => {
    const busy = await limited(c);
    if (busy) return busy;
    const body = await jsonBody(c);
    const value = body?.value;
    if (typeof value !== 'string' || !B64URL_32.test(value)) return bad(c, 'Send a random value of 32 bytes in base64url.');
    return c.json({ origin: env.origin, signature: await env.keys.sign(serverProofText(env.origin, value)) });
  });
  app.post('/v1/identity/challenge', async (c) => {
    const busy = await limited(c);
    if (busy) return busy;
    try {
      return c.json(await s.challenge());
    } catch (e) {
      return answer(c, e);
    }
  });
  app.post('/v1/session', async (c) => {
    const busy = await limited(c);
    if (busy) return busy;
    const body = await jsonBody(c);
    const challenge = text(body?.challenge, CHALLENGE_MAX);
    if (body?.key !== undefined) {
      const key = body.key as Record<string, unknown> | null;
      const reason = reasonOf(body.reason);
      if (!key || typeof key !== 'object' || typeof key.publicKey !== 'string' || typeof key.signature !== 'string' || !challenge || typeof body.deviceName !== 'string' || reason === null
        || (body.name !== undefined && typeof body.name !== 'string') || (body.lastSession !== undefined && typeof body.lastSession !== 'string')) {
        return bad(c, 'Send the key, its signature, the challenge, a device name, and at most one reason.');
      }
      try {
        const done = await s.signInWithKey({
          publicKey: key.publicKey, signature: key.signature, challenge, deviceName: body.deviceName,
          ...(reason ? { reason } : {}), ...(typeof body.name === 'string' ? { name: body.name } : {}), ...(typeof body.lastSession === 'string' ? { lastSession: body.lastSession } : {}),
        });
        return c.json(done, 201);
      } catch (e) {
        return answer(c, e);
      }
    }
    const idToken = text(body?.idToken, TOKEN_MAX);
    if (!idToken || !challenge || typeof body?.deviceName !== 'string') return bad(c, 'Send an ID token, its challenge and a device name.');
    try {
      return c.json(await s.signIn(idToken, challenge, body.deviceName), 201);
    } catch (e) {
      return answer(c, e);
    }
  });
  // Only failed refreshes count against the client's address, and a valid refresh token is always accepted, so junk
  // sent from a shared address does not stop the devices there (review M15-04). Past the limit, a failure is answered
  // with 429: not a sign-out; the client keeps its refresh token and tries again later.
  app.post('/v1/session/refresh', async (c) => {
    const key = env.clientKey(c);
    const failed = async (res: Response) =>
      (await env.refreshFailures.take(key, Date.parse(env.now())))
        ? res
        : c.json({ code: 'busy', message: 'Too many failed attempts from this address. Try again in a few minutes.' }, 429, { 'retry-after': '600' });
    const body = await jsonBody(c);
    const refreshToken = text(body?.refreshToken, TOKEN_MAX);
    if (!refreshToken) return failed(bad(c, 'Send a refresh token.'));
    try {
      // Past the allowance of failures, a refusal is still answered but no longer audited: nothing else bounds the
      // rows a revoked device's kept token could add (review M16-04). A valid token is refreshed either way.
      const audited = await env.refreshFailures.allowed(key, Date.parse(env.now()));
      return c.json(await s.refresh(refreshToken, { audit: audited }));
    } catch (e) {
      const res = answer(c, e);
      return e instanceof AuthError ? failed(res) : res;
    }
  });
  app.post('/v1/session/end', auth, async (c) => {
    await s.end(who(c));
    return c.body(null, 204);
  });
  app.get('/v1/me', auth, async (c) => c.json(await s.me(who(c))));
  app.post('/v1/devices/:id/revoke', auth, async (c) => {
    try {
      await s.revokeDevice(who(c), c.req.param('id'));
      return c.body(null, 204);
    } catch (e) {
      return answer(c, e);
    }
  });
  return { auth, revokedDevice: (token) => s.revokedDevice(token) };
}
