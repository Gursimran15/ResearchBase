import { asksForParts, crossrefList, notAPaper, Pool, s2List, s2Work, semanticScholar, type Found } from './found';
import { byWords, nearWords } from './rank';

// Run 4 W3: Semantic Scholar's answers (in the form checked once live on 2026-12-21; ADR 0048), Crossref's parts of papers, and the
// order of a search by words. All records are synthetic.
const paper = (o: Record<string, unknown> = {}) => ({
  paperId: 'a'.repeat(40), externalIds: { DOI: '10.5555/s2', ArXiv: '2601.00001', CorpusId: 1 }, title: 'A Synthetic Cache', year: 2021, venue: 'Journal of Tests',
  publicationVenue: { id: 'v', name: 'Journal of Tests', type: 'journal' }, citationCount: 12, isOpenAccess: true, openAccessPdf: { url: 'https://repo.example.org/a.pdf', status: 'GREEN', license: 'CC-BY' },
  publicationTypes: ['JournalArticle'], authors: [{ authorId: '101', name: 'Ada Example' }, { authorId: null, name: 'Bea Example' }], ...o,
});

describe('Semantic Scholar’s answers', () => {
  it('a paper becomes a record with its identifiers, authors, venue and kind; a licensed file is kept as one', () => {
    const f = s2Work(paper())!;
    expect(f.record).toMatchObject({ entryType: 'article', title: 'A Synthetic Cache', year: 2021, venue: 'Journal of Tests', doi: '10.5555/s2', arxiv: '2601.00001', status: 'published', abstract: '' });
    expect(f.record.authors.map((a) => a.family)).toEqual(['Example', 'Example']);
    expect(f).toMatchObject({ citations: 12, open: 'open', from: ['semanticscholar'], s2: { id: 'a'.repeat(40), authors: [{ id: '101', name: 'Ada Example' }] } });
    expect(f.copy).toMatchObject({ url: 'https://repo.example.org/a.pdf', licence: 'cc-by', pdf: { by: 'semanticscholar' } });
  });

  it('a conference is a paper in proceedings, arXiv is no venue, and a file without an open licence is only a link', () => {
    expect(s2Work(paper({ publicationVenue: { name: 'Conference on Tests', type: 'conference' }, publicationTypes: ['JournalArticle', 'Conference'] }))!.record.entryType).toBe('inproceedings');
    const pre = s2Work(paper({ venue: 'arXiv.org', publicationVenue: null, publicationTypes: null, externalIds: { DOI: '10.48550/arXiv.2601.00002' } }))!;
    expect(pre.record).toMatchObject({ venue: '', status: 'preprint', arxiv: '2601.00002', entryType: 'misc' });
    expect(pre.record.doi).toBeUndefined();
    expect(s2Work(paper({ openAccessPdf: { url: 'https://arxiv.org/pdf/2601.00001', status: 'CLOSED', license: null } }))!.copy).toEqual({ url: 'https://arxiv.org/pdf/2601.00001', licence: null });
  });

  it('what is not a paper of Semantic Scholar is left out: no identifier of its own, no title, or text where an identifier belongs', () => {
    expect(s2Work(paper({ paperId: 'x' }))).toBeNull();
    expect(s2Work(paper({ title: '' }))).toBeNull();
    expect(s2Work('<html>')).toBeNull();
    expect(s2Work(paper({ authors: [{ authorId: '1; drop', name: 'Ada Example' }] }))!.s2!.authors).toEqual([]);
  });

  it('a page of what cites a paper, of what it cites, of an author and of a search', () => {
    expect(s2List({ offset: 0, next: 1, data: [{ citingPaper: paper() }, { citingPaper: { paperId: null } }] }, 'citingPaper')).toMatchObject({ total: null, came: 2, found: [{ record: { title: 'A Synthetic Cache' } }] });
    expect(s2List({ offset: 0, data: [{ citedPaper: paper() }] }, 'citedPaper')!.found).toHaveLength(1);
    expect(s2List({ total: 45646, offset: 0, data: [paper()] })).toMatchObject({ total: 45646, came: 1 });
    expect(s2List({ error: 'x' })).toBeNull();
  });

  it('asks as its API documents: a DOI keeps its slashes, arXiv is named, OpenAlex’s own identifiers are not taken', () => {
    expect(semanticScholar.one({ kind: 'doi', value: '10.5555/a?b#c' })).toMatch(/^https:\/\/api\.semanticscholar\.org\/graph\/v1\/paper\/DOI:10\.5555\/a%3Fb%23c\?fields=paperId,/);
    expect(semanticScholar.one({ kind: 'arxiv', value: '2601.00001' })).toMatch(/\/paper\/ARXIV:2601\.00001\?/);
    expect(semanticScholar.one({ kind: 'openalex', value: 'W1' })).toBeNull();
    expect(semanticScholar.citing('a'.repeat(40), 2, '2024')).toMatch(/\/citations\?fields=.*&offset=50&limit=50&publicationDateOrYear=2024:$/);
    expect(semanticScholar.words('caches & queues', 1)).toContain('query=caches%20%26%20queues');
    expect(semanticScholar.words('x', 1)).not.toContain('abstract');
  });

  it('the same paper from OpenAlex and Semantic Scholar is one, with both identifiers', () => {
    const pool = new Pool();
    const a = pool.add(s2Work(paper())!);
    const b = pool.add({ ...s2Work(paper({ paperId: 'b'.repeat(40) }))!, s2: undefined, from: ['openalex'], openalex: { id: 'W1', authors: [], venue: null, cites: [] } } as Found);
    expect(b).toBe(a);
    expect(pool.get(a)).toMatchObject({ from: ['semanticscholar', 'openalex'], s2: { id: 'a'.repeat(40) }, openalex: { id: 'W1' } });
  });
});

