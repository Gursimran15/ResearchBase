import { expect, test } from '@playwright/test';
import { retryLaunch } from './launch';

// K-47's retry is only for a handshake Playwright missed although the application showed its window (review R5-7a-c-03).
// That a program which exits at once fails at its first attempt was run as a script, outside Playwright's test runner,
// which fails a test on the launch's own error even when the test catches it: Playwright's launcher rejects the same
// error again from waits nobody awaits, and the worker fails the test on that (reviews R5-7a-c-03, R5-7a-d-03).
test('a failed launch is tried again only when the application’s log shows its window, at most twice (K-47, review R5-7a-c-03)', () => {
  // No log at all: the program never got as far as writing one.
  expect(retryLaunch(1, 3, 0, null)).toBe(false);
  // A log, but no new line that the window was shown: it did not start, whatever an earlier start wrote.
  expect(retryLaunch(1, 3, 0, 0)).toBe(false);
  expect(retryLaunch(1, 3, 2, 2)).toBe(false);
  // The window was shown and the handshake missed it: tried again, twice at most.
  expect(retryLaunch(1, 3, 0, 1)).toBe(true);
  expect(retryLaunch(2, 3, 1, 2)).toBe(true);
  expect(retryLaunch(3, 3, 2, 3)).toBe(false);
});
