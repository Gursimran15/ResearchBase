/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

// Marking a PDF with the mouse and the keys (U-13, U-25, TC-RDR-04), in the real application with a library of its own.
let dataDir: string;
let app: ElectronApplication;
let page: Page;
const LINES = ['Marks on paper, a test', 'alpha line number one', 'bravo line number two', 'charlie line number three', 'delta line number four', 'echo line number five', 'foxtrot line number six'];
interface Mark { id: string; category: string; body: string; underline?: boolean; colour?: string; own?: { name: string }; part?: string; anchor: { quote?: string; rect?: unknown } }
interface Snap { works: { work: { id: string }; versions: { version: { text?: { state: string } } }[] }[]; annotations: Mark[] }
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([method, args]) => (await (globalThis as unknown as Rb).rb.call(method as string, args as unknown[])).value, [m, a] as const) as Promise<T>;
const marks = async () => (await call<Snap>('getSnapshot')).annotations;
const bar = () => page.getByRole('toolbar', { name: 'Marking tools' });
const card = () => page.getByRole('dialog', { name: 'This mark' });
const line = (text: string) => page.locator('[data-pdf-page="1"] .textLayer span', { hasText: text });
const picture = async (name: string) => { if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `${name}.png`) }); };
const drag = async (text: string) => {
  // Where it stands once the page is at rest: going to a mark scrolls smoothly, and begins a moment later.
  let b = (await line(text).boundingBox())!;
  let still = 0;
  await expect.poll(async () => { const was = JSON.stringify(b); b = (await line(text).boundingBox())!; still = JSON.stringify(b) === was ? still + 1 : 0; return still; }, { intervals: [80] }).toBeGreaterThan(4);
  await page.mouse.move(b.x + 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 10 });
  await page.mouse.up();
};
const openPaper = async () => {
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.locator('tr[data-id]').first().dblclick();
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
};
/** How far the drawn mark lies from the words it belongs to, as a part of the height of the line. */
const off = async (m: Mark) => {
  const d = (await page.locator(`.pdf-mark[data-mark-id="${m.id}"]`).first().boundingBox())!;
  const w = (await line(m.anchor.quote!).boundingBox())!;
  return Math.max(Math.abs(d.x - w.x) / w.height, Math.abs(d.x + d.width - w.x - w.width) / w.height, Math.abs(d.y + d.height / 2 - w.y - w.height / 2) / w.height);
};

test.beforeAll(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const file = path.join(dataDir, 'marks.pdf');
  fs.writeFileSync(file, syntheticPdf([LINES, ['Second page of the test']]));
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles(file);
  await page.getByRole('button', { name: 'Import 1' }).click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works[0]?.versions[0]?.version.text?.state, { timeout: 30_000 }).toBe('ready');
  await openPaper();
});
test.afterAll(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterAll] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

