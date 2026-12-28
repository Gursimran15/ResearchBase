import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';
import { KIND_NAME, KINDS, ownKindOf, type KindFilter } from '@researchbase/domain/library/marks';
import type { AiFragment, Annotation, HighlightCategory, Id, OwnKind } from '@researchbase/domain/types';
import { anchorFromRange, pagePieceId } from '@researchbase/domain/pdftext';
import type { NewMark } from '@researchbase/domain/client';
import { CategoryMark } from '../components/bits';
import type { ReaderCtxValue } from './context';

// Parts shared by the ways of marking: the toolbar above the paper, the one at the selection, the card of a mark, the
// right mouse button and the list of notes (U-13, U-25, D-110).

/** What new marks are: one of the five kinds, or one of one's own. */
export interface Kind { category: HighlightCategory; own?: OwnKind }
export type MarkTool = 'select' | 'highlight' | 'underline' | 'note' | 'region' | 'erase';

export const kindValue = (k: Pick<Annotation, 'category' | 'own'>): KindFilter => (k.own ? `own:${k.own.id}` : k.category);
export function kindFrom(value: string | null, kinds: readonly OwnKind[]): Kind | null {
  const own = kinds.find((k) => value === `own:${k.id}`);
  if (own) return { category: 'note', own };
  const category = KINDS.find((k) => k === value);
  return category ? { category } : null;
}
export const allKinds = (kinds: readonly OwnKind[]): Kind[] => [...KINDS.map((category) => ({ category })), ...kinds.map((own) => ({ category: 'note' as const, own }))];
export const nameOfKind = (k: Kind): string => k.own?.name ?? KIND_NAME[k.category];

/** A kind by its sign, colour and name: never by the colour alone. */
export function KindMark({ kind, kinds = [], withLabel = true }: { kind: Pick<Annotation, 'category' | 'own'>; kinds?: readonly OwnKind[]; withLabel?: boolean }) {
  const own = ownKindOf(kind, kinds);
  if (!own) return <CategoryMark category={kind.category} withLabel={withLabel} />;
  return (
    <span className="cat-mark" title={own.name}>
      <span className="cat-shape" aria-hidden style={{ background: own.colour, color: inkOn(own.colour), ...([...own.sign].length > 1 ? { fontSize: 9 } : {}) }}>{own.sign || '•'}</span>
      <span className={withLabel ? 'cat-label' : 'sr-only'}>{own.name}</span>
    </span>
  );
}
/** Black or white, whichever is read more easily on a colour. */
export function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.179 ? '#000' : '#fff';
}

export function KindPicker({ value, kinds, onPick, label, labelledBy }: { value: KindFilter; kinds: readonly OwnKind[]; onPick: (k: Kind) => void; label?: string; labelledBy?: string }) {
  return (
    <div className="row-wrap" role="radiogroup" {...(labelledBy ? { 'aria-labelledby': labelledBy } : { 'aria-label': label })}>
      {allKinds(kinds).map((k) => {
        const on = kindValue(k) === value;
        return <button key={kindValue(k)} type="button" role="radio" aria-checked={on} className={`btn btn-sm kind-choice ${on ? 'is-on' : ''}`} onClick={() => onPick(k)}><KindMark kind={k} /></button>;
      })}
    </div>
  );
}

type Box = { left: number; right: number; top: number; bottom: number };
/**
 * Where a field can stand beside a passage without covering the paper's text (Run 4 W6): right or left of the page the
 * passage is on, or else over the panel beside the paper. Null when neither has room: every panel hidden at fit width.
 */
export function besideText(at: Box, size: { width: number; height: number }, page: Box | null, panel: Box | null, view: { width: number; height: number; from: number }): { left: number; top: number } | null {
  const top = Math.max(8, Math.min(view.height - size.height - 8, at.top - 4));
  if (page && page.right + 8 + size.width <= view.width - 8) return { left: page.right + 8, top };
  if (page && page.left - 8 - size.width >= view.from) return { left: page.left - 8 - size.width, top };
  if (panel && panel.right - panel.left >= size.width + 16) return { left: panel.left + 8, top };
  return null;
}

