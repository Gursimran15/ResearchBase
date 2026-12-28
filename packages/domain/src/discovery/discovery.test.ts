// Discovery outside the library (REQ-GRF-03, 11, 13 to 15; TC-GRF-02, 05, 07, 08). The answers are made by hand in the form the
// services document; whether a live service answers so is not shown here.
import { METHOD, methodWith } from '../ai/method';
import { buildAgentQuestion, isNamed, likeTitle, readNamed, sameTitle, type Named } from './agent';
import { arxiv, arxivList, AT_ONCE, crossref, crossrefList, crossrefReferences, openAlex, openAlexList, openAlexWork, plainWords, Pool, WORDS, type Found } from './found';
import { apart, belowCut, rank, type Seed } from './rank';
import { braveUrl, bravePages, identifierIn, IN_BROWSER, searxPages, searxUrl } from './web';

const work = (n: number, more: object = {}) => ({
  id: `https://openalex.org/W${n}`, doi: `https://doi.org/10.5555/w${n}`, ids: {}, title: `Synthetic paper number ${n}`, publication_year: 2020, type: 'article', cited_by_count: n,
  referenced_works: [], authorships: [{ author: { id: `https://openalex.org/A${n}`, display_name: 'Ada van Example', type: 'human' }, raw_author_name: 'A. van Example' }],
  primary_location: { source: { id: 'https://openalex.org/S7', display_name: 'Journal of Tests' }, landing_page_url: 'https://example.org/p' }, best_oa_location: null, open_access: { is_oa: false }, topics: [], abstract_inverted_index: null, is_retracted: false, ...more,
});
const of = (n: number, more: object = {}) => openAlexWork(work(n, more))!;
const param = (url: string, name: string) => decodeURIComponent(new RegExp(`[?&]${name}=([^&]*)`).exec(url)![1]!);

