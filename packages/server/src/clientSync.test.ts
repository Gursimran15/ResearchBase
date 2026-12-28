import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deferDependents, planPush, readAnswer, takePulled, type LocalRecord, type PushPlan, type QueuedChange, type ServerAnswer, type ServerView, type SyncKind } from '@researchbase/domain/sync/client';
import type { FieldConflict } from '@researchbase/domain/sync/merge';
import { SqliteDb } from './node/sqliteDb';
import { records, type PushOp, type Records } from './records';
import { migrate } from './schema';
import type { Auth } from './sessions';

/**
 * The client's rules (`packages/domain/src/sync/client.ts`) against the real record service: two or three people,
 * each with a store in memory that uses only those rules, change the same records while apart and synchronize
 * (V02_PLAN increments 4 and 9; TC-SYN-01 to TC-SYN-04 at the level of rules). The desktop's store is tested on its own.
 */

let dir: string;
let db: SqliteDb;
let clock = Date.parse('2026-12-18T10:00:00.000Z');
const now = () => new Date((clock += 1000)).toISOString();
let service: Records;
const WS = 'ws_client_sync';

class Client {
  readonly store = new Map<string, LocalRecord>();
  queue: QueuedChange[] = [];
  /** Changes refused, or held because the record was deleted there: kept, not sent. */
  held: QueuedChange[] = [];
  /** Operations not answered yet: sent again as they are, before anything else. */
  sent: PushPlan | null = null;
  readonly quarantine: { opId: string; reason: string }[] = [];
  readonly conflicts: FieldConflict[] = [];
  private seq = 0;
  private cursor: string | null = null;
  pages = 0;
  /** Answers lost on the way back, for the next push only. */
  loseAnswers = false;

  constructor(readonly name: string, readonly auth: Auth) {}

  private queueChange(recordId: string) {
    this.seq++;
    this.queue.push({ seq: this.seq, opId: `op_${this.name}_${String(this.seq).padStart(6, '0')}`, recordId });
  }

  put(kind: SyncKind, id: string, data: Record<string, unknown>) {
    const r = this.store.get(id);
    this.store.set(id, r ? { ...r, data: { ...r.data, ...data }, deleted: false } : { id, kind, data: { id, ...data }, deleted: false, serverVersion: null, base: null, baseDeleted: false });
    this.queueChange(id);
  }

  remove(id: string) {
    this.store.set(id, { ...this.store.get(id)!, deleted: true });
    this.queueChange(id);
  }

  /** The person brings back a record deleted on the server while it was changed here. */
  restoreThere(id: string) {
    this.store.set(id, { ...this.store.get(id)!, deletedThere: false });
    this.hold([], id, true);
    this.queueChange(id);
  }

  /** Moves changes out of the queue to the held ones; `drop` forgets what was held of the record. */
  private hold(seqs: number[], recordId: string, drop = false) {
    this.held = [...this.held.filter((q) => !drop || q.recordId !== recordId), ...this.queue.filter((q) => seqs.includes(q.seq))];
    this.queue = this.queue.filter((q) => !seqs.includes(q.seq));
  }

  get(id: string) {
    return this.store.get(id) ?? null;
  }

