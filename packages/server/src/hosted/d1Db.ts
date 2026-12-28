import type { RecordDb, SqlValue, Statement } from '../db';
import type { D1Database, D1Result } from './platform';

/**
 * The record database on Cloudflare D1 (docs/V02_PLAN.md), the hosted counterpart of `node/sqliteDb.ts`.
 *
 * - **Changes.** The server asks how many rows a statement itself changed. D1 reports its own count, in which the
 *   emulator includes what triggers changed, and the documentation does not say. So each write is followed, in the same
 *   transaction, by SQLite's `changes()`, which leaves triggers out. A batch is one query for D1's limit.
 * - **Bytes** come back as arrays of numbers.
 * - **Reading one's own writes.** Without D1's sessions every query goes to the primary database, so a read sees every
 *   write answered before it. Sessions, and with them replicas, are not used.
 */
export class D1Db implements RecordDb {
  constructor(private readonly db: D1Database) {}

  private statement(sql: string, params: SqlValue[] = []) {
    const s = this.db.prepare(sql);
    return params.length ? s.bind(...params) : s;
  }

  async all<T>(sql: string, params?: SqlValue[]): Promise<T[]> {
    return rowsOf(await this.statement(sql, params).all<Record<string, unknown>>()) as T[];
  }

  async many(statements: Statement[]): Promise<Record<string, SqlValue>[][]> {
    return (await this.db.batch(statements.map((s) => this.statement(s.sql, s.params)))).map((r) => rowsOf(r as D1Result<Record<string, unknown>>) as Record<string, SqlValue>[]);
  }

  async run(sql: string, params?: SqlValue[]): Promise<{ changes: number }> {
    return (await this.batch([{ sql, ...(params ? { params } : {}) }]))[0]!;
  }

  async batch(statements: Statement[]): Promise<{ changes: number }[]> {
    const count = () => this.db.prepare('SELECT changes() AS n');
    const out = await this.db.batch(statements.flatMap((s) => [this.statement(s.sql, s.params), count()]));
    return statements.map((_, i) => ({ changes: (out[2 * i + 1]!.results[0] as { n: number }).n }));
  }
}

function rowsOf(r: D1Result<Record<string, unknown>>): Record<string, unknown>[] {
  for (const row of r.results) for (const [k, v] of Object.entries(row)) if (Array.isArray(v)) row[k] = Uint8Array.from(v as number[]);
  return r.results;
}
