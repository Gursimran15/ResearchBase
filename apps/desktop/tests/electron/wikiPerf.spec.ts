/// <reference types="node" />
// The wiki with many pages (review M37-02, M37-07): how long a key takes until it is seen, on the start page's search
// and in the editor, and how long the window is busy at a stretch. RB_WIKI_PAGES pages of 5,000 characters with five
// links each, and one page with 2,000 formulas. Runs only with RB_PERF=1, alone, in a visible window; writes
// test-results/perf/wiki-<pages>.json.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import type { WikiPage } from '@researchbase/domain/types';
import { LocalCore } from '../../../../packages/core/src/service/localCore';
import { transaction } from '../../../../packages/core/src/db/sqlite';
import { appDir, launch, removeDir, tempData } from './launch';

test.skip(process.env.RB_PERF !== '1', 'measurement; run with RB_PERF=1');
test.setTimeout(900_000);
const N = Number(process.env.RB_WIKI_PAGES ?? 1_000);
const DELETED = 300;

test(`a wiki of ${N} pages`, async () => {
  const dir = tempData();
  const core = await LocalCore.open({ dataDir: path.join(dir, 'data') });
  const ws = core.getSnapshot().workspaces[0]!.id;
  const { personal, identity } = core as unknown as { personal: { db: Parameters<typeof transaction>[0]; records: { put(t: string, d: object, o: { id: string; ownerId: string }): void; remove(id: string): void } }; identity: { memberId: string } };
  const words = 'A cache keeps what is asked for often and lets go what is not so that the memory behind it rests ';
  const put = (i: number, title: string, body: string) => {
    const id = `page-${String(i).padStart(6, '0')}`;
    const p: WikiPage = { id, workspaceId: ws, title, body, tags: i % 5 ? [] : ['some'], parentId: i % 10 ? `page-${String(i - (i % 10)).padStart(6, '0')}` : null, audience: { kind: 'private' }, history: [], updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(), updatedBy: identity.memberId, serverVersion: 0 };
    personal.records.put('wiki', p, { id, ownerId: identity.memberId });
  };
  transaction(personal.db, () => {
    for (let i = 0; i < N; i++) put(i, `Concept ${i}`, `# Concept ${i}\n\n${Array.from({ length: 5 }, (_, k) => `${words.repeat(10)}see [[Concept ${(i * 7 + k * 13) % N}]] and Concept ${(i + k) % N} with $x_{${k}}$.`).join('\n\n')}`);
    // Deleted ones are in a list on the start page (review M38-08).
    for (let i = 0; i < DELETED; i++) { put(N + 100 + i, `Deleted ${i}`, words.repeat(500)); personal.records.remove(`page-${String(N + 100 + i).padStart(6, '0')}`); }
    put(N + 10, 'Formulas', Array.from({ length: 2_000 }, (_, i) => `Term ${i}: $\\frac{a_{${i}}}{b} + \\sum_{k=1}^{n} x_k^2$`).join('\n\n'));
  });
  await core.updateSettings({ onboarded: true });
  core.close();
  const { app, page } = await launch(dir);
  try {
    await page.evaluate(() => {
      const g = globalThis as unknown as { __keys: number[]; __busy: number[] };
      g.__keys = []; g.__busy = [];
      // From the key until the next picture of the window was handed on.
      window.addEventListener('keydown', () => { const at = performance.now(); requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => { g.__keys.push(Math.round(performance.now() - at)); }; c.port2.postMessage(0); }); }, true);
      new PerformanceObserver((l) => { for (const e of l.getEntries()) g.__busy.push(e.duration); }).observe({ type: 'longtask' });
    });
    /** The keys, one after another when the window rests, and what they cost. */
    const measure = async (act: () => Promise<unknown>) => {
      await page.evaluate(() => { const g = globalThis as unknown as { __keys: number[]; __busy: number[] }; g.__keys = []; g.__busy = []; });
      const at = Date.now();
      await act();
      const ms = Date.now() - at;
      await page.waitForTimeout(1_500);
      return page.evaluate((ms) => { const g = globalThis as unknown as { __keys: number[]; __busy: number[] }; const k = [...g.__keys].sort((a, b) => a - b); return { wholeMs: ms, keys: k.length, medianKeyMs: k[k.length >> 1] ?? 0, worstKeyMs: k.at(-1) ?? 0, longestBusyMs: Math.round(Math.max(0, ...g.__busy)) }; }, ms);
    };
    const type = async (text: string, wait = 150) => { for (const c of text) { await page.keyboard.press(c === ' ' ? 'Space' : c); await page.waitForTimeout(wait); } };
    const out: Record<string, unknown> = { pages: N, deleted: DELETED };
    out.openStartPage = await measure(async () => { await page.getByRole('navigation').getByRole('button', { name: 'Wiki', exact: true }).click(); await expect(page.getByRole('table')).toBeVisible({ timeout: 120_000 }); });
    await page.getByLabel('Search pages').focus();
    out.searchKeys = await measure(() => type('concept 77'));
    out.openPage = await measure(async () => { await page.getByRole('table').getByRole('button', { name: 'Concept 77', exact: true }).click(); await expect(page.getByLabel('Page title')).toHaveValue('Concept 77'); });
    await page.getByLabel('Markdown source').focus();
    out.editorKeys = await measure(() => type('some more words'));
    // With a pause after each key long enough that it is saved: the next key meets the answer of the core.
    out.editorKeysWithPauses = await measure(() => type('abcdefgh', 1_200));
    out.titlesAfterBrackets = await measure(() => type('[[conc'));
    await page.keyboard.press('Escape');
    await page.getByRole('navigation').getByRole('button', { name: 'Wiki', exact: true }).click();
    await page.getByLabel('Search pages').fill('Formulas');
    out.openFormulas = await measure(async () => { await page.getByRole('table').getByRole('button', { name: 'Formulas', exact: true }).click(); await expect(page.locator('.katex').first()).toBeVisible({ timeout: 60_000 }); });
    out.formulasDrawnAtOnce = await page.locator('.katex').count();
    await page.getByLabel('Markdown source').focus();
    out.keysBesideFormulas = await measure(() => type('abcdef'));
    const to = path.join(appDir, 'test-results', 'perf');
    fs.mkdirSync(to, { recursive: true });
    fs.writeFileSync(path.join(to, `wiki-${N}.json`), JSON.stringify(out, null, 1));
  } finally {
    await app.close();
    removeDir(dir);
  }
});
