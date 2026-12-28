import { expect, type Page } from '@playwright/test';

/** Starts from a fresh synthetic state with onboarding completed. */
export async function freshStart(page: Page, opts: { onboarded?: boolean; theme?: 'light' | 'dark' } = {}) {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Prototype notice' })).toBeVisible();
  if (opts.onboarded !== false) {
    await page.evaluate(async (theme) => {
      const core = (window as unknown as { __rbCore: { completeOnboarding: (c: unknown) => Promise<void>; updateSettings: (s: unknown) => Promise<void> } }).__rbCore;
      await core.updateSettings({ onboarded: true, ...(theme ? { theme } : {}) });
    }, opts.theme);
  }
}

export async function core<T>(page: Page, fn: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ([f, a]) => {
      const c = (window as unknown as { __rbCore: Record<string, (...x: unknown[]) => unknown> }).__rbCore;
      return (await c[f as string]!(...(a as unknown[]))) as never;
    },
    [fn, args] as const,
  );
}

export async function goArea(page: Page, name: string) {
  await page.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: new RegExp(`^${name}`) }).first().click();
}
