import type { Statement } from './db';

/**
 * Migration 9 (docs/V02_PLAN.md increment 4; ADR 0014): the records members exchange, and what keeps their exchange
 * consistent with the access decisions it was made under.
 *
 * - `policy_mark` on a workspace is raised by triggers on every row that can change an access decision: members
 *   (roles, approvals, removals), projects (visibility, selected members, role overrides) and devices (revoked or
 *   signed out). A write of records is conditioned on the mark it read, so it never succeeds under a decision that
 *   no longer holds. Triggers, rather than each writer, so that no path that changes access can forget it.
 * - `sync_seq` numbers the changes of one workspace; a record keeps the number of its latest change. Pull cursors are
 *   sealed with `server_secret`'s 'cursor' key, so a member learns neither these numbers nor how many changes they
 *   could not see.
 * - `sync_record` holds each record's current state once, whatever the projects it is in (REQ-WS-03);
 *   `sync_revision` its earlier states, so overwritten and deleted content stays recoverable (REQ-SYNC-07).
 * - `sync_op` keeps each operation's answer, bound to its member and payload, so a replay has no second effect.
 */
export const SYNC_MIGRATION: Statement[] = [
  { sql: 'ALTER TABLE workspace ADD COLUMN policy_mark INTEGER NOT NULL DEFAULT 0' },
  { sql: 'ALTER TABLE workspace ADD COLUMN sync_seq INTEGER NOT NULL DEFAULT 0' },
  {
    sql: `CREATE TRIGGER policy_member_insert AFTER INSERT ON workspace_member
      BEGIN UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = NEW.workspace_id; END`,
  },
  {
    sql: `CREATE TRIGGER policy_member_update AFTER UPDATE ON workspace_member
      BEGIN UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = NEW.workspace_id; END`,
  },
  {
    sql: `CREATE TRIGGER policy_project_insert AFTER INSERT ON project
      BEGIN UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = NEW.workspace_id; END`,
  },
  {
    sql: `CREATE TRIGGER policy_project_update AFTER UPDATE ON project
      BEGIN UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = NEW.workspace_id; END`,
  },
  {
    sql: `CREATE TRIGGER policy_device_update AFTER UPDATE OF revoked_at, signed_out_at ON device
      WHEN OLD.revoked_at IS NOT NEW.revoked_at OR OLD.signed_out_at IS NOT NEW.signed_out_at
      BEGIN UPDATE workspace SET policy_mark = policy_mark + 1
        WHERE id IN (SELECT workspace_id FROM workspace_member WHERE account_id = NEW.account_id); END`,
  },
  {
    sql: `CREATE TABLE sync_record (
      workspace_id TEXT NOT NULL REFERENCES workspace (id), id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('work', 'membership', 'collection')),
      project_id TEXT REFERENCES project (id), body TEXT NOT NULL, version INTEGER NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0, op_id TEXT NOT NULL, by_member TEXT NOT NULL, at TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace_id, id))`,
  },
  { sql: 'CREATE INDEX sync_record_seq ON sync_record (workspace_id, seq)' },
  { sql: 'CREATE INDEX sync_record_op ON sync_record (op_id)' },
  {
    sql: `CREATE TABLE sync_revision (
      workspace_id TEXT NOT NULL, record_id TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL,
      deleted INTEGER NOT NULL, by_member TEXT NOT NULL, at TEXT NOT NULL, replaced_by_op TEXT NOT NULL,
      PRIMARY KEY (workspace_id, record_id, version))`,
  },
  {
    sql: `CREATE TABLE sync_op (
      op_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, member_id TEXT NOT NULL, payload TEXT NOT NULL,
      answer TEXT NOT NULL, at TEXT NOT NULL)`,
  },
  { sql: 'CREATE INDEX sync_op_at ON sync_op (at)' },
  { sql: 'CREATE TABLE server_secret (name TEXT PRIMARY KEY, value BLOB NOT NULL)' },
  { sql: "INSERT INTO server_secret (name, value) VALUES ('cursor', randomblob(32))" },
];
