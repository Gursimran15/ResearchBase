// The page component of the PDF view with a stand-in for PDF.js (review M7-07): a drawing that fails is shown as
// failed, not as a blank drawn page; a cancelled drawing is no unhandled rejection; and a page without marks does
// not lay out again on every render of the reader.
import { Profiler } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { buildPageText, PAGE_TEXT_SCHEMA, TEXT_RULE, type PageTextMap, type PdfTextItem } from '@researchbase/domain/pdftext';
import { pdfPaperDocument } from '@researchbase/domain/pdfdocument';
import type { MarkSpec } from '../highlight';

const ITEMS: Record<number, string[]> = { 1: ['Alpha beta'], 2: ['Gamma delta'] };
vi.mock('pdfjs-dist', () => {
  class RenderingCancelledException extends Error {}
  class TextLayer {
    textDivs: HTMLElement[] = [];
    private c: HTMLElement;
    private n: number;
    constructor({ container, textContentSource }: { container: HTMLElement; textContentSource: { page: number } }) {
      this.c = container;
      this.n = textContentSource.page;
    }
    async render() {
      for (const s of ITEMS[this.n] ?? []) {
        const span = document.createElement('span');
        span.textContent = s;
        this.c.appendChild(span);
        this.c.appendChild(document.createElement('br'));
        this.textDivs.push(span);
      }
    }
    cancel() {}
  }
  return { RenderingCancelledException, TextLayer };
});
vi.mock('./pdfjs', () => ({ MAX_CANVAS_PIXELS: 16_777_216 }));
const { PdfDocumentView } = await import('./PdfPages');
const { RenderingCancelledException } = (await import('pdfjs-dist')) as unknown as { RenderingCancelledException: new () => Error };

const item = (str: string): PdfTextItem => ({ str, dir: 'ltr', transform: [12, 0, 0, 12, 72, 700], width: str.length * 6, height: 12, hasEOL: true });
const map: PageTextMap = {
  schema: PAGE_TEXT_SCHEMA, rule: TEXT_RULE, extractor: { library: 'pdfjs-dist', version: 'test' }, pageCount: 2,
  pages: [1, 2].map((n) => buildPageText(n, [0, 0, 612, 792], 0, ITEMS[n]!.map(item))),
};
const doc = pdfPaperDocument('w', 'v', map);

/** A PDF.js document whose page drawings end as `outcome` says. */
function fakePdf(outcome: 'ok' | 'fail' | 'cancelled', userUnit = 1) {
  const cleanups: number[] = [];
  const scales: number[] = [];
  const pdf = {
    getPage: async (n: number) => ({
      userUnit,
      getViewport: ({ scale }: { scale: number }) => {
        scales.push(scale * userUnit);
        return { width: 612 * scale * userUnit, height: 792 * scale * userUnit };
      },
      render: () => ({
        promise: outcome === 'ok' ? Promise.resolve() : Promise.reject(outcome === 'fail' ? new Error('bad image') : new RenderingCancelledException()),
        cancel() {},
      }),
      streamTextContent: () => ({ page: n }),
      cleanup: () => cleanups.push(n),
    }),
  };
  return { pdf: pdf as never, cleanups, scales };
}

beforeAll(() => {
  globalThis.IntersectionObserver = class { observe() {} disconnect() {} } as never;
  window.matchMedia ??= (() => ({ addEventListener() {}, removeEventListener() {} })) as never;
});

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });

