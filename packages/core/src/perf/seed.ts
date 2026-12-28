// Seeds a large personal library for TC-PERF-02 (core measurement and the Electron measurement), directly into the
// store: going through the commands would rebuild the projection 10,000 times. The store, indexes and identifiers are
// the real ones; titles, notes and full text are generated.
//
// Review M2-02: the search index holds every paper's details and a generated full text (TEXT_CHARS characters of
// words drawn with a skewed frequency, so common, middling and rare words exist), and most papers have a reading
// state. Review M2-04: the papers are spread over PROJECTS projects of FOLDERS folders (some nested) and TAGS tags.
import { gzipSync } from 'node:zlib';
import { buildPageText, documentText, PAGE_TEXT_SCHEMA, TEXT_RULE, type PageTextMap, type PdfTextItem } from '@researchbase/domain/pdftext';
import type { Annotation, Collection, Membership, Project, ReaderState, Tag, Work, WorkVersion } from '@researchbase/domain/types';
import { transaction } from '../db/sqlite';
import { uuidv7 } from '../ids';
import { indexedFields, SearchIndex } from '../store/searchIndex';
import { emptyReader, type LocalCore } from '../service/localCore';

export interface SeedOptions {
  /** Characters of generated full text per paper. */
  textChars?: number;
  /** Share of papers with a reading state. */
  readerShare?: number;
  projects?: number;
  foldersPerProject?: number;
  tags?: number;
  /**
   * Review M3-02: make the text look like extracted papers: accented letters, typographic quotes and dashes, the
   * "fi" ligature and mathematical italic letters (outside the Basic Multilingual Plane), in about one word in eight.
   */
  nonAscii?: boolean;
  /**
   * Review M4-02: store each paper's text as a page text map, as the extractor does (10 pages of 80-character lines,
   * one text run per line), and index exactly the text the core rebuilds from it. Without maps, restoring, merging
   * or finishing an extraction would rebuild an empty text. On by default.
   */
  textMaps?: boolean;
  /** Words of each abstract, drawn as those of a text are; the title then has eight of them too, unless lists of references name it. */
  abstractWords?: number;
  /** Entries in each paper's reference list, on a page of its own; every fourth names a paper of the library. */
  references?: number;
}

/** The page text map an extractor would store for this text: PAGES pages of lines, one run per line. */
export function seedTextMap(text: string, pages = 10): PageTextMap {
  const words = text.split(' ');
  const per = Math.ceil(words.length / pages);
  const out: PageTextMap = { schema: PAGE_TEXT_SCHEMA, rule: TEXT_RULE, extractor: { library: 'pdfjs-dist', version: 'seed' }, pageCount: pages, pages: [] };
  for (let p = 0; p < pages; p++) {
    const items: PdfTextItem[] = [];
    let line = '';
    const flush = () => { items.push({ str: line, dir: 'ltr', transform: [10, 0, 0, 10, 72, 720 - items.length * 12], width: line.length * 5, height: 10, hasEOL: true }); line = ''; };
    for (const w of words.slice(p * per, (p + 1) * per)) {
      if (line && line.length + w.length + 1 > 80) flush();
      line = line ? `${line} ${w}` : w;
    }
    if (line) flush();
    out.pages.push(buildPageText(p + 1, [0, 0, 612, 792], 0, items));
  }
  return out;
}

const DECORATE = [(w: string) => w.replace('a', 'á'), (w: string) => `“${w}”`, (w: string) => `${w}—`, (w: string) => w.replace('fi', 'ﬁ').replace('lo', 'ﬂo'), (w: string) => `𝑥${w}`, (w: string) => w.replace('e', 'é').replace('o', 'ö')];

/** A deterministic pseudo-random sequence, so that every run seeds the same library. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

const SYLLABLES = ['ka', 'lo', 'mi', 'ne', 'ru', 'sa', 'ti', 'vo', 'ze', 'bra', 'cel', 'dor', 'fen', 'gli', 'hum', 'jor', 'kri', 'lun', 'mos', 'nix'];
/** Word number n, a pronounceable synthetic word; word 0 is the most frequent. */
export function seedWord(n: number): string {
  let w = '';
  let x = n + 20;
  while (x > 0) { w += SYLLABLES[x % SYLLABLES.length]; x = Math.floor(x / SYLLABLES.length); }
  return w;
}
const VOCABULARY = 20_000;

