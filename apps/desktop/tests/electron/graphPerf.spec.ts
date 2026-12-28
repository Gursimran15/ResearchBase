/// <reference types="node" />
// The graph of a project of 2,000 papers with about 10,000 citations (TC-PERF-01, review M39-10): how long it takes to open and
// to lay out, and how many pictures a second it keeps while the pointer moves and it is zoomed. Runs only with RB_PERF=1, alone,
// in a visible window; writes test-results/perf/graph.json.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { LocalCore } from '../../../../packages/core/src/service/localCore';
import { seedLargeLibrary } from '../../../../packages/core/src/perf/seed';
import { appDir, launch, removeDir, tempData } from './launch';

test.skip(process.env.RB_PERF !== '1', 'measurement; run with RB_PERF=1');
test.setTimeout(900_000);

test('the graph of 2,000 papers and 10,000 citations', async () => {
  const dir = tempData();
  const core = await LocalCore.open({ dataDir: path.join(dir, 'data') });
  const { works } = await seedLargeLibrary(core, 2_000, 0, { projects: 1, foldersPerProject: 1, references: 20 });
  await core.updateSettings({ onboarded: true });
  await core.whenCitationsFound();
  const citations = (await core.paperLinks(works, 'no')).edges.length;
  core.close();
  const { app, page } = await launch(dir, { RB_HIDDEN: '0' });
  try {
    await page.evaluate(() => {
      const g = globalThis as unknown as { __busy: number[]; __frames: number[] };
      g.__busy = []; g.__frames = [];
      new PerformanceObserver((l) => { for (const e of l.getEntries()) g.__busy.push(e.duration); }).observe({ type: 'longtask' });
      const tick = (at: number) => { g.__frames.push(at); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    const measure = async (act: () => Promise<unknown>) => {
      await page.evaluate(() => { const g = globalThis as unknown as { __busy: number[]; __frames: number[] }; g.__busy = []; g.__frames = []; });
      const at = Date.now();
      await act();
      const ms = Date.now() - at;
      const seen = await page.evaluate(() => {
        const g = globalThis as unknown as { __busy: number[]; __frames: number[] };
        const gaps = g.__frames.slice(1).map((x, i) => x - g.__frames[i]!).sort((a, b) => a - b);
        return { framesPerSecond: Math.round((1000 * gaps.length) / gaps.reduce((a, b) => a + b, 0)), longestGapMs: Math.round(gaps.at(-1) ?? 0) };
      });
      await page.waitForTimeout(500);
      return { ms, ...seen, longestBusyMs: await page.evaluate(() => Math.round(Math.max(0, ...(globalThis as unknown as { __busy: number[] }).__busy))) };
    };
    const out: Record<string, unknown> = { papers: works.length, citations };
    await page.getByRole('navigation').getByRole('button', { name: /^Projects/ }).click({ timeout: 120_000 });
    await page.getByRole('main').getByText('Project 0', { exact: true }).click();
    const links = page.locator('[data-edge-kind="cites"]');
    out.open = await measure(async () => { await page.getByRole('tab', { name: /^Graph/ }).click(); await expect(links.first()).toBeVisible({ timeout: 120_000 }); });
    out.drawn = { papers: await page.locator('[data-node-kind]').count(), links: await links.count() };
    const layout = page.getByRole('combobox', { name: 'Layout' });
    const shows = { timeline: '1990', radial: '1 link away', network: null } as const;
    for (const [value, text] of Object.entries(shows)) {
      out[`layout ${value}`] = await measure(async () => { await layout.selectOption(value); await (text ? expect(page.locator('.graph-svg').getByText(text).first()).toBeVisible({ timeout: 60_000 }) : expect(links.first()).toBeVisible()); });
    }
    const box = (await page.locator('.graph-svg').boundingBox())!;
    const at = (x: number, y: number) => page.mouse.move(box.x + box.width * x, box.y + box.height * y);
    await at(0.2, 0.2);
    out.pointer = await measure(async () => { for (let i = 0; i < 120; i++) await at(0.2 + 0.6 * ((i * 7) % 40) / 40, 0.2 + 0.6 * ((i * 11) % 30) / 30); });
    out.zoom = await measure(async () => { for (let i = 0; i < 60; i++) { await page.mouse.wheel(0, i % 2 ? 120 : -120); await page.waitForTimeout(16); } });
    out.filter = await measure(async () => { await page.getByRole('textbox', { name: 'Author' }).fill('author7'); await expect(page.locator('[data-node-kind="scope"]').first()).toBeVisible(); });
    const to = path.join(appDir, 'test-results', 'perf');
    fs.mkdirSync(to, { recursive: true });
    fs.writeFileSync(path.join(to, 'graph.json'), JSON.stringify(out, null, 1));
  } finally {
    await app.close();
    removeDir(dir);
  }
});
