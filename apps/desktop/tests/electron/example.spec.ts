/// <reference types="node" />
// The example workspace on the real core, offline (REQ-REL-03, TC-PKG-01). Everything in it is invented.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';

let dataDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});
const picture = async (name: string) => { if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `example-${name}.png`) }); };
const main = () => page.getByRole('main');

test('a new library shows an example on request, its project, graph and a paper open, and it goes again; the licences are there', async () => {
  await picture('home-empty');
  await page.getByRole('button', { name: 'Look at an example' }).click();
  await expect(page.getByText('its papers, authors and numbers do not exist')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('The example is here')).toBeVisible({ timeout: 60_000 });
  await picture('home');
  await page.getByRole('button', { name: 'Open the example project' }).click();
  await expect(main().getByText('Waiting Pays: Batching Changes in Offline Notebooks').first()).toBeVisible();
  await picture('project');
  await page.getByRole('tab', { name: /^Graph/ }).click();
  await expect(page.locator('[data-edge-kind="cites"]')).toHaveCount(6);
  await picture('graph');
  await page.getByRole('navigation').getByRole('button', { name: /^Home/ }).click();
  await page.getByRole('button', { name: 'Resume Waiting Pays: Batching Changes in Offline Notebooks' }).click();
  // Set in Helvetica and Times, which the file does not bring: the reader's own fonts draw it.
  await expect(page.locator('.textLayer').first()).toContainText('Invented example, made for ResearchBase', { timeout: 30_000 });
  await expect(page.getByText('Waiting saves requests and does no harm.', { exact: false }).first()).toBeAttached();
  await expect(page.locator('.reader-footer')).toContainText('Page 1 of 2');
  await picture('reader');

  await page.getByRole('navigation').getByRole('button', { name: /^Home/ }).click();
  await page.getByRole('button', { name: 'Remove the example' }).click();
  await picture('remove');
  await page.getByRole('dialog').getByRole('button', { name: 'Remove the example' }).click();
  await expect(page.getByRole('button', { name: 'Look at an example' })).toBeVisible();
  await page.getByRole('navigation').getByRole('button', { name: /^Settings/ }).click();
  await page.getByRole('button', { name: 'About' }).click();
  await expect(page.getByRole('button', { name: 'Look at an example' })).toBeVisible();
  await page.getByRole('button', { name: 'Licences' }).click();
  await expect(page.getByLabel('Licence texts')).toContainText('SIL OPEN FONT LICENSE');
  await picture('licences');
});
