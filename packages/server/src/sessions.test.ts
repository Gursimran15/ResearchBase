import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { openServer } from './bootstrap';
import { generateKeys, type ServerKeys } from './keys';
import { serve } from '@hono/node-server';
import { nodeClientKey } from './node/clientKey';
import { memoryRateLimiter, REFRESH_FAILURE_RULE, SIGN_IN_RULE, type RateRule } from './rateLimit';
import { ACCESS_TTL_S, boundNonce, CHALLENGE_TTL_S, FRESH_SIGN_IN_S, publicOrigin, REFRESH_TTL_S, REVOKED_RETENTION_S, SESSION_MAX_S, tokenHash } from './sessions';
import { CLOCK_TOLERANCE_S, DISCOVERY_TTL_MS, ID_TOKEN_MAX_AGE_S, IdentityError, issuerProblem, oidcVerifier, ProviderUnavailableError, type IdentityVerifier } from './identity';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp } from './testing/idp';
import { listenOnLoopback } from '../../core/src/net/loopback';

/**
 * Sign-in, sessions and devices against a real OpenID provider on this computer (docs/V02_PLAN.md, increment 2):
 * the ID tokens are issued by oidc-provider through the code flow with PKCE, never made up by the test.
 */
let idp: TestIdp;
let keys: ServerKeys;
let dir: string;
let db: SqliteDb;
let offsetMs = 0;
let app: Hono;
const extra: SqliteDb[] = [];
const extraDb = (name: string) => {
  const d = new SqliteDb(path.join(dir, name));
  extra.push(d);
  return d;
};
const now = () => new Date(Date.now() + offsetMs).toISOString();

/** The address desktops use for the server under test; sign-ins are bound to it (review M14-01). */
const ORIGIN = 'https://rb.example.org';

/** The server as openServer builds it, with a test's provider, limits, origin, key and client key. */
async function server(
  d: SqliteDb,
  identity: IdentityVerifier | undefined,
  o: { limit?: RateRule; refresh?: RateRule; perIdentity?: RateRule; origin?: string; keys?: ServerKeys } = {},
) {
  const opened = await openServer({
    db: d, blobs: new FileBlobs(path.join(dir, `files-${extra.length}`)), keys: o.keys ?? keys, now, ...(identity ? { identity } : {}),
    origin: o.origin ?? ORIGIN,
    limiter: memoryRateLimiter(o.limit ?? { limit: 1_000, windowMs: SIGN_IN_RULE.windowMs }),
    refreshFailures: memoryRateLimiter(o.refresh ?? { limit: 1_000, windowMs: REFRESH_FAILURE_RULE.windowMs }),
    ...(o.perIdentity ? { identityLimiter: memoryRateLimiter(o.perIdentity) } : {}),
    clientKey: (c) => c.req.header('x-test-client') ?? 'local',
  });
  return opened.app;
}

