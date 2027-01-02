import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Id } from '@researchbase/domain/types';
import { schemaVersion, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { openDatabase } from '../db/sqlite';
import { forgetOpened } from '../folder/group';
import { nodeFolderFs } from '../folder/folderFs';
import { memoryKeys, type KeptKey } from '../folder/testing/memoryKeys';
import { tempDir } from '../testing';
import { LocalCore } from './localCore';

/**
 * A data folder that 1.0.0-rc.6 made: its own code (commit 1879699, the source of the published rc.6) wrote it with
 * synthetic papers (docs/evidence/RUN7_RC6_FIXTURE_GROUPS.md): a personal library, a group on a server and a group in a shared
 * folder. This version opens it with nothing lost, the first start of an update from rc.6 (ADR 0064 §9.5, ADR 0065 §6
 * LX-3, K-115, review R7-4-06); the Linux checks open the same folder in rc.6's own `.deb` before upgrading it.
 *
 * Entries of the fixture under `@shared/` are the folder group's synchronized folder, and `@host/folder-keys.json` its
 * computer's keys, which the main process keeps outside the data folder. rc.6 records both of the folder group's
 * folders as absolute paths; the fixture names them by placeholders, which are set here to this test's folders, as a
 * person's folders are where they are on each computer.
 */
let t: ReturnType<typeof tempDir>;
let outside: ReturnType<typeof tempDir>;
let kept: KeptKey[];
let core: LocalCore | null = null;
let expected: {
  version: string;
  works: Record<Id, string>;
  project: { id: Id; name: string; works: Id[] };
  mark: { id: Id; workId: Id; body: string; quote: string };
  page: { id: Id; title: string };
  tags: Record<Id, string[]>;
  crossrefMailto: string;
  groups: { kind: 'server' | 'folder'; workspaceId: string; name: string; project: string; works: string[]; database: string; origin?: string }[];
};
let tick = 0;
const open = async () => (core = await LocalCore.open({ dataDir: t.dir, now: () => new Date(Date.UTC(2027, 0, 2, 9, 0, tick++)).toISOString() }));

beforeEach(() => {
  t = tempDir('rb-rc6-');
  outside = tempDir('rb-rc6-folder-');
  tick = 0;
  const files = JSON.parse(gunzipSync(fs.readFileSync(path.join(import.meta.dirname, '../fixtures/library-1.0.0-rc.6.json.gz'))).toString('utf8')) as Record<string, string>;
  const shared = path.join(outside.dir, 'Group');
  for (const [name, data] of Object.entries(files)) {
    if (name.startsWith('@host/')) continue;
    const file = name.startsWith('@shared/') ? path.join(shared, name.slice('@shared/'.length)) : path.join(t.dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  }
  kept = JSON.parse(Buffer.from(files['@host/folder-keys.json']!, 'base64').toString('utf8')) as KeptKey[];
  // The folder group's two folders, where they are on this computer.
  const app = openDatabase(path.join(t.dir, 'app.db'));
  const row = app.prepare("select value from setting where key = 'folder-groups'").get() as { value: string };
  const v = JSON.parse(row.value) as { groups: { folder: string; dir: string }[] };
  for (const g of v.groups) {
    g.folder = shared;
    g.dir = path.join(t.dir, ...g.dir.replace('@DATA-DIR@/', '').split('/'));
  }
  app.prepare("update setting set value = ? where key = 'folder-groups'").run(JSON.stringify(v));
  app.close();
  expected = JSON.parse(fs.readFileSync(path.join(t.dir, 'expected.json'), 'utf8')) as typeof expected;
});
afterEach(() => { core?.close(); core = null; t.cleanup(); outside.cleanup(); });

/** This version, as the desktop starts it after an update: the keys the main process kept (or none), and no network. */
const openWithGroups = async (keys: 'kept' | 'none' = 'kept') => (core = await LocalCore.open({
  dataDir: t.dir, now: () => new Date(Date.UTC(2027, 0, 2, 9, 0, tick++)).toISOString(),
  network: { fetch: async () => { throw new TypeError('fetch failed (no network in this test)'); } },
  host: {
    secrets: { get: async () => null, set: async () => undefined, delete: async () => undefined },
    openBrowser: async () => false,
    chooseFolder: async () => null,
    folderKeys: Object.assign(memoryKeys(keys === 'none' ? [] : kept), { available: async () => true, forget: async () => undefined }),
    folderFs: (at) => { expect(path.resolve(at)).toBe(path.resolve(outside.dir, 'Group')); return nodeFolderFs(at); },
  },
}));

async function isWhole(c: LocalCore) {
  const snap = c.getSnapshot();
  expect(Object.fromEntries(snap.works.map((w) => [w.work.id, w.work.title]))).toEqual(expected.works);
  const project = snap.projects.find((p) => p.id === expected.project.id);
  expect(project?.name).toBe(expected.project.name);
  expect(snap.works.filter((w) => w.projectIds.includes(expected.project.id)).map((w) => w.work.id).sort()).toEqual([...expected.project.works].sort());
  for (const [workId, names] of Object.entries(expected.tags)) {
    const w = snap.works.find((x) => x.work.id === workId)!.work;
    expect(w.tags.map((id) => snap.tags.find((tag) => tag.id === id)?.name)).toEqual(names);
  }
  c.focusWorks([expected.mark.workId]);
  const mark = c.getSnapshot().annotations.find((a) => a.id === expected.mark.id);
  expect(mark).toMatchObject({ body: expected.mark.body, anchor: { quote: expected.mark.quote } });
  expect(snap.wikiPages.find((p) => p.id === expected.page.id)?.title).toBe(expected.page.title);
  expect(snap.settings.crossrefMailto).toBe(expected.crossrefMailto);
  // Each paper's PDF can be read, the bytes rc.6 stored.
  for (const w of snap.works) expect((await c.readVersion(w.versions[0]!.version.id)).bytes.byteLength).toBeGreaterThan(0);
}

describe('a library 1.0.0-rc.6 made (ADR 0064 §9.5, K-115)', () => {
  it('was made by rc.6 with synthetic papers only', () => {
    expect(expected.version).toBe('1.0.0-rc.6');
    expect(Object.values(expected.works)).toEqual(['Kept Across Updates: A Synthetic Study', 'A Second Synthetic Paper on Upgrades', 'Notes on a Third Synthetic Paper', 'A Paper Shared on the Server', 'A Paper Shared in the Folder']);
  });

  it('opens whole in this version, and again at the next start', async () => {
    await isWhole(await open());
    core!.close();
    core = null;
    await isWhole(await open());
  });

  it('keeps both groups rc.6 set up: their settings, databases and papers, the folder group read from its folder (review R7-4-06)', async () => {
    expect(expected.groups.map((g) => [g.kind, g.name])).toEqual([['server', 'Fixture server group'], ['folder', 'Fixture folder group']]);
    const formatOf = (rel: string) => { const db = openDatabase(path.join(t.dir, rel)); try { return schemaVersion(db); } finally { db.close(); } };
    const before = Object.fromEntries(expected.groups.map((g) => [g.database, formatOf(g.database)]));
    const c = await openWithGroups();
    await isWhole(c);
    await c.groupExchange();
    const views = c.getSnapshot().groups?.groups ?? [];
    for (const g of expected.groups) {
      const v = views.find((x) => x.workspaceId === g.workspaceId);
      expect(v, g.name).toMatchObject({ name: g.name });
      // Each group's database is at this version's data format, with a copy made first where it had to be migrated
      // (rc.7 writes the data format rc.6 did, so none is, and none is copied).
      expect(formatOf(g.database)).toBe(WORKSPACE_MIGRATIONS.length);
      const backups = path.join(path.dirname(path.join(t.dir, g.database)), 'backups');
      const copies = fs.existsSync(backups) ? fs.readdirSync(backups).filter((f) => /^group-schema\d+-.+\.db$/.test(f)) : [];
      expect(copies.length > 0).toBe(before[g.database]! < WORKSPACE_MIGRATIONS.length);
      const db = openDatabase(path.join(t.dir, g.database));
      try {
        expect(db.prepare("select count(*) n from record where type = 'work' and data like ?").get(`%${g.works[0]}%`)).toEqual({ n: 1 });
      } finally {
        db.close();
      }
    }
    // The folder group opens, and its papers are read as rc.6 left them.
    const folder = expected.groups.find((g) => g.kind === 'folder')!;
    // Read whole from the folder rc.6 wrote, with the keys rc.6's computer kept.
    expect(views.find((x) => x.workspaceId === folder.workspaceId)).toMatchObject({ state: 'open', folderStatus: { complete: true } });
    expect((await c.groupLibrary(folder.workspaceId)).papers.map((p) => p.title)).toEqual(folder.works);
    // Work goes on in it: this version adds a paper to rc.6's project, signed with the kept key, into rc.6's folder.
    const packs = () => fs.readdirSync(path.join(outside.dir, 'Group', 'ops'), { recursive: true }).filter((f) => String(f).endsWith('.rbpack')).length;
    const packsBefore = packs();
    const project = (await c.groupLibrary(folder.workspaceId)).directory!.projects.find((p) => p.name === folder.project)!;
    const added = c.getSnapshot().works.find((w) => w.work.title === 'Notes on a Third Synthetic Paper')!.work.id;
    await c.groupAddPapers(folder.workspaceId, [added], project.id, null);
    await c.groupExchange();
    expect(packs()).toBeGreaterThan(packsBefore);
    expect((await c.groupLibrary(folder.workspaceId)).papers.map((p) => p.title).sort()).toEqual([...folder.works, 'Notes on a Third Synthetic Paper'].sort());
    // The server group is kept with its server and its papers, though no server answers here.
    const server = expected.groups.find((g) => g.kind === 'server')!;
    expect(views.find((x) => x.workspaceId === server.workspaceId)).toMatchObject({ origin: server.origin });
    // And again at the next start.
    c.close();
    core = null;
    const again = await openWithGroups();
    await again.groupExchange();
    expect((again.getSnapshot().groups?.groups ?? []).map((g) => g.name).sort()).toEqual(['Fixture folder group', 'Fixture server group']);
    expect((await again.groupLibrary(folder.workspaceId)).papers.map((p) => p.title).sort()).toEqual([...folder.works, 'Notes on a Third Synthetic Paper'].sort());
  });

  it('starts, with both groups listed, where this computer holds none of the folder group\'s keys, as the Linux checks leave it (review R7-4b-07)', async () => {
    // A new process starts with no wrap opened; the earlier tests of this file opened this group's in this one.
    const app = openDatabase(path.join(t.dir, 'app.db'));
    const setting = JSON.parse((app.prepare("select value from setting where key = 'folder-groups'").get() as { value: string }).value) as { groups: { group: string }[] };
    app.close();
    for (const g of setting.groups) forgetOpened(g.group);
    const c = await openWithGroups('none');
    await isWhole(c);
    await c.groupExchange();
    const views = c.getSnapshot().groups?.groups ?? [];
    expect(views.map((g) => g.name).sort()).toEqual(['Fixture folder group', 'Fixture server group']);
    const folder = expected.groups.find((g) => g.kind === 'folder')!;
    // Listed, and said to be unavailable on this computer until its keys are there; nothing of it is lost or changed.
    expect(views.find((x) => x.workspaceId === folder.workspaceId)).toMatchObject({ state: 'unavailable' });
    const db = openDatabase(path.join(t.dir, folder.database));
    try {
      expect(db.prepare("select count(*) n from record where type = 'work' and data like ?").get(`%${folder.works[0]}%`)).toEqual({ n: 1 });
    } finally {
      db.close();
    }
    c.close();
    core = null;
    // With the keys back (the keyring available again), it opens as rc.6 left it.
    const again = await openWithGroups();
    await again.groupExchange();
    expect((again.getSnapshot().groups?.groups ?? []).find((x) => x.workspaceId === folder.workspaceId)).toMatchObject({ state: 'open' });
    expect((await again.groupLibrary(folder.workspaceId)).papers.map((p) => p.title)).toEqual(folder.works);
  });
});
