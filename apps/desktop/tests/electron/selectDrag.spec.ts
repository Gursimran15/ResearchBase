/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { buildPdf, textBlock } from '../../../../packages/core/src/fixtures/pdf';

// Run 6 M6 (REQ-RDR-14, the owner's rc.5 evaluation): a selection that begins on a running head and is dragged down
// across a figure, the way a page of a two-column paper is laid out. Its first movement crosses empty space, where the
// reader takes the selection to the nearest line (selecting.ts); Chromium then took the gesture for dragging the selected
// text, so the release never came and nothing could be marked. Synthetic page: a running head, a figure's empty space,
// then two columns of text.

let dataDir: string;
let app: ElectronApplication;
let page: Page;
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([method, args]) => (await (globalThis as unknown as Rb).rb.call(method as string, args as unknown[])).value, [m, a] as const) as Promise<T>;
type Mark = { workId: string; anchor: { quote?: string; area?: unknown; page?: number } };
interface Snap { works: { work: { id: string }; versions: { version: { text?: { state: string } } }[] }[] }
const comparable = (s: string) => s.normalize('NFKC').replace(/[\u00AD\s]/g, '');

const HEAD = 'Running head of a synthetic workshop paper';
const LEFT = ['The first line of the left column under the figure.', 'A second line of the left column follows here.', 'And a third line closes this short paragraph.', 'A fourth line begins another thought entirely.', 'The fifth line of the left column ends it.'];
const RIGHT = ['The right column has lines of its own as well.', 'They are there so that the page has two columns.', 'Nothing in this column is selected by the test.'];
let id = '';

test.beforeAll(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const content = [
    textBlock('F1', 9, 72, 760, 11, [HEAD]),
    // The figure: a grey drawing with no text, 300 points high.
    '0.9 g 72 430 250 300 re f 0 g',
    textBlock('F1', 10, 72, 400, 13, LEFT),
    textBlock('F1', 10, 320, 400, 13, RIGHT),
  ].join('\n');
  const file = path.join(dataDir, 'figure-under-head.pdf');
  // A second page laid out the same, for a selection that runs from one page into the next (R6-5b-01).
  fs.writeFileSync(file, buildPdf([{ content }, { content }], { info: { title: 'A synthetic page with a figure' } }));
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles([file]);
  await page.getByRole('button', { name: 'Import 1' }).click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works.filter((w) => w.versions[0]?.version.text?.state === 'ready').length, { timeout: 60_000 }).toBe(1);
  id = (await call<Snap>('getSnapshot')).works[0]!.work.id;
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.locator(`tr[data-id="${id}"]`).dblclick();
  await expect(page.locator('[data-pdf-page="1"]').filter({ visible: true }).first()).toHaveAttribute('data-state', 'drawn', { timeout: 30_000 });
  // Smaller than the fit to width, so that a drag from the head to the third line has room inside the window whatever
  // the system's toolbars take: on GitHub's Ubuntu runner, at 129 %, that line lay at the window's bottom edge, where no
  // move arrived, and the selection stayed in the head (release run 53012150972).
  const zoom = page.getByRole('toolbar', { name: 'Reader tools' });
  const fit = await zoom.getByText(/^\d+%$/).textContent();
  await zoom.getByRole('button', { name: 'Smaller text' }).click();
  await zoom.getByRole('button', { name: 'Smaller text' }).click();
  await expect(zoom.getByText(/^\d+%$/)).not.toHaveText(fit!);
  await expect(page.locator('[data-pdf-page="1"]').filter({ visible: true }).first()).toHaveAttribute('data-state', 'drawn', { timeout: 30_000 });
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  if (dataDir) removeDir(dataDir);
});

const box = (text: string) => page.locator('[data-pdf-page="1"]').filter({ visible: true }).first().locator('.textLayer span').filter({ hasText: text }).first().boundingBox();

/**
 * The two ends of a drag on page 1, from the middle of the head to the middle of the left column's third line, both
 * inside the reader's visible part. At a wider reader's fit-to-width zoom (129 % on GitHub's Ubuntu runner, release run
 * 53012150972) that line lay at the window's bottom edge, where Xvfb delivers no move: the reader is scrolled first.
 */
const middle = (b: { y: number; height: number }) => b.y + b.height / 2;

/**
 * A press held before the move, as a hand does before dragging selected text: on macOS Chromium begins such a drag only
 * after the press has lasted 0.15 s (Blink's text drag delay), and a quicker move extends the selection instead. Both
 * Macs' release-run jobs saw no drag without it (release run 53012150972).
 */
const holdToDrag = () => page.waitForTimeout(250);

