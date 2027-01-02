import fs from 'node:fs';
import path from 'node:path';
import { backup } from 'node:sqlite';
import { APP_MIGRATIONS, migrate, MigrationError, NewerSchemaError, schemaVersion, WORKSPACE_MIGRATIONS } from './migrations';
import { openDatabase } from './sqlite';

/**
 * Every database of a data folder brought to this version's schema at once, before anything opens them (ADR 0064 §9.5,
 * REQ-UPD-06): `app.db`, the personal library and each group's database. Each one that needs migrating is copied first,
 * beside it in its folder's `backups` as a single migration always did (`<label>-schema<from>-<time>.db`); if any of
 * them fails, every one already changed is put back from its copy, so the version before still opens them all. One a
 * later version made is refused before anything is changed. Other library folders (not this person's) are left alone,
 * as the start says.
 *
 * `app.db` and the personal library must open. A group's database that cannot be opened or read (damaged, or held by
 * another program) is left out and named in `skipped`, as a group that fails to open always was: it is fetched again
 * from its server or folder, and must not keep the person from their own library (review R7-3-03).
 */
export interface MigrationSteps { app: readonly string[]; workspace: readonly string[] }

/** A database that could not be put back, the copy that holds it as it was, and its schema version then. */
export interface LeftChanged { which: string; file: string; copy: string; before: number }

/**
 * Where a migration failed, and whether every database was put back as it was; `backup` is the failed one's copy.
 * `left` names each database that could not be put back, with its copy (review R7-3b-01).
 */
export class MigrationsUndoneError extends MigrationError {
  constructor(step: number, backup: string, cause: unknown, readonly which: string, readonly restored: boolean, readonly left: readonly LeftChanged[] = []) {
    super(step, backup, cause);
  }
}

/** The record of an unfinished restore exists and cannot be read; nothing was changed (review R7-4-08). */
export class UndoRecordUnreadableError extends Error {
  constructor(readonly file: string) {
    super(`the record of an unfinished restore, ${file}, cannot be read`);
  }
}

/**
 * The record of databases a failed migration has not yet put back (reviews R7-3b-01, R7-4-01, R7-4-08). It is written
 * before the first database is put back, through a temporary name, and shrinks as each goes back; its paths are relative
 * to the data folder. While it names a database, a start puts that one back first, unless it is already at or below the
 * schema version it had before the update: then the person or the version before has put it back, and may have worked in
 * it since, so it is left as it is.
 */
export const UNDO_RECORD = 'migration-undo.json';
interface UndoEntry { which: string; copy: string; before: number }
interface UndoRecord { which: string; backup: string; step: number; left: UndoEntry[] }

const posix = (rel: string): string => rel.split(path.sep).join('/');

/** A path of the record, inside the data folder; anything else makes the record unreadable. */
function inside(dataDir: string, rel: unknown): string {
  if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) throw new Error('not a path inside the data folder');
  return path.join(dataDir, ...rel.split('/'));
}

function writeRecord(dataDir: string, r: UndoRecord): void {
  const file = path.join(dataDir, UNDO_RECORD);
  if (r.left.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.writeFileSync(`${file}.part`, JSON.stringify(r, null, 2));
  fs.renameSync(`${file}.part`, file);
}

function readRecord(dataDir: string): UndoRecord | null {
  const file = path.join(dataDir, UNDO_RECORD);
  if (!fs.existsSync(file)) return null;
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8')) as UndoRecord;
    if (typeof r.which !== 'string' || !Number.isInteger(r.step) || !Array.isArray(r.left)) throw new Error('not a record');
    inside(dataDir, r.backup);
    for (const e of r.left) {
      inside(dataDir, e.which);
      inside(dataDir, e.copy);
      if (!Number.isInteger(e.before) || e.before < 0) throw new Error('not a version');
    }
    return r;
  } catch {
    throw new UndoRecordUnreadableError(file);
  }
}

/** A database's schema version, or whether it is missing or cannot be read. Never makes a file. */
function versionOf(file: string): number | 'missing' | 'unreadable' {
  if (!fs.existsSync(file)) return 'missing';
  try {
    const db = openDatabase(file);
    try {
      return schemaVersion(db);
    } finally {
      db.close();
    }
  } catch {
    return 'unreadable';
  }
}

