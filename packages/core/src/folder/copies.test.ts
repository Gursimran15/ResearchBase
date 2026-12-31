import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { cutLost, heldKeys, recoverOwnership, removePerson, restrictProject, setRole, view, writePack, type Ports } from './group';
import { pathOf, placeOf } from './layout';
import { memoryKeys } from './testing/memoryKeys';
import { joinedGroup, syncOnce, tempDirs, type Computer } from './testing/groupKit';
import { emptyMemory } from './scan';
import { deriveKeys, nameOf, openObject } from './seal';
import { readStatement } from './wire';
import { publish, sealStatement } from './write';

/**
 * A statement's id is the hash of its text without its signature (R6-3c-01). Anyone holding the charter key can seal a
 * copy of a real statement with another `sig`: same id, other bytes, so another file, which the scan keeps and every
 * computer publishes again. The copy must never displace the statement: not as the founding statement, not in the
 * model's choice between two claims of one id, not in a device's own chain.
 */

const t = tempDirs();
afterEach(() => t.cleanup());

/** The folder's file holding the statement `id` with a signature that holds, and the statement as written. */
async function statementFile(c: Computer, id: string): Promise<{ name: string; object: Record<string, unknown> }> {
  const k = (await heldKeys(c.p, c.r)).charter!;
  const all: { name: string; object: Record<string, unknown> }[] = [];
  for (const e of await c.p.folder.list('charter')) {
    const name = placeOf(`charter/${e.name}`)?.name;
    if (!name) continue;
    const o = openObject(deriveKeys(k), await c.p.folder.read(pathOf('charter', name)));
    if (o?.kind === 'statement') all.push({ name, object: o.object as Record<string, unknown> });
  }
  // Statements of the recovery key are read with it, as the replica does.
  const found = all.find((f) => { const r = readStatement(f.object, null); return r?.id === c.r.found && !r.problem; });
  const recovery = (found?.object.body as { recovery?: string } | undefined)?.recovery ?? null;
  for (const f of all) {
    const r = readStatement(f.object, recovery);
    // The real statement only: a copy has its id too.
    if (r?.id === id && !r.problem) return f;
  }
  throw new Error(`no file holds ${id}`);
}

/**
 * C seals a copy of the statement `id` with a broken signature, publishes it and syncs. `first`: its file name ground
 * until it sorts before the real file's, the order a computer reads files in (the model's choice and the replica's
 * reading do not depend on order; the founding statement's search did).
 */
async function plantCopy(c: Computer, id: string, first = false): Promise<void> {
  const k = (await heldKeys(c.p, c.r)).charter!;
  const real = await statementFile(c, id);
  let copy = { ...real.object, sig: 'A'.repeat(86) };
  // The request reached the check: the copy reads with the same id and a problem.
  const read = readStatement(copy, null);
  expect(read?.id).toBe(id);
  expect(read?.problem).toMatch(/signature/);
  let bytes = sealStatement(k, copy);
  if (first) {
    // Sealing is deterministic: the planter varies the broken signature to move the name.
    for (let i = 0; nameOf(bytes) > real.name && i < 20_000; i++) {
      copy = { ...real.object, sig: randomBytes(64).toString('base64url') };
      bytes = sealStatement(k, copy);
    }
    expect(nameOf(bytes) < real.name).toBe(true);
  }
  await publish(c.p.cache, c.p.folder, 'charter', bytes);
  await syncOnce(c);
}

const charterOf = async (c: Computer) => (await view(c.p, c.r)).state!.charter;
const personOf = async (a: Computer, x: Computer) => (await charterOf(a)).devices.get(x.r.device)!.personKey;
const statementOfKind = async (c: Computer, kind: string) => (await view(c.p, c.r)).statements.find((s) => (s.body as { kind: string }).kind === kind)!.id;

