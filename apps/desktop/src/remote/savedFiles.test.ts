import { keepUntilSaved, keptCount, saveEnded } from './savedFiles';

describe('addresses of files handed to the save dialog (review M20-09)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps an address while the dialog is open and gives it back when the download ends', () => {
    vi.useFakeTimers();
    const revoked: string[] = [];
    const revoke = (u: string) => { revoked.push(u); };
    keepUntilSaved('blob:a', revoke);
    keepUntilSaved('blob:b', revoke);
    // Ten minutes in the dialog: nothing is given back yet.
    vi.advanceTimersByTime(10 * 60_000);
    expect(revoked).toEqual([]);
    // A download that never was one of these (a text export) gives nothing back; the second may end first.
    saveEnded('blob:text-export', true, revoke);
    expect(revoked).toEqual([]);
    saveEnded('blob:b', true, revoke);
    expect(revoked).toEqual(['blob:b']);
    saveEnded('blob:a', true, revoke);
    expect(revoked).toEqual(['blob:b', 'blob:a']);
    expect(keptCount()).toBe(0);
    // An end nothing waits for changes nothing; the timers were cleared.
    saveEnded('blob:a', true, revoke);
    vi.advanceTimersByTime(60 * 60_000);
    expect(revoked).toEqual(['blob:b', 'blob:a']);
  });

  it('tells whoever handed it over whether it was saved (review M31-01)', async () => {
    vi.useFakeTimers();
    const ends = ['blob:d', 'blob:e', 'blob:f'].map((u) => keepUntilSaved(u, () => undefined));
    saveEnded('blob:e', false, () => undefined);
    saveEnded('blob:d', true, () => undefined);
    vi.advanceTimersByTime(30 * 60_000);
    expect(await Promise.all(ends)).toEqual([true, false, false]);
  });

  it('gives an address back after half an hour when no end is reported', () => {
    vi.useFakeTimers();
    const revoked: string[] = [];
    keepUntilSaved('blob:c', (u) => { revoked.push(u); });
    vi.advanceTimersByTime(30 * 60_000 - 1);
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(revoked).toEqual(['blob:c']);
    expect(keptCount()).toBe(0);
  });
});
