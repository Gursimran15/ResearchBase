import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Gateway } from '../net/gateway';
import { listenOnLoopback } from '../net/loopback';
import { ZoteroLocalApi, ZoteroReadError, type ZoteroReadProgress, type ZoteroTiming } from './zoteroLocal';

// Run 4 W2: a Zotero that is slow, that stops answering, that changes once while read, with collections and children, and
// a connector ping. Real HTTP on loopback; time limits scaled down to milliseconds.
const key = (n: number) => `I${String(n).padStart(7, '0')}`;
const TOP = Array.from({ length: 250 }, (_, i) => ({ key: key(i), version: 1, data: { key: key(i), version: 1, itemType: 'journalArticle', title: `Paper ${i}`, collections: i < 60 ? ['COLLAAAA'] : ['COLLBBBB'] } }));
const TRASHED = { key: 'TRASHED1', version: 1, data: { key: 'TRASHED1', version: 1, itemType: 'journalArticle', title: 'In the trash', deleted: 1, collections: ['COLLAAAA'] } };
const CHILDREN = new Map<string, unknown[]>([
  [key(0), [{ key: 'A0000000', data: { key: 'A0000000', itemType: 'attachment', parentItem: key(0), linkMode: 'imported_file', contentType: 'application/pdf' } }, { key: 'N0000000', data: { key: 'N0000000', itemType: 'note', parentItem: key(0), note: '<p>n</p>' } }]],
  ['A0000000', [{ key: 'M0000000', data: { key: 'M0000000', itemType: 'annotation', parentItem: 'A0000000', annotationType: 'highlight', annotationPosition: '{"pageIndex":0,"rects":[[1,2,3,4]]}' } }]],
]);
let slow: { from: number; to: number; ms: number; minLimit: number } | null = null;
let dead = false;
let changeOnce = 0;
let version = 500;
let ping: 'ok' | 'dead' = 'ok';
let apiOn = true;
let requests: string[] = [];
/** Children lists that never answer, lists that also hold a trashed entry, and how the check's answers behave (review R4-1). */
let deadChildren = new Set<string>();
/** Children lists refused at once, the delay of every other one, pages that ignore `start`, and the clock (review R4-1b). */
let failChildren = new Set<string>();
let childDelay = 0;
let repeatPages = false;
let clock = 0;
let trashedInCollection = false;
let pingStatus = 200;
let entryStatus = 200;
let zoteroHeaders = true;
let entryDelay = 0;
let pingDelay = 0;
let server: http.Server;
let base: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    requests.push(`${u.pathname}${u.search}`);
    if (u.pathname === '/connector/ping') {
      if (ping === 'dead') { req.socket.destroy(); return; }
      setTimeout(() => { res.statusCode = pingStatus; res.end('Zotero is running'); }, pingDelay);
      return;
    }
    if (entryStatus !== 200) { res.statusCode = entryStatus; res.end(); return; }
    if (!apiOn) { res.statusCode = 403; res.end('Local API is not enabled'); return; }
    const start = repeatPages ? 0 : Number(u.searchParams.get('start') ?? 0);
    const limit = Number(u.searchParams.get('limit') ?? 25);
    const send = (all: unknown[]) => {
      const answer = () => {
        if (changeOnce > 0 && start > 0) { changeOnce--; version++; }
        res.setHeader('total-results', String(all.length));
        res.setHeader('last-modified-version', String(version));
        if (zoteroHeaders) res.setHeader('zotero-api-version', '3');
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(all.slice(start, start + limit)));
      };
      if (dead && start >= 100 && limit > 1) return; // never answers
      if (entryDelay && limit === 1) { setTimeout(answer, entryDelay); return; }
      if (slow && start >= slow.from && start < slow.to && limit > slow.minLimit) setTimeout(answer, slow.ms); else answer();
    };
    const child = /^\/api\/users\/0\/items\/([A-Z0-9]{8})\/children$/.exec(u.pathname);
    if (u.pathname === '/api/users/0/items') send(TOP);
    else if (u.pathname === '/api/users/0/collections/COLLAAAA/items/top') send([...TOP.filter((x) => x.data.collections.includes('COLLAAAA')), ...(trashedInCollection ? [TRASHED] : [])]);
    else if (u.pathname === '/api/users/0/collections/COLLBBBB/items/top') send(TOP.filter((x) => x.data.collections.includes('COLLBBBB')));
    else if (child && deadChildren.has(child[1]!)) return; // never answers
    else if (child && failChildren.has(child[1]!)) { res.statusCode = 500; res.end(); }
    else if (child && childDelay) setTimeout(() => send(CHILDREN.get(child[1]!) ?? []), childDelay);
    else if (child) send(CHILDREN.get(child[1]!) ?? []);
    else { res.statusCode = 404; res.end(); }
  });
  await listenOnLoopback(server);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => { slow = null; dead = false; changeOnce = 0; ping = 'ok'; apiOn = true; requests = []; deadChildren = new Set(); trashedInCollection = false; failChildren = new Set(); childDelay = 0; repeatPages = false; clock = 0; pingStatus = 200; entryStatus = 200; zoteroHeaders = true; entryDelay = 0; pingDelay = 0; });

