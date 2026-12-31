import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeFolderFs } from '@researchbase/core/folder/folderFs';
import { approve, completeJoin, createGroup, invite, pendingRequests, requestToJoin, view, writePack, type GroupRecord, type Ports } from '@researchbase/core/folder/group';
import { signedText } from '@researchbase/core/folder/identity';
import { applyScan, scan } from '@researchbase/core/folder/scan';
import { FolderKeys } from './folderKeys';
import { answerHost, HostClient } from './hostRequests';
import type { Protector } from './secretVault';

// The core's group flows through the real bridge to the main process's key store (ADR 0062 §8): what `group.test.ts`
// does with a stand-in for the keys, done here with `FolderKeys` behind `HostClient` and `answerHost`.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const temp = (tag: string) => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `rb-bridge-${tag}-`)));
  dirs.push(d);
  return d;
};
const protector: Protector = {
  available: () => true,
  encrypt: (t) => Buffer.from('k1:' + Buffer.from(t).toString('base64')),
  decrypt: (d) => { const x = d.toString(); if (!x.startsWith('k1:')) throw new Error('not ours'); return Buffer.from(x.slice(3), 'base64').toString(); },
};
/** One computer: its own key store in main, reached only through the host channel, and its own cache. */
function computer(folderDir: string, tag: string) {
  const logged: string[] = [];
  const store = new FolderKeys(temp(`keys-${tag}`), protector, (t) => logged.push(t));
  const host = { secrets: { get: () => null, set: () => {}, delete: () => {} }, openBrowser: async () => false, chooseFolder: async () => null, log: (t: string) => logged.push(t), folderKeys: store };
  const client: HostClient = new HostClient((m) => { void answerHost(structuredClone(m), host).then((a) => client.take(structuredClone(a))); });
  const ports: Ports = { keys: client.folderKeys, folder: nodeFolderFs(folderDir), cache: nodeFolderFs(temp(`cache-${tag}`)) };
  return { ports, client, store, logged };
}
const FAST = { N: 2 ** 10, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };
async function sync(p: Ports, r: GroupRecord): Promise<GroupRecord> {
  const s = await scan(p.folder, p.cache, r.memory, { now: Date.now(), random: () => 0 });
  await applyScan(p.folder, p.cache, s);
  return { ...r, memory: s.memory };
}

describe('folder groups through the host bridge (ADR 0062 §8)', () => {
  it('A creates, B joins and both write, with every key made, used and opened in main', async () => {
    const shared = temp('shared');
    const a = computer(shared, 'a');
    const b = computer(shared, 'b');
    expect(await a.client.folderKeys.available()).toBe(true);
    let ra = (await createGroup(a.ports, { groupName: 'Reading group', personName: 'Ada' })).record;
    const inv = await invite(a.ports, ra, 'member');
    ra = inv.record;
    const j = await requestToJoin(b.ports, inv.code, 'Grace', FAST);
    let rb = j.record;
    ra = await sync(a.ports, ra);
    const [req] = await pendingRequests(a.ports, ra);
    ra = await approve(a.ports, ra, req!, await j.checkCode, FAST);
    rb = (await completeJoin(b.ports, await sync(b.ports, rb))).record;
    const pb = await writePack(b.ports, rb, [{ record: 'note:1', body: { text: 'from B' } }]);
    ra = await sync(a.ports, ra);
    const v = await view(a.ports, ra);
    expect(v.state!.validPacks.has(pb.id)).toBe(true);
    // Each computer's store holds its own device only; nothing of a private key is in the folder or a cache.
    expect(a.store.devices(ra.group)).toEqual([ra.device]);
    expect(b.store.devices(rb.group)).toEqual([rb.device]);
  });

  it('main refuses to sign another device\u2019s form or a second request, and the refusal reaches the core as a code', async () => {
    const shared = temp('shared');
    const a = computer(shared, 'a');
    const mine = await a.client.folderKeys.make('g-x');
    const other = await a.client.folderKeys.make('g-x');
    const text = signedText('statement', { v: 1, group: 'g-x', signer: other.device, keys: mine.keys, prev: null, under: null, body: { kind: 'leave', tips: {} } });
    await expect(a.client.folderKeys.sign(mine.device, text)).rejects.toMatchObject({ code: 'refused' });
    const request = signedText('request', { group: 'g-x', name: 'x', keys: mine.keys });
    await expect(a.client.folderKeys.sign(mine.device, request)).resolves.toMatch(/^[A-Za-z0-9_-]+$/);
    await expect(a.client.folderKeys.sign(mine.device, request)).rejects.toMatchObject({ code: 'refused' });
    expect(await a.client.folderKeys.unwrap(mine.device, new Uint8Array([1, 2, 3]))).toBeNull();
    await a.client.folderKeys.forget('g-x');
    await expect(a.client.folderKeys.sign(other.device, text)).rejects.toMatchObject({ code: 'no-key' });
  });
});
