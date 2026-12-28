import { first, type RecordDb } from './db';
import type { RateLimiter, RateRule } from './rateLimit';

/**
 * Rate limits counted in the record database, for a server that runs in many places at once and keeps nothing between
 * requests. The same windows as `memoryRateLimiter`. An attempt past the limit writes nothing, so one address cannot use
 * up what a database may write in a day. Addresses are removed when their window is over: with the next attempt of
 * anyone, or by the daily cleanup (`forgetAttempts`).
 */
export function sharedRateLimiter(db: RecordDb, name: string, rule: RateRule): RateLimiter {
  return {
    async take(key, nowMs) {
      const over = nowMs - rule.windowMs;
      const [, counted] = await db.batch([
        { sql: 'DELETE FROM attempt WHERE rule = ? AND started <= ?', params: [name, over] },
        { sql: 'INSERT INTO attempt (rule, key, started, n) VALUES (?, ?, ?, 1) ON CONFLICT (rule, key) DO UPDATE SET n = n + 1 WHERE n < ?', params: [name, key, nowMs, rule.limit] },
      ]);
      return counted!.changes === 1;
    },
    async allowed(key, nowMs) {
      const w = await first<{ n: number }>(db, 'SELECT n FROM attempt WHERE rule = ? AND key = ? AND started > ?', [name, key, nowMs - rule.windowMs]);
      return !w || w.n < rule.limit;
    },
  };
}

/** Removes what no rule counts any more. */
export async function forgetAttempts(db: RecordDb, nowMs: number, longestWindowMs: number): Promise<void> {
  await db.run('DELETE FROM attempt WHERE started <= ?', [nowMs - longestWindowMs]);
}
