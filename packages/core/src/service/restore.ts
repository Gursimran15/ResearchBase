import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from '../db/sqlite';
import { APP_MIGRATIONS, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { hashFileAsync } from '../store/files';

/**
 * Restoring a backup written by `LocalCore.runBackup` (REQ-GEN-10, REQ-DATA-04, TC-REC-01).
 *
 * A restore never touches an open database. It is asked for while the library is open (`stageRestore`, which checks
 * the backup's manifest and records the request), and done at the next start of the core, before any database is
 * opened (`applyPendingRestore`): every file of the backup is copied into a staging folder and checked against the
 * manifest's SHA-256 and size, the databases are checked by SQLite, and only then are the current library and the
 * staged one exchanged by renaming. The library that was replaced is kept, whole, in `replaced/<time>/`; nothing is
 * deleted.
 *
 * The exchange is recorded in the request file before its first move and again before the backup is put in place
 * (review M15-01). A start that finds such a record undoes the exchange before anything else: the library goes back
 * where it was and the person is told to ask again. If it cannot be undone, the start stops with a message naming the
 * folder that holds the library; an empty library is never started in its place. Renames are retried briefly on
 * Windows, where another program (a virus scanner reading the new copies) may hold a file for a moment.
 */

export const BACKUP_FORMAT = 'researchbase-backup/1';
export const PENDING_FILE = 'restore-pending.json';
const STAGING = 'restore-staging';
const REPLACED = 'replaced';
/** Written into a set-aside library's folder once its exchange finished: that folder is a kept copy, not a library in flight (review M19-13). */
const FINISHED_MARK = 'restore-finished';

/** Backup folders are named by `runBackup`; a restore names one of them, never a path. */
const BACKUP_NAME = /^backup-[0-9TZ-]{10,40}$/;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_ENTRY = /^files\/([0-9a-f]{64})$/;

/** A backup that cannot be restored; the message is for the person. */
export class BackupError extends Error {
  override name = 'BackupError';
}

/** An interrupted exchange that could not be undone: the core must not start. The message names the folders. */
export class RestoreStuckError extends Error {
  override name = 'RestoreStuckError';
}

export interface BackupSummary {
  /** The backup folder's name under `backups/`. */
  name: string;
  createdAt: string;
  workspaceId: string;
  ownerId: string;
  application: string;
  schema: { workspace: number; app: number };
  /** Stored PDF files in the backup. */
  files: number;
  /** Bytes of every entry together. */
  bytes: number;
}

interface Entry {
  path: string;
  sha256: string;
  size: number;
}

/** The schemas this build can open; a backup from a newer one is refused. */
export const CURRENT_SCHEMA = { workspace: WORKSPACE_MIGRATIONS.length, app: APP_MIGRATIONS.length } as const;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** The folder of a named backup, or a BackupError when the name is not one `runBackup` writes. */
export function backupDir(dataDir: string, name: string): string {
  if (typeof name !== 'string' || !BACKUP_NAME.test(name)) throw new BackupError('That is not the name of a backup. Choose one from the list.');
  return path.join(dataDir, 'backups', name);
}

/** Reads and checks a backup's manifest: its form, its entries and its schema versions. Hashes nothing. */
export function readManifest(dir: string, name: string, current = CURRENT_SCHEMA): { summary: BackupSummary; entries: Entry[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  } catch {
    throw new BackupError('This backup has no readable manifest. Use another backup.');
  }
  const bad = (why: string) => new BackupError(`This backup’s manifest is damaged (${why}). Use another backup.`);
  if (!isObj(raw) || raw.format !== BACKUP_FORMAT) throw new BackupError('This is not a ResearchBase backup, or it was written by a version that cannot be read. Choose a backup that ResearchBase made, or update ResearchBase.');
  const { workspaceId, ownerId, createdAt, application, schema, entries } = raw;
  if (typeof workspaceId !== 'string' || !ID.test(workspaceId)) throw bad('library');
  if (typeof ownerId !== 'string' || !ID.test(ownerId)) throw bad('owner');
  if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) throw bad('date');
  if (!isObj(schema) || !isCount(schema.workspace) || !isCount(schema.app)) throw bad('schema');
  if (!Array.isArray(entries)) throw bad('entries');
  if (schema.workspace > current.workspace || schema.app > current.app) {
    throw new BackupError('This backup was made by a newer version of ResearchBase. Update ResearchBase, then restore it.');
  }
  const seen = new Set<string>();
  const list: Entry[] = [];
  for (const e of entries) {
    if (!isObj(e) || typeof e.path !== 'string' || typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256) || !isCount(e.size)) throw bad('entry');
    const file = FILE_ENTRY.exec(e.path);
    // Only the two databases and stored files by their hash: no other path, so no entry can point outside the backup.
    if (e.path !== 'workspace.db' && e.path !== 'app.db' && !file) throw bad('entry path');
    if (file && file[1] !== e.sha256) throw bad('file name and hash differ');
    if (seen.has(e.path)) throw bad('entry repeated');
    seen.add(e.path);
    list.push({ path: e.path, sha256: e.sha256, size: e.size });
  }
  if (!seen.has('workspace.db') || !seen.has('app.db')) throw bad('a database is missing');
  return {
    summary: {
      name, createdAt, workspaceId, ownerId,
      application: typeof application === 'string' ? application.slice(0, 64) : 'unknown',
      schema: { workspace: schema.workspace, app: schema.app },
      files: list.filter((e) => FILE_ENTRY.test(e.path)).length,
      bytes: list.reduce((n, e) => n + e.size, 0),
    },
    entries: list,
  };
}

