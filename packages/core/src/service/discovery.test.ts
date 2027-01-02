import fs from 'node:fs';
import path from 'node:path';
import type { DiscoveryAsk, DiscoveryView } from '@researchbase/domain/client';
import { belowCut } from '@researchbase/domain/discovery/rank';
import { proposalsOf, theSure } from '@researchbase/domain/library/complete';
import type { Id } from '@researchbase/domain/types';
import type { FetchLike } from '../net/gateway';
import { pdfjsPackageDir } from '../pdf/extract';
import { InProcessExtractor } from '../pdf/inProcess';
import { syntheticPdf, tempDir } from '../testing';
import { LocalCore } from './localCore';
import type { SecretStore } from './serverSession';

// Searches outside the library through the application's core (REQ-GRF-03 to 06, 11, 13 to 15; TC-GRF-02, 03, 05, 07, 08). Stand-ins
// answer in the form the services document; no real service was asked. All papers are synthetic.
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let asked: { url: URL; headers: Record<string, string>; body: string }[];
let answer: (url: URL, body: string) => Response | Promise<Response>;
let kept: Map<string, string>;
let clock: number;

const send: FetchLike = async (url, init) => {
  const body = init.body ? new TextDecoder().decode(init.body as Uint8Array) : '';
  const entry = { url: new URL(url), headers: init.headers as Record<string, string>, body };
  asked.push(entry);
  const r = answer(entry.url, body);
  // As Node's fetch does it: a request that is stopped ends at once.
  return Promise.race([r, new Promise<never>((_, no) => init.signal?.addEventListener('abort', () => no(new DOMException('stopped', 'AbortError'))))]);
};
const secrets: SecretStore = { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); }, delete: async (k) => { kept.delete(k); } };
const open = async () => {
  core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()), network: { fetch: send, files: send }, host: { secrets, openBrowser: async () => false } as never, pacing: { now: () => clock, sleep: async (ms) => { clock += ms; } }, now: () => new Date(clock).toISOString() });
};

const W = (n: number) => `https://openalex.org/W${n}`;
interface W { n: number; title?: string; cites?: number[]; year?: number; by?: number; cited?: number; topic?: string; doi?: string; type?: string; at?: number; pdf?: string; licence?: string }
let world: W[];
const give = ({ n, title = `Synthetic paper number ${n}`, cites = [], year = 2020, by = n, cited = n, topic = 'Caching', doi = `10.5555/w${n}`, type = 'article', at = 1, pdf, licence = 'cc-by' }: W) => ({
  id: W(n), doi: `https://doi.org/${doi}`, ids: {}, title, publication_year: year, type, cited_by_count: cited, referenced_works: cites.map(W),
  authorships: [{ author: { id: `https://openalex.org/A${by}`, display_name: `Ada Example${by}`, type: 'human' }, raw_author_name: '' }], primary_location: { source: { id: `https://openalex.org/S${at}`, display_name: at === 1 ? 'Journal of Tests' : `Journal ${at}` }, landing_page_url: null },
  best_oa_location: pdf ? { landing_page_url: `https://repo.example.org/${n}`, pdf_url: pdf, license: licence, version: 'submittedVersion' } : null, open_access: { is_oa: !!pdf }, topics: topic ? [{ display_name: topic }] : [], abstract_inverted_index: null, is_retracted: false,
});
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
const atom = (entries: string) => new Response(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/"><opensearch:totalResults>1</opensearch:totalResults>${entries}</feed>`, { status: 200 });
const entry = (id: string, title: string) => `<entry><id>http://arxiv.org/abs/${id}v1</id><published>2026-12-01T00:00:00Z</published><title>${title}</title><summary>A.</summary><author><name>Bea Example</name></author></entry>`;
/** OpenAlex as far as it is used: one paper, some by their identifiers, what cites them, and words. */
const openAlex = (u: URL): Response => {
  const one = /^\/works\/(doi|arxiv):(.+)$/.exec(decodeURIComponent(u.pathname));
  if (one) { const w = world.find((x) => give(x).doi.endsWith(one[2]!)); return w ? json(give(w)) : json({}, 404); }
  const f = u.searchParams.get('filter') ?? '';
  const ids = (k: string) => [...(new RegExp(`${k}:([^,]*)`).exec(f)?.[1] ?? '').matchAll(/[WAS](\d+)/g)].map((m) => Number(m[1]));
  const words = u.searchParams.get('search')?.toLowerCase();
  const has = (w: W) => {
    if (words !== undefined) return give(w).title.toLowerCase().includes(words);
    if (f.startsWith('ids.openalex')) return ids('ids.openalex').includes(w.n);
    if (f.startsWith('cites')) return !!w.cites?.some((c) => ids('cites').includes(c)) && (w.year ?? 2020) >= Number(/from_publication_date:(\d{4})/.exec(f)?.[1] ?? 0);
    if ((w.year ?? 2020) < Number(/from_publication_date:(\d{4})/.exec(f)?.[1] ?? 0)) return false;
    return f.startsWith('primary_location') ? ids('source.id').includes(w.at ?? 1) : ids('author.id').includes(w.by ?? w.n);
  };
  const all = world.filter(has);
  const page = Number(u.searchParams.get('page') ?? 1);
  return json({ meta: { count: all.length }, results: all.slice((page - 1) * 50, page * 50).map(give) });
};
const services = (u: URL): Response => (u.host === 'api.openalex.org' ? openAlex(u) : u.host === 'api.crossref.org' ? (u.pathname === '/works' ? json({ message: { items: [], 'total-results': 0 } }) : json({}, 404)) : u.host === 'export.arxiv.org' ? atom('') : json({}, 500));

const snap = () => core.getSnapshot();
const paper = async (n: number, status = 'published'): Promise<Id> => {
  const plan = core.planReferences('a.bib', new TextEncoder().encode(`@article{k${n}, title = {Synthetic paper number ${n}}, author = {Example${n}, Ada}, year = 2020, doi = {10.5555/w${n}}}`));
  await core.applyReferences(plan.planId, [], { projectId: null, collectionId: null });
  const id = snap().works.find((w) => w.work.doi === `10.5555/w${n}`)!.work.id;
  // The person's word on it; without it a title goes nowhere (M51-01).
  if (status !== 'unconfirmed') await core.updateWork(id, { status } as never);
  return id;
};
const around = (workIds: Id[], relations: string[] = ['reference', 'citing', 'shared-reference', 'same-author', 'recent']) => ({ kind: 'around', workIds, relations }) as DiscoveryAsk;
const start = async (ask: DiscoveryAsk) => { const p = core.previewDiscovery(ask); if (!p.ok) throw new Error(p.reason); return core.startDiscovery(p.id); };
/** Everything the window would ask for, one page each. */
const all = async (v: DiscoveryView) => { for (const s of v.streams) v = await core.moreDiscovery(v.searchId, s.key); return v; };
const names = (v: DiscoveryView) => v.found.map((f) => Number(/\d+$/.exec(f.id)?.[0]));
/** The files that hold a word while the library is open, the journal included; SQLite locks the index of it. */
const onDisk = (word: string) => fs.readdirSync(t.dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.endsWith('-shm') && fs.readFileSync(path.join(e.parentPath, e.name)).includes(word)).map((e) => e.name);
/** An answer that never comes, and when it was asked for. */
const hanging = () => {
  let arrived = () => {};
  const there = new Promise<void>((r) => { arrived = r; });
  answer = () => { arrived(); return new Promise<Response>(() => {}); };
  return there;
};

beforeEach(async () => {
  t = tempDir();
  [asked, kept, clock, answer] = [[], new Map(), Date.parse('2026-12-19T10:00:00Z'), services];
  world = [{ n: 1, cites: [2, 3, 4] }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5, cites: [1] }, { n: 6, cites: [2, 3, 4], year: 2026 }, { n: 7, by: 1 }, { n: 8 }];
  await open();
});
afterEach(() => { core.close(); t.cleanup(); });

