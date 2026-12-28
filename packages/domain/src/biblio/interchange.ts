import type { Author, EntryType, PublicationStatus, Work } from '../types';
import { isEntryType, knownType, namesOf, OPTIONAL_TEXT, optionalDetails, placeOf } from './fields';

/**
 * Bibliographic interchange formats besides BibTeX (REQ-EXP-05, TC-EXP-03): RIS, CSL-JSON, CSV and ResearchBase's
 * own JSON, each with a parser so an export can be imported again, and a Markdown list for reading. All of them work
 * on `BibRecord`, the part of a paper that leaves the library; tags travel by name.
 *
 * What each format keeps is listed in `SUPPORTED_FIELDS`; a field outside that list is not exported, and the export
 * says so. Nothing is guessed on import: a missing year stays missing, and a missing status is "unknown" (except in
 * CSL-JSON, where a dated item without a status is published by that format's convention).
 */
export interface BibRecord {
  entryType: EntryType;
  title: string;
  authors: Author[];
  year: number | null;
  venue: string;
  volume?: string;
  number?: string;
  pages?: string;
  publisher?: string;
  series?: string;
  editors?: Author[];
  doi?: string;
  arxiv?: string;
  url?: string;
  abstract: string;
  citationKey: string;
  status: PublicationStatus;
  tags: string[];
}

export interface ParseResult {
  records: BibRecord[];
  warnings: string[];
  /** Parts of the file that hold something but could not be read as a record, named so they can be found. */
  errors?: { entry: string; message: string }[];
}

/** A lookup in a table keyed by file text: only the table's own entries (review M5-01). */
const own = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

export type InterchangeFormat = 'ris' | 'csl-json' | 'csv' | 'json' | 'markdown';

type Field = keyof BibRecord;
const ALL: Field[] = ['entryType', 'title', 'authors', 'editors', 'year', 'venue', 'volume', 'number', 'pages', 'publisher', 'series', 'doi', 'arxiv', 'url', 'abstract', 'citationKey', 'status', 'tags'];

/** The fields each format carries through an export and a re-import. */
export const SUPPORTED_FIELDS: Record<InterchangeFormat, readonly Field[]> = {
  ris: ALL,
  'csl-json': ALL,
  csv: ALL,
  json: ALL,
  markdown: ['title', 'authors', 'editors', 'year', 'venue', 'volume', 'number', 'pages', 'publisher', 'doi', 'arxiv', 'url', 'citationKey', 'status'],
};

/** What a format changes on the way (shown with the export, so nothing is lost silently). */
export const FORMAT_NOTES: Record<InterchangeFormat, string> = {
  ris: 'Line breaks inside a field become spaces; page ranges are written as start and end page.',
  'csl-json': 'The arXiv identifier travels in the note; a status other than published is written in the status field, which some citation styles print; tags containing a comma or semicolon are split.',
  csv: 'Cells that a spreadsheet would run as a formula start with an apostrophe; tags containing a semicolon are split.',
  json: 'Keeps every field listed.',
  markdown: 'A list to read, not to import again; the abstract and tags are left out.',
};

const STATUSES: readonly PublicationStatus[] = ['published', 'accepted', 'preprint', 'under-review', 'unpublished', 'unknown'];
const ARXIV_URL = /^https?:\/\/arxiv\.org\/abs\/(.+)$/i;

/** The exported part of a paper. */
export function toBibRecord(w: Work, tagName: (id: string) => string | undefined): BibRecord {
  return {
    entryType: knownType(w.entryType), title: w.title, authors: w.authors.map((a) => ({ ...a })), year: w.year, venue: w.venue, abstract: w.abstract,
    citationKey: w.citationKey, status: w.status, tags: w.tags.map(tagName).filter((t): t is string => !!t),
    ...optionalDetails(w),
  };
}

const oneLine = (s: string) => s.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();

// ------------------------------------------------------------------ RIS

const RIS_TYPE: Record<EntryType, string> = { article: 'JOUR', inproceedings: 'CPAPER', incollection: 'CHAP', book: 'BOOK', techreport: 'RPRT', phdthesis: 'THES', mastersthesis: 'THES', dataset: 'DATA', misc: 'GEN' };
const FROM_RIS: Record<string, EntryType> = { JOUR: 'article', JFULL: 'article', EJOUR: 'article', MGZN: 'article', CPAPER: 'inproceedings', CONF: 'inproceedings', CHAP: 'incollection', ECHAP: 'incollection', BOOK: 'book', EBOOK: 'book', EDBOOK: 'book', RPRT: 'techreport', THES: 'phdthesis', DATA: 'dataset' };
const MASTERS = /\bmaster|\bm\.?\s?(sc|a|phil)\b/i;
const STATUS_NOTE = 'Publication status: ';

