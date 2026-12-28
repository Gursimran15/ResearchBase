import type { BibRecord } from '../biblio/interchange';
import type { Work } from '../types';
import { doubtsAbout, doubtsAboutIdentifier, otherVersion, proposalsOf, sameVenue, searchable, theSure, type CompletionAnswer } from './complete';

const ada = { given: 'Ada', family: 'Example' };
const ben = { given: 'Ben', family: 'Sample' };
const rec = (o: Partial<BibRecord> = {}): BibRecord => ({ entryType: 'article', title: 'Sieves of Warm Sand', authors: [ada, ben], year: 2021, venue: 'Journal of Sieves', abstract: '', citationKey: '', status: 'published', tags: [], doi: '10.1234/sand', ...o });
const work = (o: Partial<Work> = {}) => ({ title: 'Sieves of warm sand', authors: [ada, ben], year: 2021, venue: '', entryType: 'misc', abstract: '', ...o }) as Work;
const answer = (o: Partial<CompletionAnswer> = {}): CompletionAnswer => ({ source: 'Crossref', record: rec(), sure: true, doubts: [], retracted: false, ...o });

describe('whether an answer is the paper (REQ-LIB-11, D-108)', () => {
  it('is sure only where title, an author and the year agree', () => {
    expect(doubtsAbout(work(), rec(), '')).toEqual([]);
    expect(doubtsAbout(work(), rec({ year: 2020 }), '')).toEqual([expect.stringMatching(/2020 there and 2021 here/)]);
    expect(doubtsAbout(work(), rec({ authors: [{ given: 'C', family: 'Other' }] }), '')).toEqual([expect.stringMatching(/None of its authors/)]);
    expect(doubtsAbout(work(), rec({ title: 'Sieves of Warm Sand: A Second Look' }), '')).toEqual([expect.stringMatching(/not quite the same/)]);
    expect(doubtsAbout(work(), rec({ title: 'A history of glass' }), '')).toBeNull();
    // Nearly the title, and nobody in common: another paper.
    expect(doubtsAbout(work(), rec({ title: 'Sieves of Warm Sand: A Second Look', authors: [{ given: '', family: 'Other' }] }), '')).toBeNull();
  });

  it('where the paper says nothing, the first page speaks, and silence is a doubt', () => {
    const bare = work({ authors: [], year: null, metadataReview: 'pdf' });
    expect(doubtsAbout(bare, rec(), 'Sieves of Warm Sand\nAda Example\nJournal of Sieves 2021')).toEqual([]);
    expect(doubtsAbout(bare, rec(), '')).toHaveLength(2);
    expect(doubtsAbout(bare, rec(), 'Sieves of Warm Sand\nAda Example')).toEqual([expect.stringMatching(/year of your paper is not known/)]);
    // A year inside a longer number is no year.
    expect(doubtsAbout(bare, rec(), 'Sieves of Warm Sand\nAda Example 120215')).toHaveLength(1);
  });

  it('an identifier that belongs to another paper is said, also for a manuscript that carries somebody else’s DOI', () => {
    expect(doubtsAboutIdentifier(work(), rec(), '')).toEqual([]);
    expect(doubtsAboutIdentifier(work(), rec({ title: 'A template for conferences' }), 'Sieves of warm sand')).toEqual([expect.stringMatching(/called “A template for conferences”/)]);
    // A title guessed wrongly, while the page shows the right one.
    expect(doubtsAboutIdentifier(work({ title: 'scan 0042' }), rec(), 'Sieves of Warm Sand\nAda Example')).toEqual([]);
  });

  it('two sure answers that are different papers are none', () => {
    const other = answer({ record: rec({ doi: '10.1234/glass' }) });
    expect(theSure([answer(), other])).toBeNull();
    expect(theSure([answer(), answer({ source: 'OpenAlex' })])?.source).toBe('Crossref');
    expect(theSure([answer({ sure: false })])).toBeNull();
    expect(theSure([answer({ retracted: true })])).toBeNull();
  });
});

