/// <reference types="node" />
// The application with the core's network refused (REQ-GEN-02, TC-OFF-01). The renderer can reach only app://rb
// (main.ts), and the core's every connection goes through its gateway (packages/core/src/net/gateway.ts; the
// dependency rule in packages/core/src/dependencyRules.test.ts keeps it the only path), whose fetch a test seam of the
// unpacked build makes fail at once (RB_TEST_OFFLINE). That is not a computer without a network: there, connections
// fail by DNS errors and time-outs instead (review M14-06). Before anything that would go online is asked, the test
// reads the core's log to make sure the seam is on, so no request can reach Crossref (K-62). A packaged build ignores
// the seam; the second test shows that.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, packagedExe, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

let dataDir: string;
let app: ElectronApplication | null;
let page: Page;
const SEAM_LINE = 'every network connection is refused for this test run';
/** The other seam: a stand-in for the services (discovery.spec.ts). Where both are set, as here, the refusal wins. */
const STAND_IN_LINE = 'the services outside are answered by a stand-in on this computer for this test run';

test.beforeEach(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir, { RB_TEST_OFFLINE: '1', RB_TEST_SERVICES_PORT: '45999' }));
});

test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value?: unknown; error?: { message: string } }> } };
type Reply = { value?: unknown; error?: { message: string } };
const raw = (p: Page, m: string, a: unknown[] = []): Promise<Reply> => p.evaluate(async ([mm, aa]) => (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[]).then((r): Reply => r, (e: Error): Reply => ({ error: { message: e.message } })), [m, a] as const);
type Snap = {
  works: { work: { id: string; title: string } }[];
  projects: { id: string; name: string }[];
  collections: { id: string; name: string; projectId: string }[];
  savedSearches: { name: string }[];
  wikiPages: { title: string }[];
  workspaces: { id: string; kind: string }[];
};
const snapshot = async (p: Page) => (await raw(p, 'getSnapshot')).value as Snap;
const logText = () => {
  const f = path.join(dataDir, 'logs', 'researchbase.log');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
};
const ok = async (p: Page, m: string, a: unknown[] = []) => {
  const r = await raw(p, m, a);
  expect(r.error, `${m}: ${r.error?.message}`).toBeUndefined();
  return r.value;
};

