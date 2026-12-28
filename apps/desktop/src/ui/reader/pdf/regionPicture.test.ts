import { describe, expect, it, vi } from 'vitest';
import { PICTURE_SIDE, pictureSize, regionPicture } from './regionPicture';

describe('the picture of a marked part of a page', () => {
  const page = { width: 600, height: 800 };
  it('is as large as small print needs, in the proportions of the part', () => {
    expect(pictureSize(page, { x: 0, y: 0, w: 1, h: 1 })).toEqual({ scale: PICTURE_SIDE / 800, width: 1050, height: 1400 });
    expect(pictureSize(page, { x: 0.5, y: 0.5, w: 0.1, h: 0.05 })).toEqual({ scale: 4, width: 240, height: 160 });
    expect(pictureSize(page, { x: 0, y: 0, w: 0.001, h: 0.0001 })).toMatchObject({ width: 2, height: 1 });
  });

  it('is drawn from the page itself, moved to where the part begins, without its UserUnit', async () => {
    const render = vi.fn((_: { transform: number[]; viewport: { width: number } }) => ({ promise: Promise.resolve() }));
    const userUnit = 2;
    const getViewport = vi.fn(({ scale }: { scale: number }) => ({ width: 600 * scale * userUnit, height: 800 * scale * userUnit }));
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA');
    const got = await regionPicture({ getPage: async () => ({ userUnit, getViewport, render }) } as never, 3, { x: 0.25, y: 0.5, w: 0.5, h: 0.25 });
    expect(got).toBe('AAAA');
    expect(render.mock.calls[0]![0].viewport.width).toBeCloseTo(2400);
    expect(render.mock.calls[0]![0].transform).toEqual([1, 0, 0, 1, -600, -1600]);
    toDataURL.mockRestore();
  });

  it('is drawn with fewer points until it fits, and no smaller than can be read (review M35-07)', async () => {
    const render = vi.fn((_: { viewport: { width: number } }) => ({ promise: Promise.resolve() }));
    const pdf = { getPage: async () => ({ userUnit: 1, getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }), render }) } as never;
    const sizes: number[] = [];
    // As a photograph: three bytes for each point, whatever is done.
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) { sizes.push(this.width); return `data:image/png;base64,${'A'.repeat(this.width * this.height * 4)}`; });
    const got = await regionPicture(pdf, 1, { x: 0, y: 0, w: 1, h: 0.75 });
    expect(got.length).toBeLessThanOrEqual(4_000_000);
    expect(got.length).toBeGreaterThan(2_500_000);
    expect([sizes[0], sizes.length < 4]).toEqual([1_400, true]);
    // The same part of the page, only smaller.
    expect(render.mock.calls.at(-1)![0].viewport.width / sizes.at(-1)!).toBeCloseTo(1, 1);
    sizes.length = 0;
    toDataURL.mockImplementation(function (this: HTMLCanvasElement) { sizes.push(this.width); return `data:image/png;base64,${'A'.repeat(4_000_001)}`; });
    await regionPicture(pdf, 1, { x: 0, y: 0, w: 1, h: 0.75 });
    expect(sizes.at(-1)).toBeLessThanOrEqual(200);
    toDataURL.mockRestore();
  });
});
