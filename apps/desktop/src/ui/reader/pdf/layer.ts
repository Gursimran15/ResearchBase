import { itemAt, offsetInPage, type PageText } from '@researchbase/domain/pdftext';

/**
 * A drawn text layer of one page. `divs` are PDF.js's elements (TextLayer.textDivs) in their order; items with an
 * empty string are created but not drawn. `divOf[i]` is the element that shows item i of the page's text map, or null
 * where none shows it exactly (ADR 0060); `runOf` is the other way round, for the usable elements only.
 */
export interface DrawnLayer {
  page: PageText;
  divs: HTMLElement[];
  root: HTMLElement;
  divOf: (HTMLElement | null)[];
  runOf: Map<HTMLElement, number>;
}

/**
 * Pairs the layer's elements with the map's items (ADR 0060 §1, after review R5-2-01). Never by position next to a
 * difference, and never by searching the page for a string:
 * - Where both sides are identical from one end to the other, every piece pairs with its own.
 * - Otherwise a piece is an anchor when it is equal on both sides and its text, compared without white space, ligature
 *   forms or soft hyphens, occurs exactly once in the whole text of the part on each side: not only once among the
 *   pieces (review R5-2b-01). A piece of white space alone is never one. Anchors are kept only in an order both sides
 *   share (the longest such chain). Between two anchors, the same rule applies again to that part alone.
 * - A part with no anchor that is not identical on both sides stays unpaired: which of its repeated pieces ("0.5",
 *   "=", a bullet) is which cannot be told, so none of them is guessed.
 *
 * Why once in the text: where the pieces are only grouped otherwise (a boundary or a space moved, two pieces merged
 * or one split), both sides have the same text, and a text found once in it is at the same place on both. A piece
 * found once among the pieces may still be inside another piece on the other side ("0.5" in "= 0.5").
 */
export function alignLayer(page: PageText, divs: readonly HTMLElement[]): { divOf: (HTMLElement | null)[]; runOf: Map<HTMLElement, number>; unusable: number } {
  const want = page.runs.map((r) => page.text.slice(r.s, r.e));
  const have = divs.map((d) => d.textContent ?? '');
  const pair = new Int32Array(want.length).fill(-1);
  const parts: [number, number, number, number][] = [[0, want.length, 0, have.length]];
  while (parts.length) {
    const [a0, a1, b0, b1] = parts.pop()!;
    if (a1 - a0 === b1 - b0) {
      let same = true;
      for (let k = 0; k < a1 - a0 && same; k++) same = want[a0 + k] === have[b0 + k];
      if (same) {
        for (let k = 0; k < a1 - a0; k++) pair[a0 + k] = b0 + k;
        continue;
      }
    }
    // Pieces found once among the pieces of this part on each side, with their places on both; then only those whose
    // text is found once in the part's whole text on each side.
    const once = (xs: string[], from: number, to: number) => {
      const seen = new Map<string, number>();
      for (let k = from; k < to; k++) if (comparable(xs[k]!) !== '') seen.set(xs[k]!, seen.has(xs[k]!) ? -1 : k);
      return seen;
    };
    const there = once(have, b0, b1);
    // Twice over: as the final check compares (NFKC), and without NFKC, which joins a letter with an accent that begins
    // the next piece and so can hide a piece's own place (review R5-2c-01). Text with only spaces and soft hyphens
    // taken out is exact under joining.
    const texts = [comparable, bare].map((f) => [f(want.slice(a0, a1).join('')), f(have.slice(b0, b1).join(''))]);
    const anchors: [number, number][] = [];
    for (const [s, at] of once(want, a0, a1)) {
      const j = there.get(s);
      if (at >= 0 && j !== undefined && j >= 0 && [comparable, bare].every((f, k) => foundOnce(texts[k]![0]!, f(s)) && foundOnce(texts[k]![1]!, f(s)))) anchors.push([at, j]);
    }
    if (!anchors.length) continue;
    anchors.sort((x, y) => x[0] - y[0]);
    // The longest chain of anchors in the same order on both sides.
    const tails: number[] = [];
    const before = new Int32Array(anchors.length).fill(-1);
    for (let k = 0; k < anchors.length; k++) {
      let lo = 0;
      let hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (anchors[tails[mid]!]![1] < anchors[k]![1]) lo = mid + 1;
        else hi = mid;
      }
      if (lo > 0) before[k] = tails[lo - 1]!;
      tails[lo] = k;
    }
    const chain: [number, number][] = [];
    for (let k = tails.at(-1)!; k >= 0; k = before[k]!) chain.push(anchors[k]!);
    chain.reverse();
    let [i, j] = [a0, b0];
    for (const [ai, bj] of chain) {
      parts.push([i, ai, j, bj]);
      pair[ai] = bj;
      [i, j] = [ai + 1, bj + 1];
    }
    parts.push([i, a1, j, b1]);
  }
  const divOf = want.map((_, k) => (pair[k]! >= 0 ? divs[pair[k]!]! : null));
  const runOf = new Map<HTMLElement, number>();
  divOf.forEach((d, k) => d && runOf.set(d, k));
  const unusable = want.filter((w, k) => w !== '' && divOf[k] === null).length;
  return { divOf, runOf, unusable };
}

/** Text as compared by the final check: compatibility forms joined (ligatures), soft hyphens and white space left out. */
export const comparable = (s: string): string => s.normalize('NFKC').replace(/[\u00AD\s]/g, '');

