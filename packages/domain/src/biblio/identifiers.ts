import type { Author, EntryType, PublicationStatus } from '../types';
import { checkRecord } from './fileImport';
import type { BibRecord } from './interchange';

/**
 * Adding a paper by DOI or arXiv identifier (REQ-LIB-02): what the user typed, and the answers of the two metadata
 * services the gateway's `identifier-lookup` route allows (Crossref's works API and the arXiv API), turned into the
 * same records a bibliography file gives. Pure: the core fetches. Every value from a service is untrusted text:
 * markup is removed, never interpreted, and only plain text leaves these functions. Tables are looked up by their own
 * keys only, every record passes `checkRecord` like a file's (review M6-01), and every scan is linear in the clipped
 * input (review M6-03).
 */

export type Identifier = { kind: 'doi'; value: string } | { kind: 'arxiv'; value: string };

const NEW_ARXIV = /^(\d{4}\.\d{4,5})(v\d+)?$/;
const OLD_ARXIV = /^([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?$/;

/**
 * The arXiv identifier as arXiv gives it. An old identifier written with its subject class (`math.GT/0309136`) is
 * `math/0309136`: the class is not part of the identifier, and arXiv answers with the short form, so the long one
 * would be refused as another paper and not match as a duplicate (review M9-05).
 */
function arxivValue(m: RegExpExecArray): string {
  return m[1]!.replace(/^([a-z-]+)\.[A-Z]{2}\//, '$1/');
}
const DOI = /^10\.\d{4,9}\/[^\s]+$/;

/** arXiv's own DOIs (10.48550/arXiv.…) are not at Crossref: they are looked up at arXiv (review M6-08). */
function fromDoi(doi: string): Identifier | null {
  const m = /^10\.48550\/arxiv\.(.+)$/i.exec(doi);
  if (!m) return { kind: 'doi', value: doi };
  const a = NEW_ARXIV.exec(m[1]!) ?? OLD_ARXIV.exec(m[1]!);
  return a ? { kind: 'arxiv', value: arxivValue(a) } : null;
}

/**
 * The identifier in a DOI, an arXiv identifier, or a doi.org or arxiv.org address; null for anything else (no other
 * address is followed). arXiv versions are dropped: the record is the paper, not one version of it.
 */
export function parseIdentifier(input: string): Identifier | null {
  let s = input.trim();
  if (!s || s.length > 300) return null;
  const url = /^https?:\/\/(?:www\.)?(?:dx\.)?(doi\.org|arxiv\.org)\/(.*)$/i.exec(s);
  if (url) {
    const host = url[1]!.toLowerCase();
    let rest = url[2]!.split(/[?#]/)[0]!;
    try { rest = decodeURIComponent(rest); } catch { return null; }
    if (host === 'doi.org') return DOI.test(rest) ? fromDoi(rest) : null;
    const m = /^(?:abs|pdf)\/(.+?)(?:\.pdf)?$/.exec(rest);
    s = m ? m[1]! : '';
    const a = NEW_ARXIV.exec(s) ?? OLD_ARXIV.exec(s);
    return a ? { kind: 'arxiv', value: arxivValue(a) } : null;
  }
  s = s.replace(/^doi:\s*/i, '');
  if (DOI.test(s)) return fromDoi(s);
  s = s.replace(/^arxiv:\s*/i, '');
  const a = NEW_ARXIV.exec(s) ?? OLD_ARXIV.exec(s);
  return a ? { kind: 'arxiv', value: arxivValue(a) } : null;
}

/** The address the core asks for an identifier; the DOI is one path segment, encoded. */
export function lookupUrl(id: Identifier): string {
  return id.kind === 'doi'
    ? `https://api.crossref.org/works/${encodeURIComponent(id.value)}`
    : `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id.value)}&max_results=1`;
}

/** Several arXiv identifiers in one question, which its terms prefer to many questions. */
export const lookupUrlOfMany = (ids: readonly string[]): string => `https://export.arxiv.org/api/query?id_list=${ids.map(encodeURIComponent).join(',')}&max_results=${ids.length}`;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

/** Raw text read from a field before it is converted: a small multiple of what is kept, so that work is bounded. */
const raw = (s: string, keep: number) => (s.length > keep * 4 ? s.slice(0, keep * 4) : s);

/**
 * Text of markup (JATS in Crossref abstracts, HTML in titles, Atom fields): tags dropped, CDATA kept literally,
 * entities decoded once. One pass over the input with `indexOf`, so a run of `<` or `<![CDATA[` without its end costs
 * linear time (review M6-03).
 */
export function markupToText(s: string): string {
  let out = '';
  let i = 0;
  const n = s.length;
  while (i < n) {
    const lt = s.indexOf('<', i);
    const chunk = lt < 0 ? s.slice(i) : s.slice(i, lt);
    out += decodeEntities(chunk);
    if (lt < 0) break;
    if (s.startsWith('<![CDATA[', lt)) {
      const end = s.indexOf(']]>', lt + 9);
      out += end < 0 ? s.slice(lt + 9) : s.slice(lt + 9, end);
      i = end < 0 ? n : end + 3;
      continue;
    }
    const gt = s.indexOf('>', lt + 1);
    // A `<` that never closes is text, not a tag; nothing after it can be a tag either.
    if (gt < 0) { out += decodeEntities(s.slice(lt)); break; }
    const tag = s.slice(lt + 1, Math.min(gt, lt + 40)).toLowerCase();
    if (/^\/(p|jats:p|title|jats:title|sec|jats:sec)\b/.test(tag)) out += ' ';
    i = gt + 1;
  }
  return out
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uE000\uE001]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[a-z]{1,10});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isInteger(c) && c > 0 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff) ? String.fromCodePoint(c) : '';
    }
    const k = e.toLowerCase();
    return Object.hasOwn(ENTITIES, k) ? ENTITIES[k]! : m;
  });
}

