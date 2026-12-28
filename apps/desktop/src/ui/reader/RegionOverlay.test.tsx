import { fireEvent, render, screen } from '@testing-library/react';
import { RegionMarks, regionAt, RegionOverlay, type Rect } from './RegionOverlay';

beforeEach(() => { vi.spyOn(HTMLElement.prototype, 'setPointerCapture').mockImplementation(() => undefined); });
afterEach(() => vi.restoreAllMocks());

function setUp(page: boolean) {
  const got: Rect[] = [];
  render(<RegionOverlay caption="Figure 1" page={page} onSelect={(r) => got.push(r)} />);
  const el = screen.getByRole('button');
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 50, width: 200, height: 400 } as DOMRect);
  const at = (what: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', x: number, y: number) => fireEvent(el, new MouseEvent(what.toLowerCase(), { bubbles: true, clientX: x, clientY: y }));
  return { got, el, at, key: (key: string, shiftKey = false) => fireEvent.keyDown(el, { key, shiftKey }) };
}
const round = (r: Rect) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round((v as number) * 1000) / 1000]));

describe('the region under the pointer (review M31-06)', () => {
  it('is the smallest one there, its edge included; beside all of them there is none', () => {
    const host = document.createElement('div');
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 50, width: 200, height: 400 } as DOMRect);
    const region = (id: string, rect: Rect) => ({ id, blockId: 'b', rect, title: id, category: 'note' as const });
    const all = [region('large', { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }), region('small', { x: 0.4, y: 0.4, w: 0.1, h: 0.1 })];
    const at = (x: number, y: number) => regionAt(all, host, { clientX: 100 + 200 * x, clientY: 50 + 400 * y })?.id;
    expect([at(0.45, 0.45), at(0.4, 0.5), at(0.2, 0.2), at(0.05, 0.45), at(0.45, 0.95), at(0.95, 0.45), at(0.45, 0.05)]).toEqual(['small', 'small', 'large', undefined, undefined, undefined, undefined]);
  });
});

describe('a mark by area (ADR 0060 §3)', () => {
  const lines = [{ x: 0.1, y: 0.1, w: 0.6, h: 0.02 }, { x: 0.1, y: 0.13, w: 0.3, h: 0.02 }];
  const mark = { id: 'a1', blockId: 'b', rect: { x: 0.1, y: 0.1, w: 0.6, h: 0.05 }, rects: lines, title: 'Marked by area: the text here could not be matched. Highlight', category: 'highlight' as const };
  it('is drawn as its lines, named once', () => {
    const { container } = render(<RegionMarks regions={[mark]} />);
    expect(container.querySelectorAll('.region-anno.area[data-region-id="a1"]')).toHaveLength(2);
    expect(screen.getAllByRole('img')).toHaveLength(1);
    expect(screen.getByRole('img')).toHaveAccessibleName(/^Marked by area/);
  });
  it('is under the pointer on its lines only, not in the rest of its bounding box', () => {
    const host = document.createElement('div');
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 100, height: 100 } as DOMRect);
    const at = (x: number, y: number) => regionAt([mark], host, { clientX: 100 * x, clientY: 100 * y })?.id;
    expect([at(0.5, 0.11), at(0.2, 0.14), at(0.6, 0.14)]).toEqual(['a1', 'a1', undefined]);
  });
});

describe('selecting a region (REQ-RDR-07)', () => {
  it('gives the dragged rectangle as parts of the item, whichever way it was dragged, and never beyond it', () => {
    const { got, at } = setUp(false);
    at('pointerDown', 250, 250);
    at('pointerMove', 150, 100);
    at('pointerUp', 150, 100);
    at('pointerDown', 200, 250);
    at('pointerMove', 900, 900);
    at('pointerUp', 900, 900);
    expect(got.map(round)).toEqual([{ x: 0.25, y: 0.125, w: 0.5, h: 0.375 }, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }]);
  });

  it('takes a click for the whole item, but on a page for nothing; there smaller parts count', () => {
    const item = setUp(false);
    item.at('pointerDown', 150, 100);
    item.at('pointerUp', 150, 100);
    expect(item.got).toEqual([{ x: 0, y: 0, w: 1, h: 1 }]);
    document.body.replaceChildren();
    const page = setUp(true);
    page.at('pointerDown', 150, 100);
    page.at('pointerUp', 150, 100);
    page.key('Enter');
    expect(page.got).toEqual([]);
    page.at('pointerDown', 150, 100);
    page.at('pointerMove', 154, 108);
    page.at('pointerUp', 154, 108);
    expect(page.got.map(round)).toEqual([{ x: 0.25, y: 0.125, w: 0.02, h: 0.02 }]);
  });

  it('places a frame with the arrow keys, changes its size with Shift, keeps it inside, and takes it with Enter', () => {
    const { got, key } = setUp(true);
    key('ArrowLeft');
    key('ArrowRight');
    key('ArrowDown');
    key('ArrowRight', true);
    key('ArrowUp', true);
    key('Enter');
    for (let i = 0; i < 60; i++) { key('ArrowRight'); key('ArrowUp'); key('ArrowDown', true); }
    key(' ');
    expect(got.map(round)).toEqual([{ x: 0.27, y: 0.27, w: 0.52, h: 0.23 }, { x: 0.48, y: 0, w: 0.52, h: 1 }]);
  });

  it('forgets a drag that was cancelled', () => {
    const { got, at } = setUp(false);
    at('pointerDown', 150, 100);
    at('pointerMove', 250, 300);
    at('pointerCancel', 250, 300);
    at('pointerUp', 250, 300);
    expect(got).toEqual([]);
  });
});