describe('OpenAlex', () => {
  it('a work becomes a record, with what only OpenAlex knows beside it', () => {
    const f = of(7, {
      title: 'A <i>synthetic</i> cache &amp; more', type: 'conference-paper', ids: { arxiv: 'https://arxiv.org/abs/2301.01234' }, referenced_works: ['https://openalex.org/W1', 'https://openalex.org/W2', 'nonsense'],
      abstract_inverted_index: { caches: [1, 4], We: [0], like: [2], other: [3] }, topics: [{ display_name: 'Caching' }], open_access: { is_oa: true }, best_oa_location: { landing_page_url: 'https://repo.example.org/7', license: 'cc-by' },
    });
    expect(f.record).toMatchObject({ title: 'A synthetic cache & more', entryType: 'inproceedings', status: 'published', year: 2020, venue: 'Journal of Tests', doi: '10.5555/w7', arxiv: '2301.01234', abstract: 'We caches like other caches', authors: [{ given: 'Ada', family: 'van Example' }] });
    expect(f).toMatchObject({ id: 'openalex:W7', citations: 7, open: 'open', copy: { url: 'https://repo.example.org/7', licence: 'cc-by' }, topics: ['Caching'], openalex: { id: 'W7', authors: [{ id: 'A7' }], cites: ['W1', 'W2'] } });
  });

  it.each([
    ['nothing', null], ['no identifier', work(1, { id: 'W-1' })], ['no title', work(1, { title: null })], ['something that is no paper', work(1, { type: 'paratext' })],
  ])('%s is not taken for a paper', (_n, v) => { expect(openAlexWork(v)).toBeNull(); });

  it('missing and wrong values stay unknown and are not made up', () => {
    const f = of(3, { publication_year: 'soon', cited_by_count: -4, open_access: null, primary_location: null, authorships: 'none', doi: 'https://example.org/not-a-doi', best_oa_location: { landing_page_url: 'javascript:alert(1)' }, type: 'constructor' });
    expect(f).toMatchObject({ citations: null, open: 'unknown', record: { year: null, venue: '', authors: [], status: 'unknown', entryType: 'misc' } });
    expect(f.record.doi).toBeUndefined();
    expect(f.record.url).toBeUndefined();
  });

  it('a copy is named only where the service says that it is free to read', () => {
    expect(of(3, { open_access: { is_oa: false }, best_oa_location: { landing_page_url: 'https://example.org/x', license: 'cc-by' } }).copy).toBeUndefined();
    expect(of(3, { open_access: { is_oa: true }, best_oa_location: { landing_page_url: 'https://example.org/x' } }).copy).toEqual({ url: 'https://example.org/x', licence: null });
    // A PDF may be fetched only under a licence that lets anyone keep it (REQ-LIB-07).
    const pdf = (license: unknown, pdf_url: unknown = 'https://example.org/x.pdf', is_oa: unknown = true) => of(3, { open_access: { is_oa }, best_oa_location: { landing_page_url: 'https://example.org/x', pdf_url, license } }).copy;
    for (const l of ['cc-by', 'CC-BY', 'cc-by-sa', 'cc-by-nc', 'cc-by-nd', 'cc-by-nc-sa', 'cc-by-nc-nd', 'cc0', 'public-domain']) expect(pdf(l)).toEqual({ url: 'https://example.org/x', licence: l.toLowerCase(), pdf: { url: 'https://example.org/x.pdf', by: 'openalex', of: ['doi:10.5555/w3'] } });
    for (const l of [null, '', 'other-oa', 'implied-oa', 'publisher-specific-oa', 'unspecified-oa', 'not cc-by', 'cc-by or not', 7]) expect(pdf(l)).not.toHaveProperty('pdf');
    for (const u of [null, 'http://example.org/x.pdf', 'file:///x.pdf', 'javascript:alert(1)', 'https://example.org/a b.pdf']) expect(pdf('cc-by', u)).toEqual({ url: 'https://example.org/x', licence: 'cc-by' });
    expect(pdf('cc-by', 'https://example.org/x.pdf', false)).toBeUndefined();
    expect(of(3, { open_access: { is_oa: true }, best_oa_location: { pdf_url: 'https://example.org/x.pdf', license: 'cc0' }, primary_location: null }).copy).toMatchObject({ url: 'https://example.org/x.pdf' });
    // Only at the usual port, only for a paper the service names by an identifier, and with the version it says it is (reviews M42-06, 09).
    for (const u of ['https://example.org:8443/x.pdf', 'https://me@example.org/x.pdf', 'https://me:pw@example.org/x.pdf']) expect(pdf('cc-by', u)).toEqual({ url: 'https://example.org/x', licence: 'cc-by' });
    expect(pdf('cc-by', 'https://example.org/x.pdf?a=1:2@3')).toHaveProperty('pdf');
    const named = (o: object) => of(3, { open_access: { is_oa: true }, best_oa_location: { landing_page_url: 'https://example.org/x', pdf_url: 'https://example.org/x.pdf', license: 'cc-by', ...(o as { at?: object }).at }, ...o }).copy!.pdf;
    expect(named({ doi: null })).toBeUndefined();
    expect(named({ doi: null, ids: { arxiv: 'https://arxiv.org/abs/2301.01234v2' } })).toMatchObject({ of: ['arxiv:2301.01234'] });
    expect(['submittedVersion', 'acceptedVersion', 'publishedVersion', 'constructor', null].map((version) => named({ at: { version } })!.version)).toEqual(['submitted', 'accepted', 'published', undefined, undefined]);
    // The copy that may be fetched is kept where another service names one that may only be read.
    const pool = new Pool();
    const one = of(3, { open_access: { is_oa: true }, best_oa_location: { landing_page_url: 'https://example.org/x', pdf_url: 'https://example.org/x.pdf', license: 'cc-by' } });
    const { openalex: _o, ...rest } = one;
    const read: Found = { ...rest, id: 'arxiv:2301.00001', from: ['arxiv'], copy: { url: 'https://arxiv.org/abs/2301.00001', licence: null } };
    pool.add(read);
    expect(pool.get(pool.add(one))!.copy).toEqual(one.copy);
    expect(pool.get(pool.add(read))!.copy).toEqual(one.copy);
  });

  it('the places of an abstract are only an order: one far away costs nothing', () => {
    expect(of(3, { abstract_inverted_index: { last: [999_999_999], first: [-5], bad: ['x'] } }).record.abstract).toBe('first last');
  });

  it('a list says how many there are and how many came, also those that are no papers', () => {
    expect(openAlexList({ meta: { count: 812 }, results: [work(1), work(2, { type: 'paratext' })] })).toMatchObject({ total: 812, came: 2, found: [{ id: 'openalex:W1' }] });
    expect(openAlexList({ error: 'x' })).toBeNull();
  });

  it('citing papers are asked for with `cites`, as many at once as a filter takes', () => {
    const ids = Array.from({ length: 130 }, (_, i) => `W${i}`);
    expect(param(openAlex.citing(['W1', 'W2'], 3, '2024-01-01'), 'filter')).toBe('cites:W1|W2,from_publication_date:2024-01-01');
    expect(openAlex.citing(['W1'], 3)).toContain('&page=3&');
    expect(param(openAlex.these(ids), 'filter').split('|')).toHaveLength(AT_ONCE);
  });

  it('an entry of a list of references gives way to a service’s own record, whichever came first (review M40-08)', () => {
    const entry = crossrefReferences({ message: { reference: [{ DOI: '10.5555/w3', 'article-title': 'Synthetic paper number 3', year: '2020', author: 'Example', 'journal-title': 'J. Tst.' }] } }).found[0]!;
    const full = of(3, { authorships: ['Ada Example', 'Bea Example'].map((n, i) => ({ author: { id: `https://openalex.org/A${i}`, display_name: n, type: 'human' } })) });
    for (const order of [[entry, full], [full, entry]]) {
      const pool = new Pool();
      const ids = order.map((f) => pool.add(f));
      expect(ids[1]).toBe(ids[0]);
      const f = pool.get(ids[0]!)!;
      expect(f.record).toMatchObject({ entryType: 'article', venue: 'Journal of Tests', authors: [{ family: 'Example' }, { family: 'Example' }] });
      expect([f.id, f.entry, f.differs, f.openalex?.id, [...f.from].sort()]).toEqual([ids[0], undefined, [], 'W3', ['crossref', 'openalex']]);
    }
    const two = new Pool();
    expect(two.get(two.add(entry) && two.add(entry))!.entry).toBe(true);
  });

  it('recent work by a person or at a place is asked for by the service’s own identifiers', () => {
    expect(param(openAlex.by(['A1'], 1, '2023-01-01'), 'filter')).toBe('authorships.author.id:A1,from_publication_date:2023-01-01');
    expect(param(openAlex.at('S7', 2, '2023-01-01'), 'filter')).toBe('primary_location.source.id:S7,from_publication_date:2023-01-01');
    expect(openAlex.at('S7', 2, '2023-01-01')).toContain('sort=cited_by_count:desc');
    expect(of(1).openalex!.venue).toEqual({ id: 'S7', name: 'Journal of Tests' });
    for (const source of [null, { display_name: 'No identifier' }, { id: 'https://openalex.org/S7|S8', display_name: 'Two' }]) expect(of(1, { primary_location: { source } }).openalex!.venue).toBeNull();
  });

  it('an identifier cannot add a filter or a parameter of its own', () => {
    expect(openAlex.one({ kind: 'doi', value: '10.1/a?select=x&b=/../c' })).toBe(`https://api.openalex.org/works/doi:10.1%2Fa%3Fselect%3Dx%26b%3D%2F..%2Fc?select=${param(openAlex.one({ kind: 'doi', value: 'x' }), 'select')}`);
  });
});

