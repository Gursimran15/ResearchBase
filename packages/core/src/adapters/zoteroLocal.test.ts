import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Gateway, type GatewayLogEntry, type Route } from '../net/gateway';
import { listenOnLoopback } from '../net/loopback';
import { cleanItem, ZoteroLocalApi, ZoteroUnavailableError } from './zoteroLocal';

// A simulated Zotero local API with a synthetic library (ZOTERO.md "Tests"): real HTTP on loopback, paged like the
// Web API v3 with Total-Results and Last-Modified-Version headers.
const key = (n: number) => `I${String(n).padStart(7, '0')}`;
const ITEMS = Array.from({ length: 250 }, (_, i) => ({ key: key(i), version: i + 1, data: { key: key(i), version: i + 1, itemType: i % 50 === 0 ? 'note' : 'journalArticle', title: `Paper ${i}`, collections: i < 120 ? ['COLLAAAA'] : [] } }));
let enabled = true;
/** A server that ignores `start` and answers the first page every time. */
let ignoreStart = false;
/** A library edited while it is read: the version, or the total, changes after the first page (review M11-13). */
let changeDuring: 'version' | 'total' | 'short' | null = null;
let requests: { url: string; headers: http.IncomingHttpHeaders }[] = [];
let server: http.Server;
let base: string;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push({ url: req.url!, headers: req.headers });
    if (!enabled) { res.statusCode = 403; res.end('Local API is not enabled'); return; }
    const u = new URL(req.url!, 'http://x');
    const start = ignoreStart ? 0 : Number(u.searchParams.get('start') ?? 0);
    const limit = Number(u.searchParams.get('limit') ?? 25);
    const send = (all: unknown[]) => {
      const later = start > 0;
      res.setHeader('total-results', String(changeDuring === 'total' && later ? all.length + 1 : changeDuring === 'short' ? all.length + 5 : all.length));
      res.setHeader('last-modified-version', changeDuring === 'version' && later ? '251' : '250');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(all.slice(start, start + limit)));
    };
    const since = Number(u.searchParams.get('since') ?? 0);
    if (u.pathname === '/api/users/0/groups') send([{ id: 77, data: { name: 'Synthetic group' } }, { id: -1, data: { name: 'bad' } }, { id: '5' }]);
    else if (u.pathname === '/api/users/0/collections') send([
      { data: { key: 'COLLAAAA', name: 'Thesis', parentCollection: false } },
      { data: { key: 'COLLBBBB', name: 'Methods', parentCollection: 'COLLAAAA', version: 3 } },
      { data: { key: 'bad key', name: 'x', parentCollection: false } },
      { data: { key: 'COLLCCCC', name: 'x', parentCollection: '../../etc' } },
    ]);
    else if (u.pathname === '/api/users/0/items') send(ITEMS.filter((x) => x.version > since));
    else if (u.pathname === '/api/users/0/collections/COLLAAAA/items') send(ITEMS.filter((x) => x.data.collections.includes('COLLAAAA')));
    else if (u.pathname === '/api/users/0/broken') { res.end('{not json'); }
    else { res.statusCode = 404; res.end(); }
  });
  await listenOnLoopback(server);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
let log: GatewayLogEntry[];
beforeEach(() => { enabled = true; ignoreStart = false; changeDuring = null; requests = []; log = []; });

const api = (personal: Route[] = ['zotero-loopback'], offline = false) => new ZoteroLocalApi(new Gateway({
  routes: { 'zotero-loopback': { destinations: [base], methods: ['GET'], timeoutMs: 5000, maxResponseBytes: 1 << 20, maxRedirects: 0, loopback: true, headers: ['zotero-api-version', 'accept'] } },
  policy: () => null,
  personalPolicy: () => ({ routes: new Set(personal) }),
  offline: () => offline,
  log: (e) => log.push(e),
}), base);
const ME = { path: 'users/0', name: 'My Library', kind: 'personal' as const };

