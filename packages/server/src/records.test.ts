import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RecordDb, SqlValue, Statement } from './db';
import { SqliteDb } from './node/sqliteDb';
import { records, parsePush, PULL_MAX, type Answer, type PushOp, type Records, type RecordView } from './records';
import { migrate, MIGRATIONS } from './schema';
import type { Auth } from './sessions';

/**
 * The exchange of records (V02_PLAN increment 4, ADR 0014; REQ-SYNC-06, REQ-SYNC-07, REQ-SYNC-09, TC-SYN-01 to
 * TC-SYN-03 at the server). The workspace, its members and projects are written directly here; their own routes
 * are tested in workspaces.test.ts.
 */

let dir: string;
let db: SqliteDb;
let clock = Date.parse('2026-12-18T10:00:00.000Z');
const now = () => new Date((clock += 1000)).toISOString();
let r: Records;

const WS = 'ws_records_test';
interface Person { auth: Auth; memberId: string }
const people: Record<string, Person> = {};

async function person(name: string, role: string, status = 'active'): Promise<Person> {
  const accountId = `acct_${name}`;
  const deviceId = `dev_${name}`;
  await db.run('INSERT INTO account (id, issuer, subject, email, name, created_at, email_verified) VALUES (?, ?, ?, ?, ?, ?, 1)', [accountId, 'https://idp.example', name, `${name}@example.org`, name, now()]);
  await db.run('INSERT INTO device (id, account_id, name, created_at) VALUES (?, ?, ?, ?)', [deviceId, accountId, name, now()]);
  const memberId = `mem_${name}`;
  await db.run('INSERT INTO workspace_member (id, workspace_id, account_id, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?)', [memberId, WS, accountId, role, status, now()]);
  return { auth: { accountId, deviceId, sessionId: `ses_${name}` }, memberId };
}

async function project(id: string, owner: string, visibility: 'private' | 'selected' | 'group', selected: string[] = [], overrides: Record<string, string> = {}) {
  await db.run('INSERT INTO project (id, workspace_id, name, owner_member_id, visibility, selected, overrides, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
    id, WS, id, people[owner]!.memberId, visibility, JSON.stringify(selected.map((n) => people[n]!.memberId)), JSON.stringify(overrides), now(),
  ]);
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-records-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  await migrate(db, now);
  await db.run('INSERT INTO workspace (id, name, created_at) VALUES (?, ?, ?)', [WS, 'Lab', now()]);
  people.ada = await person('ada', 'owner');
  people.ben = await person('ben', 'researcher');
  people.cyd = await person('cyd', 'viewer');
  await project('proj_group_1', 'ada', 'group');
  await project('proj_private', 'ada', 'private');
  r = records(db, now);
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

let opCount = 0;
const opId = () => `op_${String(++opCount).padStart(8, '0')}`;
const paper = (id: string, projectId: string, title = 'A study of examples', collectionId: string | null = null): PushOp => ({
  opId: opId(), action: 'create', kind: 'work', id, baseVersion: 0, body: { title, year: 2024 }, place: { id: `${id}_in_${projectId}`.slice(0, 64), projectId, collectionId },
});
const push1 = async (who: string, op: PushOp): Promise<Answer> => (await r.push(people[who]!.auth, WS, [op])).answers[0]!;
const ids = (rs: RecordView[]) => rs.map((x) => x.id).sort();

