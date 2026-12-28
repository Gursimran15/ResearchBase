// Adding a PDF as a new version of a paper through the application (REQ-LIB-08, TC-LIB-07): the reader's Files tab
// takes a file from this computer, the paper gains a version labelled in order, the same file again is reported and
// not added, and another paper's PDF is refused.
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

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
type Snap = { works: { work: { id: string; title: string }; versions: { version: { label: string; kind: string } }[] }[]; notices: { text: string }[] };
const snapshot = (p: Page) => p.evaluate(async () => (await (globalThis as unknown as Rb).rb.call('getSnapshot', [])).value) as Promise<Snap>;

test('adds a new version from the Files tab, reports the same file again, and refuses another paper’s PDF', async () => {
  const write = (name: string, title: string, body: string) => {
    const f = path.join(dataDir, name);
    fs.writeFileSync(f, syntheticPdf([[title, body]]));
    return f;
  };
  const original = write('Spectral.pdf', 'Spectral partitioning', 'First submission.');
  const revised = write('Spectral revised.pdf', 'Spectral partitioning', 'Camera-ready text.');
  const other = write('Other.pdf', 'An unrelated paper', 'Something else.');

  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  // One file at a time, so each paper's title is read from the snapshot rather than assumed.
  const importOne = async (file: string, count: number) => {
    await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Import PDFs…' }).click();
    await page.getByTestId('import-input').setInputFiles(file);
    await page.getByRole('button', { name: 'Import 1' }).click();
    await expect.poll(async () => (await snapshot(page)).works.length, { timeout: 30_000 }).toBe(count);
  };
  await importOne(original, 1);
  const title = (await snapshot(page)).works[0]!.work.title;
  await importOne(other, 2);
  const otherTitle = (await snapshot(page)).works.find((w) => w.work.title !== title)!.work.title;

  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('row').filter({ hasText: title }).first().dblclick();
  await page.getByRole('tab', { name: 'Files' }).click();
  const input = page.getByTestId('version-input');
  await expect(page.getByRole('button', { name: /Add a new version/ })).toBeVisible();

  await input.setInputFiles(revised);
  const versionsOf = async () => (await snapshot(page)).works.find((w) => w.work.title === title)!.versions.map((v) => v.version.label);
  await expect.poll(versionsOf, { timeout: 30_000 }).toEqual(['Original', 'Version 2']);
  await expect(page.getByText('Spectral revised.pdf added as a new version.', { exact: false })).toBeVisible();

  // The same file again: reported, nothing added.
  await input.setInputFiles(revised);
  await expect(page.getByText('Spectral revised.pdf is already a version of this paper.', { exact: false })).toBeVisible();
  expect(await versionsOf()).toEqual(['Original', 'Version 2']);

  // Another paper's PDF: refused, nothing added to either paper.
  await input.setInputFiles(other);
  await expect(page.getByText(/is already the PDF of/).first()).toBeVisible();
  expect(await versionsOf()).toEqual(['Original', 'Version 2']);
  const others = (await snapshot(page)).works.find((w) => w.work.title === otherTitle)!;
  expect(others.versions).toHaveLength(1);
});
