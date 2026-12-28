// Completing a paper's details from scholarly services (U-11, REQ-LIB-11, D-108). What a service answers is compared with
// what the paper says of itself before anything of it is offered. Nothing here sends or changes anything.
import { parseIdentifier, type Identifier } from '../biblio/identifiers';
import type { BibRecord } from '../biblio/interchange';
import { normTitle } from '../biblio/zoteroPlan';
import { allShown } from '../firstpage/people';
import { plain } from '../firstpage/names';
import type { Author, Id, Work } from '../types';
import type { ReadField, ReadProposal } from './readDetails';

export type CompletionSource = 'Crossref' | 'arXiv' | 'OpenAlex';

/** One paper in the list that is shown before anything is sent. */
export interface CompletionAsk {
  workId: Id;
  title: string;
  how: 'doi' | 'arxiv' | 'title';
  /** Exactly what is sent. */
  value: string;
  /** Where the request goes. doi.org is asked only where Crossref does not know a DOI, and says only whether it is registered (D-116). */
  to: (CompletionSource | 'doi.org')[];
  /** A title goes unasked only for a paper that a person said is public. */
  ticked: boolean;
}
export interface CompletionPreview { id: Id; asks: CompletionAsk[]; withheld: { workId: Id; title: string; why: string }[] }

export interface CompletionAnswer {
  source: CompletionSource;
  record: BibRecord;
  openalex?: string;
  /** Title, an author and the year agree; otherwise `doubts` says what does not. */
  sure: boolean;
  doubts: string[];
  retracted: boolean;
  /**
   * Found by its title, it appeared elsewhere than the paper says: it may be another version of it, a preprint, the
   * journal's version or a supplement. Its title, authors and year may still be filled in; where it appeared, its
   * identifier and its type are only offered.
   */
  version?: string;
}
export interface CompletionFound {
  workId: Id;
  how: CompletionAsk['how'];
  state: 'found' | 'nothing' | 'failed' | 'kept';
  /** Why there is nothing, in words. */
  message: string;
  answers: CompletionAnswer[];
}
export interface CompletionView { running: boolean; done: number; total: number; found: CompletionFound[] }

const letters = (s: string) => plain(s).replace(/ /g, '');
const list = (as: readonly Author[]) => as.map((a) => letters(`${a.given}${a.family}`)).join(';');

/** Whether a given name is the other one shortened: "J." of "Jane", or nothing at all. */
function shortened(short: string, long: string): boolean {
  const words = (s: string) => plain(s).split(' ').filter(Boolean);
  const [a, b] = [words(short), words(long)];
  return a.length <= b.length && a.every((w, i) => b[i]!.startsWith(w) || (w.length === 1 && b[i]!.startsWith(w)));
}
/** The same people, whose names these only shorten. */
const poorer = (theirs: readonly Author[], ours: readonly Author[]) =>
  theirs.length === ours.length && theirs.every((a, i) => letters(a.family) === letters(ours[i]!.family) && shortened(a.given, ours[i]!.given));

type Known = Pick<Work, 'title' | 'authors' | 'year' | 'metadataReview'>;

/**
 * What speaks against an answer being this paper; empty where title, an author and the year agree. `null`: it is another
 * paper. `front`: the text of the first pages, which speaks where the record is empty or only a guess from a file name.
 */
export function doubtsAbout(w: Known, r: Pick<BibRecord, 'title' | 'authors' | 'year'>, front: string): string[] | null {
  const doubts: string[] = [];
  const page = letters(front);
  const [ours, theirs] = [normTitle(w.title), normTitle(r.title)];
  const guessed = !!w.metadataReview;
  const onPage = letters(theirs).length >= 12 && page.slice(0, 6_000).includes(letters(theirs));
  if (!theirs) return null;
  if (ours !== theirs && !(guessed && onPage)) {
    if (!alike(ours, theirs)) return null;
    doubts.push('The title is not quite the same.');
  }
  const family = new Set(r.authors.map((a) => letters(a.family)).filter(Boolean));
  if (w.authors.length ? !w.authors.some((a) => family.has(letters(a.family))) && !(guessed && allShown(r.authors.slice(0, 1), front)) : !allShown(r.authors.slice(0, 1), front))
    doubts.push(w.authors.length ? 'None of its authors is the same.' : 'The authors of your paper are not known, so they cannot be compared.');
  if (w.year !== null ? w.year !== r.year : r.year === null || !new RegExp(`(?<!\\d)${r.year}(?!\\d)`).test(front))
    doubts.push(w.year !== null ? `The year is ${r.year ?? 'not given'} there and ${w.year} here. It may be another version.` : 'The year of your paper is not known, so it cannot be compared.');
  // Only the title is nearly the same, and nobody of the authors is: that is another paper.
  return ours !== theirs && doubts.some((d) => d.startsWith('None')) ? null : doubts;
}

/** One title is the beginning of the other, as with a subtitle, or nearly all words are the same. */
function alike(a: string, b: string): boolean {
  const [x, y] = [a.split(' '), b.split(' ')];
  if (Math.min(x.length, y.length) < 3) return false;
  if (a.startsWith(`${b} `) || b.startsWith(`${a} `)) return true;
  const set = new Set(y);
  const both = x.filter((w) => set.has(w)).length;
  return (2 * both) / (x.length + y.length) >= 0.8;
}

