import { allFrom, importSource } from '../library/provenance';
import type { Author, Id, IsoDate, PublicationStatus, Work } from '../types';
import { isEntryType, optionalDetails } from './fields';
import { takeStatus } from '../ai/privacy';
import { ARXIV_PATTERN, DOI_PATTERN } from './authors';
import { parseBibtex } from './bibtexParse';
import { parseCslJson, parseCsv, parseJson, parseRis, type BibRecord } from './interchange';
import { normArxiv, normDoi, normTitle } from './zoteroPlan';

/**
 * Importing a bibliography file into the library (REQ-LIB-02, REQ-LIB-03, TC-LIB-03): which format it is, what it
 * holds, and what an import would do, decided before anything is written. Pure: the core reads the file, asks the
 * user about candidates, and applies the plan in one transaction.
 *
 * As in the Zotero plan, a record that matches a paper already in the library (DOI, arXiv identifier, then title,
 * first author and year) is a candidate the user decides on; nothing is merged automatically. A key another paper
 * already uses is reported, never changed.
 */

export type ImportFormat = 'bibtex' | 'ris' | 'csl-json' | 'csv' | 'json';

export const IMPORT_FORMAT_LABEL: Record<ImportFormat, string> = {
  bibtex: 'BibTeX or BibLaTeX', ris: 'RIS', 'csl-json': 'CSL-JSON', csv: 'CSV', json: 'ResearchBase JSON',
};

/** An entry the file holds but that cannot be imported, named so the user can find it. */
export interface ImportError {
  /** The entry's key or the record's position, as the format allows. */
  entry: string;
  message: string;
}

export interface ParsedFile {
  format: ImportFormat;
  records: BibRecord[];
  warnings: string[];
  errors: ImportError[];
}

