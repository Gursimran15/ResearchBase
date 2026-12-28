/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

// U-14: Trash as a person uses it, by mouse and by keyboard, and what is on the disk afterwards.
let dataDir: string;
let app: ElectronApplication;
let page: Page;
const NAMES = ['Alpha caches', 'Bravo queues', 'Charlie trees'];
const rows = () => page.locator('tr[data-id]');
/** The stored PDF files. */
const files = () => (fs.readdirSync(dataDir, { recursive: true }) as string[]).filter((f) => /[\\/][0-9a-f]{64}$/.test(f)).length;

test.beforeAll(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const from = path.join(dataDir, 'in');
  fs.mkdirSync(from);
  const paths = NAMES.map((n) => { const f = path.join(from, `${n}.pdf`); fs.writeFileSync(f, syntheticPdf([[n, 'Abstract', `Synthetic text about ${n}.`]], { title: n })); return f; });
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

const chooseAll = async () => { await rows().first().click(); await rows().first().focus(); await page.keyboard.press('ControlOrMeta+a'); };
const toTrash = () => page.getByRole('button', { name: 'Move to Trash' }).click();

test('a removal is taken back with Undo and with Ctrl+Z', async () => {
  await chooseAll();
  await toTrash();
  await expect(rows()).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rows()).toHaveCount(3);
  await chooseAll();
  await toTrash();
  await expect(rows()).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(rows()).toHaveCount(3);
});

test('Trash is found by another word; some are restored, the rest deleted for good, and their files leave the disk', async () => {
  expect(files()).toBe(3);
  await chooseAll();
  await toTrash();
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('bin');
  await page.keyboard.press('Enter');
  const trash = page.getByRole('table', { name: 'Trash' });
  await expect(trash.locator('tbody tr')).toHaveCount(3);
  await trash.getByRole('checkbox', { name: `Select “${NAMES[0]}”` }).check();
  await page.getByRole('button', { name: 'Restore 1 paper' }).click();
  await expect(trash.locator('tbody tr')).toHaveCount(2);

  await page.getByRole('button', { name: 'Empty Trash…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete for good' });
  await expect(dialog).toContainText('2 papers');
  await expect(dialog).toContainText('2 files');
  // Enter answers with the harmless one.
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(trash.locator('tbody tr')).toHaveCount(2);
  await page.getByRole('button', { name: 'Empty Trash…' }).click();
  await page.getByRole('button', { name: 'Delete 2 papers for good' }).click();
  await expect(page.getByText('Trash is empty')).toBeVisible();
  await expect.poll(files).toBe(1);
  await page.getByRole('button', { name: /^All papers/ }).first().click();
  await expect(rows()).toHaveCount(1);
  await expect(rows().first()).toContainText(NAMES[0]!);
});
