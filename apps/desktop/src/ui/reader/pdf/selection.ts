import type { DocSelection, PageRect } from '../useSelection';
import { comparable, drawnLayers, offsetsOf, selectedLayerText } from './layer';

const pageOf = (n: Node | null): HTMLElement | null => {
  const el = n && (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement);
  return el?.closest<HTMLElement>('[data-pdf-page]') ?? null;
};

/** The part of a range that lies on one page's text layer. */
function clipTo(range: Range, layerEl: Element): Range {
  const r = range.cloneRange();
  const whole = document.createRange();
  whole.selectNodeContents(layerEl);
  if (r.compareBoundaryPoints(Range.START_TO_START, whole) < 0) r.setStart(whole.startContainer, whole.startOffset);
  if (r.compareBoundaryPoints(Range.END_TO_END, whole) > 0) r.setEnd(whole.endContainer, whole.endOffset);
  return r;
}

/** Lines closer than this, as a share of the page's height, are one line of a mark by area. */
const SAME_LINE = 0.004;

/** Where a range is drawn on a page, one rectangle per line, from the page's corner, as shares of its size (0 to 1). */
export function rectsOn(range: Range, pageEl: HTMLElement): PageRect[] {
  const p = pageEl.getBoundingClientRect();
  if (!p.width || !p.height || typeof range.getClientRects !== 'function') return [];
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const lines: PageRect[] = [];
  for (const c of [...range.getClientRects()].filter((c) => c.width > 0.5 && c.height > 0.5)) {
    const x = clamp((c.left - p.left) / p.width);
    const y = clamp((c.top - p.top) / p.height);
    const r = { x, y, w: clamp((c.right - p.left) / p.width) - x, h: clamp((c.bottom - p.top) / p.height) - y };
    const line = lines.find((l) => Math.abs(l.y - r.y) < SAME_LINE && Math.abs(l.y + l.h - (r.y + r.h)) < SAME_LINE * 3);
    if (!line) { lines.push(r); continue; }
    const right = Math.max(line.x + line.w, r.x + r.w);
    line.x = Math.min(line.x, r.x);
    line.w = right - line.x;
  }
  return lines.filter((l) => l.w > 0 && l.h > 0).slice(0, 200);
}

/**
 * One page's part of a selection (ADR 0060): text offsets when the selected text is, character for character after
 * normalising, the text at those offsets; otherwise the place where it is drawn, for a mark by area. Null when nothing
 * on the page is selected.
 */
function onePage(pageEl: HTMLElement, range: Range, refused: (why: string) => void): DocSelection | null {
  const layerEl = pageEl.querySelector('.textLayer');
  if (!layerEl) return null;
  const part = clipTo(range, layerEl);
  if (part.collapsed) return null;
  const box = typeof part.getBoundingClientRect === 'function' ? part.getBoundingClientRect() : pageEl.getBoundingClientRect();
  const base = {
    pieceId: pageEl.dataset.piece!,
    blockId: pageEl.dataset.block!,
    page: Number(pageEl.dataset.pdfPage),
    rect: { left: box.left, top: box.top, bottom: box.bottom, right: box.right },
  };
  const area = (): DocSelection | null => {
    const rects = rectsOn(part, pageEl);
    return rects.length ? { ...base, start: 0, end: 0, quote: '', area: { rects } } : null;
  };
  const layer = drawnLayers.get(layerEl);
  if (!layer) {
    if (pageEl.dataset.state === 'mismatch') refused('The text on this page could not be matched with the paper’s text: it can be marked by area.');
    return pageEl.dataset.state === 'mismatch' ? area() : null;
  }
  const seen = selectedLayerText(layer, part);
  if (comparable(seen).length < 2) return null;
  // Both ends must lie in pieces paired with an item, or before or after the layer (`offsetsOf` is null otherwise): the
  // passage begins and ends where it was selected. A piece left unpaired between them cannot move it; the final check
  // below compares all the text between.
  const off = offsetsOf(layer, part);
  if (!off || off.end - off.start < 2) return area();
  const quote = layer.page.text.slice(off.start, off.end);
  // The guarantee: a text mark holds only the text that was selected in the layer (acceptance C-3).
  if (comparable(quote) !== comparable(seen)) return area();
  return { ...base, start: off.start, end: off.end, quote, page: layer.page.page };
}

/**
 * The current selection on drawn PDF pages, one part per page in the order of the pages (ADR 0060 §4): the first, with
 * the others in `more`. Undefined when the selection is not on a PDF page at all (so the caller can try the HTML
 * reader), and null when it is but nothing on it can be marked.
 */
/**
 * Pages named for the status line: "page 3", "pages 3 and 5", "pages 3 to 40"; runs of
 * three or more as a range, so that a long paper does not fill the line with numbers (review R5-2b-06).
 */
export function pagesSaid(pages: readonly number[]): string {
  const runs: [number, number][] = [];
  for (const n of [...pages].sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else if (!last || n !== last[1]) runs.push([n, n]);
  }
  const named = runs.flatMap(([a, b]) => (b - a >= 2 ? [`${a} to ${b}`] : b > a ? [`${a}`, `${b}`] : [`${a}`]));
  if (named.length === 1 && runs[0]![0] === runs[0]![1]) return `page ${named[0]}`;
  return `pages ${named.length === 1 ? named[0] : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`}`;
}

export function readPdfSelection(root: HTMLElement | null, refused: (why: string) => void = () => {}): DocSelection | null | undefined {
  const sel = window.getSelection();
  if (!root || !sel || sel.rangeCount === 0 || sel.isCollapsed) return undefined;
  const range = sel.getRangeAt(0);
  const startPage = pageOf(range.startContainer);
  const endPage = pageOf(range.endContainer);
  // One end outside the paper, released over a panel for instance, keeps the pages it touched (U-12).
  const touched = [...root.querySelectorAll<HTMLElement>('[data-pdf-page]')].filter((p) => range.intersectsNode(p));
  if (!startPage && !endPage && !touched.length) return undefined;
  if (!touched.length) return null;
  // A page far from the view has no text drawn: its part would be left out without a word (review R5-2-02).
  const away = touched.filter((p) => p.dataset.state !== 'drawn' && p.dataset.state !== 'mismatch');
  if (away.length) {
    const failed = away.filter((p) => p.dataset.state === 'failed').map((p) => Number(p.dataset.pdfPage));
    const later = away.filter((p) => p.dataset.state !== 'failed').map((p) => Number(p.dataset.pdfPage));
    const said = [later.length ? `${pagesSaid(later)} ${later.length === 1 ? 'is' : 'are'} not shown at the moment` : '', failed.length ? `${pagesSaid(failed)} could not be drawn` : ''].filter(Boolean).join(', and ');
    refused(`Nothing was marked: ${said}, so that part of the selection cannot be read. Select a shorter passage, or one page at a time.`);
    return null;
  }
  const parts = touched.map((p) => onePage(p, range, refused)).filter((p): p is DocSelection => p !== null);
  if (!parts.length) {
    if (touched.every((p) => p.querySelector('.textLayer')?.textContent?.trim() === '')) refused('No text on this page: it may be a scanned picture. Mark a part of it with Region (R).');
    return null;
  }
  const [first, ...more] = parts;
  return more.length ? { ...first!, more } : first!;
}
