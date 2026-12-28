import path from 'node:path';
import { openDatabase, transaction, type Db } from '../db/sqlite';
import { migrate, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { UUID_V7 } from '../ids';
import { tempDir } from '../testing';
import { RecordStore } from './records';

let t: ReturnType<typeof tempDir>;
let db: Db;
beforeEach(async () => { t = tempDir(); db = openDatabase(path.join(t.dir, 'w.db')); await migrate(db, WORKSPACE_MIGRATIONS); });
afterEach(() => { db.close(); t.cleanup(); });

const personal = () => new RecordStore(db, { workspaceId: 'ws-p', deviceId: 'dev-1', synchronized: false });
const group = () => new RecordStore(db, { workspaceId: 'ws-g', deviceId: 'dev-1', synchronized: true });

describe('RecordStore', () => {
  it('creates records with the common fields and a UUIDv7 identifier', () => {
    const r = personal().put('work', { title: 'A' }, { ownerId: 'u1' });
    expect(r.meta.id).toMatch(UUID_V7);
    expect(r.meta).toMatchObject({ type: 'work', workspaceId: 'ws-p', ownerId: 'u1', visibility: 'private', rev: 1, baseRev: null, deviceId: 'dev-1', deletedAt: null, origin: 'user' });
    expect(r.meta.opId).toMatch(UUID_V7);
    expect(r.data).toEqual({ title: 'A' });
  });

  it('gives every change a new operation ID and advances the local revision', () => {
    const s = personal();
    const a = s.put('work', { title: 'A' }, { ownerId: 'u1' });
    const b = s.put('work', { title: 'B' }, { id: a.meta.id, ownerId: 'u1' });
    expect(b.meta.rev).toBe(2);
    expect(b.meta.baseRev).toBe(1);
    expect(b.meta.opId).not.toBe(a.meta.opId);
    expect(b.meta.createdAt).toBe(a.meta.createdAt);
    expect(s.get<{ title: string }>(a.meta.id)!.data.title).toBe('B');
  });

  it('refuses to change the type of an existing record', () => {
    const s = personal();
    const a = s.put('work', { title: 'A' }, { ownerId: 'u1' });
    expect(() => s.put('tag', { name: 'x' }, { id: a.meta.id, ownerId: 'u1' })).toThrow(/has type work/);
  });

  it('deletes by tombstone and restores', () => {
    const s = personal();
    const a = s.put('work', { title: 'A' }, { ownerId: 'u1' });
    expect(s.remove(a.meta.id)).toBe(true);
    expect(s.remove(a.meta.id)).toBe(false);
    expect(s.get(a.meta.id)).toBeNull();
    expect(s.get(a.meta.id, { includeDeleted: true })!.meta.deletedAt).not.toBeNull();
    expect(s.count('work')).toBe(0);
    expect(s.restore(a.meta.id)).toBe(true);
    expect(s.get(a.meta.id)!.meta.deletedAt).toBeNull();
    expect(s.count('work')).toBe(1);
  });

  it('never queues personal changes for synchronization', () => {
    const s = personal();
    const a = s.put('work', { title: 'A' }, { ownerId: 'u1' });
    s.remove(a.meta.id);
    expect(s.pendingOutbox()).toEqual([]);
  });

  it('queues each change of a group workspace in the same transaction', () => {
    const s = group();
    const a = s.put('work', { title: 'A' }, { ownerId: 'u1', visibility: 'group' });
    s.remove(a.meta.id);
    const ops = s.pendingOutbox();
    expect(ops.map((o) => o.kind)).toEqual(['put', 'delete']);
    expect(ops.every((o) => o.recordId === a.meta.id)).toBe(true);
    expect(ops[1]!.opId).toBe(s.get(a.meta.id, { includeDeleted: true })!.meta.opId);
  });

  it('rolls back the record and its queued operation together', () => {
    const s = group();
    expect(() => transaction(db, () => { s.put('work', { title: 'A' }, { ownerId: 'u1' }); throw new Error('crash'); })).toThrow('crash');
    expect(s.count('work')).toBe(0);
    expect(s.pendingOutbox()).toEqual([]);
  });

  it('rejects invalid visibility at the database', () => {
    expect(() => personal().put('work', {}, { ownerId: 'u1', visibility: 'world' as never })).toThrow();
  });
});
