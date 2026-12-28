import { takeStatus } from '../ai/privacy';
import type { WorkPatch } from '../client';
import { allShown } from '../firstpage/people';
import { detectArxivId, detectDoi, type DetectedMetadata } from '../pdfmeta';
import type { Author, EntryType, Work } from '../types';
import { noteSources } from './provenance';

/**
 * What a PDF says of itself, put on the paper it belongs to (REQ-LIB-05, ADR 0041). Only details that nobody has checked
 * are replaced; for a checked paper they are offered. `front`: the text of the first pages.
 */
export function applyDetected(w: Work, m: DetectedMetadata, front: string): Work {
  if (!w.metadataReview) return w;
  const next: Work = { ...w };
  if (m.title) next.title = m.title;
  if (m.authors.length) next.authors = m.authors.map((a) => ({ ...a }));
  // An earlier version took the name of a computer's user for an author: one that no page shows goes (U-03).
  else if (w.importedFrom === 'pdf' && w.metadataReview === 'pdf' && w.authors.length && front && !allShown(w.authors, front)) next.authors = [];
  if (m.year !== null) next.year = m.year;
  if (m.entryType) next.entryType = m.entryType;
  if (m.venue) next.venue = m.venue;
  if (m.volume) next.volume = m.volume;
  if (m.number) next.number = m.number;
  if (m.pages) next.pages = m.pages;
  // 1.0.0-rc.1 took the first identifier it saw, also that of a dataset or of another paper. Where this reader finds none
  // of the paper's own, what that one took goes; an identifier from anywhere else stays (M52-06).
  const guessed = w.importedFrom === 'pdf' && w.metadataReview === 'pdf' && front;
  if (m.doi) next.doi = m.doi;
  else if (guessed && w.doi && detectDoi(front) === detectDoi(w.doi)) delete next.doi;
  if (m.arxivId) next.arxiv = m.arxivId;
  else if (guessed && w.arxiv && detectArxivId(front) === w.arxiv) delete next.arxiv;
  if (m.status && w.status === 'unknown') takeStatus(next, m.status);
  if (m.title || m.authors.length || m.doi || m.arxivId || m.year !== null || m.venue) next.metadataReview = 'pdf';
  return noteSources(w, next, 'pdf');
}

export type ReadField = 'title' | 'authors' | 'year' | 'venue' | 'volume' | 'number' | 'pages' | 'doi' | 'arxiv' | 'entryType' | 'publisher' | 'series' | 'editors' | 'url' | 'abstract' | 'openalex';
/** One value the PDF gives that the paper does not have. `sure`: clear enough that an import would fill it in. */
export interface ReadProposal { field: ReadField; value: string | number | Author[]; sure: boolean; /** The paper has nothing there yet. */ fills: boolean }

const letters = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** What the PDF says otherwise than the paper does, or what is missing there. */
export function proposalsFor(w: Pick<Work, 'title' | 'authors' | 'year' | 'venue' | 'volume' | 'number' | 'pages' | 'doi' | 'arxiv' | 'entryType'>, m: DetectedMetadata): ReadProposal[] {
  const out: ReadProposal[] = [];
  const text = (field: ReadField, had: string | undefined, read: string | null | undefined, sure = true) => {
    if (read && letters(read) !== letters(had ?? '')) out.push({ field, value: read, sure, fills: !had?.trim() });
  };
  text('title', w.title, m.title ?? m.unsure.title, !!m.title);
  const people = m.authors.length ? m.authors : m.unsure.authors ?? [];
  const line = (as: readonly Author[]) => as.map((a) => letters(`${a.given}${a.family}`)).join(';');
  if (people.length && line(people) !== line(w.authors)) out.push({ field: 'authors', value: people, sure: m.authors.length > 0, fills: !w.authors.length });
  if (m.year !== null && m.year !== w.year) out.push({ field: 'year', value: m.year, sure: true, fills: w.year === null });
  text('venue', w.venue, m.venue ?? m.unsure.venue, !!m.venue);
  text('volume', w.volume, m.volume);
  text('number', w.number, m.number);
  text('pages', w.pages, m.pages);
  text('doi', w.doi, m.doi ?? m.unsure.doi, !!m.doi);
  text('arxiv', w.arxiv, m.arxivId);
  if (m.entryType && m.entryType !== w.entryType) out.push({ field: 'entryType', value: m.entryType, sure: true, fills: w.entryType === 'misc' });
  return out;
}

export const asPatch = (p: ReadProposal): WorkPatch => ({ [p.field]: p.field === 'entryType' ? (p.value as EntryType) : p.value });
