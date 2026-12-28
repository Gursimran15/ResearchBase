import type { Id } from '@researchbase/domain/types';
import { proposalsOf, theSure } from '@researchbase/domain/library/complete';
import type { FetchLike } from '../net/gateway';
import { buildPdf, textBlock } from '../fixtures/pdf';
import { pdfjsPackageDir } from '../pdf/extract';
import { InProcessExtractor } from '../pdf/inProcess';
import { tempDir } from '../testing';
import { LocalCore } from './localCore';

// Completing papers from scholarly services (REQ-LIB-11, U-11, U-16, D-94, D-108). Stand-ins answer in the form the
// services document; no real service was asked. All papers are synthetic.
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let asked: URL[];
let answer: (u: URL) => Response | Promise<Response>;
let clock: number;
const HERE = { projectId: null, collectionId: null };

const send: FetchLike = async (url, init) => {
  asked.push(new URL(url));
  return Promise.race([answer(asked.at(-1)!), new Promise<never>((_, no) => init.signal?.addEventListener('abort', () => no(new DOMException('stopped', 'AbortError'))))]);
};
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
const title = (n: number) => `Synthetic sieves number ${n}`;
const atCrossref = (n: number, o: Record<string, unknown> = {}) => ({ DOI: `10.5555/w${n}`, type: 'journal-article', title: [title(n)], author: [{ given: 'Ada', family: `Example${n}` }], issued: { 'date-parts': [[2020]] }, 'container-title': ['Journal of Tests'], volume: '7', page: '1-9', ...o });
const atOpenAlex = (n: number, doi: string | null = `10.5555/w${n}`) => ({ id: `https://openalex.org/W${n}`, doi: doi && `https://doi.org/${doi}`, ids: {}, title: title(n), publication_year: 2020, type: 'article', cited_by_count: 1, referenced_works: [], authorships: [{ author: { id: `https://openalex.org/A${n}`, display_name: `Ada Example${n}`, type: 'human' } }], primary_location: { source: { id: 'https://openalex.org/S1', display_name: 'Journal of Tests' } }, best_oa_location: null, open_access: { is_oa: false }, topics: [], abstract_inverted_index: null, is_retracted: false });
const entry = (id: string, name: string) => `<entry><id>http://arxiv.org/abs/${id}v1</id><published>2019-12-01T00:00:00Z</published><title>${name}</title><summary>A.</summary><author><name>Ada Example</name></author></entry>`;
const atom = (xml: string) => new Response(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${xml}</feed>`, { status: 200 });
const number = (u: URL) => Number(/number (\d+)/.exec(u.searchParams.get('query.bibliographic') ?? u.searchParams.get('search') ?? '')?.[1] ?? 0);
/** Every service knows every paper. */
const services = (u: URL): Response => {
  if (u.host === 'api.openalex.org') return json(u.pathname === '/works' ? { meta: { count: 1 }, results: [atOpenAlex(number(u))] } : atOpenAlex(Number(/(\d+)$/.exec(u.pathname)![1])));
  if (u.host === 'export.arxiv.org') return atom((u.searchParams.get('id_list') ?? '').split(',').map((id) => entry(id, `Preprint ${id}`)).join(''));
  const doi = /w(\d+)$/.exec(u.pathname);
  return doi ? json({ message: atCrossref(Number(doi[1])) }) : json({ message: { items: [atCrossref(number(u)), atCrossref(99)], 'total-results': 2 } });
};
const sent = () => asked.map((u) => `${u.host} ${decodeURIComponent(u.href).replace(/&select=.*/, '')}`);
const open = async () => {
  core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()), network: { fetch: send, files: send }, pacing: { now: () => clock, sleep: async (ms) => { clock += ms; } } });
};
const add = async (bib: string): Promise<Id> => {
  const had = new Set(core.getSnapshot().works.map((w) => w.work.id));
  await core.applyReferences(core.planReferences('a.bib', new TextEncoder().encode(bib)).planId, [], HERE);
  return core.getSnapshot().works.find((w) => !had.has(w.work.id))!.work.id;
};
const bare = (n: number, more = '') => add(`@misc{k${n}, title = {${title(n)}}, author = {Example${n}, Ada}, year = 2020${more}}`);
const work = (id: Id) => core.getSnapshot().works.find((w) => w.work.id === id)!.work;
const finished = async () => { await vi.waitFor(() => { if (core.completion().running) throw new Error('running'); }, { timeout: 20_000 }); return core.completion(); };
const run = async (ids: Id[], ticked = ids, titles = false) => { await core.startCompletion(core.previewCompletion(ids, titles).id, ticked); return (await finished()).found; };
const readPdf = async (lines: string[], name = 'x.pdf') => {
  const { workId } = await core.importPdf(buildPdf([{ content: [textBlock('F2', 20, 72, 720, 24, [lines[0]!]), textBlock('F1', 12, 72, 690, 14, [lines[1]!]), textBlock('F1', 9, 72, 660, 12, lines.slice(2))].join('\n') }]), name, HERE);
  await vi.waitFor(() => { if (core.getSnapshot().works.find((w) => w.work.id === workId)!.versions[0]!.version.text?.state !== 'ready') throw new Error('not read'); }, { timeout: 20_000 });
  return workId;
};

beforeEach(async () => { t = tempDir(); [asked, answer, clock] = [[], services, Date.parse('2026-12-20T10:00:00Z')]; await open(); });
afterEach(() => { core.close(); t.cleanup(); });

describe('what may be sent (REQ-AI-04, D-108)', () => {
  it('shows every identifier and title first; a title is ticked only where a person said that the paper is public', async () => {
    const [withDoi, said, unsaid, draft, review] = [await bare(1, ', doi = {10.5555/w1}'), await bare(2), await bare(3), await bare(4), await bare(5, ', doi = {10.5555/w5}')];
    await core.setPublicationStatus([said], 'published');
    await core.setPublicationStatus([draft], 'unpublished');
    await core.setPublicationStatus([review], 'under-review');
    const p = core.previewCompletion([withDoi, said, unsaid, draft, review], false);
    expect(p.asks.map((a) => [a.workId, a.how, a.value, a.to, a.ticked])).toEqual([
      [withDoi, 'doi', '10.5555/w1', ['Crossref', 'doi.org'], true], [said, 'title', title(2), ['Crossref', 'OpenAlex'], true], [unsaid, 'title', title(3), ['Crossref', 'OpenAlex'], false],
    ]);
    expect(p.withheld).toEqual([{ workId: draft, title: title(4), why: 'it is not public' }, { workId: review, title: title(5), why: 'it is not public' }]);
    expect(asked).toEqual([]);
    // Only what was ticked goes; a paper that was held back does not go either where it is named.
    await core.startCompletion(p.id, [withDoi, said, draft]);
    await finished();
    expect(sent()).toEqual(['api.crossref.org https://api.crossref.org/works/10.5555/w1', `api.crossref.org https://api.crossref.org/works?query.bibliographic=${title(2)}&rows=5`]);
    await expect(core.startCompletion(p.id, [unsaid])).rejects.toThrow(/started already/);
  });

  it('a project that keeps its papers, a name of a file, and services that are off keep a paper here', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const quiet = await core.createProject({ workspaceId: ws, name: 'Quiet', description: '', visibility: 'private' });
    const a = await bare(1);
    await core.addToProject([a], quiet, null);
    await core.updateProject(quiet, { searches: 'off' } as never);
    expect(core.previewCompletion([a], false).withheld[0]!.why).toMatch(/Quiet/);
    const { workId: scan } = await core.importPdf(buildPdf([{ content: textBlock('F1', 10, 72, 700, 12, ['x']) }]), 'salary list 2026.pdf', HERE);
    expect(core.previewCompletion([scan], false).withheld[0]!.why).toMatch(/name of the file/);
    const b = await bare(2);
    await core.updateSettings({ discoveryProviders: { openalex: false, crossref: false, arxiv: false } as never });
    expect(core.previewCompletion([b], false).withheld[0]!.why).toMatch(/turned off/);
    expect(asked).toEqual([]);
  });

  it('a rule or a title that changed since the list was shown holds the paper back', async () => {
    const [a, b, c] = [await bare(1), await bare(2), await bare(3)];
    const p = core.previewCompletion([a, b, c], false);
    await core.setPublicationStatus([a], 'unpublished');
    await core.updateWork(b, { title: 'A secret plan of ours' });
    await core.startCompletion(p.id, [a, b, c]);
    const { found } = await finished();
    expect(found.map((f) => [f.workId, f.state])).toEqual([[a, 'kept'], [b, 'kept'], [c, 'found']]);
    expect(sent().join()).not.toMatch(/number 1|number 2|secret/);
  });

  it('nothing goes by itself before the person said yes; then only identifiers of new PDFs, never of a draft (D-94)', async () => {
    const first = await readPdf([title(1), 'Ada Example1', 'Journal of Tests 7, 2020, 1-9. https://doi.org/10.5555/w1', 'Abstract', 'Sand.']);
    expect(work(first).doi).toBe('10.5555/w1');
    const draft = await readPdf([title(2), 'Ada Example2', 'Under review. https://doi.org/10.5555/w2', 'Abstract', 'Glass.'], 'y.pdf');
    await core.setPublicationStatus([draft], 'under-review');
    const noId = await readPdf([title(3), 'Ada Example3', 'Abstract', 'Salt.'], 'z.pdf');
    expect([work(noId).doi, asked.length, core.getSnapshot().settings.lookupAfterImport]).toEqual([undefined, 0, null]);
    await core.updateSettings({ lookupAfterImport: true });
    await vi.waitFor(() => expect(core.completion().found).toHaveLength(1));
    const next = await readPdf([title(4), 'Ada Example4', 'Journal of Tests 7, 2020, 1-9. https://doi.org/10.5555/w4', 'Abstract', 'Clay.'], 'w.pdf');
    await vi.waitFor(() => expect(core.completion().found.map((f) => f.workId)).toEqual([first, next]));
    expect(sent()).toEqual(['api.crossref.org https://api.crossref.org/works/10.5555/w1', 'api.crossref.org https://api.crossref.org/works/10.5555/w4']);
    // It is offered, not filled in.
    expect(work(next)).toMatchObject({ metadataReview: 'pdf' });
    await core.updateSettings({ lookupAfterImport: false });
    await readPdf([title(6), 'Ada Example6', 'Journal of Tests 7, 2020, 1-9. https://doi.org/10.5555/w6', 'Abstract', 'Clay.'], 'v.pdf');
    expect(asked).toHaveLength(2);
  });
});