describe('pushing records', () => {
  it('creates a paper with its place, and answers a replay of the same operation with its first answer', async () => {
    const op = paper('work_alpha_1', 'proj_group_1');
    expect(await push1('ben', op)).toEqual({ opId: op.opId, status: 'accepted', version: 1 });
    expect(await push1('ben', op)).toEqual({ opId: op.opId, status: 'duplicate', version: 1 });
    // The same operation identifier for another change, or from another member, is refused.
    expect(await push1('ben', { ...op, body: { title: 'Other' } })).toMatchObject({ status: 'invalid' });
    expect(await push1('ada', op)).toMatchObject({ status: 'invalid' });
    expect(await db.all("SELECT COUNT(*) AS n FROM sync_record WHERE workspace_id = ?", [WS])).toEqual([{ n: 2 }]);
  });

  it('takes who confirmed a status as a status and a time, and nothing else (U-24)', async () => {
    const at = '2026-12-20T08:00:00.000Z';
    const with_ = (id: string, statusConfirmed: unknown): PushOp => { const op = paper(id, 'proj_group_1'); return { ...op, body: { ...op.body, status: 'published', statusConfirmed } }; };
    for (const [i, bad] of [true, null, 'published', {}, { status: 'public', at }, { status: 'published' }, { status: 'published', at, by: 'me' }, { status: 'published', at: 'x'.repeat(41) }].entries()) expect([bad, (await push1('ben', with_(`work_bad_00${i}`, bad))).status]).toEqual([bad, 'invalid']);
    expect(await push1('ben', with_('work_good_01', { status: 'published', at }))).toMatchObject({ status: 'accepted' });
  });

  it('applies the project roles: a viewer adds nothing, and nobody adds to a project they cannot see', async () => {
    expect(await push1('cyd', paper('work_viewer_1', 'proj_group_1'))).toMatchObject({ status: 'forbidden' });
    expect(await push1('ben', paper('work_hidden_1', 'proj_private'))).toEqual({ opId: expect.any(String), status: 'not-found' });
    expect(await db.all('SELECT COUNT(*) AS n FROM sync_record')).toEqual([{ n: 0 }]);
  });

  it('answers an edit based on an older version with the current record, and keeps every earlier state (REQ-SYNC-06, REQ-SYNC-07)', async () => {
    await push1('ben', paper('work_beta_01', 'proj_group_1'));
    const edit = (title: string, base: number): PushOp => ({ opId: opId(), action: 'edit', kind: 'work', id: 'work_beta_01', baseVersion: base, body: { title } });
    expect(await push1('ada', edit('Ada’s title', 1))).toMatchObject({ status: 'accepted', version: 2 });
    const late = edit('Ben’s title', 1);
    const answer = await push1('ben', late);
    expect(answer).toMatchObject({ status: 'conflict', current: { version: 2, body: { title: 'Ada’s title' } } });
    // The conflict is kept: the same operation sent again gets the same answer, even after further changes.
    expect(await push1('ada', edit('Third', 2))).toMatchObject({ status: 'accepted', version: 3 });
    expect(await push1('ben', late)).toEqual(answer);
    // Deleted, it is hidden and kept; an edit does not bring it back, and restoring is its own operation.
    expect(await push1('ada', { opId: opId(), action: 'delete', kind: 'work', id: 'work_beta_01', baseVersion: 3 })).toMatchObject({ status: 'accepted', version: 4 });
    expect(await push1('ben', edit('After deletion', 4))).toMatchObject({ status: 'conflict', current: { deleted: true } });
    expect(await push1('ben', { opId: opId(), action: 'restore', kind: 'work', id: 'work_beta_01', baseVersion: 4 })).toMatchObject({ status: 'accepted', version: 5 });
    expect((await db.all<{ version: number }>('SELECT version FROM sync_revision WHERE record_id = ? ORDER BY version', ['work_beta_01'])).map((x) => x.version)).toEqual([1, 2, 3, 4]);
  });

  it('never makes a folder its own ancestor, also when two moves cross', async () => {
    const folder = (id: string, parentId: string | null): PushOp => ({ opId: opId(), action: 'create', kind: 'collection', id, baseVersion: 0, projectId: 'proj_group_1', body: { name: id, parentId } });
    for (const f of [folder('folder_aa', null), folder('folder_bb', null)]) expect(await push1('ben', f)).toMatchObject({ status: 'accepted' });
    const move = (id: string, parentId: string): PushOp => ({ opId: opId(), action: 'edit', kind: 'collection', id, baseVersion: 1, body: { name: id, parentId } });
    expect(await push1('ben', move('folder_aa', 'folder_bb'))).toMatchObject({ status: 'accepted' });
    expect(await push1('ada', move('folder_bb', 'folder_aa'))).toMatchObject({ status: 'conflict' });
    // Decided over a read taken before the first move landed, the second is still refused when written.
    const crossing = heldBatches(db, 2);
    const r2 = records(crossing, now);
    await push1('ben', folder('folder_cc', null));
    await push1('ben', folder('folder_dd', null));
    const [x, y] = await Promise.all([
      r2.push(people.ben!.auth, WS, [move('folder_cc', 'folder_dd')]),
      r2.push(people.ada!.auth, WS, [move('folder_dd', 'folder_cc')]),
    ]);
    expect([x.answers[0]!.status, y.answers[0]!.status].sort()).toEqual(['accepted', 'conflict']);
  });

  it('is decided again when access changes while it is written, and refused if access was taken (review of ADR 0014)', async () => {
    // Ben's change is decided while the project is open to the group; before it is written, the project becomes private.
    const racing = beforeFirstBatch(db, () => db.run("UPDATE project SET visibility = 'private' WHERE id = 'proj_group_1'"));
    const answer = (await records(racing, now).push(people.ben!.auth, WS, [paper('work_raced_1', 'proj_group_1')])).answers[0]!;
    expect(answer.status).toBe('not-found');
    expect(await db.all('SELECT COUNT(*) AS n FROM sync_record')).toEqual([{ n: 0 }]);
  });

  it('keeps the new kinds and details of papers, and a kind that only a later version knows (ADR 0041)', async () => {
    const of = (id: string, body: object): PushOp => { const op = paper(id, 'proj_group_1'); return { ...op, body: { ...op.body, ...body } }; };
    const book = { entryType: 'book', publisher: 'Example Press', series: 'Synthetic Series', number: '2', editors: [{ given: 'Jan', family: 'Berg' }] };
    expect(await push1('ben', of('work_kind_01', book))).toMatchObject({ status: 'accepted' });
    expect(await push1('ben', of('work_kind_02', { entryType: 'a-later-kind' }))).toMatchObject({ status: 'accepted' });
    for (const bad of [{ entryType: '<b>' }, { entryType: '' }, { entryType: 7 }, { editors: 'Jan Berg' }, { publisher: 5 }, { series: 'x'.repeat(1_001) }]) {
      expect([bad, (await push1('ben', of('work_kind_03', bad))).status]).toEqual([bad, 'invalid']);
    }
  });

  it('refuses malformed pushes as a whole, and bodies it cannot keep', async () => {
    expect(parsePush({ ops: [] })).toMatch(/1 to 200/);
    expect(parsePush({ ops: [{ opId: 'x' }] })).toMatch(/identifier/);
    const op = paper('work_gamma_1', 'proj_group_1');
    expect(parsePush({ ops: [op, op] })).toMatch(/twice/);
    expect(await push1('ben', { ...paper('work_gamma_2', 'proj_group_1'), body: { title: '' } })).toMatchObject({ status: 'invalid' });
    expect(await push1('ben', { ...paper('work_gamma_3', 'proj_group_1'), body: { title: 'x', projectId: 'other' } })).toMatchObject({ status: 'invalid', reason: expect.stringContaining('set by the server') });
  });
});

