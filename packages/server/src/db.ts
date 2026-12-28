/**
 * The server's record database (docs/V02_PLAN.md). A small SQL interface that both `node:sqlite` (local and
 * self-hosted) and Cloudflare D1 (hosted candidate) satisfy. D1 has no interactive transactions, only atomic batches,
 * so every write that must be atomic is one `batch`: read first, then write in one batch whose statements re-check
 * their own conditions (for example `UPDATE ... WHERE version = ?`) and report changes.
 */
export type SqlValue = string | number | null | Uint8Array;

export interface Statement {
  sql: string;
  params?: SqlValue[];
}

export interface RecordDb {
  /** Rows of a read. */
  all<T = Record<string, SqlValue>>(sql: string, params?: SqlValue[]): Promise<T[]>;
  /** One write; `changes` is the number of rows changed. */
  run(sql: string, params?: SqlValue[]): Promise<{ changes: number }>;
  /** Several reads in one query, over one state of the database, where the adapter can (`reads`). */
  many?(statements: Statement[]): Promise<Record<string, SqlValue>[][]>;
  /** Writes applied atomically, all or none; the changes of each, in order. */
  batch(statements: Statement[]): Promise<{ changes: number }[]>;
}

/**
 * The rows of several reads, in their order. A hosted database counts them as one query, of which a request has few
 * (ADR 0038), and answers once instead of one after the other.
 */
export async function reads<T extends unknown[][]>(db: Pick<RecordDb, 'all' | 'many'>, statements: Statement[]): Promise<T> {
  if (db.many) return (await db.many(statements)) as T;
  const out: unknown[][] = [];
  for (const s of statements) out.push(await db.all(s.sql, s.params));
  return out as T;
}

export async function first<T>(db: RecordDb, sql: string, params?: SqlValue[]): Promise<T | null> {
  return (await db.all<T>(sql, params))[0] ?? null;
}