export function exportRis(records: readonly BibRecord[]): string {
  const out: string[] = [];
  const line = (tag: string, v: string | undefined) => { const x = v === undefined ? '' : oneLine(v); if (x) out.push(`${tag}  - ${x}`); };
  for (const r of records) {
    out.push(`TY  - ${RIS_TYPE[r.entryType]}`);
    line('ID', r.citationKey);
    line('TI', r.title);
    const name = (a: Author) => (a.corporate ? a.family : a.given ? `${a.family}, ${a.given}` : `${a.family},`);
    for (const a of r.authors) line('AU', name(a));
    for (const a of r.editors ?? []) line('ED', name(a));
    if (r.year !== null) line('PY', String(r.year));
    line('T2', r.venue);
    line('T3', r.series);
    line('VL', r.volume);
    line('IS', r.number);
    line('PB', r.publisher);
    if (r.entryType === 'mastersthesis') line('M3', 'Master’s thesis');
    if (r.pages) {
      const m = /^(\S+?)\s*[-\u2013\u2014]+\s*(\S+)$/.exec(r.pages.trim());
      if (m) { line('SP', m[1]); line('EP', m[2]); } else line('SP', r.pages);
    }
    line('DO', r.doi);
    if (r.arxiv) line('UR', `https://arxiv.org/abs/${r.arxiv}`);
    line('UR', r.url);
    line('AB', r.abstract);
    for (const t of r.tags) line('KW', t);
    if (r.status !== 'unknown') line('N1', `${STATUS_NOTE}${r.status}`);
    out.push('ER  - ', '');
  }
  return out.join('\r\n');
}

