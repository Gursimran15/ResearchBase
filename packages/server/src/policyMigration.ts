import type { Statement } from './db';

/**
 * Migration 17 (D-75, ADR 0024):
 *
 * - `project.online_only` is the project's rule that computers keep no copy of its files and shared words after use
 *   (REQ-ACL-09). It moves the policy mark, like the file policy, and is in the access ledger with the project's row.
 * - `audit_by_workspace` serves the record shown to a group's administrators and a project's members (REQ-ACL-08),
 *   `audit_recent` what is recorded once a day.
 */
export const POLICY_MIGRATION_17: Statement[] = [
  { sql: 'ALTER TABLE project ADD COLUMN online_only INTEGER NOT NULL DEFAULT 0 CHECK (online_only IN (0, 1))' },
  {
    sql: `CREATE TRIGGER policy_project_online AFTER UPDATE ON project WHEN OLD.online_only IS NOT NEW.online_only
      BEGIN UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = NEW.workspace_id; END`,
  },
  { sql: 'CREATE INDEX audit_by_workspace ON audit (workspace_id, seq)' },
  { sql: 'CREATE INDEX audit_recent ON audit (workspace_id, action, target, at)' },
];

/**
 * Migration 18 (D-78, ADR 0026): `project.ai_rule` says where the text of the project's papers may be read by a model
 * (REQ-AI-03). Until someone decides, only a model on the member's own computer. It moves the policy mark too.
 */
export const POLICY_MIGRATION_18: Statement[] = [
  { sql: "ALTER TABLE project ADD COLUMN ai_rule TEXT NOT NULL DEFAULT 'local-only' CHECK (ai_rule IN ('disabled', 'local-only', 'lab-only', 'cloud-confirm', 'cloud-allowed'))" },
  {
    sql: `CREATE TRIGGER policy_project_ai AFTER UPDATE ON project WHEN OLD.ai_rule IS NOT NEW.ai_rule
      BEGIN UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = NEW.workspace_id; END`,
  },
];
