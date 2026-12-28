/// <reference types="node" />
// The wiki in the application itself (REQ-WIKI-01 to 05, 07; TC-WIKI-01, TC-WIKI-02), with synthetic pages and a synthetic PDF.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

const PAPER = [['A Synthetic Cache', 'Abstract', 'We ask whether a cache can learn from its past.'], ['2 Method', 'We assume a steady load on every machine.']];
let dataDir: string;
let app: ElectronApplication;
let page: Page;
let refused: string[];

async function start() {
  ({ app, page } = await launch(dataDir));
  refused = [];
  page.on('console', (m) => { if (/Content Security Policy|Refused to|KaTeX/i.test(m.text())) refused.push(m.text()); });
}
test.beforeEach(async () => {
  dataDir = tempData();
  await start();
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;
interface Snap { works: { work: { id: string }; versions: { version: { text?: { state: string } } }[] }[]; wikiPages: { id: string; title: string; body: string; parentId: string | null; history: unknown[] }[] }
const pages = async () => Object.fromEntries((await call<Snap>('getSnapshot')).wikiPages.map((p) => [p.title, p]));
const picture = async (name: string) => { if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `${name}.png`) }); };
const area = (name: string) => page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
const button = (name: string | RegExp) => page.getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) });
const editor = () => page.getByLabel('Markdown source');
const preview = () => page.locator('.wiki-preview');
async function create(title: string, body: string) {
  await area('Wiki');
  await button('New page').first().click();
  const d = page.getByRole('dialog', { name: 'New wiki page' });
  await d.getByLabel('Title').fill(title);
  await d.getByRole('button', { name: 'Create page' }).click();
  await expect(page.getByLabel('Page title')).toHaveValue(title);
  await editor().fill(body);
  await editor().press('ControlOrMeta+s');
  await expect(page.getByTestId('save-state')).toHaveText(/^Saved locally/);
}
async function openPage(title: string) {
  await area('Wiki');
  await page.getByRole('table').getByRole('button', { name: title, exact: true }).click();
  await expect(page.getByLabel('Page title')).toHaveValue(title);
}