/** The backups in the data folder, newest first; a folder whose manifest cannot be read is listed with its reason. */
export function listBackups(dataDir: string): ({ ok: true; backup: BackupSummary } | { ok: false; name: string; reason: string })[] {
  let names: string[];
  try {
    names = fs.readdirSync(path.join(dataDir, 'backups')).filter((n) => BACKUP_NAME.test(n));
  } catch {
    return [];
  }
  return names
    .sort()
    .reverse()
    .map((name) => {
      try {
        return { ok: true as const, backup: readManifest(backupDir(dataDir, name), name).summary };
      } catch (e) {
        return { ok: false as const, name, reason: e instanceof BackupError ? e.message : 'This backup could not be read.' };
      }
    });
}

/**
 * Copies a backup into `staging` in the data folder's own layout and checks every copy against the manifest, then
 * opens the copied databases and checks them: SQLite's integrity, the schema the manifest states, and that both
 * belong to the library and owner the manifest names.
 */
export async function stageBackup(dir: string, name: string, staging: string, current = CURRENT_SCHEMA): Promise<BackupSummary> {
  const { summary, entries } = readManifest(dir, name, current);
  fs.rmSync(staging, { recursive: true, force: true });
  const wsDir = path.join(staging, 'workspaces', summary.workspaceId);
  fs.mkdirSync(path.join(wsDir, 'files'), { recursive: true });
  for (const e of entries) {
    const file = FILE_ENTRY.exec(e.path);
    const target = e.path === 'app.db' ? path.join(staging, 'app.db') : e.path === 'workspace.db' ? path.join(wsDir, 'workspace.db') : path.join(wsDir, 'files', file![1]!.slice(0, 2), file![1]!);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try {
      await fs.promises.copyFile(path.join(dir, ...e.path.split('/')), target);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') throw new BackupError(`This backup is incomplete: ${e.path} is missing. Use another backup.`);
      if (code === 'ENOSPC') throw new BackupError('There is not enough free space on the disk to restore this backup. Free some space, then try again.');
      throw new BackupError(`${e.path} could not be copied from this backup (${code ?? 'unknown error'}). Check the disk, then try again.`);
    }
    const size = (await fs.promises.stat(target)).size;
    if (size !== e.size || (await hashFileAsync(target)) !== e.sha256) throw new BackupError(`This backup is damaged: ${e.path} does not match its manifest. Use another backup.`);
  }
  const check = (file: string, label: string, schema: number, owner: (db: ReturnType<typeof openDatabase>) => boolean) => {
    let db: ReturnType<typeof openDatabase> | null = null;
    try {
      db = openDatabase(file);
      const ok = (db.prepare('pragma quick_check').all() as { quick_check: string }[]).map((r) => r.quick_check);
      if (ok.length !== 1 || ok[0] !== 'ok') throw new BackupError(`This backup’s ${label} is damaged. Use another backup.`);
      const version = (db.prepare('pragma user_version').get() as { user_version: number }).user_version;
      if (version !== schema) throw new BackupError(`This backup’s ${label} does not match its manifest. Use another backup.`);
      if (!owner(db)) throw new BackupError(`This backup’s ${label} belongs to another library. Use another backup.`);
    } catch (e) {
      if (e instanceof BackupError) throw e;
      throw new BackupError(`This backup’s ${label} cannot be opened. Use another backup.`);
    } finally {
      db?.close();
    }
  };
  check(path.join(staging, 'app.db'), 'settings database', summary.schema.app, (db) => {
    const row = db.prepare("select id from workspace where kind = 'personal'").get() as { id: string } | undefined;
    return row?.id === summary.workspaceId;
  });
  check(path.join(wsDir, 'workspace.db'), 'library database', summary.schema.workspace, (db) => {
    const row = db.prepare("select value from meta where key = 'owner'").get() as { value: string } | undefined;
    return !row || row.value === summary.ownerId;
  });
  return summary;
}