/** The format of a file, from its name first and then its content; null when it is none of them. */
export function detectFormat(text: string, fileName = ''): ImportFormat | null {
  const ext = /\.([A-Za-z]+)$/.exec(fileName)?.[1]?.toLowerCase();
  const head = text.replace(/^\uFEFF/, '').trimStart().slice(0, 4096);
  if (ext === 'bib' || ext === 'bibtex' || ext === 'biblatex') return 'bibtex';
  if (ext === 'ris') return 'ris';
  if (ext === 'csv') return 'csv';
  if (head.startsWith('{') || head.startsWith('[')) {
    // ResearchBase's own JSON names itself; CSL-JSON is a list of items, or one item.
    return /"format"\s*:\s*"researchbase-works"/.test(head) ? 'json' : 'csl-json';
  }
  if (/^TY {2}- /m.test(head)) return 'ris';
  if (/^\s*@[A-Za-z]+\s*[{(]/m.test(head)) return 'bibtex';
  if (ext === 'json') return 'csl-json';
  return null;
}

/**
 * Parses a file in the given format. Never throws: a file that cannot be read is one error, and every record passes
 * `checkRecord` before it can enter a plan, whatever the format (review M5-01, M5-03).
 */
export function parseBibliography(text: string, format: ImportFormat): ParsedFile {
  let parsed: ParsedFile;
  try {
    if (format === 'bibtex') {
      const r = parseBibtex(text);
      parsed = { format, records: r.records, warnings: r.warnings, errors: r.errors.map((e) => ({ entry: e.key ? `“${e.key}” (line ${e.line})` : `line ${e.line}`, message: e.message })) };
    } else {
      const parse = { ris: parseRis, 'csl-json': parseCslJson, csv: parseCsv, json: parseJson }[format];
      const r = parse(text);
      const errors = r.errors ?? [];
      // A file these parsers cannot read at all comes back as warnings and no records.
      if (!r.records.length && r.warnings.length) parsed = { format, records: [], warnings: [], errors: [...r.warnings.map((message) => ({ entry: 'the file', message })), ...errors] };
      else parsed = { format, records: r.records, warnings: r.warnings, errors };
    }
  } catch (e) {
    return { format, records: [], warnings: [], errors: [{ entry: 'the file', message: e instanceof Error ? e.message.slice(0, 300) : 'it could not be read' }] };
  }
  const records: BibRecord[] = [];
  parsed.records.forEach((r, i) => {
    const label = recordLabel(r, i);
    const checked = checkRecord(r, label, parsed.warnings);
    if (typeof checked === 'string') parsed.errors.push({ entry: label, message: checked });
    else records.push(checked);
  });
  parsed.records = records;
  if (!records.length && !parsed.errors.length) parsed.errors.push({ entry: 'the file', message: `no references were found in it (read as ${IMPORT_FORMAT_LABEL[format]})` });
  return parsed;
}

const recordLabel = (r: unknown, i: number): string => {
  const key = (r as { citationKey?: unknown } | null)?.citationKey;
  return typeof key === 'string' && key ? `“${key.slice(0, 120)}”` : `record ${i + 1}`;
};

/**
 * The limits Details (`updateWork`, the author lines of `parseAuthorLines`) and the tag editor (`setTags`) apply, so an
 * imported paper can be edited without first being corrected (reviews M5-03, M6-05).
 */
export const RECORD_LIMITS = { title: 1000, venue: 500, publisher: 500, series: 500, authors: 500, name: 200, nameLine: 300, abstract: 100_000, short: 100, url: 2000, key: 200, doi: 300, arxiv: 40, tags: 100, tag: 100 } as const;
const STATUSES: ReadonlySet<string> = new Set<PublicationStatus>(['published', 'accepted', 'preprint', 'under-review', 'unpublished', 'unknown']);

/**
 * A record as ResearchBase stores it, or the reason it cannot be imported. Every field is checked for its type and
 * enumeration, and held to the limits Details applies: a longer value is cut with a warning, an invalid DOI, arXiv
 * identifier or year is left out with a warning. Parsers are trusted for nothing here.
 */
export function checkRecord(raw: unknown, label: string, warnings: string[]): BibRecord | string {
  if (!raw || typeof raw !== 'object') return 'it is not a record';
  const r = raw as Record<string, unknown>;
  const note = (m: string) => warnings.push(`Entry ${label}: ${m}`);
  /** One line: titles, venues, names and keys hold no line breaks, as Details' one-line fields do not. */
  const line = (v: unknown, max: number, field: string): string => text(typeof v === 'string' ? v.slice(0, max * 4).replace(/\s+/g, ' ') : v, max, field);
  const text = (v: unknown, max: number, field: string): string => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s.length <= max) return s;
    note(`the ${field} is longer than ${max.toLocaleString('en')} characters; it was cut.`);
    return s.slice(0, max);
  };
  const entryType = isEntryType(r.entryType) ? r.entryType : 'misc';
  const status = typeof r.status === 'string' && STATUSES.has(r.status) ? (r.status as PublicationStatus) : 'unknown';
  let cutNames = false;
  const people = (v: unknown, what: string): Author[] => {
    const all = Array.isArray(v) ? v : [];
    if (all.length > RECORD_LIMITS.authors) note(`${all.length.toLocaleString('en')} ${what} are listed; the first ${RECORD_LIMITS.authors} were kept.`);
    return all.slice(0, RECORD_LIMITS.authors).flatMap((a): Author[] => {
      if (!a || typeof a !== 'object') return [];
      const x = a as Record<string, unknown>;
      const name = (n: unknown, max: number) => {
        const s = typeof n === 'string' ? n.slice(0, 4 * RECORD_LIMITS.name).replace(/\s+/g, ' ').trim() : '';
        if (s.length > max) cutNames = true;
        return s.slice(0, Math.max(0, max)).trim();
      };
      const family = name(x.family, RECORD_LIMITS.name);
      if (!family) return [];
      // Details shows an author as one line "Family, Given" of at most 300 characters.
      const given = name(x.given, Math.min(RECORD_LIMITS.name, RECORD_LIMITS.nameLine - family.length - 2));
      return [{ given, family, ...(x.corporate === true ? { corporate: true } : {}) }];
    });
  };
  const authors = people(r.authors, 'authors');
  const editors = people(r.editors, 'editors');
  // The given name can be cut below 200 characters to keep the author's line within 300 (review M7-10).
  if (cutNames) note(`an author's name is too long (at most ${RECORD_LIMITS.name} characters for a family or given name, ${RECORD_LIMITS.nameLine} for both together); it was cut.`);
  let year = typeof r.year === 'number' ? r.year : null;
  if (year !== null && (!Number.isInteger(year) || year < 1000 || year > 2200)) { note(`the year ${String(year).slice(0, 12)} is not a year from 1000 to 2200; it was left out.`); year = null; }
  const record: BibRecord = {
    entryType, status, authors, year,
    title: line(r.title, RECORD_LIMITS.title, 'title'),
    venue: line(r.venue, RECORD_LIMITS.venue, 'venue'),
    abstract: text(r.abstract, RECORD_LIMITS.abstract, 'abstract'),
    citationKey: line(r.citationKey, RECORD_LIMITS.key, 'key'),
    tags: [],
  };
  const tags = (Array.isArray(r.tags) ? r.tags : []).filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 4 * RECORD_LIMITS.tag).replace(/\s+/g, ' ').trim().slice(0, RECORD_LIMITS.tag).trim()).filter(Boolean);
  if (tags.length > RECORD_LIMITS.tags) note(`${tags.length} keywords are listed; the first ${RECORD_LIMITS.tags} became tags.`);
  record.tags = [...new Set(tags)].slice(0, RECORD_LIMITS.tags);
  const volume = line(r.volume, RECORD_LIMITS.short, 'volume');
  const pages = line(r.pages, RECORD_LIMITS.short, 'pages');
  const number = line(r.number, RECORD_LIMITS.short, 'number');
  const publisher = line(r.publisher, RECORD_LIMITS.publisher, 'publisher');
  const series = line(r.series, RECORD_LIMITS.series, 'series');
  const url = text(r.url, RECORD_LIMITS.url, 'address');
  if (volume) record.volume = volume;
  if (number) record.number = number;
  if (pages) record.pages = pages;
  if (publisher) record.publisher = publisher;
  if (series) record.series = series;
  if (editors.length) record.editors = editors;
  if (url) record.url = url;
  const doi = typeof r.doi === 'string' ? r.doi.trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, '') : '';
  if (doi && DOI_PATTERN.test(doi) && doi.length <= RECORD_LIMITS.doi) record.doi = doi;
  else if (doi) note(`“${doi.slice(0, 60)}” is not a DOI; it was left out.`);
  const arxiv = typeof r.arxiv === 'string' ? r.arxiv.trim().replace(/^arxiv:\s*/i, '').replace(/v\d+$/, '') : '';
  if (arxiv && arxiv.length <= RECORD_LIMITS.arxiv && ARXIV_PATTERN.test(arxiv)) record.arxiv = arxiv;
  else if (arxiv) note(`“${arxiv.slice(0, 60)}” is not an arXiv identifier; it was left out.`);
  return record;
}