beforeAll(async () => {
  idp = await startTestIdp({ clients: [DESKTOP_CLIENT_ID, 'another-app'] });
  keys = (await generateKeys()).keys;
});
afterAll(async () => {
  await idp.close();
});
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-sessions-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  offsetMs = 0;
  app = await server(db, oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]));
});
afterEach(() => {
  db.close();
  for (const d of extra.splice(0)) d.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const post = (url: string, body?: unknown, token?: string) =>
  app.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const get = (url: string, token?: string) => app.request(url, { headers: token ? { authorization: `Bearer ${token}` } : {} });

async function challenge(on: Hono = app): Promise<string> {
  const res = await on.request('/v1/identity/challenge', { method: 'POST' });
  expect(res.status).toBe(200);
  return ((await res.json()) as { challenge: string }).challenge;
}

/** What a desktop connected to `origin` does: an ID token whose nonce binds the challenge to that origin. */
async function tokenFor(who: string, ch: string, o: { origin?: string; clientId?: string } = {}): Promise<string> {
  return (await idp.signIn(who, { nonce: await boundNonce(ch, o.origin ?? ORIGIN), ...(o.clientId ? { clientId: o.clientId } : {}) })).idToken;
}

interface SignedIn { accessToken: string; refreshToken: string; deviceId: string; accountId: string }

async function signIn(who = 'ada', deviceName = 'Laptop'): Promise<SignedIn> {
  const ch = await challenge();
  const res = await post('/v1/session', { idToken: await tokenFor(who, ch), challenge: ch, deviceName });
  expect(res.status).toBe(201);
  return (await res.json()) as SignedIn;
}

describe('sign-in', () => {
  it('signs in with an ID token for a challenge the server issued, and knows the account by issuer and subject', async () => {
    const a = await signIn('ada', 'Laptop');
    const me = await get('/v1/me', a.accessToken);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      account: { id: a.accountId, issuer: idp.issuer, email: 'ada@example.org', emailVerified: true, name: 'Ada Test' },
      deviceId: a.deviceId,
      devices: [{ id: a.deviceId, name: 'Laptop', current: true, revokedAt: null }],
    });
    // A second sign-in is a second device of the same account.
    const b = await signIn('ada', 'Desktop');
    expect(b.accountId).toBe(a.accountId);
    expect(b.deviceId).not.toBe(a.deviceId);
    const ben = await signIn('ben');
    expect(ben.accountId).not.toBe(a.accountId);
  });

  it('accepts an ID token once: a second presentation, even at the same time, is refused', async () => {
    const ch = await challenge();
    const idToken = await tokenFor('ada', ch);
    const [r1, r2] = await Promise.all([post('/v1/session', { idToken, challenge: ch, deviceName: 'One' }), post('/v1/session', { idToken, challenge: ch, deviceName: 'Two' })]);
    expect([r1.status, r2.status].sort()).toEqual([201, 401]);
    const again = await post('/v1/session', { idToken, challenge: ch, deviceName: 'Three' });
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual({ code: 'sign-in-failed', message: 'Sign-in could not be verified. Sign in again.' });
  });

  it('refuses a nonce not bound to its challenge, a challenge the server did not sign, and an expired one', async () => {
    const ch = await challenge();
    const { idToken } = await idp.signIn('ada', { nonce: 'made-up-by-the-client-0123456789' });
    expect((await post('/v1/session', { idToken, challenge: ch, deviceName: 'X' })).status).toBe(401);
    // The challenge itself, unhashed, as the nonce: not bound to an origin.
    expect((await post('/v1/session', { idToken: (await idp.signIn('ada', { nonce: ch })).idToken, challenge: ch, deviceName: 'X' })).status).toBe(401);
    // A challenge of the right form that this server did not sign, or signed and then changed.
    const [exp, r, sig] = ch.split('.') as [string, string, string];
    for (const forged of [`${exp}.${'A'.repeat(43)}.${sig}`, `${Number(exp) + 60}.${r}.${sig}`, `${exp}.${r}.${'A'.repeat(86)}`, 'nonsense']) {
      expect((await post('/v1/session', { idToken: await tokenFor('ada', forged), challenge: forged, deviceName: 'X' })).status).toBe(401);
    }
    const late = await challenge();
    const lateToken = await tokenFor('ada', late);
    offsetMs = (CHALLENGE_TTL_S + 1) * 1000;
    expect((await post('/v1/session', { idToken: lateToken, challenge: late, deviceName: 'X' })).status).toBe(401);
    // None of these used the first challenge.
    offsetMs = 0;
    expect((await post('/v1/session', { idToken: await tokenFor('ada', ch), challenge: ch, deviceName: 'X' })).status).toBe(201);
  });

  it('refuses a token a relaying server obtained with another server’s challenge, and leaves that challenge unused (review M14-01)', async () => {
    // Server B, with its own key and address, trusting the same provider and client as A (the test's main server).
    const bDb = extraDb('b.sqlite');
    const b = await server(bDb, oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), { origin: 'https://b.example.org', keys: (await generateKeys()).keys });
    const toB = (body: unknown) => b.request('/v1/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const chB = await challenge(b);
    // A hands B's challenge to a desktop connected to A; the desktop binds it to A's address.
    const relayed = await tokenFor('ada', chB, { origin: ORIGIN });
    expect((await toB({ idToken: relayed, challenge: chB, deviceName: 'Relayed' })).status).toBe(401);
    // B refused it for its nonce, the binding to B's address (review M15-04).
    expect(await bDb.all("SELECT outcome FROM audit WHERE action = 'sign-in'")).toEqual([{ outcome: 'refused:nonce' }]);
    // Nor does A take B's challenge as its own: A did not sign it.
    expect((await post('/v1/session', { idToken: relayed, challenge: chB, deviceName: 'Relayed' })).status).toBe(401);
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'sign-in'")).toEqual([{ outcome: 'refused:challenge' }]);
    // B's challenge is still good for a desktop that addressed B.
    const own = await tokenFor('ada', chB, { origin: 'https://b.example.org' });
    expect((await toB({ idToken: own, challenge: chB, deviceName: 'Laptop' })).status).toBe(201);
  });

  it('tells a desktop that used another loopback name of this server which address to use (review M15-04)', async () => {
    const local = await server(extraDb('loopback.sqlite'), oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), { origin: 'http://127.0.0.1:8787' });
    const to = (body: unknown) => local.request('/v1/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const ch = await challenge(local);
    const viaLocalhost = await to({ idToken: await tokenFor('ada', ch, { origin: 'http://localhost:8787' }), challenge: ch, deviceName: 'Laptop' });
    expect([viaLocalhost.status, await viaLocalhost.json()]).toEqual([401, { code: 'wrong-address', message: 'Connect to this server at http://127.0.0.1:8787.' }]);
    // Another port, or another host, is not this server: the plain refusal.
    const ch2 = await challenge(local);
    const otherPort = await to({ idToken: await tokenFor('ada', ch2, { origin: 'http://localhost:9999' }), challenge: ch2, deviceName: 'Laptop' });
    expect([otherPort.status, ((await otherPort.json()) as { code: string }).code]).toEqual([401, 'sign-in-failed']);
    // The challenge stayed unused: the right address signs in with it.
    expect((await to({ idToken: await tokenFor('ada', ch, { origin: 'http://127.0.0.1:8787' }), challenge: ch, deviceName: 'Laptop' })).status).toBe(201);
  });

  it('accepts as its public address an origin only: https, or http on this computer (review M15-04)', () => {
    expect(['https://rb.example.org', 'https://rb.example.org/', 'https://RB.example.org:8443', 'http://127.0.0.1:8787', 'http://localhost:3000', 'http://[::1]:8787'].map(publicOrigin)).toEqual([
      'https://rb.example.org', 'https://rb.example.org', 'https://rb.example.org:8443', 'http://127.0.0.1:8787', 'http://localhost:3000', 'http://[::1]:8787',
    ]);
    for (const bad of ['http://rb.example.org', 'http://10.0.0.5:8787', 'https://rb.example.org/researchbase', 'https://rb.example.org/?x=1', 'https://rb.example.org/#a', 'https://u:p@rb.example.org', 'http://127.0.0.1:0', 'ftp://rb.example.org', 'rb.example.org']) {
      expect(() => publicOrigin(bad), bad).toThrow();
    }
  });

  it('asking for challenges stores nothing, so no number of them fills a table (review M14-02)', async () => {
    for (let i = 0; i < 50; i++) await challenge();
    expect(await db.all('SELECT * FROM sign_in_challenge')).toEqual([]);
    await signIn();
    expect(await db.all('SELECT * FROM sign_in_challenge')).toHaveLength(1);
  });

  it('refuses a token for another application through the route, without consuming the challenge', async () => {
    const ch = await challenge();
    expect((await post('/v1/session', { idToken: await tokenFor('ada', ch, { clientId: 'another-app' }), challenge: ch, deviceName: 'X' })).status).toBe(401);
    expect((await post('/v1/session', { idToken: await tokenFor('ada', ch), challenge: ch, deviceName: 'X' })).status).toBe(201);
  });

  it('records refusals in the audit log without the token', async () => {
    const ch = await challenge();
    const { idToken } = await idp.signIn('ada', { nonce: 'not-issued-by-the-server-000000' });
    await post('/v1/session', { idToken, challenge: ch, deviceName: 'X' });
    const rows = await db.all<{ action: string; outcome: string; target: string | null; actor: string | null }>('SELECT action, outcome, target, actor FROM audit');
    expect(rows).toEqual([{ action: 'sign-in', outcome: 'refused:nonce', target: null, actor: null }]);
    const all = JSON.stringify(await db.all('SELECT * FROM audit'));
    expect(all).not.toContain(idToken.slice(0, 40));
  });

  it('checks the request: a device name is required and cut to 80 characters; bad bodies are refused', async () => {
    const ch = await challenge();
    const idToken = await tokenFor('ada', ch);
    expect((await post('/v1/session', { idToken, challenge: ch, deviceName: '  ' })).status).toBe(400);
    expect((await post('/v1/session', { idToken, challenge: ch })).status).toBe(400);
    expect((await post('/v1/session', { idToken, deviceName: 'X' })).status).toBe(400);
    expect((await post('/v1/session', { idToken, challenge: 'c'.repeat(300), deviceName: 'X' })).status).toBe(400);
    expect((await app.request('/v1/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' })).status).toBe(400);
    expect((await post('/v1/session', { idToken: 'x'.repeat(20_000), challenge: ch, deviceName: 'X' })).status).toBe(400);
    // The refused requests did not consume the challenge.
    const res = await post('/v1/session', { idToken, challenge: ch, deviceName: 'D'.repeat(200) });
    expect(res.status).toBe(201);
    const me = (await (await get('/v1/me', ((await res.json()) as SignedIn).accessToken)).json()) as { devices: { name: string }[] };
    expect(me.devices[0]!.name).toBe('D'.repeat(80));
  });
});

