import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { signalFromAnswer } from '@researchbase/domain/sync/revocation';
import { Gateway, type RouteSpec } from '../../core/src/net/gateway';
import { gatewayTransport, isLoopbackHost, syncRoute } from '../../core/src/net/syncRoute';
import { ServerSession, type SecretStore } from '../../core/src/service/serverSession';
import { signIn, signInProviders, type GatewayFor, type ServerTokens, type SignInProvider } from '../../core/src/service/signIn';
import { openServer } from './bootstrap';
import { oidcVerifier } from './identity';
import { generateKeys, type ServerKeys } from './keys';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';
import { memoryRateLimiter } from './rateLimit';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp } from './testing/idp';

/**
 * The desktop's sign-in (ADR 0012) as it runs: the code flow with PKCE at a real OpenID provider on this computer, the
 * loopback listener, the gateway and the server's application. The test plays the browser; only the network to the
 * server is replaced by a direct call.
 */
const ORIGIN = 'http://127.0.0.1:8787';
let idp: TestIdp;
let keys: ServerKeys;
let dir: string;
let db: SqliteDb;
let app: Hono;
let clock = 0;
const now = () => new Date(Date.now() + clock).toISOString();
/** What the gateway sent where; and a server that does not answer. */
let sent: { url: string; headers: Record<string, string>; body: string }[] = [];
let down = false;
let intercept: ((path: string) => Response | null) | null = null;

beforeAll(async () => {
  idp = await startTestIdp();
  keys = (await generateKeys()).keys;
});
afterAll(async () => { await idp.close(); });
beforeEach(async () => {
  clock = 0;
  sent = [];
  down = false;
  intercept = null;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-desktop-sign-in-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  app = (
    await openServer({
      workspaceCreators: { emails: ['ada@example.org'] }, db, blobs: new FileBlobs(path.join(dir, 'files')), keys, now, origin: ORIGIN,
      identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    })
  ).app;
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const gatewayAt = (origin: string): GatewayFor => (routes) => new Gateway({
  routes, policy: () => ({ routes: new Set(['sync'] as const) }), personalPolicy: () => ({ routes: new Set(['sync', 'identity'] as const) }), offline: () => false, log: () => {},
  fetch: async (url, init) => {
    sent.push({ url, headers: init.headers, body: init.body ? new TextDecoder().decode(init.body) : '' });
    if (!url.startsWith(`${origin}/`)) return fetch(url, init as RequestInit);
    if (down) throw new TypeError('no connection');
    const p = new URL(url).pathname;
    return intercept?.(p) ?? app.request(url, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}) });
  },
});
const gateway = gatewayAt(ORIGIN);
/** The person in front of the browser: signs in at the provider and follows it back to this computer. */
const asPerson = (who: string) => async (url: string) => {
  const back = await idp.browse(url, who);
  expect((await fetch(back)).status).toBe(200);
  return true;
};
const memorySecrets = () => {
  const m = new Map<string, string>();
  const s: SecretStore = { get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } };
  return { m, s };
};
const provider = async (): Promise<SignInProvider> => (await signInProviders({ origin: ORIGIN, gateway }))[0]!;
const signInAs = async (who: string, over: object = {}): Promise<ServerTokens> =>
  signIn({ origin: ORIGIN, provider: await provider(), deviceName: `${who} computer`, gateway, openBrowser: asPerson(who), ...over });