export const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const first = (v: unknown): string => (Array.isArray(v) ? str(v[0]) : str(v));
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
/** Plain text of a value of a service: without markup, on one line, at most so long. */
export const text = (v: string, keep: number) => clip(markupToText(raw(v, keep)), keep);

const CROSSREF_TYPE: Record<string, EntryType> = { 'journal-article': 'article', 'proceedings-article': 'inproceedings', report: 'techreport', dissertation: 'phdthesis',
  book: 'book', monograph: 'book', 'edited-book': 'book', 'reference-book': 'book', proceedings: 'book', 'book-chapter': 'incollection', 'book-section': 'incollection', 'reference-entry': 'incollection', dataset: 'dataset', 'posted-content': 'misc' };
const CROSSREF_PUBLISHED = new Set(['journal-article', 'proceedings-article', 'book', 'book-chapter', 'monograph', 'edited-book', 'reference-book', 'report', 'dissertation']);

export interface LookupResult {
  record: BibRecord | null;
  warnings: string[];
  /** Why no record could be made, in words for the user. */
  problem?: string;
  /** The service has no such paper (as opposed to an answer that could not be read). */
  notFound?: boolean;
}

/** A record as a file's would be checked (types, enumerations, Details' limits), with its warnings. */
function checked(record: BibRecord, warnings: string[], label: string): LookupResult {
  const r = checkRecord(record, label, warnings);
  return typeof r === 'string' ? { record: null, warnings, problem: `The answer could not be used: ${r}.` } : { record: r, warnings };
}

