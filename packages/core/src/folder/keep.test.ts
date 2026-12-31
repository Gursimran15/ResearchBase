import { randomBytes } from 'node:crypto';
import { GROUP_SCOPE } from '@researchbase/domain/folder/types';
import { afterEach, describe, expect, it } from 'vitest';
import type { FolderFs } from './folderFs';
import { addProjectMember, caughtUp, cutLost, frontierOf, recoverOwnership, heldKeys, invite, keep, removePerson, removeProjectMember, RENEW_DELAY_MS, restrictProject, UNHELD_MS, view, writePack } from './group';
import { pathOf, placeOf } from './layout';
import { commitment } from './seal';
import { joinedGroup, syncOnce, tempDirs, type Computer } from './testing/groupKit';
import { memoryKeys } from './testing/memoryKeys';
import { emptyMemory } from './scan';
import { ASLEEP_MS, restartWaits, resumeWaits } from './groups';
import { sealWrap, wrapHeaderOf } from './wrap';
import { publish, sealStatement, signStatement } from './write';

/**
 * `keep` is live (R6-3-05, ADR 0062 §5.2, §8.8): an epoch whose key never reached its readers is renewed after ten
 * minutes and the random delay; granting is idempotent; and a flow interrupted after it published continues its own
 * chain from the cache (R6-3-08).
 */

const t = tempDirs();
afterEach(() => t.cleanup());

/** A cache that fails every write once `after` statements were written to it: a crash in the middle of a flow. */
function crashing(cache: FolderFs, after: number): FolderFs {
  let statements = 0;
  return {
    list: (rel) => cache.list(rel),
    read: (rel) => cache.read(rel),
    remove: (rel) => cache.remove(rel),
    write: async (rel, bytes, opts) => {
      if (statements >= after) throw new Error('the computer stopped here');
      if (rel.startsWith('charter/')) statements += 1;
      return cache.write(rel, bytes, opts);
    },
  };
}

const keyNames = async (c: Computer) => new Set((await c.p.folder.list('keys')).flatMap((e) => placeOf(`keys/${e.name}`)?.name ?? []));

/** Every wrap for `device` written since `before`, lost from the folder and from the writer's cache: a lost file. */
async function loseWraps(writer: Computer, device: string, before: Set<string>): Promise<number> {
  let lost = 0;
  for (const name of await keyNames(writer)) {
    if (before.has(name)) continue;
    const rel = pathOf('keys', name);
    if (wrapHeaderOf(await writer.p.folder.read(rel))?.device !== device) continue;
    await writer.p.folder.remove(rel);
    await writer.p.cache.remove(rel).catch(() => undefined);
    lost += 1;
  }
  return lost;
}

const counts = async (c: Computer) => [(await c.p.folder.list('charter')).length, (await c.p.folder.list('keys')).length];
const note = (text: string, project: string | null = null) => [{ record: `note-${randomBytes(4).toString('hex')}`, body: { kind: 'page', project, body: { text }, at: new Date().toISOString() } }];
const personOf = async (a: Computer, x: Computer) => (await view(a.p, a.r)).state!.charter.devices.get(x.r.device)!.personKey;
const syncAll = async (xs: Computer[]) => { for (const x of [...xs, ...xs]) await syncOnce(x); };

/** No statement of this device's chain is followed twice: its chain did not fork. */
async function oneChain(c: Computer): Promise<void> {
  const mine = (await view(c.p, c.r)).statements.filter((s) => s.signer === c.r.device);
  const prevs = mine.map((s) => s.prev);
  expect(new Set(prevs).size).toBe(prevs.length);
}

