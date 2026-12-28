/// <reference types="node" />
// A comparison of 100 papers by 20 columns in a library of 10,000 papers and 50,000 annotations (review M38-08): how
// long it takes to open, and what a key in a cell costs, also when each is saved before the next. Runs only with
// RB_PERF=1, alone, in a visible window; writes test-results/perf/table.json.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { LocalCore } from '../../../../packages/core/src/service/localCore';
import { seedLargeLibrary } from '../../../../packages/core/src/perf/seed';
import { appDir, launch, removeDir, tempData } from './launch';

test.skip(process.env.RB_PERF !== '1', 'measurement; run with RB_PERF=1');
test.setTimeout(900_000);

test('a table of 100 papers and 20 columns', async () => {
  const dir = tempData();
  const core = await LocalCore.open({ dataDir: path.join(dir, 'data') });
  const { works } = await seedLargeLibrary(core, 10_000, 50_000);
  const papers = works.slice(0, 100);
  const columns = Array.from({ length: 20 }, (_, i) => ({ id: `column-${i + 1}`, label: i === 0 ? 'Evidence' : `Column ${i + 1}` }));
  const id = await core.saveTable({ title: 'Large', projectId: null, workIds: papers, columns });
  for (const w of papers.slice(0, 20)) for (const c of columns) await core.saveTableCell(id, w, c.id, { text: 'A few words about this paper in this column' });
  await core.updateSettings({ onboarded: true });
  core.close();
  const { app, page } = await launch(dir, { RB_HIDDEN: '0' });
  try {
    await page.evaluate(() => {
      const g = globalThis as unknown as { __keys: number[]; __busy: number[] };
      g.__keys = []; g.__busy = [];
      window.addEventListener('keydown', () => { const at = performance.now(); requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => { g.__keys.push(Math.round(performance.now() - at)); }; c.port2.postMessage(0); }); }, true);
      new PerformanceObserver((l) => { for (const e of l.getEntries()) g.__busy.push(e.duration); }).observe({ type: 'longtask' });
    });
    const measure = async (act: () => Promise<unknown>) => {
      await page.evaluate(() => { const g = globalThis as unknown as { __keys: number[]; __busy: number[] }; g.__keys = []; g.__busy = []; });
      const at = Date.now();
      await act();
      const ms = Date.now() - at;
      await page.waitForTimeout(1_500);
      return page.evaluate((ms) => { const g = globalThis as unknown as { __keys: number[]; __busy: number[] }; const k = [...g.__keys].sort((a, b) => a - b); return { wholeMs: ms, keys: k.length, medianKeyMs: k[k.length >> 1] ?? 0, worstKeyMs: k.at(-1) ?? 0, longestBusyMs: Math.round(Math.max(0, ...g.__busy)) }; }, ms);
    };
    const type = async (text: string, wait: number) => { for (const c of text) { await page.keyboard.press(c); await page.waitForTimeout(wait); } };
    const out: Record<string, unknown> = { papers: papers.length, columns: columns.length };
    await page.getByRole('navigation').getByRole('button', { name: /ideas/i }).click({ timeout: 120_000 });
    await page.getByRole('radio', { name: /Compare papers/ }).click();
    const cells = page.getByRole('region', { name: 'Comparison' }).locator('textarea');
    out.open = await measure(async () => { await page.getByRole('button', { name: /Large/ }).click(); await expect(cells.first()).toBeVisible({ timeout: 120_000 }); });
    expect(await cells.count()).toBe(2_000);
    await cells.nth(405).focus();
    out.keys = await measure(() => type('abcdefgh', 150));
    out.keysWithPauses = await measure(() => type('abcdefgh', 1_200));
    const to = path.join(appDir, 'test-results', 'perf');
    fs.mkdirSync(to, { recursive: true });
    fs.writeFileSync(path.join(to, 'table.json'), JSON.stringify(out, null, 1));
  } finally {
    await app.close();
    removeDir(dir);
  }
});
