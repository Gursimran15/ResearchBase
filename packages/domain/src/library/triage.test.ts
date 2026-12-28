import { Interests, NOTHING, triage, type Interest, type TriagePaper } from './triage';

const paper = (id: string, title: string, o: Partial<TriagePaper> = {}): TriagePaper => ({ id, title, abstract: '', topics: [], authors: [], citations: null, links: [], ...o });
const read = (id: string, title: string, o: Partial<Interest> = {}): Interest => ({ kind: 'read', id, title, text: '', topics: [], authors: [], ...o });
const ruiz = { given: 'Ada', family: 'Ruiz' };
const mine = new Interests([
  read('r1', 'Eviction by Frequency', { text: 'Admission decides which objects a cache keeps.', topics: ['Caching'], authors: [ruiz] }),
  read('r2', 'Flash Memory Wear', { text: 'Writes wear out flash.' }),
  { ...read('p1', 'Thesis'), kind: 'project', text: 'Admission for bursty loads on flash' },
  { ...read('o1', 'Do bursts break learned eviction?'), kind: 'problem' },
]);
const reasons = (p: TriagePaper) => mine.fit(p).reasons;

describe('many papers at a time (READ-TRI-01, TC-RD-05)', () => {
  it('each score has its reasons: links, words, a topic, a name', () => {
    expect(reasons(paper('n', 'Something Else', { links: [{ to: 'r1', how: 'cites' }, { to: 'r2', how: 'cites' }, { to: 'gone', how: 'cites' }] }))).toEqual(['cites “Eviction by Frequency” and “Flash Memory Wear”, which you read']);
    expect(reasons(paper('n', 'Something Else', { links: [{ to: 'r1', how: 'cited' }] }))).toEqual(['cited by “Eviction by Frequency”, which you read']);
    expect(reasons(paper('n', 'Bursty Admission', { abstract: 'For loads of every kind.' }))).toEqual(['shares “bursty”, “loads”, “admission” with your project “Thesis”']);
    expect(reasons(paper('n', 'Something Else', { topics: ['caching'] }))).toEqual(['about “caching”, as “Eviction by Frequency”, which you read']);
    expect(reasons(paper('n', 'Something Else', { authors: [{ given: 'A.', family: 'Ruiz' }] }))).toEqual(['by A. Ruiz, a name that is also on “Eviction by Frequency”']);
    expect(reasons(paper('n', 'Learned Eviction'))[0]).toContain('your open problem');
  });

  it('says how the reader knows the other paper, whether a citation is sure, and the words as they stand (review M41-02)', () => {
    const as = new Interests((['read', 'reading', 'skimmed', 'reference', 'kept'] as const).map((k) => read(k, `Title of ${k}`, { as: k, topics: [k], text: k === 'kept' ? 'A hypothesis about consensus and its status' : '' })));
    expect(['read', 'reading', 'skimmed', 'reference', 'kept'].map((t) => as.fit(paper('n', 'X', { topics: [t] })).reasons[0])).toEqual([
      'about “read”, as “Title of read”, which you read', 'about “reading”, as “Title of reading”, which you are reading', 'about “skimmed”, as “Title of skimmed”, which you skimmed',
      'about “reference”, as “Title of reference”, which you saved for reference', 'about “kept”, as “Title of kept”, of which you kept a nugget',
    ]);
    const cites = (...links: [string, boolean?][]) => as.fit(paper('n', 'X', { links: links.map(([to, unchecked]) => ({ to, how: 'cites' as const, ...(unchecked ? { unchecked } : {}) })) })).reasons[0];
    expect(cites(['kept'])).toBe('cites “Title of kept”, of which you kept a nugget');
    expect(cites(['kept'], ['read'])).toBe('cites “Title of kept” and “Title of read”, which you read, saved or kept something of');
    expect(cites(['read', true])).toBe('cites “Title of read”, which you read (by details nobody has confirmed)');
    expect(cites(['read', true], ['reading'])).toBe('cites “Title of read” and “Title of reading”, which you read, saved or kept something of (some by details nobody has confirmed)');
    expect(as.fit(paper('n', 'Consensus', { abstract: 'The status of a hypothesis.' })).reasons[0]).toBe('shares “consensus”, “hypothesis”, “status” with “Title of kept”, of which you kept a nugget');
  });

  it('where nothing is in common it says so, with a score of nought', () => {
    expect(mine.fit(paper('n', 'Birds of the Northern Coast'))).toEqual({ id: 'n', score: 0, reasons: [NOTHING] });
    // One word that only stands in both texts is chance; a family name alone is no person.
    expect(mine.fit(paper('n', 'Birds', { abstract: 'They drop objects.', authors: [{ given: '', family: 'Ruiz' }] })).score).toBe(0);
    // Also one that stands in the title of only one of the two; in both titles it counts.
    expect(mine.fit(paper('n', 'Birds', { abstract: 'Their eviction from nests.' })).score).toBe(0);
    expect(mine.fit(paper('n', 'Flash and Birds')).score).toBeGreaterThan(0);
    expect(new Interests([read('x', 'Alpha', { authors: [{ given: '', family: 'Ruiz' }] })]).fit(paper('n', 'Birds', { authors: [{ given: '', family: 'Ruiz' }] })).score).toBe(0);
    expect(new Interests([]).fit(paper('n', 'Eviction by Frequency')).reasons).toEqual([NOTHING]);
  });

  it('a paper is no reason for itself, also where it has another name', () => {
    const twin = { topics: ['Caching'], authors: [ruiz], links: [{ to: 'r1', how: 'cites' as const }], abstract: 'Admission decides which objects a cache keeps.' };
    expect(reasons(paper('found:1', 'Eviction by Frequency', twin)).join()).toContain('“Eviction by Frequency”');
    expect(reasons(paper('found:1', 'Eviction by Frequency', { ...twin, same: 'r1' })).join()).not.toContain('“Eviction by Frequency”');
    expect(mine.fit(paper('r1', 'Eviction by Frequency', { topics: ['Caching'], authors: [ruiz], links: [{ to: 'r1', how: 'cites' }] })).reasons[0]).not.toContain('Eviction by Frequency');
  });

  it('a topic or a name that the paper itself brought does not hide another paper with it', () => {
    const two = new Interests([read('a', 'Alpha', { topics: ['Caching'], authors: [ruiz] }), read('b', 'Beta', { topics: ['caching'], authors: [ruiz] })]);
    expect(two.fit(paper('a', 'Alpha', { topics: ['Caching'], authors: [ruiz] })).reasons).toEqual(['about “Caching”, as “Beta”, which you read', 'by Ada Ruiz, a name that is also on “Beta”']);
  });

  it('more links, and rarer words, weigh more; no score is above 1', () => {
    const l = (n: number) => mine.fit(paper('n', 'X', { links: ['r1', 'r2', 'p1'].slice(0, n).map((to) => ({ to, how: 'cites' as const })) })).score;
    expect(l(1)).toBeGreaterThan(0);
    expect(l(2)).toBeGreaterThan(l(1));
    expect(l(3)).toBeGreaterThan(l(2));
    const all = mine.fit(paper('n', 'Admission for bursty loads on flash', { abstract: 'Eviction by frequency in a cache', topics: ['Caching'], authors: [ruiz], links: ['r1', 'r2', 'p1'].map((to) => ({ to, how: 'cites' as const })) })).score;
    expect(all).toBeGreaterThan(l(3));
    expect(all).toBeLessThanOrEqual(1);
    // A word that more than half of many have tells nothing apart.
    const same = new Interests(Array.from({ length: 12 }, (_, i) => read(`s${i}`, `Cache ${['alpha', 'beta', 'gamma', 'delta'][i % 4]} ${i}`)));
    expect(same.fit(paper('n', 'Cache')).score).toBe(0);
    expect(same.fit(paper('n', 'Cache gamma')).reasons[0]).toContain('shares “gamma” with');
  });
});