describe('a search around papers (REQ-GRF-03, TC-GRF-02)', () => {
  it('sends only the identifier that was shown, finds what is linked, and says why', async () => {
    const id = await paper(1);
    const p = core.previewDiscovery(around([id]));
    expect(p).toMatchObject({ ok: true, to: [{ host: 'api.openalex.org' }, { host: 'api.crossref.org' }], words: null, identifiers: [{ title: 'Synthetic paper number 1', value: 'doi:10.5555/w1' }], withheld: [] });
    expect(asked).toEqual([]);
    const first = await core.startDiscovery((p as { id: string }).id);
    expect(asked.map((a) => decodeURIComponent(a.url.pathname))).toEqual(['/works/doi:10.5555/w1']);
    expect(first).toMatchObject({ found: [], unknown: [], streams: [{ key: 'reference', total: 3 }, { key: 'citing' }, { key: 'shared-reference' }, { key: 'same-author' }, { key: 'recent' }] });
    const v = await all(first);
    expect(names(v).sort()).toEqual([2, 3, 4, 5, 6, 7]);
    const of = (n: number) => v.found.find((f) => f.id === `openalex:W${n}`)!;
    expect(of(2)).toMatchObject({ reasons: ['cited by “Synthetic paper number 1”'], to: [{ workId: id, how: 'cited' }], library: [] });
    expect(of(5).reasons).toEqual(['cites “Synthetic paper number 1”']);
    expect(of(6).reasons).toEqual(['has 3 references in common with “Synthetic paper number 1”']);
    expect(of(7).reasons).toEqual(['by Ada Example1, who also wrote “Synthetic paper number 1”']);
    // Nothing of the library but the identifier was in any address.
    for (const a of asked) expect(decodeURIComponent(a.url.href)).not.toMatch(/Synthetic|number/);
    expect(new Set(asked.map((a) => a.url.host))).toEqual(new Set(['api.openalex.org']));
  });

  it('a paper that is not public, has no identifier or is in a project that keeps its papers here is not sent, and it is said why (REQ-AI-04)', async () => {
    const [a, b, c, d] = [await paper(1), await paper(2, 'unpublished'), await paper(3, 'under-review'), await paper(4)];
    const project = await core.createProject({ workspaceId: snap().workspaces[0]!.id, name: 'Quiet', description: '', visibility: 'private' });
    await core.addToProject([d], project, null);
    const of = () => core.previewDiscovery(around([a, b, c, d]));
    expect(of()).toMatchObject({ identifiers: [{ value: 'doi:10.5555/w1' }, { value: 'doi:10.5555/w4' }], withheld: [{ why: 'it is not public' }, { why: 'it is not public' }] });
    const shown = of() as { id: string };
    await core.updateProject(project, { searches: 'off' });
    expect(of()).toMatchObject({ identifiers: [{ value: 'doi:10.5555/w1' }], withheld: [{}, {}, { title: 'Synthetic paper number 4', why: 'the project “Quiet” keeps its papers out of searches' }] });
    // What stays here stays here when the others go.
    await core.startDiscovery((of() as { id: string }).id);
    expect(asked.map((x) => decodeURIComponent(x.url.pathname))).toEqual(['/works/doi:10.5555/w1']);
    asked = [];
    // What was shown before the rule changed is not sent any more.
    await expect(core.startDiscovery(shown.id)).rejects.toThrow(/changed since it was shown/);
    expect(core.previewDiscovery(around([b]))).toMatchObject({ ok: false, withheld: [{ why: 'it is not public' }] });
    await core.updateWork(a, { doi: '' } as never);
    expect(core.previewDiscovery(around([a]))).toMatchObject({ ok: false, withheld: [{ why: 'it has no DOI and no arXiv identifier' }] });
    expect(core.previewDiscovery(around(['never']))).toMatchObject({ ok: false });
    expect(asked).toEqual([]);
  });

  it('is started once, and only services that are switched on are asked', async () => {
    const id = await paper(1);
    const p = core.previewDiscovery(around([id])) as { id: string };
    const v = await core.startDiscovery(p.id);
    await expect(core.startDiscovery(p.id)).rejects.toThrow(/started already/);
    await core.updateSettings({ discoveryProviders: { openalex: false } as never });
    expect(snap().settings.discoveryProviders).toMatchObject({ openalex: false, crossref: true, arxiv: true, unpaywall: false });
    const n = asked.length;
    expect((await core.moreDiscovery(v.searchId, 'citing')).streams.find((s) => s.key === 'citing')).toMatchObject({ problem: 'OpenAlex was switched off.', more: true });
    expect(asked).toHaveLength(n);
    await core.updateSettings({ discoveryProviders: { openalex: false, crossref: false, arxiv: true } as never });
    expect(core.previewDiscovery(around([id]))).toMatchObject({ ok: false, reason: expect.stringMatching(/arXiv cannot say who cites whom/) });
    expect(core.previewDiscovery({ kind: 'words', words: 'caches' })).toMatchObject({ ok: true, to: [{ host: 'export.arxiv.org' }] });
    await core.updateSettings({ discoveryProviders: { openalex: false, crossref: false, arxiv: false } as never });
    expect(core.previewDiscovery({ kind: 'words', words: 'caches' })).toMatchObject({ ok: false });
  });

  it('where OpenAlex does not know a paper, Crossref’s list of references stands in for it', async () => {
    const id = await paper(8);
    world = [];
    answer = (u) => (u.host === 'api.crossref.org' ? json({ message: { DOI: '10.5555/w8', title: ['Synthetic paper number 8'], type: 'journal-article', reference: [{ DOI: '10.5555/r1', 'article-title': 'A cited synthetic paper', year: '2011', author: 'Bea Example' }, { unstructured: 'no title' }] } }) : services(u));
    const v = await all(await start(around([id])));
    expect(v.streams).toMatchObject([{ service: 'Crossref', total: 1, seen: 1, more: false, label: expect.stringContaining('1 more without a title') }]);
    expect(v.found).toMatchObject([{ title: 'A cited synthetic paper', reasons: ['cited by “Synthetic paper number 8”'], canOpen: false }]);
    answer = () => json({}, 404);
    expect(await start(around([id]))).toMatchObject({ unknown: [{ title: 'Synthetic paper number 8' }], streams: [], found: [] });
  });

  it.each([
    ['fails', () => json({}, 500), /failed \(500\)/], ['asks for a pause', () => json({}, 429, { 'retry-after': '30' }), /asks for a pause of 30 s/], ['cannot be reached', () => { throw new TypeError('fetch failed'); }, /could not be reached/],
  ])('where OpenAlex %s at the start that is said, not taken for “does not know it”, and it can be asked again (review M40-02)', async (_n, give, why) => {
    const id = await paper(1);
    const own = { DOI: '10.5555/w1', title: ['Synthetic paper number 1'], type: 'journal-article', reference: [{ DOI: '10.5555/w2', 'article-title': 'Synthetic paper number 2', year: '2020' }] };
    const broken = (crossrefKnows: boolean) => (u: URL) => (u.host === 'api.openalex.org' ? give() : u.host === 'api.crossref.org' && crossrefKnows ? json({ message: own }) : json({}, 404));
    answer = broken(true);
    let v = await start(around([id]));
    const seed = `seed:${id}`;
    expect(v.streams).toMatchObject([{ key: seed, label: '“Synthetic paper number 1” at OpenAlex', total: null, more: true, problem: expect.stringMatching(why) }, { key: `crossref:${id}` }]);
    v = await core.moreDiscovery(v.searchId, seed);
    expect(v.streams[0]).toMatchObject({ more: true, problem: expect.stringMatching(/failed|pause|reached/) });
    answer = services;
    clock += 60_000;
    v = await core.moreDiscovery(v.searchId, seed);
    expect(v.streams[0]).toMatchObject({ key: seed, more: false, total: 1 });
    expect(v.streams[0]!.problem).toBeUndefined();
    expect(v.streams.map((s) => s.key)).toEqual(expect.arrayContaining([`reference:${id}`, `citing:${id}`, `shared-reference:${id}`, `same-author:${id}`, `recent:${id}`]));
    expect(names(await all(v)).sort()).toEqual([2, 3, 4, 5, 6, 7]);

    // Where no other service has it either, it could not be looked up: that is not “not found”.
    answer = broken(false);
    clock += 60_000;
    v = await start(around([id]));
    expect(v).toMatchObject({ unknown: [{ title: 'Synthetic paper number 1', how: 'failed' }], streams: [{ key: seed, more: true }] });
    expect(v.unknown[0]).not.toHaveProperty('workId');
    answer = services;
    clock += 60_000;
    v = await core.moreDiscovery(v.searchId, seed);
    expect(v.unknown).toEqual([]);
    expect(names(await all(v))).toContain(5);
  });

  it('a paper that OpenAlex turns out not to know is not asked about for ever', async () => {
    const id = await paper(1);
    answer = () => json({}, 500);
    let v = await start(around([id]));
    answer = () => json({}, 404);
    clock += 60_000;
    v = await core.moreDiscovery(v.searchId, `seed:${id}`);
    expect(v.streams).toMatchObject([{ more: false, total: 0 }]);
    expect((await start(around([id]))).unknown).toMatchObject([{ how: 'unknown' }]);
  });

  it('a paper known only by its arXiv identifier is asked for by it (review M40-03)', async () => {
    const plan = core.planReferences('a.bib', new TextEncoder().encode('@misc{a, title = {Synthetic paper number 5}, year = 2020, eprint = {2301.01234}, archiveprefix = {arXiv}}'));
    await core.applyReferences(plan.planId, []);
    const id = snap().works[0]!.work.id;
    world = [{ n: 5, doi: '10.48550/2301.01234', cites: [1] }, { n: 1 }];
    const v = await all(await start(around([id], ['reference'])));
    expect(decodeURIComponent(asked[0]!.url.pathname)).toBe('/works/arxiv:2301.01234');
    expect(names(v)).toEqual([1]);
    // Where OpenAlex does not know it as such, the DOI that arXiv gives each paper is asked for, at the same service.
    asked.length = 0;
    const of = (f: (u: URL) => Response | null) => { answer = (u) => f(u) ?? services(u); };
    of((u) => (u.pathname.includes('arxiv%3A') || u.pathname.includes('/arxiv:') ? json({}, 404) : decodeURIComponent(u.pathname) === '/works/doi:10.48550/arxiv.2301.01234' ? json(give(world[0]!)) : null));
    expect(names(await all(await start(around([id], ['reference']))))).toEqual([1]);
    expect(asked.slice(0, 2).map((a) => [a.url.host, decodeURIComponent(a.url.pathname)])).toEqual([['api.openalex.org', '/works/arxiv:2301.01234'], ['api.openalex.org', '/works/doi:10.48550/arxiv.2301.01234']]);
    // Only where it is not known: a service in trouble is not asked twice.
    asked.length = 0;
    of(() => json({}, 500));
    expect((await start(around([id], ['reference']))).unknown).toMatchObject([{ how: 'failed' }]);
    expect(asked).toHaveLength(1);
  });

  it('a paper that no service answered for is not asked about again once a rule keeps it here (review M41-05)', async () => {
    const id = await paper(1);
    answer = () => json({}, 500);
    let v = await start(around([id]));
    expect(v.unknown).toMatchObject([{ how: 'failed' }]);
    await core.updateWork(id, { status: 'under-review' } as never);
    [answer, asked.length] = [services, 0];
    clock += 3_600_000;
    v = await core.moreDiscovery(v.searchId, `seed:${id}`);
    expect(v.streams[0]!.problem).toBe('“Synthetic paper number 1” is not used for searches any more: it is not public. Search again without it.');
    expect(asked).toEqual([]);
    await core.updateWork(id, { status: 'published' } as never);
    expect((await core.moreDiscovery(v.searchId, `seed:${id}`)).unknown).toEqual([]);
  });

  it('what a rule keeps here while a search runs is not sent, and nothing more is asked about it (review M40-04)', async () => {
    const [a, b, c] = [await paper(1), await paper(2), await paper(5)];
    const p = core.previewDiscovery(around([a, b, c], ['citing'])) as { id: string };
    answer = async (u) => { if (u.pathname.endsWith('w1')) { await core.updateWork(b, { status: 'under-review' } as never); await core.trashWorks([c]); } return services(u); };
    const v = await core.startDiscovery(p.id);
    expect(asked.map((x) => decodeURIComponent(x.url.pathname))).toEqual(['/works/doi:10.5555/w1']);
    expect(v.unknown).toEqual([{ title: 'Synthetic paper number 2', why: 'it is not public', how: 'kept' }, { title: 'A paper', why: 'it is not in your library any more', how: 'kept' }]);
    const n = asked.length;
    await core.updateWork(a, { status: 'unpublished' } as never);
    const later = await core.moreDiscovery(v.searchId, 'citing');
    expect(later.streams).toMatchObject([{ key: 'citing', more: true, problem: '“Synthetic paper number 1” is not used for searches any more: it is not public. Search again without it.' }]);
    expect(asked).toHaveLength(n);
    await core.updateWork(a, { status: 'published' } as never);
    expect((await core.moreDiscovery(v.searchId, 'citing')).streams[0]!.problem).toBeUndefined();
  });

  it('a page with fewer papers than asked for is no end where more are known, and a list says how many really came (review M40-05)', async () => {
    const id = await paper(1);
    world = [{ n: 1, cites: [2, 3, 900] }, { n: 2 }, { n: 3 }, ...Array.from({ length: 70 }, (_, i) => ({ n: 100 + i, cites: [1] }))];
    answer = async (u) => {
      const r = services(u);
      if (!(u.searchParams.get('filter') ?? '').startsWith('cites')) return r;
      const v = await r.json() as { meta: object; results: object[] };
      return json({ ...v, results: v.results.slice(0, -1) });
    };
    let v = await start(around([id], ['reference', 'citing']));
    v = await core.moreDiscovery(v.searchId, 'reference');
    expect(v.streams[0]).toMatchObject({ seen: 2, total: 3, more: false });
    v = await core.moreDiscovery(v.searchId, 'citing');
    expect(v.streams[1]).toMatchObject({ seen: 49, total: 70, more: true });
    v = await core.moreDiscovery(v.searchId, 'citing');
    expect(v.streams[1]).toMatchObject({ seen: 68, total: 70, more: false });
  });

  it('where one question cannot name all that it is about, its name says so', async () => {
    const id = await paper(1);
    world = [{ n: 1, cites: Array.from({ length: 130 }, (_, i) => 200 + i) }];
    const { streams } = await start(around([id]));
    const label = (k: string) => streams.find((s) => s.key === k)!.label;
    expect(label('shared-reference')).toBe('What cites the same papers, the first 100 of 130 that they cite');
    expect(label('recent')).toContain('the first 100 of 131 papers');
    expect(label('citing')).toBe('What cites them');
  });

  it('is not sent on to another host', async () => {
    const id = await paper(1);
    answer = (u) => (u.host === 'api.openalex.org' ? new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.org/works' } }) : services(u));
    expect((await start(around([id]))).unknown).toMatchObject([{ how: 'failed' }]);
    expect(new Set(asked.map((a) => a.url.host))).toEqual(new Set(['api.openalex.org', 'api.crossref.org']));
  });

  it('the oldest of many searches is closed, and says so', async () => {
    const first = await start({ kind: 'words', words: 'one' });
    for (let i = 0; i < 5; i++) await start({ kind: 'words', words: `more ${i}` });
    expect((await core.seeDiscovery(first.searchId)).searchId).toBe(first.searchId);
    await start({ kind: 'words', words: 'one too many' });
    await expect(core.seeDiscovery(first.searchId)).rejects.toThrow(/not open any more/);
  });

  it('what a found paper cites and what cites it can be asked for, and gives it no place in the order (REQ-GRF-06)', async () => {
    const id = await paper(5);
    const v = await all(await start(around([id], ['reference'])));
    expect(names(v)).toEqual([1]);
    const more = await core.expandDiscovery(v.searchId, 'openalex:W1', 'reference');
    expect(more.found).toHaveLength(1);
    const after = await core.moreDiscovery(v.searchId, 'reference:openalex:W1');
    expect(names(after).sort()).toEqual([1, 2, 3, 4]);
    expect(after.found.find((f) => f.id === 'openalex:W2')).toMatchObject({ reasons: ['cited by “Synthetic paper number 1”'], to: [{ workId: 'openalex:W1', how: 'cited' }] });
    expect(after.found[0]!.id).toBe('openalex:W1');
    await expect(core.expandDiscovery(v.searchId, 'openalex:W999', 'reference')).rejects.toThrow(/nothing can be asked/);
  });

  it('an area from a few papers: what they cite together, who and where recurs, and the recent work of these (READ-TRI-04, TC-GRF-06)', async () => {
    world = [{ n: 1, cites: [10, 11, 12], at: 5 }, { n: 2, cites: [10, 11, 13], at: 6 }, { n: 10, by: 70, at: 9 }, { n: 11, by: 70, at: 9 }, { n: 12, by: 12, at: 7 }, { n: 13, by: 13, at: 8 }, { n: 20, by: 70, year: 2026, at: 3 }, { n: 21, by: 21, year: 2026, at: 9 }, { n: 22, by: 70, year: 2001, at: 9 }];
    const ids = [await paper(1), await paper(2)];
    let v = await start(around(ids, ['reference']));
    // Cited together is known at once, by whom and where only when they were looked up.
    expect(v.survey).toEqual({ shared: [], waiting: 2, authors: [], venues: [] });
    v = await all(v);
    expect(v.survey).toMatchObject({ waiting: 0, authors: [{ id: 'A70', name: 'Ada Example70', papers: 2 }], venues: [{ id: 'S9', name: 'Journal 9', papers: 2 }] });
    expect(v.survey!.shared.map((x) => [x.id, x.by]).sort()).toEqual([['openalex:W10', 2], ['openalex:W11', 2]]);
    const n = asked.length;
    v = await core.recentDiscovery(v.searchId, 'author', 'A70');
    v = await core.recentDiscovery(v.searchId, 'venue', 'S9');
    expect(asked).toHaveLength(n);
    for (const key of ['author:A70', 'venue:S9']) v = await core.moreDiscovery(v.searchId, key);
    expect(v.found.map((f) => f.id)).toEqual(expect.arrayContaining(['openalex:W20', 'openalex:W21']));
    expect(v.found.map((f) => f.id)).not.toContain('openalex:W22');
    expect(v.streams.map((s) => s.label)).toEqual(expect.arrayContaining(['By Ada Example70 since 2024', 'In Journal 9 since 2024']));
    // Only what recurs in this search can be asked about.
    await expect(core.recentDiscovery(v.searchId, 'author', 'A12')).rejects.toThrow('does not recur');
    expect(v.found.find((f) => f.id === 'openalex:W21')!.reasons).toEqual(['in Journal 9, which recurs in this area']);
    // From one paper nothing is cited together; who and where recurs is counted among the papers around it.
    const one = await all(await start(around([ids[0]!], ['reference', 'citing'])));
    expect(one.survey).toMatchObject({ shared: [], waiting: 0, authors: [{ id: 'A70', papers: 2 }], venues: [{ id: 'S9', papers: 2 }] });
    expect((await start({ kind: 'words', words: 'synthetic' })).survey).toBeNull();
  });

  it('each paper found says how near it is to what the reader has read, and keeps what the service told when it is imported (READ-TRI-01)', async () => {
    const mine = await paper(1);
    await core.updateWork(mine, { title: 'Eviction by Frequency' });
    await core.setReadingStatus([mine], 'read');
    world = [{ n: 2, title: 'Frequency of Eviction in Caches', cited: 3 }, { n: 3, title: 'Caches in Birds', cited: 900, topic: 'Biology' }, { n: 1, title: 'Eviction by Frequency in Caches', topic: '' }];
    const v = await all(await start({ kind: 'words', words: 'caches' }));
    const fit = (n: number) => v.found.find((f) => f.id === `openalex:W${n}`)!.fit;
    expect(fit(2)).toEqual({ place: 0, score: expect.any(Number), reasons: [expect.stringMatching(/^shares “(frequency|eviction)”, “(frequency|eviction)” with “Eviction by Frequency”, which you read$/)] });
    expect(fit(3)).toEqual({ place: 1, score: 0, reasons: ['nothing in common with what you have read or work on'] });
    // The reader's own paper is no reason for itself.
    expect(fit(1).reasons).toEqual(['nothing in common with what you have read or work on']);
    await core.updateSettings({ pass1Defaults: { topFew: 1, outsideInterests: 1, randomBelowCut: 0 } });
    const now = await core.seeDiscovery(v.searchId);
    expect(now).toMatchObject({ cut: 1, asked: { far: 1, below: 0 } });
    // Of the same fit, the better cited goes first; a paper without a topic is not called far.
    expect([...now.found].sort((a, b) => a.fit.place - b.fit.place).map((f) => [f.id, f.apart])).toEqual([['openalex:W2', false], ['openalex:W3', false], ['openalex:W1', false]]);
    // What was compared once is compared again when the reader's library says something else.
    await core.setReadingStatus([mine], 'reading');
    expect((await core.seeDiscovery(v.searchId)).found.find((f) => f.id === 'openalex:W2')!.fit.reasons[0]).toContain('which you are reading');
    const plan = await core.planDiscovered(v.searchId, ['openalex:W3']);
    await core.applyReferences(plan.planId, []);
    expect(snap().works.find((w) => w.work.title === 'Caches in Birds')!.work).toMatchObject({ citationCount: 900, topics: ['Biology'] });
  });

  it('a paper with thousands of citations comes in steps, each asked for, and ends at what one search holds (REQ-GRF-06, TC-GRF-04)', async () => {
    const id = await paper(1);
    world = [{ n: 1 }, { n: 2, cites: [1] }, ...Array.from({ length: 2_500 }, (_, i) => ({ n: i + 100, cites: [2] }))];
    let v = await core.moreDiscovery((await start(around([id], ['citing']))).searchId, 'citing');
    expect(asked).toHaveLength(2);
    await core.expandDiscovery(v.searchId, 'openalex:W2', 'citing');
    expect(asked).toHaveLength(2);
    v = await core.moreDiscovery(v.searchId, 'citing:openalex:W2');
    expect(v.streams.at(-1)).toMatchObject({ total: 2_500, seen: 50, more: true });
    const there = hanging();
    const running = core.moreDiscovery(v.searchId, 'citing:openalex:W2');
    await there;
    core.stopDiscovery(v.searchId);
    expect((await running).found).toHaveLength(51);
    answer = services;
    while (!v.full) v = await core.moreDiscovery(v.searchId, 'citing:openalex:W2');
    expect(v.found).toHaveLength(1_000);
    const n = asked.length;
    await core.moreDiscovery(v.searchId, 'citing:openalex:W2');
    expect(asked).toHaveLength(n);
  });

  it('names some of what stands below the cut, the same ones while the search goes on (READ-TRI-03)', async () => {
    const id = await paper(1);
    world = [{ n: 1, cites: Array.from({ length: 60 }, (_, i) => i + 100) }, ...Array.from({ length: 60 }, (_, i) => ({ n: i + 100, topic: i % 10 === 0 ? 'Botany' : 'Caching', cited: i }))];
    const v = await core.moreDiscovery((await start(around([id], ['reference']))).searchId, 'reference');
    expect(v.streams[0]).toMatchObject({ seen: 50, total: 60, more: true });
    const hidden = (x: DiscoveryView) => belowCut(x.found, { cut: x.cut, ...x.asked });
    const { far, below } = hidden(v);
    expect([v.cut, v.found.length, far.length, below.length]).toEqual([10, 50, 4, 5]);
    expect(far.every((f) => v.found.find((x) => x.id === f)!.topics[0] === 'Botany')).toBe(true);
    const order = v.found.map((f) => f.id);
    for (const x of [...far, ...below]) expect(order.indexOf(x)).toBeGreaterThanOrEqual(v.cut);
    const again = await core.expandDiscovery(v.searchId, order[0]!, 'reference');
    expect(hidden(again).below).toEqual(below);
    expect((await core.moreDiscovery(v.searchId, 'reference')).streams[0]).toMatchObject({ seen: 60, more: false });
    await core.updateSettings({ pass1Defaults: { topFew: 10, outsideInterests: 2, randomBelowCut: 0 } });
    expect(hidden(await core.moreDiscovery(v.searchId, 'reference'))).toMatchObject({ far: { length: 2 }, below: [] });
  });
});

describe('a search by words', () => {
  it('asks each service in its own way, joins the same paper, and orders them by the words, then by citations (Run 4 W3)', async () => {
    world = [{ n: 5, title: 'Caches that learn' }, { n: 9, title: 'More caches that learn' }];
    answer = (u) => (u.host === 'export.arxiv.org' ? atom(entry('2601.00001', 'Caches that learn fast')) : u.host === 'api.crossref.org' ? json({ message: { 'total-results': 1, items: [{ DOI: '10.5555/w5', title: ['Caches that learn'], issued: { 'date-parts': [[2021]] }, type: 'journal-article' }] } }) : services(u));
    const p = core.previewDiscovery({ kind: 'words', words: ' caches\tthat learn ' });
    expect(p).toMatchObject({ ok: true, words: 'caches that learn', identifiers: [] });
    const v = await all(await core.startDiscovery((p as { id: string }).id));
    expect(v.found.map((f) => [f.title, f.from, f.score])).toEqual([['Caches that learn', ['OpenAlex', 'Crossref'], null], ['More caches that learn', ['OpenAlex'], null], ['Caches that learn fast', ['arXiv'], null]]);
    expect(v.found[0]!.differs).toEqual([{ field: 'year', service: 'Crossref', value: '2021' }]);
    expect(asked.map((a) => a.url.searchParams.get('search') ?? a.url.searchParams.get('query.bibliographic') ?? a.url.searchParams.get('search_query'))).toEqual(['caches that learn', 'caches that learn', 'all:"caches" AND all:"that" AND all:"learn"']);
    for (const words of ['', ' \n', '?!']) expect(core.previewDiscovery({ kind: 'words', words })).toMatchObject({ ok: false });
  });
});

describe('failures, pauses and stopping (REQ-GRF-11)', () => {
  it('a service that fails takes nothing away: what came stays, the failure is said where it happened, and it can be asked again', async () => {
    const id = await paper(1);
    let v = await core.moreDiscovery((await start(around([id]))).searchId, 'reference');
    const states: [() => Response, RegExp][] = [
      [() => json({ message: 'secret words of the server' }, 500), /OpenAlex failed \(500\)/], [() => new Response('<html>', { status: 200 }), /a form ResearchBase cannot read/], [() => json({ results: 'x' }), /a form ResearchBase cannot read/],
      [() => { throw new TypeError('fetch failed'); }, /could not be reached/], [() => json({}, 403), /refused the request/],
    ];
    for (const [f, why] of states) {
      answer = f;
      v = await core.moreDiscovery(v.searchId, 'citing');
      expect(v.streams.find((s) => s.key === 'citing')!.problem).toMatch(why);
      expect(JSON.stringify(v)).not.toContain('secret words');
      expect(v.found).toHaveLength(3);
    }
    answer = services;
    v = await core.moreDiscovery(v.searchId, 'citing');
    expect(v.streams.find((s) => s.key === 'citing')).toEqual({ key: 'citing', label: 'What cites them', service: 'OpenAlex', total: 1, seen: 1, more: false });
  });

  it('a pause a service asks for is kept without asking it again', async () => {
    const id = await paper(1);
    const v = await start(around([id]));
    const said = async () => (await core.moreDiscovery(v.searchId, 'citing')).streams.find((s) => s.key === 'citing')!.problem;
    answer = () => json({}, 429, { 'retry-after': '30' });
    expect(await said()).toMatch(/pause of 30 s/);
    const n = asked.length;
    answer = services;
    expect(await said()).toMatch(/Try again in 30 s/);
    expect(asked).toHaveLength(n);
    clock += 30_000;
    expect((await core.moreDiscovery(v.searchId, 'citing')).found).toHaveLength(1);
  });

  it('can be stopped while it runs, from its first paper on, and go on afterwards', async () => {
    const [a, b] = [await paper(1), await paper(2)];
    const p = core.previewDiscovery(around([a, b])) as { id: string };
    let there = hanging();
    const starting = core.startDiscovery(p.id);
    await there;
    core.stopDiscovery(p.id);
    await expect(starting).rejects.toThrow('Stopped.');
    expect(asked).toHaveLength(1);
    await expect(core.seeDiscovery(p.id)).rejects.toThrow(/not open any more/);
    answer = services;
    const v = await start(around([a]));
    there = hanging();
    const running = core.moreDiscovery(v.searchId, 'citing');
    await there;
    core.stopDiscovery(v.searchId);
    expect((await running).streams.find((s) => s.key === 'citing')).toMatchObject({ problem: 'Stopped.', more: true, seen: 0 });
    answer = services;
    expect((await core.moreDiscovery(v.searchId, 'citing')).found).toHaveLength(1);
  });
});

describe('what was found', () => {
  it('is in no file, and is gone when the search or the program is closed (REQ-GRF-05, TC-GRF-03)', async () => {
    world[4]!.title = 'Unmistakable Quokka Treatise';
    const v = await all(await start(around([await paper(1)])));
    expect(JSON.stringify(v)).toContain('Quokka');
    expect(onDisk('Quokka')).toEqual([]);
    expect(JSON.stringify(snap())).not.toContain('Quokka');
    core.closeDiscovery(v.searchId);
    await expect(core.moreDiscovery(v.searchId, 'citing')).rejects.toThrow(/not open any more/);
    const w = await start({ kind: 'words', words: 'quokka' });
    core.close();
    expect(onDisk('uokka')).toEqual([]);
    await open();
    await expect(core.moreDiscovery(w.searchId, 'words:openalex')).rejects.toThrow(/not open any more/);
  });

  it('becomes a paper only through the preview, and what may be in the library is left for the reader to decide (REQ-GRF-04, TC-GRF-03)', async () => {
    const one = await paper(1);
    const three = await paper(3);
    const v = await all(await start(around([one], ['reference'])));
    expect(v.found.find((f) => f.id === 'openalex:W3')!.library).toEqual([{ workId: three, reason: 'doi' }]);
    const plan = await core.planDiscovered(v.searchId, ['openalex:W2', 'openalex:W3', 'openalex:W2']);
    expect(plan).toMatchObject({ counts: { new: 1, candidate: 1 }, items: [{ kind: 'new' }, { kind: 'candidate', matches: [{ workId: three }] }] });
    expect(snap().works).toHaveLength(2);
    await core.applyReferences(plan.planId, [], { projectId: null, collectionId: null });
    const added = snap().works.filter((w) => ![one, three].includes(w.work.id)).map((w) => w.work);
    expect(added).toMatchObject([{ title: 'Synthetic paper number 2', doi: '10.5555/w2', year: 2020, venue: 'Journal of Tests', importedFrom: 'discover' }]);
    const n = asked.length;
    const now = await core.seeDiscovery(v.searchId);
    expect(asked).toHaveLength(n);
    expect(now.found.find((f) => f.id === 'openalex:W2')!.library).toEqual([{ workId: added[0]!.id, reason: 'doi' }]);
    await expect(core.planDiscovered(v.searchId, ['openalex:W77'])).rejects.toThrow(/not in this search/);
  });
});

describe('searching the internet with the reader’s own service (REQ-GRF-14, TC-GRF-07)', () => {
  const page = (n: number) => ({ title: `Page ${n}`, url: `https://example.org/${n}`, description: 'Some <strong>words</strong>', content: 'Some words' });

  it('sends only the words, with the key in a header, and keeps nothing', async () => {
    await expect(core.searchWeb('caches', 1)).rejects.toThrow(/No service/);
    await core.setWebSearch('brave', '');
    await expect(core.searchWeb('caches', 1)).rejects.toThrow(/needs your key/);
    await expect(core.setWebSearchKey('a key')).rejects.toThrow(/no spaces/);
    await core.setWebSearchKey(' brave-key-1 ');
    expect(snap().settings.webSearch).toEqual({ kind: 'brave', address: '', keyKept: true });
    answer = () => json({ query: { more_results_available: true }, web: { results: [page(1), { ...page(2), url: 'https://doi.org/10.5555/w2' }, { ...page(3), url: 'javascript:alert(1)' }] } });
    const r = await core.searchWeb('quokka caches', 2);
    expect(r).toMatchObject({ service: 'Brave Search', more: true, pages: [{ title: 'Page 1', host: 'example.org' }, { identifier: { kind: 'doi', value: '10.5555/w2' } }] });
    expect(r.pages).toHaveLength(2);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.url.host).toBe('api.search.brave.com');
    expect([asked[0]!.url.searchParams.get('q'), asked[0]!.url.searchParams.get('offset')]).toEqual(['quokka caches', '1']);
    expect(asked[0]!.headers).toMatchObject({ 'x-subscription-token': 'brave-key-1' });
    expect(asked[0]!.url.href).not.toContain('brave-key-1');
    expect([...onDisk('brave-key-1'), ...onDisk('quokka')]).toEqual([]);
    answer = () => json({}, 422);
    await expect(core.searchWeb('caches', 1)).rejects.toThrow(/Check the key/);
    await expect(core.searchWeb(' ', 1)).rejects.toThrow(/Enter the words/);
  });

  it('a key goes to its own service alone, and is forgotten with it', async () => {
    await core.setWebSearch('brave', '');
    await core.setWebSearchKey('k1');
    await core.setWebSearch('searxng', 'http://127.0.0.1:8888/');
    expect([kept.size, snap().settings.webSearch]).toEqual([0, { kind: 'searxng', address: 'http://127.0.0.1:8888' }]);
    answer = (u) => (u.pathname === '/search' ? json({ results: [page(1)] }) : json({}, 404));
    expect(await core.searchWeb('caches', 1)).toMatchObject({ service: '127.0.0.1:8888', pages: [{ title: 'Page 1' }] });
    expect(asked[0]!.headers.authorization).toBeUndefined();
    answer = () => json({}, 403);
    await expect(core.searchWeb('caches', 1)).rejects.toThrow(/JSON is switched on/);
    for (const bad of ['http://search.example.org', 'ftp://x', 'nothing', 'https://u:p@search.example.org', 'http://192.168.1.4:8888']) await expect(core.setWebSearch('searxng', bad), bad).rejects.toThrow();
    expect(snap().settings.webSearch.address).toBe('http://127.0.0.1:8888');
    await core.setWebSearch('none', '');
    await expect(core.setWebSearchKey('k')).rejects.toThrow(/Choose the search service/);
  });

  it('can be stopped', async () => {
    await core.setWebSearch('searxng', 'http://127.0.0.1:8888');
    const there = hanging();
    const running = core.searchWeb('caches', 1);
    await there;
    core.stopWebSearch();
    await expect(running).rejects.toThrow('Stopped.');
    answer = () => json({ results: [] });
    expect((await core.searchWeb('caches', 1)).pages).toEqual([]);
  });
});

