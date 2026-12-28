import { MAX_PAUSE_MS, pauseSaid, retryAfterMs, Turns } from './turns';
import { resetAt } from './scholarly';

// Review R4-2-11: the pauses and reset times of the public services, tested on their own.
const NOW = Date.UTC(2026, 11, 21, 10, 0, 0);

describe('pauses a service asks for', () => {
  it('Retry-After as seconds or as a date; nothing readable gives null', () => {
    expect(retryAfterMs('60', NOW)).toBe(60_000);
    expect(retryAfterMs(new Date(NOW + 90_000).toUTCString(), NOW)).toBe(90_000);
    expect(retryAfterMs(new Date(NOW - 5_000).toUTCString(), NOW)).toBe(0);
    for (const v of [undefined, '', 'soon', '1e3']) expect(retryAfterMs(v, NOW), String(v)).toBeNull();
    // Read as a date long past: no pause, which is harmless.
    expect(retryAfterMs('-5', NOW)).toBe(0);
  });

  it('a pause is kept for a day at most, and no longer; a key that changes ends it', () => {
    let now = NOW;
    const turns = new Turns({ now: () => now, sleep: async () => {} });
    expect(turns.pause('openalex', '200000', 1_000)).toBe(MAX_PAUSE_MS);
    expect(turns.paused('openalex')).toBe(MAX_PAUSE_MS);
    now += MAX_PAUSE_MS - 1;
    expect(turns.paused('openalex')).toBe(1);
    now += 1;
    expect(turns.paused('openalex')).toBe(0);
    // Without a Retry-After, the service's usual pause.
    expect(turns.pause('crossref', undefined, 30_000)).toBe(30_000);
    turns.resume('crossref');
    expect(turns.paused('crossref')).toBe(0);
  });

  it('X-RateLimit-Reset as seconds from now, as seconds since 1970, and as a date', () => {
    expect(resetAt('120', NOW)).toBe(NOW + 120_000);
    expect(resetAt(String(Math.floor(NOW / 1000) + 3600), NOW)).toBe(Math.floor(NOW / 1000) * 1000 + 3_600_000);
    expect(resetAt(new Date(NOW + 7_200_000).toUTCString(), NOW)).toBe(NOW + 7_200_000);
    expect(resetAt(undefined, NOW)).toBeNull();
    expect(resetAt('later', NOW)).toBeNull();
  });

  it('says a short pause in seconds, a long one as a time of day, and one past midnight as tomorrow', () => {
    expect(pauseSaid(500, NOW)).toBe('for 1 s');
    expect(pauseSaid(120_000, NOW)).toBe('for 120 s');
    const at = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    const evening = new Date(2026, 11, 21, 22, 0, 0).getTime();
    expect(pauseSaid(30 * 60_000, evening)).toBe(`until ${at(evening + 30 * 60_000)}`);
    expect(pauseSaid(3 * 3_600_000, evening)).toBe(`until tomorrow at ${at(evening + 3 * 3_600_000)}`);
  });

  it('one request at a time per service, spaced as the service asks', async () => {
    let now = NOW;
    const slept: number[] = [];
    const turns = new Turns({ now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; } });
    const order: number[] = [];
    await Promise.all([1, 2, 3].map((n) => turns.run('arxiv', 3_000, async () => { order.push(n); })));
    expect(order).toEqual([1, 2, 3]);
    expect(slept).toEqual([3_000, 3_000]);
  });
});
