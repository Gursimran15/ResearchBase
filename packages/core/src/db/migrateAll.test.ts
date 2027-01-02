import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backup } from 'node:sqlite';
import { LocalCore } from '../service/localCore';
import { syntheticPdf } from '../testing';
import { databasesOf, migrateAll, MigrationsUndoneError, UndoRecordUnreadableError, UNDO_RECORD, type MigrationSteps } from './migrateAll';
import { APP_MIGRATIONS, migrate, NewerSchemaError, schemaVersion, WORKSPACE_MIGRATIONS } from './migrations';
import { openDatabase } from './sqlite';

/**
 * ADR 0064 §9.5, REQ-UPD-06, TC-UPD-04: at a new version's first start every database migrates, or every one is put
 * back, so that the version before opens them all again.
 */
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

/** A data folder as a version leaves it: app.db, a library with a paper, a server group's and a folder group's database. */
async function dataFolder(): Promise<{ dir: string; library: string; groups: string[] }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-migrate-all-'));
  dirs.push(dir);
  const core = await LocalCore.open({ dataDir: dir });
  await core.importPdf(syntheticPdf([['Kept through a failed update', 'A synthetic page.']], { title: 'Kept through a failed update' }), 'Kept.pdf');
  core.close();
  const library = path.join(dir, 'workspaces', fs.readdirSync(path.join(dir, 'workspaces'))[0]!, 'workspace.db');
  const groups = [path.join(dir, 'groups', 'a-group', 'workspace.db'), path.join(dir, 'folder-groups', 'f1', 'workspace', 'workspace.db')];
  for (const g of groups) {
    fs.mkdirSync(path.dirname(g), { recursive: true });
    const db = openDatabase(g);
    await migrate(db, WORKSPACE_MIGRATIONS);
    db.exec("insert into meta(key, value) values ('group-mark', '\"kept\"')");
    db.close();
  }
  return { dir, library, groups };
}

const version = (file: string) => { const db = openDatabase(file); try { return schemaVersion(db); } finally { db.close(); } };
const hasTable = (file: string, name: string) => { const db = openDatabase(file); try { return db.prepare("select 1 from sqlite_master where name = ?").get(name) !== undefined; } finally { db.close(); } };
/** A step that fails only in the database that already has this table. */
const failIn = (file: string) => { const db = openDatabase(file); db.exec('create table fail_here(a)'); db.close(); };
const plus = (o: { app?: string[]; workspace?: string[] }): MigrationSteps => ({ app: [...APP_MIGRATIONS, ...(o.app ?? [])], workspace: [...WORKSPACE_MIGRATIONS, ...(o.workspace ?? [])] });