async function headToThirdLine(): Promise<{ from: { x: number; y: number }; to: { x: number; y: number } }> {
  const scroller = page.locator('.doc-scroll').first();
  const view = (await scroller.boundingBox())!;
  const bottom = Math.min(view.y + view.height, page.viewportSize()!.height);
  // The presses land on the lines' middles.
  const over = middle((await box(LEFT[2]!))!) + 12 - bottom;
  if (over > 0) {
    await scroller.evaluate((el, by) => el.scrollBy({ top: by }), Math.ceil(over));
    await expect.poll(async () => middle((await box(LEFT[2]!))!) + 12).toBeLessThanOrEqual(bottom);
  }
  const head = (await box(HEAD))!;
  const end = (await box(LEFT[2]!))!;
  expect(middle(head), 'the head is inside the reader').toBeGreaterThanOrEqual(view.y + 4);
  expect(middle(end), 'the third line is inside the window').toBeLessThan(bottom - 8);
  return { from: { x: head.x + head.width / 2, y: head.y + head.height / 2 }, to: { x: end.x + end.width / 2, y: end.y + end.height / 2 } };
}

// First, on a page without marks: the press then lands on the head's text, not on a mark made by the next test.
test('the same quick drag while another line is selected begins a new selection; nothing is dragged away (R6-5-01)', async () => {
  let dragged = 0;
  await page.exposeFunction('rbDraggedFirst', () => { dragged++; });
  await page.evaluate(() => document.addEventListener('dragstart', (e) => { if (!e.defaultPrevented) (globalThis as unknown as { rbDraggedFirst: () => void }).rbDraggedFirst(); }));
  const { from, to } = await headToThirdLine();
  await page.evaluate((text) => {
    const span = [...document.querySelectorAll('[data-pdf-page="1"] .textLayer span')].find((s) => s.textContent === text)!;
    getSelection()!.selectAllChildren(span);
  }, LEFT[3]!);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(LEFT[3]);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let t = 1; t <= 8; t++) await page.mouse.move(from.x + (to.x - from.x) * t / 8, from.y + (to.y - from.y) * t / 8);
  await page.mouse.up();
  expect(dragged, 'no text was dragged away with a selection already made').toBe(0);
  // A new selection from the head; where it ends is the browser's (it scrolls the reader near the window's edge).
  const again = await page.evaluate(() => getSelection()?.toString() ?? '');
  expect(comparable(HEAD), 'it begins in the head').toContain(comparable(again).slice(0, 8));
  expect(comparable(again)).toContain(comparable(LEFT[1]!));
  await expect(page.getByRole('toolbar', { name: 'Selection actions' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => getSelection()?.removeAllRanges());
  // The drag near the window's edge scrolled the reader: back to the top for the next test.
  await page.locator('.doc-scroll').first().evaluate((el) => el.scrollTo({ top: 0 }));
});

test('with a selection running from one page into the next, a press beside it on that next page begins a new selection (R6-5b-01)', async () => {
  let dragged = 0;
  await page.exposeFunction('rbDraggedPages', () => { dragged++; });
  await page.evaluate(() => document.addEventListener('dragstart', (e) => { if (!e.defaultPrevented) (globalThis as unknown as { rbDraggedPages: () => void }).rbDraggedPages(); }));
  const second = page.locator('[data-pdf-page="2"]').filter({ visible: true }).first();
  await second.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(second).toHaveAttribute('data-state', 'drawn', { timeout: 30_000 });
  // From the last line of page 1 into the first five characters of page 2's head: the selection then holds page 2's
  // canvas, whose box is the whole page.
  await page.evaluate(([last, head]) => {
    const span = (n: number, text: string) => [...document.querySelectorAll(`[data-pdf-page="${n}"] .textLayer span`)].find((s) => s.textContent === text)!;
    const r = document.createRange();
    r.setStart(span(1, last).firstChild!, 0);
    r.setEnd(span(2, head).firstChild!, 5);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  }, [LEFT[4]!, HEAD] as const);
  expect(await page.evaluate(() => getSelection()?.toString().length ?? 0)).toBeGreaterThan(LEFT[4]!.length);
  const piece = (text: string) => second.locator('.textLayer span').filter({ hasText: text }).first().boundingBox();
  const head = (await piece(HEAD))!;
  const end = (await piece(LEFT[2]!))!;
  // On the head, well past its five selected characters, then down across the figure.
  const from = { x: head.x + head.width * 0.7, y: head.y + head.height / 2 };
  const to = { x: end.x + end.width / 2, y: end.y + end.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let t = 1; t <= 8; t++) await page.mouse.move(from.x + (to.x - from.x) * t / 8, from.y + (to.y - from.y) * t / 8);
  await page.mouse.up();
  expect(dragged, 'no text was dragged away with a selection across pages standing').toBe(0);
  const again = await page.evaluate(() => getSelection()?.toString() ?? '');
  expect(comparable(HEAD), 'it begins in the head, where the press was').toContain(comparable(again).slice(0, 8));
  expect(comparable(again)).toContain(comparable(LEFT[1]!));
  expect(comparable(again), 'the selection across pages is gone').not.toContain(comparable(LEFT[4]!));
  await expect(page.getByRole('toolbar', { name: 'Selection actions' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => getSelection()?.removeAllRanges());
  await page.locator('.doc-scroll').first().evaluate((el) => el.scrollTo({ top: 0 }));
});

test('a press in the margin beside a line, while another line is selected, begins a new selection there (R6-5b scenario 5)', async () => {
  let dragged = 0;
  await page.exposeFunction('rbDraggedMargin', () => { dragged++; });
  await page.evaluate(() => document.addEventListener('dragstart', (e) => { if (!e.defaultPrevented) (globalThis as unknown as { rbDraggedMargin: () => void }).rbDraggedMargin(); }));
  await page.evaluate((text) => {
    const span = [...document.querySelectorAll('[data-pdf-page="1"] .textLayer span')].find((s) => s.textContent === text)!;
    getSelection()!.selectAllChildren(span);
  }, LEFT[3]!);
  // The column's lines in the middle of the reader, away from its footer.
  await page.locator('[data-pdf-page="1"]').filter({ visible: true }).first().locator('.textLayer span').filter({ hasText: LEFT[0]! }).first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const first = (await box(LEFT[0]!))!;
  const end = (await box(LEFT[2]!))!;
  // Left of the first line, in the page's margin, then down to the third line.
  const from = { x: first.x - 24, y: first.y + first.height / 2 };
  const to = { x: end.x + end.width * 0.8, y: end.y + end.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let t = 1; t <= 8; t++) await page.mouse.move(from.x + (to.x - from.x) * t / 8, from.y + (to.y - from.y) * t / 8);
  await page.mouse.up();
  expect(dragged, 'nothing was dragged away').toBe(0);
  const again = await page.evaluate(() => getSelection()?.toString() ?? '');
  expect(comparable(again).slice(0, 12), 'it begins at the start of the line beside the press').toBe(comparable(LEFT[0]!).slice(0, 12));
  expect(comparable(again), 'nothing above that line').not.toContain(comparable(HEAD).slice(0, 12));
  expect(comparable(again)).toContain(comparable(LEFT[1]!));
  expect(comparable(again), 'the earlier selection is gone').not.toContain(comparable(LEFT[3]!));
  await expect(page.getByRole('toolbar', { name: 'Selection actions' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => getSelection()?.removeAllRanges());
  await page.locator('.doc-scroll').first().evaluate((el) => el.scrollTo({ top: 0 }));
});

test('a drag from a running head down across a figure selects and can be highlighted; dragging selected text stays possible', async () => {
  const { from, to } = await headToThirdLine();
  let dragged = 0;
  await page.exposeFunction('rbDragged', () => { dragged++; });
  await page.evaluate(() => document.addEventListener('dragstart', (e) => { if (!e.defaultPrevented) (globalThis as unknown as { rbDragged: () => void }).rbDragged(); }));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // Eight long steps: the first lands in the figure's empty space, as a quick hand does.
  for (let t = 1; t <= 8; t++) await page.mouse.move(from.x + (to.x - from.x) * t / 8, from.y + (to.y - from.y) * t / 8);
  await page.mouse.up();
  const selected = await page.evaluate(() => getSelection()?.toString() ?? '');
  expect(dragged, 'no text was dragged away').toBe(0);
  // From the middle of the head to the middle of the third line of the left column, nothing from the right column.
  expect(comparable(HEAD), 'it begins in the head').toContain(comparable(selected).slice(0, 8));
  expect(comparable(selected)).toContain(comparable(LEFT[1]!));
  expect(comparable(selected)).not.toContain(comparable(RIGHT[0]!));
  const bar = page.getByRole('toolbar', { name: 'Selection actions' });
  await expect(bar).toBeVisible();
  const before = (await call<Mark[]>('ownAnnotations', [[id]])).length;
  await bar.getByRole('button', { name: /^Highlight as/ }).first().click();
  await expect.poll(async () => (await call<Mark[]>('ownAnnotations', [[id]])).length).toBe(before + 1);
  const mark = (await call<Mark[]>('ownAnnotations', [[id]])).at(-1)!;
  expect(mark.anchor.area, 'a text mark, not a mark by area').toBeUndefined();
  expect(comparable(mark.anchor.quote ?? '')).toBe(comparable(selected));

  // Text that is already selected can still be dragged (to another application, say): only a selection being made is
  // kept from it.
  await page.keyboard.press('Escape');
  // The fourth line may lie below the window's edge, as the third did (release run 53012150972).
  await page.locator('[data-pdf-page="1"]').filter({ visible: true }).first().locator('.textLayer span').filter({ hasText: LEFT[3]! }).first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const line = (await box(LEFT[3]!))!;
  await page.evaluate((text) => {
    const span = [...document.querySelectorAll('[data-pdf-page="1"] .textLayer span')].find((s) => s.textContent === text)!;
    getSelection()!.selectAllChildren(span);
  }, LEFT[3]!);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(LEFT[3]);
  await page.mouse.move(line.x + 8, line.y + line.height / 2);
  await page.mouse.down();
  await holdToDrag();
  for (let t = 1; t <= 4; t++) await page.mouse.move(line.x + 8 + t * 30, line.y + line.height / 2 + t * 30);
  await page.mouse.up();
  await expect.poll(() => dragged).toBeGreaterThan(0);
});

test('a press on the selected part of a partly selected piece, or of a selection across pages, still drags it (R6-5c-04)', async () => {
  let dragged = 0;
  await page.exposeFunction('rbDraggedOwn', () => { dragged++; });
  await page.evaluate(() => document.addEventListener('dragstart', (e) => { if (!e.defaultPrevented) (globalThis as unknown as { rbDraggedOwn: () => void }).rbDraggedOwn(); }));
  await page.keyboard.press('Escape');
  await page.locator('.doc-scroll').first().evaluate((el) => el.scrollTo({ top: 0 }));
  // The first 25 characters of one line: the press on its first characters drags them.
  await page.locator('[data-pdf-page="1"]').filter({ visible: true }).first().locator('.textLayer span').filter({ hasText: LEFT[3]! }).first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.evaluate((text) => {
    const span = [...document.querySelectorAll('[data-pdf-page="1"] .textLayer span')].find((s) => s.textContent === text)!;
    const r = document.createRange();
    r.setStart(span.firstChild!, 0);
    r.setEnd(span.firstChild!, 25);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  }, LEFT[3]!);
  const line = (await box(LEFT[3]!))!;
  await page.mouse.move(line.x + 6, line.y + line.height / 2);
  await page.mouse.down();
  await holdToDrag();
  for (let t = 1; t <= 4; t++) await page.mouse.move(line.x + 6 + t * 30, line.y + line.height / 2 + t * 30);
  await page.mouse.up();
  await expect.poll(() => dragged, { message: 'the selected part of a piece drags' }).toBe(1);

  // From page 1's last line into page 2's head: a press on the head's selected first characters drags them.
  const second = page.locator('[data-pdf-page="2"]').filter({ visible: true }).first();
  await second.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(second).toHaveAttribute('data-state', 'drawn', { timeout: 30_000 });
  await page.evaluate(([last, head]) => {
    const span = (n: number, text: string) => [...document.querySelectorAll(`[data-pdf-page="${n}"] .textLayer span`)].find((s) => s.textContent === text)!;
    const r = document.createRange();
    r.setStart(span(1, last).firstChild!, 0);
    r.setEnd(span(2, head).firstChild!, 12);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  }, [LEFT[4]!, HEAD] as const);
  const head = (await second.locator('.textLayer span').filter({ hasText: HEAD }).first().boundingBox())!;
  await page.mouse.move(head.x + 6, head.y + head.height / 2);
  await page.mouse.down();
  await holdToDrag();
  for (let t = 1; t <= 4; t++) await page.mouse.move(head.x + 6 + t * 30, head.y + head.height / 2 + t * 30);
  await page.mouse.up();
  await expect.poll(() => dragged, { message: 'the selected part of a selection across pages drags' }).toBe(2);
});

test('Ctrl+A selects the page in view, and H highlights it (R6-5c-06)', async () => {
  await page.keyboard.press('Escape');
  await page.evaluate(() => getSelection()?.removeAllRanges());
  await page.locator('.doc-scroll').first().evaluate((el) => el.scrollTo({ top: 0 }));
  // A click in the page's margin gives the reader the keys, as a person would.
  const first = page.locator('[data-pdf-page="1"]').filter({ visible: true }).first();
  await first.click({ position: { x: 12, y: 12 } });
  await page.keyboard.press('ControlOrMeta+a');
  await expect.poll(() => page.evaluate(() => getSelection()?.toString() ?? '')).toContain(LEFT[0]!.slice(0, 20));
  await expect(page.getByRole('toolbar', { name: 'Selection actions' }), 'the actions are offered').toBeVisible();
  const before = (await call<Mark[]>('ownAnnotations', [[id]])).length;
  await page.keyboard.press('h');
  await expect.poll(async () => (await call<Mark[]>('ownAnnotations', [[id]])).length).toBe(before + 1);
  const mark = (await call<Mark[]>('ownAnnotations', [[id]])).at(-1)!;
  expect(comparable(mark.anchor.quote ?? '')).toContain(comparable(LEFT[0]!));
});
