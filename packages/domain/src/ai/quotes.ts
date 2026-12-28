import { normalizeForMatch, type PageTextMap } from '../pdftext';
import { pieceAt, type ReadingPiece, type Span } from './pieces';

/** Signs that print alike. A changed letter, digit or sign still never matches (P1-6). */
const ALIKE: Record<string, string> = { '‘': "'", '’': "'", '‚': "'", '“': '"', '”': '"', '„': '"', '–': '-', '—': '-', '‐': '-', '‑': '-', '−': '-', '…': '...', 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl' };
/** Shorter words prove nothing. */
const LEAST = 8;

/** What models do around a quotation: quotation marks, and an ellipsis where they stopped. */
const bare = (q: string) => q.trim().replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, '').replace(/(^(…|\.{3})\s*|\s*(…|\.{3})$)/g, '').trim();

function folded(raw: string): { text: string; toRaw: number[] } {
  const { norm, toRaw } = normalizeForMatch(raw);
  let text = '';
  const at: number[] = [];
  for (let i = 0; i < norm.length; i++) {
    const as = ALIKE[norm[i]!] ?? norm[i]!;
    text += as;
    for (let k = 0; k < as.length; k++) at.push(toRaw[i]!);
  }
  at.push(raw.length);
  return { text, toRaw: at };
}

/** A part of a word, in any script: not only Latin letters without accents. */
const LETTER = /[\p{L}\p{N}_]/u;

/** Whether a place lies in these spans, also across two that meet. */
function covers(spans: readonly Span[], at: Span): boolean {
  let from = at.start;
  while (from < at.end) {
    const s = spans.find((x) => x.page === at.page && x.start <= from && x.end > from);
    if (!s) return false;
    from = s.end;
  }
  return true;
}

/** A quotation in a text that has no pages, such as a project's description: its own words there, or null (READ-PTHR-06). */
export function quoteIn(text: string, quote: string): string | null {
  const needle = folded(bare(quote)).text.trim();
  if (needle.length < LEAST) return null;
  const { text: t, toRaw } = folded(text);
  for (let i = t.indexOf(needle); i >= 0; i = t.indexOf(needle, i + 1)) {
    if ((LETTER.test(needle[0]!) && LETTER.test(t[i - 1] ?? '')) || (LETTER.test(needle.at(-1)!) && LETTER.test(t[i + needle.length] ?? ''))) continue;
    return text.slice(toRaw[i]!, toRaw[i + needle.length - 1]! + 1);
  }
  return null;
}

/** A text made ready once, for the many quotations of one answer. */
export class QuoteFinder {
  private readonly pages: { page: number; text: string; toRaw: number[]; raw: string }[];

  constructor(map: PageTextMap, private readonly pieces: readonly ReadingPiece[]) {
    this.pages = map.pages.map((p) => ({ page: p.page, raw: p.text, ...folded(p.text) }));
  }

  /** All of the paper's text. */
  text(): string {
    return this.pages.map((p) => p.raw).join('\n');
  }

  /**
   * The place of a quotation in the text that was sent: only when it is there exactly once (REQ-AI-06). What is returned
   * and shown is the paper's own text at that place, never the model's. A quotation from elsewhere does not count, also
   * not from the rest of a section around a selected passage or after a cut: the model cannot have read it there.
   * `first`: for what a reader typed. It may be short and stand more than once; its first place is one of them.
   */
  find(quote: string, sent: readonly Span[], which: 'only' | 'first' = 'only'): (Span & { text: string; pieceIds: string[] }) | null {
    const needle = folded(bare(quote)).text.trim();
    if (needle.length < (which === 'first' ? 1 : LEAST)) return null;
    let found: (Span & { text: string; pieceIds: string[] }) | null = null;
    for (const p of this.pages) {
      for (let i = p.text.indexOf(needle); i >= 0; i = p.text.indexOf(needle, i + 1)) {
        // Whole words: "not" in "nothing" is not the paper's word.
        if (LETTER.test(needle[0]!) && LETTER.test(p.text[i - 1] ?? '')) continue;
        if (LETTER.test(needle.at(-1)!) && LETTER.test(p.text[i + needle.length] ?? '')) continue;
        const start = p.toRaw[i]!;
        const end = p.toRaw[i + needle.length - 1]! + 1;
        if (!covers(sent, { page: p.page, start, end })) continue;
        const ids = new Set<string>();
        for (let k = start; k < end; k++) ids.add(pieceAt(this.pieces, p.page, k)?.id ?? '');
        if (found) return null;
        found = { page: p.page, start, end, text: p.raw.slice(start, end), pieceIds: [...ids] };
        if (which === 'first') return found;
      }
    }
    return found;
  }
}
