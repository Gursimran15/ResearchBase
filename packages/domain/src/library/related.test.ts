import { asWritten, contextText, RELATED, relatedPapers, type RelatedCandidate, type RelatedPaper, type RelatedTo } from './related';

const to = (o: Partial<RelatedTo> = {}): RelatedTo => ({ title: 'Learned admission for edge caches', abstract: 'We train a policy that admits objects to a cache at the edge.', tags: [], projects: [], text: '', ...o });
const other = (workId: string, o: Partial<RelatedCandidate> = {}): RelatedCandidate => ({ workId, title: 'Soil bacteria in alpine meadows', year: 2020, abstract: '', tags: [], projects: [], items: [], known: [], ...o });
const ids = (t: RelatedTo, c: RelatedCandidate[]) => relatedPapers(t, c).map((p) => [p.workId, p.why]);

describe('what the reader’s library has for another paper (READ-PRIN-02)', () => {
  it('finds a paper by what the reader wrote about it, and says which words both have (TC-RD-03)', () => {
    const r = relatedPapers(to(), [other('soil', { items: [{ kind: 'note', text: 'Nothing about computers.' }] }), other('tiny', { title: 'TinyLFU', items: [{ kind: 'nugget', text: 'Admission decides more than eviction in edge caches', quote: 'admission matters', page: 3 }] })]);
    expect(r).toEqual([{ workId: 'tiny', title: 'TinyLFU', year: 2020, why: ['words'], words: ['admission', 'caches', 'edge'], known: [], more: 0, items: [{ kind: 'nugget', text: 'Admission decides more than eviction in edge caches', quote: 'admission matters', page: 3 }] }]);
  });

  it('a single word is enough only when it is in both titles; words every paper uses never are', () => {
    expect(ids(to(), [other('a', { items: [{ kind: 'note', text: 'A policy of the university' }] })])).toEqual([]);
    expect(ids(to(), [other('a', { title: 'Caches, a history' })])).toEqual([['a', ['words']]]);
    expect(ids(to({ title: 'A new method', abstract: 'Our results show significant improvement' }), [other('a', { title: 'New results of a method', abstract: 'This paper presents results and shows improvement' })])).toEqual([]);
    expect(ids(to({ title: 'Méthodes bayésiennes' }), [other('a', { title: 'Methodes Bayesiennes et autres' })])).toEqual([['a', ['words']]]);
    expect(ids(to({ title: '缓存 准入' }), [other('a', { title: '边缘 缓存' })])).toEqual([['a', ['words']]]);
  });

  it('names the rarest of the words both have first', () => {
    const r = relatedPapers(to({ title: 'Admission at the edge', abstract: '' }), [other('a', { title: 'Admission, edge and more' }), other('b', { title: 'Admission of students' })]);
    expect(r.map((p) => [p.workId, p.words])).toEqual([['a', ['edge', 'admission']], ['b', ['admission']]]);
  });

  it('among many papers, a word that most of them have tells nothing apart', () => {
    const many = Array.from({ length: 10 }, (_, i) => other(`p${i}`, { title: `Cache number ${'abcdefghij'[i]}`, ...(i === 4 ? { abstract: 'admission at the edge' } : {}) }));
    expect(ids(to(), many)).toEqual([['p4', ['words']]]);
  });

  it('knows a paper that the text names by its title or its DOI, over line breaks', () => {
    const cited = (text: string, o: Partial<RelatedCandidate>) => ids(to({ text }), [other('a', o)]);
    const title = 'Mountain pastures and their microbes: a survey';
    expect(cited('[3] K. Roe. Mountain pastures and\ntheir mi-\ncrobes – A Survey. 2020.', { title })).toEqual([['a', ['cited']]]);
    expect(cited('[3] K. Roe. Mountain pastures and their plants. 2020.', { title })).toEqual([]);
    expect(cited('doi:10.1234/abc.\n567', { doi: '10.1234/ABC.567' })).toEqual([['a', ['cited']]]);
    // Another identifier that only begins the same way.
    expect(cited('doi:10.1234/abc.5678', { doi: '10.1234/abc.567' })).toEqual([]);
    for (const longer of ['10.1234/abcd', '10.1234/abc.suppl', '10.1234/abc-2', '10.1234/abc-\n2', '10.1234/abc/v2']) expect(cited(`doi:${longer}`, { doi: '10.1234/abc' })).toEqual([]);
    for (const end of ['', '.', '. In Proceedings', '\n12. K. Roe', ' 2020', ', 2020', ') and', '; 10.1234/abcd']) expect(cited(`doi:10.1234/abc${end}`, { doi: '10.1234/abc' })).toEqual([['a', ['cited']]]);
    // A short title stands in many texts; the paper's own title is no reference.
    expect(cited('The soil of it', { title: 'Soil' })).toEqual([]);
    const same = 'Mountain pastures and their microbes: a survey';
    expect(ids(to({ title: same, abstract: '', text: same }), [other('a', { title: same })])).toEqual([['a', ['words']]]);
  });

  it('puts a paper that is cited before one with the same tag, that before one of the same project', () => {
    const long = 'Mountain pastures and their microbes: a survey';
    const t = to({ tags: ['t1'], projects: ['p1'], text: long });
    expect(ids(t, [other('project', { projects: ['p1', 'p2'] }), other('nothing', { projects: ['p2'], tags: ['t2'] }), other('tag', { tags: ['t1'] }), other('cited', { title: long })])).toEqual([['cited', ['cited']], ['tag', ['tag']], ['project', ['project']]]);
  });

  it('is bounded: so many papers, so much of each, the nearest words first, and the rest is counted', () => {
    const items = [...Array.from({ length: 9 }, (_, i) => ({ kind: 'note' as const, text: `Remark ${i}` })), { kind: 'note' as const, text: `About admission ${'x'.repeat(2_000)}` }];
    const r = relatedPapers(to({ projects: ['p'] }), Array.from({ length: 20 }, (_, i) => other(`w${String(i).padStart(2, '0')}`, { projects: ['p'], items })));
    expect(r.map((p) => p.workId)).toEqual(Array.from({ length: RELATED.papers }, (_, i) => `w0${i}`));
    expect([r[0]!.items.length, r[0]!.more]).toEqual([RELATED.items, 10 - RELATED.items]);
    expect(r[0]!.items[0]!.text).toMatch(/^About admission x+…$/);
    expect(r[0]!.items[0]!.text).toHaveLength(RELATED.chars);
    expect(r[0]!.items[1]!.text).toBe('Remark 0');
  });

  it('is quick for a large library and a long paper', () => {
    const word = (n: number) => `w${(n * 7919 % 4001).toString(26).replace(/\d/g, (d) => 'qrstuvwxyz'[Number(d)]!)}abc`;
    const say = (from: number, n: number) => Array.from({ length: n }, (_, i) => word(from + i)).join(' ');
    const library = Array.from({ length: 2_000 }, (_, i) => other(`w${i}`, { title: say(i, 8), abstract: say(i * 3, 120), doi: `10.1234/x${i}`, items: Array.from({ length: 5 }, (_, k) => ({ kind: 'note' as const, text: say(i + k, 40) })) }));
    const paper = to({ title: say(50, 8), abstract: say(60, 150), text: say(0, 60_000) });
    // The best of three: something else may run beside one of them.
    const took = [1, 2, 3].map(() => {
      const from = Date.now();
      expect(relatedPapers(paper, library)).toHaveLength(RELATED.papers);
      return Date.now() - from;
    });
    expect(Math.min(...took)).toBeLessThan(700);
  });
});

