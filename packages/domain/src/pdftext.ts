import type { Id, TextAnchor } from './types';

/**
 * The versioned page text map of a PDF (D-24; FEASIBILITY E1; ADR 0008).
 *
 * The renderer and the extractor both build it from PDF.js text content with
 * the same pinned library, the same options and the rule below, so one text
 * representation holds for display, anchors, search and quotation checks.
 *
 * Rule `rb-text-1`: take the text items in PDF.js order (marked-content entries
 * have no `str` and are skipped); append each item's `str` unchanged; append
 * `\n` after an item whose `hasEOL` is set. PDF.js's own Unicode normalization
 * stays on (ligatures, special spaces, presentation forms); it does not touch
 * superscripts, signs or negation.
 *
 * The text layer PDF.js draws holds one span per item in the same order
 * (`TextLayer.textDivs[i]` is item i), so a character offset in the page text
 * and a position in the drawn layer convert into each other exactly.
 */
export const TEXT_RULE = 'rb-text-1';
export const PAGE_TEXT_SCHEMA = 1;
export const CONTEXT_CHARS = 32;

/** The fields of a PDF.js `TextItem` the rule reads. */
export interface PdfTextItem {
  str: string;
  dir: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

/** One text item: its range in the page text and its geometry in PDF user space. */
export interface TextRun {
  /** Start and end offsets of the item's `str` in the page text. */
  s: number;
  e: number;
  /** PDF.js transform [a, b, c, d, e, f], rounded to 1/1000. */
  t: number[];
  w: number;
  h: number;
  eol: boolean;
  dir: string;
}

export interface PageText {
  /** 1-based page number. */
  page: number;
  /** The page's view box [x0, y0, x1, y1] and rotation in degrees. */
  view: number[];
  rotate: number;
  text: string;
  runs: TextRun[];
}

export interface PageTextMap {
  schema: typeof PAGE_TEXT_SCHEMA;
  rule: typeof TEXT_RULE;
  extractor: { library: 'pdfjs-dist'; version: string };
  pageCount: number;
  pages: PageText[];
  /** Set when extraction stopped early (page, size or time limit); later pages have no text. */
  truncated?: { reason: string; afterPage: number };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function buildPageText(page: number, view: number[], rotate: number, items: readonly PdfTextItem[]): PageText {
  let text = '';
  const runs: TextRun[] = [];
  for (const it of items) {
    const s = text.length;
    text += it.str;
    runs.push({ s, e: text.length, t: it.transform.map(r3), w: r3(it.width), h: r3(it.height), eol: it.hasEOL, dir: it.dir });
    if (it.hasEOL) text += '\n';
  }
  return { page, view: view.map(r3), rotate, text, runs };
}

/** The page offset of a position inside item `item` (0-based) at `offset` characters into its `str`. */
export function offsetInPage(p: PageText, item: number, offset: number): number {
  const run = p.runs[item];
  if (!run) throw new RangeError(`no item ${item} on page ${p.page}`);
  return run.s + Math.max(0, Math.min(offset, run.e - run.s));
}

/**
 * The item and the offset inside its `str` for a page offset, as the layer
 * shows it. Line breaks and empty items are not drawn, so a range start moves
 * forward to the first drawn character at or after it, and a range end moves
 * back to the last drawn character before it.
 */
export function itemAt(p: PageText, offset: number, side: 'start' | 'end'): { item: number; offset: number } | null {
  const runs = p.runs;
  if (side === 'start') {
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]!;
      if (r.e > r.s && r.e > offset) return { item: i, offset: Math.max(0, offset - r.s) };
    }
    return null;
  }
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i]!;
    if (r.e > r.s && r.s < offset) return { item: i, offset: Math.min(offset, r.e) - r.s };
  }
  return null;
}

/** Stable piece ID for a PDF page; pages are the reading pieces until section detection exists. */
export const pagePieceId = (page: number): Id => `page-${page}`;
export const pageOfPiece = (pieceId: Id): number | null => {
  const m = /^page-(\d+)$/.exec(pieceId);
  return m ? Number(m[1]) : null;
};

export function anchorFromRange(map: PageTextMap, versionId: Id, page: number, start: number, end: number): TextAnchor {
  const p = map.pages[page - 1];
  if (!p) throw new RangeError(`no page ${page}`);
  if (!(start >= 0 && end > start && end <= p.text.length)) throw new RangeError(`bad range ${start}-${end} on page ${page}`);
  return {
    versionId,
    pieceId: pagePieceId(page),
    page,
    start,
    end,
    quote: p.text.slice(start, end),
    prefix: p.text.slice(Math.max(0, start - CONTEXT_CHARS), start),
    suffix: p.text.slice(end, end + CONTEXT_CHARS),
  };
}

/**
 * Text prepared for matching, with a map back to raw offsets. Line breaks and
 * runs of white space become one space; a hyphen at a line end before a
 * lower-case letter is joined (before any other letter the hyphen stays and
 * only the break goes); soft hyphens disappear. Letters, digits, signs,
 * superscripts and case are kept, so a changed sign or a dropped "not" never
 * matches (P1-6).
 */
