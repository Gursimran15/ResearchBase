/// <reference types="node" />
// Not a video: the website's screenshots (REQ-UX-13), taken from the real application with the invented example data
// the videos use, each in the light and the dark theme. Run with RB_STILLS=1:
//   npx playwright test -c playwright.tutorials.config.ts stills
// It writes PNGs of 1920 × 1080 to release/site-stills/; `node tools/site/build.mjs --stills` makes the site's pictures from them.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { Director, narrator } from '../director';
import { standardSetup } from '../tutorial';
import { appDir } from '../../tests/electron/launch';
import { installRedaction, KEYLIKE_SOURCE, privateMarkers, shownInClear } from '../privacy';

test('stills', async () => {
  test.skip(process.env.RB_STILLS !== '1', 'only with RB_STILLS=1');
  test.setTimeout(10 * 60_000);
  const out = path.join(appDir, 'release', 'site-stills');
  fs.mkdirSync(out, { recursive: true });
  const d = new Director({ id: 'stills', title: 'stills', summary: '', covers: [] });
  const me = await standardSetup(d);
  const p = me.page;
  // As in the videos (privacy.ts): this computer's user name, home folder and name, and key-like text, blurred in every
  // document of the window, and each picture refused if any of them is still shown in clear.
  const redaction = { markers: privateMarkers(), keySource: KEYLIKE_SOURCE, extra: [], blurred: [] };
  await p.addInitScript(installRedaction, redaction);
  await p.evaluate(installRedaction, redaction);
  const picture = async (file: string) => {
    const why = await p.evaluate(shownInClear, { ...redaction, requireRedaction: true });
    if (why) throw new Error(`${file}: ${why}`);
    await p.screenshot({ path: path.join(out, file) });
  };
  const area = (name: string) => p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name, exact: true });
  const shoot = async (name: string) => {
    for (const theme of ['light', 'dark'] as const) {
      await me.call('updateSettings', [{ theme }]);
      await expect(p.locator('html')).toHaveAttribute('data-theme', theme);
      await p.mouse.move(2000, 2000);
      await p.waitForTimeout(700);
      await picture(`${name}-${theme}.png`);
    }
    await me.call('updateSettings', [{ theme: 'light' }]);
  };

  // The library: every paper of the example.
  await area('Library').click();
  await expect(p.getByRole('grid', { name: 'Papers' }).getByRole('row').nth(1)).toBeVisible();
  // The message that the example was added, which is not part of the library.
  await p.getByRole('status').filter({ hasText: 'The example is here' }).getByRole('button').first().click().catch(() => undefined);
  await p.getByText('The example is here', { exact: false }).waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => undefined);
  await shoot('library');

  // The reader: the example's first paper, with marks of three kinds and a note.
  await p.getByRole('grid', { name: 'Papers' }).getByRole('row').filter({ hasText: 'What People Expect' }).first().dblclick();
  await expect(p.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 30_000 });
  const actions = p.getByRole('toolbar', { name: 'Selection actions' });
  // Selects exactly these words, as a person drags across them: the text layer's spans are whole lines.
  const words = async (text: string) => {
    const r = await p.evaluate((s) => {
      for (const el of document.querySelectorAll('[data-pdf-page="1"] .textLayer span')) {
        const node = el.firstChild;
        const at = node?.textContent?.indexOf(s) ?? -1;
        if (!node || at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + s.length);
        const rects = [...range.getClientRects()];
        const a = rects[0]!, b = rects[rects.length - 1]!;
        return { x1: a.left + 1, y1: a.top + a.height / 2, x2: b.right - 1, y2: b.top + b.height / 2 };
      }
      return null;
    }, text);
    if (!r) throw new Error(`not on the page: ${text}`);
    await p.mouse.move(r.x1, r.y1);
    await p.mouse.down();
    await p.mouse.move(r.x2, r.y2, { steps: 20 });
    await p.mouse.up();
    await expect(actions).toBeVisible();
  };
  const mark = async (text: string, kind: string) => {
    await words(text);
    await actions.getByRole('button', { name: `Highlight as ${kind}` }).click();
    await p.waitForTimeout(500);
  };
  await mark('decide what happens when two people change the same', 'Research question');
  await mark('We asked 24 people what they expect.', 'Evidence');
  await mark('Most of them accept a delay.', 'Claim');
  await words('They say little about');
  await actions.getByRole('button', { name: 'Add a note' }).click();
  await p.getByRole('textbox', { name: 'Note on the selection' }).fill('Which studies? Compare with the two from last term.');
  await actions.getByRole('button', { name: 'Save' }).click();
  await p.waitForTimeout(800);
  await p.getByRole('tab', { name: /^Notes/ }).first().click().catch(() => undefined);
  await shoot('reader');

  // The selection's actions, over a passage.
  await words('A conflict that is solved well may go unnoticed');
  await p.waitForTimeout(400);
  for (const theme of ['light', 'dark'] as const) {
    await me.call('updateSettings', [{ theme }]);
    await expect(p.locator('html')).toHaveAttribute('data-theme', theme);
    await p.waitForTimeout(700);
    await picture(`reader-marks-${theme}.png`);
  }
  await me.call('updateSettings', [{ theme: 'light' }]);
  await p.keyboard.press('Escape');

  // The citation graph of the library.
  await area('Graph').click();
  await p.waitForTimeout(2500);
  await shoot('graph');

  // A wiki page of the example.
  await area('Wiki').click();
  await p.getByRole('treeitem', { name: /Example: shared notebooks/ }).first().click().catch(async () => {
    await p.getByText('Example: shared notebooks', { exact: true }).first().click();
  });
  await p.waitForTimeout(1200);
  await shoot('wiki');

  // AI and privacy, as it is at first: off.
  await area('Settings').click();
  await p.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI and privacy', exact: true }).click();
  await p.waitForTimeout(800);
  await shoot('ai');

  // Creating a group in a shared folder.
  await area('Sync and storage').click();
  await p.getByRole('button', { name: 'Create a group in a shared folder' }).click();
  await p.waitForTimeout(1000);
  await shoot('group');

  await d.abandon();
  narrator.stop();
});
