import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GROUP_SCOPE, keyOf } from '@researchbase/domain/folder/types';
import { nodeFolderFs, type FolderFs } from './folderFs';
import { idOf } from './identity';
import { pathOf } from './layout';
import { readReplica, type HeldKeys } from './replica';
import { commitment, deriveKeys, nameOf, sealObject } from './seal';
import { device, packFor, recovery, requestFor, statementFor, type Dev } from './testing/wireKit';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const cacheDir = (): FolderFs => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-replica-')));
  dirs.push(d);
  return nodeFolderFs(d);
};

const GROUP = 'g-replica';
const statement = statementFor(GROUP);
const request = requestFor(GROUP);

/** A group as its founder writes it: the founding statement, the first epoch of the group scope, and a pack. */
function founded() {
  const charter = new Uint8Array(randomBytes(32));
  const epochKey = new Uint8Array(randomBytes(32));
  const rec = recovery();
  const founder = device();
  const found = statement(founder, { kind: 'found', recovery: rec.pub, founder: request(founder, { name: 'Ada' }), name: 'Reading group' });
  const foundId = idOf('statement', found);
  const epoch = statement(founder, { kind: 'epoch', scope: GROUP_SCOPE, follows: [], recipients: [founder.id], key: commitment(epochKey) }, { prev: foundId, under: foundId });
  const epochId = idOf('statement', epoch);
  const pack = packFor(founder, { scope: GROUP_SCOPE, epoch: epochId, prev: null, seq: 1, under: foundId, ops: [{ record: 'paper:1', body: { title: 'A synthetic paper' } }] });
  return { charter, epochKey, rec, founder, found, foundId, epoch, epochId, pack, packId: idOf('pack', pack) };
}

const putStatement = async (cache: FolderFs, key: Uint8Array, o: unknown) => {
  const bytes = sealObject(deriveKeys(key), 'statement', {}, o);
  await cache.write(pathOf('charter', nameOf(bytes)), bytes);
  return nameOf(bytes);
};
const putPack = async (cache: FolderFs, key: Uint8Array, header: { scope: string; epoch: string }, o: unknown) => {
  const bytes = sealObject(deriveKeys(key), 'pack', header, o);
  await cache.write(pathOf('ops', nameOf(bytes)), bytes);
  return nameOf(bytes);
};

describe('readReplica: the joiner\u2019s firm check (ADR 0062 §7.3, D-177)', () => {
  it('judges nothing without the charter key', async () => {
    const g = founded();
    const cache = cacheDir();
    await putStatement(cache, g.charter, g.found);
    const v = await readReplica(cache, { charter: null, epochs: new Map() }, GROUP, g.foundId);
    expect(v.standing).toEqual({ kind: 'no-key' });
    expect(v.state).toBeNull();
  });

  it('waits for the founding statement the code names', async () => {
    const g = founded();
    const cache = cacheDir();
    await putStatement(cache, g.charter, g.epoch);
    const v = await readReplica(cache, { charter: g.charter, epochs: new Map() }, GROUP, g.foundId);
    expect(v.standing).toEqual({ kind: 'waiting-for-founding' });
  });

  it('refuses a founding statement of another group, one that does not found, and one whose signature fails', async () => {
    const g = founded();
    const keys: HeldKeys = { charter: g.charter, epochs: new Map() };
    const other = statementFor('g-other')(g.founder, { kind: 'found', recovery: g.rec.pub, founder: requestFor('g-other')(g.founder), name: 'Other' });
    const c1 = cacheDir();
    await putStatement(c1, g.charter, other);
    expect((await readReplica(c1, keys, GROUP, idOf('statement', other))).standing).toMatchObject({ kind: 'not-this-group', why: expect.stringMatching(/another group/) });
    const c2 = cacheDir();
    await putStatement(c2, g.charter, g.epoch);
    expect((await readReplica(c2, keys, GROUP, g.epochId)).standing).toMatchObject({ kind: 'not-this-group', why: expect.stringMatching(/does not found/) });
    const c3 = cacheDir();
    const forged = { ...g.found, name: 'Changed after signing' };
    await putStatement(c3, g.charter, forged);
    const v = await readReplica(c3, keys, GROUP, idOf('statement', forged));
    expect(v.standing).toMatchObject({ kind: 'not-this-group', why: expect.stringMatching(/signature/) });
    expect(v.state).toBeNull();
  });
});