/** Text with only white space and soft hyphens taken out, not normalised: exact when pieces are joined. */
const bare = (s: string): string => s.replace(/[\u00AD\s]/g, '');

/** Whether `part` occurs exactly once in `text`, counting occurrences that overlap ("aa" twice in "aaa"). */
function foundOnce(text: string, part: string): boolean {
  const first = text.indexOf(part);
  return first >= 0 && text.indexOf(part, first + 1) < 0;
}


/**
 * The text a range covers in the layer's own elements, read from the elements alone, without the page's map: what the
 * person sees selected. The other side of the final check (ADR 0060 §2).
 */
export function selectedLayerText(layer: DrawnLayer, range: Range): string {
  let out = '';
  for (const d of layer.divs) {
    const n = d.firstChild;
    if (!n || n.nodeType !== Node.TEXT_NODE || !range.intersectsNode(n)) continue;
    const text = n.textContent ?? '';
    const from = n === range.startContainer ? range.startOffset : 0;
    const to = n === range.endContainer ? range.endOffset : text.length;
    out += text.slice(from, to);
  }
  return out;
}

/** Text layers that are drawn now, by their root element, for reading selections. */
export const drawnLayers = new WeakMap<Element, DrawnLayer>();

/**
 * Check that a drawn layer shows exactly the page text map: one element per
 * item, each with the item's characters. When it does not, offsets cannot be
 * trusted on that page and selection there is refused.
 */
export function layerMatches(page: PageText, divs: readonly HTMLElement[]): boolean {
  return alignLayer(page, divs).unusable === 0 && divs.length === page.runs.length;
}

/** The layer of a page from PDF.js's elements, paired with its map. */
export function drawnLayer(page: PageText, divs: HTMLElement[], root: HTMLElement): DrawnLayer & { unusable: number } {
  const { divOf, runOf, unusable } = alignLayer(page, divs);
  return { page, divs, root, divOf, runOf, unusable };
}

/** A DOM range over the drawn characters of [start, end), or null when nothing there is drawn. */
export function rangeFor(layer: DrawnLayer, start: number, end: number): Range | null {
  let a = itemAt(layer.page, start, 'start');
  let b = itemAt(layer.page, end, 'end');
  if (!a || !b) return null;
  // An end on an item no element shows exactly: drawn from the nearest one that does, inward.
  const runs = layer.page.runs;
  while (a && !layer.divOf[a.item]) a = a.item + 1 < runs.length && a.item + 1 <= b.item ? { item: a.item + 1, offset: 0 } : null;
  while (b && a && !layer.divOf[b.item]) b = b.item - 1 >= a.item ? { item: b.item - 1, offset: runs[b.item - 1]!.e - runs[b.item - 1]!.s } : null;
  if (!a || !b) return null;
  const na = layer.divOf[a.item]?.firstChild;
  const nb = layer.divOf[b.item]?.firstChild;
  if (!na || !nb) return null;
  const r = document.createRange();
  r.setStart(na, a.offset);
  r.setEnd(nb, b.offset);
  return r.collapsed ? null : r;
}

function boundary(layer: DrawnLayer, index: ReadonlyMap<Node, number>, node: Node, off: number, side: 'start' | 'end'): number | null {
  const runs = layer.page.runs;
  if (node.nodeType === Node.TEXT_NODE) {
    const i = node.parentNode ? index.get(node.parentNode) : undefined;
    return i === undefined ? null : offsetInPage(layer.page, i, off);
  }
  const own = index.get(node);
  if (own !== undefined) return off === 0 ? runs[own]!.s : runs[own]!.e;
  if (node !== layer.root && !layer.root.contains(node)) return null;
  // An element boundary: the position before child `off`. Use the nearest drawn item.
  const kids = node.childNodes;
  // In an element without text, such as the one that fills the page while selecting: where that element is.
  if (node !== layer.root && !kids.length && node.parentNode) return boundary(layer, index, node.parentNode, [...node.parentNode.childNodes].indexOf(node as ChildNode), side);
  if (side === 'start') {
    for (let k = off; k < kids.length; k++) {
      const i = index.get(kids[k]!);
      if (i !== undefined) return runs[i]!.s;
    }
    return layer.page.text.length;
  }
  for (let k = off - 1; k >= 0; k--) {
    const i = index.get(kids[k]!);
    if (i !== undefined) return runs[i]!.e;
  }
  return 0;
}

/**
 * Page offsets of a DOM range inside one layer, clipped to the layer and with
 * white space trimmed at both ends. Null when the range does not touch drawn text.
 */
export function offsetsOf(layer: DrawnLayer, range: Range): { start: number; end: number } | null {
  const index: ReadonlyMap<Node, number> = layer.runOf;
  const whole = document.createRange();
  whole.selectNodeContents(layer.root);
  const startsBefore = range.compareBoundaryPoints(Range.START_TO_START, whole) < 0;
  const endsAfter = range.compareBoundaryPoints(Range.END_TO_END, whole) > 0;
  let s = startsBefore ? 0 : boundary(layer, index, range.startContainer, range.startOffset, 'start');
  let e = endsAfter ? layer.page.text.length : boundary(layer, index, range.endContainer, range.endOffset, 'end');
  if (s === null || e === null) return null;
  const t = layer.page.text;
  while (s < e && /\s/.test(t[s]!)) s++;
  while (e > s && /\s/.test(t[e - 1]!)) e--;
  return e > s ? { start: s, end: e } : null;
}
