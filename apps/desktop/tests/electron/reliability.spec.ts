/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { e1Corpus } from '../../../../packages/core/src/fixtures/pdf';
import { syntheticPdf } from '../../../../packages/core/src/testing';

// Reliable selection (REQ-RDR-14, ADR 0060, acceptance C): the synthetic corpus in the real application. Each fixture
// shows one way a PDF's text is hard to select: ligatures, a font without Unicode mapping, another encoding, two
// columns, a turned page, repeated cells, a page with only a picture, and two pages for a selection across them.
let dataDir: string;
let app: ElectronApplication;
let page: Page;
const NAMES = ['ligatures', 'type3-no-unicode', 'mac-roman', 'two-column', 'rotation-crop', 'repeated-cells', 'image-only', 'two-pages'];
interface Mark { id: string; workId: string; anchor: { quote?: string; page: number; area?: true; rects?: unknown[] } }
interface Snap { works: { work: { id: string; title: string }; versions: { version: { id: string; text?: { state: string } } }[]; reader?: { lastPiece?: string | null } }[] }
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([method, args]) => (await (globalThis as unknown as Rb).rb.call(method as string, args as unknown[])).value, [m, a] as const) as Promise<T>;
const ids: Record<string, string> = {};
const marksOf = async (name: string) => (await call<Mark[]>('ownAnnotations', [[ids[name]]])).filter((m) => m.workId === ids[name]);
const comparable = (s: string) => s.normalize('NFKC').replace(/[\u00AD\s]/g, '');
const pageEl = (n: number) => page.locator(`[data-pdf-page="${n}"]`).filter({ visible: true }).first();

async function open(name: string) {
  // A paper opened again goes to its saved place once its PDF is open: a smooth scroll that starts some time after the
  // reader appears. So when the place is past page 1 (a test before scrolled to the end), wait until the reader has
  // gone there and stopped, then back to the top, and only then wait for page 1 (release runs 52290800967 and
  // 52303950286; review R5-7a-e-01, which found that a scroll to the top at once came before the reader's own).
  const saved = (await call<Snap>('getSnapshot')).works.find((w) => w.work.id === ids[name])?.reader?.lastPiece;
  await page.keyboard.press('Escape');
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.locator(`tr[data-id="${ids[name]}"]`).dblclick();
  const scroller = page.locator('.doc-scroll').filter({ visible: true }).first();
  if (saved && saved !== 'page-1') {
    await expect.poll(() => scroller.evaluate((e) => e.scrollTop), { timeout: 20_000 }).toBeGreaterThan(0);
    let last = -1;
    await expect.poll(async () => { const now = await scroller.evaluate((e) => e.scrollTop); const still = now === last; last = now; return still; }, { timeout: 20_000, intervals: [250] }).toBe(true);
    await scroller.evaluate((e) => { e.scrollTop = 0; });
  }
  await expect(pageEl(1)).toHaveAttribute('data-state', /drawn|mismatch/, { timeout: 20_000 });
}

/**
 * Selects, as the mouse would, from a character of one piece of text to a character of another (pages counted from 1,
 * pieces by their text), and lets the button go on the paper, which is when the reader reads a selection.
 */
async function select(from: { page: number; text: string; at?: number }, to: { page: number; text: string; at?: number }) {
  await page.evaluate(([a, b]) => {
    const span = (p: { page: number; text: string }) => [...document.querySelectorAll(`[data-pdf-page="${p.page}"] .textLayer span`)].find((s) => s.checkVisibility() && s.textContent?.includes(p.text))!.firstChild!;
    const [na, nb] = [span(a), span(b)];
    const r = document.createRange();
    r.setStart(na, a.at ?? 0);
    r.setEnd(nb, b.at ?? nb.textContent!.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
    const where = na.parentElement!;
    where.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    where.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, detail: 1 }));
  }, [from, to] as const);
}
const toolbar = () => page.getByRole('toolbar', { name: 'Selection actions' });
/**
 * The menu of the selection, opened as the menu key opens it (a click of the right button would move the selection):
 * it offers marks and nothing that needs the selection's words (review R5-2-03). The mark is then made from it.
 */