describe('every database migrated at once, or all put back (ADR 0064 §9.5, REQ-UPD-06)', () => {
  it('finds app.db, this person’s library and each group’s database, and no copy in a backups folder', async () => {
    const { dir, library, groups } = await dataFolder();
    fs.mkdirSync(path.join(dir, 'groups', 'a-group', 'backups'), { recursive: true });
    fs.copyFileSync(groups[0]!, path.join(dir, 'groups', 'a-group', 'backups', 'workspace.db'));
    expect(databasesOf(dir).map((d) => d.file).sort()).toEqual([path.join(dir, 'app.db'), library, ...groups].sort());
  });

  it('migrates every one together, with a copy of each made first; nothing when none needs it', async () => {
    const { dir, library, groups } = await dataFolder();
    expect(await migrateAll(dir)).toEqual({ migrated: [], copies: [], skipped: [] });
    const r = await migrateAll(dir, { steps: plus({ app: ['create table added(a)'], workspace: ['create table added(a)'] }), now: () => '2027-01-02T10:00:00.000Z' });
    // Each copy beside its database, named as a single migration always named it.
    const at = '2027-01-02T10-00-00-000Z';
    expect(r.copies).toEqual([path.join(dir, 'backups', `app-schema${APP_MIGRATIONS.length}-${at}.db`), path.join(path.dirname(library), 'backups', `workspace-schema${WORKSPACE_MIGRATIONS.length}-${at}.db`), ...groups.map((g) => path.join(path.dirname(g), 'backups', `group-schema${WORKSPACE_MIGRATIONS.length}-${at}.db`))]);
    expect(r.migrated.sort()).toEqual(['app.db', path.relative(dir, library), ...groups.map((g) => path.relative(dir, g))].map((p) => p.split(path.sep).join('/')).sort());
    for (const f of [path.join(dir, 'app.db'), library, ...groups]) expect(hasTable(f, 'added')).toBe(true);
    expect(version(path.join(dir, 'app.db'))).toBe(APP_MIGRATIONS.length + 1);
    // The copies are at the schema before.
    expect(version(r.copies[0]!)).toBe(APP_MIGRATIONS.length);
  });

  it('puts app.db back when the second of two steps fails', async () => {
    const { dir } = await dataFolder();
    const app = path.join(dir, 'app.db');
    failIn(app);
    const e = await migrateAll(dir, { steps: plus({ app: ['create table first_step(a)', 'create table fail_here(a)'] }) }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(MigrationsUndoneError);
    expect(e).toMatchObject({ which: 'app.db', restored: true, step: APP_MIGRATIONS.length + 2 });
    expect(version(app)).toBe(APP_MIGRATIONS.length);
    expect(hasTable(app, 'first_step')).toBe(false);
  });

  it('puts app.db back when it migrated and the library then failed', async () => {
    const { dir, library } = await dataFolder();
    failIn(library);
    const e = await migrateAll(dir, { steps: plus({ app: ['create table added(a)'], workspace: ['create table fail_here(a)'] }) }).catch((x: unknown) => x);
    expect(e).toMatchObject({ which: path.relative(dir, library).split(path.sep).join('/'), restored: true });
    expect(version(path.join(dir, 'app.db'))).toBe(APP_MIGRATIONS.length);
    expect(hasTable(path.join(dir, 'app.db'), 'added')).toBe(false);
    expect(version(library)).toBe(WORKSPACE_MIGRATIONS.length);
  });

  it('puts app.db, the library and the groups before it back when a group’s database fails; the version before opens them', async () => {
    const { dir, library, groups } = await dataFolder();
    failIn(groups[1]!);
    // The step succeeds in the library and the first group, and fails in the last.
    const e = await migrateAll(dir, { steps: plus({ app: ['create table added(a)'], workspace: ['create table added(a)', 'create table fail_here(a)'] }) }).catch((x: unknown) => x);
    expect(e).toMatchObject({ which: path.relative(dir, groups[1]!).split(path.sep).join('/'), restored: true });
    for (const f of [path.join(dir, 'app.db'), library, ...groups]) expect(hasTable(f, 'added')).toBe(false);
    expect([library, groups[0]!].map((f) => hasTable(f, 'fail_here'))).toEqual([false, false]);
    const g = openDatabase(groups[0]!);
    expect(g.prepare("select value from meta where key = 'group-mark'").get()).toEqual({ value: '"kept"' });
    g.close();
    // This version (standing for the one before) opens the library as it was.
    const core = await LocalCore.open({ dataDir: dir });
    expect(core.getSnapshot().works.map((w) => w.work.title)).toEqual(['Kept']);
    core.close();
  });

  it('leaves a database in place when putting it back fails, says so, and the next start puts it back first (reviews R7-3-07, R7-3b-01)', async () => {
    const { dir, library, groups } = await dataFolder();
    failIn(groups[1]!);
    const steps = plus({ workspace: ['create table added(a)', 'create table fail_here(a)'] });
    const copyFile = (from: string, to: string) => { if (to.startsWith(library)) throw new Error('ENOSPC'); fs.copyFileSync(from, to); };
    const e = await migrateAll(dir, { steps, ops: { copyFile } }).catch((x: unknown) => x);
    expect(e).toMatchObject({ restored: false, left: [{ which: path.relative(dir, library).split(path.sep).join('/'), file: library }] });
    // The library is there, as the failed step left it, and never missing: the next start does not make an empty one.
    expect(fs.existsSync(library)).toBe(true);
    expect(fs.existsSync(`${library}.restoring`)).toBe(false);
    expect(hasTable(library, 'added')).toBe(true);
    // The others were put back.
    expect(hasTable(groups[0]!, 'added')).toBe(false);
    expect(fs.existsSync(path.join(dir, UNDO_RECORD))).toBe(true);
    // The next start, while the copy still fails: it refuses, says again what is not put back, and changes nothing.
    const again = await migrateAll(dir, { steps, ops: { copyFile } }).catch((x: unknown) => x);
    expect(again).toMatchObject({ restored: false, left: [{ file: library }] });
    expect(hasTable(library, 'added')).toBe(true);
    // Once it can: the library is put back before anything else, the record is gone, and the migration is tried anew
    // (and fails again here, with everything put back).
    const third = await migrateAll(dir, { steps }).catch((x: unknown) => x);
    expect(third).toMatchObject({ restored: true, left: [] });
    expect(hasTable(library, 'added')).toBe(false);
    expect(fs.existsSync(path.join(dir, UNDO_RECORD))).toBe(false);
    const core = await LocalCore.open({ dataDir: dir });
    expect(core.getSnapshot().works.map((w) => w.work.title)).toEqual(['Kept']);
    core.close();
  });

  /** A failed update whose library (or first group) could not be put back: the state the message asks the person to act on. */
  async function leftChanged(which: 'library' | 'group' = 'library') {
    const f = await dataFolder();
    failIn(f.groups[1]!);
    const steps = plus({ workspace: ['create table added(a)', 'create table fail_here(a)'] });
    const stuck = which === 'library' ? f.library : f.groups[0]!;
    const copyFile = (from: string, to: string) => { if (to.startsWith(stuck)) throw new Error('ENOSPC'); fs.copyFileSync(from, to); };
    const e = await migrateAll(f.dir, { steps, ops: { copyFile } }).catch((x: unknown) => x) as MigrationsUndoneError;
    expect(e).toMatchObject({ restored: false });
    return { ...f, copy: e.left[0]!.copy };
  }
  const mark = (file: string) => { const db = openDatabase(file); db.exec("insert into meta(key, value) values ('since', '\"worked in\"')"); db.close(); };
  const marked = (file: string) => { const db = openDatabase(file); try { return db.prepare("select value from meta where key = 'since'").get(); } finally { db.close(); } };

  for (const how of ['copied', 'moved'] as const) {
    it(`leaves a library put back by hand (${how}) as it is, with the work done in it since, and goes on (review R7-4-01)`, async () => {
      const { dir, library, copy } = await leftChanged();
      // As the message says: the copy in place of the library, with ResearchBase closed; then the version before.
      if (how === 'copied') fs.copyFileSync(copy, library);
      else fs.renameSync(copy, library);
      expect(version(library)).toBe(WORKSPACE_MIGRATIONS.length);
      mark(library);
      // The next start of a version with the undo record: no refusal, nothing put over the work, the record gone.
      const r = await migrateAll(dir, { steps: plus({ workspace: ['create table added(a)'] }) });
      expect(r.migrated).toContain(path.relative(dir, library).split(path.sep).join('/'));
      expect(marked(library)).toEqual({ value: '"worked in"' });
      expect(fs.existsSync(path.join(dir, UNDO_RECORD))).toBe(false);
    });
  }

  it('drops a group removed since, with its copy, and goes on (review R7-4b-03)', async () => {
    const { dir, library, groups, copy } = await leftChanged('group');
    const groupFolder = path.dirname(groups[0]!);
    expect(copy.startsWith(groupFolder)).toBe(true);
    // The group was removed in the version before, after the person put the others back: its folder is gone.
    fs.rmSync(groupFolder, { recursive: true, force: true });
    const r = await migrateAll(dir, { steps: plus({ workspace: ['create table added(a)'] }) });
    expect(r.migrated).toContain(path.relative(dir, library).split(path.sep).join('/'));
    expect(fs.existsSync(path.join(dir, UNDO_RECORD))).toBe(false);
    expect(fs.existsSync(groupFolder)).toBe(false);
  });

  it('never overwrites a database that cannot be read now, and refuses by name (review R7-4b-03)', async () => {
    const { dir, library, copy } = await leftChanged();
    const bytes = Buffer.from('not a database, or one another program holds in a way that cannot be read');
    fs.writeFileSync(library, bytes);
    const e = await migrateAll(dir, { steps: plus({ workspace: ['create table added(a)'] }) }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(MigrationsUndoneError);
    expect(e).toMatchObject({ restored: false, left: [{ file: library, copy }] });
    expect(fs.readFileSync(library)).toEqual(bytes);
    expect(fs.existsSync(path.join(dir, UNDO_RECORD))).toBe(true);
  });

  it('puts back a database that is missing while its copy is there, as a start would otherwise make an empty one (review R7-4b-03)', async () => {
    const { dir, library } = await leftChanged();
    fs.rmSync(library);
    await migrateAll(dir, { steps: plus({}) });
    expect(fs.existsSync(library)).toBe(true);
    expect(version(library)).toBe(WORKSPACE_MIGRATIONS.length);
    expect(fs.existsSync(path.join(dir, UNDO_RECORD))).toBe(false);
  });

  it('writes the record before it puts anything back, with paths inside the data folder, so a moved folder still finishes (review R7-4-08)', async () => {
    const { dir, library, groups } = await dataFolder();
    failIn(groups[1]!);
    const seen: boolean[] = [];
    const copyFile = (from: string, to: string) => {
      seen.push(fs.existsSync(path.join(dir, UNDO_RECORD)));
      if (to.startsWith(library)) throw new Error('ENOSPC');
      fs.copyFileSync(from, to);
    };
    await migrateAll(dir, { steps: plus({ workspace: ['create table added(a)', 'create table fail_here(a)'] }), ops: { copyFile } }).catch(() => undefined);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
    const text = fs.readFileSync(path.join(dir, UNDO_RECORD), 'utf8');
    expect(text).not.toContain(dir);
    expect(JSON.parse(text).left).toEqual([{ which: path.relative(dir, library).split(path.sep).join('/'), copy: expect.stringMatching(/^workspaces\/[^/]+\/backups\/workspace-schema\d+-.+\.db$/), before: WORKSPACE_MIGRATIONS.length }]);
    // The data folder moved: the next start finds everything by the record's relative paths and puts the library back.
    const moved = `${dir}-moved`;
    dirs.push(moved);
    fs.renameSync(dir, moved);
    const lib = path.join(moved, path.relative(dir, library));
    await migrateAll(moved, { steps: plus({}) });
    expect(hasTable(lib, 'added')).toBe(false);
    expect(fs.existsSync(path.join(moved, UNDO_RECORD))).toBe(false);
  });

  it('still puts everything back when the record cannot be written, as on a full disk (review R7-4-08)', async () => {
    const { dir, library, groups } = await dataFolder();
    failIn(groups[1]!);
    fs.mkdirSync(path.join(dir, `${UNDO_RECORD}.part`));
    const e = await migrateAll(dir, { steps: plus({ workspace: ['create table added(a)', 'create table fail_here(a)'] }) }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(MigrationsUndoneError);
    expect(e).toMatchObject({ restored: true, left: [] });
    expect(hasTable(library, 'added')).toBe(false);
  });

  for (const [what, body] of [
    ['cut short', '{"which": "workspaces/'],
    ['a path outside the data folder', JSON.stringify({ which: 'app.db', backup: 'backups/x.db', step: 1, left: [{ which: '../elsewhere.db', copy: 'backups/x.db', before: 1 }] })],
    ['an absolute path', JSON.stringify({ which: 'app.db', backup: 'backups/x.db', step: 1, left: [{ which: 'app.db', copy: path.join(os.tmpdir(), 'x.db'), before: 1 }] })],
    ['no version', JSON.stringify({ which: 'app.db', backup: 'backups/x.db', step: 1, left: [{ which: 'app.db', copy: 'backups/x.db' }] })],
    ['a backup outside the data folder', JSON.stringify({ which: 'app.db', backup: '../x.db', step: 1, left: [{ which: 'app.db', copy: 'backups/x.db', before: 1 }] })],
  ] as const) {
    it(`refuses by name, and changes nothing, when the record is ${what} (review R7-4-08)`, async () => {
      const { dir, library } = await dataFolder();
      fs.writeFileSync(path.join(dir, UNDO_RECORD), body);
      const e = await migrateAll(dir, { steps: plus({ workspace: ['create table added(a)'] }) }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(UndoRecordUnreadableError);
      expect(hasTable(library, 'added')).toBe(false);
      expect(fs.readFileSync(path.join(dir, UNDO_RECORD), 'utf8')).toBe(body);
    });
  }

  it('tries the rename again when another program holds the file for a moment (review R7-3b-01)', async () => {
    const { dir, library, groups } = await dataFolder();
    failIn(groups[1]!);
    let refused = 0;
    const rename = (from: string, to: string) => { if (to === library && refused++ < 2) throw new Error('EBUSY'); fs.renameSync(from, to); };
    const e = await migrateAll(dir, { steps: plus({ workspace: ['create table added(a)', 'create table fail_here(a)'] }), ops: { rename } }).catch((x: unknown) => x);
    expect(e).toMatchObject({ restored: true });
    expect(refused).toBe(3);
    expect(hasTable(library, 'added')).toBe(false);
  });

  it('leaves out a group’s database whose copy fails before a migration, and still migrates the others (review R7-3b-05)', async () => {
    const { dir, library, groups } = await dataFolder();
    const copyDb = async (file: string, to: string) => {
      if (file === groups[0]) throw new Error('EBUSY');
      const db = openDatabase(file);
      try { await backup(db, to); } finally { db.close(); }
    };
    const r = await migrateAll(dir, { steps: plus({ workspace: ['create table added(a)'] }), copyDb });
    expect(r.skipped).toEqual([path.relative(dir, groups[0]!).split(path.sep).join('/')]);
    expect([library, groups[0]!, groups[1]!].map((f) => hasTable(f, 'added'))).toEqual([true, false, true]);
    // The person's own library must be copied, or nothing is changed.
    await expect(migrateAll(dir, { steps: plus({ workspace: ['create table added(a)', 'create table more(a)'] }), copyDb: async (file) => { if (file === library) throw new Error('ENOSPC'); } })).rejects.toThrow('ENOSPC');
    expect(hasTable(library, 'more')).toBe(false);
  });

  it('leaves out a group’s database that cannot be read, and migrates the others (review R7-3-03)', async () => {
    const { dir, library, groups } = await dataFolder();
    fs.writeFileSync(groups[0]!, 'not a database at all, but some bytes of a damaged copy');
    const r = await migrateAll(dir, { steps: plus({ app: ['create table added(a)'], workspace: ['create table added(a)'] }) });
    expect(r.skipped).toEqual([path.relative(dir, groups[0]!).split(path.sep).join('/')]);
    for (const f of [path.join(dir, 'app.db'), library, groups[1]!]) expect(hasTable(f, 'added')).toBe(true);
    expect(fs.readFileSync(groups[0]!, 'utf8')).toBe('not a database at all, but some bytes of a damaged copy');
    // The person's own library is never left out: a damaged one still stops the start.
    fs.writeFileSync(library, 'damaged too');
    await expect(migrateAll(dir)).rejects.toThrow();
  });

  it('opens the whole core and backs it up before an update with a group’s database that cannot be read (review R7-3-03)', async () => {
    const { dir, groups } = await dataFolder();
    fs.writeFileSync(groups[1]!, 'not a database');
    const said: string[] = [];
    const core = await LocalCore.open({ dataDir: dir, log: (e) => said.push(String(e)) });
    try {
      expect(core.getSnapshot().works.map((w) => w.work.title)).toEqual(['Kept']);
      expect(said.some((s) => s.includes(`${path.relative(dir, groups[1]!).split(path.sep).join('/')} could not be read`))).toBe(true);
      const { dir: backup, notCopied } = await core.backupBeforeUpdate('1.0.0-rc.8');
      expect(notCopied).toEqual(['folder-groups/f1/workspace/workspace.db']);
      expect(JSON.parse(fs.readFileSync(path.join(backup, 'update.json'), 'utf8')).groupsNotCopied).toEqual(['folder-groups/f1/workspace/workspace.db']);
      expect(fs.existsSync(path.join(backup, 'group-databases', 'groups', 'a-group', 'workspace.db'))).toBe(true);
      expect(fs.existsSync(path.join(backup, 'group-databases', 'folder-groups', 'f1', 'workspace', 'workspace.db'))).toBe(false);
    } finally {
      core.close();
    }
  });

  it('refuses a database a later version made before changing any', async () => {
    const { dir, library, groups } = await dataFolder();
    const db = openDatabase(groups[1]!);
    db.exec(`pragma user_version = ${WORKSPACE_MIGRATIONS.length + 5}`);
    db.close();
    await expect(migrateAll(dir, { steps: plus({ app: ['create table added(a)'] }) })).rejects.toBeInstanceOf(NewerSchemaError);
    expect(hasTable(path.join(dir, 'app.db'), 'added')).toBe(false);
    expect(version(library)).toBe(WORKSPACE_MIGRATIONS.length);
    expect(fs.existsSync(path.join(dir, 'backups')) ? fs.readdirSync(path.join(dir, 'backups')).filter((n) => n.startsWith('app-schema')) : []).toEqual([]);
  });

  it('leaves another library folder alone, as the start says', async () => {
    const { dir } = await dataFolder();
    const other = path.join(dir, 'workspaces', '01900000-0000-7000-8000-000000000000', 'workspace.db');
    fs.mkdirSync(path.dirname(other), { recursive: true });
    const db = openDatabase(other);
    await migrate(db, WORKSPACE_MIGRATIONS);
    db.close();
    await migrateAll(dir, { steps: plus({ workspace: ['create table added(a)'] }) });
    expect(hasTable(other, 'added')).toBe(false);
  });

  it('stops a whole core’s start with every database put back; it opens again afterwards', async () => {
    const { dir, groups } = await dataFolder();
    failIn(groups[0]!);
    await expect(LocalCore.open({ dataDir: dir, migrationSteps: plus({ app: ['create table added(a)'], workspace: ['create table fail_here(a)'] }) })).rejects.toMatchObject({ restored: true });
    expect(hasTable(path.join(dir, 'app.db'), 'added')).toBe(false);
    const core = await LocalCore.open({ dataDir: dir });
    expect(core.getSnapshot().works).toHaveLength(1);
    core.close();
  });
});
