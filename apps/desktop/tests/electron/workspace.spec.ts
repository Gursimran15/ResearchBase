/// <reference types="node" />
// Folders, project deletion and saved searches through the interface on the real core (REQ-WS-01, REQ-WS-05,
// TC-LIB-02; review M14-09), with a restart in between to show what the core stored.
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
type Snap = { works: { work: { id: string; title: string } }[]; projects: { id: string; name: string }[]; collections: { id: string; name: string; parentId: string | null }[]; memberships: { workId: string; projectId: string; collectionId: string | null }[]; savedSearches: { name: string }[]; workspaces: { id: string; kind: string }[] };
const snap = async (p: Page) => (await call(p, 'getSnapshot')) as Snap;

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

async function importPapers(p: Page, titles: string[]) {
  const files = titles.map((t) => {
    const f = path.join(dataDir, `${t}.pdf`);
    fs.writeFileSync(f, syntheticPdf([[t, 'Body.']], { title: t }));
    return f;
  });
  await p.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await p.getByRole('button', { name: 'Import', exact: true }).click();
  await p.getByRole('menuitem', { name: 'Import PDFs…' }).click();
  await p.getByTestId('import-input').setInputFiles(files);
  await p.getByRole('button', { name: `Import ${titles.length}` }).click();
  await expect.poll(async () => (await snap(p)).works.length, { timeout: 30_000 }).toBe(titles.length);
}

test('renames, moves and deletes folders and deletes a project through the interface; no paper is lost (TC-LIB-02)', async () => {
  test.setTimeout(120_000);
  await importPapers(page, ['Folder paper one', 'Folder paper two']);
  const s = await snap(page);
  const ws = s.workspaces.find((w) => w.kind === 'personal')!.id;
  const projectId = (await call(page, 'createProject', [{ workspaceId: ws, name: 'Folder project', description: '', visibility: 'private' }])) as string;
  const alpha = (await call(page, 'createCollection', [projectId, null, 'Alpha'])) as string;
  const beta = (await call(page, 'createCollection', [projectId, alpha, 'Beta'])) as string;
  const gamma = (await call(page, 'createCollection', [projectId, null, 'Gamma'])) as string;
  const [one, two] = s.works.map((w) => w.work.id) as [string, string];
  await call(page, 'addToProject', [[one], projectId, beta]);
  await call(page, 'addToProject', [[two], projectId, alpha]);

  await goByPalette(page, 'Folder project');
  await page.getByRole('tab', { name: /^Papers/ }).click();
  const folders = page.getByRole('complementary', { name: 'Folders' });
  const action = async (folder: string, item: string) => {
    await folders.getByRole('button', { name: new RegExp(`^${folder}`) }).first().click();
    await page.getByRole('button', { name: `Actions for folder ${folder}` }).click();
    await page.getByRole('menuitem', { name: item }).click();
  };
  // Rename Beta by Enter.
  await action('Beta', 'Rename…');
  const rename = page.getByRole('dialog', { name: 'Rename Beta' });
  await rename.getByLabel('Folder name').fill('Methods');
  await rename.getByLabel('Folder name').press('Enter');
  await expect(rename).toBeHidden();
  // Move Alpha into Gamma: the choices are paths, and Alpha's own branch is not offered.
  await action('Alpha', 'Move…');
  const move = page.getByRole('dialog', { name: 'Move Alpha' });
  const options = await move.getByLabel('Move into').locator('option').allTextContents();
  // The project's own default folder, Papers, is offered too.
  expect(options.sort()).toEqual(['Gamma', 'Papers', 'The top of the project']);
  await move.getByLabel('Move into').selectOption(gamma);
  await move.getByRole('button', { name: 'Move' }).click();
  await expect(move).toBeHidden();
  // Delete Alpha: its papers go to Gamma.
  await action('Alpha', 'Delete…');
  const del = page.getByRole('dialog', { name: 'Delete Alpha?' });
  await expect(del).toContainText('Alpha and the 1 folder inside it are deleted. No paper is deleted: its 2 papers stay in the project, in Gamma.');
  await del.getByRole('button', { name: 'Delete folder' }).click();
  await expect(del).toBeHidden();

  // What the core stored, after a restart.
  await app!.close();
  app = null;
  ({ app, page } = await launch(dataDir));
  await expect.poll(async () => (await snap(page))?.works?.length ?? 0, { timeout: 15_000 }).toBe(2);
  let after = await snap(page);
  expect(after.collections.map((c) => c.name).sort()).toEqual(['Gamma', 'Papers']);
  expect(after.memberships.filter((m) => m.projectId === projectId).map((m) => m.collectionId)).toEqual([gamma, gamma]);

  // Delete the project from its settings: both papers stay in the library.
  await goByPalette(page, 'Folder project');
  await page.getByRole('tab', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Delete project…' }).click();
  const delProject = page.getByRole('dialog', { name: 'Delete Folder project?' });
  await expect(delProject).toContainText('No paper is deleted: all 2 papers stay in your library.');
  await delProject.getByRole('button', { name: 'Delete project' }).click();
  await expect(delProject).toBeHidden();
  after = await snap(page);
  expect(after.projects.some((p) => p.id === projectId)).toBe(false);
  expect(after.works.map((w) => w.work.title).sort()).toEqual(['Folder paper one', 'Folder paper two']);
  // No tab is left on the deleted project.
  await expect(page.getByRole('tab', { name: 'Folder project' })).toHaveCount(0);
});

test('saves a search, applies it after a restart, explains a year it cannot save, and deletes it after asking (REQ-WS-05)', async () => {
  test.setTimeout(120_000);
  await importPapers(page, ['Spectral saved paper', 'Unrelated paper']);
  const search = page.getByRole('searchbox', { name: 'Search library' });
  await search.fill('spectral');
  await expect(page.getByRole('row').filter({ hasText: 'Unrelated paper' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Save search' }).click();
  const save = page.getByRole('dialog', { name: 'Save search' });
  await save.getByLabel('Name').fill('Spectral');
  await save.getByRole('button', { name: 'Save' }).click();
  await expect(save).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: 'Spectral' })).toBeVisible();

  // A year beyond what a saved search holds: the person reads why.
  await search.fill('');
  await page.getByRole('button', { name: /^Filters/ }).click();
  await page.getByLabel('Year from').fill('9999');
  await page.getByRole('button', { name: 'Save search' }).click();
  const far = page.getByRole('dialog', { name: 'Save search' });
  await far.getByLabel('Name').fill('Far');
  await far.getByRole('button', { name: 'Save' }).click();
  await expect(far.getByRole('alert')).toBeVisible();
  await expect(far.getByRole('alert')).not.toContainText('saveSearch[0]');
  await far.getByRole('button', { name: 'Cancel' }).click();
  await page.getByLabel('Year from').fill('');

  await app!.close();
  app = null;
  ({ app, page } = await launch(dataDir));
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  const tree = page.getByRole('navigation', { name: 'Collections' });
  await tree.getByRole('button', { name: 'Spectral', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search library' })).toHaveValue('spectral');
  await expect(page.getByRole('row').filter({ hasText: 'Spectral saved paper' }).first()).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Unrelated paper' })).toHaveCount(0);

  await tree.getByRole('button', { name: 'Delete saved search Spectral' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete Spectral?' });
  await confirm.getByRole('button', { name: 'Delete saved search' }).click();
  await expect(confirm).toBeHidden();
  const after = await snap(page);
  expect(after.savedSearches).toEqual([]);
  expect(after.works).toHaveLength(2);
});
