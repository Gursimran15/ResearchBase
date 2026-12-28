import { arxivYear, detectArxivId, embeddedDoi, ownArxiv, ownDoi, showsDoi, trimDoi } from './firstpage/identifiers';
import { bodySize, rowsOf, unmarked, type Row } from './firstpage/layout';
import { nameWords, splitName, type Name } from './firstpage/names';
import { allShown, authorsOnPage, namesInList, samePeople } from './firstpage/people';
import { placeholderReason } from './firstpage/placeholders';
import { publicationOf } from './firstpage/publication';
import { joinRows, nearlyPrinted, plainTitles, rowsHolding, titleOnPage, unmarkedTitle, usableTitle } from './firstpage/title';
import { ownBeginning } from './graph/references';
import type { PageTextMap } from './pdftext';
import type { EntryType, PublicationStatus } from './types';

/**
 * The details of a paper as its PDF shows them, without any network: what the file says about itself, and what is printed
 * on the first pages. Every value is a proposal for the reader to confirm, with where it came from. What is unclear stays
 * empty, since an empty field is seen and a wrong one is cited.
 */
export interface DetectedMetadata {
  title: string | null;
  /** `info`: the file names it; `page`: printed on the first page. */
  titleSource: 'info' | 'page' | null;
  authors: Name[];
  authorsSource: 'info' | 'page' | null;
  doi: string | null;
  arxivId: string | null;
  year: number | null;
  venue: string | null;
  volume: string | null;
  number: string | null;
  pages: string | null;
  entryType: EntryType | null;
  /** What the page suggests; it counts only once the person confirms it (D-99). */
  status: PublicationStatus | null;
  /** Read, but not clearly enough to be filled in: offered where the details are edited. */
  unsure: { title?: string; authors?: Name[]; doi?: string; venue?: string };
  /** Template samples that the file or the page shows, never taken, with the reason (Run 4 W1). */
  placeholders?: { field: string; value: string; reason: string }[];
}

/** The information dictionary, with the fields of XMP apart. */
export type Embedded = Record<string, unknown> & { xmp?: Record<string, string | string[]> };

export { detectArxivId };

