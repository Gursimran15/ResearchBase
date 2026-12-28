import { exportCsv, exportCslJson, exportJson, exportRis, type BibRecord } from './interchange';
import { checkRecord, detectFormat, mergeRecordInto, parseBibliography, planFileImport, recordToWork, type MatchableWork } from './fileImport';

const rec = (over: Partial<BibRecord>): BibRecord => ({ entryType: 'article', title: 'A Paper', authors: [{ given: 'Ana', family: 'Ruiz' }], year: 2020, venue: 'J', abstract: '', citationKey: 'ruiz2020', status: 'unknown', tags: [], ...over });

describe('detectFormat', () => {
  it('uses the file name first, then the content', () => {
    expect(detectFormat('anything', 'refs.bib')).toBe('bibtex');
    expect(detectFormat('anything', 'refs.RIS')).toBe('ris');
    expect(detectFormat('title,authors', 'refs.csv')).toBe('csv');
    expect(detectFormat('\uFEFF  TY  - JOUR\nTI  - X\nER  - \n', 'export.txt')).toBe('ris');
    expect(detectFormat('% comment\n@article{a, title={x}}', 'export.txt')).toBe('bibtex');
    expect(detectFormat('[{"type":"article-journal","title":"x"}]', 'items.json')).toBe('csl-json');
    expect(detectFormat('{"format": "researchbase-works", "works": []}', 'library.json')).toBe('json');
    expect(detectFormat('just some text', 'notes.txt')).toBeNull();
  });
});

describe('parseBibliography', () => {
  it('reads every interchange format ResearchBase writes, and names BibTeX errors by key and line', () => {
    const records = [rec({ citationKey: 'a1', doi: '10.1/a' }), rec({ citationKey: 'b2', title: 'Second', year: 2021 })];
    for (const [format, text] of [['ris', exportRis(records)], ['csl-json', exportCslJson(records)], ['csv', exportCsv(records)], ['json', exportJson(records)]] as const) {
      const r = parseBibliography(text, format);
      expect(r.errors, format).toEqual([]);
      expect(r.records.map((x) => [x.citationKey, x.title, x.year]), format).toEqual([['a1', 'A Paper', 2020], ['b2', 'Second', 2021]]);
    }
    const bib = parseBibliography('@article{ok, title={X}}\n@article{bad, title={Y}\n@article{ok2, title={Z}}', 'bibtex');
    expect(bib.records.map((x) => x.citationKey)).toEqual(['ok', 'ok2']);
    expect(bib.errors).toEqual([{ entry: '“bad” (line 2)', message: expect.stringMatching(/not closed/) }]);
  });

  it('turns a file a parser rejects into one error instead of throwing', () => {
    const r = parseBibliography('{ not json', 'csl-json');
    expect(r.records).toEqual([]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]!.entry).toBe('the file');
  });
});