describe('what the order would hide (READ-TRI-03, READ-PRIN-06)', () => {
  // 300 papers: 20 near, 30 far and cited, the others far and not known to be cited.
  const papers = Array.from({ length: 300 }, (_, i) => (i < 20 ? paper(`n${i}`, `Admission and eviction ${i}`, { abstract: 'bursty loads' }) : paper(`f${i}`, `Birds ${i}`, { citations: i < 50 ? i : null })));
  const o = { cut: 10, far: 5, below: 5, random: () => 0.5 };

  it('the near ones stand first; the most cited far ones and some at random are named, none twice', () => {
    const t = triage(papers, mine, o);
    expect(t.ranked).toHaveLength(300);
    expect(t.ranked.slice(0, 20).every((r) => r.id.startsWith('n'))).toBe(true);
    expect(t.ranked.every((r) => r.reasons.length > 0)).toBe(true);
    expect(t.far).toEqual(['f49', 'f48', 'f47', 'f46', 'f45']);
    expect(t.below).toHaveLength(5);
    expect(new Set([...t.far, ...t.below, ...t.ranked.slice(0, 10).map((r) => r.id)]).size).toBe(20);
  });

  it('one that is near is not called far, and where nobody is known to be cited none is', () => {
    // All the near ones are cited most, and ten of them stand below the cut.
    const near = papers.map((p) => (p.id.startsWith('n') ? { ...p, citations: 10_000 } : p));
    expect(triage(near, mine, o).far).toEqual(['f49', 'f48', 'f47', 'f46', 'f45']);
    expect(triage(papers.map((p) => ({ ...p, citations: null })), mine, o).far).toEqual([]);
    expect(triage(papers.slice(0, 5), mine, o)).toMatchObject({ far: [], below: [] });
  });

  it('every one below the cut can be drawn, and none that is named as far already', () => {
    const t = triage(papers, mine, { ...o, below: 300 });
    expect(t.below).toHaveLength(285);
    expect(t.below.filter((id) => t.far.includes(id))).toEqual([]);
    let i = 0;
    const seen = new Set<string>();
    while (i < 300) seen.add(triage(papers, mine, { ...o, below: 1, far: 0, random: () => ((i++ % 290) + 0.5) / 290 }).below[0]!);
    expect(seen.size).toBe(290);
  });
});