const api = async (method: string, p: string, token: string, body?: unknown) =>
  app.request(`${ORIGIN}${p}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

describe('signing in from the desktop', () => {
  it('signs a person in through the browser; the provider’s code and the tokens go only where they belong', async () => {
    expect(await provider()).toEqual({ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID });
    const t = await signInAs('ada');
    const me = (await (await api('GET', '/v1/me', t.accessToken)).json()) as { account: { email: string }; deviceId: string; devices: { name: string }[] };
    expect(me).toMatchObject({ account: { email: 'ada@example.org' }, deviceId: t.deviceId, devices: [{ name: 'ada computer' }] });
    const toProvider = sent.filter((s) => s.url.startsWith(idp.issuer));
    expect(toProvider.map((s) => new URL(s.url).pathname)).toEqual(['/.well-known/openid-configuration', '/token']);
    expect(new URLSearchParams(toProvider[1]!.body).get('code_verifier')).toBeTruthy();
    for (const s of sent.filter((x) => x.url.startsWith(ORIGIN))) expect(s.body).not.toMatch(/code_verifier|"code"/);
  });

  it('a sign-in started for one server is no use at another', async () => {
    // A server elsewhere passes on the challenge it got here, and would pass the ID token on too.
    const other = 'https://other.example.org';
    let stolen: { idToken: string; challenge: string } | null = null;
    const { challenge } = (await (await app.request(`${ORIGIN}/v1/identity/challenge`, { method: 'POST' })).json()) as { challenge: string };
    const relay: GatewayFor = (routes) => new Gateway({
      routes, policy: () => null, personalPolicy: () => ({ routes: new Set(['sync', 'identity'] as const) }), offline: () => false, log: () => {},
      fetch: async (url, init) => {
        if (url === `${other}/v1/identity/challenge`) return Response.json({ challenge });
        if (url === `${other}/v1/session`) {
          stolen = JSON.parse(new TextDecoder().decode(init.body)) as typeof stolen;
          return Response.json({ code: 'sign-in-failed', message: 'no' }, { status: 401 });
        }
        return fetch(url.replace('https://idp.example.org', idp.issuer), init as RequestInit);
      },
    });
    // That server may not even send this computer to a provider on itself.
    await expect(signIn({ origin: other, provider: await provider(), deviceName: 'x', gateway: relay, openBrowser: asPerson('ada') })).rejects.toMatchObject({ code: 'provider' });
    expect(stolen).toBeNull();
    // Nor does a token bound to the other origin work here.
    const { boundNonce } = await import('../../core/src/service/signIn');
    const { idToken } = await idp.signIn('ada', { nonce: boundNonce(challenge, other) });
    expect((await app.request(`${ORIGIN}/v1/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken, challenge, deviceName: 'x' }) })).status).toBe(401);
  });

  it('only the browser’s answer to this sign-in ends it; a refusal, a decline and waiting too long are told apart', async () => {
    const t = await signInAs('ada', {
      openBrowser: async (url: string) => {
        const u = new URL(url);
        const here = u.searchParams.get('redirect_uri')!;
        const state = u.searchParams.get('state')!;
        for (const [p, init] of [
          ['?code=forged&state=wrong', {}], ['?code=forged', {}], [`?code=forged&state=${state}&state=wrong`, {}], [`?code=forged&state=${state}`, { method: 'POST' }],
        ] as const) expect((await fetch(`${here}${p}`, init)).status, p).toBe(404);
        expect((await fetch(`${here.replace('/callback', '/other')}?code=forged&state=${state}`)).status).toBe(404);
        return asPerson('ada')(url);
      },
    });
    expect(t.accessToken).toBeTruthy();
    await expect(signInAs('ada', { openBrowser: async () => false })).rejects.toMatchObject({ code: 'cancelled' });
    await expect(signInAs('ada', { openBrowser: async () => true, browserMs: 50 })).rejects.toMatchObject({ code: 'timeout' });
    const abort = new AbortController();
    await expect(signInAs('ada', { openBrowser: async () => { abort.abort(); return true; }, signal: abort.signal })).rejects.toMatchObject({ code: 'cancelled' });
    const back = (q: string) => async (url: string) => {
      const u = new URL(url);
      await fetch(`${u.searchParams.get('redirect_uri')}?state=${u.searchParams.get('state')}&iss=${encodeURIComponent(idp.issuer)}&${q}`);
      return true;
    };
    await expect(signInAs('ada', { openBrowser: back('error=access_denied') })).rejects.toMatchObject({ code: 'cancelled' });
    await expect(signInAs('ada', { openBrowser: back('code=forged') })).rejects.toMatchObject({ code: 'provider' });
    expect(sent.filter((s) => s.url.endsWith('/v1/session'))).toHaveLength(1);
  });

  it('asked to authenticate anew, the provider says when, and another device can be removed', async () => {
    const old = await signInAs('ada');
    let asked = '';
    const t = await signInAs('ada', { fresh: true, openBrowser: (url: string) => { asked = url; return asPerson('ada')(url); } });
    expect(new URL(asked).searchParams.get('max_age')).toBe('0');
    expect((await api('POST', `/v1/devices/${old.deviceId}/revoke`, t.accessToken)).status).toBe(204);
  });
});

