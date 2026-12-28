import { utf8 } from '../biblio/zip';
import { BODY_MAX, deferDependents, jsonBytes, localData, planPush, readAnswer, serverBody, takePulled, type LocalRecord, type PushOp, type QueuedChange } from './client';

const work = (id: string, data: Record<string, unknown>, o: Partial<LocalRecord> = {}): LocalRecord => ({
  id, kind: 'work', data: { id, title: 'A title', tags: ['tag-local'], metadataReview: 'file-name', ...data }, deleted: false, serverVersion: null, base: null, baseDeleted: false, ...o,
});
const place = (id: string, workId: string, o: Partial<LocalRecord> = {}): LocalRecord => ({
  id, kind: 'membership', data: { workId, projectId: 'proj-1', collectionId: null, addedBy: 'me', addedAt: 'now' }, deleted: false, serverVersion: null, base: null, baseDeleted: false, ...o,
});
const store = (...rs: LocalRecord[]) => {
  const m = new Map(rs.map((r) => [r.id, r]));
  return (id: string) => m.get(id) ?? null;
};
const q = (seq: number, recordId: string): QueuedChange => ({ seq, opId: `op-${seq}`, recordId });

describe('client sync: what travels', () => {
  it('sends a paper\u2019s shared fields only, and keeps the device\u2019s own when a paper comes back', () => {
    const w = work('w-1', { year: 2024, importedFrom: 'pdf' });
    const { body, projectId } = serverBody('work', w.data);
    expect(body).toEqual({ title: 'A title', year: 2024 });
    expect(projectId).toBeNull();
    const back = localData({ kind: 'work', id: 'w-1', projectId: null, version: 3, deleted: false, body: { title: 'Changed', year: 2024 } }, w.data);
    expect(back).toMatchObject({ id: 'w-1', title: 'Changed', tags: ['tag-local'], metadataReview: 'file-name', importedFrom: 'pdf' });
  });

  it('never sends a folder\u2019s restriction, and puts a place\u2019s or folder\u2019s project beside its body', () => {
    expect(serverBody('collection', { name: 'F', parentId: null, projectId: 'p', restrictedTo: ['m'] })).toEqual({ body: { name: 'F', parentId: null }, projectId: 'p' });
    expect(serverBody('membership', { workId: 'w', projectId: 'p', collectionId: 'c', addedBy: 'x' })).toEqual({ body: { workId: 'w', collectionId: 'c' }, projectId: 'p' });
  });
});