  async push(): Promise<ServerAnswer[]> {
    if (!this.sent) {
      const plan = planPush(this.queue, (id) => this.get(id));
      this.queue = this.queue.filter((q) => !plan.settled.includes(q.seq));
      for (const h of [...plan.held, ...plan.unsendable]) this.hold(h.changes, h.recordId);
      if (!plan.ops.length) return [];
      this.sent = plan;
    }
    const plan = this.sent;
    const { answers } = await service.push(this.auth, WS, plan.ops as PushOp[]);
    if (this.loseAnswers) {
      this.loseAnswers = false;
      return [];
    }
    this.sent = null;
    const again: PushPlan['ops'] = [];
    for (const answer of deferDependents(plan.ops, answers as ServerAnswer[])) {
      const op = plan.ops.find((o) => o.opId === answer.opId)!;
      let covered = plan.covers[op.opId]!;
      const local = this.get(op.id)!;
      const out = readAnswer(answer, op, local);
      if (out.kind === 'later') {
        again.push(op);
        continue;
      }
      if (out.kind === 'quarantined') {
        this.hold(covered, op.id);
        this.quarantine.push({ opId: op.opId, reason: out.reason });
        continue;
      }
      if (out.kind === 'deleted-there') {
        this.store.set(op.id, { ...local, data: out.data, serverVersion: out.serverVersion, base: out.base, baseDeleted: true, deletedThere: true });
        this.conflicts.push(...out.conflicts);
        this.hold(this.queue.filter((q) => q.recordId === op.id).map((q) => q.seq), op.id);
        continue;
      }
      if (out.kind === 'rebased' && op.place) covered = covered.filter((s) => this.queue.find((q) => q.seq === s)?.recordId !== op.place!.id);
      this.queue = this.queue.filter((q) => !covered.includes(q.seq));
      if (out.kind === 'agreed') {
        this.store.set(op.id, { ...local, serverVersion: out.serverVersion, base: out.base, baseDeleted: out.baseDeleted });
        if (out.place) this.store.set(out.place.id, { ...this.get(out.place.id)!, serverVersion: out.place.serverVersion, base: out.place.base });
        if (out.pending && !this.queue.some((q) => q.recordId === op.id)) this.queueChange(op.id);
      } else {
        this.store.set(op.id, { ...local, data: out.data, deleted: out.deleted, serverVersion: out.serverVersion, base: out.base, baseDeleted: out.baseDeleted });
        this.conflicts.push(...out.conflicts);
        if (out.pending) this.queueChange(op.id);
      }
    }
    if (again.length) this.sent = { ...plan, ops: again };
    return answers as ServerAnswer[];
  }

  async pull() {
    expect(this.sent, 'nothing is pulled before what was sent is answered').toBeNull();
    let more = true;
    while (more) {
      const page = await service.pull(this.auth, WS, this.cursor);
      this.pages++;
      for (const view of page.records as ServerView[]) {
        const local = this.get(view.id);
        const waiting = [...this.queue, ...this.held].some((q) => q.recordId === view.id);
        const out = takePulled(view, local, waiting);
        const done = () => {
          this.queue = this.queue.filter((q) => q.recordId !== view.id);
          this.held = this.held.filter((q) => q.recordId !== view.id);
        };
        if (out.kind === 'ignore') continue;
        if (out.kind === 'replace') {
          this.store.set(view.id, { id: view.id, kind: view.kind, data: out.data, deleted: out.deleted, serverVersion: out.serverVersion, base: out.base, baseDeleted: view.deleted });
          done();
        } else if (out.kind === 'merge') {
          this.store.set(view.id, { ...local!, data: out.data, serverVersion: out.serverVersion, base: out.base, baseDeleted: false, deletedThere: false });
          this.conflicts.push(...out.conflicts);
          if (!out.pending) done();
          else if (local!.deletedThere) {
            // Someone else restored it: ours goes again, under a new identifier (the old one may be answered).
            done();
            this.queueChange(view.id);
          }
        } else if (out.kind === 'newer-here') {
          throw new Error('no server is restored here');
        } else {
          this.store.set(view.id, { ...local!, data: out.data, serverVersion: out.serverVersion, base: out.base, baseDeleted: true, deletedThere: true });
          this.conflicts.push(...out.conflicts);
          this.hold(this.queue.filter((q) => q.recordId === view.id).map((q) => q.seq), view.id);
        }
      }
      this.cursor = page.cursor;
      more = page.more;
    }
  }

  async sync() {
    await this.push();
    if (this.sent) return;
    await this.pull();
    // A merge made while pulling, or an edit that follows a restore, is sent at once.
    if (this.queue.length) await this.push();
  }
}

