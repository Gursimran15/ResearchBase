import fs from 'node:fs';
import path from 'node:path';
import type { Work } from '@researchbase/domain/types';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_MIGRATIONS, migrate } from '../db/migrations';
import { openDatabase, type Db } from '../db/sqlite';
import { FolderGroups, type FolderGroupsHost } from './groups';
import { FolderError, nodeFolderFs, type FolderFailure } from './folderFs';
import { memoryKeys } from './testing/memoryKeys';
import { tempDirs } from './testing/groupKit';


/**
 * One computer of a member cut on its own (ADR 0062 §3.3, §14.3; D-15 for a member's computer, K-111 (9)): a lost or
 * stolen computer stops counting, and stops reading what is written after, while its person stays with their others.
 */
const t = tempDirs();
const closing: (() => void)[] = [];
afterEach(() => {
  for (const c of closing.splice(0)) c();
  t.cleanup();
});

/** One computer whose shared folder refuses writes while `refuse.now` is set. */
async function computer(tag: string, again?: { keys: FolderGroupsHost['keys']; data: string }) {
  const data = again?.data ?? t.path(`data-${tag}`);
  const app: Db = openDatabase(path.join(data, 'app.db'));
  await migrate(app, APP_MIGRATIONS);
  const keys: FolderGroupsHost['keys'] = again?.keys ?? Object.assign(memoryKeys(), { available: async () => true, forget: async (): Promise<void> => undefined });
  const refuse: { now: FolderFailure | null; tried: number; unread: (rel: string) => boolean; as: FolderFailure } = { now: null, tried: 0, unread: () => false, as: 'placeholder' };
  const folderFs = (root: string) => {
    const real = nodeFolderFs(root);
    return { ...real, read: async (rel: string) => {
      // A file the provider has not brought to this computer yet (a placeholder), or one that cannot be read: read later.
      if (refuse.unread(rel)) throw new FolderError(refuse.as, rel, 'EIO');
      return real.read(rel);
    }, write: async (rel: string, bytes: Uint8Array, o?: { replace?: boolean }) => {
      if (refuse.now) { refuse.tried++; throw new FolderError(refuse.now, rel, refuse.now === 'full' ? 'ENOSPC' : 'EACCES'); }
      return real.write(rel, bytes, o);
    } };
  };
  const g = new FolderGroups(app, data, { keys, log: () => undefined, manual: true, folderFs });
  let open = true;
  const close = () => { if (open) { open = false; g.close(); app.close(); } };
  closing.push(close);
  await g.opened;
  return { g, refuse, keys, data, close };
}

type Computer = Awaited<ReturnType<typeof computer>>;
const round = async (...cs: Computer[]) => { for (const c of cs) await c.g.exchange(); };
const lib = (c: Computer, ws: string) => c.g.workspace(ws)!.library;
const paper = (id: string, title: string): Work => ({
  id, workspaceId: 'mine', entryType: 'article', title, authors: [{ given: 'Ada', family: 'Example' }], year: 2024, venue: 'Journal of Examples', abstract: 'Synthetic.', citationKey: `key-${id}`,
  keyAliases: [], keySource: 'researchbase', status: 'published', tags: ['mine-only'], addedAt: '2026-01-01T00:00:00Z', addedBy: 'me', importedFrom: 'bibtex', hasBody: false, citationCount: null, topics: [],
});
const titles = (c: Computer, ws: string) => lib(c, ws).view().papers.map((p) => p.title).sort();

/** The owner (A), a member (Grace) on two computers (B and B2), and a project they all write in. */
async function group() {
  const shared = t.path('shared');
  fs.mkdirSync(shared, { recursive: true });
  const a = await computer('a');
  const b = await computer('b');
  const b2 = await computer('b2');
  const { workspaceId: ws } = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
  const asked = await b.g.join({ folder: shared, code: await a.g.invite(ws, 'member'), name: 'Grace' });
  await a.g.approve(ws, (await a.g.requests(ws))[0]!.id, asked.checkCode);
  await round(a, b, a, b);
  const asked2 = await b2.g.join({ folder: shared, code: await b.g.inviteDevice(ws), name: 'Grace desk' });
  await b.g.exchange();
  await b.g.approve(ws, (await b.g.requests(ws)).find((r) => r.name === 'Grace desk')!.id, asked2.checkCode);
  for (let i = 0; i < 2; i++) await round(b, b2, a);
  expect(b2.g.list().find((x) => x.workspaceId === ws)?.state).toBe('open');
  const project = await a.g.createProject(ws, 'Reading');
  for (let i = 0; i < 2; i++) await round(a, b, b2);
  return { a, b, b2, ws, project, shared };
}

