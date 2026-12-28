import { Gateway } from '@researchbase/core/net/gateway';
import { Graph, GraphError, PART } from './graph';
import { FakeGraph, said, someBytes } from './testing';

// Microsoft Graph through a stand-in made from its documentation (TC-MS-03). No service was asked.
let fake: FakeGraph;
let graph: Graph;
beforeEach(() => { fake = new FakeGraph(); graph = new Graph(fake.options()); });

const big = someBytes(2 * PART + 12_345);
const send = (bytes = big, o: Parameters<Graph['upload']>[4] = {}) => graph.upload('me/drive/items/app:/a.rbb', 'a.rbb', bytes.byteLength, async (at, n) => bytes.subarray(at, at + n), o);
const only = () => [...fake.files.values()];
const puts = () => fake.asked.filter((a) => a.method === 'PUT').map((a) => a.headers['content-range']);
const code = (c: string) => expect.objectContaining({ code: c });

describe('an upload in parts', () => {
  it('arrives whole, in parts of the size Graph asks for, and the token goes to Graph only', async () => {
    const sent: number[] = [];
    expect(await send(big, { sent: (n) => sent.push(n) })).toMatchObject({ name: 'a.rbb', size: big.byteLength });
    expect(Buffer.compare(only()[0]!.bytes, big)).toBe(0);
    expect(puts()).toEqual([`bytes 0-${PART - 1}/${big.byteLength}`, `bytes ${PART}-${2 * PART - 1}/${big.byteLength}`, `bytes ${2 * PART}-${big.byteLength - 1}/${big.byteLength}`]);
    expect(sent).toEqual([PART, 2 * PART]);
    for (const a of fake.asked) expect([a.url, !!a.headers.authorization]).toEqual([a.url, new URL(a.url).host === 'graph.microsoft.com']);
    expect(fake.logged.join()).not.toMatch(/token-1|tempauth|secret/);
  });

  it('goes on where the service stands after a break, a busy answer and a part that had arrived', async () => {
    let n = 0;
    fake.before = async (a) => {
      if (a.method !== 'PUT') return null;
      n += 1;
      if (n === 2) throw new TypeError('cut');
      if (n === 3) return said(503, 'serviceNotAvailable', { 'retry-after': '7' });
      return null;
    };
    await send();
    expect(Buffer.compare(only()[0]!.bytes, big)).toBe(0);
    expect(fake.waited).toContain(7_000);
    // The answer to a part is lost after it arrived: it is not sent again.
    fake = new FakeGraph();
    graph = new Graph(fake.options());
    let lost = false;
    const real = fake.link;
    const o = fake.options();
    graph = new Graph({ ...o, links: (routes) => new Gateway({ routes, policy: () => null, personalPolicy: () => ({ routes: new Set(['storage-link'] as const) }), offline: () => false, log: () => undefined,
      fetch: async (url, init) => { const r = await real(url, init); if (init.method === 'PUT' && !lost) { lost = true; throw new TypeError('cut'); } return r; } }) });
    await send();
    // After a break the parts are smaller, and each starts where the last one ended.
    expect(puts()).toHaveLength(4);
    expect(Buffer.compare(only()[0]!.bytes, big)).toBe(0);
  });

  it('over a line that never carries a large part it sends smaller ones (review M44-14)', async () => {
    fake.before = (a) => { if (a.method === 'PUT' && a.bytes > 2_000_000) throw new TypeError('cut'); return null; };
    await send();
    expect(Buffer.compare(only()[0]!.bytes, big)).toBe(0);
    expect(fake.asked.filter((a) => a.method === 'PUT' && a.bytes > 2_000_000)).toHaveLength(3);
  });

  it('when only the answer to the last part is lost the file is there, and a file of another size is not left (review M44-10)', async () => {
    const service = fake.link;
    const losing = (change: () => void) => {
      let last = false;
      graph = new Graph({ ...fake.options(), links: (routes) => new Gateway({ routes, policy: () => null, personalPolicy: () => ({ routes: new Set(['storage-link'] as const) }), offline: () => false, log: () => undefined,
        fetch: async (url, init) => { const r = await service(url, init); if (r.status === 201 && !last) { last = true; change(); throw new TypeError('cut'); } return r; } }) });
    };
    losing(() => undefined);
    expect(await send()).toMatchObject({ name: 'a.rbb', size: big.byteLength });
    expect(only()).toHaveLength(1);
    fake.files.clear();
    losing(() => { only()[0]!.bytes = someBytes(7); });
    await expect(send()).rejects.toEqual(code('not-understood'));
    expect(only()).toEqual([]);
  });

  it('asked for a long quiet it refuses at once until that is over, without asking again (review M44-07)', async () => {
    let now = 1_000_000;
    graph = new Graph({ ...fake.options(), longestWaitMs: 5_000, now: () => now });
    const f = fake.put('a', someBytes(5));
    fake.before = () => said(429, 'activityLimitReached', { 'retry-after': '120' });
    const ask = () => graph.item(`me/drive/items/${f.id}`);
    await expect(ask()).rejects.toEqual(code('busy'));
    fake.before = () => null;
    now += 119_000;
    await expect(ask()).rejects.toEqual(code('busy'));
    expect([fake.asked.length, fake.waited]).toEqual([1, []]);
    now += 1_001;
    expect(await ask()).toMatchObject({ size: 5 });
    // Without a time named the pauses stay below the limit, and it ends.
    fake.before = () => said(503);
    await expect(ask()).rejects.toEqual(code('busy'));
    expect(fake.waited).toEqual([1_000, 2_000, 4_000]);
  });

  it('asks what is expected after 416, and begins again once when the session is gone', async () => {
    let n = 0;
    fake.before = (a) => (a.method === 'PUT' && ++n === 2 ? said(416, 'invalidRange') : null);
    await send();
    expect(only()).toHaveLength(1);
    fake.files.clear();
    n = 0;
    fake.before = (a) => { if (a.method === 'PUT' && ++n === 2) fake.sessions.clear(); return null; };
    await send();
    expect(Buffer.compare(only()[0]!.bytes, big)).toBe(0);
    fake.files.clear();
    fake.before = (a) => { if (a.method === 'PUT') fake.sessions.clear(); return null; };
    await expect(send()).rejects.toEqual(code('unreachable'));
    expect(only()).toEqual([]);
  });

  it('never replaces a file, says when there is no room, and leaves no session behind', async () => {
    fake.put('a.rbb', someBytes(3));
    await expect(send()).rejects.toEqual(code('exists'));
    expect(only().map((f) => f.bytes.byteLength)).toEqual([3]);
    expect(fake.sessions.size).toBe(0);
    fake.files.clear();
    fake.before = (a) => (a.method === 'PUT' ? said(507, 'quotaLimitReached') : null);
    await expect(send()).rejects.toEqual(code('full'));
    expect([fake.sessions.size, only().length]).toEqual([0, 0]);
  });

  it('stops when asked, and gives up when nothing arrives any more', async () => {
    const stop = new AbortController();
    await expect(send(big, { signal: stop.signal, sent: () => stop.abort() })).rejects.toEqual(code('cancelled'));
    expect([fake.sessions.size, puts().length]).toEqual([0, 1]);
    fake.asked.length = 0;
    fake.before = (a) => { if (a.method === 'PUT') throw new TypeError('cut'); return null; };
    await expect(send()).rejects.toEqual(code('unreachable'));
    expect(puts()).toHaveLength(6);
  });

  it.each([
    ['another scheme', { uploadUrl: 'http://upload.example.net/x' }], ['nothing', {}], ['a name in it', { uploadUrl: 'https://me:pw@upload.example.net/x' }],
  ])('does not send to an address with %s', async (_n, answer) => {
    fake.before = (a) => (a.method === 'POST' ? Response.json(answer) : null);
    await expect(send()).rejects.toEqual(code('not-understood'));
    expect(puts()).toEqual([]);
  });

  it('does not take a place beyond the file, or none, for an answer', async () => {
    for (const nextExpectedRanges of [['999999999-'], ['-5'], [], 'x']) {
      fake.before = (a) => (a.method === 'PUT' ? Response.json({ nextExpectedRanges }, { status: 202 }) : null);
      await expect(send()).rejects.toEqual(code('not-understood'));
    }
  });
});