describe('Crossref and arXiv', () => {
  it('a search of Crossref gives papers with how often they are cited', () => {
    const l = crossrefList({ message: { 'total-results': 40, items: [{ DOI: '10.5555/c1', title: ['On tests'], author: [{ given: 'Ben', family: 'Sample' }], issued: { 'date-parts': [[2019]] }, type: 'journal-article', 'is-referenced-by-count': 5 }, { DOI: '10.5555/c2' }, {}] } })!;
    expect(l).toMatchObject({ total: 40, came: 3, found: [{ id: 'doi:10.5555/c1', citations: 5, from: ['crossref'], record: { title: 'On tests', year: 2019, doi: '10.5555/c1' } }] });
    expect(l.found).toHaveLength(1);
    expect(crossrefList({ message: {} })).toBeNull();
  });

  it('references of a publisher: those with a title are papers, the others are counted', () => {
    const r = crossrefReferences({ message: { reference: [{ key: '1', DOI: '10.5555/r1', 'article-title': 'A known reference', author: 'Cyd Trial', year: '2001a' }, { key: '2', unstructured: 'Somebody, something, 1999' }, { key: '3', DOI: '10.5555/r3' }] } });
    expect(r).toMatchObject({ left: 2, found: [{ record: { title: 'A known reference', year: 2001, doi: '10.5555/r1', authors: [{ family: 'Trial' }] } }] });
    expect(crossrefReferences({ message: {} })).toEqual({ found: [], left: 0 });
  });

  const entry = (id: string, title: string) => `<entry><id>http://arxiv.org/abs/${id}v2</id><title>${title}</title><published>2023-01-03T00:00:00Z</published><summary>S</summary><author><name>Ben Sample</name></author></entry>`;
  it('a search of arXiv gives preprints, free to read, without a licence that nobody named', () => {
    const l = arxivList(`<feed><opensearch:totalResults xmlns:opensearch="x">2</opensearch:totalResults>${entry('2301.01234', 'First')}${entry('math/0309136', 'Second')}</feed>`)!;
    expect(l).toMatchObject({ total: 2, came: 2, found: [{ id: 'arxiv:2301.01234', open: 'open', copy: { url: 'https://arxiv.org/abs/2301.01234', licence: null }, record: { status: 'preprint', title: 'First', year: 2023 } }, { record: { arxiv: 'math/0309136' } }] });
    expect(arxivList('<feed><entry><id>http://arxiv.org/api/errors#x</id><title>Error</title></entry></feed>')).toBeNull();
    expect(arxivList('<html>busy</html>')).toBeNull();
  });

  it('words go to arXiv as words: no order, no field and no bracket among them', () => {
    expect(param(arxiv.words('cache ANDNOT (au:"Ada") learned-index', 2), 'search_query')).toBe('all:"cache" AND all:"ANDNOT" AND all:"au" AND all:"Ada" AND all:"learned-index"');
    expect(arxiv.words('x', 2)).toContain('&start=50&');
  });

  it('the words are one line and not longer than shown, for every service', () => {
    expect(plainWords('  learned\n caches* ~ \\ ? ')).toBe('learned caches');
    for (const url of [openAlex.words('a&filter=b#c', 1), crossref.words('a&filter=b#c', 1), searxUrl('https://s.example.org', 'a&filter=b#c', 1), braveUrl('a&filter=b#c', 1)]) expect(url).toContain('a%26filter%3Db%23c');
    expect(plainWords('x'.repeat(WORDS + 9))).toHaveLength(WORDS);
  });
});