interface Pending {
  name: string;
  requestedAt: string;
  /** Set once the exchange has begun: the folder under `replaced/` that holds the current library, and how far. */
  keep?: string;
  /** `done`: the exchange finished; only cleanup was left (review M16-09). */
  phase?: 'moving' | 'placing' | 'done';
  /** From `placing` on: the parts of the current library that were moved aside (review M16-03). */
  moved?: string[];
}

const KEEP_NAME = /^[0-9TZ-]{10,40}$/;

function writePending(dataDir: string, p: Pending): void {
  const file = path.join(dataDir, PENDING_FILE);
  const tmp = `${file}.tmp`;
  // Flushed to the disk before it replaces the record, so a power failure leaves the old record or the new one,
  // never one that cannot be read (review M17-06).
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(p));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  // A virus scanner or an indexer may hold a file just written for a moment, as for the library's own files.
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (i >= RETRY_MS.length || !TRANSIENT.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS[i]!);
    }
  }
}

function readPending(dataDir: string): Pending | null {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(path.join(dataDir, PENDING_FILE), 'utf8'));
    if (!isObj(v) || typeof v.name !== 'string') return null;
    const p: Pending = { name: v.name, requestedAt: typeof v.requestedAt === 'string' ? v.requestedAt : '' };
    if (v.phase !== undefined || v.keep !== undefined) {
      // A record of an exchange names its folder by its stamp only, never a path.
      if ((v.phase !== 'moving' && v.phase !== 'placing' && v.phase !== 'done') || typeof v.keep !== 'string' || !KEEP_NAME.test(v.keep)) return null;
      p.phase = v.phase;
      p.keep = v.keep;
      if (v.moved !== undefined) {
        if (!Array.isArray(v.moved) || !v.moved.every((x) => typeof x === 'string' && LIBRARY_PARTS.includes(x))) return null;
        p.moved = v.moved as string[];
      }
    }
    return p;
  } catch {
    return null;
  }
}

/** Records a request to restore the named backup at the next start, after checking its manifest. */
export function stageRestore(dataDir: string, name: string, now: string, current = CURRENT_SCHEMA): BackupSummary {
  const { summary } = readManifest(backupDir(dataDir, name), name, current);
  writePending(dataDir, { name, requestedAt: now });
  return summary;
}

/** Withdraws a restore requested and not yet begun; one whose exchange has begun is finished or undone at start. */
export function cancelRestore(dataDir: string): boolean {
  const p = readPending(dataDir);
  if (!fs.existsSync(path.join(dataDir, PENDING_FILE)) || p?.phase) return false;
  fs.rmSync(path.join(dataDir, PENDING_FILE), { force: true });
  return true;
}

export function pendingRestore(dataDir: string): string | null {
  const p = readPending(dataDir);
  // A finished exchange left only its cleanup: nothing is pending.
  return p && p.phase !== 'done' ? p.name : null;
}

/** `earlier`: the exchange was finished at an earlier start, whose report may not have been shown (review M18-06). */
export type RestoreOutcome = { restored: BackupSummary; keptAt: string; earlier?: true } | { failed: string; name: string | null };

