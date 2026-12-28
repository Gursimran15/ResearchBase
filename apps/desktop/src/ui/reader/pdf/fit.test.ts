import { fitScale, FIT_LIMITS, PDF_ZOOM_STEPS, stepZoom, typicalPageWidth } from './fit';
import { BASE_SCALE, pageBox } from './PdfPages';

const page = (view: number[], rotate = 0) => ({ view, rotate }) as never;

describe('fit width (B-46)', () => {
  it('fits a Letter page into the widths measured in the reader, never wider', () => {
    // The paper's area at 1024 px in standard and guided reading (evidence/P1_READER_LAYOUT.md), less the padding.
    for (const available of [770 - 48, 680 - 48, 986 - 48, 1556 - 48]) {
      const s = fitScale(available, 612, BASE_SCALE);
      const drawn = pageBox({ view: [0, 0, 612, 792], rotate: 0 } as never, s).width;
      expect(drawn).toBeLessThanOrEqual(available);
      expect(drawn).toBeGreaterThan(available - 2);
    }
  });

  it('stays within its limits and falls back to 100 % without a width', () => {
    expect(fitScale(100, 612, BASE_SCALE)).toBe(BASE_SCALE * FIT_LIMITS.min);
    expect(fitScale(10_000, 612, BASE_SCALE)).toBe(BASE_SCALE * FIT_LIMITS.max);
    expect(fitScale(0, 612, BASE_SCALE)).toBe(BASE_SCALE);
    expect(fitScale(Number.NaN, 612, BASE_SCALE)).toBe(BASE_SCALE);
    expect(fitScale(800, 0, BASE_SCALE)).toBe(BASE_SCALE);
  });

  it('fits the width most pages have, after rotation', () => {
    expect(typicalPageWidth({ pages: [page([0, 0, 612, 792]), page([0, 0, 612, 792]), page([0, 0, 1224, 792])] })).toBe(612);
    // A page turned a quarter shows its height as its width.
    expect(typicalPageWidth({ pages: [page([0, 0, 595, 842], 90)] })).toBe(842);
    expect(typicalPageWidth({ pages: [page([0, 0, 595, 842], -270)] })).toBe(842);
    // A tie goes to the wider, so no page of the most common widths is cut.
    expect(typicalPageWidth({ pages: [page([0, 0, 595, 842]), page([0, 0, 612, 792])] })).toBe(612);
    // A view box that does not start at zero.
    expect(typicalPageWidth({ pages: [page([20, 20, 632, 812])] })).toBe(612);
    expect(typicalPageWidth({ pages: [] })).toBe(612);
  });
});

describe('zoom steps of a PDF (review M15-02)', () => {
  it('steps from any size shown to the next step in the direction asked', () => {
    // From a fit at 185 %: larger is 200, smaller 175; from 147 %: 150 and 125; from 62 %: 67 and 50.
    expect([stepZoom(185, 1), stepZoom(185, -1)]).toEqual([200, 175]);
    expect([stepZoom(147, 1), stepZoom(147, -1)]).toEqual([150, 125]);
    expect([stepZoom(62, 1), stepZoom(62, -1)]).toEqual([67, 50]);
    // On a step, the neighbours; a shown size within half a percent of a step counts as on it.
    expect([stepZoom(100, 1), stepZoom(100, -1)]).toEqual([110, 90]);
    expect([stepZoom(99.7, 1), stepZoom(100.3, -1)]).toEqual([110, 90]);
  });

  it('stays at the ends, and covers the whole fit range', () => {
    expect([stepZoom(300, 1), stepZoom(50, -1), stepZoom(400, 1), stepZoom(20, -1)]).toEqual([300, 50, 300, 50]);
    expect([PDF_ZOOM_STEPS[0] / 100, PDF_ZOOM_STEPS[PDF_ZOOM_STEPS.length - 1]! / 100]).toEqual([FIT_LIMITS.min, FIT_LIMITS.max]);
  });
});
