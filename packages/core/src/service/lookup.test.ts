import { LOOKUP_USER_AGENT } from '../adapters/identifierLookup';
import type { Work } from '@researchbase/domain/types';
import { PAGE_TEXT_SCHEMA, TEXT_RULE } from '@researchbase/domain/pdftext';
import type { Extractor } from '../pdf/extractor';
import { detected, syntheticPdf, tempDir } from '../testing';
import { LocalCore, RefusedError } from './localCore';

// Adding a paper by DOI or arXiv identifier through the core (REQ-LIB-02, REQ-LIB-04), with the network replaced by
// a recording fake: nothing here reaches a real service.
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let sent: { url: string; method: string; headers: Record<string, string> }[];
let answer: (url: string) => Response;

const CROSSREF = { status: 'ok', message: { DOI: '10.1234/abc', type: 'journal-article', title: ['Spectral <i>Methods</i>'], author: [{ given: 'Ana', family: 'Ruiz' }], issued: { 'date-parts': [[2020]] }, 'container-title': ['J. Synth.'] } };
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });

beforeEach(async () => {
  t = tempDir();
  sent = [];
  answer = () => json(CROSSREF);
  core = await LocalCore.open({
    dataDir: t.dir,
    network: { fetch: async (url, init) => { sent.push({ url, method: init.method, headers: init.headers }); return answer(url); } },
  });
});
afterEach(() => { core.close(); t.cleanup(); });

const NONE = { projectId: null, collectionId: null };
const works = () => core.getSnapshot().works.map((w) => w.work);

describe('identifier lookup in the core (REQ-LIB-02)', () => {
  it('reports the capability only with a network, and sends nothing without one', async () => {
    expect(core.getSnapshot().capabilities?.identifierLookup).toBe(true);
    const t2 = tempDir();
    const offline = await LocalCore.open({ dataDir: t2.dir });
    try {
      expect(offline.getSnapshot().capabilities?.identifierLookup).toBe(false);
      await expect(offline.lookupIdentifier('10.1234/abc')).rejects.toBeInstanceOf(RefusedError);
    } finally {
      offline.close();
      t2.cleanup();
    }
  });

  it('sends only the identifier to Crossref, and adds the paper only when asked', async () => {
    const view = await core.lookupIdentifier('https://doi.org/10.1234/abc');
    expect(sent).toEqual([{ url: 'https://api.crossref.org/works/10.1234%2Fabc', method: 'GET', headers: { accept: 'application/json', 'user-agent': LOOKUP_USER_AGENT } }]);
    expect(view).toMatchObject({ identifier: { kind: 'doi', value: '10.1234/abc' }, service: 'Crossref', kind: 'new', record: { title: 'Spectral Methods', authors: ['Ana Ruiz'], year: 2020, venue: 'J. Synth.', doi: '10.1234/abc' } });
    expect(works()).toHaveLength(0);
    expect(await core.applyReferences(view.planId, [{ index: 0, action: 'import' }], NONE)).toEqual({ imported: 1, merged: 0, skipped: 0 });
    const w = works()[0]!;
    expect(w).toMatchObject({ title: 'Spectral Methods', importedFrom: 'doi', doi: '10.1234/abc', year: 2020, status: 'published' });
    expect(w.metadataReview).toBeUndefined();
  });

  it('finds the paper already in the library and merges only on request (REQ-LIB-04)', async () => {
    const first = await core.lookupIdentifier('10.1234/abc');
    await core.applyReferences(first.planId, [], NONE);
    const again = await core.lookupIdentifier('doi:10.1234/abc');
    expect(again.kind).toBe('candidate');
    expect(again.matches).toEqual([{ workId: works()[0]!.id, reason: 'doi', title: 'Spectral Methods' }]);
    expect(await core.applyReferences(again.planId, [], NONE)).toEqual({ imported: 0, merged: 0, skipped: 1 });
    expect(works()).toHaveLength(1);
  });

  it('looks arXiv identifiers up at arXiv, and records them as from arXiv', async () => {
    answer = () => new Response('<feed><entry><id>http://arxiv.org/abs/2301.01234v2</id><title>A Preprint</title><published>2023-01-03T00:00:00Z</published><author><name>Jan van der Berg</name></author></entry></feed>', { status: 200 });
    const view = await core.lookupIdentifier('arXiv:2301.01234v2');
    expect(sent[0]!.url).toBe('https://export.arxiv.org/api/query?id_list=2301.01234&max_results=1');
    await core.applyReferences(view.planId, [], NONE);
    expect(works()[0]).toMatchObject({ title: 'A Preprint', importedFrom: 'arxiv', arxiv: '2301.01234', status: 'preprint', authors: [{ given: 'Jan', family: 'van der Berg' }] });
  });

  it('is refused by the gateway itself when the setting is off, whoever asks (review M9-04)', async () => {
    await core.updateSettings({ identifierLookup: false });
    // A second caller of the lookup service, bypassing the command's own check.
    const service = (core as unknown as { lookupService: { lookup: (s: string) => Promise<unknown> } }).lookupService;
    await expect(service.lookup('10.1234/abc')).rejects.toMatchObject({ reason: 'denied' });
    expect(sent).toEqual([]);
  });

  it('sends nothing when the setting is off, and explains failures by name', async () => {
    await core.updateSettings({ identifierLookup: false });
    await expect(core.lookupIdentifier('10.1234/abc')).rejects.toThrow(/turned off/);
    expect(sent).toEqual([]);
    await core.updateSettings({ identifierLookup: true });
    await expect(core.lookupIdentifier('spectral methods')).rejects.toThrow(/Enter a DOI/);
    expect(sent).toEqual([]);
    answer = () => json({}, 404);
    await expect(core.lookupIdentifier('10.1234/abc')).rejects.toThrow('Crossref has no record of 10.1234/abc.');
    answer = () => { throw new TypeError('fetch failed'); };
    await expect(core.lookupIdentifier('10.1234/abc')).rejects.toThrow(/could not be reached/);
  });

  it('tells a DOI registered elsewhere from one that is not registered yet or mistyped, by asking doi.org after Crossref (Run 4 W1.7, review R4-1-06)', async () => {
    answer = (url: string) => (url.startsWith('https://doi.org/') ? json({ responseCode: 100, handle: '10.1234/new' }, 404) : json({}, 404));
    await expect(core.lookupIdentifier('10.1234/new')).rejects.toThrow(/either not registered yet .* or not written correctly\. Compare it with the paper.*Nothing you have is changed/);
    expect(sent.map((s) => s.url)).toEqual(['https://api.crossref.org/works/10.1234%2Fnew', 'https://doi.org/api/handles/10.1234/new']);
    answer = (url: string) => (url.startsWith('https://doi.org/') ? json({ responseCode: 1, handle: '10.1234/dc' }) : json({}, 404));
    await expect(core.lookupIdentifier('10.1234/dc')).rejects.toThrow(/registered, but not with Crossref/);
    // doi.org unreachable: the old message, nothing worse.
    answer = (url: string) => { if (url.startsWith('https://doi.org/')) throw new TypeError('fetch failed'); return json({}, 404); };
    await expect(core.lookupIdentifier('10.1234/x')).rejects.toThrow('Crossref has no record of 10.1234/x.');
  });

  it('checks the answer like a file: a hostile answer gives a valid paper or a refusal, never a broken one', async () => {
    answer = () => json({ message: { type: '__proto__', DOI: 'not a doi', title: ['&constructor;'], issued: { 'date-parts': [[2999]] }, author: [{ family: 'F'.repeat(5000) }] } });
    const view = await core.lookupIdentifier('10.1234/abc');
    await core.applyReferences(view.planId, [], NONE);
    const w: Work = works()[0]!;
    expect(w).toMatchObject({ entryType: 'misc', doi: '10.1234/abc', year: null, title: '&constructor;' });
    expect(w.authors[0]!.family).toHaveLength(200);
  });
});

