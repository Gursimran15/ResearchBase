/// <reference types="node" />
// The way back to an earlier version (W12 step 3, docs/drafts/rc3-release.md), tried with a library of the test's own:
// the earlier version makes a library and a backup; this version opens it, changes something and writes what only it
// has (the tours taken, a Crossref address, a key for OpenAlex, a wiki page of one's own, serving to an AI application);
// the earlier version opens it again whole, sees the change, and changes a paper and a setting of its own; this version
// opens it again and finds its own state as it left it (review R4-4-07c); and the earlier version restores its backup. Opt-in: RB_TEST_EARLIER_EXE names the earlier
// version's packaged test build (for rc.3, rc.2 made again from 1c620ea in a temporary copy).
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';

const EARLIER = process.env.RB_TEST_EARLIER_EXE;
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value?: unknown; error?: { message: string } }> } };
interface Snap {
  works: { work: { id: string; title: string } }[];
  projects: { name: string }[];
  workspaces: { id: string; kind: string }[];
  wikiPages?: { title: string; body: string }[];
  settings: { tours?: { done: string[]; declined: string[] }; crossrefMailto?: string; discoveryKeys?: { openalex: boolean }; backupReminder: number | null };
}

let root = '';
let app: ElectronApplication | null = null;
test.afterEach(async () => {
  await app?.close().catch(() => {});
  if (root) removeDir(root);
});

const call = async (p: Page, m: string, a: unknown[] = []) => {
  const r = await p.evaluate(async ([mm, aa]) => (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[]), [m, a] as const);
  expect(r.error, `${m}: ${r.error?.message}`).toBeUndefined();
  return r.value;
};
const library = async (p: Page) => {
  const s = (await call(p, 'getSnapshot')) as Snap;
  return { titles: s.works.map((w) => w.work.title).sort(), projects: s.projects.map((x) => x.name).sort() };
};

test('a library goes to this version and back: the earlier version opens it whole and restores its own backup', async () => {
  test.skip(!EARLIER, 'Opt-in: RB_TEST_EARLIER_EXE names the packaged test build of the version to go back to.');
  test.setTimeout(240_000);
  root = tempData();

  // The earlier version: the example, then a backup.
  let page: Page;
  ({ app, page } = await launch(root, {}, EARLIER));
  // A packaged build names its own version; it must be an earlier one than this (RB_TEST_EARLIER_VERSION, if given).
  const earlier = await app.evaluate(({ app: a }) => a.getVersion());
  test.info().annotations.push({ type: 'earlier version', description: earlier });
  expect(earlier).toMatch(/^\d+\.\d+\.\d+/);
  if (process.env.RB_TEST_EARLIER_VERSION) expect(earlier).toBe(process.env.RB_TEST_EARLIER_VERSION);
  await call(page, 'addExample');
  const made = await library(page);
  expect(made.titles.length).toBeGreaterThan(0);
  await call(page, 'runBackup');
  await app.close();

  // This version opens it, finds it whole, and changes one title.
  ({ app, page } = await launch(root));
  expect(await library(page)).toEqual(made);
  const snap = (await call(page, 'getSnapshot')) as Snap;
  const first = snap.works.find((w) => w.work.title === made.titles[0])!.work;
  await call(page, 'updateWork', [first.id, { title: `${first.title} (changed in the newer version)` }]);
  // What only this version has.
  const personal = snap.workspaces.find((w) => w.kind === 'personal')!.id;
  await call(page, 'updateSettings', [{ tours: { done: ['library'], declined: ['graph'] } }]);
  await call(page, 'setCrossrefMailto', ['reader@example.org']);
  await call(page, 'setDiscoveryKey', ['openalex', 'synthetic-openalex-key-of-a-test-0001']);
  await call(page, 'saveWikiPage', [{ title: 'Notes kept in the newer version', body: 'My own notes, written in the newer version.', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: personal }]);
  await call(page, 'setServing', [true]);
  expect(((await call(page, 'servingState')) as { on: boolean }).on).toBe(true);
  await app.close();

  // The earlier version again: it opens the library, with the change, and changes a paper and a setting of its own.
  ({ app, page } = await launch(root, {}, EARLIER));
  const back = await library(page);
  expect(back.projects).toEqual(made.projects);
  expect(back.titles).toContain(`${first.title} (changed in the newer version)`);
  expect(back.titles).toHaveLength(made.titles.length);
  const second = ((await call(page, 'getSnapshot')) as Snap).works.find((w) => w.work.title === made.titles[1])!.work;
  await call(page, 'updateWork', [second.id, { title: `${second.title} (changed in the earlier version)` }]);
  await call(page, 'updateSettings', [{ backupReminder: 14 }]);
  await app.close();

  // This version once more: the earlier version's changes, and its own state as it left it.
  ({ app, page } = await launch(root));
  const again = (await call(page, 'getSnapshot')) as Snap;
  const titles = again.works.map((w) => w.work.title);
  expect(titles).toContain(`${first.title} (changed in the newer version)`);
  expect(titles).toContain(`${second.title} (changed in the earlier version)`);
  expect(titles).toHaveLength(made.titles.length);
  expect(again.settings.backupReminder).toBe(14);
  expect(again.settings.tours).toEqual({ done: ['library'], declined: ['graph'] });
  expect(again.settings.crossrefMailto).toBe('reader@example.org');
  expect(again.wikiPages?.map((w) => [w.title, w.body])).toContainEqual(['Notes kept in the newer version', 'My own notes, written in the newer version.']);
  expect(((await call(page, 'servingState')) as { on: boolean }).on).toBe(true);
  // The earlier version did not write its secret store here, so this version's key is still there (review R4-4b). Known
  // by reading (docs/drafts/rc3-release.md): had it written its store, which keeps only the names it knows, the key
  // would be gone, and Settings would ask for it again.
  expect(again.settings.discoveryKeys?.openalex).toBe(true);
  await call(page, 'setServing', [false]);
  await app.close();

  // The earlier version, for its backup.
  ({ app, page } = await launch(root, {}, EARLIER));

  // And restores the backup it made before the newer version opened the library.
  const name = fs.readdirSync(path.join(root, 'data', 'backups')).find((n) => n.startsWith('backup-'))!;
  await page.evaluate(async (n) => { await (globalThis as unknown as Rb).rb.call('restoreBackup', [n]); }, name).catch(() => undefined);
  await expect.poll(async () => (await library(page).catch(() => null))?.titles, { timeout: 60_000 }).toEqual(made.titles);
});