describe('the same paper from several services', () => {
  const one = (service: 'crossref' | 'arxiv', record: object): Found => ({ id: `${service}:1`, record: { entryType: 'misc', title: 'Synthetic paper number 7', authors: [{ given: 'Ada', family: 'van Example' }], year: 2020, venue: '', abstract: '', citationKey: '', status: 'unknown', tags: [], ...record }, citations: null, open: 'unknown', topics: [], retracted: false, from: [service], differs: [] });

  it('is there once, completed by each, and where they differ it says whose value it is', () => {
    const p = new Pool();
    const a = p.add(of(7));
    const b = p.add(one('crossref', { doi: '10.5555/W7', year: 2021, venue: 'Journal of Tests', abstract: 'An abstract.', volume: '3' }));
    expect(b).toBe(a);
    expect(p.size).toBe(1);
    expect(p.get(a)).toMatchObject({ from: ['openalex', 'crossref'], record: { year: 2020, abstract: 'An abstract.', volume: '3' }, differs: [{ field: 'year', service: 'crossref', value: '2021' }] });
    p.add(one('crossref', { doi: '10.5555/W7', year: 2021 }));
    expect(p.get(a)!.differs).toHaveLength(1);
  });

  it('is known by title, first author and year where nobody has an identifier', () => {
    const p = new Pool();
    expect(p.add(one('arxiv', { arxiv: '2301.01234' }))).toBe(p.add(of(7)));
    expect(p.size).toBe(1);
    // What joined it is known by its own identifiers from then on.
    expect(p.add(one('crossref', { title: 'Another title', doi: '10.5555/w7' }))).toBe('arxiv:1');
  });

  it('is retracted where any of them says so', () => {
    const p = new Pool();
    p.add(one('crossref', { doi: '10.5555/w7' }));
    p.add(of(7, { is_retracted: true }));
    expect(p.values()).toMatchObject([{ retracted: true }]);
  });

  it('two papers with one title stay two where their identifiers differ', () => {
    const p = new Pool();
    p.add(one('crossref', { doi: '10.5555/a' }));
    p.add({ ...one('crossref', { doi: '10.5555/b' }), id: 'other' });
    p.add(of(1, { title: 'Same' }));
    p.add(of(2, { title: 'Same' }));
    expect(p.size).toBe(4);
  });
});

