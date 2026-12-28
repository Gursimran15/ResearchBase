/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { appDir, launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

/**
 * The interface on the real core (TC-UX-01 to TC-UX-03): credits and their links, every area in both themes at two
 * window sizes with an accessibility scan, and use by keyboard alone. The browser tests (tests/e2e) check the same on
 * the demonstration; these run the application itself, with its content security policy and its own data.
 */
let dataDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  dataDir = tempData();
  // Shown, not hidden: Chromium stops painting hidden windows after a while, and screenshots and axe's colour checks
  // need frames.
  ({ app, page } = await launch(dataDir, { RB_HIDDEN: '0' }));
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false)).toBe(true);
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

const AREAS = ['Home', 'Library', 'Projects', 'Discover', 'Wiki', 'Ideas', 'Reading group', 'Shared with me', 'Sync and storage', 'Settings'];

/** Opens an area by keyboard: the command palette (Ctrl+K), its name, Enter. */
async function goByKeyboard(p: Page, area: string) {
  await p.keyboard.press('ControlOrMeta+K');
  const box = p.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox');
  await expect(box).toBeFocused();
  await p.keyboard.type(`Go to ${area}`);
  await p.keyboard.press('Enter');
  await expect(p.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0);
}

async function importPaper(p: Page, title: string) {
  const file = path.join(dataDir, `${title}.pdf`);
  fs.writeFileSync(file, syntheticPdf([[title, 'Spectral methods for graph partitioning.'], ['Second page', 'More text.']]));
  await p.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await p.getByRole('button', { name: 'Import', exact: true }).click();
  await p.getByRole('menuitem', { name: 'Import PDFs…' }).click();
  await p.getByTestId('import-input').setInputFiles(file);
  await p.getByRole('button', { name: 'Import 1' }).click();
  await expect(p.getByRole('row').filter({ hasText: title }).first()).toBeVisible({ timeout: 30_000 });
}

/**
 * axe-core put into the window through the test inspector (Playwright's AxeBuilder opens a second page, which
 * Electron refuses). It runs in the page, so it sees what the person sees, under the application's policy.
 */
const AXE_SOURCE = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
interface AxeResult { violations: { id: string; impact: string | null; help: string; nodes: { target: string[] }[] }[] }

