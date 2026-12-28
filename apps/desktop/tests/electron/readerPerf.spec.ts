/// <reference types="node" />
// The PDF display's measurements (K-59): opening a 20 MB PDF of 300 pages in the reader, scrolling through it, and
// the renderer's memory with 1, 5 and 10 papers opened in tabs one after another. Runs only with RB_PERF=1, in a
// visible window (a hidden one may be throttled); writes test-results/perf/reader.json, which docs/evidence records.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { appDir, launch, removeDir, tempData } from './launch';

test.skip(process.env.RB_PERF !== '1', 'measurement; run with RB_PERF=1');
test.setTimeout(900_000);

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(p: Page, m: string, a: unknown[] = []) => p.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;
type Snap = { works: { work: { id: string; title: string }; versions: { version: { fileName?: string; text?: { state: string } } }[] }[] };

/**
 * A PDF of `pages` pages of text (40 lines each), padded with an unreferenced stream to about `bytes`; with `images`,
 * each page also draws its own 400 × 500 grey image (200 KB uncompressed, 800 KB once decoded to RGBA).
 */
function bookPdf(title: string, pages: number, bytes: number, images = false): Buffer {
  const objs: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.alloc(0), // the page tree, written once the page objects are numbered
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
  ];
  const kids: number[] = [];
  for (let p = 0; p < pages; p++) {
    const lines = Array.from({ length: 40 }, (_, l) => `(${p === 0 && l === 0 ? title : `Page ${p + 1}, line ${l + 1}: spectral partitioning of synthetic graphs, measured.`}) Tj T*`);
    const text = `${images ? 'q 300 0 0 375 150 200 cm /Im1 Do Q ' : ''}BT /F1 10 Tf 12 TL 60 740 Td ${lines.join(' ')} ET`;
    const n = objs.length;
    objs.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >>${images ? ` /XObject << /Im1 ${n + 3} 0 R >>` : ''} >> /Contents ${n + 2} 0 R >>`));
    kids.push(n + 1);
    objs.push(Buffer.from(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`));
    if (images) {
      const img = Buffer.alloc(400 * 500);
      for (let k = 0; k < img.length; k++) img[k] = (k * (p + 7) + (k >> 9)) & 0xff;
      objs.push(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width 400 /Height 500 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${img.length} >>\nstream\n`), img, Buffer.from('\nendstream')]));
    }
  }
  objs[1] = Buffer.from(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${pages} >>`);
  const used = objs.reduce((n, o) => n + o.length + 40, 0);
  const pad = Math.max(0, bytes - used - 2048);
  objs.push(Buffer.concat([Buffer.from(`<< /Length ${pad} >>\nstream\n`), Buffer.alloc(pad, 0x41), Buffer.from('\nendstream')]));
  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n')];
  const offsets: number[] = [];
  let at = parts[0]!.length;
  objs.forEach((o, i) => {
    offsets.push(at);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n')]);
    parts.push(b);
    at += b.length;
  });
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) xref += `${String(o).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`;
  parts.push(Buffer.from(xref));
  return Buffer.concat(parts);
}

/**
 * The window's renderer and the GPU process, in KB (private bytes where the platform gives them), and the window's
 * JavaScript heap in use after a forced collection (DevTools protocol), which tells retention from garbage not yet
 * collected. The PDF.js worker's heap is part of the renderer's bytes, not of `jsHeapKB`.
 */