export function normalizeForMatch(raw: string): { norm: string; toRaw: number[] } {
  let norm = '';
  const toRaw: number[] = [];
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === '\u00ad') {
      i++;
      continue;
    }
    if ((ch === '-' || ch === '\u2010') && raw[i + 1] === '\n' && /\S/u.test(raw[i + 2] ?? '')) {
      if (/\p{Ll}/u.test(raw[i + 2]!)) {
        // Hyphenation: the word continues on the next line.
        i += 2;
        continue;
      }
      // A compound hyphen at a line end: keep the hyphen, drop the break.
      norm += ch;
      toRaw.push(i);
      i += 2;
      continue;
    }
    if (/\s/u.test(ch)) {
      let j = i;
      while (j < raw.length && /\s/u.test(raw[j]!)) j++;
      if (norm.length > 0 && !norm.endsWith(' ')) {
        norm += ' ';
        toRaw.push(i);
      }
      i = j;
      continue;
    }
    norm += ch;
    toRaw.push(i);
    i++;
  }
  toRaw.push(raw.length);
  return { norm, toRaw };
}

function normQuote(s: string): string {
  return normalizeForMatch(s).norm.trim();
}

/** Whether two quotations are the same passage, as placing compares them (white space and ligatures aside). */
export function sameQuotation(a: string, b: string): boolean {
  return normQuote(a) === normQuote(b);
}

export type Relocation =
  /** Where it was made, or (`confirmed`) where the reader confirmed it in this version (B-43, review M18-03). */
  | { status: 'exact'; page: number; start: number; end: number; confirmed?: true }
  /**
   * Found once, at another place or in another version. The stored anchor is not changed until the reader confirms
   * (P1-6); meanwhile the reader draws it flagged as not confirmed (K-61).
   */
  | { status: 'moved'; page: number; start: number; end: number }
  /**
   * Found several times: the reader may choose one (B-43). `places` holds at most `AMBIGUOUS_PLACES` of them, those
   * whose context matches the note's best first, each group in document order (review M18-03).
   */
  | { status: 'ambiguous'; count: number; places: Place[] }
  | { status: 'missing' };

export interface Place {
  page: number;
  start: number;
  end: number;
}

/** How many places of an ambiguous quotation are offered to choose from. */
export const AMBIGUOUS_PLACES = 20;

interface Hit {
  page: number;
  start: number;
  end: number;
  context: number;
}

/**
 * Each page's normalized text, computed once per map: placing many notes, or verifying many quotations, then costs
 * one search per page and note instead of one normalization per page and note (review M8-02).
 */
type Prepared = { page: number; norm: string; toRaw: Uint32Array };
const preparedPages = new WeakMap<PageTextMap, Prepared[]>();
/** Each page's normalized text and offsets, kept while the map is (4 bytes per character for the offsets; K-59). */
function prepared(map: PageTextMap): Prepared[] {
  let ps = preparedPages.get(map);
  if (!ps) {
    ps = map.pages.map((p) => {
      const { norm, toRaw } = normalizeForMatch(p.text);
      return { page: p.page, norm, toRaw: Uint32Array.from(toRaw) };
    });
    preparedPages.set(map, ps);
  }
  return ps;
}

/**
 * Every occurrence of a normalized quotation, in one pass that keeps only their number and the occurrences with the
 * best context (at most two: one is all a decision needs). A very short quotation in a long document has hundreds of
 * thousands of occurrences; listing them all, and spreading them into `Math.max`, could fail (review M9-08).
 */
function search(map: PageTextMap, nq: string, prefix: string, suffix: string): { count: number; best: Hit[]; bestContext: number; all: Place[] } {
  let count = 0;
  // The first places of each context score (0, 1 or 2 sides matching), so the list offered starts with the likeliest.
  const byContext: Place[][] = [[], [], []];
  let best: Hit[] = [];
  let bestContext = -1;
  const np = normQuote(prefix);
  const ns = normQuote(suffix);
  for (const p of prepared(map)) {
    const { norm, toRaw } = p;
    let from = 0;
    for (;;) {
      const at = norm.indexOf(nq, from);
      if (at < 0) break;
      const endN = at + nq.length;
      // Only as much text as the context can match: runs of white space are single spaces here (review M8-02).
      const before = norm.slice(Math.max(0, at - np.length - 2), at).trimEnd();
      const after = norm.slice(endN, endN + ns.length + 2).trimStart();
      const context = (np && before.endsWith(np) ? 1 : 0) + (ns && after.startsWith(ns) ? 1 : 0);
      count++;
      const hit = { page: p.page, start: toRaw[at]!, end: toRaw[endN - 1]! + 1, context };
      const bucket = byContext[context]!;
      if (bucket.length < AMBIGUOUS_PLACES) bucket.push({ page: hit.page, start: hit.start, end: hit.end });
      if (context > bestContext) { bestContext = context; best = [hit]; }
      else if (context === bestContext && best.length < 2) best.push(hit);
      from = at + 1;
    }
  }
  return { count, best, bestContext, all: [...byContext[2]!, ...byContext[1]!, ...byContext[0]!].slice(0, AMBIGUOUS_PLACES) };
}

