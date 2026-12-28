import { exportCslJson, exportRis, type BibRecord } from '@researchbase/domain/biblio/interchange';
import { PAGE_TEXT_SCHEMA, TEXT_RULE } from '@researchbase/domain/pdftext';
import type { EntryType, PublicationStatus } from '@researchbase/domain/types';
import type { Extractor } from '../pdf/extractor';
import { detected, syntheticPdf, tempDir } from '../testing';
import { LocalCore, RefusedError } from './localCore';
import { decodeBibliography } from './references';

let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 18, 9, 0, tick++)).toISOString();
beforeEach(async () => { t = tempDir(); tick = 0; core = await LocalCore.open({ dataDir: t.dir, now: clock }); });
afterEach(() => { core.close(); t.cleanup(); });

const enc = (s: string) => new TextEncoder().encode(s);
const NONE = { projectId: null, collectionId: null };

const MIXED = String.raw`
@string{jsl = {Journal of Synthetic Learning}}
@article{ruiz2023,
  author = {Ruiz, Ana and van der Berg, Jan}, title = {Spectral Methods for {DNA}}, journal = jsl,
  year = 2023, doi = {10.1234/abc}, keywords = {graphs, spectral},
}
@misc{broken2024,
  title = {An entry whose brace never closes,
  year = 2024
@inproceedings{lee2022, title = {Caching at the Edge}, author = {Lee, K.}, booktitle = {Proc. of Synthetic Conf.}, year = 2022, keywords = {Graphs}}
@article{nocomma title = {x}}
`;

