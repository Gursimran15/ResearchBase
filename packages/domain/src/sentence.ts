/**
 * The sentence around a passage of text (B-42): from just after the previous sentence's end, or the start of the
 * text, to the end of the sentence the passage ends in, or the end of the text. A sentence ends at `.`, `!` or `?`
 * (with any closing quotation marks or brackets) followed by white space, or at a blank line. Common abbreviations
 * ("e.g.", "Fig.") and decimal numbers do not end one; "et al." and "etc." end one when a capital letter follows.
 * Surrounding white space is left out.
 *
 * Known limits (K-60): a single capital ("vitamin C.", "Appendix A.") is taken for an initial and does not end a
 * sentence; on a PDF page, where lines are joined by single line breaks, a heading without a full stop joins the
 * sentence below it, and a sentence stops at the page's end.
 */
const ABBREVIATION = /(?:\b(?:[Ee]\.g|[Ii]\.e|cf|vs|al|etc|Fig|Figs|Eq|Eqs|Sec|Ref|Refs|Tab|No|Vol|pp|approx|resp|Dr|Mr|Ms|Prof|St)|\b[A-Z])\.$/;
/** Abbreviations that also end sentences: they do when the next word starts with a capital letter (review M18-05). */
const MAY_END = /\b(?:al|etc)\.$/;

function endsSentence(text: string, i: number): number | null {
  // i is the index of a candidate terminator; returns the index just after it (and its closing marks), or null.
  const c = text[i]!;
  if (c === '\n' && text[i + 1] === '\n') return i;
  if (c !== '.' && c !== '!' && c !== '?') return null;
  let j = i + 1;
  while (j < text.length && /["'”’)\]]/.test(text[j]!)) j++;
  if (j < text.length && !/\s/.test(text[j]!)) return null;
  if (c === '.') {
    const before = text.slice(Math.max(0, i - 8), i + 1);
    if (ABBREVIATION.test(before) && !(MAY_END.test(before) && /^\s+\p{Lu}/u.test(text.slice(j, j + 8)))) return null;
  }
  return j;
}

export function sentenceAround(text: string, start: number, end: number): { start: number; end: number } {
  const s0 = Math.max(0, Math.min(start, text.length));
  const e0 = Math.max(s0, Math.min(end, text.length));
  let s = 0;
  for (let i = s0 - 1; i >= 0; i--) {
    const after = endsSentence(text, i);
    if (after !== null && after <= s0) {
      s = after;
      break;
    }
  }
  let e = text.length;
  // The sentence ends at the first end at or after the passage's last character; a passage that ends in closing
  // marks after its full stop ends there (review M18-05).
  let from = Math.max(s0, e0 - 1);
  while (from > s0 && /["'”’)\]]/.test(text[from]!)) from--;
  for (let i = from; i < text.length; i++) {
    const after = endsSentence(text, i);
    if (after !== null) {
      e = text[i] === '\n' ? i : after;
      break;
    }
  }
  while (s < e && /\s/.test(text[s]!)) s++;
  while (e > s && /\s/.test(text[e - 1]!)) e--;
  return { start: s, end: e };
}
