import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { RenderingCancelledException, TextLayer, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from 'pdfjs-dist';
import { PDFJS_TEXT_OPTIONS } from '@researchbase/domain/pdfjsOptions';
import type { PaperDocument } from '@researchbase/domain/document';
import type { PageText, PageTextMap } from '@researchbase/domain/pdftext';
import type { Id } from '@researchbase/domain/types';
import type { RegionDraft } from '../DocumentView';
import { ownColour, type MarkSpec } from '../highlight';
import { regionAt, RegionMarks, RegionOverlay, type RegionMark } from '../RegionOverlay';
import { drawnLayer, drawnLayers, rangeFor, type DrawnLayer } from './layer';
import { watchSelecting } from './selecting';
import { MAX_CANVAS_PIXELS } from './pdfjs';
import './pdf.css';

/** CSS pixels per PDF unit at zoom 100 %. */
export const BASE_SCALE = 96 / 72;

/** The size a page takes at a scale, from the page text map (no PDF.js call needed). */
export function pageBox(p: PageText, scale: number): { width: number; height: number } {
  const w = Math.abs((p.view[2] ?? 612) - (p.view[0] ?? 0));
  const h = Math.abs((p.view[3] ?? 792) - (p.view[1] ?? 0));
  const turned = ((p.rotate % 360) + 360) % 180 === 90;
  return { width: Math.floor((turned ? h : w) * scale), height: Math.floor((turned ? w : h) * scale) };
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** One empty list for pages without marks, so their layout effect does not run on every render (review M7-07). */
const NO_MARKS: MarkSpec[] = [];
const NO_REGIONS: readonly RegionMark[] = [];

/** The device pixel ratio, updated when it changes (another screen, or the window's zoom). */
function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    const mq = window.matchMedia(`(resolution: ${dpr}dppx)`);
    const on = () => setDpr(window.devicePixelRatio || 1);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [dpr]);
  return dpr;
}

interface PageProps {
  pdf: PDFDocumentProxy;
  page: PageText;
  scale: number;
  dpr: number;
  pieceId: Id;
  blockId: Id;
  marks: MarkSpec[];
  near: boolean;
  onMarkClick?: (id: Id) => void;
  regions: readonly RegionMark[];
  /** While the region tool is on: what was selected on this page. */
  onRegion?: ((d: RegionDraft) => void) | undefined;
}