async function markFromMenu(n: number) {
  await pageEl(n).evaluate((el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
  const menu = page.getByRole('menu', { name: 'On the selection' });
  await expect(menu.getByRole('menuitem', { name: 'Claim' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /Keep as a nugget|Copy with citation/ })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'Claim' }).click();
}
const highlightIt = () => toolbar().getByRole('button', { name: /^Highlight as/ }).first().click();

test.beforeAll(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const files = e1Corpus().filter((f) => NAMES.includes(f.name)).map((f) => { const p = path.join(dataDir, `${f.name}.pdf`); fs.writeFileSync(p, f.bytes); return p; });
  // Six pages, for a selection over pages that are not drawn (review R5-2-02).
  files.push(path.join(dataDir, 'six-pages.pdf'));
  fs.writeFileSync(files.at(-1)!, syntheticPdf(Array.from({ length: 6 }, (_, i) => [`Page ${i + 1} opening line`, `Page ${i + 1} closing line`]), { title: 'Six pages' }));
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles(files);
  await page.getByRole('button', { name: `Import ${files.length}` }).click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works.filter((w) => w.versions[0]?.version.text?.state === 'ready').length, { timeout: 60_000 }).toBe(files.length);
  const works = (await call<Snap>('getSnapshot')).works;
  ids['six-pages'] = works.find((w) => /six|page 1 opening/i.test(w.work.title))!.work.id;
  for (const n of NAMES) ids[n] = works.find((w) => w.work.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').includes(n === 'two-column' ? 'two-column' : n))!.work.id;
});
test.afterAll(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterAll] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

test('on each fixture a selected line becomes a text mark of exactly that line (C-2, C-3)', async () => {
  const lines: [string, string][] = [
    ['ligatures', 'Reflections on'],
    ['type3-no-unicode', 'ABBA'],
    ['mac-roman', 'Caf'],
    ['two-column', ''],
    ['rotation-crop', ''],
    ['repeated-cells', '0.5'],
  ];
  for (const [name, text] of lines) {
    await open(name);
    const before = (await marksOf(name)).length;
    const shown = await page.evaluate((t) => [...document.querySelectorAll('[data-pdf-page="1"] .textLayer span')].find((s) => s.checkVisibility() && (s.textContent ?? '').trim().length > 2 && s.textContent!.includes(t))!.textContent!, text);
    await select({ page: 1, text: shown }, { page: 1, text: shown });
    await highlightIt();
    await expect.poll(async () => (await marksOf(name)).length, { message: name }).toBe(before + 1);
    const made = (await marksOf(name)).at(-1)!;
    expect(comparable(made.anchor.quote ?? ''), name).toBe(comparable(shown));
    expect(made.anchor.area, name).toBeUndefined();
  }
});

test('a page with only a picture says what to do; a selection across two pages is one mark on each, undone at once (C-4, C-5)', async () => {
  await open('image-only');
  await expect(pageEl(1).getByRole('note')).toContainText('No text on this page: it may be a scanned picture. Mark a part of it with Region (R).');
  await open('two-pages');
  await pageEl(2).scrollIntoViewIfNeeded();
  await expect(pageEl(2)).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await select({ page: 1, text: 'First page', at: 6 }, { page: 2, text: 'Second page', at: 11 });
  await expect(toolbar().getByRole('note')).toHaveText('One mark on each of 2 pages.');
  await markFromMenu(1);
  await expect.poll(async () => (await marksOf('two-pages')).map((m) => [m.anchor.page, m.anchor.quote]).sort()).toEqual([[1, 'page, its last line.'], [2, 'Second page']]);
  await page.locator('.doc-scroll').filter({ visible: true }).first().click({ position: { x: 4, y: 4 } });
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await marksOf('two-pages')).length).toBe(0);
});

