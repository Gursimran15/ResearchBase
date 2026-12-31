/// <reference types="node" />
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { launch, removeDir, tempData } from './launch';
import { fitWindow } from '../../electron/windowSize';

// Help that scrolls (Run 6 M6, REQ-UX-11, TC-UX-13; the owner's rc.5 evaluation: "Help content is cut off and cannot be
// scrolled"). Every pane of Help is moved by the wheel and by the keys a person uses, never by the application's own
// scrollIntoView (the earlier help.spec.ts passed because a script can scroll a pane whose overflow is hidden, which a
// person cannot). Window sizes are set natively in the display's own units, so the scale is Chromium's own (audit.spec.ts).
//
// The sizes (R6-5-03): five screens at 100 %, then at 125, 150 and 175 % the size of a 1920 × 1080 and a 1366 × 768
// screen, and smaller windows those screens really give, less the taskbar and the frame (work areas), down to a
// 1024 × 768 screen at 150 and 175 %, the narrowest.
//
// The display (R6-5-08): Windows fits a window to its screen, so every size here needs a display at least that large
// in physical pixels plus the frame (1920 × 1080 at 100 % needs a larger one). On a smaller display the size poll fails
// loudly, never falsely. The release workflow does not run this spec by default.
const AT_100: [number, number][] = [[1024, 768], [1024, 690], [1280, 720], [1366, 768], [1440, 900], [1920, 1080]];
const SCALED: Record<string, [number, number][]> = {
  '1.25': [[1536, 864], [1093, 614], [1093, 520]],
  '1.5': [[1280, 720], [911, 512], [911, 420], [683, 470]],
  '1.75': [[1097, 617], [780, 439], [780, 350], [585, 400]],
};
const CASES: [number, [number, number][]][] = [[1, AT_100], ...Object.entries(SCALED).map(([s, sizes]) => [Number(s), sizes] as [number, [number, number][]])];

let dataDir: string;
let app: ElectronApplication;
let page: Page;
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

const settle = () => page.evaluate(() => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))));
const metrics = (pane: Locator) => pane.evaluate((el) => ({ top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight }));

/** Turns the wheel over the pane until it stops moving; returns how far it moved. */
async function wheelToEnd(pane: Locator, dy = 600): Promise<number> {
  const box = (await pane.boundingBox())!;
  await page.mouse.move(box.x + Math.min(box.width / 2, 120), box.y + Math.min(box.height / 2, 120));
  const start = (await metrics(pane)).top;
  // A wheel's scroll is animated: the pane counts as stopped only when three turns in a row, each waited out, move nothing.
  let last = -1;
  let still = 0;
  for (let i = 0; i < 600 && still < 3; i++) {
    await page.mouse.wheel(0, dy);
    await settle();
    await page.waitForTimeout(60);
    const now = (await metrics(pane)).top;
    still = now === last ? still + 1 : 0;
    last = now;
  }
  return (await metrics(pane)).top - start;
}

async function atBottom(pane: Locator) {
  const m = await metrics(pane);
  expect(m.height - m.client - m.top, `the pane can still move ${m.height - m.client - m.top} px`).toBeLessThanOrEqual(2);
}