describe('merging a lookup answer (review M9-01, D-52)', () => {
  const extractor: Extractor = {
    extract: async () => ({
      ok: true, ms: 1,
      map: { schema: PAGE_TEXT_SCHEMA, rule: TEXT_RULE, extractor: { library: 'pdfjs-dist', version: 'test' }, pageCount: 1, pages: [] },
      metadata: detected({ title: 'SPECTRAL METHODS draft v2', titleSource: 'page', authors: [{ given: 'A.', family: 'Ruiz et al' }], authorsSource: 'page', doi: '10.1234/abc' }),
    }),
    close: () => {},
  };

  it('replaces details guessed from a PDF with the answer’s, and only fills empty fields of a checked paper', async () => {
    const t2 = tempDir();
    const c = await LocalCore.open({ dataDir: t2.dir, extractor, network: { fetch: async () => json(CROSSREF) } });
    try {
      const { workId } = await c.importPdf(syntheticPdf([['Spectral methods', 'Body text.']]), 'scan_0042.pdf');
      await c.whenTextReady();
      expect(c.getSnapshot().works[0]!.work.metadataReview).toBe('pdf');
      let view = await c.lookupIdentifier('10.1234/abc');
      expect(view.matches).toEqual([expect.objectContaining({ workId, reason: 'doi' })]);
      await c.applyReferences(view.planId, [{ index: 0, action: 'merge', mergeInto: workId }], NONE);
      const w = c.getSnapshot().works[0]!.work;
      expect(w).toMatchObject({ title: 'Spectral Methods', authors: [{ given: 'Ana', family: 'Ruiz' }], year: 2020, venue: 'J. Synth.' });
      expect(w.metadataReview).toBeUndefined();

      // Now checked: a second answer with other details fills only what is empty, and changes nothing else.
      await c.updateWork(workId, { venue: '', year: 2021 });
      view = await c.lookupIdentifier('10.1234/abc');
      await c.applyReferences(view.planId, [{ index: 0, action: 'merge', mergeInto: workId }], NONE);
      expect(c.getSnapshot().works[0]!.work).toMatchObject({ title: 'Spectral Methods', year: 2021, venue: 'J. Synth.' });
    } finally {
      c.close();
      t2.cleanup();
    }
  });
});
