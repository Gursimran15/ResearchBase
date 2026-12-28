import type { Statement } from './db';

/**
 * Migration 15 (docs/V02_PLAN.md increment 8, ADR 0022): what a restored server tells the computers.
 *
 * - `server_restore`: each restore, with `floor`: every number and version a computer may have seen is at most this.
 * - `sync_record.restored_from`: the version the record had in the backup, so a computer knows what it has that is newer.
 * - An index of shared words that were removed, which the access ledger asks about after every change.
 */
export const RESTORE_MIGRATION_15: Statement[] = [
  {
    sql: `CREATE TABLE server_restore (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace (id), at TEXT NOT NULL, backup_at TEXT NOT NULL, floor INTEGER NOT NULL)`,
  },
  { sql: 'CREATE INDEX server_restore_floor ON server_restore (workspace_id, floor)' },
  { sql: 'ALTER TABLE sync_record ADD COLUMN restored_from INTEGER' },
  { sql: 'CREATE INDEX sync_withdrawn ON sync_record (workspace_id, seq) WHERE removed_by IS NOT NULL' },
];

/**
 * Migration 16 (review M28):
 *
 * - `sync_record.restored_version`: the version the restore gave the record. One with another version was changed since.
 * - `server_restore.removed`: shared words removed after the backup that it does not hold. Computers that did not hear of
 *   their removal before the restore hear of it now.
 * - An index of what is deleted, which the access ledger asks about after every change.
 */
export const RESTORE_MIGRATION_16: Statement[] = [
  { sql: 'ALTER TABLE sync_record ADD COLUMN restored_version INTEGER' },
  { sql: "ALTER TABLE server_restore ADD COLUMN removed TEXT NOT NULL DEFAULT '[]'" },
  { sql: 'CREATE INDEX sync_deleted ON sync_record (seq) WHERE deleted = 1' },
];