describe('Importing bibliography files (REQ-LIB-02, REQ-LIB-03, TC-LIB-03)', () => {
  it('imports the valid entries of malformed and mixed BibTeX, and names each entry it cannot read', async () => {
    const plan = core.planReferences('mixed.bib', enc(MIXED));
    expect(plan).toMatchObject({ format: 'bibtex', counts: { new: 2, candidate: 0, repeated: 0 } });
    expect(plan.errors.map((e) => e.entry)).toEqual(['“broken2024” (line 7)', '“nocomma” (line 11)']);
    // Nothing is written while planning.
    expect(core.getSnapshot().works).toHaveLength(0);
    expect(await core.applyReferences(plan.planId, [], NONE)).toEqual({ imported: 2, merged: 0, skipped: 0 });
    const works = core.getSnapshot().works.map((w) => w.work);
    expect(works.map((w) => w.citationKey).sort()).toEqual(['lee2022', 'ruiz2023']);
    const a = works.find((w) => w.citationKey === 'ruiz2023')!;
    expect(a).toMatchObject({ title: 'Spectral Methods for DNA', venue: 'Journal of Synthetic Learning', year: 2023, doi: '10.1234/abc', importedFrom: 'bibtex', keySource: 'user', hasBody: false });
    expect(a.metadataReview).toBeUndefined();
    // Tags by name, case-insensitively once: "graphs" and "Graphs" are one tag.
    expect(core.getSnapshot().tags.map((x) => x.name).sort()).toEqual(['graphs', 'spectral']);
    // Imported papers are searchable.
    expect(core.search('spectral').map((h) => h.workId)).toEqual([a.id]);
    expect(core.getSnapshot().notices.at(-1)!.text).toMatch(/2 references imported from mixed\.bib/);
  });

  it('counts every entry it cannot read, past the 500 it names (review M7-11)', async () => {
    const broken = Array.from({ length: 520 }, (_, i) => `@article{bad${i} title = {x}}`).join('\n');
    const plan = core.planReferences('many.bib', enc(`${broken}\n@article{good, title = {Kept}, year = 2020}\n`));
    // The first 500 are named, then one line says how many more; the count is of all of them.
    expect(plan.errors).toHaveLength(501);
    expect(plan.errors.at(-1)).toEqual({ entry: '20 more', message: 'not shown' });
    expect(plan.errorCount).toBe(520);
    expect(plan.counts.new).toBe(1);
  });

  it('imports RIS, and reports a file in no known format', async () => {
    const ris = exportRis([{ entryType: 'article', title: 'From RIS', authors: [{ given: 'A', family: 'Bee' }], year: 2021, venue: 'J', abstract: '', citationKey: 'bee2021', status: 'unknown', tags: [] }]);
    const plan = core.planReferences('export.ris', enc(ris));
    expect(plan.format).toBe('ris');
    await core.applyReferences(plan.planId, [], NONE);
    expect(core.getSnapshot().works[0]!.work).toMatchObject({ title: 'From RIS', importedFrom: 'ris' });
    expect(() => core.planReferences('notes.txt', enc('just some notes'))).toThrow(RefusedError);
  });

  it('offers papers that may already be in the library as candidates, skips them by default, and merges on request (REQ-LIB-04)', async () => {
    const first = core.planReferences('a.bib', enc('@article{orig, title={Spectral Methods}, author={Ruiz, Ana}, year=2023, doi={10.1234/ABC}}'));
    await core.applyReferences(first.planId, [], NONE);
    const origId = core.getSnapshot().works[0]!.work.id;
    const bib = '@article{again, title={Spectral Methods}, author={Ruiz, Ana}, year=2023, doi={https://doi.org/10.1234/abc}, journal={Journal of Synthetic Learning}, pages={1--9}}\n@article{other, title={Unrelated}, year=2020}';
    const plan = core.planReferences('b.bib', enc(bib));
    expect(plan.items.map((i) => i.kind)).toEqual(['candidate', 'new']);
    expect(plan.items[0]!.matches).toEqual([{ workId: origId, reason: 'doi' }]);
    // Default: the candidate is skipped.
    expect(await core.applyReferences(plan.planId, [], NONE)).toEqual({ imported: 1, merged: 0, skipped: 1 });
    expect(core.getSnapshot().works).toHaveLength(2);
    // Merged on request: empty fields filled, the file's key kept as an alias, nothing replaced.
    const again = core.planReferences('b.bib', enc(bib));
    expect(again.items.map((i) => i.kind)).toEqual(['candidate', 'candidate']);
    expect(await core.applyReferences(again.planId, [{ index: 0, action: 'merge', mergeInto: origId }], NONE)).toEqual({ imported: 0, merged: 1, skipped: 1 });
    const orig = core.getSnapshot().works.find((w) => w.work.id === origId)!.work;
    expect(orig).toMatchObject({ citationKey: 'orig', keyAliases: ['again'], venue: 'Journal of Synthetic Learning', pages: '1–9', doi: '10.1234/ABC' });
    expect(core.getSnapshot().works).toHaveLength(2);
  });

  it('imports a candidate as a new paper when asked, keeps a key another paper uses, and places papers in the chosen project', async () => {
    await core.applyReferences(core.planReferences('a.bib', enc('@article{shared, title={One}, year=2020}')).planId, [], NONE);
    const projectId = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'Reading', description: '', visibility: 'private' });
    const plan = core.planReferences('b.bib', enc('@article{shared, title={One}, year=2020}\n@article{shared2, title={Two}, year=2021}'));
    expect(plan.items[0]).toMatchObject({ kind: 'candidate', matches: [{ reason: 'title-author-year' }], keyCollision: [{ title: 'One' }] });
    expect(plan.items[1]).toMatchObject({ kind: 'new', keyCollision: [] });
    await core.applyReferences(plan.planId, [{ index: 0, action: 'import' }], { projectId, collectionId: null });
    const s = core.getSnapshot();
    expect(s.works.filter((w) => w.work.citationKey === 'shared')).toHaveLength(2);
    expect(s.memberships.filter((m) => m.projectId === projectId)).toHaveLength(2);
  });

  it('refuses decisions it cannot apply, and a plan used twice', async () => {
    const plan = core.planReferences('a.bib', enc('@article{x, title={X}, year=2020}'));
    await expect(core.applyReferences(plan.planId, [{ index: 5, action: 'import' }], NONE)).rejects.toBeInstanceOf(RefusedError);
    await expect(core.applyReferences(plan.planId, [{ index: 0, action: 'merge', mergeInto: '0190f0a0-0000-7000-8000-000000000000' }], NONE)).rejects.toBeInstanceOf(RefusedError);
    await expect(core.applyReferences(plan.planId, [], { projectId: '0190f0a0-0000-7000-8000-000000000000', collectionId: null })).rejects.toBeInstanceOf(RefusedError);
    expect(core.getSnapshot().works).toHaveLength(0);
    await core.applyReferences(plan.planId, [], NONE);
    await expect(core.applyReferences(plan.planId, [], NONE)).rejects.toThrow(/no longer open/);
    expect(core.getSnapshot().works).toHaveLength(1);
  });

  it('refuses a merge into a paper that went to Trash after planning', async () => {
    await core.applyReferences(core.planReferences('a.bib', enc('@article{a, title={Same}, doi={10.9999/x}}')).planId, [], NONE);
    const id = core.getSnapshot().works[0]!.work.id;
    const plan = core.planReferences('b.bib', enc('@article{b, title={Same}, doi={10.9999/x}}'));
    await core.trashWorks([id]);
    await expect(core.applyReferences(plan.planId, [{ index: 0, action: 'merge', mergeInto: id }], NONE)).rejects.toThrow(/no longer in the library/);
  });
});