describe('client sync: planning a push', () => {
  it('sends a new paper with its first place as one operation, under the latest change\u2019s identifier', () => {
    const plan = planPush([q(1, 'w-1'), q(2, 'm-1'), q(3, 'w-1')], store(work('w-1', {}), place('m-1', 'w-1')));
    expect(plan.ops).toEqual([
      { opId: 'op-3', action: 'create', kind: 'work', id: 'w-1', baseVersion: 0, body: { title: 'A title' }, place: { id: 'm-1', projectId: 'proj-1', collectionId: null } },
    ]);
    expect(plan.covers['op-3']!.sort()).toEqual([1, 2, 3]);
  });

  it('holds back a paper with no place, and a place whose paper is not on the server', () => {
    expect(planPush([q(1, 'w-1')], store(work('w-1', {}))).ops).toEqual([]);
    expect(planPush([q(1, 'm-2')], store(work('w-1', {}), place('m-2', 'w-1'))).ops).toEqual([]);
    // Once the paper is on the server, the second place goes.
    expect(planPush([q(1, 'm-2')], store(work('w-1', {}, { serverVersion: 1, base: { title: 'A title' } }), place('m-2', 'w-1'))).ops[0]).toMatchObject({ action: 'create', kind: 'membership', projectId: 'proj-1' });
  });

  it('takes a paper out of a project only once a new place of it has gone, also one that waits for its folder', () => {
    const records = new Map([
      work('w', { title: 'T' }, { serverVersion: 1, base: { title: 'T' } }),
      place('new', 'w', { data: { workId: 'w', projectId: 'p2', collectionId: 'f' } }),
      place('old', 'w', { serverVersion: 1, base: { workId: 'w', collectionId: null }, deleted: true }),
      { ...place('f', 'w'), kind: 'collection' as const, data: { name: 'F', projectId: 'p2', parentId: null } },
    ].map((r) => [r.id, r]));
    const queue = [q(1, 'new'), q(2, 'old'), q(3, 'f'), q(4, 'new')];
    const of = (id: string) => records.get(id) ?? null;
    expect(planPush(queue, of).ops.map((o) => `${o.action} ${o.id}`)).toEqual(['create f']);
    records.set('f', { ...records.get('f')!, serverVersion: 1 });
    expect(planPush(queue.filter((x) => x.recordId !== 'f'), of).ops.map((o) => `${o.action} ${o.id}`)).toEqual(['create new', 'delete old']);
    // A new place that was refused is no longer queued, and holds nothing back.
    expect(planPush([q(2, 'old')], of).ops.map((o) => `${o.action} ${o.id}`)).toEqual(['delete old']);
  });

  it('edits only what differs from the agreed base, deletes and restores against the server version', () => {
    const agreed = { serverVersion: 4, base: { title: 'A title' } };
    expect(planPush([q(1, 'w-1')], store(work('w-1', {}, agreed)))).toMatchObject({ ops: [], settled: [1] });
    expect(planPush([q(1, 'w-1')], store(work('w-1', { title: 'New' }, agreed))).ops).toEqual([{ opId: 'op-1', action: 'edit', kind: 'work', id: 'w-1', baseVersion: 4, body: { title: 'New' } }]);
    expect(planPush([q(1, 'w-1')], store(work('w-1', {}, { ...agreed, deleted: true }))).ops[0]).toMatchObject({ action: 'delete', baseVersion: 4 });
    expect(planPush([q(1, 'w-1')], store(work('w-1', {}, { ...agreed, baseDeleted: true }))).ops[0]).toMatchObject({ action: 'restore', baseVersion: 4 });
    // Created and deleted before it was ever sent: nothing to send.
    expect(planPush([q(1, 'w-1'), q(2, 'w-1')], store(work('w-1', {}, { deleted: true })))).toMatchObject({ ops: [], settled: [1, 2] });
  });

  it('sends at most the batch limit', () => {
    const rs = Array.from({ length: 5 }, (_, i) => work(`w-${i}`, { title: `T${i}` }, { serverVersion: 1, base: { title: 'old' } }));
    expect(planPush(rs.map((r, i) => q(i, r.id)), store(...rs), 3).ops).toHaveLength(3);
  });

  it('plans by size too: what does not fit waits with everything after it, and one large record goes alone (review M21-06)', () => {
    const rs = Array.from({ length: 200 }, (_, i) => work(`w-${i}`, { title: `T${i}`, abstract: '\u00e9'.repeat(6_000) }, { serverVersion: 1, base: { title: 'old' } }));
    const queue = rs.map((r, i) => q(i, r.id));
    const first = planPush(queue, store(...rs));
    const size = utf8(JSON.stringify({ ops: first.ops })).length;
    expect(size).toBeLessThanOrEqual(900_000);
    expect(first.ops.length).toBeGreaterThan(50);
    expect(first.ops.map((o) => o.id)).toEqual(rs.slice(0, first.ops.length).map((r) => r.id));
    expect(planPush(queue, store(...rs), 200, 10).ops).toHaveLength(1);
    for (const s of ['plain', '\u00e9\u00df', '\u4e2d\u6587', '\ud83d\ude00 x', '"\\\n']) expect(jsonBytes({ s })).toBe(utf8(JSON.stringify({ s })).length);
  });

  it('keeps aside what the server would refuse unread, and sends the rest (review M21-06)', () => {
    const good = work('w-1', { title: 'New' }, { serverVersion: 1, base: { title: 'Old' } });
    const big = work('w-2', { abstract: 'x'.repeat(BODY_MAX) }, { serverVersion: 1, base: { title: 'Old' } });
    const loose: LocalRecord = { ...place('c-1', ''), kind: 'collection', data: { name: 'F', parentId: null } };
    const plan = planPush([q(1, 'w-2'), q(2, 'c-1'), q(3, 'w-1')], store(good, big, loose));
    expect(plan.ops.map((o) => o.id)).toEqual(['w-1']);
    expect(plan.unsendable).toEqual([{ recordId: 'w-2', changes: [1], reason: expect.stringContaining('larger') }, { recordId: 'c-1', changes: [2], reason: expect.stringContaining('no project') }]);
    // A deletion sends no body, whatever the size of what is deleted.
    expect(planPush([q(1, 'w-2')], store({ ...big, deleted: true })).ops).toMatchObject([{ action: 'delete' }]);
  });

  it('never sends a change of a record deleted there, until the person decides (review M21-01)', () => {
    const marked = work('w-1', { title: 'Mine' }, { serverVersion: 4, base: { title: 'A title' }, baseDeleted: true, deletedThere: true });
    expect(planPush([q(1, 'w-1'), q(2, 'w-1')], store(marked))).toMatchObject({ ops: [], settled: [], held: [{ recordId: 'w-1', changes: [1, 2] }] });
    expect(planPush([q(1, 'w-1')], store({ ...marked, deleted: true }))).toMatchObject({ ops: [], settled: [1], held: [] });
    expect(planPush([q(1, 'w-1')], store({ ...marked, deletedThere: false })).ops).toMatchObject([{ action: 'restore' }]);
  });

  it('carries fields of a later version it does not know (review M21-05)', () => {
    const r = work('w-1', { title: 'New' }, { serverVersion: 2, base: { title: 'Old', laterField: 'P', nested: { a: 1 } } });
    expect(planPush([q(1, 'w-1')], store(r)).ops[0]!.body).toEqual({ title: 'New', laterField: 'P', nested: { a: 1 } });
    expect(planPush([q(1, 'w-1')], store({ ...r, data: { title: 'Old' } }))).toMatchObject({ ops: [], settled: [1] });
    expect(serverBody('membership', { workId: 'w', projectId: 'p' }, { workId: 'x', collectionId: 'y', pinned: true }).body).toEqual({ workId: 'w', collectionId: null, pinned: true });
    // Changed there in the meantime: theirs.
    const merged = readAnswer({ opId: 'op-1', status: 'conflict', current: { kind: 'work', id: 'w-1', projectId: null, version: 3, deleted: false, body: { title: 'Old', laterField: 'Q' } } }, planPush([q(1, 'w-1')], store(r)).ops[0]!, r);
    expect(merged).toMatchObject({ kind: 'rebased', pending: true, conflicts: [], base: { laterField: 'Q' } });
  });
});