describe('the order of what was found', () => {
  const seed = (n: number, cites: number[], more: object = {}): Seed => ({ workId: `s${n}`, title: `Seed ${n}`, found: of(n, { referenced_works: cites.map((c) => `https://openalex.org/W${c}`), ...more }) });
  const seeds = [seed(100, [1, 2, 3, 4], { topics: [{ display_name: 'Caching' }] }), seed(101, [1, 9])];
  const cites = (...n: number[]) => ({ referenced_works: n.map((c) => `https://openalex.org/W${c}`) });

  it('every place has its reason, and the papers themselves are not in it', () => {
    const r = rank([of(1), of(50, cites(100)), of(51, cites(1, 2, 3)), of(52, { authorships: [{ author: { id: 'https://openalex.org/A100', display_name: 'Ada van Example' } }] }), of(53), of(100)], seeds, 2026);
    const why = new Map(r.map((x) => [x.id, x.reasons]));
    expect(why.get('openalex:W1')).toEqual(['cited by “Seed 100” and “Seed 101”']);
    expect(why.get('openalex:W50')).toEqual(['cites “Seed 100”']);
    expect(why.get('openalex:W51')).toEqual(['has 3 references in common with “Seed 100”']);
    expect(why.get('openalex:W52')).toEqual(['by Ada van Example, who also wrote “Seed 100”']);
    expect(why.get('openalex:W53')).toEqual([]);
    expect(why.has('openalex:W100')).toBe(false);
    expect(r[0]!.id).toBe('openalex:W1');
    expect(r.at(-1)!.id).toBe('openalex:W53');
    expect(r.every((x) => x.score >= 0 && x.score <= 1)).toBe(true);
  });

  it('a paper that was opened up gives a reason and no place in the order', () => {
    const before = rank([of(50, cites(7))], seeds, 2026)[0]!;
    const after = rank([of(50, cites(7))], seeds, 2026, [seed(7, [])])[0]!;
    expect(after.reasons).toEqual(['cites “Seed 7”']);
    expect(after.score).toBe(before.score);
  });

  it('two references in common with a long list say nothing yet', () => {
    expect(rank([of(60, cites(1, 2))], seeds, 2026)[0]!.to).toEqual([]);
  });

  it('what the order would hide is shown: far and well cited, and some at random', () => {
    const t = (name: string) => ({ topics: [{ display_name: name }] });
    const all = [of(1, t('Caching')), ...[200, 201, 202].map((n) => of(n, t('Biology'))), ...[203, 204].map((n) => of(n, t('CACHING'))), of(205)];
    const shown = rank(all, seeds, 2026).map((r, n) => { const f = all.find((x) => x.id === r.id)!; return { id: f.id, citations: f.citations, apart: apart(f, seeds), draw: ((n * 7) % 11) / 11 }; });
    const b = belowCut(shown, { cut: 1, far: 2, below: 2 });
    expect(b.far).toEqual(['openalex:W202', 'openalex:W201']);
    expect(b.below).toHaveLength(2);
    expect([...b.far, ...b.below]).not.toContain(shown[0]!.id);
    expect(new Set([...b.far, ...b.below]).size).toBe(4);
    expect(belowCut(shown, { cut: 1, far: 2, below: 99 }).below).toHaveLength(4);
    // Nothing is known about the topics of these papers: nothing is called far.
    expect(all.filter((f) => apart(f, [seeds[1]!]))).toEqual([]);
  });

  it('is taken from the list as it is shown, each paper with the same chance, and stays while others come (review M41-01)', () => {
    const list = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, citations: i, apart: true, draw: ((i * 5) % 12) / 12 }));
    for (const shown of [list, [...list].reverse(), list.filter((_, i) => i % 2)]) {
      const b = belowCut(shown, { cut: 3, far: 2, below: 2 });
      const top = shown.slice(0, 3).map((x) => x.id);
      expect([...b.far, ...b.below].filter((id) => top.includes(id))).toEqual([]);
      expect(new Set([...b.far, ...b.below]).size).toBe(Math.min(4, shown.length - 3));
    }
    const near = list.map((x) => ({ ...x, apart: false }));
    const before = belowCut(near, { cut: 3, far: 2, below: 2 });
    expect(before).toEqual({ far: [], below: ['p5', 'p10'] });
    expect(belowCut([...near, { id: 'late', citations: 99, apart: false, draw: 0.9 }], { cut: 3, far: 2, below: 2 })).toEqual(before);
    expect(belowCut(near, { cut: 3, far: 0, below: 0 })).toEqual({ far: [], below: [] });
  });
});

