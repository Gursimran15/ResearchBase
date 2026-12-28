import type { Statement } from './db';

/**
 * Migration 13 (docs/V02_PLAN.md increment 7, ADR 0011 "The server's manifest"): what a member's devices are told about
 * the projects they may read.
 *
 * - `project_sight`: the revocation epoch at which a member was last given a project (`givenAt`), written when one of
 *   their devices is first told of it and deleted in the batch that takes the project away, so a project given again
 *   has a new one.
 * - `scope_reduction`: a project taken away from a member, with the epoch that batch reached. It is signed when a
 *   device asks, and kept as long as a device may stay away (90 days).
 */
export const SCOPE_MIGRATION_13: Statement[] = [
  {
    sql: `CREATE TABLE project_sight (
      project_id TEXT NOT NULL REFERENCES project (id), member_id TEXT NOT NULL REFERENCES workspace_member (id), given_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, member_id)) WITHOUT ROWID`,
  },
  { sql: 'CREATE INDEX project_sight_member ON project_sight (member_id)' },
  {
    sql: `CREATE TABLE scope_reduction (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL REFERENCES workspace (id), member_id TEXT NOT NULL REFERENCES workspace_member (id),
      project_id TEXT NOT NULL REFERENCES project (id), epoch INTEGER NOT NULL, issued_at TEXT NOT NULL)`,
  },
  { sql: 'CREATE INDEX scope_reduction_member ON scope_reduction (member_id, epoch)' },
];
