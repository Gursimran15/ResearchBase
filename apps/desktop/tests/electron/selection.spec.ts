/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

// U-12: a passage is selected wherever the mouse button is released, with the mouse as a person moves it.
let dataDir: string;
let app: ElectronApplication;
let page: Page;

const LEFT = ['Synthetic columns, a test', 'alpha left line number one', 'bravo left line number two', 'charlie left line three', 'delta left line number four'];
const RIGHT = ['echo right line number one', 'foxtrot right line number two', 'golf right line number three'];
type Snap = { works: { versions: { version: { text?: { state: string } } }[] }[]; annotations: { anchor: { quote: string; page: number } }[] };
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const snapshot = () => page.evaluate(async () => (await (globalThis as unknown as Rb).rb.call('getSnapshot', [])).value) as Promise<Snap>;
const box = async (text: string) => (await page.locator('[data-pdf-page="1"] .textLayer span', { hasText: text }).boundingBox())!;

test.beforeAll(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const file = path.join(dataDir, 'columns.pdf');
  fs.writeFileSync(file, syntheticPdf([LEFT, ['Second page of the test']], {}, { right: [RIGHT] }));
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles(file);
  await page.getByRole('button', { name: 'Import 1' }).click();
  await expect.poll(async () => (await snapshot()).works[0]?.versions[0]?.version.text?.state, { timeout: 30_000 }).toBe('ready');
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.locator('tr[data-id]').first().dblclick();
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
});
test.afterAll(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterAll] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

// Each begins at the top of the paper: saving a highlight may have moved it.
test.beforeEach(async () => {
  await page.keyboard.press('Escape');
  await page.evaluate(() => { getSelection()?.removeAllRanges(); document.querySelector('.doc-scroll')!.scrollTop = 0; });
});

type At = { x: number; y: number };
/**
 * Each place where the button is released. The mouse starts on the line "bravo" of the left column, or on "foxtrot" of
 * the right one where its way to the place would lead over that column.
 */
const fromRight = /margin|side panel|outside/;
const PLACES: Record<string, () => Promise<At>> = {
  'on the same line': async () => { const b = await box('bravo'); return { x: b.x + b.width - 3, y: b.y + b.height / 2 }; },
  'the gap between the columns': async () => { const [b, e] = [await box('bravo'), await box('echo')]; return { x: (b.x + b.width + e.x) / 2, y: b.y + b.height / 2 }; },
  'the right margin of the page': async () => { const [b, p] = [await box('foxtrot'), (await page.locator('[data-pdf-page="1"]').boundingBox())!]; return { x: p.x + p.width - 6, y: b.y + b.height / 2 }; },
  'the empty part below the text': async () => { const d = await box('delta'); return { x: d.x + d.width / 2, y: d.y + d.height * 4 }; },
  'the side panel': async () => { const [b, p] = [await box('foxtrot'), (await page.locator('.reader-panel').boundingBox())!]; return { x: p.x + p.width / 2, y: b.y + b.height / 2 }; },
  'the status bar': async () => { const p = (await page.locator('.reader-footer').boundingBox())!; return { x: p.x + p.width / 2, y: p.y + p.height / 2 }; },
  'outside the window': async () => { const b = await box('foxtrot'); return { x: (await page.evaluate(() => innerWidth)) + 40, y: b.y + b.height / 2 }; },
};

/** A press beside the line, as people do it: in the margin before it, or in the gap between the columns. */
for (const [name, line, dx] of [['in the left margin', 'bravo left line number two', -20], ['in the gap before the right column', 'foxtrot right line number two', -6]] as const) {
  test(`a selection may begin beside its line: ${name}`, async () => {
    const b = await box(line);
    await page.mouse.move(b.x + dx, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 12 });
    await page.mouse.up();
    const bar = page.getByRole('toolbar', { name: 'Selection actions' });
    await expect(bar).toBeVisible({ timeout: 3_000 });
    const before = (await snapshot()).annotations.length;
    await bar.getByRole('button', { name: /^Highlight as/ }).first().click();
    await expect.poll(async () => (await snapshot()).annotations.length).toBe(before + 1);
    expect((await snapshot()).annotations.at(-1)!.anchor.quote).toBe(line);
  });
}

for (const [name, place] of Object.entries(PLACES)) {
  test(`the toolbar appears after a release: ${name}`, async () => {
    const line = fromRight.test(name) ? 'foxtrot right line number two' : 'bravo left line number two';
    const b = await box(line);
    const to = await place();
    await page.mouse.move(b.x + 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.mouse.up();
    const bar = page.getByRole('toolbar', { name: 'Selection actions' });
    await expect(bar).toBeVisible({ timeout: 3_000 });
    const before = (await snapshot()).annotations.length;
    await bar.getByRole('button', { name: /^Highlight as/ }).first().click();
    await expect.poll(async () => (await snapshot()).annotations.length).toBe(before + 1);
    const { quote, page: n } = (await snapshot()).annotations.at(-1)!.anchor;
    expect(n).toBe(1);
    expect(quote).toContain(line.slice(1));
    // Never more than the person went over: not the rest of the page.
    if (!/below|status bar/.test(name)) expect(quote.split('\n')).toHaveLength(1);
    expect(quote).not.toContain('Synthetic columns');
    expect(quote).not.toContain('Second page');
  });
}
