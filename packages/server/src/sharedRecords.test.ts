import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RecordDb } from './db';
import { SqliteDb } from './node/sqliteDb';
import { PULL_MAX, records, type Answer, type PushOp, type RecordKind, type Records, type RecordView } from './records';
import { migrate, MIGRATIONS } from './schema';
import type { Auth } from './sessions';

/**
 * The shared work of a project on the group server (V02_PLAN increment 6, ADR 0021; TC-ACL-01 and TC-ACL-03 for
 * annotations, pages, discussions, comments and reading sessions). The rules themselves are tested in
 * `packages/domain/src/policy/shared.test.ts`.
 */

let dir: string;
let db: SqliteDb;
let clock = Date.parse('2026-12-19T10:00:00.000Z');
const now = () => new Date((clock += 1000)).toISOString();
let r: Records;
const WS = 'ws_shared_test';
const A = 'proj_group_a';
const B = 'proj_pair_b';
const auth = (n: string): Auth => ({ accountId: `acct_${n}`, deviceId: `dev_${n}`, sessionId: `ses_${n}` });
const ROLES = ['owner', 'admin', 'researcher', 'contributor', 'viewer'];
const EDITORS = ROLES.slice(0, 4);

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-shared-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  await migrate(db, now);
  await db.run('INSERT INTO workspace (id, name, created_at) VALUES (?, ?, ?)', [WS, 'Lab', now()]);
  for (const n of ROLES) {
    await db.run('INSERT INTO account (id, issuer, subject, email, name, created_at, email_verified) VALUES (?, ?, ?, ?, ?, ?, 1)', [`acct_${n}`, 'https://idp.example', n, `${n}@example.org`, n, now()]);
    await db.run('INSERT INTO device (id, account_id, name, created_at) VALUES (?, ?, ?, ?)', [`dev_${n}`, `acct_${n}`, n, now()]);
    await db.run('INSERT INTO workspace_member (id, workspace_id, account_id, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?)', [`mem_${n}`, WS, `acct_${n}`, n, 'active', now()]);
  }
  for (const [id, visibility, selected] of [[A, 'group', []], [B, 'selected', ['mem_researcher']]] as const) {
    await db.run('INSERT INTO project (id, workspace_id, name, owner_member_id, visibility, selected, overrides, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [id, WS, id, 'mem_owner', visibility, JSON.stringify(selected), '{}', now()]);
  }
  r = records(db, now);
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let n = 0;
const opId = () => `op_${String(++n).padStart(8, '0')}`;
const push = async (who: string, op: Omit<PushOp, 'opId'>): Promise<Answer> => (await r.push(auth(who), WS, [{ opId: opId(), ...op }])).answers[0]!;
const ok = async (who: string, op: Omit<PushOp, 'opId'>): Promise<void> => expect(await push(who, op), `${who} ${op.action} ${op.id}`).toMatchObject({ status: 'accepted' });
const paper = (id: string, projectId: string) => ({ action: 'create' as const, kind: 'work' as const, id, baseVersion: 0, body: { title: 'A study of examples' }, place: { id: `${id}_in_${projectId}`, projectId, collectionId: null } });
const place = (id: string, projectId: string) => ({ action: 'create' as const, kind: 'membership' as const, id: `${id}_in_${projectId}`, baseVersion: 0, projectId, body: { workId: id, collectionId: null } });
const BODY: Record<string, Record<string, unknown>> = {
  'shared-annotation': { workId: 'work_one', category: 'claim', text: 'Is this so?', quote: 'we show that', page: 3 },
  page: { title: 'Reading notes', text: 'See **this**.', workId: null, handout: false },
  discussion: { title: 'The second lemma', workId: 'work_one', settled: false },
  session: { workId: 'work_one', date: '2027-01-12', presenterId: null, handoutPageId: null, archived: false, questions: ['What is new?'] },
};
const make = (kind: RecordKind, id: string, body: Record<string, unknown> = BODY[kind]!, projectId = A) => ({ action: 'create' as const, kind, id, baseVersion: 0, projectId, body });
const comment = (id: string, onKind: string, on: string, projectId = A, text = 'I think so.') => make('comment', id, { onKind, on, text }, projectId);
const change = (action: 'edit' | 'delete' | 'restore', kind: RecordKind, id: string, baseVersion: number, body?: Record<string, unknown>) => ({ action, kind, id, baseVersion, ...(body ? { body } : {}) });
/** A device that pulls and keeps what it is told, as the desktop does. */
function device(who: string) {
  const held = new Map<string, RecordView>();
  let cursor: string | null = null;
  return {
    held,
    async pull(): Promise<string[]> {
      const got: string[] = [];
      for (let more = true; more; ) {
        const p = await r.pull(auth(who), WS, cursor);
        for (const v of p.records) { held.set(v.id, v); got.push(v.id); }
        cursor = p.cursor;
        more = p.more;
      }
      return got;
    },
  };
}

describe('the shared work of a project', () => {
  beforeEach(async () => { await ok('owner', paper('work_one', A)); });

  it('applies every role to every operation, and says whose words a record is (TC-ACL-01)', async () => {
    for (const kind of ['shared-annotation', 'page', 'discussion', 'session', 'comment'] as const) {
      const body = kind === 'comment' ? { onKind: 'page', on: 'page_subject', text: 'Yes' } : BODY[kind]!;
      if (kind === 'comment') await ok('owner', make('page', 'page_subject'));
      const create: string[] = [];
      for (const who of ROLES) if ((await push(who, make(kind, `${kind}_${who}`, body))).status === 'accepted') create.push(who);
      expect(create, kind).toEqual(EDITORS);
      const id = `${kind}_contributor`;
      const words = kind === 'shared-annotation' || kind === 'comment';
      const edit: string[] = [];
      let version = 1;
      for (const who of ROLES) {
        const a = await push(who, change('edit', kind, id, version, body));
        if (a.status === 'accepted') { edit.push(who); version = a.version; } else expect(a.status, `${who} ${kind}`).toBe('forbidden');
      }
      expect(edit, kind).toEqual(words ? ['contributor'] : EDITORS);
      const remove: string[] = [];
      for (const who of ROLES) {
        const a = await push(who, change('delete', kind, id, version));
        if (a.status !== 'accepted') { expect(a.status).toBe('forbidden'); continue; }
        remove.push(who);
        // Who removed it brings it back.
        await ok(who, change('restore', kind, id, a.version));
        version = a.version + 1;
      }
      expect(remove, kind).toEqual(kind === 'page' || kind === 'session' ? EDITORS : ['owner', 'admin', 'contributor']);
    }
    const viewer = device('viewer');
    await viewer.pull();
    expect(viewer.held.get('shared-annotation_contributor')).toMatchObject({ authorId: 'mem_contributor', createdAt: expect.stringContaining('2026-12-19'), deleted: false });
    expect(viewer.held.get('shared-annotation_contributor')).not.toHaveProperty('removedBy');
    expect(viewer.held.get('work_one')).not.toHaveProperty('authorId');
  });

  it('never takes the author, the date or the remover from a request, and no more of a paper than its quotation', async () => {
    for (const body of [{ ...BODY['shared-annotation'], authorId: 'mem_admin' }, { ...BODY['shared-annotation'], createdAt: '2020-01-01' }, { ...BODY['shared-annotation'], removedBy: 'mem_admin' }, { ...BODY['shared-annotation'], anchor: { start: 4 } },
      { ...BODY['shared-annotation'], versionId: 'ver_00001' }, { ...BODY['shared-annotation'], quote: 'x'.repeat(302) }, { ...BODY['shared-annotation'], page: 0 }]) {
      expect(await push('researcher', make('shared-annotation', 'anno_wrong_1', body))).toMatchObject({ status: 'invalid' });
    }
    // Nothing that is not listed, in any kind: not the text around a quotation, nor offsets, nor the file (review M27-02).
    for (const [f, v] of Object.entries({ prefix: 'before', suffix: 'after', start: 1, end: 9, pieceId: 'page-1', confirmedAnchors: [], sha256: 'a'.repeat(64) })) {
      for (const kind of Object.keys(BODY) as RecordKind[]) expect(await push('researcher', make(kind, 'extra_field_1', { ...BODY[kind], [f]: v })), `${kind} ${f}`).toMatchObject({ status: 'invalid', reason: `The field ${f} is not valid.` });
    }
    await ok('researcher', make('page', 'page_fields_1'));
    expect(await push('researcher', change('edit', 'page', 'page_fields_1', 1, { ...BODY.page, prefix: 'before' }))).toMatchObject({ status: 'invalid' });
    expect(await push('researcher', make('comment', 'comm_empty_1', { onKind: 'discussion', on: 'none_here', text: ' ' }))).toMatchObject({ status: 'invalid' });
    // What it is about stays: an author cannot put their note, with its replies, on another paper or sentence.
    await ok('researcher', make('shared-annotation', 'anno_right_1', { ...BODY['shared-annotation'], quote: `${'x'.repeat(300)}…` }));
    for (const other of [{ quote: 'another' }, { page: 4 }, { workId: 'work_two' }]) {
      expect(await push('researcher', change('edit', 'shared-annotation', 'anno_right_1', 1, { ...BODY['shared-annotation'], quote: `${'x'.repeat(300)}…`, ...other }))).toMatchObject({ status: 'invalid' });
    }
  });

  it('keeps what two projects say about one paper apart (TC-ACL-03)', async () => {
    await ok('owner', place('work_one', B));
    await ok('researcher', make('shared-annotation', 'anno_in_b', BODY['shared-annotation'], B));
    await ok('researcher', make('discussion', 'disc_in_b', BODY.discussion, B));
    await ok('researcher', comment('comm_in_b', 'discussion', 'disc_in_b', B));
    const outside = device('admin');
    await outside.pull();
    expect([...outside.held.keys()].filter((id) => id.endsWith('_b'))).toEqual([]);
    expect(outside.held.has('work_one')).toBe(true);
    for (const [kind, id] of [['shared-annotation', 'anno_in_b'], ['discussion', 'disc_in_b'], ['comment', 'comm_in_b']] as const) {
      expect(await push('admin', change('delete', kind, id, 1))).toEqual({ opId: expect.any(String), status: 'not-found' });
    }
    // Removed there, not even that is told to someone outside the project.
    const inside = device('researcher');
    await inside.pull();
    await ok('researcher', change('delete', 'comment', 'comm_in_b', 1));
    await ok('researcher', change('delete', 'shared-annotation', 'anno_in_b', 1));
    expect((await inside.pull()).sort()).toEqual(['anno_in_b', 'comm_in_b']);
    expect(await outside.pull()).toEqual([]);
    expect((await r.pull(auth('admin'), WS, null)).records.filter((v) => v.id.endsWith('_b'))).toEqual([]);
    // A comment in one project on what was said in the other: as if that did not exist, for those who see both too.
    for (const who of ['admin', 'researcher']) expect(await push(who, comment(`comm_cross_${who}`, 'discussion', 'disc_in_b', A))).toMatchObject({ status: 'not-found' });
    // Nothing is said in a project about a paper that is not there.
    await ok('researcher', paper('work_two', B));
    for (const kind of ['shared-annotation', 'discussion', 'session'] as const) expect(await push('researcher', make(kind, `${kind}_wrong`, { ...BODY[kind], workId: 'work_two' }, A))).toMatchObject({ status: 'not-found' });
    expect(await push('admin', make('page', 'page_into_b', BODY.page, B))).toMatchObject({ status: 'not-found' });
  });

  it('tells readers that words are gone without saying them again; their author and the moderators still read them', async () => {
    await ok('researcher', make('shared-annotation', 'anno_gone'));
    await ok('contributor', comment('comm_below', 'shared-annotation', 'anno_gone'));
    const [reader, author, admin, commenter] = ['viewer', 'researcher', 'admin', 'contributor'].map(device) as [ReturnType<typeof device>, ReturnType<typeof device>, ReturnType<typeof device>, ReturnType<typeof device>];
    for (const d of [reader, author, admin, commenter]) await d.pull();
    await ok('researcher', change('delete', 'shared-annotation', 'anno_gone', 1));
    expect(await reader.pull()).toEqual(['anno_gone']);
    expect(reader.held.get('anno_gone')).toEqual({ kind: 'shared-annotation', id: 'anno_gone', projectId: A, version: 2, deleted: true, body: {}, withheld: true });
    await author.pull();
    await admin.pull();
    for (const d of [author, admin]) expect(d.held.get('anno_gone')).toMatchObject({ deleted: true, body: { text: 'Is this so?' }, removedBy: 'mem_researcher' });
    // Nobody else learns whether it is there: not by an edit, not by a comment.
    expect(await push('contributor', comment('comm_late', 'shared-annotation', 'anno_gone'))).toMatchObject({ status: 'not-found' });
    expect(await push('contributor', change('edit', 'comment', 'comm_below', 1, { onKind: 'shared-annotation', on: 'anno_gone', text: 'More' }))).toMatchObject({ status: 'not-found' });
    // What its author withdrew the moderators do not bring back.
    expect(await push('admin', change('restore', 'shared-annotation', 'anno_gone', 2))).toMatchObject({ status: 'forbidden' });
    // Someone who pulls for the first time meanwhile gets no comment under it, and gets it when the note is back.
    const late = device('contributor');
    await late.pull();
    expect(late.held.has('comm_below')).toBe(false);
    await ok('researcher', change('restore', 'shared-annotation', 'anno_gone', 2));
    expect((await late.pull()).sort()).toEqual(['anno_gone', 'comm_below']);
    expect(await reader.pull()).toContain('anno_gone');
    expect(reader.held.get('anno_gone')).toMatchObject({ version: 3, deleted: false, body: { text: 'Is this so?' } });
  });

  it('a removed page stays known like a removed paper; a comment there waits until it is back', async () => {
    await ok('researcher', make('page', 'page_one'));
    await ok('researcher', comment('comm_page', 'page', 'page_one'));
    await ok('contributor', change('delete', 'page', 'page_one', 1));
    const reader = device('viewer');
    await reader.pull();
    expect(reader.held.get('page_one')).toMatchObject({ deleted: true, body: { title: 'Reading notes' }, removedBy: 'mem_contributor' });
    expect(await push('researcher', comment('comm_more', 'page', 'page_one'))).toMatchObject({ status: 'forbidden', reason: expect.stringContaining('restore it first') });
    await ok('researcher', change('delete', 'comment', 'comm_page', 1));
    expect(await push('researcher', change('restore', 'comment', 'comm_page', 2))).toMatchObject({ status: 'forbidden' });
    await ok('researcher', change('restore', 'page', 'page_one', 2));
    await ok('researcher', change('restore', 'comment', 'comm_page', 2));
  });

  it('a paper that leaves a project takes what was said there out of reach, and back with it, more than a page of it', async () => {
    await ok('owner', place('work_one', B));
    await ok('researcher', make('discussion', 'disc_long'));
    const many = Array.from({ length: PULL_MAX + 30 }, (_, i) => `comm_${String(i).padStart(6, '0')}`);
    for (let i = 0; i < many.length; i += 200) {
      const { answers } = await r.push(auth('researcher'), WS, many.slice(i, i + 200).map((id) => ({ opId: opId(), ...comment(id, 'discussion', 'disc_long') })));
      expect(answers.every((a) => a.status === 'accepted')).toBe(true);
    }
    const reader = device('viewer');
    await reader.pull();
    await ok('owner', change('delete', 'membership', `work_one_in_${A}`, 1));
    expect(await push('researcher', comment('comm_after', 'discussion', 'disc_long'))).toMatchObject({ status: 'not-found' });
    const late = device('contributor');
    await late.pull();
    expect([...late.held.keys()].filter((id) => id.startsWith('comm_') || id === 'disc_long')).toEqual([]);
    // Restored, everything is sent to who could not see it meanwhile, each once, over more than one page.
    await ok('owner', change('restore', 'membership', `work_one_in_${A}`, 2));
    const got = await late.pull();
    expect(got.filter((id) => id.startsWith('comm_')).sort()).toEqual(many);
    expect(got).toContain('disc_long');
    expect(new Set(got).size).toBe(got.length);
    expect(await late.pull()).toEqual([]);
    expect((await db.all<{ n: number }>('SELECT COUNT(*) - COUNT(DISTINCT seq) AS n FROM sync_record'))[0]!.n).toBe(0);
    // The same when it is put there anew.
    await ok('owner', change('delete', 'membership', `work_one_in_${A}`, 3));
    await ok('owner', { ...place('work_one', A), id: 'place_anew_1' });
    expect((await late.pull()).filter((id) => id.startsWith('comm_'))).toHaveLength(many.length);
  });

  it('names in a reading session only members and pages of its project', async () => {
    await ok('researcher', make('page', 'page_handout', { ...BODY.page, workId: 'work_one', handout: true }));
    await ok('researcher', make('page', 'page_other', BODY.page, B));
    const session = { ...BODY.session!, presenterId: 'mem_contributor', handoutPageId: 'page_handout' };
    for (const over of [{ presenterId: 'mem_nobody' }, { handoutPageId: 'page_other' }, { handoutPageId: 'work_one' }]) {
      expect(await push('researcher', make('session', 'sess_wrong', { ...session, ...over }))).toMatchObject({ status: 'invalid' });
    }
    await ok('researcher', make('session', 'sess_right', session));
    // Also a page about another paper of the project (review M27-03).
    await ok('owner', paper('work_two', A));
    await ok('researcher', make('page', 'page_about_two', { ...BODY.page, workId: 'work_two' }));
    await ok('researcher', make('session', 'sess_other', { ...session, handoutPageId: 'page_about_two' }));
    await ok('researcher', change('edit', 'session', 'sess_other', 1, { ...session, handoutPageId: null }));
    await ok('researcher', change('edit', 'session', 'sess_other', 2, { ...session, handoutPageId: 'page_about_two' }));
    // Who presented may leave, and the page may go: the session can still be changed, but not name them anew.
    await db.run("UPDATE workspace_member SET status = 'removed' WHERE id = 'mem_contributor'");
    await ok('researcher', change('delete', 'page', 'page_handout', 1));
    await ok('researcher', change('edit', 'session', 'sess_right', 1, { ...session, archived: true }));
    await ok('researcher', change('edit', 'session', 'sess_right', 2, { ...session, presenterId: null, handoutPageId: null }));
    expect(await push('researcher', change('edit', 'session', 'sess_right', 3, session))).toMatchObject({ status: 'invalid' });
  });

  /** Decides `op`, lets `meanwhile` happen before it is written, and returns its answer. */
  async function overtaken(who: string, op: Omit<PushOp, 'opId'>, meanwhile: () => Promise<void>): Promise<Answer> {
    let go: () => void = () => {};
    const held = new Promise<void>((done) => { go = done; });
    let first = true;
    let reached: () => void = () => {};
    const deciding = new Promise<void>((done) => { reached = done; });
    const slow: RecordDb = {
      all: (sql, params) => db.all(sql, params), run: (sql, params) => db.run(sql, params),
      batch: async (statements) => {
        if (first) { first = false; reached(); await held; }
        return db.batch(statements);
      },
    };
    const answer = records(slow, now).push(auth(who), WS, [{ opId: opId(), ...op }]);
    await deciding;
    await meanwhile();
    go();
    return (await answer).answers[0]!;
  }

  it('what was decided before its paper or what it answers was removed is not written after it', async () => {
    const version = async (id: string) => (await db.all<{ version: number }>('SELECT version FROM sync_record WHERE id = ?', [id]))[0]?.version;
    const remove = (kind: RecordKind, id: string) => async () => ok('owner', change('delete', kind, id, (await version(id))!));
    await ok('owner', place('work_one', B));
    await ok('contributor', make('discussion', 'disc_race'));
    await ok('contributor', comment('comm_kept', 'discussion', 'disc_race'));
    const edited = { onKind: 'discussion', on: 'disc_race', text: 'Changed' };
    expect(await overtaken('contributor', comment('comm_race', 'discussion', 'disc_race'), remove('discussion', 'disc_race'))).toMatchObject({ status: 'forbidden' });
    expect(await version('comm_race')).toBeUndefined();
    await ok('owner', change('restore', 'discussion', 'disc_race', 2));
    expect(await overtaken('contributor', change('edit', 'comment', 'comm_kept', 1, edited), remove('discussion', 'disc_race'))).toMatchObject({ status: 'forbidden' });
    await ok('owner', change('restore', 'discussion', 'disc_race', 4));
    await ok('contributor', change('delete', 'comment', 'comm_kept', 1));
    expect(await overtaken('contributor', change('restore', 'comment', 'comm_kept', 2), remove('discussion', 'disc_race'))).toMatchObject({ status: 'forbidden' });
    expect(await version('comm_kept')).toBe(2);
    await ok('owner', change('restore', 'discussion', 'disc_race', 6));
    // The paper leaves the project: nothing more is said there.
    expect(await overtaken('contributor', comment('comm_race', 'discussion', 'disc_race'), remove('membership', `work_one_in_${A}`))).toMatchObject({ status: 'not-found' });
    await ok('owner', change('restore', 'membership', `work_one_in_${A}`, 2));
    // The paper is deleted for everyone.
    expect(await overtaken('contributor', make('shared-annotation', 'anno_race'), remove('work', 'work_one'))).toMatchObject({ status: 'invalid', reason: expect.stringContaining('deleted') });
    for (const id of ['comm_race', 'anno_race']) expect(await version(id)).toBeUndefined();
  });

  it('the migration keeps every record as it was', async () => {
    const file = path.join(dir, 'old.sqlite');
    const old = new SqliteDb(file);
    await migrate(old, now, MIGRATIONS.slice(0, 13));
    await old.run('INSERT INTO workspace (id, name, created_at, sync_seq) VALUES (?, ?, ?, 7)', [WS, 'Lab', now()]);
    const row = { workspace_id: WS, id: 'work_kept', kind: 'work', project_id: null, body: '{"title":"Kept"}', version: 4, deleted: 1, op_id: 'op_1', by_member: 'mem_1', at: '2026-12-01', seq: 7 };
    await old.run(`INSERT INTO sync_record (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`, Object.values(row));
    expect(await migrate(old, now)).toBe(MIGRATIONS.length);
    expect(await old.all('SELECT * FROM sync_record')).toEqual([{ ...row, author_id: null, created_at: null, removed_by: null, restored_from: null, restored_version: null }]);
    expect((await old.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'sync_record' AND sql IS NOT NULL ORDER BY name")).map((x) => x.name))
      .toEqual(['sync_comment_on', 'sync_deleted', 'sync_membership_work', 'sync_record_kind', 'sync_record_op', 'sync_record_seq', 'sync_shared_work', 'sync_withdrawn']);
    old.close();
  });
});

describe('what was said, for a computer that keeps none of it (ADR 0024)', () => {
  const said = async (who: string, about: { workId: string } | { projectId: string }) => {
    const got: RecordView[] = [];
    for (let after: number | null = 0; after !== null; ) {
      const p: Awaited<ReturnType<Records['said']>> = await r.said(auth(who), WS, about, after);
      got.push(...p.records);
      after = p.next;
    }
    return got;
  };
  beforeEach(async () => {
    await ok('owner', paper('work_one', A));
    await ok('owner', place('work_one', B));
    await ok('researcher', make('shared-annotation', 'anno_one'));
    await ok('contributor', comment('comm_one', 'shared-annotation', 'anno_one'));
    await ok('researcher', make('discussion', 'disc_in_b', undefined, B));
    await ok('researcher', make('page', 'page_one'));
    await ok('researcher', make('session', 'sess_one'));
  });

  it('of a paper: all of it with the comments, only as the caller may read it now', async () => {
    expect((await said('viewer', { workId: 'work_one' })).map((v) => v.id).sort()).toEqual(['anno_one', 'comm_one', 'sess_one']);
    expect((await said('researcher', { workId: 'work_one' })).map((v) => v.id).sort()).toEqual(['anno_one', 'comm_one', 'disc_in_b', 'sess_one']);
    const ann = (await said('viewer', { workId: 'work_one' })).find((v) => v.id === 'anno_one')!;
    expect(ann).toMatchObject({ body: { text: 'Is this so?' }, authorId: 'mem_researcher', projectId: A });
    await ok('researcher', change('delete', 'shared-annotation', 'anno_one', 1));
    expect((await said('viewer', { workId: 'work_one' })).find((v) => v.id === 'anno_one')).toEqual(expect.objectContaining({ withheld: true, body: {} }));
  });

  it('of a project: what stands there beyond the notes on papers; nothing of one the caller does not see', async () => {
    expect((await said('viewer', { projectId: A })).map((v) => v.id).sort()).toEqual(['page_one', 'sess_one']);
    expect(await said('viewer', { projectId: B })).toEqual([]);
    await expect(r.said({ accountId: 'acct_none', deviceId: 'dev_none', sessionId: 'x' }, WS, { projectId: A }, 0)).rejects.toMatchObject({ status: 404 });
  });

  it('is found by its index, not by reading all records of the group', async () => {
    const asked: string[] = [];
    const seen = records({ all: (sql, p) => { asked.push(sql); return db.all(sql, p); }, run: (sql, p) => db.run(sql, p), batch: (s) => db.batch(s) }, now);
    for (const about of [{ workId: 'work_one' }, { projectId: A }]) {
      asked.length = 0;
      await seen.said(auth('viewer'), WS, about, 0);
      const sql = asked.find((x) => x.includes('ORDER BY seq LIMIT'))!;
      const plan = (await db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, [WS, 0, JSON.stringify([A]), Object.values(about)[0]!, 200])).map((r) => r.detail).join('; ');
      expect(plan).toMatch(/SEARCH sync_record USING INDEX sync_shared_work \(workspace_id=\? AND project_id=\?/);
    }
  });

  it('M30-09: how much there is where the caller does not read is not told either', async () => {
    for (let i = 0; i < 205; i++) await ok('researcher', make(i % 2 ? 'page' : 'discussion', `hidden_${String(i).padStart(4, '0')}`, undefined, B));
    expect(await r.said(auth('viewer'), WS, { projectId: B }, 0)).toEqual({ records: [], next: null });
    expect((await r.said(auth('viewer'), WS, { workId: 'work_one' }, 0)).next).toBeNull();
    expect((await r.said(auth('researcher'), WS, { projectId: B }, 0)).next).not.toBeNull();
  });

  it('more than one part of it, each once, with its comments', async () => {
    for (let i = 0; i < 205; i++) await ok('researcher', make('page', `page_${String(i).padStart(4, '0')}`));
    await ok('contributor', comment('comm_late', 'page', 'page_0204'));
    const ids = (await said('viewer', { projectId: A })).map((v) => v.id);
    expect(ids).toHaveLength(208);
    expect(new Set(ids).size).toBe(208);
    expect((await r.said(auth('viewer'), WS, { projectId: A }, 0)).records).toHaveLength(200);
  });
});