test('pages with formulas are linked, nested and renamed, keep their history, and are there after a restart (TC-WIKI-01)', async () => {
  await create('Caches', 'A cache hits with $p = \\frac{h}{n}$ and costs $5 and $6.\n\n$$\n\\sum_{i=1}^{n} \\sqrt{x_i}\n$$');
  await expect(preview().locator('.katex')).toHaveCount(2);
  expect(await preview().innerText()).toContain('costs $5 and $6.');
  // Drawn with KaTeX's own fonts, which come with the application.
  await expect.poll(() => page.evaluate(() => [...document.fonts].filter((f) => f.family.includes('KaTeX') && f.status === 'loaded').map((f) => f.family.replace(/"/g, '')))).toContain('KaTeX_Math');
  await create('Eviction', 'See [[Caches]] and [[Unwritten]].\n\n![[Caches]]');
  await expect(preview().getByRole('region', { name: 'Page Caches' }).locator('.katex')).toHaveCount(2);
  await expect(preview().getByRole('button', { name: 'Unwritten' })).toHaveClass(/is-missing/);
  await page.getByLabel('Under').selectOption('Caches');
  await expect.poll(async () => { const p = await pages(); return p.Eviction!.parentId === p.Caches!.id; }).toBe(true);
  await picture('wiki-page');

  await preview().getByRole('button', { name: 'Caches' }).first().click();
  await expect(page.getByText('Backlinks (1)')).toBeVisible();
  await expect(page.getByLabel('Under').locator('option')).toHaveText(['no other page']);
  await page.getByLabel('Page title').fill('Caching');
  await page.getByLabel('Page title').press('Enter');
  await expect.poll(async () => (await pages()).Eviction!.body).toBe('See [[Caching]] and [[Unwritten]].\n\n![[Caching]]');
  await expect(page.getByText('Backlinks (1)')).toBeVisible();

  await editor().fill('Rewritten.');
  await editor().press('ControlOrMeta+s');
  await page.getByText(/^Version \d/).last().locator('..').getByRole('button', { name: 'View' }).click();
  const old = page.getByRole('dialog', { name: /^Caching: Version/ });
  await old.getByRole('button', { name: 'Restore as a new edit' }).click();
  await expect.poll(async () => (await pages()).Caching!.body).not.toBe('Rewritten.');

  // The light view shows the page alone, and Escape leads back (REQ-WIKI-07).
  await button('Light view').click();
  await expect(page.getByRole('tablist').first()).toBeHidden();
  // The page has the whole window.
  expect(await page.locator('.wiki-panes').evaluate((el) => window.innerHeight - el.getBoundingClientRect().bottom)).toBeLessThan(10);
  await picture('wiki-light');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('navigation', { name: 'Page tree' })).toBeVisible();
  expect(refused).toEqual([]);

  await app.close();
  await start();
  await openPage('Eviction');
  await expect(page.getByLabel('Under').locator('option:checked')).toHaveText('Caching');
  await expect(preview().getByRole('region', { name: 'Page Caching' })).toBeVisible();
});

test('a marked part of a paper is shown on a page and leads back to it, and a page leads to a page of the paper (REQ-WIKI-04)', async () => {
  await create('Notes on caches', 'Mine.');
  const file = path.join(dataDir, 'cache.pdf');
  fs.writeFileSync(file, syntheticPdf(PAPER, { title: 'A Synthetic Cache' }));
  await area('Library');
  await button('Import').first().click();
  const menu = page.getByRole('menuitem', { name: 'Import PDFs…' });
  if (await menu.isVisible().catch(() => false)) await menu.click();
  await page.getByTestId('import-input').setInputFiles([file]);
  await button('Import 1').click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works[0]?.versions[0]?.version.text?.state, { timeout: 30_000 }).toBe('ready');
  await area('Library');
  await page.getByRole('row', { name: /A Synthetic Cache/ }).first().dblclick();
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await page.getByRole('button', { name: /^Region tool/ }).click();
  const overlay = page.getByRole('button', { name: /^Select a region of page 1/ });
  await overlay.waitFor();
  const box = (await overlay.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.05, box.y + box.height * 0.05);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.3, { steps: 5 });
  await page.mouse.up();
  const note = page.getByRole('dialog', { name: 'Note on a region' });
  await note.getByText('Show this part on a wiki page').click();
  await note.getByLabel('Caption').fill('The beginning');
  await note.getByRole('button', { name: 'Put it there' }).click();
  await expect(note.getByRole('status')).toContainText('It is at the end of “Notes on caches”.');
  await picture('wiki-part-dialog');
  await note.getByRole('button', { name: 'Open the page' }).click();
  await expect(page.getByLabel('Page title')).toHaveValue('Notes on caches');
  const shown = preview().getByRole('figure').getByRole('img', { name: /^The beginning\. Page 1 of “/ });
  await expect(shown).toBeVisible({ timeout: 20_000 });
  const drawn = await shown.evaluate((el) => {
    const i = el as HTMLImageElement;
    const c = document.createElement('canvas');
    [c.width, c.height] = [i.naturalWidth, i.naturalHeight];
    const g = c.getContext('2d')!;
    g.drawImage(i, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    for (let k = 0; k < d.length; k += 4) if (d[k]! < 100) dark++;
    return { dark, ratio: c.width / c.height };
  });
  expect(drawn.dark).toBeGreaterThan(500);
  expect(drawn.ratio).toBeCloseTo((box.width * 0.7) / (box.height * 0.25), 1);
  await picture('wiki-part');
  await preview().getByRole('button', { name: /, page 1$/ }).click();
  await expect(page.getByRole('img', { name: 'The marked part' })).toBeInViewport({ timeout: 20_000 });

  const id = (await call<Snap>('getSnapshot')).works[0]!.work.id;
  await create('Second', `It is said on [[paper:${id}#p2|p. 2]].`);
  await preview().getByRole('button', { name: 'p. 2' }).click();
  await expect(page.locator('[data-pdf-page="2"]')).toBeInViewport({ timeout: 20_000 });
  await expect(page.getByText(/^Page 2 of 2/)).toBeVisible();

  // Outside, the page stands as plain Markdown.
  await openPage('Notes on caches');
  const saved = path.join(dataDir, 'out.md');
  await app.evaluate((_e, to) => { (globalThis as unknown as { __rbExternalHooks: unknown }).__rbExternalHooks = { savePath: () => to }; }, saved);
  await button('Export as Markdown').click();
  await expect.poll(() => (fs.existsSync(saved) ? fs.readFileSync(saved, 'utf8') : '')).toMatch(/^Mine\.\n\nThe beginning \(“.+”, page 1\)\n$/);
  expect(refused).toEqual([]);
});

test('what is typed is kept whichever way the editor is left, and without leaving it (review M37-01)', async () => {
  await create('Draft', 'Start.');
  const body = async () => (await pages()).Draft!.body;
  const lost: string[] = [];
  for (const keys of ['Control+Tab', 'ControlOrMeta+1', 'ControlOrMeta+,', 'ControlOrMeta+w']) {
    await openPage('Draft');
    await editor().fill(`Typed before ${keys}`);
    await page.keyboard.press(keys);
    await expect(editor()).toHaveCount(0);
    // Saved as the editor goes, not only after the pause that follows typing.
    await expect.poll(body, { timeout: 700 }).toBe(`Typed before ${keys}`).catch(() => lost.push(keys));
  }
  expect(lost).toEqual([]);
  await openPage('Draft');
  await editor().fill('Typed and left alone');
  await expect.poll(body).toBe('Typed and left alone');
  await expect(page.getByTestId('save-state')).toHaveText(/Saved locally/);
  // The window's process ends from outside, as in a crash: what stood there for more than a moment is kept.
  await editor().fill('Typed before a crash');
  await expect(page.getByTestId('save-state')).toHaveText(/Saved locally/);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer());
  await app.close();
  await start();
  expect(await body()).toBe('Typed before a crash');
});

test('a page whose paper was merged into another shows its part and leads to the kept paper, also in an export (review M37-03)', async () => {
  const files = ['One', 'Two'].map((t) => { const f = path.join(dataDir, `${t}.pdf`); fs.writeFileSync(f, syntheticPdf([[`${t} Synthetic Cache`, 'Abstract', `We ask ${t}.`], ['2 Method', 'We assume.']], { title: `${t} Synthetic Cache` })); return f; });
  await area('Library');
  await button('Import').first().click();
  const menu = page.getByRole('menuitem', { name: 'Import PDFs…' });
  if (await menu.isVisible().catch(() => false)) await menu.click();
  await page.getByTestId('import-input').setInputFiles(files);
  await button('Import 2').click();
  const works = async () => (await call<{ works: { work: { id: string; title: string }; versions: { version: { id: string } }[] }[] }>('getSnapshot')).works;
  await expect.poll(async () => (await works()).length, { timeout: 30_000 }).toBe(2);
  const [one, two] = ['One', 'Two'].map((t) => t) as [string, string];
  const of = async (t: string) => (await works()).find((w) => w.work.title.startsWith(t))!;
  const gone = await of(one);
  const kept = await of(two);
  await create('On it', `![[paper:${gone.work.id}#p1@0,0,0.9,0.3;${gone.versions[0]!.version.id}|Its start]]\n\nAs in [[paper:${gone.work.id}#p2|p. 2]].`);
  await expect(preview().getByRole('img', { name: /^Its start\. Page 1 of “One / })).toBeVisible({ timeout: 20_000 });
  await call('mergeDuplicates', [kept.work.id, gone.work.id]);
  await expect(preview().getByRole('img', { name: /^Its start\. Page 1 of “Two / })).toBeVisible({ timeout: 20_000 });
  const saved = path.join(dataDir, 'out.md');
  await app.evaluate((_e, to) => { (globalThis as unknown as { __rbExternalHooks: unknown }).__rbExternalHooks = { savePath: () => to }; }, saved);
  await button('Export as Markdown').click();
  await expect.poll(() => (fs.existsSync(saved) ? fs.readFileSync(saved, 'utf8') : '')).toMatch(/Its start \(“Two .+”, page 1\)\n\nAs in p\. 2 \(“Two /);
  await preview().getByRole('button', { name: 'p. 2' }).click();
  await expect(page.locator('[data-pdf-page="2"]')).toBeInViewport({ timeout: 20_000 });
});

test('a paper’s page is there from the import, shows a new mark at once, and keeps what one wrote when it is made again (Run 4 W9)', async () => {
  const file = path.join(dataDir, 'moss.pdf');
  fs.writeFileSync(file, syntheticPdf(PAPER, { title: 'A Synthetic Cache' }));
  await area('Library');
  await button('Import').first().click();
  const menu = page.getByRole('menuitem', { name: 'Import PDFs…' });
  if (await menu.isVisible().catch(() => false)) await menu.click();
  await page.getByTestId('import-input').setInputFiles([file]);
  await button('Import 1').click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works[0]?.versions[0]?.version.text?.state, { timeout: 30_000 }).toBe('ready');
  const snap = await call<Snap & { works: { work: { id: string; title: string }; versions: { version: { id: string } }[] }[] }>('getSnapshot');
  const work = snap.works[0]!;

  // From the wiki's start page, without anything else done.
  await area('Wiki');
  await page.getByRole('list', { name: 'Paper pages' }).getByRole('button', { name: work.work.title }).click();
  const made = page.getByTestId('generated-page');
  await expect(made.getByRole('heading', { level: 1 })).toHaveText(work.work.title);
  await expect(made.getByRole('region', { name: 'Marks' })).toContainText('No marks yet');

  // A mark made now is on the page at once, linked to its page of the paper.
  await call('addAnnotation', [{ workId: work.work.id, anchor: { versionId: work.versions[0]!.version.id, pieceId: 'page-2', page: 2, quote: 'We assume a steady load', prefix: '', suffix: '', start: 0, end: 23 }, category: 'assumption', body: 'Is it steady?', audience: { kind: 'private' } }]);
  const marks = made.getByRole('region', { name: 'Marks' });
  await expect(marks).toContainText('Assumption (1)');
  await expect(marks).toContainText('“We assume a steady load” p. 2: Is it steady?');
  // A passage with a citation and signs of markup is shown as written (review R4-2-01).
  await call('addAnnotation', [{ workId: work.work.id, anchor: { versionId: work.versions[0]!.version.id, pieceId: 'page-1', page: 1, quote: 'as shown in [1], cache_size and block_size', prefix: '', suffix: '', start: 30, end: 72 }, category: 'claim', body: '', audience: { kind: 'private' } }]);
  await expect(marks).toContainText('“as shown in [1], cache_size and block_size”');
  await expect(marks).not.toContainText('\\');
  await expect(marks.locator('em')).toHaveCount(0);

  // One's own notes: written once, kept as written when the page is made again.
  await made.getByRole('button', { name: 'Write on this page' }).click();
  await expect(page.getByLabel('Page title')).toHaveValue(`On: ${work.work.title}`);
  const mine = 'My own view: the load is *not* steady.\n\nA second paragraph, kept as it is.';
  await editor().fill(mine);
  await editor().press('ControlOrMeta+s');
  await expect(page.getByTestId('save-state')).toHaveText(/^Saved locally/);
  await button('Back to its page').click();
  const own = page.getByTestId('generated-page').getByRole('region', { name: 'Your own notes' });
  await expect(own).toContainText('A second paragraph, kept as it is.');
  await call('addAnnotation', [{ workId: work.work.id, anchor: { versionId: work.versions[0]!.version.id, pieceId: 'page-1', page: 1, quote: 'We ask whether', prefix: '', suffix: '', start: 0, end: 14 }, category: 'question', body: '', audience: { kind: 'private' } }]);
  await expect(page.getByTestId('generated-page').getByRole('region', { name: 'Marks' })).toContainText('Research question (1)');
  expect((await pages())[`On: ${work.work.title}`]!.body).toBe(mine);
  await picture('wiki-paper-page');
  // The mark's link opens the paper at its page.
  await page.getByTestId('generated-page').getByRole('region', { name: 'Marks' }).getByRole('button', { name: 'p. 2' }).click();
  await expect(page.locator('[data-pdf-page="2"]')).toBeVisible({ timeout: 20_000 });
});
