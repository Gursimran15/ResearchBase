import { questionWords, rank, ranked, score, stem, words, WEIGHTS } from './rank';

describe('stem', () => {
  it.each([
    ['networks', 'network'], ['networking', 'network'], ['networked', 'network'], ['studies', 'study'], ['running', 'run'],
    ['computing', 'comput'], ['compute', 'comput'], ['classes', 'class'], ['analysis', 'analysis'], ['status', 'status'],
    ['optimization', 'optimize'.replace(/e$/, '')], ['cat', 'cat'], ['2024', '2024'], ['carefully', 'careful'],
  ])('%s → %s', (w, s) => expect(stem(w)).toBe(s));
  it('never makes a stem shorter than three letters', () => {
    for (const w of ['bees', 'ties', 'sing', 'used', 'tiny', 'aaaaly']) expect(stem(w).length).toBeGreaterThanOrEqual(3);
  });
});

describe('score and rank (plan M1.7)', () => {
  const papers = [
    { title: 'Routing in data centre networks', authors: 'A. Moss', abstract: 'We study congestion.', venue: 'HotNets' },
    { title: 'Lichen growth', authors: 'B. Network', abstract: 'Unrelated.', venue: 'Botany' },
    { title: 'A survey', authors: 'C. Fern', abstract: 'Networking and routing for clusters.', venue: 'Networks Journal' },
    { title: 'Congestion control', authors: 'D. Reed', abstract: 'Nothing here about it.', venue: 'SIG' },
  ];
  const fields = (p: (typeof papers)[number]) => [{ text: p.title, weight: WEIGHTS.title }, { text: p.authors, weight: WEIGHTS.authors }, { text: p.abstract, weight: WEIGHTS.abstract }, { text: p.venue, weight: WEIGHTS.venue }];
  it('finds a word by its stem and by its start, and needs every word', () => {
    expect(rank(papers, 'network', fields, (p) => p.title, 10).map((p) => p.title)).toEqual(['Routing in data centre networks', 'Lichen growth', 'A survey']);
    // A start of three letters is too short to match; one of four is long enough.
    expect(rank(papers, 'rou', fields, (p) => p.title, 10).map((p) => p.title)).toEqual([]);
    expect(rank(papers, 'rout', fields, (p) => p.title, 10).map((p) => p.title)).toEqual(['Routing in data centre networks', 'A survey']);
    expect(rank(papers, 'routing congestion', fields, (p) => p.title, 10).map((p) => p.title)).toEqual(['Routing in data centre networks']);
  });
  it('a match in the title outranks one in the abstract, whatever the order of the library, before the limit', () => {
    const reversed = [...papers].reverse();
    expect(rank(reversed, 'routing', fields, (p) => p.title, 1)[0]!.title).toBe('Routing in data centre networks');
    expect(rank(papers, 'congestion', fields, (p) => p.title, 1)[0]!.title).toBe('Congestion control');
  });
  it('a field the caller does not give is not searched', () => {
    expect(score(words('congestion'), [{ text: 'Routing', weight: 8 }])).toBe(0);
    expect(rank(papers, 'congestion', () => null, (p) => p.title, 10)).toEqual([]);
  });
  it('an empty question finds nothing', () => {
    expect(rank(papers, ' ,. ', fields, (p) => p.title, 10)).toEqual([]);
  });
  it('leaves out common words, so that “papers about congestion” is a question about congestion (review R5-3-12)', () => {
    expect(questionWords('Find me papers about the congestion of networks')).toEqual(['congestion', 'networks']);
    expect(rank(papers, 'papers about congestion', fields, (p) => p.title, 10).map((p) => p.title)).toEqual(['Congestion control', 'Routing in data centre networks']);
    // A question of common words only keeps them.
    expect(questionWords('the papers')).toEqual(['the', 'papers']);
  });
  it('where no paper has every word, those with most of them, said as partial; where one has, only those', () => {
    const r = ranked(papers, 'routing clusters lichen', fields, (p) => p.title, 10);
    expect(r.partial).toBe(true);
    // "A survey" has routing and clusters; the others one word each, the title outranking the abstract.
    expect(r.items.map((p) => p.title)).toEqual(['A survey', 'Lichen growth', 'Routing in data centre networks']);
    expect(ranked(papers, 'routing congestion', fields, (p) => p.title, 10)).toEqual({ items: [papers[0]], partial: false });
    // One word that nobody has is not partial: nothing is found.
    expect(ranked(papers, 'zebra', fields, (p) => p.title, 10)).toEqual({ items: [], partial: false });
    expect(ranked(papers, 'zebra okapi', fields, (p) => p.title, 10)).toEqual({ items: [], partial: false });
  });
});
