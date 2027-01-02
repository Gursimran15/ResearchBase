import type { RecordDb, Statement } from './db';
import { IDENTITY_MIGRATION, IDENTITY_MIGRATION_4, IDENTITY_MIGRATION_5 } from './identityMigration';
import { ACCESS_MIGRATION_12 } from './accessMigration';
import { SCOPE_MIGRATION_13 } from './scopeMigration';
import { POLICY_MIGRATION_17, POLICY_MIGRATION_18 } from './policyMigration';
import { RESTORE_MIGRATION_15, RESTORE_MIGRATION_16 } from './restoreMigration';
import { ACCESS_CHANGE_MIGRATION_20 } from './accessChangeMigration';
import { HOSTING_MIGRATION_19 } from './hostingMigration';
import { KEY_MIGRATION_21 } from './keyMigration';
import { SHARED_MIGRATION_14 } from './sharedMigration';
import { FILE_MIGRATION } from './fileMigration';
import { READING_MIGRATION_22 } from './readingMigration';
import { SYNC_MIGRATION } from './syncMigration';
import { WORKSPACE_MIGRATION, WORKSPACE_MIGRATION_7, WORKSPACE_MIGRATION_8, WORKSPACE_MIGRATION_11 } from './workspaceMigration';

/**
 * The server's schema, applied in order. Each migration is one atomic batch that also records its number, so a
 * failed migration leaves the previous version intact. Tables grow with each increment of docs/V02_PLAN.md.
 */
export const MIGRATIONS: Statement[][] = [
  [
    { sql: 'CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)' },
    {
      sql: `CREATE TABLE workspace (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL,
        revocation_epoch INTEGER NOT NULL DEFAULT 0)`,
    },
    {
      sql: `CREATE TABLE audit (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, workspace_id TEXT, actor TEXT,
        action TEXT NOT NULL, target TEXT, outcome TEXT NOT NULL)`,
    },
    { sql: 'CREATE TABLE server_key (id INTEGER PRIMARY KEY CHECK (id = 1), private_jwk TEXT NOT NULL, created_at TEXT NOT NULL)' },
  ],
  // 2: the signing key leaves the record database for its own file or secret (review M11-07). No server was deployed
  // with schema 1, so a key held there was a development key and is not carried over.
  [{ sql: 'DROP TABLE IF EXISTS server_key' }],
  // 3: accounts, sign-in challenges, devices, sessions and tokens (increment 2, D-41).
  IDENTITY_MIGRATION,
  // 4: signed challenges stored once used, verified emails, signed-out devices, cleanup indexes (review M14).
  IDENTITY_MIGRATION_4,
  // 5: the provider's authentication time of each session, for removing another device (review M15-03).
  IDENTITY_MIGRATION_5,
  // 6: workspace members, invitations and projects (increment 3; REQ-ACL-02, REQ-ACL-03).
  WORKSPACE_MIGRATION,
  // 7: revocations answered with signed statements (B-07).
  WORKSPACE_MIGRATION_7,
  // 8: indexes for the marks of removals and project changes, and invitations by creator (review M16-08).
  WORKSPACE_MIGRATION_8,
  // 9: records, their revisions and operations, the policy mark and the cursor key (increment 4, ADR 0014).
  SYNC_MIGRATION,
  // 10: files shared with a project by explicit grant, uploads in parts, the project's file policy (increment 5, ADR 0015).
  FILE_MIGRATION,
  // 11: the creator of each project, so a project given to someone and made private stays in the owners' sight (review M18-01).
  WORKSPACE_MIGRATION_11,
  // 12: narrower policy mark and a sight mark for cursors, indexes for targeted reads, damaged files, exact creators (review M19).
  ACCESS_MIGRATION_12,
  // 13: the projects each member was given, and those taken away, for the scope manifest (increment 7, ADR 0011).
  SCOPE_MIGRATION_13,
  SHARED_MIGRATION_14,
  // 15: what a restored server tells the computers (increment 8, ADR 0022).
  RESTORE_MIGRATION_15,
  RESTORE_MIGRATION_16,
  // 17: projects whose content no computer keeps, and the record's index (ADR 0024).
  POLICY_MIGRATION_17,
  // 18: where the text of a project's papers may be read by a model (ADR 0026).
  POLICY_MIGRATION_18,
  // 19: the size of each file's parts, and attempts counted for servers that run in many places (ADR 0038).
  HOSTING_MIGRATION_19,
  ACCESS_CHANGE_MIGRATION_20,
  // 21: accounts made from a computer's own key, the codes' use, and the check codes' commitments (ADR 0052).
  KEY_MIGRATION_21,
  // 22: Internal Research Group Reading, the project's option and each grant's reading (D-235, ADR 0063).
  READING_MIGRATION_22,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/**
 * The applied migrations, one row each. A migration's batch inserts its row first, so of two servers migrating one
 * database at once, the second's batch fails on that row and changes nothing (review M11-10).
 */
const LEDGER = 'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)';

export async function schemaVersion(db: RecordDb): Promise<number> {
  const tables = new Set((await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name));
  if (tables.has('schema_migrations')) {
    const rows = await db.all<{ v: number | null }>('SELECT MAX(version) AS v FROM schema_migrations');
    if (rows[0]?.v) return rows[0].v;
  }
  // A database from before the ledger keeps its number in schema_version.
  if (!tables.has('schema_version')) return 0;
  const rows = await db.all<{ version: number }>('SELECT version FROM schema_version');
  return rows.length ? Math.max(...rows.map((r) => r.version)) : 0;
}

/** Brings the database to the current schema. Refuses a database newer than this server. */
export async function migrate(db: RecordDb, now: () => string = () => new Date().toISOString(), migrations: Statement[][] = MIGRATIONS): Promise<number> {
  await db.run(LEDGER);
  let version = await schemaVersion(db);
  if (version > migrations.length) throw new Error(`The database has schema ${version}; this server knows up to ${migrations.length}.`);
  // Record migrations applied before the ledger existed.
  const recorded = new Set((await db.all<{ version: number }>('SELECT version FROM schema_migrations')).map((r) => r.version));
  for (let v = 1; v <= version; v++) if (!recorded.has(v)) await db.run('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)', [v, now()]);
  while (version < migrations.length) {
    const next = version + 1;
    try {
      await db.batch([{ sql: 'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', params: [next, now()] }, ...migrations[version]!]);
      version = next;
    } catch (e) {
      // Another server applied it meanwhile: go on from what is recorded; any other failure stops here.
      version = await schemaVersion(db);
      if (version < next) throw e;
    }
  }
  return version;
}