describe('pulling records', () => {
  it('sends a member only what they may read now, and nothing twice', async () => {
    await push1('ada', paper('work_open_01', 'proj_group_1'));
    await push1('ada', paper('work_closed_1', 'proj_private'));
    const ben = await r.pull(people.ben!.auth, WS, null);
    expect(ids(ben.records)).toEqual(['work_open_01', 'work_open_01_in_proj_group_1']);
    expect(ben.more).toBe(false);
    expect((await r.pull(people.ben!.auth, WS, ben.cursor)).records).toEqual([]);
    expect(ids((await r.pull(people.ada!.auth, WS, null)).records)).toHaveLength(4);
  });

  it('sends a paper again when a new place makes it readable, so a cursor past it does not lose it', async () => {
    await push1('ada', paper('work_moved_01', 'proj_private'));
    const first = await r.pull(people.ben!.auth, WS, null);
    expect(first.records).toEqual([]);
    expect(await push1('ada', { opId: opId(), action: 'create', kind: 'membership', id: 'place_in_group', baseVersion: 0, projectId: 'proj_group_1', body: { workId: 'work_moved_01', collectionId: null } })).toMatchObject({ status: 'accepted' });
    const next = await r.pull(people.ben!.auth, WS, first.cursor);
    expect(ids(next.records)).toEqual(['place_in_group', 'work_moved_01']);
    expect(next.restarted).toBe(false);
  });

  it('starts again from the beginning when access changed since the cursor was made', async () => {
    await push1('ada', paper('work_later_01', 'proj_private'));
    const first = await r.pull(people.ben!.auth, WS, null);
    expect(first.records).toEqual([]);
    await db.run("UPDATE project SET visibility = 'group' WHERE id = 'proj_private'");
    const next = await r.pull(people.ben!.auth, WS, first.cursor);
    expect(next.restarted).toBe(true);
    expect(ids(next.records)).toEqual(['work_later_01', 'work_later_01_in_proj_private']);
  });

  it('decides a page with every record on it known, even one written between reads', async () => {
    // The paper and its place are written after the pull has read the page's position but before it reads the world.
    let once = true;
    const late: RecordDb = {
      all: async (sql, params) => {
        if (once && /FROM sync_record WHERE workspace_id = \? AND seq > \?/.test(sql)) {
          once = false;
          await r.push(people.ada!.auth, WS, [paper('work_late_001', 'proj_group_1')]);
        }
        return db.all(sql, params);
      },
      run: (sql, params) => db.run(sql, params),
      batch: (s) => db.batch(s),
    };
    const got = await records(late, now).pull(people.ben!.auth, WS, null);
    expect(ids(got.records)).toEqual(['work_late_001', 'work_late_001_in_proj_group_1']);
  });

  it('pages, and seals its cursor to the member and workspace', async () => {
    const ops: PushOp[] = [];
    for (let i = 0; i < 260; i++) ops.push(paper(`work_page_${String(i).padStart(4, '0')}`, 'proj_group_1'));
    await r.push(people.ada!.auth, WS, ops.slice(0, 200));
    await r.push(people.ada!.auth, WS, ops.slice(200));
    const one = await r.pull(people.ben!.auth, WS, null);
    expect([one.records.length, one.more]).toEqual([PULL_MAX, true]);
    const two = await r.pull(people.ben!.auth, WS, one.cursor);
    expect([two.records.length, two.more]).toEqual([520 - PULL_MAX, false]);
    // Another member's cursor, or one altered, is refused; neither reveals a position.
    await expect(r.pull(people.ada!.auth, WS, one.cursor)).rejects.toMatchObject({ status: 400, code: 'invalid-cursor' });
    const altered = one.cursor.slice(0, -2) + (one.cursor.endsWith('AA') ? 'AB' : 'AA');
    await expect(r.pull(people.ben!.auth, WS, altered)).rejects.toMatchObject({ status: 400 });
  });

  it('shows nothing to a pending or removed member, or one with no workspace', async () => {
    await push1('ada', paper('work_open_02', 'proj_group_1'));
    await db.run("UPDATE workspace_member SET status = 'removed' WHERE id = ?", [people.ben!.memberId]);
    await expect(r.pull(people.ben!.auth, WS, null)).rejects.toMatchObject({ status: 404 });
    await expect(r.push(people.ben!.auth, WS, [paper('work_after_01', 'proj_group_1')])).rejects.toMatchObject({ status: 404 });
  });
});

