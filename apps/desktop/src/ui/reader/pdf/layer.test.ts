// The mapping between a drawn PDF text layer and page offsets (anchors of annotations, REQ-RDR-06): what the
// renderer shows must give the same offsets the extractor stored, or selection is refused on that page.
import { buildPageText, type PdfTextItem } from '@researchbase/domain/pdftext';
import { alignLayer, comparable, drawnLayer, layerMatches, offsetsOf, rangeFor, type DrawnLayer } from './layer';

const item = (str: string, hasEOL = false): PdfTextItem => ({ str, dir: 'ltr', transform: [12, 0, 0, 12, 72, 700], width: str.length * 6, height: 12, hasEOL });

/** A page "Alpha beta" / "gamma" / (empty item) / "delta" drawn as PDF.js draws it: one span per item. */
function drawn(items: PdfTextItem[]): DrawnLayer {
  const page = buildPageText(1, [0, 0, 612, 792], 0, items);
  const root = document.createElement('div');
  root.className = 'textLayer';
  const divs = items.map((it) => {
    const span = document.createElement('span');
    span.textContent = it.str;
    root.appendChild(span);
    if (it.hasEOL) root.appendChild(document.createElement('br'));
    return span;
  });
  document.body.appendChild(root);
  return drawnLayer(page, divs, root);
}

const ITEMS = [item('Alpha beta', true), item('gamma ', false), item('', false), item('delta', true)];

afterEach(() => { document.body.innerHTML = ''; });

describe('layerMatches', () => {
  it('accepts a layer that shows exactly the page text map', () => {
    const l = drawn(ITEMS);
    expect(l.page.text).toBe('Alpha beta\ngamma delta\n');
    expect(layerMatches(l.page, l.divs)).toBe(true);
  });

  it('refuses a layer with a different item count or different characters', () => {
    const l = drawn(ITEMS);
    expect(layerMatches(l.page, l.divs.slice(1))).toBe(false);
    l.divs[1]!.textContent = 'gamma!';
    expect(layerMatches(l.page, l.divs)).toBe(false);
  });
});

describe('alignLayer: pieces, not pages (ADR 0060 §1)', () => {
  const spans = (texts: string[]) => texts.map((s) => { const e = document.createElement('span'); e.textContent = s; return e; });
  const pageOf = (texts: string[]) => buildPageText(1, [0, 0, 612, 792], 0, texts.map((s) => item(s)));
  const paired = (map: string[], layer: string[]) => {
    const divs = spans(layer);
    const { divOf, unusable } = alignLayer(pageOf(map), divs);
    return { pairs: divOf.map((d) => (d ? divs.indexOf(d) : null)), unusable };
  };
  it('pairs equal pieces in order and leaves a differing one unpaired', () => {
    expect(paired(['Alpha', 'Beta', 'Gamma'], ['Alpha', 'Bet4', 'Gamma'])).toEqual({ pairs: [0, null, 2], unusable: 1 });
  });
  it('finds its way past a piece the layer has and the map lacks, and the other way round', () => {
    expect(paired(['Alpha', 'Beta', 'Gamma'], ['Alpha', 'extra', 'Beta', 'Gamma'])).toEqual({ pairs: [0, 2, 3], unusable: 0 });
    expect(paired(['Alpha', 'Beta', 'Gamma'], ['Alpha', 'Gamma'])).toEqual({ pairs: [0, null, 1], unusable: 1 });
  });
  it('never pairs repeated cells by a guess (review of the plan, R5-1-10)', () => {
    // As many pieces on both sides is no proof of which is which (review R5-2-01): the cells beside the difference do
    // not pair by their position.
    expect(paired(['0.5', '0.5', '0.5', 'Total'], ['0.5', 'X', '0.5', 'Total'])).toEqual({ pairs: [null, null, null, 3], unusable: 3 });
    // A piece more in the layer before repeated cells: which cell is which cannot be told, so none of them pairs; a
    // text found once on both sides ("Total") still pairs.
    expect(paired(['a', '0.5', '0.5', '0.5', 'Total'], ['a', 'X', '0.5', '0.5', '0.5', 'Total'])).toEqual({ pairs: [0, null, null, null, 5], unusable: 3 });
  });
  it('never pairs an equal piece next to a difference by its position (review R5-2-01)', () => {
    // A cell missing from a run of equal cells: which one is missing cannot be told, so neither pairs.
    expect(paired(['Row', '0.5', '0.5', 'Total'], ['Row', '0.5', 'Total'])).toEqual({ pairs: [0, null, null, 2], unusable: 2 });
    // A cell more in a run of equal cells.
    expect(paired(['a', '0.5', '0.5', '0.5', 'Total'], ['a', '0.5', '0.5', '0.5', '0.5', 'Total'])).toEqual({ pairs: [0, null, null, null, 5], unusable: 3 });
    // As many pieces on both sides, with two differences that make up for each other.
    expect(paired(['A', 'B C', 'D', '0.5', '0.5', 'E', 'F'], ['A', 'B', 'C', 'D', '0.5', '0.5', 'EF'])).toEqual({ pairs: [0, null, 3, null, null, null, null], unusable: 5 });
    // Equal parts between pieces found once on both sides still pair, whatever repeats within them.
    expect(paired(['A', '0.5', '0.5', 'B', 'x', 'C'], ['A', '0.5', '0.5', 'B', 'y', 'C'])).toEqual({ pairs: [0, 1, 2, 3, null, 5], unusable: 1 });
  });
  it('never takes a piece found once as a piece for the same place when the pieces are grouped otherwise (review R5-2b-01)', () => {
    // "0.5" is one piece on each side, but the layer's other piece holds "0.5" too: which is the map's cannot be told.
    expect(paired(['0.5', '= 0.5'], ['0.5 =', '0.5'])).toEqual({ pairs: [null, null], unusable: 2 });
    // The space drawn after a cell where the map has it before the next one.
    expect(paired(['0.5', ' 0.5', ' 0.5'], ['0.5 ', '0.5 ', '0.5'])).toEqual({ pairs: [null, null, null], unusable: 3 });
    // One piece split, one missing: "Total" is a piece once on each side, but also part of "Total cost". "Sum" is found
    // once in the whole text on each side, and pairs.
    expect(paired(['Row', 'Total cost', 'Sum', 'Total'], ['Row', 'Total', ' cost', 'Sum'])).toEqual({ pairs: [0, null, 3, null], unusable: 2 });
    // Nor is a piece of white space alone ever an anchor.
    expect(paired(['a b', ' ', 'c'], ['a', ' ', 'b c'])).toEqual({ pairs: [null, null, null], unusable: 3 });
  });
  it('where the texts differ, a piece found once on both sides is taken as the same piece: an assumption (review R5-2c-02)', () => {
    // Two readings of this layer. A: the map's first piece was cut short and its last one is missing, and "x 0.5" is the
    // same piece on both sides. B: the middle piece is missing and the boundary of its neighbours moved by a character,
    // so that their text rebuilds it. Text alone cannot tell them apart; the rule takes A (ADR 0060 §1).
    expect(paired(['0.5 x', 'x 0.5', ' 0.5'], ['0.5 ', 'x 0.5']).pairs).toEqual([null, 1, null]);
  });
  it('a piece followed by a combining mark does not hide its own place (review R5-2c-01)', () => {
    // NFKC joins "cafe" with the accent that begins the next piece, so "cafe" is found once in the normalised text: in
    // "cafe noir". Without normalisation it is found twice, so it is no anchor.
    expect(paired(['cafe', '\u0301 au lait and ', 'cafe noir'], ['cafe\u0301 au lait and ', 'cafe', ' noir'])).toEqual({ pairs: [null, null, null], unusable: 3 });
  });
  it('compares text without ligature forms, soft hyphens or white space', () => {
    expect(comparable('e\uFB03cient meas\u00ADure\nment')).toBe(comparable('efficient measurement'));
  });
});

