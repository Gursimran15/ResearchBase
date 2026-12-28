import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { Rect } from '../RegionOverlay';

/** Wide enough to read small print in a figure, small enough for the models people run themselves. */
export const PICTURE_SIDE = 1_400;
/** No more than this many times the page's own size: further enlarging shows nothing new. */
const MOST = 4;

/** The core takes 3 MB; as base64 that is this many characters. */
const LONGEST = 4_000_000;
/** Drawn no smaller than this: what is larger even so is refused, and said to be. */
const SMALLEST = 200;

/** The scale and size at which a part of a page is drawn. `page` is its size at scale 1. */
export function pictureSize(page: { width: number; height: number }, rect: Rect): { scale: number; width: number; height: number } {
  const [w, h] = [page.width * rect.w, page.height * rect.h];
  const scale = Math.min(MOST, PICTURE_SIDE / Math.max(w, h));
  return { scale, width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** A marked part of a page as a PNG in base64: what the PDF shows there, without the reader's own marks. */
export async function regionPicture(pdf: PDFDocumentProxy, page: number, rect: Rect): Promise<string> {
  const p = await pdf.getPage(page);
  // As on the screen: the page's own rotation, without its UserUnit (`PdfPages`).
  const unit = 1 / (p.userUnit > 0 ? p.userUnit : 1);
  const size = pictureSize(p.getViewport({ scale: unit }), rect);
  // A photograph takes much more room than a plot: drawn again with fewer points until it fits (review M35-07).
  for (;;) {
    const data = await drawn(p, size, unit, rect);
    if (data.length <= LONGEST || Math.max(size.width, size.height) <= SMALLEST) return data;
    const less = Math.min(0.9, Math.sqrt(LONGEST / data.length));
    size.scale *= less;
    size.width = Math.max(1, Math.round(size.width * less));
    size.height = Math.max(1, Math.round(size.height * less));
  }
}

async function drawn(p: PDFPageProxy, { scale, width, height }: { scale: number; width: number; height: number }, unit: number, rect: Rect): Promise<string> {
  const viewport = p.getViewport({ scale: scale * unit });
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    await p.render({ canvas, viewport, transform: [1, 0, 0, 1, -rect.x * viewport.width, -rect.y * viewport.height] }).promise;
    return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
