/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, packagedExe, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

// Run 4 W7 and W10: the keys of a Windows program, printing, zoom, Trash on the rail, a menu on a row, and the network log,
// in the built application. Printing writes a PDF in place of the system's dialog, which a test cannot press
// (RB_TEST_PRINT_TO_PDF, unpacked builds only); the dialog itself is not exercised here.
let dataDir: string;
let app: ElectronApplication;
let page: Page;
const NAMES = ['Alpha caches', 'Bravo queues'];
const rows = () => page.locator('tr[data-id]');
/** A packaged build shows the system's print dialog, which a test cannot press: the PDF in its place is for unpacked builds. */
const PRINTS = packagedExe() === null;
const printed = () => app.evaluate(() => (globalThis as unknown as { __rbStats: { printed: { pages: number; bytes: number }[] } }).__rbStats.printed);
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;
const windowZoom = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomLevel());

test.beforeAll(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir, { RB_TEST_PRINT_TO_PDF: '1' }));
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

test('Delete moves a paper to Trash, Ctrl+Z brings it back; Trash is on the rail; a right-click and Shift+F10 open the actions', async () => {
  await rows().first().click();
  await rows().first().focus();
  await page.keyboard.press('Delete');
  await expect(rows()).toHaveCount(1);
  // On the rail, with its count (the Library's folder tree names Trash too).
  const rail = page.locator('.rail-item[title^="Trash"]');
  await expect(rail).toHaveAttribute('title', /Trash: 1 paper/);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(rows()).toHaveCount(2);
  // Nothing more to undo: said, and the window's own undo does nothing.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('hint')).toContainText('Nothing to undo here');
  await rows().first().click({ button: 'right' });
  const menu = page.getByRole('menu', { name: /Actions for the selected paper/ });
  await expect(menu.getByRole('menuitem', { name: /Move to Trash/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await rows().first().focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await rail.click();
  await expect(page.getByRole('table', { name: 'Trash' }).or(page.getByText(/Trash is empty|Nothing in Trash/i)).first()).toBeVisible();
});

test('the Menu key opens a row’s actions, and an action is chosen with the arrow keys and Enter alone (review R4-2-10)', async () => {
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await rows().first().click();
  await rows().first().focus();
  await page.keyboard.press('ContextMenu');
  const menu = page.getByRole('menu', { name: /Actions for the selected paper/ });
  await expect(menu).toBeVisible();
  // Down to *Graph of these papers*, by the keys alone.
  for (let i = 0; i < 30; i++) {
    if (await menu.getByRole('menuitem', { name: 'Graph of these papers' }).evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press('ArrowDown');
  }
  await expect(menu.getByRole('menuitem', { name: 'Graph of these papers' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Graph of these papers' })).toBeVisible();
  await expect(page.locator('[data-node-id]')).toHaveCount(1);
});

test('Ctrl+S says that everything is saved; Ctrl+P outside a paper says where printing is', async () => {
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByTestId('hint')).toContainText('Everything is saved as you go');
  await page.keyboard.press('ControlOrMeta+p');
  await expect(page.getByTestId('hint')).toContainText('Open a paper or a wiki page to print it');
  expect(await printed()).toEqual([]);
});

test('in the reader, Ctrl+Plus zooms the pages and not the window, Ctrl+P prints every page, Ctrl+W and Ctrl+Shift+T close and reopen', async () => {
  await rows().filter({ hasText: 'Alpha caches' }).dblclick();
  await expect(page.locator('[data-pdf-page]').first()).toBeVisible({ timeout: 20_000 });
  const before = await windowZoom();
  await page.keyboard.press('ControlOrMeta+Equal');
  await expect.poll(windowZoom).toBe(before);
  if (PRINTS) {
    await page.keyboard.press('ControlOrMeta+p');
    await expect.poll(async () => (await printed()).length, { timeout: 30_000 }).toBe(1);
    expect((await printed())[0]!.pages).toBe(2);
  }
  const tabs = page.getByRole('tablist', { name: 'Open tabs' }).getByRole('tab');
  const count = await tabs.count();
  await page.keyboard.press('ControlOrMeta+w');
  await expect(tabs).toHaveCount(count - 1);
  await page.keyboard.press('ControlOrMeta+Shift+T');
  await expect(tabs).toHaveCount(count);
  await expect(page.getByRole('tab', { name: /Alpha caches/ })).toHaveAttribute('aria-selected', 'true');
});

test('outside the reader, Ctrl+Plus and Ctrl+0 zoom the window, and Ctrl+0 brings it back', async () => {
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  const before = await windowZoom();
  await page.keyboard.press('ControlOrMeta+Equal');
  await expect.poll(windowZoom).toBeGreaterThan(before);
  await page.keyboard.press('ControlOrMeta+0');
  await expect.poll(windowZoom).toBe(0);
});

test('the shortcut sheet is searched, and Settings › Diagnostics shows the network log without content', async () => {
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await page.keyboard.press('?');
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('searchbox', { name: 'Search the shortcuts' }).fill('trash');
  await expect(sheet.locator('dt')).toHaveText(['Delete', 'Ctrl+Z']);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Diagnostics' }).click();
  await expect(page.getByRole('heading', { name: 'Diagnostics' })).toBeVisible();
  await expect(page.getByTestId('network-log-empty').or(page.getByRole('table', { name: 'Network log' }))).toBeVisible();
  await page.getByRole('button', { name: 'About' }).click();
  await expect(page.getByText(/built from [0-9a-f]{7,}|built from unknown/)).toBeVisible();
});

test('on a wiki page Ctrl+S saves and Ctrl+P prints it; on a paper’s made page Ctrl+P prints that (review R4-2-10)', async () => {
  const snap = await call<{ workspaces: { id: string }[]; works: { work: { id: string; title: string } }[] }>('getSnapshot');
  await call('saveWikiPage', [{ title: 'Keys page', body: 'First words.', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: snap.workspaces[0]!.id }]);
  await page.getByRole('navigation').getByRole('button', { name: /^Wiki/ }).click();
  await page.getByRole('button', { name: 'Keys page' }).first().click();
  const editor = page.getByLabel('Markdown source');
  await editor.click();
  await editor.press('End');
  await page.keyboard.type(' Then more.');
  // The window's Ctrl+S, with the focus outside the editor; only it says "Saved." (the autosave does not; review R4-2b-02).
  await editor.blur();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect.poll(async () => (await call<{ wikiPages: { title: string; body: string }[] }>('getSnapshot')).wikiPages.find((p) => p.title === 'Keys page')?.body).toBe('First words. Then more.');
  test.skip(!PRINTS, 'a packaged build shows the system’s print dialog, which a test cannot press; Ctrl+S was checked');
  const before = (await printed()).length;
  await page.keyboard.press('ControlOrMeta+p');
  await expect.poll(async () => (await printed()).length, { timeout: 30_000 }).toBe(before + 1);
  // A paper's page, made from the library.
  await page.getByRole('navigation').getByRole('button', { name: /^Wiki/ }).click();
  await page.getByRole('list', { name: 'Paper pages' }).getByRole('button').first().click();
  await expect(page.getByTestId('generated-page')).toBeVisible();
  await page.getByTestId('generated-page').getByRole('heading', { level: 1 }).click();
  await page.keyboard.press('ControlOrMeta+p');
  await expect.poll(async () => (await printed()).length, { timeout: 30_000 }).toBe(before + 2);
  await expect(page.getByTestId('generated-page').getByText('Sent to the printer.')).toBeVisible();
});

test('Ctrl+Shift+A opens the assistant in any area, with the focus on its first control; Escape closes it (ADR 0051 §7)', async () => {
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.keyboard.press('ControlOrMeta+Shift+A');
  const panel = page.getByRole('complementary', { name: 'Assistant' });
  await expect(panel).toBeVisible();
  // No model is set up in this test: the panel says what to set up, and the focus is in it all the same (review R4-M7-05).
  await expect(panel.getByText(/No model is set up|AI is turned off/)).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Open AI and privacy' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+A');
  await expect(panel).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+A');
  await expect(panel).toHaveCount(0);
  // In every area reached by keyboard (TC-AI-09).
  for (let n = 1; n <= 9; n++) {
    await page.keyboard.press(`ControlOrMeta+${n}`);
    const area = await page.getByRole('main').getAttribute('aria-label');
    await page.keyboard.press('ControlOrMeta+Shift+A');
    await expect(panel, `area ${n}: ${area}`).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Shift+A');
    await expect(panel, `area ${n}: ${area}`).toHaveCount(0);
  }
});