/** Every place of some words on one page, white space and hyphens at line ends aside. */
export function findOnPage(map: PageTextMap, page: number, words: string): { start: number; end: number }[] {
  const [p, nq] = [prepared(map).find((x) => x.page === page), normQuote(words)];
  const out: { start: number; end: number }[] = [];
  if (p && nq) for (let at = p.norm.indexOf(nq); at >= 0 && out.length < 1000; at = p.norm.indexOf(nq, at + 1)) out.push({ start: p.toRaw[at]!, end: p.toRaw[at + nq.length - 1]! + 1 });
  return out;
}

/**
 * Place a stored anchor in a page text map. Same version, same characters at
 * the stored offsets: exact. Otherwise the quotation is searched in the whole
 * document; a single occurrence, or a single one with matching context, is
 * `moved` and needs the reader's confirmation; several are `ambiguous`; none is
 * `missing`. Nothing is moved silently.
 */
export function relocate(anchor: TextAnchor, map: PageTextMap, mapVersionId: Id): Relocation {
  const p = map.pages[anchor.page - 1];
  if (mapVersionId === anchor.versionId && p && p.text.slice(anchor.start, anchor.end) === anchor.quote) {
    return { status: 'exact', page: anchor.page, start: anchor.start, end: anchor.end };
  }
  const nq = normQuote(anchor.quote);
  if (!nq) return { status: 'missing' };
  const { count, best, bestContext, all } = search(map, nq, anchor.prefix, anchor.suffix);
  if (count === 0) return { status: 'missing' };
  const one = best[0]!;
  if (count === 1 || (bestContext > 0 && best.length === 1)) return { status: 'moved', page: one.page, start: one.start, end: one.end };
  return { status: 'ambiguous', count, places: all };
}

/**
 * Where a note is in a version (B-43): at the place the reader confirmed for that version, if any and still there;
 * otherwise where `relocate` finds its original anchor. A confirmed place is `exact`: it was checked by a person.
 */
export function placeNote(note: { anchor: TextAnchor; confirmedAnchors?: Record<Id, TextAnchor> }, map: PageTextMap, mapVersionId: Id): Relocation {
  const confirmed = note.confirmedAnchors?.[mapVersionId];
  if (confirmed && confirmed.versionId === mapVersionId) {
    const r = relocate(confirmed, map, mapVersionId);
    if (r.status === 'exact') return { ...r, confirmed: true };
  }
  return relocate(note.anchor, map, mapVersionId);
}

/**
 * Evidence verification (P1-6): a quotation counts only when it occurs exactly
 * once in the document after normalization. Returns its place, or null.
 */
export function verifyQuote(map: PageTextMap, quote: string): { page: number; start: number; end: number } | null {
  const nq = normQuote(quote);
  if (nq.length < 3) return null;
  const { count, best } = search(map, nq, '', '');
  return count === 1 ? { page: best[0]!.page, start: best[0]!.start, end: best[0]!.end } : null;
}

/** Whole-document plain text for the search index: pages separated by form feeds. */
export function documentText(map: PageTextMap): string {
  return map.pages.map((p) => p.text).join('\f');
}

/** Field-by-field comparison used by E1: identical text and runs, or the first difference. */
export function compareMaps(a: PageTextMap, b: PageTextMap): string | null {
  if (a.pageCount !== b.pageCount) return `page count ${a.pageCount} vs ${b.pageCount}`;
  if (a.pages.length !== b.pages.length) return `pages with text ${a.pages.length} vs ${b.pages.length}`;
  for (let i = 0; i < a.pages.length; i++) {
    const x = a.pages[i]!;
    const y = b.pages[i]!;
    if (x.text !== y.text) {
      let k = 0;
      while (k < x.text.length && x.text[k] === y.text[k]) k++;
      return `page ${x.page}: text differs at ${k}: ${JSON.stringify(x.text.slice(k, k + 20))} vs ${JSON.stringify(y.text.slice(k, k + 20))}`;
    }
    if (x.runs.length !== y.runs.length) return `page ${x.page}: ${x.runs.length} vs ${y.runs.length} items`;
    for (let j = 0; j < x.runs.length; j++) {
      const u = x.runs[j]!;
      const v = y.runs[j]!;
      if (u.s !== v.s || u.e !== v.e || u.eol !== v.eol || u.dir !== v.dir || u.w !== v.w || u.h !== v.h || u.t.join() !== v.t.join()) {
        return `page ${x.page} item ${j}: ${JSON.stringify(u)} vs ${JSON.stringify(v)}`;
      }
    }
    if (x.view.join() !== y.view.join() || x.rotate !== y.rotate) return `page ${x.page}: view or rotation differs`;
  }
  return null;
}
