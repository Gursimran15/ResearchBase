/**
 * Values that a template prints before the authors fill them in (Run 4 W1, REQ-LIB-02, REQ-LIB-10). A value found here is
 * never taken as a detail of the paper and never counts as evidence of publication: it is left out and listed with the
 * reason (review R4-1b-02). Applied where details are read from a PDF (its page and its XMP: title, authors, venue, year,
 * volume, number, pages, DOI) and where references are checked before export; values
 * that come from Zotero, BibTeX, RIS or a lookup are kept as they come and listed by the citation check (review R4-1-07).
 */

export type PlaceholderField = 'title' | 'authors' | 'year' | 'venue' | 'volume' | 'number' | 'pages' | 'doi' | 'isbn' | 'publisher' | 'any';

interface Sample { re: RegExp; reason: string; fields?: readonly PlaceholderField[] }

/** Template samples and masks, with the reason shown to the person. */
const SAMPLES: readonly Sample[] = [
  // acmart: "Conference acronym 'XX, June 03–05, 2018, Woodstock, NY", "Woodstock '18: ACM Symposium on Neural Gaze Detection".
  { re: /\bconference acronym\b|\bacronym ['’‘]XX\b/i, reason: 'the acmart template’s sample conference (“Conference acronym ’XX”)' },
  { re: /\bWoodstock(?:,? NY| ['’‘]18)\b|\bNeural Gaze Detection\b/, reason: 'the acmart template’s sample venue (Woodstock, NY)' },
  { re: /\bmake sure to enter the correct conference title\b|\brights confirmation e-?mail\b/i, reason: 'the acmart template’s instruction for the conference title' },
  // The sample date as the template prints it, with its zeros: a real "June 3–5, 2018" stays a date (review R4-1-12).
  { re: /\bJune 03\s*[–-]\s*05,? 2018\b/, reason: 'the acmart template’s sample date (June 03–05, 2018)' },
  // Earlier acmart samples (2017 to 2022): "WOODSTOCK'97, El Paso, Texas USA", DOI 10.475/123_4, and 10.1145/1122445.1122456
  // with ISBN 978-1-4503-9999-9 (review R4-1-08).
  { re: /\bWOODSTOCK\s?['’‘]97\b|\bEl Paso, Texas USA\b/, reason: 'the acmart template’s sample venue (WOODSTOCK’97, El Paso)' },
  { re: /\b10\.475\/123_4\b|\b10\.1145\/1122445\.1122456\b/, reason: 'the acmart template’s sample DOI' },
  { re: /\b978-1-4503-9999-9\b|\b123-4567-24-567\b/, reason: 'the acmart template’s sample ISBN' },
  // ISBN and DOI masks.
  { re: /\b978-1-4503-X{4}-X\b|\bX{3,}-X\b/i, reason: 'a template’s ISBN mask (978-1-4503-XXXX-X)' },
  { re: /\b10\.\d{4,9}\/(?:X{4,}|n{4,}|0{6,})(?:\.(?:X{4,}|n{4,}|0{6,}))?\b/i, reason: 'a template’s DOI mask (XXXXXXX.XXXXXXX)' },
  { re: /^(?:X{4,}|n{4,})(?:\.(?:X{4,}|n{4,}))?$/i, reason: 'a template’s DOI mask (XXXXXXX.XXXXXXX)', fields: ['doi'] },
  // Year and volume masks: "YYYY", "YYYY(X)", "20XX", "XXXX".
  { re: /\bY{2,4}\b/, reason: 'a year mask (YYYY)' },
  { re: /\b(?:19|20)XX\b/, reason: 'a year mask (20XX)' },
  // X, XX and XXX are roman numerals as a volume or an issue; as a year or pages, a mask (review R4-1-12).
  { re: /^X{1,4}$/, reason: 'a mask of X', fields: ['year', 'pages'] },
  // A lone X stays the PoPETs mask of the issue in "YYYY(X)"; a volume ten is printed 10 there.
  { re: /^X$/, reason: 'a mask of X', fields: ['volume', 'number'] },
  { re: /^X{2,}\s*[–-]\s*X{2,}$|^x{4,}$/, reason: 'a mask of X for the pages', fields: ['pages', 'year', 'volume', 'number'] },
  { re: /\bX{4,}\b/, reason: 'a mask of X (XXXX)' },
  { re: /\bn{5,}\b/, reason: 'a mask of n (nnnnnnn)' },
  // "Vol. X, No. X" as the template prints it, also in capitals; never "No X-ray…" (review R4-1-12, R4-1b-06).
  { re: /\b(?:[Vv]ol|VOL)\.?\s*X(?![\w-])|\b(?:No|no|NO)\.\s*X(?![\w-])/, reason: 'a mask of X for the volume or issue' },
  // Words of instructions and of anonymous submissions.
  { re: /\btitle suppressed due to excessive length\b/i, reason: 'the LNCS template’s running head' },
  { re: /\b(?:anonymous|anonymi[sz]ed) (?:author\(?s?\)?|submission)\b|^anonymous$/i, reason: 'an anonymous submission' },
  // "Blind" is also a surname; "Double Blind" in the place of the authors is the review's form (review R4-1b-06).
  { re: /^(?:double|single)[- ]blind(?: (?:review|submission))?$/i, reason: 'an anonymous submission', fields: ['authors'] },
  { re: /\bsubmission (?:id|number|no\.?)\b|\bpaper #|\bpaper id\b/i, reason: 'a submission label, not a name' },
  { re: /^(?:first|second|third|fourth|corresponding) author$|^(?:firstname|first name) (?:lastname|last name|surname)$|\bgiven name surname\b|^author name$/i, reason: 'a template’s sample author', fields: ['authors'] },
  { re: /\(use style: [^)]*\)|^paper title$/i, reason: 'the IEEE template’s sample title (“Paper Title (use style: paper title)”)', fields: ['title'] },
  { re: /\bname of organi[sz]ation\b|\bdept\. name of\b/i, reason: 'the IEEE template’s sample affiliation' },
  { re: /^(?:TBD|TBA|TODO|tba|tbd)$|\[(?:to appear|venue|conference)\]/, reason: 'a value still to be filled in', fields: ['venue', 'year', 'volume', 'number', 'pages', 'publisher', 'doi', 'isbn'] },
];

/** Why a value is a template's placeholder, or null. */
export function placeholderReason(field: PlaceholderField, value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const v = String(value).trim();
  if (!v) return null;
  for (const s of SAMPLES) if ((!s.fields || s.fields.includes(field)) && s.re.test(v)) return s.reason;
  return null;
}

export const isPlaceholder = (field: PlaceholderField, value: string | number | null | undefined) => placeholderReason(field, value) !== null;

/** The year a template's sample prints (acmart: 2018), where the page carries that template's other samples. */
export function templateYears(text: string): Set<number> {
  const out = new Set<number>();
  if (/\bWoodstock(?:,? NY| ['’‘]18)\b|\bconference acronym\b|\bacronym ['’‘]XX\b|\b978-1-4503-X{4}-X\b|\bNeural Gaze Detection\b|\b10\.1145\/1122445\.1122456\b|\b978-1-4503-9999-9\b/i.test(text)) out.add(2018);
  if (/\bWOODSTOCK\s?['’‘]97\b|\bEl Paso, Texas USA\b|\b10\.475\/123_4\b/.test(text)) out.add(1997);
  return out;
}

/** Whether a line of the page carries a template's sample: nothing on it counts as a detail. */
export const templateLine = (line: string) => SAMPLES.some((s) => !s.fields && s.re.test(line));

/**
 * A volume or an issue as journals print them: digits, roman numerals, or a short label such as "4A", "S1", "Suppl 2".
 * Never a mask (YYYY, X), and never the template default "1" of a proceedings paper.
 */
export function usableVolume(value: string | null | undefined, entryType?: string | null): string | null {
  const v = (value ?? '').trim();
  if (!v || isPlaceholder('volume', v)) return null;
  if (!/^(?:\d{1,5}|[IVXLCDM]{2,8}|I|V|[A-Z]?\d{1,4}[A-Z]?|Suppl\.?\s?\d{0,3}|\d{1,4}\s?[–-]\s?\d{1,4})$/i.test(v)) return null;
  if (entryType === 'inproceedings' && v === '1') return null;
  return v;
}