describe('keep is live (R6-3-05)', () => {
  it('a removal interrupted after its epoch statement: every recipient already has its key, and no chain forks', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const cKey = await personOf(a, c!);
    // The wraps (A's own, then B's), the removal, the epoch; the computer stops before the key grants (R6-3b-03).
    await expect(removePerson({ ...a.p, cache: crashing(a.p.cache, 2) }, a.r, cKey)).rejects.toThrow('the computer stopped here');
    a.r = await caughtUp(a.p, a.r);
    a.r = (await invite(a.p, a.r, 'member')).record;
    await syncAll([a, b!, c!]);
    a.r = (await writePack(a.p, a.r, note('A writes on'))).record;
    b!.r = (await writePack(b!.p, b!.r, note('B writes on'))).record;
    await syncAll([a, b!, c!]);
    const current = (await view(a.p, a.r)).state!.charter.epochs.get(GROUP_SCOPE)!.current;
    const held = await heldKeys(c!.p, c!.r);
    expect(current.some((e) => held.epochs.has(`${GROUP_SCOPE}\u0000${e}`))).toBe(false);
    await oneChain(a);
  });

  it('a removal whose wrap for a recipient was lost: the remover writes at once, the others after ten minutes, and no chain forks', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const cKey = await personOf(a, c!);
    const before = await keyNames(a);
    // Own wrap, B's wrap, the removal, the epoch; the computer stops before the key grants.
    await expect(removePerson({ ...a.p, cache: crashing(a.p.cache, 2) }, a.r, cKey)).rejects.toThrow('the computer stopped here');
    // B's new wrap is lost before anyone copied it (deleted from the folder, gone from A's cache).
    expect(await loseWraps(a, b!.r.device, before)).toBe(1);
    // The record was not saved; the next turn continues A's chain from the cache.
    a.r = await caughtUp(a.p, a.r);
    // A writes another statement: it follows the epoch, not the statement before the removal.
    a.r = (await invite(a.p, a.r, 'member')).record;
    await syncAll([a, b!, c!]);
    // The remover delivered its own key before announcing the epoch: it writes at once.
    const wa = await writePack(a.p, a.r, note('A writes on'));
    a.r = wa.record;
    await oneChain(a);
    // B is a recipient whose wrap never came: for ten looks within ten minutes nobody writes anything.
    const now = Date.now();
    await expect(writePack(b!.p, b!.r, note('B waits'))).rejects.toMatchObject({ code: 'no-keys' });
    const first = await counts(a);
    for (let i = 0; i < 10; i++) {
      b!.r = await keep(b!.p, b!.r, { now: now + i * 1000, random: () => 0.5 });
      a.r = await keep(a.p, a.r, { now: now + i * 1000, random: () => 0.5 });
      await syncAll([a, b!]);
    }
    expect(await counts(a)).toEqual(first);
    // Ten minutes and the delay later B, who writes, renews; every remaining computer writes again; C reads nothing new.
    b!.r = await keep(b!.p, b!.r, { now: now + UNHELD_MS + RENEW_DELAY_MS, random: () => 0.5 });
    await syncAll([a, b!, c!]);
    const wb = await writePack(b!.p, b!.r, note('B writes again'));
    b!.r = wb.record;
    a.r = (await writePack(a.p, a.r, note('A still writes'))).record;
    await syncAll([a, b!, c!]);
    const current = (await view(a.p, a.r)).state!.charter.epochs.get(GROUP_SCOPE)!.current;
    const held = await heldKeys(c!.p, c!.r);
    expect(current.some((e) => held.epochs.has(`${GROUP_SCOPE}\u0000${e}`))).toBe(false);
    await oneChain(a);
    await oneChain(b!);
  });

  it('a project\u2019s renewal interrupted after its epoch statement, B\u2019s wrap lost: a reader of it renews after ten minutes and writing resumes', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const made = await restrictProject(a.p, a.r, 'Quiet');
    a.r = made.record;
    const scope = made.scope;
    a.r = await addProjectMember(a.p, a.r, scope, await personOf(a, b!));
    a.r = await addProjectMember(a.p, a.r, scope, await personOf(a, c!));
    await syncAll([a, b!, c!]);
    // The taking off, then the renewal: own wrap, B's wrap, the epoch statement; the computer stops before B's grant.
    const before = await keyNames(a);
    await expect(removeProjectMember({ ...a.p, cache: crashing(a.p.cache, 2) }, a.r, scope, await personOf(a, c!))).rejects.toThrow('the computer stopped here');
    // B's wrap is lost before anyone copied it.
    expect(await loseWraps(a, b!.r.device, before)).toBe(1);
    a.r = await caughtUp(a.p, a.r);
    await syncAll([a, b!, c!]);
    a.r = (await writePack(a.p, a.r, note('A in the project', scope), scope)).record;
    await expect(writePack(b!.p, b!.r, note('B waits', scope), scope)).rejects.toMatchObject({ code: 'no-keys' });
    const now = Date.now();
    b!.r = await keep(b!.p, b!.r, { now, random: () => 0.25 });
    await syncAll([a, b!]);
    await expect(writePack(b!.p, b!.r, note('B still waits', scope), scope)).rejects.toMatchObject({ code: 'no-keys' });
    b!.r = await keep(b!.p, b!.r, { now: now + UNHELD_MS + RENEW_DELAY_MS / 4, random: () => 0.25 });
    await syncAll([a, b!, c!]);
    b!.r = (await writePack(b!.p, b!.r, note('B writes again', scope), scope)).record;
    a.r = (await writePack(a.p, a.r, note('A still writes', scope), scope)).record;
    await oneChain(a);
  });

  it('a taking off interrupted before its renewal: a writer renews after its random delay, and a second writer then does not', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const made = await restrictProject(a.p, a.r, 'Quiet');
    a.r = made.record;
    const scope = made.scope;
    a.r = await addProjectMember(a.p, a.r, scope, await personOf(a, b!));
    a.r = await addProjectMember(a.p, a.r, scope, await personOf(a, c!));
    await syncAll([a, b!, c!]);
    // Only the taking off is written; the project has no current epoch.
    await expect(removeProjectMember({ ...a.p, cache: crashing(a.p.cache, 1) }, a.r, scope, await personOf(a, c!))).rejects.toThrow('the computer stopped here');
    a.r = await caughtUp(a.p, a.r);
    await syncAll([a, b!, c!]);
    const epochs = async () => (await view(a.p, a.r)).statements.filter((s) => s.body.kind === 'epoch' && (s.body as { scope: string }).scope === scope).length;
    const before = await epochs();
    const now = Date.now();
    // B's delay is 60 s, A's 108 s.
    b!.r = await keep(b!.p, b!.r, { now, random: () => 0.5 });
    a.r = await keep(a.p, a.r, { now, random: () => 0.9 });
    b!.r = await keep(b!.p, b!.r, { now: now + RENEW_DELAY_MS / 2 - 1000, random: () => 0.5 });
    await syncAll([a, b!]);
    expect(await epochs()).toBe(before);
    b!.r = await keep(b!.p, b!.r, { now: now + RENEW_DELAY_MS / 2, random: () => 0.5 });
    await syncAll([a, b!, c!]);
    expect(await epochs()).toBe(before + 1);
    a.r = await keep(a.p, a.r, { now: now + RENEW_DELAY_MS, random: () => 0.9 });
    await syncAll([a, b!, c!]);
    expect(await epochs()).toBe(before + 1);
    expect(a.r.waits ?? {}).toEqual({});
    a.r = (await writePack(a.p, a.r, note('A in the project', scope), scope)).record;
    b!.r = (await writePack(b!.p, b!.r, note('B in the project', scope), scope)).record;
    await expect(writePack(c!.p, c!.r, note('C is out', scope), scope)).rejects.toBeTruthy();
  });

  it('a reader left out of the current epoch, and a planted unrecorded wrap: ten looks write no more than the first', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'reader']);
    const v = await view(a.p, a.r);
    const charter = (await heldKeys(a.p, a.r)).charter!;
    const me = v.state!.charter.devices.get(a.r.device)!;
    const current = v.state!.charter.epochs.get(GROUP_SCOPE)!.current;
    // A new epoch of A's whose recipients are A alone (a computer that had not yet seen B and C), wrapped to A only.
    const key = new Uint8Array(randomBytes(32));
    const st = await signStatement({ group: a.r.group, device: a.r.device, keys: a.r.keys, sign: (text) => a.p.keys.sign(a.r.device, text) }, { prev: a.r.last, under: me.admit, body: { kind: 'epoch', scope: GROUP_SCOPE, follows: [...current].sort(), recipients: [a.r.device], key: commitment(key) }, after: frontierOf(v) });
    await publish(a.p.cache, a.p.folder, 'keys', sealWrap(a.r.keys.box, { device: a.r.device, group: a.r.group, scope: GROUP_SCOPE }, { charter: Buffer.from(charter).toString('base64url'), epochs: { [st.id]: Buffer.from(key).toString('base64url') } }));
    await publish(a.p.cache, a.p.folder, 'charter', sealStatement(charter, st.object));
    a.r = { ...a.r, last: st.id };
    await syncAll([a, b!, c!]);
    // A is away. B looks ten times within ten minutes: nothing is written.
    const now = Date.now();
    b!.r = await keep(b!.p, b!.r, { now, random: () => 0.5 });
    c!.r = await keep(c!.p, c!.r, { now, random: () => 0.5 });
    await syncAll([b!, c!]);
    const first = await counts(b!);
    for (let i = 1; i < 10; i++) {
      b!.r = await keep(b!.p, b!.r, { now: now + i * 1000, random: () => 0.5 });
      c!.r = await keep(c!.p, c!.r, { now: now + i * 1000, random: () => 0.5 });
      await syncAll([b!, c!]);
    }
    expect(await counts(b!)).toEqual(first);
    // Someone plants a wrap of the new key for B with no key grant: B holds it, and is no recorded holder.
    await publish(b!.p.cache, b!.p.folder, 'keys', sealWrap(b!.r.keys.box, { device: b!.r.device, group: b!.r.group, scope: GROUP_SCOPE }, { charter: Buffer.from(charter).toString('base64url'), epochs: { [st.id]: Buffer.from(key).toString('base64url') } }));
    await syncAll([b!, c!]);
    const planted = await counts(b!);
    for (let i = 0; i < 10; i++) {
      b!.r = await keep(b!.p, b!.r, { now: now + i * 1000, random: () => 0.5 });
      await syncAll([b!, c!]);
    }
    expect(await counts(b!)).toEqual(planted);
    // A comes back: one key grant and one wrap each for B and C, then nothing more for ten looks.
    a.r = await keep(a.p, a.r, { now, random: () => 0.5 });
    await syncAll([a, b!, c!]);
    const granted = await counts(a);
    expect(granted).toEqual([planted[0]! + 2, planted[1]! + 2]);
    for (let i = 0; i < 10; i++) {
      for (const x of [a, b!, c!]) x.r = await keep(x.p, x.r, { now: now + i * 1000, random: () => 0.5 });
      await syncAll([a, b!, c!]);
    }
    expect(await counts(a)).toEqual(granted);
    b!.r = (await writePack(b!.p, b!.r, note('B writes'))).record;
    await oneChain(a);
  });

  it('a project\u2019s renewal interrupted after its epoch statement: a reader in it already holds the new key (R6-3b-03)', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['reader', 'member']);
    const made = await restrictProject(a.p, a.r, 'Quiet');
    a.r = made.record;
    const scope = made.scope;
    a.r = await addProjectMember(a.p, a.r, scope, await personOf(a, b!));
    a.r = await addProjectMember(a.p, a.r, scope, await personOf(a, c!));
    await syncAll([a, b!, c!]);
    await expect(removeProjectMember({ ...a.p, cache: crashing(a.p.cache, 2) }, a.r, scope, await personOf(a, c!))).rejects.toThrow('the computer stopped here');
    a.r = await caughtUp(a.p, a.r);
    a.r = (await writePack(a.p, a.r, note('A in the project', scope), scope)).record;
    await syncAll([a, b!, c!]);
    const vb = await view(b!.p, b!.r);
    const current = vb.state!.charter.epochs.get(scope)!.current;
    const held = await heldKeys(b!.p, b!.r);
    expect(current.length).toBe(1);
    expect(held.epochs.has(`${scope}\u0000${current[0]}`)).toBe(true);
  });

  for (const now of [true, false]) {
    it(`cut${now ? ' now' : ', after the reader exchanged,'} in a group of an owner and a reader: the reader gives the old key, the owner writes, and both read (R6-3b-04)`, async () => {
      const { folder, owner: a, others: [b], recoveryCode } = await joinedGroup(t, ['reader']);
      const earlier = await writePack(a.p, a.r, note('Written before the loss'));
      a.r = earlier.record;
      await syncAll([a, b!]);
      // A is lost; the new computer recovers.
      const n: Computer = { p: { keys: memoryKeys(), folder, cache: t.dir('cache-n') }, r: { ...a.r, memory: emptyMemory() } };
      await syncOnce(n);
      n.r = (await recoverOwnership(n.p, { code: recoveryCode, name: 'Ada again' })).record;
      if (now) n.r = await cutLost(n.p, n.r, recoveryCode, { now: true });
      await syncAll([n, b!]);
      const at = Date.now();
      // The reader, who never writes a pack, gives the valid keys it holds to the owner's new computer, current or not.
      b!.r = await keep(b!.p, b!.r, { now: at, random: () => 0.5 });
      await syncAll([n, b!]);
      if (!now) n.r = await cutLost(n.p, n.r, recoveryCode);
      n.r = await keep(n.p, n.r, { now: at, random: () => 0.5 });
      n.r = await keep(n.p, n.r, { now: at + UNHELD_MS + RENEW_DELAY_MS, random: () => 0.5 });
      await syncAll([n, b!]);
      const vn = await view(n.p, n.r);
      const old = vn.packs.find((x) => (x as { id?: string }).id === earlier.id) as { epoch: string };
      expect((await heldKeys(n.p, n.r)).epochs.has(`${GROUP_SCOPE}\u0000${old.epoch}`)).toBe(true);
      // Cut now, what the lost computer wrote under a key this one did not hold yet is set aside, as the guide says;
      // cut after the exchange, it stays.
      expect(vn.state!.validPacks.has(earlier.id)).toBe(!now);
      expect(vn.state!.setAsidePacks.has(earlier.id)).toBe(now);
      const wrote = await writePack(n.p, n.r, note('The owner writes again'));
      n.r = wrote.record;
      await syncAll([n, b!]);
      const vb = await view(b!.p, b!.r);
      expect(vb.state!.validPacks.has(wrote.id)).toBe(true);
      const mine = vb.packs.find((x) => (x as { id?: string }).id === wrote.id) as { epoch: string };
      expect((await heldKeys(b!.p, b!.r)).epochs.has(`${GROUP_SCOPE}\u0000${mine.epoch}`)).toBe(true);
    });
  }

  it('cut now with the only other holder away: the owner, holding no key, renews after the long wait and writes (R6-3b-04)', async () => {
    const { folder, owner: a, others: [b], recoveryCode } = await joinedGroup(t, ['reader']);
    await syncAll([a, b!]);
    const n: Computer = { p: { keys: memoryKeys(), folder, cache: t.dir('cache-n') }, r: { ...a.r, memory: emptyMemory() } };
    await syncOnce(n);
    n.r = (await recoverOwnership(n.p, { code: recoveryCode, name: 'Ada again' })).record;
    n.r = await cutLost(n.p, n.r, recoveryCode, { now: true });
    await syncOnce(n);
    const at = Date.now();
    const epochs = async () => (await view(n.p, n.r)).statements.filter((s) => s.body.kind === 'epoch').length;
    const before = await epochs();
    n.r = await keep(n.p, n.r, { now: at, random: () => 0.5 });
    // While the wait is open, keep notes when it looked (R6-3c-09).
    const seen = n.r.seenAt!;
    expect(at - seen).toBeLessThan(30_000);
    n.r = await keep(n.p, n.r, { now: seen + 10_000, random: () => 0.5 });
    expect(n.r.seenAt).toBe(seen);
    n.r = await keep(n.p, n.r, { now: at + UNHELD_MS, random: () => 0.5 });
    expect(n.r.seenAt).toBe(at + UNHELD_MS);
    expect(await epochs()).toBe(before);
    await expect(writePack(n.p, n.r, note('Not yet'))).rejects.toMatchObject({ code: 'no-keys' });
    n.r = await keep(n.p, n.r, { now: at + UNHELD_MS + RENEW_DELAY_MS, random: () => 0.5 });
    expect(await epochs()).toBe(before + 1);
    const wrote = await writePack(n.p, n.r, note('The owner writes'));
    n.r = wrote.record;
    // The reader comes back and reads it.
    await syncAll([n, b!]);
    const vb = await view(b!.p, b!.r);
    const p = vb.packs.find((x) => (x as { id?: string }).id === wrote.id) as { epoch: string };
    expect(vb.state!.validPacks.has(wrote.id)).toBe(true);
    expect((await heldKeys(b!.p, b!.r)).epochs.has(`${GROUP_SCOPE}\u0000${p.epoch}`)).toBe(true);
  });

  it('a wait for keys counts the time the computer ran, not the time it was off (R6-3b-13, R6-3c-09)', async () => {
    const { owner: a } = await joinedGroup(t, []);
    // Seen last at 1,000,000 with a wait that began at 700,000 (five minutes run); started again at 5,000,000.
    const r = { ...a.r, seenAt: 1_000_000, waits: { group: { kind: 'unheld' as const, since: 700_000, delay: 5_000 } } };
    const started = restartWaits(r, 5_000_000);
    expect(started.waits).toEqual({ group: { kind: 'unheld', since: 4_700_000, delay: 5_000 } });
    expect(started.seenAt).toBe(5_000_000);
    // Two short sessions of six minutes each reach the ten minutes: run time adds up.
    const second = restartWaits({ ...started, seenAt: 5_000_000 + 360_000 }, 9_000_000);
    expect(9_000_000 - second.waits!.group!.since).toBe(300_000 + 360_000);
    // A record from before `seenAt` counts its waits from the start; a record without waits is the same record.
    expect(restartWaits({ ...a.r, waits: { group: { kind: 'none', since: 1_000, delay: 0 } } }, 2_000_000).waits!.group!.since).toBe(2_000_000);
    expect(restartWaits(a.r, 2_000_000)).toBe(a.r);
  });

  it('a sleep without a restart: a gap between looks longer than ASLEEP_MS moves the waits on as a start does (R6-3d-03)', async () => {
    const { owner: a } = await joinedGroup(t, []);
    const r = { ...a.r, seenAt: 1_000_000, waits: { group: { kind: 'unheld' as const, since: 700_000, delay: 5_000 } }, unknownSince: { e1: 400_000 } };
    // An hour asleep: the five minutes run before it are kept, the hour is not counted, nor for the unknown epoch.
    const woke = resumeWaits(r, 1_000_000, 1_000_000 + 3_600_000);
    expect(woke.waits).toEqual({ group: { kind: 'unheld', since: 700_000 + 3_600_000, delay: 5_000 } });
    expect(woke.unknownSince).toEqual({ e1: 400_000 + 3_600_000 });
    // An ordinary gap between two looks changes nothing; nor the first look of this process (a start did that).
    expect(resumeWaits(r, 1_000_000, 1_000_000 + ASLEEP_MS)).toBe(r);
    expect(resumeWaits(r, null, 9_000_000)).toBe(r);
  });

  it('a wait never begins after now: a clock set back does not hold a renewal back (R6-3d-03)', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const made = await restrictProject(a.p, a.r, 'Quiet');
    a.r = made.record;
    const scope = made.scope;
    a.r = await addProjectMember(a.p, a.r, scope, await personOf(a, b!));
    a.r = await addProjectMember(a.p, a.r, scope, await personOf(a, c!));
    await syncAll([a, b!, c!]);
    const before = await keyNames(a);
    await expect(removeProjectMember({ ...a.p, cache: crashing(a.p.cache, 2) }, a.r, scope, await personOf(a, c!))).rejects.toThrow('the computer stopped here');
    expect(await loseWraps(a, b!.r.device, before)).toBe(1);
    a.r = await caughtUp(a.p, a.r);
    await syncAll([a, b!, c!]);
    const now = Date.now();
    b!.r = await keep(b!.p, b!.r, { now, random: () => 0.25 });
    // The request reached the check: B waits for the scope. Its clock then goes back an hour.
    expect(b!.r.waits?.[scope]?.kind).toBe('unheld');
    const back = now - 3_600_000;
    b!.r = await keep(b!.p, b!.r, { now: back, random: () => 0.25 });
    expect(b!.r.waits?.[scope]?.since).toBe(back);
    b!.r = await keep(b!.p, b!.r, { now: back + UNHELD_MS + RENEW_DELAY_MS / 4, random: () => 0.25 });
    await syncAll([a, b!, c!]);
    b!.r = (await writePack(b!.p, b!.r, note('B writes again', scope), scope)).record;
  });

  it('keep notes when it last looked while a wait is open, at most every half minute (R6-3c-09)', async () => {
    const { owner: a } = await joinedGroup(t, []);
    const r = { ...a.r, waits: { never: { kind: 'none' as const, since: 0, delay: 0 } } };
    // `never` is no scope of the group: keep closes it, and notes nothing.
    const closed = await keep(a.p, r, { now: 1_000_000 });
    expect(closed.waits).toEqual({});
    expect(closed.seenAt).toBeUndefined();
  });
});
