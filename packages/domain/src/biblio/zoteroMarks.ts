import { pageBlockId } from '../pdfdocument';
import { anchorFromRange, findOnPage, pagePieceId, type PageText, type PageTextMap } from '../pdftext';
import type { Id, RegionAnchor, TextAnchor } from '../types';
import type { ZoteroItemData } from './zotero';

/**
 * Zotero's annotations as notes on their place in the PDF (ADR 0042). Zotero gives rectangles in the page's own
 * coordinates and the marked words as it read them; the place here is a range of the text that ResearchBase read.
 */
type Box = readonly [number, number, number, number];
export const MARK_TYPES = ['highlight', 'underline', 'note', 'text', 'image', 'ink'] as const;
export type MarkType = (typeof MARK_TYPES)[number];
export interface ZoteroMark {
  key: string;
  type: MarkType;
  text: string;
  comment: string;
  /** `#rrggbb`, or null. */
  colour: string | null;
  /** 1-based. */
  page: number;
  rects: Box[];
  /** Who made it, in a library of a group. */
  author: string;
}

const MOST_RECTS = 2000;
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 1e6;
const box = (r: unknown): Box | null => (Array.isArray(r) && r.length >= 4 && r.slice(0, 4).every(num) ? [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])] : null);

/** An annotation's content, or in words why it has no place in a PDF. */
export function markOf(d: ZoteroItemData): ZoteroMark | string {
  const type = MARK_TYPES.find((t) => t === d.annotationType);
  if (!type) return 'A kind of annotation that ResearchBase does not know.';
  let at: Record<string, unknown>;
  try { at = JSON.parse(d.annotationPosition ?? '') as Record<string, unknown>; } catch { return 'Zotero gives no place for it that can be read.'; }
  if (!at || typeof at !== 'object' || !num(at.pageIndex)) return 'It lies in a web page or an e-book, not in a PDF.';
  let rects = Array.isArray(at.rects) ? at.rects.slice(0, MOST_RECTS).map(box).filter((r) => r !== null) : [];
  if (!rects.length && Array.isArray(at.paths)) {
    const [xs, ys]: [number[], number[]] = [[], []];
    for (const p of at.paths.slice(0, MOST_RECTS)) if (Array.isArray(p)) p.slice(0, 20_000).forEach((v, i) => { if (num(v)) (i % 2 ? ys : xs).push(v); });
    if (xs.length && ys.length) {
      const ends = (v: number[]) => v.reduce<[number, number]>(([a, b], x) => [Math.min(a, x), Math.max(b, x)], [Infinity, -Infinity]);
      const [[x0, x1], [y0, y1]] = [ends(xs), ends(ys)];
      rects = [[x0, y0, x1, y1]];
    }
  }
  if (!rects.length || at.pageIndex < 0 || !Number.isInteger(at.pageIndex)) return 'Zotero gives no place for it that can be read.';
  return {
    key: d.key, type, text: (d.annotationText ?? '').trim(), comment: (d.annotationComment ?? '').trim(), colour: /^#[0-9a-f]{6}$/i.test(d.annotationColor ?? '') ? d.annotationColor!.toLowerCase() : null,
    page: at.pageIndex + 1, rects, author: (d.annotationAuthorName ?? '').trim(),
  };
}

