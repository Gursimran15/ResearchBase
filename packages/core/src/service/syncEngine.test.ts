import path from 'node:path';
import type { PushOp } from '@researchbase/domain/sync/client';
import { migrate, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { openDatabase, type Db } from '../db/sqlite';
import { gatewayTransport, syncRoute, type SyncReply, type SyncTransport } from '../net/syncRoute';
import { Gateway } from '../net/gateway';
import { RecordStore } from '../store/records';
import { SyncStore } from '../store/syncStore';
import { tempDir } from '../testing';
import { readAnswers, readPage, SyncEngine } from './syncEngine';

/** The engine with answers made by hand; the exchange with the real server is in `packages/server/src/desktopSync.test.ts`. */
let t: ReturnType<typeof tempDir>;
let db: Db;
let records: RecordStore;
let store: SyncStore;
beforeEach(async () => {
  t = tempDir();
  db = openDatabase(path.join(t.dir, 'w.db'));
  await migrate(db, WORKSPACE_MIGRATIONS);
  records = new RecordStore(db, { workspaceId: 'ws-g', deviceId: 'dev-1', synchronized: true });
  store = new SyncStore(db, records, { workspaceId: 'ws-g', memberId: 'mem-1' });
});
afterEach(() => { db.close(); t.cleanup(); });

const answer = (status: number, json: unknown, retryAfterMs: number | null = null): SyncReply => ({ kind: 'answer', status, contentType: 'application/json', json, retryAfterMs });
const page = (over: object = {}) => ({ records: [], cursor: 'cursor-1', more: false, ...over });
const view = (over: object = {}) => ({ kind: 'work', id: 'work_0001', projectId: null, version: 1, deleted: false, body: { title: 'A' }, ...over });
function engine(reply: (method: string, path: string, body: unknown) => SyncReply): { run: () => ReturnType<SyncEngine['run']>; asked: string[] } {
  const asked: string[] = [];
  const transport: SyncTransport = { send: async (method, p, body) => { asked.push(`${method} ${p}`); return reply(method, p, body); } };
  const e = new SyncEngine(store, transport, 'ws-g');
  return { run: () => e.run(), asked };
}
const paper = () => {
  records.put('work', { title: 'Mine' }, { id: 'work_0001', ownerId: 'me' });
  records.put('membership', { workId: 'work_0001', projectId: 'proj_0001', collectionId: null }, { id: 'place_0001', ownerId: 'me' });
};

describe('the sync engine', () => {
  it('takes nothing of a page it does not understand, and keeps its position', async () => {
    const bad: object[] = [
      { records: [view(), view({ id: 'work_0002', body: { title: 5 } })] }, { records: [view({ version: 0 })] }, { records: [view({ body: { title: 'A', authors: ['x'] } })] },
      { records: [view({ kind: 'membership', body: { workId: 'work_0001', collectionId: null } })] }, { cursor: '' }, { more: 'yes' }, { records: {} },
    ];
    for (const over of bad) {
      expect(await engine(() => answer(200, page(over))).run()).toMatchObject({ status: 'not-understood' });
      expect(store.cursor()).toBeNull();
      expect(records.count('work')).toBe(0);
    }
    // A page for a person in front of the server (a proxy, a sign-in portal) is not an answer either.
    expect(await engine(() => answer(200, null)).run()).toMatchObject({ status: 'not-understood' });
  });

  it('a paper that leaves with one project and is sent again for another is here in the end, in whatever order', async () => {
    const pages = [page({ records: [view()], cursor: 'c-1', more: true, scope: 1 }), page({ records: [view({ kind: 'membership', id: 'place_0002', projectId: 'proj_0002', body: { workId: 'work_0001', collectionId: null } })], cursor: 'c-2', scope: 2 })];
    await engine(() => answer(200, page({ records: [view(), view({ kind: 'membership', id: 'place_0001', projectId: 'proj_0001', body: { workId: 'work_0001', collectionId: null } })] }))).run();
    const asked: string[] = [];
    const done: unknown[] = [];
    let held = -1;
    const e = new SyncEngine(store, { send: async (_m, p) => { asked.push(p); return answer(200, pages.shift()); } }, 'ws-g', {
      applied: () => held,
      check: async (scope) => ({ apply: () => { held = scope as number; if (scope === 1) store.purge(new Set(['proj_0001']), () => true); }, after: () => done.push([scope, store.cursor()]) }),
    });
    expect(await e.run()).toMatchObject({ status: 'done', received: 2 });
    expect(records.get('work_0001')?.data).toMatchObject({ title: 'A' });
    expect(records.get('place_0001', { includeDeleted: true })).toBeNull();
    // What was applied is said with the next request, and what follows happens once it is written.
    expect(asked.map((a) => a.split('?')[1])).toEqual(['cursor=cursor-1&applied=-1', 'cursor=c-1&applied=1']);
    expect(done).toEqual([[1, 'c-1'], [2, 'c-2']]);
  });

  it('removing a project takes a refused change and its notice along, and counts a record changed twice once', async () => {
    paper();
    records.put('work', { title: 'Mine, again' }, { id: 'work_0001', ownerId: 'me' });
    records.put('collection', { name: 'Elsewhere', projectId: 'proj_0002', parentId: null }, { id: 'folder_0002', ownerId: 'me' });
    expect(await engine((method) => (method === 'POST' ? answer(413, { code: 'too-large' }) : answer(200, page()))).run()).toMatchObject({ status: 'done' });
    expect(store.held().map((h) => h.recordIds)).toEqual([['place_0001', 'work_0001'], ['folder_0002']]);
    expect(store.purge(new Set(['proj_0001']), () => false)).toEqual(new Map([['proj_0001', 2]]));
    expect(store.held().map((h) => h.recordIds)).toEqual([['folder_0002']]);
    expect(records.get('work_0001', { includeDeleted: true })).toBeNull();
  });

  it('M25-05: asked not to send, it only asks what is new; a call that wants to send is not answered by that one', async () => {
    paper();
    const asked: string[] = [];
    let go!: () => void;
    const held = new Promise<void>((r) => { go = r; });
    const e = new SyncEngine(store, {
      send: async (m, _p, body) => {
        asked.push(m);
        if (asked.length === 1) await held;
        return answer(200, m === 'GET' ? page() : { answers: (body as { ops: PushOp[] }).ops.map((o) => ({ opId: o.opId, status: 'accepted', version: 1 })) });
      },
    }, 'ws-g');
    const looking = e.run(false);
    const again = e.run(false);
    const sending = e.run();
    go();
    expect(await looking).toMatchObject({ status: 'done', sent: 0 });
    expect(await again).toMatchObject({ sent: 0 });
    expect(await sending).toMatchObject({ status: 'done', sent: 1 });
    expect(asked).toEqual(['GET', 'POST', 'GET']);
    expect(store.counts().waiting).toBe(0);
  });

  it('M26-01: asked not to send, it first learns what became of what was sent before, and sends nothing else', async () => {
    paper();
    const sent: string[][] = [];
    let cut = true;
    const e = new SyncEngine(store, {
      send: async (m, _p, body) => {
        if (m === 'GET') return answer(200, page());
        const { ops } = body as { ops: PushOp[] };
        sent.push(ops.map((o) => o.opId));
        return cut ? { kind: 'unreachable', reason: 'x' } : answer(200, { answers: ops.map((o) => ({ opId: o.opId, status: 'accepted', version: 1 })) });
      },
    }, 'ws-g');
    expect(await e.run()).toMatchObject({ status: 'later' });
    records.put('collection', { name: 'Later', projectId: 'proj_0001', parentId: null }, { id: 'folder_0001', ownerId: 'me' });
    expect(await e.run(false)).toMatchObject({ status: 'later' });
    expect(store.cursor()).toBeNull();
    cut = false;
    expect(await e.run(false)).toMatchObject({ status: 'done', sent: 1 });
    expect(store.cursor()).toBe('cursor-1');
    // The same operation each time, word for word; the folder waits.
    expect(sent).toEqual([sent[0], sent[0], sent[0]]);
    expect(store.counts().waiting).toBe(1);
  });

  it('takes shared work only as it can be shown, and the news of a removal only without words', async () => {
    const about = { workId: 'work_0001', category: 'question', text: 'Why?', quote: 'q', page: 3 };
    const note = (over: object = {}) => view({ kind: 'shared-annotation', id: 'note_0001', projectId: 'proj_0001', authorId: 'member_01', createdAt: '2026-01-01T00:00:00.000Z', body: about, ...over });
    const gone = { deleted: true, withheld: true, body: {}, authorId: undefined, createdAt: undefined };
    for (const over of [{ projectId: null }, { authorId: 5 }, { authorId: undefined }, { createdAt: null }, { removedBy: '' }, { body: { ...about, text: 5 } }, { body: { ...about, page: '3' } }, { body: { text: 'Why?' } },
      { ...gone, body: about }, { ...gone, deleted: false }, { ...gone, withheld: 'yes' }, { kind: 'session', body: { workId: 'work_0001', date: '2027-01-01', presenterId: null, handoutPageId: null, archived: 'no', questions: [] } }]) {
      expect(await engine(() => answer(200, page({ records: [note(over)] }))).run(), JSON.stringify(over)).toMatchObject({ status: 'not-understood' });
    }
    expect(await engine(() => answer(200, page({ records: [note(), note({ id: 'note_0002', ...gone })] }))).run()).toMatchObject({ status: 'done', received: 2 });
    expect(records.get('note_0001')?.data).toMatchObject({ ...about, authorId: 'member_01' });
  });

  it('takes an idea on a page as the template says; parts a later version adds are let by (D-148, review R5-6j-09)', async () => {
    const idea = { status: 'active', fields: { problem: 'Examples are scarce.' }, workIds: ['work_0001'] };
    const ideaPage = (i: unknown, id = 'page_0001') => view({ kind: 'page', id, projectId: 'proj_0001', authorId: 'member_01', createdAt: '2026-01-01T00:00:00.000Z', body: { title: 'Fewer examples', text: '', workId: null, handout: false, idea: i } });
    // An idea of the wrong shape is not taken: the member is told the server's answer was not understood.
    for (const bad of [{ ...idea, status: 'finished' }, { ...idea, fields: { notInTheTemplate: 'x' } }, { ...idea, workIds: [5] }, 'an idea', null]) {
      expect(await engine(() => answer(200, page({ records: [ideaPage(bad)] }))).run(), JSON.stringify(bad)).toMatchObject({ status: 'not-understood' });
    }
    expect(await engine(() => answer(200, page({ records: [ideaPage(idea), ideaPage({ ...idea, priority: 'high' }, 'page_0002')] }))).run()).toMatchObject({ status: 'done', received: 2 });
    expect(records.get('page_0001')?.data).toMatchObject({ idea });
  });

  it('a paper whose only place goes is removed, whatever was said about it in another project', async () => {
    paper();
    records.put('shared-annotation', { workId: 'work_0001', projectId: 'proj_0002', text: 'Said there' }, { id: 'note_0002', ownerId: 'me' });
    records.put('discussion', { workId: 'work_0001', projectId: 'proj_0001', title: 'Said here', settled: false }, { id: 'talk_0001', ownerId: 'me' });
    store.purge(new Set(['proj_0001']), () => true);
    expect(['work_0001', 'place_0001', 'talk_0001', 'note_0002'].filter((id) => records.get(id, { includeDeleted: true }))).toEqual(['note_0002']);
  });

  it('passes over kinds it does not know, and starts again once it knows them', async () => {
    expect(await engine(() => answer(200, page({ records: [view({ kind: 'wiki-page', id: 'anything' }), view()] }))).run()).toMatchObject({ status: 'done', received: 1 });
    expect(store.cursor()).toBe('cursor-1');
    db.prepare("update meta set value = 'work' where key = 'sync_kinds'").run();
    expect(store.cursor()).toBeNull();
  });

  it('starts from the beginning once when its position is refused, and stops at a server that goes in circles', async () => {
    store.applyPage([], 'old-position');
    const e = engine((_m, p) => (p.includes('old-position') ? answer(400, { code: 'invalid-cursor' }) : answer(200, page())));
    expect(await e.run()).toMatchObject({ status: 'done' });
    expect(e.asked).toHaveLength(2);
    const circle = engine(() => answer(200, page({ more: true })));
    expect(await circle.run()).toMatchObject({ status: 'not-understood' });
    expect(circle.asked.length).toBeLessThan(4);
  });

  it('a server restored from a backup is asked for all it holds before anything is sent, and every push says so', async () => {
    const told = { at: '2026-12-19T10:00:00.000Z', backupAt: '2026-12-18T10:00:00.000Z', floor: 10_000 };
    await engine(() => answer(200, page({ records: [view(), view({ kind: 'membership', id: 'place_0001', projectId: 'proj_0001', body: { workId: 'work_0001', collectionId: null } })] }))).run();
    records.put('work', { title: 'Mine' }, { id: 'work_0001', ownerId: 'me' });
    const sent: unknown[] = [];
    const restored = (stubborn = false) => engine((m, p, body) => {
      if (m === 'GET') return answer(200, page({ restored: told, cursor: p.includes('cursor=') ? 'c-3' : 'c-2', records: p.includes('cursor=') ? [] : [view({ version: 10_001, restoredFrom: 1 }), view({ kind: 'membership', id: 'place_0001', projectId: 'proj_0001', version: 10_001, restoredFrom: 1, body: { workId: 'work_0001', collectionId: null } })] }));
      const b = body as { ops: PushOp[]; restored?: number };
      sent.push(b.restored ?? null);
      if (stubborn || b.restored !== told.floor) return answer(409, { code: 'restored' });
      return answer(200, { answers: b.ops.map((o) => ({ opId: o.opId, status: 'accepted', version: o.baseVersion + 1 })) });
    });
    const e = restored();
    expect(await e.run()).toMatchObject({ status: 'done', sent: 1 });
    // Refused, then from the beginning although it had a position, then sent.
    expect(e.asked.map((a) => a.replace(/\?.*cursor=/, '?cursor=').replace(/^(\w+) [^?]*/, '$1 '))).toEqual(['POST ', 'GET ?cursor=cursor-1', 'GET ', 'POST ']);
    expect(sent).toEqual([null, 10_000]);
    expect(store.restoredTold()).toEqual({ at: told.at, backupAt: told.backupAt, waits: false, lost: 0 });
    expect([store.held(), store.inFlight()]).toEqual([[], false]);
    // One that goes on refusing is left for later, with nothing held and nothing lost.
    records.put('work', { title: 'Mine, again' }, { id: 'work_0001', ownerId: 'me' });
    expect(await restored(true).run()).toMatchObject({ status: 'later' });
    expect([store.held(), store.inFlight(), records.get('work_0001')?.data]).toMatchObject([[], false, { title: 'Mine, again' }]);
    expect(await restored().run()).toMatchObject({ status: 'done', sent: 1 });
  });

  it('what a restored server lacks is not touched while its project is locked here', async () => {
    const told = { at: '2026-12-19T10:00:00.000Z', backupAt: '2026-12-18T10:00:00.000Z', floor: 10_000 };
    const there = [view(), view({ kind: 'membership', id: 'place_0001', projectId: 'proj_0001', body: { workId: 'work_0001', collectionId: null } })];
    await engine(() => answer(200, page({ records: there }))).run();
    store.lock(() => false);
    expect(await engine(() => answer(200, page({ restored: told, cursor: 'c-2' }))).run()).toMatchObject({ status: 'done' });
    expect(db.prepare('select record_id id, floor from sync_base order by id').all()).toEqual([{ id: 'place_0001', floor: 0 }, { id: 'work_0001', floor: 0 }]);
    // Given back, they come as the restored server has them, and nothing is asked.
    store.lock(() => true);
    expect(store.held()).toEqual([]);
    await engine(() => answer(200, page({ restored: told, cursor: 'c-3', records: there.map((r) => ({ ...r, version: 10_001, restoredFrom: 1 })) }))).run();
    expect([store.held(), db.prepare('select distinct floor from sync_base').all()]).toEqual([[], [{ floor: 10_000 }]]);
  });

  it('what a server says of a restore is read strictly, and one half taken in goes on where it stopped', async () => {
    const told = { at: '2026-12-19T10:00:00.000Z', backupAt: '2026-12-18T10:00:00.000Z', floor: 10_000 };
    for (const restored of [5, { ...told, floor: '1' }, { ...told, floor: 0 }, { ...told, at: 'x' }, { ...told, backupAt: undefined }, { ...told, removed: 'x' }, { ...told, removed: ['../x'] }]) {
      expect(await engine(() => answer(200, page({ restored }))).run()).toMatchObject({ status: 'not-understood' });
    }
    expect(readPage(page({ records: [view({ restoredFrom: 'x' })] }))).toBeNull();
    expect(readPage(page({ records: [view({ restoredBody: 'x' })] }))).toBeNull();
    expect(readPage(page({ restored: { ...told, removed: ['note_0001'] }, records: [view({ restoredBody: null }), view({ restoredBody: {} })] }))).not.toBeNull();
    store.applyPage([], 'before');
    let cut = true;
    const e = engine((_m, p) => {
      if (p.includes('cursor=half') && cut) return { kind: 'unreachable', reason: 'x' };
      return answer(200, page({ restored: told, cursor: p.includes('cursor=') && !p.includes('before') ? 'whole' : 'half', more: !p.includes('cursor=half') }));
    });
    expect(await e.run()).toMatchObject({ status: 'later' });
    expect([store.restoreTaken(), store.takingFloor(), store.cursor()]).toEqual([0, 10_000, 'half']);
    // This computer had nothing from before: it is told nothing.
    expect(store.restoredTold()).toBeNull();
    cut = false;
    const asked = e.asked.length;
    expect(await e.run()).toMatchObject({ status: 'done' });
    expect(e.asked.slice(asked)).toHaveLength(1);
    expect([store.restoreTaken(), store.cursor()]).toEqual([10_000, 'whole']);
  });

  it('M30-06: while the state of a restored server is being taken in, no setting takes anything off this computer', () => {
    const told = { at: '2026-12-19T10:00:00.000Z', backupAt: '2026-12-18T10:00:00.000Z', floor: 10_000 };
    const there = readPage(page({ records: [view()] }))!.records[0]!;
    store.applyPage([there], 'before');
    store.resetCursor();
    store.applyPage([], 'half', undefined, { more: true, restored: told });
    expect(store.letGoOf(new Set(['work_0001']), new Set())).toEqual([]);
    store.applyPage([there], 'whole', undefined, { more: false, restored: told });
    expect(store.letGoOf(new Set(['work_0001']), new Set())).toEqual(['work_0001']);
  });

  it('M30-02: asked again from the beginning while a page was on its way, it starts there once more, whichever page it was', async () => {
    const pages: Record<string, object> = {
      '': page({ records: [view({ id: 'work_0001' })], cursor: 'one', more: true }),
      one: page({ records: [view({ id: 'work_0002' })], cursor: 'two', more: true }),
      two: page({ records: [view({ id: 'work_0003' })], cursor: 'three' }),
      three: page({ cursor: 'three' }),
    };
    for (const during of ['one', 'two', '']) {
      store.resetCursor();
      let once = false;
      const asked: string[] = [];
      const e = engine((_m, p) => {
        const from = /cursor=(\w+)/.exec(p)?.[1] ?? '';
        asked.push(from);
        if (from === during && !once) {
          once = true;
          records.erase(['work_0001']);
          store.resetCursor();
        }
        return answer(200, pages[from]!);
      });
      expect(await e.run()).toMatchObject({ status: 'done' });
      expect([during, store.cursor(), records.get('work_0001') !== null]).toEqual([during, 'three', true]);
      expect(asked).toEqual(during === 'one' ? ['', 'one', '', 'one', 'two'] : during === 'two' ? ['', 'one', 'two', '', 'one', 'two'] : ['', 'one', 'two']);
    }
  });

  it('a project given back between two pages of a restored server: its records come with the next exchange, and nothing is called new', async () => {
    const told = { at: '2026-12-19T10:00:00.000Z', backupAt: '2026-12-18T10:00:00.000Z', floor: 10_000 };
    const there = [view(), view({ kind: 'membership', id: 'place_0001', projectId: 'proj_0001', body: { workId: 'work_0001', collectionId: null } })];
    await engine(() => answer(200, page({ records: there }))).run();
    store.lock(() => false);
    let half = true;
    await engine((_m, p) => {
      if (p.includes('cursor=half')) { store.lock(() => true); half = false; }
      return answer(200, page({ restored: told, cursor: half ? 'half' : 'whole', more: half }));
    }).run();
    // The server leaves nothing out that it holds: it had these records, and said so on neither page.
    await engine(() => answer(200, page({ restored: told, cursor: 'c-4', records: there.map((r) => ({ ...r, version: 10_001, restoredFrom: 1 })) }))).run();
    expect([store.held(), records.get('work_0001')?.data, db.prepare('select distinct floor from sync_base').all()]).toMatchObject([[], { title: view().body.title }, [{ floor: 10_000 }]]);
  });

  it('does not pull while an answer is missing, and says when to come back', async () => {
    paper();
    for (const [reply, outcome] of [
      [answer(200, { answers: [] }), { status: 'later' }],
      [answer(429, null, 30_000), { status: 'later', retryAfterMs: 30_000 }],
      [answer(503, null), { status: 'later' }],
      [answer(401, null), { status: 'signed-out' }],
      [answer(404, { code: 'not-found' }), { status: 'access-answer', answer: { status: 404, body: { code: 'not-found' } } }],
      [{ kind: 'unreachable', reason: 'x' } as SyncReply, { status: 'later', reason: 'x' }],
      // A proxy's own "bad request" is not the server's refusal: nothing is held for it.
      [answer(400, null), { status: 'not-understood' }],
      [answer(200, { answers: [{ opId: 'someone-elses', status: 'accepted', version: 1 }] }), { status: 'not-understood' }],
    ] as const) {
      const e = engine(() => reply);
      expect(await e.run()).toMatchObject(outcome);
      expect(e.asked).toHaveLength(1);
      expect(store.inFlight()).toBe(true);
      expect(store.held()).toEqual([]);
    }
    expect(() => store.applyPage([], 'x')).toThrow(/unanswered/);
  });

  it('a server that takes only the first changes of a request gets the rest at once; one that leaves a gap is asked later (ADR 0038)', async () => {
    for (let i = 1; i <= 25; i++) {
      records.put('work', { title: `Mine ${i}` }, { id: `work_10${i + 10}`, ownerId: 'me' });
      records.put('membership', { workId: `work_10${i + 10}`, projectId: 'proj_0001', collectionId: null }, { id: `place_10${i + 10}`, ownerId: 'me' });
    }
    const seen: string[] = [];
    let pick = (ops: PushOp[]) => ops.slice(1, 5);
    const e = engine((m, _p, body) => {
      if (m === 'GET') return answer(200, page());
      const taken = pick((body as { ops: PushOp[] }).ops);
      seen.push(...taken.map((o) => o.opId));
      return answer(200, { answers: taken.map((o) => ({ opId: o.opId, status: 'accepted', version: 1 })) });
    });
    expect(await e.run()).toMatchObject({ status: 'later' });
    expect(e.asked).toHaveLength(1);
    pick = (ops) => ops.slice(0, 10);
    expect(await e.run()).toMatchObject({ status: 'done' });
    expect([seen.length, new Set(seen).size, e.asked.filter((a) => a.startsWith('POST')).length]).toEqual([25, 25, 4]);
    expect(store.counts()).toEqual({ waiting: 0, held: 0, conflicts: 0 });
  });

  it('holds a change the server finds too large, with its place, and wakes it when it is changed again', async () => {
    paper();
    expect(await engine((m) => (m === 'POST' ? answer(413, { code: 'too-large' }) : answer(200, page()))).run()).toMatchObject({ status: 'done' });
    expect(store.held()).toMatchObject([{ kind: 'refused', recordIds: ['place_0001', 'work_0001'], reason: expect.stringContaining('larger') }]);
    records.put('work', { title: 'Shorter' }, { id: 'work_0001', ownerId: 'me' });
    const sent: PushOp[] = [];
    const ok = engine((m, _p, body) => {
      if (m === 'GET') return answer(200, page());
      const { ops } = body as { ops: PushOp[] };
      sent.push(...ops);
      return answer(200, { answers: ops.map((o) => ({ opId: o.opId, status: 'accepted', version: 1 })) });
    });
    expect(await ok.run()).toMatchObject({ status: 'done', sent: 1 });
    expect(sent).toMatchObject([{ action: 'create', body: { title: 'Shorter' }, place: { id: 'place_0001' } }]);
    expect(store.counts()).toEqual({ waiting: 0, held: 0, conflicts: 0 });
  });

  it('holds what belongs to no project without sending it, and sends again word for word what the server asks to have again', async () => {
    records.put('collection', { name: 'Loose', parentId: null }, { id: 'folder_0009', ownerId: 'me' });
    const none = engine(() => answer(200, page()));
    expect(await none.run()).toMatchObject({ status: 'done', sent: 0 });
    expect(none.asked).toHaveLength(1);
    expect(store.held()).toMatchObject([{ kind: 'refused', recordIds: ['folder_0009'], reason: expect.stringContaining('no project') }]);
    paper();
    const bodies: string[] = [];
    const again = engine((_m, _p, body) => {
      bodies.push(JSON.stringify(body));
      return answer(200, { answers: (body as { ops: PushOp[] }).ops.map((o) => ({ opId: o.opId, status: 'retry' })) });
    });
    expect(await again.run()).toMatchObject({ status: 'later' });
    expect(store.inFlight()).toBe(true);
    records.put('work', { title: 'Newer' }, { id: 'work_0001', ownerId: 'me' });
    expect(await again.run()).toMatchObject({ status: 'later' });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
  });

  it('says why the other side asked to send again when it says (a folder group\u2019s link, R6-4-10), and a server\u2019s own words otherwise', async () => {
    paper();
    const why = 'This computer waits for the group\u2019s new keys.';
    const noted = engine((_m, _p, body) => answer(200, { answers: (body as { ops: PushOp[] }).ops.map((o) => ({ opId: o.opId, status: 'retry' })), note: why }));
    expect(await noted.run()).toEqual({ status: 'later', reason: why, retryAfterMs: null });
    const plain = engine((_m, _p, body) => answer(200, { answers: (body as { ops: PushOp[] }).ops.map((o) => ({ opId: o.opId, status: 'retry' })) }));
    expect(await plain.run()).toMatchObject({ status: 'later', reason: expect.stringContaining('The server has not taken every change yet') });
  });

  it('a change made while its record is being sent is kept and sent after it', async () => {
    paper();
    let edited = false;
    const sent: PushOp[] = [];
    const e = engine((m, _p, body) => {
      if (m === 'GET') return answer(200, page());
      const { ops } = body as { ops: PushOp[] };
      sent.push(...ops);
      if (!edited) {
        records.put('work', { title: 'Newer' }, { id: 'work_0001', ownerId: 'me' });
        records.put('membership', { workId: 'work_0001', projectId: 'proj_0001', collectionId: 'folder_0001' }, { id: 'place_0001', ownerId: 'me' });
      }
      edited = true;
      return answer(200, { answers: ops.map((o) => ({ opId: o.opId, status: 'accepted', version: o.baseVersion + 1 })) });
    });
    records.put('collection', { name: 'F', parentId: null, projectId: 'proj_0001' }, { id: 'folder_0001', ownerId: 'me' });
    expect(await e.run()).toMatchObject({ status: 'done', sent: 4 });
    expect(sent.map((o) => [o.action, o.id, o.baseVersion])).toEqual([
      ['create', 'work_0001', 0], ['create', 'folder_0001', 0],
      // The place went with its paper, so moving it since is an edit of what the server has.
      ['edit', 'work_0001', 1], ['edit', 'place_0001', 1],
    ]);
    expect(sent[2]!.body).toMatchObject({ title: 'Newer' });
    expect(store.local('work_0001')).toMatchObject({ serverVersion: 2, base: { title: 'Newer' } });
  });

  it('runs once at a time', async () => {
    const e = engine(() => answer(200, page()));
    await Promise.all([e.run(), e.run()]);
    expect(e.asked).toHaveLength(1);
  });

  it('reads pages and answers strictly', () => {
    expect(readPage(page({ records: [view()] }))!.records).toHaveLength(1);
    const op = { opId: 'op_1', action: 'edit', kind: 'work', id: 'work_0001', baseVersion: 1 } as PushOp;
    expect(readAnswers({ answers: [{ opId: 'op_1', status: 'conflict', current: view({ id: 'work_0009' }) }] }, [op])).toBeNull();
    expect(readAnswers({ answers: [{ opId: 'op_1', status: 'accepted', version: 2 }, { opId: 'op_1', status: 'accepted', version: 2 }] }, [op])).toBeNull();
    expect(readAnswers({ answers: [{ opId: 'op_1', status: 'something-new' }] }, [op])).toBeNull();
    // Something of another kind has the identifier: the change is refused, not every exchange (M23-08).
    const folder = { ...view({ id: 'work_0001' }), kind: 'collection', projectId: 'proj_0001', body: { name: 'A folder', parentId: null } };
    expect(readAnswers({ answers: [{ opId: 'op_1', status: 'conflict', current: folder }] }, [op])).toMatchObject([{ opId: 'op_1', status: 'invalid' }]);
  });
});

describe('the way to a group server', () => {
  it('is one https origin, or this computer, and never anything else', () => {
    expect(syncRoute('https://rb.example.org')).toMatchObject({ destinations: ['https://rb.example.org/v1/'], loopback: false, maxRedirects: 0 });
    expect(syncRoute('http://127.0.0.1:8787')).toMatchObject({ destinations: ['http://127.0.0.1:8787/v1/'], loopback: true });
    for (const bad of ['http://rb.example.org', 'https://user:pw@rb.example.org', 'https://rb.example.org/x', 'https://rb.example.org/?a=1', 'file:///c/x', 'rb.example.org', 'http://127.0.0.1.example.org']) {
      expect(() => syncRoute(bad), bad).toThrow();
    }
  });

  it('renews a refused token once, and sends the token nowhere else', async () => {
    const seen: { url: string; auth: string | undefined }[] = [];
    const refused: (string | null)[] = [];
    const gateway = new Gateway({
      routes: { sync: syncRoute('https://rb.example.org') }, policy: () => ({ routes: new Set(['sync'] as const) }), personalPolicy: () => ({ routes: new Set() }), offline: () => false, log: () => {},
      fetch: async (url, init) => {
        seen.push({ url, auth: init.headers.authorization });
        if (init.headers.authorization === 'Bearer old') return new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } });
        return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/v1/' } });
      },
    });
    const transport = gatewayTransport({ gateway, origin: 'https://rb.example.org', memberId: 'member_0001', token: async (was) => { refused.push(was); return was ? 'new' : 'old'; }, contexts: () => ['p'] });
    expect(await transport.send('GET', '/v1/workspaces/w/records')).toMatchObject({ kind: 'unreachable' });
    expect(refused).toEqual([null, 'old']);
    expect(seen).toEqual([{ url: 'https://rb.example.org/v1/workspaces/w/records', auth: 'Bearer old' }, { url: 'https://rb.example.org/v1/workspaces/w/records', auth: 'Bearer new' }]);
  });
});
