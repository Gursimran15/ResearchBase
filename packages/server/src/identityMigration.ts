import type { Statement } from './db';

/**
 * Migration 3 (docs/V02_PLAN.md, increment 2): accounts, sign-in challenges, devices, sessions and tokens. An account
 * is its provider's issuer and subject, never an email address. Tokens are stored as SHA-256 hashes only.
 */
export const IDENTITY_MIGRATION: Statement[] = [
  {
    sql: `CREATE TABLE account (
      id TEXT PRIMARY KEY, issuer TEXT NOT NULL, subject TEXT NOT NULL, email TEXT, name TEXT, created_at TEXT NOT NULL,
      UNIQUE (issuer, subject))`,
  },
  { sql: 'CREATE TABLE sign_in_challenge (nonce TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)' },
  {
    sql: `CREATE TABLE device (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES account (id), name TEXT NOT NULL,
      created_at TEXT NOT NULL, revoked_at TEXT)`,
  },
  { sql: 'CREATE INDEX device_account ON device (account_id)' },
  {
    sql: `CREATE TABLE session (
      id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES device (id), account_id TEXT NOT NULL REFERENCES account (id),
      created_at TEXT NOT NULL, ended_at TEXT, ended_reason TEXT)`,
  },
  { sql: 'CREATE INDEX session_device ON session (device_id)' },
  {
    sql: `CREATE TABLE token (
      hash TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES session (id),
      kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')), expires_at INTEGER NOT NULL, used_at INTEGER)`,
  },
  { sql: 'CREATE INDEX token_session ON token (session_id)' },
];

/**
 * Migration 4 (review M14-01, M14-07): challenges are signed and stored only once used, so `sign_in_challenge` now
 * holds the hashes of used challenges until they expire (the unused nonces of migration 3 are dropped); whether the
 * provider verified an account's email; when a device signed out; indexes for the cleanup by expiry and age.
 */
export const IDENTITY_MIGRATION_4: Statement[] = [
  { sql: 'DELETE FROM sign_in_challenge' },
  { sql: 'ALTER TABLE account ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0' },
  { sql: 'ALTER TABLE device ADD COLUMN signed_out_at TEXT' },
  { sql: 'CREATE INDEX token_expiry ON token (expires_at)' },
  { sql: 'CREATE INDEX audit_at ON audit (at)' },
];

/** 5: when the provider authenticated the person for each session (review M15-03); null for older sessions. */
export const IDENTITY_MIGRATION_5: Statement[] = [{ sql: 'ALTER TABLE session ADD COLUMN auth_time INTEGER' }];
