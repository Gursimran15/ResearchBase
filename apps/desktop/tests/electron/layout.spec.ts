/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { readerDefaults } from '../../src/ui/reader/layout';
import { syntheticPdf } from '../../../../packages/core/src/testing';

/**
 * The reader's width and header at four window widths (walkthrough W-I01, W-I02), measured in Electron's Chromium
 * with a real imported PDF. Each width starts from the defaults (no remembered panel sizes).
 */
let dataDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  dataDir = tempData();
  // A drawn window, as the measurements have (perf.spec.ts): the packaged build never finishes a screenshot of a
  // hidden window in the guided reader, though the page is as it should be (K-83).
  ({ app, page } = await launch(dataDir, { RB_HIDDEN: '0' }));
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(p: Page, m: string, a: unknown[] = []) => p.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;

test('the reader gives the paper most of the window, keeps its header on one line, and has a focus mode (W-I01, W-I02)', async () => {
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const file = path.join(dataDir, 'Layout_test.pdf');
  fs.writeFileSync(file, syntheticPdf([['Layout test paper', 'Spectral methods partition graphs.'], ['Second page', 'Eigenvectors.']]));
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles(file);
  await page.getByRole('button', { name: 'Import 1' }).click();
  await expect.poll(async () => (await call<{ works: { versions: { version: { text?: { state: string } } }[] }[] }>(page, 'getSnapshot')).works[0]?.versions[0]?.version.text?.state, { timeout: 30_000 }).toBe('ready');
  const title = (await call<{ works: { work: { title: string } }[] }>(page, 'getSnapshot')).works[0]!.work.title;

  const share = () => page.evaluate(() => document.querySelector('.reader-docs')!.getBoundingClientRect().width / window.innerWidth);
  // The header is on one line when every control's vertical centre is the same; on two lines they differ by a row.
  const headerRows = () => page.evaluate(() => {
    const centres = [...document.querySelectorAll('.reader-header > *:not(.sr-only):not(.spacer)')].map((e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; });
    return Math.max(...centres) - Math.min(...centres);
  });
  const rightPanel = () => page.getByRole('separator', { name: /Resize reading guide/ });
  const results: Record<string, unknown>[] = [];

  for (const width of [1024, 1280, 1440, 1920]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setContentSize(w, 900), width);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
    // The sidebar is open in the Library and collapsed while a paper is read, each remembered on its own.
    const railWidth = () => page.evaluate(() => document.querySelector('aside.rail')!.getBoundingClientRect().width);
    expect(await railWidth()).toBeGreaterThan(150);
    await page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
    await expect.poll(railWidth).toBe(52);
    const mode = page.getByRole('combobox', { name: 'Reading mode' });
    await expect(mode).toBeVisible();
    await mode.selectOption('standard');
    await expect(page.getByRole('navigation', { name: 'Paper outline' })).toBeHidden();
    await expect(rightPanel()).toHaveAttribute('aria-valuenow', String(readerDefaults('standard', width).rightWidth));
    const standard = await share();
    await page.screenshot({ path: test.info().outputPath(`reader-standard-${width}.png`) });
    const header = await headerRows();
    await mode.selectOption('pass1');
    await expect(rightPanel()).toHaveAttribute('aria-valuenow', String(readerDefaults('guided', width).rightWidth));
    const guided = await share();
    await page.screenshot({ path: test.info().outputPath(`reader-guided-${width}.png`) });
    const parts = await page.evaluate(() => [...document.querySelectorAll('aside.rail, aside.side-panel, .splitter, .reader-docs')].map((e) => `${e.className.split(' ')[0]}:${Math.round(e.getBoundingClientRect().width)}`).join(' '));
    await page.getByRole('button', { name: 'Focus mode: the paper alone' }).click();
    await expect(page.locator('aside.rail')).toBeHidden();
    const focus = await share();
    await page.getByRole('button', { name: 'Focus mode: the paper alone' }).click();
    await expect(page.locator('aside.rail')).toBeVisible();
    await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
    expect(await railWidth()).toBeGreaterThan(150);
    results.push({ width, standard: +standard.toFixed(3), guided: +guided.toFixed(3), focus: +focus.toFixed(3), header, guidedParts: parts });
    console.log(`[layout] ${JSON.stringify(results.at(-1))}`);

    // The walkthrough's targets: 75 to 90 % in standard reading, 60 to 70 % in guided reading.
    expect(standard, `standard reading at ${width} px`).toBeGreaterThanOrEqual(0.75);
    expect(standard, `standard reading at ${width} px`).toBeLessThanOrEqual(0.9);
    expect(guided, `guided reading at ${width} px`).toBeGreaterThanOrEqual(0.6);
    expect(guided, `guided reading at ${width} px`).toBeLessThanOrEqual(0.7);
    expect(focus, `focus mode at ${width} px`).toBeGreaterThanOrEqual(0.98);
    // One line: the controls' centres differ by a few pixels at most; a second line would add about 30 px.
    expect(header, `header at ${width} px`).toBeLessThan(8);
  }
  console.log(`[layout] ${JSON.stringify(results)}`);

  // Opened once at 1920 px, then the window narrowed without clearing anything: nothing was chosen, so the panels
  // follow the window and the paper keeps its share (review M12-06).
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 900));
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1920);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
  const mode = page.getByRole('combobox', { name: 'Reading mode' });
  await expect(mode).toBeVisible();
  const resized: Record<string, unknown>[] = [];
  for (const layout of ['guided', 'standard'] as const) {
    await mode.selectOption(layout === 'guided' ? 'pass1' : 'standard');
    for (const width of [1920, 1280, 1024]) {
      await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setContentSize(w, 900), width);
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
      await expect(rightPanel()).toHaveAttribute('aria-valuenow', String(readerDefaults(layout, width).rightWidth));
      // The outline follows too: shown in guided reading from 1280 px, hidden below and in standard reading.
      const outlineShown = layout === 'guided' && !readerDefaults(layout, width).narrow;
      await expect(page.getByRole('navigation', { name: 'Paper outline' })).toHaveCount(outlineShown ? 1 : 0);
      const s = await share();
      const parts = await page.evaluate(() => [...document.querySelectorAll('aside.rail, aside.side-panel, .splitter, .reader-docs')].map((e) => `${e.className.split(' ')[0]}:${Math.round(e.getBoundingClientRect().width)}`).join(' '));
      resized.push({ layout, width, share: +s.toFixed(3), parts });
      console.log(`[layout] resized ${JSON.stringify(resized.at(-1))}`);
      const [lo, hi] = layout === 'guided' ? [0.6, 0.7] : [0.75, 0.9];
      expect(s, `${layout} reading resized to ${width} px`).toBeGreaterThanOrEqual(lo);
      expect(s, `${layout} reading resized to ${width} px`).toBeLessThanOrEqual(hi);
    }
  }
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('researchbase.panel.reader-')))).toEqual([]);
  console.log(`[layout] resized ${JSON.stringify(resized)}`);
});

test('the collapsed sidebar shows its expand button whole, and the button expands it (review M12-08)', async () => {
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  const rail = page.locator('aside.rail');
  await expect.poll(async () => (await rail.boundingBox())!.width).toBe(52);
  const button = page.getByRole('button', { name: 'Expand sidebar' });
  const r = (await rail.boundingBox())!;
  const b = (await button.boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(r.x);
  expect(b.x + b.width).toBeLessThanOrEqual(r.x + r.width);
  // The icon-only buttons are named for assistive technology while collapsed (review M12-13).
  await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible();
  await button.click();
  await expect.poll(async () => (await rail.boundingBox())!.width).toBeGreaterThan(150);
});