it('a file that Microsoft has with another size, or that changed here while it was sent, did not arrive', async () => {
  fake.before = (a) => (a.method === 'PUT' ? Response.json({ id: 'i', name: 'a.rbb', size: 3, file: {} }, { status: 201 }) : null);
  await expect(send()).rejects.toEqual(code('not-understood'));
  fake.before = () => null;
  fake.sessions.clear();
  await expect(graph.upload('me/drive/items/app:/a.rbb', 'a.rbb', 100, async () => someBytes(99))).rejects.toThrow('changed while it was sent');
  expect([only().length, fake.sessions.size]).toEqual([0, 0]);
});

describe('a request to Graph', () => {
  const ask = () => graph.item('me/drive/special/approot');

  it('gets one new token when the first is refused, and then says that the sign-in has ended', async () => {
    const refused: (string | null)[] = [];
    graph = new Graph(fake.options(async (r) => { refused.push(r); return r === null ? 'old' : 'token-1'; }));
    expect(await ask()).toMatchObject({ id: 'app' });
    expect(refused).toEqual([null, 'old']);
    graph = new Graph(fake.options(async () => 'old'));
    fake.asked.length = 0;
    await expect(ask()).rejects.toEqual(code('signed-out'));
    expect(fake.asked).toHaveLength(2);
    graph = new Graph(fake.options(async () => null));
    await expect(ask()).rejects.toEqual(code('signed-out'));
    expect(fake.asked).toHaveLength(2);
  });

  it('waits as long as it is told, a few times, and not for ever', async () => {
    let n = 0;
    fake.before = () => (++n <= 2 ? said(429, 'TooManyRequests', n === 1 ? { 'retry-after': '10' } : {}) : null);
    await ask();
    expect(fake.waited).toEqual([10_000, 2_000]);
    fake.before = () => said(503);
    fake.asked.length = 0;
    await expect(ask()).rejects.toEqual(code('busy'));
    expect(fake.asked).toHaveLength(6);
    fake.waited.length = 0;
    fake.before = () => said(429, 'TooManyRequests', { 'retry-after': '3600' });
    await expect(ask()).rejects.toEqual(code('busy'));
    expect(fake.waited).toEqual([]);
  });

  it.each([[403, 'not-allowed'], [404, 'missing'], [409, 'exists'], [507, 'full'], [400, 'not-understood']])('status %i is told once as %s', async (status, c) => {
    fake.before = () => said(status);
    await expect(ask()).rejects.toEqual(code(c));
    expect(fake.asked).toHaveLength(1);
  });

  it('follows no redirect, where the token would go along, and takes nothing that is no answer', async () => {
    fake.before = () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.net/' } });
    await expect(ask()).rejects.toEqual(code('unreachable'));
    expect(fake.asked).toHaveLength(1);
    // Not even to another address of Graph.
    fake.before = () => new Response(null, { status: 302, headers: { location: 'https://graph.microsoft.com/v1.0/me' } });
    await expect(ask()).rejects.toEqual(code('unreachable'));
    expect(fake.asked).toHaveLength(2);
    fake.before = () => new Response('<html>Sign in</html>');
    await expect(ask()).rejects.toEqual(code('not-understood'));
    fake.before = () => { throw new TypeError('no network'); };
    await expect(ask()).rejects.toBeInstanceOf(GraphError);
  });

  it('lists every page, files only, and follows a next page at Graph alone', async () => {
    fake.page = 2;
    for (const n of ['a', 'b', 'c', 'd', 'e']) fake.put(n, someBytes(1));
    expect((await graph.children('me/drive/items/app')).map((f) => f.name)).toEqual(['a', 'b', 'c', 'd', 'e']);
    fake.before = () => Response.json({ value: [], '@odata.nextLink': 'https://elsewhere.example.net/v1.0/more' });
    fake.asked.length = 0;
    await expect(graph.children('me/drive/items/app')).rejects.toEqual(code('not-allowed'));
    expect(fake.asked).toHaveLength(1);
    for (const next of ['http://graph.microsoft.com/v1.0/more', 5, 'me/drive/items/app/children']) {
      fake.before = () => Response.json({ value: [], '@odata.nextLink': next });
      await expect(graph.children('me/drive/items/app'), String(next)).rejects.toEqual(code('not-understood'));
    }
    expect(fake.asked).toHaveLength(4);
  });

  it('removes a file, also one that is gone already', async () => {
    const f = fake.put('a', someBytes(1));
    expect([await graph.remove(`me/drive/items/${f.id}`), await graph.remove(`me/drive/items/${f.id}`)]).toEqual([true, false]);
  });
});

