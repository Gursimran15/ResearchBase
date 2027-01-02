import { DatabaseSync } from 'node:sqlite';
import type { RecordDb, SqlValue, Statement } from '../db';

/** The record database on `node:sqlite`, for local and self-hosted use (docs/V02_PLAN.md). */
export class SqliteDb implements RecordDb {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    // The wait for a busy database first: switching to WAL takes a lock, and a second server opening the same new file
    // at that moment would otherwise fail at once with "database is locked" (review M12-10, seen with four processes).
    this.db.exec('PRAGMA busy_timeout = 5000;');
    // SQLite may refuse the switch at once, without that wait, while another connection switches the same new file:
    // seen once in fifteen runs of the four-process test (Run 7). The switch is tried again for as long as the wait would last.
    const until = Date.now() + 5000;
    for (;;) {
      try {
        this.db.exec('PRAGMA journal_mode = WAL;');
        break;
      } catch (e) {
        if (!/database is locked|SQLITE_BUSY/i.test(e instanceof Error ? e.message : String(e)) || Date.now() > until) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  async all<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    return this.db.prepare(sql).all(...params) as T[];
  }

  async run(sql: string, params: SqlValue[] = []): Promise<{ changes: number }> {
    return { changes: Number(this.db.prepare(sql).run(...params).changes) };
  }

  async batch(statements: Statement[]): Promise<{ changes: number }[]> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = statements.map((s) => ({ changes: Number(this.db.prepare(s.sql).run(...(s.params ?? [])).changes) }));
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  close(): void {
    this.db.close();
  }
}
