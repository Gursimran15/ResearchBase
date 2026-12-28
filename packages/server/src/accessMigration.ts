import type { Statement } from './db';

/**
 * Migration 12 (review M19): what moves the marks, what a decision reads, damaged files, and exact creators.
 *
 * - **Two marks.** `policy_mark` guards writes: it moves on every change that can alter a decision (a member's role or
 *   status, a project's owner, audience, roles, file policy, creator or deletion, a device revoked or signed out), and
 *   no longer on a change of a name, a description or a project's own version (M19-06). `sight_mark` moves only when
 *   what members may read can change (a member's role or status, a project's owner, audience, roles or deletion): a
 *   pull cursor carries it, so a device sign-out or a file policy no longer makes every device pull from the start.
 * - **Reading what a decision needs.** A decision reads the records it concerns, the places of their papers and the
 *   folders, not the whole workspace: two indexes serve that (M19-06).
 * - **Damaged files.** A stored file whose part is missing or damaged is marked, so it can be repaired by whoever
 *   sends its bytes again (M19-03).
 * - **Creators.** Migration 11 took each project's present owner as its creator; the audit records who created it,
 *   which is exact where it is known (M19-13).
 */
export const ACCESS_MIGRATION_12: Statement[] = [
  { sql: 'DROP TRIGGER policy_member_update' },
  {
    sql: `CREATE TRIGGER policy_member_update AFTER UPDATE ON workspace_member
      WHEN OLD.role IS NOT NEW.role OR OLD.status IS NOT NEW.status
      BEGIN UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = NEW.workspace_id; END`,
  },
  { sql: 'DROP TRIGGER policy_project_update' },
  {
    sql: `CREATE TRIGGER policy_project_update AFTER UPDATE ON project
      WHEN OLD.owner_member_id IS NOT NEW.owner_member_id OR OLD.visibility IS NOT NEW.visibility OR OLD.selected IS NOT NEW.selected
        OR OLD.overrides IS NOT NEW.overrides OR OLD.deleted_at IS NOT NEW.deleted_at OR OLD.file_policy IS NOT NEW.file_policy
        OR OLD.created_by IS NOT NEW.created_by
      BEGIN UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = NEW.workspace_id; END`,
  },
  { sql: 'ALTER TABLE workspace ADD COLUMN sight_mark INTEGER NOT NULL DEFAULT 0' },
  {
    sql: `CREATE TRIGGER sight_member_insert AFTER INSERT ON workspace_member WHEN NEW.status = 'active'
      BEGIN UPDATE workspace SET sight_mark = sight_mark + 1 WHERE id = NEW.workspace_id; END`,
  },
  {
    sql: `CREATE TRIGGER sight_member_update AFTER UPDATE ON workspace_member
      WHEN OLD.role IS NOT NEW.role OR OLD.status IS NOT NEW.status
      BEGIN UPDATE workspace SET sight_mark = sight_mark + 1 WHERE id = NEW.workspace_id; END`,
  },
  {
    sql: `CREATE TRIGGER sight_project_update AFTER UPDATE ON project
      WHEN OLD.owner_member_id IS NOT NEW.owner_member_id OR OLD.visibility IS NOT NEW.visibility OR OLD.selected IS NOT NEW.selected
        OR OLD.overrides IS NOT NEW.overrides OR OLD.deleted_at IS NOT NEW.deleted_at
      BEGIN UPDATE workspace SET sight_mark = sight_mark + 1 WHERE id = NEW.workspace_id; END`,
  },
  { sql: "CREATE INDEX sync_membership_work ON sync_record (workspace_id, json_extract(body, '$.workId')) WHERE kind = 'membership'" },
  { sql: 'CREATE INDEX sync_record_kind ON sync_record (workspace_id, kind)' },
  { sql: 'CREATE INDEX file_version_sha ON file_version (workspace_id, sha256)' },
  { sql: 'CREATE INDEX file_upload_by_member ON file_upload (member_id, expires_at)' },
  { sql: 'ALTER TABLE file_object ADD COLUMN damaged_at TEXT' },
  {
    sql: `UPDATE project SET created_by = COALESCE((SELECT actor FROM audit WHERE action = 'create-project' AND target = project.id
      AND workspace_id = project.workspace_id AND outcome LIKE 'ok%' ORDER BY seq LIMIT 1), created_by)`,
  },
  // Last, after the creators above moved the policy mark: the sight mark starts where the policy mark is, which
  // cursors made before this migration carry, so they open unchanged rather than meet a number the sight mark would
  // reach later for another reason (review M20-08).
  { sql: 'UPDATE workspace SET sight_mark = policy_mark' },
];
