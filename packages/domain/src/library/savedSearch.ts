import { placeOf } from '../biblio/fields';
import type { WorkView } from '../client';
import type { Id, IsoDate, ReadingStatus, Work } from '../types';

/**
 * Dynamic paper collections (REQ-WS-05): a saved search is a name with the Library's search words and filters, kept
 * for one person and evaluated again each time it is shown, so papers enter and leave it as they change. Saved
 * (static) collections are folders. A saved search holds no paper identifiers and is never shared: it lives in the
 * person's own workspace.
 */
export interface PaperFilter {
  /** Words that must each appear in the details (title, authors, keys, venue, abstract, year, tags); full-text hits are added by the core. */
  text: string;
  yearFrom: number | null;
  yearTo: number | null;
  venue: string;
  /** A part of any author's name. */
  author: string;
  tagId: Id | '';
  status: ReadingStatus | '';
  file: '' | 'available' | 'none';
  importedFrom: Work['importedFrom'] | '';
  projectId: Id | '';
}

export interface SavedSearch {
  id: Id;
  ownerId: Id;
  name: string;
  filter: PaperFilter;
  createdAt: IsoDate;
}

export const NO_FILTER: PaperFilter = { text: '', yearFrom: null, yearTo: null, venue: '', author: '', tagId: '', status: '', file: '', importedFrom: '', projectId: '' };

export const SAVED_SEARCH_LIMITS = { name: 120, text: 300, field: 300 } as const;

const STATUSES: readonly string[] = ['unread', 'skimmed', 'reading', 'read', 'reference', 'later', 'stopped'];
/** Every value of `Work['importedFrom']`. */
export const PAPER_SOURCES = ['pdf', 'zotero', 'bibtex', 'ris', 'csl-json', 'csv', 'json', 'doi', 'arxiv', 'discover', 'shared'] as const satisfies readonly Work['importedFrom'][];
// Every source is listed: a new one fails here until it is added.
export const ALL_SOURCES_LISTED: [Exclude<Work['importedFrom'], (typeof PAPER_SOURCES)[number]>] extends [never] ? true : false = true;
const SOURCES: readonly string[] = PAPER_SOURCES;

/** Whether a filter selects anything narrower than the whole library. */
export function isEmptyFilter(f: PaperFilter): boolean {
  return !f.text.trim() && f.yearFrom === null && f.yearTo === null && !f.venue && !f.author && !f.tagId && !f.status && !f.file && !f.importedFrom && !f.projectId;
}

/**
 * Checks and normalizes a saved search sent by the interface. Returns the normalized value, or the reason it is
 * refused, said for people. An unknown key, a wrong type or a value out of range is refused, never guessed.
 */
