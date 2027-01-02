import { act, render, screen, fireEvent } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoreSnapshot } from '@researchbase/domain/client';

// Walkthrough W-I05: notices that only inform close on their own, each timed from its own arrival; the stack is capped.
type Notice = CoreSnapshot['notices'][number];
let setNotices: (n: Notice[]) => void = () => {};
const dismissed: string[] = [];
vi.mock('../core', () => ({
  useCore: () => ({ dismissNotice: (id: string) => { dismissed.push(id); setNotices(current.filter((n) => n.id !== id)); } }),
  useSnap: () => ({ notices: current }),
}));
const went: unknown[] = [];
vi.mock('../nav', () => ({ useNav: () => ({ goArea: (...a: unknown[]) => { went.push(a); } }) }));
let current: Notice[] = [];
const { Toasts, NOTICE_MS, UNDO_MS } = await import('./Toasts');

function Host() {
  const [, force] = useState(0);
  setNotices = (n) => { current = n; force((x) => x + 1); };
  return <Toasts />;
}
const n = (id: string, kind: Notice['kind'] = 'info'): Notice => ({ id, kind, text: `Notice ${id}` });

beforeEach(() => { vi.useFakeTimers(); current = []; dismissed.length = 0; went.length = 0; });
afterEach(() => vi.useRealTimers());

describe('Toasts', () => {
  it('closes each informing notice 9 s after it appeared, although later snapshots arrive', () => {
    render(<Host />);
    act(() => setNotices([n('a')]));
    act(() => vi.advanceTimersByTime(5000));
    // A new snapshot (a new array with the same notice) and a second notice do not restart the first one's time.
    act(() => setNotices([...current.map((x) => ({ ...x })), n('b')]));
    act(() => vi.advanceTimersByTime(4000));
    expect(dismissed).toEqual(['a']);
    act(() => vi.advanceTimersByTime(NOTICE_MS - 4000));
    expect(dismissed).toEqual(['a', 'b']);
  });

  it('a notice that can take something back stays longer', () => {
    render(<Host />);
    act(() => setNotices([{ ...n('u'), undo: { trashed: ['w'] } }, n('a')]));
    act(() => vi.advanceTimersByTime(UNDO_MS - 1000));
    expect(dismissed).toEqual(['a']);
    act(() => vi.advanceTimersByTime(1000));
    expect(dismissed).toEqual(['a', 'u']);
  });

  it('keeps the reminder of a backup until it is answered, and leads to the backups', () => {
    render(<Host />);
    act(() => setNotices([{ ...n('r', 'warning'), go: 'backup' }, n('a')]));
    act(() => vi.advanceTimersByTime(NOTICE_MS * 3));
    expect(dismissed).toEqual(['a']);
    fireEvent.click(screen.getByRole('button', { name: 'Back up…' }));
    expect(went).toEqual([['settings', { section: 'backup' }]]);
    expect(dismissed).toEqual(['a', 'r']);
  });

  it('keeps the news of an update until it is answered, and leads to the updates (ADR 0064)', () => {
    render(<Host />);
    act(() => setNotices([{ ...n('u'), go: 'updates' }]));
    act(() => vi.advanceTimersByTime(NOTICE_MS * 3));
    expect(dismissed).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'See the update…' }));
    expect(went).toEqual([['settings', { section: 'updates' }]]);
    expect(dismissed).toEqual(['u']);
  });

  it('keeps errors until dismissed, and shows at most three informing notices, counting the earlier ones', () => {
    render(<Host />);
    act(() => setNotices([n('e', 'error'), n('a'), n('b'), n('c'), n('d')]));
    expect(screen.queryByText('Notice a')).toBeNull();
    expect(screen.getByText('Notice d')).toBeInTheDocument();
    // The error is shown, although it came first (review M10-10).
    expect(screen.getByText('Notice e')).toBeInTheDocument();
    expect(screen.getByText('1 earlier notice')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(NOTICE_MS));
    expect(dismissed.sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(screen.getByText('Notice e')).toBeInTheDocument();
  });

  it('dismisses the earlier informing notices together, never an error unread (review M10-10)', () => {
    render(<Host />);
    act(() => setNotices([n('e1', 'error'), n('e2', 'error'), n('e3', 'error'), n('e4', 'error')]));
    // Four errors: all shown, none counted as earlier.
    for (const id of ['e1', 'e2', 'e3', 'e4']) expect(screen.getByText(`Notice ${id}`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dismiss earlier notices' })).toBeNull();
    act(() => setNotices([n('e1', 'error'), n('a'), n('b'), n('c'), n('d'), n('f')]));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss earlier notices' }));
    expect(dismissed).toEqual(['a', 'b']);
    expect(screen.getByText('Notice e1')).toBeInTheDocument();
  });
});