describe('the ID token verifier', () => {
  const reason = async (p: Promise<unknown>) => {
    try {
      await p;
      return 'accepted';
    } catch (e) {
      return e instanceof IdentityError ? e.reason : `other:${String(e)}`;
    }
  };
  const verifier = () => oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]);

  it('accepts a fresh token for this application and gives its claims', async () => {
    const { idToken, nonce } = await idp.signIn('cyd');
    expect(await verifier().verify(idToken, Date.now())).toMatchObject({ issuer: idp.issuer, subject: 'cyd', email: 'cyd@example.org', emailVerified: true, name: 'Cyd Test', nonce });
  });

  it('refuses each kind of bad token with its own reason', async () => {
    const v = verifier();
    const other = await idp.signIn('ada', { clientId: 'another-app' });
    expect(await reason(v.verify(other.idToken, Date.now()))).toBe('invalid:ERR_JWT_CLAIM_VALIDATION_FAILED');
    const { idToken } = await idp.signIn('ada');
    expect(await reason(v.verify(idToken, Date.now() + (ID_TOKEN_MAX_AGE_S + CLOCK_TOLERANCE_S + 5) * 1000))).toMatch(/^invalid:ERR_JWT_(EXPIRED|CLAIM_VALIDATION_FAILED)$/);
    expect(await reason(v.verify(idToken, Date.now() - (CLOCK_TOLERANCE_S + 120) * 1000))).toBe('invalid:ERR_JWT_CLAIM_VALIDATION_FAILED');
    const [h, p, s] = idToken.split('.');
    const payload = JSON.parse(Buffer.from(p!, 'base64url').toString()) as Record<string, unknown>;
    const altered = [h, Buffer.from(JSON.stringify({ ...payload, sub: 'ben' })).toString('base64url'), s].join('.');
    expect(await reason(v.verify(altered, Date.now()))).toBe('invalid:ERR_JWS_SIGNATURE_VERIFICATION_FAILED');
    const unsigned = [Buffer.from('{"alg":"none"}').toString('base64url'), p, ''].join('.');
    expect(await reason(v.verify(unsigned, Date.now()))).toBe('invalid:ERR_JOSE_ALG_NOT_ALLOWED');
    expect(await reason(v.verify('not a token', Date.now()))).toBe('malformed');
    const strict = oidcVerifier([{ issuer: 'https://login.example.org', clientId: DESKTOP_CLIENT_ID }]);
    expect(await reason(strict.verify(idToken, Date.now()))).toBe('untrusted-issuer');
    // The same token is still good: no refusal changed anything.
    expect(await reason(v.verify(idToken, Date.now()))).toBe('accepted');
  });

  it('refuses an issuer whose discovery names another issuer, or keys over plain HTTP elsewhere than this computer', async () => {
    const http = await import('node:http');
    const server = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      if (req.url === '/a/.well-known/openid-configuration') res.end(JSON.stringify({ issuer: 'http://elsewhere.example', jwks_uri: `${base}/jwks` }));
      else if (req.url === '/b/.well-known/openid-configuration') res.end(JSON.stringify({ issuer: `${base}/b`, jwks_uri: 'http://keys.example.org/jwks' }));
      else { res.statusCode = 404; res.end('{}'); }
    });
    await listenOnLoopback(server);
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const fake = (iss: string) => [Buffer.from('{"alg":"ES256"}').toString('base64url'), Buffer.from(JSON.stringify({ iss })).toString('base64url'), 'x'].join('.');
      expect(await reason(oidcVerifier([{ issuer: `${base}/a`, clientId: 'c' }]).verify(fake(`${base}/a`), Date.now()))).toBe('discovery-mismatch');
      expect(await reason(oidcVerifier([{ issuer: `${base}/b`, clientId: 'c' }]).verify(fake(`${base}/b`), Date.now()))).toBe('jwks-insecure');
      expect(await reason(oidcVerifier([{ issuer: `${base}/c`, clientId: 'c' }]).verify(fake(`${base}/c`), Date.now()))).toBe('provider-unreachable:discovery-404');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('the verifier and its provider (review M14-03)', () => {
  const reason = async (p: Promise<unknown>) => {
    try {
      await p;
      return 'accepted';
    } catch (e) {
      return e instanceof ProviderUnavailableError ? `unavailable:${e.reason}` : e instanceof IdentityError ? e.reason : `other:${String(e)}`;
    }
  };
  const fake = (iss: string) => [Buffer.from('{"alg":"ES256"}').toString('base64url'), Buffer.from(JSON.stringify({ iss })).toString('base64url'), 'x'].join('.');

  it('refuses at once an issuer over plain HTTP elsewhere than this computer, or with a query, without any request', () => {
    expect(issuerProblem('http://idp.example.org')).toMatch(/must use https:/);
    expect(issuerProblem('https://idp.example.org?x=1')).toMatch(/must not carry/);
    expect(issuerProblem('not a url')).toMatch(/not a URL/);
    expect(issuerProblem('https://idp.example.org')).toBeNull();
    expect(issuerProblem('http://127.0.0.1:9000/x')).toBeNull();
    // Construction throws, before any network use.
    expect(() => oidcVerifier([{ issuer: 'http://idp.example.org', clientId: DESKTOP_CLIENT_ID }])).toThrow(/must use https:/);
    expect(() => oidcVerifier([{ issuer: 'https://idp.example.org', clientId: ' ' }])).toThrow(/client identifier/);
  });

  it('gives up on a discovery that never answers or is too large, and reports a stopped provider as unavailable', async () => {
    const http = await import('node:http');
    const held: import('node:http').ServerResponse[] = [];
    const server = http.createServer((req, res) => {
      if (req.url === '/slow/.well-known/openid-configuration') { held.push(res); return; }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ issuer: 'x', pad: 'y'.repeat(100_000) }));
    });
    await listenOnLoopback(server);
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const started = Date.now();
      expect(await reason(oidcVerifier([{ issuer: `${base}/slow`, clientId: 'c' }], { discoveryTimeoutMs: 300 }).verify(fake(`${base}/slow`), Date.now()))).toBe('unavailable:provider-unreachable:timeout');
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await reason(oidcVerifier([{ issuer: `${base}/big`, clientId: 'c' }]).verify(fake(`${base}/big`), Date.now()))).toBe('unavailable:provider-unreachable:discovery-too-large');
    } finally {
      for (const r of held) r.destroy();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
    // Nothing listens on this port any more.
    expect(await reason(oidcVerifier([{ issuer: base, clientId: 'c' }]).verify(fake(base), Date.now()))).toBe('unavailable:provider-unreachable:network');
  });

  it('answers a sign-in with 503 when the provider cannot be reached, and audits why', async () => {
    const http = await import('node:http');
    const closed = http.createServer();
    await listenOnLoopback(closed);
    const issuer = `http://127.0.0.1:${(closed.address() as { port: number }).port}`;
    await new Promise<void>((r) => closed.close(() => r()));
    const d = extraDb('down.sqlite');
    const down = await server(d, oidcVerifier([{ issuer, clientId: DESKTOP_CLIENT_ID }]));
    const ch = await challenge(down);
    const res = await down.request('/v1/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken: fake(issuer), challenge: ch, deviceName: 'X' }) });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ code: 'provider-unavailable', message: 'The sign-in provider could not be reached. Try again in a few minutes.' });
    expect(await d.all("SELECT outcome FROM audit WHERE action = 'sign-in'")).toEqual([{ outcome: 'refused:provider-unreachable:network' }]);
  });

  it('reads the discovery document again after it has been kept an hour', async () => {
    const http = await import('node:http');
    let discoveries = 0;
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      res.setHeader('content-type', 'application/json');
      if (req.url === '/.well-known/openid-configuration') { discoveries++; res.end(JSON.stringify({ issuer: base, jwks_uri: `${base}/jwks` })); }
      else res.end(JSON.stringify({ keys: [] }));
    });
    await listenOnLoopback(server);
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      let clock = Date.now();
      const v = oidcVerifier([{ issuer: base, clientId: 'c' }], { nowMs: () => clock });
      // No key matches: the discovery succeeded and is kept.
      expect(await reason(v.verify(fake(base), Date.now()))).toBe('invalid:ERR_JWKS_NO_MATCHING_KEY');
      expect(await reason(v.verify(fake(base), Date.now()))).toBe('invalid:ERR_JWKS_NO_MATCHING_KEY');
      expect(discoveries).toBe(1);
      clock += DISCOVERY_TTL_MS + 1;
      await reason(v.verify(fake(base), Date.now()));
      expect(discoveries).toBe(2);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  /**
   * A provider on this computer that holds its own signing key, so a test can issue the tokens a real provider
   * would not (no nonce, an azp) and change its key. Discovery and keys are served as a provider serves them.
   */
  async function keyedProvider() {
    const jose = await import('jose');
    const http = await import('node:http');
    let current = await jose.generateKeyPair('ES256');
    let kid = 'k1';
    const published = async () => ({ ...(await jose.exportJWK(current.publicKey)), kid, alg: 'ES256', use: 'sig' });
    const server = http.createServer(async (req, res) => {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      res.setHeader('content-type', 'application/json');
      if (req.url === '/.well-known/openid-configuration') res.end(JSON.stringify({ issuer: base, jwks_uri: `${base}/jwks` }));
      else res.end(JSON.stringify({ keys: [await published()] }));
    });
    await listenOnLoopback(server);
    const issuer = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    return {
      issuer,
      sign: (claims: Record<string, unknown>) =>
        new jose.SignJWT({ sub: 'ada', ...claims }).setProtectedHeader({ alg: 'ES256', kid }).setIssuer(issuer).setAudience((claims.aud as string | string[]) ?? 'c').setIssuedAt().setExpirationTime('5m').sign(current.privateKey),
      rotate: async () => {
        current = await jose.generateKeyPair('ES256');
        kid = `k${Number(kid.slice(1)) + 1}`;
      },
      close: async () => {
        server.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
      },
    };
  }

  it('refuses a token without a nonce, checks azp whenever present, and requires it with several audiences (review M14-10)', async () => {
    const p = await keyedProvider();
    try {
      const v = oidcVerifier([{ issuer: p.issuer, clientId: 'c' }]);
      expect(await reason(v.verify(await p.sign({ nonce: 'n' }), Date.now()))).toBe('accepted');
      expect(await reason(v.verify(await p.sign({}), Date.now()))).toBe('invalid:ERR_JWT_CLAIM_VALIDATION_FAILED');
      expect(await reason(v.verify(await p.sign({ nonce: 'n', azp: 'c' }), Date.now()))).toBe('accepted');
      expect(await reason(v.verify(await p.sign({ nonce: 'n', azp: 'another-app' }), Date.now()))).toBe('azp');
      expect(await reason(v.verify(await p.sign({ nonce: 'n', aud: ['c', 'another-app'] }), Date.now()))).toBe('azp');
      expect(await reason(v.verify(await p.sign({ nonce: 'n', aud: ['c', 'another-app'], azp: 'c' }), Date.now()))).toBe('accepted');
    } finally {
      await p.close();
    }
  });

  it('reads when the provider authenticated the person, and nothing else as that (review M15-03)', async () => {
    const p = await keyedProvider();
    try {
      const v = oidcVerifier([{ issuer: p.issuer, clientId: 'c' }]);
      const at = Math.floor(Date.now() / 1000) - 30;
      expect((await v.verify(await p.sign({ nonce: 'n', auth_time: at }), Date.now())).authTime).toBe(at);
      expect((await v.verify(await p.sign({ nonce: 'n', auth_time: at + 0.7 }), Date.now())).authTime).toBe(at);
      for (const bad of [undefined, String(at), null, [at]]) expect((await v.verify(await p.sign({ nonce: 'n', auth_time: bad }), Date.now())).authTime).toBeNull();
    } finally {
      await p.close();
    }
  });

  it('accepts tokens signed with a provider’s new key without a restart (review M14-10)', async () => {
    const p = await keyedProvider();
    try {
      const v = oidcVerifier([{ issuer: p.issuer, clientId: 'c' }]);
      expect(await reason(v.verify(await p.sign({ nonce: 'n' }), Date.now()))).toBe('accepted');
      await p.rotate();
      // jose reads the key set again for a key identifier it does not know (after its 30-second cooldown).
      const realNow = Date.now;
      Date.now = () => realNow() + 31_000;
      try {
        expect(await reason(v.verify(await p.sign({ nonce: 'n' }), Date.now()))).toBe('accepted');
      } finally {
        Date.now = realNow;
      }
    } finally {
      await p.close();
    }
  });

  it('accepts tokens of two trusted issuers, each only with its own client', async () => {
    const second = await startTestIdp({ clients: [DESKTOP_CLIENT_ID, 'other-desktop'] });
    try {
      const v = oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }, { issuer: second.issuer, clientId: 'other-desktop' }]);
      expect(await reason(v.verify((await idp.signIn('ada')).idToken, Date.now()))).toBe('accepted');
      expect(await reason(v.verify((await second.signIn('ada', { clientId: 'other-desktop' })).idToken, Date.now()))).toBe('accepted');
      expect(await reason(v.verify((await second.signIn('ada')).idToken, Date.now()))).toBe('invalid:ERR_JWT_CLAIM_VALIDATION_FAILED');
    } finally {
      await second.close();
    }
  });
});

