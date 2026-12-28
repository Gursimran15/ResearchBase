// Importing a folder with its subfolders through the application (REQ-LIB-01, TC-LIB-01): a real folder on disk is
// chosen in the folder dialog, only its PDFs are listed, "Include subfolders" decides whether nested ones count, and
// the import gives one paper per PDF.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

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

function makeFolder(): string {
  const root = path.join(dataDir, 'Papers');
  fs.mkdirSync(path.join(root, 'Reviews', 'Older'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Top level.pdf'), syntheticPdf([['Top level', 'Body.']]));
  fs.writeFileSync(path.join(root, 'Reviews', 'Nested once.pdf'), syntheticPdf([['Nested once', 'Body.']]));
  fs.writeFileSync(path.join(root, 'Reviews', 'Older', 'Nested twice.PDF'), syntheticPdf([['Nested twice', 'Body.']]));
  fs.writeFileSync(path.join(root, 'Reviews', 'notes.txt'), 'not a PDF');
  return root;
}

async function openFolderDialog(p: Page) {
  await p.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  await p.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await p.getByRole('button', { name: 'Import', exact: true }).click();
  await p.getByRole('menuitem', { name: 'Import a folder…' }).click();
  return p.getByRole('dialog', { name: 'Import a folder' });
}

test('imports every PDF of a folder and its subfolders, and nothing else', async () => {
  const root = makeFolder();
  const dialog = await openFolderDialog(page);
  await page.getByTestId('import-input').setInputFiles(root);
  const list = dialog.getByRole('list', { name: 'Files to import' });
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await expect(list).toContainText('Papers/Reviews/Older/Nested twice.PDF');
  await expect(list).not.toContainText('notes.txt');
  await dialog.getByRole('button', { name: 'Import 3' }).click();
  await expect(dialog).toBeHidden();
  for (const title of ['Top level', 'Nested once', 'Nested twice']) await expect(page.getByRole('row').filter({ hasText: title }).first()).toBeVisible();
});

test('keeps files of one name and size from different folders apart, and lists a file chosen again once (review M13-10)', async () => {
  const root = makeFolder();
  // The same name and the same number of bytes, different content, in two folders chosen one after the other.
  const one = syntheticPdf([['Same name A', 'Body.']], { title: 'Same name A' });
  const two = syntheticPdf([['Same name B', 'Body.']], { title: 'Same name B' });
  expect(one.byteLength).toBe(two.byteLength);
  fs.mkdirSync(path.join(root, 'First'));
  fs.mkdirSync(path.join(root, 'Second'));
  fs.writeFileSync(path.join(root, 'First', 'paper.pdf'), one);
  fs.writeFileSync(path.join(root, 'Second', 'paper.pdf'), two);
  const dialog = await openFolderDialog(page);
  const input = page.getByTestId('import-input');
  const list = dialog.getByRole('list', { name: 'Files to import' });
  await input.setInputFiles(path.join(root, 'First'));
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await input.setInputFiles(path.join(root, 'Second'));
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list).toContainText('First/paper.pdf');
  await expect(list).toContainText('Second/paper.pdf');
  // The second folder chosen again adds nothing.
  await input.setInputFiles(path.join(root, 'Second'));
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await dialog.getByRole('button', { name: 'Import 2' }).click();
  await expect(dialog).toBeHidden();
  for (const title of ['Same name A', 'Same name B']) await expect(page.getByRole('row').filter({ hasText: title }).first()).toBeVisible();
});

test('a choice of files keeps two files of one name and size from different folders apart (review M14-10)', async () => {
  const root = makeFolder();
  const one = syntheticPdf([['Picked A', 'Body.']], { title: 'Picked A' });
  const two = syntheticPdf([['Picked B', 'Body.']], { title: 'Picked B' });
  expect(one.byteLength).toBe(two.byteLength);
  for (const [dir, bytes, when] of [['First', one, 1_700_000_000], ['Second', two, 1_700_086_400]] as const) {
    fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, dir, 'paper.pdf'), bytes);
    fs.utimesSync(path.join(root, dir, 'paper.pdf'), when, when);
  }
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Import PDFs…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import PDFs' });
  const input = page.getByTestId('import-input');
  const list = dialog.getByRole('list', { name: 'Files to import' });
  await input.setInputFiles(path.join(root, 'First', 'paper.pdf'));
  await input.setInputFiles(path.join(root, 'Second', 'paper.pdf'));
  await expect(list.getByRole('listitem')).toHaveCount(2);
  // The same file chosen again adds nothing.
  await input.setInputFiles(path.join(root, 'Second', 'paper.pdf'));
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await dialog.getByRole('button', { name: 'Import 2' }).click();
  await expect(dialog).toBeHidden();
  for (const title of ['Picked A', 'Picked B']) await expect(page.getByRole('row').filter({ hasText: title }).first()).toBeVisible();
});

test('leaves out subfolders when asked', async () => {
  const root = makeFolder();
  const dialog = await openFolderDialog(page);
  await dialog.getByRole('checkbox', { name: 'Include subfolders' }).uncheck();
  await page.getByTestId('import-input').setInputFiles(root);
  const list = dialog.getByRole('list', { name: 'Files to import' });
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).toContainText('Papers/Top level.pdf');
});

test('adds a second choice of files to the first (the chosen files are read before the input is cleared)', async () => {
  const root = makeFolder();
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Import PDFs…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import PDFs' });
  const input = page.getByTestId('import-input');
  await input.setInputFiles(path.join(root, 'Top level.pdf'));
  const list = dialog.getByRole('list', { name: 'Files to import' });
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await input.setInputFiles(path.join(root, 'Reviews', 'Nested once.pdf'));
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(dialog.getByRole('button', { name: 'Import 2' })).toBeEnabled();
});

test('imports PDFs dropped on the dialog, and ignores other dropped files', async () => {
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Import PDFs…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import PDFs' });
  const bytes = Array.from(syntheticPdf([['Dropped paper', 'Body.']]));
  const dataTransfer = await page.evaluateHandle((b) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(b)], 'Dropped paper.pdf', { type: 'application/pdf' }));
    dt.items.add(new File(['plain text'], 'readme.txt', { type: 'text/plain' }));
    return dt;
  }, bytes);
  await dialog.locator('.dropzone').dispatchEvent('drop', { dataTransfer });
  const list = dialog.getByRole('list', { name: 'Files to import' });
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).toContainText('Dropped paper.pdf');
  await dialog.getByRole('button', { name: 'Import 1' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('row').filter({ hasText: 'Dropped paper' }).first()).toBeVisible();
});