for (const [scale, sizes] of CASES) {
  test(`Help scrolls by wheel and keys at ${scale * 100} % (${sizes.map(([w, h]) => `${w} × ${h}`).join(', ')})`, async () => {
    test.setTimeout(300_000);
    dataDir = tempData();
    ({ app, page } = await launch(dataDir, {}, undefined, [`--force-device-scale-factor=${scale}`]));
    // The window main.ts made fits the work area at this scale, and so does its smallest size (R6-5-05). At a fractional
    // scale Electron rounds a size in the display's units, so one unit over is that rounding.
    const made = await app.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      return { size: win.getSize(), min: win.getMinimumSize(), work: screen.getPrimaryDisplay().workAreaSize };
    });
    expect(made.size[0]!, 'the window\u2019s width').toBeLessThanOrEqual(made.work.width + 1);
    expect(made.size[1]!, 'the window\u2019s height').toBeLessThanOrEqual(made.work.height + 1);
    expect(made.min[0]!, 'the smallest width').toBeLessThanOrEqual(made.work.width + 1);
    expect(made.min[1]!, 'the smallest height').toBeLessThanOrEqual(made.work.height + 1);
    await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
    const main = page.getByRole('main');
    await page.keyboard.press('F1');
    await expect(main.getByRole('heading', { name: 'Using ResearchBase', level: 1 })).toBeVisible();
    const text = main.getByRole('region', { name: 'Guide text' });
    const nav = main.getByRole('navigation', { name: 'Guides' });

    for (const [w, h] of sizes) {
      const at = `${w} × ${h} at ${scale * 100} %`;
      // The smallest size the application gives a screen whose work area is this size (electron/windowSize.ts).
      const { min } = fitWindow({ width: w, height: h });
      await app.evaluate(({ BrowserWindow }, [cw, ch, mw, mh]) => { const win = BrowserWindow.getAllWindows()[0]!; win.unmaximize(); win.setMinimumSize(mw!, mh!); win.setContentSize(cw!, ch!); }, [w, h, min.width, min.height]);
      // At a fractional scale the window is a whole number of the display's pixels, so the page may be a pixel or two off.
      await expect.poll(async () => { const [iw, ih] = await page.evaluate(() => [innerWidth, innerHeight]); return Math.abs(iw! - w) <= 2 && Math.abs(ih! - h) <= 2; }, { message: at }).toBe(true);
      expect(await page.evaluate(() => devicePixelRatio)).toBe(scale);

      // The longest guide, from its top: the wheel reaches its last paragraph.
      await nav.getByRole('button', { name: 'Using ResearchBase' }).click();
      await expect(text).toBeVisible();
      await text.evaluate((el) => el.scrollTo({ top: 0 }));
      expect(await wheelToEnd(text), `${at}: the wheel moved the guide`).toBeGreaterThan(0);
      await atBottom(text);
      const lastBlock = text.locator('section').last().locator(':scope > *').last().locator(':scope > *').last();
      await expect(lastBlock, `${at}: the guide's last paragraph`).toBeInViewport();

      // Keys: the pane takes the focus by Tab or a click, and Home, Page Down, Page Up and End move it.
      await text.focus();
      await page.keyboard.press('Home');
      await expect.poll(async () => (await metrics(text)).top, { message: `${at}: Home` }).toBe(0);
      await page.keyboard.press('PageDown');
      await expect.poll(async () => (await metrics(text)).top, { message: `${at}: Page Down` }).toBeGreaterThan(0);
      const afterDown = (await metrics(text)).top;
      expect(afterDown).toBeGreaterThan(0);
      await page.keyboard.press('End');
      await expect.poll(async () => { const m = await metrics(text); return m.height - m.client - m.top; }, { message: `${at}: End` }).toBeLessThanOrEqual(2);
      // Page Up from the end moves up, but not to the top (R6-5-02).
      const atEnd = (await metrics(text)).top;
      await page.keyboard.press('PageUp');
      await expect.poll(async () => (await metrics(text)).top, { message: `${at}: Page Up` }).toBeLessThan(atEnd);
      expect((await metrics(text)).top, `${at}: Page Up moved one page, not to the top`).toBeGreaterThan(0);

      // The other long guides reach their end as well.
      for (const guide of ['When something does not work', 'Running a research group']) {
        const button = nav.getByRole('button', { name: guide, exact: true });
        if (!(await button.count())) continue;
        await button.click();
        await text.evaluate((el) => el.scrollTo({ top: 0 }));
        await wheelToEnd(text);
        await atBottom(text);
      }

      // The index of a guide, opened to its sections: the wheel reaches its last entry.
      await nav.getByRole('button', { name: 'Using ResearchBase' }).click();
      await nav.evaluate((el) => el.scrollTo({ top: 0 }));
      await wheelToEnd(nav);
      await atBottom(nav);
      await expect(nav.getByRole('button').last(), `${at}: the index's last entry`).toBeInViewport();

      // Search results: many places, the last reached by the wheel and opened.
      await nav.getByRole('searchbox', { name: 'Search the guides' }).fill('the');
      await expect(text.getByRole('status')).toContainText('places found');
      await text.evaluate((el) => el.scrollTo({ top: 0 }));
      await wheelToEnd(text);
      await atBottom(text);
      // The last place found is in view (in a pane lower than its snippet, its title button may lie just above).
      await expect(text.locator('.help-hit').last(), `${at}: the last place found`).toBeInViewport();
      await nav.getByRole('searchbox', { name: 'Search the guides' }).fill('');

      // The dialogs Help's header opens scroll to their end and can be closed (R6-5-08).
      for (const name of ['Tours', 'Keyboard shortcuts']) {
        await main.getByRole('button', { name, exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog, `${at}: ${name}`).toBeVisible();
        const body = dialog.locator('.dialog-body');
        await body.evaluate((el) => el.scrollTo({ top: 0 }));
        if ((await metrics(body)).height > (await metrics(body)).client) await wheelToEnd(body);
        await atBottom(body);
        await expect(body.locator(':scope > *').last(), `${at}: the end of ${name}`).toBeInViewport();
        await page.keyboard.press('Escape');
        await expect(dialog, `${at}: ${name} closed`).toHaveCount(0);
      }

      // Every control of the header stays in the window.
      for (const name of ['Tours', 'Keyboard shortcuts']) await expect(main.getByRole('button', { name, exact: true }), `${at}: ${name}`).toBeInViewport({ ratio: 1 });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(wide, `${at}: nothing beside the window`).toBeLessThanOrEqual(0);
      // The document cannot widen any more (R6-5-03), so the panes themselves are checked (R6-5b-04): the guide's text
      // and the list of guides end inside the window, and Help's two panes fit side by side.
      for (const [what, pane] of [['the guide', text], ['the list of guides', nav]] as const) {
        const right = await pane.evaluate((el) => el.getBoundingClientRect().right);
        expect(right, `${at}: ${what} ends inside the window`).toBeLessThanOrEqual(await page.evaluate(() => innerWidth) + 0.5);
      }
      const split = await text.evaluate((el) => { const s = el.closest('.split')!; return s.scrollWidth - s.clientWidth; });
      expect(split, `${at}: Help's panes fit side by side`).toBeLessThanOrEqual(0);
      // The status bar's fixed items read whole; only the sync state and the name give way (R6-5b-03).
      const ai = page.locator('.statusbar').getByRole('button', { name: /^AI/ });
      const cut = await ai.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(cut, `${at}: the AI mode reads whole`).toBeLessThanOrEqual(0);
      await expect(ai, `${at}: the AI mode in the window`).toBeInViewport({ ratio: 1 });
      // Keyboard focus in the status bar draws its ring inside the item, which the bar does not cut (R6-5b-02).
      await ai.focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      // Chromium snaps outline lengths to device pixels (2 CSS pixels are 1.6 at 125 %), so the rule checked is that the
      // ring lies wholly inside the item: a negative offset at least as large as its width.
      const ring = await ai.evaluate((el) => ({ visible: el.matches(':focus-visible'), offset: parseFloat(getComputedStyle(el).outlineOffset), width: parseFloat(getComputedStyle(el).outlineWidth) }));
      expect(ring.visible, `${at}: the AI item shows keyboard focus`).toBe(true);
      expect(ring.width, `${at}: the ring has a width`).toBeGreaterThan(0);
      expect(-ring.offset, `${at}: the ring lies inside the item`).toBeGreaterThanOrEqual(ring.width);
      // Pictures for a person to look at, when asked for; a window that cannot be captured (the packaged test build) skips them.
      if (process.env.RB_SHOT_DIR) await page.locator('.statusbar').screenshot({ path: `${process.env.RB_SHOT_DIR}/statusbar-focus-${at.replace(/[^0-9a-z]+/gi, '-')}.png`, timeout: 5_000 }).catch((e: Error) => console.log(`[picture skipped] ${e.message.split('\n')[0]}`));
    }
  });
}
