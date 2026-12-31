import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { syntheticPdf, tempDir } from '../testing';
import { LocalCore, RefusedError } from './localCore';
import { applyPendingRestore, BackupError, backupDir, GROUP_LISTS, cancelRestore, listBackups, pendingRestore, readManifest, RestoreStuckError, stageRestore, PENDING_FILE } from './restore';

/** Restoring a backup (REQ-GEN-10, REQ-DATA-04, TC-REC-01): staged, checked, exchanged at start, nothing deleted. */
let t: ReturnType<typeof tempDir>;
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 18, 10, 0, tick++)).toISOString();
const pdf = (title: string) => syntheticPdf([[title, 'A synthetic document for restore tests.']], { title });
const open = () => LocalCore.open({ dataDir: t.dir, now: clock });
const titles = (c: LocalCore) => c.getSnapshot().works.map((w) => w.work.title).sort();

/** A library with paper A, its backup, then paper B added and A moved to Trash; the core closed. */
async function libraryWithBackup(): Promise<{ name: string; hashA: string; versionA: string }> {
  const core = await open();
  await core.importPdf(pdf('Paper A'), 'Paper A.pdf');
  const a = core.getSnapshot().works[0]!;
  const { dir } = await core.runBackup();
  await core.importPdf(pdf('Paper B'), 'Paper B.pdf');
  await core.trashWorks([a.work.id]);
  expect(titles(core)).toEqual(['Paper B']);
  core.close();
  return { name: path.basename(dir), hashA: a.versions[0]!.version.fileHash, versionA: a.versions[0]!.version.id };
}

const manifestFile = (name: string) => path.join(backupDir(t.dir, name), 'manifest.json');
const editManifest = (name: string, f: (m: Record<string, unknown>) => void) => {
  const m = JSON.parse(fs.readFileSync(manifestFile(name), 'utf8')) as Record<string, unknown>;
  f(m);
  fs.writeFileSync(manifestFile(name), JSON.stringify(m));
};

beforeEach(() => { t = tempDir('rb-restore-'); tick = 0; });
afterEach(() => t.cleanup());

/** Windows may hold a file for a moment, and the restore then tries the same move again: for a test that counts moves it is one. */
const move = (a: string, b: string, uncount: () => void) => {
  try {
    fs.renameSync(a, b);
  } catch (e) {
    uncount();
    throw e;
  }
};

