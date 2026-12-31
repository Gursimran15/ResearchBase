/// <reference types="node" />
// The window sizes the master plan names (section 13), in both themes, with the example as content: nothing is cut off
// or lies beside the window, and no serious accessibility violation. A display scale makes the window smaller in the
// page's own units: 1920×1080 at 150 % is 1280×720, 1366×768 at 125 % is 1093×614. Below the window's usual smallest
// size (960 × 600), the windows a 1024 × 768 screen gives at 150 and 175 % (683 × 470, 585 × 400; R6-5b-04).
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';

let dataDir: string;
let app: ElectronApplication;
let page: Page;
test.beforeEach(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir, { RB_HIDDEN: '0' }));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

const SIZES = [[585, 400], [683, 470], [960, 600], [1093, 614], [1180, 900], [1280, 720], [1366, 768], [1440, 900], [1536, 864], [1920, 1080], [2560, 1440]] as const;
const PICTURES = process.env.RB_TEST_PICTURES;
const AXE = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

/** Controls and headings that a person cannot see whole: beside the window, or beside a part that does not scroll. */
const cutOff = () => page.evaluate(() => {
  const out: string[] = [];
  if (document.documentElement.scrollWidth > innerWidth) out.push(`the page is ${document.documentElement.scrollWidth} wide`);
  for (const el of document.querySelectorAll<HTMLElement>('button, select, input, textarea, h1, h2, h3, [role=tab]')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || el.closest('.sr-only, svg') || getComputedStyle(el).visibility === 'hidden') continue;
    let left = 0, right = innerWidth;
    let reachable = false;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const how = getComputedStyle(p).overflowX;
      if (how === 'visible') continue;
      const b = p.getBoundingClientRect();
      if ((how === 'auto' || how === 'scroll') && p.scrollWidth > p.clientWidth) { reachable = true; break; }
      left = Math.max(left, b.left);
      right = Math.min(right, b.right);
    }
    if (!reachable && (r.left < left - 1 || r.right > right + 1)) out.push(`${el.tagName.toLowerCase()} “${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 50)}” ${Math.round(r.left)}–${Math.round(r.right)} of ${Math.round(left)}–${Math.round(right)}`);
  }
  return out;
});

test('every screen fits every window size in both themes (master plan 13, TC-UX-02)', async () => {
  test.setTimeout(600_000);
  await page.getByRole('button', { name: 'Look at an example' }).click();
  await expect(page.getByText('The example is here')).toBeVisible({ timeout: 60_000 });
  const nav = (name: string) => async () => { await page.keyboard.press('ControlOrMeta+K'); await page.keyboard.type(`Go to ${name}`); await page.keyboard.press('Enter'); await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0); };
  const tab = (name: RegExp) => async () => {
    await nav('Projects')();
    await page.getByRole('main').getByText('Example: shared notebooks', { exact: true }).first().click();
    await page.getByRole('tab', { name }).click();
  };
  const screens: [string, () => Promise<void>][] = [
    ...['Home', 'Library', 'Projects', 'Discover', 'Wiki', 'Ideas', 'Reading group', 'Shared with me', 'Sync and storage', 'Settings'].map((n): [string, () => Promise<void>] => [n.toLowerCase().replaceAll(' ', '-'), nav(n)]),
    ['project', tab(/^Overview/)],
    ['project-papers', tab(/^Papers/)],
    ['graph', async () => { await tab(/^Graph/)(); await expect(page.locator('[data-edge-kind="cites"]')).toHaveCount(6); }],
    ['idea', async () => { await nav('Ideas')(); await page.getByRole('main').getByText('Let the waiting time follow the size of the group').first().click(); }],
    ['reader', async () => { await nav('Home')(); await page.getByRole('button', { name: /^Resume Waiting Pays/ }).click(); await expect(page.locator('.textLayer').first()).toContainText('Invented example', { timeout: 30_000 }); }],
  ];
  const problems: string[] = [];
  for (const theme of ['Light', 'Dark']) {
    await nav('Settings')();
    await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: theme }).click();
    for (const [name, go] of screens) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await go();
      for (const [width, height] of SIZES) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))));
        const label = `${name} ${theme.toLowerCase()} ${width}×${height}`;
        problems.push(...(await cutOff()).map((x) => `${label}: ${x}`));
        if (PICTURES) await page.screenshot({ path: path.join(PICTURES, `size-${name}-${theme.toLowerCase()}-${width}.png`) });
      }
      // At the largest size, where the loop ends, and at the smallest, where things are closest and some are folded away.
      for (const [width, height] of [SIZES[SIZES.length - 1]!, SIZES[0]]) {
      await page.setViewportSize({ width, height });
      if (!(await page.evaluate(() => 'axe' in globalThis))) await page.evaluate(AXE);
      const found = await page.evaluate(async () => {
        const r = await (globalThis as unknown as { axe: { run: (d: Document, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } }).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
        return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`);
      });
      problems.push(...found.map((x) => `${name} ${theme.toLowerCase()} ${width}×${height}: ${x}`));
      }
    }
  }
  expect(problems, problems.join('\n')).toEqual([]);
});