describe('a lookup with the help of an agent (REQ-GRF-15, TC-GRF-08)', () => {
  const at = 'http://127.0.0.1:11434/v1';
  let items: unknown[];
  const said = (content: string) => json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
  const model = (u: URL, body: string) => {
    if (u.host !== '127.0.0.1:11434') return services(u);
    if (u.pathname.endsWith('/models')) return json({ data: [{ id: 'agent' }] });
    if (body.includes('[{\\"text\\":\\"ready\\"}]')) return said('{"items":[{"text":"ready"}]}');
    return said(JSON.stringify({ items: body.includes('Look up the paper with the arXiv identifier') ? [{ title: 'The Newest Paper of All' }] : items }));
  };
  beforeEach(async () => {
    items = [];
    answer = model;
    await core.setAiProvider({ kind: 'local', endpoint: at, model: 'agent', room: 8_000 });
    await core.updateSettings({ aiEnabled: true, aiMode: 'cloud-allowed' });
  });
  const ready = (q = 'Which caches learn?', papers: Id[] = []) => { const p = core.prepareLookupAi(q, papers); if (!p.ok) throw new Error(p.reason); return p; };
  const confirmed = async (searchId: Id) => { let v = await core.confirmNamed(searchId); while (v.named.some((n) => n.state === 'waiting')) v = await core.confirmNamed(searchId); return v; };
  const answered = async () => (await core.sendAi(ready().id, true) as { searchId: string }).searchId;

  it('what it names is a paper only when a service has it: a real one, a wrong identifier and an invented one', async () => {
    items = [
      { title: 'Synthetic paper number 2', authors: 'Ada Example2', year: 2020, doi: '10.5555/w2', why: 'It began this' },
      { title: 'Synthetic paper number 3', authors: ['Ada Example3'], year: 2020, doi: '10.5555/w4' },
      { title: 'A Paper That Nobody Wrote', authors: 'Nobody', year: 2021, doi: '10.5555/w999' },
    ];
    const id = await paper(1);
    const p = ready('Which caches learn?', [id]);
    expect(p).toMatchObject({ place: 'local', model: 'agent', scopes: [{ label: expect.stringContaining('one paper') }] });
    expect(p.messages[1]!.content).toContain('[Paper 1: Synthetic paper number 1 (2020), doi:10.5555/w1]');
    const r = await core.sendAi(p.id, true);
    expect(r).toMatchObject({ ok: true, fragmentIds: [] });
    const searchId = (r as { searchId: string }).searchId;
    const v = await confirmed(searchId);
    expect(v.kind).toBe('agent');
    expect(v.named.map((n) => [n.state, n.foundId])).toEqual([['found', 'openalex:W2'], ['found', 'openalex:W3'], ['not-found', null]]);
    expect(v.named[1]!.note).toContain('belongs to another paper: “Synthetic paper number 4”');
    expect(v.found.map((f) => f.title)).toEqual(['Synthetic paper number 2', 'Synthetic paper number 3']);
    await expect(core.planDiscovered(searchId, ['openalex:W999'])).rejects.toThrow();
    expect((await core.planDiscovered(searchId, ['openalex:W2'])).counts.new).toBe(1);
    expect(onDisk('Nobody Wrote')).toEqual([]);
    expect(JSON.stringify(snap())).not.toContain('Nobody Wrote');
  });

  it('what is kept out of searches is not told to an agent, wherever it runs (REQ-AI-04, review M40-01)', async () => {
    const [open, draft, quiet] = [await paper(1), await paper(2, 'unpublished'), await paper(3)];
    const project = await core.createProject({ workspaceId: snap().workspaces[0]!.id, name: 'Quiet', description: '', visibility: 'private' });
    await core.addToProject([quiet], project, null);
    const shown = ready('Which?', [open, quiet]);
    await core.updateProject(project, { searches: 'off' });
    expect(await core.sendAi(shown.id, true)).toMatchObject({ ok: false, reason: expect.stringContaining('the project “Quiet” keeps its papers out of searches') });
    const both = () => {
      expect(core.prepareLookupAi('Which?', [open, draft])).toMatchObject({ ok: false, reason: '“Synthetic paper number 2” is not used for searches outside your library: it is not public. Take it out of the question. Nothing was sent.' });
      expect(core.prepareLookupAi('Which?', [quiet])).toMatchObject({ ok: false, reason: expect.stringContaining('“Quiet”') });
      // All of them are named at once, so that they are taken out together (review M41-07).
      expect(core.prepareLookupAi('Which?', [draft, open, quiet])).toMatchObject({ ok: false, reason: 'These are not used for searches outside your library: “Synthetic paper number 2” (it is not public), “Synthetic paper number 3” (the project “Quiet” keeps its papers out of searches). Take them out of the question. Nothing was sent.' });
    };
    both();
    await core.setAiProvider({ kind: 'cloud', endpoint: 'https://agent.example/v1', model: 'searcher', room: 8_000 }, 'lookup');
    both();
    expect(asked).toEqual([]);
  });

  it('nor is a paper that nobody has said to be public, until the person does, or a rule of its own lets it (M51-01)', async () => {
    const [draft, ruled] = [await paper(2, 'unconfirmed'), await paper(3, 'unconfirmed')];
    await core.updateWork(draft, { title: 'Quiet Admission for Bursty Edge Caches' } as never);
    const held = async () => {
      expect(core.prepareLookupAi('Which?', [draft])).toMatchObject({ ok: false, status: true, reason: '“Quiet Admission for Bursty Edge Caches” is not used for searches outside your library: nobody has confirmed that it is public. Take it out of the question. Nothing was sent.' });
      items = [{ title: 'Quiet Admission for Bursty Edge Caches', year: 2020 }];
      expect((await confirmed(await answered())).named).toMatchObject([{ state: 'held', note: expect.stringContaining('nobody has confirmed that it is public') }]);
    };
    await held();
    // A rule that keeps it on this computer is no reason to let its title go to services outside.
    await core.setPaperAiRule(draft, 'local-only');
    expect(core.prepareLookupAi('Which?', [draft])).toMatchObject({ ok: false, reason: expect.stringContaining('nobody has confirmed') });
    await core.setPaperAiRule(ruled, 'cloud-confirm');
    expect(core.prepareLookupAi('Which?', [ruled])).toMatchObject({ ok: true });
    for (const a of asked) expect(`${decodeURIComponent(a.url.href)}`).not.toMatch(/Quiet|Bursty/i);
    await core.setPaperAiRule(draft, null);
    await core.setPublicationStatus([draft], 'published');
    expect(core.prepareLookupAi('Which?', [draft])).toMatchObject({ ok: true });
    expect((await confirmed(await answered())).named[0]!.state).not.toBe('held');
  });

  it('a paper of the reader that stays here is not looked up where an agent names it, and the others are (review M40-01)', async () => {
    const draft = await paper(2, 'unpublished');
    await core.updateWork(draft, { title: 'Quiet Admission for Bursty Edge Caches' } as never);
    items = [{ title: 'Quiet Admission for the Bursty Edge Caches', authors: 'Ada Example2', year: 2020 }, { title: 'Something Else Entirely', doi: '10.5555/w2' }, { title: 'Synthetic paper number 3', year: 2020, doi: '10.5555/w3' }];
    const v = await confirmed(await answered());
    expect(v.named).toMatchObject([{ state: 'held', note: 'Not looked up, so that its title stays here: it looks like “Quiet Admission for Bursty Edge Caches” of yours (it is not public). If it is another paper, search for it by words.' }, { state: 'held' }, { state: 'found' }]);
    for (const a of asked.filter((x) => x.url.host !== '127.0.0.1:11434')) expect(decodeURIComponent(a.url.href)).not.toMatch(/Quiet|Bursty|Entirely|w2/i);
    // Once it is public, the next lookup may name it.
    await core.updateWork(draft, { status: 'published' } as never);
    expect((await confirmed(await answered())).named[1]!.state).not.toBe('waiting');
    expect(asked.some((x) => /Entirely/.test(decodeURIComponent(x.url.href)))).toBe(true);
  });

  it('a starting paper that another one cites is asked about once', async () => {
    await all(await start(around([await paper(1), await paper(5)], ['recent'])));
    expect(asked.map((a) => a.url.searchParams.get('filter')).filter((f) => f?.startsWith('cites'))).toEqual(['cites:W1|W5|W2|W3|W4,from_publication_date:2024-01-01']);
  });

  it('a paper of a project kept out of searches is not looked up either where an agent names it (review M40-01)', async () => {
    const quiet = await paper(2);
    await core.updateWork(quiet, { title: 'Quiet Admission for Bursty Edge Caches' } as never);
    const project = await core.createProject({ workspaceId: snap().workspaces[0]!.id, name: 'Quiet', description: '', visibility: 'private' });
    await core.addToProject([quiet], project, null);
    await core.updateProject(project, { searches: 'off' });
    items = [{ title: 'Quiet Admission for Bursty Edge Caches', year: 2020 }, { title: 'Another Name', doi: '10.5555/W2' }];
    expect((await confirmed(await answered())).named).toMatchObject([{ state: 'held', note: expect.stringContaining('the project “Quiet” keeps its papers out of searches') }, { state: 'held' }]);
    expect(asked.filter((x) => x.url.host !== '127.0.0.1:11434')).toEqual([]);
  });

  it('looking up what it named can be stopped, and goes on where it was', async () => {
    items = [{ title: 'Synthetic paper number 2', year: 2020, doi: '10.5555/w2' }, { title: 'Synthetic paper number 3', year: 2020, doi: '10.5555/w3' }];
    const searchId = await answered();
    const there = hanging();
    const n = asked.length;
    const running = core.confirmNamed(searchId);
    await there;
    core.stopDiscovery(searchId);
    expect((await running).named.map((x) => x.state)).toEqual(['waiting', 'waiting']);
    expect(asked).toHaveLength(n + 1);
    answer = model;
    expect((await confirmed(searchId)).named.map((x) => x.state)).toEqual(['found', 'found']);
  });

  it('while no service answers or none is switched on nothing is confirmed, and it says so', async () => {
    items = [{ title: 'Synthetic paper number 2', authors: 'Ada Example2', year: 2020, doi: '10.5555/w2' }];
    answer = (u, b) => (u.host === '127.0.0.1:11434' ? model(u, b) : json({}, 500));
    expect((await confirmed(await answered())).named).toMatchObject([{ state: 'not-asked', foundId: null, note: expect.stringMatching(/failed/) }]);
    // A service that does not know the identifier has not said that there is no such paper.
    answer = (u, b) => (u.host === '127.0.0.1:11434' ? model(u, b) : json({}, /10\.5555/.test(decodeURIComponent(u.pathname)) ? 404 : 500));
    expect((await confirmed(await answered())).named).toMatchObject([{ state: 'not-asked' }]);
    await core.updateSettings({ discoveryProviders: { openalex: false, crossref: false, arxiv: false } as never });
    const n = asked.length;
    expect((await confirmed(await answered())).named).toMatchObject([{ state: 'not-asked', note: expect.stringMatching(/switched off/) }]);
    expect(asked).toHaveLength(n + 1);
  });

  it('follows the rules: AI off, a paper’s rule, a place that is not allowed, and what changes before it is sent', async () => {
    const [a, b] = [await paper(1), await paper(2)];
    await core.setPaperAiRule(b, 'disabled');
    expect(core.prepareLookupAi('Which?', [a, b])).toMatchObject({ ok: false, reason: expect.stringContaining('“Synthetic paper number 2”') });
    expect(core.prepareLookupAi(' ', [a])).toMatchObject({ ok: false, reason: 'Write a question first.' });
    const p = ready('Which?', [a]);
    await core.setPaperAiRule(a, 'disabled');
    expect(await core.sendAi(p.id, true)).toMatchObject({ ok: false });
    await core.setAiProvider({ kind: 'cloud', endpoint: 'https://agent.example/v1', model: 'searcher', room: 8_000 }, 'lookup');
    expect(ready('Which?')).toMatchObject({ place: 'cloud', host: 'agent.example', model: 'searcher' });
    expect(snap().settings.aiProvider.model).toBe('agent');
    await core.updateSettings({ aiMode: 'local-only' });
    expect(core.prepareLookupAi('Which?', [])).toMatchObject({ ok: false });
    await core.updateSettings({ aiMode: 'cloud-confirm' });
    const q = ready('Which?');
    expect(q.confirm).toBe(true);
    expect(await core.sendAi(q.id, false)).toMatchObject({ ok: false });
    await core.updateSettings({ aiEnabled: false });
    expect(core.prepareLookupAi('Which?', [])).toMatchObject({ ok: false, reason: expect.stringMatching(/AI is turned off/) });
    expect(asked).toEqual([]);
  });

  it('with AI turned off, what an agent named is gone, and other searches stay (READ-MODE-05)', async () => {
    items = [{ title: 'Synthetic paper number 2', year: 2020 }];
    const searchId = await answered();
    const words = await start({ kind: 'words', words: 'caches' });
    await core.updateSettings({ aiEnabled: false });
    await expect(core.confirmNamed(searchId)).rejects.toThrow(/not open any more/);
    expect((await core.moreDiscovery(words.searchId, 'words:openalex')).searchId).toBe(words.searchId);
  });

  it('an answer in another form, or without a paper, makes no search', async () => {
    expect(await core.sendAi(ready().id, true)).toMatchObject({ ok: false, reason: expect.stringContaining('named no paper') });
    answer = () => said('I think of three papers.');
    expect(await core.sendAi(ready().id, true)).toMatchObject({ ok: false, reason: expect.stringContaining('did not have the form') });
  });

  it('is tested with a paper too new to have learnt', async () => {
    const newest = (title: string) => { answer = (u, b) => (u.host === 'export.arxiv.org' ? atom(entry('2612.00001', title)) : model(u, b)); };
    newest('The Newest Paper of All');
    expect(await core.checkAi('lookup')).toMatchObject({ ok: true, answers: true, searches: true, pictures: null });
    expect(snap().settings.aiProvider.searches).toBe(true);
    newest('Another Title than It Says');
    expect(await core.checkAi('lookup')).toMatchObject({ searches: false });
    expect(snap().settings.aiProvider.searches).toBe(false);
    // Where arXiv does not answer nothing is said of it.
    answer = (u, b) => (u.host === 'export.arxiv.org' ? json({}, 500) : model(u, b));
    expect(await core.checkAi('lookup')).toMatchObject({ searches: null });
    expect(snap().settings.aiProvider.searches).toBeUndefined();
  });

  it('keeps its key apart from that of the model, and one server has one key', async () => {
    const there = { kind: 'cloud' as const, endpoint: 'https://agent.example/v1', model: 'searcher', room: 8_000 };
    const none = { kind: 'none' as const, endpoint: '', model: '', room: 8_000 };
    await core.setAiProvider(there, 'lookup');
    await core.setAiKey('agent-key', 'lookup');
    expect(snap().settings.aiProvider.keyKept).toBe(false);
    expect(snap().settings.lookupAgent).toMatchObject({ keyKept: true, model: 'searcher' });
    items = [{ title: 'Synthetic paper number 2', year: 2020 }];
    answer = (u, b) => (u.host === 'agent.example' ? said(JSON.stringify({ items })) : model(u, b));
    await confirmed(await answered());
    const to = (x: boolean) => asked.filter((a) => (a.url.host === 'agent.example') === x).map((a) => JSON.stringify(a.headers));
    expect(to(true)).toHaveLength(1);
    expect(to(true)[0]).toContain('Bearer agent-key');
    expect(to(false).length).toBeGreaterThan(0);
    expect(to(false).join()).not.toContain('agent-key');
    await core.setAiProvider({ ...there, model: 'other' });
    expect(snap().settings.aiProvider.keyKept).toBe(true);
    await core.setAiProvider(none, 'lookup');
    expect([snap().settings.lookupAgent, kept.size]).toEqual([null, 1]);
    await core.setAiProvider(none);
    expect(kept.size).toBe(0);
  });
});