/** Holds the first `n` batches until all have been asked for, so each is decided before any is written. */
function heldBatches(inner: RecordDb, n: number): RecordDb {
  let waiting: (() => void)[] = [];
  let toHold = n;
  return {
    all: (sql, params) => inner.all(sql, params),
    run: (sql, params) => inner.run(sql, params),
    batch: async (statements: Statement[]) => {
      if (toHold > 0) {
        toHold -= 1;
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
          if (waiting.length === n) {
            const all = waiting;
            waiting = [];
            all.forEach((f) => f());
          }
        });
      }
      return inner.batch(statements);
    },
  };
}

/** Runs `change` once, just before the first batch is written. */
function beforeFirstBatch(inner: RecordDb, change: () => Promise<unknown>): RecordDb {
  let done = false;
  return {
    all: (sql, params) => inner.all(sql, params),
    run: (sql, params) => inner.run(sql, params),
    batch: async (statements: Statement[]) => {
      if (!done) {
        done = true;
        await change();
      }
      return inner.batch(statements);
    },
  };
}

describe('records after review M19', () => {
  const place = (id: string, workId: string, projectId: string, collectionId: string | null = null): PushOp => ({
    opId: opId(), action: 'create', kind: 'membership', id, baseVersion: 0, projectId, body: { workId, collectionId },
  });
  const folder = (id: string, projectId: string, parentId: string | null = null, extra: Record<string, unknown> = {}): PushOp => ({
    opId: opId(), action: 'create', kind: 'collection', id, baseVersion: 0, projectId, body: { name: id, parentId, ...extra },
  });
  const change = (action: 'edit' | 'delete' | 'restore', kind: PushOp['kind'], id: string, baseVersion: number, body?: Record<string, unknown>): PushOp => ({
    opId: opId(), action, kind, id, baseVersion, ...(body ? { body } : {}),
  });

  it('M19-07: refuses a folder restriction the server does not enforce', async () => {
    expect(await push1('ada', folder('fold_restrict', 'proj_group_1', null, { restrictedTo: [people.ada!.memberId] }))).toMatchObject({ status: 'invalid', reason: expect.stringContaining('restrictedTo') });
    expect(await push1('ada', folder('fold_plain_01', 'proj_group_1'))).toMatchObject({ status: 'accepted' });
    expect(await push1('ada', change('edit', 'collection', 'fold_plain_01', 1, { name: 'x', parentId: null, restrictedTo: [] }))).toMatchObject({ status: 'invalid' });
  });

  it('M19-11: keeps a field named like a method as data, and answers the same operation sent twice at once as a duplicate', async () => {
    expect(await push1('ben', { ...paper('work_proto_01', 'proj_group_1'), body: { title: 'x', hasOwnProperty: 1, valueOf: 'y' } })).toMatchObject({ status: 'accepted' });
    // Both copies are decided before either is written.
    const waiting: (() => void)[] = [];
    const held: RecordDb = {
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        if (/INSERT INTO sync_record/.test(s[0]?.sql ?? '')) {
          await new Promise<void>((go) => {
            waiting.push(go);
            if (waiting.length === 2) for (const w of waiting) w();
            if (waiting.length > 2) go();
          });
        }
        return db.batch(s);
      },
    };
    const twice = records(held, now);
    const op = paper('work_twice_01', 'proj_group_1');
    const answers = await Promise.all([twice.push(people.ben!.auth, WS, [op]), twice.push(people.ben!.auth, WS, [op])]);
    expect(answers.map((a) => a.answers[0]!.status).sort()).toEqual(['accepted', 'duplicate']);
    expect(await db.all("SELECT COUNT(*) AS n FROM sync_record WHERE id LIKE 'work_twice_01%'")).toEqual([{ n: 2 }]);
  });

  it('M19-09: deletes a paper only for someone who may take it out of every place it is in', async () => {
    expect(await push1('ben', paper('work_both_001', 'proj_group_1'))).toMatchObject({ status: 'accepted' });
    expect(await push1('ada', place('work_both_001_mine', 'work_both_001', 'proj_private'))).toMatchObject({ status: 'accepted' });
    expect(await push1('ben', change('delete', 'work', 'work_both_001', 1))).toMatchObject({ status: 'forbidden', reason: expect.stringContaining('Remove it from this project instead') });
    // Ben may remove it from the group project.
    expect(await push1('ben', change('delete', 'membership', 'work_both_001_in_proj_group_1', 1))).toMatchObject({ status: 'accepted' });
    // Ada, who may change both places, deletes the paper.
    expect(await push1('ada', change('delete', 'work', 'work_both_001', 1))).toMatchObject({ status: 'accepted' });
  });

  it('M24-03: a paper does not leave its last project, also when two places are taken away at once', async () => {
    await push1('ben', paper('work_last_001', 'proj_group_1'));
    expect(await push1('ben', change('delete', 'membership', 'work_last_001_in_proj_group_1', 1))).toMatchObject({ status: 'invalid', reason: expect.stringContaining('only project') });
    await push1('ada', place('work_last_001_mine', 'work_last_001', 'proj_private'));
    // Ada's removal of the other place is written between Ben's decision and Ben's write.
    let between = true;
    const held: RecordDb = {
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        if (between) {
          between = false;
          expect(await push1('ada', change('delete', 'membership', 'work_last_001_mine', 1))).toMatchObject({ status: 'accepted' });
        }
        return db.batch(s);
      },
    };
    const r = await records(held, now).push(people.ben!.auth, WS, [change('delete', 'membership', 'work_last_001_in_proj_group_1', 1)]);
    expect(between).toBe(false);
    expect(r.answers[0]).toMatchObject({ status: 'invalid', reason: expect.stringContaining('only project') });
    expect(await push1('ben', change('delete', 'work', 'work_last_001', 1))).toMatchObject({ status: 'accepted' });
    // Of a paper that is deleted, a place may go.
    expect(await push1('ben', change('delete', 'membership', 'work_last_001_in_proj_group_1', 1))).toMatchObject({ status: 'accepted' });
  });

  it('M19-10: a change decided over a place that is deleted before it is written is decided again', async () => {
    expect(await push1('ada', paper('work_path_001', 'proj_group_1'))).toMatchObject({ status: 'accepted' });
    expect(await push1('ada', place('work_path_001_mine', 'work_path_001', 'proj_private'))).toMatchObject({ status: 'accepted' });
    // Ben's edit is decided while the paper is in the group project; before it is written, it leaves that project.
    const racing = beforeFirstBatch(db, () => db.run("UPDATE sync_record SET deleted = 1, version = version + 1 WHERE id = 'work_path_001_in_proj_group_1'"));
    const answer = (await records(racing, now).push(people.ben!.auth, WS, [change('edit', 'work', 'work_path_001', 1, { title: 'Changed by Ben' })])).answers[0]!;
    expect(answer.status).toBe('not-found');
    expect(await db.all("SELECT version, json_extract(body, '$.title') AS title FROM sync_record WHERE id = 'work_path_001'")).toEqual([{ version: 1, title: 'A study of examples' }]);
  });

  // 5,000 papers: on Cloudflare's emulated D1 82 s alone and 133 s beside the other emulated tests (2026-12-22), so its own limit.
  it('M19-06: one operation reads what it concerns, not the workspace; a page reads its records and their places', async () => {
    // 5,000 papers, each with its place, written directly.
    const at = now();
    const statements: Statement[] = [];
    for (let i = 0; i < 5000; i++) {
      const id = `work_bulk_${String(i).padStart(5, '0')}`;
      statements.push({ sql: "INSERT INTO sync_record (workspace_id, id, kind, project_id, body, version, op_id, by_member, at, seq) VALUES (?, ?, 'work', NULL, ?, 1, ?, ?, ?, ?)", params: [WS, id, JSON.stringify({ title: id }), `op_b_${i}`, people.ada!.memberId, at, 2 * i + 1] });
      statements.push({ sql: "INSERT INTO sync_record (workspace_id, id, kind, project_id, body, version, op_id, by_member, at, seq) VALUES (?, ?, 'membership', 'proj_group_1', ?, 1, ?, ?, ?, ?)", params: [WS, `${id}_in`, JSON.stringify({ workId: id, collectionId: null }), `op_m_${i}`, people.ada!.memberId, at, 2 * i + 2] });
    }
    await db.batch(statements);
    await db.run('UPDATE workspace SET sync_seq = 10000 WHERE id = ?', [WS]);
    let rows = 0;
    const counted: RecordDb = {
      all: async <T,>(sql: string, params?: SqlValue[]) => {
        const out = await db.all<T>(sql, params);
        rows += out.length;
        return out;
      },
      run: (sql, params) => db.run(sql, params),
      batch: (s) => db.batch(s),
    };
    const c = records(counted, now);
    const edit = await c.push(people.ben!.auth, WS, [change('edit', 'work', 'work_bulk_02500', 1, { title: 'Edited' })]);
    expect(edit.answers[0]!.status).toBe('accepted');
    expect(rows).toBeLessThan(50);
    rows = 0;
    const page = await c.pull(people.ben!.auth, WS, null);
    expect(page.records).toHaveLength(PULL_MAX);
    // The page (501 rows) and the places of its papers, not the 10,000 records.
    expect(rows).toBeLessThan(1600);
  }, 300_000);

  it('M19-06: a cursor starts again only when what members may read can have changed', async () => {
    await push1('ada', paper('work_sight_01', 'proj_group_1'));
    const marks = async () => (await db.all<{ p: number; s: number }>('SELECT policy_mark AS p, sight_mark AS s FROM workspace WHERE id = ?', [WS]))[0]!;
    let cursor = (await r.pull(people.ben!.auth, WS, null)).cursor;
    const pullAgain = async () => {
      const next = await r.pull(people.ben!.auth, WS, cursor);
      cursor = next.cursor;
      return next.restarted;
    };
    // Another member's device signs out: writes are decided again, cursors are kept.
    let before = await marks();
    await db.run("UPDATE device SET signed_out_at = ? WHERE id = 'dev_cyd'", [now()]);
    expect((await marks()).p).toBe(before.p + 1);
    expect(await pullAgain()).toBe(false);
    // A file policy: the same.
    await db.run("UPDATE project SET file_policy = 'any-audience' WHERE id = 'proj_group_1'");
    expect(await pullAgain()).toBe(false);
    // A project's name changes no decision: neither mark moves.
    before = await marks();
    await db.run("UPDATE project SET name = 'Renamed', version = version + 1 WHERE id = 'proj_group_1'");
    expect(await marks()).toEqual(before);
    // A member's role, or a project's audience: what members may read can change, so cursors start again.
    await db.run("UPDATE workspace_member SET role = 'contributor' WHERE id = 'mem_cyd'");
    expect(await pullAgain()).toBe(true);
    await db.run("UPDATE project SET visibility = 'selected' WHERE id = 'proj_group_1'");
    expect(await pullAgain()).toBe(true);
  });

  it('M19-13: migration 12 takes each project\u2019s creator from the audit where it is recorded', async () => {
    const old = new SqliteDb(path.join(dir, 'schema11.sqlite'));
    try {
      await migrate(old, now, MIGRATIONS.slice(0, 11));
      await old.run('INSERT INTO workspace (id, name, created_at) VALUES (?, ?, ?)', ['ws_old', 'Old', now()]);
      for (const [id, n] of [['mem_a', 'a'], ['mem_b', 'b']] as const) {
        await old.run('INSERT INTO account (id, issuer, subject, email, name, created_at, email_verified) VALUES (?, ?, ?, ?, ?, ?, 1)', [`acct_${n}`, 'https://idp.example', n, `${n}@example.org`, n, now()]);
        await old.run('INSERT INTO workspace_member (id, workspace_id, account_id, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?)', [id, 'ws_old', `acct_${n}`, 'researcher', 'active', now()]);
      }
      // Created by a, given to b (migration 11 took b); and one without an audit row.
      await old.run('INSERT INTO project (id, workspace_id, name, owner_member_id, visibility, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)', ['proj_given', 'ws_old', 'Given', 'mem_b', 'private', now(), 'mem_b']);
      await old.run('INSERT INTO project (id, workspace_id, name, owner_member_id, visibility, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)', ['proj_quiet', 'ws_old', 'Quiet', 'mem_b', 'group', now(), 'mem_b']);
      await old.run('INSERT INTO audit (at, workspace_id, actor, action, target, outcome) VALUES (?, ?, ?, ?, ?, ?)', [now(), 'ws_old', 'mem_a', 'create-project', 'proj_given', 'ok:group']);
      expect(await migrate(old, now)).toBe(MIGRATIONS.length);
      expect(await old.all('SELECT id, created_by FROM project ORDER BY id')).toEqual([{ id: 'proj_given', created_by: 'mem_a' }, { id: 'proj_quiet', created_by: 'mem_b' }]);
      // The sight mark starts where the policy mark is, which older cursors carry (review M20-08).
      const [marks] = await old.all<{ policy_mark: number; sight_mark: number }>('SELECT policy_mark, sight_mark FROM workspace');
      expect(marks!.policy_mark).toBeGreaterThan(0);
      expect(marks!.sight_mark).toBe(marks!.policy_mark);
    } finally {
      old.close();
    }
  });
});

