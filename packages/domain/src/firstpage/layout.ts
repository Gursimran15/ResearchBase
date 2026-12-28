import type { PageText } from '../pdftext';

/**
 * The lines of a page as one sees them, from the pieces of text with their positions: pieces on one height form a row, a
 * wide gap divides a row into segments (columns, authors side by side), and small raised signs (footnote marks) stand
 * between `MARK` and `UNMARK`, so that they are never read as part of a name.
 */
export interface Segment { text: string; x0: number; x1: number }
export interface Row { y: number; size: number; x0: number; x1: number; segments: Segment[]; text: string }

export const MARK = '\uE000';
export const UNMARK = '\uE001';
const MARKS = /\uE000[^\uE001]*\uE001/g;
export const unmarked = (s: string) => s.replace(MARKS, ' ').replace(/\s+/g, ' ').trim();

interface Piece { text: string; x0: number; x1: number; y: number; size: number; at: number; mark?: boolean }

const ACCENT: Record<string, string> = { '´': '\u0301', '`': '\u0300', 'ˆ': '\u0302', '˜': '\u0303', '¨': '\u0308', '¸': '\u0327', 'ˇ': '\u030C', '˘': '\u0306', '˚': '\u030A', '˙': '\u0307', '˝': '\u030B', '¯': '\u0304', '˛': '\u0328' };
/** The same accents in TeX's old fonts, where a file does not say what its signs mean. */
const OLD_FONT: Record<string, string> = { '\u0012': '\u0300', '\u0013': '\u0301', '\u0014': '\u030C', '\u0015': '\u0306', '\u0016': '\u0304', '\u0017': '\u030A', '\u007F': '\u0308' };
const BEFORE = /([´`ˆ˜¨ˇ˘˚˙˝¯])\s?([A-Za-zıȷ])/g;
const AFTER = /([A-Za-z])\s?([¸˛])/g;
/**
 * Other typesetters print the accent behind its letter: "Mu¨ller", "Ve´lez", "Malave´". It belongs to the letter before where
 * none follows, where the next one takes no such accent, or where the two together are all but unknown.
 */
const BEHIND = /([A-Za-z])([´¨ˇ])(?=([^A-Za-zıȷ\s]|\s*$|[A-Za-z]))/g;
const behind = (m: string, l: string, a: string, next: string) => {
  const known = (l + ACCENT[a]!).normalize('NFC');
  if (known.length > 1) return m;
  const other = /[A-Za-z]/.test(next);
  return !other || (a === '¨' && !/[aeiouyAEIOUY]/.test(next)) || (a === '´' && /[aeiou]/i.test(l) && /[lrvdbmgtkhpj]/.test(next)) || (a === 'ˇ' && /[csz]/i.test(l) && /[aeiou]/.test(next)) ? known : m;
};
const LIGATURE: Record<string, string> = { ﬀ: 'ff', ﬁ: 'fi', ﬂ: 'fl', ﬃ: 'ffi', ﬄ: 'ffl', ﬅ: 'st', ﬆ: 'st' };

/** Letters as they are meant: TeX prints an accent as a sign of its own before its letter, and some letters joined. */
export function letters(s: string): string {
  return s
    .replace(/[ﬀ-ﬆ]/g, (c) => LIGATURE[c] ?? c)
    // eslint-disable-next-line no-control-regex
    .replace(/([\u0012-\u0017\u007F])\s?([A-Za-zıȷ])/g, (_m, a: string, l: string) => (l === 'ı' ? 'i' : l === 'ȷ' ? 'j' : l) + OLD_FONT[a]!)
    .replace(BEHIND, behind)
    .replace(BEFORE, (_m, a: string, l: string) => (l === 'ı' ? 'i' : l === 'ȷ' ? 'j' : l) + ACCENT[a]!)
    .replace(AFTER, (_m, l: string, a: string) => l + ACCENT[a]!)
    .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    .normalize('NFC');
}

/** A gap wider than this many times the size of the letters divides a row. */
const GAP = 1.1;

export function rowsOf(p: PageText): Row[] {
  const pieces: Piece[] = [];
  p.runs.forEach((r, at) => {
    const text = p.text.slice(r.s, r.e);
    const size = Math.hypot(r.t[2] ?? 0, r.t[3] ?? 0);
    // What stands on its side (the stamp of arXiv, a download notice) is no line of the page.
    if (!text.trim() || size < 1 || Math.abs(r.t[1] ?? 0) > size * 0.1) return;
    const x0 = r.t[4] ?? 0;
    pieces.push({ text, x0, x1: x0 + r.w, y: r.t[5] ?? 0, size, at });
  });
  // The larger first: a small raised sign then finds the line it belongs to.
  const groups: { y: number; size: number; pieces: Piece[] }[] = [];
  const near = (g: { pieces: Piece[]; size: number }, q: Piece) => g.pieces.some((a) => q.x0 < a.x1 + g.size * 0.6 && q.x1 > a.x0 - g.size * 0.6);
  for (const q of [...pieces].sort((a, b) => b.size - a.size || a.at - b.at)) {
    let home = groups.find((g) => Math.abs(g.y - q.y) <= g.size * 0.2 && q.size > g.size * 0.6);
    if (!home && q.text.trim().length <= 24) {
      home = groups.find((g) => q.size <= g.size * 0.85 && q.y - g.y > -g.size * 0.35 && q.y - g.y < g.size * 0.75 && near(g, q));
      if (home) q.mark = true;
    }
    // A sign of the same height, not raised but small ("*" or a figure in many journals).
    if (home) home.pieces.push(q);
    else groups.push({ y: q.y, size: q.size, pieces: [q] });
  }
  const rows = groups.map((g): Row => {
    const size = weighted(g.pieces.filter((q) => !q.mark));
    // In the order of the file as long as it goes to the right: an accent stands a little behind its letter.
    const chunks: Piece[][] = [];
    for (const q of g.pieces.sort((a, b) => a.at - b.at)) {
      const open = chunks.at(-1);
      const before = open?.at(-1);
      if (before && q.x0 >= before.x0 - size * 0.4 && q.x0 - before.x1 < size * 3) open!.push(q);
      else chunks.push([q]);
    }
    const ordered = chunks.sort((a, b) => a[0]!.x0 - b[0]!.x0).flat();
    const segments: Segment[] = [];
    let end = -Infinity;
    for (const q of ordered) {
      const text = q.mark && /[^\s.,]/.test(q.text) ? `${MARK}${q.text.trim()}${UNMARK}` : q.text;
      const s = segments.at(-1);
      if (s && q.x0 - end <= size * GAP) {
        const space = q.x0 - end > size * 0.14 && !/\s$/.test(s.text) && !/^\s/.test(text);
        s.text += (space ? ' ' : '') + text;
        s.x1 = Math.max(s.x1, q.x1);
      } else segments.push({ text, x0: q.x0, x1: q.x1 });
      end = Math.max(end === -Infinity ? q.x1 : end, q.x1);
    }
    for (const s of segments) s.text = letters(s.text).replace(/\s+/g, ' ').trim();
    const some = segments.filter((s) => s.text);
    return { y: g.y, size, x0: Math.min(...some.map((s) => s.x0)), x1: Math.max(...some.map((s) => s.x1)), segments: some, text: some.map((s) => s.text).join('   ') };
  });
  return rows.filter((r) => r.segments.length).sort((a, b) => b.y - a.y || a.x0 - b.x0);
}

/** The size most of the letters have. */
function weighted(pieces: readonly { size: number; text: string }[]): number {
  const by = new Map<number, number>();
  for (const q of pieces) {
    const k = Math.round(q.size * 10) / 10;
    by.set(k, (by.get(k) ?? 0) + q.text.trim().length);
  }
  return [...by].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 0;
}

/** The size of the running text of a page. A cover has hardly any, and most of its letters are the title's. */
export const bodySize = (rows: readonly Row[]) => (rows.length < 25 ? Math.min(weighted(rows), 12) : weighted(rows));
