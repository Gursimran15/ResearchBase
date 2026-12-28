import type { Statement } from './db';

/**
 * Migration 20 (review M45-05): whether the access ledger has to be written is asked after every change of a record. It
 * was found out by reading all grants, deleted records and names, which in a group of 5,000 shared files read 5,000 rows
 * each time. Now the database counts these changes itself.
 *
 * Changes of members, roles and projects' audiences move the numbers of their workspace, and are not counted here.
 */
const counted = (name: string, when: string): Statement => ({ sql: `CREATE TRIGGER access_change_${name} AFTER ${when} BEGIN UPDATE access_change SET n = n + 1; END` });
export const ACCESS_CHANGE_MIGRATION_20: Statement[] = [
  { sql: 'CREATE TABLE access_change (one INTEGER PRIMARY KEY CHECK (one = 1), n INTEGER NOT NULL)' },
  { sql: 'INSERT INTO access_change (one, n) VALUES (1, 0)' },
  counted('account', 'INSERT ON account'),
  counted('account_said', 'UPDATE ON account WHEN OLD.name IS NOT NEW.name OR OLD.email IS NOT NEW.email OR OLD.email_verified IS NOT NEW.email_verified'),
  counted('workspace_name', 'UPDATE OF name ON workspace WHEN OLD.name IS NOT NEW.name'),
  counted('project', 'INSERT ON project'),
  counted('project_name', 'UPDATE OF name ON project WHEN OLD.name IS NOT NEW.name'),
  counted('file_withdrawn', 'UPDATE OF withdrawn_at ON file_grant WHEN OLD.withdrawn_at IS NOT NEW.withdrawn_at'),
  counted('record_deleted', 'UPDATE ON sync_record WHEN OLD.deleted IS NOT NEW.deleted OR OLD.removed_by IS NOT NEW.removed_by OR (NEW.deleted = 1 AND OLD.version IS NOT NEW.version)'),
  counted('record_made_deleted', 'INSERT ON sync_record WHEN NEW.deleted = 1'),
  { sql: 'CREATE INDEX file_grant_withdrawn ON file_grant (id) WHERE withdrawn_at IS NOT NULL' },
];