function PdfPage({ pdf, page, scale, dpr, pieceId, blockId, marks, near, onMarkClick, regions, onRegion }: PageProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [layer, setLayer] = useState<DrawnLayer | null>(null);
  const [state, setState] = useState<'idle' | 'drawn' | 'mismatch' | 'failed'>('idle');
  /** Pieces of the drawn text that no item of the page's text map was paired with (ADR 0060): marked by area only. */
  const [unusable, setUnusable] = useState(0);
  const [boxes, setBoxes] = useState<{ m: MarkSpec; boxes: Box[] }[]>([]);
  /** Marks of this page whose text lies where nothing was matched, so they cannot be drawn: the page says so (review R5-2-07). */
  const [undrawn, setUndrawn] = useState(0);
  const size = pageBox(page, scale);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = textRef.current;
    if (!canvas || !container) return;
    if (!near) {
      canvas.width = 0;
      canvas.height = 0;
      container.replaceChildren();
      drawnLayers.delete(container);
      setLayer(null);
      setState('idle');
      return;
    }
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;
    let unwatch: (() => void) | null = null;
    let proxy: PDFPageProxy | null = null;
    void (async () => {
      const p = await pdf.getPage(page.page);
      proxy = p;
      if (cancelled) { p.cleanup(); return; }
      // PDF.js enlarges a page by its UserUnit; the page box and the text layer's scale come from the text map, which
      // has no UserUnit, so it is divided out: such a page is shown at the size of its default user space (review M7-07).
      const viewport = p.getViewport({ scale: scale / (p.userUnit > 0 ? p.userUnit : 1) });
      const ratio = Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, viewport.width * viewport.height)));
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      renderTask = p.render({ canvas, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined });
      // Observed from the start, so a drawing cancelled while the text layer is built is never an unhandled
      // rejection; a drawing that fails is this page's failure, not a blank page marked as drawn (review M7-07).
      const drawing = renderTask.promise.then(
        () => null,
        (e: unknown) => (e instanceof RenderingCancelledException ? null : e),
      );
      container.replaceChildren();
      textLayer = new TextLayer({ textContentSource: p.streamTextContent(PDFJS_TEXT_OPTIONS), container, viewport });
      await textLayer.render();
      if (cancelled) return;
      const divs = textLayer.textDivs as HTMLElement[];
      // Each piece on its own (ADR 0060): a page is refused only when no piece of its text can be paired.
      const l = drawnLayer(page, divs, container);
      const usable = l.runOf.size > 0 || !page.runs.some((r) => r.e > r.s);
      setUnusable(l.unusable);
      if (usable) {
        drawnLayers.set(container, l);
        unwatch = watchSelecting(container);
        setLayer(l);
        setState('drawn');
      } else {
        drawnLayers.delete(container);
        setLayer(null);
        setState('mismatch');
      }
      const failed = await drawing;
      if (failed && !cancelled) throw failed;
    })().catch(() => {
      if (!cancelled) setState('failed');
    });
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
      unwatch?.();
      drawnLayers.delete(container);
      // The page's operator list, fonts and decoded images are released once its drawing has stopped: PDF.js keeps
      // them otherwise until the document is closed (review M7-02). PDF.js defers this until a pending render ends.
      proxy?.cleanup();
    };
  }, [pdf, page, scale, dpr, near]);

  useLayoutEffect(() => {
    const host = pageRef.current;
    if (!layer || !host) {
      setBoxes([]);
      setUndrawn(marks.filter((m) => m.kind !== 'find').length);
      return;
    }
    const origin = host.getBoundingClientRect();
    const out: { m: MarkSpec; boxes: Box[] }[] = [];
    for (const m of marks) {
      const r = rangeFor(layer, m.start, m.end);
      if (!r) continue;
      const list = [...r.getClientRects()].filter((b) => b.width > 0.5 && b.height > 0.5).map((b) => ({ left: b.left - origin.left, top: b.top - origin.top, width: b.width, height: b.height }));
      if (list.length) out.push({ m, boxes: list });
    }
    setBoxes(out);
    setUndrawn(marks.filter((m) => m.kind !== 'find' && !out.some((o) => o.m === m)).length);
  }, [layer, marks, scale]);

  /** The highlight under a point of the page (the mark layer itself takes no pointer events, so text stays selectable). */
  const markAt = (e: React.MouseEvent) => {
    const host = pageRef.current!.getBoundingClientRect();
    const x = e.clientX - host.left;
    const y = e.clientY - host.top;
    return boxes.find(({ m, boxes: bs }) => m.kind !== 'find' && bs.some((b) => x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height));
  };
  const onClick = (e: React.MouseEvent) => {
    if (!onMarkClick || onRegion || !window.getSelection()?.isCollapsed) return;
    // Marked words inside a marked part of the page come first; the part is larger and reached beside them.
    const id = markAt(e)?.m.id ?? regionAt(regions, pageRef.current!, e)?.id;
    if (id) onMarkClick(id);
  };
  // Who made a highlight and its category show on hover, as on the authored pages (review M7-08).
  const [hover, setHover] = useState<string | null>(null);
  const onMouseMove = (e: React.MouseEvent) => {
    if (!boxes.length && !regions.length) return;
    const t = markAt(e)?.m.title ?? regionAt(regions, pageRef.current!, e)?.title ?? null;
    if (t !== hover) setHover(t);
  };

  const style = {
    width: size.width,
    height: size.height,
    '--scale-factor': scale,
    '--total-scale-factor': scale,
    '--scale-round-x': '1px',
    '--scale-round-y': '1px',
  } as CSSProperties;

  return (
    <div ref={pageRef} className="pdf-page" style={style} data-pdf-page={page.page} data-piece={pieceId} data-block={blockId} data-state={state} onClick={onClick} onMouseMove={onMouseMove} title={hover ?? undefined}>
      <canvas ref={canvasRef} className="pdf-canvas" aria-hidden />
      <div className="pdf-marks" aria-hidden>
        {boxes.map(({ m, boxes: bs }) =>
          bs.map((b, i) => (
            <div
              key={`${m.id}-${i}`}
              className={`pdf-mark hl-${m.category} kind-${m.kind}${m.current ? ' current' : ''}${m.shared ? ' shared' : ''}${m.moved ? ' moved' : ''}`}
              data-mark-id={m.id}
              {...(m.kind === 'find' && i === 0 ? { 'data-find-index': m.findIndex } : {})}
              title={m.title}
              style={{ left: b.left, top: b.top, width: b.width, height: b.height, ...(m.kind === 'human' ? ownColour(m) : {}) }}
            />
          )),
        )}
      </div>
      <div ref={textRef} className="textLayer" />
      <RegionMarks regions={regions} />
      {onRegion && <RegionOverlay page caption={`page ${page.page}`} onSelect={(rect) => onRegion({ pieceId, blockId, page: page.page, rect, caption: `Part of page ${page.page}` })} />}
      {/* As the status line says on a selection here (ADR 0060 §3, review R5-2-07). */}
      {matchNote(state, unusable, undrawn) && <div className="pdf-page-note" role="note">{matchNote(state, unusable, undrawn)}</div>}
      {state === 'drawn' && !page.runs.some((r) => r.e > r.s) && (
        <div className="pdf-page-note" role="note">
          No text on this page: it may be a scanned picture. Mark a part of it with Region (R).
        </div>
      )}
      {state === 'failed' && <div className="pdf-page-note">This page could not be drawn.</div>}
    </div>
  );
}