async function person(name: string, role: string): Promise<Client> {
  await db.run('INSERT INTO account (id, issuer, subject, email, name, created_at, email_verified) VALUES (?, ?, ?, ?, ?, ?, 1)', [`acct_${name}`, 'https://idp.example', name, `${name}@example.org`, name, now()]);
  await db.run('INSERT INTO device (id, account_id, name, created_at) VALUES (?, ?, ?, ?)', [`dev_${name}`, `acct_${name}`, name, now()]);
  await db.run('INSERT INTO workspace_member (id, workspace_id, account_id, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?)', [`mem_${name}`, WS, `acct_${name}`, role, 'active', now()]);
  return new Client(name, { accountId: `acct_${name}`, deviceId: `dev_${name}`, sessionId: `ses_${name}` });
}

let ada: Client;
let ben: Client;
let cyd: Client;
const P = 'proj_group_cs';
const serverRow = async (id: string) => (await db.all<{ version: number; deleted: number; body: string }>('SELECT version, deleted, body FROM sync_record WHERE id = ?', [id]))[0]!;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-client-sync-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  await migrate(db, now);
  await db.run('INSERT INTO workspace (id, name, created_at) VALUES (?, ?, ?)', [WS, 'Lab', now()]);
  ada = await person('ada', 'owner');
  ben = await person('ben', 'researcher');
  cyd = await person('cyd', 'viewer');
  await db.run('INSERT INTO project (id, workspace_id, name, owner_member_id, visibility, selected, overrides, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [P, WS, 'Group', 'mem_ada', 'group', '[]', '{}', now()]);
  service = records(db, now);
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Ben adds a paper to the group project; everyone pulls it. */
async function shared(id = 'work_shared_01') {
  ben.put('work', id, { title: 'Shared paper', year: 2020, tags: ['ben-local-tag'] });
  ben.put('membership', `${id}_in`, { workId: id, projectId: P, collectionId: null });
  await ben.sync();
  await ada.sync();
  await cyd.sync();
  return id;
}

describe('client rules against the record service', () => {
  it('a paper and its place reach the others; device-only fields stay on the device', async () => {
    const id = await shared();
    expect(ben.queue).toEqual([]);
    expect(ada.get(id)).toMatchObject({ serverVersion: 1, data: { title: 'Shared paper', year: 2020 } });
    expect(ada.get(id)!.data.tags).toBeUndefined();
    expect(ada.get(`${id}_in`)).toMatchObject({ kind: 'membership', data: { workId: id, projectId: P } });
    expect(JSON.parse((await serverRow(id)).body)).toEqual({ title: 'Shared paper', year: 2020 });
  });

  it('edits of different fields made apart both survive, on every device and on the server', async () => {
    const id = await shared();
    ada.put('work', id, { year: 2021 });
    ben.put('work', id, { title: 'Renamed by Ben' });
    await ben.sync();
    await ada.sync();
    await ben.sync();
    for (const c of [ada, ben]) expect(c.get(id)!.data).toMatchObject({ title: 'Renamed by Ben', year: 2021 });
    expect(JSON.parse((await serverRow(id)).body)).toMatchObject({ title: 'Renamed by Ben', year: 2021 });
    expect(ada.conflicts).toEqual([]);
    expect([ada.queue, ben.queue]).toEqual([[], []]);
  });

  it('a pull that arrives while a change waits merges into it, and the change is then sent', async () => {
    const id = await shared();
    ada.put('work', id, { title: 'Ada offline' });
    ben.put('work', id, { year: 2030 });
    await ben.sync();
    // Ada pulls before she pushes (a pull started first, or a push answered "retry").
    await ada.pull();
    expect(ada.get(id)!.data).toMatchObject({ title: 'Ada offline', year: 2030 });
    expect(ada.queue).toHaveLength(1);
    await ada.push();
    expect(JSON.parse((await serverRow(id)).body)).toMatchObject({ title: 'Ada offline', year: 2030 });
    await ben.sync();
    expect(ben.get(id)!.data).toMatchObject({ title: 'Ada offline', year: 2030 });
  });

  it('the same field changed apart keeps the server\u2019s value and reports the other, which is never silently lost', async () => {
    const id = await shared();
    ada.put('work', id, { title: 'Ada\u2019s title' });
    ben.put('work', id, { title: 'Ben\u2019s title' });
    await ben.sync();
    await ada.sync();
    expect(ada.get(id)!.data.title).toBe('Ben\u2019s title');
    expect(ada.conflicts).toEqual([{ field: 'title', base: 'Shared paper', mine: 'Ada\u2019s title', theirs: 'Ben\u2019s title' }]);
    expect(JSON.parse((await serverRow(id)).body).title).toBe('Ben\u2019s title');
  });

  it('an edit made apart never brings back a paper deleted meanwhile; it is kept and marked', async () => {
    const id = await shared();
    ben.put('work', id, { title: 'Edited offline' });
    ada.remove(id);
    await ada.sync();
    await ben.sync();
    expect(await serverRow(id)).toMatchObject({ deleted: 1 });
    expect(ben.get(id)).toMatchObject({ deletedThere: true, data: { title: 'Edited offline' } });
    expect(ben.queue).toEqual([]);
  });

  it('a change whose answer was lost is sent again as the same operation and has one effect', async () => {
    const id = await shared();
    ben.put('work', id, { year: 1999 });
    ben.loseAnswers = true;
    await ben.push();
    expect(ben.queue).toHaveLength(1);
    const answers = await ben.push();
    expect(answers.map((a) => a.status)).toEqual(['duplicate']);
    expect(await serverRow(id)).toMatchObject({ version: 2 });
    expect(ben.get(id)).toMatchObject({ serverVersion: 2 });
  });

  it('several changes made apart to one record go as one operation', async () => {
    const id = await shared();
    for (const y of [2001, 2002, 2003]) ben.put('work', id, { year: y });
    const answers = await ben.push();
    expect(answers).toHaveLength(1);
    expect(await serverRow(id)).toMatchObject({ version: 2 });
    expect(ben.queue).toEqual([]);
  });

  it('a refused change is kept aside with its reason and not sent again by itself', async () => {
    const id = await shared();
    cyd.put('work', id, { title: 'A viewer tries' });
    await cyd.sync();
    expect(cyd.quarantine).toEqual([{ opId: expect.stringMatching(/^op_cyd_/), reason: expect.any(String) }]);
    expect(cyd.queue).toEqual([]);
    expect(JSON.parse((await serverRow(id)).body).title).toBe('Shared paper');
    // The viewer's own copy still holds the text typed; nothing is lost.
    expect(cyd.get(id)!.data.title).toBe('A viewer tries');
  });

  it('a deletion made on both sides is settled, whether it is pulled or answered', async () => {
    for (const [i, first] of (['pull', 'push'] as const).entries()) {
      const id = await shared(`work_both_000${i}`);
      ada.remove(id);
      await ada.sync();
      ben.remove(id);
      await ben[first]();
      await ben.sync();
      expect(ben.get(id)).toMatchObject({ deleted: true, baseDeleted: true });
      expect([ben.queue, ben.held]).toEqual([[], []]);
      expect(await serverRow(id)).toMatchObject({ deleted: 1, version: 2 });
    }
  });

  it('a deletion and a restore travel', async () => {
    const id = await shared();
    ada.remove(id);
    await ada.sync();
    await ben.sync();
    expect(ben.get(id)).toMatchObject({ deleted: true, baseDeleted: true });
    ada.put('work', id, {});
    await ada.sync();
    expect(await serverRow(id)).toMatchObject({ deleted: 0 });
    await ben.sync();
    expect(ben.get(id)).toMatchObject({ deleted: false, data: { title: 'Shared paper' } });
  });
});

/** The scenarios of review M21, each of which failed under the rules it reviewed. */
describe('client rules after review M21', () => {
  const body = async (id: string) => JSON.parse((await serverRow(id)).body) as Record<string, unknown>;

  it('M21-01: an edit never revives a deletion when the pull comes first, nor when the marked record is edited again', async () => {
    const id = await shared();
    ben.put('work', id, { title: 'Edited offline' });
    ada.remove(id);
    await ada.sync();
    await ben.pull();
    await ben.push();
    expect(await serverRow(id)).toMatchObject({ deleted: 1 });
    ben.put('work', id, { year: 2031 });
    await ben.sync();
    expect(await serverRow(id)).toMatchObject({ deleted: 1 });
    expect(ben.get(id)).toMatchObject({ deleted: false, data: { title: 'Edited offline', year: 2031 } });
    // Brought back by his decision, with what he wrote.
    ben.restoreThere(id);
    await ben.sync();
    await ben.sync();
    expect(await serverRow(id)).toMatchObject({ deleted: 0 });
    expect(await body(id)).toMatchObject({ title: 'Edited offline', year: 2031 });
    expect([ben.queue, ben.held]).toEqual([[], []]);
  });

  it('M21-01: an edit kept after a deletion goes by itself once someone else restores the record', async () => {
    const id = await shared();
    ben.put('work', id, { title: 'Edited offline' });
    ada.remove(id);
    await ada.sync();
    await ben.sync();
    ada.put('work', id, { year: 2040 });
    await ada.sync();
    await ada.sync();
    await ben.sync();
    expect(ben.get(id)!.data).toMatchObject({ title: 'Edited offline', year: 2040 });
    expect(ben.get(id)!.deletedThere).toBe(false);
    expect(JSON.parse((await serverRow(id)).body)).toMatchObject({ title: 'Edited offline', year: 2040 });
    expect([ben.queue, ben.held, ben.quarantine]).toEqual([[], [], []]);
  });

  it('folders wait for their parents and places for their folders, in one push; a place moved apart on both sides reports it', async () => {
    const id = await shared();
    // Queued with the child and the place first.
    ben.put('collection', 'folder_child_1', { name: 'Child', parentId: 'folder_parent_1', projectId: P });
    ben.put('work', 'work_in_folder', { title: 'Filed' });
    ben.put('membership', 'place_in_fold_1', { workId: 'work_in_folder', projectId: P, collectionId: 'folder_child_1' });
    ben.put('collection', 'folder_parent_1', { name: 'Parent', parentId: null, projectId: P });
    for (let i = 0; i < 4 && ben.queue.length; i++) await ben.sync();
    expect([ben.queue, ben.quarantine]).toEqual([[], []]);
    await ada.sync();
    expect(ada.get('place_in_fold_1')!.data.collectionId).toBe('folder_child_1');
    ada.put('membership', `${id}_in`, { collectionId: 'folder_child_1' });
    ben.put('membership', `${id}_in`, { collectionId: 'folder_parent_1' });
    await ada.sync();
    await ben.sync();
    expect(ben.conflicts).toEqual([{ field: 'collectionId', base: null, mine: 'folder_parent_1', theirs: 'folder_child_1' }]);
    expect(ben.get(`${id}_in`)!.data.collectionId).toBe('folder_child_1');
  });

  it('more records than one push and one page hold arrive complete', async () => {
    for (let i = 0; i < 260; i++) {
      ben.put('work', `work_many_${i}`, { title: `Paper ${i}` });
      ben.put('membership', `place_many_${i}`, { workId: `work_many_${i}`, projectId: P, collectionId: null });
    }
    await ben.sync();
    expect(ben.queue).toEqual([]);
    await ada.sync();
    expect(ada.pages).toBeGreaterThan(1);
    expect([...ada.store.values()].filter((r) => r.kind === 'work')).toHaveLength(260);
    expect([...ada.store.values()].filter((r) => r.kind === 'membership')).toHaveLength(260);
  });

  it('M21-02: a conflict whose answer was lost is merged, not refused', async () => {
    const id = await shared();
    ben.put('work', id, { year: 2021 });
    await ben.sync();
    ada.put('work', id, { title: 'Renamed by Ada' });
    ada.loseAnswers = true;
    await ada.sync();
    await ada.sync();
    expect(ada.quarantine).toEqual([]);
    expect(await body(id)).toMatchObject({ title: 'Renamed by Ada', year: 2021 });
  });

  it('M21-02: a change made after a lost answer wins over one\u2019s own earlier one, without a conflict', async () => {
    const id = await shared();
    ben.put('work', id, { year: 1999 });
    ben.loseAnswers = true;
    await ben.push();
    ben.put('work', id, { year: 2000 });
    await ben.sync();
    await ben.sync();
    expect(ben.conflicts).toEqual([]);
    expect(await body(id)).toMatchObject({ year: 2000 });
    expect(ben.get(id)!.data.year).toBe(2000);
  });

  it('M21-02: a new paper whose answer was lost, and whose place moved meanwhile, is accepted and then moved', async () => {
    ben.put('collection', 'folder_methods', { name: 'Methods', parentId: null, projectId: P });
    await ben.sync();
    ben.put('work', 'work_new_0001', { title: 'New' });
    ben.put('membership', 'place_new_001', { workId: 'work_new_0001', projectId: P, collectionId: null });
    ben.loseAnswers = true;
    await ben.push();
    ben.put('membership', 'place_new_001', { collectionId: 'folder_methods' });
    await ben.sync();
    await ben.sync();
    expect(ben.quarantine).toEqual([]);
    expect(await body('place_new_001')).toMatchObject({ collectionId: 'folder_methods' });
    expect(ben.queue).toEqual([]);
  });

  it('M21-03: a record restored with a change brings the change too', async () => {
    const id = await shared();
    ada.remove(id);
    await ada.sync();
    ada.put('work', id, { title: 'Restored and renamed' });
    await ada.sync();
    await ada.sync();
    expect(await serverRow(id)).toMatchObject({ deleted: 0 });
    expect((await body(id)).title).toBe('Restored and renamed');
    await ben.sync();
    ben.put('work', id, { year: 2022 });
    await ben.sync();
    await ada.sync();
    expect(ada.get(id)!.data).toMatchObject({ title: 'Restored and renamed', year: 2022 });
  });

  it('M21-04: a refused change keeps its text when others change the record later', async () => {
    const id = await shared();
    cyd.put('work', id, { title: 'A viewer tries' });
    await cyd.sync();
    ben.put('work', id, { year: 2024 });
    await ben.sync();
    await cyd.sync();
    expect(cyd.get(id)!.data).toMatchObject({ title: 'A viewer tries', year: 2024 });
    expect(cyd.quarantine).toHaveLength(1);
  });

  it('M21-05: a field this version does not know survives its edits and its merges', async () => {
    const id = await shared();
    const newer = await service.push(ada.auth, WS, [{ opId: 'op_newer_client_1', action: 'edit', kind: 'work', id, baseVersion: 1, body: { title: 'Shared paper', year: 2020, publisher: 'Synthetic Press' } }]);
    expect(newer.answers[0]).toMatchObject({ status: 'accepted' });
    // Ben merges over it, then edits what he pulled.
    ben.put('work', id, { title: 'Typo corrected' });
    await ben.sync();
    ben.put('work', id, { year: 2025 });
    await ben.sync();
    expect(await body(id)).toEqual({ title: 'Typo corrected', year: 2025, publisher: 'Synthetic Press' });
  });

  it('two folder moves that make a circle: the second is kept aside, not sent for ever', async () => {
    for (const f of ['folder_aaaaaa', 'folder_bbbbbb']) ada.put('collection', f, { name: f, parentId: null, projectId: P });
    await ada.sync();
    await ben.sync();
    ada.put('collection', 'folder_aaaaaa', { parentId: 'folder_bbbbbb' });
    ben.put('collection', 'folder_bbbbbb', { parentId: 'folder_aaaaaa' });
    await ada.sync();
    for (let i = 0; i < 3; i++) await ben.sync();
    expect(ben.queue).toEqual([]);
    expect(ben.quarantine).toHaveLength(1);
    expect(await body('folder_bbbbbb')).toMatchObject({ parentId: null });
  });
});
