import { drawnLayers } from './layer';
import { nearestInColumn, startBeside, type Placed } from './nearest';

/**
 * Selecting on a drawn page with the mouse (U-12). A page's text layer holds one element per piece of text; between and
 * beside them there is nothing. Where the mouse is over nothing, the browser takes the text it finds next in the
 * document, which may be the other column, another page or the panel beside the paper. Therefore, from the press to the
 * release:
 *
 * - an element that cannot be selected lies under the text and fills the page, as in PDF.js's own viewer
 *   (`TextLayerBuilder`, Apache 2.0), without which ResearchBase draws its pages;
 * - nothing outside the pages can be selected (`paper-selecting`, pdf.css);
 * - over empty space the selection goes to the nearest line of its own column (`nearestInColumn`);
 * - one that begins beside a line begins at that line (`startBeside`), not at the end of the page;
 * - a selection being made is never dragged away as text. When the first movement crosses empty space, the selection
 *   taken to the nearest line already covers the place pressed, and Chromium then starts dragging that text instead:
 *   the release never arrives and nothing can be marked (Run 6, REQ-RDR-14: a running head dragged into a figure).
 *   Dragging text that was selected before the press stays possible.
 */
const ends = new Map<HTMLElement, HTMLElement>();
let stop: AbortController | null = null;
/** Set while the button is down after a press on a page; the places of that page's pieces, read once. */
let drag: {
  places: Map<HTMLElement, Placed[]>;
  /** The press, where it was beside the text of a page: from that page's corner. */
  beside: { layer: HTMLElement; x: number; y: number } | null;
  /** Where the selection then begins, once the mouse has moved. */
  anchor: { node: Node; offset: number } | null;
  /** The piece of text the mouse was last on, or was taken to: beyond the window the browser goes on by itself. */
  last: { layer: HTMLElement; item: number } | null;
  /** The press was not on selected text: this gesture makes a selection, so it drags nothing (R6-5-01). */
  fresh: boolean;
} | null = null;

const rest = (end: HTMLElement, layer: HTMLElement) => {
  if (layer.lastChild !== end) layer.append(end);
  layer.classList.remove('selecting');
};
const finish = () => {
  drag = null;
  ends.forEach(rest);
  document.documentElement.classList.remove('paper-selecting');
};

/**
 * While a press lasts, a page the selection reaches has its end marker over the whole page, so a movement over empty
 * space keeps the selection rather than letting it jump. Outside a press the marker rests. Before, a selection change with
 * no press and no release after it (shown with a selection made by script) left the marker over the page, where it took
 * the next press beside the text, and that press began no selection at all (R6-5b scenario 5, R6-5c-03).
 */
function follow(): void {
  const sel = document.getSelection();
  const ranges = sel && drag ? Array.from({ length: sel.rangeCount }, (_, i) => sel.getRangeAt(i)) : [];
  for (const [layer, end] of ends) {
    if (ranges.some((r) => r.intersectsNode(layer))) layer.classList.add('selecting');
    else rest(end, layer);
  }
}

/** The pieces of a page, measured from its own corner, so that scrolling meanwhile changes nothing. */
function placesOf(layer: HTMLElement, divs: readonly HTMLElement[]): Placed[] {
  const known = drag!.places.get(layer);
  if (known) return known;
  const o = layer.getBoundingClientRect();
  const places = divs.flatMap((d, item) => {
    if (!d.firstChild || !d.textContent!.trim()) return [];
    const r = d.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? [{ item, left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top }] : [];
  });
  drag!.places.set(layer, places);
  return places;
}

const onText = (e: PointerEvent) => e.target instanceof Element && !!e.target.closest('.textLayer') && !e.target.matches('.textLayer, .endOfContent');
const turned = (layer: HTMLElement) => (layer.dataset.mainRotation ?? '0') !== '0';

/** The piece of text a place in the document belongs to. */
function pieceAt(node: Node | null | undefined): { layer: HTMLElement; item: number } | null {
  const layer = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>('.textLayer');
  const item = layer ? (drawnLayers.get(layer)?.divs.findIndex((d) => d.contains(node!)) ?? -1) : -1;
  return layer && item >= 0 ? { layer, item } : null;
}