describe('The same 500 papers imported twice, from bibliography files in three formats (TC-LIB-04)', () => {
  /** 500 synthetic papers: a third with a DOI, a third with an arXiv identifier, a third with neither. */
  const records = (): BibRecord[] =>
    Array.from({ length: 500 }, (_, i) => ({
      entryType: 'article' as EntryType, title: `Synthetic study ${i} of graph partitioning`, authors: [{ given: 'Ana', family: `Ruiz${i % 37}` }],
      year: 2000 + (i % 25), venue: 'Journal of Synthetic Learning', abstract: '', citationKey: `paper${i}`, status: 'published' as PublicationStatus, tags: [],
      ...(i % 3 === 0 ? { doi: `10.5555/tc.${i}` } : i % 3 === 1 ? { arxiv: `2401.${10000 + i}` } : {}),
    }));
  const bibtex = (rs: BibRecord[]) =>
    rs.map((r) => `@article{${r.citationKey}, title = {${r.title}}, author = {${r.authors[0]!.family}, ${r.authors[0]!.given}}, year = ${r.year}, journal = {${r.venue}}${r.doi ? `, doi = {${r.doi}}` : ''}${r.arxiv ? `, eprint = {${r.arxiv}}, archiveprefix = {arXiv}` : ''}}`).join('\n');

  it('finds every paper again from RIS and CSL-JSON written differently, imports none by default, and merging keeps notes', async () => {
    const first = core.planReferences('library.bib', enc(bibtex(records())));
    expect(first.items.filter((i) => i.kind === 'new')).toHaveLength(500);
    expect(await core.applyReferences(first.planId, [], NONE)).toEqual({ imported: 500, merged: 0, skipped: 0 });
    const works = core.getSnapshot().works;
    expect(works).toHaveLength(500);
    const byKey = new Map(works.map((w) => [w.work.citationKey, w.work.id]));
    // Notes and reading status on some of them.
    const noted = [0, 1, 2, 250, 499].map((i) => byKey.get(`paper${i}`)!);
    for (const workId of noted) await core.saveNugget({ workId, kind: 'claim', text: 'my note', quote: '', pieceId: 'page-1', checked: false });
    await core.setReadingStatus(noted, 'reading');

    // The same papers from other tools: other keys, DOIs as links in capitals, titles in other case and punctuation.
    const other = records().map((r, i) => ({
      ...r,
      citationKey: `other${i}`,
      title: i % 3 === 2 ? `${r.title.toUpperCase()}.` : r.title,
      ...(r.doi ? { doi: `https://doi.org/${r.doi.toUpperCase()}` } : {}),
    }));
    for (const [name, text] of [['export.ris', exportRis(other)], ['export.json', exportCslJson(other)]] as const) {
      const plan = core.planReferences(name, enc(text));
      const kinds = plan.items.map((i) => i.kind);
      expect(kinds.filter((k) => k === 'new'), name).toHaveLength(0);
      expect(kinds.filter((k) => k === 'candidate'), name).toHaveLength(500);
      // Each is matched to its own paper, never to another.
      for (const it of plan.items) if (it.kind === 'candidate') expect(it.matches.map((m) => m.workId), `${name} ${it.title}`).toEqual([byKey.get(`paper${Number(/\d+/.exec(it.title)![0])}`)]);
      // By default nothing is imported.
      expect(await core.applyReferences(plan.planId, [], NONE), name).toEqual({ imported: 0, merged: 0, skipped: 500 });
      expect(core.getSnapshot().works).toHaveLength(500);
    }

    // Merging all of them: still 500 papers, each keeping its notes, status and key; the other key becomes an alias.
    const plan = core.planReferences('export.ris', enc(exportRis(other)));
    const decisions = plan.items.map((it) => ({ index: it.index, action: 'merge' as const, mergeInto: (it as { matches: { workId: string }[] }).matches[0]!.workId }));
    expect(await core.applyReferences(plan.planId, decisions, NONE)).toEqual({ imported: 0, merged: 500, skipped: 0 });
    const after = core.getSnapshot();
    expect(after.works).toHaveLength(500);
    core.focusWorks(noted);
    expect(core.getSnapshot().nuggets.filter((n) => noted.includes(n.workId))).toHaveLength(noted.length);
    // The reading status the person set is kept, and the others stay unread (review M13-10).
    for (const workId of noted) expect(after.works.find((w) => w.work.id === workId)!.reader?.status).toBe('reading');
    expect(after.works.filter((w) => (w.reader?.status ?? 'unread') === 'reading').map((w) => w.work.id).sort()).toEqual([...noted].sort());
    const w0 = after.works.find((w) => w.work.id === byKey.get('paper0'))!.work;
    expect(w0).toMatchObject({ citationKey: 'paper0', keyAliases: ['other0'], doi: '10.5555/tc.0' });
  }, 60_000);
});

