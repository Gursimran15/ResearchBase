import type { RecordDb, SqlValue, Statement } from '../../db';
import { D1Db } from '../../hosted/d1Db';
import { newD1 } from './emulator';

/** Stands where `node/sqliteDb` does in `vitest.hosted.config.ts`, so that the server's tests run on D1: one database for each file name. */
const byFile = new Map<string, Promise<D1Db>>();
export class SqliteDb implements RecordDb {
  private readonly db: Promise<D1Db>;
  constructor(file: string) {
    let d = byFile.get(file);
    if (!d) byFile.set(file, (d = newD1().then((x) => new D1Db(x))));
    this.db = d;
  }
  async all<T>(sql: string, params?: SqlValue[]): Promise<T[]> { return (await this.db).all<T>(sql, params); }
  async run(sql: string, params?: SqlValue[]): Promise<{ changes: number }> { return (await this.db).run(sql, params); }
  async many(s: Statement[]) { return (await this.db).many(s); }
  async batch(s: Statement[]): Promise<{ changes: number }[]> { return (await this.db).batch(s); }
  close(): void { /* The emulator ends with the test file. */ }
}
