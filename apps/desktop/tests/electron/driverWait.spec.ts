/// <reference types="node" />
import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { appDir, packagedExe, RELEASE_ON_MAC, removeDir, stopProgram, tempData } from './launch';

// K-47: with RB_WAIT_FOR_DRIVER=1 and the Node inspector listening, the window is made once Playwright has connected
// (electron/main.ts). These start the program without Playwright, so nobody calls the driver's function: the window
// must still come, after the wait, and the log must say why it was late. Without the inspector, or without the
// variable, it must not wait at all: the log line is how a wait shows, since every wait that ends without the driver
// writes it.
const require = createRequire(import.meta.url);
const SHOWN = 'startup: shell shown';
const LATE = 'startup: no test driver called within 20000 ms; the window is made without it';

function command(extra: string[]): { file: string; args: string[] } {
  const exe = packagedExe();
  if (exe) return { file: exe, args: extra };
  return { file: require('electron') as unknown as string, args: [...extra, path.join(appDir, 'dist-electron', 'main.cjs')] };
}

/**
 * Starts the program, waits up to 60 s for its log to say that the window was shown, and returns the log's lines and
 * the time it took. The program is always ended by stopProgram (SIGTERM, then SIGKILL: review R5-7a-g-01), and its
 * folder removed.
 */
async function startAndRead(file: string, args: string[], waitForDriver: boolean): Promise<{ lines: string[]; ms: number }> {
  const dir = tempData();
  const env: Record<string, string | undefined> = { ...process.env, RB_DATA_DIR: dir, RB_HIDDEN: '1', RB_WAIT_FOR_DRIVER: waitForDriver ? '1' : undefined };
  delete env.ELECTRON_RUN_AS_NODE;
  const began = Date.now();
  const child = spawn(file, args, { cwd: appDir, stdio: 'ignore', env });
  const log = path.join(dir, 'logs', 'researchbase.log');
  try {
    let lines: string[] = [];
    while (Date.now() - began < 60_000) {
      lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n') : [];
      if (lines.some((l) => l.includes(SHOWN))) return { lines, ms: Date.now() - began };
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`the program ended (${child.exitCode ?? child.signalCode}) before its window was shown; log:\n${lines.join('\n')}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`no window within 60 s; log:\n${lines.join('\n')}`);
  } finally {
    await stopProgram(child, 'driverWait', log);
    removeDir(dir);
  }
}

const waited = (lines: string[]) => lines.some((l) => l.includes('no test driver'));

test('with an inspector and no driver, the window still comes after the wait, and the log says why (K-47)', async () => {
  test.setTimeout(120_000);
  const { file, args } = command(['--inspect=0']);
  const { lines, ms } = await startAndRead(file, args, true);
  const late = lines.findIndex((l) => l.includes(LATE));
  expect(late, lines.join('\n')).toBeGreaterThanOrEqual(0);
  expect(lines.findIndex((l) => l.includes(SHOWN))).toBeGreaterThan(late);
  expect(ms).toBeGreaterThanOrEqual(20_000);
});

test('with an inspector but without RB_WAIT_FOR_DRIVER the window does not wait (K-47, review R5-7a-g-04)', async () => {
  test.setTimeout(120_000);
  const { file, args } = command(['--inspect=0']);
  const { lines } = await startAndRead(file, args, false);
  expect(waited(lines), lines.join('\n')).toBe(false);
});

test('without an inspector the window does not wait for a driver, whatever the environment says (K-47)', async () => {
  test.setTimeout(120_000);
  const { file, args } = command([]);
  const { lines } = await startAndRead(file, args, true);
  expect(waited(lines), lines.join('\n')).toBe(false);
});

test('the release build, whose inspector is refused, never waits for a driver (K-47)', async () => {
  test.skip(process.env.RB_PACKAGED !== '1', 'packaged release build only');
  test.setTimeout(120_000);
  const root = path.join(appDir, 'release', 'release');
  const sub = fs.readdirSync(root).find((d) => d.startsWith('ResearchBase-'));
  if (!sub) throw new Error('No packaged release build.');
  const exe = path.join(root, sub, process.platform === 'win32' ? 'ResearchBase.exe' : process.platform === 'darwin' ? 'ResearchBase.app/Contents/MacOS/ResearchBase' : 'researchbase');
  const { lines } = await startAndRead(exe, ['--inspect=0', ...RELEASE_ON_MAC], true);
  expect(waited(lines), lines.join('\n')).toBe(false);
});