describe('sessions', () => {
  it('stores only hashes of tokens', async () => {
    const a = await signIn();
    const rows = await db.all<{ hash: string }>('SELECT hash FROM token');
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.hash).sort()).toEqual([await tokenHash(a.accessToken), await tokenHash(a.refreshToken)].sort());
    expect(JSON.stringify(await db.all('SELECT * FROM token'))).not.toContain(a.accessToken);
  });

  it('refuses requests without a valid access token, and an expired one', async () => {
    const a = await signIn();
    for (const h of [undefined, 'Bearer', 'Bearer short', `Basic ${a.accessToken}`, `Bearer ${a.refreshToken}`]) {
      const res = await app.request('/v1/me', { headers: h ? { authorization: h } : {} });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
    }
    offsetMs = (ACCESS_TTL_S + 1) * 1000;
    expect((await get('/v1/me', a.accessToken)).status).toBe(401);
  });

  it('rotates the refresh token, and ends the session when a used one is presented again', async () => {
    const a = await signIn();
    const r1 = await post('/v1/session/refresh', { refreshToken: a.refreshToken });
    expect(r1.status).toBe(200);
    const t1 = (await r1.json()) as SignedIn;
    expect(t1.refreshToken).not.toBe(a.refreshToken);
    expect((await get('/v1/me', a.accessToken)).status).toBe(401);
    expect((await get('/v1/me', t1.accessToken)).status).toBe(200);
    // The old refresh token again: someone else holds a copy. The whole session ends.
    expect((await post('/v1/session/refresh', { refreshToken: a.refreshToken })).status).toBe(401);
    expect((await get('/v1/me', t1.accessToken)).status).toBe(401);
    expect((await post('/v1/session/refresh', { refreshToken: t1.refreshToken })).status).toBe(401);
    expect(await db.all("SELECT action, outcome FROM audit WHERE action = 'refresh-reuse'")).toEqual([{ action: 'refresh-reuse', outcome: 'session-ended' }]);
  });

  it('gives at most one of two simultaneous refreshes new tokens, and then none works', async () => {
    const a = await signIn();
    const results = await Promise.all([1, 2].map(() => post('/v1/session/refresh', { refreshToken: a.refreshToken })));
    expect(results.filter((r) => r.status === 200).length).toBeLessThanOrEqual(1);
    for (const r of results.filter((x) => x.status === 200)) {
      const t = (await r.json()) as SignedIn;
      expect((await get('/v1/me', t.accessToken)).status).toBe(401);
    }
  });

  it('refuses an expired refresh token', async () => {
    const a = await signIn();
    offsetMs = 31 * 24 * 3600 * 1000;
    expect((await post('/v1/session/refresh', { refreshToken: a.refreshToken })).status).toBe(401);
  });

  it('signs out: the session ends, its tokens stop working, and the device is listed as signed out', async () => {
    const other = await signIn('ada', 'Desktop');
    const a = await signIn();
    expect((await post('/v1/session/end', undefined, a.accessToken)).status).toBe(204);
    expect((await get('/v1/me', a.accessToken)).status).toBe(401);
    expect((await post('/v1/session/refresh', { refreshToken: a.refreshToken })).status).toBe(401);
    const me = (await (await get('/v1/me', other.accessToken)).json()) as { devices: { id: string; signedOutAt: string | null; revokedAt: string | null }[] };
    expect(me.devices.find((d) => d.id === a.deviceId)).toMatchObject({ signedOutAt: expect.any(String), revokedAt: null });
    expect(me.devices.find((d) => d.id === other.deviceId)).toMatchObject({ signedOutAt: null });
  });

  it('refuses an access token presented as a refresh token', async () => {
    const a = await signIn();
    expect((await post('/v1/session/refresh', { refreshToken: a.accessToken })).status).toBe(401);
    expect((await get('/v1/me', a.accessToken)).status).toBe(200);
  });

  it('ends a session 90 days after its sign-in however often it was refreshed (review M14-07)', async () => {
    let t = await signIn();
    for (const day of [25, 50, 75]) {
      offsetMs = day * 24 * 3600 * 1000;
      const r = await post('/v1/session/refresh', { refreshToken: t.refreshToken });
      expect(r.status).toBe(200);
      t = { ...t, ...((await r.json()) as SignedIn) };
    }
    offsetMs = SESSION_MAX_S * 1000 + 1000;
    const late = await post('/v1/session/refresh', { refreshToken: t.refreshToken });
    expect(late.status).toBe(401);
    expect(await late.json()).toMatchObject({ code: 'session-ended' });
  });

  it('ends sessions whose refresh tokens all expired when it cleans up', async () => {
    await signIn();
    offsetMs = (REFRESH_TTL_S + 60) * 1000;
    await challenge();
    expect(await db.all('SELECT ended_reason FROM session')).toEqual([{ ended_reason: 'expired' }]);
    // Its last tokens go with it (review M15-04).
    expect(await db.all('SELECT kind FROM token')).toEqual([]);
  });
});