export async function seedLargeLibrary(core: LocalCore, nWorks: number, nAnnotations: number, opts: SeedOptions = {}): Promise<{ works: string[]; projectId: string; readers: number }> {
  const textChars = opts.textChars ?? 20_000;
  const readerShare = opts.readerShare ?? 0.8;
  const nProjects = opts.projects ?? 10;
  const nFolders = opts.foldersPerProject ?? 10;
  const nTags = opts.tags ?? 30;
  const ws = core.getSnapshot().workspaces[0]!.id;
  const internals = core as unknown as {
    personal: { db: Parameters<typeof transaction>[0]; records: { put: (type: string, data: object, o: { id: string; ownerId: string }) => void } };
    identity: { memberId: string };
  };
  const owner = internals.identity.memberId;
  const put = (type: string, data: object, id = (data as { id?: string }).id ?? uuidv7()) => internals.personal.records.put(type, data, { id, ownerId: owner });
  const random = rng(42);
  // Zipf-like: word k is drawn with probability about 1/(k+1).
  const harmonic = Math.log(VOCABULARY) + 0.5772;
  const drawWord = () => seedWord(Math.min(VOCABULARY - 1, Math.floor(Math.exp(random() * harmonic)) - 1));
  let decorated = 0;
  const fullText = () => {
    const parts: string[] = [];
    let n = 0;
    while (n < textChars) {
      let w = drawWord();
      if (opts.nonAscii && random() < 0.125) w = DECORATE[decorated++ % DECORATE.length]!(w);
      parts.push(w);
      n += w.length + 1;
    }
    return parts.join(' ');
  };

  const some = (n: number) => Array.from({ length: n }, drawWord).join(' ');
  const works: string[] = [];
  const projects: Project[] = [];
  const folders: Collection[] = [];
  const tags: Tag[] = [];
  let readers = 0;
  const now = '2026-01-01T00:00:00.000Z';
  transaction(internals.personal.db, () => {
    for (let p = 0; p < nProjects; p++) {
      const project: Project = {
        id: uuidv7(), workspaceId: ws, name: `Project ${p}`, description: '', goal: '', ownerId: owner, visibility: 'private', selectedMemberIds: [], roleOverrides: {}, aiPolicy: 'disabled', onlineOnly: false, createdAt: now, color: '#888888',
      };
      put('project', project);
      projects.push(project);
      for (let f = 0; f < nFolders; f++) {
        // Every third folder is nested in the folder before it.
        const parentId = f % 3 === 2 ? folders.at(-1)!.id : null;
        const c: Collection = { id: uuidv7(), projectId: project.id, parentId, name: `Folder ${p}.${f}`, restrictedTo: null };
        put('collection', c);
        folders.push(c);
      }
    }
    for (let i = 0; i < nTags; i++) {
      const tag: Tag = { id: uuidv7(), name: `tag-${i}` };
      put('tag', tag);
      tags.push(tag);
    }
    const search = new SearchIndex(internals.personal.db);
    const textMap = internals.personal.db.prepare('insert into text_map(version_id, file_hash, extractor, page_count, map, created_at) values (?, ?, ?, ?, ?, ?)');
    for (let i = 0; i < nWorks; i++) {
      const id = uuidv7();
      works.push(id);
      const work: Work = {
        id, workspaceId: ws, entryType: 'article', title: opts.abstractWords && !opts.references ? `Paper ${i} on topic ${i % 97}, ${some(8)}` : `Paper ${i} on topic ${i % 97}`, authors: [{ given: 'A', family: `Author${i % 500}` }], year: 1990 + (i % 35), venue: `Venue ${i % 40}`, abstract: some(opts.abstractWords ?? 0),
        citationKey: `author${i}`, keyAliases: [], keySource: 'researchbase', status: 'published', tags: [tags[i % nTags]!.id, tags[(i * 7) % nTags]!.id].filter((x, k, a) => a.indexOf(x) === k),
        addedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(), addedBy: owner, importedFrom: 'pdf', hasBody: false, citationCount: null, topics: [],
      };
      put('work', work);
      const version: WorkVersion = {
        id: uuidv7(), workId: id, label: 'Original', fileHash: i.toString(16).padStart(64, '0'), pages: 10, sizeMb: 1, addedAt: work.addedAt, kind: 'pdf', fileName: `p${i}.pdf`,
        text: { state: 'ready', pages: 10, truncatedAfter: null },
      };
      put('version', version);
      if (opts.textMaps === false) search.put(id, indexedFields(work), fullText());
      else {
        const map = seedTextMap(fullText());
        if (opts.references) {
          const entry = (k: number) => { const j = k % 4 ? nWorks + i * 100 + k : Math.floor(random() * nWorks); return `[${k + 1}] A. Author${j % 500}. Paper ${j} on topic ${j % 97}. In Venue ${j % 40}, pages 10-20, ${1990 + (j % 35)}.`; };
          const lines = ['References', ...Array.from({ length: opts.references }, (_, k) => entry(k))];
          map.pages.push(buildPageText(11, [0, 0, 612, 792], 0, lines.map((str, n) => ({ str, dir: 'ltr', transform: [10, 0, 0, 10, 72, 720 - n * 12], width: str.length * 5, height: 10, hasEOL: true }))));
          map.pageCount = 11;
        }
        textMap.run(version.id, version.fileHash, 'pdfjs-dist@seed', map.pageCount, gzipSync(Buffer.from(JSON.stringify(map), 'utf8')), now);
        search.put(id, indexedFields(work), documentText(map));
      }
      const folder = folders[i % folders.length]!;
      put('membership', { workId: id, projectId: folder.projectId, collectionId: folder.id, addedBy: owner, addedAt: work.addedAt } satisfies Membership);
      if (random() < readerShare) {
        const r: ReaderState = { ...emptyReader(owner, id, work.addedAt), status: i % 3 ? 'reading' : 'read', lastPiece: 'page-1' };
        put('reader', r);
        readers++;
      }
    }
    for (let i = 0; i < nAnnotations; i++) {
      const workId = works[i % works.length]!;
      const a: Annotation = {
        id: uuidv7(), workId, authorId: owner, category: 'claim', body: `Note ${i}`, audience: { kind: 'private' }, createdAt: new Date(Date.UTC(2026, 1, 1, 0, 0, i)).toISOString(), replies: [],
        anchor: { versionId: 'v', pieceId: 'page-1', quote: 'quoted text', prefix: '', suffix: '', start: 0, end: 11, page: 1 },
      };
      put('annotation', a);
    }
  });
  return { works, projectId: projects[0]!.id, readers };
}