describe('client sync: the shared work of a project', () => {
  const said = (id: string, kind: LocalRecord['kind'], data: Record<string, unknown>, o: Partial<LocalRecord> = {}): LocalRecord => ({
    id, kind, data: { projectId: 'proj-1', authorId: 'me', createdAt: 'now', ...data }, deleted: false, serverVersion: null, base: null, baseDeleted: false, ...o,
  });
  const onServer = { serverVersion: 1, base: { title: 'A title' } };
  const note = { workId: 'w-1', category: 'claim', text: 'So?', quote: 'q', page: 2 };

  it('sends what was said and where, never who said it or when: that the server knows', () => {
    const plan = planPush([q(1, 'a-1')], store(work('w-1', {}, onServer), said('a-1', 'shared-annotation', note)));
    expect(plan.ops).toEqual([{ opId: 'op-1', action: 'create', kind: 'shared-annotation', id: 'a-1', baseVersion: 0, projectId: 'proj-1', body: note }]);
    expect(planPush([q(1, 'p-1')], store(said('p-1', 'page', { projectId: null, title: 'T', text: '', workId: null, handout: false }))).unsendable).toHaveLength(1);
  });

  it('waits for what it builds on: the paper, its place in that project, what is answered, the handout', () => {
    const w = work('w-1', {}, onServer);
    const a = said('a-1', 'shared-annotation', note);
    const c = said('c-1', 'comment', { onKind: 'shared-annotation', on: 'a-1', text: 'Yes' });
    const ops = (queue: string[], ...rs: LocalRecord[]) => planPush(queue.map((id, i) => q(i + 1, id)), store(...rs)).ops.map((o) => o.id);
    expect(ops(['a-1', 'c-1'], work('w-1', {}), a, c)).toEqual([]);
    expect(ops(['a-1', 'c-1'], w, a, c)).toEqual(['a-1', 'c-1']);
    expect(ops(['c-1', 'a-1'], w, a, c)).toEqual(['a-1']);
    // The paper was put in the project after the note was written; a place elsewhere holds nothing up.
    expect(ops(['a-1', 'm-1'], w, a, place('m-1', 'w-1'))).toEqual(['m-1']);
    expect(ops(['m-1', 'a-1'], w, a, place('m-1', 'w-1'))).toEqual(['m-1', 'a-1']);
    expect(ops(['a-1', 'm-1'], w, said('a-1', 'shared-annotation', { ...note, projectId: 'proj-2' }), place('m-1', 'w-1'))).toEqual(['a-1', 'm-1']);
    const page = said('p-1', 'page', { title: 'H', text: '', workId: 'w-1', handout: true });
    const session = { workId: 'w-1', date: '2027-01-01', presenterId: null, handoutPageId: 'p-1', archived: false, questions: [] };
    expect(ops(['s-1', 'p-1'], w, page, said('s-1', 'session', session))).toEqual(['p-1']);
    expect(ops(['s-1', 'p-1'], w, page, said('s-1', 'session', session, { serverVersion: 1, base: { ...session, handoutPageId: null } }))).toEqual(['p-1']);
    expect(ops(['p-1', 's-1'], w, page, said('s-1', 'session', session))).toEqual(['p-1', 's-1']);
  });

  it('sends a comment again with what it answers', () => {
    const op = (id: string, body: Record<string, unknown>): PushOp => ({ opId: `op-${id}`, action: 'create', kind: 'comment', id, baseVersion: 0, projectId: 'p', body });
    for (const body of [{ on: 'd-1' }, { handoutPageId: 'd-1' }]) {
      expect(deferDependents([op('d-1', {}), op('c-1', body)], [{ opId: 'op-d-1', status: 'retry' }, { opId: 'op-c-1', status: 'not-found' }]).map((a) => a.status)).toEqual(['retry', 'retry']);
    }
  });

  it('after a restore tells by the version in the backup what is newer here, and what is not', () => {
    const base = { title: 'T' };
    const here = (data: object, o: Partial<LocalRecord> = {}) => work('w-1', { ...data }, { serverVersion: 4, base, beforeRestore: true, ...o });
    const view = (o: object = {}) => ({ kind: 'work' as const, id: 'w-1', projectId: null, version: 10_003, deleted: false, body: { title: 'T' }, restoredFrom: 3, ...o });
    // Changed on the old server after the backup: what is here is newer, also a deletion.
    expect(takePulled(view(), here({ title: 'Newer' }), false)).toMatchObject({ kind: 'newer-here', serverVersion: 10_003, base: { title: 'T' }, data: { title: 'Newer', tags: ['tag-local'] }, conflicts: [] });
    expect(takePulled(view(), here({ title: 'T' }, { deleted: true }), false)).toMatchObject({ kind: 'newer-here' });
    // Sent again since the restore by someone else: the server's state is not from the backup. It stands, beside ours.
    expect(takePulled(view({ restoredFrom: undefined }), here({ title: 'Newer' }), false)).toMatchObject({ kind: 'replace', data: { title: 'T' }, conflicts: [{ field: 'title', mine: 'Newer', theirs: 'T' }] });
    expect(takePulled(view({ restoredFrom: undefined }), here({ title: 'T', year: 2020 }), false)).toMatchObject({ kind: 'newer-here', data: { title: 'T', year: 2020 }, conflicts: [] });
    // Newer by number only: nothing to ask, and this computer's own fields stay.
    expect(takePulled(view(), here({ title: 'T' }), true)).toMatchObject({ kind: 'replace', serverVersion: 10_003, deleted: false, data: { title: 'T', tags: ['tag-local'] } });
    // The backup had this version, or a later one: an ordinary exchange.
    expect(takePulled(view({ restoredFrom: 4 }), here({ title: 'Mine' }), true)).toMatchObject({ kind: 'merge', pending: true, data: { title: 'Mine' } });
    expect(takePulled(view({ restoredFrom: 5, body: { title: 'Theirs' } }), here({ title: 'T' }), false)).toMatchObject({ kind: 'replace', data: { title: 'Theirs' } });
    // Deleted in the backup already: what was changed after it had been brought back is kept and asked about.
    expect(takePulled(view({ deleted: true }), here({ title: 'T' }), false)).toMatchObject({ kind: 'replace', deleted: true });
    expect(takePulled(view({ deleted: true }), here({ title: 'Newer' }, { deleted: true }), false)).toMatchObject({ kind: 'replace', deleted: true });
    expect(takePulled(view({ deleted: true }), here({ title: 'Newer' }), false)).toMatchObject({ kind: 'deleted-there', serverVersion: 10_003, data: { title: 'Newer' } });
    // Changed by someone since the restore: compared with what the backup had, field by field (review M28-01).
    const since = (body: object, restoredBody: object | null = { title: 'T' }) => view({ version: 10_004, body, restoredBody });
    expect(takePulled(since({ title: 'T2', year: 2020 }), here({ title: 'T2' }), false)).toMatchObject({ kind: 'replace', data: { title: 'T2', year: 2020 }, conflicts: [] });
    expect(takePulled(since({ title: 'T2' }), here({ title: 'T', year: 2020 }), false)).toMatchObject({ kind: 'newer-here', data: { title: 'T2', year: 2020 }, base: { title: 'T2' }, conflicts: [] });
    expect(takePulled(since({ title: 'After' }), here({ title: 'Before' }), false)).toMatchObject({ kind: 'replace', data: { title: 'After' }, conflicts: [{ field: 'title', mine: 'Before', theirs: 'After' }] });
    // What it had is not known: what one side has is kept, and two values are shown side by side.
    expect(takePulled(since({ title: 'After', year: 2020 }, null), here({ title: 'After', venue: 'V' }), false)).toMatchObject({ kind: 'newer-here', data: { title: 'After', year: 2020, venue: 'V' }, conflicts: [] });
    expect(takePulled(since({ title: 'After', abstract: 'Text' }, null), here({ title: 'After', abstract: '' }), false)).toMatchObject({ kind: 'replace', data: { abstract: 'Text' }, conflicts: [] });
    expect(takePulled(since({ title: 'After' }, null), here({ title: 'Before' }), false)).toMatchObject({ kind: 'replace', data: { title: 'After' }, conflicts: [{ field: 'title' }] });
    // Without a restore the same versions say nothing of the kind.
    expect(takePulled(view(), here({ title: 'Newer' }, { beforeRestore: undefined }), false)).toMatchObject({ kind: 'replace', data: { title: 'T' } });
  });

  it('forgets removed words that are withheld, keeps what was being typed, and takes them again when they are given', () => {
    const gone = { kind: 'discussion' as const, id: 'd-1', projectId: 'proj-1', version: 2, deleted: true, body: {}, withheld: true as const };
    const base = { title: 'T', workId: null, settled: false };
    const here = said('d-1', 'discussion', { ...base, authorId: 'other' }, { serverVersion: 1, base });
    expect(takePulled(gone, here, false)).toEqual({ kind: 'replace', data: { projectId: 'proj-1', authorId: 'other', createdAt: 'now', withheld: true }, deleted: true, serverVersion: 2, base: {}, conflicts: [] });
    const typed = { ...here, data: { ...here.data, title: 'Mine' } };
    expect(takePulled(gone, typed, true)).toMatchObject({ kind: 'deleted-there', serverVersion: 2, base, data: { title: 'Mine' } });
    // Held once: the same news again changes nothing. Given back to its reader, it is merged and the mark goes (M27-01).
    const held: LocalRecord = { ...typed, data: { ...typed.data, gone: true }, serverVersion: 2, baseDeleted: true };
    expect(takePulled(gone, held, true)).toEqual({ kind: 'ignore' });
    const given = takePulled({ ...gone, version: 3, deleted: false, withheld: undefined, body: base, authorId: 'other', createdAt: 'then' }, held, true);
    expect(given).toMatchObject({ kind: 'merge', pending: true, data: { title: 'Mine' } });
    expect((given as { data: object }).data).not.toHaveProperty('gone');
    expect(takePulled(gone, { ...typed, deleted: true }, true)).toMatchObject({ kind: 'replace', deleted: true });
    const forgotten: LocalRecord = { ...here, data: { projectId: 'proj-1', authorId: 'other', createdAt: 'now', withheld: true }, deleted: true, serverVersion: 2, base: {}, baseDeleted: true };
    expect(takePulled(gone, forgotten, false)).toEqual({ kind: 'ignore' });
    const full = { kind: 'discussion' as const, id: 'd-1', projectId: 'proj-1', version: 2, deleted: true, body: base, authorId: 'other', createdAt: 'then', removedBy: 'other' };
    expect(takePulled(full, forgotten, false)).toMatchObject({ kind: 'replace', deleted: true, data: { title: 'T', createdAt: 'then', removedBy: 'other' } });
    const back = takePulled({ ...full, version: 3, deleted: false, removedBy: undefined } as never, forgotten, false);
    expect(back).toMatchObject({ kind: 'replace', deleted: false, data: { title: 'T' } });
    expect((back as { data: object }).data).not.toHaveProperty('withheld');
  });
});

