/// <reference types="node" />
import { _electron as electron, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// fileURLToPath decodes %20 and the like: the repository may sit in a folder with spaces (review M1-15).
const here = path.dirname(fileURLToPath(import.meta.url));
export const appDir = path.resolve(here, '..', '..');

/**
 * Chromium draws a window that is never shown once a second, and Playwright waits for two drawings before each click:
 * 2 s a click, whatever the application does. Only for hidden windows: the measurements (perf.spec.ts,
 * readerPerf.spec.ts) show theirs and keep the pace a person has.
 */
const DRAW_HIDDEN = ['--disable-gpu-vsync', '--disable-frame-rate-limit'];

export function packagedExe(): string | null {
  if (process.env.RB_PACKAGED !== '1') return null;
  const dir = path.join(appDir, 'release', 'test');
  const sub = fs.readdirSync(dir).find((d) => d.startsWith('ResearchBase-'));
  if (!sub) throw new Error('No packaged test build; run npm run package first.');
  const exe = process.platform === 'win32' ? 'ResearchBase.exe' : process.platform === 'darwin' ? 'ResearchBase.app/Contents/MacOS/ResearchBase' : 'researchbase';
  return path.join(dir, sub, exe);
}

/**
 * Whether this system keeps secrets between starts: the operating system's protection for this user (Windows' DPAPI, the
 * Mac's keychain), and on Linux a keyring rather than Chromium's plain-text fallback, which ResearchBase refuses (ADR 0018
 * §4). WSL and a bare window manager have no keyring; there a sign-in lasts one session, by design. Where a run says the
 * system keeps them (`RB_EXPECT_KEYRING=1`, set in every job that runs the window tests, in both workflows), their
 * absence is a failure, not a reason for a test to skip: two group tests skipped silently on GitHub's Linux job before
 * (B-96, R5-7a-i-01, -j-05).
 */
export async function keepsSecrets(app: ElectronApplication): Promise<boolean> {
  const kept = await app.evaluate(({ safeStorage }) => ({ available: safeStorage.isEncryptionAvailable(), backend: process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : 'system' }));
  const keeps = kept.available && kept.backend !== 'basic_text';
  if (!keeps && process.env.RB_EXPECT_KEYRING === '1') {
    throw new Error(`this run expects a keyring (RB_EXPECT_KEYRING=1), but the system keeps no secrets (encryption available: ${kept.available}, backend: ${kept.backend}); B-96`);
  }
  return keeps;
}

export function tempData(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rb-electron-'));
}

/**
 * A data folder inside the person's own folder, as an installed ResearchBase has it: serving the library refuses a data
 * folder outside it (ADR 0051). On Windows the temporary folder is inside it already; on Linux and macOS it is not, so a
 * folder in the user's cache folder is taken there.
 */
export function tempDataAtHome(): string {
  const inside = path.relative(os.homedir(), os.tmpdir());
  if (inside && !inside.startsWith('..') && !path.isAbsolute(inside)) return tempData();
  const cache = path.join(os.homedir(), '.cache');
  fs.mkdirSync(cache, { recursive: true });
  return fs.mkdtempSync(path.join(cache, 'rb-electron-'));
}

/**
 * `executable`: another packaged build to start instead, such as an earlier version (wayBack.spec.ts). `args`: Chromium
 * switches for this start, such as `--force-device-scale-factor=1.5` for a display at 150 % (audit.spec.ts).
 */
// `chromiumSandbox: true`: on Linux, Playwright otherwise starts Electron with --no-sandbox (its default is false), so the
// tests would never run the program as a person starts it, in Chromium's sandbox (review R5-6j-01, D-149).
export async function launch(dataDir: string, extraEnv: Record<string, string> = {}, executable?: string, args: readonly string[] = []): Promise<{ app: ElectronApplication; page: Page }> {
  const exe = executable ?? packagedExe();
  // RB_WAIT_FOR_DRIVER: the test build makes its window only once the driver has connected (K-47, electron/main.ts).
  const env = { ...process.env, RB_DATA_DIR: dataDir, RB_HIDDEN: '1', RB_WAIT_FOR_DRIVER: '1', ...extraEnv } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const pace = [...(env.RB_HIDDEN === '1' ? DRAW_HIDDEN : []), ...args];
  const started = Date.now();
  const once = () => (exe
    ? electron.launch({ executablePath: exe, args: pace, env, timeout: 30_000, chromiumSandbox: true })
    : electron.launch({ args: [...pace, path.join(appDir, 'dist-electron', 'main.cjs')], cwd: appDir, env, timeout: 30_000, chromiumSandbox: true }));
  // K-47: Playwright's launch handshake with the packaged test build occasionally never completes although the
  // application has started. Retried only then, always logged, so the frequency stays visible: what the application
  // itself wrote since this attempt began says whether its window was shown (reviews M43-08, R5-7a-c-03). Anything
  // else, such as a program that exits at once or never shows its window, fails at the first attempt. Two retries since
  // GitHub's Windows runner, where 12 of about 70 launches needed one and 3 failed twice (2026-12-28); each retry gives
  // the test back the time its failed attempt took (R5-7a-c-02), and a third failure fails the test.
  const ATTEMPTS = 3;
  const log = path.join(dataDir, 'logs', 'researchbase.log');
  const count = (text: string) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.includes(text)).length : null);
  const shown = () => count('startup: shell shown');
  // The driver's wait (electron/main.ts) ended without the driver's call: K-47's race may be back, so it is said
  // after each launch, failed or not (review R5-7a-g-03).
  const FELL_BACK = 'startup: no test driver called';
  // Said again after the first window, failed or not: a wait can end after the launch returned (review R5-7a-h-02).
  let fellBackSeen = count(FELL_BACK) ?? 0;
  const sayFallBack = () => {
    const now = count(FELL_BACK) ?? 0;
    if (now > fellBackSeen) console.log(`[launch] the window was made without the driver's call ${now - fellBackSeen} time(s): RB_WAIT_FOR_DRIVER's 20 s passed`);
    fellBackSeen = Math.max(fellBackSeen, now);
  };
  // The test's limit as it was before any retry, and the time lost so far: each retry sets the limit to that sum, so a
  // hook in a slot of its own (beforeAll) gets back every lost attempt too, and a run with no limit (0) keeps none
  // (review R5-7a-d-01, -02).
  // In a beforeAll, test.info().timeout is the test's limit, not the hook's: a second launch() in the same hook would
  // start from it again and give back only its own loss. No hook launches twice (review R5-7a-e-04).
  const limit = inTest() ? test.info().timeout : 0;
  let lost = 0;
  let app: ElectronApplication | undefined;
  for (let attempt = 1; !app; attempt++) {
    const before = shown() ?? 0;
    const began = Date.now();
    try {
      app = await once();
    } catch (e) {
      const after = shown();
      const said = after === null ? 'does not exist' : after > before ? 'says that its window was shown' : 'does not say that its window was shown';
      if (!retryLaunch(attempt, ATTEMPTS, before, after)) {
        sayFallBack();
        console.log(`[launch] attempt ${attempt} of ${ATTEMPTS} failed, not retried: ${(e as Error).message.split('\n')[0]}; the application's log ${said}`);
        throw e;
      }
      lost += Date.now() - began;
      if (limit > 0) test.info().setTimeout(limit + lost);
      console.log(`[launch] retrying (attempt ${attempt + 1} of ${ATTEMPTS}) after: ${(e as Error).message.split('\n')[0]}; the application's log ${said}`);
    }
  }
  sayFallBack();
  const output: string[] = [];
  app.process().stdout?.on('data', (d: Buffer) => output.push(`out: ${d}`));
  app.process().stderr?.on('data', (d: Buffer) => output.push(`err: ${d}`));
  try {
    const page = await app.firstWindow({ timeout: 30_000 });
    sayFallBack();
    return { app, page };
  } catch (e) {
    sayFallBack();
    const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ url: w.webContents.getURL(), loading: w.webContents.isLoading(), visible: w.isVisible() }))).catch((x: Error) => `evaluate failed: ${x.message}`);
    await app.close().catch(() => {});
    throw new Error(`no window after ${Date.now() - started} ms; windows: ${JSON.stringify(windows)}; output:\n${output.join('').slice(-3000)}`, { cause: e });
  }
}