describe('restoring a backup', () => {
  it('restores the library as it was at the backup, with its files, and keeps the replaced library whole', async () => {
    const { name, versionA } = await libraryWithBackup();
    expect(listBackups(t.dir)).toEqual([{ ok: true, backup: expect.objectContaining({ name, files: 1 }) }]);
    stageRestore(t.dir, name, clock());
    expect(pendingRestore(t.dir)).toBe(name);
    const out = await applyPendingRestore(t.dir, clock());
    expect(out && 'restored' in out && out.restored.name).toBe(name);
    const keptAt = out && 'keptAt' in out ? out.keptAt : '';
    // The request and the staging folder are gone; the backup itself is untouched.
    expect(fs.existsSync(path.join(t.dir, PENDING_FILE))).toBe(false);
    expect(fs.existsSync(path.join(t.dir, 'restore-staging'))).toBe(false);
    expect(fs.existsSync(manifestFile(name))).toBe(true);
    const core = await open();
    try {
      expect(titles(core)).toEqual(['Paper A']);
      // The PDF comes back from the backup's copy, byte for byte.
      expect(Buffer.from((await core.readVersion(versionA)).bytes).equals(Buffer.from(pdf('Paper A')))).toBe(true);
      expect(await core.searchIds('Paper', 10)).toHaveLength(1);
    } finally {
      core.close();
    }
    // The replaced library, with paper B, is kept and opens on its own.
    expect(fs.existsSync(path.join(keptAt, 'app.db'))).toBe(true);
    const keptDir = tempDir('rb-kept-');
    try {
      fs.cpSync(keptAt, keptDir.dir, { recursive: true });
      const kept = await LocalCore.open({ dataDir: keptDir.dir, now: clock });
      expect(titles(kept)).toEqual(['Paper B']);
      kept.close();
    } finally {
      keptDir.cleanup();
    }
  });

  it('brings back the person’s own instructions to a model, and keeps those that were there (READ-PRIN-05, B-56)', async () => {
    const own = path.join(t.dir, 'ai', 'method.json');
    const write = (text: string) => { fs.mkdirSync(path.dirname(own), { recursive: true }); fs.writeFileSync(own, text); };
    const beside = () => fs.readdirSync(path.dirname(own)).filter((f) => f !== 'method.json');
    const back = async (name: string) => { stageRestore(t.dir, name, clock()); (await open()).close(); };
    let core = await open();
    const without = path.basename((await core.runBackup()).dir);
    write('{"basis":"first"}');
    const first = path.basename((await core.runBackup()).dir);
    core.close();
    // The same as in the backup: nothing to keep.
    await back(first);
    expect([fs.readFileSync(own, 'utf8'), beside()]).toEqual(['{"basis":"first"}', []]);
    write('{"basis":"second"}');
    await back(first);
    expect(fs.readFileSync(own, 'utf8')).toBe('{"basis":"first"}');
    expect(beside().map((f) => fs.readFileSync(path.join(path.dirname(own), f), 'utf8'))).toEqual(['{"basis":"second"}']);
    // Put in place once: what is changed afterwards stays.
    write('{"basis":"third"}');
    (await open()).close();
    expect(fs.readFileSync(own, 'utf8')).toBe('{"basis":"third"}');
    // A backup without any says nothing about the file that is there, and one brings the file back where it is gone.
    await back(without);
    expect(fs.readFileSync(own, 'utf8')).toBe('{"basis":"third"}');
    fs.rmSync(own);
    await back(first);
    expect(fs.readFileSync(own, 'utf8')).toBe('{"basis":"first"}');
    // One that cannot be written is told, and tried again at the next start.
    fs.rmSync(path.dirname(own), { recursive: true });
    fs.writeFileSync(path.dirname(own), 'in the way');
    stageRestore(t.dir, first, clock());
    core = await open();
    expect(JSON.stringify(core.getSnapshot().notices)).toContain('tried again at the next start');
    core.close();
    fs.rmSync(path.dirname(own));
    (await open()).close();
    expect(fs.readFileSync(own, 'utf8')).toBe('{"basis":"first"}');
  });

  it('brings a library back after its database was destroyed, without opening the damaged one', async () => {
    const { name } = await libraryWithBackup();
    const ws = fs.readdirSync(path.join(t.dir, 'workspaces'))[0]!;
    const file = path.join(t.dir, 'workspaces', ws, 'workspace.db');
    fs.writeFileSync(file, Buffer.alloc(8192, 0x5a));
    // Not opened through the core here: a failed open leaves its databases open in this process (fixed separately).
    expect(() => { const d = new DatabaseSync(file); try { d.prepare('select count(*) from record').get(); } finally { d.close(); } }).toThrow(/not a database/);
    stageRestore(t.dir, name, clock());
    expect(await applyPendingRestore(t.dir, clock())).toMatchObject({ restored: { name } });
    const core = await open();
    expect(titles(core)).toEqual(['Paper A']);
    core.close();
  });

  it('refuses a backup whose file was changed, and leaves the library and the backup as they were', async () => {
    const { name, hashA } = await libraryWithBackup();
    const f = path.join(backupDir(t.dir, name), 'files', hashA);
    const bytes = fs.readFileSync(f);
    bytes.writeUInt8(bytes.readUInt8(bytes.length - 10) ^ 0xff, bytes.length - 10);
    fs.writeFileSync(f, bytes);
    stageRestore(t.dir, name, clock());
    expect(await applyPendingRestore(t.dir, clock())).toEqual({ failed: `This backup is damaged: files/${hashA} does not match its manifest. Use another backup.`, name });
    // The request is withdrawn, so the next start does not try again; nothing was moved.
    expect(pendingRestore(t.dir)).toBeNull();
    expect(fs.existsSync(path.join(t.dir, 'replaced'))).toBe(false);
    const core = await open();
    expect(titles(core)).toEqual(['Paper B']);
    core.close();
  });

  it('refuses a missing file, a damaged database and a database of another library', async () => {
    const { name, hashA } = await libraryWithBackup();
    const dir = backupDir(t.dir, name);
    const attempt = async () => { stageRestore(t.dir, name, clock()); return applyPendingRestore(t.dir, clock()); };

    fs.renameSync(path.join(dir, 'files', hashA), path.join(t.dir, 'moved'));
    expect(await attempt()).toMatchObject({ failed: `This backup is incomplete: files/${hashA} is missing. Use another backup.` });
    fs.renameSync(path.join(t.dir, 'moved'), path.join(dir, 'files', hashA));

    // A database that matches its manifest but is not a sound database: the manifest's hash rewritten to fit.
    const db = path.join(dir, 'workspace.db');
    const original = fs.readFileSync(db);
    const broken = Buffer.from(original);
    broken.fill(0x00, 4096, 8192);
    fs.writeFileSync(db, broken);
    const { createHash } = await import('node:crypto');
    editManifest(name, (m) => {
      for (const e of m.entries as { path: string; sha256: string }[]) if (e.path === 'workspace.db') e.sha256 = createHash('sha256').update(broken).digest('hex');
    });
    expect(await attempt()).toMatchObject({ failed: expect.stringMatching(/^This backup’s library database (is damaged|cannot be opened)\. Use another backup\.$/) });
    fs.writeFileSync(db, original);
    editManifest(name, (m) => {
      for (const e of m.entries as { path: string; sha256: string }[]) if (e.path === 'workspace.db') e.sha256 = createHash('sha256').update(original).digest('hex');
    });

    editManifest(name, (m) => { m.workspaceId = '01890000-0000-7000-8000-000000000000'; });
    expect(await attempt()).toMatchObject({ failed: 'This backup’s settings database belongs to another library. Use another backup.' });

    const core = await open();
    expect(titles(core)).toEqual(['Paper B']);
    core.close();
  });

  it('refuses a backup from a newer version, a manifest with paths outside the backup, and names that are not backups', async () => {
    const { name } = await libraryWithBackup();
    editManifest(name, (m) => { (m.schema as { workspace: number }).workspace = 999; });
    expect(() => stageRestore(t.dir, name, clock())).toThrow(new BackupError('This backup was made by a newer version of ResearchBase. Update ResearchBase, then restore it.'));
    editManifest(name, (m) => {
      (m.schema as { workspace: number }).workspace = 1;
      (m.entries as { path: string }[]).push({ path: '../app.db', sha256: 'a'.repeat(64), size: 1 } as never);
    });
    expect(() => readManifest(backupDir(t.dir, name), name)).toThrow('This backup’s manifest is damaged (entry path).');
    editManifest(name, (m) => {
      (m.entries as { path: string }[]).pop();
      (m.entries as { path: string; sha256: string; size: number }[]).push({ path: `files/${'b'.repeat(64)}`, sha256: 'c'.repeat(64), size: 1 });
    });
    expect(() => readManifest(backupDir(t.dir, name), name)).toThrow('This backup’s manifest is damaged (file name and hash differ).');
    for (const bad of ['../backups', 'backup-..', 'app.db', '', 'backup-2026/../../x']) expect(() => stageRestore(t.dir, bad, clock())).toThrow('That is not the name of a backup.');
    fs.writeFileSync(manifestFile(name), '{');
    expect(listBackups(t.dir)).toEqual([{ ok: false, name, reason: 'This backup has no readable manifest. Use another backup.' }]);
    expect(pendingRestore(t.dir)).toBeNull();
  });

  it('puts the library back when it cannot be moved aside or the backup cannot be put in place', async () => {
    const { name } = await libraryWithBackup();
    for (const failAt of [2, 3]) {
      // Calls: 1 moves app.db aside, 2 moves the library folders aside (app.db-wal and -shm are gone once closed),
      // 3 puts the restored app.db in place.
      let calls = 0;
      const rename = (a: string, b: string) => {
        // An error that is not retried (a brief EBUSY or EPERM is: the next test).
        if (++calls === failAt) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
        move(a, b, () => { calls--; });
      };
      stageRestore(t.dir, name, clock());
      const out = await applyPendingRestore(t.dir, clock(), undefined, { rename });
      expect(out).toMatchObject({ failed: expect.stringMatching(/Nothing was changed\.$/) });
      expect(pendingRestore(t.dir)).toBeNull();
      const core = await open();
      expect(titles(core)).toEqual(['Paper B']);
      core.close();
    }
  });

  it.each(GROUP_LISTS)('M23-04: the list of groups (%s) is this computer’s, not the backup’s; a library that cannot be read leaves the backup’s', async (key) => {
    const groups = (value?: string | null) => {
      const db = new DatabaseSync(path.join(t.dir, 'app.db'));
      try {
        if (typeof value === 'string') db.prepare('insert into setting(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, value);
        if (value === null) db.prepare('delete from setting where key = ?').run(key);
        return (db.prepare('select value from setting where key = ?').get(key) as { value: string } | undefined)?.value ?? null;
      } finally {
        db.close();
      }
    };
    (await open()).close();
    groups('{"at":"the backup"}');
    const core = await open();
    const name = path.basename((await core.runBackup()).dir);
    core.close();
    const restore = async () => {
      stageRestore(t.dir, name, clock());
      expect(await applyPendingRestore(t.dir, clock())).toMatchObject({ restored: { name } });
      return groups();
    };
    groups('{"at":"now"}');
    expect(await restore()).toBe('{"at":"now"}');
    groups(null);
    expect(await restore()).toBeNull();
    for (const f of ['app.db-wal', 'app.db-shm']) fs.rmSync(path.join(t.dir, f), { force: true });
    fs.writeFileSync(path.join(t.dir, 'app.db'), 'not a database');
    expect(await restore()).toBe('{"at":"the backup"}');
    (await open()).close();
  });

  it('a request can be withdrawn, and a start without one changes nothing', async () => {
    const { name } = await libraryWithBackup();
    expect(await applyPendingRestore(t.dir, clock())).toBeNull();
    stageRestore(t.dir, name, clock());
    expect(cancelRestore(t.dir)).toBe(true);
    expect(cancelRestore(t.dir)).toBe(false);
    expect(await applyPendingRestore(t.dir, clock())).toBeNull();
    const core = await open();
    expect(titles(core)).toEqual(['Paper B']);
    core.close();
  });
});

describe('an interrupted restore (review M15-01)', () => {
  const stopped = () => Object.assign(new Error('the application stopped'), { code: 'ESTOPPED' });
  const replacedEntries = () => (fs.existsSync(path.join(t.dir, 'replaced')) ? fs.readdirSync(path.join(t.dir, 'replaced')) : []);

  /**
   * Renames until the restored folders are to be moved in, and none after that. Told by what is moved, not by counting:
   * Windows can still show the journal of a database that was just closed, and it is then moved aside too.
   */
  const stoppedAtFolders = () => {
    let ended = false;
    return (a: string, b: string) => {
      ended ||= a === path.join(t.dir, 'restore-staging', 'workspaces');
      if (ended) throw stopped();
      fs.renameSync(a, b);
    };
  };

  it('is undone at the next start, wherever it stopped, even when the backup was damaged meanwhile', async () => {
    const { name } = await libraryWithBackup();
    // Renames: 1 app.db aside, 2 the library folders aside, 3 the restored app.db in, 4 the restored folders in.
    // From the stop on every rename fails, as if the application had ended there.
    for (const stopAt of [2, 3, 4]) {
      let calls = 0;
      const rename = (a: string, b: string) => {
        if (++calls >= stopAt) throw stopped();
        move(a, b, () => { calls--; });
      };
      stageRestore(t.dir, name, clock());
      await expect(applyPendingRestore(t.dir, clock(), undefined, { rename })).rejects.toThrow(RestoreStuckError);
      // The record of the exchange stays, and cannot be withdrawn as a plain request can.
      expect(pendingRestore(t.dir)).toBe(name);
      expect(cancelRestore(t.dir)).toBe(false);
      expect(replacedEntries()).toHaveLength(1);
      // The backup is damaged before the next start: undoing does not depend on it.
      const db = path.join(backupDir(t.dir, name), 'workspace.db');
      const good = fs.readFileSync(db);
      fs.writeFileSync(db, 'not a database');
      const core = await open();
      try {
        expect([stopAt, titles(core)]).toEqual([stopAt, ['Paper B']]);
        expect(core.getSnapshot().notices.map((n) => n.text)).toContainEqual(expect.stringContaining('interrupted while the libraries were being exchanged, and has been undone'));
      } finally {
        core.close();
      }
      expect(pendingRestore(t.dir)).toBeNull();
      expect(replacedEntries()).toEqual([]);
      fs.writeFileSync(db, good);
    }
  });

  it('does not start an empty library when the exchange cannot be undone, and names where the library is', async () => {
    const { name } = await libraryWithBackup();
    let ended = false;
    const rename = (a: string, b: string) => {
      if (ended || b.endsWith('workspaces')) {
        ended = true;
        throw stopped();
      }
      fs.renameSync(a, b);
    };
    stageRestore(t.dir, name, clock());
    await expect(applyPendingRestore(t.dir, clock(), undefined, { rename })).rejects.toThrow(RestoreStuckError);
    // Something now sits where the kept app.db belongs.
    fs.writeFileSync(path.join(t.dir, 'app.db'), '');
    const keep = path.join(t.dir, 'replaced', replacedEntries()[0]!);
    await expect(open()).rejects.toThrow(`Your library was set aside in ${keep}. Where its parts are now: app.db: yours in ${path.join(keep, 'app.db')}; the backup's in ${path.join(t.dir, 'restore-staging', 'app.db')}; in its place, ${path.join(t.dir, 'app.db')}.`);
    expect(fs.existsSync(path.join(keep, 'app.db'))).toBe(true);
    // Once the person clears the way, the next start puts it back.
    fs.rmSync(path.join(t.dir, 'app.db'));
    const core = await open();
    expect(titles(core)).toEqual(['Paper B']);
    core.close();
  });

  it('keeps a library put back by hand after a stuck undo, and never deletes it with the staging folder (review M16-03)', async () => {
    const { name } = await libraryWithBackup();
    // Moving the restored folders in fails, and every rename after it: the undo is stuck with the backup's app.db
    // placed in the data folder.
    const rename = stoppedAtFolders();
    stageRestore(t.dir, name, clock());
    await expect(applyPendingRestore(t.dir, clock(), undefined, { rename })).rejects.toThrow(RestoreStuckError);
    // The person follows half the message: puts the kept parts back, replacing the backup's app.db, but leaves the
    // request file.
    const keep = path.join(t.dir, 'replaced', replacedEntries()[0]!);
    fs.rmSync(path.join(t.dir, 'app.db'));
    const own = fs.readFileSync(path.join(keep, 'app.db'));
    fs.renameSync(path.join(keep, 'app.db'), path.join(t.dir, 'app.db'));
    fs.renameSync(path.join(keep, 'workspaces'), path.join(t.dir, 'workspaces'));
    // The next start leaves the person's app.db where it is: byte for byte, not moved to staging and deleted.
    expect(await applyPendingRestore(t.dir, clock())).toMatchObject({ failed: expect.stringContaining('has been undone') });
    expect(fs.readFileSync(path.join(t.dir, 'app.db')).equals(own)).toBe(true);
    const core = await open();
    try {
      expect(titles(core)).toEqual(['Paper B']);
    } finally {
      core.close();
    }
    expect(pendingRestore(t.dir)).toBeNull();
  });

  it('a stop during the undo is undone at the following start', async () => {
    const { name } = await libraryWithBackup();
    stageRestore(t.dir, name, clock());
    await expect(applyPendingRestore(t.dir, clock(), undefined, { rename: stoppedAtFolders() })).rejects.toThrow(RestoreStuckError);
    // The next start's undo stops after its first rename.
    let again = 0;
    await expect(applyPendingRestore(t.dir, clock(), undefined, { rename: (a, b) => { if (++again >= 2) throw stopped(); fs.renameSync(a, b); } })).rejects.toThrow(RestoreStuckError);
    const core = await open();
    try {
      expect(titles(core)).toEqual(['Paper B']);
    } finally {
      core.close();
    }
  });

  it('a finished exchange whose cleanup did not happen is not undone, and a half-written record is ignored (review M16-09)', async () => {
    const { name } = await libraryWithBackup();
    stageRestore(t.dir, name, clock());
    // The request and the staging folder cannot be removed after the exchange: the start still succeeds.
    const locked = () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); };
    expect(await applyPendingRestore(t.dir, clock(), undefined, { removeRequest: locked, removeStaging: locked })).toMatchObject({ restored: { name } });
    expect(fs.existsSync(path.join(t.dir, 'restore-pending.json'))).toBe(true);
    expect(pendingRestore(t.dir)).toBeNull();
    fs.writeFileSync(path.join(t.dir, 'restore-pending.json.tmp'), '{"name":');
    const core = await open();
    try {
      expect(titles(core)).toEqual(['Paper A']);
    } finally {
      core.close();
    }
    expect(fs.existsSync(path.join(t.dir, 'restore-pending.json'))).toBe(false);
    expect(fs.existsSync(path.join(t.dir, 'restore-pending.json.tmp'))).toBe(false);
    expect(fs.existsSync(path.join(t.dir, 'restore-staging'))).toBe(false);
  });

  it('a stop after every part was placed, before the exchange was recorded as done, is undone whole (review M17-06)', async () => {
    const { name } = await libraryWithBackup();
    stageRestore(t.dir, name, clock());
    await expect(applyPendingRestore(t.dir, clock(), undefined, { rename: stoppedAtFolders() })).rejects.toThrow(RestoreStuckError);
    // The fourth rename is done as well, as if the application had stopped just after it.
    fs.renameSync(path.join(t.dir, 'restore-staging', 'workspaces'), path.join(t.dir, 'workspaces'));
    expect(JSON.parse(fs.readFileSync(path.join(t.dir, 'restore-pending.json'), 'utf8'))).toMatchObject({ phase: 'placing' });
    expect(await applyPendingRestore(t.dir, clock())).toMatchObject({ failed: expect.stringContaining('has been undone') });
    const core = await open();
    try {
      expect(titles(core)).toEqual(['Paper B']);
    } finally {
      core.close();
    }
  });

  it('says that parts already put back were left as found, and reports a restore whose outcome was never shown (review M17-06)', async () => {
    const { name } = await libraryWithBackup();
    stageRestore(t.dir, name, clock());
    await expect(applyPendingRestore(t.dir, clock(), undefined, { rename: stoppedAtFolders() })).rejects.toThrow(RestoreStuckError);
    const keep = path.join(t.dir, 'replaced', replacedEntries()[0]!);
    fs.rmSync(path.join(t.dir, 'app.db'));
    fs.renameSync(path.join(keep, 'app.db'), path.join(t.dir, 'app.db'));
    expect(await applyPendingRestore(t.dir, clock())).toMatchObject({ failed: expect.stringContaining('app.db had already been put back, and was left as found') });
    // A finished exchange whose start stopped before showing it: the next start says it was restored.
    stageRestore(t.dir, name, clock());
    const locked = () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); };
    await applyPendingRestore(t.dir, clock(), undefined, { removeRequest: locked });
    // ...at an earlier start, which the report says (review M18-06).
    expect(await applyPendingRestore(t.dir, clock())).toMatchObject({ restored: { name }, earlier: true });
    expect(fs.existsSync(path.join(t.dir, 'restore-pending.json'))).toBe(false);
  });

  it('stops when the record cannot be read after the backup\u2019s library was placed (review M18-06)', async () => {
    const { name } = await libraryWithBackup();
    let calls = 0;
    stageRestore(t.dir, name, clock());
    // Stopped after app.db was set aside and the backup's app.db placed.
    // (Every later rename fails too, so the undo stops as a crash would.)
    await expect(applyPendingRestore(t.dir, clock(), undefined, { rename: (a, b) => { if (++calls > 3) throw stopped(); move(a, b, () => { calls--; }); if (calls === 3) throw stopped(); } })).rejects.toThrow(RestoreStuckError);
    fs.writeFileSync(path.join(t.dir, 'restore-pending.json'), '');
    expect(fs.existsSync(path.join(t.dir, 'app.db'))).toBe(true);
    expect(fs.existsSync(path.join(t.dir, 'restore-staging', 'app.db'))).toBe(false);
    await expect(applyPendingRestore(t.dir, clock())).rejects.toThrow(/may be the backup's/);
    expect(fs.existsSync(path.join(t.dir, 'restore-pending.json'))).toBe(true);
    expect(fs.readdirSync(path.join(t.dir, 'replaced', replacedEntries()[0]!))).toContain('app.db');
  });

  it('is not stopped by the kept library of an earlier, finished restore when a staging folder is only part-copied (review M19-13)', async () => {
    const { name } = await libraryWithBackup();
    stageRestore(t.dir, name, clock());
    expect(await applyPendingRestore(t.dir, clock())).toMatchObject({ restored: expect.anything() });
    const earlier = replacedEntries();
    expect(earlier).toHaveLength(1);
    expect(fs.readdirSync(path.join(t.dir, 'replaced', earlier[0]!))).toContain('restore-finished');
    // Later: a staging folder copied in part (no app.db yet), and a record that cannot be read.
    fs.mkdirSync(path.join(t.dir, 'restore-staging', 'files'), { recursive: true });
    fs.writeFileSync(path.join(t.dir, 'restore-pending.json'), '');
    expect(await applyPendingRestore(t.dir, clock())).toMatchObject({ failed: 'The request to restore a backup could not be read.' });
    // The library in place was not touched, nor the kept one.
    expect(fs.existsSync(path.join(t.dir, 'app.db'))).toBe(true);
    expect(fs.readdirSync(path.join(t.dir, 'replaced', earlier[0]!))).toContain('app.db');
  });

  it('stops, without removing anything, when the record cannot be read and the library is set aside (review M17-06)', async () => {
    const { name } = await libraryWithBackup();
    let calls = 0;
    stageRestore(t.dir, name, clock());
    await expect(applyPendingRestore(t.dir, clock(), undefined, { rename: (a, b) => { if (++calls >= 2) throw stopped(); move(a, b, () => { calls--; }); } })).rejects.toThrow(RestoreStuckError);
    // A power failure left the record empty, with app.db already set aside.
    fs.writeFileSync(path.join(t.dir, 'restore-pending.json'), '');
    expect(fs.existsSync(path.join(t.dir, 'app.db'))).toBe(false);
    await expect(applyPendingRestore(t.dir, clock())).rejects.toThrow(/could not be read, and the data folder has no library/);
    expect(fs.existsSync(path.join(t.dir, 'restore-pending.json'))).toBe(true);
    expect(fs.readdirSync(path.join(t.dir, 'replaced', replacedEntries()[0]!))).toContain('app.db');
    // An unreadable record with the library in place is simply withdrawn, as before.
    const keep = path.join(t.dir, 'replaced', replacedEntries()[0]!);
    fs.renameSync(path.join(keep, 'app.db'), path.join(t.dir, 'app.db'));
    expect(await applyPendingRestore(t.dir, clock())).toMatchObject({ failed: 'The request to restore a backup could not be read.' });
  });

  it('a brief hold on its own record does not fail a restore; a lasting one, or another fault, is said at once', async () => {
    const { name } = await libraryWithBackup();
    const real = fs.renameSync.bind(fs);
    let left = 0;
    let code = 'EPERM';
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (String(b).endsWith('restore-pending.json') && left-- > 0) throw Object.assign(new Error(code), { code });
      real(a, b);
    });
    try {
      left = 2;
      stageRestore(t.dir, name, clock());
      left = 2;
      expect(await applyPendingRestore(t.dir, clock())).toMatchObject({ restored: { name } });
      left = 1;
      code = 'ENOSPC';
      expect(() => stageRestore(t.dir, name, clock())).toThrow('ENOSPC');
      left = Infinity;
      code = 'EBUSY';
      expect(() => stageRestore(t.dir, name, clock())).toThrow('EBUSY');
    } finally {
      spy.mockRestore();
    }
  });

  it('retries a rename that another program briefly blocks, and gives up only on a lasting block', async () => {
    const { name } = await libraryWithBackup();
    let failures = 2;
    const waits: number[] = [];
    const rename = (a: string, b: string) => {
      if (failures-- > 0) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      fs.renameSync(a, b);
    };
    stageRestore(t.dir, name, clock());
    expect(await applyPendingRestore(t.dir, clock(), undefined, { rename, sleep: async (ms) => { waits.push(ms); } })).toMatchObject({ restored: { name } });
    expect(waits).toEqual([50, 100]);
    const core = await open();
    expect(titles(core)).toEqual(['Paper A']);
    core.close();
    // A block that lasts: every wait is spent, then the library is put back.
    const always = (a: string, b: string) => {
      if (b.includes('replaced')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      fs.renameSync(a, b);
    };
    waits.length = 0;
    stageRestore(t.dir, name, clock());
    expect(await applyPendingRestore(t.dir, clock(), undefined, { rename: always, sleep: async (ms) => { waits.push(ms); } })).toMatchObject({ failed: expect.stringContaining('could not be moved aside') });
    expect(waits).toEqual([50, 100, 200, 400, 800, 1600]);
    expect(replacedEntries().filter((e) => fs.readdirSync(path.join(t.dir, 'replaced', e)).length === 0)).toEqual([]);
  });

  it('starts even when the staging folder cannot be removed, and does not repeat the request', async () => {
    const { name } = await libraryWithBackup();
    const removeStaging = () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); };
    stageRestore(t.dir, name, clock());
    expect(await applyPendingRestore(t.dir, clock(), undefined, { removeStaging })).toMatchObject({ restored: { name } });
    expect(pendingRestore(t.dir)).toBeNull();
    // A failed restore as well: its request goes even though the staging folder stays.
    fs.writeFileSync(path.join(backupDir(t.dir, name), 'app.db'), 'damaged');
    stageRestore(t.dir, name, clock());
    expect(await applyPendingRestore(t.dir, clock(), undefined, { removeStaging })).toMatchObject({ failed: expect.stringContaining('does not match its manifest') });
    expect(pendingRestore(t.dir)).toBeNull();
  });

  it('tells a full disk from a missing file', async () => {
    const { name } = await libraryWithBackup();
    const spy = vi.spyOn(fs.promises, 'copyFile').mockRejectedValueOnce(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }));
    try {
      stageRestore(t.dir, name, clock());
      expect(await applyPendingRestore(t.dir, clock())).toMatchObject({ failed: 'There is not enough free space on the disk to restore this backup. Free some space, then try again.' });
    } finally {
      spy.mockRestore();
    }
    const core = await open();
    expect(titles(core)).toEqual(['Paper B']);
    core.close();
  });
});

