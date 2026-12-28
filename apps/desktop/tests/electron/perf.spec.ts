/// <reference types="node" />
// TC-PERF-02 in the application (review M1-07, scenario 8): start, first paint and memory with 10,000 papers,
// 10,000 memberships and 50,000 annotations, and the round trip of a repeated command. Runs only with RB_PERF=1;
// writes test-results/perf/tc-perf-02.json, which docs/evidence records.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { appDir, launch, removeDir, tempData } from './launch';
import { LocalCore } from '../../../../packages/core/src/service/localCore';
import { seedLargeLibrary, seedWord } from '../../../../packages/core/src/perf/seed';
import { syntheticPdf } from '../../../../packages/core/src/testing';

const N_WORKS = Number(process.env.RB_PERF_WORKS ?? 10_000);
const N_ANNOTATIONS = Number(process.env.RB_PERF_ANNOTATIONS ?? 50_000);
type Rb = { call: (m: string, a: unknown[]) => Promise<{ ok: boolean }> };

test.skip(process.env.RB_PERF !== '1', 'measurement; run with RB_PERF=1');
test.setTimeout(600_000);

test(`large library: ${N_WORKS} papers and ${N_ANNOTATIONS} annotations`, async () => {
  const dir = tempData();
  try {
    const seeding = await LocalCore.open({ dataDir: path.join(dir, 'data') });
    const { works } = await seedLargeLibrary(seeding, N_WORKS, N_ANNOTATIONS);
    await seeding.updateSettings({ onboarded: true });
    seeding.close();

    const started = performance.now();
    // A visible window: a hidden one throttles animation frames to one a second, which would measure nothing.
    const { app, page } = await launch(dir, { RB_HIDDEN: '0' });
    try {
      await expect(page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true })).toBeVisible({ timeout: 120_000 });
      const shellMs = performance.now() - started;
      const libStart = performance.now();
      await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
      await expect(page.getByRole('row').filter({ hasText: 'Paper ' }).first()).toBeVisible({ timeout: 120_000 });
      const libraryMs = performance.now() - libStart;
      // Renderer long tasks from here on (budget: none over 200 ms).
      await page.evaluate(() => {
        // Buffered: tasks from the start of the page are included, and marked as such by their start time.
        const g = globalThis as unknown as { __lt: { start: number; duration: number }[]; __ltFrom: number };
        g.__lt = [];
        g.__ltFrom = performance.now();
        new PerformanceObserver((l) => { for (const e of l.getEntries()) g.__lt.push({ start: e.startTime, duration: e.duration }); }).observe({ type: 'longtask', buffered: true });
      });
      // A filter change, timed inside the page: from the input event to the frame after the table changed.
      const timeInput = (label: string, value: string) => page.evaluate(async ([label, value]) => {
        const el = document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
        const rowcount = () => document.querySelector('[aria-label="Papers"]')?.getAttribute('aria-rowcount') ?? 'none';
        const before = rowcount();
        const t0 = performance.now();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        while (rowcount() === before) {
          await new Promise((r) => requestAnimationFrame(r));
          if (performance.now() - t0 > 10_000) return -1;
        }
        await new Promise((r) => requestAnimationFrame(r));
        return performance.now() - t0;
      }, [label, value] as const);
      const filterMs: number[] = [];
      for (const q of ['topic 42', 'topic 7', 'Author12', 'Venue 3', 'paper 99']) {
        filterMs.push(await timeInput('Search library', q));
        filterMs.push(await timeInput('Search library', ''));
      }
      // The core's full-text and metadata search, as the interface calls it.
      const searchMs: number[] = [];
      // Review M2-02: the index holds full text, so words of the text are searched too (most frequent, middling, rare).
      for (const q of ['topic', 'Author12', 'venue 3', 'paper 99', 'nothing like this', seedWord(0), seedWord(200), seedWord(15_000), `${seedWord(3)} ${seedWord(300)}`]) {
        // Review M3-02, M4-01: the papers found (up to 200), then the snippets of the rows in view: 25 rows of a table
        // 800 px high and the 20 below, as the Library asks.
        searchMs.push(await page.evaluate(async (q) => {
          const rb = (globalThis as unknown as { rb: Rb }).rb;
          const s = performance.now();
          const ids = ((await rb.call('searchIds', [q, 200])) as unknown as { value: string[] }).value;
          if (ids.length) await rb.call('searchSnippets', [q, ids.slice(0, Math.ceil(800 / 33) + 20)]);
          return performance.now() - s;
        }, q));
      }
      // Scrolling the full table: 90 frames of 500 pixels.
      const frames = await page.evaluate(async () => {
        const el = document.querySelector<HTMLElement>('.table-wrap')!;
        const out: number[] = [];
        let last = performance.now();
        for (let i = 0; i < 90; i++) {
          el.scrollTop += 500;
          await new Promise((r) => requestAnimationFrame(r));
          const now = performance.now();
          out.push(now - last);
          last = now;
        }
        return out;
      });
      const lt = await page.evaluate(() => { const g = globalThis as unknown as { __lt: { start: number; duration: number }[]; __ltFrom: number }; return { tasks: g.__lt, from: g.__ltFrom }; });
      const longTasks = lt.tasks.filter((x) => x.start >= lt.from).map((x) => x.duration);
      const startupTasks = lt.tasks.filter((x) => x.start < lt.from).map((x) => Math.round(x.duration));
      const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]! * 10) / 10; };
      const metrics = async () => {
        const ms = await app.evaluate(({ app: a }) => a.getAppMetrics().map((m) => ({ type: m.type, name: m.name ?? '', ws: m.memory.workingSetSize, priv: m.memory.privateBytes ?? 0 })));
        const sum = (k: 'ws' | 'priv', pred: (m: { type: string; name: string }) => boolean = () => true) => Math.round(ms.filter(pred).reduce((n, m) => n + m[k], 0) / 1024);
        return {
          privateMB: { total: sum('priv'), renderer: sum('priv', (m) => m.type === 'Tab'), core: sum('priv', (m) => m.name === 'ResearchBase core'), main: sum('priv', (m) => m.type === 'Browser') },
          workingSetMB: { total: sum('ws'), renderer: sum('ws', (m) => m.type === 'Tab'), core: sum('ws', (m) => m.name === 'ResearchBase core'), main: sum('ws', (m) => m.type === 'Browser') },
        };
      };
      const activeMemory = await metrics();
      // A repeated command: the core's work, the delta over the port, and the interface until two frames later, by
      // which time React has applied the delta and painted (review M2-02: the call alone resolves before rendering).
      const statusRound = (ids: string[], status: string) => page.evaluate(async ([ids, status]) => {
        const s = performance.now();
        await (globalThis as unknown as { rb: Rb }).rb.call('setReadingStatus', [ids, status]);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return performance.now() - s;
      }, [ids, status] as const);
      const rounds: number[] = [];
      for (let i = 0; i < 7; i++) rounds.push(await statusRound([works[i]!], i % 2 ? 'read' : 'reading'));
      const rounds200: number[] = [];
      for (let i = 0; i < 3; i++) rounds200.push(await statusRound(works.slice(i * 200, i * 200 + 200), i % 2 ? 'read' : 'reading'));
      const roundAll = await statusRound(works, 'read');
      const idleS = Number(process.env.RB_PERF_IDLE_S ?? 120);
      await page.waitForTimeout(Math.max(0, idleS * 1000 - (performance.now() - started)));
      const idleMemory = await metrics();
      const result = {
        works: N_WORKS, annotations: N_ANNOTATIONS, packaged: process.env.RB_PACKAGED === '1', platform: `${process.platform}-${process.arch}`,
        // Review M2-01: Playwright drives the test variant (same app.asar as the release build, inspector fuse on);
        // start-up here includes Playwright's launch, and the seeded files are in the file cache (warm start).
        build: process.env.RB_PACKAGED === '1' ? 'packaged test variant, Playwright attached' : 'unpacked development build, Playwright attached',
        projects: 10, folders: 100, tags: 30, fullTextCharsPerPaper: 20_000,
        startToShellMs: Math.round(shellMs), libraryFirstRowMs: Math.round(libraryMs),
        filterChangeMs: { median: pct(filterMs, 0.5), p95: pct(filterMs, 0.95), max: pct(filterMs, 1) },
        coreSearchRoundTripMs: { median: pct(searchMs, 0.5), max: pct(searchMs, 1) },
        scrollFrameMs: { median: pct(frames, 0.5), p95: pct(frames, 0.95), max: pct(frames, 1) },
        longTasksDuringFilterSearchScrollMs: { count: longTasks.length, max: longTasks.length ? pct(longTasks, 1) : 0, over200: longTasks.filter((d) => d > 200).length },
        longTasksBeforeMeasurementMs: startupTasks,
        setReadingStatusRoundTripMs: { median: pct(rounds, 0.5), max: pct(rounds, 1) },
        setReadingStatus200RoundTripMs: { median: pct(rounds200, 0.5), max: pct(rounds200, 1) },
        setReadingStatusAllRoundTripMs: Math.round(roundAll),
        memoryAfterUse: activeMemory,
        memoryIdle: { secondsAfterStart: idleS, ...idleMemory },
      };
      console.log(`TC-PERF-02 ${JSON.stringify(result)}`);
      const out = path.join(appDir, 'test-results', 'perf');
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, `tc-perf-02${result.packaged ? '-packaged' : ''}.json`), JSON.stringify(result, null, 2));
    } finally {
      await app.close().catch(() => {});
    }
  } finally {
    removeDir(dir);
  }
});

