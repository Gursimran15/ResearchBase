import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeFolderFs, type FolderFs } from './folderFs';
import { approve, completeJoin, createGroup, GroupError, invite, pendingRequests, requestToJoin, view, writePack, type GroupRecord, type Ports } from './group';
import { decodeInvitation, encodeInvitation } from './invitation';
import { MARKER } from './layout';
import { applyScan, scan } from './scan';
import { memoryKeys } from './testing/memoryKeys';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const dir = (tag: string): FolderFs => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `rb-group-${tag}-`)));
  dirs.push(d);
  return nodeFolderFs(d);
};
const FAST = { N: 2 ** 10, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };

/** Two computers sharing one folder (a plain folder here; the stand-in synchronizer is M4's). */
function computers() {
  const folder = dir('shared');
  const a: Ports = { keys: memoryKeys(), folder, cache: dir('cache-a') };
  const b: Ports = { keys: memoryKeys(), folder, cache: dir('cache-b') };
  const c: Ports = { keys: memoryKeys(), folder, cache: dir('cache-c') };
  return { folder, a, b, c };
}
/** A scan of the folder into a computer's cache, publishing what it decided, as the application's loop would. */
async function sync(p: Ports, r: GroupRecord): Promise<GroupRecord> {
  const s = await scan(p.folder, p.cache, r.memory, { now: Date.now(), random: () => 0, founding: undefined });
  await applyScan(p.folder, p.cache, s);
  return { ...r, memory: s.memory };
}

describe('folder groups: create, invite, join, approve, write (ADR 0062 §7)', () => {
  it('computer A creates; B joins as a member with the check code; each reads the other\u2019s writing', async () => {
    const { folder, a, b } = computers();
    const created = await createGroup(a, { groupName: 'Reading group', personName: 'Ada' });
    let ra = created.record;
    expect(created.recoveryCode).toMatch(/^[a-z2-7]{5}(-[a-z2-7]{5}){4}-?[a-z2-7]*$/i);
    const marker = JSON.parse(new TextDecoder().decode(await folder.read(MARKER)));
    expect(marker).toEqual({ format: 'researchbase-group/1', found: ra.found, group: ra.group });
    const va = await view(a, ra);
    expect(va.standing).toEqual({ kind: 'ready' });
    expect(va.groupName).toBe('Reading group');

    const inv = await invite(a, ra, 'member');
    ra = inv.record;
    const joined = await requestToJoin(b, inv.code, 'Grace', FAST);
    let rb = joined.record;
    const spoken = await joined.checkCode;
    // B cannot read the group yet: it holds no charter key.
    rb = await sync(b, rb);
    expect((await view(b, rb)).standing).toEqual({ kind: 'no-key' });

    ra = await sync(a, ra);
    const pending = await pendingRequests(a, ra);
    expect(pending.map((x) => [x.name, x.device, x.role, x.admitted])).toEqual([['Grace', rb.device, 'member', false]]);
    await expect(approve(a, ra, pending[0]!, 'aaaa-bbbb-cccc', FAST)).rejects.toMatchObject({ code: 'check-code' });
    ra = await approve(a, ra, pending[0]!, spoken, FAST);

    const after = await view(a, ra);
    expect(after.problems).toEqual([]);
    const grace = after.state!.charter.devices.get(rb.device)!;
    expect(grace.state).toBe('active');
    expect(after.state!.charter.persons.get(grace.person)!.role).toBe('member');
    expect(after.names.get(rb.device)).toBe('Grace');
    // The same request cannot be approved twice (contract 5).
    const again = await pendingRequests(a, ra);
    expect(again[0]!.admitted).toBe(true);
    await expect(approve(a, ra, again[0]!, spoken, FAST)).rejects.toMatchObject({ code: 'already-admitted' });

    rb = await sync(b, rb);
    const done = await completeJoin(b, rb);
    rb = done.record;
    expect(done.view.standing).toEqual({ kind: 'ready' });
    expect(rb.joining).toBeUndefined();
    expect(rb.writes).toBe(grace.admit);
    expect(rb.authority).toBeNull();

    const wb = await writePack(b, rb, [{ record: 'note:1', body: { text: 'Written on B' } }]);
    rb = wb.record;
    const wa = await writePack(a, ra, [{ record: 'paper:1', body: { title: 'Shared by A' } }]);
    ra = wa.record;
    ra = await sync(a, ra);
    rb = await sync(b, rb);
    for (const [p, r] of [[a, ra], [b, rb]] as const) {
      const v = await view(p, r);
      expect(v.state!.validPacks.has(wa.id) && v.state!.validPacks.has(wb.id), r.device).toBe(true);
      expect([...v.state!.records.values()].map((x) => JSON.stringify(x)).join()).toContain('Written on B');
    }
  });

  it('a reader joins and reads, and writes nothing; a member cannot invite', async () => {
    const { a, b } = computers();
    let ra = (await createGroup(a, { groupName: 'G', personName: 'Ada' })).record;
    const inv = await invite(a, ra, 'reader');
    ra = inv.record;
    const j = await requestToJoin(b, inv.code, 'Lin', FAST);
    let rb = j.record;
    ra = await sync(a, ra);
    const [req] = await pendingRequests(a, ra);
    ra = await approve(a, ra, req!, await j.checkCode, FAST);
    rb = (await completeJoin(b, await sync(b, rb))).record;
    expect(rb.writes).toBeNull();
    await expect(writePack(b, rb, [])).rejects.toMatchObject({ code: 'no-authority' });
    await expect(invite(b, rb, 'member')).rejects.toMatchObject({ code: 'no-authority' });
    const pa = await writePack(a, ra, [{ record: 'paper:2', body: { title: 'For readers too' } }]);
    rb = await sync(b, rb);
    expect((await view(b, rb)).state!.validPacks.has(pa.id)).toBe(true);
  });

  it('a code for another group is refused by the marker before anything is written, and a changed code is not a code', async () => {
    const { folder, a, b } = computers();
    const ra = (await createGroup(a, { groupName: 'G', personName: 'Ada' })).record;
    const inv = await invite(a, ra, 'member');
    const other = { ...decodeInvitation(inv.code)!, group: 'g-elsewhere' };
    await expect(requestToJoin(b, encodeInvitation(other), 'Lin', FAST)).rejects.toMatchObject({ code: 'not-this-group' });
    await expect(requestToJoin(b, inv.code.slice(0, -2) + 'xx', 'Lin', FAST)).rejects.toBeInstanceOf(GroupError);
    expect(await folder.list('requests')).toEqual([]);
  });

  it('each attempt to join makes a new key, and a key signs one request only', async () => {
    const { a, b } = computers();
    let ra = (await createGroup(a, { groupName: 'G', personName: 'Ada' })).record;
    const inv = await invite(a, ra, 'member');
    ra = inv.record;
    const one = await requestToJoin(b, inv.code, 'Lin', FAST);
    const two = await requestToJoin(b, inv.code, 'Lin', FAST);
    expect(one.record.device).not.toBe(two.record.device);
    await expect(b.keys.sign(one.record.device, Buffer.from('rb-folder-request/1\n' + JSON.stringify({ group: one.record.group, keys: one.record.keys, name: 'again' })))).rejects.toThrow('refused');
    ra = await sync(a, ra);
    const pending = await pendingRequests(a, ra);
    expect(new Set(pending.map((x) => x.device))).toEqual(new Set([one.record.device, two.record.device]));
    expect(new Set([await one.checkCode, await two.checkCode]).size, 'two requests show two codes').toBe(2);
  });
});