test('the tools stand above the paper in words; one in hand marks what is selected next, line after line', async () => {
  for (const name of ['Select', 'Highlight', 'Underline', 'Note', 'Next mark']) await expect(bar().getByRole('button', { name, exact: true })).toBeVisible();
  await expect(bar()).toContainText('Region');
  // Nothing of the toolbar is cut off at 1440 px.
  expect(await bar().evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  await picture('marks-toolbar');
  await bar().getByRole('button', { name: 'Highlight', exact: true }).click();
  await drag('alpha line');
  await expect.poll(async () => (await marks()).length).toBe(1);
  await bar().getByRole('button', { name: 'Underline', exact: true }).click();
  await drag('bravo line');
  await expect.poll(async () => (await marks()).length).toBe(2);
  expect((await marks()).map((m) => [m.anchor.quote, !!m.underline])).toEqual([['alpha line number one', false], ['bravo line number two', true]]);
  await page.keyboard.press('Escape');
});

test('the toolbar at the selection says what each button does, and the keys do the same', async () => {
  await drag('charlie line');
  const sel = page.getByRole('toolbar', { name: 'Selection actions' });
  await expect(sel).toContainText('Claim');
  await expect(sel).toContainText('Underline');
  await picture('marks-selection');
  await page.keyboard.press('3');
  await expect.poll(async () => (await marks()).length).toBe(3);
  await drag('delta line');
  await expect(sel).toBeVisible();
  await page.mouse.click(...(await (async () => { const b = (await line('delta line').boundingBox())!; return [b.x + 30, b.y + b.height / 2] as const; })()), { button: 'right' });
  const menu = page.getByRole('menu', { name: 'On the selection' });
  await expect(menu).toBeVisible();
  await picture('marks-menu');
  await menu.getByRole('menuitem', { name: 'Research question' }).click();
  await expect.poll(async () => (await marks()).at(-1)?.category).toBe('question');
});

test('a click on a mark opens its card: kind, colour, note; deleted and brought back', async () => {
  const before = await marks();
  const first = before[0]!;
  const b = (await page.locator(`.pdf-mark[data-mark-id="${first.id}"]`).first().boundingBox())!;
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(card()).toBeVisible();
  await picture('marks-card');
  await card().getByRole('radio', { name: 'Evidence' }).click();
  await card().getByRole('button', { name: 'Colour blue' }).click();
  await card().getByRole('textbox', { name: 'Note' }).fill('Of sand.');
  await page.keyboard.press('Escape');
  const now = async () => (await marks()).find((m) => m.id === first.id);
  await expect.poll(now).toMatchObject({ category: 'evidence', colour: '#2ea8e5', body: 'Of sand.' });
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await card().getByRole('button', { name: 'Delete' }).click();
  await expect.poll(now).toBeUndefined();
  await expect(page.locator(`.pdf-mark[data-mark-id="${first.id}"]`)).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(now).toMatchObject({ category: 'evidence', colour: '#2ea8e5', body: 'Of sand.' });
});

test('a region says what it is, and the keys step through the marks', async () => {
  await page.keyboard.press('r');
  const b = (await line('echo line').boundingBox())!;
  await page.mouse.move(b.x - 4, b.y - 4);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width + 10, b.y + 60, { steps: 8 });
  await page.mouse.up();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Table' }).click();
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await expect.poll(async () => (await marks()).at(-1)?.part).toBe('table');
  const total = (await marks()).length;
  const seen = new Set<string>();
  for (let i = 0; i < total; i++) { await page.keyboard.press('.'); seen.add(/\d+ of \d+/.exec((await bar().textContent())!)![0]); }
  expect(seen.size).toBe(total);
});

test('marks lie on their words at 50 % and 300 % and after a restart, with an own kind that is also in the export', async () => {
  await call('updateSettings', [{ markKinds: [{ id: 'k-method', name: 'Method', colour: '#7a5cc2', sign: 'M' }] }]);
  await drag('foxtrot line');
  await page.getByRole('button', { name: 'Highlight as Method' }).click();
  await expect.poll(async () => (await marks()).at(-1)?.own?.name).toBe('Method');
  const all = (await marks()).filter((m) => m.anchor.quote);
  for (const [button, label] of [['Smaller text', '50%'], ['Larger text', '300%']] as const) {
    while (!(await page.getByText(label, { exact: true }).isVisible())) await page.getByRole('button', { name: button }).click();
    await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
    for (const m of all) await expect.poll(() => off(m), { message: `${label}: ${m.anchor.quote}` }).toBeLessThan(0.25);
  }
  await app.close();
  ({ app, page } = await launch(dataDir));
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPaper();
  for (const m of all) await expect.poll(() => off(m), { message: `after the restart: ${m.anchor.quote}` }).toBeLessThan(0.25);
  const [id] = (await call<Snap>('getSnapshot')).works.map((w) => w.work.id);
  const written = JSON.stringify(await call('writtenRecords', [[id]]));
  for (const word of ['Method', 'Of sand.', 'alpha line number one', 'bravo line number two']) expect(written).toContain(word);
});

