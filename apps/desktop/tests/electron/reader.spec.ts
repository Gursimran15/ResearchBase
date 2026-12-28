/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { ccittG4Square, syntheticPdf, type SyntheticImage } from '../../../../packages/core/src/testing';
import { keys } from '../../src/ui/platformKeys';

let dataDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
});

test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(p: Page, m: string, a: unknown[] = []) => p.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;

async function importAndRead(p: Page, name: string, pages: string[][], rotate?: (0 | 90 | 180 | 270)[], images?: SyntheticImage[]): Promise<string> {
  await p.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const file = path.join(dataDir, name);
  fs.writeFileSync(file, syntheticPdf(pages, {}, { rotate, images }));
  await p.getByRole('button', { name: /^import/i }).first().click();
  await p.getByTestId('import-input').setInputFiles(file);
  await p.getByRole('button', { name: 'Import 1' }).click();
  // The text is read in the extractor process; the reader opens a PDF once its text map is stored.
  await expect.poll(async () => (await call<{ works: { versions: { version: { text?: { state: string } } }[] }[] }>(p, 'getSnapshot')).works[0]?.versions[0]?.version.text?.state, { timeout: 30_000 }).toBe('ready');
  await p.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  return (await call<{ works: { work: { id: string; title: string } }[] }>(p, 'getSnapshot')).works[0]!.work.title;
}

