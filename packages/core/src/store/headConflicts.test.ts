import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { openDatabase, type Db } from '../db/sqlite';
import { tempDir } from '../testing';
import { RecordStore } from './records';
import { SyncStore } from './syncStore';

/**
 * The conflicts a folder group's link finds between a record's heads, and only those, are settled by the heads
 * (R6-4c-01, R6-4d-02): a conflict from a change refused as out of date, or merged under one still to be sent, stays
 * the person's to decide. Called directly, so that neither branch depends on which head a folder shows.
 */
let t: ReturnType<typeof tempDir>;
let db: Db;
let records: RecordStore;
let store: SyncStore;
beforeEach(async () => {
  t = tempDir('rb-heads-');
  db = openDatabase(path.join(t.dir, 'w.db'));
  await migrate(db, WORKSPACE_MIGRATIONS);
  records = new RecordStore(db, { workspaceId: 'ws-g', deviceId: 'dev-1', synchronized: true });
  store = new SyncStore(db, records, { workspaceId: 'ws-g', memberId: 'mem-1' });
});
afterEach(() => { db.close(); t.cleanup(); });

const view = (id: string, title: string) => ({ kind: 'work' as const, id, projectId: null, version: 1, deleted: false, body: { title } });
const heads = (field: string, mine: string, theirs: string) => [{ field, base: 'Before', mine, theirs }];
/** A conflict recorded as a refused change is: by the store's other paths, never by `noteHeads`. */
const refused = (id: string, mine: string, theirs: string) => Number(db.prepare("insert into sync_conflict(record_id, field, base, mine, theirs, at) values (?, 'title', '[\"Before\"]', ?, ?, '2026-12-30T00:00:00Z')").run(id, JSON.stringify([mine]), JSON.stringify([theirs])).lastInsertRowid);
const open = () => store.conflicts().map((c) => [c.recordId, c.mine]);
const listed = () => JSON.parse((db.prepare("select value from meta where key = 'folder-head-conflicts'").get() as { value: string } | undefined)?.value ?? '[]') as number[];

describe('the conflicts a record\u2019s heads settle (R6-4d-02)', () => {
  it('a refused change\u2019s conflict stays when head conflicts are noted again and when the heads become one', () => {
    store.applyPage([view('work_0001', 'Shown')], 'c1');
    const mine = refused('work_0001', 'My refused title', 'Shown');
    // Heads found: their conflict is noted beside it.
    store.noteHeads({ open: new Map([['work_0001', heads('title', 'My head', 'Shown')]]), settled: new Set() });
    expect(open()).toEqual([['work_0001', 'My refused title'], ['work_0001', 'My head']]);
    expect(listed()).toHaveLength(1);
    // Found again, otherwise: the head conflict is replaced; the refused change's stays (the open branch).
    store.noteHeads({ open: new Map([['work_0001', heads('title', 'My other head', 'Shown')]]), settled: new Set() });
    expect(open()).toEqual([['work_0001', 'My refused title'], ['work_0001', 'My other head']]);
    expect(listed()).toHaveLength(1);
    // The heads become one: the head conflict is settled; the refused change's stays (the settled branch).
    store.noteHeads({ open: new Map(), settled: new Set(['work_0001']) });
    expect(open()).toEqual([['work_0001', 'My refused title']]);
    expect(listed()).toEqual([]);
    // Only the person decides it.
    store.resolveConflict(mine);
    expect(open()).toEqual([]);
  });

  it('the list keeps only open head conflicts: none after a decision, none of a record erased', () => {
    store.applyPage([view('work_0001', 'Shown'), view('work_0002', 'Also shown')], 'c1');
    store.noteHeads({ open: new Map([['work_0001', heads('title', 'Mine', 'Shown')], ['work_0002', heads('title', 'Mine too', 'Also shown')]]), settled: new Set() });
    expect(listed()).toHaveLength(2);
    const [first] = store.conflicts();
    store.resolveConflict(first!.id);
    records.erase(['work_0002']);
    // Pruned at the next note, whatever it is about.
    store.noteHeads({ open: new Map(), settled: new Set(['work_0003']) });
    expect(listed()).toEqual([]);
    expect(open()).toEqual([]);
  });
});
