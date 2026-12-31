/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, removeDir, tempData } from './launch';

// A measurement, not a test of the suite (Run 6 M6, REQ-RDR-14): opens one PDF named by RB_PROBE_PDF in the real reader
// and selects pieces of text with the mouse, as a person drags, page by page. It writes what each drag selected and
// whether the reader offered to mark it to RB_PROBE_OUT. Skipped unless both are set, so it never runs on a file that is
// not given to it, and it keeps nothing of the file in the repository.
const PDF = process.env.RB_PROBE_PDF;
const OUT = process.env.RB_PROBE_OUT;
test.skip(!PDF || !OUT, 'a measurement: set RB_PROBE_PDF and RB_PROBE_OUT');
// The paper and the report hold its text: both must lie outside the repository, or the probe refuses to run
// (R6-5-07).
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const outside = (p: string) => { const r = path.relative(REPO, path.resolve(p)); return r.startsWith('..') || path.isAbsolute(r); };
if (PDF && OUT && (!outside(PDF) || !outside(OUT))) throw new Error('RB_PROBE_PDF and RB_PROBE_OUT must lie outside the repository');

let dataDir: string;
let app: ElectronApplication;
let page: Page;
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([method, args]) => (await (globalThis as unknown as Rb).rb.call(method as string, args as unknown[])).value, [m, a] as const) as Promise<T>;
interface Snap { works: { work: { id: string }; versions: { version: { text?: { state: string } } }[] }[] }
const norm = (s: string) => s.normalize('NFKC').replace(/[\u00AD\s]/g, '');

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  if (dataDir) removeDir(dataDir);
});