async function memory(app: ElectronApplication): Promise<{ rendererKB: number; gpuKB: number; jsHeapKB: number; workerHeapKB?: number }> {
  const page = await app.firstWindow();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number };
  // PDF.js's worker runs in the same renderer process; its heap is measured through its own target, after a collection.
  let workerHeapKB: number | undefined;
  const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: { targetId: string; type: string }[] };
  const w = targetInfos.find((x) => x.type === 'worker');
  if (w) {
    const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId: w.targetId, flatten: false })) as { sessionId: string };
    let id = 0;
    const ask = (method: string) => new Promise<Record<string, unknown>>((resolve) => {
      const n = ++id;
      const on = (e: { sessionId: string; message: string }) => {
        const m = JSON.parse(e.message) as { id?: number; result?: Record<string, unknown> };
        if (e.sessionId === sessionId && m.id === n) { cdp.off('Target.receivedMessageFromTarget', on); resolve(m.result ?? {}); }
      };
      cdp.on('Target.receivedMessageFromTarget', on);
      void cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: n, method }) });
    });
    await ask('HeapProfiler.collectGarbage');
    workerHeapKB = Math.round(((await ask('Runtime.getHeapUsage')).usedSize as number) / 1024);
    await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
  }
  await cdp.detach();
  const ms = await app.evaluate(({ app: a }) => a.getAppMetrics().map((m) => ({ type: m.type, kb: m.memory.privateBytes ?? m.memory.workingSetSize })));
  return { rendererKB: ms.filter((m) => m.type === 'Tab').reduce((n, m) => n + m.kb, 0), gpuKB: ms.filter((m) => m.type === 'GPU').reduce((n, m) => n + m.kb, 0), jsHeapKB: Math.round(heap.usedSize / 1024), workerHeapKB };
}

/** Imports the files and returns the titles the application gave them, in the order of the files. */
async function importAll(page: Page, dir: string, files: { name: string; bytes: Buffer }[]): Promise<string[]> {
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const paths = files.map((f) => { const p = path.join(dir, f.name); fs.writeFileSync(p, f.bytes); return p; });
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles(paths);
  await page.getByRole('button', { name: `Import ${files.length}` }).click();
  await expect.poll(async () => {
    const s = await call<Snap>(page, 'getSnapshot');
    return s.works.length === files.length && s.works.every((w) => w.versions[0]?.version.text?.state === 'ready');
  }, { timeout: 300_000, intervals: [500] }).toBe(true);
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  const s = await call<Snap>(page, 'getSnapshot');
  console.log(JSON.stringify(s.works.map((w) => [w.work.title, w.versions[0]?.version.fileName])));
  return files.map((f, i) => s.works.find((w) => w.versions[0]?.version.fileName === f.name)?.work.title ?? s.works[i]!.work.title);
}

/** Opens a paper from the Library and returns the milliseconds until its first page is drawn. */
async function openAndTime(page: Page, title: string): Promise<number> {
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  const t0 = Date.now();
  await page.getByRole('row', { name: new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 60)) }).first().dblclick();
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 120_000 });
  return Date.now() - t0;
}

/** Scrolls the reader to the end one screen at a time; returns the most pages drawn at once. */
async function scrollThrough(page: Page, last: number): Promise<number> {
  const scroll = page.locator('.doc-scroll').first();
  await scroll.evaluate((el) => { el.scrollTop = 0; });
  let maxDrawn = 0;
  for (;;) {
    const done = await scroll.evaluate((el) => { el.scrollTop += el.clientHeight; return el.scrollTop + el.clientHeight >= el.scrollHeight - 2; });
    await page.waitForTimeout(50);
    maxDrawn = Math.max(maxDrawn, await page.locator('[data-pdf-page][data-state="drawn"] canvas').count());
    if (done) break;
  }
  await expect(page.locator(`[data-pdf-page="${last}"]`)).toHaveAttribute('data-state', 'drawn', { timeout: 60_000 });
  return maxDrawn;
}

const results: Record<string, unknown> = {};
test.afterAll(() => {
  const out = path.join(appDir, 'test-results', 'perf');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'reader.json'), JSON.stringify(results, null, 2));
});

