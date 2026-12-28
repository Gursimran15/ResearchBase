import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adminCommand, DATA } from './admin';
import { SqliteDb } from './sqliteDb';
import { migrate } from '../schema';

// The two commands the operator uses for an owner's recovery (ADR 0052 §3): `groups` names the groups' identifiers,
// `hash-code` gives the SHA-256 of a code read from standard input, never from an argument.

let data: string;
beforeEach(() => { data = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-admin-')); });
afterEach(() => fs.rmSync(data, { recursive: true, force: true }));

const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');

describe('hash-code', () => {
  it('prints the SHA-256 of the code from standard input, without its line break', async () => {
    const code = 'a-recovery-code-of-the-operator';
    expect(await adminCommand(['hash-code'], {}, undefined, async () => `${code}\n`)).toBe(`${sha(code)}\n`);
    expect(await adminCommand(['hash-code'], {}, undefined, async () => `${code}\r\n`)).toBe(`${sha(code)}\n`);
    expect(await adminCommand(['hash-code'], {}, undefined, async () => code)).toBe(`${sha(code)}\n`);
  });

  it('refuses a short code, spaces around it, several lines, and a code as an argument', async () => {
    await expect(adminCommand(['hash-code'], {}, undefined, async () => 'short\n')).rejects.toThrow(/at least 16 characters/);
    await expect(adminCommand(['hash-code'], {}, undefined, async () => ' a-recovery-code-of-the-operator\n')).rejects.toThrow(/no space at its start or end/);
    await expect(adminCommand(['hash-code'], {}, undefined, async () => 'a-recovery-code-one\nanother-line-here\n')).rejects.toThrow(/alone, on one line/);
    await expect(adminCommand(['hash-code', 'a-recovery-code-of-the-operator'], {}, undefined, async () => '')).rejects.toThrow(/hash-code takes nothing more/);
  });
});

describe('groups', () => {
  it('lists each group’s identifier, day and name', async () => {
    const db = new SqliteDb(path.join(data, DATA.database));
    await migrate(db);
    await db.run("INSERT INTO workspace (id, name, created_at) VALUES ('w-2', 'Second group', '2026-12-20T09:00:00.000Z'), ('w-1', 'Reading group', '2026-12-19T09:00:00.000Z')");
    db.close();
    expect(await adminCommand(['groups'], { RB_SERVER_DATA: data })).toBe('w-1  2026-12-19  Reading group\nw-2  2026-12-20  Second group\n');
  });

  it('says so with no group, no database or no folder set', async () => {
    const db = new SqliteDb(path.join(data, DATA.database));
    await migrate(db);
    db.close();
    expect(await adminCommand(['groups'], { RB_SERVER_DATA: data })).toBe('This server has no group yet.\n');
    await expect(adminCommand(['groups'], { RB_SERVER_DATA: path.join(data, 'none') })).rejects.toThrow(/no group server’s database in this data folder/);
    await expect(adminCommand(['groups'], {})).rejects.toThrow(/Set RB_SERVER_DATA/);
    await expect(adminCommand(['groups', data], {})).rejects.toThrow(/groups takes nothing more/);
  });
});
