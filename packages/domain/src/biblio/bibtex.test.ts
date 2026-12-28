import { escapeTex, exportBib, exportTex, isSafeKey, proposeKey, protectTitle } from './bibtex';
import { parseBibtex } from './bibtexParse';
import { optionalDetails } from './fields';
import type { Work } from '../types';

const base = (over: Partial<Work>): Work => ({
  id: 'w', workspaceId: 'ws', entryType: 'article', title: 'A Title', authors: [{ given: 'Ana', family: 'Ruiz' }], year: 2024, venue: 'Journal of Tests', abstract: '',
  citationKey: 'ruiz2024title', keyAliases: [], keySource: 'user', status: 'published', tags: [], addedAt: '', addedBy: '', importedFrom: 'pdf', hasBody: false, citationCount: 0, topics: [], ...over,
});

describe('BibTeX export (REQ-EXP-01/04/06, review P1-7)', () => {
  it('keeps stored keys and does not depend on selection order', () => {
    const a = base({ id: 'a', citationKey: 'alpha2020' });
    const b = base({ id: 'b', citationKey: 'beta2021' });
    const one = exportBib([a, b]);
    const two = exportBib([b, a]);
    expect(one.text).toBe(two.text);
    expect(one.keys).toEqual({ a: 'alpha2020', b: 'beta2021' });
  });

  it('resolves collisions deterministically by stable id and warns, never silently', () => {
    const a = base({ id: 'a', citationKey: 'same2020' });
    const b = base({ id: 'b', citationKey: 'same2020' });
    const r1 = exportBib([a, b]);
    const r2 = exportBib([b, a]);
    expect(r1.keys).toEqual({ a: 'same2020', b: 'same2020a' });
    expect(r2.keys).toEqual(r1.keys);
    expect(r1.warnings.some((w) => w.workId === 'b' && /also used/.test(w.message))).toBe(true);
  });

  it('proposes a key for a work without one and reports it for persistence', () => {
    const w = base({ id: 'n', citationKey: '', authors: [{ given: 'Lea', family: 'Østergaard' }], year: 2023, title: 'The Burst Problem' });
    const r = exportBib([w]);
    expect(r.proposedKeys).toEqual({ n: 'ostergaard2023burst' });
    expect(r.text).toContain('@article{ostergaard2023burst,');
  });

  it('escapes TeX specials and accents for classic BibTeX, keeps Unicode for BibLaTeX', () => {
    expect(escapeTex('A & B 50% $x_1 #3 {y} ~ ^', 'bibtex')).toBe('A \\& B 50\\% \\$x\\_1 \\#3 \\{y\\} \\textasciitilde{} \\textasciicircum{}');
    expect(escapeTex('Müller Núñez', 'bibtex')).toBe('M{\\"u}ller N{\\\'u}{\\~n}ez');
    expect(escapeTex('Müller', 'biblatex')).toBe('Müller');
    // decomposed input is composed first
    expect(escapeTex('Mu\u0308ller', 'bibtex')).toBe('M{\\"u}ller');
  });

  it('protects acronyms and mixed case in titles', () => {
    expect(protectTitle('Measuring BGP Leaks with QUIC and TCP')).toBe('Measuring {BGP} Leaks with {QUIC} and {TCP}');
    expect(protectTitle('Learning with LightGBM')).toContain('{LightGBM}');
  });

  it('keeps corporate authors whole and formats people as Family, Given', () => {
    const w = base({ authors: [{ given: '', family: 'Edge Networks Consortium', corporate: true }, { given: 'Jan', family: 'de Vries' }] });
    expect(exportBib([w]).text).toContain('author = {{Edge Networks Consortium} and de Vries, Jan}');
  });

  it('keeps the real publication status', () => {
    expect(exportBib([base({ status: 'preprint' })]).text).toContain('note = {Preprint}');
    expect(exportBib([base({ status: 'under-review' })], 'biblatex').text).toContain('pubstate = {submitted}');
    expect(exportBib([base({ status: 'accepted' })]).text).toContain('note = {To appear}');
  });

  it('warns about missing required fields', () => {
    const r = exportBib([base({ venue: '' })]);
    expect(r.warnings.some((w) => /Missing journal/.test(w.message))).toBe(true);
  });

  it('writes every kind with its own fields, which come back as they were', () => {
    const of = (o: Partial<Work>) => base({ venue: '', citationKey: 'k', ...o });
    const works = [
      of({ id: '1', citationKey: 'k1', entryType: 'book', authors: [], editors: [{ given: 'Jan', family: 'Berg' }], publisher: 'Example Press', series: 'Synthetic Series', volume: '3' }),
      of({ id: '2', citationKey: 'k2', entryType: 'incollection', venue: 'An Edited Book', editors: [{ given: 'Jan', family: 'Berg' }], publisher: 'Example Press', pages: '5–9' }),
      of({ id: '3', citationKey: 'k3', entryType: 'mastersthesis', venue: 'Example University' }),
      of({ id: '4', citationKey: 'k4', entryType: 'techreport', venue: 'Example Lab', number: 'TR-12' }),
      of({ id: '5', citationKey: 'k5', entryType: 'article', venue: 'Journal of Tests', volume: '4', number: '2' }),
      of({ id: '6', citationKey: 'k6', entryType: 'phdthesis', venue: 'Example University' }),
    ];
    const bib = exportBib(works);
    expect(bib.warnings).toEqual([]);
    expect(bib.text).toMatch(/@book\{k1,[^@]*editor = \{Berg, Jan\}[^@]*publisher = \{Example Press\}/);
    expect(bib.text).not.toMatch(/null|undefined/);
    for (const dialect of ['bibtex', 'biblatex'] as const) {
      const back = parseBibtex(exportBib(works, dialect).text);
      expect(back.warnings).toEqual([]);
      for (const w of works) {
        const r = back.records.find((x) => x.citationKey === w.citationKey)!;
        expect([dialect, r]).toMatchObject([dialect, { entryType: w.entryType, venue: w.venue, authors: w.authors, ...optionalDetails(w) }]);
      }
    }
  });

  it('a dataset is a @dataset for BibLaTeX and a @misc for BibTeX, and an unknown later kind is never lost silently', () => {
    const d = base({ entryType: 'dataset', venue: '', publisher: 'Example Archive' });
    expect(exportBib([d], 'biblatex').text).toContain('@dataset{');
    expect(exportBib([d]).text).toContain('@misc{');
    expect(exportBib([base({ entryType: 'hologram' as Work['entryType'] })]).text).toContain('@misc{');
  });

  it('a book without authors gets its key from its editors', () => {
    expect(proposeKey(base({ authors: [], editors: [{ given: 'Jan', family: 'Berg' }], title: 'Sieves of Sand', year: 2019 }))).toBe('berg2019sieves');
  });

  it('flags unsafe keys', () => {
    expect(isSafeKey('ok:key-2020')).toBe(true);
    expect(isSafeKey('bad key')).toBe(false);
    expect(isSafeKey('bad%key')).toBe(false);
    expect(exportBib([base({ citationKey: 'bad key' })]).warnings[0]!.message).toMatch(/cannot use/);
  });

  it('page ranges use en dashes', () => {
    expect(exportBib([base({ pages: '10-20' })]).text).toContain('pages = {10--20}');
  });
});

describe('TeX export (REQ-EXP-02)', () => {
  const a = base({ id: 'a', citationKey: 'alpha2020' });
  const b = base({ id: 'b', citationKey: 'beta2021' });
  it('combined, separate and document forms cite in the given order with stable keys', () => {
    expect(exportTex([b, a], 'combined').tex).toBe('\\cite{beta2021,alpha2020}');
    expect(exportTex([a, b], 'separate').tex).toBe('\\cite{alpha2020}\n\\cite{beta2021}');
    const doc = exportTex([a, b], 'document').tex;
    expect(doc).toContain('\\documentclass{article}');
    expect(doc).toContain('\\bibliography{references}');
    expect(doc).toContain('\\cite{alpha2020,beta2021}');
  });
  it('proposeKey folds accents and skips stop words', () => {
    expect(proposeKey({ authors: [{ given: 'J', family: 'Núñez' }], year: 2019, title: 'On the Limits of Caching' })).toBe('nunez2019limits');
  });
});

describe('unchecked and unknown details (review M1-01)', () => {
  it('warns about unchecked details, leaves out an unknown year and adds no status note', () => {
    const w = base({ id: 'w9', citationKey: 'anonspectral', entryType: 'misc', year: null, status: 'unknown', metadataReview: 'file-name', authors: [] });
    const out = exportBib([w]);
    expect(out.text).not.toMatch(/year|note/);
    expect(out.warnings.map((x) => x.message)).toEqual(expect.arrayContaining([expect.stringMatching(/have not been checked \(title from the file name\)/), 'Missing year.', 'Missing author.']));
  });
  it('proposes a key without a year when the year is unknown', () => {
    expect(proposeKey({ authors: [{ given: 'Ana', family: 'Ruiz' }], year: null, title: 'Spectral methods' })).toBe('ruizspectral');
  });
});