const leftOf = (dataDir: string, e: UndoEntry): LeftChanged => ({ which: e.which, file: inside(dataDir, e.which), copy: inside(dataDir, e.copy), before: e.before });

export interface FileOps {
  copyFile: (from: string, to: string) => void;
  rename: (from: string, to: string) => void;
}

/**
 * Puts one database back from its copy: copied beside it, then renamed over it, so a copy that fails leaves the
 * database there, never none, which the next start would take for a new, empty library (review R7-3-07). The rename is
 * tried again for a moment, as another program may hold the file briefly on Windows.
 */
async function putBack(file: string, copy: string, ops: FileOps): Promise<boolean> {
  const back = `${file}.restoring`;
  try {
    ops.copyFile(copy, back);
  } catch {
    fs.rmSync(back, { force: true });
    return false;
  }
  for (let attempt = 0; ; attempt++) {
    try {
      ops.rename(back, file);
      break;
    } catch {
      if (attempt >= 4) {
        fs.rmSync(back, { force: true });
        return false;
      }
      await new Promise((r) => setTimeout(r, 100 * (attempt + 1)));
    }
  }
  // Only once the copy is in place: a log of the changed database must not be read with the restored one.
  for (const s of ['-wal', '-shm']) fs.rmSync(`${file}${s}`, { force: true, maxRetries: 5, retryDelay: 100 });
  return true;
}

/**
 * Finishes putting back what an earlier start could not (reviews R7-3b-01, R7-4-01, R7-4b-03). A database already at or
 * below its version before the update is left as it is: someone put it back, and may have worked in it since. One still
 * above it is put back from its copy, and so is one that is missing while its copy is there. A database that is gone with
 * its copy (a group removed since, whose copies lay in its own folder) has nothing left to put back, and is dropped. One
 * that is there but cannot be read now is never overwritten, as what is in it is not known: it stays in the record. While
 * any is not put back, the start refuses and says so again.
 */
async function finishUndo(dataDir: string, ops: FileOps): Promise<void> {
  const r = readRecord(dataDir);
  if (!r) return;
  const still: UndoEntry[] = [];
  for (const e of r.left) {
    const { file, copy } = leftOf(dataDir, e);
    const v = versionOf(file);
    if (typeof v === 'number' && v <= e.before) continue;
    if (v === 'missing' && !fs.existsSync(copy)) continue;
    if (v === 'unreadable' || !(await putBack(file, copy, ops))) still.push(e);
  }
  // A record that cannot be written now is read again at the next start, which finds the same databases (review R7-4b-07).
  try {
    writeRecord(dataDir, { ...r, left: still });
  } catch {
    /* kept as it was */
  }
  if (still.length) throw new MigrationsUndoneError(r.step, inside(dataDir, r.backup), new Error('an earlier migration could not be undone'), r.which, false, still.map((e) => leftOf(dataDir, e)));
}

interface Due { file: string; rel: string; steps: readonly string[]; copy: string; group: boolean; before: number }
const LABEL = { app: 'app', workspace: 'workspace', group: 'group' } as const;

/** The databases of a data folder that a start opens: app.db, the personal library, and each group's. */
export function databasesOf(dataDir: string): { file: string; rel: string; kind: 'app' | 'workspace'; label: keyof typeof LABEL }[] {
  const out: { file: string; rel: string; kind: 'app' | 'workspace'; label: keyof typeof LABEL }[] = [];
  const app = path.join(dataDir, 'app.db');
  if (!fs.existsSync(app)) return out;
  out.push({ file: app, rel: 'app.db', kind: 'app', label: 'app' });
  let personal: string | undefined;
  const db = openDatabase(app);
  try {
    personal = (db.prepare("select id from workspace where kind = 'personal'").get() as { id: string } | undefined)?.id;
  } catch {
    // A new app.db, not yet with its tables: the library is found after it is migrated.
  } finally {
    db.close();
  }
  if (personal && /^[0-9a-f-]{36}$/i.test(personal)) {
    const rel = path.join('workspaces', personal, 'workspace.db');
    if (fs.existsSync(path.join(dataDir, rel))) out.push({ file: path.join(dataDir, rel), rel, kind: 'workspace', label: 'workspace' });
  }
  for (const kind of ['groups', 'folder-groups'] as const) {
    const root = path.join(dataDir, kind);
    if (!fs.existsSync(root)) continue;
    for (const f of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!f.isFile() || f.name !== 'workspace.db') continue;
      const file = path.join(f.parentPath, f.name);
      const rel = path.relative(dataDir, file);
      if (rel.split(path.sep).includes('backups')) continue;
      out.push({ file, rel, kind: 'workspace', label: 'group' });
    }
  }
  return out;
}