const VENUE_SMALL = new Set(['the', 'of', 'on', 'in', 'and', 'for', 'at', 'to', 'proceedings', 'annual', 'meeting', 'conference', 'international', 'journal', 'transactions', 'workshop', 'symposium']);
const venueWords = (s: string) => plain(s.replace(/\(.*?\)/g, ' ')).split(' ').filter((w) => w.length > 2 && !VENUE_SMALL.has(w) && !/^\d+(st|nd|rd|th)?$/.test(w));
const shortName = (s: string) => /\((\p{Lu}[\p{L}-]{2,})\b/u.exec(s)?.[1]?.toLowerCase();
/** Whether two names of where a paper appeared may be the same: abbreviated, with or without its short name in brackets. */
export function sameVenue(a: string, b: string): boolean {
  const [x, y] = [venueWords(a), venueWords(b)];
  if (!x.length || !y.length) return true;
  const [sa, sb] = [shortName(a), shortName(b)];
  if ((sa && plain(b).split(' ').includes(sa)) || (sb && plain(a).split(' ').includes(sb))) return true;
  const both = x.filter((w) => y.some((v) => v.startsWith(w) || w.startsWith(v))).length;
  return both >= Math.min(x.length, y.length) * 0.6;
}

/** Why an answer found by title may be another version of the paper: it appeared elsewhere than the paper says. */
export function otherVersion(w: Pick<Work, 'venue'>, r: Pick<BibRecord, 'venue'>): string | null {
  const [ours, theirs] = [w.venue?.trim() ?? '', r.venue.trim()];
  return ours && theirs && !sameVenue(ours, theirs)
    ? `It appeared in ${theirs.slice(0, 120)}, and this paper names ${ours.slice(0, 120)}. It may be another version, so where it appeared, its identifier and its type are not taken over at once.`
    : null;
}

/** For an answer to the paper's own identifier: it is that record, unless its title says otherwise. */
export function doubtsAboutIdentifier(w: Known, r: Pick<BibRecord, 'title' | 'authors' | 'year'>, front: string): string[] {
  const [ours, theirs] = [normTitle(w.title), normTitle(r.title)];
  if (!theirs || ours === theirs || alike(ours, theirs)) return [];
  const page = letters(front).slice(0, 6_000);
  if (page && letters(theirs).length >= 12 && page.includes(letters(theirs))) return [];
  return [`This identifier belongs to a paper called “${r.title.slice(0, 120)}”. It may not be the identifier of your paper.`];
}

/** The answer that is this paper, where exactly one is; the same paper at two services counts once. */
export function theSure(answers: readonly CompletionAnswer[]): CompletionAnswer | null {
  const sure = answers.filter((a) => a.sure && !a.retracted);
  const dois = new Set(sure.flatMap((a) => (a.record.doi ? [a.record.doi.toLowerCase()] : [])));
  return dois.size > 1 ? null : sure[0] ?? null;
}

/**
 * What an answer gives otherwise than the paper has, or what is missing there. `sure`: may be filled in at once when the
 * reader asks for all that is sure, which is for empty fields, and for details that nobody has checked.
 */
export function proposalsOf(w: Pick<Work, ReadField | 'metadataReview'>, a: CompletionAnswer): ReadProposal[] {
  const out: ReadProposal[] = [];
  const r = a.record;
  // Another version may differ in where it appeared and in all that belongs to that (otherVersion).
  const placed: ReadonlySet<ReadField> = new Set<ReadField>(['venue', 'entryType', 'volume', 'number', 'pages', 'publisher', 'series', 'editors', 'doi', 'url']);
  const add = (field: ReadField, value: ReadProposal['value'], fills: boolean) => out.push({ field, value, fills, sure: a.sure && (fills || !!w.metadataReview) && !(a.version && placed.has(field)) });
  const text = (field: 'title' | 'venue' | 'volume' | 'number' | 'pages' | 'publisher' | 'series' | 'doi' | 'arxiv' | 'url' | 'abstract', read: string | undefined) => {
    const had = w[field]?.trim() ?? '';
    if (read && letters(read) !== letters(had)) add(field, read, !had);
  };
  // The main title alone is no better than the title with its subtitle.
  if (!letters(w.title).startsWith(letters(r.title))) text('title', r.title);
  if (r.authors.length && list(r.authors) !== list(w.authors) && !poorer(r.authors, w.authors)) add('authors', r.authors, !w.authors.length);
  // arXiv knows its own copy: where a paper appeared, and when, is for others to say.
  const copy = a.source === 'arXiv' || r.status === 'preprint';
  if (r.year !== null && r.year !== w.year && !(copy && w.year !== null)) add('year', r.year, w.year === null);
  if (!copy || !w.venue) text('venue', r.venue);
  if (!copy) {
    if (r.entryType !== 'misc' && r.entryType !== w.entryType) add('entryType', r.entryType, w.entryType === 'misc');
    for (const f of ['volume', 'number', 'pages', 'publisher', 'series'] as const) text(f, r[f]);
    if (r.editors?.length && !w.editors?.length) add('editors', r.editors, true);
  }
  text('doi', r.doi);
  text('arxiv', r.arxiv);
  if (!w.url) text('url', r.url);
  if (!w.abstract) text('abstract', r.abstract);
  if (a.openalex && a.openalex !== w.openalex) add('openalex', a.openalex, true);
  return out;
}

/** The identifier a paper is asked about, which is public as such. */
export const ownIdentifier = (w: Pick<Work, 'doi' | 'arxiv'>): Identifier | null => parseIdentifier(w.doi ?? '') ?? parseIdentifier(w.arxiv ?? '');
/** A title that says enough to be searched for. */
export const searchable = (title: string): boolean => letters(title).length >= 12 && normTitle(title).split(' ').length >= 2;
