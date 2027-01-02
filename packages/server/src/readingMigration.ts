import type { Statement } from './db';

/**
 * Migration 22 (D-235, ADR 0063 §4): Internal Research Group Reading.
 *
 * - `project.internal_reading`: the project's administrator allows files whose rights basis is an institutional
 *   licence or unknown to be shared with its members for internal reading, on the sharer's confirmation. Off by
 *   default. It moves the policy mark, like the file policy: a grant decided under it is suspended when it is off.
 * - `file_grant.reading`: `internal` for a grant that only this option allowed; `normal` for every other, including
 *   every grant made before this migration.
 */
export const READING_MIGRATION_22: Statement[] = [
  { sql: 'ALTER TABLE project ADD COLUMN internal_reading INTEGER NOT NULL DEFAULT 0 CHECK (internal_reading IN (0, 1))' },
  {
    sql: `CREATE TRIGGER policy_project_reading AFTER UPDATE ON project WHEN OLD.internal_reading IS NOT NEW.internal_reading
      BEGIN UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = NEW.workspace_id; END`,
  },
  { sql: "ALTER TABLE file_grant ADD COLUMN reading TEXT NOT NULL DEFAULT 'normal' CHECK (reading IN ('normal', 'internal'))" },
];
