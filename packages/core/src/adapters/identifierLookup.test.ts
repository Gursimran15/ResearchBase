import { Gateway, ROUTES, type GatewayLogEntry, type Route } from '../net/gateway';
import { IdentifierLookup, LOOKUP_SPACING_MS, LOOKUP_USER_AGENT, LookupError, retryAfterMs, type LookupPacing } from './identifierLookup';

let log: GatewayLogEntry[];
let asked: { url: string; headers: Record<string, string> }[];
beforeEach(() => { log = []; asked = []; });

/** A gateway with the real routes and a fake network that answers from the given table. */
function lookup(answers: Record<string, () => Response>, opts: { personal?: Route[]; offline?: boolean; pacing?: LookupPacing } = {}) {
  return new IdentifierLookup(new Gateway({
    fetch: async (url, init) => {
      asked.push({ url, headers: init.headers });
      const a = answers[url];
      if (!a) throw new TypeError('fetch failed');
      return a();
    },
    policy: () => null,
    personalPolicy: () => ({ routes: new Set(opts.personal ?? ['identifier-lookup']) }),
    offline: () => opts.offline ?? false,
    log: (e) => log.push(e),
  }), [], opts.pacing);
}

/** A clock that only moves when the lookup waits, recording each wait. */
function fakeClock() {
  const c = { t: 1_000_000, waits: [] as number[] };
  const pacing: LookupPacing = { now: () => c.t, sleep: async (ms) => { c.waits.push(ms); c.t += ms; } };
  return { c, pacing };
}

const CROSSREF = 'https://api.crossref.org/works/10.1234%2Fabc';
const ARXIV = 'https://export.arxiv.org/api/query?id_list=2301.01234&max_results=1';
const json = (x: unknown, status = 200) => () => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });

describe('IdentifierLookup (REQ-LIB-02), with a fake network', () => {
  it('looks a DOI up at Crossref and sends only the identifier', async () => {
    const r = await lookup({ [CROSSREF]: json({ status: 'ok', message: { DOI: '10.1234/abc', type: 'journal-article', title: ['A Title'], issued: { 'date-parts': [[2020]] } } }) }).lookup('https://doi.org/10.1234/abc');
    expect(r.identifier).toEqual({ kind: 'doi', value: '10.1234/abc' });
    expect(r.record).toMatchObject({ title: 'A Title', year: 2020, doi: '10.1234/abc', status: 'published' });
    // Only the identifier, and the application's generic name (no person, address or installation; review M9-02).
    expect(asked).toEqual([{ url: CROSSREF, headers: { accept: 'application/json', 'user-agent': LOOKUP_USER_AGENT } }]);
    expect(log.map((e) => [e.route, e.host, e.outcome])).toEqual([['identifier-lookup', 'api.crossref.org', 'sent']]);
  });

  it('looks an arXiv identifier up at arXiv', async () => {
    const atom = '<feed><entry><id>http://arxiv.org/abs/2301.01234v1</id><published>2023-01-03T00:00:00Z</published><title>T</title><summary>S</summary><author><name>Ana Ruiz</name></author></entry></feed>';
    const r = await lookup({ [ARXIV]: () => new Response(atom, { status: 200 }) }).lookup('arXiv:2301.01234v1');
    expect(r.record).toMatchObject({ title: 'T', arxiv: '2301.01234', status: 'preprint', year: 2023 });
  });

  it('refuses text that is no identifier before sending anything', async () => {
    await expect(lookup({}).lookup('https://example.org/paper')).rejects.toMatchObject({ reason: 'not-an-identifier' });
    expect(asked).toEqual([]);
  });

  it('sends nothing when offline or when the policy does not allow lookups', async () => {
    await expect(lookup({}, { offline: true }).lookup('10.1234/abc')).rejects.toMatchObject({ reason: 'denied' });
    await expect(lookup({}, { personal: [] }).lookup('10.1234/abc')).rejects.toMatchObject({ reason: 'denied' });
    expect(asked).toEqual([]);
    expect(lookup({}, { offline: true }).available().ok).toBe(false);
  });

  it('explains an unknown identifier, an unreachable service and a broken answer', async () => {
    await expect(lookup({ [CROSSREF]: json({}, 404) }).lookup('10.1234/abc')).rejects.toMatchObject({ reason: 'not-found' });
    await expect(lookup({}).lookup('10.1234/abc')).rejects.toMatchObject({ reason: 'unreachable' });
    await expect(lookup({ [CROSSREF]: () => new Response('<html>', { status: 200 }) }).lookup('10.1234/abc')).rejects.toMatchObject({ reason: 'bad-answer' });
    await expect(lookup({ [CROSSREF]: json({}, 503) }).lookup('10.1234/abc')).rejects.toMatchObject({ reason: 'unreachable' });
    await expect(lookup({ [ARXIV]: () => new Response('<feed></feed>', { status: 200 }) }).lookup('2301.01234')).rejects.toMatchObject({ reason: 'not-found' });
    await expect(lookup({}).lookup('10.1234/abc')).rejects.toBeInstanceOf(LookupError);
    // Review M6-08: a refused question is not "try again later"; an entry for another paper is a bad answer; an arXiv
    // DOI goes to arXiv.
    await expect(lookup({ [ARXIV]: () => new Response('bad id', { status: 400 }) }).lookup('2301.01234')).rejects.toMatchObject({ reason: 'not-found', message: expect.stringMatching(/Check the identifier/) });
    await expect(lookup({ [CROSSREF]: json({}, 429) }).lookup('10.1234/abc')).rejects.toMatchObject({ reason: 'unreachable' });
    await expect(lookup({ [ARXIV]: () => new Response('<feed><entry><id>http://arxiv.org/abs/2301.99999v1</id><title>Other</title></entry></feed>', { status: 200 }) }).lookup('2301.01234')).rejects.toMatchObject({ reason: 'bad-answer' });
    const viaDoi = await lookup({ [ARXIV]: () => new Response('<feed><entry><id>http://arxiv.org/abs/2301.01234v2</id><title>T</title><published>2023-01-03</published></entry></feed>', { status: 200 }) }).lookup('10.48550/arXiv.2301.01234');
    expect(viaDoi).toMatchObject({ identifier: { kind: 'arxiv', value: '2301.01234' }, record: { title: 'T', arxiv: '2301.01234' } });
  });
});

