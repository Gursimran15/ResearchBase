import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { GROUP_SCOPE } from '@researchbase/domain/folder/types';
import { addProjectMember, approve, completeJoin, createGroup, heldKeys, invite, keep, pendingRequests, recoverOwnership, removePerson, removeProjectMember, requestToJoin, restrictProject, view, writePack, type Ports } from './group';
import { emptyMemory } from './scan';
import { charterCommitment } from './seal';
import { memoryKeys } from './testing/memoryKeys';
import { FAST } from './testing/groupKit';
import { signRequest, signStatement } from './write';
import { MARKER } from './layout';
import { commitment, openObject, deriveKeys } from './seal';
import { joinedGroup, syncOnce, tempDirs, type Computer } from './testing/groupKit';
import { sealWrap } from './wrap';
import { publish, sealStatement } from './write';
import { pathOf, placeOf } from './layout';

/**
 * Keys a wrap gives are only candidates (R6-3-01): a removed person who still reaches the folder, and still holds the
 * group's earlier keys, writes wraps and statements of their choosing; an honest computer must neither take them as the
 * group's nor hand its current keys to that person.
 */

const t = tempDirs();
afterEach(() => t.cleanup());
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');

/** Every statement object a computer's cache holds, opened under a charter key. */
async function statementsOf(c: Computer, charter: Uint8Array): Promise<{ name: string; object: Record<string, unknown> }[]> {
  const out: { name: string; object: Record<string, unknown> }[] = [];
  for (const e of await c.p.cache.list('charter')) {
    const at = placeOf(`charter/${e.name}`);
    if (!at) continue;
    const o = openObject(deriveKeys(charter), await c.p.cache.read(pathOf('charter', at.name)));
    if (o && o.kind === 'statement') out.push({ name: e.name, object: o.object as Record<string, unknown> });
  }
  return out;
}

/** A wrap for a device, published until its name sorts before (or after) every wrap the folder holds. */
async function plantWrap(attacker: Computer, box: string, header: { device: string; group: string; scope: string }, payload: { charter: string; epochs: Record<string, string> }, first: boolean) {
  const names = (await attacker.p.folder.list('keys')).flatMap((e) => placeOf(`keys/${e.name}`)?.name ?? []).sort();
  for (let i = 0; i < 2000; i++) {
    const bytes = sealWrap(box, header, payload);
    const out = await publish(attacker.p.cache, attacker.p.folder, 'keys', bytes);
    if (first ? out.name < names[0]! : out.name > names.at(-1)!) return;
    await attacker.p.folder.remove(pathOf('keys', out.name)).catch(() => undefined);
  }
  throw new Error('no wrap name sorted where wanted');
}

/** A owner, B and C members; A removes C; every computer looks; C keeps its old keys. */
async function removedC() {
  const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
  const old = await heldKeys(c!.p, c!.r);
  const before = (await view(a.p, a.r)).state!.charter;
  const oldEpoch = before.epochs.get(GROUP_SCOPE)!.current[0]!;
  const cKey = before.devices.get(c!.r.device)!.personKey;
  a.r = await removePerson(a.p, a.r, cKey);
  for (const x of [a, b!, c!]) await syncOnce(x);
  b!.r = await keep(b!.p, b!.r);
  for (const x of [a, b!]) await syncOnce(x);
  const after = (await view(b!.p, b!.r)).state!.charter;
  const newEpoch = after.epochs.get(GROUP_SCOPE)!.current[0]!;
  expect(newEpoch).not.toBe(oldEpoch);
  expect(after.epochs.get(GROUP_SCOPE)!.holders.get(newEpoch)!.has(c!.r.device)).toBe(false);
  return { a, b: b!, c: c!, old, oldEpoch, newEpoch, cKey };
}

