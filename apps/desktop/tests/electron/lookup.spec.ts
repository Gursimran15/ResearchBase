/// <reference types="node" />
// Add by DOI or arXiv ID in the application (REQ-LIB-02, D-54), without contacting any service: these tests never
// press Look up with a valid identifier while the setting allows it. The lookup itself is tested in the core with a
// recording fake network (packages/core/src/service/lookup.test.ts).
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, removeDir, tempData } from './launch';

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

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value?: unknown; error?: { message: string } }> } };
type Reply = { value?: unknown; error?: { message: string } };
const raw = (p: Page, m: string, a: unknown[] = []): Promise<Reply> => p.evaluate(async ([mm, aa]) => (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[]).then((r): Reply => r, (e: Error): Reply => ({ error: { message: e.message } })), [m, a] as const);

test('says what would be sent and where, refuses text that is no identifier, and sends nothing when turned off in Settings (REQ-LIB-02, D-54)', async () => {
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const snap = (await raw(page, 'getSnapshot')).value as { capabilities: { identifierLookup: boolean }; settings: { identifierLookup: boolean } };
  expect(snap.capabilities.identifierLookup).toBe(true);
  expect(snap.settings.identifierLookup).toBe(true);
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.getByRole('button', { name: 'Add by DOI or arXiv ID' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add by DOI or arXiv ID' });
  const input = dialog.getByLabel('DOI, arXiv ID or address');
  await input.fill('https://doi.org/10.1234/abc');
  await expect(dialog.getByRole('note')).toContainText('Look up sends only 10.1234/abc to Crossref (api.crossref.org) and, only if Crossref does not know it, doi.org, nothing else from your library.');
  await input.fill('arXiv:2301.01234v2');
  await expect(dialog.getByRole('note')).toContainText('to arXiv (export.arxiv.org)');
  await input.fill('spectral methods');
  await expect(dialog.getByRole('button', { name: 'Look up' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  // Turned off in Settings: the dialog says so and the core refuses before sending anything.
  await page.getByRole('navigation').getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Discovery services' }).click();
  // The box shows the stored setting, so it changes once the core has saved it.
  await page.getByLabel('Allow looking up DOIs and arXiv identifiers').click();
  await expect.poll(async () => ((await raw(page, 'getSnapshot')).value as typeof snap).settings.identifierLookup).toBe(false);
  await expect(page.getByLabel('Allow looking up DOIs and arXiv identifiers')).not.toBeChecked();
  expect((await raw(page, 'lookupIdentifier', ['10.1234/abc'])).error?.message).toMatch(/turned off/);
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.getByRole('button', { name: 'Add by DOI or arXiv ID' }).first().click();
  await dialog.getByLabel('DOI, arXiv ID or address').fill('10.1234/abc');
  await expect(dialog.getByText(/turned off in Settings/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Look up' })).toBeDisabled();
});
