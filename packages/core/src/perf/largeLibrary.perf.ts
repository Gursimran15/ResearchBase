// TC-PERF-02, core side (review M1-07, scenario 8; review M2-02): a library of 10,000 papers with full text in the
// search index, reading states, 100 folders, 30 tags and 50,000 annotations, seeded directly into the store. Measures how long the commands a user repeats take in the core,
// including the projection rebuild and the delta. Not part of `npm test`; run with `npm run perf` in packages/core.
// Prints JSON. The figures are in docs/evidence, and those of a later correction in its remediation in docs/reviews.
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ftsQuery, LocalCore, NOTES_RANK_SQL } from '../service/localCore';
import { seedLargeLibrary, seedWord } from './seed';
import { syntheticPdf, tempDir } from '../testing';
import { pdfjsPackageDir } from '../pdf/extract';
import { InProcessExtractor } from '../pdf/inProcess';

const N_WORKS = Number(process.env.RB_PERF_WORKS ?? 10_000);

const middlingWord = seedWord(200);
const QUERIES = [['title words', 'topic 42'], ['common word', seedWord(0)], ['middling word', middlingWord], ['rare word', seedWord(15_000)], ['prefix', middlingWord.slice(0, 4)], ['two words', `${seedWord(3)} ${seedWord(300)}`],
  // Search over notes (REQ-LIB-06): a word in every one of the 50,000 annotations' bodies, and a word in one.
  ['word in every note', 'note'], ['word in one note', '41234']] as const;
type Timing = { medianMs: number; maxMs: number };
interface SearchTiming {
  query: string;
  hits: number;
  /** The earlier interface: 200 papers with their snippets in one call (`search`). */
  medianMs: number;
  maxMs: number;
  /** Review M4-01: as the Library asks now. The list (ranked papers) first, then the snippets of the rows in view. */
  asTheInterface: { list: Timing; snippetsInView: Timing; rows: number; total: Timing };
}
async function timeSearch(core: LocalCore, query: string, time: (fn: () => unknown, n?: number) => Promise<Timing>): Promise<SearchTiming> {
  const hits = core.searchIds(query, 200);
  const inView = hits.slice(0, ROWS_IN_VIEW);
  return {
    query, hits: hits.length, ...(await time(() => { core.search(query, 200); })),
    asTheInterface: {
      list: await time(() => { core.searchIds(query, 200); }),
      snippetsInView: await time(() => { core.searchSnippets(query, inView); }),
      rows: inView.length,
      total: await time(() => { core.searchSnippets(query, core.searchIds(query, 200).slice(0, ROWS_IN_VIEW)); }),
    },
  };
}
const N_ANNOTATIONS = Number(process.env.RB_PERF_ANNOTATIONS ?? 50_000);

/**
 * Review M4-01: the rows the Library asks snippets for after a search, at the top of a table 800 px high: 25 rows of
 * 33 px in view and 20 more below (Library.tsx, OVERSCAN), whether or not the table is windowed.
 */
const ROWS_IN_VIEW = Math.ceil(800 / 33) + 20;

