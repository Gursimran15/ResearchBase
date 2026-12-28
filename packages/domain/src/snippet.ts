import { MATCH_END, MATCH_START } from './client';

/**
 * Search snippets built from the stored text of the papers a search returned (review M2-02). SQLite's `snippet()`
 * computed in the ranked query cost a snippet for every match, and in a separate query per row it was slower still,
 * so the core ranks identifiers alone and builds the few snippets it returns here.
 *
 * Matching follows the search index's tokenizer (`unicode61 remove_diacritics 2`): words of letters and digits,
 * case and diacritics ignored; every query word must start a word of the text, and all but the last must match a
 * whole word (the last is a prefix, as in `ftsQuery`).
 */

// Final sigma is read as sigma: lowering a whole word gives "ς" at its end, one character at a time "σ".
const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface QueryTerm {
  text: string;
  prefix: boolean;
}

/** The query words as the index sees them; the same split as `ftsQuery`. */
export function queryTerms(text: string): QueryTerm[] {
  const words = text.normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 16);
  return words.map((w, i) => ({ text: fold(w), prefix: i === words.length - 1 })).filter((t) => t.text);
}

/** One expression for all terms: whole words, and the prefix term followed by the rest of its word. */
function termPattern(terms: readonly QueryTerm[]): RegExp {
  const whole = terms.filter((t) => !t.prefix).map((t) => escape(t.text));
  const prefix = terms.filter((t) => t.prefix).map((t) => `${escape(t.text)}[\\p{L}\\p{N}]*`);
  const alts = [...(whole.length ? [`(?:${whole.join('|')})(?![\\p{L}\\p{N}])`] : []), ...prefix];
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alts.join('|')})`, 'gu');
}

/** A letter, a digit, or a combining mark (which continues the letter before it: review M4-04). */
const WORD = /[\p{L}\p{N}\p{M}]/u;
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;
/** Length in code units of the character that ends at i, and of the one that starts at i (surrogate pairs count 2). */
const lenBefore = (s: string, i: number) => (i >= 2 && isLow(s.charCodeAt(i - 1)) && isHigh(s.charCodeAt(i - 2)) ? 2 : 1);
const lenAt = (s: string, i: number) => (isHigh(s.charCodeAt(i)) && isLow(s.charCodeAt(i + 1)) ? 2 : 1);
const wordBefore = (s: string, i: number) => i > 0 && WORD.test(s.slice(i - lenBefore(s, i), i));
const wordAt = (s: string, i: number) => i < s.length && WORD.test(s.slice(i, i + lenAt(s, i)));
/** Moves i off the middle of a surrogate pair, backwards or forwards. */
const whole = (s: string, i: number, dir: -1 | 1) => (i > 0 && i < s.length && isLow(s.charCodeAt(i)) && isHigh(s.charCodeAt(i - 1)) ? i + dir : i);

/** Folded non-ASCII characters: a text uses few distinct ones, and normalize is the slow part of folding. */
const FOLDED_CHAR = new Map<string, string>();

/**
 * A folded copy of s[from, to) and the position in s of each folded character. Runs of ASCII are lower-cased whole
 * and map one to one; only other characters are folded one by one (review M3-02: folding a 200 KB field character by
 * character, with a position per character, cost more than the search itself).
 */
function folded(s: string, from = 0, to = s.length): { text: string; at: (i: number) => number } {
  const parts: string[] = [];
  // Segments: folded start, raw start, and whether the segment maps one to one (an ASCII run).
  const segF: number[] = [];
  const segR: number[] = [];
  const segId: boolean[] = [];
  let len = 0;
  // eslint-disable-next-line no-control-regex
  const nonAscii = /[^\x00-\x7f]/g;
  for (let i = from; i < to; ) {
    nonAscii.lastIndex = i;
    const m = nonAscii.exec(s);
    const next = m && m.index < to ? m.index : to;
    if (next > i) {
      segF.push(len); segR.push(i); segId.push(true);
      const run = s.slice(i, next).toLowerCase();
      parts.push(run);
      len += run.length;
      i = next;
      continue;
    }
    const ch = s.slice(i, i + lenAt(s, i));
    let f = FOLDED_CHAR.get(ch);
    if (f === undefined) {
      f = fold(ch);
      if (FOLDED_CHAR.size < 8192) FOLDED_CHAR.set(ch, f);
    }
    segF.push(len); segR.push(i); segId.push(false);
    parts.push(f);
    len += f.length;
    i += ch.length;
  }
  const at = (k: number) => {
    if (k >= len) return to;
    let lo = 0;
    let hi = segF.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segF[mid]! <= k) lo = mid; else hi = mid - 1;
    }
    return segId[lo] ? segR[lo]! + (k - segF[lo]!) : segR[lo]!;
  };
  return { text: parts.join(''), at };
}

/** Folded text is searched in windows of about this many characters, ending between words, so a search stops early. */
const WINDOW = 4096;

/**
 * The raw position of the first match in s, or -1. Each window is first folded whole, natively, only to see whether
 * it matches; the window that does is folded again with positions. Folding the whole string gives the same text as
 * folding each character (marks are dropped, and final sigma is read as sigma).
 */
function firstMatch(s: string, re: RegExp): number {
  for (let from = 0; from < s.length; ) {
    let to = whole(s, Math.min(s.length, from + WINDOW), 1);
    while (wordAt(s, to)) to += lenAt(s, to);
    const w = s.slice(from, to);
    re.lastIndex = 0;
    if (!re.test(fold(w))) { from = to; continue; }
    const f = folded(s, from, to);
    re.lastIndex = 0;
    const m = re.exec(f.text);
    if (m) return f.at(m.index);
    from = to;
  }
  return -1;
}

/** Ranges [start, end) of `s` that match a term, from the first on, stopping after `until` (a position in `s`). */
export function matchRanges(s: string, terms: readonly QueryTerm[], until = Infinity): [number, number][] {
  if (!terms.length || !s) return [];
  const f = folded(s);
  const re = termPattern(terms);
  const out: [number, number][] = [];
  for (let m = re.exec(f.text); m; m = re.exec(f.text)) {
    const a = f.at(m.index);
    if (a > until) break;
    out.push([a, f.at(m.index + m[0].length)]);
  }
  return out;
}

/**
 * A snippet of about `width` characters around the first match in the first field that has one, with every match in
 * it between MATCH_START and MATCH_END; null when no field matches. Fields come in order of preference. The field is
 * folded only up to its first match, and then only the snippet's own range again.
 */
export function buildSnippet(fields: readonly string[], terms: readonly QueryTerm[], width = 120): string | null {
  if (!terms.length) return null;
  const re = termPattern(terms);
  for (const raw of fields) {
    if (!raw) continue;
    const first = firstMatch(raw, re);
    if (first < 0) continue;
    let start = whole(raw, Math.max(0, first - Math.floor(width / 3)), -1);
    let end = whole(raw, Math.min(raw.length, start + width), 1);
    // Snap to word boundaries so that no word, and no character, is cut.
    while (wordBefore(raw, start)) start -= lenBefore(raw, start);
    while (wordAt(raw, end)) end += lenAt(raw, end);
    const f = folded(raw, start, end);
    let out = start > 0 ? '…' : '';
    let pos = start;
    re.lastIndex = 0;
    for (let m = re.exec(f.text); m; m = re.exec(f.text)) {
      const a = f.at(m.index);
      const b = f.at(m.index + m[0].length);
      out += clean(raw.slice(pos, a)) + MATCH_START + clean(raw.slice(a, b)) + MATCH_END;
      pos = b;
    }
    out += clean(raw.slice(pos, end)) + (end < raw.length ? '…' : '');
    return out;
  }
  return null;
}

/** Text of a snippet: whitespace collapsed, and never the match delimiters themselves. */
const clean = (s: string) => s.replace(/[\uE000\uE001]/g, '').replace(/\s+/g, ' ');