describe('records: cases review M19-11 found untested', () => {
  const change = (action: 'edit' | 'delete' | 'restore', kind: PushOp['kind'], id: string, baseVersion: number, body?: Record<string, unknown>): PushOp => ({
    opId: opId(), action, kind, id, baseVersion, ...(body ? { body } : {}),
  });

  it('applies roles to places: a viewer neither moves nor removes one, a twin place is refused, a removed place comes back once', async () => {
    expect(await push1('ben', paper('work_place_01', 'proj_group_1'))).toMatchObject({ status: 'accepted' });
    const placeId = 'work_place_01_in_proj_group_1';
    expect(await push1('cyd', change('delete', 'membership', placeId, 1))).toMatchObject({ status: 'forbidden' });
    expect(await push1('ada', { opId: opId(), action: 'create', kind: 'collection', id: 'fold_move_01', baseVersion: 0, projectId: 'proj_group_1', body: { name: 'Moved here', parentId: null } })).toMatchObject({ status: 'accepted' });
    expect(await push1('cyd', change('edit', 'membership', placeId, 1, { workId: 'work_place_01', collectionId: 'fold_move_01' }))).toMatchObject({ status: 'forbidden' });
    expect(await push1('ben', change('edit', 'membership', placeId, 1, { workId: 'work_place_01', collectionId: 'fold_move_01' }))).toMatchObject({ status: 'accepted', version: 2 });
    // A second place of the same paper in the same project.
    expect(await push1('ada', { opId: opId(), action: 'create', kind: 'membership', id: 'twin_place_01', baseVersion: 0, projectId: 'proj_group_1', body: { workId: 'work_place_01', collectionId: null } })).toMatchObject({ status: 'invalid' });
    // Ada keeps the paper in her private project too, so it stays in her sight when its group place is removed.
    expect(await push1('ada', { opId: opId(), action: 'create', kind: 'membership', id: 'mine_place_01', baseVersion: 0, projectId: 'proj_private', body: { workId: 'work_place_01', collectionId: null } })).toMatchObject({ status: 'accepted' });
    expect(await push1('ben', change('delete', 'membership', placeId, 2))).toMatchObject({ status: 'accepted' });
    expect(await push1('ada', { opId: opId(), action: 'create', kind: 'membership', id: 'twin_place_02', baseVersion: 0, projectId: 'proj_group_1', body: { workId: 'work_place_01', collectionId: null } })).toMatchObject({ status: 'accepted' });
    // Restoring the first place now would make a twin.
    expect(await push1('ben', change('restore', 'membership', placeId, 3))).toMatchObject({ status: 'invalid' });
  });

  it('restores a folder only under a live parent', async () => {
    const mk = (id: string, parentId: string | null): PushOp => ({ opId: opId(), action: 'create', kind: 'collection', id, baseVersion: 0, projectId: 'proj_group_1', body: { name: id, parentId } });
    expect(await push1('ada', mk('fold_parent_1', null))).toMatchObject({ status: 'accepted' });
    expect(await push1('ada', mk('fold_child_01', 'fold_parent_1'))).toMatchObject({ status: 'accepted' });
    expect(await push1('ada', change('delete', 'collection', 'fold_child_01', 1))).toMatchObject({ status: 'accepted' });
    expect(await push1('ada', change('delete', 'collection', 'fold_parent_1', 1))).toMatchObject({ status: 'accepted' });
    expect(await push1('ada', change('restore', 'collection', 'fold_child_01', 2))).toMatchObject({ status: 'invalid', reason: 'Restore its parent folder first.' });
    expect(await push1('ada', change('restore', 'collection', 'fold_parent_1', 2))).toMatchObject({ status: 'accepted' });
    expect(await push1('ada', change('restore', 'collection', 'fold_child_01', 2))).toMatchObject({ status: 'accepted' });
  });

  it('has one effect for an operation replayed after its answer was forgotten', async () => {
    const op = paper('work_replay_1', 'proj_group_1');
    expect(await push1('ben', op)).toMatchObject({ status: 'accepted' });
    const edit = change('edit', 'work', 'work_replay_1', 1, { title: 'Edited once' });
    expect(await push1('ben', edit)).toMatchObject({ status: 'accepted', version: 2 });
    clock += 91 * 86_400_000;
    await r.cleanup();
    expect(await db.all('SELECT COUNT(*) AS n FROM sync_op')).toEqual([{ n: 0 }]);
    // Sent again: the creation finds its record, the edit its base gone; neither applies a second time.
    expect(await push1('ben', op)).toMatchObject({ status: 'conflict' });
    expect(await push1('ben', edit)).toMatchObject({ status: 'conflict', current: { version: 2 } });
    expect(await db.all("SELECT COUNT(*) AS n FROM sync_record WHERE id LIKE 'work_replay_1%'")).toEqual([{ n: 2 }]);
  });

  it('keeps a statement about a project that ended for as long as a device may be away', async () => {
    await db.run("INSERT INTO scope_reduction (workspace_id, member_id, project_id, epoch, issued_at) VALUES (?, 'mem_ben', 'proj_group_1', 0, ?)", [WS, now()]);
    const kept = async () => (await db.all<{ n: number }>('SELECT COUNT(*) AS n FROM scope_reduction'))[0]!.n;
    clock += 89 * 24 * 60 * 60 * 1000;
    await r.cleanup();
    expect(await kept()).toBe(1);
    clock += 2 * 24 * 60 * 60 * 1000;
    await r.cleanup();
    expect(await kept()).toBe(0);
  });

  it('refuses a cursor made for a member who left, after they rejoin', async () => {
    await push1('ada', paper('work_rejoin_1', 'proj_group_1'));
    const old = (await r.pull(people.ben!.auth, WS, null)).cursor;
    await db.run("UPDATE workspace_member SET status = 'removed' WHERE id = 'mem_ben'");
    await db.run("INSERT INTO workspace_member (id, workspace_id, account_id, role, status, created_at) VALUES ('mem_ben_again', ?, 'acct_ben', 'researcher', 'active', ?)", [WS, now()]);
    await expect(r.pull(people.ben!.auth, WS, old)).rejects.toMatchObject({ code: 'invalid-cursor' });
    expect(ids((await r.pull(people.ben!.auth, WS, null)).records)).toEqual(['work_rejoin_1', 'work_rejoin_1_in_proj_group_1']);
  });

  it('starts from the beginning when access changes between two pages', async () => {
    const ops: PushOp[] = [];
    for (let i = 0; i < 300; i++) ops.push(paper(`work_page_${String(i).padStart(4, '0')}`, 'proj_group_1'));
    await r.push(people.ada!.auth, WS, ops.slice(0, 200));
    await r.push(people.ada!.auth, WS, ops.slice(200));
    const first = await r.pull(people.ben!.auth, WS, null);
    expect(first).toMatchObject({ more: true, restarted: false });
    expect(first.records).toHaveLength(PULL_MAX);
    await db.run("UPDATE workspace_member SET role = 'contributor' WHERE id = 'mem_ben'");
    const again = await r.pull(people.ben!.auth, WS, first.cursor);
    expect(again.restarted).toBe(true);
    expect(again.records.map((x) => x.id)).toEqual(first.records.map((x) => x.id));
  });
});