test('drag-select pieces of text on every page of one PDF', async () => {
  test.setTimeout(900_000);
  dataDir = tempData();
  // RB_PROBE_SCALE: a display scale such as 1.25, as Windows sets it; a viewport set by Playwright would reset it.
  const scale = process.env.RB_PROBE_SCALE;
  ({ app, page } = await launch(dataDir, {}, undefined, scale ? [`--force-device-scale-factor=${scale}`] : []));
  if (scale) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 760));
  else await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const file = path.join(dataDir, 'probe.pdf');
  fs.copyFileSync(PDF!, file);
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles([file]);
  await page.getByRole('button', { name: 'Import 1' }).click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works.filter((w) => w.versions[0]?.version.text?.state === 'ready').length, { timeout: 120_000 }).toBe(1);
  const id = (await call<Snap>('getSnapshot')).works[0]!.work.id;
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.locator(`tr[data-id="${id}"]`).dblclick();
  await expect(page.locator('[data-pdf-page="1"]').filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
  // RB_PROBE_ZOOM: presses of zoom in (positive) or out (negative) before measuring.
  const zoom = Number(process.env.RB_PROBE_ZOOM ?? 0);
  if (zoom) {
    await page.locator('.doc-scroll').filter({ visible: true }).first().click({ position: { x: 4, y: 4 } });
    for (let z = 0; z < Math.abs(zoom); z++) { await page.keyboard.press(zoom > 0 ? 'ControlOrMeta+=' : 'ControlOrMeta+-'); await page.waitForTimeout(400); }
    await page.waitForTimeout(1500);
  }
  // RB_PROBE_EVENTS: every pointer and mouse event at the window, and the selection after each, for the drags.
  if (process.env.RB_PROBE_EVENTS) await page.evaluate(() => {
    const log: unknown[] = ((globalThis as unknown as { __ev: unknown[] }).__ev = []);
    new MutationObserver((ms) => { for (const m of ms) { const t = m.target as Element; const pg = t.closest?.('[data-pdf-page]')?.getAttribute('data-pdf-page'); if (t.closest?.('.textLayer') || (m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].some((n) => (n as Element).classList?.contains('textLayer')))) log.push(['mutation', m.type, pg, String(t.className).slice(0, 20), m.addedNodes.length, m.removedNodes.length, m.attributeName]); } }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] });
    for (const t of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'dragstart', 'dragend', 'lostpointercapture', 'gotpointercapture', 'selectstart']) {
      window.addEventListener(t, (e) => { const el = e.target as Element; { const g = getSelection(); log.push([t, el?.tagName, String(el?.className ?? '').slice(0, 30), (e as MouseEvent).clientX | 0, (e as MouseEvent).clientY | 0, g?.toString().length, (e as MouseEvent).buttons, document.documentElement.className, g?.anchorNode?.textContent?.slice(0, 12), g?.anchorOffset]); } }, true);
    }
  });
  const pages = await page.locator('[data-pdf-page]').filter({ visible: true }).count();
  fs.mkdirSync(OUT!, { recursive: true });
  const report: unknown[] = [];
  for (let n = 1; n <= pages; n++) {
    const el = page.locator(`[data-pdf-page="${n}"]`).filter({ visible: true }).first();
    await el.scrollIntoViewIfNeeded();
    await expect(el).toHaveAttribute('data-state', /drawn|mismatch|picture|area/, { timeout: 30_000 }).catch(() => undefined);
    const state = await el.getAttribute('data-state');
    const note = await el.locator('.page-note, [role="note"]').allTextContents().catch(() => []);
    await page.screenshot({ path: path.join(OUT!, `page-${n}.png`), timeout: 5_000 }).catch(() => undefined);
    // Pieces of at least eight characters, spread over the page.
    const spans = await el.evaluate((root) => [...root.querySelectorAll('.textLayer span')].map((s, i) => {
      const r = s.getBoundingClientRect();
      const st = getComputedStyle(s);
      return { i, text: s.textContent ?? '', x: r.x, y: r.y, w: r.width, h: r.height, font: st.fontFamily, transform: st.transform, visible: (s as HTMLElement).checkVisibility() };
    }));
    const layer = await el.evaluate((root) => { const l = root.querySelector('.textLayer') as HTMLElement | null; if (!l) return null; const st = getComputedStyle(l); return { pointer: st.pointerEvents, select: st.userSelect, z: st.zIndex, opacity: st.opacity, w: l.getBoundingClientRect().width, h: l.getBoundingClientRect().height }; });
    const candidates = spans.filter((s) => s.visible && s.text.trim().length >= 8 && s.w > 4 && s.h > 2);
    const step = Math.max(1, Math.floor(candidates.length / 12));
    const drags: unknown[] = [];
    // RB_PROBE_NOSINGLE: skip the drags within one line, so that nothing is highlighted before the drags over lines.
    for (let k = 0; !process.env.RB_PROBE_NOSINGLE && k < candidates.length; k += step) {
      const s = candidates[k]!;
      await page.evaluate(() => getSelection()?.removeAllRanges());
      await page.keyboard.press('Escape');
      // Measured again just before the drag, with the piece in the middle of the window.
      const r = await el.evaluate((root, i) => { const sp = root.querySelectorAll('.textLayer span')[i] as HTMLElement; sp.scrollIntoView({ block: 'center' }); const b = sp.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; }, s.i);
      await page.evaluate(() => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))));
      const y = r.y + r.h / 2;
      Object.assign(s, r);
      await page.mouse.move(s.x + 1, y);
      await page.mouse.down();
      await page.mouse.move(s.x + s.w / 2, y, { steps: 4 });
      await page.mouse.move(s.x + s.w - 1, y, { steps: 4 });
      await page.mouse.up();
      const selected = await page.evaluate(() => getSelection()?.toString() ?? '');
      const offered = await page.getByRole('toolbar', { name: 'Selection actions' }).waitFor({ state: 'visible', timeout: 2_000 }).then(() => true, () => false);
      const words = offered ? await page.getByRole('toolbar', { name: 'Selection actions' }).innerText().catch(() => '') : '';
      // Every third piece is highlighted, and the mark made is read back.
      let mark: { quote?: string; area?: unknown; page?: number } | null = null;
      if (offered && drags.length % 3 === 0) {
        type M = { workId: string; anchor: { quote?: string; area?: unknown; page?: number } };
        const before = (await call<M[]>('ownAnnotations', [[id]])).length;
        await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /^Highlight as/ }).first().click();
        await expect.poll(async () => (await call<M[]>('ownAnnotations', [[id]])).length, { timeout: 5_000 }).toBe(before + 1).catch(() => undefined);
        const all = await call<M[]>('ownAnnotations', [[id]]);
        mark = all.length > before ? all.at(-1)!.anchor : null;
      }
      drags.push({ mark: mark ? { text: !mark.area, sameQuote: norm(mark.quote ?? '') === norm(selected), page: mark.page } : offered && drags.length % 3 === 0 ? 'none made' : undefined, span: s.i, text: s.text, selected, same: norm(selected) === norm(s.text), inside: norm(s.text).includes(norm(selected)) && selected.length > 0, offered, area: /marked by area|could not be matched/i.test(words) });
    }
    // Drags over several lines, from the middle of one line to the middle of one three lines further down in the same
    // column, and from the middle of a line out into the margin beside a later line: the ways a person selects a sentence.
    const lines = await el.evaluate((root) => {
      const page = root.getBoundingClientRect();
      const out: { i: number; x: number; y: number; w: number; h: number; col: number }[] = [];
      root.querySelectorAll('.textLayer span').forEach((sp, i) => { const b = sp.getBoundingClientRect(); if ((sp.textContent ?? '').trim().length >= 20 && b.width > 80) out.push({ i, x: b.x, y: b.y - page.y, w: b.width, h: b.height, col: b.x - page.x < page.width / 2 ? 0 : 1 }); });
      return out;
    });
    const multi: unknown[] = [];
    for (let k = 0; k + 3 < lines.length && multi.length < 6; k += Math.max(4, Math.floor(lines.length / 6))) {
      const a = lines[k]!; const b = lines.slice(k + 1).find((l) => l.col === a.col && l.y > a.y + 2.5 * a.h);
      if (!b) continue;
      for (const into of ['text', 'margin'] as const) {
        await page.evaluate(() => getSelection()?.removeAllRanges());
        await page.keyboard.press('Escape');
        const ra = await el.evaluate((root, i) => { const sp = root.querySelectorAll('.textLayer span')[i] as HTMLElement; sp.scrollIntoView({ block: 'center' }); const r = sp.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, a.i);
        const rb = await el.evaluate((root, i) => { const r = (root.querySelectorAll('.textLayer span')[i] as HTMLElement).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, b.i);
        const pg = (await el.boundingBox())!;
        if (rb.y + rb.h > (await page.evaluate(() => innerHeight)) - 10) continue;
        const endX = into === 'text' ? rb.x + rb.w / 2 : (a.col === 0 ? pg.x + pg.width * 0.5 - 2 : pg.x + pg.width - 6);
        const under = await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x!, y!); return e ? `${e.tagName}.${String(e.className)} ${e.closest('.textLayer') ? 'in-layer' : ''} ${(e.textContent ?? '').slice(0, 30)}` : 'none'; }, [ra.x + ra.w / 2, ra.y + ra.h / 2]);
        await page.evaluate(() => { const g = globalThis as unknown as { __ev?: unknown[] }; if (g.__ev) g.__ev.length = 0; });
        await page.mouse.move(ra.x + ra.w / 2, ra.y + ra.h / 2);
        await page.mouse.down();
        // RB_PROBE_PACE: milliseconds between moves, as a hand moves a mouse (16 for about 60 a second); more and finer steps.
        const pace = Number(process.env.RB_PROBE_PACE ?? 0);
        const n8 = pace ? 30 : 8;
        for (let t = 1; t <= n8; t++) { if (pace) await page.waitForTimeout(pace); await page.mouse.move(ra.x + ra.w / 2 + (endX - ra.x - ra.w / 2) * t / n8, ra.y + ra.h / 2 + (rb.y + rb.h / 2 - ra.y - ra.h / 2) * t / n8); }
        await page.mouse.up();
        const selected = await page.evaluate(() => getSelection()?.toString() ?? '');
        const offered = await page.getByRole('toolbar', { name: 'Selection actions' }).waitFor({ state: 'visible', timeout: 2_000 }).then(() => true, () => false);
        const words = offered ? await page.getByRole('toolbar', { name: 'Selection actions' }).innerText().catch(() => '') : '';
        let mark: unknown = null;
        if (offered && !process.env.RB_PROBE_NOHL) {
          type M = { anchor: { quote?: string; area?: unknown } };
          const before = (await call<M[]>('ownAnnotations', [[id]])).length;
          await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /^Highlight as/ }).first().click().catch(() => undefined);
          await expect.poll(async () => (await call<M[]>('ownAnnotations', [[id]])).length, { timeout: 5_000 }).toBe(before + 1).catch(() => undefined);
          const all = await call<M[]>('ownAnnotations', [[id]]);
          mark = all.length > before ? { text: !all.at(-1)!.anchor.area, quoteLen: (all.at(-1)!.anchor.quote ?? '').length, sameQuote: norm(all.at(-1)!.anchor.quote ?? '') === norm(selected) } : 'none made';
        }
        // A selection a person meant covers the two lines and what lies between; much more than that is a jump.
        const said = await page.locator('[role="status"], [role="alert"]').filter({ visible: true }).allInnerTexts().catch(() => []);
        const sr = await page.evaluate(() => { const s = getSelection(); if (!s || !s.rangeCount) return null; const r = s.getRangeAt(0); const pg = (n: Node) => (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest('[data-pdf-page]')?.getAttribute('data-pdf-page') ?? 'outside'; const cls = (n: Node) => ((n.nodeType === 1 ? (n as Element) : n.parentElement)?.className ?? ''); return { startPage: pg(r.startContainer), endPage: pg(r.endContainer), startCls: String(cls(r.startContainer)), endCls: String(cls(r.endContainer)) }; });
        const events = await page.evaluate(() => (globalThis as unknown as { __ev?: unknown[] }).__ev?.slice() ?? null);
        if (!offered) await page.screenshot({ path: path.join(OUT!, `fail-${n}-${multi.length}.png`), timeout: 5_000 }).catch(() => undefined);
        multi.push({ under, events, said, sr, head: selected.slice(0, 50), tail: selected.slice(-50), into, from: a.i, to: b.i, lines: Math.round((rb.y - ra.y) / ra.h), selectedLen: selected.length, startsRight: norm(selected).length > 0 && norm(spans[a.i]!.text).includes(norm(selected).slice(0, 6)), offered, words: words.slice(0, 80), mark });
      }
    }
    const order = process.env.RB_PROBE_EVENTS ? await el.evaluate((root) => { const l = root.querySelector('.textLayer')!; const out: string[] = []; const walk = (e: Element, d: number) => { for (const c of e.children) { const st = getComputedStyle(c); out.push(`${'  '.repeat(d)}${c.tagName}.${String(c.className)} us=${st.userSelect} pos=${st.position} disp=${st.display} ${c.children.length ? '' : JSON.stringify((c.textContent ?? '').slice(0, 24))}`); walk(c, d + 1); } }; walk(l, 0); return out; }) : [];
    report.push({ page: n, state, note, layer, spans: spans.length, sample: spans.slice(0, 8), drags, multi, order });
  }
  fs.writeFileSync(path.join(OUT!, 'report.json'), JSON.stringify(report, null, 2));
});