it('without a network there is nothing to search with, and the snapshot says so', async () => {
  core.close();
  core = await LocalCore.open({ dataDir: t.dir });
  expect(snap().capabilities?.discovery).toBe(false);
  expect(() => core.previewDiscovery({ kind: 'words', words: 'x' })).toThrow(/no network access/);
  await expect(core.searchWeb('x', 1)).rejects.toThrow();
  core.close();
  await open();
  expect(snap().capabilities?.discovery).toBe(true);
});

describe('a PDF where it is permitted (REQ-LIB-07, TC-GRF-05)', () => {
  const PDF = 'https://repo.example.org/files/2.pdf';
  const file = (words = 'The text of paper two.') => syntheticPdf([['Synthetic paper number 2', words]], { title: '' });
  const give = (r: () => Response) => { answer = (u) => (u.host === 'repo.example.org' ? r() : services(u)); };
  const fetched = () => asked.filter((a) => a.url.host === 'repo.example.org');
  let mine: Id;
  let searchId: Id;
  beforeEach(async () => {
    world = [{ n: 1, cites: [2, 3] }, { n: 2, pdf: PDF }, { n: 3, pdf: 'https://repo.example.org/files/3.pdf', licence: 'other-oa' }, { n: 4, pdf: 'https://repo.example.org:8443/4.pdf' }];
    const one = await paper(1);
    mine = await paper(2);
    const v = await all(await start(around([one])));
    searchId = v.searchId;
    expect(v.found.map((f) => [f.id, f.copy])).toEqual([
      ['openalex:W2', { url: 'https://repo.example.org/2', licence: 'cc-by', pdf: { url: PDF, by: 'OpenAlex', of: ['doi:10.5555/w2'], version: 'submitted' } }], ['openalex:W3', { url: 'https://repo.example.org/3', licence: 'other-oa' }],
    ]);
    asked.length = 0;
  });
  const get = (o: { found?: string; id?: Id; url?: string } = {}) => core.getCopy(searchId, o.found ?? 'openalex:W2', o.id ?? mine, o.url ?? PDF);
  const versions = (id = mine) => snap().works.find((w) => w.work.id === id)!.versions.map((v) => v.version);
  const hashes = () => fs.readdirSync(t.dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && fs.readFileSync(path.join(e.parentPath, e.name)).subarray(0, 5).toString() === '%PDF-').length;

  it('fetches it once for the paper that was chosen, says nothing of the reader, and takes it in like a file of theirs', async () => {
    const bytes = file();
    give(() => new Response(bytes as never, { status: 200, headers: { 'content-type': 'application/octet-stream' } }));
    expect(await get()).toEqual({ workId: mine, duplicate: false });
    expect(fetched().map((a) => [a.url.href, a.headers, a.body])).toEqual([[PDF, { accept: 'application/pdf', 'user-agent': 'ResearchBase' }, '']]);
    expect(versions()).toMatchObject([{ kind: 'pdf', label: 'Original', fileName: 'Synthetic paper number 2.pdf', got: { url: PDF, licence: 'cc-by', by: 'OpenAlex', version: 'submitted' } }]);
    await core.whenTextReady();
    expect(versions()[0]!.text?.state).toBe('ready');
    expect(snap().notices.at(-1)!.text).toBe('The PDF of “Synthetic paper number 2” from repo.example.org is in your library.');
    // Its details stay as they were, and it is not fetched again.
    expect(snap().works.find((w) => w.work.id === mine)!.work.title).toBe('Synthetic paper number 2');
    await expect(get()).rejects.toThrow(/has a PDF already/);
    expect(fetched()).toHaveLength(1);
    core.close();
    await open();
    expect(versions()[0]).toMatchObject({ got: { url: PDF } });
  });

  it('asks for nothing that was not offered: another address, another licence, another paper, or one kept out of searches', async () => {
    give(() => new Response(file() as never));
    await expect(get({ url: 'https://repo.example.org/files/other.pdf' })).rejects.toThrow(/No service names a PDF at this address/);
    const three = await paper(3);
    await expect(get({ found: 'openalex:W3', id: three, url: 'https://repo.example.org/files/3.pdf' })).rejects.toThrow(/No service names/);
    await expect(get({ found: 'openalex:W99' })).rejects.toThrow(/not in this search/);
    await expect(get({ id: three })).rejects.toThrow(/PDF of another paper/);
    await core.updateWork(mine, { status: 'unpublished' } as never);
    await expect(get()).rejects.toThrow(/Nothing is asked for this paper: it is not public/);
    await core.updateWork(mine, { status: 'published' } as never);
    core.closeDiscovery(searchId);
    await expect(get()).rejects.toThrow(/not open any more/);
    const four = await paper(4);
    const v = await all(await start({ kind: 'words', words: 'number 4' }));
    expect(v.found[0]!.copy).toEqual({ url: 'https://repo.example.org/4', licence: 'cc-by' });
    await expect(core.getCopy(v.searchId, 'openalex:W4', four, 'https://repo.example.org:8443/4.pdf')).rejects.toThrow(/No service names/);
    expect(fetched()).toEqual([]);
  });

  it('gives the file only to the paper the service itself names, not to one only another service calls the same (review M42-06)', async () => {
    const base = answer;
    const named = entry('2301.00002', 'Synthetic paper number 2').replace('<summary>', '<arxiv:doi xmlns:arxiv="http://arxiv.org/schemas/atom">10.5555/w2</arxiv:doi><summary>');
    answer = (u, ...r) => (u.host === 'export.arxiv.org' ? atom(named) : base(u, ...r));
    const v = await all(await start({ kind: 'words', words: 'number 2' }));
    const f = v.found.find((x) => x.copy?.pdf)!;
    expect(f).toMatchObject({ doi: '10.5555/w2', arxiv: '2301.00002', copy: { pdf: { of: ['doi:10.5555/w2'] } } });
    await core.updateWork(mine, { doi: '', arxiv: '2301.00002' } as never);
    await expect(core.getCopy(v.searchId, f.id, mine, PDF)).rejects.toThrow(/PDF of another paper/);
    expect(fetched()).toEqual([]);
  });

  it('says in plain words why there is none, and keeps nothing', async () => {
    const page = (status: number, headers: Record<string, string> = {}) => () => new Response('<html>Sign in</html>', { status, headers });
    for (const [r, why] of [
      [page(200, { 'content-type': 'application/pdf' }), /sent a page instead of a PDF\. Nothing was kept\./], [page(403), /did not give the file \(status 403\)\. It may want you to sign in/], [page(404), /no file at this address any more/],
      [page(503), /is busy or has trouble \(status 503\)/], [page(302, { location: 'https://elsewhere.example.org/2.pdf' }), /sends on to another place/], [page(302, { location: 'http://repo.example.org/2.pdf' }), /sends on to another place/],
      [() => new Response('%PDF-', { status: 200, headers: { 'content-length': String(101 * 2 ** 20) } }), /larger than 100 MB/], [() => { throw new TypeError('fetch failed'); }, /could not be reached/],
      [() => new Response(null, { status: 200 }), /sent a page instead/],
    ] as const) {
      give(r);
      await expect(get(), String(why)).rejects.toThrow(why);
    }
    expect([versions(), hashes()]).toEqual([[], 0]);
    expect(asked.map((a) => a.url.host)).not.toContain('elsewhere.example.org');
  });

  it('follows its own host to the file', async () => {
    give(() => (fetched().length === 1 ? new Response(null, { status: 302, headers: { location: '/real/2.pdf' } }) : new Response(file() as never)));
    await get();
    expect(fetched().map((a) => a.url.pathname)).toEqual(['/files/2.pdf', '/real/2.pdf']);
    expect(versions()[0]!.got!.url).toBe(PDF);
  });

  it('one at a time, and it can be stopped', async () => {
    const there = hanging();
    const first = get();
    await there;
    await expect(get()).rejects.toThrow(/Another PDF is being fetched/);
    core.stopCopy();
    await expect(first).rejects.toThrow('Stopped. Nothing was kept.');
    core.stopCopy();
    give(() => new Response(file() as never));
    await get();
    expect(versions()).toHaveLength(1);
  });

  it('what changed while it came is looked at again', async () => {
    let go = (_: Response) => {};
    const wait = () => { answer = () => new Promise<Response>((r) => { go = r; }); };
    const come = () => go(new Response(file() as never));
    wait();
    const gone = get();
    await vi.waitFor(() => expect(fetched()).toHaveLength(1));
    await core.trashWorks([mine]);
    come();
    await expect(gone).rejects.toThrow();
    await core.restoreFromTrash(mine);
    wait();
    const late = get();
    await vi.waitFor(() => expect(fetched()).toHaveLength(2));
    const id = core.versionBegin(mine, 'own.pdf', file('Mine.').byteLength);
    core.importChunk(id, file('Mine.'));
    await core.importEnd(id);
    come();
    await expect(late).rejects.toThrow(/has a PDF already/);
    expect(versions().map((v) => v.fileName)).toEqual(['own.pdf']);
  });

  it('a file that is another paper’s PDF already is not given to this one', async () => {
    const other = await core.importPdf(file(), 'other.pdf');
    give(() => new Response(file() as never));
    await expect(get()).rejects.toThrow(/is already the PDF of/);
    expect([versions(), versions(other.workId)].map((v) => v.length)).toEqual([0, 1]);
  });
});

