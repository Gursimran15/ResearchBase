import { buildPageText, type PageTextMap, type PdfTextItem } from '../pdftext';
import { markBody, markOf, placeMark, shownRect, type ZoteroMark } from './zoteroMarks';
import { reportCsv, sumsOf, type ZoteroLine } from './zoteroReport';

// Two lines of ten units a letter, one page.
const item = (str: string, x: number, y: number): PdfTextItem => ({ str, transform: [10, 0, 0, 10, x, y], width: str.length * 10, height: 10, hasEOL: true, dir: 'ltr' }) as PdfTextItem;
const page = buildPageText(1, [0, 0, 600, 800], 0, [item('Caches admit what they', 50, 700), item('expect to serve again', 50, 680), item('Caches admit nothing', 50, 100)]);
const map = { schema: 1, rule: 1, extractor: { library: 'pdfjs-dist', version: 'x' }, pageCount: 1, pages: [page] } as unknown as PageTextMap;
const data = (o: object, position: object) => ({ key: 'ANNO0001', itemType: 'annotation', annotationType: 'highlight', annotationPosition: JSON.stringify(position), ...o });
const mark = (o: object, position: object) => markOf(data(o, position)) as ZoteroMark;

describe('annotations of Zotero (ADR 0042)', () => {
  it('a highlight becomes a range of the text, across lines', () => {
    const m = mark({ annotationText: 'what they expect to', annotationColor: '#FFD400', annotationComment: 'why?' }, { pageIndex: 0, rects: [[180, 698, 270, 710], [50, 678, 140, 690]] });
    expect(m).toMatchObject({ page: 1, colour: '#ffd400', comment: 'why?' });
    expect(placeMark(map, 'v', m)).toMatchObject({ versionId: 'v', page: 1, quote: 'what they\nexpect to' });
  });

  it('the place decides between equal words, and stands alone where the words were read otherwise', () => {
    const low = placeMark(map, 'v', mark({ annotationText: 'Caches admit' }, { pageIndex: 0, rects: [[50, 98, 170, 110]] }));
    expect(low).toMatchObject({ quote: 'Caches admit', suffix: expect.stringMatching(/^ nothing/) });
    expect(placeMark(map, 'v', mark({ annotationText: 'Cacnes adnnit' }, { pageIndex: 0, rects: [[50, 98, 170, 110]] }))).toMatchObject({ quote: 'Caches admit' });
  });

  const near = (a: object, b: Record<string, number>) => { for (const [k, v] of Object.entries(b)) expect((a as Record<string, number>)[k]).toBeCloseTo(v); };
  it('a highlight over a picture, a note, an area and a drawing become parts of the page', () => {
    const on = (o: object, position: object) => placeMark(map, 'v', mark(o, position)) as unknown as { rect: Record<string, number> };
    near(on({ annotationText: 'seen in a scan' }, { pageIndex: 0, rects: [[300, 400, 360, 480]] }).rect, { x: 0.5, y: 0.4, w: 0.1, h: 0.1 });
    near(on({ annotationType: 'note' }, { pageIndex: 0, rects: [[300, 400, 301, 401]] }).rect, { w: 0.02, h: 0.02 });
    const ink = mark({ annotationType: 'ink' }, { pageIndex: 0, width: 2, paths: [[60, 80, 120, 160], [90, 400]] });
    near((placeMark(map, 'v', ink) as unknown as { rect: object }).rect, { x: 0.1, y: 0.5, w: 0.1, h: 0.4 });
    expect(markBody(ink, placeMark(map, 'v', ink)!)).toMatch(/drawing in Zotero/);
  });

  it('follows the rotation of a page', () => {
    near(shownRect({ view: [0, 0, 600, 800], rotate: 90 }, [[60, 80, 120, 160]]), { x: 0.1, y: 0.1, w: 0.1, h: 0.1 });
    near(shownRect({ view: [0, 0, 600, 800], rotate: 180 }, [[60, 80, 120, 160]]), { x: 0.8, y: 0.1, w: 0.1, h: 0.1 });
    near(shownRect({ view: [0, 0, 600, 800], rotate: 270 }, [[60, 80, 120, 160]]), { x: 0.8, y: 0.8, w: 0.1, h: 0.1 });
  });

  it.each([
    ['an unknown kind', { annotationType: 'star' }, { pageIndex: 0, rects: [[0, 0, 1, 1]] }, /does not know/], ['a place in an e-book', {}, { type: 'FragmentSelector', value: 'x' }, /e-book/],
    ['no rectangle', {}, { pageIndex: 0, rects: [['a', 1, 2, 3]] }, /no place/], ['a page before the first', {}, { pageIndex: -1, rects: [[0, 0, 1, 1]] }, /no place/],
  ])('says why not for %s', (_w, o, position, why) => expect(markOf(data(o, position))).toMatch(why));

  it('has no place on a page the PDF lacks', () => expect(placeMark(map, 'v', mark({}, { pageIndex: 5, rects: [[0, 0, 1, 1]] }))).toBeNull());
});

describe('the report of an import (REQ-ZOT-09)', () => {
  const line = (o: Partial<ZoteroLine>): ZoteroLine => ({ key: 'ITEM0001', parent: null, kind: 'paper', title: 'A', result: 'new', reason: '', ...o });
  it('counts by kind and result', () => expect(sumsOf([line({}), line({}), line({ kind: 'file', result: 'failed' })])).toMatchObject({ paper: { new: 2 }, file: { failed: 1 } }));
  it('is written so that a spreadsheet runs nothing in it', () => {
    const csv = reportCsv([line({ title: '=HYPERLINK("x")', reason: 'a, b' })]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"a, b"');
  });
});
