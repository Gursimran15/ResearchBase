/// <reference types="node" />
// Restoring a backup through Settings on the real core (REQ-GEN-10, REQ-DATA-04, TC-REC-01): the core is stopped and
// started again by main, restores before it opens the library, and the window loads again with a notice.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

let dataDir: string;
let app: ElectronApplication | null;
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

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value?: unknown; error?: { message: string } }> } };
const call = async (p: Page, m: string, a: unknown[] = []) => {
  const r = await p.evaluate(async ([mm, aa]) => (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[]), [m, a] as const);
  expect(r.error, `${m}: ${r.error?.message}`).toBeUndefined();
  return r.value;
};
const titles = async (p: Page) => ((await call(p, 'getSnapshot')) as { works: { work: { title: string } }[] }).works.map((w) => w.work.title).sort();

/** Opens something by the command palette, waiting for the palette and the match before choosing it. */
async function goByPalette(p: Page, text: string) {
  await expect(p.getByRole('navigation').getByRole('button', { name: 'Library', exact: true })).toBeVisible({ timeout: 15_000 });
  await p.keyboard.press('ControlOrMeta+K');
  const palette = p.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  await palette.getByRole('combobox').fill(text);
  await expect(palette.getByRole('option').first()).toContainText(text);
  await p.keyboard.press('Enter');
  await expect(palette).toBeHidden();
}

async function importPdf(p: Page, title: string) {
  const f = path.join(dataDir, `${title}.pdf`);
  fs.writeFileSync(f, syntheticPdf([[title, 'Body.']], { title }));
  await p.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await p.getByRole('button', { name: 'Import', exact: true }).click();
  await p.getByRole('menuitem', { name: 'Import PDFs…' }).click();
  await p.getByTestId('import-input').setInputFiles(f);
  await p.getByRole('button', { name: 'Import 1' }).click();
  await expect(p.getByRole('row').filter({ hasText: title }).first()).toBeVisible({ timeout: 30_000 });
}

async function openBackupSettings(p: Page) {
  await goByPalette(p, 'Settings');
  await p.getByRole('button', { name: 'Backup and restore' }).click();
}

test('restores a backup chosen in Settings: the core restarts, the library is as it was, and the replaced one is kept', async () => {
  test.setTimeout(120_000);
  await importPdf(page, 'Before the backup');
  await openBackupSettings(page);
  await page.getByRole('button', { name: 'Back up now' }).click();
  const choice = page.getByRole('group', { name: 'Choose a backup to restore' }).getByRole('radio');
  await expect(choice).toHaveCount(1);
  await expect(choice).toBeChecked();
  await importPdf(page, 'After the backup');
  expect(await titles(page)).toEqual(['After the backup', 'Before the backup']);

  await openBackupSettings(page);
  await page.getByRole('button', { name: 'Restore…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Restore this backup?' });
  await expect(dialog).toContainText('Nothing is deleted');
  await dialog.getByRole('button', { name: 'Restore and restart' }).click();
  // The window loads again on the new core, which restored before opening the library.
  await expect(page.getByText(/Restored the backup of/).first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => titles(page), { timeout: 15_000 }).toEqual(['Before the backup']);
  const stats = await app!.evaluate(() => (globalThis as unknown as { __rbStats: { coreRestarts: number } }).__rbStats);
  expect(stats.coreRestarts).toBe(1);
  // The replaced library is kept whole in the data folder.
  const replaced = path.join(dataDir, 'data', 'replaced');
  expect(fs.readdirSync(replaced)).toHaveLength(1);
  expect(fs.existsSync(path.join(replaced, fs.readdirSync(replaced)[0]!, 'app.db'))).toBe(true);
});

test('a backup damaged after it was written is refused with its reason, and nothing restarts', async () => {
  test.setTimeout(90_000);
  await importPdf(page, 'Only paper');
  await call(page, 'runBackup');
  const backups = path.join(dataDir, 'data', 'backups');
  const name = fs.readdirSync(backups).find((n) => n.startsWith('backup-'))!;
  fs.writeFileSync(path.join(backups, name, 'manifest.json'), '{"format":"other"}');
  await openBackupSettings(page);
  await expect(page.getByRole('group', { name: 'Choose a backup to restore' })).toContainText('cannot be restored');
  await expect(page.getByRole('button', { name: 'Restore…' })).toBeDisabled();
  const r = await page.evaluate(async (n) => (globalThis as unknown as Rb).rb.call('restoreBackup', [n]), name);
  expect(r.error?.message).toMatch(/not a ResearchBase backup/);
  const stats = await app!.evaluate(() => (globalThis as unknown as { __rbStats: { coreRestarts: number; coreExits: number[] } }).__rbStats);
  expect(stats).toMatchObject({ coreRestarts: 0, coreExits: [] });
});
