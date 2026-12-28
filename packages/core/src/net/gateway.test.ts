import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Gateway, GatewayDeniedError, GatewayFailedError, retryAfterSeconds, type GatewayLogEntry, type NetPolicy, type Route, type RouteSpec } from './gateway';
import { listenOnLoopback } from './loopback';

// A real HTTP server on loopback: what it receives is what left the gateway.
let server: http.Server;
let base: string;
let seen: string[];
beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const u = new URL(req.url!, 'http://x');
    if (u.pathname === '/api/ok') { res.setHeader('total-results', '3'); res.setHeader('set-cookie', 'a=b'); res.end('{"ok":true}'); }
    else if (u.pathname === '/api/redirect-in') { res.statusCode = 302; res.setHeader('location', '/api/ok'); res.end(); }
    else if (u.pathname === '/api/redirect-out') { res.statusCode = 302; res.setHeader('location', '/admin'); res.end(); }
    else if (u.pathname === '/api/redirect-loop') { res.statusCode = 302; res.setHeader('location', '/api/redirect-loop'); res.end(); }
    else if (u.pathname === '/api/big-declared') { res.setHeader('content-length', '5000'); res.end('x'.repeat(5000)); }
    else if (u.pathname === '/api/big-chunked') { res.write('x'.repeat(3000)); res.end('x'.repeat(3000)); }
    else if (u.pathname === '/api/slow') { setTimeout(() => res.end('late'), 500); }
    else if (u.pathname === '/api/busy') { res.statusCode = 429; res.setHeader('retry-after', '39600'); res.end('{"message":"come back later"}'); }
    // Six parts, 300 ms apart: 1.5 s in all, never silent for longer than 300 ms.
    else if (u.pathname === '/api/trickle') { let k = 0; res.write('['); const t = setInterval(() => { if (++k < 6) res.write(`${k},`); else { clearInterval(t); res.end('6]'); } }, 300); }
    // Headers at once, then silence.
    else if (u.pathname === '/api/stall') { res.write('['); setTimeout(() => res.end(']'), 600); }
    else { res.statusCode = 404; res.end(); }
  });
  await listenOnLoopback(server);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let log: GatewayLogEntry[];
let offline: boolean;
let policies: Record<string, NetPolicy | null>;
beforeEach(() => { seen = []; log = []; offline = false; policies = {}; });

const spec = (o: Partial<RouteSpec> = {}): RouteSpec => ({
  destinations: [`${base}/api/`], methods: ['GET'], timeoutMs: 2000, maxResponseBytes: 4096, maxRedirects: 2, loopback: true, headers: ['accept'], ...o,
});
const gateway = (routes: Partial<Record<Route, RouteSpec>>, personal: Route[] = ['zotero-loopback', 'identifier-lookup']) => new Gateway({
  routes,
  policy: (p) => (p in policies ? policies[p]! : null),
  personalPolicy: () => ({ routes: new Set(personal) }),
  offline: () => offline,
  log: (e) => log.push(e),
  now: () => '2026-12-18T00:00:00.000Z',
});

describe('Gateway: the network log (Run 4 W10)', () => {
  it('keeps the service, status, time, size and a requested pause, and nothing of what was asked or answered', async () => {
    const g = gateway({ 'zotero-loopback': spec() });
    await g.request({ route: 'zotero-loopback', url: `${base}/api/busy?q=confidential+title`, headers: { Accept: 'application/json' }, contexts: [] });
    const [e] = log;
    expect(e).toMatchObject({ route: 'zotero-loopback', outcome: 'sent', status: 429, pauseS: 39600 });
    expect(typeof e!.ms).toBe('number');
    expect(JSON.stringify(log)).not.toMatch(/confidential|busy|later/);
  });

  it('reads Retry-After as seconds or as a date', () => {
    expect(retryAfterSeconds('120')).toBe(120);
    expect(retryAfterSeconds('Wed, 21 Dec 2026 12:01:00 GMT', Date.parse('Wed, 21 Dec 2026 12:00:00 GMT'))).toBe(60);
    expect(retryAfterSeconds('soon')).toBeNull();
    expect(retryAfterSeconds(null)).toBeNull();
  });
});

