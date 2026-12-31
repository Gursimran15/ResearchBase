import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_MIGRATIONS, migrate } from '../db/migrations';
import { openDatabase, type Db } from '../db/sqlite';
import { FolderGroups, MASS_MISSING, readJson, STUCK_MS, writeJson, type FolderGroupsHost } from './groups';
import { FolderError, nodeFolderFs, type FolderFailure } from './folderFs';
import { memoryKeys } from './testing/memoryKeys';
import { tempDirs } from './testing/groupKit';

/**
 * A shared folder that refuses this computer's writes (review R6-4-02, D-10): a full disk or quota, a folder one may only
 * view, a file another program holds. What the computer could not write is told, with what to do, and written when the
 * folder takes it again; nothing is shown as shared that is only on this computer.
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
const statusOf = (c: Awaited<ReturnType<typeof computer>>, ws: string) => c.g.list().find((x) => x.workspaceId === ws)!.folderStatus!;

async function two() {
  const shared = t.path('shared');
  fs.mkdirSync(shared, { recursive: true });
  const a = await computer('a');
  const b = await computer('b');
  const { workspaceId: ws, recoveryCode } = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
  const code = await a.g.invite(ws, 'member');
  const asked = await b.g.join({ folder: shared, code, name: 'Grace' });
  const [request] = await a.g.requests(ws);
  await a.g.approve(ws, request!.id, asked.checkCode);
  for (let i = 0; i < 2; i++) { await a.g.exchange(); await b.g.exchange(); }
  expect(b.g.list().find((x) => x.workspaceId === ws)?.state).toBe('open');
  return { shared, a, b, ws, recoveryCode };
}
const projectsOf = async (c: Awaited<ReturnType<typeof computer>>, ws: string) => (c.g.workspace(ws)!.library.view().directory?.projects ?? []).map((p) => p.name);

describe('a shared folder that refuses writes (R6-4-02)', () => {
  for (const [kind, words] of [['full', /no space left/], ['locked', /may edit the folder in your provider, not only view it/]] as const) {
    it(`${kind}: a change made meanwhile is told as only on this computer, with what to do; it is written when the folder takes it`, async () => {
      const { a, b, ws } = await two();
      expect(statusOf(a, ws)).toMatchObject({ unsent: 0, refused: null });
      a.refuse.now = kind;
      await a.g.createProject(ws, 'Caching');
      await a.g.exchange();
      // The request reached the folder's writer, which refused it: the window says so, and why.
      expect(a.refuse.tried).toBeGreaterThan(0);
      const told = statusOf(a, ws);
      expect(told).toMatchObject({ refused: kind });
      expect(told.unsent).toBeGreaterThan(0);
      expect(told.message).toMatch(/only on this computer/);
      expect(told.message).toMatch(words);
      expect(told.message).toMatch(/Exchange now/);
      await b.g.exchange();
      expect(await projectsOf(b, ws)).not.toContain('Caching');
      // The folder takes writes again: the next look writes what waited, says nothing more, and B receives it.
      a.refuse.now = null;
      await a.g.exchange();
      expect(statusOf(a, ws)).toMatchObject({ unsent: 0, refused: null });
      expect(statusOf(a, ws).message ?? '').not.toMatch(/only on this computer/);
      await b.g.exchange();
      await b.g.exchange();
      expect(await projectsOf(b, ws)).toContain('Caching');
    });
  }

  it('a request to join the folder refused is told on the joining computer, and reaches the owner once written', async () => {
    const shared = t.path('shared');
    fs.mkdirSync(shared, { recursive: true });
    const a = await computer('a');
    const b = await computer('b');
    const { workspaceId: ws } = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const code = await a.g.invite(ws, 'member');
    b.refuse.now = 'locked';
    const asked = await b.g.join({ folder: shared, code, name: 'Grace' });
    await b.g.exchange();
    expect(b.refuse.tried).toBeGreaterThan(0);
    const told = statusOf(b, asked.workspaceId);
    expect(told).toMatchObject({ unsent: 1, refused: 'locked' });
    expect(told.message).toMatch(/only on this computer/);
    expect(await a.g.requests(ws)).toEqual([]);
    b.refuse.now = null;
    await b.g.exchange();
    expect(statusOf(b, asked.workspaceId)).toMatchObject({ unsent: 0, refused: null });
    expect((await a.g.requests(ws)).map((r) => r.name)).toEqual(['Grace']);
  });
});

describe('flows that cut or judge what someone wrote wait for a whole read of the folder (R6-4-03)', () => {
  it('a removal while a file is still arriving is refused with what to do; chosen now, it goes on', async () => {
    const { a, b, ws } = await two();
    await b.g.createProject(ws, 'Written by Grace');
    await b.g.exchange();
    const [grace] = (await a.g.people(ws)).filter((x) => x.name === 'Grace');
    // B's newest pack has not arrived on A's computer.
    a.refuse.unread = (rel) => rel.startsWith('ops/');
    await expect(a.g.removePerson(ws, grace!.key)).rejects.toMatchObject({ code: 'not-whole', message: expect.stringMatching(/have not arrived on this computer yet.*try again/) });
    await expect(a.g.setRole(ws, grace!.key, 'reader')).rejects.toMatchObject({ code: 'not-whole' });
    await expect(a.g.setAdmin(ws, grace!.key, true)).rejects.toMatchObject({ code: 'not-whole' });
    // Going past the wait for keys is not going past the read (R6-4c-02).
    await expect(a.g.removePerson(ws, grace!.key, true)).rejects.toMatchObject({ code: 'not-whole' });
    await expect(a.g.setRole(ws, grace!.key, 'reader', true)).rejects.toMatchObject({ code: 'not-whole' });
    expect((await a.g.people(ws)).find((x) => x.key === grace!.key)).toMatchObject({ removed: false, role: 'member' });
    await a.g.removePerson(ws, grace!.key, false, true);
    expect((await a.g.people(ws)).find((x) => x.key === grace!.key)).toMatchObject({ removed: true });
  });

  it('a recovery on a read that is not whole cuts nothing at once; the cut is the group\u2019s, once the files have arrived', async () => {
    const shared = t.path('shared');
    fs.mkdirSync(shared, { recursive: true });
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    await a.g.createProject(made.workspaceId, 'Caching');
    await a.g.exchange();
    a.close();
    // Every computer of the owner is lost; a new one recovers while a pack is still arriving.
    const n = await computer('n');
    n.refuse.unread = (rel) => rel.startsWith('ops/');
    const back = await n.g.recover({ folder: shared, code: made.recoveryCode, name: 'New laptop' });
    expect(back.lost).toBe(1);
    const lostBefore = await n.g.lostComputers(back.workspaceId);
    expect(lostBefore?.lost).toHaveLength(1);
    await expect(n.g.cutLost(back.workspaceId, made.recoveryCode)).rejects.toMatchObject({ code: 'not-whole' });
    await expect(n.g.cutLost(back.workspaceId, made.recoveryCode, true)).rejects.toMatchObject({ code: 'not-whole' });
    n.refuse.unread = () => false;
    await n.g.exchange();
    await n.g.cutLost(back.workspaceId, made.recoveryCode);
    expect((await n.g.lostComputers(back.workspaceId))?.lost ?? []).toEqual([]);
  });

  it('after a recovery, going past the read does not go past the keys a member still holds, nor the other way (R6-4c-02)', async () => {
    const { a, b, ws, shared, recoveryCode: code } = await two();
    await a.g.createProject(ws, 'Written by Ada');
    await a.g.exchange();
    await b.g.exchange();
    a.close();
    // The owner's only computer is lost; a new one recovers while a pack is still arriving, and Grace's computer, which
    // holds the group's keys, has not looked since.
    const n = await computer('n');
    n.refuse.unread = (rel) => rel.startsWith('ops/');
    const back = await n.g.recover({ folder: shared, code, name: 'New laptop' });
    expect(back.workspaceId).toBe(ws);
    await expect(n.g.cutLost(ws, code, false, undefined, true)).rejects.toMatchObject({ code: 'keys-to-come' });
    await expect(n.g.cutLost(ws, code, true)).rejects.toMatchObject({ code: 'not-whole' });
    expect((await n.g.lostComputers(ws))?.lost).toHaveLength(1);
  });
});

describe('this computer\u2019s own files of a folder group, damaged (R6-4-09)', () => {
  const own = (data: string, file: string) => fs.readdirSync(path.join(data, 'folder-groups')).filter((d) => d.startsWith('g-')).map((d) => path.join(data, 'folder-groups', d, file));

  it('a record or link state cut to nothing at a crash is read from the copy kept before its last write', async () => {
    const { a, ws } = await two();
    await a.g.createProject(ws, 'Caching');
    await a.g.exchange();
    a.close();
    for (const f of [...own(a.data, 'record.json'), ...own(a.data, 'link.json')]) {
      expect(fs.existsSync(`${f}.prev`), f).toBe(true);
      fs.writeFileSync(f, '');
    }
    const again = await computer('a', { keys: a.keys, data: a.data });
    await again.g.exchange();
    expect(again.g.list().find((x) => x.workspaceId === ws)?.state).toBe('open');
    expect((again.g.workspace(ws)!.library.view().directory?.projects ?? []).map((p) => p.name)).toContain('Caching');
  });

  it('a record that cannot be read at all is listed as unavailable, and can be removed so that the group is joined again', async () => {
    const { a, ws, shared } = await two();
    a.close();
    for (const f of own(a.data, 'record.json')) { fs.writeFileSync(f, ''); fs.writeFileSync(`${f}.prev`, '{'); }
    const again = await computer('a', { keys: a.keys, data: a.data });
    expect(again.g.list().find((x) => x.workspaceId === ws)).toMatchObject({ state: 'unavailable', folder: shared });
    expect(again.g.has(ws)).toBe(true);
    await again.g.forget(ws);
    expect(again.g.list()).toEqual([]);
    expect(own(a.data, 'record.json')).toEqual([]);
    // The folder is free for this computer again: it is no longer refused as one it already uses.
    await expect(again.g.create({ folder: shared, groupName: 'Another', personName: 'Ada' })).rejects.toMatchObject({ message: expect.stringMatching(/already holds a group/) });
  });

  it('removing a record that cannot be read, held up by another program, is finished at the next start (R6-4h-03)', async () => {
    const { a, ws } = await two();
    a.close();
    for (const f of own(a.data, 'record.json')) { fs.writeFileSync(f, ''); fs.writeFileSync(`${f}.prev`, '{'); }
    const dirs = own(a.data, '').map((d) => path.resolve(d));
    const again = await computer('a', { keys: a.keys, data: a.data });
    const held = Object.assign(new Error('EPERM: operation not permitted, unlink'), { code: 'EPERM' });
    const rm = vi.spyOn(fs, 'rmSync').mockImplementation(() => { throw held; });
    try {
      await again.g.forget(ws);
    } finally {
      rm.mockRestore();
    }
    expect(again.g.list()).toEqual([]);
    for (const d of dirs) expect(fs.existsSync(d)).toBe(true);
    again.close();
    await computer('a', { keys: a.keys, data: a.data });
    for (const d of dirs) expect(fs.existsSync(d)).toBe(false);
  });

  it('a group whose copy cannot be opened is listed once, as unavailable, and one removal takes it off (R6-4b-03)', async () => {
    const { a, ws } = await two();
    a.close();
    // The workspace's folder is no folder: opening it fails after the record was read.
    for (const f of own(a.data, 'workspace')) { fs.rmSync(f, { recursive: true, force: true }); fs.writeFileSync(f, 'not a folder'); }
    const again = await computer('a', { keys: a.keys, data: a.data });
    expect(again.g.list().filter((x) => x.workspaceId === ws)).toEqual([expect.objectContaining({ state: 'unavailable' })]);
    await again.g.forget(ws);
    expect(again.g.list()).toEqual([]);
    expect(again.g.has(ws)).toBe(false);
  });

  it('a save after reading the copy kept before keeps that copy, not the file that could not be read (R6-4b-04)', () => {
    const f = path.join(t.path('json'), 'record.json');
    fs.writeFileSync(f, '');
    fs.writeFileSync(`${f}.prev`, JSON.stringify({ v: 1 }));
    expect(readJson(f)).toEqual({ v: 1 });
    writeJson(f, { v: 2 });
    expect(readJson(f)).toEqual({ v: 2 });
    // Had the save stopped before taking the file's place, the copy kept before would still be readable.
    expect(JSON.parse(fs.readFileSync(`${f}.prev`, 'utf8'))).toEqual({ v: 1 });
    writeJson(f, { v: 3 });
    expect(JSON.parse(fs.readFileSync(`${f}.prev`, 'utf8'))).toEqual({ v: 2 });
  });
});

describe('a file the provider never delivers (R6-4-14)', () => {
  it.each(['placeholder', 'other'] as const)('%s: is named after half an hour, with what to do; once it arrives the card says so no longer', async (failure) => {
    const { a, b, ws } = await two();
    await b.g.createProject(ws, 'Written by Grace');
    await b.g.exchange();
    a.refuse.as = failure;
    a.refuse.unread = (rel) => rel.startsWith('ops/');
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(start);
      await a.g.exchange();
      const first = a.g.list().find((x) => x.workspaceId === ws)!.folderStatus!;
      expect(first.complete).toBe(false);
      expect(first.message).not.toMatch(/half an hour/);
      clock.mockReturnValue(start + STUCK_MS + 1000);
      await a.g.exchange();
      const later = a.g.list().find((x) => x.workspaceId === ws)!.folderStatus!;
      expect(later.message).toMatch(/has not arrived on this computer for over half an hour: ops\/[^ ]+\.rbpack.*Always keep on this device/);
      // A file that is not the group's, and what waits meanwhile (R6-4b-02).
      expect(later.message).toMatch(/If it is not one of the group\u2019s files, delete it in your provider\. Until it has arrived or is gone, this computer gives the group\u2019s keys to no new computer/);
      a.refuse.unread = () => false;
      await a.g.exchange();
      expect(a.g.list().find((x) => x.workspaceId === ws)!.folderStatus!.message ?? '').not.toMatch(/half an hour/);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('most of the group\u2019s files gone from the folder (R6-4-05)', () => {
  it('the card says what ResearchBase does and what to do; what is new is still written; a removal waits', async () => {
    const { a, b, ws, shared } = await two();
    for (let i = 0; i < 6; i++) await a.g.createProject(ws, `Project ${i}`);
    for (let i = 0; i < 2; i++) { await a.g.exchange(); await b.g.exchange(); }
    const all = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(path.join(d, e.name)) : [path.join(d, e.name)]));
    // Deleted, as by someone with the folder; kept aside as the provider's recycle bin keeps them.
    const bin = t.path('bin');
    const deleted = all(shared).filter((f) => f.includes(`${path.sep}ops${path.sep}`) || f.includes(`${path.sep}keys${path.sep}`));
    for (const [i, f] of deleted.entries()) fs.renameSync(f, path.join(bin, String(i)));
    const packsBefore = all(path.join(shared, 'ops')).length;
    await a.g.createProject(ws, 'Written meanwhile');
    await a.g.exchange();
    const s = statusOf(a, ws);
    expect(s).toMatchObject({ massMissing: true, message: MASS_MISSING });
    expect(s.message).not.toMatch(/choose/);
    expect(all(path.join(shared, 'ops')).length, 'the new change is written').toBeGreaterThan(packsBefore);
    const [grace] = (await a.g.people(ws)).filter((x) => x.name === 'Grace');
    await expect(a.g.removePerson(ws, grace!.key)).rejects.toMatchObject({ code: 'not-whole', message: expect.stringMatching(/Most of the group\u2019s files are gone/) });
    // An administrator is made or ended only on a whole read, unless the owner chooses now (R6-4b-01).
    await expect(a.g.setAdmin(ws, grace!.key, true)).rejects.toMatchObject({ code: 'not-whole' });
    await a.g.setAdmin(ws, grace!.key, true, true);
    expect((await a.g.people(ws)).find((x) => x.key === grace!.key)).toMatchObject({ role: 'admin' });
    // Ending it likewise: refused on the read, done when chosen (R6-4c-07).
    await expect(a.g.setAdmin(ws, grace!.key, false)).rejects.toMatchObject({ code: 'not-whole' });
    await a.g.setAdmin(ws, grace!.key, false, true);
    expect((await a.g.people(ws)).find((x) => x.key === grace!.key)).toMatchObject({ role: 'member' });
    await a.g.setAdmin(ws, grace!.key, true, true);
    expect((await a.g.people(ws)).find((x) => x.key === grace!.key)).toMatchObject({ role: 'admin' });
    // Restored from the recycle bin (D-11): the card says nothing more of it, and the group works on, on both computers.
    for (const [i, f] of deleted.entries()) fs.renameSync(path.join(bin, String(i)), f);
    for (let i = 0; i < 2; i++) { await a.g.exchange(); await b.g.exchange(); }
    for (const x of [a, b]) expect(statusOf(x, ws)).toMatchObject({ massMissing: false, complete: true });
    expect(statusOf(a, ws).message ?? '').not.toMatch(/gone from the shared folder/);
    expect(await projectsOf(b, ws)).toEqual(expect.arrayContaining(['Project 0', 'Project 5', 'Written meanwhile']));
  });
});
