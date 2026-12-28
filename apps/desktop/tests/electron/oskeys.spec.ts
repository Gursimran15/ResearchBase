/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, packagedExe, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

// Run 4 W7: the keys of the owner's list once more, pressed through Windows itself (tools/os_keys_check.ps1) rather than
// handed to the page, so that the window's menu and the operating system see them as they see a keyboard.
// It takes the focus for about a minute: run only with RB_OS_KEYS=1, on Windows, at an unlocked screen. Against a packaged
// build (RB_PACKAGED=1) Ctrl+P in the reader would open the system's print dialog, which a test cannot press, so that one
// key is left out there, as in keys.spec.ts (review R4-5-03); every other key is pressed in both.
test.skip(process.platform !== 'win32' || process.env.RB_OS_KEYS !== '1', 'set RB_OS_KEYS=1 on Windows to press keys through the operating system');

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'tools', 'os_keys_check.ps1');
const PRINTS = packagedExe() === null;
let dataDir: string;
let app: ElectronApplication;
let page: Page;
const NAMES = ['Alpha caches', 'Bravo queues'];
const rows = () => page.locator('tr[data-id]');
const printed = () => app.evaluate(() => (globalThis as unknown as { __rbStats: { printed: { pages: number; bytes: number }[] } }).__rbStats.printed);
const windowZoom = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomLevel());

/** Brings the window to the front, then presses the keys through Windows. Nothing is sent to any other window. */
async function os(key: string): Promise<void> {
  const keys = [key];
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.show(); w.moveTop(); w.focus(); w.webContents.focus(); });
  const pid = app.process().pid!;
  let out: string;
  try {
    out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', SCRIPT, '-TargetPid', String(pid), '-Keys', ...keys], { encoding: 'utf8' });
  } catch (e) {
    const x = e as { status?: number; stdout?: string; stderr?: string };
    throw new Error(`os_keys_check.ps1 ended with ${x.status}: ${x.stdout ?? ''} ${x.stderr ?? ''}`.trim());
  }
  expect(out.trim()).toBe(`sent ${keys.length}`);
}

test.beforeAll(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir, { RB_TEST_PRINT_TO_PDF: '1', RB_HIDDEN: '0' }));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const from = path.join(dataDir, 'in');
  fs.mkdirSync(from);
  const paths = NAMES.map((n) => { const f = path.join(from, `${n}.pdf`); fs.writeFileSync(f, syntheticPdf([[n, 'Abstract', `Synthetic text about ${n}.`], ['Second page', `More synthetic text about ${n}.`]], { title: n })); return f; });
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles(paths);
  await page.getByRole('button', { name: 'Import 2' }).click();
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await expect(rows()).toHaveCount(2);
  await page.keyboard.press('Escape');
});
test.afterAll(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterAll] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

test('through Windows: Delete, Ctrl+Z, Shift+F10, Ctrl+S and Ctrl+P in the Library', async () => {
  await rows().first().click();
  await rows().first().focus();
  await os('{DEL}');
  await expect(rows()).toHaveCount(1);
  await os('^z');
  await expect(rows()).toHaveCount(2);
  await rows().first().focus();
  await os('+{F10}');
  await expect(page.getByRole('menu', { name: /Actions for the selected paper/ })).toBeVisible();
  await os('{ESC}');
  await os('^s');
  await expect(page.getByTestId('hint')).toContainText('Everything is saved as you go');
  await os('^p');
  await expect(page.getByTestId('hint')).toContainText('Open a paper or a wiki page to print it');
  expect(await printed()).toEqual([]);
});

test('through Windows, in the reader: Ctrl+Plus zooms the pages and not the window, Ctrl+A selects the page in view, Ctrl+P prints, Ctrl+W and Ctrl+Shift+T', async () => {
  await rows().filter({ hasText: 'Alpha caches' }).dblclick();
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  const before = await windowZoom();
  await os('^=');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('researchbase.reader.pdfZoom'))).not.toBe(null);
  expect(await windowZoom()).toBe(before);
  await page.locator('[data-pdf-page="1"]').click({ position: { x: 20, y: 20 } });
  await os('^a');
  const chosen = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  expect(chosen).toContain('Alpha caches');
  expect(chosen).not.toContain('More synthetic text');
  if (PRINTS) {
    await os('^p');
    await expect.poll(async () => (await printed()).length, { timeout: 30_000 }).toBe(1);
    expect((await printed())[0]!.pages).toBe(2);
  }
  const tabs = page.getByRole('tablist', { name: 'Open tabs' }).getByRole('tab');
  const count = await tabs.count();
  await os('^w');
  await expect(tabs).toHaveCount(count - 1);
  await os('^+t');
  await expect(tabs).toHaveCount(count);
});

test('through Windows, in the reader: Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z undo and redo a mark of this paper; X takes the eraser and Escape puts it down (Run 5 M2)', async () => {
  const doc = page.locator('[data-pdf-page="1"]');
  await expect(doc).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
  const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;
  const work = (await call<{ works: { work: { id: string; title: string } }[] }>('getSnapshot')).works.find((w) => w.work.title === 'Alpha caches')!.work.id;
  const count = async () => (await call<unknown[]>('ownAnnotations', [[work]])).length;
  const bar = page.getByRole('toolbar', { name: 'Marking tools' });
  await bar.getByRole('button', { name: 'Highlight', exact: true }).click();
  const words = page.locator('[data-pdf-page="1"] .textLayer span', { hasText: 'Synthetic text' });
  const b = (await words.boundingBox())!;
  await page.mouse.move(b.x + 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(count).toBe(1);
  await os('{ESC}');
  await os('^z');
  await expect.poll(count).toBe(0);
  await os('^y');
  await expect.poll(count).toBe(1);
  await os('^z');
  await expect.poll(count).toBe(0);
  await os('^+z');
  await expect.poll(count).toBe(1);
  const eraser = bar.getByRole('button', { name: 'Eraser', exact: true });
  await os('x');
  await expect(eraser).toHaveAttribute('aria-pressed', 'true');
  await os('{ESC}');
  await expect(eraser).toHaveAttribute('aria-pressed', 'false');
});

test('through Windows, outside the reader: Ctrl+Plus and Ctrl+Minus zoom the window, Ctrl+0 brings it back', async () => {
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  const before = await windowZoom();
  await os('^=');
  await expect.poll(windowZoom).toBeGreaterThan(before);
  await os('^-');
  await os('^-');
  await expect.poll(windowZoom).toBeLessThan(before);
  await os('^0');
  await expect.poll(windowZoom).toBe(0);
});