describe('the session with a server', () => {
  it('keeps the refresh token only, renews when refused, once for several requests, and after a restart', async () => {
    const { m, s } = memorySecrets();
    const session = new ServerSession({ origin: ORIGIN, gateway, secrets: s });
    const t = await signInAs('ada');
    await session.adopt(t);
    expect([...m.entries()]).toEqual([[`server-session:${ORIGIN}`, t.refreshToken]]);
    expect(await session.token()).toBe(t.accessToken);
    sent = [];
    const [a, b] = await Promise.all([session.token(t.accessToken), session.token(t.accessToken)]);
    expect(a).toBe(b);
    expect(a).not.toBe(t.accessToken);
    // A request refused with the old token, after the renewal, takes the new one.
    expect(await session.token(t.accessToken)).toBe(a);
    expect(sent.filter((x) => x.url.endsWith('/refresh'))).toHaveLength(1);
    const restarted = new ServerSession({ origin: ORIGIN, gateway, secrets: s });
    expect((await api('GET', '/v1/me', (await restarted.token())!)).status).toBe(200);
  });

  it('a server that cannot answer is not a sign-out; an ended session is', async () => {
    const { m, s } = memorySecrets();
    const session = new ServerSession({ origin: ORIGIN, gateway, secrets: s });
    const t = await signInAs('ada');
    await session.adopt(t);
    down = true;
    await expect(session.token(t.accessToken)).rejects.toThrow();
    down = false;
    for (const res of [Response.json({ code: 'busy' }, { status: 429 }), new Response('<html>portal</html>', { status: 200, headers: { 'content-type': 'text/html' } }), new Response('{}', { status: 401, headers: { 'content-type': 'text/html' } })]) {
      intercept = (p) => (p.endsWith('/refresh') ? res : null);
      await expect(session.token(t.accessToken)).rejects.toThrow();
      expect(m.size).toBe(1);
    }
    intercept = null;
    expect(await session.token(t.accessToken)).toBeTruthy();
    clock = 91 * 24 * 3600 * 1000;
    expect(await session.token(await session.token())).toBeNull();
    expect(m.size).toBe(0);
  });

  it('signing out removes the token here even when the server cannot be told, and ends the session when it can', async () => {
    const { m, s } = memorySecrets();
    const session = new ServerSession({ origin: ORIGIN, gateway, secrets: s });
    const t = await signInAs('ada');
    await session.adopt(t);
    expect(await session.signOut()).toBe(true);
    expect((await api('GET', '/v1/me', t.accessToken)).status).toBe(401);
    await session.adopt(await signInAs('ada'));
    down = true;
    expect(await session.signOut()).toBe(false);
    expect(m.size).toBe(0);
    expect(await session.token()).toBeNull();
  });

  it('a renewal under way when the person signs out does not sign them in again', async () => {
    const { m, s } = memorySecrets();
    const session = new ServerSession({ origin: ORIGIN, gateway, secrets: s });
    const t = await signInAs('ada');
    await session.adopt(t);
    let out: Promise<boolean> | null = null;
    // The server has renewed the session, and its answer is on the way when the person signs out.
    intercept = (p) => {
      if (!p.endsWith('/refresh')) return null;
      out = session.signOut();
      return Response.json({ accessToken: 'renewed-access', refreshToken: 'renewed-refresh' });
    };
    expect(await session.token(t.accessToken)).toBeNull();
    await out;
    expect(m.size).toBe(0);
    expect(await session.token()).toBeNull();
  });

  it('a removed device learns it through the signed statement, also after a restart, and is not merely signed out', async () => {
    const ada = await signInAs('ada');
    const { workspaceId, memberId } = (await (await api('POST', '/v1/workspaces', ada.accessToken, { name: 'Lab' })).json()) as { workspaceId: string; memberId: string };
    const { s } = memorySecrets();
    await new ServerSession({ origin: ORIGIN, gateway, secrets: s }).adopt(ada);
    const fresh = await signInAs('ada', { fresh: true });
    expect((await api('POST', `/v1/devices/${ada.deviceId}/revoke`, fresh.accessToken)).status).toBe(204);
    // Only the stored refresh token is left after the restart.
    const session = new ServerSession({ origin: ORIGIN, gateway, secrets: s });
    const transport = gatewayTransport({ gateway: gateway({ sync: syncRoute(ORIGIN) }), origin: ORIGIN, memberId, token: (refused) => session.token(refused), contexts: () => ['p'] });
    const r = await transport.send('GET', `/v1/workspaces/${workspaceId}/records`);
    if (r.kind !== 'answer') throw new Error(r.kind);
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: keys.publicKey }, 'Ed25519', false, ['verify']);
    const verify = async (text: string, sig: string) => crypto.subtle.verify('Ed25519', key, Buffer.from(sig, 'base64url'), new TextEncoder().encode(text));
    expect(await signalFromAnswer({ status: r.status, contentType: r.contentType, body: r.json }, { workspaceId, memberId, deviceId: ada.deviceId }, verify)).toMatchObject({ kind: 'device-revoked' });
  });

  it('a person removed and invited again: the computer that knew the old member is answered about that one', async () => {
    const ada = await signInAs('ada');
    const { workspaceId } = (await (await api('POST', '/v1/workspaces', ada.accessToken, { name: 'Lab' })).json()) as { workspaceId: string };
    const ben = await signInAs('ben');
    const join = async () => {
      const inv = (await (await api('POST', `/v1/workspaces/${workspaceId}/invitations`, ada.accessToken, { role: 'researcher', days: 7, email: 'ben@example.org' })).json()) as { secret: string };
      return ((await (await api('POST', '/v1/invitations/redeem', ben.accessToken, { secret: inv.secret })).json()) as { memberId: string }).memberId;
    };
    const first = await join();
    expect((await api('POST', `/v1/workspaces/${workspaceId}/members/${first}/remove`, ada.accessToken)).status).toBe(200);
    const second = await join();
    expect(second).not.toBe(first);
    const as = (memberId: string) => gatewayTransport({ gateway: gateway({ sync: syncRoute(ORIGIN) }), origin: ORIGIN, memberId, token: async () => ben.accessToken, contexts: () => ['p'] });
    expect(await as(first).send('GET', `/v1/workspaces/${workspaceId}/records`)).toMatchObject({ status: 403, json: { code: 'revoked', statement: { memberId: first } } });
    expect(await as(second).send('GET', `/v1/workspaces/${workspaceId}/records`)).toMatchObject({ status: 200 });
  });
});