describe('restoring through the core (REQ-GEN-10)', () => {
  it('lists backups, restores one on the next start, and says so in a notice', async () => {
    const { name } = await libraryWithBackup();
    const core = await open();
    let restarts = 0;
    core.onRestartRequested(() => restarts++);
    const listed = await core.listBackups();
    expect(listed).toEqual([expect.objectContaining({ name, files: 1, otherLibrary: false, problem: null })]);
    await core.restoreBackup(name);
    expect(restarts).toBe(1);
    expect(pendingRestore(t.dir)).toBe(name);
    // The library open now is not touched until the next start.
    expect(titles(core)).toEqual(['Paper B']);
    core.close();
    const again = await open();
    try {
      expect(titles(again)).toEqual(['Paper A']);
      const notice = again.getSnapshot().notices.map((n) => `${n.kind}: ${n.text}`).join('\n');
      expect(notice).toMatch(/^success: Restored the backup of 2026-12-18 10:00\. The library it replaced is kept, unchanged, in .*replaced/m);
      expect(pendingRestore(t.dir)).toBeNull();
      // The restored settings were saved before that backup was written; the backup itself is the last one (M15-05).
      expect(again.getSnapshot().settings.backup.lastBackup).toBe(listed[0]!.createdAt);
    } finally {
      again.close();
    }
  });

  it('refuses a damaged backup with its reason, asks for no restart, and says at start when a restore failed', async () => {
    const { name } = await libraryWithBackup();
    const core = await open();
    let restarts = 0;
    core.onRestartRequested(() => restarts++);
    editManifest(name, (m) => { m.format = 'something-else'; });
    expect((await core.listBackups())[0]!.problem).toMatch(/not a ResearchBase backup/);
    await expect(core.restoreBackup(name)).rejects.toThrow(RefusedError);
    await expect(core.restoreBackup('../app.db')).rejects.toThrow(/not the name of a backup/);
    expect(restarts).toBe(0);
    expect(pendingRestore(t.dir)).toBeNull();
    // A manifest that is right when asked, and a file damaged before the next start.
    editManifest(name, (m) => { m.format = 'researchbase-backup/1'; });
    await core.restoreBackup(name);
    core.close();
    fs.appendFileSync(path.join(backupDir(t.dir, name), 'workspace.db'), 'x');
    const again = await open();
    try {
      expect(titles(again)).toEqual(['Paper B']);
      expect(again.getSnapshot().notices.map((n) => `${n.kind}: ${n.text}`).join('\n')).toMatch(/^warning: The backup backup-.* was not restored: .* Your library was left as it was\.$/m);
    } finally {
      again.close();
    }
  });

  it('marks a backup of another library', async () => {
    const { name } = await libraryWithBackup();
    editManifest(name, (m) => { m.ownerId = '01900000-0000-7000-8000-000000000001'; });
    const core = await open();
    try {
      expect((await core.listBackups())[0]!.otherLibrary).toBe(true);
    } finally {
      core.close();
    }
  });
});

describe('a start that fails', () => {
  it('closes the databases it opened, so their files can be moved (on Windows an open file cannot)', async () => {
    const core = await open();
    const ws = core.getSnapshot().workspaces.find((w) => w.kind === 'personal')!.id;
    core.close();
    const wsDb = path.join(t.dir, 'workspaces', ws, 'workspace.db');
    for (const f of [wsDb, `${wsDb}-wal`, `${wsDb}-shm`]) if (fs.existsSync(f)) fs.rmSync(f);
    fs.writeFileSync(wsDb, Buffer.alloc(8192, 7));
    await expect(open()).rejects.toThrow();
    // app.db was opened before the workspace failed; it must be closed again.
    const app = path.join(t.dir, 'app.db');
    fs.renameSync(app, `${app}.moved`);
    fs.renameSync(`${app}.moved`, app);
  });
});