test('a selection that runs over pages not drawn at the moment marks nothing and names them (review R5-2-02)', async () => {
  await open('six-pages');
  const id = ids['six-pages']!;
  await expect(pageEl(1)).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  const before = (await call<Mark[]>('ownAnnotations', [[id]])).length;
  // Scrolled to the end, the first pages are emptied: their text is no longer in the window.
  await pageEl(6).scrollIntoViewIfNeeded();
  await expect(pageEl(6)).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await expect(pageEl(1)).toHaveAttribute('data-state', 'idle', { timeout: 20_000 });
  // Chromium moves a selection's end off text that is taken away, so a drag cannot keep page 1; a selection from page 1's
  // emptied layer to page 6 is set as it would be left, and the button let go on page 6.
  await page.evaluate(() => {
    const visible = (n: number) => [...document.querySelectorAll<HTMLElement>(`[data-pdf-page="${n}"]`)].find((p) => p.checkVisibility())!;
    const last = [...visible(6).querySelectorAll('.textLayer span')].find((s) => s.textContent?.includes('Page 6 closing'))!;
    const r = document.createRange();
    r.setStart(visible(1).querySelector('.textLayer')!, 0);
    r.setEnd(last.firstChild!, last.textContent!.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
    last.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    last.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, detail: 1 }));
  });
  await expect(page.locator('.reader-status')).toContainText(/Nothing was marked: pages 1( to \d|, \d| and \d)+ are not shown at the moment, so that part of the selection cannot be read\./);
  await expect(toolbar()).toHaveCount(0);
  expect((await call<Mark[]>('ownAnnotations', [[id]])).length).toBe(before);
});