describe('regions of a PDF page (REQ-RDR-07)', () => {
  it('draws each on its own page, as parts of it, and gives what is selected with its page', () => {
    const got: unknown[] = [];
    const regions = [{ id: 'r2', blockId: doc.pieces[1]!.blocks[0]!.id, rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, title: 'You: the figure', category: 'evidence' as const }];
    const { container, rerender } = render(<PdfDocumentView pdf={fakePdf('ok').pdf} map={map} doc={doc} scale={1} marksByBlock={new Map()} regions={regions} idPrefix="split-" />);
    const pages = [...container.querySelectorAll<HTMLElement>('[data-pdf-page]')];
    expect(pages.map((p) => p.querySelectorAll('[data-region-id]').length)).toEqual([0, 1]);
    const mark = pages[1]!.querySelector<HTMLElement>('[data-region-id="r2"]')!;
    expect([mark.style.left, mark.style.top, mark.style.width, mark.style.height]).toEqual(['10%', '20%', '30%', '40%']);
    expect(container.querySelector('.region-overlay')).toBeNull();
    expect(container.querySelector('#split-piece-page-2')).not.toBeNull();
    rerender(<PdfDocumentView pdf={fakePdf('ok').pdf} map={map} doc={doc} scale={1} marksByBlock={new Map()} regions={regions} onRegion={(d) => got.push(d)} />);
    const over = container.querySelectorAll<HTMLElement>('.region-overlay')[1]!;
    // Not on pages far from the view: with hundreds of them, Tab would never reach the rest.
    const long = { ...map, pageCount: 3, pages: [...map.pages, buildPageText(3, [0, 0, 612, 792], 0, [item('Far away')])] };
    const far = render(<PdfDocumentView pdf={fakePdf('ok').pdf} map={long} doc={pdfPaperDocument('w', 'v', long)} scale={1} marksByBlock={new Map()} onRegion={() => undefined} />);
    expect([...far.container.querySelectorAll('[data-pdf-page]')].map((p) => !!p.querySelector('.region-overlay'))).toEqual([true, true, false]);
    fireEvent.keyDown(over, { key: 'Enter' });
    expect(got).toEqual([]);
    fireEvent.keyDown(over, { key: 'ArrowDown' });
    fireEvent.keyDown(over, { key: 'Enter' });
    expect(got).toEqual([{ pieceId: 'page-2', blockId: doc.pieces[1]!.blocks[0]!.id, page: 2, rect: { x: 0.25, y: 0.25, w: 0.5, h: 0.25 }, caption: 'Part of page 2' }]);
  });

  it('shows on hover what was written about it, leads to the note by a click, and has a name; not while the tool is on (review M31-06)', () => {
    const opened: string[] = [];
    const regions = [{ id: 'r2', blockId: doc.pieces[1]!.blocks[0]!.id, rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, title: 'You: the figure', category: 'evidence' as const }];
    const view = (tool: boolean) => <PdfDocumentView pdf={fakePdf('ok').pdf} map={map} doc={doc} scale={1} marksByBlock={new Map()} regions={regions} onMarkClick={(id) => opened.push(id)} onRegion={tool ? () => undefined : undefined} />;
    const { container, rerender, getByRole } = render(view(false));
    const sheet = container.querySelectorAll<HTMLElement>('[data-pdf-page]')[1]!;
    vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 100, height: 100 } as DOMRect);
    const inside = { clientX: 20, clientY: 30 };
    expect(getByRole('img', { name: 'You: the figure' })).toHaveClass('of-evidence');
    fireEvent.mouseMove(sheet, inside);
    expect(sheet.title).toBe('You: the figure');
    fireEvent.click(sheet, inside);
    expect(opened).toEqual(['r2']);
    fireEvent.mouseMove(sheet, { clientX: 90, clientY: 90 });
    expect(sheet.title).toBe('');
    fireEvent.click(sheet, { clientX: 90, clientY: 90 });
    rerender(view(true));
    fireEvent.click(sheet, inside);
    expect(opened).toEqual(['r2']);
  });
});

describe('PdfDocumentView pages', () => {
  it('shows a page whose drawing failed as failed, and a drawn one as drawn', async () => {
    const unhandled: unknown[] = [];
    const on = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', on);
    try {
      const ok = render(<PdfDocumentView pdf={fakePdf('ok').pdf} map={map} doc={doc} scale={1} marksByBlock={new Map()} />);
      await settle();
      expect([...ok.container.querySelectorAll('[data-pdf-page]')].map((e) => (e as HTMLElement).dataset.state)).toEqual(['drawn', 'drawn']);
      ok.unmount();
      const bad = render(<PdfDocumentView pdf={fakePdf('fail').pdf} map={map} doc={doc} scale={1} marksByBlock={new Map()} />);
      await settle();
      expect([...bad.container.querySelectorAll('[data-pdf-page]')].map((e) => (e as HTMLElement).dataset.state)).toEqual(['failed', 'failed']);
      bad.unmount();
      // A cancelled drawing (scrolling away, zooming) is neither a failure nor an unhandled rejection.
      const cancelled = render(<PdfDocumentView pdf={fakePdf('cancelled').pdf} map={map} doc={doc} scale={1} marksByBlock={new Map()} />);
      await settle();
      expect([...cancelled.container.querySelectorAll('[data-pdf-page]')].map((e) => (e as HTMLElement).dataset.state)).toEqual(['drawn', 'drawn']);
      cancelled.unmount();
      await settle();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', on);
    }
  });

  it('releases each page it drew when the view closes', async () => {
    const f = fakePdf('ok');
    const v = render(<PdfDocumentView pdf={f.pdf} map={map} doc={doc} scale={1} marksByBlock={new Map()} />);
    await settle();
    v.unmount();
    expect(f.cleanups.sort()).toEqual([1, 2]);
  });

  it('draws a page with a UserUnit at the size of its box', async () => {
    const f = fakePdf('ok', 3);
    const v = render(<PdfDocumentView pdf={f.pdf} map={map} doc={doc} scale={1.5} marksByBlock={new Map()} />);
    await settle();
    expect(f.scales).toEqual([1.5, 1.5]);
    expect((v.container.querySelector('canvas') as HTMLCanvasElement).style.width).toBe('918px');
  });

  it('does not lay pages out again when the reader renders with the same marks', async () => {
    const f = fakePdf('ok');
    let commits = 0;
    const marks = new Map<string, MarkSpec[]>();
    const view = (m: Map<string, MarkSpec[]>) => (
      <Profiler id="pdf" onRender={() => commits++}>
        <PdfDocumentView pdf={f.pdf} map={map} doc={doc} scale={1} marksByBlock={m} />
      </Profiler>
    );
    const v = render(view(marks));
    await settle();
    commits = 0;
    // A new map without entries, as the reader builds on every snapshot change: one commit, no layout of each page.
    v.rerender(view(new Map()));
    await settle();
    expect(commits).toBe(1);
  });
});