/** A Crossref works answer (`{ status, message }`) as a record. */
export function crossrefToRecord(json: unknown, asked: string): LookupResult {
  const msg = (json as { message?: unknown } | null)?.message;
  if (!msg || typeof msg !== 'object') return { record: null, warnings: [], problem: 'Crossref’s answer could not be read.' };
  const m = msg as Record<string, unknown>;
  const warnings: string[] = [];
  const type = str(m.type);
  // The answer's DOI is used only when it is one; otherwise the DOI asked for.
  const answered = str(m.DOI).trim();
  const doi = DOI.test(answered) && answered.length <= 300 ? answered : asked;
  // DOIs are case-insensitive; a different one is Crossref's answer for an alias, and is said (review M9-05).
  if (doi.toLowerCase() !== asked.toLowerCase()) warnings.push(`Crossref answered with the DOI ${clip(doi, 100)} for ${clip(asked, 100)}; the answer's DOI is used.`);
  const people = (v: unknown): Author[] => (Array.isArray(v) ? v.slice(0, 500) : []).flatMap((a): Author[] => {
    if (!a || typeof a !== 'object') return [];
    const x = a as Record<string, unknown>;
    const family = text(str(x.family), 200);
    const name = text(str(x.name), 200);
    return family ? [{ given: text(str(x.given), 200), family }] : name ? [{ given: '', family: name, corporate: true }] : [];
  });
  const authors = people(m.author);
  const editors = people(m.editor);
  const parts = (m.issued as { 'date-parts'?: unknown } | undefined)?.['date-parts'];
  const y = Array.isArray(parts) && Array.isArray(parts[0]) ? Number(parts[0][0]) : NaN;
  const year = Number.isInteger(y) && y >= 1000 && y <= 2200 ? y : null;
  const known = Object.hasOwn(CROSSREF_TYPE, type) ? CROSSREF_TYPE[type]! : null;
  if (!known && type) warnings.push(`Crossref describes this as “${clip(type, 40)}”; it was added as a miscellaneous entry.`);
  const status: PublicationStatus = type === 'posted-content' ? 'preprint' : CROSSREF_PUBLISHED.has(type) ? 'published' : 'unknown';
  const main = text(first(m.title), 1000);
  // Crossref keeps a subtitle apart; some publishers write it in both places.
  const sub = text(first(m.subtitle), 500);
  const title = main && sub && !main.toLowerCase().includes(sub.toLowerCase()) ? `${main.replace(/[:.\s]+$/, '')}: ${sub}`.slice(0, 1000) : main;
  if (!title) warnings.push('Crossref gives no title; add one in Details.');
  const publisher = text(str(m.publisher), 500);
  const container = text(first(m['container-title']), 500);
  // A report or a thesis is from its institution; the name of a book or a journal is never made up from its publisher.
  const institution = text(str((Array.isArray(m.institution) ? (m.institution[0] as Record<string, unknown> | undefined) : undefined)?.name), 500) || publisher;
  const venue = known === 'book' || known === 'dataset' ? '' : container || (known === 'article' || known === 'inproceedings' || known === 'incollection' ? '' : institution);
  const record: BibRecord = {
    entryType: known ?? 'misc', title, authors, year,
    venue,
    abstract: text(str(m.abstract), 20_000),
    citationKey: '', status, tags: [], doi,
  };
  // Through `text` like every other value: markup removed, white space folded (review M9-05).
  const volume = text(str(m.volume), 50);
  const pages = text(str(m.page), 50).replace(/-/g, '–');
  const number = text(str(m.issue), 50);
  if (volume) record.volume = volume;
  if (number) record.number = number;
  if (pages) record.pages = pages;
  if (publisher && publisher !== venue) record.publisher = publisher;
  if (known === 'book' && container) record.series = container;
  if (editors.length) record.editors = editors;
  const url = str(m.URL);
  if (/^https:\/\/doi\.org\/\S+$/.test(url)) record.url = clip(url, 500);
  return checked(record, warnings, doi);
}

/** The inner text of the first `<name …>…</name>` in an Atom fragment, found with `indexOf` (linear), or ''. */
function element(xml: string, name: string, keep: number): string {
  let at = 0;
  for (;;) {
    const open = xml.indexOf(`<${name}`, at);
    if (open < 0) return '';
    const after = xml[open + name.length + 1];
    // `<name>` or `<name attr…>`, not `<namespace…>`.
    if (after !== '>' && after !== ' ' && after !== '\n' && after !== '\t' && after !== '/') { at = open + 1; continue; }
    const gt = xml.indexOf('>', open);
    if (gt < 0) return '';
    if (xml[gt - 1] === '/') return '';
    const close = xml.indexOf(`</${name}>`, gt + 1);
    return text(close < 0 ? xml.slice(gt + 1) : xml.slice(gt + 1, close), keep);
  }
}