test('a selection made by a drag on page 1, then Shift and a click on page 6 after scrolling, marks nothing that was not selected (review R5-2-02)', async () => {
  await open('six-pages');
  const id = ids['six-pages']!;
  const scroller = page.locator('.doc-scroll').filter({ visible: true }).first();
  await scroller.evaluate((e) => { e.scrollTop = 0; });
  await expect(pageEl(1)).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  const before = (await call<Mark[]>('ownAnnotations', [[id]])).length;
  const first = (await pageEl(1).locator('.textLayer span', { hasText: 'Page 1 opening' }).boundingBox())!;
  await page.mouse.move(first.x + 2, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(first.x + first.width - 2, first.y + first.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(toolbar()).toBeVisible();
  // Scrolled to the end: page 1 is emptied of its drawn text.
  await pageEl(6).scrollIntoViewIfNeeded();
  await expect(pageEl(6)).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await expect(pageEl(1)).toHaveAttribute('data-state', 'idle', { timeout: 20_000 });
  const closing = pageEl(6).locator('.textLayer span', { hasText: 'Page 6 closing' });
  await closing.scrollIntoViewIfNeeded();
  const last = (await closing.boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.click(last.x + last.width - 2, last.y + last.height / 2);
  await page.keyboard.up('Shift');
  // Chromium moved the selection's start off page 1 when its text was taken away; whatever it now holds, the pages it
  // runs over that are not drawn are named, and nothing is marked, neither the old selection nor a part of the new one.
  await expect(page.locator('.reader-status')).toContainText(/^Nothing was marked: pages 1( to \d|, \d| and \d)+ are not shown at the moment/);
  await expect(toolbar()).toHaveCount(0);
  expect((await call<Mark[]>('ownAnnotations', [[id]])).length).toBe(before);
});

test('with the eraser on, the scroll bar is still dragged (review R5-2-09)', async () => {
  await open('six-pages');
  const scroller = page.locator('.doc-scroll').filter({ visible: true }).first();
  const bar = await scroller.evaluate((e) => (e as HTMLElement).offsetWidth - e.clientWidth);
  expect(bar).toBeGreaterThan(0);
  // What the page saw of a drag, printed on every run: the Apple-silicon Mac fails this at times and no Mac is at hand
  // (release runs 53018270651 and 53024661510, D-219, review R6-7h). The listeners only watch.
  const watch = () => scroller.evaluate((e) => {
    const w = window as unknown as { rbDrag?: { log: unknown[]; stop: () => void } };
    const log: unknown[] = [];
    const t0 = performance.now();
    const at = () => Math.round(performance.now() - t0);
    const name = (x: EventTarget | null) => (x instanceof Element ? `${x.tagName.toLowerCase()}.${String(x.className).split(' ')[0]}` : String(x));
    const types = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'gotpointercapture', 'lostpointercapture', 'dragstart', 'selectstart'];
    let moves = 0;
    // In the capture phase, before any handler: received at all. In the bubbling phase, after every handler: cancelled or not.
    const caught = (ev: Event) => { log.push([`in:${ev.type}`, at()]); };
    const seen = (ev: Event) => {
      const m = ev as PointerEvent;
      log.push([ev.type, at(), Math.round(m.clientX), Math.round(m.clientY), m.buttons, ev.defaultPrevented, name(ev.target)]);
    };
    const moved = () => { moves += 1; };
    const scrolled = () => { log.push(['scroll', at(), e.scrollTop]); };
    for (const k of types) { window.addEventListener(k, caught, true); window.addEventListener(k, seen); }
    window.addEventListener('pointermove', moved);
    e.addEventListener('scroll', scrolled);
    w.rbDrag = { log, stop: () => { for (const k of types) { window.removeEventListener(k, caught, true); window.removeEventListener(k, seen); } window.removeEventListener('pointermove', moved); e.removeEventListener('scroll', scrolled); log.push(['moves', moves]); } };
  });
  const settle = async () => {
    await scroller.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))));
    await page.waitForTimeout(300);
  };
  /** Puts the reader at `top` and lets it be drawn there, so that a try does not depend on the one before. */
  const from = async (top: number) => { await scroller.evaluate((e, y) => { e.scrollTop = y; }, top); await settle(); };
  const dragBar = async (opts: { hold?: number; settled?: boolean } = {}) => {
    // Measured each time: the eraser's banner above the paper moves it down. All of it before the reader is put at the
    // top, so that the press follows that as closely as it did in release run 3.
    const start = await scroller.evaluate((e) => e.scrollTop);
    const box = (await scroller.boundingBox())!;
    const x = box.x + box.width - bar / 2;
    const y = box.y + bar + 20;
    const before = await scroller.evaluate((e, [px, py]) => {
      const cs = getComputedStyle(e);
      const hit = document.elementFromPoint(px!, py!);
      return { ch: e.clientHeight, sh: e.scrollHeight, cw: e.clientWidth, ow: (e as HTMLElement).offsetWidth, hit: hit ? `${hit.tagName.toLowerCase()}.${String(hit.className).split(' ')[0]}` : null, cursor: cs.cursor.slice(0, 12), select: cs.userSelect, shadow: cs.boxShadow, active: String(document.activeElement?.className ?? '').split(' ')[0], shown: document.visibilityState, focus: document.hasFocus(), win: [innerWidth, innerHeight, outerWidth, outerHeight, devicePixelRatio] };
    }, [x, y]);
    await watch();
    await scroller.evaluate((e) => { e.scrollTop = 0; });
    if (opts.settled) await settle();
    // On the thumb, below the arrow at the top of the bar.
    await page.mouse.move(x, y);
    await page.mouse.down();
    if (opts.hold) await page.waitForTimeout(opts.hold);
    await page.mouse.move(x, box.y + bar + 220, { steps: 10 });
    const held = await scroller.evaluate((e) => e.scrollTop);
    await page.mouse.up();
    const top = await scroller.evaluate((e) => e.scrollTop);
    const seen = await page.evaluate(() => { const w = window as unknown as { rbDrag: { log: unknown[]; stop: () => void } }; w.rbDrag.stop(); return w.rbDrag.log; });
    return { start, top, held, at: [Math.round(x), Math.round(y)], box: [Math.round(box.y), Math.round(box.height)], ...before, seen };
  };
  // As a control, the same drag without the eraser.
  const without = await dragBar();
  await scroller.click({ position: { x: 4, y: 4 } });
  await page.keyboard.press('x');
  const eraser = page.getByRole('toolbar', { name: 'Marking tools' }).filter({ visible: true }).getByRole('button', { name: 'Eraser', exact: true });
  await expect(eraser).toHaveAttribute('aria-pressed', 'true');
  const withEraser = await dragBar();
  // Only where the drag with the eraser failed. Each try begins from a position set and drawn first (review R6-7h-01):
  // from the top, so the reset moves nothing; from where the control left the reader, as the failed drag did, pressed
  // at once or after the reset is drawn; from the top without the inset shadow, or without the eraser's cursor and
  // user-select; and without the eraser at all, from where the control left the reader.
  const tries: Record<string, unknown> = {};
  if (withEraser.top <= 200) {
    await page.waitForTimeout(300);
    tries.late = await scroller.evaluate((e) => e.scrollTop);
    const down = Math.max(without.top, 1000);
    await from(0); tries.fromTop = await dragBar();
    await from(down); tries.fromDown = await dragBar();
    await from(down); tries.fromDownSettled = await dragBar({ settled: true });
    await from(down); tries.fromDownHeld = await dragBar({ hold: 250 });
    const style = await page.addStyleTag({ content: '.doc-scroll.is-marking { box-shadow: none !important; }' });
    await from(0); tries.noShadow = await dragBar();
    await style.evaluate((s) => (s as Element).remove());
    const cursor = await page.addStyleTag({ content: '.doc-scroll.is-marking.with-erase, .doc-scroll.is-marking.with-erase * { cursor: auto !important; user-select: auto !important; }' });
    await from(0); tries.noCursor = await dragBar();
    await cursor.evaluate((s) => (s as Element).remove());
    await page.keyboard.press('Escape');
    await expect(eraser).toHaveAttribute('aria-pressed', 'false');
    await from(down); tries.noEraserFromDown = await dragBar();
    await scroller.click({ position: { x: 4, y: 4 } });
    await page.keyboard.press('x');
    await expect(eraser).toHaveAttribute('aria-pressed', 'true');
  }
  // Whatever the system's order of handling: a press on the bar is left to the bar, a press on the page is the eraser's.
  const cancelled = await scroller.evaluate((e, width) => {
    const r = e.getBoundingClientRect();
    const press = (x: number, y: number) => {
      const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: x, clientY: y, pointerId: 7 });
      e.dispatchEvent(down);
      e.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, pointerId: 7 }));
      return down.defaultPrevented;
    };
    return { bar: press(r.right - width / 2, r.top + 60), page: press(r.left + r.width / 2, r.top + 60) };
  }, bar);
  const story = JSON.stringify({ platform: `${process.platform}-${process.arch}`, without, withEraser, cancelled, tries });
  console.log(`R5-2-09 drag report: ${story}`);
  expect(without.top, story).toBeGreaterThan(200);
  expect(withEraser.top, story).toBeGreaterThan(200);
  expect(cancelled).toEqual({ bar: false, page: true });
  await expect(eraser).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
});

