import { useRef, useState } from 'react';
import type { HighlightCategory, Id } from '@researchbase/domain/types';

export interface Rect { x: number; y: number; w: number; h: number }

const WHOLE: Rect = { x: 0, y: 0, w: 1, h: 1 };
const between = (v: number) => Math.max(0, Math.min(1, v));
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export interface RegionMark { id: Id; blockId: Id; rect: Rect; title: string; category: HighlightCategory; colour?: string; /** A mark by area (ADR 0060): drawn as these rectangles, one per line. */ rects?: Rect[] }

/**
 * Regions as parts of the item they lie on, so they stay where they are at any size (REQ-RDR-07). They take no pointer
 * events, or words under them could not be selected: the item asks `regionAt` (review M31-06).
 */
export function RegionMarks({ regions }: { regions: readonly RegionMark[] }) {
  const look = (r: RegionMark) => (r.colour ? { borderColor: r.colour, background: `${r.colour}22` } : {});
  return (
    <>
      {regions.map((r) =>
        r.rects?.length ? (
          // A mark by area: its lines, and its name once, on the first.
          r.rects.map((q, i) => <div key={`${r.id}-${i}`} className={`region-anno area of-${r.category}`} data-region-id={r.id} {...(i === 0 ? { role: 'img', 'aria-label': r.title } : { 'aria-hidden': true })} style={{ ...place(q), ...look(r) }} />)
        ) : (
          <div key={r.id} className={`region-anno of-${r.category}`} data-region-id={r.id} role="img" aria-label={r.title} style={{ ...place(r.rect), ...look(r) }} />
        ),
      )}
    </>
  );
}
/** The smallest region under the pointer: a larger one around it can be reached beside it. */
export function regionAt(regions: readonly RegionMark[], host: Element, e: { clientX: number; clientY: number }): RegionMark | undefined {
  const b = host.getBoundingClientRect();
  const [x, y] = [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height];
  const inside = (r: Rect) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  return regions.filter((m) => (m.rects?.length ? m.rects.some(inside) : inside(m.rect))).sort((p, q) => p.rect.w * p.rect.h - q.rect.w * q.rect.h)[0];
}
const place = (r: Rect) => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });

/**
 * Lies over an item while the region tool is on: drag a rectangle with the mouse, or place one with the arrow keys
 * (with Shift they change its size) and take it with Enter. Without one, Enter or a click takes the whole item, but on a
 * PDF page nothing.
 */
export function RegionOverlay({ caption, onSelect, page = false }: { caption: string; onSelect: (rect: Rect) => void; /** A whole page: small parts of it count, and a click means nothing. */ page?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [keyed, setKeyed] = useState<Rect | null>(null);
  const rel = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: between((e.clientX - r.left) / r.width), y: between((e.clientY - r.top) / r.height) };
  };
  const dragged = drag && { x: Math.min(drag.x0, drag.x1), y: Math.min(drag.y0, drag.y1), w: Math.abs(drag.x1 - drag.x0), h: Math.abs(drag.y1 - drag.y0) };
  const least = page ? 0.01 : 0.03;
  const shown = dragged ?? keyed;
  return (
    <div
      ref={ref}
      className="region-overlay"
      role="button"
      tabIndex={0}
      aria-label={`Select a region of ${caption.slice(0, 60)}. Arrow keys place a frame, with Shift they change its size; Enter takes it${page ? '' : ', or the whole item without a frame'}.`}
      onKeyDown={(e) => {
        const a = ARROWS[e.key];
        if (a) {
          e.preventDefault();
          e.stopPropagation();
          setKeyed((k) => {
            if (!k) return { x: 0.25, y: 0.25, w: 0.5, h: 0.25 };
            const [dx, dy] = [a[0] * 0.02, a[1] * 0.02];
            return e.shiftKey
              ? { ...k, w: Math.max(least, Math.min(1 - k.x, k.w + dx)), h: Math.max(least, Math.min(1 - k.y, k.h + dy)) }
              : { ...k, x: Math.max(0, Math.min(1 - k.w, k.x + dx)), y: Math.max(0, Math.min(1 - k.h, k.y + dy)) };
          });
        } else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (keyed || !page) onSelect(keyed ?? WHOLE);
        }
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        const a = rel(e);
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        setKeyed(null);
        setDrag({ x0: a.x, y0: a.y, x1: a.x, y1: a.y });
      }}
      onPointerMove={(e) => {
        if (!drag) return;
        const a = rel(e);
        setDrag({ ...drag, x1: a.x, y1: a.y });
      }}
      onPointerCancel={() => setDrag(null)}
      onPointerUp={() => {
        if (!dragged) return;
        setDrag(null);
        if (dragged.w >= least && dragged.h >= least) onSelect(dragged);
        else if (!page) onSelect(WHOLE);
      }}
    >
      {shown && <div className="region-rect" style={place(shown)} />}
    </div>
  );
}
