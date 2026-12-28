import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './sqlite';
import { APP_MIGRATIONS, migrate, MigrationError, NewerSchemaError, schemaVersion, WORKSPACE_MIGRATIONS } from './migrations';
import { tempDir } from '../testing';

let t: ReturnType<typeof tempDir>;
beforeEach(() => { t = tempDir(); });
afterEach(() => t.cleanup());

describe('migrations', () => {
  it('creates the workspace schema with every common record field (REQ-DATA-01)', async () => {
    const db = openDatabase(path.join(t.dir, 'w.db'));
    const r = await migrate(db, WORKSPACE_MIGRATIONS, { backupDir: path.join(t.dir, 'b') });
    expect(r).toEqual({ from: 0, to: WORKSPACE_MIGRATIONS.length, backup: null });
    const cols = (db.prepare('pragma table_info(record)').all() as { name: string }[]).map((c) => c.name);
    for (const c of ['id', 'type', 'workspace_id', 'owner_id', 'visibility', 'rev', 'base_rev', 'server_seq', 'op_id', 'server_version',
      'base_server_version', 'device_id', 'created_at', 'changed_at', 'deleted_at', 'origin', 'data']) expect(cols).toContain(c);
    expect((db.prepare('pragma journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
    db.close();
  });

  it('migration 6: indexes the notes already written, but not those in Trash, and keeps the index with later writes (REQ-LIB-06)', async () => {
    const db = openDatabase(path.join(t.dir, 'w.db'));
    await migrate(db, WORKSPACE_MIGRATIONS.slice(0, 5));
    const rec = db.prepare(`insert into record(id, type, workspace_id, owner_id, op_id, device_id, created_at, changed_at, deleted_at, data)
      values (?, ?, 'ws', 'me', ?, 'dev', '2026-01-01', '2026-01-01', ?, ?)`);
    rec.run('a1', 'annotation', 'op1', null, JSON.stringify({ workId: 'w1', body: 'about lattices', replies: [{ body: 'and sieves' }] }));
    rec.run('a2', 'annotation', 'op2', '2026-01-02', JSON.stringify({ workId: 'w2', body: 'trashed lattices' }));
    rec.run('n1', 'nugget', 'op3', null, JSON.stringify({ workId: 'w3', text: 'lattices again' }));
    rec.run('r1', 'reader', 'op4', null, JSON.stringify({ workId: 'w4', pass1: { fiveCs: { clarity: { text: 'clear on lattices' } }, considered: {}, plan: ['read sieves'] }, pass3: { rebuild: '' } }));
    rec.run('w1', 'work', 'op5', null, JSON.stringify({ title: 'lattices in a title are not a note' }));
    await migrate(db, WORKSPACE_MIGRATIONS);
    const found = (q: string) => (db.prepare('select r.work_id w from note_fts n join note_fts_row r on r.row = n.rowid where note_fts match ? order by r.work_id').all(q) as { w: string }[]).map((x) => x.w);
    expect(found('lattices')).toEqual(['w1', 'w3', 'w4']);
    expect(found('sieves')).toEqual(['w1', 'w4']);
    // Later writes keep it: an edit, a move to Trash and back, a new record.
    db.prepare("update record set data = json_set(data, '$.body', 'about polytopes') where id = 'a1'").run();
    expect(found('lattices')).toEqual(['w3', 'w4']);
    expect(found('polytopes')).toEqual(['w1']);
    db.prepare("update record set deleted_at = '2026-02-01' where id = 'n1'").run();
    expect(found('lattices')).toEqual(['w4']);
    db.prepare("update record set deleted_at = null where id = 'a2'").run();
    expect(found('lattices')).toEqual(['w2', 'w4']);
    db.prepare("delete from record where id = 'r1'").run();
    expect(found('lattices')).toEqual(['w2']);
    expect((db.prepare('select count(*) n from note_fts_row').get() as { n: number }).n).toBe(2);
    db.close();
  });

  it('words deleted from a note leave the file, also those deleted before this version', async () => {
    const file = path.join(t.dir, 'w.db');
    const db = openDatabase(file);
    await migrate(db, WORKSPACE_MIGRATIONS.slice(0, 10));
    const rec = db.prepare(`insert into record(id, type, workspace_id, owner_id, op_id, device_id, created_at, changed_at, deleted_at, data)
      values (?, 'note', 'ws', 'me', ?, 'dev', '2026-01-01', '2026-01-01', null, ?)`);
    const words = (n: number, w: string) => JSON.stringify({ workId: 'w', body: `zyx${w} number${n}` });
    for (let n = 0; n < 50; n++) rec.run(`n${n}`, `op${n}`, words(n, n === 7 ? 'earlier' : n === 9 ? 'later' : 'kept'));
    const holds = (w: string) => { db.exec('pragma wal_checkpoint(truncate)'); return fs.readFileSync(file).includes(w); };
    db.exec("delete from record where id = 'n7'");
    expect(holds('earlier')).toBe(true);
    await migrate(db, WORKSPACE_MIGRATIONS);
    expect(holds('earlier')).toBe(false);
    expect(holds('later')).toBe(true);
    db.exec("delete from record where id = 'n9'");
    expect([holds('later'), holds('zyxkept')]).toEqual([false, true]);
    expect((db.prepare("select count(*) n from note_fts where note_fts match 'zyxkept'").get() as { n: number }).n).toBe(48);
    db.close();
  });

  it('migration 12: what an older library says of its papers stays found, and one’s own comparison is found from then on', async () => {
    const db = openDatabase(path.join(t.dir, 'w.db'));
    await migrate(db, WORKSPACE_MIGRATIONS.slice(0, 11));
    const rec = db.prepare(`insert into record(id, type, workspace_id, owner_id, op_id, device_id, created_at, changed_at, deleted_at, data)
      values (?, ?, 'ws', 'me', ?, 'dev', '2026-01-01', '2026-01-01', null, ?)`);
    rec.run('r1', 'reader', 'op1', JSON.stringify({ workId: 'w1', pass1: { fiveCs: {}, considered: {}, plan: [] }, pass3: { rebuild: 'about lattices' } }));
    rec.run('n1', 'note', 'op2', JSON.stringify({ workId: 'w2', body: 'on sieves' }));
    const found = (q: string) => (db.prepare('select r.work_id w from note_fts n join note_fts_row r on r.row = n.rowid where note_fts match ? order by r.work_id').all(q) as { w: string }[]).map((x) => x.w);
    expect(await migrate(db, WORKSPACE_MIGRATIONS, { backupDir: path.join(t.dir, 'b') })).toMatchObject({ from: 11, to: WORKSPACE_MIGRATIONS.length, backup: expect.any(String) });
    expect([found('lattices'), found('sieves')]).toEqual([['w1'], ['w2']]);
    db.prepare(`update record set data = json_set(data, '$.pass3.own', json('{"leftOut":"the tilings","added":"","notChallenged":""}')) where id = 'r1'`).run();
    expect([found('tilings'), found('lattices')]).toEqual([['w1'], ['w1']]);
    db.prepare("delete from record where id = 'r1'").run();
    expect([found('tilings'), found('sieves')]).toEqual([[], ['w2']]);
    db.close();
  });

  it('migration 13: nothing is said of citations before the texts were looked through, and what was found goes with its paper or version', async () => {
    const db = openDatabase(path.join(t.dir, 'w.db'));
    await migrate(db, WORKSPACE_MIGRATIONS.slice(0, 12));
    const rec = db.prepare(`insert into record(id, type, workspace_id, owner_id, op_id, device_id, created_at, changed_at, deleted_at, data)
      values (?, ?, 'ws', 'me', ?, 'dev', '2026-01-01', '2026-01-01', null, '{}')`);
    for (const [i, [id, type]] of ([['w1', 'work'], ['w2', 'work'], ['v1', 'version'], ['v2', 'version'], ['n1', 'note']] as const).entries()) rec.run(id, type, `op${i}`);
    expect(await migrate(db, WORKSPACE_MIGRATIONS, { backupDir: path.join(t.dir, 'b') })).toMatchObject({ from: 12, to: WORKSPACE_MIGRATIONS.length });
    const left = () => ['citation', 'reference_list', 'citable'].map((x) => (db.prepare(`select count(*) n from ${x}`).get() as { n: number }).n);
    expect(left()).toEqual([0, 0, 0]);
    db.exec(`insert into reference_list values ('v1', 1, 1, 'x'), ('v2', 1, 0, ''); insert into citable values ('w1', 'a'), ('w2', 'b');
      insert into citation values ('v1', 'w2', 'doi', 3), ('v2', 'w2', 'title', 4), ('v2', 'w1', 'title', 4)`);
    db.exec("delete from record where id = 'n1'");
    expect(left()).toEqual([3, 2, 2]);
    db.exec("delete from record where id = 'v1'");
    expect(left()).toEqual([2, 1, 2]);
    db.exec("delete from record where id = 'w2'");
    expect(left()).toEqual([1, 1, 1]);
    db.close();
  });

  it('migration 7: the notes index is rewritten only when indexed text, the paper or the removal changes; paper notes and replies are indexed (reviews M13-06)', async () => {
    const db = openDatabase(path.join(t.dir, 'w.db'));
    await migrate(db, WORKSPACE_MIGRATIONS);
    const rec = db.prepare(`insert into record(id, type, workspace_id, owner_id, op_id, device_id, created_at, changed_at, deleted_at, data)
      values (?, ?, 'ws', 'me', ?, 'dev', '2026-01-01', '2026-01-01', null, ?)`);
    rec.run('r1', 'reader', 'op1', JSON.stringify({ workId: 'w1', lastPieceId: 'p1', pass1: { fiveCs: { clarity: { text: 'clear on lattices' } }, considered: {}, plan: [] }, pass3: { rebuild: '' } }));
    rec.run('n1', 'note', 'op2', JSON.stringify({ workId: 'w2', body: 'a paper note on sieves' }));
    rec.run('a1', 'annotation', 'op3', JSON.stringify({ workId: 'w3', body: 'first', replies: [] }));
    const row = (id: string) => (db.prepare('select row from note_fts_row where record_id = ?').get(id) as { row: number } | undefined)?.row;
    const found = (q: string) => (db.prepare('select r.work_id w from note_fts n join note_fts_row r on r.row = n.rowid where note_fts match ? order by r.work_id').all(q) as { w: string }[]).map((x) => x.w);
    expect(found('sieves')).toEqual(['w2']);
    const before = row('r1');
    // Moving through the paper: same text, same row.
    for (const p of ['p2', 'p3', 'p4']) db.prepare("update record set data = json_set(data, '$.lastPieceId', ?) where id = 'r1'").run(p);
    expect(row('r1')).toBe(before);
    // Indexed text changed: rewritten.
    db.prepare("update record set data = json_set(data, '$.pass1.fiveCs.clarity.text', 'clear on polytopes') where id = 'r1'").run();
    expect(row('r1')).not.toBe(before);
    expect(found('polytopes')).toEqual(['w1']);
    expect(found('lattices')).toEqual([]);
    // A reply added to an annotation, and a paper note edited.
    db.prepare(`update record set data = json_set(data, '$.replies', json('[{"body":"a reply about wavelets"}]')) where id = 'a1'`).run();
    expect(found('wavelets')).toEqual(['w3']);
    db.prepare("update record set data = json_set(data, '$.body', 'now about tilings') where id = 'n1'").run();
    expect(found('sieves')).toEqual([]);
    expect(found('tilings')).toEqual(['w2']);
    // Trash and back.
    db.prepare("update record set deleted_at = '2026-02-01' where id = 'n1'").run();
    expect(found('tilings')).toEqual([]);
    db.prepare("update record set deleted_at = null where id = 'n1'").run();
    expect(found('tilings')).toEqual(['w2']);
    db.close();
  });

  it('migrations 4 and 5: a paper in Trash leaves the search index, and every live paper gets its row mapping (reviews M2-02, M3-01)', async () => {
    const db = openDatabase(path.join(t.dir, 'w.db'));
    await migrate(db, WORKSPACE_MIGRATIONS.slice(0, 3));
    const rec = db.prepare(`insert into record(id, type, workspace_id, owner_id, op_id, device_id, created_at, changed_at, deleted_at, data)
      values (?, 'work', 'ws', 'me', ?, 'dev', '2026-01-01', '2026-01-01', ?, '{}')`);
    const fts = db.prepare("insert into work_fts(work_id, title, authors, abstract, venue, keys, fulltext) values (?, ?, '', '', '', '', ?)");
    rec.run('live', 'op1', null);
    rec.run('trashed', 'op2', '2026-01-02');
    fts.run('live', 'Live paper', 'body word glimmerstone');
    fts.run('trashed', 'Trashed paper', 'body word glimmerstone and duskwillow');
    // An extra, older row of the live paper (not expected, but possible from earlier versions): the newest stays.
    fts.run('live', 'Live paper, older row', 'stale');
    await migrate(db, WORKSPACE_MIGRATIONS, { backupDir: path.join(t.dir, 'b') });
    const match = (w: string) => (db.prepare('select work_id id from work_fts where work_fts match ?').all(w) as { id: string }[]).map((r) => r.id);
    // The trashed paper is gone; of the live paper's two rows, the newer (written last) is kept.
    expect(match('duskwillow')).toEqual([]);
    expect(match('glimmerstone')).toEqual([]);
    expect(match('stale')).toEqual(['live']);
    expect(db.prepare('select work_id, row from work_fts_row').all()).toEqual([{ work_id: 'live', row: (db.prepare("select max(rowid) r from work_fts").get() as { r: number }).r }]);
    expect((db.prepare('select count(*) n from work_fts').get() as { n: number }).n).toBe(1);
    db.close();
  });

  it('is idempotent and creates the app catalog', async () => {
    const db = openDatabase(path.join(t.dir, 'a.db'));
    await migrate(db, APP_MIGRATIONS);
    expect(await migrate(db, APP_MIGRATIONS)).toEqual({ from: 1, to: 1, backup: null });
    db.close();
  });

  it('backs up an existing database before changing it, and the copy is consistent', async () => {
    const file = path.join(t.dir, 'w.db');
    const db = openDatabase(file);
    await migrate(db, WORKSPACE_MIGRATIONS.slice(0, 1));
    db.prepare("insert into meta values ('k', 'v')").run();
    const steps = [...WORKSPACE_MIGRATIONS, 'create table extra(a integer) strict;'];
    const r = await migrate(db, steps, { backupDir: path.join(t.dir, 'backups'), label: 'w' });
    expect(r.from).toBe(1);
    expect(r.backup).not.toBeNull();
    const copy = new DatabaseSync(r.backup!, { readOnly: true });
    expect(schemaVersion(copy)).toBe(1);
    expect(copy.prepare("select value from meta where key = 'k'").get()).toEqual({ value: 'v' });
    copy.close();
    db.close();
  });

  it('leaves the database at the previous version when a step fails', async () => {
    const db = openDatabase(path.join(t.dir, 'w.db'));
    await migrate(db, WORKSPACE_MIGRATIONS);
    const bad = [...WORKSPACE_MIGRATIONS, 'create table ok1(a integer); create table record(x integer);'];
    await expect(migrate(db, bad)).rejects.toMatchObject({ name: 'Error', step: WORKSPACE_MIGRATIONS.length + 1, backup: null });
    await expect(migrate(db, bad, { backupDir: path.join(t.dir, 'b') })).rejects.toBeInstanceOf(MigrationError);
    expect(schemaVersion(db)).toBe(WORKSPACE_MIGRATIONS.length);
    expect(db.prepare("select name from sqlite_master where name = 'ok1'").get()).toBeUndefined();
    db.close();
  });

  it('refuses a database whose schema is newer than the application knows', async () => {
    const db = openDatabase(path.join(t.dir, 'w.db'));
    db.exec(`pragma user_version = ${WORKSPACE_MIGRATIONS.length + 3}`);
    await expect(migrate(db, WORKSPACE_MIGRATIONS)).rejects.toBeInstanceOf(NewerSchemaError);
    db.close();
    expect(fs.existsSync(path.join(t.dir, 'w.db'))).toBe(true);
  });
});
