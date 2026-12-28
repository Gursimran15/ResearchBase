import type { Work } from '../types';
import {
  exportCslJson, exportCsv, exportJson, exportMarkdown, exportRis, parseCslJson, parseCsv, parseJson, parseRis, SUPPORTED_FIELDS, toBibRecord,
  type BibRecord, type InterchangeFormat, type ParseResult,
} from './interchange';

// Synthetic records covering every entry type and status, Unicode, a corporate author, a missing year and optional fields.
const RECORDS: BibRecord[] = [
  {
    entryType: 'article', title: 'Graph methods for “spectral” clustering: a survey', authors: [{ family: 'Ruiz', given: 'Ana María' }, { family: 'de la Cruz', given: 'José' }],
    year: 2023, venue: 'Journal of Synthetic Results', volume: '12', pages: '101-118', doi: '10.1234/syn.2023.001', url: 'https://example.org/paper/1',
    abstract: 'We study, with care, things.', citationKey: 'ruiz2023graph', status: 'published', tags: ['graphs', 'méthodes'],
  },
  {
    entryType: 'inproceedings', title: 'Ångström-scale models', authors: [{ family: 'Synthetic Working Group', given: '', corporate: true }],
    year: 2024, venue: 'Proceedings of the Synthetic Conference', abstract: '', citationKey: 'swg2024angstrom', status: 'accepted', tags: [],
  },
  { entryType: 'misc', title: 'A preprint with no year', authors: [{ family: 'Li', given: 'Wei' }], year: null, venue: '', arxiv: '2401.01234', abstract: 'x', citationKey: 'li2024preprint', status: 'preprint', tags: ['to-read'] },
  { entryType: 'techreport', title: 'Report under review', authors: [], year: 2022, venue: 'Synthetic Institute', abstract: '', citationKey: 'report2022', status: 'under-review', tags: [] },
  { entryType: 'phdthesis', title: 'Our unpublished thesis', authors: [{ family: 'Okafor', given: 'Chidi' }], year: 2025, venue: 'Synthetic University', abstract: '', citationKey: 'okafor2025thesis', status: 'unpublished', tags: [] },
  { entryType: 'article', title: 'Status unknown', authors: [{ family: 'Kim', given: 'Min' }], year: 2021, venue: 'Venue', abstract: '', citationKey: 'kim2021status', status: 'unknown', tags: [] },
  {
    entryType: 'book', title: 'An Edited Book', authors: [], editors: [{ family: 'Berg', given: 'Jan' }, { family: 'Li', given: 'Wei' }], year: 2019, venue: '', publisher: 'Example Press', series: 'Synthetic Series', volume: '3',
    abstract: '', citationKey: 'berg2019book', status: 'published', tags: [],
  },
  {
    entryType: 'incollection', title: 'A Chapter', authors: [{ family: 'Kim', given: 'Min' }], editors: [{ family: 'Berg', given: 'Jan' }], year: 2019, venue: 'An Edited Book', publisher: 'Example Press', pages: '5-9',
    abstract: '', citationKey: 'kim2019chapter', status: 'published', tags: [],
  },
  { entryType: 'mastersthesis', title: 'A Master’s Thesis', authors: [{ family: 'Roe', given: 'R.' }], year: 2018, venue: 'Synthetic University', abstract: '', citationKey: 'roe2018thesis', status: 'published', tags: [] },
  { entryType: 'dataset', title: 'Measurements', authors: [{ family: 'Poe', given: 'P.' }], year: 2017, venue: '', publisher: 'Example Archive', doi: '10.1234/set', abstract: '', citationKey: 'poe2017set', status: 'published', tags: [] },
  { entryType: 'techreport', title: 'A Numbered Report', authors: [{ family: 'Poe', given: 'P.' }], year: 2016, venue: 'Example Lab', number: 'TR-12', abstract: '', citationKey: 'poe2016report', status: 'published', tags: [] },
  { entryType: 'article', title: 'In an Issue', authors: [{ family: 'Poe', given: 'P.' }], year: 2015, venue: 'Journal of Synthetic Results', volume: '4', number: '2', pages: '1-9', abstract: '', citationKey: 'poe2015issue', status: 'published', tags: [] },
];

