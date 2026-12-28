/// <reference types="node" />
import { _electron as electron, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
 * Whether this system keeps secrets between starts: the operating system's protection for this user, and on Linux a
 * keyring rather than Chromium's plain-text fallback, which ResearchBase refuses (ADR 0018 §4). WSL and a bare window
 * manager have no keyring; there a sign-in lasts one session, by design.
 */
export async function keepsSecrets(app: ElectronApplication): Promise<boolean> {
  return app.evaluate(({ safeStorage }) => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'));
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
  const env = { ...process.env, RB_DATA_DIR: dataDir, RB_HIDDEN: '1', ...extraEnv } as Record<string, string>;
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
  const shown = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.includes('startup: shell shown')).length : null);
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
        console.log(`[launch] attempt ${attempt} of ${ATTEMPTS} failed, not retried: ${(e as Error).message.split('\n')[0]}; the application's log ${said}`);
        throw e;
      }
      lost += Date.now() - began;
      if (limit > 0) test.info().setTimeout(limit + lost);
      console.log(`[launch] retrying (attempt ${attempt + 1} of ${ATTEMPTS}) after: ${(e as Error).message.split('\n')[0]}; the application's log ${said}`);
    }
  }
  const output: string[] = [];
  app.process().stdout?.on('data', (d: Buffer) => output.push(`out: ${d}`));
  app.process().stderr?.on('data', (d: Buffer) => output.push(`err: ${d}`));
  try {
    const page = await app.firstWindow({ timeout: 30_000 });
    return { app, page };
  } catch (e) {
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
