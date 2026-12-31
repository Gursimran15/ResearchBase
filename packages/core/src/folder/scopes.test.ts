import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PushOp, ServerView } from '@researchbase/domain/sync/client';
import { GROUP_SCOPE } from '@researchbase/domain/folder/types';
import type { SyncReply } from '../net/syncRoute';
import { FolderFiles, FILE_KIND } from './files';
import { addProjectMember, heldKeys, removeProjectMember, restrictProject, view, writePack } from './group';
import { hiddenMessage } from './groups';
import { joinedGroup, linkFor, syncOnce, tempDirs, type Computer } from './testing/groupKit';

/**
 * A record speaks for its own scope only (R6-3-03). Anyone who writes may write in the group's scope, and a person who
 * once read a restricted project knows its records' identifiers: neither may put words into a restricted project, nor
 * shadow a record of one by a copy elsewhere, so that a change of someone in both goes where it should not.
 */

const t = tempDirs();
afterEach(() => t.cleanup());
const WS = '/v1/workspaces/ws-folder';
const json = (r: SyncReply) => (r.kind === 'answer' ? (r.json as Record<string, unknown>) : null);
const records = (r: SyncReply) => json(r)!.records as ServerView[];
const answers = (r: SyncReply) => json(r)!.answers as { status: string }[];
const at = new Date().toISOString();
const personOf = async (a: Computer, x: Computer) => (await view(a.p, a.r)).state!.charter.devices.get(x.r.device)!.personKey;

/** A owner, B and C members; a restricted project P with A and B. */
async function withProject() {
  const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
  const made = await restrictProject(a.p, a.r, 'Quiet');
  a.r = made.record;
  a.r = await addProjectMember(a.p, a.r, made.scope, await personOf(a, b!));
  for (const x of [a, b!, c!, a, b!, c!]) await syncOnce(x);
  return { a, b: b!, c: c!, scope: made.scope };
}

const filesOf = (x: Computer) => new FolderFiles({
  workspaceId: 'ws-folder', device: x.r.device, view: () => view(x.p, x.r), keys: () => heldKeys(x.p, x.r),
  write: async (ops, scope) => { const w = await writePack(x.p, x.r, ops, scope); x.r = w.record; return w.id; },
  cache: x.p.cache, folder: x.p.folder, uploads: path.join(t.path('uploads'), 'u'),
});