// Run 4 W6 (REQ-RDR-11, TC-RDR-11): each tool button means one thing, at 100 % and 250 % and on page 2, and the note
// field stands beside the passage, never over the paper's lines.
test('a tool button marks a selection and stays as it was; without one it turns on, visibly, and off again', async () => {
  const tool = (name: string) => bar().getByRole('button', { name, exact: true });
  const banner = page.getByTestId('tool-banner');
  const words = (no: number, text: string) => page.locator(`[data-pdf-page="${no}"] .textLayer span`, { hasText: text });
  /** Drags over words of a page, within the window even where the page is wider than it. */
  const over = async (no: number, text: string) => {
    await words(no, text).scrollIntoViewIfNeeded();
    let b = (await words(no, text).boundingBox())!;
    let still = 0;
    await expect.poll(async () => { const was = JSON.stringify(b); b = (await words(no, text).boundingBox())!; still = JSON.stringify(b) === was ? still + 1 : 0; return still; }, { intervals: [80] }).toBeGreaterThan(4);
    const right = Math.min(b.x + b.width - 2, 1440 - 340);
    await page.mouse.move(b.x + 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(right, b.y + b.height / 2, { steps: 10 });
    await page.mouse.up();
  };
  const count = async () => (await marks()).length;
  const cursor = () => page.locator('.doc-scroll').evaluate((e) => getComputedStyle(e).cursor);
  // The test before chose its own kind, which the reader keeps for new marks: back to the plain highlight.
  await bar().getByLabel('Kind of new marks').selectOption('highlight');
  for (const [label, button, no, text] of [['100%', 'Smaller text', 1, 'charlie line'], ['250%', 'Larger text', 1, 'echo line'], ['250%', 'Larger text', 2, 'Second page']] as const) {
    while (!(await page.getByText(label, { exact: true }).isVisible())) await page.getByRole('button', { name: button }).click();
    await page.locator(`[data-pdf-page="${no}"]`).scrollIntoViewIfNeeded();
    await expect(page.locator(`[data-pdf-page="${no}"]`)).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
    const at = `${label}, page ${no}`;
    // Words selected first: Highlight marks them and the tool stays as it was.
    let n = await count();
    await over(no, text);
    await tool('Highlight').click();
    await expect.poll(count, { message: at }).toBe(n + 1);
    expect((await marks()).at(-1)?.category, at).toBe('highlight');
    await expect(tool('Select'), at).toHaveAttribute('aria-pressed', 'true');
    await expect(banner, at).toBeHidden();
    await expect(page.getByText('Highlighted. Only you see it.').first(), at).toBeVisible();
    // Nothing selected: on, as a filled button, a banner and a cursor of its own.
    await page.keyboard.press('Escape');
    await tool('Highlight').click();
    await expect(tool('Highlight'), at).toHaveAttribute('aria-pressed', 'true');
    await expect(banner, at).toHaveText(/Highlighter on — Select words to highlight them\. Esc, or Highlight again, to stop\./);
    expect(await cursor(), at).toContain('url(');
    if (no === 2) await picture('marks-highlighter-on');
    // On: what is selected next is marked, and it stays on.
    n = await count();
    await over(no, text);
    await expect.poll(count, { message: at }).toBe(n + 1);
    await expect(tool('Highlight'), at).toHaveAttribute('aria-pressed', 'true');
    // Visibly on, a click puts it down; Escape does too.
    await tool('Highlight').click();
    await expect(tool('Select'), at).toHaveAttribute('aria-pressed', 'true');
    await expect(banner, at).toBeHidden();
    expect(await cursor(), at).not.toContain('url(');
    await tool('Underline').click();
    await expect(banner, at).toHaveText(/Underline on/);
    await page.keyboard.press('Escape');
    await expect(banner, at).toBeHidden();
    // Back to Select after one mark, when asked for.
    await tool('Highlight').click();
    await page.getByRole('checkbox', { name: 'Back to Select after each mark' }).check();
    n = await count();
    await over(no, text);
    await expect.poll(count, { message: at }).toBe(n + 1);
    await expect(tool('Select'), at).toHaveAttribute('aria-pressed', 'true');
    await tool('Highlight').click();
    await page.getByRole('checkbox', { name: 'Back to Select after each mark' }).uncheck();
    await page.keyboard.press('Escape');
    // The note field: beside the passage, over none of the page's words.
    await over(no, text);
    await tool('Note').click();
    const field = page.getByRole('textbox', { name: 'Note on the selection' });
    await expect(field, at).toBeVisible();
    const form = (await page.locator('.selection-toolbar').boundingBox())!;
    // Words count where they can be seen: inside the paper's column, which clips a page wider than it.
    const covered = await page.locator(`[data-pdf-page="${no}"] .textLayer span`).evaluateAll((spans, f) => {
      const v = document.querySelector('.doc-scroll')!.getBoundingClientRect();
      return spans.map((s) => s.getBoundingClientRect()).map((r) => ({ left: Math.max(r.left, v.left), right: Math.min(r.right, v.right), top: Math.max(r.top, v.top), bottom: Math.min(r.bottom, v.bottom), text: '' })).filter((r) => r.right > r.left && r.bottom > r.top && r.right > f.x && r.left < f.x + f.width && r.bottom > f.y && r.top < f.y + f.height).map((r) => JSON.stringify(r));
    }, form);
    expect(covered, `${at}: lines under the note field ${JSON.stringify(form)}`).toEqual([]);
    await field.fill(`A note at ${at}`);
    await field.press('Enter');
    await expect.poll(async () => (await marks()).at(-1)?.body, { message: at }).toBe(`A note at ${at}`);
  }
});
