import type { Statement } from './db';

/**
 * Migration 19 (ADR 0038): what a hosted server needs of the record database.
 *
 * - The size of a file's parts is kept with the file. It was 8 MB everywhere; a hosted server takes a file in one part,
 *   and the files of a server that moves keep the parts they were stored in.
 * - `attempt` counts sign-in attempts for servers that run in many places at once (`attempts.ts`). A server in one
 *   process counts in memory and leaves it empty.
 */
export const HOSTING_MIGRATION_19: Statement[] = [
  { sql: 'ALTER TABLE file_object ADD COLUMN part_size INTEGER NOT NULL DEFAULT 8388608' },
  { sql: 'ALTER TABLE file_upload ADD COLUMN part_size INTEGER NOT NULL DEFAULT 8388608' },
  { sql: 'CREATE TABLE attempt (rule TEXT NOT NULL, key TEXT NOT NULL, started INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (rule, key)) WITHOUT ROWID' },
  { sql: 'CREATE INDEX attempt_by_start ON attempt(rule, started)' },
];