describe('wraps give candidates, not keys (R6-3-01)', () => {
  it('a removed person who seals a chosen part of the charter under another key, with a wrap that sorts first, is neither readmitted nor given the current keys', async () => {
    const { b, c, old, oldEpoch, newEpoch, cKey } = await removedC();
    const bView = await view(b.p, b.r);
    const box = bView.boxes.get(b.r.device)!;
    // The removal, and every key grant or epoch after it, left out; the rest sealed again under K'.
    const k2 = new Uint8Array(randomBytes(32));
    const all = await statementsOf(b, old.charter!);
    const leftOut = new Set(['remove-person', 'key-grant']);
    const kept = all.filter(({ object }) => {
      const body = object.body as { kind: string; scope?: string };
      return !leftOut.has(body.kind) && !(body.kind === 'epoch' && sealedAfter(object, oldEpoch));
    });
    for (const { object } of kept) await publish(c.p.cache, c.p.folder, 'charter', sealStatement(k2, object));
    await plantWrap(c, box, { device: b.r.device, group: b.r.group, scope: GROUP_SCOPE }, { charter: b64(k2), epochs: { [oldEpoch]: b64(old.epochs.get(`${GROUP_SCOPE}\u0000${oldEpoch}`)!) } }, true);

    await syncOnce(b);
    const grantsBefore = (await view(b.p, b.r)).statements.filter((s) => s.body.kind === 'key-grant').length;
    b.r = await keep(b.p, b.r);
    await syncOnce(b);
    const v = await view(b.p, b.r);
    const ch = v.state!.charter;
    expect([...ch.persons.values()].find((x) => x.key === cKey)?.removed).toBe(true);
    expect(v.statements.filter((s) => s.body.kind === 'key-grant').length).toBe(grantsBefore);
    expect(v.statements.some((s) => s.body.kind === 'key-grant' && (s.body as { device: string }).device === c.r.device && s.signer === b.r.device)).toBe(false);
    const w = await writePack(b.p, b.r, [{ record: 'note-1', body: { kind: 'page', project: null, body: { text: 'after the attack' }, at: new Date().toISOString() } }]);
    b.r = w.record;
    const mine = await readPackEpoch(b, w.id);
    expect(mine).toBe(newEpoch);
  });

  it('a wrap with a random charter key leaves the group open; a wrong key for the current epoch, named to sort last, changes nothing', async () => {
    const { b, c, newEpoch } = await removedC();
    const box = (await view(b.p, b.r)).boxes.get(b.r.device)!;
    await plantWrap(c, box, { device: b.r.device, group: b.r.group, scope: GROUP_SCOPE }, { charter: b64(new Uint8Array(randomBytes(32))), epochs: {} }, true);
    await plantWrap(c, box, { device: b.r.device, group: b.r.group, scope: GROUP_SCOPE }, { charter: b64(new Uint8Array(randomBytes(32))), epochs: { [newEpoch]: b64(new Uint8Array(randomBytes(32))) } }, false);
    await syncOnce(b);
    const v = await view(b.p, b.r);
    expect(v.standing).toEqual({ kind: 'ready' });
    const held = await heldKeys(b.p, b.r);
    expect(held.epochs.has(`${GROUP_SCOPE}\u0000${newEpoch}`)).toBe(true);
    const w = await writePack(b.p, b.r, [{ record: 'note-2', body: { kind: 'page', project: null, body: { text: 'still writing' }, at: new Date().toISOString() } }]);
    b.r = w.record;
    expect(await readPackEpoch(b, w.id)).toBe(newEpoch);
  });
});