// ---------------------------------------------------------------- Run 4 W3: Discover that answers
/** Semantic Scholar as far as it is used, in the form its API answers (checked once live, 2026-12-21; ADR 0048). */
const hex = (n: number) => n.toString(16).padStart(40, '0');
const s2p = (w: W) => ({
  paperId: hex(w.n), externalIds: { DOI: w.doi ?? `10.5555/w${w.n}`, CorpusId: w.n }, title: w.title ?? `Synthetic paper number ${w.n}`, year: w.year ?? 2020, venue: 'Journal of Tests',
  publicationVenue: { id: 'x', name: 'Journal of Tests', type: 'journal' }, citationCount: w.cited ?? w.n, isOpenAccess: false, openAccessPdf: null, publicationTypes: ['JournalArticle'],
  authors: [{ authorId: String(100 + (w.by ?? w.n)), name: `Ada Example${w.by ?? w.n}` }],
});
const s2 = (u: URL): Response => {
  const p = decodeURIComponent(u.pathname).replace(/^\/graph\/v1/, '');
  const one = /^\/paper\/DOI:(.+)$/.exec(p);
  if (one) { const w = world.find((x) => (x.doi ?? `10.5555/w${x.n}`) === one[1]); return w ? json(s2p(w)) : json({ error: 'Paper not found' }, 404); }
  const rel = /^\/paper\/([0-9a-f]{40})\/(citations|references)$/.exec(p);
  if (rel) {
    const n = parseInt(rel[1]!, 16);
    const of = rel[2] === 'citations' ? world.filter((w) => w.cites?.includes(n)).map((w) => ({ citingPaper: s2p(w) })) : (world.find((w) => w.n === n)?.cites ?? []).map((c) => ({ citedPaper: s2p(world.find((w) => w.n === c)!) }));
    return json({ offset: 0, data: of });
  }
  const by = /^\/author\/(\d+)\/papers$/.exec(p);
  if (by) return json({ offset: 0, data: world.filter((w) => 100 + (w.by ?? w.n) === Number(by[1])).map(s2p) });
  if (p === '/paper/search') { const all = world.filter((w) => s2p(w).title.toLowerCase().includes(u.searchParams.get('query')!.toLowerCase())); return json({ total: all.length, offset: 0, data: all.map(s2p) }); }
  return json({ error: 'not here' }, 404);
};
const SPENT = { 'retry-after': '39527', 'x-ratelimit-remaining-usd': '0', 'x-ratelimit-limit-usd': '0.1' };
const withS2 = () => core.updateSettings({ discoveryProviders: { ...snap().settings.discoveryProviders, semanticscholar: true } });

