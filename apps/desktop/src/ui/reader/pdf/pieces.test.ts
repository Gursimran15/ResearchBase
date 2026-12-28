// Units of the PDF reader that need no PDF.js document (review M7-11): the version chosen to open, the page size
// from the text map, and the reading of a selection on drawn pages.
import { buildPageText, type PdfTextItem } from '@researchbase/domain/pdftext';
import type { WorkView } from '@researchbase/domain/client';
import { pickVersion } from './usePdfPaper';
import { pagesSaid, readPdfSelection } from './selection';
import { comparable, drawnLayer, drawnLayers } from './layer';

vi.mock('./pdfjs', () => ({ MAX_CANVAS_PIXELS: 16_777_216 }));
vi.mock('pdfjs-dist', () => ({ RenderingCancelledException: class {}, TextLayer: class {} }));
const { matchNote, pageBox } = await import('./PdfPages');

type V = WorkView['versions'][number];
const version = (id: string, addedAt: string, over: Partial<V['version']> = {}, fileAvailable = true): V =>
  ({ version: { id, kind: 'pdf', addedAt, text: { state: 'ready' }, ...over }, fileAvailable, grant: null, downloaded: true }) as unknown as V;
const wv = (...versions: V[]) => ({ versions }) as unknown as WorkView;

describe('pickVersion', () => {
  it('opens the most recent PDF, or the one asked for', () => {
    const w = wv(version('a', '2026-01-01'), version('b', '2026-03-01'), version('n', '2026-04-01', { kind: 'note' } as never));
    expect(pickVersion(w, null)).toEqual({ versionId: 'b' });
    expect(pickVersion(w, 'a')).toEqual({ versionId: 'a' });
    expect(pickVersion(undefined, null)).toBeNull();
  });

  it('says why a PDF cannot be shown: none, file not here, text pending or failed, no text reader', () => {
    expect(pickVersion(wv(), null)).toEqual({ error: expect.stringMatching(/no PDF/) });
    expect(pickVersion(wv(version('a', '1', {}, false)), null)).toEqual({ error: expect.stringMatching(/not on this computer/) });
    expect(pickVersion(wv(version('a', '1', { text: { state: 'pending' } } as never)), null)).toEqual({ error: expect.stringMatching(/still reading/) });
    expect(pickVersion(wv(version('a', '1', { text: { state: 'failed', reason: 'encrypted' } } as never)), null)).toEqual({ error: expect.stringMatching(/could not be read \(encrypted\)/) });
    // Without the extractor the text is never read: no endless "still reading" (review M7-08).
    expect(pickVersion(wv(version('a', '1', { text: { state: 'pending' } } as never)), null, false)).toEqual({ error: expect.stringMatching(/cannot read the text of PDFs/) });
    expect(pickVersion(wv(version('a', '1')), 'missing')).toEqual({ error: expect.stringMatching(/no PDF/) });
    // A group's paper: the notes stay when the file goes (ADR 0023).
    const shared = (usable: boolean) => ({ ...wv(version('a', '1', {}, usable)), group: { workspaceId: 'ws', workId: 'w', name: 'Synthetic lab', usable } }) as WorkView;
    expect(pickVersion(shared(false), null)).toEqual({ error: expect.stringMatching(/“Synthetic lab” cannot be opened now.*still in Notes/) });
    expect(pickVersion(shared(true), null)).toEqual({ versionId: 'a' });
  });
});

describe('pageBox', () => {
  const page = (view: number[], rotate: number) => buildPageText(1, view, rotate, []);
  it('takes the page size from the map, swapped for a quarter turn, at any rotation sign', () => {
    expect(pageBox(page([0, 0, 612, 792], 0), 1)).toEqual({ width: 612, height: 792 });
    expect(pageBox(page([0, 0, 612, 792], 90), 1)).toEqual({ width: 792, height: 612 });
    expect(pageBox(page([0, 0, 612, 792], 180), 2)).toEqual({ width: 1224, height: 1584 });
    expect(pageBox(page([0, 0, 612, 792], -90), 1)).toEqual({ width: 792, height: 612 });
    expect(pageBox(page([10, 20, 110, 220], 0), 1.5)).toEqual({ width: 150, height: 300 });
  });
});