/** The parts of a paper in the library that matching compares. */
export interface MatchableWork {
  id: Id;
  title: string;
  authors: Author[];
  year: number | null;
  doi?: string;
  arxiv?: string;
  citationKey: string;
  keyAliases?: readonly string[];
}

export type MatchReason = 'doi' | 'arxiv' | 'title-author-year' | 'citation-key';

export type FilePlanItem =
  | { kind: 'new'; index: number; record: BibRecord; keyCollision: Id[] }
  | { kind: 'candidate'; index: number; record: BibRecord; matches: { workId: Id; reason: MatchReason }[]; keyCollision: Id[] }
  /** The same DOI or arXiv identifier appears earlier in this file; the user decides whether to import it again. */
  | { kind: 'repeated'; index: number; record: BibRecord; of: number; reason: 'doi' | 'arxiv' };

export interface FilePlan {
  items: FilePlanItem[];
  counts: { new: number; candidate: number; repeated: number; keyConflicts: number };
}

const firstFamily = (as: readonly Author[]) => (as[0] ? normTitle(as[0].family) : '');
const tay = (r: { title: string; authors: readonly Author[]; year: number | null }) => (r.year !== null && normTitle(r.title) ? `${normTitle(r.title)}|${firstFamily(r.authors)}|${r.year}` : '');