describe('a quoted word', () => {
  it('keeps its accents, in small letters, also when it is written with separate marks (review M42-09)', () => {
    expect(asWritten('Les Théories de la mémoire', 'theorie')).toBe('théories');
    expect(asWritten('Les the\u0301ories', 'theorie')).toBe('théories');
    expect(asWritten('Caches that Learn', 'cache')).toBe('caches');
    expect(asWritten('Über ½ Caches', 'cache')).toBe('caches');
    expect(asWritten('Nothing of it', 'cache')).toBe('cache');
  });
});

describe('the same for a model', () => {
  const p = (workId: string, o: Partial<RelatedPaper> = {}): RelatedPaper => ({ workId, title: `Title ${workId}`, year: 2021, why: ['words'], words: [], known: [], more: 0, items: [{ kind: 'note', text: 'Said.' }], ...o });
  it('has whole papers only, as far as there is room, and names those it has', () => {
    const r = contextText([p('a', { items: [{ kind: 'note', text: 'Mine', quote: 'Theirs' }, { kind: 'highlight', text: 'Only marked' }], known: ['LRU', 'Zipf'] }), p('empty', { items: [] }), p('b', { year: null })], 10_000);
    expect(r).toEqual({ used: ['a', 'b'], about: ['a', 'b'], text: 'About “Title a” (2021):\n- Mine [marked there: “Theirs”]\n- Only marked\n- Known terms: LRU, Zipf\nAbout “Title b”:\n- Said.' });
    const long = p('long', { items: [{ kind: 'note', text: 'x'.repeat(500) }] });
    const small = contextText([p('a'), long, p('b'), p('c')], 70);
    expect(small.used).toEqual(['a', 'b']);
    expect(small.text.length).toBeLessThanOrEqual(70);
    expect(contextText([p('a')], 10)).toEqual({ text: '', used: [], about: [] });
    // What a line of it rests on is named too, for a note and for a term (review M35-01).
    expect(contextText([p('a', { items: [{ kind: 'note', text: 'Mine', about: ['x'] }], known: ['LRU', 'Zipf'], termAbout: { LRU: ['y', 'x'] } })], 10_000).about).toEqual(['a', 'x', 'y']);
  });
});