export function checkSavedSearch(input: unknown): { ok: true; name: string; filter: PaperFilter } | { ok: false; reason: string } {
  const bad = (reason: string) => ({ ok: false as const, reason });
  const o = input as { name?: unknown; filter?: unknown } | null;
  if (!o || typeof o !== 'object' || Array.isArray(o)) return bad('Give the saved search a name and filters.');
  if (Object.keys(o).some((k) => k !== 'name' && k !== 'filter')) return bad('A saved search has only a name and filters.');
  const name = typeof o.name === 'string' ? o.name.trim() : '';
  if (!name) return bad('Name the saved search.');
  if (name.length > SAVED_SEARCH_LIMITS.name) return bad(`Shorten the name to at most ${SAVED_SEARCH_LIMITS.name} characters.`);
  const f = o.filter as Record<string, unknown> | null;
  if (!f || typeof f !== 'object' || Array.isArray(f)) return bad('Choose at least one filter.');
  const keys = Object.keys(NO_FILTER);
  if (Object.keys(f).some((k) => !keys.includes(k)) || keys.some((k) => !(k in f))) return bad('Fill in every filter.');
  const str = (k: string, max: number): string | null => (typeof f[k] === 'string' && (f[k] as string).length <= max ? (f[k] as string).trim() : null);
  const year = (k: string): number | null | undefined => (f[k] === null ? null : Number.isInteger(f[k]) && (f[k] as number) >= 0 && (f[k] as number) <= 3000 ? (f[k] as number) : undefined);
  const text = str('text', SAVED_SEARCH_LIMITS.text);
  const venue = str('venue', SAVED_SEARCH_LIMITS.field);
  const author = str('author', SAVED_SEARCH_LIMITS.field);
  const tagId = str('tagId', SAVED_SEARCH_LIMITS.field);
  const projectId = str('projectId', SAVED_SEARCH_LIMITS.field);
  const yearFrom = year('yearFrom');
  const yearTo = year('yearTo');
  if (text === null || venue === null || author === null || tagId === null || projectId === null) return bad(`Shorten each field to at most ${SAVED_SEARCH_LIMITS.field} characters of text.`);
  if (yearFrom === undefined || yearTo === undefined) return bad('Give a year as a whole number from 0 to 3000, or leave it empty.');
  if (yearFrom !== null && yearTo !== null && yearFrom > yearTo) return bad('The first year is after the last. Put the earlier year first.');
  if (f.status !== '' && !STATUSES.includes(f.status as string)) return bad('Unknown reading status.');
  if (f.file !== '' && f.file !== 'available' && f.file !== 'none') return bad('Unknown file filter.');
  if (f.importedFrom !== '' && !SOURCES.includes(f.importedFrom as string)) return bad('Unknown source.');
  const filter: PaperFilter = {
    text, yearFrom, yearTo, venue, author, tagId, projectId,
    status: f.status as PaperFilter['status'], file: f.file as PaperFilter['file'], importedFrom: f.importedFrom as PaperFilter['importedFrom'],
  };
  if (isEmptyFilter(filter)) return bad('Choose at least one filter or search word: without them, a saved search is the whole library.');
  return { ok: true, name, filter };
}

/** Authors as one line, as the Library shows and searches them. */
export function authorLine(w: Work): string {
  return [...w.authors, ...(w.editors ?? [])].map((a) => (a.corporate ? a.family : `${a.given} ${a.family}`.trim())).join(', ');
}

/**
 * Whether a paper matches a filter on its details. `textHits` are papers the core's full-text search found for the
 * filter's words (in the PDF text or the person's notes): they match the words even when the details do not.
 */
export function matchesFilter(w: WorkView, f: PaperFilter, ctx: { tagName: (id: Id) => string; textHits?: ReadonlySet<Id> }): boolean {
  const x = w.work;
  const terms = f.text.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length) {
    const hay = `${x.title} ${authorLine(x)} ${x.citationKey} ${x.keyAliases.join(' ')} ${placeOf(x)} ${x.abstract} ${x.year ?? ''} ${x.tags.map(ctx.tagName).join(' ')}`.toLowerCase();
    if (!terms.every((t) => hay.includes(t)) && !ctx.textHits?.has(x.id)) return false;
  }
  if (f.yearFrom !== null && (x.year === null || x.year < f.yearFrom)) return false;
  if (f.yearTo !== null && (x.year === null || x.year > f.yearTo)) return false;
  // Compared without outer spaces: a saved search keeps its venue trimmed (review M14-09).
  if (f.venue.trim() && placeOf(x).trim() !== f.venue.trim()) return false;
  if (f.author && !authorLine(x).toLowerCase().includes(f.author.toLowerCase())) return false;
  if (f.tagId && !x.tags.includes(f.tagId)) return false;
  if (f.status && (w.reader?.status ?? 'unread') !== f.status) return false;
  if (f.file === 'available' && !w.versions.some((v) => v.fileAvailable)) return false;
  if (f.file === 'none' && w.versions.some((v) => v.fileAvailable)) return false;
  if (f.importedFrom && x.importedFrom !== f.importedFrom) return false;
  if (f.projectId && !w.projectIds.includes(f.projectId)) return false;
  return true;
}