describe('ZoteroLocalApi (simulated Zotero)', () => {
  it('lists the personal library and valid group libraries only', async () => {
    expect(await api().libraries()).toEqual([ME, { path: 'groups/77', name: 'Synthetic group', kind: 'group' }]);
    expect(requests[0]!.headers['zotero-api-version']).toBe('3');
  });

  it('reads collections, skipping malformed keys and parents', async () => {
    const r = await api().collections(ME);
    expect(r.collections).toEqual([{ key: 'COLLAAAA', name: 'Thesis', parentCollection: false }, { key: 'COLLBBBB', name: 'Methods', parentCollection: 'COLLAAAA', version: 3 }]);
    expect(r.skipped).toBe(2);
  });

  it('reads every page of a library in bounded pages, and only what changed since a version', async () => {
    const all = await api().items(ME);
    expect(all.items).toHaveLength(250);
    expect(all.version).toBe(250);
    expect(requests.map((r) => new URL(r.url, 'http://x').searchParams.get('start'))).toEqual(['0', '100', '200']);
    expect(requests.every((r) => new URL(r.url, 'http://x').searchParams.get('limit') === '100')).toBe(true);
    const inColl = await api().items(ME, { collection: 'COLLAAAA' });
    expect(inColl.items).toHaveLength(120);
    const changed = await api().items(ME, { since: 240 });
    expect(changed.items.map((i) => i.key)).toEqual([key(240), key(241), key(242), key(243), key(244), key(245), key(246), key(247), key(248), key(249)]);
  });

  it('refuses a read during which the library changed, rather than planning shifted items as removed (review M11-13)', async () => {
    for (const how of ['version', 'total', 'short'] as const) {
      changeDuring = how;
      // Started again once (Run 4 W2.6); a library that changes again is told, and nothing is planned.
      requests = [];
      await expect(api().items(ME)).rejects.toThrow(/changed twice while ResearchBase read it/);
      expect(requests.filter((r) => /start=0\b/.test(r.url))).toHaveLength(2);
    }
    changeDuring = null;
    await expect(api().items(ME)).resolves.toMatchObject({ items: expect.any(Array) });
  });

  it('stops when a page repeats entries already read, rather than planning missing items as removed (M10-06)', async () => {
    ignoreStart = true;
    await expect(api().items(ME)).rejects.toThrow(/same entries twice/);
    expect(requests).toHaveLength(2);
  });

  it('explains a disabled local API and an absent Zotero in words the user can act on', async () => {
    enabled = false;
    await expect(api().libraries()).rejects.toThrow(/Allow other applications/);
    const closed = new ZoteroLocalApi(new Gateway({
      routes: { 'zotero-loopback': { destinations: ['http://127.0.0.1:9/api/'], methods: ['GET'], timeoutMs: 2000, maxResponseBytes: 1000, maxRedirects: 0, loopback: true, headers: ['zotero-api-version', 'accept'] } },
      policy: () => null, personalPolicy: () => ({ routes: new Set<Route>(['zotero-loopback']) }), offline: () => false, log: () => {},
    }), 'http://127.0.0.1:9/api/');
    const e = await closed.libraries().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ZoteroUnavailableError);
    expect((e as Error).message).toMatch(/Start Zotero/);
  });

  it('works offline (loopback), and not when the personal policy forbids the route', async () => {
    expect((await api(['zotero-loopback'], true).libraries()).length).toBe(2);
    requests = [];
    await expect(api([]).libraries()).rejects.toThrow(/does not allow/);
    expect(requests).toEqual([]);
  });

  it('refuses invalid library paths and collection keys before sending', async () => {
    await expect(api().items({ path: 'users/0/../../x', name: '', kind: 'personal' })).rejects.toThrow(/invalid library/);
    await expect(api().items(ME, { collection: '../x' })).rejects.toThrow(/invalid collection/);
    expect(requests).toEqual([]);
  });
});

describe('cleanItem', () => {
  it('keeps known fields of the right type, bounded, and drops the rest', () => {
    const d = cleanItem({ key: 'ABCD1234', itemType: 'journalArticle', title: 'T'.repeat(5000), version: 3, creators: [{ creatorType: 'author', lastName: 'L', firstName: 1 }, 'x', null], tags: [{ tag: 'a' }, { tag: 2 }], collections: ['COLLAAAA', '../x'], deleted: 1, evil: '<script>' });
    expect(d).toEqual({ key: 'ABCD1234', itemType: 'journalArticle', title: 'T'.repeat(2000), version: 3, creators: [{ creatorType: 'author', lastName: 'L' }], tags: [{ tag: 'a' }], collections: ['COLLAAAA'], deleted: true });
    expect(cleanItem({ key: 'short', itemType: 'x' })).toBeNull();
    expect(cleanItem('x')).toBeNull();
  });
});