test('where the drawn text differs from the paper’s text, that line is marked by area and the rest of the page by text; the area mark stays at another zoom and after a restart (C-3, C-6)', async () => {
  // PDF.js draws one line otherwise than the stored text holds: the case the page-wide check refused before.
  await page.evaluate(() => {
    const d = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')!;
    Object.defineProperty(HTMLSpanElement.prototype, 'textContent', { configurable: true, get() { return d.get!.call(this); }, set(v: string) { d.set!.call(this, v === 'No ligature in this line at all.' ? 'No ligature in this lime at all.' : v); } });
  });
  // A text mark on that line, made before: its words cannot be found in what is drawn, so the page says it is not drawn.
  const vid = (await call<Snap>('getSnapshot')).works.find((w) => w.work.id === ids.ligatures)!.versions[0]!.version.id;
  const text = (await call<{ pages: { text: string }[] }>('readTextMap', [vid])).pages[0]!.text;
  const quote = 'No ligature in this line at all.';
  const start = text.indexOf(quote);
  expect(start).toBeGreaterThanOrEqual(0);
  const hidden = await call<string>('addAnnotation', [{ workId: ids.ligatures, anchor: { versionId: vid, pieceId: 'page-1', page: 1, start, end: start + quote.length, quote, prefix: text.slice(Math.max(0, start - 32), start), suffix: text.slice(start + quote.length, start + quote.length + 32) }, category: 'claim', body: '', audience: { kind: 'private' } }]);
  try {
    await open('ligatures');
    await expect(pageEl(1)).toHaveAttribute('data-state', 'drawn');
    await expect(pageEl(1).getByRole('note')).toHaveText('Some text on this page could not be matched with the paper’s text: a selection there is marked by area; one mark of its text lies there, not drawn, and listed in the Notes tab.');
    await expect(page.locator(`.pdf-mark[data-mark-id="${hidden}"]`)).toHaveCount(0);
    await call('deleteAnnotation', [hidden, { takenBack: true }]);
    await expect(pageEl(1).getByRole('note')).toHaveText('Some text on this page could not be matched with the paper’s text: a selection there is marked by area.');
    const before = (await marksOf('ligatures')).length;
    await select({ page: 1, text: 'lime' }, { page: 1, text: 'lime' });
    await expect(toolbar().getByRole('note')).toHaveText('The text here could not be matched: it is marked by area.');
    // Nothing that needs its words: no nugget, no copy with citation, no AI.
    await expect(toolbar().getByRole('button', { name: /nugget|Copy with citation/i })).toHaveCount(0);
    await expect(toolbar().getByRole('button', { name: /^AI unavailable: AI reads words/ })).toBeDisabled();
    await markFromMenu(1);
    await expect.poll(async () => (await marksOf('ligatures')).length).toBe(before + 1);
    const area = (await marksOf('ligatures')).at(-1)!;
    expect(area.anchor).toMatchObject({ area: true, page: 1 });
    expect(area.anchor.quote).toBeUndefined();
    expect(area.anchor.rects!.length).toBeGreaterThan(0);
    await expect(page.locator(`.region-anno.area[data-region-id="${area.id}"][role="img"]`)).toHaveAttribute('aria-label', /Marked by area: the text here could not be matched/);
    // The other lines of the page are still marked by their text.
    await select({ page: 1, text: 'The first' }, { page: 1, text: 'The first' });
    await highlightIt();
    await expect.poll(async () => (await marksOf('ligatures')).length).toBe(before + 2);
    expect(comparable((await marksOf('ligatures')).at(-1)!.anchor.quote ?? '')).toBe(comparable('The first fine flow of efficient filters.'));
    // At another zoom.
    await page.locator('.doc-scroll').filter({ visible: true }).first().click({ position: { x: 4, y: 4 } });
    await page.keyboard.press('ControlOrMeta+=');
    await expect(page.locator(`.region-anno.area[data-region-id="${area.id}"]`).first()).toBeVisible();
  } finally {
    await page.evaluate(() => { delete (HTMLSpanElement.prototype as { textContent?: unknown }).textContent; });
  }
  // After a restart, with the page drawn as its text holds: the area mark is still a mark by area, where it was.
  const area = (await marksOf('ligatures')).find((m) => m.anchor.area)!;
  await app.close();
  ({ app, page } = await launch(dataDir));
  await page.setViewportSize({ width: 1440, height: 900 });
  await open('ligatures');
  await expect(page.locator(`.region-anno.area[data-region-id="${area.id}"][role="img"]`)).toHaveAttribute('aria-label', /Marked by area/);

  // After a new version of the paper an area mark has no words to be found again by: it is listed, and says so (C-6).
  const revised = path.join(dataDir, 'ligatures-revised.pdf');
  fs.writeFileSync(revised, syntheticPdf([['First page of the revised version'], ['Second page']], { title: 'Ligatures revised' }));
  await page.getByRole('tab', { name: 'Files' }).click();
  await page.getByTestId('version-input').setInputFiles(revised);
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works.find((w) => w.work.id === ids.ligatures)!.versions.filter((v) => v.version.text?.state === 'ready').length, { timeout: 30_000 }).toBe(2);
  await expect(pageEl(1).getByText('First page')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(`[data-region-id="${area.id}"]`)).toHaveCount(0);
  await page.getByRole('tab', { name: /^Notes/ }).click();
  await expect(page.getByText('Not shown here: a mark by area has no words to be found again by in this version. Mark the place again here if you need it.')).toHaveCount(1);
});