describe('readPdfSelection', () => {
  const item = (str: string, hasEOL = true): PdfTextItem => ({ str, dir: 'ltr', transform: [12, 0, 0, 12, 72, 700], width: str.length * 6, height: 12, hasEOL });
  /** A page element with a text layer drawn from `items`, registered as drawn unless `drawn` is false. */
  function pageEl(root: HTMLElement, n: number, items: PdfTextItem[], drawn = true, state = 'drawn') {
    const el = document.createElement('section');
    el.dataset.pdfPage = String(n);
    el.dataset.piece = `page-${n}`;
    el.dataset.block = `page-${n}-text`;
    el.dataset.state = state;
    const layer = document.createElement('div');
    layer.className = 'textLayer';
    const divs = items.map((it) => {
      const s = document.createElement('span');
      s.textContent = it.str;
      layer.appendChild(s);
      if (it.hasEOL) layer.appendChild(document.createElement('br'));
      return s;
    });
    el.appendChild(layer);
    root.appendChild(el);
    if (drawn) drawnLayers.set(layer, drawnLayer(buildPageText(n, [0, 0, 612, 792], 0, items), divs, layer));
    return divs;
  }
  const select = (a: Node, ao: number, b: Node, bo: number) => {
    const r = document.createRange();
    r.setStart(a, ao);
    r.setEnd(b, bo);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(r);
  };
  let root: HTMLElement;
  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);
  });
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    document.body.innerHTML = '';
  });

  it('gives page offsets and the exact quote for a selection on one drawn page', () => {
    const [a, b] = pageEl(root, 3, [item('Alpha beta'), item('gamma delta')]);
    select(a!.firstChild!, 6, b!.firstChild!, 5);
    expect(readPdfSelection(root)).toMatchObject({ pieceId: 'page-3', blockId: 'page-3-text', page: 3, start: 6, end: 16, quote: 'beta\ngamma' });
  });

  it('is undefined outside PDF pages, so the authored reader is tried', () => {
    const p = document.createElement('p');
    p.textContent = 'Plain text';
    root.appendChild(p);
    select(p.firstChild!, 0, p.firstChild!, 5);
    expect(readPdfSelection(root)).toBeUndefined();
  });

  it('a selection across pages gives one part per page, in the order of the pages (ADR 0060 §4)', () => {
    const [a] = pageEl(root, 1, [item('First page text')]);
    const [b] = pageEl(root, 2, [item('Second page text')]);
    select(a!.firstChild!, 2, b!.firstChild!, 4);
    const got = readPdfSelection(root)!;
    expect(got).toMatchObject({ page: 1, quote: 'rst page text', more: [{ page: 2, quote: 'Seco' }] });
  });

  it('a selection over a page not drawn at the moment marks nothing and says which page (review R5-2-02)', () => {
    const [a] = pageEl(root, 1, [item('First page text')]);
    pageEl(root, 2, [item('Second page text')], true, 'idle');
    pageEl(root, 3, [item('Third page text')], true, 'idle');
    const [d] = pageEl(root, 4, [item('Fourth page text')]);
    const why: string[] = [];
    select(a!.firstChild!, 2, d!.firstChild!, 4);
    expect(readPdfSelection(root, (w) => why.push(w))).toBeNull();
    expect(why).toEqual(['Nothing was marked: pages 2 and 3 are not shown at the moment, so that part of the selection cannot be read. Select a shorter passage, or one page at a time.']);
  });

  it('the page notes on text that could not be matched and marks not drawn (ADR 0060 §3, reviews R5-2b-06 and R5-2c-03)', () => {
    expect(matchNote('drawn', 0, 0)).toBeNull();
    expect(matchNote('idle', 2, 1)).toBeNull();
    expect(matchNote('mismatch', 0, 0)).toBe('The text on this page could not be matched with the paper’s text: a selection here is marked by area.');
    expect(matchNote('mismatch', 0, 2)).toBe('The text on this page could not be matched with the paper’s text: a selection here is marked by area; 2 marks of its text are not drawn, and listed in the Notes tab.');
    expect(matchNote('drawn', 3, 1)).toBe('Some text on this page could not be matched with the paper’s text: a selection there is marked by area; one mark of its text lies there, not drawn, and listed in the Notes tab.');
    // All its text matched, and still a mark that cannot be drawn: only that is said, not a failure to match.
    expect(matchNote('drawn', 0, 1)).toBe('One mark of this page’s text cannot be drawn here; it is listed in the Notes tab.');
    expect(matchNote('drawn', 0, 3)).toBe('3 marks of this page’s text cannot be drawn here; they are listed in the Notes tab.');
  });

  it('names many pages not drawn as ranges, and a page that failed to draw as such (review R5-2b-06)', () => {
    expect([[3], [3, 5], [3, 4], [3, 4, 5], [7, 3, 4, 5, 6, 9, 10], [1, 2, 3, 8, 9, 10, 11]].map(pagesSaid)).toEqual([
      'page 3', 'pages 3 and 5', 'pages 3 and 4', 'pages 3 to 5', 'pages 3 to 7, 9 and 10', 'pages 1 to 3 and 8 to 11',
    ]);
    const [a] = pageEl(root, 1, [item('First page text')]);
    for (let n = 2; n <= 30; n++) pageEl(root, n, [item(`Page ${n}`)], true, n === 17 ? 'failed' : 'idle');
    const [z] = pageEl(root, 31, [item('Last page text')]);
    const why: string[] = [];
    select(a!.firstChild!, 2, z!.firstChild!, 4);
    expect(readPdfSelection(root, (w) => why.push(w))).toBeNull();
    expect(why).toEqual(['Nothing was marked: pages 2 to 16 and 18 to 30 are not shown at the moment, and page 17 could not be drawn, so that part of the selection cannot be read. Select a shorter passage, or one page at a time.']);
  });

  describe('where the text cannot be matched, a part for a mark by area (ADR 0060 §2, §3)', () => {
    // jsdom draws nothing: the page is 600 by 800 at the window's corner, and a range is drawn as one line.
    const rects = vi.fn(() => [{ left: 60, top: 80, right: 180, bottom: 92, width: 120, height: 12 }] as unknown as DOMRectList);
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 600, bottom: 800, width: 600, height: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
      Object.defineProperty(Range.prototype, 'getClientRects', { value: rects, configurable: true });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
    });
    const areaOf = (s: ReturnType<typeof readPdfSelection>) => s && 'area' in s ? s.area : undefined;

    it('on a page whose text could not be matched at all, with the reason', () => {
      const why: string[] = [];
      const [c] = pageEl(root, 4, [item('Mismatched page')], false, 'mismatch');
      select(c!.firstChild!, 0, c!.firstChild!, 8);
      const got = readPdfSelection(root, (w) => why.push(w))!;
      expect(got).toMatchObject({ page: 4, quote: '', start: 0, end: 0 });
      const [r] = areaOf(got)!.rects;
      expect(areaOf(got)!.rects).toHaveLength(1);
      for (const [k, v] of Object.entries({ x: 0.1, y: 0.1, w: 0.2, h: 0.015 })) expect(r![k as 'x']).toBeCloseTo(v, 6);
      expect(why).toEqual([expect.stringMatching(/could not be matched with the paper’s text: it can be marked by area/)]);
      expect(rects).toHaveBeenCalled();
    });

    it('where the selection touches a piece no item was paired with', () => {
      const divs = pageEl(root, 1, [item('Alpha line'), item('Beta line')]);
      // The layer shows other characters in the second piece than the map holds: drawn again, it is unpaired.
      const layerEl = divs[0]!.parentElement!;
      divs[1]!.textContent = 'Beta lime';
      const page = drawnLayers.get(layerEl)!.page;
      drawnLayers.set(layerEl, drawnLayer(page, divs, layerEl));
      select(divs[0]!.firstChild!, 0, divs[1]!.firstChild!, 4);
      expect(areaOf(readPdfSelection(root))).toBeDefined();
      // Within the paired piece alone, a text mark.
      select(divs[0]!.firstChild!, 0, divs[0]!.firstChild!, 5);
      expect(readPdfSelection(root)).toMatchObject({ quote: 'Alpha' });
    });

    it('a piece unpaired only for a ligature, in the middle of a selection, leaves a text mark of the selection', () => {
      const divs = pageEl(root, 1, [item('An efficient'), item('first'), item('filter here')]);
      const layerEl = divs[0]!.parentElement!;
      divs[1]!.textContent = '\uFB01rst';
      drawnLayers.set(layerEl, drawnLayer(drawnLayers.get(layerEl)!.page, divs, layerEl));
      expect(drawnLayers.get(layerEl)!.runOf.has(divs[1]!)).toBe(false);
      select(divs[0]!.firstChild!, 3, divs[2]!.firstChild!, 6);
      expect(readPdfSelection(root)).toMatchObject({ quote: 'efficient\nfirst\nfilter' });
      // An end inside it: its characters do not count as the map's, so by area.
      select(divs[0]!.firstChild!, 3, divs[1]!.firstChild!, 2);
      expect(readPdfSelection(root)?.area).toBeDefined();
    });

    it('a repeated cell that could not be paired is marked by area, never as another cell of the same text (C-3)', () => {
      // The layer has a piece more before three equal cells: which is which cannot be told (alignLayer), and the text
      // alone would compare equal for any of them.
      const divs = pageEl(root, 1, [item('Row'), item('0.5'), item('0.5'), item('0.5'), item('Total')]);
      const layerEl = divs[0]!.parentElement!;
      const extra = document.createElement('span');
      extra.textContent = 'X';
      divs[0]!.after(extra);
      const drawn = [divs[0]!, extra, ...divs.slice(1)];
      drawnLayers.set(layerEl, drawnLayer(drawnLayers.get(layerEl)!.page, drawn, layerEl));
      for (const cell of [2, 3, 4]) {
        select(drawn[cell]!.firstChild!, 0, drawn[cell]!.firstChild!, 3);
        const got = readPdfSelection(root);
        expect(got && !got.area ? got.quote : 'by area').toBe('by area');
      }
      select(drawn[5]!.firstChild!, 0, drawn[5]!.firstChild!, 5);
      expect(readPdfSelection(root)).toMatchObject({ quote: 'Total' });
    });

    it('cells grouped otherwise in the layer: a cell is never marked as another cell of the same text (review R5-2b-01)', () => {
      const divs = pageEl(root, 1, [item('0.5'), item(' 0.5'), item(' 0.5')]);
      const layerEl = divs[0]!.parentElement!;
      // The layer draws the spaces after the cells, where the map has them before.
      for (const [k, s] of ['0.5 ', '0.5 ', '0.5'].entries()) divs[k]!.textContent = s;
      drawnLayers.set(layerEl, drawnLayer(drawnLayers.get(layerEl)!.page, divs, layerEl));
      // The third drawn cell: never the map's first, [0, 3).
      select(divs[2]!.firstChild!, 0, divs[2]!.firstChild!, 3);
      const got = readPdfSelection(root);
      expect(got && !got.area ? [got.start, got.end] : 'not a text mark').toBe('not a text mark');
    });

    it('the final check alone: pieces paired wrongly never give a text mark of other text (C-3)', () => {
      const divs = pageEl(root, 1, [item('Gamma line'), item('Delta line')]);
      const layerEl = divs[0]!.parentElement!;
      const good = drawnLayers.get(layerEl)!;
      // A pairing gone wrong: each element taken for the other item.
      drawnLayers.set(layerEl, { ...good, divOf: [divs[1]!, divs[0]!], runOf: new Map([[divs[1]!, 0], [divs[0]!, 1]]) });
      select(divs[0]!.firstChild!, 0, divs[0]!.firstChild!, 5);
      const got = readPdfSelection(root);
      expect(got?.quote).not.toBe('Delta');
      expect(areaOf(got)).toBeDefined();
    });
  });

  it('property: over random pages, layers that differ from their map and random selections, a text mark is exactly the passage selected, at its own place (C-3, review R5-2-01)', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
    // Few words, often repeated, so that equal pieces stand beside each other as table cells do.
    const WORDS = ['0.5', '0.5', '=', 'x', 'flow', '\uFB01sh', 'e\uFB03cient', 'meas\u00AD', 'Total', 'claim'];
    let textMarks = 0;
    let notText = 0;
    let pairings = 0;
    for (let round = 0; round < 600; round++) {
      root.innerHTML = '';
      // Most pieces are cells of a table, many of them equal, some with a space before or after; the others are a few words.
      const CELLS = ['0.5', '0.5', '0.5', ' 0.5', '0.5 ', '=', 'x', 'Total', 'Total cost'];
      const items = Array.from({ length: 2 + Math.floor(rnd() * 8) }, () => item(rnd() < 0.6 ? pick(CELLS) : Array.from({ length: 1 + Math.floor(rnd() * 2) }, () => pick(WORDS)).join(' '), rnd() < 0.5));
      const divs = pageEl(root, 1, items);
      const layerEl = divs[0]!.parentElement!;
      const page = drawnLayers.get(layerEl)!.page;
      // What each element truly shows, character by character: the place of each in the page's text, or null for a
      // character that is not the map's (a piece drawn with other characters). A piece drawn twice shows its item twice;
      // pieces merged show two items.
      const truth = new Map<HTMLElement, (number | null)[]>(divs.map((d, k) => [d, Array.from(d.textContent ?? '', (_, c) => page.runs[k]!.s + c)]));
      const of = (d: HTMLElement) => truth.get(d)!;
      const span = (s: string, chars: (number | null)[], after: HTMLElement, k: number) => {
        const e = document.createElement('span');
        e.textContent = s;
        after.after(e);
        divs.splice(k, 0, e);
        truth.set(e, chars);
        return e;
      };
      const set = (d: HTMLElement, s: string, chars: (number | null)[]) => { d.textContent = s; truth.set(d, chars); };
      // The layer drawn otherwise than its map, once or twice: a piece changed, taken away, split at any place, drawn
      // twice, merged with the next, or the boundary with the next moved by a character (often a space).
      for (let change = 1 + Math.floor(rnd() * 2); change > 0; change--) {
        const k = Math.floor(rnd() * divs.length);
        const d = divs[k]!;
        const next = divs[k + 1];
        const [s, c] = [d.textContent ?? '', of(d)];
        const how = Math.floor(rnd() * 8);
        if (how === 1) set(d, `${s}z`, [...c, null]);
        if (how === 2 && divs.length > 2) { d.remove(); divs.splice(k, 1); }
        if (how === 3 && s.length > 1) {
          const at = 1 + Math.floor(rnd() * (s.length - 1));
          span(s.slice(at), c.slice(at), d, k + 1);
          set(d, s.slice(0, at), c.slice(0, at));
        }
        if (how === 4) span(s, [...c], d, k + 1);
        if (how === 5 && next) {
          set(d, s + (next.textContent ?? ''), [...c, ...of(next)]);
          next.remove();
          divs.splice(k + 1, 1);
        }
        if (how === 6 && next && s.length > 1) {
          set(next, s.slice(-1) + (next.textContent ?? ''), [...c.slice(-1), ...of(next)]);
          set(d, s.slice(0, -1), c.slice(0, -1));
        }
        if (how === 7 && next && (next.textContent ?? '').length > 1) {
          const n = next.textContent!;
          set(d, s + n[0], [...c, of(next)[0]!]);
          set(next, n.slice(1), of(next).slice(1));
        }
      }
      const layer = drawnLayer(page, divs, layerEl);
      drawnLayers.set(layerEl, layer);
      // Every pairing: the element shows exactly that item's characters, at their own places in the page's text.
      layer.divOf.forEach((d, k) => {
        if (!d) return;
        pairings++;
        const r = page.runs[k]!;
        expect(of(d), `round ${round}: item ${k} paired with an element that shows other characters`).toEqual(Array.from({ length: r.e - r.s }, (_, c) => r.s + c));
      });
      const texts = divs.filter((d) => d.firstChild);
      if (!texts.length) continue;
      const [a, b] = [pick(texts), pick(texts)].sort((x, y) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : x === y ? 0 : 1));
      const ao = Math.floor(rnd() * ((a!.textContent ?? '').length + 1));
      const bo = a === b ? ao + Math.floor(rnd() * ((b!.textContent ?? '').length - ao + 1)) : Math.floor(rnd() * ((b!.textContent ?? '').length + 1));
      select(a!.firstChild!, ao, b!.firstChild!, bo);
      const seen = window.getSelection()!.toString();
      const got = readPdfSelection(root);
      // jsdom draws nothing, so where an area mark would be made the selection is refused instead: not a text mark.
      if (!got || got.area) { notText++; continue; }
      textMarks++;
      expect(comparable(got.quote)).toBe(comparable(seen));
      // Its place: where the selected characters truly are in the page's text.
      const at = (d: HTMLElement, off: number) => { const t = of(d); const x = off < t.length ? t[off] : t.at(-1); return x === null || x === undefined ? null : off < t.length ? x : x + 1; };
      let [s, e] = [at(a!, ao), at(b!, bo)];
      expect(s, `round ${round}: a text mark from an element that shows no item`).not.toBeNull();
      expect(e, `round ${round}: a text mark to an element that shows no item`).not.toBeNull();
      while (s! < e! && /\s/.test(page.text[s!]!)) s!++;
      while (e! > s! && /\s/.test(page.text[e! - 1]!)) e!--;
      expect([got.start, got.end], `round ${round}`).toEqual([s, e]);
    }
    // Both ways out were taken many times: the property is not met by refusing everything.
    expect(textMarks).toBeGreaterThan(80);
    expect(notText).toBeGreaterThan(40);
    expect(pairings).toBeGreaterThan(1500);
  });

  it('refuses a selection shorter than two characters', () => {
    const [a] = pageEl(root, 1, [item('Alpha')]);
    select(a!.firstChild!, 0, a!.firstChild!, 1);
    expect(readPdfSelection(root)).toBeNull();
  });
});
