import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GROUP_SCOPE, keyOf } from '@researchbase/domain/folder/types';
import { FolderError, nodeFolderFs, type FolderFs } from './folderFs';
import { formOf, signWith } from './identity';
import { checkCode, decodeInvitation, encodeInvitation, newInvitationId, newSecret, requestKey, sameCheckCode } from './invitation';
import { readReplica } from './replica';
import { applyScan, emptyMemory, noteUnsent, scan } from './scan';
import { commitment, openObject, deriveKeys } from './seal';
import { device, recovery, type Dev } from './testing/wireKit';
import { requestOf } from './wire';
import { publish, sealPack, sealRequest, sealStatement, signPack, signRequest, signStatement, type Author } from './write';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const dir = (tag: string): FolderFs => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `rb-write-${tag}-`)));
  dirs.push(d);
  return nodeFolderFs(d);
};

const GROUP = 'g-write';
/** An author whose signer stands in for the main process: it signs what it is given with the device's key. */
const authorOf = (d: Dev, group = GROUP): Author => ({
  group, device: d.id, keys: d.keys,
  sign: async (text) => { const f = formOf(text)!; return signWith(d.sign, f.form, f.object); },
});
const FAST = { N: 2 ** 10, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };

describe('the writer: a group written by its founder is read by another computer\u2019s replica', () => {
  it('found, epoch and pack published; a second replica scans the folder into its own cache and judges them', async () => {
    const folder = dir('folder');
    const cacheA = dir('cache-a');
    const cacheB = dir('cache-b');
    const charter = new Uint8Array(randomBytes(32));
    const epochKey = new Uint8Array(randomBytes(32));
    const founder = device();
    const a = authorOf(founder);
    const rec = recovery();
    const req = await signRequest(a, { name: 'Ada' });
    const found = await signStatement(a, { prev: null, under: null, body: { kind: 'found', recovery: rec.pub, founder: req.object, name: 'Reading group' } });
    const epoch = await signStatement(a, { prev: found.id, under: found.id, body: { kind: 'epoch', scope: GROUP_SCOPE, follows: [], recipients: [founder.id], key: commitment(epochKey) } });
    const pack = await signPack(a, { scope: GROUP_SCOPE, epoch: epoch.id, prev: null, seq: 1, under: found.id, ops: [{ record: 'paper:1', body: { title: 'A synthetic paper' } }] });
    const out = [
      await publish(cacheA, folder, 'charter', sealStatement(charter, found.object)),
      await publish(cacheA, folder, 'charter', sealStatement(charter, epoch.object)),
      await publish(cacheA, folder, 'ops', sealPack(epochKey, { scope: GROUP_SCOPE, epoch: epoch.id }, pack.object)),
    ];
    expect(out.map((o) => o.folder)).toEqual(['written', 'written', 'written']);
    // The founder's own view, from its cache.
    const keys = { charter, epochs: new Map([[keyOf(GROUP_SCOPE, epoch.id), epochKey]]) };
    const mine = await readReplica(cacheA, keys, GROUP, found.id);
    expect(mine.standing).toEqual({ kind: 'ready' });
    expect(mine.state!.validPacks.has(pack.id)).toBe(true);
    // Another computer: only through the folder.
    const s = await scan(folder, cacheB, emptyMemory(), { now: 0, random: () => 0 });
    expect(s.added).toHaveLength(3);
    const theirs = await readReplica(cacheB, keys, GROUP, found.id);
    expect(theirs.standing).toEqual({ kind: 'ready' });
    expect([...theirs.state!.charter.valid].sort()).toEqual([found.id, epoch.id].sort());
    expect(theirs.state!.validPacks.has(pack.id)).toBe(true);
    expect(theirs.groupName).toBe('Reading group');
  });

  it('a write the folder refuses now stays in the cache, and the scan publishes it again later', async () => {
    const real = dir('folder');
    const cache = dir('cache');
    let locked = true;
    const folder: FolderFs = { ...real, write: async (rel, bytes, o) => { if (locked) throw new FolderError('locked', rel, 'EBUSY'); return real.write(rel, bytes, o); } };
    const founder = device();
    const st = await signStatement(authorOf(founder), { prev: null, under: null, body: { kind: 'leave', tips: {} } });
    const bytes = sealStatement(new Uint8Array(randomBytes(32)), st.object);
    const p = await publish(cache, folder, 'charter', bytes);
    expect(p.folder).toBe('locked');
    expect(await cache.read(`charter/${p.name}.rbc`)).toEqual(bytes);
    const memory = noteUnsent(emptyMemory(), 'charter', p.name);
    // While the folder is away (no marker, no founding statement), the outbox waits.
    const away = await scan(folder, cache, memory, { now: 0, random: () => 0 });
    expect(away.away).toBe(true);
    expect(away.republish).toEqual([]);
    expect(away.massMissing, 'an own write the folder refused is not a loss').toBe(false);
    await real.write('researchbase-group.json', new TextEncoder().encode('{}'));
    locked = false;
    const back = await scan(folder, cache, away.memory, { now: 1, random: () => 0 });
    expect(back.republish).toEqual([{ place: 'charter', name: p.name }]);
    const done = await applyScan(folder, cache, back);
    expect(done.written).toEqual([`charter/${p.name}.rbc`]);
    const after = await scan(folder, cache, back.memory, { now: 2, random: () => 0 });
    expect(after.memory.unsent).toEqual({});
    expect(after.republish).toEqual([]);
  });

  it('a signer that refuses writes nothing', async () => {
    const cache = dir('cache');
    const d = device();
    const refusing: Author = { ...authorOf(d), sign: async () => { throw new Error('refused'); } };
    await expect(signStatement(refusing, { prev: null, under: null, body: { kind: 'leave', tips: {} } })).rejects.toThrow('refused');
    expect(await cache.list('charter')).toEqual([]);
  });
});

