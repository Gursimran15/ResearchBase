import { render, screen } from '@testing-library/react';
import { PopupMenu } from './Menu';

// A menu opened by the menu key is placed at the selection, which may have scrolled out of view (review R5-2-03).
describe('PopupMenu', () => {
  it('stays within the window on every side', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 200, height: 120, left: 0, top: 0, right: 200, bottom: 120, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    const at = (x: number, y: number) => {
      const { unmount } = render(<PopupMenu x={x} y={y} label="On the selection" items={[{ label: 'Claim', onSelect: () => undefined }]} onClose={() => undefined} />);
      const s = screen.getByRole('menu').style;
      const got = [parseFloat(s.left), parseFloat(s.top)];
      unmount();
      return got;
    };
    expect(at(-500, -900)).toEqual([8, 8]);
    expect(at(100, 50)).toEqual([100, 50]);
    expect(at(window.innerWidth + 100, window.innerHeight + 100)).toEqual([window.innerWidth - 208, window.innerHeight - 128]);
    vi.restoreAllMocks();
  });
});