export function parseRis(text: string): ParseResult {
  const records: BibRecord[] = [];
  const warnings: string[] = [];
  let cur: { type: string; f: [string, string][] } | null = null;
  const finish = () => {
    if (!cur) return;
    const get = (t: string) => cur!.f.filter(([k]) => k === t).map(([, v]) => v);
    const first = (...tags: string[]) => tags.map((t) => get(t)[0]).find((v) => v !== undefined && v !== '');
    const r: BibRecord = {
      entryType: cur.type === 'THES' && MASTERS.test(first('M3') ?? '') ? 'mastersthesis' : own(FROM_RIS, cur.type) ?? 'misc',
      title: first('TI', 'T1', 'CT') ?? '',
      authors: [...get('AU'), ...get('A1')].map(risAuthor),
      year: yearOf(first('PY', 'Y1', 'DA')),
      venue: first('T2', 'JO', 'JF', 'BT', 'JA') ?? '',
      abstract: first('AB', 'N2') ?? '',
      citationKey: first('ID') ?? '',
      status: 'unknown',
      tags: get('KW').filter(Boolean),
    };
    const vl = first('VL');
    if (vl) r.volume = vl;
    const [is, pb, t3] = [first('IS'), first('PB'), first('T3')];
    if (is) r.number = is;
    if (pb) r.publisher = pb;
    if (t3) r.series = t3;
    const editors = [...get('ED'), ...get('A2')].map(risAuthor);
    if (editors.length) r.editors = editors;
    const sp = first('SP');
    const ep = first('EP');
    if (sp) r.pages = ep ? `${sp}-${ep}` : sp;
    const doi = first('DO');
    if (doi) r.doi = doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
    for (const u of get('UR')) {
      const m = ARXIV_URL.exec(u);
      if (m && !r.arxiv) r.arxiv = m[1]!;
      else if (!r.url) r.url = u;
    }
    for (const n of get('N1')) {
      if (n.startsWith(STATUS_NOTE)) {
        const s = n.slice(STATUS_NOTE.length).trim() as PublicationStatus;
        if (STATUSES.includes(s)) r.status = s;
        else warnings.push(`Record ${records.length + 1}: unknown publication status "${s}" ignored.`);
      }
    }
    if (!r.title) warnings.push(`Record ${records.length + 1} has no title.`);
    records.push(r);
    cur = null;
  };
  // Lines with content outside any record (after ER, before the next TY): a record missing its TY line, or text
  // that is not RIS. They are reported as ranges of line numbers, never dropped silently (review M5-07).
  const stray: [number, number][] = [];
  let firstRecordLine = Infinity;
  /** Whether a line with an RIS tag came before the first record: then those lines are a lost record, not a header. */
  let taggedBeforeFirst = false;
  const outside = (n: number, tagged: boolean) => {
    if (tagged && firstRecordLine === Infinity) taggedBeforeFirst = true;
    const last = stray.at(-1);
    if (last && last[1] === n - 1) last[1] = n;
    else stray.push([n, n]);
  };
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  lines.forEach((raw, k) => {
    const m = /^([A-Z][A-Z0-9])  - ?(.*)$/.exec(raw);
    if (!m) {
      if (raw.trim() && cur && cur.f.length) cur.f[cur.f.length - 1]![1] += ` ${raw.trim()}`;
      else if (raw.trim() && !cur) outside(k + 1, false);
      return;
    }
    const [, tag, value] = m as unknown as [string, string, string];
    if (tag === 'TY') {
      if (firstRecordLine === Infinity) firstRecordLine = k + 1;
      if (cur) { warnings.push(`Record ${records.length + 1} had no end (ER); it was closed at the next record.`); finish(); }
      cur = { type: value.trim(), f: [] };
    } else if (tag === 'ER') {
      if (cur) finish();
      else outside(k + 1, true);
    } else if (cur) cur.f.push([tag, value.trim()]);
    else outside(k + 1, true);
  });
  if (cur) { warnings.push(`The last record had no end (ER); it was kept.`); finish(); }
  // Untagged lines before the first record are a header some services write (who made the file, when), not a lost
  // record: a note, not an error (review M6-06). Tagged ones are a record without its TY line, an error.
  // A header may have blank lines inside it: every untagged run before the first record belongs to it (review M7-10).
  let head: [number, number] | null = null;
  while (!taggedBeforeFirst && stray[0] && stray[0][1] < firstRecordLine) {
    const run = stray.shift()!;
    head = head ? [head[0], run[1]] : run;
  }
  if (head) warnings.push(`${head[0] === head[1] ? `Line ${head[0]} comes` : `Lines ${head[0]}–${head[1]} come`} before the first record; ${head[0] === head[1] ? 'it is' : 'they are'} not part of any reference and ${head[0] === head[1] ? 'was' : 'were'} skipped.`);
  const errors = stray.slice(0, 500).map(([a, b]) => ({
    entry: a === b ? `line ${a}` : `lines ${a}–${b}`,
    message: 'this is outside any record (a record starts with a “TY  - ” line), so it was not imported',
  }));
  return { records, warnings, errors };
}

function risAuthor(s: string): Author {
  const i = s.indexOf(',');
  if (i < 0) return { given: '', family: s.trim(), corporate: true };
  return { family: s.slice(0, i).trim(), given: s.slice(i + 1).trim() };
}

function yearOf(s: string | undefined): number | null {
  const m = s ? /(\d{4})/.exec(s) : null;
  const y = m ? Number(m[1]) : NaN;
  return y >= 1000 && y <= 2200 ? y : null;
}

// ------------------------------------------------------------------ CSL-JSON

const CSL_TYPE: Record<EntryType, string> = { article: 'article-journal', inproceedings: 'paper-conference', incollection: 'chapter', book: 'book', techreport: 'report', phdthesis: 'thesis', mastersthesis: 'thesis', dataset: 'dataset', misc: 'document' };
const FROM_CSL: Record<string, EntryType> = {
  'article-journal': 'article', article: 'article', 'article-magazine': 'article', 'article-newspaper': 'article',
  'paper-conference': 'inproceedings', chapter: 'incollection', 'entry-encyclopedia': 'incollection', book: 'book', report: 'techreport', thesis: 'phdthesis', dataset: 'dataset',
};
const ARXIV_NOTE = /^arXiv:\s*(\S+)$/m;

interface CslName { family?: string; given?: string; literal?: string }
const toCsl = (as: readonly Author[]): CslName[] => as.map((a) => (a.corporate ? { literal: a.family } : { family: a.family, given: a.given }));