/** The parts of the data folder that make up the library; backups, logs and the rest stay where they are. */
const LIBRARY_PARTS = ['app.db', 'app.db-wal', 'app.db-shm', 'workspaces'];
/** What a staged backup puts in place. */
const RESTORED_PARTS = ['app.db', 'workspaces'];
/** Errors on Windows when another program holds a file for a moment. */
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRY_MS = [50, 100, 200, 400, 800, 1600];

export interface RestoreOps {
  rename?: (a: string, b: string) => void;
  sleep?: (ms: number) => Promise<void>;
  /** Removes the staging folder. */
  removeStaging?: (dir: string) => void;
  /** Removes the request file. */
  removeRequest?: (file: string) => void;
}

/**
 * The groups joined on this computer are not part of what a backup restores (review M23-04): their copies stay where
 * they are, and an older list would lose sight of some, bring back ones removed since, and name this computer by a
 * device it no longer is. That holds for the groups of a server (`groups`) and those in a shared folder
 * (`folder-groups`, ADR 0062), each of whose copies is also in the data folder and not in a backup, and the copies of
 * those removed here whose removal may not have finished (`folder-groups-removing`, R6-4g-03). Called with the
 * backup staged. The current library is read from a copy, so nothing of it is touched before the exchange; one that
 * cannot be read has no list to keep.
 */