describe('client sync: answers', () => {
  const local = work('w-1', { title: 'Mine', year: 2020 }, { serverVersion: 2, base: { title: 'Base', year: 2020 } });
  const op = { opId: 'op-1', action: 'edit' as const, kind: 'work' as const, id: 'w-1', baseVersion: 2, body: { title: 'Mine', year: 2020 } };

  it('records the version and the body sent when accepted or replayed', () => {
    for (const status of ['accepted', 'duplicate'] as const) {
      expect(readAnswer({ opId: 'op-1', status, version: 3 }, op, local)).toEqual({ kind: 'agreed', serverVersion: 3, base: { title: 'Mine', year: 2020 }, baseDeleted: false, pending: false });
    }
  });

  it('merges a conflict field by field: both kept when they touched different fields, the server\u2019s value and a report when the same', () => {
    const other = readAnswer({ opId: 'op-1', status: 'conflict', current: { kind: 'work', id: 'w-1', projectId: null, version: 3, deleted: false, body: { title: 'Base', year: 2021 } } }, op, local);
    expect(other).toMatchObject({ kind: 'rebased', serverVersion: 3, pending: true, conflicts: [], data: { title: 'Mine', year: 2021, tags: ['tag-local'] } });
    const same = readAnswer({ opId: 'op-1', status: 'conflict', current: { kind: 'work', id: 'w-1', projectId: null, version: 3, deleted: false, body: { title: 'Theirs', year: 2020 } } }, op, local);
    expect(same).toMatchObject({ kind: 'rebased', pending: false, data: { title: 'Theirs' }, conflicts: [{ field: 'title', mine: 'Mine', theirs: 'Theirs' }] });
  });

  it('never lets an edit undo a deletion, and keeps refusals aside with their reason', () => {
    expect(readAnswer({ opId: 'op-1', status: 'conflict', current: { kind: 'work', id: 'w-1', projectId: null, version: 3, deleted: true, body: { title: 'Base' } } }, op, local)).toMatchObject({ kind: 'deleted-there', serverVersion: 3 });
    expect(readAnswer({ opId: 'op-1', status: 'forbidden', reason: 'No.' }, op, local)).toEqual({ kind: 'quarantined', reason: 'No.' });
    expect(readAnswer({ opId: 'op-1', status: 'not-found' }, op, local)).toMatchObject({ kind: 'quarantined' });
    expect(readAnswer({ opId: 'op-1', status: 'retry' }, op, local)).toEqual({ kind: 'later' });
  });

  it('sends again what builds on an operation to be sent again, and only that (review M21-08)', () => {
    const create = (opId: string, kind: PushOp['kind'], id: string, body: Record<string, unknown>): PushOp => ({ opId, action: 'create', kind, id, baseVersion: 0, body, projectId: 'p' });
    const ops = [create('a', 'collection', 'f-1', { name: 'F', parentId: null }), create('b', 'collection', 'f-2', { name: 'G', parentId: 'f-1' }), create('c', 'membership', 'm-1', { workId: 'w-9', collectionId: 'f-2' }), create('d', 'membership', 'm-2', { workId: 'w-gone', collectionId: null })];
    const nf = (opId: string) => ({ opId, status: 'not-found' as const });
    expect(deferDependents(ops, [{ opId: 'a', status: 'retry' }, nf('b'), nf('c'), nf('d')]).map((a) => a.status)).toEqual(['retry', 'retry', 'retry', 'not-found']);
    expect(deferDependents(ops, [nf('b')]).map((a) => a.status)).toEqual(['retry']);
    expect(deferDependents(ops, [{ opId: 'a', status: 'accepted', version: 1 }, nf('b')]).map((a) => a.status)).toEqual(['accepted', 'not-found']);
  });
});

