import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { RailTip, tipText, useRailTip } from './RailTip';

function Rail({ collapsed }: { collapsed: boolean }) {
  const { tip, onFocus, onBlur } = useRailTip(collapsed);
  return (
    <>
      <aside onFocus={onFocus} onBlur={onBlur}>
        <button type="button" aria-label="Library" title="Library (Ctrl+2)">
          L
        </button>
        <button type="button" aria-label="Shared, 3" title="Shared (Ctrl+5)">
          S
        </button>
      </aside>
      <RailTip tip={tip} />
    </>
  );
}

const tip = () => screen.queryByTestId('rail-tip');

describe('the collapsed sidebar names its buttons on keyboard focus (B-48)', () => {
  it('shows the name and shortcut on keyboard focus, hidden from assistive technology', () => {
    render(<Rail collapsed />);
    fireEvent.keyDown(window, { key: 'Tab' });
    act(() => screen.getByRole('button', { name: 'Library' }).focus());
    expect(tip()?.textContent).toBe('Library (Ctrl+2)');
    expect(tip()?.getAttribute('aria-hidden')).toBe('true');
    // A name the title does not start with (a count added) is shown as named.
    act(() => screen.getByRole('button', { name: 'Shared, 3' }).focus());
    expect(tip()?.textContent).toBe('Shared, 3');
  });

  it('is dismissed by Escape and by blur, and not shown for a pointer or when the sidebar is open', () => {
    const { rerender } = render(<Rail collapsed />);
    fireEvent.keyDown(window, { key: 'Tab' });
    act(() => screen.getByRole('button', { name: 'Library' }).focus());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(tip()).toBeNull();
    act(() => screen.getByRole('button', { name: 'Shared, 3' }).focus());
    act(() => screen.getByRole('button', { name: 'Shared, 3' }).blur());
    expect(tip()).toBeNull();
    fireEvent.pointerDown(window);
    act(() => screen.getByRole('button', { name: 'Library' }).focus());
    expect(tip()).toBeNull();
    fireEvent.keyDown(window, { key: 'Tab' });
    rerender(<Rail collapsed={false} />);
    act(() => screen.getByRole('button', { name: 'Shared, 3' }).focus());
    expect(tip()).toBeNull();
  });

  it('follows the button: a changed name, a collapse from the keyboard, a scroll that takes it out of view (review M17-07)', async () => {
    const { rerender } = render(<Rail collapsed={false} />);
    fireEvent.keyDown(window, { key: 'Tab' });
    const shared = screen.getByRole('button', { name: 'Shared, 3' });
    act(() => shared.focus());
    expect(tip()).toBeNull();
    // Collapsed while it has focus: the tip appears without moving the focus.
    rerender(<Rail collapsed />);
    expect(tip()?.textContent).toBe('Shared, 3');
    // The count changes while it has focus.
    await act(async () => {
      shared.setAttribute('aria-label', 'Shared, 4');
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(tip()?.textContent).toBe('Shared, 4');
    // Scrolled out of view: the tip goes.
    shared.getBoundingClientRect = () => ({ top: -100, bottom: -60, left: 0, right: 40, width: 40, height: 40, x: 0, y: -100, toJSON: () => ({}) });
    act(() => {
      window.dispatchEvent(new Event('scroll'));
    });
    expect(tip()).toBeNull();
  });

  it('chooses the text from the name and the title', () => {
    const b = document.createElement('button');
    b.setAttribute('aria-label', 'Settings');
    b.title = 'Settings';
    expect(tipText(b)).toBe('Settings');
    b.removeAttribute('aria-label');
    expect(tipText(b)).toBe('Settings');
  });
});
