import path from 'node:path';
import { openDatabase, transaction, type Db } from '../db/sqlite';
import { migrate, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { tempDir } from '../testing';
import { RecordCache } from './recordCache';
import { RecordStore } from './records';

let t: ReturnType<typeof tempDir>;
let db: Db;
let cache: RecordCache;
let store: RecordStore;
beforeEach(async () => {
  t = tempDir();
  db = openDatabase(path.join(t.dir, 'w.db'));
  await migrate(db, WORKSPACE_MIGRATIONS);
  cache = new RecordCache();
  store = new RecordStore(db, { workspaceId: 'ws', deviceId: 'd', synchronized: false, onWrite: (type, id) => cache.touched(type, id) });
});
afterEach(() => { db.close(); t.cleanup(); });

const list = () => cache.list<{ n: number }>('x', (ty) => store.listData(ty), (id) => store.get(id, { includeDeleted: true }));

describe('RecordCache (review M1-07)', () => {
  it('keeps unchanged records and lists by identity, and re-reads only what a write touched', () => {
    const a = store.put('x', { n: 1 }, { ownerId: 'o' });
    store.put('x', { n: 2 }, { ownerId: 'o' });
    const first = list();
    expect(first.map((r) => r.n)).toEqual([1, 2]);
    expect(list()).toBe(first);
    store.put('x', { n: 10 }, { id: a.meta.id, ownerId: 'o' });
    const second = list();
    expect(second).not.toBe(first);
    expect(second.map((r) => r.n)).toEqual([10, 2]);
    expect(second[1]).toBe(first[1]);
    store.remove(a.meta.id);
    expect(list().map((r) => r.n)).toEqual([2]);
    store.restore(a.meta.id);
    expect(list().map((r) => r.n)).toEqual([10, 2]);
  });

  it('freezes what it returns, so no caller can change an earlier projection', () => {
    store.put('x', { n: 1 }, { ownerId: 'o' });
    const l = list() as { n: number }[];
    expect(() => { l[0]!.n = 5; }).toThrow(TypeError);
    expect(() => l.push({ n: 3 })).toThrow(TypeError);
  });

  it('forgets writes that a rolled-back transaction made, even if it listed them inside the transaction', () => {
    store.put('x', { n: 1 }, { ownerId: 'o' });
    expect(list()).toHaveLength(1);
    cache.beginTransaction();
    try {
      transaction(db, () => {
        store.put('x', { n: 2 }, { ownerId: 'o' });
        expect(list()).toHaveLength(2);
        throw new Error('fails after a write');
      });
    } catch {
      cache.rollback();
    }
    expect(list().map((r) => r.n)).toEqual([1]);
  });

  it('keeps identifier order when an older record is restored', () => {
    const a = store.put('x', { n: 1 }, { ownerId: 'o' });
    store.put('x', { n: 2 }, { ownerId: 'o' });
    store.remove(a.meta.id);
    expect(list().map((r) => r.n)).toEqual([2]);
    store.restore(a.meta.id);
    expect(list().map((r) => r.n)).toEqual([1, 2]);
  });
});