describe('Gateway: a limit on silence (Run 4 W2.4)', () => {
  it('lets an answer that keeps coming take longer than the limit on silence', async () => {
    // Each gap is 300 ms and the limit on silence 1.5 s, which a busy computer does not pass; the whole answer takes 1.8 s.
    const r = await gateway({ 'zotero-loopback': spec({ timeoutMs: 5000 }) }).request({ route: 'zotero-loopback', url: `${base}/api/trickle`, contexts: [], idleMs: 1500 });
    expect(new TextDecoder().decode(r.body)).toBe('[1,2,3,4,5,6]');
  });

  it('stops an answer that falls silent, as a timeout, and the route’s own limit stays the ceiling', async () => {
    const e = await gateway({ 'zotero-loopback': spec() }).request({ route: 'zotero-loopback', url: `${base}/api/stall`, contexts: [], idleMs: 150 }).catch((x: unknown) => x);
    expect((e as GatewayFailedError).outcome).toBe('timeout');
    expect(log.at(-1)?.outcome).toBe('timeout');
    const ceiling = await gateway({ 'zotero-loopback': spec({ timeoutMs: 150 }) }).request({ route: 'zotero-loopback', url: `${base}/api/trickle`, contexts: [], idleMs: 1000 }).catch((x: unknown) => x);
    expect((ceiling as GatewayFailedError).outcome).toBe('timeout');
  });
});

