import { ALL_PAIRS, authorLinks, personKey, venueKey, venueLinks, wordLinks, type PaperFacts } from './shared';

// Run 4 W8: what chosen papers share without reference lists. Synthetic papers.
const p = (id: string, o: Partial<PaperFacts> = {}): PaperFacts => ({ id, title: `Paper ${id}`, authors: [], venue: '', ...o });
const ada = { given: 'Ada', family: 'Ruiz' };

describe('papers by the same person', () => {
  it('four papers without identifiers, two sharing an author: one link naming her, the others alone', () => {
    const four = [p('a', { authors: [ada, { given: 'Ben', family: 'Lee' }] }), p('b', { authors: [{ given: 'A.', family: 'Ruíz' }] }), p('c', { authors: [{ given: 'Cleo', family: 'Ma' }] }), p('d', { authors: [{ given: 'Ben', family: 'Leeds' }] })];
    expect(authorLinks(four)).toEqual([{ id: 'author:a:b', from: 'a', to: 'b', kind: 'author', source: 'their authors', evidence: 'computed', score: 1, label: 'both by A. Ruiz' }]);
  });

  it('a different first initial is another person; an organisation by its whole name; two shared people named once per pair', () => {
    expect(personKey({ given: 'Bea', family: 'Ruiz' })).not.toBe(personKey(ada));
    expect(personKey({ given: '', family: 'The Synthetic Consortium', corporate: true })).toBe('org:the synthetic consortium');
    expect(personKey({ given: 'X', family: ' ' })).toBeNull();
    const both = authorLinks([p('a', { authors: [ada, { given: 'Ben', family: 'Lee' }, { given: 'Cy', family: 'Ng' }] }), p('b', { authors: [{ given: 'Ben', family: 'Lee' }, ada, { given: 'Cy', family: 'Ng' }] })]);
    expect(both).toHaveLength(1);
    expect(both[0]).toMatchObject({ score: 3, label: 'both by A. Ruiz, B. Lee and 1 more' });
  });

  it('past a dozen papers by one person, each is linked to the first only', () => {
    const many = Array.from({ length: ALL_PAIRS + 3 }, (_, i) => p(`p${String(i).padStart(2, '0')}`, { authors: [ada] }));
    const links = authorLinks(many);
    expect(links).toHaveLength(ALL_PAIRS + 2);
    expect(links.every((l) => l.from === 'p00')).toBe(true);
    expect(authorLinks(many.slice(0, ALL_PAIRS))).toHaveLength((ALL_PAIRS * (ALL_PAIRS - 1)) / 2);
  });
});

describe('papers at the same venue', () => {
  it('the same place however written; a preprint server or no venue links nothing', () => {
    expect(venueLinks([p('a', { venue: 'Journal of Synthetic Tests' }), p('b', { venue: 'journal of synthetic tests.' }), p('c', { venue: 'arXiv' }), p('d', { venue: 'arXiv' }), p('e')]))
      .toEqual([{ id: 'venue:a:b', from: 'a', to: 'b', kind: 'venue', source: 'their venue', evidence: 'computed', score: 1, label: 'both in Journal of Synthetic Tests' }]);
    expect([venueKey('CoRR'), venueKey('bioRxiv'), venueKey(''), venueKey('IEEE INFOCOM')]).toEqual([null, null, null, 'ieee infocom']);
  });
});

describe('papers that use the same words', () => {
  it('links papers on the same subject without any reference list, names the words, and leaves others alone', () => {
    const papers = [
      p('a', { title: 'Adaptive caching at the network edge', abstract: 'We study cache eviction for edge servers with popularity prediction.' }),
      p('b', { title: 'Edge caching with learned eviction', abstract: 'Learned popularity prediction drives cache eviction at edge servers.' }),
      p('c', { title: 'Moss on northern walls', abstract: 'A survey of bryophytes growing on stone in cold climates.' }),
      p('d', { title: 'Lichen and moss on old stone walls', abstract: 'Bryophytes and lichens colonise stone walls in northern climates.' }),
    ];
    const links = wordLinks(papers);
    expect(links.map((l) => [l.from, l.to])).toEqual(expect.arrayContaining([['a', 'b'], ['c', 'd']]));
    expect(links).toHaveLength(2);
    expect(links.find((l) => l.from === 'a')!).toMatchObject({ kind: 'similar', source: 'their words', evidence: 'computed' });
    expect(links.find((l) => l.from === 'a')!.label).toMatch(/^words in common: (edge|caching|eviction|cache|popularity|prediction|servers)/);
  });

  it('a plural meets its singular where the word ends in “e” (review R4-2-11)', () => {
    const links = wordLinks([p('a', { title: 'Weighted edges in graph databases' }), p('b', { title: 'A graph database with a weighted edge' })]);
    expect(links).toHaveLength(1);
    expect(links[0]!.label).toMatch(/edge/);
    expect(links[0]!.label).toMatch(/database/);
  });

  it('one shared word is not enough, and fewer than two papers give nothing', () => {
    expect(wordLinks([p('a', { title: 'Caching for streams' }), p('b', { title: 'Caching moss' })])).toEqual([]);
    expect(wordLinks([p('a', { title: 'Edge caching eviction' })])).toEqual([]);
  });
});
