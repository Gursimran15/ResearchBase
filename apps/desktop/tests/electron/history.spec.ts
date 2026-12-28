/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

// Undo and redo for each paper, and the eraser (REQ-RDR-12, REQ-RDR-13, ADR 0059, acceptance A and B), in the real
// application with a library of its own: two papers in two tabs, the owner's ten steps, a step refused because its mark
// changed elsewhere, the eraser by click and by drag, and the keys in a field and on the page.
let dataDir: string;
let app: ElectronApplication;
let page: Page;
const A = ['Paper A about apples', 'apple line number one', 'apricot line number two', 'avocado line number three'];
const B = ['Paper B about berries', 'banana line number one', 'blueberry line number two', 'blackberry line number three'];
interface Mark { id: string; workId: string; colour?: string; underline?: boolean; anchor: { quote?: string } }
interface Snap { works: { work: { id: string; title: string }; versions: { version: { id: string; text?: { state: string } } }[] }[] }
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([method, args]) => (await (globalThis as unknown as Rb).rb.call(method as string, args as unknown[])).value, [m, a] as const) as Promise<T>;
let ids: { a: string; b: string };
/** The marks of one paper, by their words, in the order they were made. */
const quotes = async (workId: string) => (await call<Mark[]>('ownAnnotations', [[workId]])).map((m) => m.anchor.quote ?? '');
const bar = () => page.getByRole('toolbar', { name: 'Marking tools' }).filter({ visible: true });
const said = () => page.locator('.reader-status').filter({ visible: true });
const line = (text: string) => page.locator('[data-pdf-page="1"] .textLayer span', { hasText: text }).filter({ visible: true });
const mark = (id: string) => page.locator(`.pdf-mark[data-mark-id="${id}"]`).filter({ visible: true }).first();
/** Where a line stands once the page is at rest. */
async function place(text: string) {
  let b = (await line(text).boundingBox())!;
  let still = 0;
  await expect.poll(async () => { const was = JSON.stringify(b); b = (await line(text).boundingBox())!; still = JSON.stringify(b) === was ? still + 1 : 0; return still; }, { intervals: [80] }).toBeGreaterThan(4);
  return b;
}
async function drag(text: string) {
  const b = await place(text);
  await page.mouse.move(b.x + 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 10 });
  await page.mouse.up();
}
const tab = (title: RegExp) => page.getByRole('tablist', { name: 'Open tabs' }).getByRole('tab', { name: title });
/** Back to the page, out of any tool or field, so that the reader's keys reach it. */
async function onPage() {
  await page.keyboard.press('Escape');
  await page.locator('.doc-scroll').filter({ visible: true }).first().click({ position: { x: 4, y: 4 } });
}
async function open(title: string) {
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.locator('tr[data-id]', { hasText: title }).dblclick();
  await expect(page.locator('[data-pdf-page="1"]').filter({ visible: true })).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
}

test.beforeAll(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const files = [['Paper A about apples', A], ['Paper B about berries', B]].map(([title, lines]) => {
    const f = path.join(dataDir, `${title as string}.pdf`);
    fs.writeFileSync(f, syntheticPdf([lines as string[]], { title: title as string }));
    return f;
  });
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles(files);
  await page.getByRole('button', { name: 'Import 2' }).click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works.filter((w) => w.versions[0]?.version.text?.state === 'ready').length, { timeout: 30_000 }).toBe(2);
  const works = (await call<Snap>('getSnapshot')).works;
  ids = { a: works.find((w) => w.work.title.startsWith('Paper A'))!.work.id, b: works.find((w) => w.work.title.startsWith('Paper B'))!.work.id };
});
test.afterAll(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterAll] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

