import type { GroupSchedule } from '@researchbase/domain/groups';

/** What a run tells the schedule: whether the server answered, or how long it asks to be left alone (0: not said). */
export interface RunEnd { ok: boolean; retryAfterMs: number }

/** After a change, so a person typing causes one exchange and not one per key. */
export const AFTER_WRITE_MS = 2_000;
export const AUTOMATIC_MS = 5 * 60_000;
const FIRST_RETRY_MS = 30_000;
const LAST_RETRY_MS = 15 * 60_000;
/** A server's wish is kept up to this; a mistaken one must not stop the exchange for good. */
const LONGEST_WISH_MS = 6 * 3_600_000;

/**
 * When to exchange with one group server (REQ-SYNC-11); each server has its own, so none holds back another (review
 * M23-03). Automatic: at the start, shortly after a change and every five minutes; scheduled: once the chosen interval
 * has passed since the last exchange; manual: only when asked. After a failure it waits longer each time, and never
 * asks a server sooner than that server allows. A person who asks is not made to wait.
 *
 * Waits are measured on a clock that is never set back or forward (`performance.now`); only the time of the last
 * exchange, which may be from before this start, is a date.
 */
export class ExchangeSchedule {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private due = Infinity;
  private notBefore = 0;
  private failures = 0;
  private restUntil = 0;
  private running: Promise<void> | null = null;
  /** The run that follows the one running, for the people who asked meanwhile (shared by all of them). */
  private next: Promise<void> | null = null;
  private stopped = false;

  /** `lastDone`: when the last exchange was completed, as a date in milliseconds; null when there was none. */
  constructor(private schedule: GroupSchedule, private readonly run: () => Promise<RunEnd>, private readonly lastDone: () => number | null = () => null) {}

  start(): void {
    if (this.schedule.frequency === 'automatic') this.at(performance.now());
    else if (this.schedule.frequency === 'scheduled') {
      const last = this.lastDone();
      // A date in the future means the clock was set back since: then the whole interval is waited once more at most.
      const passed = last === null ? Infinity : Math.max(0, Date.now() - last);
      this.at(performance.now() + Math.max(0, this.interval() - passed));
    }
  }

  set(schedule: GroupSchedule): void {
    this.schedule = schedule;
    this.clear();
    this.start();
  }

  /** Something waits to be sent. */
  wrote(): void {
    if (this.schedule.frequency === 'automatic') this.at(performance.now() + AFTER_WRITE_MS);
  }

  /**
   * The person asked, or the schedule did. A call while one runs gets a new run right after it, since the running one
   * may have begun before what the person just changed, or before the server could be reached (release rehearsal of
   * 2027-01-02); every call made meanwhile shares that one run.
   */
  now(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      // Also after a run that failed: `once` does not throw today, and the follow-up must not hang on it if it ever does.
      const follow = (): Promise<void> => { this.next = null; return this.now(); };
      this.next ??= this.running.then(follow, follow);
      return this.next;
    }
    this.running = this.once().finally(() => { this.running = null; });
    return this.running;
  }

  /** The server asked to be left alone, and that time has not passed. */
  get resting(): boolean {
    return performance.now() < this.restUntil;
  }

  stop(): void {
    this.stopped = true;
    this.clear();
  }

  private async once(): Promise<void> {
    this.clear();
    let end: RunEnd;
    try {
      end = await this.run();
    } catch {
      end = { ok: false, retryAfterMs: 0 };
    }
    const now = performance.now();
    this.restUntil = end.ok ? 0 : now + Math.min(end.retryAfterMs, LONGEST_WISH_MS);
    if (end.ok) {
      this.failures = 0;
      this.notBefore = 0;
    } else {
      const own = Math.min(FIRST_RETRY_MS * 2 ** this.failures, LAST_RETRY_MS);
      this.failures = Math.min(this.failures + 1, 10);
      this.notBefore = now + Math.min(Math.max(own, end.retryAfterMs), LONGEST_WISH_MS);
      // What was planned meanwhile waits as well.
      if (this.due < this.notBefore) this.clear();
    }
    if (this.schedule.frequency === 'manual') return;
    this.at(end.ok ? now + this.interval() : this.notBefore);
  }

  private interval(): number {
    return this.schedule.frequency === 'scheduled' ? this.schedule.minutes * 60_000 : AUTOMATIC_MS;
  }

  private at(when: number): void {
    const due = Math.max(when, this.notBefore);
    if (this.stopped || due >= this.due) return;
    this.clear();
    this.due = due;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.due = Infinity;
      // While one runs, what is due now may not be in it: it comes after, unless a run that began later is already
      // under way (one a person asked for meanwhile), which has it.
      if (this.running) void this.running.then(() => { if (!this.running) this.wrote(); });
      else void this.now();
    }, Math.max(0, Math.ceil(due - performance.now())));
    // It never keeps the process alive by itself.
    this.timer.unref?.();
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.due = Infinity;
  }
}