describe('Importing bibliography files: hostile entries, keys, unchecked details and plans (review M5)', () => {
  it('stores only valid types and states, whatever a file names them, and still imports the valid entries (M5-01)', async () => {
    const files: [string, string][] = [
      ['a.bib', '@constructor{c1, title={One}}\n@__proto__{c2, title={Two}}\n@article{p1, title={Three}, pubstate={__proto__}}\n@article{p2, title={Four}, pubstate={constructor}}\n@article{ok, title={Five}, year=2020}'],
      ['b.ris', 'TY  - constructor\r\nTI  - Six\r\nER  - \r\nTY  - __proto__\r\nTI  - Seven\r\nER  - \r\n'],
      ['c.json', JSON.stringify([{ id: 'x', type: 'toString', title: 'Eight', status: { a: 1 } }, { id: 'y', type: 'constructor', title: 'Nine' }])],
    ];
    for (const [name, text] of files) {
      const plan = core.planReferences(name, enc(text));
      expect(plan.errors, name).toEqual([]);
      await core.applyReferences(plan.planId, [], NONE);
    }
    const ENTRY: EntryType[] = ['article', 'inproceedings', 'misc', 'techreport', 'phdthesis'];
    const STATUS: PublicationStatus[] = ['published', 'accepted', 'preprint', 'under-review', 'unpublished', 'unknown'];
    const works = core.getSnapshot().works.map((w) => w.work);
    expect(works).toHaveLength(9);
    for (const w of works) {
      expect(ENTRY, w.title).toContain(w.entryType);
      expect(STATUS, w.title).toContain(w.status);
      expect(typeof w.title).toBe('string');
    }
  });

  it('offers a re-imported entry with a changed year as a candidate by its key, and skips it by default (M5-05)', async () => {
    await core.applyReferences(core.planReferences('a.bib', enc('@article{ruiz2023, title={Spectral Methods}, author={Ruiz, Ana}, year=2023}')).planId, [], NONE);
    const id = core.getSnapshot().works[0]!.work.id;
    const plan = core.planReferences('a.bib', enc('@article{ruiz2023, title={Spectral Methods}, author={Ruiz, Ana}, year=2024}'));
    expect(plan.items[0]).toMatchObject({ kind: 'candidate', matches: [{ workId: id, reason: 'citation-key' }] });
    expect(await core.applyReferences(plan.planId, [], NONE)).toEqual({ imported: 0, merged: 0, skipped: 1 });
    expect(core.getSnapshot().works).toHaveLength(1);
  });

  it('imports a repeated record on request, merges two records into one paper, and places papers in a folder', async () => {
    const projectId = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'Reading', description: '', visibility: 'private' });
    const folder = await core.createCollection(projectId, null, 'Week 1');
    await core.applyReferences(core.planReferences('a.bib', enc('@article{base, title={Base}, author={Ruiz, Ana}, year=2020, doi={10.9999/base}}')).planId, [], NONE);
    const baseId = core.getSnapshot().works[0]!.work.id;
    const plan = core.planReferences('b.bib', enc('@article{r1, title={Rep}, doi={10.9999/rep}}\n@article{r2, title={Rep}, doi={10.9999/rep}}\n@article{m1, title={Base}, doi={10.9999/base}, journal={J One}}\n@article{m2, title={Base}, author={Ruiz, A.}, year=2020, pages={3--4}}'));
    expect(plan.items.map((i) => i.kind)).toEqual(['new', 'repeated', 'candidate', 'candidate']);
    const r = await core.applyReferences(plan.planId, [{ index: 1, action: 'import' }, { index: 2, action: 'merge', mergeInto: baseId }, { index: 3, action: 'merge', mergeInto: baseId }], { projectId, collectionId: folder });
    expect(r).toEqual({ imported: 2, merged: 2, skipped: 0 });
    const s = core.getSnapshot();
    expect(s.works.find((w) => w.work.id === baseId)!.work).toMatchObject({ venue: 'J One', pages: '3–4', keyAliases: ['m1', 'm2'] });
    expect(s.works.filter((w) => w.work.citationKey === 'r1' || w.work.citationKey === 'r2')).toHaveLength(2);
    // Each paper once in the folder, the base paper too although two records merged into it.
    expect(s.memberships.filter((m) => m.collectionId === folder).map((m) => m.workId).sort()).toEqual([...new Set(s.works.map((w) => w.work.id))].sort());
  });

  it('keeps at most four plans open', async () => {
    const ids = [0, 1, 2, 3, 4].map((k) => core.planReferences(`${k}.bib`, enc(`@article{k${k}, title={T${k}}}`)).planId);
    await expect(core.applyReferences(ids[0]!, [], NONE)).rejects.toThrow(/no longer open/);
    for (const id of ids.slice(1)) await core.applyReferences(id, [], NONE);
    expect(core.getSnapshot().works).toHaveLength(4);
  });
});