test('the owner’s ten steps: papers A and B in two tabs each undo and redo only their own marks (B-1, B-3, B-6)', async () => {
  // 1. A highlighted.
  await open('Paper A');
  await bar().getByRole('button', { name: 'Highlight', exact: true }).click();
  await drag('apple line');
  await expect.poll(() => quotes(ids.a)).toEqual(['apple line number one']);
  // 2. B underlined, in a tab of its own.
  await open('Paper B');
  await bar().getByRole('button', { name: 'Underline', exact: true }).click();
  await drag('banana line');
  await expect.poll(() => quotes(ids.b)).toEqual(['banana line number one']);
  // 3. Back in A, a second highlight; the Undo button names the step.
  await tab(/Paper A/).click();
  await bar().getByRole('button', { name: 'Highlight', exact: true }).click();
  await drag('apricot line');
  await expect.poll(() => quotes(ids.a)).toEqual(['apple line number one', 'apricot line number two']);
  await expect(bar().getByRole('button', { name: /^Undo: highlight on page 1/ })).toBeEnabled();
  // 4. In B, Ctrl+Z takes back B's mark only.
  await tab(/Paper B/).click();
  await onPage();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => quotes(ids.b)).toEqual([]);
  await expect(said()).toContainText('Undone: underline on page 1.');
  expect(await quotes(ids.a)).toEqual(['apple line number one', 'apricot line number two']);
  // 5. Nothing more to undo in B, said; its button says why.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(said()).toContainText('Nothing to undo in this paper.');
  await expect(bar().getByRole('button', { name: 'Undo: nothing to undo in this paper' })).toBeDisabled();
  // 6. In A, Ctrl+Z takes back A's last mark only.
  await tab(/Paper A/).click();
  await onPage();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => quotes(ids.a)).toEqual(['apple line number one']);
  // 7. Ctrl+Y in A brings it back.
  await page.keyboard.press('ControlOrMeta+y');
  await expect.poll(() => quotes(ids.a)).toEqual(['apple line number one', 'apricot line number two']);
  // 8. Ctrl+Shift+Z in B brings B's back.
  await tab(/Paper B/).click();
  await onPage();
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => quotes(ids.b)).toEqual(['banana line number one']);
  // 9. The Undo button in A, pressed, undoes A's.
  await tab(/Paper A/).click();
  await bar().getByRole('button', { name: /^Undo: highlight on page 1/ }).click();
  await expect.poll(() => quotes(ids.a)).toEqual(['apple line number one']);
  // 10. The Redo button in A redoes it; B is as it was.
  await bar().getByRole('button', { name: /^Redo: highlight on page 1/ }).click();
  await expect.poll(() => quotes(ids.a)).toEqual(['apple line number one', 'apricot line number two']);
  expect(await quotes(ids.b)).toEqual(['banana line number one']);
});

test('a step whose mark was changed elsewhere is refused and says so; the mark keeps the other change (B-4)', async () => {
  await tab(/Paper A/).click();
  const apricot = (await call<Mark[]>('ownAnnotations', [[ids.a]])).find((m) => m.anchor.quote === 'apricot line number two')!;
  // Changed from outside the reader, as a group's exchange or another program would.
  await call('updateAnnotation', [apricot.id, { colour: '#2ea8e5' }]);
  await onPage();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(said()).toContainText('This mark was changed since, in another place, so nothing was undone');
  const now = (await call<Mark[]>('ownAnnotations', [[ids.a]])).find((m) => m.id === apricot.id);
  expect(now).toMatchObject({ colour: '#2ea8e5' });
});