/** The `<entry>` blocks of an Atom document, found with `indexOf`. */
function blocks(xml: string, name: string, max: number): string[] {
  const out: string[] = [];
  let at = 0;
  while (out.length < max) {
    const open = xml.indexOf(`<${name}>`, at);
    if (open < 0) break;
    const close = xml.indexOf(`</${name}>`, open);
    if (close < 0) break;
    out.push(xml.slice(open + name.length + 2, close));
    at = close + name.length + 3;
  }
  return out;
}

/** An arXiv API answer (Atom) for one identifier as a record. */
export function arxivAtomToRecord(xml: string, asked: string): LookupResult {
  const none = { record: null, warnings: [], problem: `arXiv has no paper ${asked}.`, notFound: true };
  const entry = blocks(xml, 'entry', 1)[0];
  if (!entry) return none;
  const id = element(entry, 'id', 300);
  // The API answers an identifier it does not know with an entry titled "Error"; an entry for another paper is
  // not this one (review M6-08).
  const m = ARXIV_ENTRY.exec(id);
  if (!m || element(entry, 'title', 1000) === 'Error') return none;
  if (m[1] !== asked) return { record: null, warnings: [], problem: `arXiv answered with another paper (${clip(m[1]!, 40)}) for ${asked}.` };
  return entryToRecord(entry, asked);
}

const ARXIV_ENTRY = /arxiv\.org\/abs\/(.+?)(v\d+)?$/;

/** The papers of an arXiv answer to a search, and how many there are in all; a refusal is said in an entry of its own. */
export function arxivAtomToList(xml: string, max: number): { records: BibRecord[]; total: number | null; problem?: string } {
  const records: BibRecord[] = [];
  for (const entry of blocks(xml, 'entry', max)) {
    const m = ARXIV_ENTRY.exec(element(entry, 'id', 300));
    if (!m || element(entry, 'title', 1000) === 'Error') return { records: [], total: null, problem: 'arXiv could not read the question.' };
    const { record } = entryToRecord(entry, m[1]!);
    if (record) records.push(record);
  }
  const total = element(xml, 'opensearch:totalResults', 20);
  return { records, total: /^\d{1,9}$/.test(total) ? Number(total) : null };
}

/** "First von Last": the family name starts at the first lower-case word before the last word (as in BibTeX). */
export function personName(name: string): Author {
  const words = name.split(' ');
  let k = words.findIndex((w, i) => i > 0 && i < words.length - 1 && /^\p{Ll}/u.test(w));
  if (k < 0) k = words.length - 1;
  return words.length > 1 ? { given: words.slice(0, k).join(' '), family: words.slice(k).join(' ') } : { given: '', family: name };
}

function entryToRecord(entry: string, asked: string): LookupResult {
  const authors: Author[] = [];
  for (const a of blocks(entry, 'author', 500)) {
    const name = element(a, 'name', 300);
    if (name) authors.push(personName(name));
  }
  const y = Number(element(entry, 'published', 40).slice(0, 4));
  const warnings: string[] = [];
  const journal = element(entry, 'arxiv:journal_ref', 200);
  if (journal) warnings.push(`arXiv notes a published version: ${journal}. Check its details, or add it by DOI.`);
  const record: BibRecord = {
    entryType: 'misc', title: element(entry, 'title', 1000), authors, year: Number.isInteger(y) && y >= 1991 && y <= 2200 ? y : null,
    venue: 'arXiv', abstract: element(entry, 'summary', 20_000), citationKey: '', status: 'preprint', tags: [], arxiv: asked,
    url: `https://arxiv.org/abs/${asked}`,
  };
  const doi = element(entry, 'arxiv:doi', 300);
  if (DOI.test(doi)) record.doi = doi;
  return checked(record, warnings, asked);
}
