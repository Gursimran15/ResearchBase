import { citationCheck, citationProblems } from './citationCheck';

const base = { id: 'w1', title: 'Learning Admission Policies', authors: [{ given: 'Ana', family: 'Ruiz' }], year: 2024, venue: 'Journal of Synthetic Caches', entryType: 'article' as const, metadataReview: undefined };

describe('the citation check before export (Run 4 W1.8)', () => {
  it('passes a complete, checked entry', () => {
    expect(citationProblems(base)).toEqual([]);
  });

  it('lists placeholders, missing authors, year and venue, and unchecked details', () => {
    const p = citationProblems({ ...base, authors: [], year: null, venue: "Conference acronym 'XX", volume: 'YYYY', doi: '10.1145/XXXXXXX.XXXXXXX', entryType: 'inproceedings', metadataReview: 'pdf' });
    expect(p.map((x) => x.field).sort()).toEqual(['authors', 'checked', 'doi', 'venue', 'volume', 'year']);
    expect(p.find((x) => x.field === 'venue')!.message).toMatch(/acmart/);
  });

  it('asks for a venue only of the types that are cited with one', () => {
    expect(citationProblems({ ...base, venue: '', entryType: 'misc' })).toEqual([]);
    expect(citationProblems({ ...base, venue: '', entryType: 'article' })[0]!.message).toBe('There is no journal.');
  });

  it('finds a template’s sample author', () => {
    expect(citationProblems({ ...base, authors: [{ given: 'Anonymous', family: 'Author(s)' }] })[0]!.field).toBe('authors');
  });

  it('groups by entry and leaves out entries without problems', () => {
    expect(citationCheck([base, { ...base, id: 'w2', year: null }])).toEqual([{ workId: 'w2', problems: [{ workId: 'w2', field: 'year', message: 'There is no year.' }] }]);
  });
});