interface CslItem {
  id: string;
  type: string;
  'citation-key'?: string;
  title?: string;
  genre?: string;
  author?: CslName[];
  editor?: CslName[];
  issued?: { 'date-parts'?: (number | string)[][] };
  'container-title'?: string;
  volume?: string;
  issue?: string;
  number?: string;
  publisher?: string;
  'collection-title'?: string;
  page?: string;
  DOI?: string;
  URL?: string;
  abstract?: string;
  status?: string;
  keyword?: string;
  note?: string;
}

export function exportCslJson(records: readonly BibRecord[]): string {
  const items = records.map((r, i): CslItem => {
    const it: CslItem = { id: r.citationKey || `item${i + 1}`, type: CSL_TYPE[r.entryType] };
    if (r.citationKey) it['citation-key'] = r.citationKey;
    if (r.title) it.title = r.title;
    if (r.authors.length) it.author = toCsl(r.authors);
    if (r.editors?.length) it.editor = toCsl(r.editors);
    if (r.entryType === 'mastersthesis') it.genre = 'Master’s thesis';
    if (r.year !== null) it.issued = { 'date-parts': [[r.year]] };
    if (r.venue) it['container-title'] = r.venue;
    if (r.volume) it.volume = r.volume;
    if (r.number) it[r.entryType === 'article' ? 'issue' : 'number'] = r.number;
    if (r.pages) it.page = r.pages;
    if (r.publisher) it.publisher = r.publisher;
    if (r.series) it['collection-title'] = r.series;
    if (r.doi) it.DOI = r.doi;
    if (r.url) it.URL = r.url;
    if (r.abstract) it.abstract = r.abstract;
    // A dated item without a status is published by the format's convention, so every other status is written,
    // "unknown" included; an undated published item says so too.
    if (r.status !== 'published' || r.year === null) it.status = r.status;
    if (r.tags.length) it.keyword = r.tags.join(', ');
    if (r.arxiv) it.note = `arXiv: ${r.arxiv}`;
    return it;
  });
  return `${JSON.stringify(items, null, 2)}\n`;
}

export function parseCslJson(text: string): ParseResult {
  const warnings: string[] = [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { records: [], warnings: ['The file is not valid JSON.'] };
  }
  const obj = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  // A list of items, an object holding one under "items", or one item on its own (as a DOI service answers).
  const items = Array.isArray(data) ? data : obj && Array.isArray(obj.items) ? (obj.items as unknown[]) : obj && (typeof obj.type === 'string' || typeof obj.title === 'string') ? [obj] : null;
  if (!items) return { records: [], warnings: ['The file is not a CSL-JSON list.'] };
  const records: BibRecord[] = [];
  items.forEach((x, i) => {
    if (!x || typeof x !== 'object') { warnings.push(`Item ${i + 1} is not an object; skipped.`); return; }
    const it = x as CslItem;
    const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
    const year = it.issued?.['date-parts']?.[0]?.[0];
    const names = (v: unknown): Author[] => (Array.isArray(v) ? v : []).map((a) => (a && typeof a === 'object' && a.literal ? { given: '', family: str(a.literal), corporate: true } : { family: str(a?.family), given: str(a?.given) }));
    const type = own(FROM_CSL, str(it.type)) ?? 'misc';
    // CSL says the institution of a report or a thesis as its publisher.
    const institution = type === 'techreport' || type === 'phdthesis' ? str(it.publisher) : '';
    const r: BibRecord = {
      entryType: type === 'phdthesis' && MASTERS.test(str(it.genre)) ? 'mastersthesis' : type,
      title: str(it.title),
      authors: names(it.author),
      year: yearOf(year === undefined ? undefined : String(year)),
      venue: str(it['container-title']) || institution,
      abstract: str(it.abstract),
      citationKey: str(it['citation-key']) || str(it.id),
      status: 'unknown',
      tags: str(it.keyword).split(/\s*[,;]\s*/).filter(Boolean),
    };
    if (str(it.volume)) r.volume = str(it.volume);
    if (str(it.issue) || str(it.number)) r.number = str(it.issue) || str(it.number);
    if (str(it.publisher) && str(it.publisher) !== r.venue) r.publisher = str(it.publisher);
    if (str(it['collection-title'])) r.series = str(it['collection-title']);
    if (names(it.editor).length) r.editors = names(it.editor);
    if (str(it.page)) r.pages = str(it.page);
    if (str(it.DOI)) r.doi = str(it.DOI);
    if (str(it.URL)) r.url = str(it.URL);
    const ax = ARXIV_NOTE.exec(str(it.note));
    if (ax) r.arxiv = ax[1]!;
    const s = str(it.status).toLowerCase();
    if (STATUSES.includes(s as PublicationStatus)) r.status = s as PublicationStatus;
    else if (s === 'in press' || s === 'forthcoming') r.status = 'accepted';
    else if (s) warnings.push(`Item ${i + 1}: status "${s}" is not one ResearchBase knows; kept as unknown.`);
    else if (r.year !== null) r.status = 'published';
    records.push(r);
  });
  return { records, warnings };
}