describe('Discover that answers (Run 4 W3)', () => {
  it('with OpenAlex out of budget, a search by words shows every other service, and OpenAlex’s line names the time and a key; the pause is kept', async () => {
    await withS2();
    world = [{ n: 5, title: 'Caches that learn' }, { n: 9, title: 'More caches that learn' }];
    answer = (u) => (u.host === 'api.openalex.org' ? json({ error: 'Rate limit exceeded', reason: 'daily_budget' }, 429, SPENT) : u.host === 'api.semanticscholar.org' ? s2(u)
      : u.host === 'export.arxiv.org' ? atom(entry('2601.00001', 'Caches that learn fast')) : services(u));
    const p = core.previewDiscovery({ kind: 'words', words: 'caches that learn' });
    expect(p).toMatchObject({ ok: true, to: [{ name: 'OpenAlex' }, { name: 'Crossref' }, { name: 'arXiv' }, { name: 'Semantic Scholar' }] });
    const v = await all(await core.startDiscovery((p as { id: string }).id));
    const line = v.streams.find((x) => x.service === 'OpenAlex')!;
    const until = new Date(clock + 39_527_000);
    expect(line.problem).toBe(`OpenAlex: the free budget for this network is used up until ${new Date(clock).toDateString() === until.toDateString() ? '' : 'tomorrow at '}${String(until.getHours()).padStart(2, '0')}:${String(until.getMinutes()).padStart(2, '0')}. A free OpenAlex key gives you a budget of your own: add it in Settings › Discovery services.`);
    expect(line.keyHelps).toBe(true);
    expect(v.found.map((f) => [f.title, f.from])).toEqual([['Caches that learn', ['Semantic Scholar']], ['More caches that learn', ['Semantic Scholar']], ['Caches that learn fast', ['arXiv']]]);
    expect(core.discoveryBudget()).toEqual({ left: 0, of: 0.1, key: false, said: '$0.00 of $0.10 left today for this network, without a key.' });
    // Two hours on, OpenAlex is not asked again: the pause it asked for is kept as asked, not an hour of it.
    clock += 2 * 3600_000;
    const n = asked.filter((a) => a.url.host === 'api.openalex.org').length;
    const again = await all(await core.startDiscovery((core.previewDiscovery({ kind: 'words', words: 'caches' }) as { id: string }).id));
    expect(asked.filter((a) => a.url.host === 'api.openalex.org')).toHaveLength(n);
    expect(again.streams.find((x) => x.service === 'OpenAlex')).toMatchObject({ problem: expect.stringMatching(/^OpenAlex: the free budget for this network is used up until/), keyHelps: true });
  });

  it('with OpenAlex unavailable, Around papers asks Semantic Scholar for what cites the paper, what it cites, and what its authors wrote', async () => {
    await withS2();
    world = [{ n: 1, cites: [2] }, { n: 2 }, { n: 5, cites: [1] }, { n: 7, by: 1 }];
    const id = await paper(1);
    answer = (u) => (u.host === 'api.openalex.org' ? json({}, 503, { 'retry-after': '60' }) : u.host === 'api.semanticscholar.org' ? s2(u) : services(u));
    const v = await all(await start(around([id], ['reference', 'citing', 'same-author'])));
    expect(asked.filter((a) => a.url.host === 'api.semanticscholar.org').map((a) => decodeURIComponent(a.url.pathname))).toEqual(['/graph/v1/paper/DOI:10.5555/w1', `/graph/v1/paper/${hex(1)}/references`, `/graph/v1/paper/${hex(1)}/citations`, '/graph/v1/author/101/papers']);
    expect(v.streams.map((x) => [x.label, x.service])).toEqual([['“Synthetic paper number 1” at OpenAlex', 'OpenAlex'], ['What “Synthetic paper number 1” cites', 'Semantic Scholar'], ['What cites “Synthetic paper number 1”', 'Semantic Scholar'], ['By Ada Example1', 'Semantic Scholar']]);
    const why = Object.fromEntries(v.found.map((f) => [f.title, f.reasons]));
    expect(why).toEqual({ 'Synthetic paper number 2': ['cited by “Synthetic paper number 1”'], 'Synthetic paper number 5': ['cites “Synthetic paper number 1”'], 'Synthetic paper number 7': ['by Ada Example1, who also wrote “Synthetic paper number 1”'] });
    expect(v.unknown).toEqual([]);
    // What was found there can be opened up in turn, at Semantic Scholar.
    const five = v.found.find((f) => f.title === 'Synthetic paper number 5')!;
    expect(five.canOpen).toBe(true);
    const opened = await core.moreDiscovery(v.searchId, (await core.expandDiscovery(v.searchId, five.id, 'reference')).streams.at(-1)!.key);
    expect(opened.streams.at(-1)).toMatchObject({ label: 'What “Synthetic paper number 5” cites', service: 'Semantic Scholar', seen: 1 });
    // No key was sent: none is kept.
    expect(asked.every((a) => !('x-api-key' in a.headers) && !('authorization' in a.headers))).toBe(true);
  });

  it('a paper with only a title, said to be public: looked up by its title, then what cites it from Semantic Scholar while OpenAlex refuses; unconfirmed, no title leaves (review R4-2-06)', async () => {
    await withS2();
    world = [{ n: 1, cites: [2] }, { n: 2 }, { n: 5, cites: [1] }];
    const bare = async (status: string, title = 'Synthetic paper number 1') => {
      const plan = core.planReferences('b.bib', new TextEncoder().encode(`@article{t${status}, title = {${title}}, author = {Example1, Ada}, year = 2020}`));
      await core.applyReferences(plan.planId, [], { projectId: null, collectionId: null });
      const w = snap().works.find((x) => x.work.title === title)!.work;
      if (status !== 'unconfirmed') await core.updateWork(w.id, { status } as never);
      return w.id;
    };
    const crossrefByTitle = () => json({ message: { 'total-results': 1, items: [{ DOI: '10.5555/w1', type: 'journal-article', title: ['Synthetic paper number 1'], author: [{ given: 'Ada', family: 'Example1' }], issued: { 'date-parts': [[2020]] }, 'container-title': ['Journal of Tests'] }] } });
    answer = (u) => (u.host === 'api.openalex.org' ? json({}, 503, { 'retry-after': '60' }) : u.host === 'api.semanticscholar.org' ? s2(u) : u.host === 'api.crossref.org' && u.pathname === '/works' ? crossrefByTitle() : services(u));
    const id = await bare('published');
    // 1. Around papers: it has no identifier, so it is named as such and nothing about it is asked.
    expect(core.previewDiscovery(around([id], ['citing']))).toMatchObject({ ok: false, withheld: [{ title: 'Synthetic paper number 1', why: 'it has no DOI and no arXiv identifier', named: id }] });
    expect(asked).toEqual([]);
    // 2. Look it up by its title (the window's “Look it up by title…”), and take what is sure.
    await core.startCompletion(core.previewCompletion([id], false).id, [id]);
    await vi.waitFor(() => { if (core.completion().running) throw new Error('running'); }, { timeout: 20_000 });
    const sure = theSure(core.completion().found.find((f) => f.workId === id)!.answers)!;
    const w = snap().works.find((x) => x.work.id === id)!.work;
    await core.saveDetails([{ workId: id, patch: Object.fromEntries(proposalsOf(w, sure).filter((p) => p.sure || p.field === 'doi').map((p) => [p.field, p.value])) }]);
    expect(snap().works.find((x) => x.work.id === id)!.work.doi).toBe('10.5555/w1');
    // 3. Around papers again: what cites it, from Semantic Scholar.
    const v = await all(await start(around([id], ['citing'])));
    expect(v.found.map((f) => f.title)).toEqual(['Synthetic paper number 5']);
    expect(v.streams.find((x) => x.service === 'Semantic Scholar')).toMatchObject({ label: 'What cites “Synthetic paper number 1”' });
    // Unconfirmed: nothing with its title leaves, by either way.
    asked = [];
    const quiet = await bare('unconfirmed', 'Quiet unpublished sieves');
    expect(core.previewDiscovery(around([quiet], ['citing']))).toMatchObject({ ok: false });
    // The look-up as the window offers it: its title is not ticked, since nobody said the paper is public (D-108).
    const offered = core.previewCompletion([quiet], false);
    expect(offered.asks.filter((x) => x.workId === quiet).every((x) => !x.ticked)).toBe(true);
    await core.startCompletion(offered.id, offered.asks.filter((x) => x.ticked).map((x) => x.workId)).catch(() => undefined);
    await vi.waitFor(() => { if (core.completion().running) throw new Error('running'); }, { timeout: 20_000 });
    expect(asked.every((a) => !/quiet|unpublished/i.test(decodeURIComponent(a.url.href)) && !/quiet|unpublished/i.test(a.body))).toBe(true);
  });

  it('Semantic Scholar’s pool without a key may refuse too: the paper is then said to be unknown for now, and a key is named', async () => {
    await withS2();
    const id = await paper(1);
    answer = (u) => (u.host === 'api.openalex.org' ? json({}, 503) : u.host === 'api.semanticscholar.org' ? json({ message: 'Too Many Requests.', code: '429' }, 429) : services(u));
    const v = await start(around([id]));
    expect(v.unknown).toEqual([{ title: 'Synthetic paper number 1', how: 'failed', why: expect.stringContaining('Semantic Scholar\'s pool for everyone without a key is busy; it asks for a pause of 60 s. Wait that long, or add a key of your own in Settings') }]);
  });

  it('with a key, OpenAlex is sent it as a bearer header, never in the address; its budget is shown; a removed key is sent no more', async () => {
    await core.setDiscoveryKey('openalex', '  rb-test-key-123 ');
    expect(snap().settings.discoveryKeys).toEqual({ openalex: true, semanticscholar: false });
    expect(onDisk('rb-test-key-123')).toEqual([]);
    const reset = new Date(clock + 3600_000);
    answer = (u) => (u.host === 'api.openalex.org' ? new Response(openAlex(u).body, { status: 200, headers: { 'x-ratelimit-remaining-usd': '0.82', 'x-ratelimit-limit-usd': '1.00', 'x-ratelimit-reset': '3600' } }) : services(u));
    await all(await start(around([await paper(1)])));
    const oa = asked.filter((a) => a.url.host === 'api.openalex.org');
    expect(oa.length).toBeGreaterThan(1);
    for (const a of oa) { expect(a.headers.authorization).toBe('Bearer rb-test-key-123'); expect(a.url.href).not.toContain('rb-test-key'); }
    expect(asked.filter((a) => a.url.host !== 'api.openalex.org').every((a) => !a.headers.authorization)).toBe(true);
    expect(core.discoveryBudget()).toEqual({ left: 0.82, of: 1, key: true, said: `$0.82 of $1.00 left today on your key; full again at ${String(reset.getHours()).padStart(2, '0')}:${String(reset.getMinutes()).padStart(2, '0')}.` });
    expect(JSON.stringify(core.networkLog())).not.toContain('rb-test-key');
    // A budget full again on the next day says so (the live check of 2026-12-21 read “at tomorrow at”).
    const later = new Date(clock + 23 * 3600_000);
    answer = (u) => (u.host === 'api.openalex.org' ? new Response(openAlex(u).body, { status: 200, headers: { 'x-ratelimit-remaining-usd': '0.5', 'x-ratelimit-limit-usd': '1.00', 'x-ratelimit-reset': String(23 * 3600) } }) : services(u));
    await start(around([snap().works[0]!.work.id]));
    const day = new Date(clock).toDateString() === later.toDateString() ? 'at' : 'tomorrow at';
    expect(core.discoveryBudget()!.said).toBe(`$0.50 of $1.00 left today on your key; full again ${day} ${String(later.getHours()).padStart(2, '0')}:${String(later.getMinutes()).padStart(2, '0')}.`);
    await expect(core.setDiscoveryKey('openalex', 'two words')).rejects.toThrow(/no spaces/);
    await core.setDiscoveryKey('openalex', null);
    expect(snap().settings.discoveryKeys.openalex).toBe(false);
    expect(kept.size).toBe(0);
    asked = [];
    await start(around([snap().works[0]!.work.id]));
    expect(asked.filter((a) => a.url.host === 'api.openalex.org').every((a) => !a.headers.authorization)).toBe(true);
    // Out of budget with a key: no key is offered, the time is named.
    await core.setDiscoveryKey('openalex', 'rb-test-key-456');
    answer = (u) => (u.host === 'api.openalex.org' ? json({}, 429, { ...SPENT, 'retry-after': '600', 'x-ratelimit-limit-usd': '1' }) : services(u));
    const v = await all(await start(around([snap().works[0]!.work.id])));
    expect(v.streams[0]).toMatchObject({ problem: expect.stringMatching(/^OpenAlex: your key's budget for today is used up until \d\d:\d\d\. Wait until then; the other services go on\.$/) });
    expect(v.streams[0]!.keyHelps).toBeUndefined();
    // A refused key is said to be the key's.
    clock += 601_000;
    answer = (u) => (u.host === 'api.openalex.org' ? json({}, 401) : services(u));
    expect((await all(await start(around([snap().works[0]!.work.id])))).unknown[0]!.why).toMatch(/OpenAlex refused your key \(401\)\. Check the key in Settings/);
  });

  it('Crossref’s figures, tables and supplements are no papers in a search by words, unless the words ask for them', async () => {
    const item = (DOI: string, title: string, type: string) => ({ DOI, title: [title], type, issued: { 'date-parts': [[2021]] }, author: [{ given: 'Ada', family: 'Example' }] });
    answer = (u) => (u.host === 'api.crossref.org' ? json({ message: { 'total-results': 4, items: [item('10.5555/a', 'Citation graph visualization', 'journal-article'), item('10.5555/b', 'Figure 3: Citation graph visualization of the corpus', 'component'), item('10.5555/c', 'Supplemental Information', 'journal-article'), item('10.5555/d', 'Table S2. Graph statistics', 'posted-content')] } }) : services(u));
    const words = async (w: string) => (await all(await core.startDiscovery((core.previewDiscovery({ kind: 'words', words: w }) as { id: string }).id)));
    const v = await words('citation graph visualization');
    expect(v.found.map((f) => f.title)).toEqual(['Citation graph visualization']);
    expect(v.streams.find((x) => x.service === 'Crossref')).toMatchObject({ seen: 4, total: 4 });
    expect((await words('citation graph figures')).found.map((f) => f.title).sort()).toEqual(['Citation graph visualization', 'Figure 3: Citation graph visualization of the corpus', 'Supplemental Information', 'Table S2. Graph statistics']);
  });

  it('an e-mail address for Crossref goes to Crossref only, and only a well-formed one is kept', async () => {
    await expect(core.setCrossrefMailto('not an address')).rejects.toThrow(/not an e-mail address/);
    await core.setCrossrefMailto(' reader@example.org ');
    expect(snap().settings.crossrefMailto).toBe('reader@example.org');
    await all(await core.startDiscovery((core.previewDiscovery({ kind: 'words', words: 'caches' }) as { id: string }).id));
    await start(around([await paper(1)]));
    const cr = asked.filter((a) => a.url.host === 'api.crossref.org');
    expect(cr.length).toBeGreaterThan(0);
    for (const a of asked) expect(a.url.searchParams.get('mailto')).toBe(a.url.host === 'api.crossref.org' ? 'reader@example.org' : null);
    await core.setCrossrefMailto('');
    asked = [];
    await all(await core.startDiscovery((core.previewDiscovery({ kind: 'words', words: 'caches' }) as { id: string }).id));
    expect(asked.some((a) => a.url.searchParams.has('mailto'))).toBe(false);
  });
});
