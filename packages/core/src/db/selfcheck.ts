import { backup, DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface SelfCheckResult {
  ok: boolean;
  sqlite: string;
  runtime: { node: string; electron: string | null };
  checks: Record<string, { ok: boolean; detail?: string }>;
}

/**
 * The storage self-check of ADR 0008 (owner condition 1 of D-49): run on a temporary database in whatever runtime the
 * core is in, including the packaged application, and after every Electron upgrade. It never touches user data.
 */
export async function storageSelfCheck(tmpRoot: string = os.tmpdir()): Promise<SelfCheckResult> {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'rb-selfcheck-'));
  const checks: SelfCheckResult['checks'] = {};
  const run = async (name: string, fn: () => unknown) => {
    try { const d = await fn(); checks[name] = { ok: true, ...(d ? { detail: String(d) } : {}) }; }
    catch (e) { checks[name] = { ok: false, detail: (e as Error).message }; }
  };
  const db = new DatabaseSync(path.join(dir, 'check.db'));
  let version = 'unknown';
  try {
    version = (db.prepare('select sqlite_version() v').get() as { v: string }).v;
    await run('fts5', () => {
      const opts = (db.prepare('pragma compile_options').all() as { compile_options: string }[]).map((r) => r.compile_options);
      if (!opts.includes('ENABLE_FTS5')) throw new Error('FTS5 is not compiled in');
    });
    await run('wal', () => { const j = (db.prepare('pragma journal_mode = wal').get() as { journal_mode: string }).journal_mode; if (j !== 'wal') throw new Error(j); });
    await run('unicodeSearch', () => {
      db.exec("create virtual table t using fts5(body, tokenize = 'unicode61 remove_diacritics 2')");
      db.prepare('insert into t(body) values (?)').run('Théorie des graphes, Ångström, Квантовая');
      for (const q of ['theorie', 'angstrom', 'квантовая']) if (!db.prepare('select 1 from t where t match ?').get(q)) throw new Error(`no match for ${q}`);
    });
    await run('transactions', () => {
      db.exec('create table x(v text not null)');
      db.exec('begin'); db.prepare('insert into x values (?)').run('a'); db.exec('rollback');
      let refused = false;
      try { db.prepare('insert into x values (null)').run(); } catch { refused = true; }
      if ((db.prepare('select count(*) n from x').get() as { n: number }).n !== 0 || !refused) throw new Error('rollback or constraint failed');
    });
    await run('migration', () => {
      db.exec('begin'); db.exec('create table m(a integer)'); db.exec('pragma user_version = 1'); db.exec('commit');
      db.exec('begin');
      try { db.exec('alter table m add column b integer; create table m(a integer)'); db.exec('commit'); } catch { db.exec('rollback'); }
      const cols = (db.prepare('pragma table_info(m)').all() as { name: string }[]).map((c) => c.name);
      if (cols.join() !== 'a' || (db.prepare('pragma user_version').get() as { user_version: number }).user_version !== 1) throw new Error('failed step was not rolled back');
    });
    await run('backup', async () => {
      const dest = path.join(dir, 'copy.db');
      await backup(db, dest);
      const c = new DatabaseSync(dest, { readOnly: true });
      try {
        const ok = (c.prepare('pragma integrity_check').get() as { integrity_check: string }).integrity_check;
        const hit = c.prepare('select 1 from t where t match ?').get('angstrom');
        if (ok !== 'ok' || !hit) throw new Error(`integrity ${ok}`);
      } finally { c.close(); }
    });
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { ok: Object.values(checks).every((c) => c.ok), sqlite: version, runtime: { node: process.versions.node, electron: process.versions.electron ?? null }, checks };
}
