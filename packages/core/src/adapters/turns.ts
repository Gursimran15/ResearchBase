/** Clock and wait, injected for tests. */
export interface Pacing {
  now(): number;
  sleep(ms: number): Promise<void>;
}
export const REAL_TIME: Pacing = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/**
 * The longest pause a service's Retry-After is followed for; longer ones are capped. A day, so that a budget spent until the next
 * day is kept as the service says it (Run 4 W3: OpenAlex asked for eleven hours, and an hour was shown as its answer).
 */
export const MAX_PAUSE_MS = 24 * 60 * 60 * 1000;

/** Seconds or an HTTP date, as Retry-After gives them; null when absent or unreadable. */
export function retryAfterMs(value: string | undefined, now: number): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d{1,9}$/.test(v)) return Number(v) * 1000;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : Math.max(0, t - now);
}

/**
 * Whose turn it is at each public service, for the whole application: one request at a time, the next not sooner than the
 * service asks for (arXiv: one connection, three seconds), and none while it asked for a pause (review M9-02).
 */
export class Turns {
  private readonly last = new Map<string, Promise<void>>();
  private readonly nextAt = new Map<string, number>();
  private readonly pausedUntil = new Map<string, number>();

  constructor(private readonly pacing: Pacing = REAL_TIME) {}

  /** How long the service still asks to be left alone. */
  paused(service: string): number {
    return Math.max(0, (this.pausedUntil.get(service) ?? 0) - this.pacing.now());
  }

  /** Keeps a pause the service asked for, and says how long it is. */
  pause(service: string, after: string | undefined, otherwise: number): number {
    const now = this.pacing.now();
    const ms = Math.min(retryAfterMs(after, now) ?? otherwise, MAX_PAUSE_MS);
    this.pausedUntil.set(service, now + ms);
    return ms;
  }

  /** Forgets a pause: what it was asked for has changed (a key now gives a budget of its own). */
  resume(service: string): void {
    this.pausedUntil.delete(service);
  }

  now(): number { return this.pacing.now(); }

  async run<T>(service: string, spacing: number, send: () => Promise<T>): Promise<T> {
    const before = this.last.get(service);
    let done = () => {};
    this.last.set(service, new Promise((r) => { done = r; }));
    try {
      await before;
      const now = this.pacing.now();
      const at = Math.max(now, this.nextAt.get(service) ?? 0);
      this.nextAt.set(service, at + spacing);
      if (at > now) await this.pacing.sleep(at - now);
      return await send();
    } finally {
      done();
    }
  }
}

/** When a pause ends, as a person reads it: seconds while it is short, otherwise the time of day of this computer. */
export function pauseSaid(ms: number, now: number): string {
  if (ms <= 120_000) return `for ${Math.max(1, Math.ceil(ms / 1000))} s`;
  const end = new Date(now + ms);
  const at = `${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`;
  return new Date(now).toDateString() === end.toDateString() ? `until ${at}` : `until tomorrow at ${at}`;
}