/**
 * Whether a failed launch handshake is tried again (K-47, review R5-7a-c-03): only while attempts remain, and only when
 * the application's log, `after` the failed attempt, counts more lines saying its window was shown than `before` it.
 * `after` is null when there is no log at all.
 */
export function retryLaunch(attempt: number, attempts: number, before: number, after: number | null): boolean {
  return attempt < attempts && after !== null && after > before;
}

/** Whether a Playwright test is running: test.info() throws outside one. */
function inTest(): boolean {
  try {
    test.info();
    return true;
  } catch {
    return false;
  }
}

/** Whether a program started with `spawn` has ended, within `ms`: by itself, or by a signal (`signalCode`). */
export function ended(child: ChildProcess, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
    const t = setTimeout(() => resolve(false), ms);
    child.once('exit', () => { clearTimeout(t); resolve(true); });
  });
}

/**
 * Ends a program started with `spawn`: SIGTERM, then SIGKILL after 15 s, so that no wait is without a limit. A program
 * that needed SIGKILL is logged with `label`, with the last lines of its own log when `logFile` is given (B-93: on
 * GitHub's macOS runners the release build was still running two hours after a SIGTERM; reviews R5-7a-g-01).
 */
export async function stopProgram(child: ChildProcess, label: string, logFile?: string): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill();
    if (!(await ended(child, 15_000))) {
      // Killed first, the log read after, guarded: a read that fails leaves no program running (review R5-7a-h-03).
      child.kill('SIGKILL');
      let tail = '(no log)';
      try {
        if (logFile && fs.existsSync(logFile)) tail = fs.readFileSync(logFile, 'utf8').trimEnd().split('\n').slice(-15).join('\n');
      } catch (e) {
        tail = `(the log could not be read: ${(e as Error).message})`;
      }
      console.log(`[${label}] the program did not end within 15 s of SIGTERM; killed. The end of its log:\n${tail}`);
      if (!(await ended(child, 15_000))) console.log(`[${label}] the program was still running 15 s after SIGKILL (process ${child.pid})`);
    }
  }
  await new Promise((r) => setTimeout(r, 500));
}