test('a 20 MB PDF of 300 pages: time to the first page, scrolling to the end, pages drawn at once, memory', async () => {
  const dir = tempData();
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(dir, { RB_HIDDEN: '0' }));
    const bytes = bookPdf('Large reader paper', 300, 20e6);
    const [title] = await importAll(page, dir, [{ name: 'large.pdf', bytes }]);
    const before = await memory(app);
    const openMs = await openAndTime(page, title!);
    const opened = await memory(app);
    await expect(page.locator('[data-pdf-page]')).toHaveCount(300);
    // Scroll through in steps of one screen, as a reader paging down would, and record the pages drawn at a time.
    const scroll = page.locator('.doc-scroll').first();
    const t0 = Date.now();
    let maxDrawn = 0;
    for (;;) {
      const done = await scroll.evaluate((el) => { el.scrollTop += el.clientHeight; return el.scrollTop + el.clientHeight >= el.scrollHeight - 2; });
      await page.waitForTimeout(50);
      maxDrawn = Math.max(maxDrawn, await page.locator('[data-pdf-page][data-state="drawn"] canvas').count());
      if (done) break;
    }
    await expect(page.locator('[data-pdf-page="300"]')).toHaveAttribute('data-state', 'drawn', { timeout: 60_000 });
    const scrollMs = Date.now() - t0;
    const end = await memory(app);
    // After a pause (garbage collection has had time), and again after going back to the first page.
    await page.waitForTimeout(10_000);
    const settled = await memory(app);
    await scroll.evaluate((el) => { el.scrollTop = 0; });
    await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 60_000 });
    await page.waitForTimeout(10_000);
    const back = await memory(app);
    // A second pass: if memory kept growing with every page visited, it would rise again by as much.
    await scrollThrough(page, 300);
    await page.waitForTimeout(10_000);
    const secondPass = await memory(app);
    results.large = { memoryAfterSecondPassAfter10s: secondPass, fileBytes: bytes.length, pages: 300, openMs, scrollToEndMs: scrollMs, maxPagesDrawnAtOnce: maxDrawn, memoryBefore: before, memoryOpened: opened, memoryAtEnd: end, memoryAtEndAfter10s: settled, memoryBackAtStartAfter10s: back };
    console.log(JSON.stringify(results.large));
  } finally {
    await app?.close().catch(() => undefined);
    removeDir(dir);
  }
});

test('memory with 1, 5 and 10 papers opened in tabs one after another', async () => {
  const dir = tempData();
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(dir, { RB_HIDDEN: '0' }));
    const files = Array.from({ length: 10 }, (_, i) => ({ name: `paper-${i}.pdf`, bytes: bookPdf(`Tab paper number ${i}`, 20, 2e6) }));
    const titles = await importAll(page, dir, files);
    const samples: Record<string, unknown> = { base: await memory(app) };
    const openMs: number[] = [];
    for (let i = 0; i < 10; i++) {
      openMs.push(await openAndTime(page, titles[i]!));
      if (i === 0 || i === 4 || i === 9) {
        await page.waitForTimeout(2000);
        samples[`after${i + 1}`] = await memory(app);
      }
    }
    await expect(page.getByRole('tablist', { name: 'Open tabs' }).getByRole('tab')).toHaveCount(11); // the Library and ten papers
    results.tabs = { papers: 10, pagesEach: 20, openMs, memory: samples };
    console.log(JSON.stringify(results.tabs));
  } finally {
    await app?.close().catch(() => undefined);
    removeDir(dir);
  }
});

test('a PDF of 300 pages with an image each: memory over three passes (review M7-02)', async () => {
  const dir = tempData();
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(dir, { RB_HIDDEN: '0' }));
    const bytes = bookPdf('Image pages', 300, 0, true);
    const [title] = await importAll(page, dir, [{ name: 'images.pdf', bytes }]);
    const before = await memory(app);
    const openMs = await openAndTime(page, title!);
    const passes: unknown[] = [];
    // Three passes show whether memory levels off (RB_PERF_PASSES to change).
    for (let k = 0; k < Number(process.env.RB_PERF_PASSES ?? 3); k++) {
      const maxDrawn = await scrollThrough(page, 300);
      await page.waitForTimeout(10_000);
      passes.push({ maxDrawn, memoryAfter10s: await memory(app) });
    }
    results.images = { fileBytes: bytes.length, pages: 300, openMs, memoryBefore: before, passes };
    console.log(JSON.stringify(results.images));
  } finally {
    await app?.close().catch(() => undefined);
    removeDir(dir);
  }
});