describe('the internet and Google Scholar', () => {
  it('the search opens at Google Scholar with exactly the words shown', () => {
    expect(IN_BROWSER.find((b) => b.id === 'scholar')!.url('learned caches & "more"')).toBe('https://scholar.google.com/scholar?q=learned%20caches%20%26%20%22more%22');
  });

  it('a page is a link with a few words; an address that is none, or holds a password, is left out', () => {
    const r = bravePages({ query: { more_results_available: true }, web: { results: [
      { title: 'A <strong>page</strong>', url: 'https://example.org/a?b=1#c', description: 'Some <script>x</script> words' }, { title: 'B', url: 'javascript:alert(1)' }, { title: 'C', url: 'https://user:pass@example.org/' }, { title: 'A again', url: 'https://example.org/a?b=1#c' }, { url: 'http://old.example.org' }, null,
    ] } })!;
    expect(r.more).toBe(true);
    expect(r.pages).toEqual([{ title: 'A again', url: 'https://example.org/a?b=1#c', host: 'example.org', words: '' }, { title: 'old.example.org', url: 'http://old.example.org', host: 'old.example.org', words: '' }]);
    expect(bravePages({ type: 'ErrorResponse' })).toBeNull();
    expect(bravePages({ query: {} })).toEqual({ pages: [], more: false });
  });

  it('SearXNG gives the same', () => {
    expect(searxPages({ results: [{ title: 'T', url: 'https://example.org/', content: 'words' }] })).toEqual({ pages: [{ title: 'T', url: 'https://example.org/', host: 'example.org', words: 'words' }], more: true });
    expect(searxPages({ results: [] })!.more).toBe(false);
    expect(searxPages('<html>')).toBeNull();
  });

  it.each([
    ['https://doi.org/10.5555/abc', '10.5555/abc'], ['https://arxiv.org/pdf/2301.01234v2.pdf', '2301.01234'], ['https://publisher.example.org/doi/full/10.5555/3361525.3361566?x=1', '10.5555/3361525.3361566'],
    ['https://publisher.example.org/doi/10.5555/abc.pdf', '10.5555/abc'], ['https://example.org/10.5555', undefined], ['https://example.org/%E0%A4%A', undefined], ['https://example.org/blog/caches', undefined],
  ])('the identifier in %s is %s', (url, id) => { expect(identifierIn(url)?.value).toBe(id); });
});