const ME = { path: 'users/0', name: 'My Library', kind: 'personal' as const };
// Each limit is far above what a page takes on a busy computer: under the load of a whole test run, a 120 ms limit
// was passed by ordinary pages, which were then tried again. The slow pages below are scaled with them.
const ATTEMPTS = [{ ms: 600, page: 100 }, { ms: 1200, page: 50 }, { ms: 2400, page: 25 }];
// Wide gaps between each limit and the delays below, so that a busy machine does not turn one state into another.
const CHECK = { ping: 500, entry: 1000, slow: 300 };
/** `clocked`: kept lists age by `clock`, set by the test; the check's timings need the real clock, so only on request. */
const api = (installed?: boolean | null, clocked = false) => new ZoteroLocalApi(new Gateway({
  routes: { 'zotero-loopback': { destinations: [base, new URL('../connector/ping', base).href], methods: ['GET'], timeoutMs: 6000, maxResponseBytes: 1 << 22, maxRedirects: 0, loopback: true, headers: ['zotero-api-version', 'accept'] } },
  policy: () => null, personalPolicy: () => ({ routes: new Set(['zotero-loopback'] as const) }), offline: () => false, log: () => {},
}), base, [], { attempts: ATTEMPTS, sleep: async () => {}, checkMs: CHECK, ...(clocked ? { now: () => clock } : {}), ...(installed !== undefined ? { installed: () => installed } : {}) });
const MIN = 60_000;
const path = (r: string) => r.replace(/\?.*$/, '');