test('import of 100 PDFs: total time with text extraction, and responsiveness of the core and the main process', async () => {
  const N = Number(process.env.RB_PERF_IMPORT ?? 100);
  const dir = tempData();
  try {
    const files: string[] = [];
    const words = 'graph citation model evidence method sample result analysis measure theory protocol corpus'.split(' ');
    for (let i = 0; i < N; i++) {
      const pages = Array.from({ length: 12 }, (_, p) => Array.from({ length: 40 }, (_, l) => `${words[(i + p + l) % words.length]} line ${l} of page ${p + 1} in document ${i}, with some ordinary words to read`));
      pages[0]!.unshift(`Synthetic measurement paper ${i}`);
      const f = path.join(dir, `paper-${i}.pdf`);
      fs.writeFileSync(f, syntheticPdf(pages, { title: `Synthetic measurement paper ${i}` }));
      files.push(f);
    }
    const bytes = files.reduce((n, f) => n + fs.statSync(f).size, 0);
    const { app, page } = await launch(dir, { RB_HIDDEN: '0' });
    try {
      await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
      // Main process: event-loop delay. Core: the round trip of a cheap read every 50 ms.
      await app.evaluate(() => {
        const { monitorEventLoopDelay } = process.getBuiltinModule('node:perf_hooks') as typeof import('node:perf_hooks');
        const h = monitorEventLoopDelay({ resolution: 10 });
        h.enable();
        (globalThis as unknown as { __eld: typeof h }).__eld = h;
      });
      await page.evaluate(() => {
        const g = globalThis as unknown as { rb: Rb; __probe: number[]; __probeOn: boolean };
        g.__probe = [];
        g.__probeOn = true;
        void (async () => {
          while (g.__probeOn) {
            const s = performance.now();
            await g.rb.call('trashedWorks', []);
            g.__probe.push(performance.now() - s);
            await new Promise((r) => setTimeout(r, 50));
          }
        })();
      });
      const started = performance.now();
      await page.getByRole('button', { name: /^import/i }).first().click();
      await page.getByTestId('import-input').setInputFiles(files);
      await page.getByRole('button', { name: `Import ${files.length}` }).click();
      await expect(page.getByRole('dialog', { name: 'Import PDFs' })).toBeHidden({ timeout: 300_000 });
      const importedMs = performance.now() - started;
      type V = { works: { versions: { version: { text?: { state: string } } }[] }[] };
      const states = async () => ((await page.evaluate(() => (globalThis as unknown as { rb: Rb }).rb.call('getSnapshot', []))) as unknown as { value: V }).value.works.map((w) => w.versions[0]?.version.text?.state);
      await expect.poll(async () => { const s = await states(); return s.length === N && s.every((x) => x === 'ready'); }, { timeout: 300_000, intervals: [250] }).toBe(true);
      const readyMs = performance.now() - started;
      const probe = await page.evaluate(() => { const g = globalThis as unknown as { __probe: number[]; __probeOn: boolean }; g.__probeOn = false; return g.__probe; });
      const eld = await app.evaluate(() => { const h = (globalThis as unknown as { __eld: { max: number; percentile(p: number): number; disable(): void } }).__eld; h.disable(); return { max: h.max / 1e6, p99: h.percentile(99) / 1e6 }; });
      const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]! * 10) / 10; };
      const result = {
        pdfs: N, megabytes: Math.round(bytes / 1e5) / 10, packaged: process.env.RB_PACKAGED === '1', platform: `${process.platform}-${process.arch}`,
        importedMs: Math.round(importedMs), allTextReadyMs: Math.round(readyMs),
        coreCheapReadMs: { samples: probe.length, median: pct(probe, 0.5), p95: pct(probe, 0.95), max: pct(probe, 1) },
        mainEventLoopDelayMs: { p99: Math.round(eld.p99 * 10) / 10, max: Math.round(eld.max * 10) / 10 },
      };
      console.log(`TC-PERF-02-import ${JSON.stringify(result)}`);
      const out = path.join(appDir, 'test-results', 'perf');
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, `tc-perf-02-import${result.packaged ? '-packaged' : ''}.json`), JSON.stringify(result, null, 2));
    } finally {
      await app.close().catch(() => {});
    }
  } finally {
    removeDir(dir);
  }
});

