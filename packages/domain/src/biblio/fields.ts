import type { Author, EntryType, Work } from '../types';

/** The kinds a paper can be (ADR 0041). One that a later version adds is kept as it came, and treated as "Other" here. */
export const ENTRY_LABEL: Record<EntryType, string> = {
  article: 'Journal article', inproceedings: 'Conference paper', incollection: 'Book chapter', book: 'Book', techreport: 'Report', phdthesis: 'Doctoral thesis', mastersthesis: 'Master’s thesis',
  dataset: 'Dataset', misc: 'Other',
};
export const ENTRY_TYPES = Object.keys(ENTRY_LABEL) as EntryType[];
export const isEntryType = (t: unknown): t is EntryType => typeof t === 'string' && Object.hasOwn(ENTRY_LABEL, t);
export const knownType = (t: string): EntryType => (isEntryType(t) ? t : 'misc');

/** What the field `venue` holds for a kind; null where the publisher says it all. */
export const VENUE_LABEL: Record<EntryType, string | null> = {
  article: 'Journal', inproceedings: 'Conference or proceedings', incollection: 'Title of the book', book: null, techreport: 'Institution', phdthesis: 'University', mastersthesis: 'University',
  dataset: null, misc: 'Journal, conference or publisher',
};

/** Details that are one line of text and may be missing. */
export const OPTIONAL_TEXT = ['volume', 'number', 'pages', 'publisher', 'series', 'doi', 'arxiv', 'url'] as const;
export type OptionalText = (typeof OPTIONAL_TEXT)[number];
export type OptionalDetails = Pick<Work, OptionalText | 'editors'>;

type MoreField = Exclude<OptionalText, 'doi' | 'arxiv' | 'url'> | 'editors';
/** The details a form asks for, by kind; the others can be shown too, and one that is given always is. */
export const MORE_FIELDS: Record<EntryType, readonly MoreField[]> = {
  article: ['volume', 'number', 'pages'], inproceedings: ['pages', 'series', 'volume'], incollection: ['editors', 'publisher', 'pages', 'series', 'volume'], book: ['editors', 'publisher', 'series', 'volume'],
  techreport: ['number'], phdthesis: [], mastersthesis: [], dataset: ['publisher'], misc: [],
};
export const ALL_MORE_FIELDS: readonly MoreField[] = ['editors', 'publisher', 'series', 'volume', 'number', 'pages'];

/** Those of these details that are given. */
export function optionalDetails(w: OptionalDetails): OptionalDetails {
  const out: OptionalDetails = {};
  for (const k of OPTIONAL_TEXT) if (w[k]) out[k] = w[k];
  if (w.editors?.length) out.editors = w.editors.map((a) => ({ ...a }));
  return out;
}

/** Who stands for a paper in lists and keys: its authors, or the editors of a book that has none. */
export const namesOf = (w: { authors: Author[]; editors?: Author[] }): Author[] => (w.authors.length ? w.authors : w.editors ?? []);
/** Where it appeared, in one line. */
export const placeOf = (w: Pick<Work, 'venue' | 'publisher'>): string => w.venue || w.publisher || '';