/**
 * Chromium switches for a start of the *release* build in a test on macOS: the system's keychain replaced by
 * Chromium's stand-in. The release build is another binary than the test build that made the keychain item of this
 * application's name, so macOS may ask a person whether it may read the item, and nobody answers on a runner. A lead
 * of review R5-7a-g for B-93, not verified on a Mac. None of these tests asserts anything about the keychain, but on a
 * Mac their starts then do not show the release build with the real keychain, whose first use at start-up is
 * `vault.prepare()` (review R5-7a-h-04). Put it after a script's path, never after `-e`: in Node mode a switch there is
 * refused as a bad option before any code runs (review R5-7a-h-01).
 */
export const RELEASE_ON_MAC: readonly string[] = process.platform === 'darwin' ? ['--use-mock-keychain'] : [];

export function removeDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** Serious and critical violations axe-core finds in what the window shows (WCAG 2.1 A and AA), as ux.spec.ts checks the areas. */
export async function axeViolations(p: Page): Promise<string[]> {
  if (!(await p.evaluate(() => 'axe' in globalThis))) await p.evaluate(fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8'));
  return p.evaluate(async () => {
    const axe = (globalThis as unknown as { axe: { run: (c: Document, o: unknown) => Promise<{ violations: { id: string; impact: string | null; nodes: { html: string }[] }[] }> } }).axe;
    const r = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes[0]!.html.slice(0, 200)}`);
  });
}