describe('a download', () => {
  const toFile = (a: { url: string }) => new URL(a.url).host === 'download.example.net';
  const get = async (id: string, signal?: AbortSignal) => {
    const parts: Uint8Array[] = [];
    await graph.download(`me/drive/items/${id}`, (p) => { parts.push(p); }, signal ? { signal } : {});
    return Buffer.concat(parts);
  };

  it('comes in pieces, without the token, with a new address when the first is not taken any more', async () => {
    const f = fake.put('a', big);
    let n = 0;
    fake.before = (a) => (toFile(a) && ++n === 2 ? said(401) : null);
    expect(Buffer.compare(await get(f.id), big)).toBe(0);
    const links = fake.asked.filter((a) => toFile(a));
    expect(links.map((a) => a.headers.range)).toEqual([0, 1, 1, 2].map((i) => `bytes=${i * PART}-${Math.min((i + 1) * PART, big.byteLength) - 1}`));
    expect(new Set(links.map((a) => a.url)).size).toBe(2);
    expect(links.every((a) => !a.headers.authorization)).toBe(true);
  });

  it('is refused when it is shorter, longer, or changed meanwhile', async () => {
    const f = fake.put('a', big);
    fake.before = (a) => (toFile(a) ? new Response(someBytes(10) as never, { status: 206 }) : null);
    await expect(get(f.id)).rejects.toEqual(code('not-understood'));
    fake.before = (a) => (toFile(a) ? new Response(big as never, { status: 200 }) : null);
    await expect(get(f.id)).rejects.toEqual(code('not-understood'));
    // The length of the part, but said to be the whole file.
    fake.before = (a) => (toFile(a) ? new Response(big.slice(0, PART) as never, { status: 200 }) : null);
    const take = vi.fn();
    await expect(graph.download(`me/drive/items/${f.id}`, take)).rejects.toEqual(code('not-understood'));
    expect(take).not.toHaveBeenCalled();
    fake.before = (a) => { if (!toFile(a)) return null; f.bytes = someBytes(7); return said(404); };
    await expect(get(f.id)).rejects.toEqual(code('not-understood'));
    // The address of a file that Graph still names does not know it: that is trouble, not a file that is missing.
    const kept = fake.put('c', big);
    for (const status of [404, 410]) {
      fake.before = (a) => (toFile(a) ? said(status) : null);
      await expect(get(kept.id), String(status)).rejects.toEqual(code('busy'));
    }
    const small = fake.put('b', someBytes(100));
    fake.before = (a) => (toFile(a) ? new Response(small.bytes as never, { status: 200 }) : null);
    expect(await get(small.id)).toHaveLength(100);
  });

  it('ends after a few tries, and at once when it is stopped', async () => {
    const f = fake.put('a', big);
    fake.before = (a) => (toFile(a) ? said(503) : null);
    await expect(get(f.id)).rejects.toEqual(code('busy'));
    const stop = new AbortController();
    stop.abort();
    await expect(get(f.id, stop.signal)).rejects.toEqual(code('cancelled'));
  });
});
