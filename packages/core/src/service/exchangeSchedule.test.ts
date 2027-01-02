import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AFTER_WRITE_MS, AUTOMATIC_MS, ExchangeSchedule, type RunEnd } from './exchangeSchedule';

const MIN = 60_000;
let runs: number[];
let end: RunEnd;
let hold: Promise<void> | null;
let s: ExchangeSchedule;
let t0: number;
const make = (frequency: 'automatic' | 'scheduled' | 'manual', minutes = 5) => {
  s = new ExchangeSchedule({ frequency, minutes }, async () => { runs.push(Date.now() - t0); await hold; return end; });
  return s;
};
beforeEach(() => { vi.useFakeTimers(); t0 = Date.now(); runs = []; end = { ok: true, retryAfterMs: 0 }; hold = null; });
afterEach(() => { s.stop(); vi.useRealTimers(); });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('when to exchange (REQ-SYNC-11)', () => {
  it('automatic: at the start, every five minutes, and once shortly after several changes', async () => {
    make('automatic').start();
    await pass(0);
    expect(runs).toEqual([0]);
    await pass(MIN);
    s.wrote(); await pass(500); s.wrote(); s.wrote();
    await pass(AFTER_WRITE_MS);
    expect(runs).toEqual([0, MIN + AFTER_WRITE_MS]);
    await pass(AUTOMATIC_MS);
    expect(runs).toEqual([0, MIN + AFTER_WRITE_MS, MIN + AFTER_WRITE_MS + AUTOMATIC_MS]);
  });

  it('scheduled: only at the interval; manual: only when asked', async () => {
    make('scheduled', 15).start();
    s.wrote();
    await pass(31 * MIN);
    // Never exchanged before, so once at the start.
    expect(runs).toEqual([0, 15 * MIN, 30 * MIN]);
    s.set({ frequency: 'manual', minutes: 15 });
    s.wrote();
    await pass(24 * 60 * MIN);
    expect(runs).toHaveLength(3);
    await s.now();
    await pass(24 * 60 * MIN);
    expect(runs).toHaveLength(4);
    s.set({ frequency: 'automatic', minutes: 15 });
    await pass(0);
    expect(runs).toHaveLength(5);
  });

  it('after failures it waits longer each time, also with changes waiting, and starts afresh once it works', async () => {
    end = { ok: false, retryAfterMs: 0 };
    make('automatic').start();
    await pass(10_000);
    s.wrote();
    await pass(MIN + 30_000);
    expect(runs).toEqual([0, 30_000, 90_000]);
    await pass(3 * 60 * MIN);
    const gaps = runs.slice(1).map((r, i) => r - runs[i]!);
    expect(Math.max(...gaps)).toBe(15 * MIN);
    end = { ok: true, retryAfterMs: 0 };
    await s.now();
    const at = runs.length;
    s.wrote();
    await pass(AFTER_WRITE_MS);
    expect(runs).toHaveLength(at + 1);
  });

  it('knows how long the server asked to be left alone, whoever asked last', async () => {
    end = { ok: false, retryAfterMs: 0 };
    make('manual');
    await s.now();
    // A failure is this computer's own reason to wait; the server asked for nothing.
    expect(s.resting).toBe(false);
    end = { ok: false, retryAfterMs: 2 * MIN };
    await s.now();
    await pass(2 * MIN - 1);
    expect(s.resting).toBe(true);
    await pass(1);
    expect(s.resting).toBe(false);
    await s.now();
    end = { ok: true, retryAfterMs: 0 };
    await s.now();
    expect(s.resting).toBe(false);
  });

  it('one success starts the waiting afresh: the next failure is tried again after the first pause', async () => {
    end = { ok: false, retryAfterMs: 0 };
    make('automatic').start();
    await pass(90_000);
    expect(runs).toEqual([0, 30_000, 90_000]);
    end = { ok: true, retryAfterMs: 0 };
    await s.now();
    end = { ok: false, retryAfterMs: 0 };
    runs = []; t0 = Date.now();
    await s.now();
    await pass(30_000);
    expect(runs).toEqual([0, 30_000]);
  });

  it('a server is not asked sooner than it allows, but a person who asks is not made to wait; a mistaken wish ends', async () => {
    end = { ok: false, retryAfterMs: 20 * MIN };
    make('automatic').start();
    await pass(0);
    s.wrote();
    await pass(20 * MIN - 1);
    expect(runs).toEqual([0]);
    await s.now();
    expect(runs).toHaveLength(2);
    end = { ok: false, retryAfterMs: Number.MAX_SAFE_INTEGER };
    await s.now();
    await pass(6 * 60 * MIN - 1);
    expect(runs).toHaveLength(3);
    await pass(1);
    expect(runs).toHaveLength(4);
    // The same in the scheduled rhythm.
    s.stop();
    runs = []; t0 = Date.now(); end = { ok: false, retryAfterMs: 20 * MIN };
    make('scheduled', 5).start();
    await pass(20 * MIN - 1);
    expect(runs).toEqual([0]);
    await pass(1);
    expect(runs).toEqual([0, 20 * MIN]);
  });

  it('M23-09: a chosen interval counts from the last exchange, and a failure in it is tried again as any other', async () => {
    let last: number | null = Date.now() - 50 * MIN;
    const from = () => { s = new ExchangeSchedule({ frequency: 'scheduled', minutes: 60 }, async () => { runs.push(Date.now() - t0); return end; }, () => last); s.start(); };
    from();
    await pass(10 * MIN - 1);
    expect(runs).toEqual([]);
    end = { ok: false, retryAfterMs: 0 };
    await pass(1 + 30_000);
    expect(runs).toEqual([10 * MIN, 10 * MIN + 30_000]);
    s.stop();
    // Longer ago than the interval, or never: now.
    for (const ago of [61 * MIN, null]) {
      runs = []; t0 = Date.now(); end = { ok: true, retryAfterMs: 0 };
      last = ago === null ? null : Date.now() - ago;
      from();
      await pass(0);
      expect(runs).toEqual([0]);
      s.stop();
    }
    // The clock was set back since: the interval at most, not until that date comes.
    runs = []; t0 = Date.now(); last = Date.now() + 30 * 24 * 60 * MIN;
    from();
    await pass(60 * MIN);
    expect(runs).toEqual([60 * MIN]);
  });

  it('M23-09: a clock set back during a wait does not make it longer', async () => {
    end = { ok: false, retryAfterMs: 0 };
    let n = 0;
    s = new ExchangeSchedule({ frequency: 'automatic', minutes: 5 }, async () => { n++; return end; });
    s.start();
    await pass(0);
    vi.setSystemTime(Date.now() - 24 * 60 * MIN);
    s.wrote();
    await pass(30_000);
    expect(n).toBe(2);
  });

  it('a change during an exchange is sent after it', async () => {
    let release!: () => void;
    hold = new Promise((r) => { release = r; });
    make('automatic').start();
    await pass(0);
    s.wrote();
    await pass(MIN);
    expect(runs).toEqual([0]);
    release();
    hold = null;
    await pass(AFTER_WRITE_MS);
    expect(runs).toEqual([0, MIN + AFTER_WRITE_MS]);
  });

  it('asking during an exchange runs once more right after it, once for every ask meanwhile, and answers after that run', async () => {
    let release!: () => void;
    hold = new Promise((r) => { release = r; });
    make('manual');
    const first = s.now();
    await pass(0);
    let answered = 0;
    void s.now().then(() => { answered = Date.now() - t0; });
    void s.now();
    await pass(MIN);
    expect(runs).toEqual([0]);
    const releaseFirst = release;
    hold = new Promise<void>((r) => { release = r; });
    // The first run ends; the second begins at once and is still running: the asks made meanwhile are not answered yet.
    releaseFirst();
    await first;
    await pass(0);
    expect(runs).toEqual([0, MIN]);
    expect(answered).toBe(0);
    await pass(MIN);
    release();
    hold = null;
    await pass(0);
    expect(answered).toBe(2 * MIN);
    expect(runs).toEqual([0, MIN]);
  });

  it('a change during an exchange is not sent twice when a person\'s ask already runs after it', async () => {
    let release!: () => void;
    hold = new Promise((r) => { release = r; });
    make('automatic').start();
    await pass(0);
    s.wrote();
    void s.now();
    await pass(MIN);
    release();
    hold = null;
    await pass(AFTER_WRITE_MS + MIN);
    expect(runs).toEqual([0, MIN]);
  });

  it('stopped while a follow-up waits: the ask is answered and nothing more runs (review R7-6e-05)', async () => {
    let release!: () => void;
    hold = new Promise((r) => { release = r; });
    make('manual');
    const first = s.now();
    await pass(0);
    let answered = false;
    void s.now().then(() => { answered = true; });
    s.stop();
    release();
    hold = null;
    await first;
    await pass(0);
    expect(answered).toBe(true);
    expect(runs).toEqual([0]);
  });

  it('a person who asked while a run ended with a server\'s wish is not made to wait; once it works, no rest is left', async () => {
    let release!: () => void;
    hold = new Promise((r) => { release = r; });
    make('automatic');
    end = { ok: false, retryAfterMs: 20 * MIN };
    const first = s.now();
    await pass(0);
    const asked = s.now();
    await pass(MIN);
    const releaseFirst = release;
    hold = null;
    releaseFirst();
    await first;
    expect(s.resting).toBe(true);
    end = { ok: true, retryAfterMs: 0 };
    await asked;
    expect(runs).toEqual([0, MIN]);
    expect(s.resting).toBe(false);
    await pass(AUTOMATIC_MS - 1);
    expect(runs).toEqual([0, MIN]);
    await pass(1);
    expect(runs).toEqual([0, MIN, MIN + AUTOMATIC_MS]);
  });

  it('a run that throws counts as a failure; after the end nothing runs', async () => {
    let n = 0;
    s = new ExchangeSchedule({ frequency: 'automatic', minutes: 5 }, async () => { n++; throw new Error('broken'); });
    s.start();
    await pass(30_000);
    expect(n).toBe(2);
    s.stop();
    s.wrote();
    await s.now();
    await pass(60 * MIN);
    expect(n).toBe(2);
  });
});