describe('IdentifierLookup pacing and failures (review M9-02, M9-06)', () => {
  const crossref = () => json({ status: 'ok', message: { DOI: '10.1234/abc', type: 'journal-article', title: ['A Title'] } })();
  const atom = () => new Response('<feed><entry><id>http://arxiv.org/abs/2301.01234v1</id><title>T</title><author><name>Ana Ruiz</name></author></entry></feed>', { status: 200 });

  it('spaces two arXiv lookups by three seconds and two Crossref lookups by one, each service on its own', async () => {
    const { c, pacing } = fakeClock();
    const l = lookup({ [ARXIV]: atom, [CROSSREF]: crossref }, { pacing });
    await l.lookup('2301.01234');
    await l.lookup('10.1234/abc');
    expect(c.waits).toEqual([]);
    await l.lookup('2301.01234');
    await l.lookup('10.1234/abc');
    expect(c.waits).toEqual([LOOKUP_SPACING_MS.arxiv, LOOKUP_SPACING_MS.doi - LOOKUP_SPACING_MS.arxiv > 0 ? LOOKUP_SPACING_MS.doi - LOOKUP_SPACING_MS.arxiv : 0].filter((w) => w > 0));
    expect(asked).toHaveLength(4);
  });

  it('spaces two Crossref lookups in a row by one second, with no other service in between (M10-11)', async () => {
    const { c, pacing } = fakeClock();
    const l = lookup({ [CROSSREF]: crossref }, { pacing });
    await l.lookup('10.1234/abc');
    await l.lookup('10.1234/abc');
    expect(c.waits).toEqual([LOOKUP_SPACING_MS.doi]);
    expect(LOOKUP_SPACING_MS.doi).toBe(1000);
  });

  it('spaces two lookups started at once', async () => {
    const { c, pacing } = fakeClock();
    const l = lookup({ [ARXIV]: atom }, { pacing });
    await Promise.all([l.lookup('2301.01234'), l.lookup('2301.01234')]);
    expect(c.waits).toEqual([LOOKUP_SPACING_MS.arxiv]);
  });

  it('keeps the pause a busy service asks for, without sending, and says how long', async () => {
    const { c, pacing } = fakeClock();
    let busy = true;
    const l = lookup({ [CROSSREF]: () => (busy ? new Response('', { status: 429, headers: { 'retry-after': '120' } }) : crossref()) }, { pacing });
    await expect(l.lookup('10.1234/abc')).rejects.toThrow('Crossref is busy and asked for a pause. Try again in 120 s.');
    busy = false;
    c.t += 60_000;
    await expect(l.lookup('10.1234/abc')).rejects.toThrow('Try again in 60 s.');
    expect(asked).toHaveLength(1);
    c.t += 60_000;
    await expect(l.lookup('10.1234/abc')).resolves.toMatchObject({ record: { title: 'A Title' } });
  });

  it('reads Retry-After as seconds or a date, and ignores anything else', () => {
    expect(retryAfterMs('30', 0)).toBe(30_000);
    expect(retryAfterMs(new Date(90_000).toUTCString(), 30_000)).toBe(60_000);
    expect(retryAfterMs('soon', 0)).toBeNull();
    expect(retryAfterMs(undefined, 0)).toBeNull();
  });

  it('says when a service does not answer in time', async () => {
    // The route's own limits, with a time limit of 50 ms instead of 20 s; the fake network waits until aborted.
    const l = new IdentifierLookup(new Gateway({
      routes: { 'identifier-lookup': { ...ROUTES['identifier-lookup']!, timeoutMs: 50 } },
      fetch: (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
      policy: () => null,
      personalPolicy: () => ({ routes: new Set(['identifier-lookup'] as const) }),
      offline: () => false,
      log: (e) => log.push(e),
    }));
    await expect(l.lookup('10.1234/abc')).rejects.toThrow('Crossref did not answer within 20 seconds.');
    expect(log.map((e) => e.outcome)).toEqual(['timeout']);
  });

  it('says in words why a service could not be reached', async () => {
    await expect(lookup({}).lookup('10.1234/abc')).rejects.toThrow('Crossref could not be reached (no connection, or the service did not answer).');
    const big = () => new Response(new Uint8Array(5 * 1024 * 1024), { status: 200 });
    await expect(lookup({ [CROSSREF]: big }).lookup('10.1234/abc')).rejects.toThrow('Crossref sent an answer larger than 4 MB, which is not read.');
    const away = () => new Response('', { status: 302, headers: { location: 'https://example.org/elsewhere' } });
    await expect(lookup({ [CROSSREF]: away }).lookup('10.1234/abc')).rejects.toThrow('The service redirected to a place ResearchBase does not send to. Try again later.');
  });
});