describe('one computer of a member cut on its own (§14.3, D-15)', () => {
  it('the owner cuts a member\u2019s lost computer: it stops counting and reads nothing written after, while the member writes on from their other one', async () => {
    const { a, b, b2, ws, project } = await group();
    lib(b2, ws).add([paper('mine-1', 'From the desk, before')], project, null);
    for (let i = 0; i < 2; i++) await round(b2, a, b);
    const grace = (await a.g.people(ws)).find((p) => p.name === 'Grace')!;
    expect(grace.computers).toBe(2);
    expect(grace.devices!.map((d) => [d.name, d.here, d.unread])).toEqual(expect.arrayContaining([['Grace', false, 0], ['Grace desk', false, 0]]));
    const desk = grace.devices!.find((d) => d.name === 'Grace desk')!.id;
    // Only the owner or an administrator cuts; a member cuts no computer, not even one of their own.
    await expect(b.g.removeComputer(ws, desk)).rejects.toMatchObject({ code: 'no-authority' });

    await a.g.removeComputer(ws, desk);
    // The desk writes on, not knowing yet; Grace's other computer and the owner write too.
    lib(b2, ws).add([paper('mine-2', 'From the desk, after')], project, null);
    await b2.g.exchange().catch(() => undefined);
    lib(a, ws).add([paper('mine-3', 'From the owner, after')], project, null);
    lib(b, ws).add([paper('mine-4', 'From the laptop, after')], project, null);
    for (let i = 0; i < 3; i++) await round(a, b, b2);
    const after = (await a.g.people(ws)).find((p) => p.name === 'Grace')!;
    expect([after.removed, after.role, after.devices!.map((d) => d.name)]).toEqual([false, 'member', ['Grace']]);
    // What the desk wrote before counts; what it wrote after counts for no one.
    for (const x of [a, b]) expect(titles(x, ws)).toEqual(['From the desk, before', 'From the laptop, after', 'From the owner, after']);
    // The desk stops: its group is locked, and its library is refused (that it holds no key of what is written after is
    // shown in cut.test.ts).
    expect(b2.g.list().find((x) => x.workspaceId === ws)?.state).toBe('locked');
    expect(() => lib(b2, ws).view()).toThrow(/access to this group ended/);
    // Grace's last computer is not cut: with none left, she could not add another.
    const laptop = after.devices![0]!.id;
    await expect(a.g.removeComputer(ws, laptop)).rejects.toMatchObject({ code: 'not-removable', message: expect.stringMatching(/only computer in the group.*Remove the person instead/) });
  });

  it('a computer cut is refused on a read that is not whole, also with "now", until that read is chosen; the owner\u2019s own computer is never cut here', async () => {
    const { a, b2, ws } = await group();
    const desk = (await a.g.people(ws)).find((p) => p.name === 'Grace')!.devices!.find((d) => d.name === 'Grace desk')!.id;
    a.refuse.unread = (rel) => rel.startsWith('ops/');
    await b2.g.createProject(ws, 'Written on the desk');
    await b2.g.exchange();
    await expect(a.g.removeComputer(ws, desk)).rejects.toMatchObject({ code: 'not-whole' });
    await expect(a.g.removeComputer(ws, desk, true)).rejects.toMatchObject({ code: 'not-whole' });
    expect((await a.g.people(ws)).find((p) => p.name === 'Grace')!.devices).toHaveLength(2);
    const own = (await a.g.people(ws)).find((p) => p.you)!.devices![0]!;
    expect(own.here).toBe(true);
    await expect(a.g.removeComputer(ws, own.id, false, true)).rejects.toMatchObject({ code: 'not-removable', message: expect.stringMatching(/this computer/) });
    await a.g.removeComputer(ws, desk, false, true);
    expect((await a.g.people(ws)).find((p) => p.name === 'Grace')!.devices!.map((d) => d.name)).toEqual(['Grace']);
  });

  it('a recovered owner cutting a computer whose writing it cannot read yet (R6-3-08): refused while the keys can come, cut once they have', async () => {
    const shared = t.path('shared');
    fs.mkdirSync(shared, { recursive: true });
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const ws = made.workspaceId;
    const b = await computer('b');
    const asked = await b.g.join({ folder: shared, code: await a.g.invite(ws, 'member'), name: 'Grace' });
    await a.g.approve(ws, (await a.g.requests(ws))[0]!.id, asked.checkCode);
    await round(b, a, b);
    const b2 = await computer('b2');
    const asked2 = await b2.g.join({ folder: shared, code: await b.g.inviteDevice(ws), name: 'Grace desk' });
    await b.g.exchange();
    await b.g.approve(ws, (await b.g.requests(ws)).find((r) => r.name === 'Grace desk')!.id, asked2.checkCode);
    for (let i = 0; i < 2; i++) await round(b, b2, a);
    const project = await a.g.createProject(ws, 'Reading');
    for (let i = 0; i < 2; i++) await round(a, b, b2);
    lib(b2, ws).add([paper('mine-1', 'Written on the desk')], project, null);
    await round(b2, b);
    a.close();
    // Every computer of the owner's is lost; a new one recovers, and holds no key yet that Grace's computers hold.
    const n = await computer('n');
    await n.g.recover({ folder: shared, code: made.recoveryCode, name: 'Ada new' });
    await n.g.exchange();
    const devices = (await n.g.people(ws)).find((p) => p.name === 'Grace')!.devices!;
    const desk = devices.find((d) => d.name === 'Grace desk')!;
    // Who wrote a pack is sealed inside it: what cannot be read yet under keys a computer held may be its, and is counted
    // so for each of Grace's computers alike.
    expect(desk.unread).toBeGreaterThan(0);
    expect(devices.find((d) => d.name === 'Grace')!.unread).toBe(desk.unread);
    await expect(n.g.removeComputer(ws, desk.id)).rejects.toMatchObject({ code: 'not-read-yet' });
    // Going past the read is not going past the keys (R6-4f-03).
    await expect(n.g.removeComputer(ws, desk.id, false, true)).rejects.toMatchObject({ code: 'not-read-yet' });
    // Once Grace's laptop has given the keys, nothing waits, and the desk is cut with what it wrote read.
    await b.g.exchange();
    await n.g.exchange();
    expect((await n.g.people(ws)).find((p) => p.name === 'Grace')!.devices!.find((d) => d.id === desk.id)!.unread).toBe(0);
    await n.g.removeComputer(ws, desk.id);
    for (let i = 0; i < 2; i++) await round(n, b);
    expect(titles(n, ws)).toEqual(['Written on the desk']);
    expect((await n.g.people(ws)).find((p) => p.name === 'Grace')!.devices!.map((d) => d.name)).toEqual(['Grace']);
  });

  it('a computer that wrote in a restricted project the owner is not in (R6-4f-01): the owner is told that waiting does not help and who can keep it; an administrator in the project cuts it, and what it wrote there stays', async () => {
    const shared = t.path('shared');
    fs.mkdirSync(shared, { recursive: true });
    const a = await computer('a');
    const { workspaceId: ws } = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const join = async (tag: string, name: string) => {
      const x = await computer(tag);
      const asked = await x.g.join({ folder: shared, code: await a.g.invite(ws, 'member'), name });
      await a.g.approve(ws, (await a.g.requests(ws)).find((r) => r.name === name)!.id, asked.checkCode);
      await round(x, a, x);
      return x;
    };
    const b = await join('b', 'Ben');
    const c = await join('c', 'Grace');
    const c2 = await computer('c2');
    const asked2 = await c2.g.join({ folder: shared, code: await c.g.inviteDevice(ws), name: 'Grace desk' });
    await c.g.exchange();
    await c.g.approve(ws, (await c.g.requests(ws)).find((r) => r.name === 'Grace desk')!.id, asked2.checkCode);
    for (let i = 0; i < 2; i++) await round(c, c2, a, b);
    const keyOf = async (name: string) => (await a.g.people(ws)).find((p) => p.name === name)!.key;
    // Ben, an administrator, makes a project only he and Grace are in; the desk writes in it.
    await a.g.setAdmin(ws, await keyOf('Ben'), true);
    for (let i = 0; i < 2; i++) await round(a, b);
    const quiet = await b.g.restrictProject(ws, 'Quiet results');
    await b.g.addProjectMember(ws, quiet, await keyOf('Grace'));
    for (let i = 0; i < 2; i++) await round(b, c, c2, a);
    lib(c2, ws).add([paper('mine-5', 'Written on the desk, in the project')], quiet, null);
    for (let i = 0; i < 2; i++) await round(c2, b, c, a);
    expect(titles(c, ws)).toEqual(['Written on the desk, in the project']);

    // The owner is not in the project: what the desk wrote there is counted apart, never as keys to wait for.
    const desk = (await a.g.people(ws)).find((p) => p.name === 'Grace')!.devices!.find((d) => d.name === 'Grace desk')!;
    expect([desk.unread, desk.outside]).toEqual([0, expect.any(Number)]);
    expect(desk.outside).toBeGreaterThan(0);
    // Grace is not protected: being added to the project, or an owner or administrator in it, keeps what the desk wrote.
    await expect(a.g.removeComputer(ws, desk.id)).rejects.toMatchObject({ code: 'not-in-project', message: expect.stringMatching(/restricted project this computer is not in\. Its keys come only to the project\u2019s members, so waiting does not help.*add yourself in Restricted projects to the restricted projects they are in and you are not \(or have an owner or an administrator add you\), wait until this computer has exchanged with the group, and do this again; or ask an owner or an administrator who is in those projects to do this instead\./) });
    // Ben, in the project, sees nothing unread of the desk's, and cuts it; what it wrote there stays for the project.
    const seenByBen = (await b.g.people(ws)).find((p) => p.name === 'Grace')!.devices!.find((d) => d.id === desk.id)!;
    expect([seenByBen.unread, seenByBen.outside]).toEqual([0, undefined]);
    await b.g.removeComputer(ws, desk.id);
    for (let i = 0; i < 2; i++) await round(b, c, a);
    for (const x of [b, c]) expect(titles(x, ws)).toEqual(['Written on the desk, in the project']);
    expect((await a.g.people(ws)).find((p) => p.name === 'Grace')).toMatchObject({ computers: 1, devices: [expect.objectContaining({ name: 'Grace' })] });
  });

  it('a computer already cut is not cut again (R6-4f-03): a second cut would name later tips, and what it wrote after the first would count again', async () => {
    const { a, b, b2, ws } = await group();
    const grace = (await a.g.people(ws)).find((p) => p.name === 'Grace')!;
    const desk = grace.devices!.find((d) => d.name === 'Grace desk')!.id;
    // Going past the wait for keys never goes past the read: a read that is not whole refuses the cut with readNow false.
    a.refuse.unread = (rel) => rel.startsWith('ops/');
    await b2.g.createProject(ws, 'Written on the desk');
    await b2.g.exchange();
    await expect(a.g.removeComputer(ws, desk, true, false)).rejects.toMatchObject({ code: 'not-whole' });
    a.refuse.unread = () => false;
    await a.g.removeComputer(ws, desk);
    // As from a People window opened before the cut.
    await expect(a.g.removeComputer(ws, desk)).rejects.toMatchObject({ code: 'not-removable', message: expect.stringMatching(/no longer in the group/) });
    for (let i = 0; i < 2; i++) await round(a, b);
    await expect(b.g.removeComputer(ws, desk)).rejects.toMatchObject({ code: 'no-authority' });
  });

  /** The group of `group()`, and Ben on computer C, made an administrator by the owner. */
  async function withAdmin() {
    const g = await group();
    const c = await computer('c');
    const asked = await c.g.join({ folder: g.shared, code: await g.a.g.invite(g.ws, 'member'), name: 'Ben' });
    await g.a.g.approve(g.ws, (await g.a.g.requests(g.ws)).find((r) => r.name === 'Ben')!.id, asked.checkCode);
    for (let i = 0; i < 2; i++) await round(g.a, c, g.b, g.b2);
    const ben = (await g.a.g.people(g.ws)).find((p) => p.name === 'Ben')!.key;
    await g.a.g.setAdmin(g.ws, ben, true);
    for (let i = 0; i < 2; i++) await round(g.a, c, g.b, g.b2);
    return { ...g, c };
  }
  const graceOn = async (x: Computer, ws: string) => (await x.g.people(ws)).find((p) => p.name === 'Grace')!;

  it('an administrator\u2019s cut stands when the owner later makes that person an administrator (R6-4f-03)', async () => {
    const { a, b, c, ws } = await withAdmin();
    const desk = (await graceOn(c, ws)).devices!.find((d) => d.name === 'Grace desk')!.id;
    await c.g.removeComputer(ws, desk);
    for (let i = 0; i < 2; i++) await round(c, a, b);
    expect(await graceOn(a, ws)).toMatchObject({ computers: 1 });
    // Grace becomes protected. The desk, already cut, is not among the computers the grant names, and was added before the
    // grant's tip, so it is not a protected computer and the cut stands as it was; the grant also adopts the cut, which
    // would keep it standing for a computer the grant named (the model's rule, named.test.ts).
    // Removing that adoption from grantAdmin leaves this test passing: here it is not what keeps the cut (R6-4f answers).
    await a.g.setAdmin(ws, (await graceOn(a, ws)).key, true);
    for (let i = 0; i < 2; i++) await round(a, b, c);
    for (const x of [a, b, c]) expect(await graceOn(x, ws)).toMatchObject({ computers: 1, devices: [expect.objectContaining({ name: 'Grace' })] });
  });

  it('two cutters, each one of the same person\u2019s computers, at once (R6-4f-03): both cuts stand, and the person, left with none, is still removed', async () => {
    const { a, b, b2, c, ws, shared } = await withAdmin();
    const devices = (await graceOn(a, ws)).devices!;
    // Neither has the other's cut: each sees two computers, so neither is the last. What A's cut writes has not reached C
    // when C cuts (its provider has not brought it), and C goes past the read.
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(path.join(dir, e.name)) : [path.relative(shared, path.join(dir, e.name)).split(path.sep).join('/')]);
    const before = new Set(files(shared));
    await a.g.removeComputer(ws, devices.find((d) => d.name === 'Grace')!.id);
    c.refuse.unread = (rel) => !before.has(rel);
    await c.g.removeComputer(ws, devices.find((d) => d.name === 'Grace desk')!.id, false, true);
    c.refuse.unread = () => false;
    for (let i = 0; i < 2; i++) await round(a, c);
    for (const x of [a, c]) expect(await graceOn(x, ws)).toMatchObject({ removed: false, computers: 0, devices: [] });
    await round(b, b2);
    for (const x of [b, b2]) expect(x.g.list().find((w) => w.workspaceId === ws)?.state).toBe('locked');
    await a.g.removePerson(ws, (await graceOn(a, ws)).key);
    for (let i = 0; i < 2; i++) await round(a, c);
    for (const x of [a, c]) expect(await graceOn(x, ws)).toMatchObject({ removed: true });
  });

  /** `withAdmin()`, Ben on a second computer, and a restricted project of Ben's with Grace in it and not the owner. */
  async function benProject() {
    const g = await withAdmin();
    const c2 = await computer('c2');
    const asked = await c2.g.join({ folder: g.shared, code: await g.c.g.inviteDevice(g.ws), name: 'Ben desk' });
    await g.c.g.exchange();
    await g.c.g.approve(g.ws, (await g.c.g.requests(g.ws)).find((r) => r.name === 'Ben desk')!.id, asked.checkCode);
    for (let i = 0; i < 2; i++) await round(g.c, c2, g.a, g.b, g.b2);
    const keyOf = async (name: string) => (await g.a.g.people(g.ws)).find((p) => p.name === name)!.key;
    const quiet = await g.c.g.restrictProject(g.ws, 'Quiet results');
    await g.c.g.addProjectMember(g.ws, quiet, await keyOf('Grace'));
    for (let i = 0; i < 2; i++) await round(g.c, c2, g.b, g.b2, g.a);
    return { ...g, c2, quiet, keyOf };
  }
  const outsideOf = async (x: Computer, ws: string, name: string) => (await x.g.people(ws)).find((p) => p.name === name)!;

  it('an administrator\u2019s computer that wrote in his own restricted project, the owner not in it (R6-4g-01): only being added keeps it; once added, the owner cuts it and it stays', async () => {
    const { a, c, c2, ws, quiet, keyOf } = await benProject();
    lib(c2, ws).add([paper('mine-7', 'Written on Ben\u2019s desk')], quiet, null);
    for (let i = 0; i < 2; i++) await round(c2, c, a);
    const desk = (await outsideOf(a, ws, 'Ben')).devices!.find((d) => d.name === 'Ben desk')!;
    expect(desk.outside).toBeGreaterThan(0);
    // Ben is protected: no administrator may cut his computer, so only being added to the project is offered.
    const refused = a.g.removeComputer(ws, desk.id);
    await expect(refused).rejects.toMatchObject({ code: 'not-in-project', message: expect.stringMatching(/add yourself in Restricted projects to the restricted projects they are in and you are not \(or have an owner or an administrator add you\), wait until this computer has exchanged with the group, and do this again\.$/) });
    await expect(a.g.removeComputer(ws, desk.id)).rejects.toThrow(/^(?![\s\S]*to do this instead)/);
    // Ben adds the owner; once the owner's computer has the project's keys, nothing is outside and the cut keeps the paper.
    await c.g.addProjectMember(ws, quiet, await keyOf('Ada'));
    for (let i = 0; i < 2; i++) await round(c, a);
    expect((await outsideOf(a, ws, 'Ben')).devices!.find((d) => d.id === desk.id)).toMatchObject({ unread: 0 });
    expect((await outsideOf(a, ws, 'Ben')).devices!.find((d) => d.id === desk.id)!.outside).toBeUndefined();
    await a.g.removeComputer(ws, desk.id);
    for (let i = 0; i < 2; i++) await round(a, c);
    for (const x of [a, c]) expect(titles(x, ws)).toEqual(['Written on Ben\u2019s desk']);
  });

  it('a project no one with authority is in any more (R6-4h-01): the owner adds herself, the keys come from a member\u2019s other computer, and the cut keeps the work', async () => {
    const { a, b, b2, c, ws, quiet, keyOf } = await benProject();
    // Ben made the project with Grace; the owner ends his administration: he stays in it without authority.
    await a.g.setAdmin(ws, await keyOf('Ben'), false);
    for (let i = 0; i < 2; i++) await round(a, c, b, b2);
    expect((await outsideOf(a, ws, 'Ben')).role).toBe('member');
    lib(b2, ws).add([paper('mine-9', 'Written on Grace\u2019s desk')], quiet, null);
    for (let i = 0; i < 2; i++) await round(b2, b, a);
    const desk = (await outsideOf(a, ws, 'Grace')).devices!.find((d) => d.name === 'Grace desk')!;
    expect(desk.outside).toBeGreaterThan(0);
    // The way the words name first is one the owner has: adding herself, though no one with authority is in the project.
    await expect(a.g.removeComputer(ws, desk.id)).rejects.toMatchObject({ code: 'not-in-project', message: expect.stringMatching(/add yourself in Restricted projects to the restricted projects they are in and you are not/) });
    await a.g.addProjectMember(ws, quiet, await keyOf('Ada'));
    // Only Grace's other computer and the owner's exchange: a plain member's computer gives the project's keys.
    for (let i = 0; i < 3; i++) await round(a, b);
    const after = (await outsideOf(a, ws, 'Grace')).devices!.find((d) => d.id === desk.id)!;
    expect([after.unread, after.outside]).toEqual([0, undefined]);
    await a.g.removeComputer(ws, desk.id);
    for (let i = 0; i < 2; i++) await round(a, b);
    for (const x of [a, b]) expect(titles(x, ws)).toEqual(['Written on Grace\u2019s desk']);
  });

  it('a removal, a role change and a taking off by someone outside the project are refused alike (R6-4g-07); making a reader a member is not (R6-4g-05)', async () => {
    const { a, b, c, c2, ws, quiet, keyOf } = await benProject();
    lib(b, ws).add([paper('mine-8', 'Written by Grace in the project')], quiet, null);
    for (let i = 0; i < 2; i++) await round(b, c, c2, a);
    const grace = await keyOf('Grace');
    expect((await outsideOf(a, ws, 'Grace')).outside).toBeGreaterThan(0);
    // Grace is not protected: both ways are said.
    const both = { code: 'not-in-project', message: expect.stringMatching(/have an owner or an administrator add you\), wait until this computer has exchanged with the group, and do this again; or ask an owner or an administrator who is in those projects to do this instead\./) };
    await expect(a.g.removePerson(ws, grace)).rejects.toMatchObject(both);
    await expect(a.g.setRole(ws, grace, 'reader')).rejects.toMatchObject(both);
    await expect(a.g.removeProjectMember(ws, quiet, grace)).rejects.toMatchObject(both);
    // Made a reader now; made a member again without being asked, though what she wrote there is still outside.
    await a.g.setRole(ws, grace, 'reader', true);
    for (let i = 0; i < 2; i++) await round(a, b, c);
    expect((await outsideOf(a, ws, 'Grace'))).toMatchObject({ role: 'reader' });
    expect((await outsideOf(a, ws, 'Grace')).outside).toBeGreaterThan(0);
    await a.g.setRole(ws, grace, 'member');
    for (let i = 0; i < 2; i++) await round(a, b, c);
    expect(await outsideOf(c, ws, 'Grace')).toMatchObject({ role: 'member' });
  });

  it('the grant\u2019s adoption keeps an administrator\u2019s cut standing (R6-4g-07): the owner\u2019s other computer, which has not received the cut, also makes her an administrator and names the cut computer', async () => {
    const { a, b, b2, c, ws, shared } = await withAdmin();
    const a2 = await computer('a2');
    const asked = await a2.g.join({ folder: shared, code: await a.g.inviteDevice(ws), name: 'Ada laptop' });
    await a.g.exchange();
    await a.g.approve(ws, (await a.g.requests(ws)).find((r) => r.name === 'Ada laptop')!.id, asked.checkCode);
    for (let i = 0; i < 2; i++) await round(a, a2, b, b2, c);
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(path.join(dir, e.name)) : [path.relative(shared, path.join(dir, e.name)).split(path.sep).join('/')]);
    const before = new Set(files(shared));
    // Ben cuts Grace's desk; the owner's desk receives it and makes Grace an administrator, adopting the cut.
    const desk = (await graceOn(c, ws)).devices!.find((d) => d.name === 'Grace desk')!.id;
    await c.g.removeComputer(ws, desk);
    await a.g.exchange();
    const grace = (await graceOn(a, ws)).key;
    await a.g.setAdmin(ws, grace, true);
    // The owner's laptop has received neither, sees the desk still active, and makes Grace an administrator too: its
    // grant names the desk, which so becomes a protected computer, on which an administrator's cut counts only adopted.
    a2.refuse.unread = (rel) => !before.has(rel);
    await a2.g.setAdmin(ws, grace, true, true);
    a2.refuse.unread = () => false;
    for (let i = 0; i < 2; i++) await round(a, a2, b, c);
    for (const x of [a, a2, b, c]) expect(await graceOn(x, ws)).toMatchObject({ computers: 1, devices: [expect.objectContaining({ name: 'Grace' })] });
  });
});