export const GROUP_LISTS = ['groups', 'folder-groups', 'folder-groups-removing'] as const;
function keepGroups(dataDir: string, staging: string): void {
  if (!fs.existsSync(path.join(dataDir, 'app.db'))) return;
  const copy = path.join(staging, 'current');
  const values = new Map<string, string | null>();
  try {
    fs.mkdirSync(copy);
    // With the log of changes not yet in the file itself, as after a crash.
    for (const f of ['app.db', 'app.db-wal']) if (fs.existsSync(path.join(dataDir, f))) fs.copyFileSync(path.join(dataDir, f), path.join(copy, f));
    const db = openDatabase(path.join(copy, 'app.db'));
    try {
      for (const key of GROUP_LISTS) values.set(key, (db.prepare('select value from setting where key = ?').get(key) as { value: string } | undefined)?.value ?? null);
    } finally {
      db.close();
    }
  } catch {
    return;
  } finally {
    fs.rmSync(copy, { recursive: true, force: true, maxRetries: 5 });
  }
  const db = openDatabase(path.join(staging, 'app.db'));
  try {
    for (const [key, value] of values) {
      if (value === null) db.prepare('delete from setting where key = ?').run(key);
      else db.prepare('insert into setting(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, value);
    }
  } finally {
    db.close();
  }
}

/**
 * Done at start, before any database is opened: restores the backup a person asked for, if any. Returns null when
 * nothing was asked; otherwise what happened, for the person. A failed restore leaves the library as it was and
 * withdraws the request, so the application starts. Throws RestoreStuckError when an exchange could not be undone.
 */
export async function applyPendingRestore(dataDir: string, now: string, current = CURRENT_SCHEMA, ops: RestoreOps = {}): Promise<RestoreOutcome | null> {
  const pendingFile = path.join(dataDir, PENDING_FILE);
  // A record whose writing stopped before its rename was never made (review M16-09).
  try {
    fs.rmSync(`${pendingFile}.tmp`, { force: true });
  } catch {
    /* left for later */
  }
  if (!fs.existsSync(pendingFile)) return null;
  const staging = path.join(dataDir, STAGING);
  const sleep = ops.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const renameOnce = ops.rename ?? fs.renameSync;
  const rename = async (a: string, b: string) => {
    for (let i = 0; ; i++) {
      try {
        renameOnce(a, b);
        return;
      } catch (e) {
        if (i >= RETRY_MS.length || !TRANSIENT.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
        await sleep(RETRY_MS[i]!);
      }
    }
  };
  /** Cleanup never fails a start: what cannot be removed now is removed at a later restore. */
  const quietly = (f: () => void) => {
    try {
      f();
    } catch {
      /* left for later */
    }
  };
  /**
   * Ends the request (first, so a stop after it restores nothing twice), then the staging folder. Neither fails a
   * start: a request that cannot be removed now is one whose outcome is already settled (a finished exchange is
   * recorded as done before this; a failed one has nothing left to undo), and is removed at a later start.
   */
  const finish = <T extends RestoreOutcome>(outcome: T): T => {
    quietly(() => (ops.removeRequest ?? ((f: string) => fs.rmSync(f, { force: true })))(pendingFile));
    quietly(() => (ops.removeStaging ?? ((d: string) => fs.rmSync(d, { recursive: true, force: true })))(staging));
    return outcome;
  };
  const keepDir = (p: Pending) => path.join(dataDir, REPLACED, p.keep!);
  /** Puts the library back where it was: what was placed goes back to staging, what was kept comes back. */
  /** Parts the undo found where the record did not expect them, and left as they were (review M17-06). */
  const leftAsFound: string[] = [];
  const undo = async (p: Pending) => {
    const keep = keepDir(p);
    if (p.phase === 'placing') {
      // In this phase every part of the old library that was moved aside is in `keep`, so a part in the data folder
      // that is no longer in staging was placed by this exchange. Except when its kept counterpart is gone: then
      // someone already put the old part back (after a stuck undo, by hand), and it is the library; it stays
      // (review M16-03).
      const moved = new Set(p.moved ?? LIBRARY_PARTS);
      for (const part of RESTORED_PARTS) {
        if (moved.has(part) && !fs.existsSync(path.join(keep, part))) {
          leftAsFound.push(part);
          continue;
        }
        if (fs.existsSync(path.join(dataDir, part)) && !fs.existsSync(path.join(staging, part))) await rename(path.join(dataDir, part), path.join(staging, part));
      }
    }
    for (const part of LIBRARY_PARTS) {
      if (!fs.existsSync(path.join(keep, part))) continue;
      if (fs.existsSync(path.join(dataDir, part))) throw new Error(`${part} is both in the data folder and in ${keep}`);
      await rename(path.join(keep, part), path.join(dataDir, part));
    }
    quietly(() => fs.rmdirSync(keep));
  };
  /**
   * Where each part is now, and whose it is (reviews M16-03, M17-06): in the kept folder, your library's; in staging,
   * the backup's; in the data folder, your library's if its kept counterpart is gone, otherwise the backup's.
   */
  const whereNow = (p: Pending) =>
    RESTORED_PARTS.map((part) => {
      const kept = path.join(keepDir(p), part);
      const inData = path.join(dataDir, part);
      const yours = fs.existsSync(kept) ? kept : fs.existsSync(inData) ? inData : null;
      const backup = fs.existsSync(path.join(staging, part)) ? path.join(staging, part) : null;
      const inItsPlace = fs.existsSync(kept) && fs.existsSync(inData) ? inData : null;
      return `${part}: yours ${yours ? `in ${yours}` : 'not found'}${backup ? `; the backup's in ${backup}` : ''}${inItsPlace ? `; in its place, ${inItsPlace}` : ''}`;
    }).join('. ');
  const stuck = (p: Pending, e: unknown) =>
    new RestoreStuckError(
      `A restore of a backup was interrupted and could not be undone (${e instanceof Error ? e.message : String(e)}). Your library was set aside in ${keepDir(p)}. ` +
        `Where its parts are now: ${whereNow(p)}. ResearchBase tries again at its next start. If this repeats, close it, ` +
        `put your parts back into ${dataDir} in place of the backup's, then delete ${pendingFile}.`,
    );

  const pending = readPending(dataDir);
  if (!pending) {
    // A record that cannot be read while a set-aside library exists, and either the data folder has none or the
    // backup's library has left its staging folder (it was placed): an exchange was under way, and the library in
    // the data folder may be the backup's. Nothing is guessed and nothing is removed; the start stops and says where it is (reviews
    // M17-06, M18-06).
    const replaced = path.join(dataDir, REPLACED);
    // Folders of finished restores are kept copies and say nothing about this one (review M19-13).
    const setAside = fs.existsSync(replaced)
      ? fs.readdirSync(replaced).filter((d) => fs.existsSync(path.join(replaced, d, 'app.db')) && !fs.existsSync(path.join(replaced, d, FINISHED_MARK)))
      : [];
    const noLibrary = !fs.existsSync(path.join(dataDir, 'app.db'));
    const placed = fs.existsSync(staging) && !fs.existsSync(path.join(staging, 'app.db'));
    if (setAside.length && (noLibrary || placed)) {
      throw new RestoreStuckError(
        `The record of a restore could not be read, and ${noLibrary ? 'the data folder has no library' : `the library in ${dataDir} may be the backup's`}. Your library is most likely the latest folder in ${replaced} (${setAside.sort().at(-1)}). ` +
          `Close ResearchBase, move what that folder holds back into ${dataDir}${noLibrary ? '' : ' in place of what is there'}, then delete ${pendingFile}.`,
      );
    }
    return finish({ failed: 'The request to restore a backup could not be read.', name: null });
  }
  const { name } = pending;
  if (pending.phase === 'done') {
    // The exchange finished; only its cleanup was left. Its outcome may never have been shown (a stop just after
    // the exchange), so it is reported again rather than not at all (review M17-06).
    let restored: BackupSummary | null = null;
    try {
      restored = readManifest(backupDir(dataDir, name), name, current).summary;
    } catch {
      /* the backup was removed since: nothing to name */
    }
    const kept = keepDir(pending);
    if (fs.existsSync(kept)) quietly(() => fs.writeFileSync(path.join(kept, FINISHED_MARK), ''));
    finish({ failed: '', name });
    return restored ? { restored, keptAt: fs.existsSync(kept) ? kept : '', earlier: true } : null;
  }
  if (pending.phase) {
    // The application stopped during an exchange: undo it before anything opens the library.
    try {
      await undo(pending);
    } catch (e) {
      throw stuck(pending, e);
    }
    return finish({
      failed:
        'It was interrupted while the libraries were being exchanged, and has been undone. Choose the backup again to restore it.' +
        (leftAsFound.length ? ` ${leftAsFound.join(' and ')} had already been put back, and ${leftAsFound.length > 1 ? 'were' : 'was'} left as found.` : ''),
      name,
    });
  }

  let summary: BackupSummary;
  try {
    summary = await stageBackup(backupDir(dataDir, name), name, staging, current);
    keepGroups(dataDir, staging);
  } catch (e) {
    return finish({ failed: e instanceof BackupError ? e.message : 'The backup could not be copied.', name });
  }
  // The current library moves aside whole, then the staged one moves in; recorded before each phase, undone on failure.
  const record: Pending = { ...pending, keep: now.replace(/[:.]/g, '-'), phase: 'moving' };
  const keep = keepDir(record);
  const undoOrStop = async (p: Pending, message: string) => {
    try {
      await undo(p);
    } catch (e) {
      throw stuck(p, e);
    }
    return finish({ failed: message, name });
  };
  try {
    fs.mkdirSync(keep, { recursive: true });
    writePending(dataDir, record);
  } catch {
    quietly(() => fs.rmdirSync(keep));
    return finish({ failed: 'The restore could not be recorded in the data folder. Nothing was changed.', name });
  }
  let moved = 0;
  try {
    for (const part of LIBRARY_PARTS) {
      if (!fs.existsSync(path.join(dataDir, part))) continue;
      await rename(path.join(dataDir, part), path.join(keep, part));
      moved++;
    }
  } catch {
    return undoOrStop(record, 'The current library could not be moved aside (is another program using its files?). Nothing was changed.');
  }
  const placing: Pending = { ...record, phase: 'placing', moved: LIBRARY_PARTS.filter((part) => fs.existsSync(path.join(keep, part))) };
  try {
    writePending(dataDir, placing);
    for (const part of RESTORED_PARTS) await rename(path.join(staging, part), path.join(dataDir, part));
  } catch {
    return undoOrStop(placing, 'The backup could not be put in place. Nothing was changed.');
  }
  // Recorded as done before any cleanup: whatever happens to the cleanup, the next start never undoes a finished
  // exchange (review M16-09). If even this cannot be written, the start fails, and the next one undoes it whole.
  writePending(dataDir, { ...placing, phase: 'done' });
  if (moved) quietly(() => fs.writeFileSync(path.join(keep, FINISHED_MARK), ''));
  const done = finish({ restored: summary, keptAt: moved ? keep : '' });
  if (!moved) quietly(() => fs.rmdirSync(keep));
  return done;
}