const ROUND_TRIP: [InterchangeFormat, (r: readonly BibRecord[]) => string, (t: string) => ParseResult][] = [
  ['ris', exportRis, parseRis],
  ['csl-json', exportCslJson, parseCslJson],
  ['csv', exportCsv, parseCsv],
  ['json', exportJson, parseJson],
];

describe('interchange formats: export and import again (TC-EXP-03)', () => {
  for (const [name, out, back] of ROUND_TRIP) {
    it(`${name}: every supported field survives, for every type and status`, () => {
      const parsed = back(out(RECORDS));
      expect(parsed.warnings).toEqual([]);
      const pick = (r: BibRecord) => Object.fromEntries(SUPPORTED_FIELDS[name].map((k) => [k, r[k]]).filter(([, v]) => v !== undefined));
      expect(parsed.records.map(pick)).toEqual(RECORDS.map(pick));
    });
  }

  it('the status of unpublished work is kept in every format (REQ-EXP-06)', () => {
    for (const [, out, back] of ROUND_TRIP) {
      expect(back(out(RECORDS)).records.map((r) => r.status)).toEqual(RECORDS.map((r) => r.status));
    }
    expect(exportMarkdown(RECORDS)).toContain('(unpublished)');
    expect(exportMarkdown(RECORDS)).toContain('(under review)');
  });
});

describe('nothing is guessed on import', () => {
  it('a RIS record without year or status gets none', () => {
    const r = parseRis('TY  - JOUR\r\nTI  - No year\r\nAU  - Ruiz, Ana\r\nER  - \r\n').records[0]!;
    expect(r).toMatchObject({ year: null, status: 'unknown', entryType: 'article', citationKey: '' });
  });

  it('CSV: a missing status is unknown; unknown types and statuses are reported', () => {
    const p = parseCsv('title,type,status,colour\r\nA,poster,maybe,red\r\nB,,,\r\n');
    expect(p.records.map((r) => [r.entryType, r.status])).toEqual([['misc', 'unknown'], ['misc', 'unknown']]);
    expect(p.warnings.join(' ')).toMatch(/colour.*poster.*maybe/s);
  });

  it('CSL-JSON: a dated item without status is published by convention; an undated one stays unknown', () => {
    const p = parseCslJson(JSON.stringify([{ id: 'a', type: 'article-journal', title: 'Dated', issued: { 'date-parts': [[2020]] } }, { id: 'b', type: 'book', title: 'Undated' }, { id: 'c', type: 'article', title: 'Soon', status: 'in press' }]));
    expect(p.records.map((r) => [r.entryType, r.year, r.status])).toEqual([['article', 2020, 'published'], ['book', null, 'unknown'], ['article', null, 'accepted']]);
  });

  it('refuses what is not the format, and a newer ResearchBase file', () => {
    expect(parseJson('{').warnings).toEqual(['The file is not valid JSON.']);
    expect(parseJson('{"format":"other","works":[]}').records).toEqual([]);
    expect(parseJson('{"format":"researchbase-works","version":2,"works":[]}').warnings[0]).toMatch(/Version 2/);
    expect(parseCslJson('{"a":1}').warnings).toEqual(['The file is not a CSL-JSON list.']);
    expect(parseCsv('a,b\r\n1,2\r\n').warnings).toEqual(['The first row has no "title" column.']);
  });

  it('the JSON importer keeps only known fields and valid values', () => {
    const p = parseJson(JSON.stringify({ format: 'researchbase-works', version: 1, works: [{ title: 'T', year: 99999, status: 'famous', tags: ['ok', 3, ''], owner: 'x', authors: [{ family: 'A', given: 'B', corporate: 'yes' }, 'bad'] }] }));
    expect(p.records[0]).toMatchObject({ title: 'T', year: null, status: 'unknown', tags: ['ok'], authors: [{ family: 'A', given: 'B' }] });
    expect(p.records[0]!.authors[0]).not.toHaveProperty('corporate');
    expect(p.warnings).toEqual(['Entry 1: fields not imported: owner.']);
  });
});

