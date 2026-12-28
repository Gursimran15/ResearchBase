import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DraftArea, DraftLine, PAUSE_MS } from './useDraft';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('a text that is written over minutes (review M36-10)', () => {
  it('is saved after a pause, once, and not at every key', async () => {
    const save = vi.fn(async () => undefined);
    render(<DraftArea saved="" save={save} />);
    type('A');
    await pass(PAUSE_MS - 1);
    type('A cache');
    await pass(PAUSE_MS - 1);
    expect(save).not.toHaveBeenCalled();
    await pass(1);
    expect(save.mock.calls).toEqual([['A cache', '']]);
    await act(async () => { fireEvent.blur(box()); });
    await pass(PAUSE_MS * 5);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the field is left', () => { fireEvent.blur(box()); }],
    ['the window closes', () => { window.dispatchEvent(new Event('pagehide')); }],
    ['the paper is closed', (unmount: () => void) => { unmount(); }],
  ])('is saved when %s', async (_, leave) => {
    const save = vi.fn(async () => undefined);
    const { unmount } = render(<DraftLine saved="Before" save={save} />);
    await act(async () => { leave(() => undefined); });
    expect(save).not.toHaveBeenCalled();
    type('Typed');
    await act(async () => { leave(unmount); });
    expect(save.mock.calls).toEqual([['Typed', 'Before']]);
    unmount();
    await pass(PAUSE_MS * 2);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('what comes back does not take the place of newer typing, and a change from elsewhere is shown', async () => {
    const done: (() => void)[] = [];
    const save = vi.fn(() => new Promise<void>((r) => { done.push(r); }));
    const { rerender } = render(<DraftArea saved="" save={save} />);
    type('One');
    await pass(PAUSE_MS);
    type('One two');
    rerender(<DraftArea saved="One" save={save} />);
    expect(box().value).toBe('One two');
    await pass(PAUSE_MS);
    // Both are on their way: the first that comes back is an older state.
    rerender(<DraftArea saved="One " save={save} />);
    expect(box().value).toBe('One two');
    rerender(<DraftArea saved="One two" save={save} />);
    await act(async () => { for (const d of done) d(); });
    expect(save.mock.calls).toEqual([['One', ''], ['One two', 'One']]);
    rerender(<DraftArea saved="From another place" save={save} />);
    expect(box().value).toBe('From another place');
    await act(async () => { fireEvent.blur(box()); });
    expect(save).toHaveBeenCalledTimes(2);
    type('Newer');
    rerender(<DraftArea saved="From a third" save={save} />);
    expect(box().value).toBe('Newer');
  });

  it('what could not be saved stays, is said, and is tried again', async () => {
    const save = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('The disk is full.'));
    render(<DraftArea saved="" save={save} />);
    type('Mine');
    await pass(PAUSE_MS);
    expect(screen.getByRole('alert').textContent).toBe('The disk is full.');
    expect(box().value).toBe('Mine');
    await act(async () => { fireEvent.blur(box()); });
    expect(save.mock.calls).toEqual([['Mine', ''], ['Mine', '']]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('what is tried again after a failure is written from the text that was saved last, not from the first', async () => {
    const save = vi.fn(async () => undefined);
    render(<DraftArea saved="" save={save} />);
    type('One');
    await pass(PAUSE_MS);
    // Answered, while the text as it stands now has not come back yet.
    save.mockRejectedValueOnce(new Error('The disk is full.'));
    type('One two');
    await pass(PAUSE_MS);
    await act(async () => { fireEvent.blur(box()); });
    expect(save.mock.calls).toEqual([['One', ''], ['One two', 'One'], ['One two', 'One']]);
  });

  it('a save that failed behind another that was typed after it is made good by that one (review M38-12)', async () => {
    let fail = () => undefined as void;
    // As the core does: a text is taken only where the one it was written from still stands.
    let stands = '';
    const save = vi.fn(async (now: string, before: string) => {
      if (now === 'One') await new Promise<void>((_, r) => { fail = () => r(new Error('The disk is full.')); });
      if (before !== stands) throw new Error('Changed in another place.');
      stands = now;
    });
    render(<DraftArea saved="" save={save as never} />);
    type('One');
    await pass(PAUSE_MS);
    type('One two');
    await act(async () => { fail(); });
    await pass(PAUSE_MS);
    expect(stands).toBe('One two');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('and also where both were on their way at once', async () => {
    const fails: (() => void)[] = [];
    let stands = '';
    const save = vi.fn((now: string, before: string) => new Promise<void>((done, not) => {
      fails.push(() => { if (save.mock.calls.length === 2 && now === 'One') not(new Error('The disk is full.')); else if (before !== stands) not(new Error('Changed in another place.')); else { stands = now; done(); } });
    }));
    render(<DraftArea saved="" save={save as never} />);
    type('One');
    await pass(PAUSE_MS);
    type('One two');
    await pass(PAUSE_MS);
    await act(async () => { fails[0]!(); });
    await act(async () => { fails[1]!(); });
    await act(async () => { fails[2]?.(); });
    expect(save.mock.calls).toEqual([['One', ''], ['One two', 'One'], ['One two', '']]);
    expect(stands).toBe('One two');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a change from elsewhere that came while a save was on its way is shown once that is answered', async () => {
    let done = () => undefined as void;
    const save = vi.fn(() => new Promise<void>((r) => { done = r; }));
    const { rerender } = render(<DraftArea saved="" save={save} />);
    type('One');
    await pass(PAUSE_MS);
    rerender(<DraftArea saved="One, and more" save={save} />);
    expect(box().value).toBe('One');
    await act(async () => { done(); });
    expect(box().value).toBe('One, and more');
  });

  it('an answer that comes before what it changed does not bring the older text back', async () => {
    const save = vi.fn(async () => undefined);
    const { rerender } = render(<DraftArea saved="Before" save={save} />);
    type('After');
    await pass(PAUSE_MS);
    expect(box().value).toBe('After');
    rerender(<DraftArea saved="After" save={save} />);
    rerender(<DraftArea saved="Before" save={save} />);
    expect(box().value).toBe('Before');
  });
});
