import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

/** Opens a database the way the core always does: WAL, foreign keys, a busy timeout, secure delete. */
export function openDatabase(file: string, opts: { readOnly?: boolean } = {}): Db {
  const db = new DatabaseSync(file, { readOnly: opts.readOnly ?? false });
  try {
    if (!opts.readOnly) {
      db.exec('pragma journal_mode = wal');
      db.exec('pragma synchronous = normal');
      db.exec('pragma secure_delete = on');
    }
    db.exec('pragma foreign_keys = on');
    db.exec('pragma busy_timeout = 5000');
  } catch (e) {
    // A file that is not a database fails here; it is closed so the file is not held (on Windows, not movable).
    db.close();
    throw e;
  }
  return db;
}

/** Runs fn in a transaction (a savepoint when already inside one) and rolls back if it throws. */
export function transaction<T>(db: Db, fn: () => T): T {
  const nested = db.isTransaction;
  const name = `sp_${Math.random().toString(36).slice(2, 10)}`;
  db.exec(nested ? `savepoint ${name}` : 'begin immediate');
  try {
    const result = fn();
    db.exec(nested ? `release ${name}` : 'commit');
    return result;
  } catch (e) {
    db.exec(nested ? `rollback to ${name}; release ${name}` : 'rollback');
    throw e;
  }
}