test('shows an imported PDF in the reader, draws its pages with a text layer that matches the text map, and highlights a selection (REQ-RDR-01, REQ-RDR-06, E1)', async () => {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const title = await importAndRead(page, 'Reader_test.pdf', [['Reader test paper', 'Spectral methods partition graphs.'], ['Second page', 'Eigenvectors of the Laplacian.']]);
  await page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
  const first = page.locator('[data-pdf-page="1"]');
  await expect(first).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  // The canvas holds the drawn page; the text layer has one element per text item, with the map's characters.
  // The canvas finishes after the text layer: wait until it holds dark pixels (the page's text).
  const darkPixels = () => first.evaluate((el) => {
    const c = el.querySelector('canvas')!;
    const px = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    for (let k = 0; k < px.length; k += 4) if (px[k + 3]! > 0 && px[k]! < 128) dark++;
    return dark;
  });
  await expect.poll(darkPixels, { timeout: 15_000 }).toBeGreaterThan(50);
  const drawn = await first.evaluate((el) => {
    const c = el.querySelector('canvas')!;
    const ctx = c.getContext('2d')!;
    const px = ctx.getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    for (let k = 0; k < px.length; k += 4) if (px[k + 3]! > 0 && px[k]! < 128) dark++;
    return { w: c.width, h: c.height, dark, text: el.querySelector('.textLayer')!.textContent };
  });
  expect(drawn.w).toBeGreaterThan(100);
  expect(drawn.dark).toBeGreaterThan(50);
  expect(drawn.text).toContain('Spectral methods partition graphs.');
  await expect(page.locator('[data-pdf-page="2"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });

  // Select "partition graphs" on page 1 and highlight it: the anchor is in page offsets of the text map.
  await first.evaluate((el) => {
    const span = [...el.querySelectorAll('.textLayer span')].find((s) => s.textContent?.includes('partition graphs'))!;
    const node = span.firstChild!;
    const at = node.textContent!.indexOf('partition graphs');
    const r = document.createRange();
    r.setStart(node, at);
    r.setEnd(node, at + 'partition graphs'.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    el.closest('.doc-scroll')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.getByRole('button', { name: /^Highlight as/ }).first().click();
  await expect.poll(async () => (await call<{ annotations: unknown[] }>(page, 'getSnapshot')).annotations.length).toBe(1);
  const a = (await call<{ annotations: { anchor: { pieceId: string; quote: string; start: number; end: number; page: number } }[] }>(page, 'getSnapshot')).annotations[0]!.anchor;
  expect(a).toMatchObject({ pieceId: 'page-1', quote: 'partition graphs', page: 1 });
  const versionId = (await call<{ works: { versions: { version: { id: string } }[] }[] }>(page, 'getSnapshot')).works[0]!.versions[0]!.version.id;
  const map = await call<{ pages: { page: number; text: string }[] }>(page, 'readTextMap', [versionId]);
  expect(map.pages[0]!.text.slice(a.start, a.end)).toBe('partition graphs');
  // The highlight is drawn over the page.
  await expect(first.locator('.pdf-mark.kind-human')).not.toHaveCount(0);

  // The PDF is parsed in a worker of its own, never on the window's thread (review M7-05); leaving the reader ends it.
  expect(page.workers().filter((w) => /pdf\.worker/.test(w.url()))).toHaveLength(1);
  // The worker runs under the application's policy: no code from strings and no WebAssembly (review M7-06).
  const inWorker = await page.workers().find((w) => /pdf\.worker/.test(w.url()))!.evaluate(async () => {
    // Code from a string runs later, outside this evaluation (which the DevTools protocol exempts from the policy).
    const g = self as unknown as { __rbFromString?: number };
    (setTimeout as unknown as (code: string, ms: number) => void)('self.__rbFromString = 1', 0);
    await new Promise((r) => setTimeout(r, 200));
    const fn = g.__rbFromString === 1 ? 'allowed' : 'blocked';
    let wasm = 'allowed';
    try { await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])); } catch { wasm = 'blocked'; }
    return { fn, wasm };
  });
  expect(inWorker).toEqual({ fn: 'blocked', wasm: 'blocked' });
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await expect.poll(() => page.workers().filter((w) => /pdf\.worker/.test(w.url())).length).toBe(0);
  const stats = await app.evaluate(() => (globalThis as unknown as { __rbStats: { blockedRequests: string[] } }).__rbStats);
  expect(stats.blockedRequests).toEqual([]);
  expect(errors).toEqual([]);
});

test('says why a paper cannot be shown while its text is not read', async () => {
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  // A reference without a PDF.
  await call(page, 'planReferences', ['one.bib', new TextEncoder().encode('@article{a, title={Only a reference}, year=2020}')]).then(async (plan) => call(page, 'applyReferences', [(plan as { planId: string }).planId, [], { projectId: null, collectionId: null }]));
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.getByRole('row', { name: /Only a reference/ }).first().dblclick();
  await expect(page.getByRole('alert')).toContainText('This paper has no PDF in your library');
});

/** For every span of a page's text layer, the share of its box over which the canvas has dark (drawn) pixels. */
const coverage = (p: Page, n: number) => p.locator(`[data-pdf-page="${n}"]`).evaluate((el) => {
  const canvas = el.querySelector('canvas')!;
  const cr = canvas.getBoundingClientRect();
  const px = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
  const sx = canvas.width / cr.width;
  const sy = canvas.height / cr.height;
  return [...el.querySelectorAll<HTMLElement>('.textLayer span')].filter((s) => s.textContent!.trim()).map((s) => {
    const r = s.getBoundingClientRect();
    let dark = 0;
    let all = 0;
    for (let y = Math.max(0, Math.floor((r.top - cr.top) * sy)); y < Math.min(canvas.height, (r.bottom - cr.top) * sy); y++) {
      for (let x = Math.max(0, Math.floor((r.left - cr.left) * sx)); x < Math.min(canvas.width, (r.right - cr.left) * sx); x++) {
        const k = (y * canvas.width + x) * 4;
        all++;
        if (px[k + 3]! > 0 && px[k]! < 128) dark++;
      }
    }
    return { text: s.textContent!, share: all ? dark / all : 0 };
  });
});

test('on rotated pages the text layer lies over the drawn words, and a mouse selection highlights the words under it (review M7-01)', async () => {
  const rotations = [0, 90, 180, 270] as const;
  const title = await importAndRead(page, 'rotated.pdf', rotations.map((r) => [`Rotated ${r} degrees alpha bravo`, 'A second line of synthetic text']), [...rotations]);
  await page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
  for (let n = 1; n <= 4; n++) {
    const pg = page.locator(`[data-pdf-page="${n}"]`);
    await pg.scrollIntoViewIfNeeded();
    await expect(pg).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
    await expect.poll(async () => Math.min(...(await coverage(page, n)).map((c) => c.share)), { timeout: 15_000, message: `page ${n} (${rotations[n - 1]}°)` }).toBeGreaterThan(0.03);
  }
  // Drag the mouse along the first line of the page turned by 90°, where its glyphs are drawn (checked above).
  const pg = page.locator('[data-pdf-page="2"]');
  await pg.scrollIntoViewIfNeeded();
  // The turned page is wider than the view: bring the line itself into view.
  await pg.locator('.textLayer span').first().evaluate((s) => s.scrollIntoView({ block: 'center', inline: 'center' }));
  const box = await pg.locator('.textLayer span').first().boundingBox();
  if (!box) throw new Error('no span');
  // Turned by 90°, the line runs from top to bottom.
  expect(box.height).toBeGreaterThan(box.width);
  await page.mouse.move(box.x + box.width / 2, box.y + 1);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 1, { steps: 8 });
  await page.mouse.up();
  await page.getByRole('button', { name: /^Highlight as/ }).first().click();
  await expect.poll(async () => (await call<{ annotations: unknown[] }>(page, 'getSnapshot')).annotations.length).toBe(1);
  const a = (await call<{ annotations: { anchor: { pieceId: string; quote: string } }[] }>(page, 'getSnapshot')).annotations[0]!.anchor;
  expect(a.pieceId).toBe('page-2');
  expect('Rotated 90 degrees alpha bravo').toContain(a.quote);
  expect(a.quote.length).toBeGreaterThan(20);
  // The highlight is drawn over the same glyphs.
  const mark = await pg.locator('.pdf-mark').first().boundingBox();
  expect(mark && mark.height > mark.width && Math.abs(mark.x - box.x) < 6).toBe(true);
});


test('draws a CCITT Group 4 image through the worker’s JavaScript decoder under the worker’s policy (review M8-03)', async () => {
  // A scanned black-and-white page is usually CCITT Group 4. With WebAssembly off (D-53) PDF.js decodes it with the
  // decoder it imports from app://rb/pdfjs/wasm/; a failed import or decoder leaves the image blank, silently.
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
  // A solid square, and a two-tone one (left half dark, right half light) that needs both kinds of run (review M9-09).
  const title = await importAndRead(page, 'scan.pdf', [['A scanned page with a black square.']], undefined, [ccittG4Square(1, [150, 300, 300, 300]), ccittG4Square(1, [150, 40, 200, 200], 64, true)]);
  await page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
  const pg = page.locator('[data-pdf-page="1"]');
  await expect(pg).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  /** Share of dark pixels in a box given in PDF points from the bottom left (the page is 612 by 792). */
  const darkIn = (x: number, y: number, w: number, h: number) => pg.evaluate((el, [bx, by, bw, bh]) => {
    const c = el.querySelector('canvas')!;
    const s = c.width / 612;
    const px = c.getContext('2d')!.getImageData(Math.round(bx! * s), Math.round((792 - by! - bh!) * s), Math.round(bw! * s), Math.round(bh! * s)).data;
    let dark = 0;
    for (let k = 0; k < px.length; k += 4) if (px[k + 3]! > 0 && px[k]! < 100 && px[k + 1]! < 100 && px[k + 2]! < 100) dark++;
    return dark / (px.length / 4);
  }, [x, y, w, h]);
  // Inside the image (a margin of 10 points left out), nearly every pixel is dark; beside it, almost none.
  await expect.poll(() => darkIn(160, 310, 280, 280), { timeout: 15_000 }).toBeGreaterThan(0.95);
  expect(await darkIn(470, 300, 100, 300)).toBeLessThan(0.01);
  // The two-tone image: its left half dark, its right half as light as the page.
  expect(await darkIn(160, 50, 80, 180)).toBeGreaterThan(0.95);
  expect(await darkIn(260, 50, 80, 180)).toBeLessThan(0.01);
  expect(errors.filter((e) => /pdf|image|decod|import/i.test(e))).toEqual([]);
});

test('find moves to matches on pages not yet drawn, and finds a phrase broken across lines (review M7-03)', async () => {
  const pages = Array.from({ length: 14 }, (_, k) =>
    k === 1 ? ['Early page with the rare needle word.'] : k === 11 ? ['Late page: the rare needle word again.', 'A phrase broken across', 'two lines here.'] : [`Filler page ${k + 1}.`]);
  const title = await importAndRead(page, 'long.pdf', pages);
  await page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await expect(page.locator('[data-pdf-page="12"]')).toHaveAttribute('data-state', 'idle');
  // Named with the system's own keys: "(⌘F)" on a Mac (ADR 0056; GitHub's macOS runners, 2026-12-28).
  await page.getByRole('button', { name: keys('Find in paper (Ctrl+F)', process.platform === 'darwin') }).click();
  await page.getByRole('textbox', { name: 'Find in paper' }).fill('needle word');
  await expect(page.getByText('1 of 2', { exact: true })).toBeVisible();
  // Next: the second match is on page 12, which was not drawn; the view goes there and its box is shown.
  await page.getByRole('textbox', { name: 'Find in paper' }).press('Enter');
  await expect(page.getByText('2 of 2', { exact: true })).toBeVisible();
  const box = page.locator('[data-pdf-page="12"] [data-find-index="1"]');
  await expect(box).toBeInViewport({ timeout: 10_000 });
  // Page 1, now far above the view, is released: no canvas pixels and no text layer (review M7-11).
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'idle', { timeout: 10_000 });
  expect(await page.locator('[data-pdf-page="1"]').evaluate((el) => [el.querySelector('canvas')!.width, el.querySelectorAll('.textLayer span').length])).toEqual([0, 0]);
  // A phrase across a line break is found.
  await page.getByRole('textbox', { name: 'Find in paper' }).fill('broken across two lines');
  await expect(page.getByText('1 of 1', { exact: true })).toBeVisible();
  await expect(page.locator('[data-pdf-page="12"] [data-find-index="0"]')).toBeInViewport({ timeout: 10_000 });
});

