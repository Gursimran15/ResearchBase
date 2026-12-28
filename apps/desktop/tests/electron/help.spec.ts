/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

// Finding one's way (U-18, U-21, TC-UX-07): Help without a network, Ctrl+K by everyday words, empty areas that lead on,
// the first steps on Home, the graph of the whole library, and links in the wiki. In the real application, with the
// core's network refused (RB_TEST_OFFLINE, as in offline.spec.ts) and a library of its own.
let dataDir: string;
let app: ElectronApplication;
let page: Page;
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([method, args]) => (await (globalThis as unknown as Rb).rb.call(method as string, args as unknown[])).value, [m, a] as const) as Promise<T>;
const picture = async (name: string) => { if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `${name}.png`) }); };
const rail = () => page.getByRole('complementary', { name: 'Main areas' });
const palette = () => page.getByRole('dialog', { name: 'Command palette' });
const find = async (words: string) => {
  await page.keyboard.press('ControlOrMeta+K');
  await palette().getByRole('combobox').fill(words);
  return palette().getByRole('option');
};

test.beforeAll(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir, { RB_TEST_OFFLINE: '1' }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
});
test.afterAll(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterAll] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

test('Home lists the first steps, and every empty area offers a way on', async () => {
  const steps = page.getByRole('region', { name: 'First steps' });
  await expect(steps).toBeVisible();
  await expect(steps.getByRole('button', { name: 'Bring in papers' })).toBeVisible();
  await picture('help-home');
  for (const [area, button] of [['Projects', 'New project'], ['Graph', 'Import PDFs'], ['Wiki', 'New page'], ['Ideas', 'New idea']] as const) {
    await rail().getByRole('button', { name: new RegExp(`^${area}`) }).click();
    await expect(page.getByRole('main').locator('.empty').first().getByRole('button', { name: button })).toBeVisible();
  }
  await rail().getByRole('button', { name: /^Library/ }).click();
  await expect(page.getByRole('main').locator('.empty').getByRole('button', { name: 'Import PDFs' })).toBeVisible();
});

test('Help opens without a network, finds words and follows its links', async () => {
  await rail().getByRole('button', { name: /^Help/ }).click();
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Using ResearchBase', level: 1 })).toBeVisible();
  await main.getByRole('searchbox', { name: 'Search the guides' }).fill('password-protected');
  await expect(main.getByText('1 place found.')).toBeVisible();
  await picture('help-search');
  await main.getByRole('button', { name: 'Papers and PDFs' }).click();
  await expect(main.getByRole('heading', { name: 'Papers and PDFs' })).toBeInViewport();
  await page.keyboard.press('Escape');
  await page.keyboard.press('F1');
  await main.getByRole('navigation', { name: 'Guides' }).getByRole('button', { name: 'Using ResearchBase' }).click();
  await main.getByRole('navigation', { name: 'Guides' }).getByRole('button', { name: 'Mark a paper' }).click();
  await expect(main.getByRole('heading', { name: 'Mark a paper' })).toBeInViewport();
  await picture('help-topic');
});

test('Ctrl+K finds actions, settings and help by everyday words', async () => {
  for (const [words, first] of [['bin', 'Go to Trash'], ['citation graph', 'Graph of the whole library'], ['dark mode', 'Theme and density'], ['highlight', 'Highlight, underline and write notes'], ['metadata', 'Check the details of papers…'], ['onedrive', 'Connect Zotero or Microsoft']] as const) {
    await expect((await find(words)).first()).toContainText(first);
    if (words === 'bin') await picture('help-palette');
    await page.keyboard.press('Escape');
  }
  await (await find('where is my bin')).first().click();
  await expect(page.getByRole('main')).toContainText('Trash is empty');
  await page.getByRole('main').getByRole('button', { name: 'How deleting works' }).click();
  await expect(page.getByRole('main').getByRole('heading', { name: 'Remove and restore' })).toBeInViewport();
});

test('the graph of the whole library and links in the wiki', async () => {
  const file = path.join(dataDir, 'help.pdf');
  fs.writeFileSync(file, syntheticPdf([['Lattice sketches for streams', 'A test paper about lattices']]));
  await page.getByRole('main').getByRole('button', { name: /^Import PDFs/ }).first().click().catch(() => undefined);
  await page.keyboard.press('ControlOrMeta+O');
  await page.getByTestId('import-input').setInputFiles(file);
  await page.getByRole('button', { name: 'Import 1' }).click();
  await expect.poll(async () => (await call<{ works: unknown[] }>('getSnapshot')).works.length, { timeout: 30_000 }).toBe(1);
  // A synthetic page has no title that is read from it: the name of the file stands in until it is checked.
  const title = (await call<{ works: { work: { title: string } }[] }>('getSnapshot')).works[0]!.work.title;
  await page.keyboard.press('ControlOrMeta+9');
  await expect(page.getByTestId('graph-screen')).toBeVisible();
  await expect(page.getByRole('main')).toContainText('nothing is sent');
  await picture('help-graph');

  await (await find('new wiki page')).first().click();
  await page.getByLabel('Title').fill('Streams');
  await page.getByRole('button', { name: 'Create page' }).click();
  const editor = page.getByLabel('Markdown source');
  await editor.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page.keyboard.type('See ');
  await page.getByRole('toolbar', { name: 'Links' }).getByRole('button', { name: 'Link' }).click();
  await page.keyboard.type(title.slice(0, 3));
  const list = page.getByRole('listbox', { name: 'Link to a page or paper' });
  await expect(list.getByRole('option').first()).toContainText(title);
  await picture('help-wiki-link');
  await page.keyboard.press('Enter');
  await expect(editor).toHaveValue(new RegExp(`See \\[\\[paper:[^|\\]]+\\|${title}\\]\\]`));
  await page.keyboard.type('\nCount-min sketches are small.');
  await page.keyboard.down('Shift');
  for (let i = 0; i < 'Count-min sketches are small.'.length; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.up('Shift');
  await page.getByRole('toolbar', { name: 'Links' }).getByRole('button', { name: 'New page from selection' }).click();
  await expect(editor).toHaveValue(/\[\[Count-min sketches are small\.\]\]$/);
  await expect.poll(async () => (await call<{ wikiPages: { title: string; body: string }[] }>('getSnapshot')).wikiPages.find((p) => p.title === 'Count-min sketches are small.')?.body).toContain('Count-min sketches are small.');
});