describe('devices', () => {
  it('lets an account revoke its own device, which ends that device’s sessions at once', async () => {
    const laptop = await signIn('ada', 'Laptop');
    const lost = await signIn('ada', 'Lost phone');
    expect((await post(`/v1/devices/${lost.deviceId}/revoke`, undefined, laptop.accessToken)).status).toBe(204);
    expect((await get('/v1/me', lost.accessToken)).status).toBe(401);
    expect((await post('/v1/session/refresh', { refreshToken: lost.refreshToken })).status).toBe(401);
    const me = (await (await get('/v1/me', laptop.accessToken)).json()) as { devices: { id: string; revokedAt: string | null }[] };
    expect(me.devices.find((d) => d.id === lost.deviceId)!.revokedAt).not.toBeNull();
    expect(me.devices.find((d) => d.id === laptop.deviceId)!.revokedAt).toBeNull();
  });

  it('lets a device remove another one only soon after the provider authenticated the person; itself at any time (reviews M14-04, M15-03)', async () => {
    const laptop = await signIn('ada', 'Laptop');
    const phone = await signIn('ada', 'Phone');
    const phoneSession = (await db.all<{ id: string; auth_time: number | null }>('SELECT id, auth_time FROM session WHERE device_id = ?', [phone.deviceId]))[0]!;
    // The provider said when it authenticated the person; that is kept with the session.
    expect(Math.abs(phoneSession.auth_time! - Date.now() / 1000)).toBeLessThan(120);
    // Authenticated longer ago than FRESH_SIGN_IN_S, as a stolen session or a single sign-on on a stolen computer
    // would be: the phone cannot remove the laptop, though its session itself is new.
    await db.run('UPDATE session SET auth_time = auth_time - ? WHERE id = ?', [FRESH_SIGN_IN_S + CLOCK_TOLERANCE_S + 5, phoneSession.id]);
    const stale = await post(`/v1/devices/${laptop.deviceId}/revoke`, undefined, phone.accessToken);
    expect(stale.status).toBe(403);
    expect(await stale.json()).toEqual({ code: 'sign-in-again', message: 'Sign in again on this computer first, then remove the other device.' });
    // A token that does not say when (auth_time absent) is not fresh either.
    await db.run('UPDATE session SET auth_time = NULL WHERE id = ?', [phoneSession.id]);
    expect((await post(`/v1/devices/${laptop.deviceId}/revoke`, undefined, phone.accessToken)).status).toBe(403);
    // Nor one from the future, beyond the clocks' tolerance.
    await db.run('UPDATE session SET auth_time = ? WHERE id = ?', [Math.floor(Date.now() / 1000) + CLOCK_TOLERANCE_S + 60, phoneSession.id]);
    expect((await post(`/v1/devices/${laptop.deviceId}/revoke`, undefined, phone.accessToken)).status).toBe(403);
    expect((await get('/v1/me', laptop.accessToken)).status).toBe(200);
    // A fresh sign-in may; and a device may always remove itself, twice without harm.
    const fresh = await signIn('ada', 'Laptop again');
    expect((await post(`/v1/devices/${phone.deviceId}/revoke`, undefined, fresh.accessToken)).status).toBe(204);
    expect((await post(`/v1/devices/${laptop.deviceId}/revoke`, undefined, laptop.accessToken)).status).toBe(204);
    expect((await post(`/v1/devices/${laptop.deviceId}/revoke`, undefined, fresh.accessToken)).status).toBe(204);
    expect((await get('/v1/me', laptop.accessToken)).status).toBe(401);
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'revoke-device' ORDER BY seq")).toEqual([
      { outcome: 'refused:not-fresh' }, { outcome: 'refused:no-auth-time' }, { outcome: 'refused:not-fresh' }, { outcome: 'ok' }, { outcome: 'ok' }, { outcome: 'ok' },
    ]);
  });

  it('a refresh racing a revocation leaves the device with no working token', async () => {
    const laptop = await signIn('ada', 'Laptop');
    const lost = await signIn('ada', 'Lost phone');
    const [refreshed] = await Promise.all([
      post('/v1/session/refresh', { refreshToken: lost.refreshToken }),
      post(`/v1/devices/${lost.deviceId}/revoke`, undefined, laptop.accessToken),
    ]);
    if (refreshed.status === 200) {
      const t = (await refreshed.json()) as SignedIn;
      expect((await get('/v1/me', t.accessToken)).status).toBe(401);
      expect((await post('/v1/session/refresh', { refreshToken: t.refreshToken })).status).toBe(401);
    }
    expect((await get('/v1/me', lost.accessToken)).status).toBe(401);
  });

  it('does not find another account’s device', async () => {
    const ada = await signIn('ada');
    const ben = await signIn('ben');
    const res = await post(`/v1/devices/${ben.deviceId}/revoke`, undefined, ada.accessToken);
    expect(res.status).toBe(404);
    expect((await get('/v1/me', ben.accessToken)).status).toBe(200);
    expect((await post('/v1/devices/no-such-device/revoke', undefined, ada.accessToken)).status).toBe(404);
  });
});

