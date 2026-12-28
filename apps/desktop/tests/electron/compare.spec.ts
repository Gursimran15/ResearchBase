/// <reference types="node" />
// Reading two papers side by side, and notes on parts of a PDF page, in the application itself (REQ-RDR-05, REQ-RDR-07).
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

let dataDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;
interface Snap { works: { work: { id: string; title: string }; reader: { lastPiece: string | null } | null; versions: { version: { id: string; text?: { state: string } } }[] }[]; annotations: { body: string; anchor: { page: number; rect?: { x: number; y: number; w: number; h: number } } }[] }

async function importAll(files: Record<string, string[][]>): Promise<void> {
  const paths = Object.entries(files).map(([name, pages]) => {
    const f = path.join(dataDir, `${name}.pdf`);
    fs.writeFileSync(f, syntheticPdf(pages, { title: name }));
    return f;
  });
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Import', exact: true }).first().click();
  const menu = page.getByRole('menuitem', { name: 'Import PDFs…' });
  if (await menu.isVisible().catch(() => false)) await menu.click();
  await page.getByTestId('import-input').setInputFiles(paths);
  await page.getByRole('button', { name: `Import ${paths.length}` }).click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works.filter((w) => w.versions[0]?.version.text?.state === 'ready').length, { timeout: 30_000 }).toBe(paths.length);
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
}
const openPaper = (title: string) => page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
const picture = async (name: string) => { if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `${name}.png`) }); };