describe('reading Zotero that is slow, stops, changes or is closed (Run 4 W2)', () => {
  it('tries a slow page again with a longer limit and a smaller page, and finishes', async () => {
    slow = { from: 100, to: 200, ms: 1500, minLimit: 25 };
    const got = await api().items(ME);
    expect(got.items).toHaveLength(250);
    expect(requests.some((r) => /start=100\b/.test(r) && /limit=25\b/.test(r))).toBe(true);
  });

  it('says which entries Zotero did not answer for, keeps what was read, and goes on from there with Try again', async () => {
    dead = true;
    const a = api();
    const failed = await a.items(ME).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ZoteroReadError);
    expect((failed as Error).message).toBe('Zotero did not answer for 2 seconds while reading entries 101 to 200. Zotero may be busy syncing or indexing. Try again: what was read is kept.');
    dead = false;
    requests = [];
    expect((await a.items(ME)).items).toHaveLength(250);
    // One entry to see that nothing changed, then from entry 101 on: the first hundred are not read again.
    expect(requests[0]).toMatch(/limit=1\b/);
    expect(requests.slice(1).every((r) => !/start=0\b/.test(r))).toBe(true);
  });

  it('reads everything again when the library changed meanwhile', async () => {
    dead = true;
    const a = api();
    await a.items(ME).catch(() => {});
    dead = false;
    version++;
    requests = [];
    expect((await a.items(ME)).items).toHaveLength(250);
    expect(requests.some((r) => /start=0\b/.test(r) && /limit=100\b/.test(r))).toBe(true);
  });

  it('starts again once when the library changes during the read, and never mixes two versions', async () => {
    changeOnce = 1;
    const got = await api().items(ME);
    expect(got.items).toHaveLength(250);
    expect(new Set(got.items.map((i) => i.key)).size).toBe(250);
    expect(requests.filter((r) => /start=0\b/.test(r))).toHaveLength(2);
  });

  it('reads only the chosen collection, with the notes, files and annotations below its papers', async () => {
    const got = await api().collectionItems(ME, ['COLLAAAA']);
    expect(got.items.filter((i) => i.itemType === 'journalArticle')).toHaveLength(60);
    expect(got.items.map((i) => i.key)).toEqual(expect.arrayContaining(['A0000000', 'N0000000', 'M0000000']));
    // Never the whole library.
    expect(requests.some((r) => r.startsWith('/api/users/0/items?'))).toBe(false);
  });

  it('reports progress and the timing of each request, and can be stopped', async () => {
    const seen: ZoteroReadProgress[] = [];
    const timings: ZoteroTiming[] = [];
    const a = api();
    await a.reading({ progress: (p) => seen.push(p), timings }, () => a.items(ME));
    expect(seen.at(-1)).toMatchObject({ phase: 'entries', total: 250 });
    expect(seen.map((p) => p.asking)).toContain('entries 101 to 200');
    expect(timings.map((t) => t.entries)).toEqual([100, 100, 50]);
    expect(timings.every((t) => t.status === 200 && t.ms >= 0 && !/Paper/.test(t.what))).toBe(true);
    const stop = new AbortController();
    slow = { from: 0, to: 300, ms: 500, minLimit: 0 };
    const stopped = a.reading({ signal: stop.signal }, () => a.items(ME));
    setTimeout(() => stop.abort(), 20);
    await expect(stopped).rejects.toThrow(/You stopped reading Zotero/);
  });

  it('tells a closed Zotero, one whose local API is off, an absent one and a running one apart', async () => {
    expect(await api().check()).toMatchObject({ state: 'ok', entries: 250 });
    apiOn = false;
    expect((await api().check()).state).toBe('api-off');
    ping = 'dead';
    expect((await api().check()).state).toBe('closed');
    expect((await api(false).check())).toMatchObject({ state: 'absent', message: expect.stringMatching(/not found where it is usually installed/) });
  });

  it('tells a busy, a slow, a refusing Zotero and another program apart (review R4-1-09)', async () => {
    pingDelay = 900;
    expect((await api().check()).state).toBe('busy');
    pingDelay = 0;
    entryDelay = 1400;
    expect((await api().check()).state).toBe('busy');
    entryDelay = 600;
    expect((await api().check())).toMatchObject({ state: 'slow', entries: 250 });
    entryDelay = 0;
    entryStatus = 401;
    expect((await api().check()).state).toBe('unauthorized');
    entryStatus = 200;
    zoteroHeaders = false;
    expect((await api().check()).state).toBe('not-zotero');
    zoteroHeaders = true;
    pingStatus = 500;
    expect((await api().check()).state).toBe('not-zotero');
  });

  it('a collection read that fails below its papers keeps the lists read, and Try again asks none of them again (review R4-1-01)', async () => {
    const a = api();
    deadChildren = new Set(['A0000000']);
    const failed = await a.collectionItems(ME, ['COLLAAAA']).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ZoteroReadError);
    const before = new Set(requests.filter((r) => !/limit=1\b/.test(r)).map((r) => r.replace(/\?.*$/, '')));
    expect(before.has('/api/users/0/collections/COLLAAAA/items/top')).toBe(true);
    deadChildren = new Set();
    requests = [];
    const got = await a.collectionItems(ME, ['COLLAAAA']);
    expect(got.items.map((i) => i.key)).toEqual(expect.arrayContaining(['A0000000', 'N0000000', 'M0000000']));
    // One entry for the version, then only what was not read: the annotations of the file.
    expect(requests[0]).toMatch(/limit=1\b/);
    expect(requests.slice(1).map((r) => r.replace(/\?.*$/, ''))).toEqual(['/api/users/0/items/A0000000/children']);
  });

  it('Stop below the papers keeps the lists read; Try again at the same version asks only what was not read (review R4-1b-04)', async () => {
    const a = api();
    const stop = new AbortController();
    deadChildren = new Set(['A0000000']);
    const stopped = a.reading({ signal: stop.signal }, () => a.collectionItems(ME, ['COLLAAAA']));
    // Stopped while the list that never answers is being asked: every other list has been read by then.
    await vi.waitFor(() => { if (!requests.some((r) => r.startsWith('/api/users/0/items/A0000000/children'))) throw new Error('not yet'); }, { timeout: 5000, interval: 5 });
    stop.abort();
    await expect(stopped).rejects.toThrow(/You stopped reading Zotero/);
    deadChildren = new Set();
    requests = [];
    await a.collectionItems(ME, ['COLLAAAA']);
    expect(requests[0]).toMatch(/collections\/COLLAAAA\/items\/top\?.*limit=1\b/);
    expect(requests.slice(1).map(path)).toEqual(['/api/users/0/items/A0000000/children']);
  });

  it('kept lists are let go after 30 minutes, counted from when the read failed, not from when each was read (review R4-1b-03)', async () => {
    const a = api(undefined, true);
    deadChildren = new Set(['A0000000']);
    // The lists are read at minute 0; the read fails at minute 29.
    const failing = a.collectionItems(ME, ['COLLAAAA']).catch(() => {});
    await new Promise((r) => setTimeout(r, 60));
    clock = 29 * MIN;
    await failing;
    deadChildren = new Set();
    // Minute 40: 11 minutes after the failure, the lists are still there.
    clock = 40 * MIN;
    requests = [];
    await a.collectionItems(ME, ['COLLAAAA']);
    expect(requests.slice(1).map(path)).toEqual(['/api/users/0/items/A0000000/children']);
    // Failed again and left for 31 minutes: nothing is kept, everything is asked.
    deadChildren = new Set(['A0000000']);
    await a.collectionItems(ME, ['COLLAAAA']).catch(() => {});
    deadChildren = new Set();
    clock += 31 * MIN;
    requests = [];
    await a.collectionItems(ME, ['COLLAAAA']);
    expect(requests.some((r) => /limit=1\b/.test(r))).toBe(false);
    expect(requests.some((r) => r.startsWith('/api/users/0/collections/COLLAAAA/items/top?format=json&limit=100'))).toBe(true);
  });

  it('a read longer than 30 minutes keeps its first lists: the clock passes minute 35 before a list fails, and Try again asks only that list (review R4-2-09)', async () => {
    const a = api(undefined, true);
    deadChildren = new Set(['A0000000']);
    childDelay = 20;
    const failing = a.collectionItems(ME, ['COLLAAAA']).catch(() => {});
    // The papers' list is read at minute 0; the first lists below them are asked; then the clock is at minute 35.
    await vi.waitFor(() => expect(requests.some((r) => /\/children/.test(r))).toBe(true));
    clock = 35 * MIN;
    await failing;
    deadChildren = new Set();
    childDelay = 0;
    clock = 36 * MIN;
    requests = [];
    await a.collectionItems(ME, ['COLLAAAA']);
    expect(requests[0]).toMatch(/collections\/COLLAAAA\/items\/top\?.*limit=1\b/);
    expect(requests.slice(1).map(path)).toEqual(['/api/users/0/items/A0000000/children']);
  });

  it('a kept collection list is read again when the collection has more or fewer papers at the same version (review R4-1b-03)', async () => {
    const a = api();
    deadChildren = new Set(['A0000000']);
    await a.collectionItems(ME, ['COLLAAAA']).catch(() => {});
    deadChildren = new Set();
    trashedInCollection = true; // one more entry in the list; the version stays
    requests = [];
    await a.collectionItems(ME, ['COLLAAAA']);
    expect(requests.some((r) => r.startsWith('/api/users/0/collections/COLLAAAA/items/top?format=json&limit=100'))).toBe(true);
  });

  it('a whole read kept part-way starts again when the list has another size at the same version (review R4-1b-04)', async () => {
    dead = true;
    const a = api();
    await a.items(ME).catch(() => {});
    dead = false;
    TOP.push({ key: 'EXTRA001', version: 1, data: { key: 'EXTRA001', version: 1, itemType: 'journalArticle', title: 'Added', collections: ['COLLBBBB'] } });
    try {
      requests = [];
      expect((await a.items(ME)).items).toHaveLength(251);
      // The one entry asked first already shows the other size: the next request starts from the beginning, not at 101.
      expect(requests[0]).toMatch(/limit=1\b/);
      expect(requests[1]).toMatch(/start=0\b/);
    } finally {
      TOP.pop();
    }
  });

  it('pages that repeat entries let go of what was kept: the next read starts from the beginning (review R4-1b-04)', async () => {
    dead = true;
    const a = api();
    await a.items(ME).catch(() => {});
    dead = false;
    repeatPages = true;
    await expect(a.items(ME)).rejects.toThrow(/returned the same entries twice/);
    repeatPages = false;
    requests = [];
    expect((await a.items(ME)).items).toHaveLength(250);
    expect(requests[0]).toMatch(/start=0\b.*limit=100\b|limit=100\b.*start=0\b/);
  });

  it('the measurement uses nothing kept: it asks and times every list (review R4-1b-03)', async () => {
    const a = api();
    deadChildren = new Set(['A0000000']);
    await a.collectionItems(ME, ['COLLAAAA']).catch(() => {});
    deadChildren = new Set();
    requests = [];
    const timings: ZoteroTiming[] = [];
    await a.reading({ timings, fresh: true }, () => a.collectionItems(ME, ['COLLAAAA']));
    expect(requests.some((r) => /limit=1\b/.test(r))).toBe(false);
    expect(requests.some((r) => r.startsWith('/api/users/0/collections/COLLAAAA/items/top?format=json&limit=100'))).toBe(true);
    expect(requests.filter((r) => /\/children/.test(r)).length).toBeGreaterThanOrEqual(60);
  });

  it('Stop below the papers keeps the lists read too, and a changed library is read again from the start', async () => {
    const a = api();
    const stop = new AbortController();
    deadChildren = new Set(['A0000000']);
    const stopped = a.reading({ signal: stop.signal }, () => a.collectionItems(ME, ['COLLAAAA']));
    await vi.waitFor(() => { if (!requests.some((r) => r.startsWith('/api/users/0/items/A0000000/children'))) throw new Error('not yet'); }, { timeout: 5000, interval: 5 });
    stop.abort();
    await expect(stopped).rejects.toThrow(/You stopped reading Zotero/);
    deadChildren = new Set();
    version++;
    requests = [];
    await a.collectionItems(ME, ['COLLAAAA']);
    expect(requests.filter((r) => r.startsWith('/api/users/0/collections/COLLAAAA/items/top') && !/limit=1\b/.test(r)).length).toBe(1);
  });

  it('a finished collection read keeps nothing: the next import reads Zotero as it is then', async () => {
    const a = api();
    await a.collectionItems(ME, ['COLLAAAA']);
    requests = [];
    await a.collectionItems(ME, ['COLLAAAA']);
    expect(requests.some((r) => r.startsWith('/api/users/0/collections/COLLAAAA/items/top?format=json&limit=100'))).toBe(true);
  });

  it('when one list fails, the other lists of the read stop asking (review R4-1-02, R4-1b-01)', async () => {
    // One list is refused at once while the others take a while and most are still to be asked.
    failChildren = new Set([key(1)]);
    childDelay = 300;
    const a = api();
    await expect(a.collectionItems(ME, ['COLLAAAA'], 4)).rejects.toBeTruthy();
    const after = requests.length;
    await new Promise((r) => setTimeout(r, 1000));
    expect(requests.length).toBe(after);
    // The four workers' first lists and no more: without the stop, all 60 would be asked before the failure is told.
    expect(requests.filter((r) => /\/children/.test(r)).length).toBeLessThanOrEqual(4);
  });

  it('asks no list below an entry that has none, nor below a note (review R4-1-11)', async () => {
    const withCounts = TOP.map((x) => ({ ...x, meta: { numChildren: x.key === key(0) ? 2 : 0 } }));
    const saved = TOP.splice(0, TOP.length, ...withCounts);
    try {
      await api().collectionItems(ME, ['COLLAAAA']);
      const asked = requests.filter((r) => /\/children/.test(r)).map((r) => r.replace(/\?.*$/, ''));
      expect([...new Set(asked)]).toEqual(['/api/users/0/items/I0000000/children', '/api/users/0/items/A0000000/children']);
    } finally {
      TOP.splice(0, TOP.length, ...saved);
    }
  });

  it('a version change between two lists of one collection read starts it again, and never mixes them (review R4-1-09)', async () => {
    let bumped = false;
    const a = api();
    // The second collection is read at a later version than the first, once.
    const real = server.listeners('request')[0] as (req: http.IncomingMessage, res: http.ServerResponse) => void;
    server.removeAllListeners('request');
    server.on('request', (req, res) => { if (!bumped && req.url!.includes('COLLBBBB') && !req.url!.includes('limit=1&')) { bumped = true; version++; } real(req, res); });
    try {
      const got = await a.collectionItems(ME, ['COLLAAAA', 'COLLBBBB']);
      expect(got.items.filter((i) => i.itemType === 'journalArticle')).toHaveLength(250);
      expect(requests.filter((r) => r.startsWith('/api/users/0/collections/COLLAAAA/items/top?format=json&limit=100')).length).toBe(2);
    } finally {
      server.removeAllListeners('request');
      server.on('request', real);
    }
  });

  it('reads a library of 50,000 entries in pages, with one slow page tried again, within a minute (performance case)', async () => {
    const many = Array.from({ length: 50_000 }, (_, i) => ({ key: `B${String(i).padStart(7, '0')}`, version: 1, data: { key: `B${String(i).padStart(7, '0')}`, version: 1, itemType: 'note', note: 'x' } }));
    const big = http.createServer((req, res) => {
      const u = new URL(req.url!, 'http://x');
      const start = Number(u.searchParams.get('start') ?? 0);
      const limit = Number(u.searchParams.get('limit') ?? 25);
      const answer = () => { res.setHeader('total-results', '50000'); res.setHeader('last-modified-version', '9'); res.setHeader('zotero-api-version', '3'); res.end(JSON.stringify(many.slice(start, start + limit))); };
      // The page at 30,000 is slow at the first size, as a page of a busy Zotero.
      if (start === 30_000 && limit === 100) setTimeout(answer, 1500); else answer();
    });
    await listenOnLoopback(big);
    const at = `http://127.0.0.1:${(big.address() as AddressInfo).port}/api/`;
    const reader = new ZoteroLocalApi(new Gateway({
      routes: { 'zotero-loopback': { destinations: [at], methods: ['GET'], timeoutMs: 6000, maxResponseBytes: 1 << 22, maxRedirects: 0, loopback: true, headers: ['zotero-api-version', 'accept'] } },
      policy: () => null, personalPolicy: () => ({ routes: new Set(['zotero-loopback'] as const) }), offline: () => false, log: () => {},
    }), at, [], { attempts: ATTEMPTS, sleep: async () => {} });
    const t0 = Date.now();
    const seen: ZoteroReadProgress[] = [];
    const got = await reader.reading({ progress: (p) => seen.push(p) }, () => reader.items(ME));
    const took = Date.now() - t0;
    await new Promise<void>((r) => big.close(() => r()));
    expect(got.items).toHaveLength(50_000);
    expect(seen.some((p) => p.retry?.attempt === 2)).toBe(true);
    expect(took).toBeLessThan(60_000);
    console.log(`50,000 entries read in ${took} ms`);
  }, 90_000);
});
