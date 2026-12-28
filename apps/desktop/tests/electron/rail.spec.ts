/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, removeDir, tempData } from './launch';

/**
 * The collapsed sidebar names its icon buttons on keyboard focus (B-48, review M12-13), in Electron's Chromium:
 * the tip is visible beside the button, outside the sidebar that clips, and is dismissed by Escape and by a pointer.
 */
let dataDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

test('the collapsed sidebar shows the focused button name and shortcut beside it (B-48)', async () => {
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  await page.getByRole('navigation').waitFor();
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  const tip = page.getByTestId('rail-tip');
  // A pointer gives no tip; the native title still shows on hover.
  await expect(tip).toHaveCount(0);

  // Focus the Library button from the keyboard: Tab until it has focus.
  const library = page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true });
  for (let i = 0; i < 40 && !(await library.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(library).toBeFocused();
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText(/^Library \(Ctrl\+\d\)$/);
  const rail = (await page.locator('aside.rail').boundingBox())!;
  const box = (await tip.boundingBox())!;
  const button = (await library.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(rail.x + rail.width); // outside the sidebar, which would clip it
  expect(Math.abs(box.y + box.height / 2 - (button.y + button.height / 2))).toBeLessThan(2); // beside the button
  expect(await tip.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');

  // In forced colours (a Windows contrast theme, emulated) the tip keeps a visible edge (review M17-07).
  await page.emulateMedia({ forcedColors: 'active' });
  const edge = await tip.evaluate((el) => {
    const s = getComputedStyle(el);
    return { width: s.borderTopWidth, color: s.borderTopColor, background: s.backgroundColor };
  });
  expect(edge.width).toBe('1px');
  expect(edge.color).not.toBe('rgba(0, 0, 0, 0)');
  expect(edge.color).not.toBe(edge.background);
  await page.emulateMedia({ forcedColors: 'none' });

  // The next button gets its own tip; Escape dismisses it while focus stays.
  await page.keyboard.press('Tab');
  await expect(tip).toBeVisible();
  await expect(tip).not.toHaveText(/^Library/);
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);

  // Expanded, the labels are visible and no tip is drawn.
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await library.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(tip).toHaveCount(0);
});