describe('Merging into a paper whose details are unchecked (review M5-06, D-52)', () => {
  let t2: ReturnType<typeof tempDir>;
  let core2: LocalCore;
  const extractor: Extractor = {
    extract: async () => ({
      ok: true, ms: 1,
      map: { schema: PAGE_TEXT_SCHEMA, rule: TEXT_RULE, extractor: { library: 'pdfjs-dist', version: 'test' }, pageCount: 1, pages: [] },
      metadata: detected({ title: 'SPECTRAL METHODS draft v2', titleSource: 'page', authors: [{ given: 'A.', family: 'Ruiz et al' }], authorsSource: 'page', doi: '10.1234/abc' }),
    }),
    close: () => {},
  };
  beforeEach(async () => { t2 = tempDir(); core2 = await LocalCore.open({ dataDir: t2.dir, now: clock, extractor }); });
  afterEach(() => { core2.close(); t2.cleanup(); });

  it('replaces the details read from the PDF with the file’s, and the paper no longer needs review', async () => {
    const { workId } = await core2.importPdf(syntheticPdf([['Spectral methods', 'Body text.']]), 'scan_0042.pdf');
    await core2.whenTextReady();
    expect(core2.getSnapshot().works[0]!.work).toMatchObject({ metadataReview: 'pdf', doi: '10.1234/abc' });
    const plan = core2.planReferences('mine.bib', enc('@article{ruiz2023, title={Spectral Methods for Graphs}, author={Ruiz, Ana and Berg, Jan}, year=2023, journal={J. Synth.}, doi={10.1234/abc}}'));
    expect(plan.items[0]).toMatchObject({ kind: 'candidate', matches: [{ workId, reason: 'doi' }] });
    await core2.applyReferences(plan.planId, [{ index: 0, action: 'merge', mergeInto: workId }], NONE);
    const w = core2.getSnapshot().works[0]!.work;
    expect(w).toMatchObject({ title: 'Spectral Methods for Graphs', authors: [{ given: 'Ana', family: 'Ruiz' }, { given: 'Jan', family: 'Berg' }], year: 2023, venue: 'J. Synth.', citationKey: 'ruiz2023' });
    expect(w.metadataReview).toBeUndefined();
  });
});

describe('decodeBibliography', () => {
  it('reads UTF-8 without its byte order mark, and other bytes as Windows-1252 with a warning', () => {
    expect(decodeBibliography(new Uint8Array([0xef, 0xbb, 0xbf, 0x4d, 0xc3, 0xbc]))).toEqual({ text: 'Mü', warning: null });
    const r = decodeBibliography(new Uint8Array([0x4d, 0xfc, 0x96]));
    expect(r.text).toBe('Mü–');
    expect(r.warning).toMatch(/Windows-1252/);
  });
});