interface ViewProps {
  pdf: PDFDocumentProxy;
  map: PageTextMap;
  doc: PaperDocument;
  scale: number;
  marksByBlock: Map<Id, MarkSpec[]>;
  onMarkClick?: (id: Id) => void;
  regions?: readonly RegionMark[];
  onRegion?: ((d: RegionDraft) => void) | undefined;
  /** Before the pages' element identifiers, where two documents are shown at once. */
  idPrefix?: string;
}

/** All pages of a PDF; pages are drawn only near the visible area. */
export function PdfDocumentView({ pdf, map, doc, scale, marksByBlock, onMarkClick, regions = NO_REGIONS, onRegion, idPrefix = '' }: ViewProps) {
  const [near, setNear] = useState<Set<number>>(() => new Set([1, 2]));
  const dpr = useDevicePixelRatio();
  // Pages by number: the extractor writes every page, but the view does not rely on the map being dense.
  const byPage = useMemo(() => new Map(map.pages.map((p) => [p.page, p])), [map]);
  const refs = useRef(new Map<number, HTMLElement>());
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The pages scroll inside the reader's scroll container, which clips them: it must be the observer's root, or
    // the margin would apply to the window and pages just below the view would count as far away.
    const root = hostRef.current?.closest<HTMLElement>('.doc-scroll') ?? null;
    const io = new IntersectionObserver(
      (entries) =>
        setNear((prev) => {
          const next = new Set(prev);
          for (const e of entries) {
            const n = Number((e.target as HTMLElement).dataset.page);
            if (e.isIntersecting) next.add(n);
            else next.delete(n);
          }
          return next;
        }),
      { root, rootMargin: '1200px 0px' },
    );
    for (const el of refs.current.values()) io.observe(el);
    return () => io.disconnect();
  }, [doc]);

  // The document's own cleanup (`pdf.cleanup()`, which also drops its fonts) is deliberately not called: measured on
  // 300 image pages, calling it when the view was quiet made the renderer grow by about 60 MB on every pass, while the
  // per-page cleanup alone levels off (review M7-02, docs/evidence/P1_READER_MEASUREMENTS.md).

  const total = map.pageCount;
  return (
    <div ref={hostRef} className="doc-pages pdf-pages">
      {doc.pieces.map((piece) => {
        const p = byPage.get(piece.page);
        const block = piece.blocks[0];
        if (!p || !block) return null;
        const box = pageBox(p, scale);
        return (
          <section
            key={piece.id}
            className="doc-page pdf"
            aria-label={`Page ${piece.page}`}
            data-page={piece.page}
            ref={(el) => {
              if (el) refs.current.set(piece.page, el);
              else refs.current.delete(piece.page);
            }}
            style={{ width: box.width }}
          >
            <div className="doc-piece" id={`${idPrefix}piece-${piece.id}`} data-piece={piece.id}>
              <PdfPage pdf={pdf} page={p} scale={scale} dpr={dpr} pieceId={piece.id} blockId={block.id} marks={marksByBlock.get(block.id) ?? NO_MARKS} near={near.has(piece.page)} onMarkClick={onMarkClick} regions={regions.filter((r) => r.blockId === block.id)} onRegion={near.has(piece.page) ? onRegion : undefined} />
            </div>
            <div className="page-no">
              {piece.page} / {total}
            </div>
          </section>
        );
      })}
      {map.truncated && <p className="pdf-truncated">Text was read up to page {map.truncated.afterPage} ({map.truncated.reason}). Later pages are not shown in this version of ResearchBase.</p>}
    </div>
  );
}

/**
 * The note on a page about its text and the paper's (ADR 0060 §3): as the status line says on a selection there
 * (review R5-2-07), with the marks of its text that cannot be drawn (R5-2b-06). Null when there is nothing to say.
 */
export function matchNote(state: string, unusable: number, undrawn: number): string | null {
  const marks = (one: string, many: string) => (undrawn === 1 ? one : `${undrawn} ${many}`);
  if (state === 'mismatch') return `The text on this page could not be matched with the paper’s text: a selection here is marked by area${undrawn ? `; ${marks('one mark of its text is', 'marks of its text are')} not drawn, and listed in the Notes tab` : ''}.`;
  if (state !== 'drawn') return null;
  if (unusable > 0) return `Some text on this page could not be matched with the paper’s text: a selection there is marked by area${undrawn ? `; ${marks('one mark of its text lies', 'marks of its text lie')} there, not drawn, and listed in the Notes tab` : ''}.`;
  if (undrawn > 0) return `${marks('One mark of this page’s text cannot be drawn here; it is', 'marks of this page’s text cannot be drawn here; they are')} listed in the Notes tab.`;
  return null;
}
