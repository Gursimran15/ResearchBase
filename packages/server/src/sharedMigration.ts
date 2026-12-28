import type { Statement } from './db';

/**
 * Migration 14 (docs/V02_PLAN.md increment 6, ADR 0021): records for the shared work of a project: annotations shared
 * by their author, pages, discussions, comments and reading sessions.
 *
 * - The table is made anew because its kinds were fixed in it; which kinds exist is the service's to check from now on.
 * - `author_id` and `created_at`: whose words a record is and since when, written by the server once. `removed_by`: who
 *   removed it, which decides who may bring it back. Papers, places and folders made before have no author noted.
 * - Two indexes find what is said about a paper and about a record: a paper that returns to a project shows them again.
 */
export const SHARED_MIGRATION_14: Statement[] = [
  {
    sql: `CREATE TABLE sync_record_14 (
      workspace_id TEXT NOT NULL REFERENCES workspace (id), id TEXT NOT NULL, kind TEXT NOT NULL,
      project_id TEXT REFERENCES project (id), body TEXT NOT NULL, version INTEGER NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0, op_id TEXT NOT NULL, by_member TEXT NOT NULL, at TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0, author_id TEXT, created_at TEXT, removed_by TEXT, PRIMARY KEY (workspace_id, id))`,
  },
  {
    sql: `INSERT INTO sync_record_14 (workspace_id, id, kind, project_id, body, version, deleted, op_id, by_member, at, seq)
      SELECT workspace_id, id, kind, project_id, body, version, deleted, op_id, by_member, at, seq FROM sync_record`,
  },
  { sql: 'DROP TABLE sync_record' },
  { sql: 'ALTER TABLE sync_record_14 RENAME TO sync_record' },
  { sql: 'CREATE INDEX sync_record_seq ON sync_record (workspace_id, seq)' },
  { sql: 'CREATE INDEX sync_record_op ON sync_record (op_id)' },
  { sql: "CREATE INDEX sync_membership_work ON sync_record (workspace_id, json_extract(body, '$.workId')) WHERE kind = 'membership'" },
  { sql: 'CREATE INDEX sync_record_kind ON sync_record (workspace_id, kind)' },
  { sql: "CREATE INDEX sync_shared_work ON sync_record (workspace_id, project_id, json_extract(body, '$.workId')) WHERE kind IN ('shared-annotation', 'page', 'discussion', 'session')" },
  { sql: "CREATE INDEX sync_comment_on ON sync_record (workspace_id, json_extract(body, '$.on')) WHERE kind = 'comment'" },
];