describe('a person taken off a restricted project (R6-3-01)', () => {
  it('who rolls back the project\u2019s part of the charter for another member is not given the project\u2019s new keys', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const keyOf = async (x: Computer) => (await view(a.p, a.r)).state!.charter.devices.get(x.r.device)!.personKey;
    const made = await restrictProject(a.p, a.r, 'Quiet');
    a.r = made.record;
    const scope = made.scope;
    a.r = await addProjectMember(a.p, a.r, scope, await keyOf(b!));
    a.r = await addProjectMember(a.p, a.r, scope, await keyOf(c!));
    for (const x of [a, b!, c!, a, b!, c!]) await syncOnce(x);
    const old = await heldKeys(c!.p, c!.r);
    const oldEpoch = (await view(b!.p, b!.r)).state!.charter.epochs.get(scope)!.current[0]!;
    expect(old.epochs.has(`${scope}\u0000${oldEpoch}`)).toBe(true);
    a.r = await removeProjectMember(a.p, a.r, scope, await keyOf(c!));
    for (const x of [a, b!, c!, a, b!]) await syncOnce(x);
    const after = (await view(b!.p, b!.r)).state!.charter.epochs.get(scope)!;
    const newEpoch = after.current[0]!;
    expect(newEpoch).not.toBe(oldEpoch);

    // C, still a member and holding the group's charter key, seals all but the taking-off under another key for B.
    const k2 = new Uint8Array(randomBytes(32));
    for (const { object } of await statementsOf(b!, old.charter!)) {
      const body = object.body as { kind: string; scope?: string; follows?: string[] };
      if (body.kind === 'remove-project-member' || body.kind === 'key-grant' || (body.kind === 'epoch' && body.scope === scope && (body.follows ?? []).length)) continue;
      await publish(c!.p.cache, c!.p.folder, 'charter', sealStatement(k2, object));
    }
    const box = (await view(b!.p, b!.r)).boxes.get(b!.r.device)!;
    await plantWrap(c!, box, { device: b!.r.device, group: b!.r.group, scope }, { charter: b64(k2), epochs: { [oldEpoch]: b64(old.epochs.get(`${scope}\u0000${oldEpoch}`)!) } }, true);
    await syncOnce(b!);
    b!.r = await keep(b!.p, b!.r);
    await syncOnce(b!);
    const v = await view(b!.p, b!.r);
    expect(v.statements.some((s) => s.body.kind === 'key-grant' && (s.body as { device: string; scope: string }).device === c!.r.device && (s.body as { scope: string }).scope === scope && s.signer === b!.r.device)).toBe(false);
    const w = await writePack(b!.p, b!.r, [{ record: 'quiet-1', body: { kind: 'page', project: scope, body: { text: 'kept from C' }, at: new Date().toISOString() } }], scope);
    b!.r = w.record;
    expect(await readPackEpoch(b!, w.id)).toBe(newEpoch);
  });
});

describe('recovering ownership takes the founding statement from the recovery wrap, never from the marker (R6-3-02)', () => {
  it('a member who writes a second founding statement with the same recovery key and rewrites the marker gains nothing', async () => {
    const folder = t.dir('shared');
    const a: Ports = { keys: memoryKeys(), folder, cache: t.dir('cache-a') };
    const created = await createGroup(a, { groupName: 'Reading group', personName: 'Ada' });
    const owner: Computer = { p: a, r: created.record };
    const mp: Ports = { keys: memoryKeys(), folder, cache: t.dir('cache-m') };
    const inv = await invite(a, owner.r, 'member');
    owner.r = inv.record;
    const joined = await requestToJoin(mp, inv.code, 'Mallory', FAST);
    const m: Computer = { p: mp, r: joined.record };
    await syncOnce(m);
    await syncOnce(owner);
    const pending = (await pendingRequests(a, owner.r)).find((x) => x.device === m.r.device)!;
    owner.r = await approve(a, owner.r, pending, await joined.checkCode, FAST);
    await syncOnce(m);
    m.r = (await completeJoin(mp, m.r)).record;
    await syncOnce(m);
    const trueFound = owner.r.found;
    const people = [...(await view(a, owner.r)).state!.charter.persons.values()].map((x) => x.key).sort();

    // Mallory founds the group again, as founder, with the real group id, the real recovery key and the real charter key.
    const k = (await heldKeys(mp, m.r)).charter!;
    const realFound = (await view(mp, m.r)).statements.find((s) => s.id === trueFound)!;
    // A device of Mallory's own making: she holds its private key, as anyone does on their own computer.
    const evil = memoryKeys();
    const d = await evil.make(m.r.group);
    const me = { group: m.r.group, device: d.device, keys: d.keys, sign: (text: Buffer) => evil.sign(d.device, text) };
    const req = await signRequest(me, { name: 'Mallory' });
    const fake = await signStatement(me, { prev: null, under: null, body: { kind: 'found', recovery: (realFound.body as { recovery: string }).recovery, founder: req.object, name: 'Reading group', charter: charterCommitment(k) } });
    await publish(mp.cache, folder, 'charter', sealStatement(k, fake.object));
    await folder.write(MARKER, new TextEncoder().encode(JSON.stringify({ format: 'researchbase-group/1', found: fake.id, group: m.r.group })), { replace: true });

    // The owner's new computer recovers with the true code.
    const np: Ports = { keys: memoryKeys(), folder, cache: t.dir('cache-n') };
    const n: Computer = { p: np, r: { ...owner.r, memory: emptyMemory() } };
    await syncOnce(n);
    const out = await recoverOwnership(np, { code: created.recoveryCode, name: 'Ada again' });
    expect(out.record.found).toBe(trueFound);
    expect(out.view.state!.charter.found).toBe(trueFound);
    const now = [...out.view.state!.charter.persons.values()].map((x) => x.key).sort();
    expect(now).toEqual(people);
  });
});

