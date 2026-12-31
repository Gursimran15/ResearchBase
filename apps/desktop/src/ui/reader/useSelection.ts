import { useCallback, useEffect, useState, type RefObject } from 'react';
import type { Id } from '@researchbase/domain/types';
import { readPdfSelection } from './pdf/selection';

/** A rectangle on a page, from its corner, as shares of its width and height (0 to 1). */
/** Sent on `document` when the reader selects text itself, so that the selection's actions are offered (R6-5c-06). */
export const SELECTION_MADE = 'researchbase:selection-made';

export interface PageRect { x: number; y: number; w: number; h: number }

/** A text selection inside one block of the document, with exact offsets. */
export interface DocSelection {
  pieceId: Id;
  blockId: Id;
  /** Offsets within pieceText(piece). */
  start: number;
  end: number;
  quote: string;
  page: number;
  rect: { left: number; top: number; bottom: number; right: number };
  /**
   * Set when the selection was made from the keyboard (B-42), not in the page's text: where it is drawn now, since
   * there is no window selection to read again on scrolling.
   */
  reposition?: () => DocSelection['rect'] | null;
  /** Just made with the mouse, with this many clicks: what a marking tool acts on. Absent once the view moved. */
  clicks?: number;
  /**
   * Where the selected text could not be matched with the paper's text (ADR 0060): no offsets and no quotation, only
   * where the selection was drawn, for a mark by area.
   */
  area?: { rects: PageRect[] };
  /** The parts on the following pages of a selection that crosses pages: one mark each, in one step (ADR 0060 §4). */
  more?: DocSelection[];
}

/**
 * Whether a selection holds words that a nugget, a copy with citation or a model can take: not one marked by area, and
 * not one across pages, which is kept as marks only (ADR 0060 §3, §4). The toolbar and the menu both ask this (review
 * R5-2-03).
 */
export const holdsWords = (s: DocSelection): boolean => !s.area && !s.more?.length;

function textOffset(host: HTMLElement, node: Node, offset: number): number {
  const r = document.createRange();
  r.selectNodeContents(host);
  r.setEnd(node, offset);
  return r.toString().length;
}

/** Read the current window selection, if it lies inside a single text block of `root`. */
export function readSelection(root: HTMLElement | null, refused?: (why: string) => void): DocSelection | null {
  // A selection on a drawn PDF page: page offsets from its text layer (undefined when it is not on a PDF page).
  const pdf = readPdfSelection(root, refused);
  if (pdf !== undefined) return pdf;
  const sel = window.getSelection();
  if (!root || !sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const startEl = (range.startContainer.nodeType === 1 ? (range.startContainer as Element) : range.startContainer.parentElement)?.closest<HTMLElement>('[data-block-text]');
  const endEl = (range.endContainer.nodeType === 1 ? (range.endContainer as Element) : range.endContainer.parentElement)?.closest<HTMLElement>('[data-block-text]');
  if (!startEl || startEl !== endEl || !root.contains(startEl)) return null;
  const full = startEl.textContent ?? '';
  let s = textOffset(startEl, range.startContainer, range.startOffset);
  let e = textOffset(startEl, range.endContainer, range.endOffset);
  // Trim surrounding whitespace so the quote is exact.
  while (s < e && /\s/.test(full[s]!)) s++;
  while (e > s && /\s/.test(full[e - 1]!)) e--;
  if (e - s < 2) return null;
  const base = Number(startEl.dataset.offset ?? 0);
  const r = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : startEl.getBoundingClientRect();
  return {
    pieceId: startEl.dataset.piece!,
    blockId: startEl.dataset.blockText!,
    start: base + s,
    end: base + e,
    quote: full.slice(s, e),
    page: Number(startEl.dataset.page ?? 1),
    rect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right },
  };
}

export function useDocSelection(root: RefObject<HTMLElement | null>) {
  const [sel, setSel] = useState<DocSelection | null>(null);
  /**
   * Why the last selection cannot be used, when the reader can say (a selection across PDF pages). A new object per
   * refusal, so the same reason twice in a row is shown twice (review M8-05).
   */
  const [hint, setHint] = useState<{ text: string } | null>(null);
  const update = useCallback((clicks?: number) => {
    let why: string | null = null;
    const now = readSelection(root.current, (w) => { why = w; });
    setSel(now && clicks !== undefined ? { ...now, clicks } : now);
    setHint(why === null ? null : { text: why });
  }, [root]);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    // The button may be released anywhere, also outside the window, for a selection that began in the paper (U-12).
    let began = false;
    const onDown = (e: MouseEvent) => { began = e.button === 0 && el.contains(e.target as Node); };
    const onUp = (e: MouseEvent) => {
      const ours = began || el.contains(e.target as Node);
      began = false;
      const clicks = e.button === 0 ? Math.max(1, e.detail) : undefined;
      if (ours) setTimeout(() => update(clicks), 0);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.shiftKey || e.key.startsWith('Arrow')) update();
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('mouseup', onUp, true);
    el.addEventListener('keyup', onKeyUp);
    const onScroll = () =>
      setSel((s) => {
        if (!s) return s;
        if (s.reposition) {
          const rect = s.reposition();
          return rect ? { ...s, rect } : s;
        }
        return readSelection(root.current);
      });
    el.addEventListener('scroll', onScroll, { passive: true });
    // A selection the reader made itself (Ctrl+A, the page in view): no release of the mouse or of Shift follows it.
    const onMade = () => setTimeout(() => update(), 0);
    document.addEventListener(SELECTION_MADE, onMade);
    return () => {
      document.removeEventListener(SELECTION_MADE, onMade);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mouseup', onUp, true);
      el.removeEventListener('keyup', onKeyUp);
      el.removeEventListener('scroll', onScroll);
    };
  }, [root, update]);
  const clear = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    setSel(null);
    setHint(null);
  }, []);
  /** Makes `s` the selection, as if it had been selected in the page (B-42). */
  const select = useCallback((s: DocSelection) => {
    window.getSelection()?.removeAllRanges();
    setSel(s);
    setHint(null);
  }, []);
  return { sel, clear, hint, select };
}
