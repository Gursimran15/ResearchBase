import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ended, removeDir, retryLaunch, stopProgram, tempData } from './launch';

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

// B-93, review R5-7a-g-01: a program that does not end on SIGTERM is killed, within limits, and that is said with the
// end of its log. On Windows kill() ends a process at once, so there it only must end.
test('stopProgram ends a program that ignores SIGTERM, within its limits, and says so with its log (review R5-7a-g-01)', async () => {
  test.setTimeout(60_000);
  const dir = tempData();
  const log = path.join(dir, 'program.log');
  fs.writeFileSync(log, 'first line\nlast line of the program\n');
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.stdout.write('ready\\n'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
  const said: string[] = [];
  const keep = console.log;
  console.log = (...a: unknown[]) => { said.push(a.join(' ')); };
  try {
    // The child says when its handler is installed, however slowly it starts (review R5-7a-h-03).
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('the child did not start within 20 s')), 20_000);
      child.stdout!.on('data', (d: Buffer) => { if (String(d).includes('ready')) { clearTimeout(t); resolve(); } });
    });
    const began = Date.now();
    await stopProgram(child, 'probe', log);
    expect(await ended(child, 0)).toBe(true);
    if (process.platform !== 'win32') {
      expect(child.signalCode).toBe('SIGKILL');
      expect(Date.now() - began).toBeGreaterThanOrEqual(15_000);
      expect(said.join('\n')).toContain('[probe] the program did not end within 15 s of SIGTERM; killed. The end of its log:\nfirst line\nlast line of the program');
    }
  } finally {
    console.log = keep;
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    removeDir(dir);
  }
});