// ------------------------------------------------------------------ CSV

const CSV_COLUMNS = ['key', 'type', 'title', 'authors', 'year', 'venue', 'volume', 'number', 'pages', 'publisher', 'series', 'editors', 'doi', 'arxiv', 'url', 'status', 'tags', 'abstract'] as const;
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(v: string): string {
  // A spreadsheet runs a cell that starts with = + - @ as a formula; the apostrophe keeps it text (CSV injection).
  const safe = FORMULA_START.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) || safe !== safe.trim() ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const csvAuthor = (a: Author) => (a.corporate ? `{${a.family}}` : a.given ? `${a.family}, ${a.given}` : a.family);

export function exportCsv(records: readonly BibRecord[]): string {
  const rows = [CSV_COLUMNS.join(',')];
  for (const r of records) {
    const v: Record<(typeof CSV_COLUMNS)[number], string> = {
      key: r.citationKey, type: r.entryType, title: r.title, authors: r.authors.map(csvAuthor).join('; '), year: r.year === null ? '' : String(r.year),
      venue: r.venue, volume: r.volume ?? '', number: r.number ?? '', pages: r.pages ?? '', publisher: r.publisher ?? '', series: r.series ?? '', editors: (r.editors ?? []).map(csvAuthor).join('; '), doi: r.doi ?? '', arxiv: r.arxiv ?? '', url: r.url ?? '', status: r.status,
      tags: r.tags.join('; '), abstract: r.abstract,
    };
    rows.push(CSV_COLUMNS.map((c) => csvCell(v[c])).join(','));
  }
  // A byte-order mark makes spreadsheet programs read the file as UTF-8.
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

/** RFC 4180 rows. */
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const push = () => { row.push(cell); cell = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') { quoted = true; } else if (c === ',') push();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      push();
      rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) { push(); rows.push(row); }
  return rows;
}

export function parseCsv(text: string): ParseResult {
  const warnings: string[] = [];
  const rows = csvRows(text.replace(/^\uFEFF/, '')).filter((r) => r.some((c) => c.trim() !== ''));
  if (rows.length === 0) return { records: [], warnings: ['The file is empty.'] };
  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  if (col('title') < 0) return { records: [], warnings: ['The first row has no "title" column.'] };
  const unknown = header.filter((h) => h && !(CSV_COLUMNS as readonly string[]).includes(h));
  if (unknown.length) warnings.push(`Columns not imported: ${unknown.join(', ')}.`);
  const records: BibRecord[] = [];
  rows.slice(1).forEach((cells, i) => {
    const get = (name: string) => {
      const j = col(name);
      const v = j >= 0 ? cells[j] ?? '' : '';
      return /^'[=+\-@\t\r]/.test(v) ? v.slice(1) : v;
    };
    const type = get('type');
    const names = (v: string): Author[] => v.split(/\s*;\s*/).filter(Boolean).map((a) => {
      const corp = /^\{(.*)\}$/.exec(a);
      if (corp) return { given: '', family: corp[1]!, corporate: true };
      const k = a.indexOf(',');
      return k < 0 ? { given: '', family: a } : { family: a.slice(0, k).trim(), given: a.slice(k + 1).trim() };
    });
    const status = get('status') as PublicationStatus;
    const r: BibRecord = {
      entryType: knownType(type),
      title: get('title'),
      authors: names(get('authors')),
      year: yearOf(get('year')),
      venue: get('venue'),
      abstract: get('abstract'),
      citationKey: get('key'),
      status: STATUSES.includes(status) ? status : 'unknown',
      tags: get('tags').split(/\s*;\s*/).filter(Boolean),
    };
    if (get('type') && !isEntryType(type)) warnings.push(`Row ${i + 2}: type "${get('type')}" is not known; imported as misc.`);
    if (get('status') && !STATUSES.includes(status)) warnings.push(`Row ${i + 2}: status "${get('status')}" is not known; imported as unknown.`);
    for (const k of OPTIONAL_TEXT) if (get(k)) r[k] = get(k);
    if (names(get('editors')).length) r.editors = names(get('editors'));
    records.push(r);
  });
  return { records, warnings };
}