describe('what comes back', () => {
  it('completes 20 papers without identifiers in one go, after they were ticked (U-11)', async () => {
    const ids: Id[] = [];
    for (let n = 1; n <= 20; n++) ids.push(await bare(n));
    const found = await run(ids);
    expect(found.filter((f) => theSure(f.answers))).toHaveLength(20);
    // OpenAlex gives few searches a day: it is not asked where Crossref was sure.
    expect(new Set(asked.map((u) => u.host))).toEqual(new Set(['api.crossref.org']));
    expect(ids.every((id) => !work(id).doi)).toBe(true);
    await core.saveDetails(found.map((f) => ({ workId: f.workId, patch: Object.fromEntries(proposalsOf(work(f.workId), theSure(f.answers)!).map((p) => [p.field, p.value])) })));
    for (const [i, id] of ids.entries()) expect(work(id)).toMatchObject({ doi: `10.5555/w${i + 1}`, venue: 'Journal of Tests', entryType: 'article', volume: '7', status: 'unknown' });
  }, 60_000);

  it('OpenAlex out of answers for the day does not end the titles that Crossref answers (review M53-A-11, K-84)', async () => {
    const ids: Id[] = [];
    for (let n = 1; n <= 6; n++) ids.push(await bare(n));
    // Crossref knows none of them; OpenAlex has no more searches today.
    answer = (u) => (u.host === 'api.openalex.org' ? json({}, 429, { 'retry-after': '1' }) : json({ message: { items: [], 'total-results': 0 } }));
    const found = await run(ids);
    expect(found.map((f) => f.state)).toEqual(Array(6).fill(found[0]!.state));
    expect(found[0]!.state).not.toBe('failed');
    expect(found[0]!.message).toMatch(/^Crossref knows no paper with this title\. OpenAlex has no more answers for now/);
    expect(asked.filter((u) => u.host === 'api.crossref.org')).toHaveLength(6);
  });

  it('found by title elsewhere than the paper says, it may be another version: where it appeared is only offered (D-112, review M53-A-10)', async () => {
    const id = await bare(1, ', journal = {Workshop on Sieves}');
    const [f] = await run([id]);
    const sure = theSure(f!.answers)!;
    expect(sure.version).toMatch(/^It appeared in Journal of Tests, and this paper names Workshop on Sieves\. It may be another version/);
    const offered = proposalsOf(work(id), sure);
    expect(offered.filter((p) => ['venue', 'doi', 'entryType', 'volume'].includes(p.field)).map((p) => [p.field, p.sure])).toEqual(expect.arrayContaining([['venue', false], ['doi', false]]));
    expect(offered.filter((p) => p.sure).every((p) => !['venue', 'doi', 'entryType', 'volume', 'pages', 'publisher'].includes(p.field))).toBe(true);
    // What *Fill in what is missing or unchecked* takes: the sure ones only.
    await core.saveDetails([{ workId: id, patch: Object.fromEntries(offered.filter((p) => p.sure).map((p) => [p.field, p.value])) }]);
    expect(work(id)).toMatchObject({ venue: 'Workshop on Sieves', title: title(1) });
    expect(work(id).doi).toBeFalsy();
  });

  it('another paper with the same title is only a candidate, and OpenAlex is asked then', async () => {
    const id = await bare(1);
    answer = (u) => (u.host === 'api.crossref.org' ? json({ message: { items: [atCrossref(1, { author: [{ given: 'C', family: 'Other' }], DOI: '10.5555/other' })] } }) : services(u));
    const [f] = await run([id]);
    expect(f!.answers.map((a) => [a.source, a.sure])).toEqual([['OpenAlex', true], ['Crossref', false]]);
    expect(theSure(f!.answers)?.openalex).toBe('W1');
  });

  it('a paper without any DOI can be searched around once OpenAlex is known to have it (U-16)', async () => {
    const id = await bare(8);
    await core.setPublicationStatus([id], 'published');
    const ask = { kind: 'around' as const, workIds: [id], relations: ['citing' as const] };
    expect(core.previewDiscovery(ask)).toMatchObject({ ok: false, withheld: [{ why: expect.stringMatching(/no DOI/), named: id }] });
    answer = (u) => (u.host === 'api.crossref.org' ? json({ message: { items: [] } }) : u.pathname === '/works' ? json({ meta: { count: 1 }, results: [atOpenAlex(8, null)] }) : json(atOpenAlex(8, null)));
    const [f] = await run([id]);
    await core.saveDetails([{ workId: id, patch: { openalex: theSure(f!.answers)!.openalex! } }]);
    asked = [];
    const p = core.previewDiscovery(ask);
    expect(p).toMatchObject({ ok: true, identifiers: [{ value: 'OpenAlex:W8' }] });
    await core.startDiscovery((p as { id: string }).id);
    expect(asked[0]!.pathname).toBe('/works/W8');
    // Under another title it may be another paper's.
    await core.updateWork(id, { title: 'Something else entirely' });
    expect(work(id).openalex).toBeUndefined();
  });

  it('asks arXiv about many at once, and each by itself where one spoils the answer', async () => {
    const ids = [await bare(1, ', eprint = {1901.00001}, archiveprefix = {arXiv}'), await bare(2, ', eprint = {1901.00002}, archiveprefix = {arXiv}')];
    expect((await run(ids)).map((f) => f.answers[0]?.record.arxiv)).toEqual(['1901.00001', '1901.00002']);
    expect(asked.map((u) => u.searchParams.get('id_list'))).toEqual(['1901.00001,1901.00002']);
    asked = [];
    answer = (u) => ((u.searchParams.get('id_list') ?? '').includes('00002') ? new Response('bad', { status: 400 }) : services(u));
    expect((await run(ids)).map((f) => f.state)).toEqual(['found', 'nothing']);
    expect(asked).toHaveLength(3);
  });

  it('an identifier of another paper is not sure, and where a service does not know one, the title is the next way', async () => {
    const [wrong, unknown] = [await bare(1, ', doi = {10.5555/w99}'), await bare(2, ', doi = {10.5555/none}')];
    answer = (u) => (u.pathname.endsWith('none') ? json({}, 404) : services(u));
    const found = await run([wrong, unknown]);
    expect(found[0]!.answers[0]).toMatchObject({ sure: false, doubts: [expect.stringMatching(/Synthetic sieves number 99/)] });
    expect(found[1]).toMatchObject({ state: 'nothing', how: 'doi' });
    expect(core.previewCompletion([unknown], true).asks).toMatchObject([{ how: 'title', value: title(2) }]);
  });

  it('a service that does not answer is left alone after three times; what was found stays, and it can be stopped', async () => {
    const ids: Id[] = [];
    for (let n = 1; n <= 6; n++) ids.push(await bare(n, `, doi = {10.5555/w${n}}`));
    answer = (u) => (u.pathname.endsWith('w1') ? services(u) : json({}, 500));
    const found = await run(ids);
    expect(found.map((f) => f.state)).toEqual(['found', 'failed', 'failed', 'failed', 'failed', 'failed']);
    expect(asked).toHaveLength(4);
    answer = () => new Promise<Response>(() => undefined);
    await core.startCompletion(core.previewCompletion(ids.slice(1), true).id, ids.slice(1));
    await vi.waitFor(() => expect(asked).toHaveLength(5));
    core.stopCompletion();
    expect((await finished()).found.map((f) => f.workId)).toEqual([ids[0]]);
    core.forgetCompletion([ids[0]!]);
    expect(core.completion().found).toEqual([]);
  });

  it.each(['10.5555/w1', '2101.00001'])('after Stop, what is started next runs although the service never answered about %s (M52-05)', async (id) => {
    const [a, b] = [await bare(1, id.startsWith('10.') ? `, doi = {${id}}` : `, eprint = {${id}}, archiveprefix = {arXiv}`), await bare(2, ', doi = {10.5555/w2}')];
    answer = (u) => (u.href.includes(id) || decodeURIComponent(u.href).includes(id) ? new Promise<Response>(() => undefined) : services(u));
    await core.startCompletion(core.previewCompletion([a], false).id, [a]);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    core.stopCompletion();
    expect(core.completion()).toMatchObject({ running: false, done: 0, total: 0 });
    const { found } = { found: await run([b]) };
    expect(found.map((f) => [f.workId, f.state])).toEqual([[b, 'found']]);
    expect(core.completion()).toMatchObject({ running: false, done: 1, total: 1 });
  });

  it('what came is there after a restart, what did not come is asked for again, and what was not wanted is not (M52-06)', async () => {
    const pdfOf = (n: number) => readPdf([title(n), `Ada Example${n}`, `Journal of Tests 7, 2020, 1-9. https://doi.org/10.5555/w${n}`, 'Abstract', 'Sand.'], `${n}.pdf`);
    const again = async () => { core.close(); await open(); await new Promise((ok) => { setImmediate(ok); }); return (await finished()).found; };
    const ids = [await pdfOf(1), await pdfOf(2), await pdfOf(3)];
    answer = (u) => (u.pathname.endsWith('w3') ? json({}, 500) : services(u));
    await core.updateSettings({ lookupAfterImport: true });
    await vi.waitFor(() => expect(core.completion().found.map((f) => f.state)).toEqual(['found', 'found', 'failed']));
    core.forgetCompletion([ids[1]!]);
    [asked, answer] = [[], services];
    expect((await again()).map((f) => [f.workId, f.state])).toEqual([[ids[0], 'found'], [ids[2], 'found']]);
    expect(sent()).toEqual(['api.crossref.org https://api.crossref.org/works/10.5555/w3']);
    // Deleted for good, nothing of it is left.
    await core.trashWorks([ids[0]!]);
    await core.eraseWorks([ids[0]!]);
    const kept = () => (core['personal'].db.prepare("select key from meta where key like 'found-online:%'").all() as { key: string }[]).map((r) => r.key).sort();
    expect(kept()).toEqual([`found-online:${ids[1]}`, `found-online:${ids[2]}`].sort());
    asked = [];
    expect((await again()).map((f) => f.workId)).toEqual([ids[2]]);
    expect(asked).toEqual([]);
  });
});