describe('readReplica: what the model is given (contracts 1, 2, 4)', () => {
  it('a founded group with an epoch and a pack: judged, the pack valid, its record read, the names kept aside', async () => {
    const g = founded();
    const cache = cacheDir();
    await putStatement(cache, g.charter, g.found);
    await putStatement(cache, g.charter, g.epoch);
    await putPack(cache, g.epochKey, { scope: GROUP_SCOPE, epoch: g.epochId }, g.pack);
    const v = await readReplica(cache, { charter: g.charter, epochs: new Map([[keyOf(GROUP_SCOPE, g.epochId), g.epochKey]]) }, GROUP, g.foundId);
    expect(v.standing).toEqual({ kind: 'ready' });
    expect(v.groupName).toBe('Reading group');
    expect(v.names.get(g.founder.id)).toBe('Ada');
    expect(v.problems).toEqual([]);
    expect(v.unopened).toEqual([]);
    const st = v.state!;
    expect([...st.charter.valid].sort()).toEqual([g.foundId, g.epochId].sort());
    expect(st.validPacks.has(g.packId)).toBe(true);
    expect([...st.records.values()].map((r) => JSON.stringify(r))).toEqual([expect.stringContaining('A synthetic paper')]);
  });

  it('counts packs it cannot open by scope and epoch, and never guesses at them (§12)', async () => {
    const g = founded();
    const cache = cacheDir();
    await putStatement(cache, g.charter, g.found);
    await putStatement(cache, g.charter, g.epoch);
    await putPack(cache, g.epochKey, { scope: GROUP_SCOPE, epoch: g.epochId }, g.pack);
    const v = await readReplica(cache, { charter: g.charter, epochs: new Map() }, GROUP, g.foundId);
    expect(v.unreadable).toEqual(new Map([[keyOf(GROUP_SCOPE, g.epochId), 1]]));
    expect(v.state!.validPacks.size).toBe(0);
    expect(v.state!.records.size).toBe(0);
  });

  it('a statement or pack whose signature fails reaches the model as malformed, with its id and why', async () => {
    const g = founded();
    const cache = cacheDir();
    await putStatement(cache, g.charter, g.found);
    // The epoch itself holds, so its key is used; a copy whose signature fails is a statement of its own.
    await putStatement(cache, g.charter, g.epoch);
    const badStatement = { ...g.epoch, claimed: 7 };
    await putStatement(cache, g.charter, badStatement);
    const badPack = { ...g.pack, seq: 2 };
    await putPack(cache, g.epochKey, { scope: GROUP_SCOPE, epoch: g.epochId }, badPack);
    const v = await readReplica(cache, { charter: g.charter, epochs: new Map([[keyOf(GROUP_SCOPE, g.epochId), g.epochKey]]) }, GROUP, g.foundId);
    const sid = idOf('statement', badStatement);
    const pid = idOf('pack', badPack);
    expect(v.problems).toEqual(expect.arrayContaining([{ id: sid, problem: expect.stringMatching(/signature/) }, { id: pid, problem: expect.stringMatching(/signature/) }]));
    expect(v.state!.charter.malformed.has(sid)).toBe(true);
    expect(v.state!.malformedPacks.has(pid)).toBe(true);
    expect(v.state!.validPacks.size).toBe(0);
  });

  it('an epoch key that no epoch statement commits to is not used, and is listed (§5.1)', async () => {
    const g = founded();
    const cache = cacheDir();
    await putStatement(cache, g.charter, g.found);
    await putStatement(cache, g.charter, g.epoch);
    await putPack(cache, g.epochKey, { scope: GROUP_SCOPE, epoch: g.epochId }, g.pack);
    // The right key opens the pack; another key given for the same epoch is refused, whatever it would open.
    const right = await readReplica(cache, { charter: g.charter, epochs: new Map([[keyOf(GROUP_SCOPE, g.epochId), g.epochKey]]) }, GROUP, g.foundId);
    expect(right.state!.validPacks.has(g.packId)).toBe(true);
    const wrong = await readReplica(cache, { charter: g.charter, epochs: new Map([[keyOf(GROUP_SCOPE, g.epochId), new Uint8Array(randomBytes(32))]]) }, GROUP, g.foundId);
    expect(wrong.state!.validPacks.size).toBe(0);
    expect(wrong.unreadable.get(keyOf(GROUP_SCOPE, g.epochId))).toBe(1);
    expect(wrong.problems).toEqual([{ id: `${GROUP_SCOPE}:${g.epochId}`, problem: expect.stringMatching(/commits/) }]);
  });

  it('a pack whose plain header names another epoch than it holds is malformed (§1.3)', async () => {
    const g = founded();
    const cache = cacheDir();
    await putStatement(cache, g.charter, g.found);
    await putStatement(cache, g.charter, g.epoch);
    // A second epoch that commits to the same key: the pack opens under it, and says it was sealed under the first.
    const other = statement(g.founder, { kind: 'epoch', scope: GROUP_SCOPE, follows: [g.epochId], recipients: [g.founder.id], key: commitment(g.epochKey) }, { prev: g.epochId, under: g.foundId });
    const otherId = idOf('statement', other);
    await putStatement(cache, g.charter, other);
    await putPack(cache, g.epochKey, { scope: GROUP_SCOPE, epoch: otherId }, g.pack);
    const v = await readReplica(cache, { charter: g.charter, epochs: new Map([[keyOf(GROUP_SCOPE, otherId), g.epochKey]]) }, GROUP, g.foundId);
    expect(v.problems).toEqual([{ id: g.packId, problem: expect.stringMatching(/header/) }]);
    expect(v.state!.malformedPacks.has(g.packId)).toBe(true);
  });

  it('files that open under no key held, or are not of their place, are kept aside, never thrown on (contract 4)', async () => {
    const g = founded();
    const cache = cacheDir();
    await putStatement(cache, g.charter, g.found);
    await putStatement(cache, g.charter, g.epoch);
    const stranger = await putStatement(cache, new Uint8Array(randomBytes(32)), { ...g.epoch, claimed: 1 });
    const notStatement = await putStatement(cache, g.charter, { hello: 'world' });
    const notPack = await putPack(cache, g.epochKey, { scope: GROUP_SCOPE, epoch: g.epochId }, [1, 2, 3]);
    const junk = new Uint8Array(randomBytes(64));
    await cache.write(pathOf('ops', nameOf(junk)), junk);
    const v = await readReplica(cache, { charter: g.charter, epochs: new Map([[keyOf(GROUP_SCOPE, g.epochId), g.epochKey]]) }, GROUP, g.foundId);
    expect(v.standing).toEqual({ kind: 'ready' });
    expect(v.unopened.map((u) => [u.place, u.name, u.why]).sort()).toEqual(
      [
        ['charter', stranger, 'does not open under the charter key'],
        ['charter', notStatement, 'not a statement'],
        ['ops', notPack, 'not a pack'],
        ['ops', nameOf(junk), 'not a pack'],
      ].sort(),
    );
  });

  it('the judgement is the same whatever order the cache lists its files in', async () => {
    const g = founded();
    const second: Dev = device();
    const invite = statement(g.founder, { kind: 'invite', invitation: 'inv-1', role: 'member' }, { prev: g.epochId, under: g.foundId });
    const add = statement(g.founder, { kind: 'add-person', role: 'member', invitation: 'inv-1', device: request(second, { invitation: 'inv-1', invite: idOf('statement', invite), name: 'Grace' }) }, { prev: idOf('statement', invite), under: g.foundId });
    const views = [];
    for (const order of [[g.found, g.epoch, invite, add], [add, invite, g.epoch, g.found]]) {
      const cache = cacheDir();
      for (const o of order) await putStatement(cache, g.charter, o);
      views.push(await readReplica(cache, { charter: g.charter, epochs: new Map() }, GROUP, g.foundId));
    }
    expect([...views[0]!.state!.charter.valid].sort()).toEqual([...views[1]!.state!.charter.valid].sort());
    expect(views[0]!.state!.charter.valid.has(idOf('statement', add))).toBe(true);
    expect(views[0]!.names.get(second.id)).toBe('Grace');
  });
});
