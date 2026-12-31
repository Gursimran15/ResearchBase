import { afterEach, describe, expect, it } from 'vitest';
import { GROUP_SCOPE } from '@researchbase/domain/folder/types';
import { caughtUp, cutLost, heldKeys, invite, keep, ownStatements, recoverOwnership, removePerson, view, writePack, type Ports } from './group';
import { memoryKeys } from './testing/memoryKeys';
import { joinedGroup, syncOnce, tempDirs, type Computer } from './testing/groupKit';
import { emptyMemory } from './scan';
import { publish, sealStatement } from './write';

/**
 * A malformed statement keeps the signer and `prev` it claims (R6-3b-01): anyone holding the charter key can seal one
 * naming another device, following that device's last statement. The core's own chain logic (the tips a cut names, this
 * device's catching up with its own chain, the recovery chain's tip) must never take it as that device's.
 */

const t = tempDirs();
afterEach(() => t.cleanup());

/** C seals, under the charter key it holds, a statement claiming `signer` and following `prev`, signed by no one. */
async function plantForged(c: Computer, signer: string, prev: string | null): Promise<void> {
  const k = (await heldKeys(c.p, c.r)).charter!;
  const object = { v: 1, group: c.r.group, signer, keys: c.r.keys, prev, under: null, body: { kind: 'key-grant', scope: GROUP_SCOPE, epochs: [], device: c.r.device }, sig: 'AAAA' };
  await publish(c.p.cache, c.p.folder, 'charter', sealStatement(k, object));
  await syncOnce(c);
}

const persons = async (c: Computer) => [...(await view(c.p, c.r)).state!.charter.persons.values()].filter((x) => !x.removed).map((x) => x.key).sort();

describe('a forged statement never joins a device\u2019s own chain (R6-3b-01)', () => {
  it('this computer does not catch up onto a statement that claims to follow its own', async () => {
    const { owner: a, others: [, c] } = await joinedGroup(t, ['member', 'member']);
    const before = a.r.last;
    expect(before).not.toBeNull();
    await plantForged(c!, a.r.device, before);
    await syncOnce(a);
    const v = await view(a.p, a.r);
    // The request reached the check: the forged statement is in the view, claiming A and following A's last.
    expect(v.statements.some((s) => s.signer === a.r.device && s.prev === before && s.id !== before)).toBe(true);
    expect(ownStatements(v, a.r.device).some((s) => s.prev === before)).toBe(false);
    a.r = await caughtUp(a.p, a.r);
    expect(a.r.last).toBe(before);
    a.r = (await invite(a.p, a.r, 'member')).record;
    const next = (await view(a.p, a.r)).statements.find((s) => s.id === a.r.last)!;
    expect(next.prev).toBe(before);
  });

  for (const now of [false, true]) {
    it(`a recovery cut${now ? ' made now' : ''} names the lost computer\u2019s real tip, so every person it admitted stays`, async () => {
      const { folder, owner: a, others: [b, c], recoveryCode } = await joinedGroup(t, ['member', 'member']);
      const people = await persons(a);
      const packB = await writePack(b!.p, b!.r, [{ record: 'note:1', body: { text: 'Written on B' } }]);
      b!.r = packB.record;
      await syncOnce(b!);
      await plantForged(c!, a.r.device, a.r.last);
      for (const x of [a, b!, c!]) await syncOnce(x);
      // A is lost. The owner's new computer recovers.
      const np: Ports = { keys: memoryKeys(), folder, cache: t.dir('cache-n') };
      const n: Computer = { p: np, r: { ...a.r, memory: emptyMemory() } };
      await syncOnce(n);
      const out = await recoverOwnership(np, { code: recoveryCode, name: 'Ada again' });
      n.r = out.record;
      expect(out.lost).toEqual([a.r.device]);
      if (!now) {
        await syncOnce(n);
        await syncOnce(b!);
        b!.r = await keep(b!.p, b!.r, { atOnce: true });
        await syncOnce(b!);
        await syncOnce(n);
      }
      n.r = await cutLost(np, n.r, recoveryCode, { now });
      for (const x of [n, b!, c!]) await syncOnce(x);
      const v = await view(np, n.r);
      const removal = v.statements.find((s) => (s.body as { kind: string }).kind === 'remove-owner-device')!;
      expect((removal.body as { tips: { statements: string } }).tips.statements).toBe(a.r.last);
      expect(await persons(n)).toEqual(people);
      expect(await persons(b!)).toEqual(people);
      expect((await view(b!.p, b!.r)).state!.validPacks.has(packB.id)).toBe(true);
      expect(v.state!.charter.devices.get(b!.r.device)!.state).toBe('active');
    });
  }

  it('a removal names the removed person\u2019s real tip', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    // Planted after B's real last statement, or as B's first if B has written none.
    const bLast = b!.r.last;
    await plantForged(c!, b!.r.device, bLast);
    for (const x of [a, b!]) await syncOnce(x);
    const bKey = (await view(a.p, a.r)).state!.charter.devices.get(b!.r.device)!.personKey;
    a.r = await removePerson(a.p, a.r, bKey, { now: true });
    const v = await view(a.p, a.r);
    const removal = v.statements.find((s) => (s.body as { kind: string }).kind === 'remove-person')!;
    const tips = (removal.body as { tips: Record<string, { statements: string | null }> }).tips;
    expect(tips[b!.r.device]!.statements).toBe(bLast);
  });

  it('the recovery chain\u2019s tip is never a forged statement claiming the recovery key', async () => {
    const { folder, owner: a, others: [, c], recoveryCode } = await joinedGroup(t, ['member', 'member']);
    const np: Ports = { keys: memoryKeys(), folder, cache: t.dir('cache-n') };
    const n: Computer = { p: np, r: { ...a.r, memory: emptyMemory() } };
    await syncOnce(n);
    const first = await recoverOwnership(np, { code: recoveryCode, name: 'Ada again' });
    n.r = first.record;
    const v1 = await view(np, n.r);
    const recoveryTip = ownStatements(v1, 'recovery').map((s) => s.id);
    expect(recoveryTip.length).toBeGreaterThan(0);
    const followed = new Set(ownStatements(v1, 'recovery').map((s) => s.prev));
    const tip = recoveryTip.filter((id) => !followed.has(id))[0]!;
    await syncOnce(c!);
    await plantForged(c!, 'recovery', tip);
    await syncOnce(n);
    // Every lost computer cut at once or later: the next statement by the code follows the real tip.
    n.r = await cutLost(np, n.r, recoveryCode, { now: true });
    const v2 = await view(np, n.r);
    // Read from the view itself, not through `ownStatements`: the forged statement is there, and the cut follows the
    // real tip beside it.
    const after = v2.statements.filter((s) => s.signer === 'recovery' && s.prev === tip);
    expect(after.map((s) => (s.body as { kind: string }).kind).sort()).toEqual(['malformed', 'remove-owner-device']);
  });
});
