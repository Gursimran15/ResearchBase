/**
 * Rate limits for unauthenticated routes: sign-in now, invitations with increment 3 (SECURITY, V02_PLAN "Transport").
 * Behind an interface, because a hosted server needs a counter its many places share (`attempts.ts`), while a server on
 * one computer counts in memory.
 */
export interface RateLimiter {
  /** Counts one attempt for the key; false once the key has used its allowance in the current window. */
  take(key: string, nowMs: number): boolean | Promise<boolean>;
  /** Whether the key has allowance left, without counting an attempt (for limits on failures only). */
  allowed(key: string, nowMs: number): boolean | Promise<boolean>;
}
/** One that answers at once. */
export interface LocalRateLimiter extends RateLimiter {
  take(key: string, nowMs: number): boolean;
  allowed(key: string, nowMs: number): boolean;
}

export interface RateRule {
  /** Attempts allowed per window. */
  limit: number;
  windowMs: number;
}

/** Sign-in attempts per client address: challenges and ID tokens together. */
export const SIGN_IN_RULE: RateRule = { limit: 30, windowMs: 10 * 60 * 1000 };
/**
 * Failed refreshes per client address (review M14-02). Valid refreshes are not counted: a refresh token is a 256-bit
 * secret, and a group behind one address refreshes every device every 15 minutes.
 */
export const REFRESH_FAILURE_RULE: RateRule = { limit: 30, windowMs: 10 * 60 * 1000 };
/** Successful sign-ins, that is devices created, per account. */
export const IDENTITY_RULE: RateRule = { limit: 20, windowMs: 60 * 60 * 1000 };
/** Invitation redemptions per client address (V02_PLAN increment 3): a secret is guessed only by trying. */
export const REDEEM_RULE: RateRule = { limit: 30, windowMs: 10 * 60 * 1000 };

/**
 * Fixed windows counted in memory, for a single process. At most `maxKeys` keys are tracked; when full, expired
 * windows are dropped first, and a new key is refused rather than evicting one still counting (so a flood of
 * addresses cannot reset the count of another). Refusing is deliberate (review M13-08): a flood from more distinct
 * clients than `maxKeys` within one window holds back new sign-ins until windows expire, and never lets an attempt
 * through uncounted. Windows are kept in the order they started, so expired ones are found at the front without a
 * scan of the whole table, as long as `nowMs` does not go back.
 */
export function memoryRateLimiter(rule: RateRule, maxKeys = 50_000): LocalRateLimiter {
  const windows = new Map<string, { start: number; count: number }>();
  return {
    take(key, nowMs) {
      let w = windows.get(key);
      if (w && nowMs - w.start >= rule.windowMs) {
        windows.delete(key);
        w = undefined;
      }
      if (!w) {
        if (windows.size >= maxKeys) {
          for (const [k, v] of windows) {
            if (nowMs - v.start < rule.windowMs) break;
            windows.delete(k);
          }
          if (windows.size >= maxKeys) return false;
        }
        w = { start: nowMs, count: 0 };
        windows.set(key, w);
      }
      w.count += 1;
      return w.count <= rule.limit;
    },
    allowed(key, nowMs) {
      const w = windows.get(key);
      return !w || nowMs - w.start >= rule.windowMs || w.count < rule.limit;
    },
  };
}

/**
 * The key a client address is counted under (review M13-08): an IPv4 address as it is (also when written as an
 * IPv4-mapped IPv6 address), an IPv6 address by its /64 network, since one subscriber is usually given a whole /64.
 * Anything unparsable is counted under one shared key, so it cannot escape the limit by being unparsable.
 */
export function clientKeyOf(address: string | undefined | null): string {
  const a = (address ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (v4 && v4[1]!.split('.').every((x) => Number(x) <= 255)) return `v4:${v4[1]}`;
  if (!/^[0-9a-f:]+$/.test(a) || !a.includes(':') || (a.match(/::/g) ?? []).length > 1) return 'unknown';
  const [head, tail] = a.includes('::') ? a.split('::') as [string, string] : [a, null];
  const h = head ? head.split(':') : [];
  const tl = tail === null ? [] : tail ? tail.split(':') : [];
  const missing = 8 - h.length - tl.length;
  if (tail === null ? h.length !== 8 : missing < 1) return 'unknown';
  const groups = [...h, ...Array(tail === null ? 0 : missing).fill('0'), ...tl];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return 'unknown';
  return `v6:${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