describe('Crossref’s parts of papers (Run 4 W3)', () => {
  const item = (title: string, type = 'journal-article') => ({ DOI: `10.5555/${title.length}`, title: [title], type, issued: { 'date-parts': [[2021]] } });
  it('figures, tables, supplements and data are no papers; papers with such words in them are', () => {
    for (const t of ['Figure 3: Citation graph', 'Fig. 2 Graph', 'Table S2. Statistics', 'Supplemental Information', 'Supplementary material', 'Data Supplement 1', 'Additional file 1', 'Appendix B']) expect(notAPaper(item(t)), t).toBe(true);
    for (const t of ['Citation graph visualization', 'A table of contents for graphs', 'Figures of speech in science', 'Supplementing citation data']) expect(notAPaper(item(t)), t).toBe(false);
    // Papers whose titles begin with the word (review R4-2-05); and parts named so.
    for (const t of ['Supplementary cementitious materials: a review', 'Supplemental oxygen in preterm infants', 'Supplementary motor area activity during gait', 'Supplement use among athletes']) expect(notAPaper(item(t)), t).toBe(false);
    for (const t of ['Supplementary Material', 'Supplementary material for “A graph”', 'Supplementary Data 1', 'Supplement', 'Supplementary S1.', 'Supplemental Table 2', 'Supplementary information to: Caches', 'Supplementary Fig. 1', 'Supplementary Dataset 1', 'Supplementary Document', 'Supplementary Code', 'Supplement to: A graph', 'Supplementary Note 2']) expect(notAPaper(item(t)), t).toBe(true);
    for (const t of ['Supplementary notes on the genus Carex', 'Supplementary codebook design for sensors']) expect(notAPaper(item(t)), t).toBe(false);
    expect(notAPaper(item('A record', 'component'))).toBe(true);
    expect(notAPaper(item('A record', 'dataset'))).toBe(true);
    const all = { message: { 'total-results': 3, items: [item('Citation graph visualization'), item('Figure 1: Graph'), item('Supplemental Information')] } };
    expect(crossrefList(all, true)).toMatchObject({ came: 3, total: 3, parts: 2, found: [{ record: { title: 'Citation graph visualization' } }] });
    expect(crossrefList(all)!.parts).toBeUndefined();
    expect(crossrefList(all)!.found).toHaveLength(3);
    expect([asksForParts('citation graph visualization'), asksForParts('graph datasets'), asksForParts('supplementary figures')]).toEqual([false, true, true]);
  });
});

describe('the order of a search by words (Run 4 W3)', () => {
  const f = (title: string, citations: number | null, abstract = '') => ({ id: title, record: { title, abstract, authors: [], year: 2020 }, citations } as unknown as Found);
  it('the words in the title first, then in the abstract; a title that is the words, and all of them together, most', () => {
    const w = 'citation graph visualization';
    expect(nearWords(f('Citation graph visualization', 0), w)).toBe(1);
    expect(nearWords(f('Visualizing citation graphs', 0), w)).toBeLessThan(nearWords(f('Citation graph visualization of a corpus', 0), w));
    expect(nearWords(f('Graphs of citations', 0), w)).toBeGreaterThan(nearWords(f('Something else', 0, 'citation graph visualization'), w));
    expect(nearWords(f('Something else', 0, 'citation graph visualization'), w)).toBeGreaterThan(nearWords(f('Something else', 0), w));
    expect(nearWords(f('The visualisation of graphs', 0), 'graph visualization')).toBeGreaterThan(0.5);
    expect(nearWords(f('Anything', 0), 'the of and')).toBe(0);
  });

  it('a plural meets its singular, also where the word ends in “e” (review R4-2-11)', () => {
    // Every word found in the title: (2 · 1 + 1) / 5. Before, “databases” missed “database” and gave 0.3.
    expect(nearWords(f('A graph database', 0), 'graph databases')).toBe(0.6);
    expect(nearWords(f('Edges and nodes', 0), 'edge node')).toBe(0.6);
    expect(nearWords(f('Classes of boxes', 0), 'class box')).toBe(0.6);
  });

  it('near alike, the more cited comes first; alike in both, as they came', () => {
    const list = [f('Unrelated record', 9000), f('Citation graphs', 3), f('Citation graphs and their visualization', 1), f('Citation graphs and their visualization', 1), f('Citation graph visualization', 0)];
    list[3] = { ...list[3]!, id: 'second' };
    expect(byWords(list, 'citation graph visualization').map((x) => x.id)).toEqual(['Citation graph visualization', 'Citation graphs and their visualization', 'second', 'Citation graphs', 'Unrelated record']);
  });
});