/** Keeps a floating element beside a point or above a box, whole inside the window; `side` keeps it off the text. */
export function useBeside(ref: RefObject<HTMLElement | null>, at: Box, where: 'above' | 'below' | 'side', size: unknown): CSSProperties {
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: Math.max(8, at.left), top: Math.max(8, where === 'above' ? at.top - 44 : at.bottom + 8) });
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    if (where === 'side') {
      const box = (e: Element | null | undefined): Box | null => { const b = e?.getBoundingClientRect(); return b && b.width > 0 ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom } : null; };
      const page = [...document.querySelectorAll('.pdf-page, .doc-page')].map(box).find((p) => p && p.top <= at.bottom && p.bottom >= at.top && p.left <= at.right && p.right >= at.left) ?? null;
      const panel = box(document.querySelector('.reader [id^="reader-right-"]'));
      const from = (document.querySelector('.reader')?.getBoundingClientRect().left ?? 0) + 8;
      const got = besideText(at, r, page, panel, { width: window.innerWidth, height: window.innerHeight, from });
      if (got) { setPos((p) => (p.left === got.left && p.top === got.top ? p : got)); return; }
    }
    // Beside the paper, not over the bar at the left, as long as there is room.
    const from = (document.querySelector('.reader')?.getBoundingClientRect().left ?? 0) + 8;
    const left = Math.max(from + r.width + 8 <= window.innerWidth ? from : 8, Math.min(window.innerWidth - r.width - 8, (at.left + at.right) / 2 - r.width / 2));
    const above = at.top - r.height - 8;
    const below = at.bottom + 8;
    const fits = (top: number) => top >= 8 && top + r.height <= window.innerHeight - 8;
    // Without room beside the text, under the passage: it covers the lines after it, not the passage itself.
    const [first, second] = where === 'above' ? [above, below] : [below, above];
    const top = fits(first) ? first : fits(second) ? second : Math.max(8, Math.min(window.innerHeight - r.height - 8, first));
    setPos((p) => (p.left === left && p.top === top ? p : { left, top }));
  }, [ref, at.left, at.right, at.top, at.bottom, where, size]);
  return pos;
}

/** The marks at a point of the paper: marked words first, then parts of the page, the smallest first. */
export function marksUnder(root: HTMLElement, target: Element, x: number, y: number): Id[] {
  const inside = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; };
  const size = (e: Element) => { const r = e.getBoundingClientRect(); return r.width * r.height; };
  const words = target.closest<HTMLElement>('[data-mark-ids]')?.dataset.markIds?.split(' ') ?? [];
  const drawn = [...root.querySelectorAll<HTMLElement>('.pdf-mark[data-mark-id]')].filter(inside).map((e) => e.dataset.markId!);
  const parts = [...root.querySelectorAll<HTMLElement>('[data-region-id]')].filter(inside).sort((a, b) => size(a) - size(b)).map((e) => e.dataset.regionId!);
  return [...new Set([...words, ...drawn, ...parts])];
}

/** A proposal as one's own mark, or null where its words were not found in the paper. */
export function markOfProposal(r: Pick<ReaderCtxValue, 'wv' | 'doc' | 'pdf' | 'versionId'>, f: AiFragment): NewMark | null {
  const q = f.quote;
  if (!q?.verified || !f.category) return null;
  const made = { workId: r.wv.work.id, category: f.category, body: '', audience: { kind: 'private' as const }, proposal: f.id };
  if (q.at && r.pdf && f.versionId === r.versionId) {
    try {
      return { ...made, anchor: anchorFromRange(r.pdf.map, r.versionId!, q.at.page, q.at.start, q.at.end) };
    } catch {
      return null;
    }
  }
  if (q.at) return f.versionId ? { ...made, anchor: { versionId: f.versionId, pieceId: pagePieceId(q.at.page), quote: q.text, prefix: '', suffix: '', start: q.at.start, end: q.at.end, page: q.at.page } } : null;
  const piece = r.doc?.pieces.find((p) => p.id === q.pieceId);
  return piece ? { ...made, anchor: { versionId: r.versionId ?? '', pieceId: q.pieceId, quote: q.text, prefix: '', suffix: '', start: 0, end: q.text.length, page: piece.page } } : null;
}

/** Said of a mark by area wherever it is shown (ADR 0060 §3). */
export const AREA_SAID = 'Marked by area: the text here could not be matched.';