/** The letters of a page that lie in these rectangles, from the first to the last; null when none do. */
export function rangeInRects(p: PageText, rects: readonly Box[]): { start: number; end: number } | null {
  let [start, end] = [Infinity, -1];
  for (const r of p.runs) {
    const n = r.e - r.s;
    if (!n || !(r.w > 0)) continue;
    const [a = 1, b = 0, , , x = 0, y = 0] = r.t;
    const length = Math.hypot(a, b) || 1;
    const [dx, dy] = [a / length, b / length];
    // The middle of the letters, a little above the line they stand on.
    const [mx, my] = [x - dy * r.h * 0.3, y + dx * r.h * 0.3];
    for (const [x0, y0, x1, y1] of rects) {
      const level = Math.abs(dx) >= Math.abs(dy);
      if (level ? my < y0 || my > y1 : mx < x0 || mx > x1) continue;
      const along = (level ? [(x0 - x) / dx, (x1 - x) / dx] : [(y0 - y) / dy, (y1 - y) / dy]).sort((p1, p2) => p1 - p2) as [number, number];
      const [from, to] = [Math.max(0, along[0]), Math.min(r.w, along[1])];
      if (to - from < Math.min(1, r.w / n / 2)) continue;
      start = Math.min(start, r.s + Math.round((from / r.w) * n));
      end = Math.max(end, r.s + Math.round((to / r.w) * n));
    }
  }
  if (end <= start) return null;
  // Letters differ in width, so the ends are guesses by a letter or two: they go to the ends of the words.
  const word = /[\p{L}\p{M}\p{N}]/u;
  while (start > 0 && word.test(p.text[start]!) && word.test(p.text[start - 1]!)) start--;
  while (end < p.text.length && word.test(p.text[end]!) && word.test(p.text[end - 1]!)) end++;
  while (start < end && /\s/.test(p.text[start]!)) start++;
  while (end > start && /\s/.test(p.text[end - 1]!)) end--;
  return end > start ? { start, end } : null;
}

const part = (v: number) => Math.max(0, Math.min(1, v));

/** A rectangle of the page's own coordinates as parts of the page as it is shown, from its upper left corner. */
export function shownRect(p: Pick<PageText, 'view' | 'rotate'>, rects: readonly Box[], least = 0.02): RegionAnchor['rect'] {
  const [vx = 0, vy = 0, vx1 = 612, vy1 = 792] = p.view;
  const [w, h] = [vx1 - vx || 1, vy1 - vy || 1];
  const turn = (((p.rotate % 360) + 360) % 360);
  const at = (x: number, y: number): [number, number] => {
    const [u, v] = [(x - vx) / w, (y - vy) / h];
    return turn === 90 ? [v, u] : turn === 180 ? [1 - u, v] : turn === 270 ? [1 - v, 1 - u] : [u, 1 - v];
  };
  const corners = rects.flatMap(([x0, y0, x1, y1]) => [at(x0, y0), at(x1, y1)]);
  const [xs, ys] = [corners.map((c) => part(c[0])), corners.map((c) => part(c[1]))];
  const [x, y] = [Math.min(Math.min(...xs), 1 - least), Math.min(Math.min(...ys), 1 - least)];
  return { x, y, w: Math.min(1 - x, Math.max(least, Math.max(...xs) - x)), h: Math.min(1 - y, Math.max(least, Math.max(...ys) - y)) };
}

const QUOTED = 5000;

/** Where a mark stands in the text that was read; null when the PDF has no such page. */
export function placeMark(map: PageTextMap, versionId: Id, m: ZoteroMark): TextAnchor | RegionAnchor | null {
  const p = map.pages[m.page - 1];
  if (!p) return null;
  if (m.type === 'highlight' || m.type === 'underline') {
    const there = rangeInRects(p, m.rects);
    const middle = there ? (there.start + there.end) / 2 : 0;
    // The words as Zotero read them say where the mark ends; the rectangles say which of several places is meant.
    const said = m.text ? findOnPage(map, m.page, m.text) : [];
    const word = said.sort((a, b) => Math.abs((a.start + a.end) / 2 - middle) - Math.abs((b.start + b.end) / 2 - middle))[0];
    const at = word && (!there || (word.start < there.end && word.end > there.start)) ? word : there ?? word;
    if (at && at.end - at.start <= QUOTED) return anchorFromRange(map, versionId, m.page, at.start, at.end);
  }
  return { versionId, pieceId: pagePieceId(m.page), figureId: pageBlockId(m.page), page: m.page, rect: shownRect(p, m.rects) };
}

/** What the note says: the comment, with what would otherwise be lost. */
export function markBody(m: ZoteroMark, placed: TextAnchor | RegionAnchor): string {
  const parts = [m.author ? `${m.author}:` : '', m.comment];
  if ('rect' in placed && m.text) parts.push(m.type === 'highlight' || m.type === 'underline' ? `“${m.text}”` : m.text);
  if (m.type === 'ink') parts.push('(A drawing in Zotero. Only its place is marked here.)');
  return parts.filter(Boolean).join(m.author && m.comment ? ' ' : '\n').slice(0, 20_000);
}