test('the eraser: X takes it, a click erases one mark, a drag erases several as one step, Ctrl+Z brings them back; E is still “change the present mark” (A-1, A-2, B-2)', async () => {
  await tab(/Paper B/).click();
  await bar().getByRole('button', { name: 'Highlight', exact: true }).click();
  await drag('blueberry line');
  await drag('blackberry line');
  await expect.poll(async () => (await quotes(ids.b)).length).toBe(3);
  await onPage();
  await page.keyboard.press('x');
  await expect(bar().getByRole('button', { name: 'Eraser', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // A click on one mark erases it.
  const banana = (await call<Mark[]>('ownAnnotations', [[ids.b]])).find((m) => m.anchor.quote === 'banana line number one')!;
  const box = (await mark(banana.id).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(said()).toContainText(/Click to erase/);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(() => quotes(ids.b)).toEqual(['blueberry line number two', 'blackberry line number three']);
  // A drag across the other two erases both, as one step.
  const top = await place('blueberry line');
  const bottom = await place('blackberry line');
  await page.mouse.move(top.x + 20, top.y + top.height / 2);
  await page.mouse.down();
  await page.mouse.move(bottom.x + 20, bottom.y + bottom.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => quotes(ids.b)).toEqual([]);
  // The eraser stays on until Escape.
  await expect(bar().getByRole('button', { name: 'Eraser', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(bar().getByRole('button', { name: 'Eraser', exact: true })).toHaveAttribute('aria-pressed', 'false');
  // One Ctrl+Z brings back both marks of the drag; another the clicked one.
  await onPage();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await quotes(ids.b)).sort()).toEqual(['blackberry line number three', 'blueberry line number two']);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await quotes(ids.b)).length).toBe(3);
  // E is not the eraser.
  await page.keyboard.press('e');
  await expect(bar().getByRole('button', { name: 'Eraser', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
});

test('in a field, Ctrl+Z is the field’s own; Delete removes the present mark and Ctrl+Z brings it back (B-5)', async () => {
  await tab(/Paper B/).click();
  const before = await quotes(ids.b);
  const find = page.getByRole('textbox', { name: 'Find in paper' }).filter({ visible: true });
  await page.keyboard.press('ControlOrMeta+f');
  await expect(find).toBeFocused();
  await find.pressSequentially('berry');
  await page.keyboard.press('ControlOrMeta+z');
  // The field's own undo took the typing back; no mark was touched.
  expect(await quotes(ids.b)).toEqual(before);
  await page.keyboard.press('Escape');
  await onPage();
  // The next mark is the present one; Delete removes it.
  await page.keyboard.press('.');
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await quotes(ids.b)).length).toBe(before.length - 1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await quotes(ids.b)).sort()).toEqual([...before].sort());
  // Deleted again, and brought back from the paper's deleted marks this time (A-5).
  await onPage();
  await page.keyboard.press('.');
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await quotes(ids.b)).length).toBe(before.length - 1);
  await page.getByRole('tab', { name: /^Notes/ }).filter({ visible: true }).click();
  await page.locator('summary', { hasText: 'Deleted marks' }).filter({ visible: true }).click();
  const gone = page.getByRole('list', { name: 'Deleted marks' }).filter({ visible: true });
  await expect(gone.getByRole('listitem')).not.toHaveCount(0);
  await gone.getByRole('button', { name: 'Bring back' }).first().click();
  await expect.poll(async () => (await quotes(ids.b)).sort()).toEqual([...before].sort());
});

test('the eraser takes a part of the page, a mark by area and a note; the outline shows what it takes; Ctrl+Z brings each back (A-3, review R5-2-06)', async () => {
  await tab(/Paper A/).click();
  const pg = page.locator('[data-pdf-page="1"]').filter({ visible: true });
  const versionId = (await call<Snap>('getSnapshot')).works.find((w) => w.work.id === ids.a)!.versions[0]!.version.id;
  const text = (await call<{ pages: { text: string }[] }>('readTextMap', [versionId])).pages[0]!.text;
  const quote = 'avocado line number three';
  const start = text.indexOf(quote);
  const at = { versionId, pieceId: (await pg.getAttribute('data-piece'))!, page: 1 };
  const figureId = (await pg.getAttribute('data-block'))!;
  const own = { workId: ids.a, audience: { kind: 'private' } };
  const region = await call<string>('addAnnotation', [{ ...own, anchor: { ...at, figureId, rect: { x: 0.55, y: 0.55, w: 0.3, h: 0.2 } }, category: 'evidence', body: '' }]);
  const area = await call<string>('addAnnotation', [{ ...own, anchor: { ...at, figureId, rect: { x: 0.1, y: 0.82, w: 0.4, h: 0.07 }, area: true, rects: [{ x: 0.1, y: 0.82, w: 0.4, h: 0.03 }, { x: 0.1, y: 0.86, w: 0.25, h: 0.03 }] }, category: 'highlight', body: '' }]);
  const note = await call<string>('addAnnotation', [{ ...own, anchor: { ...at, start, end: start + quote.length, quote, prefix: text.slice(Math.max(0, start - 32), start), suffix: text.slice(start + quote.length, start + quote.length + 32) }, category: 'note', body: 'A note on avocados' }]);
  // The marks drawn dashed, as the eraser outlines what it would take.
  const dashed = () => page.evaluate(() => [...new Set([...document.querySelectorAll<HTMLElement>('.doc-scroll [data-mark-id], .doc-scroll [data-region-id]')].filter((e) => e.checkVisibility() && getComputedStyle(e).outlineStyle === 'dashed').map((e) => e.dataset.markId ?? e.dataset.regionId!))]);
  const ownIds = async () => (await call<Mark[]>('ownAnnotations', [[ids.a]])).map((m) => m.id);
  const drawn = { [region]: page.locator(`[data-region-id="${region}"]`).filter({ visible: true }).first(), [area]: page.locator(`[data-region-id="${area}"]`).filter({ visible: true }).first(), [note]: mark(note) };
  for (const l of Object.values(drawn)) await expect(l).toBeVisible();
  await onPage();
  await page.keyboard.press('x');
  await expect(bar().getByRole('button', { name: 'Eraser', exact: true })).toHaveAttribute('aria-pressed', 'true');
  for (const [id, words] of [[region, /Click to erase the region on page 1/], [area, /Click to erase the mark by area on page 1/], [note, /Click to erase the note on page 1/]] as const) {
    await drawn[id]!.scrollIntoViewIfNeeded();
    let b = (await drawn[id]!.boundingBox())!;
    await expect.poll(async () => { const was = JSON.stringify(b); b = (await drawn[id]!.boundingBox())!; return JSON.stringify(b) === was; }, { intervals: [120] }).toBe(true);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await expect(said()).toContainText(words);
    // The outline: the mark under the eraser, and only it, is drawn dashed.
    await expect.poll(dashed).toEqual([id]);
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await expect.poll(ownIds).not.toContain(id);
  }
  await page.keyboard.press('Escape');
  await onPage();
  // Each erasure was a step of its own: the last first.
  for (const id of [note, area, region]) {
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(ownIds).toContain(id);
    await expect(drawn[id]!).toBeVisible();
  }
});

test('a paper’s history is forgotten when its last tab is closed (B-3, review R5-2-06)', async () => {
  await open('Paper A about apples');
  await onPage();
  await bar().getByRole('button', { name: 'Highlight', exact: true }).click();
  // The first test left a mark on this line, so its presence says nothing: wait for one more mark than there was
  // (the sixth release run read the count before the new mark was kept, and failed on Intel macOS).
  const was = (await quotes(ids.a)).length;
  await drag('apricot line');
  await expect.poll(async () => (await quotes(ids.a)).length).toBe(was + 1);
  expect((await quotes(ids.a)).filter((q) => q === 'apricot line number two').length).toBeGreaterThan(1);
  const before = was + 1;
  await page.keyboard.press('Escape');
  await onPage();
  await page.keyboard.press('ControlOrMeta+w');
  await expect(tab(/Paper A/)).toHaveCount(0);
  await open('Paper A about apples');
  await onPage();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(said()).toContainText('Nothing to undo in this paper.');
  expect((await quotes(ids.a)).length).toBe(before);
});
