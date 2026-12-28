import { clientKeyOf, memoryRateLimiter, SIGN_IN_RULE } from './rateLimit';

describe('rate limits (SECURITY, V02_PLAN "Transport")', () => {
  it('allows the limit per window and key, then refuses until the window has passed', () => {
    const rl = memoryRateLimiter({ limit: 3, windowMs: 1000 });
    expect([0, 1, 2, 3].map(() => rl.take('a', 0))).toEqual([true, true, true, false]);
    // Another key has its own allowance.
    expect(rl.take('b', 10)).toBe(true);
    expect(rl.take('a', 999)).toBe(false);
    expect(rl.take('a', 1000)).toBe(true);
  });

  it('refuses a new key when full rather than evicting one still counting, and frees expired windows first', () => {
    const rl = memoryRateLimiter({ limit: 1, windowMs: 1000 }, 2);
    expect(rl.take('a', 0)).toBe(true);
    expect(rl.take('b', 0)).toBe(true);
    // Full: a third address is refused, and 'a' keeps its count (no reset by flooding).
    expect(rl.take('c', 500)).toBe(false);
    expect(rl.take('a', 500)).toBe(false);
    // After the windows expire, room is made.
    expect(rl.take('c', 1000)).toBe(true);
  });

  it('allows a person a few sign-ins but not a flood', () => {
    const rl = memoryRateLimiter(SIGN_IN_RULE);
    const results = Array.from({ length: SIGN_IN_RULE.limit + 5 }, (_, i) => rl.take('203.0.113.7', i));
    expect(results.filter(Boolean)).toHaveLength(SIGN_IN_RULE.limit);
    expect(SIGN_IN_RULE.limit).toBeGreaterThanOrEqual(10);
  });

  it('counts an IPv6 client by its /64 network and an IPv4 one by its address; anything else under one key (review M13-08)', () => {
    expect(clientKeyOf('203.0.113.7')).toBe('v4:203.0.113.7');
    expect(clientKeyOf('::ffff:203.0.113.7')).toBe('v4:203.0.113.7');
    expect(clientKeyOf('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('v6:2001:db8:1:2::/64');
    expect(clientKeyOf('2001:db8:1:2::1')).toBe('v6:2001:db8:1:2::/64');
    expect(clientKeyOf('[2001:DB8:0001:0002::ffff]')).toBe('v6:2001:db8:1:2::/64');
    expect(clientKeyOf('fe80::1%eth0')).toBe('v6:fe80:0:0:0::/64');
    expect(clientKeyOf('::1')).toBe('v6:0:0:0:0::/64');
    for (const bad of [undefined, null, '', 'localhost', '999.1.1.1', '1::2::3', '2001:db8:1:2:3:4:5:6:7', 'gggg::1', '2001:db8::1::']) expect([bad, clientKeyOf(bad)]).toEqual([bad, 'unknown']);
    // Many addresses of one /64 share one allowance.
    const rl = memoryRateLimiter({ limit: 2, windowMs: 1000 });
    expect(['::a', '::b', '::c'].map((s) => rl.take(clientKeyOf(`2001:db8:5:6${s}`), 0))).toEqual([true, true, false]);
  });

  it('drops expired windows from the front only, and still refuses when the live ones fill the table', () => {
    const rl = memoryRateLimiter({ limit: 1, windowMs: 1000 }, 3);
    expect(rl.take('a', 0)).toBe(true);
    expect(rl.take('b', 600)).toBe(true);
    expect(rl.take('c', 700)).toBe(true);
    // At 1000 'a' has expired: room for 'd'; 'b' and 'c' keep counting.
    expect(rl.take('d', 1000)).toBe(true);
    expect(rl.take('b', 1000)).toBe(false);
    expect(rl.take('e', 1100)).toBe(false);
  });
});
