import type { PageTextMap } from '@researchbase/domain/pdftext';

/**
 * Fitting a PDF's pages to the reader's width (B-46, walkthrough W-I01). Pure: the reader measures its scroll area and
 * passes the width available to a page; the text layer and the highlights follow the scale the page is drawn at.
 */

/** The scale range of fit width, as multiples of the 100 % scale: below half a page is unreadable, above three the
 * canvas is capped anyway (MAX_CANVAS_PIXELS). */
export const FIT_LIMITS = { min: 0.5, max: 3 } as const;

/** A page's displayed width in PDF units, after its rotation. */
function widthOf(view: readonly number[], rotate: number): number {
  const w = Math.abs((view[2] ?? 612) - (view[0] ?? 0));
  const h = Math.abs((view[3] ?? 792) - (view[1] ?? 0));
  return ((rotate % 360) + 360) % 180 === 90 ? h : w;
}

/**
 * The width most pages of the document have (to the nearest unit; on a tie, the wider), so a document of portrait
 * pages with a few landscape ones fits its portrait pages and lets the wide ones scroll. 612 (Letter) without pages.
 */
export function typicalPageWidth(map: Pick<PageTextMap, 'pages'>): number {
  const counts = new Map<number, number>();
  for (const p of map.pages) {
    const w = Math.round(widthOf(p.view, p.rotate));
    if (w > 0) counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  let best = 0;
  let n = 0;
  for (const [w, c] of counts) if (c > n || (c === n && w > best)) [best, n] = [w, c];
  return best || 612;
}

/**
 * The scale at which a page `pageWidth` units wide takes the `available` pixels, never more (pages are drawn at
 * whole pixels, rounded down), kept within FIT_LIMITS of `base`. Rounded down to a thousandth so small changes of
 * the window do not redraw every page for a sub-pixel difference.
 */
export function fitScale(available: number, pageWidth: number, base: number): number {
  if (!(available > 0) || !(pageWidth > 0)) return base;
  const raw = Math.floor((available / pageWidth) * 1000) / 1000;
  return Math.min(base * FIT_LIMITS.max, Math.max(base * FIT_LIMITS.min, raw));
}

/**
 * The zoom steps of a PDF, in percent of the 100 % scale, over the whole fit range (review M15-02): zooming from fit
 * width starts at the size shown and goes to the next step in the direction asked, whatever that size is.
 */
export const PDF_ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300] as const;

/** The next zoom step above (`direction` 1) or below (-1) `percent`; at either end, that end. */
export function stepZoom(percent: number, direction: 1 | -1): number {
  const steps: readonly number[] = PDF_ZOOM_STEPS;
  if (direction > 0) return steps.find((s) => s > percent + 0.5) ?? steps[steps.length - 1]!;
  return [...steps].reverse().find((s) => s < percent - 0.5) ?? steps[0]!;
}