/** Serious and critical violations of the WCAG 2.1 A and AA rules axe-core checks. */
async function scan(p: Page, label: string): Promise<string[]> {
  if (!(await p.evaluate(() => 'axe' in globalThis))) await p.evaluate(AXE_SOURCE);
  const r = await p.evaluate(() =>
    (globalThis as unknown as { axe: { run: (ctx: Document, o: unknown) => Promise<unknown> } }).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } }),
  ) as AxeResult;
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${label}: ${v.id} (${v.impact}) ${v.help}\n  ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join('\n  ')}`);
}

test('the footer and About credit Paperbraid and Scholaris; their links ask first and open only those addresses (TC-UX-01)', async () => {
  await app.evaluate(() => {
    const g = globalThis as unknown as { __asked: string[]; __opened: string[]; __rbExternalHooks: unknown };
    g.__asked = [];
    g.__opened = [];
    g.__rbExternalHooks = {
      confirm: async (url: string) => { g.__asked.push(url); return true; },
      open: async (url: string) => { g.__opened.push(url); },
    };
  });
  const foot = page.locator('.rail-foot');
  await expect(foot).toHaveText('Inspired by Paperbraid and Scholaris');
  await foot.getByRole('link', { name: 'Paperbraid' }).click();
  await foot.getByRole('link', { name: 'Scholaris' }).click();
  const seen = () => app.evaluate(() => { const g = globalThis as unknown as { __asked: string[]; __opened: string[] }; return { asked: g.__asked, opened: g.__opened }; });
  await expect.poll(seen).toEqual({ asked: ['https://github.com/HongyuHe/Paperbraid', 'https://scholaris.study/'], opened: ['https://github.com/HongyuHe/Paperbraid', 'https://scholaris.study/'] });
  // The window itself never left the application.
  expect(page.url()).toMatch(/^app:\/\/rb\//);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

  await goByKeyboard(page, 'Settings');
  await page.getByRole('button', { name: 'About', exact: true }).click();
  const about = page.getByRole('region', { name: 'About' });
  await expect(about).toContainText('Inspired by Paperbraid and Scholaris. No code or assets are copied from either.');
  await expect(about.getByRole('link', { name: 'Paperbraid' })).toHaveAttribute('href', 'https://github.com/HongyuHe/Paperbraid');
  await expect(about.getByRole('link', { name: 'Scholaris' })).toHaveAttribute('href', 'https://scholaris.study/');
  // The reader's credits: the guided reading method, and the libraries this build ships.
  await expect(about).toContainText('S. Keshav, “How to Read a Paper”');
  await expect(about).toContainText('PDF.js (Apache 2.0)');
  await expect(about).toContainText('Electron (MIT)');
  await expect(about).toContainText('Application build');
});

test('every area renders in light and dark at two window sizes, with no serious accessibility violation (TC-UX-02, TC-UX-03)', async () => {
  test.setTimeout(300_000);
  const out = path.join(appDir, 'test-results', 'electron-ux');
  fs.mkdirSync(out, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await importPaper(page, 'Spectral graph partitioning');

  const problems: string[] = [];
  const backgrounds: Record<string, string> = {};
  for (const theme of ['Light', 'Dark'] as const) {
    await goByKeyboard(page, 'Settings');
    await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: theme }).click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme.toLowerCase());
    backgrounds[theme] = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 700 }]) {
      await page.setViewportSize(size);
      for (const area of AREAS) {
        await goByKeyboard(page, area);
        // The area scanned is the one named (review M15-06): a palette miss would scan another screen.
        await expect(page.getByRole('main')).toHaveAttribute('aria-label', new RegExp(area.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        await expect(page.locator('.rail')).toBeVisible();
        await page.waitForTimeout(150);
        const name = `${theme.toLowerCase()}-${size.width}-${area.toLowerCase().replace(/\s+/g, '-')}`;
        await page.screenshot({ path: path.join(out, `${name}.png`) });
        problems.push(...(await scan(page, name)));
      }
      // The reader with a real PDF page.
      await goByKeyboard(page, 'Library');
      await page.getByRole('row').filter({ hasText: 'Spectral graph partitioning' }).first().dblclick();
      await expect(page.locator('.pdf-pages canvas').first()).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(300);
      const name = `${theme.toLowerCase()}-${size.width}-reader`;
      await page.screenshot({ path: path.join(out, `${name}.png`) });
      problems.push(...(await scan(page, name)));
      // The assistant open beside the paper (ADR 0051 §7).
      await page.keyboard.press('ControlOrMeta+Shift+A');
      await expect(page.getByRole('complementary', { name: 'Assistant' })).toBeVisible();
      await page.screenshot({ path: path.join(out, `${name}-assistant.png`) });
      problems.push(...(await scan(page, `${name}-assistant`)));
      await page.keyboard.press('ControlOrMeta+Shift+A');
      await page.keyboard.press('ControlOrMeta+W');
    }
  }
  // The assistant with a model set up, so that its question, the paper's chip and the live region are scanned too
  // (review R4-M7-05). A model on this computer by its address only: nothing is asked of it while the panel is shown.
  await page.evaluate(async () => {
    const rb = (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean }> } }).rb;
    await rb.call('setAiProvider', [{ kind: 'local', endpoint: 'http://127.0.0.1:9/v1', model: 'scan-model', room: 8_000 }, undefined]);
    await rb.call('updateSettings', [{ aiEnabled: true }]);
  });
  await goByKeyboard(page, 'Library');
  await page.getByRole('row').filter({ hasText: 'Spectral graph partitioning' }).first().dblclick();
  await expect(page.locator('.pdf-pages canvas').first()).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('ControlOrMeta+Shift+A');
  const panel = page.getByRole('complementary', { name: 'Assistant' });
  await expect(panel.getByLabel('Your question about this paper')).toBeFocused();
  await expect(panel.getByTestId('assistant-where')).toHaveText(/^It goes to this computer, scan-model/);
  await page.screenshot({ path: path.join(out, 'dark-1024-reader-assistant-with-model.png') });
  problems.push(...(await scan(page, 'reader-assistant-with-model')));
  expect(backgrounds.Light).not.toBe(backgrounds.Dark);
  expect(errors, errors.join('\n')).toEqual([]);
  expect(problems, problems.join('\n')).toEqual([]);
});

test('the main areas and commands are reachable by keyboard alone, and every focus stop is named (TC-UX-03)', async () => {
  await importPaper(page, 'Keyboard paper');
  await page.mouse.move(0, 0);
  // Area shortcuts (Ctrl+1 to Ctrl+8, Ctrl+, for Settings).
  const shortcuts: [string, RegExp][] = [
    ['ControlOrMeta+1', /Home/], ['ControlOrMeta+2', /Library/], ['ControlOrMeta+3', /Projects/], ['ControlOrMeta+4', /Discover/], ['ControlOrMeta+5', /Wiki/],
    ['ControlOrMeta+6', /Ideas/], ['ControlOrMeta+7', /Reading group/], ['ControlOrMeta+8', /Shared with me/], ['ControlOrMeta+Comma', /Settings/],
  ];
  for (const [key, label] of shortcuts) {
    await page.keyboard.press(key);
    await expect(page.getByRole('main')).toHaveAttribute('aria-label', label);
  }
  // Tab moves through the rail and into the page; every stop has a name a screen reader can say, and none traps focus.
  await page.keyboard.press('ControlOrMeta+2');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const stops: { name: string; inRail: boolean; inMain: boolean; inStatus: boolean; lost: boolean }[] = [];
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press('Tab');
    stops.push(await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const label = el.getAttribute('aria-label') ?? (el.getAttribute('aria-labelledby') ? document.getElementById(el.getAttribute('aria-labelledby')!)?.textContent : null);
      const own = (label ?? el.textContent ?? '').trim() || el.getAttribute('title') || (el as HTMLInputElement).placeholder || (el.id ? document.querySelector(`label[for="${el.id}"]`)?.textContent : '') || '';
      return {
        name: `${el.tagName.toLowerCase()} ${own}`.trim(), inRail: !!el.closest('.rail'), inMain: !!el.closest('main'), inStatus: !!el.closest('.statusbar'),
        lost: el === document.body || el === document.documentElement,
      };
    }));
  }
  fs.mkdirSync(path.join(appDir, 'test-results', 'electron-ux'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'test-results', 'electron-ux', 'tab-stops.json'), JSON.stringify(stops, null, 1));
  const unnamed = stops.filter((s) => !/\s\S/.test(s.name));
  expect(unnamed, JSON.stringify(stops, null, 1)).toEqual([]);
  // Focus is never lost to the page itself, and it passes the page, the status bar and the rail (review M15-06).
  expect(stops.filter((s) => s.lost)).toEqual([]);
  expect([stops.some((s) => s.inMain), stops.some((s) => s.inStatus), stops.some((s) => s.inRail)]).toEqual([true, true, true]);
  // It wraps: the sequence comes back to its first stop and repeats, so no part holds focus (no trap).
  const names = stops.map((s) => s.name);
  const cycle = names.findIndex((n, i) => i > 0 && n === names[0] && names.slice(i, i + 5).join('|') === names.slice(0, 5).join('|'));
  expect(cycle, JSON.stringify(names, null, 1)).toBeGreaterThan(0);
  const visited = stops.slice(0, cycle);
  expect([visited.some((s) => s.inMain), visited.some((s) => s.inStatus), visited.some((s) => s.inRail)]).toEqual([true, true, true]);
  // A paper opens from the keyboard: the palette finds it by title.
  await page.keyboard.press('ControlOrMeta+K');
  await page.keyboard.type('Keyboard paper');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Reading mode' })).toBeVisible({ timeout: 30_000 });
  // Escape closes a dialog and returns focus to the page.
  await page.keyboard.press('ControlOrMeta+K');
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0);
});