describe('Gateway', () => {
  it('sends an allowed request and logs only the route, host, method, status and sizes', async () => {
    const g = gateway({ 'zotero-loopback': spec() });
    const r = await g.request({ route: 'zotero-loopback', url: `${base}/api/ok?q=confidential+title`, headers: { Accept: 'application/json' }, contexts: [] });
    expect(new TextDecoder().decode(r.body)).toBe('{"ok":true}');
    expect(r.headers).toEqual({ 'total-results': '3' });
    expect(seen).toEqual(['GET /api/ok?q=confidential+title']);
    expect(log).toEqual([{ at: '2026-12-18T00:00:00.000Z', route: 'zotero-loopback', host: new URL(base).host, method: 'GET', outcome: 'sent', status: 200, bytesSent: 0, bytesReceived: 11, ms: expect.any(Number) }]);
    expect(JSON.stringify(log)).not.toMatch(/confidential|api\/ok/);
  });

  it('denies before sending anything: unknown or forbidding project policy, offline, route not in this version', async () => {
    const g = gateway({ 'zotero-loopback': spec(), 'identifier-lookup': spec({ loopback: false }) });
    policies = { p1: { routes: new Set<Route>(['zotero-loopback']) }, p2: { routes: new Set<Route>([]) } };
    const ask = (route: Route, contexts: string[]) => g.request({ route, url: `${base}/api/ok`, contexts });
    await expect(ask('zotero-loopback', ['unknown-project'])).rejects.toBeInstanceOf(GatewayDeniedError);
    await expect(ask('zotero-loopback', ['p1', 'p2'])).rejects.toThrow(/does not allow/);
    await expect(ask('identifier-lookup', ['p1'])).rejects.toThrow(/does not allow/);
    offline = true;
    await expect(ask('identifier-lookup', [])).rejects.toThrow(/offline/);
    await expect(ask('ai', [])).rejects.toThrow(/not available/);
    expect(seen).toEqual([]);
    expect(log.map((e) => e.outcome)).toEqual(['denied', 'denied', 'denied', 'denied', 'denied']);
    // Loopback still works offline (offline import and the Zotero desktop application).
    await ask('zotero-loopback', ['p1']);
    expect(seen).toEqual(['GET /api/ok']);
  });

  it('refuses destinations outside the route, other methods, unlisted headers and header injection, with nothing sent', async () => {
    const g = gateway({ 'zotero-loopback': spec() });
    const port = new URL(base).port;
    for (const url of [`${base}/admin`, `${base}/api/../admin`, `${base}/api%2F..%2Fadmin`.replace('/api%2F', '/apix%2F'), `http://localhost:${port}/api/ok`, `http://user:pw@127.0.0.1:${port}/api/ok`, `https://127.0.0.1:${port}/api/ok`, 'not a url']) {
      await expect(g.request({ route: 'zotero-loopback', url, contexts: [] })).rejects.toBeInstanceOf(GatewayDeniedError);
    }
    await expect(g.request({ route: 'zotero-loopback', url: `${base}/api/ok`, method: 'POST', contexts: [] })).rejects.toThrow(/method/);
    await expect(g.request({ route: 'zotero-loopback', url: `${base}/api/ok`, headers: { authorization: 'x' }, contexts: [] })).rejects.toThrow(/header authorization/);
    await expect(g.request({ route: 'zotero-loopback', url: `${base}/api/ok`, headers: { accept: 'a\r\nx-evil: 1' }, contexts: [] })).rejects.toThrow(/header value/);
    expect(seen).toEqual([]);
  });

  it('follows a redirect only to an allowed destination, and only as often as the route allows', async () => {
    const g = gateway({ 'zotero-loopback': spec() });
    const ok = await g.request({ route: 'zotero-loopback', url: `${base}/api/redirect-in`, contexts: [] });
    expect(ok.status).toBe(200);
    expect(seen).toEqual(['GET /api/redirect-in', 'GET /api/ok']);
    seen = [];
    await expect(g.request({ route: 'zotero-loopback', url: `${base}/api/redirect-out`, contexts: [] })).rejects.toThrow(/redirected/);
    expect(seen).toEqual(['GET /api/redirect-out']);
    seen = [];
    await expect(g.request({ route: 'zotero-loopback', url: `${base}/api/redirect-loop`, contexts: [] })).rejects.toThrow(/redirected/);
    expect(seen).toHaveLength(3);
    expect(log.at(-1)!.outcome).toBe('redirect-denied');
  });

  it('refuses answers larger than the route accepts, declared or not', async () => {
    const g = gateway({ 'zotero-loopback': spec() });
    for (const p of ['big-declared', 'big-chunked']) {
      const e = await g.request({ route: 'zotero-loopback', url: `${base}/api/${p}`, contexts: [] }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(GatewayFailedError);
      expect((e as GatewayFailedError).outcome).toBe('too-large');
    }
  });

  it('stops a request that takes too long, and one the caller cancels', async () => {
    const g = gateway({ 'zotero-loopback': spec({ timeoutMs: 100 }) });
    const e = await g.request({ route: 'zotero-loopback', url: `${base}/api/slow`, contexts: [] }).catch((x: unknown) => x);
    expect((e as GatewayFailedError).outcome).toBe('timeout');
    const g2 = gateway({ 'zotero-loopback': spec() });
    const c = new AbortController();
    const p = g2.request({ route: 'zotero-loopback', url: `${base}/api/slow`, contexts: [], signal: c.signal });
    setTimeout(() => c.abort(), 50);
    await expect(p).rejects.toThrow(/Cancelled/);
  });

  it('reports availability without sending', () => {
    const g = gateway({ 'identifier-lookup': spec({ loopback: false }) }, []);
    expect(g.check('identifier-lookup', [])).toEqual({ ok: false, reason: 'A project involved does not allow this connection. Allow it in Settings or in the project’s settings, or leave the paper out of the project.' });
    policies = { p: { routes: new Set<Route>(['identifier-lookup']) } };
    expect(g.check('identifier-lookup', ['p'])).toEqual({ ok: true });
    expect(seen).toEqual([]);
  });
});