describe('planFileImport', () => {
  const works: MatchableWork[] = [
    { id: 'w-doi', title: 'Something Else', authors: [{ given: 'X', family: 'Y' }], year: 2019, doi: '10.1234/ABC', citationKey: 'y2019' },
    { id: 'w-arxiv', title: 'Other', authors: [], year: null, arxiv: '2301.01234', citationKey: 'other' },
    { id: 'w-tay', title: 'Spectral Méthodes', authors: [{ given: 'Ana', family: 'Ruiz' }], year: 2020, citationKey: 'ruiz2020' },
  ];

  it('proposes new papers, offers matches as candidates, and reports key collisions without changing keys', () => {
    const plan = planFileImport([
      rec({ citationKey: 'n1', title: 'Brand New', doi: '10.9/new' }),
      rec({ citationKey: 'c1', doi: 'https://doi.org/10.1234/abc' }),
      rec({ citationKey: 'c2', arxiv: 'arXiv:2301.01234v2' }),
      rec({ citationKey: 'ruiz2020', title: 'spectral methodes', year: 2020 }),
    ], works);
    expect(plan.items.map((x) => x.kind)).toEqual(['new', 'candidate', 'candidate', 'candidate']);
    expect(plan.items[1]).toMatchObject({ matches: [{ workId: 'w-doi', reason: 'doi' }] });
    expect(plan.items[2]).toMatchObject({ matches: [{ workId: 'w-arxiv', reason: 'arxiv' }] });
    expect(plan.items[3]).toMatchObject({ matches: [{ workId: 'w-tay', reason: 'title-author-year' }], keyCollision: ['w-tay'] });
    expect(plan.items[3]!.record.citationKey).toBe('ruiz2020');
    expect(plan.counts).toEqual({ new: 1, candidate: 3, repeated: 0, keyConflicts: 1 });
  });

  it('imports a paper that appears twice in the file once, and reports a key two records share', () => {
    const plan = planFileImport([
      rec({ citationKey: 'k1', title: 'First', doi: '10.5/x' }),
      rec({ citationKey: 'k2', title: 'First again', doi: '10.5/X' }),
      rec({ citationKey: 'k1', title: 'Different paper', year: 2001 }),
    ], []);
    expect(plan.items.map((x) => x.kind)).toEqual(['new', 'repeated', 'new']);
    expect(plan.items[1]).toMatchObject({ of: 0, reason: 'doi' });
    expect(plan.items[2]).toMatchObject({ keyCollision: ['file:0'] });
    expect(plan.counts).toEqual({ new: 2, candidate: 0, repeated: 1, keyConflicts: 1 });
  });

  it('keeps records sharing only title, author and year apart (a preprint and its published version)', () => {
    const plan = planFileImport([rec({ citationKey: 'p', arxiv: '2301.00001' }), rec({ citationKey: 'q', doi: '10.1/q' })], []);
    expect(plan.items.map((x) => x.kind)).toEqual(['new', 'new']);
  });

  it('never matches on an empty identifier or a missing year', () => {
    const plan = planFileImport([rec({ citationKey: '', doi: '', year: null, title: 'Spectral Méthodes' })], [{ ...works[2]!, year: null }]);
    expect(plan.items[0]!.kind).toBe('new');
  });
});

describe('recordToWork', () => {
  it('takes every field from the record, invents none, keeps the key, and maps tags by name once', () => {
    const ids = new Map<string, string>();
    const w = recordToWork(rec({ citationKey: 'Key:1', tags: ['graphs', 'graphs', 'spectral'], doi: '10.1/x', pages: '1–2', year: null }), {
      id: 'w1', workspaceId: 'ws', addedBy: 'me', addedAt: '2026-12-18T00:00:00.000Z', importedFrom: 'bibtex', tagId: (n) => ids.get(n) ?? (ids.set(n, `t-${n}`), `t-${n}`),
    });
    expect(w).toMatchObject({ id: 'w1', citationKey: 'Key:1', keySource: 'user', year: null, doi: '10.1/x', pages: '1–2', tags: ['t-graphs', 't-spectral'], status: 'unknown', importedFrom: 'bibtex', hasBody: false });
    expect(w.metadataReview).toBeUndefined();
    expect('volume' in w).toBe(false);
    expect(recordToWork(rec({ citationKey: '' }), { id: 'w2', workspaceId: 'ws', addedBy: 'me', addedAt: 'x', importedFrom: 'bibtex', tagId: (n) => n }).keySource).toBe('researchbase');
  });
});

describe('mergeRecordInto (REQ-LIB-04)', () => {
  it('fills only empty fields, keeps everything the paper has, and keeps a different key as an alias', () => {
    const w = recordToWork(rec({ citationKey: 'mine2020', title: 'My Title', venue: '', year: null, doi: '10.1/mine', status: 'unknown', entryType: 'misc' }), { id: 'w', workspaceId: 'ws', addedBy: 'me', addedAt: 'x', importedFrom: 'pdf', tagId: (n) => n });
    const m = mergeRecordInto(w, rec({ citationKey: 'theirs2020', title: 'Their Title', venue: 'Journal', year: 2020, doi: '10.1/theirs', pages: '1–9', status: 'published', entryType: 'article' }), ['t1']);
    expect(m).toMatchObject({ title: 'My Title', venue: 'Journal', year: 2020, doi: '10.1/mine', pages: '1–9', status: 'published', entryType: 'article', citationKey: 'mine2020', keyAliases: ['theirs2020'], tags: ['t1'] });
    expect(w.keyAliases).toEqual([]);
    expect(mergeRecordInto(m, rec({ citationKey: 'theirs2020' }), ['t1']).keyAliases).toEqual(['theirs2020']);
    const noKey = { ...w, citationKey: '', keySource: 'researchbase' as const };
    expect(mergeRecordInto(noKey, rec({ citationKey: 'given' }), [])).toMatchObject({ citationKey: 'given', keySource: 'user', keyAliases: [] });
  });
});

