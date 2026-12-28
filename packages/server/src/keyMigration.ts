import type { Statement } from './db';

/**
 * Migration 21 (ADR 0052): accounts made from a computer's own key.
 * - `account_key`: the public key of each key account; its fingerprint is the account's subject. `last_session` is the
 *   session the key opened last, so that a retry of the same computer is told from another computer (ADR52R-05).
 * - `code_use`: who used the creator's code and a recovery code, by the code's hash; once for each (ADR52-04, ADR52R-03).
 * - `member_check`: the commitment a joining computer made, and the value it revealed after the server named the
 *   membership, from which the check code is made (ADR52R-01). Every key membership has one: an invited member's, the
 *   creator's and a recovered owner's (ADR52S-02), so that any of them can be approved again after a restore. `name`
 *   is the name given when joining, kept with the membership (ADR 0052 §2, review W5S1-08): another group, or the
 *   same one joined again, has its own.
 * - `session.first_used_at`: written at a session's first authenticated request, so that the retry of a lost answer is
 *   told from another computer (ADR52S-01). `account_key.last_device` is the device name the latest session gave.
 * - These tables are in the access ledger, and their changes are counted as changes of access (migration 20), so that
 *   the ledger is written again after a key is added, a code used, or a value revealed (review W5S1-02). The last
 *   session and device of a key are not: a restore ends every session.
 */
export const KEY_MIGRATION_21: Statement[] = [
  { sql: 'CREATE TABLE account_key (account_id TEXT PRIMARY KEY REFERENCES account (id), public_key TEXT NOT NULL UNIQUE, last_session TEXT, last_device TEXT)' },
  { sql: 'ALTER TABLE session ADD COLUMN first_used_at TEXT' },
  {
    sql: `CREATE TABLE code_use (
      kind TEXT NOT NULL CHECK (kind IN ('creator', 'recovery')), code_hash TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES account (id),
      workspace_id TEXT, used_at TEXT NOT NULL, PRIMARY KEY (kind, code_hash))`,
  },
  { sql: 'CREATE TABLE member_check (member_id TEXT PRIMARY KEY REFERENCES workspace_member (id), commitment TEXT NOT NULL, value TEXT, name TEXT)' },
  ...[
    ['account_key', 'INSERT ON account_key'],
    ['code_use', 'INSERT ON code_use'],
    ['member_check', 'INSERT ON member_check'],
    ['member_check_said', 'UPDATE ON member_check WHEN OLD.value IS NOT NEW.value OR OLD.name IS NOT NEW.name'],
  ].map(([name, when]) => ({ sql: `CREATE TRIGGER access_change_${name} AFTER ${when} BEGIN UPDATE access_change SET n = n + 1; END` })),
];