describe('revoked devices and limits', () => {
  it('tells a revoked device that it was revoked for as long as its hashes are kept, then forgets them', async () => {
    const laptop = await signIn('ada', 'Laptop');
    const lost = await signIn('ada', 'Lost phone');
    expect((await post(`/v1/devices/${lost.deviceId}/revoke`, undefined, laptop.accessToken)).status).toBe(204);
    const told = await post('/v1/session/refresh', { refreshToken: lost.refreshToken });
    expect(told.status).toBe(401);
    expect(await told.json()).toMatchObject({ code: 'device-revoked' });
    // Within the retention, after the refresh token's own expiry: still told.
    offsetMs = (REVOKED_RETENTION_S - 24 * 3600) * 1000;
    await post('/v1/identity/challenge'); // runs the cleanup
    expect(await (await post('/v1/session/refresh', { refreshToken: lost.refreshToken })).json()).toMatchObject({ code: 'device-revoked' });
    // After it: the hashes are removed, and the answer is an ended session.
    offsetMs = (REVOKED_RETENTION_S + 24 * 3600) * 1000;
    await post('/v1/identity/challenge');
    expect(await (await post('/v1/session/refresh', { refreshToken: lost.refreshToken })).json()).toMatchObject({ code: 'session-ended' });
    const sessionOfLost = await db.all<{ n: number }>("SELECT COUNT(*) AS n FROM token t JOIN session s ON s.id = t.session_id WHERE s.device_id = ?", [lost.deviceId]);
    expect(sessionOfLost[0]!.n).toBe(0);
  });

  it('limits unauthenticated attempts per client address, and counts other addresses apart', async () => {
    const limited = await server(extraDb('limited.sqlite'), oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), { limit: { limit: 3, windowMs: SIGN_IN_RULE.windowMs } });
    const ask = (client: string, url = '/v1/identity/challenge', body?: unknown) =>
      limited.request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-client': client }, body: body === undefined ? undefined : JSON.stringify(body) });
    expect((await ask('a')).status).toBe(200);
    expect((await ask('a', '/v1/session', { idToken: 'x', challenge: 'y', deviceName: 'y' })).status).toBe(401);
    expect((await ask('a')).status).toBe(200);
    const refused = await ask('a');
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('600');
    expect(await refused.json()).toMatchObject({ code: 'busy' });
    expect((await ask('b')).status).toBe(200);
    // The window passes.
    offsetMs = SIGN_IN_RULE.windowMs + 1000;
    expect((await ask('a')).status).toBe(200);
  });

  it('limits sign-ins per account, apart from other accounts; replays of a used pair do not count (review M15-04)', async () => {
    const d = extraDb('per-identity.sqlite');
    app = await server(d, oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), { perIdentity: { limit: 2, windowMs: 60 * 60 * 1000 } });
    const ch1 = await challenge();
    const pair = { idToken: await tokenFor('ada', ch1), challenge: ch1, deviceName: 'First' };
    expect((await post('/v1/session', pair)).status).toBe(201);
    // The same token and challenge sent again are refused as used, before the account's allowance is counted.
    for (let i = 0; i < 3; i++) expect((await post('/v1/session', pair)).status).toBe(401);
    await signIn('ada');
    const ch = await challenge();
    const refused = await post('/v1/session', { idToken: await tokenFor('ada', ch), challenge: ch, deviceName: 'Third' });
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { code: string }).code).toBe('busy');
    expect((await d.all<{ outcome: string }>("SELECT outcome FROM audit WHERE action = 'sign-in' AND outcome LIKE 'refused:%' ORDER BY seq")).map((r) => r.outcome)).toEqual([
      'refused:challenge-used', 'refused:challenge-used', 'refused:challenge-used', 'refused:identity-rate',
    ]);
    // Another account is counted apart.
    await signIn('ben');
    // The window itself is tested in rateLimit.test.ts: the provider's clock cannot be moved with the server's.
  });

  it('counts only failed refreshes: valid ones from one address always pass, failures are limited (reviews M14-02, M15-04)', async () => {
    const limited = await server(extraDb('refresh.sqlite'), oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), { limit: { limit: 3, windowMs: SIGN_IN_RULE.windowMs }, refresh: { limit: 2, windowMs: REFRESH_FAILURE_RULE.windowMs } });
    const call = (url: string, body: unknown) => limited.request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-client': 'nat' }, body: JSON.stringify(body) });
    const ch = await challenge(limited);
    let t = (await (await call('/v1/session', { idToken: await tokenFor('ada', ch), challenge: ch, deviceName: 'One' })).json()) as SignedIn;
    for (let i = 0; i < 40; i++) {
      const r = await call('/v1/session/refresh', { refreshToken: t.refreshToken });
      expect(r.status).toBe(200);
      t = { ...t, ...((await r.json()) as SignedIn) };
    }
    expect((await call('/v1/session/refresh', { refreshToken: 'wrong-token-0000000000000' })).status).toBe(401);
    expect((await call('/v1/session/refresh', {})).status).toBe(400);
    // The address has used its failures: another failure is refused for it...
    const refused = await call('/v1/session/refresh', { refreshToken: 'wrong-token-1111111111111' });
    expect([refused.status, refused.headers.get('retry-after')]).toEqual([429, '600']);
    // ...while a device there with a valid token goes on refreshing.
    for (let i = 0; i < 3; i++) {
      const r = await call('/v1/session/refresh', { refreshToken: t.refreshToken });
      expect(r.status).toBe(200);
      t = { ...t, ...((await r.json()) as SignedIn) };
    }
    // Once the window passes, failures are answered as before.
    offsetMs = REFRESH_FAILURE_RULE.windowMs + 1000;
    expect((await call('/v1/session/refresh', { refreshToken: 'wrong-token-2222222222222' })).status).toBe(401);
  });

  it('past the allowance of failures, a revoked device\u2019s refusals are answered but not audited (review M16-04)', async () => {
    const auditDb = extraDb('refresh-audit.sqlite');
    const limitedDb = () => auditDb;
    const limited = await server(auditDb, oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), { refresh: { limit: 2, windowMs: REFRESH_FAILURE_RULE.windowMs } });
    const call = (url: string, body: unknown, token?: string) =>
      limited.request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-client': 'nat', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const signInOn = async (name: string) => {
      const ch = await challenge(limited);
      return (await (await call('/v1/session', { idToken: await tokenFor('ada', ch), challenge: ch, deviceName: name })).json()) as SignedIn;
    };
    let one = await signInOn('One');
    const two = await signInOn('Two');
    const twoId = ((await (await limited.request('/v1/me', { headers: { authorization: `Bearer ${two.accessToken}` } })).json()) as { deviceId: string }).deviceId;
    expect((await call(`/v1/devices/${twoId}/revoke`, undefined, one.accessToken)).status).toBe(204);
    const rows = async () => (await limitedDb().all<{ n: number }>("SELECT COUNT(*) AS n FROM audit WHERE outcome = 'refused:device-revoked'"))[0]!.n;
    // Within the allowance, each refusal is audited...
    for (let i = 0; i < 2; i++) expect((await call('/v1/session/refresh', { refreshToken: two.refreshToken })).status).toBe(401);
    expect(await rows()).toBe(2);
    // ...past it, a loop of refusals adds no row.
    for (let i = 0; i < 50; i++) expect((await call('/v1/session/refresh', { refreshToken: two.refreshToken })).status).toBe(429);
    expect(await rows()).toBe(2);
    // A valid token from the same address is refreshed all the same.
    const used = one.refreshToken;
    const r = await call('/v1/session/refresh', { refreshToken: one.refreshToken });
    expect(r.status).toBe(200);
    one = { ...one, ...((await r.json()) as SignedIn) };
    // A used token presented again, past the allowance, ends the session and is recorded all the same: a stolen
    // token is never left out of the audit (review M17-05).
    const reused = await call('/v1/session/refresh', { refreshToken: used });
    // Past the allowance the answer is 429, as for any other refusal from this address.
    expect(reused.status).toBe(429);
    expect(await auditDb.all("SELECT COUNT(*) AS n FROM audit WHERE action = 'refresh-reuse'")).toEqual([{ n: 1 }]);
  });

  it('counts a Node client by its socket address over a real connection (review M14-02)', async () => {
    const opened = await openServer({
      db: extraDb('node.sqlite'), blobs: new FileBlobs(path.join(dir, 'files-node')), keys, now, origin: ORIGIN,
      identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]),
      limiter: memoryRateLimiter({ limit: 2, windowMs: SIGN_IN_RULE.windowMs }), clientKey: nodeClientKey,
    });
    const listener = serve({ fetch: opened.app.fetch, hostname: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => listener.once('listening', () => r()));
    const base = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 3; i++) statuses.push((await fetch(`${base}/v1/identity/challenge`, { method: 'POST' })).status);
      expect(statuses).toEqual([200, 200, 429]);
    } finally {
      await new Promise<void>((r) => listener.close(() => r()));
    }
    // The key itself, as the Node adapter gives it for a loopback connection.
    const { Hono } = await import('hono');
    const probe = new Hono();
    probe.get('/key', (c) => c.text(nodeClientKey(c)));
    const l2 = serve({ fetch: probe.fetch, hostname: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => l2.once('listening', () => r()));
    try {
      expect(await (await fetch(`http://127.0.0.1:${(l2.address() as { port: number }).port}/key`)).text()).toBe('v4:127.0.0.1');
    } finally {
      await new Promise<void>((r) => l2.close(() => r()));
    }
  });
});

describe('without a configured provider', () => {
  it('says that sign-in is not set up, and still answers health', async () => {
    const bare = await server(extraDb('bare.sqlite'), undefined);
    expect((await bare.request('/v1/health')).status).toBe(200);
    const res = await bare.request('/v1/identity/challenge', { method: 'POST' });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'sign-in-not-configured' });
    // Every identity route, signed-in ones too.
    for (const [method, route] of [['POST', '/v1/session'], ['POST', '/v1/session/refresh'], ['POST', '/v1/session/end'], ['GET', '/v1/me'], ['POST', '/v1/devices/d1/revoke']] as const) {
      const r = await bare.request(route, { method });
      expect([route, r.status, ((await r.json()) as { code: string }).code]).toEqual([route, 503, 'sign-in-not-configured']);
    }
  });
});
