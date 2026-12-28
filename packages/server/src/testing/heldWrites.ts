import type { RecordDb, Statement } from '../db';

/**
 * The database, with the first `n` writes that match `pattern` held until `n` of them wait: requests that both read
 * before either writes, as two at once do. A change decided again after losing goes through at once.
 */
export function heldWrites(inner: RecordDb, pattern: RegExp, n = 2): RecordDb {
  let waiting: (() => void)[] = [];
  let toHold = n;
  const hold = async (sql: string) => {
    if (!pattern.test(sql) || toHold === 0) return;
    toHold -= 1;
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
      if (waiting.length >= n) {
        const go = waiting;
        waiting = [];
        for (const f of go) f();
      }
    });
  };
  return {
    all: (sql, params) => inner.all(sql, params),
    ...(inner.many ? { many: (statements: Statement[]) => inner.many!(statements) } : {}),
    run: async (sql, params) => { await hold(sql); return inner.run(sql, params); },
    batch: async (statements: Statement[]) => { await hold(statements.map((s) => s.sql).join('\n')); return inner.batch(statements); },
  } as RecordDb;
}