describe('a copy with a broken signature never displaces the statement whose id it has (R6-3c-01)', () => {
  it('the founding statement: the group stays readable on every computer, and recovery is not refused', async () => {
    const { folder, owner: a, others: [b, c], recoveryCode } = await joinedGroup(t, ['member', 'member']);
    await plantCopy(c!, a.r.found, true);
    for (const x of [a, b!]) {
      await syncOnce(x);
      expect((await heldKeys(x.p, x.r)).charter).not.toBeNull();
      const v = await view(x.p, x.r);
      expect(v.state).not.toBeNull();
      expect(v.state!.charter.valid.has(a.r.found)).toBe(true);
      expect(v.state!.charter.malformed.has(a.r.found)).toBe(false);
    }
    const np: Ports = { keys: memoryKeys(), folder, cache: t.dir('cache-n') };
    const n: Computer = { p: np, r: { ...a.r, memory: emptyMemory() } };
    await syncOnce(n);
    await expect(recoverOwnership(np, { code: recoveryCode, name: 'Ada again' })).resolves.toMatchObject({ record: expect.anything() });
  });

  it('a removal: the removed person stays removed on every computer, and what they wrote after it stays set aside', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const cKey = await personOf(a, c!);
    a.r = await removePerson(a.p, a.r, cKey, { now: true });
    await syncOnce(a);
    // C writes before the removal reaches C's computer: a pack after the cut.
    const late = await writePack(c!.p, c!.r, [{ record: 'late-page', body: { kind: 'page', project: null, body: { title: 'After the removal', text: '', workId: null, handout: false }, at: new Date().toISOString() } }]);
    c!.r = late.record;
    await syncOnce(c!);
    const removal = await statementOfKind(a, 'remove-person');
    await plantCopy(c!, removal);
    for (const x of [a, b!]) {
      await syncOnce(x);
      const ch = await charterOf(x);
      expect(ch.valid.has(removal)).toBe(true);
      expect(ch.malformed.has(removal)).toBe(false);
      expect([...ch.persons.values()].find((p) => p.key === cKey)!.removed).toBe(true);
      // The request reached the check: the pack is held, and set aside.
      const v = await view(x.p, x.r);
      expect(v.packs.some((k) => (k as { id?: string }).id === late.id)).toBe(true);
      expect(v.state!.validPacks.has(late.id)).toBe(false);
    }
  });

  it('only the copy held at first, then the real file: the founding statement and a removal take effect once it arrives (R6-3d-05)', async () => {
    const { folder, owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const cKey = await personOf(a, c!);
    a.r = await removePerson(a.p, a.r, cKey, { now: true });
    await syncOnce(a);
    await syncOnce(c!);
    const removal = await statementOfKind(a, 'remove-person');
    await plantCopy(c!, a.r.found, true);
    await plantCopy(c!, removal);
    // Two real files go missing from the folder for a while; B reads it afresh with an empty cache.
    const away = await Promise.all([a.r.found, removal].map(async (id) => ({ ...(await statementFile(a, id)), bytes: undefined as Uint8Array | undefined })));
    const realNames = new Set<string>();
    for (const f of away) {
      const k = (await heldKeys(a.p, a.r)).charter!;
      const bytes = sealStatement(k, f.object);
      if (nameOf(bytes) !== f.name) continue;
      f.bytes = bytes;
      realNames.add(f.name);
      await folder.remove(pathOf('charter', f.name));
    }
    expect(realNames.size).toBe(2);
    const fresh: Computer = { p: { keys: b!.p.keys, folder, cache: t.dir('cache-b-again') }, r: { ...b!.r, memory: emptyMemory() } };
    await syncOnce(fresh);
    // With only the copies: no charter key from a founding statement that does not hold, and no state.
    expect((await heldKeys(fresh.p, fresh.r)).charter).toBeNull();
    expect((await view(fresh.p, fresh.r)).state).toBeNull();
    // The real files come back: the group reads, and C is removed.
    for (const f of away) await publish(fresh.p.cache, folder, 'charter', f.bytes!);
    await syncOnce(fresh);
    expect((await heldKeys(fresh.p, fresh.r)).charter).not.toBeNull();
    const ch = await charterOf(fresh);
    expect(ch.valid.has(a.r.found)).toBe(true);
    expect(ch.valid.has(removal)).toBe(true);
    expect([...ch.persons.values()].find((p) => p.key === cKey)!.removed).toBe(true);
  });

  it('a role change: the reader stays a reader', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const cKey = await personOf(a, c!);
    a.r = await setRole(a.p, a.r, cKey, 'reader', { now: true });
    await syncOnce(a);
    await syncOnce(c!);
    const change = await statementOfKind(a, 'set-role');
    await plantCopy(c!, change);
    for (const x of [a, b!]) {
      await syncOnce(x);
      const ch = await charterOf(x);
      expect(ch.valid.has(change)).toBe(true);
      expect([...ch.persons.values()].find((p) => p.key === cKey)!.role).toBe('reader');
    }
  });

  it('a restricted project: it and its members stay', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const made = await restrictProject(a.p, a.r, 'Quiet results');
    a.r = made.record;
    await syncOnce(a);
    await syncOnce(c!);
    await plantCopy(c!, made.scope);
    for (const x of [a, b!]) {
      await syncOnce(x);
      const ch = await charterOf(x);
      expect(ch.valid.has(made.scope)).toBe(true);
      expect(ch.projects.has(made.scope)).toBe(true);
    }
  });

  it('a recovery cut: the lost computer stays cut, and every person stays', async () => {
    const { folder, owner: a, others: [b, c], recoveryCode } = await joinedGroup(t, ['member', 'member']);
    const people = [...(await charterOf(b!)).persons.values()].filter((p) => !p.removed).map((p) => p.key).sort();
    const np: Ports = { keys: memoryKeys(), folder, cache: t.dir('cache-n') };
    const n: Computer = { p: np, r: { ...a.r, memory: emptyMemory() } };
    await syncOnce(n);
    n.r = (await recoverOwnership(np, { code: recoveryCode, name: 'Ada again' })).record;
    n.r = await cutLost(np, n.r, recoveryCode, { now: true });
    await syncOnce(n);
    await syncOnce(c!);
    const cut = await statementOfKind(n, 'remove-owner-device');
    await plantCopy(c!, cut);
    for (const x of [n, b!]) {
      await syncOnce(x);
      const ch = await charterOf(x);
      expect(ch.valid.has(cut)).toBe(true);
      expect(ch.devices.get(a.r.device)!.state).toBe('removed');
      expect([...ch.persons.values()].filter((p) => !p.removed).map((p) => p.key).sort()).toEqual(people);
    }
  });

  it('with a copy of the owner\u2019s removal planted, a recovery cut still names the owner\u2019s real tip and keeps every person', async () => {
    const { folder, owner: a, others: [b, c, d], recoveryCode } = await joinedGroup(t, ['member', 'member', 'member']);
    a.r = await removePerson(a.p, a.r, await personOf(a, d!), { now: true });
    await syncOnce(a);
    const kept = [...(await charterOf(a)).persons.values()].filter((p) => !p.removed).map((p) => p.key).sort();
    await syncOnce(c!);
    await plantCopy(c!, await statementOfKind(a, 'remove-person'));
    const np: Ports = { keys: memoryKeys(), folder, cache: t.dir('cache-n') };
    const n: Computer = { p: np, r: { ...a.r, memory: emptyMemory() } };
    await syncOnce(n);
    n.r = (await recoverOwnership(np, { code: recoveryCode, name: 'Ada again' })).record;
    n.r = await cutLost(np, n.r, recoveryCode, { now: true });
    for (const x of [n, b!]) {
      await syncOnce(x);
      const ch = await charterOf(x);
      expect(ch.devices.get(a.r.device)!.state).toBe('removed');
      expect([...ch.persons.values()].filter((p) => !p.removed).map((p) => p.key).sort()).toEqual(kept);
    }
  });
});