describe('an approval gives only epochs the judged charter counts valid (R6-3b-11)', () => {
  it('an epoch a removed person wrote after the removal, wrapped to the owner, is not passed on to a new member', async () => {
    const { a, c, old, newEpoch } = await removedC();
    // C, removed, writes an epoch of its own and wraps its key to A: A holds a key a statement commits to.
    const key = new Uint8Array(randomBytes(32));
    const cAuthor = { group: c.r.group, device: c.r.device, keys: c.r.keys, sign: (text: Buffer) => c.p.keys.sign(c.r.device, text) };
    const st = await signStatement(cAuthor, { prev: c.r.last, under: null, body: { kind: 'epoch', scope: GROUP_SCOPE, follows: [], recipients: [a.r.device, c.r.device], key: commitment(key) } });
    await publish(c.p.cache, c.p.folder, 'charter', sealStatement(old.charter!, st.object));
    const aBox = (await view(a.p, a.r)).boxes.get(a.r.device)!;
    await publish(c.p.cache, c.p.folder, 'keys', sealWrap(aBox, { device: a.r.device, group: a.r.group, scope: GROUP_SCOPE }, { charter: b64(old.charter!), epochs: { [st.id]: b64(key) } }));
    await syncOnce(a);
    // The request reached the check: A holds the key, and the charter does not count the epoch.
    expect((await heldKeys(a.p, a.r)).epochs.has(`${GROUP_SCOPE}\u0000${st.id}`)).toBe(true);
    expect((await view(a.p, a.r)).state!.charter.epochs.get(GROUP_SCOPE)!.valid).not.toContain(st.id);
    // A new member joins through A.
    const inv = await invite(a.p, a.r, 'member');
    a.r = inv.record;
    const dp: Ports = { keys: memoryKeys(), folder: a.p.folder, cache: t.dir('cache-d') };
    const joined = await requestToJoin(dp, inv.code, 'Dora', FAST);
    const d: Computer = { p: dp, r: joined.record };
    await syncOnce(d);
    await syncOnce(a);
    const pending = (await pendingRequests(a.p, a.r)).find((x) => x.device === d.r.device)!;
    a.r = await approve(a.p, a.r, pending, await joined.checkCode, FAST);
    const grant = (await view(a.p, a.r)).statements.find((s) => s.body.kind === 'key-grant' && (s.body as { device: string }).device === d.r.device)!;
    expect((grant.body as { epochs: readonly string[] }).epochs).toContain(newEpoch);
    expect((grant.body as { epochs: readonly string[] }).epochs).not.toContain(st.id);
    await syncOnce(d);
    d.r = (await completeJoin(dp, d.r)).record;
    expect((await heldKeys(d.p, d.r)).epochs.has(`${GROUP_SCOPE}\u0000${st.id}`)).toBe(false);
  });
});

/** Whether an epoch statement came after the old epoch in its signer's chain (it follows it). */
function sealedAfter(object: Record<string, unknown>, oldEpoch: string): boolean {
  const body = object.body as { follows?: string[] };
  return (body.follows ?? []).includes(oldEpoch);
}

/** The epoch a pack this computer wrote was sealed under, as its own view reads it. */
async function readPackEpoch(c: Computer, packId: string): Promise<string | null> {
  const p = (await view(c.p, c.r)).packs.find((x) => (x as { id?: string }).id === packId) as { epoch?: string } | undefined;
  return p?.epoch ?? null;
}
