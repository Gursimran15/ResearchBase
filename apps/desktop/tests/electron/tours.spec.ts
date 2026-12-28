import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { launch, removeDir, tempData } from './launch';
import { TOURS } from '../../src/tours/tours';
import type { Target } from '../../src/tours/find';

// ADR 0053 §4, in the built application: every tour is started from Help › Tours and walked to its end with *Show me*,
// and at every step Playwright's own getByRole finds the control the window's lookup points at. The library has only the
// example's made-up papers. No network.
let dataDir: string;
let app: ElectronApplication;
let page: Page;
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = (m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const);

/** A tour's target as Playwright finds it. */
function locate(t: Target): Locator {
  const base: Page | Locator = t.within ? locate(t.within) : page;
  const all = base.getByRole(t.role, t.name === undefined ? {} : { name: t.name, exact: true });
  return all.nth(t.index ?? 0);
}

test.beforeAll(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
  await call('completeOnboarding', ['local']);
  await call('addExample');
});
test.afterAll(async () => {
  await app?.close();
  removeDir(dataDir);
});

test('the first visit to the library offers its tour, without taking the focus (ADR 0053 §3)', async () => {
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  const offer = page.getByRole('region', { name: 'Tour offer' });
  await expect(offer).toBeVisible();
  expect(await offer.evaluate((el) => el.contains(document.activeElement))).toBe(false);
  await offer.getByRole('button', { name: 'Not now' }).click();
  await expect(offer).toHaveCount(0);
});

for (const tour of TOURS) {
  test(`the tour “${tour.title}” runs to its end, Playwright finding every target (TC-UX-10)`, async () => {
    await page.getByRole('button', { name: 'Help', exact: true }).click();
    await page.getByRole('button', { name: 'Tours', exact: true }).click();
    await page.getByRole('button', { name: `Start the tour: ${tour.title}` }).click();
    const panel = page.getByRole('region', { name: tour.title });
    await expect(panel).toBeFocused();
    for (const [n, step] of tour.steps.entries()) {
      const where = `${tour.id}, step ${n + 1}`;
      await expect(panel.getByText(`Step ${n + 1} of ${tour.steps.length}`), where).toBeVisible();
      if (step.target) await expect(locate(step.target), `${where}: Playwright finds the target`).toBeVisible();
      if (step.show) {
        await expect(panel.getByRole('button', { name: 'Show me' })).toBeEnabled();
        await panel.getByRole('button', { name: 'Show me' }).click();
      }
      if (n === tour.steps.length - 1) {
        await panel.getByRole('button', { name: 'Finish' }).click();
        break;
      }
      const after = panel.getByText(`Step ${n + 2} of ${tour.steps.length}`);
      // A condition that came true after the step began moves the tour on by itself (ADR 0053 §2); otherwise Next.
      const moved = step.until ? await after.waitFor({ timeout: 3_000 }).then(() => true, () => false) : false;
      if (!moved) {
        await expect(panel.getByRole('button', { name: 'Next' }), where).toBeEnabled();
        await panel.getByRole('button', { name: 'Next' }).click();
      }
      await expect(after, where).toBeVisible();
    }
    await expect(panel).toHaveCount(0);
  });
}

test('the tours taken are kept, and Help › Tours says so', async () => {
  await page.getByRole('button', { name: 'Help', exact: true }).click();
  await page.getByRole('button', { name: 'Tours', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Tours' });
  await expect(dialog.getByText('taken', { exact: true })).toHaveCount(TOURS.length);
  await dialog.getByRole('button', { name: 'Close' }).click();
});