export function planFileImport(records: readonly BibRecord[], works: readonly MatchableWork[]): FilePlan {
  const index = <T>(xs: readonly T[], keyOf: (x: T) => string, idOf: (x: T) => Id) => {
    const m = new Map<string, Id[]>();
    for (const x of xs) { const k = keyOf(x); if (k) (m.get(k) ?? m.set(k, []).get(k)!).push(idOf(x)); }
    return m;
  };
  const byDoi = index(works, (w) => normDoi(w.doi), (w) => w.id);
  const byArxiv = index(works, (w) => normArxiv(w.arxiv), (w) => w.id);
  const byTay = index(works, tay, (w) => w.id);
  const byKey = index(works, (w) => w.citationKey, (w) => w.id);
  // A key a paper had before (an alias) still names that paper (review M5-05).
  const byAlias = new Map<string, Id[]>();
  for (const w of works) for (const a of w.keyAliases ?? []) if (a) (byAlias.get(a) ?? byAlias.set(a, []).get(a)!).push(w.id);
  // Records of this file seen so far, by identifier, for repeats inside the file. Title, author and year alone do not
  // make a repeat: a preprint and its published version share them and stay distinct.
  const seen = { doi: new Map<string, number>(), arxiv: new Map<string, number>() };
  const keysInFile = new Map<string, number>();
  const plan: FilePlan = { items: [], counts: { new: 0, candidate: 0, repeated: 0, keyConflicts: 0 } };

  records.forEach((record, i) => {
    const keys = { doi: normDoi(record.doi), arxiv: normArxiv(record.arxiv), tay: tay(record) };
    for (const reason of ['doi', 'arxiv'] as const) {
      const of = keys[reason] ? seen[reason].get(keys[reason]) : undefined;
      if (of !== undefined) {
        plan.items.push({ kind: 'repeated', index: i, record, of, reason });
        plan.counts.repeated++;
        return;
      }
    }
    for (const reason of ['doi', 'arxiv'] as const) if (keys[reason]) seen[reason].set(keys[reason], i);

    const matches: { workId: Id; reason: MatchReason }[] = [];
    const found = new Set<Id>();
    const push = (ids: Id[] | undefined, reason: MatchReason) => { for (const id of ids ?? []) if (!found.has(id)) { found.add(id); matches.push({ workId: id, reason }); } };
    push(byDoi.get(keys.doi), 'doi');
    push(byArxiv.get(keys.arxiv), 'arxiv');
    push(byTay.get(keys.tay), 'title-author-year');
    // The same citation key: a corrected entry re-imported (a year changed, no DOI) is the same paper until the user
    // says otherwise, so it is a candidate, skipped by default like the others (review M5-05).
    if (record.citationKey) { push(byKey.get(record.citationKey), 'citation-key'); push(byAlias.get(record.citationKey), 'citation-key'); }
    const keyCollision = record.citationKey ? [...(byKey.get(record.citationKey) ?? [])] : [];
    // A key two records of this file share also collides; the second is reported.
    if (record.citationKey && keysInFile.has(record.citationKey)) keyCollision.push(`file:${keysInFile.get(record.citationKey)}`);
    if (record.citationKey && !keysInFile.has(record.citationKey)) keysInFile.set(record.citationKey, i);
    if (keyCollision.length) plan.counts.keyConflicts++;
    if (matches.length) { plan.items.push({ kind: 'candidate', index: i, record, matches, keyCollision }); plan.counts.candidate++; }
    else { plan.items.push({ kind: 'new', index: i, record, keyCollision }); plan.counts.new++; }
  });
  return plan;
}