/** A DOI in the text, with trailing punctuation removed. */
export function detectDoi(text: string): string | null {
  const m = /\b(10\.\d{4,9}\/[^\s"<>{}|\\^`]+)/i.exec(text);
  return m && trimDoi(m[1]!);
}

/** Lists that the file holds. One with a piece that is no name lacks somebody. */
function embeddedAuthors(info: Embedded): { names: Name[]; whole: boolean }[] {
  const creators = info.xmp?.['dc:creator'];
  const list = (raw: string) => { const lost: string[] = []; const names = namesInList(raw, lost); return { names, whole: !lost.length }; };
  const lists = [
    Array.isArray(creators) && creators.length > 1 ? { names: creators.flatMap((c) => { const all = namesInList(c); return all.length === 1 ? all : []; }), whole: true } : list(Array.isArray(creators) ? (creators[0] ?? '') : (creators ?? '')),
    list(typeof info.Author === 'string' ? info.Author : ''),
  ];
  return lists.filter((l) => l.names.length > 0).sort((a, b) => b.names.length - a.names.length);
}

/** A sheet before the paper that says it was withdrawn and names its successor (NIST): nothing on it is about the paper. */
const NOTICE = /\bhas been withdrawn\b[\s\S]{0,400}\bsupersed/i;

/** A page about the publisher's archive, or one that sums the paper up beside its first page (Cell Press). */
const COVER = /\bhereby grants permission to make all its COVID-19|\bgraphical abstract\b[\s\S]*\bin brief\b/i;
/** Whether the paper begins on its second page, after a sheet that somebody put before it. */
function beginsLater(map: PageTextMap): boolean {
  const [a, b] = map.pages;
  if (!a || !b) return false;
  if (a.text.length < 3000 && NOTICE.test(a.text)) return true;
  if (b.text.length < 1500) return false;
  return (a.text.length < 3000 && COVER.test(a.text)) || (a.text.length > 0 && a.text.length < 200 && !DOI_HERE.test(a.text) && rowsOf(a).length < 6);
}
const DOI_HERE = /\b10\.\d{4,9}\//;

export function detectMetadata(info: Embedded, whole: PageTextMap): DetectedMetadata {
  const map = beginsLater(whole) ? { ...whole, pages: whole.pages.slice(1) } : whole;
  const page = map.pages[0];
  const rows = page ? rowsOf(page) : [];
  const own = ownBeginning(map, 2);
  const front = page ? own.slice(0, page.text.length) : '';
  const first = [front, own.slice(front.length)].filter((t) => t.trim());
  const unsure: DetectedMetadata['unsure'] = {};

  // The title: what the file names counts where the page shows it; otherwise what the page prints large.
  const named = [info.xmp?.['dc:title'], info.Title].map((t) => usableTitle(Array.isArray(t) ? t[0] : t)).filter((t) => t !== null);
  const large = page ? titleOnPage(rows, page.view) : null;
  const body = bodySize(rows);
  const plainOne = large || !page ? undefined : (unmarkedTitle(rows) ?? plainTitles(rows, page.view).find((b) => authorsOnPage(rows, b, body)?.sure));
  const printed = large ?? (plainOne ? { text: joinRows(plainOne), rows: plainOne, sure: true } : null);
  let title: string | null = null;
  let titleSource: DetectedMetadata['titleSource'] = null;
  let at: Row[] = printed?.rows ?? [];
  for (const t of named) {
    const held = rowsHolding(rows, t);
    if (!held) continue;
    [title, titleSource, at] = [t, 'info', held];
    break;
  }
  // The page is the witness; the file only says what its print lost.
  const close = title || !printed ? undefined : named.find((t) => nearlyPrinted(t, printed.text));
  if (close) [title, titleSource] = [close, 'info'];
  if (!title && printed) {
    // A short one is believed when a certain list of people stands right below it.
    const below = printed.sure || printed.text.split(' ').length >= 3 ? null : authorsOnPage(rows, printed.rows, body);
    if (printed.sure || printed.text.split(' ').length >= 3 || (below?.sure && below.names.length > 1)) [title, titleSource] = [printed.text, 'page'];
    else unsure.title = printed.text;
  }
  // Also of a scan, whose pages show nothing to compare with: what only the file says is offered (REQ-LIB-10, M52-01).
  if (!title && named[0]) unsure.title ??= named[0];

  const onPage = at.length ? authorsOnPage(rows, at, body) : null;
  const shown = rows.map((r) => unmarked(r.text)).join('\n');
  const embedded = embeddedAuthors(info);
  const inFile = embedded.find((l) => l.whole && allShown(l.names, shown))?.names ?? null;
  let authors: Name[] = [];
  let authorsSource: DetectedMetadata['authorsSource'] = null;
  if (onPage && inFile && samePeople(onPage.names, inFile)) {
    // Two witnesses. The fuller given names are taken.
    authors = onPage.names.map((n, i) => (inFile[i]!.given.length > n.given.length ? inFile[i]! : n));
    authorsSource = 'page';
  } else if (inFile && inFile.length > 1 && (!onPage || !onPage.sure || inFile.length >= onPage.names.length)) [authors, authorsSource] = [inFile, 'info'];
  else if (onPage?.sure) [authors, authorsSource] = [onPage.names, 'page'];
  else if (inFile && !onPage) [authors, authorsSource] = [inFile, 'info'];
  else if (onPage) unsure.authors = onPage.names;
  // Names that no page shows may be those of a computer's user (U-03).
  if (!authors.length && !unsure.authors && embedded[0]) unsure.authors = embedded[0].names;

  const stamp = ownArxiv(front);
  // The file's own DOI can be that of another paper: a template, or a volume it was cut from. The page is the witness.
  const told = embeddedDoi(info);
  const doi = told && showsDoi(first, told) ? told : ownDoi(first, rows, page);
  if (told && !doi) unsure.doi = told;
  const about = publicationOf({ first, rows, info, doi, arxiv: stamp });
  if (about.unshownVenue) unsure.venue = about.unshownVenue;
  // A template's sample title or author is no detail of the paper, taken or offered (REQ-LIB-02; review R4-1b-02).
  const left = [...(about.placeholders ?? [])];
  const sample = (field: 'title' | 'authors', value: string) => { const reason = placeholderReason(field, value); if (reason) left.push({ field, value, reason }); return !!reason; };
  if (title && sample('title', title)) [title, titleSource] = [null, null];
  if (unsure.title && sample('title', unsure.title)) delete unsure.title;
  const real = (names: Name[]) => names.filter((n) => !sample('authors', `${n.given} ${n.family}`.trim()));
  if (authors.length) { authors = real(authors); if (!authors.length) authorsSource = null; }
  if (unsure.authors) { const kept = real(unsure.authors); if (kept.length) unsure.authors = kept; else delete unsure.authors; }
  return {
    title, titleSource, authors, authorsSource, doi, arxivId: stamp?.id ?? null,
    year: about.year, venue: about.venue, volume: about.volume, number: about.number, pages: about.pages, entryType: about.entryType, status: about.status, unsure,
    ...(left.length ? { placeholders: left } : {}),
  };
}

export { arxivYear, nameWords, splitName };
