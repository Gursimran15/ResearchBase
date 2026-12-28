import { describe, expect, it } from 'vitest';
import { isLoopbackHost, plainHttpHere, syncRoute } from './syncRoute';

describe('the group server route (review M54-02)', () => {
  it('runs in offline mode only at a name of this computer that never asks DNS', () => {
    for (const at of ['http://127.0.0.1:8787', 'http://localhost:8787', 'http://[::1]:8787', 'https://127.0.0.1:8787']) expect(syncRoute(at).loopback, at).toBe(true);
    for (const at of ['https://x.localhost', 'https://0.0.0.0', 'https://lab.example.org']) expect(syncRoute(at).loopback, at).toBe(false);
  });

  it('allows plain http at those names only, while the wide rule still counts every name of this computer', () => {
    for (const bad of ['http://x.localhost:8787', 'http://0.0.0.0:8787', 'http://lab.example.org']) expect(() => syncRoute(bad), bad).toThrow(/https/);
    expect(['x.localhost', '0.0.0.0'].map(isLoopbackHost)).toEqual([true, true]);
    expect(['x.localhost', '0.0.0.0', 'localhost', '127.0.0.1', '[::1]'].map(plainHttpHere)).toEqual([false, false, true, true, true]);
  });
});