/** Migrates every database that needs it, or none. Returns which, and the copy of each made first. */
export async function migrateAll(dataDir: string, o: { steps?: MigrationSteps; now?: () => string; ops?: Partial<FileOps>; copyDb?: (file: string, to: string) => Promise<void> } = {}): Promise<{ migrated: string[]; copies: string[]; skipped: string[] }> {
  const ops: FileOps = { copyFile: fs.copyFileSync, rename: fs.renameSync, ...o.ops };
  await finishUndo(dataDir, ops);
  const steps = o.steps ?? { app: APP_MIGRATIONS, workspace: WORKSPACE_MIGRATIONS };
  const due: Due[] = [];
  const skipped: string[] = [];
  const at = (o.now ?? (() => new Date().toISOString()))().replace(/[:.]/g, '-');
  for (const d of databasesOf(dataDir)) {
    const s = steps[d.kind];
    let v: number;
    try {
      const db = openDatabase(d.file);
      try {
        v = schemaVersion(db);
      } finally {
        db.close();
      }
    } catch (e) {
      if (d.label !== 'group') throw e;
      skipped.push(d.rel.split(path.sep).join('/'));
      continue;
    }
    if (v > s.length) throw new NewerSchemaError(v, s.length);
    // A new database (schema 0) is made by its own opening; there is nothing of it to keep.
    if (v > 0 && v < s.length) due.push({ file: d.file, rel: d.rel, steps: s, copy: path.join(path.dirname(d.file), 'backups', `${LABEL[d.label]}-schema${v}-${at}.db`), group: d.label === 'group', before: v });
  }
  // Every copy is made before anything is changed. A group's database whose copy fails is left out, as one that cannot
  // be read is (review R7-3b-05); the person's own must be copied, or nothing is changed.
  const copyDb = o.copyDb ?? (async (file: string, to: string) => {
    const db = openDatabase(file);
    try {
      await backup(db, to);
    } finally {
      db.close();
    }
  });
  for (const d of [...due]) {
    try {
      fs.mkdirSync(path.dirname(d.copy), { recursive: true });
      await copyDb(d.file, d.copy);
    } catch (e) {
      fs.rmSync(d.copy, { force: true });
      if (!d.group) throw e;
      due.splice(due.indexOf(d), 1);
      skipped.push(d.rel.split(path.sep).join('/'));
    }
  }
  if (due.length === 0) return { migrated: [], copies: [], skipped };
  const changed: Due[] = [];
  for (const d of due) {
    const db = openDatabase(d.file);
    changed.push(d);
    try {
      await migrate(db, [...d.steps]);
    } catch (e) {
      db.close();
      const which = posix(d.rel);
      const step = e instanceof MigrationError ? e.step : 0;
      // The record first, then each database put back, the record shrinking as they go: a start after a kill or a
      // failure here finishes what is left (reviews R7-3b-01, R7-4-08). A record that cannot be written, as on a full
      // disk, does not stop the restores; what they leave is said.
      const record: UndoRecord = { which, backup: posix(path.relative(dataDir, d.copy)), step, left: changed.map((c) => ({ which: posix(c.rel), copy: posix(path.relative(dataDir, c.copy)), before: c.before })) };
      const keep = () => { try { writeRecord(dataDir, record); } catch { /* said below, by what is left */ } };
      keep();
      for (const c of changed) {
        if (await putBack(c.file, c.copy, ops)) {
          record.left = record.left.filter((l) => l.which !== posix(c.rel));
          keep();
        }
      }
      throw new MigrationsUndoneError(step, d.copy, e, which, record.left.length === 0, record.left.map((l) => leftOf(dataDir, l)));
    }
    db.close();
  }
  return { migrated: due.map((d) => d.rel.split(path.sep).join('/')), copies: due.map((d) => d.copy), skipped };
}
