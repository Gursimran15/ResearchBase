import type { Statement } from './db';

/**
 * Migration 10 (docs/V02_PLAN.md increment 5; ADR 0015): files shared with a project by explicit grant (D-40, D-46).
 *
 * - `project.file_policy` is the administrator's decision (D-46): `none` (the default), `selected-members` or
 *   `any-audience`. Changing it raises the policy mark through the project trigger of migration 9.
 * - `file_object` is one file's bytes in one workspace, addressed by SHA-256 and stored in parts of 8 MB, each under
 *   `u/<upload>/<index>/<the part's SHA-256>` as the upload that brought them wrote it (`part_digests`). Objects are per
 *   workspace, so nothing links two workspaces' files.
 * - `file_version` is a version of a paper with a file (its digest, size and label). Members learn of a version only
 *   through a grant they may use (TC-SHR-01).
 * - `file_grant` shares one version with one project, decided under the project's policy, its audience and the
 *   uploader's confirmation, which are kept with it (`decided_*`). Withdrawing keeps the row.
 * - `file_upload` is an upload in progress: the parts received, in order, and the digest's state after them. It
 *   expires after 7 days (SYNC_PROTOCOL "Files").
 * - `workspace.storage_bytes` counts the bytes of the workspace's objects, for its quota (TC-HOST-02).
 */
export const FILE_MIGRATION: Statement[] = [
  { sql: "ALTER TABLE project ADD COLUMN file_policy TEXT NOT NULL DEFAULT 'none' CHECK (file_policy IN ('none', 'selected-members', 'any-audience'))" },
  { sql: 'ALTER TABLE workspace ADD COLUMN storage_bytes INTEGER NOT NULL DEFAULT 0' },
  {
    sql: `CREATE TABLE file_object (
      workspace_id TEXT NOT NULL REFERENCES workspace(id), sha256 TEXT NOT NULL, size INTEGER NOT NULL, parts INTEGER NOT NULL,
      upload_id TEXT NOT NULL, part_digests TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (workspace_id, sha256))`,
  },
  {
    sql: `CREATE TABLE file_version (
      workspace_id TEXT NOT NULL REFERENCES workspace(id), id TEXT NOT NULL, work_id TEXT NOT NULL, sha256 TEXT NOT NULL,
      size INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('pdf', 'supplement')), label TEXT NOT NULL, file_name TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (workspace_id, id))`,
  },
  { sql: 'CREATE INDEX file_version_by_work ON file_version(workspace_id, work_id)' },
  {
    sql: `CREATE TABLE file_grant (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id), project_id TEXT NOT NULL, version_id TEXT NOT NULL,
      basis TEXT NOT NULL, licence TEXT NOT NULL, approved_by TEXT NOT NULL, approved_at TEXT NOT NULL,
      decided_policy TEXT NOT NULL, decided_audience TEXT NOT NULL, decided_confirmed INTEGER NOT NULL,
      withdrawn_at TEXT, withdrawn_by TEXT)`,
  },
  { sql: 'CREATE INDEX file_grant_by_version ON file_grant(workspace_id, version_id)' },
  // One live grant per version and project: sharing again is answered with the grant that exists.
  { sql: 'CREATE UNIQUE INDEX file_grant_live ON file_grant(workspace_id, version_id, project_id) WHERE withdrawn_at IS NULL' },
  {
    sql: `CREATE TABLE file_upload (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id), member_id TEXT NOT NULL,
      work_id TEXT NOT NULL, version_id TEXT NOT NULL, project_id TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL,
      kind TEXT NOT NULL, label TEXT NOT NULL, file_name TEXT NOT NULL, rights TEXT NOT NULL,
      parts INTEGER NOT NULL, received INTEGER NOT NULL DEFAULT 0, digest_state TEXT NOT NULL, part_digests TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL)`,
  },
  { sql: 'CREATE INDEX file_upload_by_expiry ON file_upload(expires_at)' },
];
