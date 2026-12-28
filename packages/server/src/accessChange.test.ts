import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteDb } from './node/sqliteDb';
import { migrate } from './schema';

/** Which changes the database counts, so that the access ledger is written after them and after no others (migration 20, review M45-05). */
let dir: string;
let db: SqliteDb;
const AT = '2026-12-19T10:00:00.000Z';
const RECORD = 'INSERT INTO sync_record (workspace_id, id, kind, project_id, body, version, deleted, op_id, by_member, at)';

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-access-change-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  await migrate(db, () => AT);
  await db.run("INSERT INTO workspace (id, name, created_at) VALUES ('w', 'Lab', ?)", [AT]);
  await db.run("INSERT INTO account (id, issuer, subject, email, name, created_at, email_verified) VALUES ('a', 'https://idp.example', 'ada', 'ada@example.org', 'Ada', ?, 1)", [AT]);
  await db.run("INSERT INTO workspace_member (id, workspace_id, account_id, role, status, created_at) VALUES ('m', 'w', 'a', 'owner', 'active', ?)", [AT]);
  await db.run("INSERT INTO project (id, workspace_id, name, owner_member_id, visibility, created_at) VALUES ('p', 'w', 'One', 'm', 'group', ?)", [AT]);
  await db.run("INSERT INTO file_grant (id, workspace_id, project_id, version_id, basis, licence, approved_by, approved_at, decided_policy, decided_audience, decided_confirmed) VALUES ('g', 'w', 'p', 'v', 'own', '', 'm', ?, '{}', '[]', 1)", [AT]);
  await db.run(`${RECORD} VALUES ('w', 'r', 'work', 'p', '{}', 1, 0, 'o1', 'm', ?)`, [AT]);
  await db.run(`${RECORD} VALUES ('w', 'gone', 'work', 'p', '{}', 2, 1, 'o2', 'm', ?)`, [AT]);
});
afterEach(async () => { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const count = async () => Number((await db.all<{ n: number }>('SELECT n FROM access_change'))[0]!.n);
const rise = async (sql: string) => { const before = await count(); await db.run(sql); return (await count()) - before; };

it.each([
  ['an account', "INSERT INTO account (id, issuer, subject, created_at) VALUES ('b', 'https://idp.example', 'ben', '')"],
  ['an account’s name', "UPDATE account SET name = 'Ada B.'"],
  ['an account’s address', "UPDATE account SET email = 'new@example.org'"],
  ['an account’s address taken away', 'UPDATE account SET email = NULL'],
  ['what the provider says of the address', 'UPDATE account SET email_verified = 0'],
  ['a group’s name', "UPDATE workspace SET name = 'Other'"],
  ['a project', "INSERT INTO project (id, workspace_id, name, owner_member_id, visibility, created_at) VALUES ('q', 'w', 'Two', 'm', 'group', '')"],
  ['a project’s name', "UPDATE project SET name = 'Other'"],
  ['a withdrawn file', `UPDATE file_grant SET withdrawn_at = '${AT}'`],
  ['a deleted record', "UPDATE sync_record SET deleted = 1, version = 2 WHERE id = 'r'"],
  ['a record that is there again', "UPDATE sync_record SET deleted = 0, version = 3 WHERE id = 'gone'"],
  ['a record deleted once more', "UPDATE sync_record SET version = 3 WHERE id = 'gone'"],
  ['who removed a record', "UPDATE sync_record SET removed_by = 'm' WHERE id = 'r'"],
  ['a record that arrives deleted', `${RECORD} VALUES ('w', 'new', 'work', 'p', '{}', 1, 1, 'o3', 'm', '')`],
])('%s is counted', async (_, sql) => {
  expect(await rise(sql)).toBe(1);
});

it.each([
  ['an account that says the same at the next sign-in', "UPDATE account SET name = 'Ada', email = 'ada@example.org', email_verified = 1"],
  ['a new paper', `${RECORD} VALUES ('w', 'new', 'work', 'p', '{}', 1, 0, 'o3', 'm', '')`],
  ['a changed paper', "UPDATE sync_record SET version = 2, body = '{\"a\":1}' WHERE id = 'r'"],
  ['the next change number', 'UPDATE workspace SET sync_seq = sync_seq + 1'],
])('%s is not', async (_, sql) => {
  expect(await rise(sql)).toBe(0);
});