describe('an agent of the reader’s choice', () => {
  const named = (more: Partial<Named> = {}): Named => ({ title: 'Synthetic paper number 7', authors: 'van Example, Sample', year: 2020, identifier: null, why: '', ...more });

  it('gets the question and the papers the reader added, and nothing that could end the marked part', () => {
    const m = buildAgentQuestion('  What came\nafter? =====x===== ', [{ title: 'Old =====x===== one', year: 2001, doi: '10.5555/o' }], METHOD, '=====x=====');
    expect(m[0]!.content).toContain('The marker line is: =====x=====');
    expect(m[1]!.content.split('\n')).toEqual(['=====x=====', '[Papers the researcher has already]', '[Paper 1: Old one (2001), doi:10.5555/o]', '=====x=====', 'The question: What came after?']);
    expect(buildAgentQuestion('Q', [], METHOD, 'M')[1]!.content).toBe('The question: Q');
  });

  it('its answer is read as names of papers, each once and at most fifteen', () => {
    const r = readNamed(`Here they are: {"items":[{"title":"One <b>paper</b>","authors":["Example","Sample"],"year":"2020","doi":"https://doi.org/10.5555/a","why":"It fits"},{"title":"one paper"},{"why":"no title"},{"title":"Two","year":99999,"doi":"unknown","arxiv":"arXiv:2301.01234"}]}`)!;
    expect(r).toEqual([{ title: 'One paper', authors: 'Example, Sample', year: 2020, identifier: { kind: 'doi', value: '10.5555/a' }, why: 'It fits' }, { title: 'Two', authors: '', year: null, identifier: { kind: 'arxiv', value: '2301.01234' }, why: '' }]);
    expect(readNamed(JSON.stringify({ items: Array.from({ length: 40 }, (_, i) => ({ title: `Paper ${i}` })) }))).toHaveLength(15);
    expect(readNamed('I know of none.')).toBeNull();
  });

  it('a paper under another title is not the one it named, whatever identifier it gave', () => {
    expect(isNamed(named(), of(7), 'identifier')).toBe(true);
    expect(isNamed(named({ title: 'A paper that was made up' }), of(7), 'identifier')).toBe(false);
  });

  it('found by its title alone, an author or the year has to agree', () => {
    expect(isNamed(named({ year: 1980 }), of(7), 'title')).toBe(true);
    expect(isNamed(named({ authors: 'Nobody', year: 2021 }), of(7), 'title')).toBe(true);
    expect(isNamed(named({ authors: 'Examples', year: 1980 }), of(7), 'title')).toBe(false);
    expect(isNamed(named({ authors: '', year: null }), of(7), 'title')).toBe(false);
  });

  it.each([
    ['How to Read a Paper', 'How to read a paper.', true], ['Learned Index Structures', 'Learned index structures: a second look', true], ['Caching', 'Caching: a survey', false], ['Learned index', 'Learned index structures', false], ['', '', false],
  ])('%s and %s: the same title is %s', (a, b, is) => { expect(sameTitle(a, b)).toBe(is); expect(sameTitle(b, a)).toBe(is); });

  it('the reader can replace what is asked of it', () => {
    expect(methodWith({ lookup: ['Only theses.'] })).toMatchObject({ method: { lookup: ['Only theses.'] }, problems: [] });
    expect(methodWith({ lookup: 'x' }).problems).toEqual(['lookup']);
  });
});

describe('what is kept here', () => {
  it('is recognised also where a word of the title was changed, and other papers are not (review M40-01)', () => {
    const mine = 'Quiet Admission for Bursty Edge Caches';
    for (const t of [mine, 'quiet admission for bursty edge caches.', 'Quiet Admission for Bursty Edge Caches: A Study', 'Quiet Admission for Bursty Caches', 'Quiet Admission for the Bursty Edge Caches']) expect(likeTitle(mine, t), t).toBe(true);
    for (const t of ['Admission for Caches', 'Loud Eviction for Bursty Flash Stores', 'Quiet', '']) expect(likeTitle(mine, t), t).toBe(false);
    expect(likeTitle('Edge Caches', 'Edge Stores')).toBe(false);
    // One word changed, also singular for plural, from three words on (review M41-04).
    for (const t of ['Quiet Admission for Bursty Edge Cache', 'Quiet Admissions for Bursty Edge Cache', 'Quiet Admission for Bursty Edge Stores', 'Loud Admission for Bursty Edge Cache']) expect(likeTitle(mine, t), t).toBe(true);
    expect(likeTitle('Adaptive Edge Caches', 'Adaptive Edge Stores')).toBe(true);
    expect(likeTitle('Adaptive Edge Caches', 'Adaptive Core Stores')).toBe(false);
    expect(likeTitle(mine, 'Loud Admission for Bursty Edge Stores')).toBe(false);
    // A short title is kept here as a long one is.
    expect(likeTitle('Adaptive Edge Caches', 'Adaptive Edge Caches Revisited')).toBe(true);
    expect(likeTitle('', '')).toBe(false);
    expect(likeTitle('?', '!')).toBe(false);
  });

  it('a search service that sends a very long list gives a hundred pages at most', () => {
    const results = Array.from({ length: 5_000 }, (_, i) => ({ url: `https://example.org/${i}`, title: `Page ${i}`, description: '', content: '' }));
    expect(bravePages({ query: {}, web: { results } })!.pages).toHaveLength(100);
    expect(searxPages({ results })!.pages).toHaveLength(100);
  });
});