test('a passage on a PDF page is highlighted from the keyboard alone: the find match or its sentence (B-42, K-60)', async () => {
  const title = await importAndRead(page, 'keys.pdf', [['An opening sentence. The keyboard target sits in this sentence, e.g. here. A closing one.']]);
  await page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await page.keyboard.press('ControlOrMeta+f');
  const findBox = page.getByRole('textbox', { name: 'Find in paper' });
  await expect(findBox).toBeFocused();
  await findBox.fill('keyboard target');
  await expect(page.getByText('1 of 1', { exact: true })).toBeVisible();
  await expect(page.locator('[data-pdf-page="1"] [data-find-index="0"]')).toBeVisible();
  // Ctrl+Shift+Enter selects the sentence; the toolbar takes the focus, and Enter on its first button highlights.
  await findBox.press('ControlOrMeta+Shift+Enter');
  const toolbar = page.getByRole('toolbar', { name: 'Selection actions' });
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole('button').first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(toolbar).toHaveCount(0);
  // The focus is back in the find box, and the highlight is the whole sentence, anchored in the page's text.
  await expect(findBox).toBeFocused();
  type A = { annotations: { anchor: { quote: string; page: number; start: number } }[] };
  await expect.poll(async () => (await call<A>(page, 'getSnapshot')).annotations.map((a) => a.anchor.quote)).toEqual(['The keyboard target sits in this sentence, e.g. here.']);
  await expect(page.locator('[data-pdf-page="1"] .pdf-mark.kind-human')).toHaveCount(1);
  // Ctrl+Enter selects the match alone; Escape ends the selection without a highlight.
  await findBox.press('ControlOrMeta+Enter');
  await expect(toolbar).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toolbar).toHaveCount(0);
  await expect(findBox).toBeFocused();
  expect((await call<A>(page, 'getSnapshot')).annotations).toHaveLength(1);
  // The buttons do the same for a pointer or a switch.
  await page.getByRole('button', { name: 'Select match' }).click();
  await toolbar.getByRole('button').first().press('Enter');
  await expect.poll(async () => (await call<A>(page, 'getSnapshot')).annotations.map((a) => a.anchor.quote).sort()).toEqual(['The keyboard target sits in this sentence, e.g. here.', 'keyboard target'].sort());
  // The anchors' offsets are those of the page's text (review M18-05).
  type V = { works: { versions: { version: { id: string } }[] }[]; annotations: { anchor: { quote: string; page: number; start: number; end: number } }[] };
  const s = await call<V>(page, 'getSnapshot');
  const pageText = (await call<{ pages: { text: string }[] }>(page, 'readTextMap', [s.works[0]!.versions[0]!.version.id])).pages[0]!.text;
  for (const n of s.annotations) expect([n.anchor.page, pageText.slice(n.anchor.start, n.anchor.end)]).toEqual([1, n.anchor.quote]);
  // A new query ends a selection made from the previous one; with no match, Ctrl+Enter says so.
  await findBox.focus();
  await findBox.press('ControlOrMeta+Enter');
  await expect(toolbar).toBeVisible();
  await findBox.fill('closing');
  await expect(toolbar).toHaveCount(0);
  await findBox.fill('nowhere in it');
  await findBox.press('ControlOrMeta+Enter');
  await expect(page.getByRole('status').filter({ hasText: 'No match to select.' })).toBeVisible();
});