describe('signing in after review M22', () => {
  /** A secret store whose next write waits until it is let go. */
  const gated = () => {
    const { m, s } = memorySecrets();
    let gate: Promise<void> | null = null;
    let reached!: () => void;
    return {
      m,
      s: { ...s, set: async (k: string, v: string) => { if (gate) { const g = gate; gate = null; reached(); await g; } m.set(k, v); } } satisfies SecretStore,
      hold() {
        let open!: () => void;
        gate = new Promise((r) => { open = r; });
        return { open, waiting: new Promise<void>((r) => { reached = r; }) };
      },
    };
  };
  const sessions = async (deviceId: string) => (await db.all<{ n: number }>('SELECT COUNT(*) AS n FROM session WHERE device_id = ? AND ended_at IS NULL', [deviceId]))[0]!.n;

  it('M22-03: signing out while a renewed token is being stored leaves nobody signed in, here or there', async () => {
    const g = gated();
    const session = new ServerSession({ origin: ORIGIN, gateway, secrets: g.s });
    const t = await signInAs('ada');
    await session.adopt(t);
    const h = g.hold();
    const renewing = session.token(t.accessToken);
    await h.waiting;
    const out = session.signOut();
    h.open();
    expect(await renewing).toBeNull();
    expect(await out).toBe(true);
    expect(await session.token()).toBeNull();
    expect(g.m.size).toBe(0);
    expect(await sessions(t.deviceId)).toBe(0);
  });

  it('M23-08: a sign-in that cannot be stored is ended on the server, and the one before it stands', async () => {
    const { m, s } = memorySecrets();
    let broken = false;
    const session = new ServerSession({ origin: ORIGIN, gateway, secrets: { ...s, set: async (k, v) => { if (broken) throw new Error('disk full'); m.set(k, v); } } });
    const before = await signInAs('ada');
    await session.adopt(before);
    const t = await signInAs('ada');
    broken = true;
    await expect(session.adopt(t)).rejects.toThrow('disk full');
    expect([await sessions(t.deviceId), await sessions(before.deviceId)]).toEqual([0, 1]);
    broken = false;
    expect(await session.token()).not.toBeNull();
  });

  it('M22-03: the same for a sign-in that is being stored, and for signing out after a restart', async () => {
    const g = gated();
    const session = new ServerSession({ origin: ORIGIN, gateway, secrets: g.s });
    const t = await signInAs('ada');
    const h = g.hold();
    const adopting = session.adopt(t);
    await h.waiting;
    const out = session.signOut();
    h.open();
    await adopting;
    await out;
    expect(await session.token()).toBeNull();
    expect(g.m.size).toBe(0);
    expect(await sessions(t.deviceId)).toBe(0);
    const again = await signInAs('ada');
    await session.adopt(again);
    expect(await new ServerSession({ origin: ORIGIN, gateway, secrets: g.s }).signOut()).toBe(true);
    expect(g.m.size).toBe(0);
    expect(await sessions(again.deviceId)).toBe(0);
  });

  it('M22-03: a new sign-in during a renewal stands, and the renewed one is ended', async () => {
    const g = gated();
    const session = new ServerSession({ origin: ORIGIN, gateway, secrets: g.s });
    const t = await signInAs('ada');
    await session.adopt(t);
    const h = g.hold();
    const renewing = session.token(t.accessToken);
    await h.waiting;
    const next = await signInAs('ada');
    const adopting = session.adopt(next);
    h.open();
    await Promise.all([renewing, adopting]);
    expect(await session.token()).toBe(next.accessToken);
    expect([...g.m.values()]).toEqual([next.refreshToken]);
    expect(await sessions(t.deviceId)).toBe(0);
  });

  it('M22-06: a renewed token that cannot be stored is not lost while ResearchBase runs', async () => {
    const { m, s } = memorySecrets();
    let full = false;
    const session = new ServerSession({ origin: ORIGIN, gateway, secrets: { ...s, set: async (k, v) => { if (full) throw new Error('disk full'); await s.set(k, v); } } });
    const t = await signInAs('ada');
    await session.adopt(t);
    full = true;
    const second = await session.token(t.accessToken);
    expect((await api('GET', '/v1/me', second!)).status).toBe(200);
    full = false;
    const third = await session.token(second);
    expect((await api('GET', '/v1/me', third!)).status).toBe(200);
    const restarted = new ServerSession({ origin: ORIGIN, gateway, secrets: s });
    expect((await api('GET', '/v1/me', (await restarted.token())!)).status).toBe(200);
    expect(m.size).toBe(1);
  });

  it('M22-03: of two sign-ins stored at once the later one stands, and the earlier one is ended', async () => {
    const g = gated();
    const session = new ServerSession({ origin: ORIGIN, gateway, secrets: g.s });
    const [first, second] = [await signInAs('ada'), await signInAs('ada')];
    const h = g.hold();
    const adopting = session.adopt(first);
    await h.waiting;
    const later = session.adopt(second);
    h.open();
    await Promise.all([adopting, later]);
    expect(await session.token()).toBe(second.accessToken);
    expect([...g.m.values()]).toEqual([second.refreshToken]);
    expect([await sessions(first.deviceId), await sessions(second.deviceId)]).toEqual([0, 1]);
  });

  it('M22-06: cancelling ends a sign-in wherever it is, and no session is made', async () => {
    for (const at of ['/.well-known/openid-configuration', '/v1/identity/challenge', '/token']) {
      const abort = new AbortController();
      sent = [];
      const slow: GatewayFor = (routes) => new Gateway({
        routes, policy: () => null, personalPolicy: () => ({ routes: new Set(['sync', 'identity'] as const) }), offline: () => false, log: () => {},
        fetch: async (url, init) => {
          sent.push({ url, headers: init.headers, body: '' });
          if (url.endsWith(at)) {
            abort.abort();
            init.signal.throwIfAborted();
          }
          return url.startsWith(`${ORIGIN}/`) ? app.request(url, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}) }) : fetch(url, init as RequestInit);
        },
      });
      await expect(signInAs('ada', { gateway: slow, signal: abort.signal }), at).rejects.toMatchObject({ code: 'cancelled' });
      expect(sent.at(-1)!.url.endsWith(at), at).toBe(true);
    }
  });

  it('M22-06: a provider is asked at its exact addresses only, and never this computer by another of its names', async () => {
    const opened: RouteSpec[] = [];
    await signInAs('ada', { gateway: ((routes) => { if (routes.identity) opened.push(routes.identity); return gateway(routes); }) satisfies GatewayFor });
    expect(opened.map((r) => [r.exact, r.destinations, r.maxRedirects])).toEqual([[true, [`${idp.issuer}/.well-known/openid-configuration`], 0], [true, [`${idp.issuer}/token`], 0]]);
    const asked: string[] = [];
    const g = new Gateway({
      routes: { identity: { destinations: ['https://login.example.org/token'], exact: true, methods: ['GET'], timeoutMs: 1_000, maxResponseBytes: 100, maxRedirects: 0, loopback: false, headers: [] } },
      policy: () => null, personalPolicy: () => ({ routes: new Set(['identity'] as const) }), offline: () => false, log: () => {},
      fetch: async (url) => { asked.push(url); return new Response('ok'); },
    });
    for (const url of ['https://login.example.org/token/other', 'https://login.example.org/token2', 'https://login.example.org/token?x=1']) {
      await expect(g.request({ route: 'identity', url, contexts: [] }), url).rejects.toThrow(/destination/);
    }
    await g.request({ route: 'identity', url: 'https://login.example.org/token', contexts: [] });
    expect(asked).toEqual(['https://login.example.org/token']);
    for (const host of ['127.0.0.1', '127.9.9.9', 'localhost', 'a.localhost', '[::1]', '0.0.0.0', '0', '2130706433', '[::]', '[::ffff:127.0.0.1]', '[::ffff:0.0.0.0]']) {
      expect(isLoopbackHost(new URL(`https://${host}/`).hostname), host).toBe(true);
    }
    for (const host of ['example.org', '128.0.0.1', '[::2]', '[2001:db8::1]', '[::ffff:10.0.0.1]', 'localhost.example.org']) expect(isLoopbackHost(new URL(`https://${host}/`).hostname), host).toBe(false);
  });

  it.each([['', ''], ['', 'kept'], ['given', '']])('M22-06: empty tokens are no session (%j, %j)', async (accessToken, refreshToken) => {
    const { m, s } = memorySecrets();
    const session = new ServerSession({ origin: ORIGIN, gateway, secrets: s });
    const t = await signInAs('ada');
    await session.adopt(t);
    intercept = (p) => (p.endsWith('/refresh') ? Response.json({ accessToken, refreshToken }) : null);
    await expect(session.token(t.accessToken)).rejects.toThrow();
    expect([...m.values()]).toEqual([t.refreshToken]);
  });

  it('M22-04: the listener refuses another host name, with the right state', async () => {
    const ask = (url: string, host: string) => new Promise<number>((ok, fail) => {
      http.get(url, { headers: { host } }, (res) => { res.resume(); ok(res.statusCode!); }).on('error', fail);
    });
    const t = await signInAs('ada', {
      openBrowser: async (url: string) => {
        const u = new URL(url);
        const here = new URL(u.searchParams.get('redirect_uri')!);
        for (const host of ['attacker.example.org', `localhost:${here.port}`, '127.0.0.1']) {
          expect(await ask(`${here.href}?code=forged&state=${u.searchParams.get('state')}`, host), host).toBe(404);
        }
        return asPerson('ada')(url);
      },
    });
    expect(t.accessToken).toBeTruthy();
  });

  it('M22-04: an ID token with another nonce, issuer or audience never reaches the group server', async () => {
    const changed = (over: Record<string, unknown>): GatewayFor => (routes) => new Gateway({
      routes, policy: () => null, personalPolicy: () => ({ routes: new Set(['sync', 'identity'] as const) }), offline: () => false, log: () => {},
      fetch: async (url, init) => {
        if (url.startsWith(`${ORIGIN}/`)) {
          sent.push({ url, headers: init.headers, body: '' });
          return app.request(url, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}) });
        }
        const res = await fetch(url, init as RequestInit);
        if (!url.endsWith('/token')) return res;
        const j = (await res.json()) as { id_token: string };
        const [head, claims, signature] = j.id_token.split('.');
        const c = { ...(JSON.parse(Buffer.from(claims!, 'base64url').toString()) as object), ...over };
        return Response.json({ ...j, id_token: `${head}.${Buffer.from(JSON.stringify(c)).toString('base64url')}.${signature}` });
      },
    });
    for (const over of [{ nonce: 'another' }, { iss: 'https://elsewhere.example.org' }, { aud: 'another-client' }]) {
      sent = [];
      await expect(signInAs('ada', { gateway: changed(over) }), JSON.stringify(over)).rejects.toMatchObject({ code: 'provider' });
      expect(sent.filter((s) => s.url.endsWith('/v1/session'))).toEqual([]);
    }
    // The same way round with nothing changed works, so it is the change that was refused.
    expect((await signInAs('ada', { gateway: changed({}) })).accessToken).toBeTruthy();
  });

  it('M22-06: an issuer with a query is refused', async () => {
    intercept = (p) => (p === '/v1/identity/providers' ? Response.json({ providers: [{ issuer: `${idp.issuer}/?tenant=x`, clientId: 'c' }] }) : null);
    await expect(signInProviders({ origin: ORIGIN, gateway })).rejects.toMatchObject({ code: 'provider' });
  });

  it('M54-02: a server on this computer may name a provider over plain http only at a name that never asks DNS', async () => {
    for (const issuer of ['http://idp.localhost:9000', 'http://0.0.0.0:9000']) {
      intercept = (p) => (p === '/v1/identity/providers' ? Response.json({ providers: [{ issuer, clientId: 'c' }] }) : null);
      await expect(signInProviders({ origin: ORIGIN, gateway }), issuer).rejects.toMatchObject({ code: 'provider' });
    }
    for (const issuer of ['http://127.0.0.1:9000', 'http://localhost:9000', 'https://idp.localhost:9000']) {
      intercept = (p) => (p === '/v1/identity/providers' ? Response.json({ providers: [{ issuer, clientId: 'c' }] }) : null);
      expect((await signInProviders({ origin: ORIGIN, gateway }))[0]?.issuer, issuer).toBe(issuer);
    }
  });
});
