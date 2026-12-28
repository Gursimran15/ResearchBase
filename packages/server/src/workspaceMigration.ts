import type { Statement } from './db';

/**
 * Migration 6 (docs/V02_PLAN.md, increment 3): members of workspaces and invitations.
 *
 * - A member is one account in one workspace. Someone removed and invited again is a new member, with a new
 *   identifier, so a device of theirs starts from INITIAL_ACCESS (ADR 0011). Hence the uniqueness of an account in a
 *   workspace holds only among members that are not removed.
 * - `removal` marks the batch that removed a member: the revocation epoch's advance and the audit row of that batch
 *   are conditioned on it, so all three happen together or not at all (V02_PLAN increment 7).
 * - An invitation stores a SHA-256 verifier of its secret, never the secret.
 */
export const WORKSPACE_MIGRATION: Statement[] = [
  { sql: 'ALTER TABLE workspace ADD COLUMN created_by TEXT REFERENCES account (id)' },
  {
    sql: `CREATE TABLE workspace_member (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace (id), account_id TEXT NOT NULL REFERENCES account (id),
      role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'researcher', 'contributor', 'viewer')),
      status TEXT NOT NULL CHECK (status IN ('active', 'pending', 'removed')),
      created_at TEXT NOT NULL, joined_at TEXT, removed_at TEXT, removal TEXT, invitation_id TEXT)`,
  },
  { sql: "CREATE UNIQUE INDEX workspace_member_account ON workspace_member (workspace_id, account_id) WHERE status != 'removed'" },
  { sql: 'CREATE INDEX workspace_member_of_account ON workspace_member (account_id)' },
  {
    sql: `CREATE TABLE invitation (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace (id), verifier TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'researcher', 'contributor', 'viewer')),
      bound_issuer TEXT, bound_email TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
      consumed_at TEXT, consumed_by TEXT, revoked_at TEXT)`,
  },
  { sql: 'CREATE INDEX invitation_workspace ON invitation (workspace_id)' },
  // Projects: who sees them and with which role (REQ-ACL-03). `selected` and `overrides` are JSON; `version` refuses
  // a change based on an older state; `change_mark` ties a change's epoch advance and audit row to it.
  {
    sql: `CREATE TABLE project (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace (id), name TEXT NOT NULL,
      owner_member_id TEXT NOT NULL REFERENCES workspace_member (id),
      visibility TEXT NOT NULL CHECK (visibility IN ('private', 'selected', 'group')),
      selected TEXT NOT NULL DEFAULT '[]', overrides TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL, deleted_at TEXT, version INTEGER NOT NULL DEFAULT 1, change_mark TEXT)`,
  },
  { sql: 'CREATE INDEX project_workspace ON project (workspace_id)' },
];

/**
 * 7: the revocations a removed member or revoked device is answered with (B-07, ADR 0011): one row per workspace,
 * written in the batch that removes or revokes, with the epoch that batch reached. The signed statement is built from
 * it when the member or device asks, so it is the same each time. `device_id` is null for a member's removal.
 */
export const WORKSPACE_MIGRATION_7: Statement[] = [
  {
    sql: `CREATE TABLE revocation (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL REFERENCES workspace (id),
      member_id TEXT NOT NULL REFERENCES workspace_member (id), device_id TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('membership-removed', 'device-revoked')),
      epoch INTEGER NOT NULL, issued_at TEXT NOT NULL)`,
  },
  { sql: 'CREATE INDEX revocation_member ON revocation (workspace_id, member_id)' },
  { sql: 'CREATE INDEX revocation_device ON revocation (device_id)' },
];

/**
 * 8 (review M16-08): the marks that tie a removal's or a project change's other statements to it are looked up by
 * value in each such batch.
 */
export const WORKSPACE_MIGRATION_8: Statement[] = [
  { sql: 'CREATE INDEX workspace_member_removal ON workspace_member (removal) WHERE removal IS NOT NULL' },
  { sql: 'CREATE INDEX project_change_mark ON project (change_mark) WHERE change_mark IS NOT NULL' },
  { sql: 'CREATE INDEX invitation_creator ON invitation (created_by)' },
];

/**
 * Migration 11 (review M18-01, D-61): each project keeps who created it. A private project whose owner is not its
 * creator (it was given to them) stays listed for the workspace's owners, who administer it without its content, so
 * taking a project and then making it private never hides it from them. Existing projects count their owner as creator.
 */
export const WORKSPACE_MIGRATION_11: Statement[] = [
  { sql: 'ALTER TABLE project ADD COLUMN created_by TEXT' },
  { sql: 'UPDATE project SET created_by = owner_member_id' },
];
