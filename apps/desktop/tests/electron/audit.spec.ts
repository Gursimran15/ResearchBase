/// <reference types="node" />
// The usability audit of Run 5 (M6, acceptance G-1 and G-4): every area, every section of Settings, the reader with its
// marking tools, and the dialogs a person meets first, in light and dark, at 1280 × 720 on a display at 150 % (the
// window a 1920 × 1080 screen gives at that scale, drawn at that scale by Chromium itself), and at 1280 × 720 at 100 %.
// Each is scanned by axe-core (WCAG 2.1 A and AA; serious and critical fail) and photographed for
// docs/evidence/RUN5_UX_AUDIT.md. The content is the built-in example, which is synthetic. Nothing reaches the network.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { appDir, axeViolations, launch, removeDir, tempData } from './launch';
import { installRedaction, KEYLIKE_SOURCE, privateMarkers, shownInClear } from '../../tutorials/privacy';

const OUT = process.env.RB_TEST_PICTURES ?? path.join(appDir, 'test-results', 'run5-audit');
const AREAS = ['Home', 'Library', 'Projects', 'Discover', 'Wiki', 'Ideas', 'Reading group', 'Shared with me', 'Sync and storage', 'Help'];
const SECTIONS = ['Appearance', 'AI and privacy', 'AI applications', 'Members and permissions', 'Devices', 'Zotero and Microsoft', 'Discovery services', 'Backup and restore', 'Diagnostics', 'About'];
// Demonstration is a section of the demonstration build only.

let dataDir: string;
let app: ElectronApplication;
let page: Page;
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

for (const scale of [1.5, 1]) {
  test(`every screen at 1280 × 720 on a display at ${scale * 100} %, light and dark: no serious accessibility violation, nothing beside the window (Run 5 G-1, G-4)`, async () => {
    test.setTimeout(600_000);
    dataDir = tempData();
    // Shown: axe's colour checks need painted pixels.
    ({ app, page } = await launch(dataDir, { RB_HIDDEN: '0' }, undefined, [`--force-device-scale-factor=${scale}`]));
    fs.mkdirSync(OUT, { recursive: true });
    const markers = privateMarkers();
    await page.evaluate(installRedaction, { markers, keySource: KEYLIKE_SOURCE });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const problems: string[] = [];
    const tag = `${scale * 100}`;
    const look = async (name: string) => {
      await page.evaluate(() => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))));
      problems.push(...(await axeViolations(page)).map((v) => `${name} at ${tag} %: ${v}`));
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (wide > 0) problems.push(`${name} at ${tag} %: the page is ${wide} px wider than the window`);
      // The pictures of the audit: both themes at 150 %, the one a 1920 × 1080 screen shows. This computer's names (the
      // data folder is in the home folder) are blurred as in the tutorials, and a picture with one in clear is refused.
      if (scale === 1.5) {
        const clear = await page.evaluate(shownInClear, { blurred: [], markers, keySource: KEYLIKE_SOURCE });
        if (clear) problems.push(`${name}: ${clear}`);
        else await page.screenshot({ path: path.join(OUT, `${name}.png`) });
      }
    };
    const main = page.getByRole('main');
    const goTo = async (name: string) => {
      await page.keyboard.press('ControlOrMeta+K');
      await page.keyboard.type(`Go to ${name}`);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();
      await expect(main).toHaveAttribute('aria-label', new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    };

    // The window itself is sized, in the display's own units: Playwright's viewport would draw the page at 100 %.
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.unmaximize(); w.setContentSize(1280, 720); });
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([1280, 720]);
    expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1280, 720, scale]);
    await expect(page.getByRole('dialog', { name: /Welcome to ResearchBase/ })).toBeVisible();
    await look('light-welcome');
    await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
    await page.getByRole('button', { name: 'Look at an example' }).click();
    await expect(page.getByText('The example is here')).toBeVisible({ timeout: 60_000 });
    // It closes by itself after a few seconds; the pictures are taken sooner.
    await page.getByRole('status').filter({ hasText: 'The example is here' }).getByRole('button', { name: 'Dismiss' }).click();

    for (const theme of ['Light', 'Dark']) {
      const t = theme.toLowerCase();
      await goTo('Settings');
      await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: theme }).click();
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(t);
      for (const area of AREAS) {
        await goTo(area);
        await look(`${t}-${area.toLowerCase().replaceAll(' ', '-')}`);
      }
      // The guides' index is read whole, not beside a scroll bar (UX-04).
      expect(await page.locator('.help-side').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
      await goTo('Settings');
      for (const s of SECTIONS) {
        await main.getByRole('button', { name: s, exact: true }).click();
        await look(`${t}-settings-${s.toLowerCase().replaceAll(' ', '-')}`);
      }
      // A project of the example, and its graph.
      await goTo('Projects');
      await main.getByText('Example: shared notebooks', { exact: true }).first().click();
      // AI is off in a new library: the project says so, as the status bar does, with its own rule in the title (UX-03).
      const chip = main.locator('.page-header').getByText(/^AI/);
      await expect(chip).toHaveText('AI off');
      await expect(chip).toHaveAttribute('title', /^This project's AI rule: cloud, ask each time\. AI is turned off/);
      await look(`${t}-project`);
      await page.getByRole('tab', { name: /^Graph/ }).click();
      await look(`${t}-project-graph`);
      // The reader, with the eraser on (REQ-RDR-12) and the paper's Undo and Redo (REQ-RDR-13).
      await goTo('Home');
      await page.getByRole('button', { name: /^Resume Waiting Pays/ }).click();
      await expect(page.locator('.textLayer').first()).toContainText('Invented example', { timeout: 30_000 });
      // Nothing is shared with AI applications in a new library, and the reader says so (G-3).
      await expect(page.getByTestId('ai-reach')).toHaveText('Not shared with AI applications');
      // Every item of the reader's footer on one line (UX-02): none taller than a line of its text.
      expect(await page.locator('.reader-footer > *').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height > 2 * parseFloat(getComputedStyle(e).fontSize) + 2).map((e) => e.textContent))).toEqual([]);
      await look(`${t}-reader`);
      await page.getByRole('toolbar', { name: 'Marking tools' }).getByRole('button', { name: 'Eraser' }).click();
      await expect(page.getByRole('toolbar', { name: 'Marking tools' }).getByRole('button', { name: 'Eraser' })).toHaveAttribute('aria-pressed', 'true');
      await look(`${t}-reader-eraser`);
      await page.keyboard.press('Escape');
      await page.keyboard.press('ControlOrMeta+W');
      // The command palette and the keyboard shortcuts.
      await page.keyboard.press('ControlOrMeta+K');
      await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
      await look(`${t}-command-palette`);
      await page.keyboard.press('Escape');
      await goTo('Library');
      await main.click({ position: { x: 5, y: 5 } });
      await page.keyboard.press('?');
      await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
      await look(`${t}-keyboard-shortcuts`);
      await page.keyboard.press('Escape');
    }
    expect(errors, errors.join('\n')).toEqual([]);
    expect(problems, problems.join('\n')).toEqual([]);
  });
}