describe('client sync: pulled records', () => {
  const view = (version: number, body: Record<string, unknown>, deleted = false) => ({ kind: 'work' as const, id: 'w-1', projectId: null, version, deleted, body });

  it('takes a new or untouched record as the server has it, and ignores a version it already has', () => {
    expect(takePulled(view(1, { title: 'T' }), null, false)).toMatchObject({ kind: 'replace', serverVersion: 1, data: { id: 'w-1', title: 'T' } });
    const mine = work('w-1', { title: 'T' }, { serverVersion: 2, base: { title: 'T' } });
    expect(takePulled(view(2, { title: 'T' }), mine, false)).toEqual({ kind: 'ignore' });
    expect(takePulled(view(3, { title: 'U' }), mine, false)).toMatchObject({ kind: 'replace', data: { title: 'U', tags: ['tag-local'] } });
  });

  it('merges into a record whose change waits, and keeps an edit the server deleted', () => {
    const mine = work('w-1', { title: 'Mine', year: 2020 }, { serverVersion: 2, base: { title: 'T', year: 2020 } });
    expect(takePulled(view(3, { title: 'T', year: 2022 }), mine, true)).toMatchObject({ kind: 'merge', serverVersion: 3, data: { title: 'Mine', year: 2022 }, conflicts: [] });
    expect(takePulled(view(3, { title: 'T' }, true), mine, true)).toMatchObject({ kind: 'deleted-there', serverVersion: 3 });
  });
});