test('two PDFs are read side by side, the second where one was in it, and both are back after a restart (REQ-RDR-05, TC-RDR-01)', async () => {
  const long = (word: string) => Array.from({ length: 6 }, (_, i) => [`${word} page ${i + 1}`]);
  await importAll({ 'First synthetic': long('Alpha'), 'Second synthetic': long('Beta') });
  const second = (await call<Snap>('getSnapshot')).works.find((w) => w.work.title === 'Second synthetic')!.work.id;
  await call('setLastPiece', [second, 'page-4']);
  await openPaper('First synthetic');
  await expect(page.locator('[data-pdf-page="1"]').first()).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Compare side by side' }).click();
  const dialog = page.getByRole('dialog', { name: 'Compare side by side' });
  await expect(dialog.getByRole('button', { name: /First synthetic/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: /Second synthetic/ }).click();

  // Asked for each time: after the restart it is another window.
  const pane = () => page.getByRole('region', { name: 'Comparison: Second synthetic' });
  const both = async () => {
    await expect(pane().locator('[data-pdf-page="4"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
    await expect(pane().locator('[data-pdf-page="4"]')).toBeInViewport();
    // Each page takes its half: neither lies over the other or beyond its side.
    const right = (await pane().boundingBox())!;
    const inPane = (await pane().locator('[data-pdf-page="4"]').boundingBox())!;
    const left = (await page.locator('.reader-docs > .doc-scroll [data-pdf-page="1"]').boundingBox())!;
    expect(left.x + left.width).toBeLessThanOrEqual(right.x + 1);
    expect(inPane.x).toBeGreaterThanOrEqual(right.x);
    expect(inPane.x + inPane.width).toBeLessThanOrEqual(right.x + right.width + 1);
  };
  await both();
  await picture('side-by-side');
  // Scrolling the second leaves the first, its place and its own last position alone.
  const firstTop = (await page.locator('.reader-docs > .doc-scroll [data-pdf-page="1"]').boundingBox())!.y;
  await pane().locator('.doc-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect(pane().locator('[data-pdf-page="6"]')).toBeInViewport();
  expect((await page.locator('.reader-docs > .doc-scroll [data-pdf-page="1"]').boundingBox())!.y).toBe(firstTop);
  expect((await call<Snap>('getSnapshot')).works.find((w) => w.work.id === second)!.reader!.lastPiece).toBe('page-4');

  await app.close();
  ({ app, page } = await launch(dataDir));
  await both();
  await page.getByRole('button', { name: 'Close comparison' }).click();
  await expect(page.locator('.split-pane')).toHaveCount(0);
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn');
});

/** Where a region is drawn on its page, as parts of the page. */
async function share(mark: Locator, on: Locator) {
  const [m, p] = [(await mark.boundingBox())!, (await on.boundingBox())!];
  return { x: (m.x - p.x) / p.width, y: (m.y - p.y) / p.height, w: m.width / p.width, h: m.height / p.height };
}

test('a part of a PDF page is marked with the mouse or the keys, and lies on the same place at any size, after a restart, and only on its version (REQ-RDR-07, TC-RDR-03)', async () => {
  await importAll({ 'Region synthetic': [['A figure stands here'], ['Second page']] });
  await openPaper('Region synthetic');
  const sheet = page.locator('[data-pdf-page="1"]');
  await expect(sheet).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  const tool = page.getByRole('button', { name: /^Region tool/ });
  await tool.click();
  const box = (await sheet.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + 260, { steps: 8 });
  await picture('region-drag');
  await page.mouse.up();
  const dialog = page.getByRole('dialog', { name: 'Note on a region' });
  await expect(dialog.getByText('Part of page 1')).toBeVisible();
  await dialog.getByLabel('Note', { exact: true }).fill('The curve bends here');
  await dialog.getByRole('button', { name: 'Save note' }).click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).annotations.length).toBe(1);
  const stored = (await call<Snap>('getSnapshot')).annotations[0]!.anchor;
  expect(stored.page).toBe(1);
  expect(stored.rect!.x).toBeCloseTo(0.2, 2);
  expect(stored.rect!.w).toBeCloseTo(0.4, 2);
  await expect(page.getByRole('article', { name: /^Note by/ }).getByText('The curve bends here')).toBeVisible();
  // The tool is off again, so words can be selected.
  await expect(page.locator('.region-overlay')).toHaveCount(0);

  const mark = page.locator('[data-region-id]');
  const lies = async () => {
    await expect(mark).toHaveCount(1);
    const s = await share(mark, sheet);
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(s[k] - stored.rect![k]), k).toBeLessThan(0.01);
  };
  await lies();
  await picture('region-note');
  // A click on it leads to its note, and the pointer over it shows what was written (review M31-06).
  await page.getByRole('tab', { name: 'Files' }).click();
  const m = (await mark.boundingBox())!;
  await page.mouse.move(m.x + m.width / 2, m.y + m.height / 2);
  await expect(sheet).toHaveAttribute('title', 'You: The curve bends here');
  await page.mouse.click(m.x + m.width / 2, m.y + m.height / 2);
  await expect(page.getByRole('article', { name: /^Note by/ }).getByText('The curve bends here')).toBeVisible();
  for (const [button, label] of [['Smaller text', '80%'], ['Larger text', '200%']] as const) {
    while (!(await page.getByText(label, { exact: true }).isVisible())) await page.getByRole('button', { name: button }).click();
    await lies();
  }

  await page.getByRole('button', { name: 'Fit to width' }).click();
  // The same from the keyboard alone, on the second page.
  await tool.click();
  await page.getByRole('button', { name: /^Select a region of page 2/ }).focus();
  for (const k of ['ArrowDown', 'Shift+ArrowRight', 'Enter']) await page.keyboard.press(k);
  await page.getByRole('dialog', { name: 'Note on a region' }).getByRole('button', { name: 'Save note' }).click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).annotations.map((a) => a.anchor.page).sort()).toEqual([1, 2]);

  await app.close();
  ({ app, page } = await launch(dataDir));
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await expect(page.locator('[data-pdf-page="1"] [data-region-id]')).toHaveCount(1);
  const again = await share(page.locator('[data-pdf-page="1"] [data-region-id]'), page.locator('[data-pdf-page="1"]'));
  expect(Math.abs(again.x - stored.rect!.x)).toBeLessThan(0.01);

  // Another version may have something else in that place: the note is listed and says where it belongs.
  const revised = path.join(dataDir, 'Revised.pdf');
  fs.writeFileSync(revised, syntheticPdf([['A figure stood here'], ['Second page']], { title: 'Region synthetic' }));
  await page.getByRole('tab', { name: 'Files' }).click();
  await page.getByTestId('version-input').setInputFiles(revised);
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works[0]!.versions.filter((v) => v.version.text?.state === 'ready').length, { timeout: 30_000 }).toBe(2);
  // Looked at once the other version is on the screen, or there would be no marks of any kind yet.
  await expect(page.locator('[data-pdf-page="1"]').getByText('A figure stood here')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn');
  await expect(page.locator('[data-region-id]')).toHaveCount(0);
  await page.getByRole('tab', { name: /^Notes/ }).click();
  await expect(page.getByText('Not shown here: it is on a part of a page of another version.')).toHaveCount(2);
  await page.getByRole('button', { name: /Part of a page/ }).first().click();
  await expect(page.getByText(/^This note is on a part of a page of the version/)).toBeVisible();
});