test('notes from another version are placed by the text map rule: moved ones drawn as unconfirmed, ambiguous ones listed, and a note’s jump goes where its mark is (reviews M7-04, M8-01)', async () => {
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const v1 = path.join(dataDir, 'paper-v1.pdf');
  const v2 = path.join(dataDir, 'paper-v2.pdf');
  fs.writeFileSync(v1, syntheticPdf([['Opening line of the first version.', 'The moved sentence for the test.', 'A twice phrase appears here once.']]));
  fs.writeFileSync(v2, syntheticPdf([['Different opening of version two.', 'Here a twice phrase, then another twice phrase.'], ['The moved sentence for the test.']]));
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles([v1, v2]);
  await page.getByRole('button', { name: 'Import 2' }).click();
  type S = { works: { work: { id: string; title: string }; versions: { version: { id: string; fileName: string; text?: { state: string } } }[] }[] };
  await expect.poll(async () => (await call<S>(page, 'getSnapshot')).works.every((w) => w.versions[0]?.version.text?.state === 'ready') && (await call<S>(page, 'getSnapshot')).works.length === 2, { timeout: 30_000 }).toBe(true);
  const snap = await call<S>(page, 'getSnapshot');
  const w1 = snap.works.find((w) => w.versions[0]!.version.fileName === 'paper-v1.pdf')!;
  const w2 = snap.works.find((w) => w.versions[0]!.version.fileName === 'paper-v2.pdf')!;
  const vid1 = w1.versions[0]!.version.id;
  const map = await call<{ pages: { text: string }[] }>(page, 'readTextMap', [vid1]);
  const text = map.pages[0]!.text;
  const anchor = (quote: string) => {
    const start = text.indexOf(quote);
    return { versionId: vid1, pieceId: 'page-1', page: 1, start, end: start + quote.length, quote, prefix: text.slice(Math.max(0, start - 32), start), suffix: text.slice(start + quote.length, start + quote.length + 32) };
  };
  for (const quote of ['moved sentence for the test', 'twice phrase']) {
    await call(page, 'addAnnotation', [{ workId: w1.work.id, anchor: anchor(quote), category: 'claim', body: quote, audience: { kind: 'private' } }]);
  }
  // One paper with both files as versions.
  await call(page, 'mergeDuplicates', [w1.work.id, w2.work.id]);
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.getByRole('row', { name: new RegExp(w1.work.title) }).first().dblclick();
  // Whichever version the reader opens first, version 1 and then version 2 are opened explicitly from the Files tab,
  // so the test does not depend on which import is the later (review M8-07).
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await page.getByRole('tab', { name: 'Files' }).click();
  const openOther = async (pages: number) => {
    await page.getByRole('button', { name: 'Open this version' }).first().click();
    await expect(page.locator('[data-pdf-page]')).toHaveCount(pages, { timeout: 20_000 });
  };
  if ((await page.locator('[data-pdf-page]').count()) === 2) await openOther(1);
  await openOther(2);
  const p2 = page.locator('[data-pdf-page="2"]');
  await p2.scrollIntoViewIfNeeded();
  await expect(p2).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  // The moved sentence is drawn on page 2, marked as unconfirmed; the repeated phrase is not drawn anywhere.
  await expect(p2.locator('.pdf-mark.moved')).toHaveCount(1);
  await expect(p2.locator('.pdf-mark.moved')).toHaveAttribute('title', /Found again in this version, not confirmed/);
  await expect(page.locator('[data-pdf-page="1"] .pdf-mark.kind-human')).toHaveCount(0);
  await expect(page.getByText(/could not be placed in this version/)).toContainText('1');

  // The Notes tab says which notes are not where they were made (review M8-01)...
  await page.getByRole('tab', { name: /Notes/ }).click();
  const card = (quote: string) => page.locator('.note-card').filter({ hasText: quote });
  await expect(card('moved sentence').locator('.note-placement')).toHaveText('Found again in this version on page 2, not confirmed.');
  await expect(card('twice phrase').locator('.note-placement')).toHaveText('Not placed: its passage occurs 2 times in this version.');
  // ...and a click on a note goes where its mark is, or nowhere with a reason: never the first occurrence on its old
  // page number.
  const p1 = page.locator('[data-pdf-page="1"]');
  await p1.scrollIntoViewIfNeeded();
  await card('twice phrase').locator('button.quote').click();
  await expect(page.getByRole('status').filter({ hasText: 'occurs 2 times in this version, so it is not placed' })).toBeVisible();
  await page.waitForTimeout(600);
  await expect(page.locator('[data-find-index="-1"]')).toHaveCount(0);
  await card('moved sentence').locator('button.quote').click();
  await expect(page.getByRole('status').filter({ hasText: 'Found again in this version, not confirmed' })).toBeVisible();
  const flashBox = p2.locator('[data-find-index="-1"]');
  await expect(flashBox).toHaveCount(1);
  await expect(flashBox).toBeInViewport();
  await expect(p1.locator('[data-find-index="-1"]')).toHaveCount(0);

  // B-43: the reader confirms the moved note's place from the keyboard, and chooses one of the repeated phrase's two
  // places. Focus stays in the note's card and the card says what happened (review M18-04).
  await card('moved sentence').getByRole('button', { name: 'Confirm the place of “moved sentence for the test”' }).focus();
  await page.keyboard.press('Enter');
  await expect(card('moved sentence').getByRole('status')).toHaveText('Place confirmed on page 2.');
  await expect(card('moved sentence').locator('button.quote')).toBeFocused();
  await expect(card('moved sentence').locator('.note-placement')).toHaveText('Placed where you confirmed it in this version.');
  await expect(p2.locator('.pdf-mark.moved')).toHaveCount(0);
  await expect(p2.locator('.pdf-mark.kind-human')).toHaveCount(1);
  await expect(p2.locator('.pdf-mark.kind-human')).toHaveAttribute('title', /Placed where you confirmed it in this version/);
  await card('twice phrase').getByRole('button', { name: 'Choose the place of “twice phrase”' }).click();
  const places = card('twice phrase').getByRole('list', { name: 'Places of this passage in this version' });
  await expect(places.getByRole('listitem')).toHaveCount(2);
  // Each place's buttons have their own names, though both places are on page 1.
  await expect(places.getByRole('button', { name: 'Show place 1 of 2, page 1' })).toHaveCount(1);
  // Showing a place flashes it without choosing it.
  await places.getByRole('button', { name: 'Show place 1 of 2, page 1' }).click();
  await expect(p1.locator('[data-find-index="-1"]')).toHaveCount(1);
  await expect(card('twice phrase').locator('.note-placement')).toHaveText(/occurs 2 times/);
  await places.getByRole('button', { name: 'Confirm place 2 of 2, page 1' }).click();
  await expect(card('twice phrase').locator('.note-placement')).toHaveText('Placed where you confirmed it in this version.');
  await expect(p1.locator('.pdf-mark.kind-human')).toHaveCount(1);
  await expect(page.getByText(/could not be placed in this version/)).toHaveCount(0);
  // Kept by the core beside the original anchors, which are unchanged; the second place is the one kept.
  type A = { annotations: { body: string; anchor: { versionId: string; quote: string }; confirmedAnchors?: Record<string, { quote: string; start: number }> }[] };
  const vid2 = w2.versions[0]!.version.id;
  const text2 = (await call<{ pages: { text: string }[] }>(page, 'readTextMap', [vid2])).pages[0]!.text;
  const kept = (await call<A>(page, 'getSnapshot')).annotations;
  for (const n of kept) {
    expect(n.anchor.versionId).toBe(vid1);
    expect(Object.keys(n.confirmedAnchors ?? {})).toEqual([vid2]);
  }
  const second = kept.find((n) => n.body === 'twice phrase')!;
  expect(second.confirmedAnchors![vid2]).toMatchObject({ quote: 'twice phrase', start: text2.lastIndexOf('twice phrase') });
  // A wrong choice is undone: the confirmation is withdrawn and the other place chosen (review M18-03).
  await card('twice phrase').getByRole('button', { name: 'Choose another place for “twice phrase”' }).click();
  await expect(card('twice phrase').getByRole('status')).toHaveText('Confirmation withdrawn: choose its place again.');
  // The pressed button went away with the confirmation; focus stays in the card (review M19-13).
  await expect(card('twice phrase').locator('button.quote')).toBeFocused();
  await expect(card('twice phrase').locator('.note-placement')).toHaveText(/occurs 2 times/);
  await card('twice phrase').getByRole('button', { name: 'Choose the place of “twice phrase”' }).click();
  await places.getByRole('button', { name: 'Confirm place 1 of 2, page 1' }).click();
  await expect(card('twice phrase').getByRole('status')).toHaveText('Place confirmed on page 1.');
  await expect.poll(async () => (await call<A>(page, 'getSnapshot')).annotations.find((n) => n.body === 'twice phrase')!.confirmedAnchors?.[vid2]?.start).toBe(text2.indexOf('twice phrase'));
});

