import { placeholderReason, type PlaceholderField } from '../firstpage/placeholders';
import type { Work } from '../types';

/**
 * The check before a bibliography leaves (Run 4 W1.8): entries that would be cited wrong or incomplete, each with what is
 * wrong. Nothing is changed here; the export lists them with a way to fix each.
 */
export interface CitationProblem { workId: string; field: 'title' | 'authors' | 'year' | 'venue' | 'volume' | 'number' | 'pages' | 'doi' | 'publisher' | 'checked'; message: string }

/** Types whose citation names where they appeared. */
const NEEDS_VENUE = new Set(['article', 'inproceedings', 'incollection']);

export function citationProblems(w: Pick<Work, 'id' | 'title' | 'authors' | 'year' | 'venue' | 'volume' | 'number' | 'pages' | 'doi' | 'publisher' | 'entryType' | 'metadataReview'>): CitationProblem[] {
  const out: CitationProblem[] = [];
  const add = (field: CitationProblem['field'], message: string) => out.push({ workId: w.id, field, message });
  const fields: [CitationProblem['field'], PlaceholderField, string | undefined][] = [
    ['title', 'title', w.title], ['venue', 'venue', w.venue], ['volume', 'volume', w.volume], ['number', 'number', w.number], ['pages', 'pages', w.pages], ['doi', 'doi', w.doi], ['publisher', 'publisher', w.publisher],
  ];
  for (const [field, kind, value] of fields) {
    const why = placeholderReason(kind, value);
    if (why) add(field, `The ${field} “${(value ?? '').slice(0, 80)}” is ${why}.`);
  }
  const placeholderPeople = w.authors.filter((a) => placeholderReason('authors', `${a.given} ${a.family}`.trim()));
  if (placeholderPeople.length) add('authors', `An author is ${placeholderReason('authors', `${placeholderPeople[0]!.given} ${placeholderPeople[0]!.family}`.trim())}.`);
  if (!w.title.trim()) add('title', 'There is no title.');
  if (!w.authors.length) add('authors', 'There are no authors.');
  if (w.year === null) add('year', 'There is no year.');
  if (NEEDS_VENUE.has(w.entryType) && !w.venue.trim()) add('venue', w.entryType === 'article' ? 'There is no journal.' : 'There is no conference or book.');
  if (w.metadataReview) add('checked', w.metadataReview === 'file-name' ? 'The details were guessed from the file name and nobody has checked them.' : 'The details were read from the PDF and nobody has checked them.');
  return out;
}

/** The problems of many entries, grouped by entry, in the order given. */
export function citationCheck(works: readonly Parameters<typeof citationProblems>[0][]): { workId: string; problems: CitationProblem[] }[] {
  return works.map((w) => ({ workId: w.id, problems: citationProblems(w) })).filter((x) => x.problems.length > 0);
}
