/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { buildPdf, textBlock } from '../../../../packages/core/src/fixtures/pdf';

// U-02 to U-05, U-25, U-26: what is read from PDFs, checked by hand in one table, as a person does it.
let dataDir: string;
let app: ElectronApplication;
let page: Page;
const PAPERS = [['Sieves of Sand', 'Ada Example and Ben Sample', '10.1234/sand.7'], ['Sieves of Glass', 'Cleo Example', '10.1234/glass.8'], ['Sieves of Clay', 'Windows User', '10.1234/clay.9']] as const;
const rows = () => page.locator('tr[data-id]');
const pdf = ([title, by, doi]: (typeof PAPERS)[number]) => {
  const lines = Array.from({ length: 20 }, () => 'Some text about sieves, long enough to be the body of a page.');
  return buildPdf([{ content: [textBlock('F2', 20, 72, 720, 24, [title]), textBlock('F1', 12, 72, 690, 14, [by === 'Windows User' ? '' : by]), textBlock('F1', 10, 72, 640, 12, ['Abstract', ...lines]), textBlock('F1', 8, 72, 40, 10, [`https://doi.org/${doi}`])].join('\n') }], by === 'Windows User' ? { info: { author: by } } : {});
};

test.beforeAll(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const from = path.join(dataDir, 'in');
  fs.mkdirSync(from);
  const paths = PAPERS.map((p, i) => { const f = path.join(from, `scan ${i + 1}.pdf`); fs.writeFileSync(f, pdf(p)); return f; });
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles(paths);
  await page.getByRole('button', { name: 'Import 3' }).click();
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await expect(rows()).toHaveCount(3);
  await page.keyboard.press('Escape');
});
test.afterAll(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterAll] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

test('the Library says that nobody checked the details, and all are corrected and confirmed in one table', async () => {
  await expect(rows().filter({ hasText: 'Sieves of Sand' })).toContainText('Example');
  await page.getByRole('button', { name: /Check details|Check them/i }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Check the details of 3 papers' });
  await expect(dialog.getByRole('textbox', { name: 'Authors of Sieves of Sand' })).toHaveValue(/Example, Ada\s+Sample, Ben/);
  // Nobody is made up where the page names nobody (U-03).
  await expect(dialog.getByRole('textbox', { name: 'Authors of Sieves of Clay' })).toHaveValue('');
  await dialog.getByRole('textbox', { name: 'Authors of Sieves of Clay' }).fill('Sample, Dora');
  await dialog.getByRole('checkbox', { name: 'Tick all papers on this page' }).check();
  await dialog.getByRole('button', { name: 'Save 3 papers' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(rows().filter({ hasText: 'Sieves of Clay' })).toContainText('Sample');
  await expect(page.getByText(/Nobody has checked the details/)).toHaveCount(0);
});

test('a tag leaves one paper, and is renamed for all', async () => {
  for (const title of ['Sieves of Sand', 'Sieves of Glass']) {
    await rows().filter({ hasText: title }).click();
    await page.getByRole('textbox', { name: 'Add tag' }).fill('sifting');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Remove the tag sifting' })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Remove the tag sifting' }).click();
  await expect(page.getByRole('button', { name: 'Remove the tag sifting' })).toHaveCount(0);
  await rows().filter({ hasText: 'Sieves of Sand' }).click();
  await expect(page.getByRole('button', { name: 'Remove the tag sifting' })).toBeVisible();
  await page.getByRole('button', { name: 'All tags…' }).click();
  await page.getByRole('textbox', { name: 'Name of the tag sifting' }).fill('granular');
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Remove the tag granular' })).toBeVisible();
});

test('a PDF of another paper is taken off and becomes a paper of its own', async () => {
  await rows().filter({ hasText: 'Sieves of Glass' }).click();
  await page.getByRole('button', { name: /Not this paper/ }).click();
  await page.getByRole('dialog', { name: 'Take this PDF off' }).getByRole('button', { name: /Take it off|Take off/ }).click();
  await expect(rows()).toHaveCount(4);
});

test('a workshop paper made with a template keeps the template’s sample values out, and is a conference paper (Run 4 W1)', async () => {
  // A synthetic acmart-like first page: the ACM reference line names the workshop, and the template's samples are still printed.
  const lines = Array.from({ length: 14 }, () => 'Some text about caches, long enough to be the body of a page.');
  const bytes = buildPdf([{ content: [
    textBlock('F2', 20, 72, 720, 24, ['Admission Policies for Synthetic Caches']),
    textBlock('F1', 12, 72, 690, 14, ['Ana Ruiz, Jan Berg and Mei Zhou']),
    textBlock('F1', 10, 72, 650, 12, ['Abstract', ...lines]),
    textBlock('F1', 9, 72, 400, 12, ['ACM Reference Format:', 'Ana Ruiz, Jan Berg, and Mei Zhou. 2026. Admission Policies for Synthetic Caches. In The 25th ACM', "Workshop on Synthetic Networks (SynNets '26), November 17-18, 2026, Example City, Country. ACM, New York, NY, USA, 8 pages.", 'https://doi.org/10.5555/1234567.1']),
    // The fixture's font has no curly quote or en dash: plain ones stand in.
    textBlock('F1', 7, 72, 60, 9, ["Conference acronym 'XX, June 03-05, 2018, Woodstock, NY", '(c) 2018 ACM. ISBN 978-1-4503-XXXX-X/18/06', 'https://doi.org/XXXXXXX.XXXXXXX']),
  ].join('\n') }]);
  const from = path.join(dataDir, 'workshop');
  fs.mkdirSync(from);
  const f = path.join(from, 'paper.pdf');
  fs.writeFileSync(f, bytes);
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.getByRole('button', { name: /^import/i }).first().click();
  const menu = page.getByRole('menuitem', { name: 'Import PDFs…' });
  if (await menu.isVisible().catch(() => false)) await menu.click();
  await page.getByTestId('import-input').setInputFiles([f]);
  await page.getByRole('button', { name: 'Import 1' }).click();
  const row = rows().filter({ hasText: 'Admission Policies for Synthetic Caches' });
  await expect(row).toHaveCount(1, { timeout: 20_000 });
  await row.click();
  const details = page.locator('.details-panel[aria-label="Paper details"]');
  await expect(details).toContainText('Ruiz', { timeout: 20_000 });
  await expect(details).toContainText("The 25th ACM Workshop on Synthetic Networks (SynNets '26)");
  await expect(details).toContainText('2026');
  await expect(details).toContainText('Conference paper');
  await expect(details).not.toContainText('2018');
  await expect(details).not.toContainText('Woodstock');
  await expect(details).not.toContainText('XXXX');
  await expect(details).not.toContainText(/under review|Status not known/i);
  await expect(details).toContainText('doi:10.5555/1234567.1');
});