/** Share of dark canvas pixels under each human highlight's boxes on page n. */
const markCoverage = (p: Page, n: number) => p.locator(`[data-pdf-page="${n}"]`).evaluate((el) => {
  const canvas = el.querySelector('canvas')!;
  const cr = canvas.getBoundingClientRect();
  const px = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
  const sx = canvas.width / cr.width;
  const sy = canvas.height / cr.height;
  return [...el.querySelectorAll<HTMLElement>('.pdf-mark.kind-human')].map((m) => {
    const r = m.getBoundingClientRect();
    let dark = 0;
    let all = 0;
    for (let y = Math.max(0, Math.floor((r.top - cr.top) * sy)); y < Math.min(canvas.height, (r.bottom - cr.top) * sy); y++) {
      for (let x = Math.max(0, Math.floor((r.left - cr.left) * sx)); x < Math.min(canvas.width, (r.right - cr.left) * sx); x++) {
        const k = (y * canvas.width + x) * 4;
        all++;
        if (px[k + 3]! > 0 && px[k]! < 128) dark++;
      }
    }
    return all ? dark / all : 0;
  });
});

test('a highlight dragged across two lines keeps its text and lies over its glyphs at 80 %, 150 % and 200 % and after a restart (REQ-RDR-06, review M7-11)', async () => {
  const lines = ['Zoom test first line of words', 'and the second line continues'];
  const title = await importAndRead(page, 'zoom.pdf', [lines]);
  const open = async () => {
    await page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
    await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  };
  await open();
  const spans = page.locator('[data-pdf-page="1"] .textLayer span');
  await expect.poll(async () => Math.min(...(await coverage(page, 1)).map((c) => c.share)), { timeout: 15_000 }).toBeGreaterThan(0.03);
  const a = (await spans.nth(0).boundingBox())!;
  const b = (await spans.nth(1).boundingBox())!;
  // From the middle of the first line to the middle of the second, with the mouse.
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.getByRole('button', { name: /^Highlight as/ }).first().click();
  await expect.poll(async () => (await call<{ annotations: unknown[] }>(page, 'getSnapshot')).annotations.length).toBe(1);
  type A = { anchor: { quote: string; start: number; end: number; page: number } };
  const stored = (await call<{ annotations: A[] }>(page, 'getSnapshot')).annotations[0]!.anchor;
  expect(stored.quote).toMatch(/line of words\nand the/);
  const map = await call<{ pages: { text: string }[] }>(page, 'readTextMap', [(await call<{ works: { versions: { version: { id: string } }[] }[] }>(page, 'getSnapshot')).works[0]!.versions[0]!.version.id]);
  expect(map.pages[0]!.text.slice(stored.start, stored.end)).toBe(stored.quote);
  // One box per line, each over drawn glyphs.
  const marks = page.locator('[data-pdf-page="1"] .pdf-mark.kind-human');
  await expect(marks).toHaveCount(2);
  expect(Math.min(...(await markCoverage(page, 1)))).toBeGreaterThan(0.03);
  // Zoom to 80 %, 150 % and 200 % (PDF zoom steps, review M15-02): the same boxes follow the glyphs.
  for (const [button, label] of [['Smaller text', '80%'], ['Larger text', '150%'], ['Larger text', '200%']] as const) {
    while (!(await page.getByText(label, { exact: true }).isVisible())) await page.getByRole('button', { name: button }).click();
    await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
    await expect(marks).toHaveCount(2);
    await expect.poll(async () => Math.min(...(await markCoverage(page, 1))), { timeout: 15_000, message: label }).toBeGreaterThan(0.03);
  }
  // Restart: the stored highlight is drawn again over the same glyphs.
  await app.close();
  ({ app, page } = await launch(dataDir));
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await open();
  await expect(page.locator('[data-pdf-page="1"] .pdf-mark.kind-human')).toHaveCount(2);
  await expect.poll(async () => Math.min(...(await markCoverage(page, 1))), { timeout: 15_000 }).toBeGreaterThan(0.03);
  expect((await call<{ annotations: A[] }>(page, 'getSnapshot')).annotations[0]!.anchor).toEqual(stored);
});

