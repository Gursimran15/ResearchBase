// @vitest-environment node
// REQ-UX-11: the window fits the screen's work area, so nothing is below the screen's edge where it cannot be reached.
import { fitWindow } from './windowSize';

describe('fitWindow', () => {
  it('keeps the preferred size and minimum on a big screen', () => {
    expect(fitWindow({ width: 1920, height: 1040 })).toEqual({ size: { width: 1440, height: 900 }, min: { width: 960, height: 600 } });
  });
  it('fits a small work area: never larger than it, minimum included', () => {
    for (const work of [{ width: 1093, height: 574 }, { width: 911, height: 472 }, { width: 780, height: 400 }, { width: 1280, height: 672 }]) {
      const { size, min } = fitWindow(work);
      expect(size.width).toBeLessThanOrEqual(work.width);
      expect(size.height).toBeLessThanOrEqual(work.height);
      expect(min.width).toBeLessThanOrEqual(size.width);
      expect(min.height).toBeLessThanOrEqual(size.height);
    }
    expect(fitWindow({ width: 1093, height: 574 })).toEqual({ size: { width: 1093, height: 574 }, min: { width: 960, height: 574 } });
  });
  it('takes whole units and never zero', () => {
    expect(fitWindow({ width: 1097.6, height: 0 }).size).toEqual({ width: 1097, height: 1 });
  });
});