describe('records bound to their scope (R6-3-03)', () => {
  it('what someone outside a restricted project writes in the group\u2019s scope naming it reaches no member of it', async () => {
    const { a, b, c, scope } = await withProject();
    const lb = await linkFor(b);
    // C is not in P: a page, a paper's place and a name for P, and a file shared with P, all in the group's scope.
    const w = await writePack(c.p, c.r, [
      { record: 'inj-page', body: { kind: 'page', project: scope, body: { title: 'Planted', text: 'Not from P', workId: null, handout: false }, at } },
      { record: 'inj-place', body: { kind: 'membership', project: scope, body: { workId: 'work-open', collectionId: null }, at } },
      { record: scope, body: { kind: 'project', project: null, body: { name: 'Renamed by C', visibility: 'group' }, at } },
      { record: 'file-v-inj', body: { kind: FILE_KIND, project: null, body: { workId: 'work-open', versionId: 'v-inj', sha256: 'a'.repeat(64), size: 10, kind: 'pdf', label: 'x', fileName: 'x.pdf', blob: 'a'.repeat(52), grants: [{ id: 'g-inj', projectId: scope, by: 'c', at }] }, at } },
    ], GROUP_SCOPE);
    c.r = w.record;
    for (const x of [c, a, b]) await syncOnce(x);
    const got = records(await lb.link.send('GET', `${WS}/records`));
    expect(got.map((r) => r.id)).not.toContain('inj-page');
    expect(got.map((r) => r.id)).not.toContain('inj-place');
    const projects = json(await lb.link.send('GET', `${WS}/projects`))!.projects as { id: string; name: string }[];
    expect(projects.filter((p) => p.id === scope).map((p) => p.name)).toEqual(['Quiet']);
    const listed = await filesOf(b).send('GET', `${WS}/works/work-open/versions`);
    expect(listed.status).toBe(200);
    expect(((listed.json as { versions?: unknown[] }).versions ?? []).length).toBe(0);
  });

  it('a person taken off one restricted project, still in another, cannot shadow its records there: shown in neither, and no change goes to the other', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const p1 = await restrictProject(a.p, a.r, 'One');
    a.r = p1.record;
    const p2 = await restrictProject(a.p, a.r, 'Two');
    a.r = p2.record;
    for (const s of [p1.scope, p2.scope]) for (const x of [b!, c!]) a.r = await addProjectMember(a.p, a.r, s, await personOf(a, x));
    for (const x of [a, b!, c!, a, b!, c!]) await syncOnce(x);
    const w2 = await writePack(a.p, a.r, [{ record: 'secret-page', body: { kind: 'page', project: p2.scope, body: { title: 'Two\u2019s page', text: 'Only for two', workId: null, handout: false }, at } }], p2.scope);
    a.r = w2.record;
    for (const x of [a, b!, c!]) await syncOnce(x);
    a.r = await removeProjectMember(a.p, a.r, p2.scope, await personOf(a, c!));
    for (const x of [a, b!, c!, a, b!]) await syncOnce(x);

    // C writes, in One, a record with Two's page's identifier.
    const w1 = await writePack(c!.p, c!.r, [{ record: 'secret-page', body: { kind: 'page', project: p1.scope, body: { title: 'Copy', text: 'Planted in one', workId: null, handout: false }, at } }], p1.scope);
    c!.r = w1.record;
    for (const x of [c!, a, b!]) await syncOnce(x);
    const lb = await linkFor(b!);
    const got = records(await lb.link.send('GET', `${WS}/records`));
    expect(got.filter((r) => r.id === 'secret-page')).toEqual([]);
    expect(lb.link.ambiguous).toEqual(['secret-page']);
    expect(hiddenMessage(lb.link.hidden)).toBe('One record is in two projects at once and shown in neither. The records involved were written by Ada, Person 2. If you expected to see something that is missing, ask the group\u2019s owner.');
    // B changes it: refused here, and nothing is written in One.
    const before = (await view(b!.p, b!.r)).packs.length;
    const r = await lb.link.send('POST', `${WS}/records`, { ops: [{ opId: 'o1', action: 'edit', id: 'secret-page', kind: 'page', baseVersion: 1, projectId: p2.scope, body: { title: 'Two\u2019s page', text: 'B\u2019s change', workId: null, handout: false } } satisfies PushOp] });
    expect(answers(r)[0]!.status).not.toBe('accepted');
    expect((await view(b!.p, b!.r)).packs.length).toBe(before);
  });

  it('a person taken off a project copies one of its records into the group\u2019s scope: those in the project still see and change theirs, and the copy is named (R6-3b-06)', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const p = await restrictProject(a.p, a.r, 'Quiet');
    a.r = p.record;
    for (const x of [b!, c!]) a.r = await addProjectMember(a.p, a.r, p.scope, await personOf(a, x));
    for (const x of [a, b!, c!, a, b!, c!]) await syncOnce(x);
    const w = await writePack(a.p, a.r, [{ record: 'quiet-page', body: { kind: 'page', project: p.scope, body: { title: 'Quiet page', text: 'For the project', workId: null, handout: false }, at } }], p.scope);
    a.r = w.record;
    for (const x of [a, b!, c!]) await syncOnce(x);
    a.r = await removeProjectMember(a.p, a.r, p.scope, await personOf(a, c!));
    for (const x of [a, b!, c!, a, b!]) await syncOnce(x);
    // C, still a member of the group, writes in the group's scope a record with the project page's identifier.
    const copy = await writePack(c!.p, c!.r, [{ record: 'quiet-page', body: { kind: 'page', project: null, body: { title: 'Copy', text: 'Planted', workId: null, handout: false }, at } }]);
    c!.r = copy.record;
    for (const x of [c!, a, b!]) await syncOnce(x);
    const lb = await linkFor(b!);
    const got = records(await lb.link.send('GET', `${WS}/records`)).filter((r) => r.id === 'quiet-page');
    // The request reached the check: the copy is in B's replica, in the group's scope.
    expect((await view(b!.p, b!.r)).state!.records.has(`${GROUP_SCOPE}/quiet-page`)).toBe(true);
    expect(got.map((r) => (r.body as { title: string }).title)).toEqual(['Quiet page']);
    expect(got[0]!.projectId).toBe(p.scope);
    expect(lb.link.ambiguous).toEqual([]);
    expect(lb.link.hidden).toEqual([{ id: 'quiet-page', hiddenIn: [GROUP_SCOPE], shownIn: p.scope, by: ['Ada', 'Person 2'] }]);
    expect(hiddenMessage(lb.link.hidden)).toBe('One record is held in a project and in the group\u2019s own part under one identifier: the project\u2019s is shown, the other is not. The records involved were written by Ada, Person 2. If you expected to see something that is missing, ask the group\u2019s owner.');
    // B changes it: the change goes to the project.
    const r = await lb.link.send('POST', `${WS}/records`, { ops: [{ opId: 'o1', action: 'edit', id: 'quiet-page', kind: 'page', baseVersion: got[0]!.version, projectId: p.scope, body: { title: 'Quiet page', text: 'B\u2019s change', workId: null, handout: false } } satisfies PushOp] });
    expect(answers(r)[0]!.status).toBe('accepted');
    const vb = await view(b!.p, b!.r);
    expect(vb.state!.records.get(`${p.scope}/quiet-page`)!.heads.length).toBe(1);
    expect((vb.state!.records.get(`${p.scope}/quiet-page`)!.shown.body as { body: { text: string } }).body.text).toBe('B\u2019s change');
    expect(vb.state!.records.get(`${GROUP_SCOPE}/quiet-page`)!.heads.length).toBe(1);
  });

  it('one file version written in two scopes with other bytes: a project\u2019s own wins over the group\u2019s copy, and two projects that disagree list neither, whatever the order (R6-3b-07)', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const p1 = await restrictProject(a.p, a.r, 'One');
    a.r = p1.record;
    const p2 = await restrictProject(a.p, a.r, 'Two');
    a.r = p2.record;
    for (const s of [p1.scope, p2.scope]) for (const x of [b!, c!]) a.r = await addProjectMember(a.p, a.r, s, await personOf(a, x));
    for (const x of [a, b!, c!, a, b!, c!]) await syncOnce(x);
    const version = (id: string, sha: string, project: string, size = 10) => ({ kind: FILE_KIND, project: null, body: { workId: 'work-x', versionId: id, sha256: sha.repeat(64), size, kind: 'pdf', label: 'x', fileName: 'x.pdf', blob: 'a'.repeat(52), grants: [{ id: `g-${id}-${sha}`, projectId: project, by: 'a', at }] }, at });
    // A shares two versions in Two.
    a.r = (await writePack(a.p, a.r, [{ record: 'file-v-two', body: version('v-two', 'b', p2.scope) }, { record: 'file-v-own', body: version('v-own', 'b', p2.scope) }, { record: 'file-v-size', body: version('v-size', 'b', p2.scope) }], p2.scope)).record;
    for (const x of [a, b!, c!]) await syncOnce(x);
    a.r = await removeProjectMember(a.p, a.r, p2.scope, await personOf(a, c!));
    for (const x of [a, b!, c!, a, b!]) await syncOnce(x);
    // C, taken off Two, writes one with other bytes in One, and one in the group's scope for an open project.
    c!.r = (await writePack(c!.p, c!.r, [{ record: 'file-v-two', body: version('v-two', 'c', p1.scope) }], p1.scope)).record;
    // And one with the same bytes' digest but another size (R6-3c-06).
    c!.r = (await writePack(c!.p, c!.r, [{ record: 'file-v-size', body: version('v-size', 'b', p1.scope, 11) }], p1.scope)).record;
    c!.r = (await writePack(c!.p, c!.r, [{ record: 'file-v-own', body: version('v-own', 'c', 'project-open') }], GROUP_SCOPE)).record;
    for (const x of [c!, a, b!]) await syncOnce(x);
    const vb = await view(b!.p, b!.r);
    // The request reached the check: B holds both copies of each.
    for (const key of [`${p1.scope}/file-v-two`, `${p2.scope}/file-v-two`, `${p2.scope}/file-v-own`, `${GROUP_SCOPE}/file-v-own`, `${p1.scope}/file-v-size`, `${p2.scope}/file-v-size`]) expect(vb.state!.records.has(key)).toBe(true);
    const listed = (await filesOf(b!).send('GET', `${WS}/works/work-x/versions`)).json as { versions: { id: string; sha256: string }[] };
    expect(listed.versions.map((x) => [x.id, x.sha256[0]])).toEqual([['v-own', 'b']]);
  });
});