test('fits the pages to the reader’s width, follows the window, and leaves fit width when zoomed (B-46)', async () => {
  const title = await importAndRead(page, 'Fit_test.pdf', [['Fit test paper', 'Pages fill the width.'], ['Second page', 'Still filled.']]);
  await page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
  const first = page.locator('[data-pdf-page="1"]');
  await expect(first).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  const fitButton = page.getByRole('button', { name: 'Fit to width' });
  await expect(fitButton).toHaveAttribute('aria-pressed', 'true');
  /** The page's width and the width available inside the scroll area, in CSS pixels. */
  const widths = () => page.locator('.reader-docs > .doc-scroll').evaluate((el) => {
    const cs = getComputedStyle(el);
    const avail = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const pageEl = el.querySelector('[data-pdf-page="1"]') as HTMLElement;
    return { avail, page: pageEl.getBoundingClientRect().width };
  });
  const near = async () => {
    const w = await widths();
    return w.page <= w.avail + 1 && w.page >= w.avail - 3;
  };
  await expect.poll(near, { timeout: 10_000 }).toBe(true);
  const wide = (await widths()).page;
  // A narrower window: the page follows.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1100, 900));
  await expect.poll(async () => (await widths()).page, { timeout: 10_000 }).toBeLessThan(wide - 100);
  await expect.poll(near, { timeout: 10_000 }).toBe(true);
  // Zooming leaves fit width; the page then keeps its size when the window changes.
  await page.getByRole('button', { name: 'Larger text' }).click();
  await expect(fitButton).toHaveAttribute('aria-pressed', 'false');
  await expect(first).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  const zoomed = (await widths()).page;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1440, 900));
  await page.waitForTimeout(500);
  expect(Math.abs((await widths()).page - zoomed)).toBeLessThan(2);
  // Fit width again; the choice is kept as a setting.
  await fitButton.click();
  await expect.poll(near, { timeout: 10_000 }).toBe(true);
  expect(await page.evaluate(() => localStorage.getItem('researchbase.reader.fit'))).toBe('1');
});