/**
 * The paper a record becomes. Everything comes from the file: no field is filled in, and the details count as the
 * user's own (no `metadataReview`). Tags travel by name; the caller gives each name's tag.
 */
export function recordToWork(r: BibRecord, ctx: { id: Id; workspaceId: Id; addedBy: Id; addedAt: IsoDate; importedFrom: Work['importedFrom']; tagId: (name: string) => Id }): Work {
  return allFrom<Work>({
    id: ctx.id, workspaceId: ctx.workspaceId, entryType: r.entryType, title: r.title, authors: r.authors.map((a) => ({ ...a })), year: r.year, venue: r.venue, abstract: r.abstract,
    citationKey: r.citationKey, keyAliases: [], keySource: r.citationKey ? 'user' : 'researchbase', status: r.status,
    tags: [...new Set(r.tags.map((n) => ctx.tagId(n)))], addedAt: ctx.addedAt, addedBy: ctx.addedBy, importedFrom: ctx.importedFrom, hasBody: false, citationCount: null, topics: [],
    ...optionalDetails(r),
  }, importSource(ctx.importedFrom));
}

/**
 * Merges a record into a paper already in the library (REQ-LIB-04): only empty fields are filled, nothing the paper
 * has is replaced, and a different key from the file is kept as an alias so citations using it still resolve.
 *
 * Except when the paper's details are unchecked (`metadataReview`: read from a PDF or a file name): then the file's
 * bibliographic details replace them, as an edit in Details would (D-52, review M5-06). The file is the user's own
 * bibliography; the guessed details are not theirs. The paper no longer needs review only when the file gave both its
 * title and its authors: a guessed one left in place still needs checking (review M6-04).
 */
export function mergeRecordInto(w: Work, r: BibRecord, tagIds: readonly Id[]): Work {
  const out: Work = { ...w, authors: w.authors.map((a) => ({ ...a })), keyAliases: [...w.keyAliases], tags: [...new Set([...w.tags, ...tagIds])] };
  if (out.metadataReview) {
    if (r.title) out.title = r.title;
    if (r.authors.length) out.authors = r.authors.map((a) => ({ ...a }));
    if (r.year !== null) out.year = r.year;
    if (r.venue) out.venue = r.venue;
    if (r.entryType !== 'misc') out.entryType = r.entryType;
    takeStatus(out, r.status);
    // Identifiers too: a merge by title or key must not keep a guessed DOI or arXiv identifier that the file
    // contradicts while the marker goes (review M7-10).
    Object.assign(out, optionalDetails(r));
    if (r.title && r.authors.length) delete out.metadataReview;
  }
  if (!out.title.trim() && r.title) out.title = r.title;
  if (!out.authors.length && r.authors.length) out.authors = r.authors.map((a) => ({ ...a }));
  if (out.year === null && r.year !== null) out.year = r.year;
  if (!out.venue && r.venue) out.venue = r.venue;
  if (!out.abstract && r.abstract) out.abstract = r.abstract;
  if (out.entryType === 'misc' && r.entryType !== 'misc') out.entryType = r.entryType;
  takeStatus(out, r.status);
  Object.assign(out, { ...optionalDetails(r), ...optionalDetails(out) });
  if (r.citationKey) {
    if (!out.citationKey) { out.citationKey = r.citationKey; out.keySource = 'user'; }
    else if (r.citationKey !== out.citationKey && !out.keyAliases.includes(r.citationKey)) out.keyAliases.push(r.citationKey);
  }
  return out;
}

/** How a paper imported from a file of this format records where it came from. */
export const IMPORTED_FROM: Record<ImportFormat, Work['importedFrom']> = { bibtex: 'bibtex', ris: 'ris', 'csl-json': 'csl-json', csv: 'csv', json: 'json' };