describe('what an answer offers', () => {
  const fields = (w: Work, a = answer()) => proposalsOf(w, a).map((p) => [p.field, p.sure, p.fills]);
  it('fills what is empty; for a checked paper nothing else counts as sure', () => {
    expect(fields(work())).toEqual([['venue', true, true], ['entryType', true, true], ['doi', true, true]]);
    expect(fields(work({ venue: 'Mine' }))).toContainEqual(['venue', false, false]);
    expect(fields(work({ venue: 'Guessed', metadataReview: 'pdf' }))).toContainEqual(['venue', true, false]);
    expect(proposalsOf(work(), answer({ sure: false })).every((p) => !p.sure)).toBe(true);
  });
  it('never offers a poorer value: initials for names, the title without its subtitle, another case', () => {
    expect(fields(work(), answer({ record: rec({ authors: [{ given: 'A.', family: 'Example' }, { given: 'B.', family: 'Sample' }] }) })).map((f) => f[0])).not.toContain('authors');
    expect(fields(work({ authors: [{ given: 'A.', family: 'Example' }, ben] })).map((f) => f[0])).toContain('authors');
    expect(fields(work({ title: 'Sieves of warm sand: an inquiry' })).map((f) => f[0])).not.toContain('title');
    expect(fields(work(), answer({ record: rec({ title: 'SIEVES OF WARM SAND' }) })).map((f) => f[0])).not.toContain('title');
  });
  it('arXiv does not say where or when a paper appeared', () => {
    const ax = answer({ source: 'arXiv', record: rec({ entryType: 'misc', venue: 'arXiv', year: 2019, status: 'preprint', doi: undefined, arxiv: '1901.00001' }) });
    expect(fields(work({ venue: 'Journal of Sieves', entryType: 'article' }), ax)).toEqual([['arxiv', true, true]]);
    expect(fields(work({ year: null }), ax)).toContainEqual(['year', true, true]);
  });
  it('of a paper that appeared elsewhere than this one says, only title, authors and year are filled in at once', () => {
    // A conference paper found by its title as the supplement of its journal version (measured in round 3, D-112).
    const page = work({ title: 'Sieves', authors: [], year: null, venue: 'Proceedings of the 20th International Conference on Artificial Intelligence and Statistics (AISTATS)', entryType: 'inproceedings', metadataReview: 'pdf' });
    const journal = rec({ venue: 'Electronic Journal of Statistics', doi: '10.1214/17-ejs1377si', volume: '11' });
    const version = otherVersion(page, journal);
    expect(version).toMatch(/^It appeared in Electronic Journal of Statistics, and this paper names Proceedings .*another version/);
    const offered = proposalsOf(page, answer({ record: journal, version: version! }));
    expect(offered.filter((p) => p.sure).map((p) => p.field)).toEqual(['title', 'authors', 'year']);
    expect(offered.filter((p) => !p.sure).map((p) => p.field)).toEqual(expect.arrayContaining(['venue', 'entryType', 'volume', 'doi']));
    // Where the paper names no venue, or the same one written otherwise, nothing speaks against the answer.
    expect(otherVersion(work({ venue: '' }), journal)).toBeNull();
    expect(otherVersion(work({ venue: 'Electron. J. Stat.' }), journal)).toBeNull();
  });
  it('knows a venue by its abbreviation, its words or its short name', () => {
    expect(sameVenue('J. Mach. Learn. Res.', 'Journal of Machine Learning Research')).toBe(true);
    expect(sameVenue('46th International Colloquium on Automata, Languages, and Programming (ICALP 2019)', 'ICALP 2019')).toBe(true);
    expect(sameVenue('PLOS ONE', 'PLoS ONE')).toBe(true);
    expect(sameVenue('Nature Communications', 'Scientific Reports')).toBe(false);
    expect(sameVenue('Proceedings of the 20th International Conference on Artificial Intelligence and Statistics', 'Electronic Journal of Statistics')).toBe(false);
  });
  it('a title of one word or a few letters is not searched for', () => {
    expect([searchable('Introduction'), searchable('On Go'), searchable('Sieves of warm sand')]).toEqual([false, false, true]);
  });
});