test('in a wide window, zooming from fit width goes the way asked (review M15-02)', async () => {
  const before = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getSize());
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1920, 1080));
  const title = await importAndRead(page, 'Wide_fit.pdf', [['Wide fit paper', 'A wide window.']]);
  await page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
  const first = page.locator('[data-pdf-page="1"]');
  await expect(first).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  const fitButton = page.getByRole('button', { name: 'Fit to width' });
  if ((await fitButton.getAttribute('aria-pressed')) !== 'true') await fitButton.click();
  const pageWidth = () => first.evaluate((el) => el.getBoundingClientRect().width);
  const shown = () => page.getByRole('toolbar', { name: 'Reader tools' }).locator('[aria-live="polite"]').innerText();
  // Fit at this width is well above 150 %, beyond the text sizes.
  await expect.poll(async () => parseInt(await shown(), 10), { timeout: 10_000 }).toBeGreaterThan(150);
  const fitted = await pageWidth();
  // A scrollbar appearing or going does not change the fitted width (no loop of redraws).
  const scroller = page.locator('.reader-docs > .doc-scroll');
  for (const overflowY of ['scroll', 'hidden', '']) {
    await scroller.evaluate((el, v) => { (el as HTMLElement).style.overflowY = v; }, overflowY);
    await page.waitForTimeout(1000);
    expect([overflowY, Math.abs((await pageWidth()) - fitted) < 1]).toEqual([overflowY, true]);
  }
  await page.getByRole('button', { name: 'Larger text' }).click();
  await expect.poll(pageWidth, { timeout: 10_000 }).toBeGreaterThan(fitted + 5);
  await fitButton.click();
  await expect.poll(async () => Math.abs((await pageWidth()) - fitted), { timeout: 10_000 }).toBeLessThan(2);
  await page.getByRole('button', { name: 'Smaller text' }).click();
  await expect.poll(pageWidth, { timeout: 10_000 }).toBeLessThan(fitted - 5);
  const smaller = await pageWidth();
  await page.getByRole('button', { name: 'Smaller text' }).click();
  await expect.poll(pageWidth, { timeout: 10_000 }).toBeLessThan(smaller - 5);
  await fitButton.click();
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setSize(w!, h!), before);
});

