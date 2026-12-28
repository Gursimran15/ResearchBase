// W4's criterion "the result of Look for a model is visible without scrolling in a 900-px window" (Run 4 plan, W4;
// review R4-3-09), measured in the application's own window. The core's network is refused (RB_TEST_OFFLINE, an
// unpacked build only), so the look asks nobody: neither Ollama's nor LM Studio's port on this computer is reached, and
// the answer is the one for a computer where neither runs. The log is read first, so no real request is possible.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, packagedExe, removeDir, tempData } from './launch';

let app: ElectronApplication | undefined;
let page: Page;
let dataDir: string;

const SEAM_LINE = 'every network connection is refused for this test run';
const logText = () => {
  const f = path.join(dataDir, 'logs', 'researchbase.log');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
};

test.beforeEach(async () => {
  test.skip(packagedExe() !== null, 'The offline seam is honoured by an unpacked build only; a packaged build would ask the real ports.');
  dataDir = tempData();
  ({ app, page } = await launch(dataDir, { RB_TEST_OFFLINE: '1' }));
  await expect.poll(logText, { timeout: 15_000 }).toContain(SEAM_LINE);
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  if (dataDir) removeDir(dataDir);
});

/** Whether the element lies wholly inside the window, as it is now. */
async function inView(locator: ReturnType<Page['getByRole']>): Promise<{ top: number; bottom: number; height: number }> {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, height: window.innerHeight };
  });
}

// Each width with an application of its own, so that no answer of an earlier look is on the screen.
for (const width of [960, 1440]) {
  test(`the result of Look for a model is visible without scrolling in a 900-px window, ${width} px wide (W4, review R4-3-09)`, async () => {
    await app!.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setContentSize(w, 900), width);
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, 900]);
    // Settings › AI and privacy, opened as a person opens it: at its top, nothing scrolled.
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('combobox').last().fill('Settings');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'AI and privacy', exact: true }).click();
    const enabled = page.getByRole('checkbox', { name: 'AI features enabled' });
    if (!(await enabled.isChecked())) {
      await enabled.click();
      await expect(enabled).toBeChecked();
    }
    const form = page.getByRole('form', { name: 'Model provider' });
    await form.getByLabel('Where the model runs').selectOption('local');
    const look = form.getByRole('button', { name: 'Look for a model on this computer' });
    // The worst place for it: at the window's lower edge, where a person who scrolled down to it presses it.
    // The container that scrolls it, as the person's wheel would: the nearest that scrolls up and down.
    const scroller = `(el) => { for (let at = el.parentElement; at; at = at.parentElement) { const y = getComputedStyle(at).overflowY; if ((y === 'auto' || y === 'scroll') && at.scrollHeight > at.clientHeight + 1) return at; } return document.scrollingElement; }`;
    const cannot = await look.evaluate((el, f) => {
      const box = (eval(f) as (e: Element) => HTMLElement)(el);
      box.style.scrollBehavior = 'auto';
      const top = box === document.scrollingElement ? 0 : box.getBoundingClientRect().top;
      box.scrollTop += el.getBoundingClientRect().bottom - (top + box.clientHeight);
      // At the top already with the button in the first screen, or at the end with it in the last: it can go no lower.
      return box.scrollTop === 0 || box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
    }, scroller);
    const before = await inView(look);
    if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `ai-look-${width}.png`) });
    expect(before.top, `the button at ${width} px`).toBeGreaterThanOrEqual(0);
    expect(before.bottom, `the button at ${width} px`).toBeLessThanOrEqual(before.height);
    // At the lower edge (below it lies the status bar), unless the page cannot be scrolled to put it there.
    if (!cannot) expect(before.height - before.bottom, `the button at the lower edge at ${width} px`).toBeLessThan(80);
    // Pressed where it is, without Playwright scrolling it: the mouse goes to its place on the screen.
    const box = (await look.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const said = form.getByTestId('look-said');
    await expect(said).toHaveText(/^Neither Ollama nor LM Studio answers on this computer\./);
    // No further scrolling by the person: the answer is wholly in the window.
    await expect.poll(async () => { const r = await inView(said); return r.top >= 0 && r.bottom <= r.height; }, { message: `the answer at ${width} px` }).toBe(true);
    if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `ai-look-${width}-answered.png`) });
    // Nor sideways: the settings fit the window's width (the narrowest is 960 px).
    const sideways = await form.evaluate((el) => {
      // The containers around the form that scroll sideways and have something to scroll.
      for (let at = el.parentElement; at; at = at.parentElement) {
        const x = getComputedStyle(at).overflowX;
        if ((x === 'auto' || x === 'scroll') && at.scrollWidth > at.clientWidth + 1) return { scrollWidth: at.scrollWidth, clientWidth: at.clientWidth, cls: at.className };
      }
      return null;
    });
    expect(sideways, `the settings at ${width} px`).toBeNull();
    // Nothing was asked of the ports of Ollama and LM Studio: the core said the network was refused, and nothing else.
    expect(logText()).toContain(SEAM_LINE);
  });
}