/** A word of the paper's stored full text that its title does not hold (the longest on its first page). */
function bodyWord(core: LocalCore, workId: string): string {
  const v = core.getSnapshot().works.find((w) => w.work.id === workId)!.versions[0]!.version;
  const map = core.readTextMap(v.id)!;
  return map.pages[0]!.text.split(/[^\p{L}\p{N}]+/u).reduce((a, b) => (b.length > a.length ? b : a), '');
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

describe('TC-PERF-02 (core): large library', () => {
  it(`seeds ${N_WORKS} papers and ${N_ANNOTATIONS} annotations and times repeated commands`, async () => {
    const t = tempDir();
    let core = await LocalCore.open({ dataDir: t.dir });
    try {
      const seedStart = performance.now();
      const { works, readers } = await seedLargeLibrary(core, N_WORKS, N_ANNOTATIONS);
      const seedMs = performance.now() - seedStart;
      core.close();

      const openStart = performance.now();
      // With the extractor (in this process), so that imports read their text and index it (review M3-01).
      core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()) });
      const openMs = performance.now() - openStart;
      const snapStart = performance.now();
      const snap = core.getSnapshot();
      const snapshotMs = performance.now() - snapStart;
      const snapshotBytes = Buffer.byteLength(JSON.stringify(snap));
      expect(snap.works).toHaveLength(N_WORKS);
      // Annotations are sent only for the papers open in the reader (focusWorks); none is open here.
      expect(snap.annotations).toHaveLength(0);
      core.focusWorks([works[0]!]);
      expect(core.getSnapshot().annotations).toHaveLength(Math.ceil(N_ANNOTATIONS / N_WORKS));
      core.focusWorks([]);

      const deltaBytes: number[] = [];
      core.onDelta((d) => deltaBytes.push(Buffer.byteLength(JSON.stringify(d))));
      // A step may return its own duration (when it needs setup that is not measured).
      const time = async (fn: (i: number) => Promise<unknown> | unknown, n = 7) => {
        const xs: number[] = [];
        for (let i = 0; i < n; i++) {
          const s = performance.now();
          const own = await fn(i);
          xs.push(typeof own === 'number' ? own : performance.now() - s);
        }
        return { medianMs: Math.round(median(xs) * 10) / 10, maxMs: Math.round(Math.max(...xs) * 10) / 10 };
      };
      const setReadingStatus = await time((i) => core.setReadingStatus([works[i]!], i % 2 ? 'read' : 'reading'));
      // A notice to dismiss each round: a refused command leaves none, so the core's own notice is used.
      const inner = core as unknown as { notify: (k: string, s: string) => void; change: (fn: () => void) => void };
      const dismissNotice = await time(() => {
        inner.change(() => inner.notify('info', 'measurement'));
        const s = performance.now();
        core.dismissNotice(core.getSnapshot().notices.at(-1)!.id);
        return performance.now() - s;
      });
      // Review M2-02: searches over an index with full text; each records how many papers it found (at most 200).
      const searches: Record<string, SearchTiming> = {};
      for (const [name, query] of QUERIES) searches[name] = await timeSearch(core, query, time);
      // Review M13-04: the part of each search that looks in the notes, timed alone with the statement the search runs
      // (up to 200 papers), so its cost is told apart from the variation between runs.
      const notesDb = (core as unknown as { personal: { db: { prepare: (s: string) => { iterate: (...a: unknown[]) => Iterable<{ workId: string }> } } } }).personal.db;
      const notesPartAlone: Record<string, Timing & { papers: number }> = {};
      for (const [name, query] of QUERIES) {
        let papers = 0;
        const timing = await time(() => {
          const seen = new Set<string>();
          for (const r of notesDb.prepare(NOTES_RANK_SQL).iterate(ftsQuery(query))) {
            seen.add(r.workId);
            if (seen.size === 200) break;
          }
          papers = seen.size;
        });
        notesPartAlone[name] = { ...timing, papers };
      }
      // Review M34-01: what the reader has for another paper, gone through for a paper opened now, and asked again while
      // they read on and mark it.
      const contextOf = (i: number) => core.readerContext(works[i]!, core.getSnapshot().works.find((w) => w.work.id === works[i]!)!.versions[0]!.version.id);
      const relatedPapers = { openedNow: await time((i) => contextOf(300 + i)), askedAgain: await time(async () => { await core.setLastPiece(works[306]!, `page-${Math.random()}`); const s = performance.now(); contextOf(306); return performance.now() - s; }) };
      // Review M36-14: the same with 30 answers made with notes about another paper on each of 500 papers, one of them taken into a nugget.
      const withAnswers = core as unknown as { change: (fn: () => void) => void; put: (type: string, x: object) => void };
      withAnswers.change(() => {
        for (let w = 0; w < Math.min(500, N_WORKS / 4); w++) {
          const workId = works[1000 + w]!;
          const said = (k: number) => `Answer ${k} about paper ${w}: it keeps what was used last, and differs from the earlier work in how it treats a load that is not steady.`;
          for (let k = 0; k < 30; k++) withAnswers.put('ai', { id: `perf-answer-${w}-${k}`, workId, readerId: 'me', kind: 'answer', pieceIds: ['page-1'], grounding: 'interpretation', text: said(k), checked: false, createdInMode: 'pass2', model: 'm', createdAt: '2026-12-19', decision: null, about: [works[0]!] });
          withAnswers.put('nugget', { id: `perf-nugget-${w}`, workId, kind: 'claim', text: `I think: ${said(3)}`, quote: '', pieceId: 'page-1', ownerId: 'me', checked: true });
        }
      });
      const relatedPapersWithAnswers = await time((i) => contextOf(320 + i));
      // Review M2-02: a status change on one paper, on 200 selected and on all papers (Select all, then Mark).
      const status200 = await time((i) => core.setReadingStatus(works.slice(i * 200, i * 200 + 200), i % 2 ? 'read' : 'reading'), 5);
      const statusAll = await time((i) => core.setReadingStatus(works, i % 2 ? 'read' : 'reading'), 3);
      const folder = core.getSnapshot().collections[1]!;
      const addToFolder200 = await time((i) => core.addToProject(works.slice(5000 + i * 200, 5200 + i * 200), folder.projectId, folder.id), 5);
      // Review M3-01: the statement the earlier putWork ran first (a condition on work_id, which FTS5 answers by
      // reading every row), timed on this index; that putWork ran three such statements per paper.
      const db = (core as unknown as { personal: { db: { prepare: (s: string) => { get: (...a: unknown[]) => unknown } } } }).personal.db;
      const legacyLookupByWorkId = await time((i) => { db.prepare('select fulltext from work_fts where work_id = ?').get(works[8000 + i]!); }, 5);
      const rowLookup = await time((i) => { db.prepare('select fulltext from work_fts where rowid = (select row from work_fts_row where work_id = ?)').get(works[8000 + i]!); }, 5);
      // Review M3-01: commands that write the search index, on the library with full text.
      const indexWrites = {
        legacyLookupByWorkId,
        rowLookup,
        updateWork1: await time((i) => core.updateWork(works[100 + i]!, { title: `Renamed paper ${i}` })),
        setTags200: await time((i) => core.setTags(works.slice(2000 + i * 200, 2200 + i * 200), [`tag-${i}`]), 5),
        trashWorks200: await time((i) => core.trashWorks(works.slice(4000 + i * 200, 4200 + i * 200)), 3),
        restoreFromTrash1: await time((i) => core.restoreFromTrash(works[4000 + i * 200]!), 3),
        mergeDuplicates1: await time((i) => core.mergeDuplicates(works[6000 + 2 * i]!, works[6001 + 2 * i]!), 5),
        extractionIndexUpdate1: await time((i) => (core as unknown as { reindexFulltext: (id: string) => void }).reindexFulltext(works[7000 + i]!)),
      };
      // Review M4-02: these three rebuild the full text from the stored text maps; a word of the body is still found.
      for (const id of [works[4000]!, works[6000]!, works[7000]!]) {
        const word = bodyWord(core, id);
        expect(core.searchSnippets(word, [id])[0]!.snippet).toContain('\uE000');
      }
      // Review M3-01: 100 PDFs with text imported into the library, one after another as the interface sends them;
      // each import is timed, then the wait until the extractor has read and indexed every text.
      const importStart = performance.now();
      const imported = await time(async (i) => {
        const bytes = syntheticPdf([[`Imported measurement paper ${i}`, `Body text with the marker word importmarker${i} and some ordinary words.`]], { title: `Imported measurement paper ${i}` });
        const id = core.importBegin(`measure-${i}.pdf`, bytes.byteLength);
        core.importChunk(id, bytes);
        await core.importEnd(id);
      }, 100);
      const importsMs = performance.now() - importStart;
      await core.whenTextReady();
      const importsWithTextMs = performance.now() - importStart;
      expect(core.search('importmarker42').length).toBe(1);
      const import100 = { perImport: imported, importsMs: Math.round(importsMs), untilAllTextIndexedMs: Math.round(importsWithTextMs) };
      // Review M4-03: the same searches with 2,000 papers in Trash (their index rows are kept).
      await core.trashWorks(works.slice(0, 2000));
      const searchesWith2000InTrash: Record<string, SearchTiming> = {};
      for (const [name, query] of QUERIES) searchesWith2000InTrash[name] = await timeSearch(core, query, time);
      const result = {
        works: N_WORKS, memberships: N_WORKS, annotations: N_ANNOTATIONS, readers, fullTextCharsPerPaper: 20_000, projects: core.getSnapshot().projects.length, folders: core.getSnapshot().collections.length, tags: core.getSnapshot().tags.length,
        seedMs: Math.round(seedMs), openMs: Math.round(openMs), firstSnapshotMs: Math.round(snapshotMs), snapshotMB: Math.round(snapshotBytes / 1048576 * 10) / 10,
        setReadingStatus, setReadingStatus200: status200, setReadingStatusAll: statusAll, addToFolder200, dismissNotice, searches, notesPartAlone, relatedPapers, relatedPapersWithAnswers, searchesWith2000InTrash, indexWrites, import100, textMaps: true, rowsInView: ROWS_IN_VIEW, medianDeltaBytes: deltaBytes.length ? median(deltaBytes) : null,
        runtime: `node ${process.versions.node}`, platform: process.platform,
      };
      console.log(`TC-PERF-02 ${JSON.stringify(result)}`);
      const out = process.env.RB_PERF_OUT;
      if (out) fs.writeFileSync(path.resolve(out), JSON.stringify(result, null, 2));
    } finally {
      core.close();
      t.cleanup();
    }
  }, 600_000);

  // Review M3-02: TEST_PLAN's target library for search: 2,000 papers with about 200 KB of full text each (400 MB),
  // with the non-ASCII characters extracted text has.
  it('searches the target library of 2,000 papers with 200 KB of non-ASCII full text each', async () => {
    if (process.env.RB_PERF_TARGET === '0') return;
    const t = tempDir();
    let core = await LocalCore.open({ dataDir: t.dir });
    try {
      await seedLargeLibrary(core, 2_000, 0, { textChars: 200_000, nonAscii: true, projects: 2, foldersPerProject: 5, tags: 10 });
      core.close();
      core = await LocalCore.open({ dataDir: t.dir });
      core.getSnapshot();
      const time = async (fn: () => unknown, n = 7) => {
        const xs: number[] = [];
        for (let i = 0; i < n; i++) { const s = performance.now(); fn(); xs.push(performance.now() - s); }
        return { medianMs: Math.round(median(xs) * 10) / 10, maxMs: Math.round(Math.max(...xs) * 10) / 10 };
      };
      const searches: Record<string, SearchTiming> = {};
      for (const [name, query] of QUERIES) searches[name] = await timeSearch(core, query, time);
      // Where a search's time goes: ranking alone, then ranking and reading the stored fields of the rows returned.
      const db = (core as unknown as { personal: { db: { prepare: (s: string) => { all: (...a: unknown[]) => unknown[]; get: (...a: unknown[]) => unknown } } } }).personal.db;
      const breakdown: Record<string, { rankMs: number; rankAndReadMs: number; fullSearchMs: number }> = {};
      for (const [name, query] of [['common word', seedWord(0)], ['rare word', seedWord(15_000)]] as const) {
        const q = ftsQuery(query)!;
        const ms = (fn: () => void) => { const xs: number[] = []; for (let i = 0; i < 5; i++) { const s = performance.now(); fn(); xs.push(performance.now() - s); } return Math.round(median(xs) * 10) / 10; };
        // Review M4-09: the rowid alone, as the core now reads it.
        const rank = () => db.prepare('select rowid id from work_fts where work_fts match ? order by rank limit 200').all(q) as { id: number }[];
        const fields = db.prepare('select title, abstract, fulltext, authors, venue, keys from work_fts where rowid = ?');
        breakdown[name] = { rankMs: ms(() => { rank(); }), rankAndReadMs: ms(() => { for (const r of rank()) fields.get(r.id); }), fullSearchMs: ms(() => { core.search(query, 200); }) };
      }
      const result = { works: 2_000, breakdown, fullTextCharsPerPaper: 200_000, nonAscii: true, textMaps: true, rowsInView: ROWS_IN_VIEW, searches, runtime: `node ${process.versions.node}`, platform: process.platform };
      console.log(`TC-PERF-02-target ${JSON.stringify(result)}`);
      const out = process.env.RB_PERF_TARGET_OUT;
      if (out) fs.writeFileSync(path.resolve(out), JSON.stringify(result, null, 2));
    } finally {
      core.close();
      t.cleanup();
    }
  }, 900_000);
});