function move(e: PointerEvent): void {
  const sel = document.getSelection();
  if (!drag || !sel) return;
  if (drag.beside && !drag.anchor) {
    const { layer, x, y } = drag.beside;
    const drawn = drawnLayers.get(layer);
    const o = layer.getBoundingClientRect();
    const [dx, dy] = [e.clientX - o.left - x, e.clientY - o.top - y];
    if (Math.abs(dx) + Math.abs(dy) < 3) return;
    const at = drawn && startBeside(placesOf(layer, drawn.divs), x, y, Math.abs(dx) > Math.abs(dy) / 4 ? dx : 0);
    const node = at && drawn.divs[at.item]!.firstChild;
    if (!node) drag.beside = null;
    else {
      drag.anchor = { node, offset: at.side === 'start' ? 0 : node.textContent!.length };
      sel.collapse(drag.anchor.node, drag.anchor.offset);
      drag.last = { layer, item: at.item };
    }
  }
  reach(e);
  // The browser may have kept its own idea of where this selection began.
  const a = drag.anchor;
  if (a && sel.focusNode && (sel.anchorNode !== a.node || sel.anchorOffset !== a.offset)) sel.setBaseAndExtent(a.node, a.offset, sel.focusNode, sel.focusOffset);
}

/** Over no text, the selection goes to where a person would expect it; over text, the browser does it. */
function reach(e: PointerEvent): void {
  if (!drag) return;
  if (onText(e)) {
    drag.last = pieceAt(e.target as Element) ?? drag.last;
    return;
  }
  const sel = document.getSelection();
  const was = drag.last;
  const drawn = was && drawnLayers.get(was.layer);
  // A turned page has its lines turned too: there the selection stays where the mouse last touched text.
  if (!sel?.anchorNode || !was || !drawn || turned(was.layer)) return;
  const { layer } = was;
  const o = layer.getBoundingClientRect();
  // A line hidden behind the edge of the reader is not where the person points.
  const seen = layer.closest('.doc-scroll')?.getBoundingClientRect() ?? o;
  const y = Math.max(seen.top, Math.min(seen.bottom, e.clientY));
  const to = nearestInColumn(placesOf(layer, drawn.divs), was.item, e.clientX - o.left, y - o.top);
  const node = to && drawn.divs[to.item]!.firstChild;
  if (!node) return;
  sel.extend(node, to.side === 'start' ? 0 : node.textContent!.length);
  was.item = to.item;
}

/**
 * Whether a press is on the text selected now: a press there may drag that text; anywhere else it begins a selection
 * (R6-5-01). Only the selected part of the piece of text pressed counts: a selection's own rectangles also include the
 * boxes of whole elements it contains, such as a page's canvas when it runs from one page into the next (R6-5b-01), and a
 * rectangle of no width or height is no place at all.
 */
function onSelected(e: PointerEvent): boolean {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || !onText(e)) return false;
  const piece = e.target as Element;
  const own = document.createRange();
  own.selectNodeContents(piece);
  for (let i = 0; i < sel.rangeCount; i++) {
    const r = sel.getRangeAt(i);
    if (r.compareBoundaryPoints(Range.END_TO_START, own) >= 0 || r.compareBoundaryPoints(Range.START_TO_END, own) <= 0) continue;
    const part = own.cloneRange();
    if (r.compareBoundaryPoints(Range.START_TO_START, own) > 0) part.setStart(r.startContainer, r.startOffset);
    if (r.compareBoundaryPoints(Range.END_TO_END, own) < 0) part.setEnd(r.endContainer, r.endOffset);
    for (const b of part.getClientRects()) if (b.width > 0 && b.height > 0 && e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom) return true;
  }
  return false;
}

/** Watches a drawn text layer until the returned function is called. */
export function watchSelecting(layer: HTMLElement): () => void {
  const end = document.createElement('div');
  end.className = 'endOfContent';
  layer.append(end);
  ends.set(layer, end);
  if (!stop) {
    stop = new AbortController();
    const { signal } = stop;
    // In the capture phase: a part of the window that keeps these events to itself does not end the selection unseen.
    const on = (what: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', f: (e: PointerEvent) => void) => document.addEventListener(what, f, { signal, capture: true });
    on('pointerdown', (e) => {
      const layer = e.button === 0 && e.target instanceof Element ? e.target.closest<HTMLElement>('.textLayer') : null;
      if (!layer) return;
      const o = layer.getBoundingClientRect();
      // Shift extends the selection there is; it does not begin one.
      drag = { fresh: !onSelected(e), places: new Map(), anchor: null, last: pieceAt(e.target as Element), beside: onText(e) || e.shiftKey || turned(layer) ? null : { layer, x: e.clientX - o.left, y: e.clientY - o.top } };
      document.documentElement.classList.add('paper-selecting');
    });
    on('pointermove', move);
    on('pointerup', (e) => { move(e); finish(); });
    on('pointercancel', finish);
    document.addEventListener('dragstart', (e) => { if (drag?.fresh) e.preventDefault(); }, { signal, capture: true });
    window.addEventListener('blur', finish, { signal });
    document.addEventListener('keyup', () => { if (!drag) finish(); }, { signal });
    document.addEventListener('selectionchange', follow, { signal });
  }
  return () => {
    ends.delete(layer);
    end.remove();
    layer.classList.remove('selecting');
    if (ends.size) return;
    finish();
    stop?.abort();
    stop = null;
  };
}