test('the personal library works with the core’s network refused, also after a restart, and the identifier lookup says it cannot reach Crossref (TC-OFF-01, unpacked build)', async () => {
  test.skip(packagedExe() !== null, 'The offline seam is honoured by an unpacked build only.');
  test.setTimeout(120_000);
  await expect.poll(logText, { timeout: 15_000 }).toContain(SEAM_LINE);
  await expect.poll(logText, { timeout: 15_000 }).toContain(STAND_IN_LINE);

  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  // Import and text extraction, through the interface.
  const file = path.join(dataDir, 'Offline paper.pdf');
  fs.writeFileSync(file, syntheticPdf([['Offline paper', 'Hypergraph partitioning without a network.'], ['Second page', 'More text.']]));
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Import PDFs…' }).click();
  await page.getByTestId('import-input').setInputFiles(file);
  await page.getByRole('button', { name: 'Import 1' }).click();
  await expect.poll(async () => (await snapshot(page)).works.length, { timeout: 30_000 }).toBe(1);
  const workId = (await snapshot(page)).works[0]!.work.id;
  // Full-text search over the PDF's text, also in the Library's search box.
  await expect.poll(async () => ((await raw(page, 'searchIds', ['hypergraph', 20])).value as string[] | undefined) ?? [], { timeout: 30_000 }).toEqual([workId]);
  await page.getByRole('searchbox', { name: 'Search library' }).fill('hypergraph');
  await expect(page.getByRole('row').filter({ hasText: 'Offline paper' }).first()).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search library' }).fill('');
  // A project with a folder, the paper filed there, the folder renamed.
  const personal = (await snapshot(page)).workspaces.find((w) => w.kind === 'personal')!.id;
  const projectId = (await ok(page, 'createProject', [{ workspaceId: personal, name: 'Offline project', description: '', visibility: 'private' }])) as string;
  const folderId = (await ok(page, 'createCollection', [projectId, null, 'Drafts'])) as string;
  await ok(page, 'addToProject', [[workId], projectId, folderId]);
  await ok(page, 'renameCollection', [folderId, 'Offline folder']);
  // A bibliography file imported.
  const bib = '@article{offline2026, title = {A reference read offline}, author = {Test, Ada}, year = {2026}}\n';
  // Bytes are made in the page, as the import dialog sends them.
  const planned = await page.evaluate(async (text) => (globalThis as unknown as Rb).rb.call('planReferences', ['offline.bib', new TextEncoder().encode(text)]), bib);
  expect(planned.error).toBeUndefined();
  await ok(page, 'applyReferences', [(planned.value as { planId: string }).planId, [{ index: 0, action: 'import' }], { projectId: null, collectionId: null }]);
  // A saved search and a wiki page.
  await ok(page, 'saveSearch', [{ name: 'Hypergraphs', filter: { text: 'hypergraph', yearFrom: null, yearTo: null, venue: '', author: '', tagId: '', status: '', file: '', importedFrom: '', projectId: '' } }]);
  await ok(page, 'saveWikiPage', [{ title: 'Offline notes', body: 'Written without a network.', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: personal }]);
  // Reading: open the paper, see its page, switch the reading mode.
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('row').filter({ hasText: 'Offline paper' }).first().dblclick();
  const mode = page.getByRole('combobox', { name: 'Reading mode' });
  await expect(mode).toBeVisible();
  await expect(page.locator('.pdf-pages canvas').first()).toBeVisible({ timeout: 30_000 });
  await mode.selectOption('pass1');
  await expect(mode).toHaveValue('pass1');
  // An export, saved where the person chooses (the main process's save, no network).
  const target = path.join(dataDir, 'chosen', 'offline.bib');
  fs.mkdirSync(path.dirname(target));
  await app!.evaluate((_e, t) => { (globalThis as unknown as { __rbExternalHooks: unknown }).__rbExternalHooks = { savePath: () => t }; }, target);
  await page.keyboard.press('ControlOrMeta+2');
  const row = page.getByRole('row').filter({ hasText: 'Offline paper' }).first();
  await row.getByRole('checkbox').first().check();
  await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /Export BibTeX/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Save .*\.(tex|bib)$/ }).last().click();
  await expect.poll(() => fs.existsSync(target)).toBe(true);
  expect(fs.readFileSync(target, 'utf8')).toContain('Offline paper');
  // A backup.
  await ok(page, 'runBackup');
  // The one online feature asked: refused as unreachable, nothing sent.
  const looked = await raw(page, 'lookupIdentifier', ['10.1234/offline-test']);
  expect(looked.error?.message ?? '').toMatch(/^Crossref could not be reached \(no connection/);
  // The renderer asked for nothing outside the application.
  const blocked = await app!.evaluate(() => (globalThis as { __rbStats?: { blockedRequests: string[] } }).__rbStats?.blockedRequests ?? []);
  expect(blocked).toEqual([]);

  // A restart, still offline: everything is there.
  await app!.close();
  app = null;
  ({ app, page } = await launch(dataDir, { RB_TEST_OFFLINE: '1' }));
  await expect.poll(() => logText().split(SEAM_LINE).length - 1, { timeout: 15_000 }).toBe(2);
  await expect.poll(async () => (await snapshot(page))?.works?.length ?? 0, { timeout: 15_000 }).toBe(2);
  const after = await snapshot(page);
  expect(after.works.map((w) => w.work.title).sort()).toEqual(['A reference read offline', 'Offline paper']);
  expect(after.collections.find((c) => c.id === folderId)?.name).toBe('Offline folder');
  expect(after.savedSearches.map((s) => s.name)).toEqual(['Hypergraphs']);
  expect(after.wikiPages.map((w) => w.title)).toContain('Offline notes');
  expect(((await raw(page, 'searchIds', ['hypergraph', 20])).value as string[])).toEqual([workId]);
});

test('a packaged build ignores the offline seam and the stand-in for services (reviews M14-06, M42-10)', async () => {
  test.skip(packagedExe() === null, 'Only a packaged build is checked here.');
  expect(await app!.evaluate(({ app: a }) => a.isPackaged)).toBe(true);
  await expect(page.getByRole('dialog', { name: /Welcome to ResearchBase/ })).toBeVisible({ timeout: 30_000 });
  // The core is up (the first-start dialog comes from its snapshot) and has written to the log by now.
  await expect.poll(() => logText().length, { timeout: 15_000 }).toBeGreaterThan(0);
  expect(logText()).not.toContain(SEAM_LINE);
  expect(logText()).not.toContain(STAND_IN_LINE);
});