describe('checking records from files (review M5-01, M5-03, M5-07)', () => {
  it('never takes an entry type from Object.prototype in RIS or CSL-JSON, and keeps the valid records beside them', () => {
    const ris = parseBibliography('TY  - constructor\r\nTI  - One\r\nER  - \r\nTY  - __proto__\r\nTI  - Two\r\nER  - \r\nTY  - JOUR\r\nTI  - Three\r\nER  - \r\n', 'ris');
    expect(ris.errors).toEqual([]);
    expect(ris.records.map((r) => [r.title, r.entryType])).toEqual([['One', 'misc'], ['Two', 'misc'], ['Three', 'article']]);
    const csl = parseBibliography(JSON.stringify([{ id: 'a', type: 'constructor', title: 'A' }, { id: 'b', type: 'toString', title: 'B' }, { id: 'c', type: 'article-journal', title: 'C' }]), 'csl-json');
    expect(csl.records.map((r) => [r.citationKey, r.entryType])).toEqual([['a', 'misc'], ['b', 'misc'], ['c', 'article']]);
  });

  it('holds every field to its type, enumeration and the limits Details applies', () => {
    const warnings: string[] = [];
    const r = checkRecord({
      entryType: {}, status: () => 0, title: 'T'.repeat(1500), venue: 5, abstract: null, citationKey: 'k',
      authors: [...Array.from({ length: 600 }, (_, i) => ({ given: 'G', family: `F${i}` })), 'x', null], year: 999, doi: 'not-a-doi', arxiv: 'arXiv:2301.01234v4', tags: ['a', 'a', 7, ' b '],
    }, '“k”', warnings);
    if (typeof r === 'string') throw new Error(r);
    expect(r).toMatchObject({ entryType: 'misc', status: 'unknown', venue: '', abstract: '', year: null, arxiv: '2301.01234', tags: ['a', 'b'] });
    expect(r.title).toHaveLength(1000);
    expect(r.authors).toHaveLength(500);
    expect(r.doi).toBeUndefined();
    expect(warnings).toHaveLength(4);
    expect(warnings.every((w) => w.startsWith('Entry “k”: '))).toBe(true);
    expect(checkRecord(null, 'record 1', [])).toBe('it is not a record');
    expect(checkRecord({ authors: [{ family: 'X'.repeat(300), given: 1, corporate: 'yes' }] }, 'r', []) as { authors: unknown }).toMatchObject({ authors: [{ family: 'X'.repeat(200), given: '' }] });
  });

  it('gives values Details and the tag editor accept unchanged (review M6-05)', async () => {
    const { parseAuthorLines, formatAuthorLines } = await import('./authors');
    const warnings: string[] = [];
    const r = checkRecord({
      title: 'A title\nover two lines', venue: 'J.\r\n  Synth.', citationKey: 'k'.repeat(250),
      authors: [{ family: 'F'.repeat(200), given: 'G'.repeat(150) }, { family: 'Ruiz\nGarcía', given: 'Ana\tMaría' }, { family: 'Synthetic  Group of Authors', given: '' }],
      arxiv: `${'a'.repeat(40)}/1234567`, tags: Array.from({ length: 150 }, (_, i) => `t\n${i}`),
    }, 'r', warnings);
    if (typeof r === 'string') throw new Error(r);
    expect(r).toMatchObject({ title: 'A title over two lines', venue: 'J. Synth.' });
    expect(r.citationKey).toHaveLength(200);
    expect(r.arxiv).toBeUndefined();
    expect(r.tags).toHaveLength(100);
    expect(r.tags[0]).toBe('t 0');
    expect(r.authors[1]).toEqual({ family: 'Ruiz García', given: 'Ana María' });
    // A given name of 150 characters is cut to fit the line, and the note says why, not "longer than 200" (M7-10).
    expect(r.authors[0]!.given).toHaveLength(98);
    expect(warnings.filter((w) => /author's name/.test(w))).toEqual([expect.stringMatching(/at most 200 characters for a family or given name, 300 for both together/)]);
    // A family name of several words without a given name is not split by Details (review M7-10).
    expect(r.authors[2]).toEqual({ family: 'Synthetic Group of Authors', given: '' });
    // Every author round-trips through Details' author lines without an error.
    const back = parseAuthorLines(formatAuthorLines(r.authors));
    expect(back.errors).toEqual([]);
    expect(back.authors).toEqual(r.authors);
  });

  it('names RIS lines outside any record, and says so when a file holds no references', () => {
    const r = parseBibliography('AU  - Lost, Author\r\nTI  - A record without its TY line\r\nER  - \r\n\r\nTY  - JOUR\r\nTI  - Kept\r\nER  - \r\nstray text\r\n', 'ris');
    expect(r.records.map((x) => x.title)).toEqual(['Kept']);
    expect(r.errors).toEqual([
      { entry: 'lines 1–3', message: expect.stringMatching(/outside any record/) },
      { entry: 'line 8', message: expect.stringMatching(/outside any record/) },
    ]);
    for (const [text, format] of [['', 'ris'], ['% only a comment\n', 'bibtex'], ['[]', 'csl-json']] as const) {
      expect(parseBibliography(text, format).errors, format).toEqual([{ entry: 'the file', message: expect.stringMatching(/^no references were found/) }]);
    }
    // A header some services write before the first record is a note, not an error (review M6-06).
    const headed = parseBibliography('Provider: Synthetic Press\r\nContent: text/plain\r\n\r\nTY  - JOUR\r\nTI  - Kept\r\nER  - \r\n', 'ris');
    expect(headed.errors).toEqual([]);
    expect(headed.records.map((x) => x.title)).toEqual(['Kept']);
    expect(headed.warnings).toEqual(['Lines 1–2 come before the first record; they are not part of any reference and were skipped.']);
    // A header with a blank line inside is one header, not a header and an error (review M7-10).
    const gapped = parseBibliography('Provider: Synthetic Press\r\n\r\nContent: text/plain\r\n\r\nTY  - JOUR\r\nTI  - Kept\r\nER  - \r\n', 'ris');
    expect(gapped.errors).toEqual([]);
    expect(gapped.warnings).toEqual(['Lines 1–3 come before the first record; they are not part of any reference and were skipped.']);
    // Tagged lines before the first record stay an error, and untagged ones after a record are not a header.
    const tagged = parseBibliography('Provider: Synthetic Press\r\nAU  - Lost, A\r\n\r\nTY  - JOUR\r\nTI  - Kept\r\nER  - \r\n', 'ris');
    expect(tagged.errors.map((e) => e.entry)).toEqual(['lines 1–2']);
  });

  it('reads one CSL-JSON item on its own, as the comment says', () => {
    expect(parseBibliography(JSON.stringify({ id: 'one', type: 'article-journal', title: 'Alone' }), 'csl-json').records.map((r) => r.title)).toEqual(['Alone']);
  });

  it('skips a works entry that is not an object with a warning, and refuses an unknown version by name (a parser exception: fileImport.throw.test.ts)', () => {
    const r = parseBibliography(JSON.stringify({ format: 'researchbase-works', version: 1, works: [null, { title: 'Kept', authors: [] }] }), 'json');
    expect(r.records.map((x) => x.title)).toEqual(['Kept']);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toContain('Entry 1 is not an object; skipped.');
    const unversioned = parseBibliography(JSON.stringify({ format: 'researchbase-works', works: [{ title: 'A' }] }), 'json');
    expect(unversioned).toMatchObject({ records: [], errors: [{ entry: 'the file', message: 'The works file does not say which version of the format it uses, so it was not read.' }] });
    expect(parseBibliography(JSON.stringify({ format: 'researchbase-works', version: 2, works: [] }), 'json').errors[0]!.message).toBe('Version 2 of the works file is not supported by this version of ResearchBase.');
  });
});

describe('citation keys and unchecked details (review M5-05, M5-06)', () => {
  const works: MatchableWork[] = [
    { id: 'w-key', title: 'Old Title', authors: [{ given: 'A', family: 'Ruiz' }], year: 2019, citationKey: 'ruiz2019' },
    { id: 'w-alias', title: 'Other', authors: [], year: null, citationKey: 'new2021', keyAliases: ['old2020'] },
  ];
  it('offers a paper with the same key or alias as a candidate, skipped by default', () => {
    const plan = planFileImport([rec({ citationKey: 'ruiz2019', title: 'Old Title', year: 2020 }), rec({ citationKey: 'old2020', title: 'Changed' }), rec({ citationKey: 'fresh' })], works);
    expect(plan.items.map((x) => x.kind)).toEqual(['candidate', 'candidate', 'new']);
    expect(plan.items[0]).toMatchObject({ matches: [{ workId: 'w-key', reason: 'citation-key' }] });
    expect(plan.items[1]).toMatchObject({ matches: [{ workId: 'w-alias', reason: 'citation-key' }] });
  });

  it('replaces unchecked details from a PDF with the file’s, and keeps checked ones', () => {
    const pdf = { ...recordToWork(rec({ citationKey: '', title: 'scan_0042', authors: [], year: null, venue: '', entryType: 'misc' }), { id: 'w', workspaceId: 'ws', addedBy: 'me', addedAt: 'x', importedFrom: 'pdf', tagId: (n) => n }), metadataReview: 'pdf' as const };
    const m = mergeRecordInto(pdf, rec({ citationKey: 'ruiz2020', title: 'Spectral Methods', venue: 'J. Synth.', status: 'published' }), []);
    expect(m).toMatchObject({ title: 'Spectral Methods', authors: [{ given: 'Ana', family: 'Ruiz' }], year: 2020, venue: 'J. Synth.', entryType: 'article', status: 'published', citationKey: 'ruiz2020' });
    expect(m.metadataReview).toBeUndefined();
    const checked = mergeRecordInto({ ...pdf, metadataReview: undefined, title: 'Mine' }, rec({ title: 'Theirs' }), []);
    expect(checked.title).toBe('Mine');
    // A file without authors (or without a title) leaves a guessed one in place: the paper still needs review (M6-04).
    const noAuthors = mergeRecordInto({ ...pdf, authors: [{ given: 'Guessed', family: 'Name' }] }, rec({ title: 'Spectral Methods', authors: [] }), []);
    expect(noAuthors).toMatchObject({ title: 'Spectral Methods', authors: [{ given: 'Guessed', family: 'Name' }], metadataReview: 'pdf' });
    // Identifiers the file gives replace guessed ones with the details, so none contradicts the file (review M7-10).
    const guessedIds = mergeRecordInto({ ...pdf, doi: '10.1234/guessed', arxiv: '2001.00001' }, rec({ title: 'Spectral Methods', doi: '10.1234/file', arxiv: '2002.00002' }), []);
    expect(guessedIds).toMatchObject({ doi: '10.1234/file', arxiv: '2002.00002' });
    expect(guessedIds.metadataReview).toBeUndefined();
    const keptIds = mergeRecordInto({ ...pdf, metadataReview: undefined, doi: '10.1234/mine' }, rec({ doi: '10.1234/file' }), []);
    expect(keptIds.doi).toBe('10.1234/mine');
    const noTitle = mergeRecordInto(pdf, rec({ title: '' }), []);
    expect(noTitle).toMatchObject({ title: 'scan_0042', authors: [{ given: 'Ana', family: 'Ruiz' }], metadataReview: 'pdf' });
  });
});