describe('invitations and requests (ADR 0062 §7.2, §7.3)', () => {
  const inv = { group: GROUP, found: 'a'.repeat(64), invitation: newInvitationId(), invite: 'b'.repeat(64), secret: newSecret() };

  it('a code gives back its invitation, with whitespace a mail program added; any other change refuses it', () => {
    const code = encodeInvitation(inv);
    expect(decodeInvitation(code)).toEqual(inv);
    expect(decodeInvitation(`  ${code.slice(0, 20)}\n ${code.slice(20)} `)).toEqual(inv);
    for (let i = 5; i < code.length; i += 7) {
      const c = code[i] === 'A' ? 'B' : 'A';
      expect(decodeInvitation(code.slice(0, i) + c + code.slice(i + 1)), `changed at ${i}`).not.toEqual(inv);
    }
    expect(decodeInvitation(code.slice(0, -1))).toBeNull();
    expect(decodeInvitation('rbg1.' + Buffer.from(JSON.stringify({ ...inv, extra: 1 })).toString('base64url'))).toBeNull();
    expect(() => encodeInvitation({ ...inv, found: 'not an id' })).toThrow();
  });

  it('a joiner\u2019s request travels sealed under the invitation\u2019s key; the approver opens and checks it, and reads the same check code', async () => {
    const folder = dir('folder');
    const cacheJ = dir('cache-j');
    const cacheA = dir('cache-a');
    const joiner = device();
    const req = await signRequest(authorOf(joiner), { name: 'Grace', invitation: inv.invitation, invite: inv.invite });
    const sealed = sealRequest(requestKey(inv.secret), req.object);
    await publish(cacheJ, folder, 'requests', sealed);
    const s = await scan(folder, cacheA, emptyMemory(), { now: 0, random: () => 0 });
    expect(s.added.map((x) => x.place)).toEqual(['requests']);
    const bytes = await cacheA.read(`requests/${s.added[0]!.name}.rbreq`);
    expect(openObject(deriveKeys(new Uint8Array(randomBytes(32))), bytes), 'only the invitation\u2019s key opens it').toBeNull();
    const opened = openObject(deriveKeys(requestKey(inv.secret)), bytes)!;
    expect(requestOf(opened.object, GROUP)).toEqual({ request: { device: joiner.id, invitation: inv.invitation, invite: inv.invite }, name: 'Grace' });
    const shown = await checkCode(req.id, GROUP, inv.invitation, FAST);
    const read = await checkCode(req.id, GROUP, inv.invitation, FAST);
    expect(shown).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/);
    expect(read).toBe(shown);
    expect(sameCheckCode(` ${shown.toUpperCase().replace(/-/g, ' ')} `, shown)).toBe(true);
    // Another request (another key, or the same key under another invitation) gives another code.
    const other = await signRequest(authorOf(device()), { name: 'Grace', invitation: inv.invitation, invite: inv.invite });
    expect(await checkCode(other.id, GROUP, inv.invitation, FAST)).not.toBe(shown);
    expect(await checkCode(req.id, GROUP, 'another', FAST)).not.toBe(shown);
  });
});
