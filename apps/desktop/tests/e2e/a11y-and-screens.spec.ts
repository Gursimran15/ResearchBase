import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { freshStart, goArea } from './helpers';

/**
 * Accessibility scan (WCAG 2.1 A/AA rules in axe-core) and screenshots of every
 * area in light and dark themes. Screenshots go to test-results/screens for
 * visual review; they are evidence, not golden images.
 */

const AREAS = ['Home', 'Library', 'Projects', 'Discover', 'Wiki', 'Ideas', 'Reading group', 'Shared with me', 'Sync and storage', 'Settings'];

async function scan(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const text = bad.map((v) => `${label}: ${v.id} (${v.impact}) ${v.help}\n  ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join('\n  ')}`).join('\n');
  return text;
}

for (const theme of ['light', 'dark'] as const) {
  test(`every area renders without errors, passes axe and is captured (${theme})`, async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await freshStart(page, { theme });
    const problems: string[] = [];
    for (const a of AREAS) {
      await goArea(page, a);
      await expect(page.getByRole('main')).toBeVisible();
      await page.waitForTimeout(200);
      await page.screenshot({ path: `test-results/screens/${theme}-${a.toLowerCase().replace(/ /g, '-')}.png` });
      const s = await scan(page, a);
      if (s) problems.push(s);
    }
    await goArea(page, 'Home');
    await page.getByRole('button', { name: /Resume/ }).nth(1).click();
    await expect(page.locator('.doc-page').first()).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test-results/screens/${theme}-reader-lattice.png` });
    const s = await scan(page, 'Reader');
    if (s) problems.push(s);
    for (const mode of ['pass1', 'pass3', 'critical']) {
      await page.locator('select.mode-select').selectOption(mode);
      await page.waitForTimeout(200);
      await page.screenshot({ path: `test-results/screens/${theme}-reader-${mode}.png` });
    }
    expect(errors, errors.join('\n')).toEqual([]);
    expect(problems, problems.join('\n')).toEqual([]);
  });
}

test('flex callouts keep their text together', async ({ page }) => {
  await freshStart(page);
  const broken: string[] = [];
  for (const a of AREAS) {
    await goArea(page, a);
    await page.waitForTimeout(150);
    const found = await page.evaluate(() =>
      [...document.querySelectorAll('.callout')]
        .filter((el) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 0))
        .map((el) => (el.textContent ?? '').slice(0, 60)),
    );
    broken.push(...found.map((f) => `${a}: ${f}`));
  }
  expect(broken).toEqual([]);
});