describe('rangeFor and offsetsOf', () => {
  it('round-trips offsets inside one item and across items', () => {
    const l = drawn(ITEMS);
    for (const [s, e] of [[0, 5], [6, 10], [6, 16], [11, 22]] as const) {
      const r = rangeFor(l, s, e)!;
      // Line breaks are not drawn (a <br> holds no text), so the drawn text equals the page text without them.
      expect(r.toString()).toBe(l.page.text.slice(s, e).replace(/\n/g, ''));
      expect(offsetsOf(l, r)).toEqual({ start: s, end: e });
    }
  });

  it('moves a range off undrawn characters (line breaks, empty items) to the nearest drawn ones', () => {
    const l = drawn(ITEMS);
    // Offset 10 is the line break after "Alpha beta": a start there moves to "gamma" (offset 11).
    const r = rangeFor(l, 10, 16)!;
    expect(r.toString()).toBe('gamma');
    expect(offsetsOf(l, r)).toEqual({ start: 11, end: 16 });
    // An end on the line break stays after "beta"; the empty item between "gamma " and "delta" is skipped.
    expect(rangeFor(l, 6, 11)!.toString()).toBe('beta');
    expect(rangeFor(l, 13, 19)!.toString()).toBe('mma de');
    expect(rangeFor(l, 0, 0)).toBeNull();
    expect(rangeFor(l, 22, 23)).toBeNull();
  });

  it('trims white space at both ends and refuses a range that holds no drawn text', () => {
    const l = drawn(ITEMS);
    const r = document.createRange();
    r.setStart(l.divs[0]!.firstChild!, 5); // the space before "beta"
    r.setEnd(l.divs[1]!.firstChild!, 6); // after "gamma "
    expect(offsetsOf(l, r)).toEqual({ start: 6, end: 16 });
    const space = document.createRange();
    space.setStart(l.divs[0]!.firstChild!, 5);
    space.setEnd(l.divs[0]!.firstChild!, 6);
    expect(offsetsOf(l, space)).toBeNull();
  });

  it('clips a range that starts before or ends after the layer to the page', () => {
    const l = drawn(ITEMS);
    const before = document.createElement('p');
    before.textContent = 'outside';
    document.body.insertBefore(before, l.root);
    const r = document.createRange();
    r.setStart(before.firstChild!, 2);
    r.setEnd(l.divs[0]!.firstChild!, 5);
    expect(offsetsOf(l, r)).toEqual({ start: 0, end: 5 });
    const all = document.createRange();
    all.selectNodeContents(document.body);
    expect(offsetsOf(l, all)).toEqual({ start: 0, end: 22 });
  });

  it('maps element boundaries (a selection ending at the start of the next span) to the nearest drawn item', () => {
    const l = drawn(ITEMS);
    const r = document.createRange();
    r.setStart(l.root, 0); // before the first span
    const next = Array.prototype.indexOf.call(l.root.childNodes, l.divs[1]!);
    r.setEnd(l.root, next); // before "gamma "
    expect(offsetsOf(l, r)).toEqual({ start: 0, end: 10 });
  });
});