// ------------------------------------------------------------------ ResearchBase JSON

export const JSON_FORMAT = 'researchbase-works';

export function exportJson(records: readonly BibRecord[]): string {
  return `${JSON.stringify({ format: JSON_FORMAT, version: 1, works: records }, null, 2)}\n`;
}

export function parseJson(text: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { records: [], warnings: ['The file is not valid JSON.'] };
  }
  const d = data as { format?: unknown; version?: unknown; works?: unknown };
  if (!d || d.format !== JSON_FORMAT || !Array.isArray(d.works)) return { records: [], warnings: ['The file is not a ResearchBase works file.'] };
  if (d.version === undefined) return { records: [], warnings: ['The works file does not say which version of the format it uses, so it was not read.'] };
  if (d.version !== 1) return { records: [], warnings: [`Version ${String(d.version).slice(0, 20)} of the works file is not supported by this version of ResearchBase.`] };
  const warnings: string[] = [];
  const records: BibRecord[] = [];
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const names = (v: unknown): Author[] => (Array.isArray(v) ? v : []).filter((a): a is Record<string, unknown> => !!a && typeof a === 'object')
    .map((a) => ({ given: str(a.given), family: str(a.family), ...(a.corporate === true ? { corporate: true } : {}) }));
  d.works.forEach((x, i) => {
    if (!x || typeof x !== 'object') { warnings.push(`Entry ${i + 1} is not an object; skipped.`); return; }
    const w = x as Record<string, unknown>;
    const extra = Object.keys(w).filter((k) => !(ALL as string[]).includes(k));
    if (extra.length) warnings.push(`Entry ${i + 1}: fields not imported: ${extra.join(', ')}.`);
    const r: BibRecord = {
      entryType: knownType(str(w.entryType)),
      title: str(w.title),
      authors: names(w.authors),
      year: typeof w.year === 'number' && Number.isInteger(w.year) && w.year >= 1000 && w.year <= 2200 ? w.year : null,
      venue: str(w.venue),
      abstract: str(w.abstract),
      citationKey: str(w.citationKey),
      status: STATUSES.includes(w.status as PublicationStatus) ? (w.status as PublicationStatus) : 'unknown',
      tags: (Array.isArray(w.tags) ? w.tags : []).filter((t): t is string => typeof t === 'string' && t.length > 0),
    };
    for (const k of OPTIONAL_TEXT) if (str(w[k])) r[k] = str(w[k]);
    if (names(w.editors).length) r.editors = names(w.editors);
    records.push(r);
  });
  return { records, warnings };
}

// ------------------------------------------------------------------ Markdown

const md = (s: string) => s.replace(/([\\`*_[\]<>#|])/g, '\\$1');

export function exportMarkdown(records: readonly BibRecord[], heading = 'Bibliography'): string {
  const lines = [`# ${md(heading)}`, ''];
  for (const r of records) {
    const authors = namesOf(r).map((a) => (a.corporate || !a.given ? a.family : `${a.family}, ${a.given.split(/\s+/).map((g) => `${g[0]}.`).join(' ')}`)).join('; ');
    const parts = [
      `${md(authors || 'Unknown author')}${!r.authors.length && authors ? ' (ed.)' : ''} (${r.year ?? 'n.d.'}).`,
      `*${md(r.title || 'Untitled')}*.`,
      placeOf(r) ? `${md(placeOf(r))}${r.volume ? `, ${md(r.volume)}` : ''}${r.number ? `(${md(r.number)})` : ''}${r.pages ? `, ${md(r.pages)}` : ''}.` : '',
      r.status !== 'published' && r.status !== 'unknown' ? `(${r.status.replace('-', ' ')})` : '',
      r.doi ? `doi:${md(r.doi)}` : '',
      r.arxiv ? `arXiv:${md(r.arxiv)}` : '',
      r.url ? `<${encodeURI(r.url).replace(/>/g, '%3E')}>` : '',
      r.citationKey ? `\`${r.citationKey.replace(/`/g, '')}\`` : '',
    ].filter(Boolean);
    lines.push(`- ${parts.join(' ')}`);
  }
  return `${lines.join('\n')}\n`;
}