describe('hostile content', () => {
  const hostile: BibRecord = {
    entryType: 'article', title: '=HYPERLINK("http://example.invalid","x")\nER  - \nTY  - JOUR\nTI  - Injected', authors: [{ family: '@Evil', given: '-1+1' }],
    year: 2020, venue: '+SUM(A1)', abstract: 'line one\r\nline two', citationKey: 'evil2020', status: 'published', tags: ['=cmd'],
  };

  it('CSV: cells that a spreadsheet would run start with an apostrophe, and the import removes it again', () => {
    const csv = exportCsv([hostile]);
    const body = csv.split('\r\n')[1]!;
    expect(body).toContain(`"'=HYPERLINK(""http://example.invalid"",""x"")`);
    expect(body).toContain("'+SUM(A1)");
    expect(body).toContain("'=cmd");
    expect(parseCsv(csv).records[0]).toMatchObject({ title: hostile.title, venue: '+SUM(A1)', tags: ['=cmd'], authors: [{ family: '@Evil', given: '-1+1' }] });
  });

  it('RIS: line breaks cannot inject a record', () => {
    const p = parseRis(exportRis([hostile]));
    expect(p.records).toHaveLength(1);
    expect(p.records[0]!.title).toBe('=HYPERLINK("http://example.invalid","x") ER  -  TY  - JOUR TI  - Injected');
    expect(p.records[0]!.abstract).toBe('line one line two');
  });

  it('Markdown: markup characters in fields are shown, not interpreted', () => {
    const out = exportMarkdown([{ ...hostile, title: '*bold* [link](javascript:alert(1)) <img src=x>', url: 'https://example.org/a b>c' }]);
    expect(out).toContain('\\*bold\\* \\[link\\](javascript:alert(1)) \\<img src=x\\>');
    expect(out).toContain('<https://example.org/a%20b%3Ec>');
  });

  it('RIS tolerates a missing end, continuation lines and other tags', () => {
    const p = parseRis('\uFEFFTY  - CONF\nTI  - Long title\n  continued here\nY1  - 2019/05/01\nA1  - Doe, Jane\nJO  - Conf\nDO  - https://doi.org/10.5555/x\nUR  - https://arxiv.org/abs/1905.00001\n');
    expect(p.records[0]).toMatchObject({ entryType: 'inproceedings', title: 'Long title continued here', year: 2019, venue: 'Conf', doi: '10.5555/x', arxiv: '1905.00001', authors: [{ family: 'Doe', given: 'Jane' }] });
    expect(p.warnings).toEqual(['The last record had no end (ER); it was kept.']);
  });
});

describe('toBibRecord', () => {
  it('exports tag names, not identifiers, and leaves out internal fields', () => {
    const w = {
      id: 'w1', workspaceId: 'ws', entryType: 'article', title: 'T', authors: [{ given: 'A', family: 'B' }], year: 2020, venue: 'V', doi: '10.1/x', abstract: '', citationKey: 'b2020t',
      keyAliases: ['old'], keySource: 'user', status: 'published', tags: ['t1', 'gone'], addedAt: '2026-01-01T00:00:00Z', addedBy: 'm', importedFrom: 'pdf', hasBody: false, citationCount: null, topics: [],
    } as Work;
    const r = toBibRecord(w, (id) => (id === 't1' ? 'graphs' : undefined));
    expect(r).toEqual({ entryType: 'article', title: 'T', authors: [{ given: 'A', family: 'B' }], year: 2020, venue: 'V', doi: '10.1/x', abstract: '', citationKey: 'b2020t', status: 'published', tags: ['graphs'] });
  });
});