test('what was read, in which mode and when is there after a restart, with tabs, panels and the place (REQ-RDR-09, TC-RDR-01)', async () => {
  const pages = Array.from({ length: 6 }, (_, i) => [i ? `${i} Part ${i}` : 'History paper', `Words of page ${i + 1}.`]);
  const title = await importAndRead(page, 'History.pdf', pages);
  await page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await page.getByRole('combobox', { name: 'Reading mode' }).selectOption('pass1');
  await page.getByRole('navigation', { name: 'Paper outline' }).getByRole('button', { name: /Part 4/ }).click();
  await expect(page.locator('[data-pdf-page="5"]')).toBeInViewport();
  type Call = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: { works: { reader: { history?: { did: string }[] } | null }[] } }> } };
  const did = () => page.evaluate(async () => (await (globalThis as unknown as Call).rb.call('getSnapshot', [])).value.works[0]!.reader?.history?.map((e) => e.did));
  await expect.poll(did).toEqual(expect.arrayContaining(['mode', 'status', 'read']));
  const before = await did();
  await app.close();
  ({ app, page } = await launch(dataDir));
  // The tab, the mode and the place are back.
  await page.getByRole('tab', { name: new RegExp(title) }).click();
  await expect(page.getByRole('combobox', { name: 'Reading mode' })).toHaveValue('pass1');
  await expect(page.locator('[data-pdf-page="5"]')).toBeInViewport({ timeout: 20_000 });
  expect(await did()).toEqual(before);
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('row', { name: new RegExp(title) }).first().click();
  await expect(page.getByRole('combobox', { name: 'Reading status' })).toHaveValue('reading');
  await page.getByText('Reading history', { exact: true }).click();
  await expect(page.getByRole('list', { name: 'Reading history' })).toContainText('First pass');
});

test('the interface’s preferences, the reader’s fit and zoom among them, are kept when the application starts again (review M15-06)', async () => {
  // The interface is up: its preferences were put back and later changes are kept.
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => {
    localStorage.setItem('researchbase.reader.fit', '0');
    localStorage.setItem('researchbase.reader.pdfZoom', '125');
  });
  // Quit at once: nothing is waiting to be sent.
  await app.close();
  ({ app, page } = await launch(dataDir));
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => [localStorage.getItem('researchbase.reader.fit'), localStorage.getItem('researchbase.reader.pdfZoom')])).toEqual(['0', '125']);
  // The reader uses them: a PDF opens at 125 %, not fitted.
  const title = await importAndRead(page, 'Kept_zoom.pdf', [['Kept zoom paper', 'Zoom kept across starts.']]);
  await page.getByRole('row', { name: new RegExp(title) }).first().dblclick();
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Fit to width' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('toolbar', { name: 'Reader tools' }).getByText('125%', { exact: true })).toBeVisible();
  // Back to the defaults for any later test.
  await page.evaluate(() => {
    localStorage.setItem('researchbase.reader.fit', '1');
    localStorage.removeItem('researchbase.reader.pdfZoom');
  });
});
