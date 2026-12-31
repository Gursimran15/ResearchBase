import { afterEach, describe, expect, it } from 'vitest';
import type { PushOp, ServerView } from '@researchbase/domain/sync/client';
import type { SyncReply } from '../net/syncRoute';
import { joinedGroup, linkFor, syncOnce, tempDirs } from './testing/groupKit';
import { GroupError, view } from './group';
import { FolderLink, linkKey } from './link';

const t = tempDirs();
afterEach(() => t.cleanup());

const WS = '/v1/workspaces/ws-folder';
const json = (r: SyncReply) => (r.kind === 'answer' ? (r.json as Record<string, unknown>) : null);
const answers = (r: SyncReply) => json(r)!.answers as { opId: string; status: string; version?: number; current?: ServerView; reason?: string }[];
const records = (r: SyncReply) => json(r)!.records as ServerView[];
const op = (o: Partial<PushOp> & Pick<PushOp, 'opId' | 'action' | 'id'>): PushOp => ({ kind: 'work', baseVersion: 0, ...o });
const paper = { title: 'Caches in the small', venue: 'Workshop', year: 2024 };

describe('the folder link answers the sync engine from the replica (D-181)', () => {
  it('a paper created on A, with its place, reaches B; versions are each computer\u2019s own', async () => {
    const { owner: a, others: [b] } = await joinedGroup(t, ['member']);
    const la = await linkFor(a);
    const lb = await linkFor(b!);
    const pushed = await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o1', action: 'create', id: 'work-0001', body: paper, place: { id: 'place-0001', projectId: 'project-0001', collectionId: null } })] });
    expect(answers(pushed)).toEqual([{ opId: 'o1', status: 'accepted', version: 1 }]);
    // Pulled on A: nothing new for what A wrote itself, beyond the versions it was answered with.
    const own = records(await la.link.send('GET', `${WS}/records`));
    expect(own.map((r) => [r.id, r.kind, r.version, r.projectId])).toEqual([['work-0001', 'work', 1, null], ['place-0001', 'membership', 1, 'project-0001']]);

    await syncOnce(a);
    await syncOnce(b!);
    const page = json(await lb.link.send('GET', `${WS}/records`))!;
    const got = page.records as ServerView[];
    expect(got.find((r) => r.id === 'work-0001')).toMatchObject({ kind: 'work', version: 1, deleted: false, body: paper });
    expect(got.find((r) => r.id === 'place-0001')).toMatchObject({ kind: 'membership', projectId: 'project-0001', body: { workId: 'work-0001', collectionId: null } });
    expect(page.scope).toEqual({ epoch: 1, projects: { 'project-0001': 1 }, statements: [] });
    // From its cursor, nothing again.
    expect(records(await lb.link.send('GET', `${WS}/records?cursor=${String(page.cursor)}`))).toEqual([]);
    expect(json(await lb.link.send('GET', `${WS}/records?cursor=99`))).toEqual({ code: 'invalid-cursor' });
  });

  it('changes made apart to different fields both stay; to one field, the shown head wins and the other is a conflict', async () => {
    const { owner: a, others: [b] } = await joinedGroup(t, ['member']);
    const la = await linkFor(a);
    const lb = await linkFor(b!);
    await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o1', action: 'create', id: 'work-0001', body: paper, place: { id: 'place-0001', projectId: 'project-0001', collectionId: null } })] });
    await syncOnce(a);
    await syncOnce(b!);
    await lb.link.send('GET', `${WS}/records`);

    // Apart: A changes the venue, B the year.
    expect(answers(await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o2', action: 'edit', id: 'work-0001', baseVersion: 1, body: { ...paper, venue: 'Conference' } })] }))[0]).toMatchObject({ status: 'accepted', version: 2 });
    expect(answers(await lb.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o3', action: 'edit', id: 'work-0001', baseVersion: 1, body: { ...paper, year: 2025 } })] }))[0]).toMatchObject({ status: 'accepted', version: 2 });
    for (const c of [a, b!, a, b!]) await syncOnce(c);
    const both = { ...paper, venue: 'Conference', year: 2025 };
    for (const l of [la, lb]) {
      const w = records(await l.link.send('GET', `${WS}/records`)).find((r) => r.id === 'work-0001')!;
      expect(w).toMatchObject({ version: 3, body: both });
      expect(l.link.takeConflicts().open.size).toBe(0);
    }

    // Apart again, both on the title: each computer shows the same title, and the person whose title is not shown is
    // given both, on their computer only (ADR 0062 §8.1, §8.9).
    await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o4', action: 'edit', id: 'work-0001', baseVersion: 3, body: { ...both, title: 'Title from A' } })] });
    await lb.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o5', action: 'edit', id: 'work-0001', baseVersion: 3, body: { ...both, title: 'Title from B' } })] });
    for (const c of [a, b!, a, b!]) await syncOnce(c);
    const shown: string[] = [];
    const offered: string[] = [];
    for (const [who, l] of [['A', la], ['B', lb]] as const) {
      const w = records(await l.link.send('GET', `${WS}/records`)).find((r) => r.id === 'work-0001')!;
      shown.push(String(w.body.title));
      const c = l.link.takeConflicts().open.get('work-0001');
      if (!c) continue;
      offered.push(who);
      expect(c.map((x) => x.field)).toEqual(['title']);
      expect(c[0]!.mine).toBe(`Title from ${who}`);
      expect(c[0]!.theirs).toBe(w.body.title);
    }
    expect(shown[0]).toBe(shown[1]);
    expect(offered).toEqual([shown[0] === 'Title from A' ? 'B' : 'A']);
    const loser = offered[0] === 'A' ? la : lb;

    // The next change on either computer replaces both heads: one head again, everywhere.
    const now = records(await la.link.send('GET', `${WS}/records`)).find((r) => r.id === 'work-0001') ?? { version: la.state().records['work-0001']!.version };
    await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o6', action: 'edit', id: 'work-0001', baseVersion: now.version, body: { ...both, title: 'Agreed' } })] });
    for (const c of [a, b!]) await syncOnce(c);
    const w = records(await lb.link.send('GET', `${WS}/records`)).find((r) => r.id === 'work-0001')!;
    expect(w.body.title).toBe('Agreed');
    await loser.link.send('GET', `${WS}/records`);
    expect(loser.link.takeConflicts().settled.has('work-0001')).toBe(true);
  });

  it('a record\u2019s state written before `split` was kept is taken as one head: joining its heads settles nothing (R6-4c-05)', async () => {
    const { owner: a, others: [b] } = await joinedGroup(t, ['member']);
    const la = await linkFor(a);
    const lb = await linkFor(b!);
    await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o1', action: 'create', id: 'work-0001', body: paper, place: { id: 'place-0001', projectId: 'project-0001', collectionId: null } })] });
    await syncOnce(a);
    await syncOnce(b!);
    await lb.link.send('GET', `${WS}/records`);
    // Apart, both on the title: two heads.
    await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o2', action: 'edit', id: 'work-0001', baseVersion: 1, body: { ...paper, title: 'Title from A' } })] });
    await lb.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o3', action: 'edit', id: 'work-0001', baseVersion: 1, body: { ...paper, title: 'Title from B' } })] });
    for (const c of [a, b!, a, b!]) await syncOnce(c);
    for (const l of [la, lb]) {
      await l.link.send('GET', `${WS}/records`);
      l.link.takeConflicts();
      expect(l.state().records['work-0001']!.split).toBe(true);
      // As a state written by an earlier version: no `split`.
      delete l.state().records['work-0001']!.split;
    }
    const now = la.state().records['work-0001']!.version;
    await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o4', action: 'edit', id: 'work-0001', baseVersion: now, body: { ...paper, title: 'Agreed' } })] });
    for (const c of [a, b!]) await syncOnce(c);
    for (const l of [la, lb]) {
      expect(records(await l.link.send('GET', `${WS}/records`)).find((r) => r.id === 'work-0001')?.body.title).toBe('Agreed');
      expect(l.link.takeConflicts().settled.has('work-0001')).toBe(false);
      expect(l.state().records['work-0001']!.split).toBe(false);
    }
  });

  it('a change on an old version is a conflict with what is there now; an unknown record is not found', async () => {
    const { owner: a } = await joinedGroup(t, []);
    const la = await linkFor(a);
    await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o1', action: 'create', id: 'work-0001', body: paper })] });
    await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o2', action: 'edit', id: 'work-0001', baseVersion: 1, body: { ...paper, year: 2025 } })] });
    const stale = answers(await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o3', action: 'edit', id: 'work-0001', baseVersion: 1, body: { ...paper, year: 1999 } })] }))[0]!;
    expect(stale).toMatchObject({ status: 'conflict', current: { id: 'work-0001', version: 2, body: { ...paper, year: 2025 } } });
    expect(answers(await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o4', action: 'edit', id: 'missing-0001', baseVersion: 1, body: paper })] }))[0]!.status).toBe('not-found');
    // Deleted and restored: each a change of its own.
    expect(answers(await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o5', action: 'delete', id: 'work-0001', baseVersion: 2 })] }))[0]).toMatchObject({ status: 'accepted', version: 3 });
    expect(records(await la.link.send('GET', `${WS}/records`)).find((r) => r.id === 'work-0001')).toMatchObject({ deleted: true, version: 3 });
    expect(answers(await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o6', action: 'edit', id: 'work-0001', baseVersion: 3, body: paper })] }))[0]!.status).toBe('conflict');
    expect(answers(await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o7', action: 'restore', id: 'work-0001', baseVersion: 3, body: paper })] }))[0]).toMatchObject({ status: 'accepted', version: 4 });
  });

  it('a second change of one record in a push waits for the next exchange, said in the folder\u2019s words, while the first is written (R6-4b-08)', async () => {
    const { owner: a } = await joinedGroup(t, []);
    const la = await linkFor(a);
    await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o1', action: 'create', id: 'work-0001', body: paper })] });
    const r = json(await la.link.send('POST', `${WS}/records`, { ops: [
      op({ opId: 'o2', action: 'edit', id: 'work-0001', baseVersion: 1, body: { ...paper, year: 2025 } }),
      op({ opId: 'o3', action: 'edit', id: 'work-0001', baseVersion: 1, body: { ...paper, year: 2026 } }),
    ] }))!;
    expect((r.answers as { status: string }[]).map((x) => x.status)).toEqual(['accepted', 'retry']);
    expect(r.note).toMatch(/A second change of the same record goes to the group folder at the next exchange/);
    // A push wholly written says nothing.
    expect(json(await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o4', action: 'edit', id: 'work-0001', baseVersion: 2, body: { ...paper, year: 2026 } })] }))!.note).toBeUndefined();
  });

  it('a person\u2019s words (§8.7): another member cannot change or remove a comment; the owner removes it but cannot change it; the author does both', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const [la, lb, lc] = [await linkFor(a), await linkFor(b!), await linkFor(c!)];
    const talk = (o: Partial<PushOp> & Pick<PushOp, 'opId' | 'action' | 'id'>) => op({ kind: 'comment', projectId: 'project-0001', ...o });
    expect(answers(await lb.link.send('POST', `${WS}/records`, { ops: [talk({ opId: 'o1', action: 'create', id: 'comment-0001', body: { onKind: 'discussion', on: 'discussion-0001', text: 'My words' } }), talk({ opId: 'o2', action: 'create', id: 'discussion-0001', kind: 'discussion', body: { title: 'A question', workId: null, settled: false } })] })).map((x) => x.status)).toEqual(['accepted', 'accepted']);
    for (const x of [b!, a, c!]) await syncOnce(x);
    const current = async (l: typeof la, id: string) => records(await l.link.send('GET', `${WS}/records`)).find((r) => r.id === id)!;
    const onC = await current(lc, 'comment-0001');
    expect(onC.authorId).toBe((await current(la, 'comment-0001')).authorId);
    // Another member: neither change nor removal; a discussion's title may be changed by whoever may comment.
    const fromC = answers(await lc.link.send('POST', `${WS}/records`, { ops: [
      talk({ opId: 'c1', action: 'edit', id: 'comment-0001', baseVersion: onC.version, body: { onKind: 'discussion', on: 'discussion-0001', text: 'Not my words' } }),
      talk({ opId: 'c2', action: 'delete', id: 'discussion-0001', kind: 'discussion', baseVersion: (await current(lc, 'discussion-0001')).version }),
      talk({ opId: 'c3', action: 'edit', id: 'discussion-0001', kind: 'discussion', baseVersion: (await current(lc, 'discussion-0001')).version, body: { title: 'A better question', workId: null, settled: false } }),
    ] }));
    expect(fromC.map((x) => [x.opId, x.status, x.reason ?? null])).toEqual([
      ['c1', 'forbidden', 'Only the author can change this comment. Ask them, or write a comment of your own.'],
      ['c2', 'forbidden', 'Only its author, or an owner or administrator of the group, can remove this or bring it back. Ask one of them.'],
      ['c3', 'accepted', null],
    ]);
    // The owner cannot change the comment, but removes it.
    const onA = await current(la, 'comment-0001');
    expect(answers(await la.link.send('POST', `${WS}/records`, { ops: [talk({ opId: 'a1', action: 'edit', id: 'comment-0001', baseVersion: onA.version, body: { onKind: 'discussion', on: 'discussion-0001', text: 'Owner words' } })] }))[0]).toMatchObject({ status: 'forbidden' });
    expect(answers(await la.link.send('POST', `${WS}/records`, { ops: [talk({ opId: 'a2', action: 'delete', id: 'comment-0001', baseVersion: onA.version })] }))[0]).toMatchObject({ status: 'accepted' });
    // The author changes their own words.
    await syncOnce(a);
    await syncOnce(b!);
    const onB = await current(lb, 'discussion-0001');
    expect(answers(await lb.link.send('POST', `${WS}/records`, { ops: [talk({ opId: 'b1', action: 'delete', id: 'discussion-0001', kind: 'discussion', baseVersion: onB.version })] }))[0]).toMatchObject({ status: 'accepted' });
  });

  it('a reader is refused every change, and sees what members write', async () => {
    const { owner: a, others: [r] } = await joinedGroup(t, ['reader']);
    const la = await linkFor(a);
    const lr = await linkFor(r!);
    const refused = answers(await lr.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'x', action: 'create', id: 'work-0009', body: paper })] }))[0]!;
    expect(refused.status).toBe('forbidden');
    await la.link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o1', action: 'create', id: 'work-0001', body: paper })] });
    await syncOnce(a);
    await syncOnce(r!);
    expect(records(await lr.link.send('GET', `${WS}/records`)).map((x) => x.id)).toEqual(['work-0001']);
    const members = json(await lr.link.send('GET', `${WS}/members`))!.members as { name: string | null; role: string; status: string }[];
    expect(members.map((m) => [m.role, m.status]).sort()).toEqual([['owner', 'active'], ['viewer', 'active']]);
  });
});

describe('a change the folder group cannot write yet (R6-4-10)', () => {
  for (const [code, words] of [['no-keys', /waits for the group\u2019s new keys/], ['no-authority', /role in the group no longer lets you change this/]] as const) {
    it(`${code}: the change is to be sent again, and the answer says why in the person\u2019s words, not a server\u2019s`, async () => {
      const { owner: a } = await joinedGroup(t, ['member']);
      let tried = 0;
      const link = new FolderLink({
        workspaceId: 'ws-folder', device: a.r.device, view: () => view(a.p, a.r),
        write: async () => { tried++; throw new GroupError(code, 'the flow\u2019s own words'); },
        load: () => null, save: () => undefined,
      }, await linkKey());
      const r = json(await link.send('POST', `${WS}/records`, { ops: [op({ opId: 'o1', action: 'create', id: 'work-0001', body: paper })] }))!;
      expect(tried).toBe(1);
      expect((r.answers as { status: string }[]).map((x) => x.status)).toEqual(['retry']);
      expect(r.note).toMatch(words);
      expect(r.note).not.toMatch(/server/);
    });
  }
});