/**
 * A valid PDF of about `bytes` bytes: one text page and an unreferenced stream object that pads the file (review
 * scenarios 6 and 7). Built from buffers, so files of hundreds of megabytes do not pass through strings.
 */
function paddedPdf(title: string, bytes: number): Buffer {
  const text = `BT /F1 14 Tf 72 720 Td (${title}) Tj ET`;
  const objs: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [4 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>'),
    Buffer.from(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`),
  ];
  const pad = Math.max(0, bytes - 2048);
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

async function importScenario(label: string, sizes: number[]) {
  const dir = tempData();
  try {
    const files = sizes.map((s, i) => {
      const f = path.join(dir, `large-${i}.pdf`);
      fs.writeFileSync(f, paddedPdf(`Large synthetic paper ${i}`, s));
      return f;
    });
    const { app, page } = await launch(dir, { RB_HIDDEN: '0' });
    try {
      await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
      // Peak memory per process, sampled in main every 200 ms during the import.
      await app.evaluate(({ app: a }) => {
        const g = globalThis as unknown as { __peak: Record<string, number>; __peakTimer: NodeJS.Timeout };
        g.__peak = {};
        g.__peakTimer = setInterval(() => {
          for (const m of a.getAppMetrics()) {
            const k = m.type === 'Tab' ? 'renderer' : m.name === 'ResearchBase core' ? 'core' : m.name === 'ResearchBase PDF reader' ? 'extractor' : m.type === 'Browser' ? 'main' : 'other';
            g.__peak[k] = Math.max(g.__peak[k] ?? 0, Math.round((m.memory.privateBytes ?? m.memory.workingSetSize) / 1024));
          }
        }, 200);
      });
      // Review M2-02: the core's cheap read every 50 ms during the import of large files too.
      await page.evaluate(() => {
        const g = globalThis as unknown as { rb: Rb; __probe: number[]; __probeOn: boolean };
        g.__probe = [];
        g.__probeOn = true;
        void (async () => {
          while (g.__probeOn) {
            const s = performance.now();
            await g.rb.call('trashedWorks', []);
            g.__probe.push(performance.now() - s);
            await new Promise((r) => setTimeout(r, 50));
          }
        })();
      });
      const started = performance.now();
      await page.getByRole('button', { name: /^import/i }).first().click();
      await page.getByTestId('import-input').setInputFiles(files);
      await page.getByRole('button', { name: `Import ${files.length}` }).click();
      await expect(page.getByRole('dialog', { name: 'Import PDFs' })).toBeHidden({ timeout: 1_800_000 });
      const importedMs = performance.now() - started;
      type V = { works: { versions: { version: { text?: { state: string; reason?: string } } }[] }[] };
      const snapshot = async () => ((await page.evaluate(() => (globalThis as unknown as { rb: Rb }).rb.call('getSnapshot', []))) as unknown as { value: V }).value;
      await expect.poll(async () => (await snapshot()).works.filter((w) => w.versions[0]?.version.text?.state !== 'pending').length, { timeout: 1_800_000, intervals: [1000] }).toBe(files.length);
      const doneMs = performance.now() - started;
      const peak = await app.evaluate(() => { const g = globalThis as unknown as { __peak: Record<string, number>; __peakTimer: NodeJS.Timeout }; clearInterval(g.__peakTimer); return g.__peak; });
      const probe = await page.evaluate(() => { const g = globalThis as unknown as { __probe: number[]; __probeOn: boolean }; g.__probeOn = false; return g.__probe; });
      const pct = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]! * 10) / 10; };
      const states = (await snapshot()).works.map((w) => w.versions[0]?.version.text?.state ?? 'none');
      const result = {
        scenario: label, files: files.length, megabytes: Math.round(sizes.reduce((a, b) => a + b, 0) / 1e6), packaged: process.env.RB_PACKAGED === '1',
        imported: (await snapshot()).works.length, importedMs: Math.round(importedMs), textDoneMs: Math.round(doneMs),
        textStates: Object.fromEntries([...new Set(states)].map((s) => [s, states.filter((x) => x === s).length])),
        peakPrivateMB: peak,
        coreCheapReadMs: { samples: probe.length, median: pct(probe, 0.5), p95: pct(probe, 0.95), max: pct(probe, 1) },
      };
      console.log(`TC-PERF-02-large ${JSON.stringify(result)}`);
      const out = path.join(appDir, 'test-results', 'perf');
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, `import-${label}${result.packaged ? '-packaged' : ''}.json`), JSON.stringify(result, null, 2));
      expect(result.imported).toBe(files.length);
    } finally {
      await app.close().catch(() => {});
    }
  } finally {
    removeDir(dir);
  }
}

test('review scenario 6: one PDF of 150 MB and one of 400 MB', async () => {
  test.setTimeout(1_800_000);
  await importScenario('150mb-400mb', [150e6, 400e6]);
});

test('review scenario 7: a folder of 300 PDFs of 10 MB', async () => {
  test.setTimeout(3_600_000);
  await importScenario('300x10mb', Array.from({ length: Number(process.env.RB_PERF_FOLDER ?? 300) }, () => 10e6));
});
