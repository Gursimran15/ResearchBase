import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { GROUP_SCOPE } from '@researchbase/domain/folder/types';
import { addProjectMember, afterOf, approve, completeJoin, frontierOf, GAP, heldKeys, knowsAllBefore, inviteDevice, keep, pendingRequests, removePerson, removeProjectMember, RENEW_DELAY_MS, requestToJoin, restrictProject, UNHELD_MS, UNKNOWN_MS, unknownEpochs, view, writePack, type Ports } from './group';
import { memoryKeys } from './testing/memoryKeys';
import { publish, sealStatement, signStatement } from './write';
import { pathOf, placeOf } from './layout';
import { deriveKeys, openObject } from './seal';
import { FAST, joinedGroup, syncOnce, tempDirs, type Computer } from './testing/groupKit';
import { wrapHeaderOf } from './wrap';

/**
 * A computer that holds an epoch written after a removal, but not the removal itself, gives the removed person nothing
 * (R6-3b-02): the provider may deliver the epoch first, or a removed person who still writes to the folder may delete
 * the removal's file. Granting waits until this computer holds, without a gap, all the epoch's writer knew.
 */

const t = tempDirs();
afterEach(() => t.cleanup());
const personOf = async (a: Computer, x: Computer) => (await view(a.p, a.r)).state!.charter.devices.get(x.r.device)!.personKey;

/** The folder's statement files of one kind, opened with the charter key. */
async function filesOfKind(c: Computer, kind: string): Promise<string[]> {
  const charter = (await heldKeys(c.p, c.r)).charter!;
  const out: string[] = [];
  for (const e of await c.p.folder.list('charter')) {
    const name = placeOf(`charter/${e.name}`)?.name;
    if (!name) continue;
    const o = openObject(deriveKeys(charter), await c.p.folder.read(pathOf('charter', name)));
    if (o?.kind === 'statement' && (o.object as { body: { kind: string } }).body.kind === kind) out.push(name);
  }
  return out;
}

/** The wraps the folder holds for a device. */
async function wrapsFor(c: Computer, device: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await c.p.folder.list('keys')) {
    const name = placeOf(`keys/${e.name}`)?.name;
    if (name && wrapHeaderOf(await c.p.folder.read(pathOf('keys', name)))?.device === device) out.push(name);
  }
  return out.sort();
}

const grantsFor = async (c: Computer, device: string) => (await view(c.p, c.r)).statements.filter((s) => s.body.kind === 'key-grant' && (s.body as { device: string }).device === device).length;

async function withoutRemoval(kind: 'remove-person' | 'remove-project-member', remove: (a: Computer, c: Computer) => Promise<{ scope: string }>) {
  const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
  const { scope } = await remove(a, c!);
  // The removal's file leaves the folder before B looks; the epoch, grants and wraps stay. A's cache still has it.
  const files = await filesOfKind(a, kind);
  expect(files.length).toBe(1);
  const removal = await a.p.folder.read(pathOf('charter', files[0]!));
  await a.p.folder.remove(pathOf('charter', files[0]!));
  await syncOnce(b!);
  const vb = await view(b!.p, b!.r);
  // The request reached the check: B holds the new epoch, and C is still a reader of the scope in B's view.
  const e = vb.state!.charter.epochs.get(scope)!;
  const newest = e.valid.filter((x) => !e.holders.get(x)?.has(c!.r.device));
  expect(newest.length).toBeGreaterThan(0);
  expect((await heldKeys(b!.p, b!.r)).epochs.has(`${scope}\u0000${newest[0]}`)).toBe(true);
  expect(vb.state!.charter.readers.get(scope)!.has(c!.r.device)).toBe(true);
  const wraps = await wrapsFor(b!, c!.r.device);
  const grants = await grantsFor(b!, c!.r.device);
  b!.r = await keep(b!.p, b!.r, { now: Date.now(), random: () => 0.5 });
  await syncOnce(b!);
  expect(await wrapsFor(b!, c!.r.device)).toEqual(wraps);
  expect(await grantsFor(b!, c!.r.device)).toBe(grants);
  // The removal comes back: C is no reader any more, and nothing goes to C either.
  await a.p.folder.write(pathOf('charter', files[0]!), removal);
  await syncOnce(b!);
  expect((await view(b!.p, b!.r)).state!.charter.readers.get(scope)!.has(c!.r.device)).toBe(false);
  b!.r = await keep(b!.p, b!.r, { now: Date.now(), random: () => 0.5 });
  await syncOnce(b!);
  expect(await wrapsFor(b!, c!.r.device)).toEqual(wraps);
  // And B still writes in the scope.
  b!.r = (await writePack(b!.p, b!.r, [{ record: `note-${randomBytes(4).toString('hex')}`, body: { kind: 'page', project: scope === GROUP_SCOPE ? null : scope, body: { text: 'B' }, at: new Date().toISOString() } }], scope)).record;
}

describe('no key for a removed person from a computer that has not received the removal (R6-3b-02)', () => {
  it('a removal from the group', async () => {
    await withoutRemoval('remove-person', async (a, c) => {
      a.r = await removePerson(a.p, a.r, await personOf(a, c));
      return { scope: GROUP_SCOPE };
    });
  });

  it('a taking off from a restricted project', async () => {
    await withoutRemoval('remove-project-member', async (a, c) => {
      const made = await restrictProject(a.p, a.r, 'Quiet');
      a.r = made.record;
      for (const x of (await view(a.p, a.r)).state!.charter.devices.values()) {
        if (x.id !== a.r.device) a.r = await addProjectMember(a.p, a.r, made.scope, x.personKey);
      }
      for (const x of [a]) await syncOnce(x);
      a.r = await removeProjectMember(a.p, a.r, made.scope, await personOf(a, c));
      return { scope: made.scope };
    });
  });
});

/** Another computer of `c`'s person, joined through `c` with the check code. */
async function anotherComputer(c: Computer, tag: string): Promise<Computer> {
  const inv = await inviteDevice(c.p, c.r);
  c.r = inv.record;
  const p: Ports = { keys: memoryKeys(), folder: c.p.folder, cache: t.dir(`cache-${tag}`) };
  const joined = await requestToJoin(p, inv.code, `Computer ${tag}`, FAST);
  const d: Computer = { p, r: joined.record };
  await syncOnce(d);
  await syncOnce(c);
  const pending = (await pendingRequests(c.p, c.r)).find((x) => x.device === d.r.device)!;
  c.r = await approve(c.p, c.r, pending, await joined.checkCode, FAST);
  await syncOnce(d);
  d.r = (await completeJoin(p, d.r)).record;
  await syncOnce(c);
  return d;
}

describe('renewals and removals by a computer that has not received a removal (R6-3c-02)', () => {
  it('a second owner computer without the removal removes someone else: no earlier key for the removed person, and the projects wait', async () => {
    const { owner: a, others: [b, c, d] } = await joinedGroup(t, ['member', 'member', 'member']);
    const a2 = await anotherComputer(a, 'a2');
    const made = await restrictProject(a.p, a.r, 'Quiet');
    a.r = made.record;
    for (const x of [b!, c!, d!]) a.r = await addProjectMember(a.p, a.r, made.scope, await personOf(a, x));
    for (const x of [a, a2, b!, c!, d!]) await syncOnce(x);
    // A removes C; the removal's file leaves the folder before A2 looks.
    a.r = await removePerson(a.p, a.r, await personOf(a, c!), { now: true });
    await syncOnce(a);
    const files = await filesOfKind(a, 'remove-person');
    expect(files.length).toBe(1);
    await a.p.folder.remove(pathOf('charter', files[0]!));
    await syncOnce(a2);
    const v2 = await view(a2.p, a2.r);
    // The request reached the check: A2 holds the new group epoch, counts C as a reader, and knows it lacks something.
    const e = v2.state!.charter.epochs.get(GROUP_SCOPE)!;
    const post = e.valid.filter((x) => !e.holders.get(x)?.has(c!.r.device));
    expect(post.length).toBe(1);
    expect((await heldKeys(a2.p, a2.r)).epochs.has(`${GROUP_SCOPE}\u0000${post[0]}`)).toBe(true);
    expect(v2.state!.charter.readers.get(GROUP_SCOPE)!.has(c!.r.device)).toBe(true);
    expect(unknownEpochs(v2)).toContain(post[0]);
    // A2 removes D.
    const at = Date.now();
    a2.r = await removePerson(a2.p, a2.r, await personOf(a2, d!), { now: true });
    await syncOnce(a2);
    await syncOnce(c!);
    // C is given no key of the epoch written after its removal.
    expect((await heldKeys(c!.p, c!.r)).epochs.has(`${GROUP_SCOPE}\u0000${post[0]}`)).toBe(false);
    // The project D read is not renewed at once by A2, which lacks what A had read; it is after the long wait.
    const projectEpochs = async () => (await view(a2.p, a2.r)).state!.charter.epochs.get(made.scope)!;
    expect((await projectEpochs()).current).toEqual([]);
    a2.r = await keep(a2.p, a2.r, { now: at + 60_000, random: () => 0.5 });
    expect((await projectEpochs()).current).toEqual([]);
    a2.r = await keep(a2.p, a2.r, { now: at + UNHELD_MS + RENEW_DELAY_MS + 60_000, random: () => 0.5 });
    expect((await projectEpochs()).current.length).toBe(1);
    // That renewal gives C (still a reader in A2's view: the residual of ADR §10) the new key, but not the project's key
    // A wrote after removing C.
    const vp = await view(a2.p, a2.r);
    const byA = (await projectEpochs()).valid.filter((x) => vp.statements.find((s) => s.id === x)!.signer === a.r.device && !(vp.state!.charter.epochs.get(made.scope)!.holders.get(x)?.has(c!.r.device)));
    expect(byA.length).toBeGreaterThan(0);
    await syncOnce(a2);
    await syncOnce(c!);
    for (const x of byA) expect((await heldKeys(c!.p, c!.r)).epochs.has(`${made.scope}\u0000${x}`)).toBe(false);
  });
});

describe('what an epoch names in after (R6-3c-03)', () => {
  it('a signed statement whose prev no one holds is not named, so it cannot keep the next epoch\u2019s key from being given', async () => {
    const { owner: a, others: [b, c, d] } = await joinedGroup(t, ['member', 'member', 'member']);
    // C signs a statement following one that exists nowhere, and puts it in the folder.
    const planted = await signStatement({ group: c!.r.group, device: c!.r.device, keys: c!.r.keys, sign: (text) => c!.p.keys.sign(c!.r.device, text) }, { prev: 'f'.repeat(64), under: null, body: { kind: 'key-grant', scope: GROUP_SCOPE, epochs: [], device: c!.r.device } });
    await publish(c!.p.cache, c!.p.folder, 'charter', sealStatement((await heldKeys(c!.p, c!.r)).charter!, planted.object));
    for (const x of [c!, a, b!]) await syncOnce(x);
    const va = await view(a.p, a.r);
    // The request reached the check: the statement is held, not a stray, and not counted.
    expect(va.statements.some((s) => s.id === planted.id)).toBe(true);
    expect(va.state!.charter.malformed.has(planted.id)).toBe(false);
    expect(va.state!.charter.valid.has(planted.id) || va.state!.charter.void.has(planted.id)).toBe(false);
    expect(frontierOf(va)).not.toContain(planted.id);
    // A removes D; the new epoch names what A's charter counts, and B, holding it all, may pass the key on.
    a.r = await removePerson(a.p, a.r, await personOf(a, d!), { now: true });
    await syncOnce(a);
    await syncOnce(b!);
    const vb = await view(b!.p, b!.r);
    const e = vb.state!.charter.epochs.get(GROUP_SCOPE)!;
    const post = e.valid.filter((x) => !e.holders.get(x)?.has(d!.r.device));
    expect(post.length).toBe(1);
    const after = (vb.statements.find((s) => s.id === post[0]) as { after?: string[] }).after!;
    expect(after).not.toContain(planted.id);
    expect(knowsAllBefore(vb)(post[0]!)).toBe(true);
  });
});

describe('a counted statement above a gap (R6-3d-01)', () => {
  it('C signs a statement under its own admission following one no one holds: the next epoch marks the gap, and every computer may pass its key on', async () => {
    const { owner: a, others: [b, c, d] } = await joinedGroup(t, ['member', 'member', 'member']);
    const admit = (await view(c!.p, c!.r)).state!.charter.devices.get(c!.r.device)!.admit;
    const hole = 'e'.repeat(64);
    const planted = await signStatement({ group: c!.r.group, device: c!.r.device, keys: c!.r.keys, sign: (text) => c!.p.keys.sign(c!.r.device, text) }, { prev: hole, under: admit, body: { kind: 'key-grant', scope: GROUP_SCOPE, epochs: [], device: c!.r.device } });
    await publish(c!.p.cache, c!.p.folder, 'charter', sealStatement((await heldKeys(c!.p, c!.r)).charter!, planted.object));
    for (const x of [c!, a, b!]) await syncOnce(x);
    const va = await view(a.p, a.r);
    // The request reached the check: the statement is counted, so it is named, and the gap below it is marked.
    expect(va.state!.charter.valid.has(planted.id) || va.state!.charter.void.has(planted.id)).toBe(true);
    expect(frontierOf(va)).toContain(planted.id);
    expect(afterOf(va)).toContain(`${GAP}${hole}`);
    a.r = await removePerson(a.p, a.r, await personOf(a, d!), { now: true });
    await syncOnce(a);
    await syncOnce(b!);
    const vb = await view(b!.p, b!.r);
    const e = vb.state!.charter.epochs.get(GROUP_SCOPE)!;
    const post = e.valid.filter((x) => !e.holders.get(x)?.has(d!.r.device));
    expect(post.length).toBe(1);
    const after = (vb.statements.find((s) => s.id === post[0]) as { after?: string[] }).after!;
    expect(after).toContain(planted.id);
    expect(after).toContain(`${GAP}${hole}`);
    // B holds what A held, not more: the epoch is known, and nothing delays B's renewals.
    expect(knowsAllBefore(vb)(post[0]!)).toBe(true);
    expect(unknownEpochs(vb)).toEqual([]);
    // A gap not marked by the writer is still a gap: the same epoch without the marker would not be known.
    const unmarked = { ...vb, statements: vb.statements.map((s) => (s.id === post[0] ? { ...s, after: after.filter((x) => !x.startsWith(GAP)) } : s)) };
    expect(knowsAllBefore(unmarked as typeof vb)(post[0]!)).toBe(false);
  });

  it('an epoch unknown here for longer than the republish window no longer delays renewals; its key is still not given', async () => {
    const { owner: a, others: [b, c, d] } = await joinedGroup(t, ['member', 'member', 'member']);
    const a2 = await anotherComputer(a, 'a2');
    const made = await restrictProject(a.p, a.r, 'Quiet');
    a.r = made.record;
    for (const x of [b!, c!, d!]) a.r = await addProjectMember(a.p, a.r, made.scope, await personOf(a, x));
    for (const x of [a, a2, b!, c!, d!]) await syncOnce(x);
    a.r = await removePerson(a.p, a.r, await personOf(a, c!), { now: true });
    await syncOnce(a);
    const files = await filesOfKind(a, 'remove-person');
    await a.p.folder.remove(pathOf('charter', files[0]!));
    await syncOnce(a2);
    const at = Date.now();
    a2.r = await removePerson(a2.p, a2.r, await personOf(a2, d!), { now: true });
    await syncOnce(a2);
    const unknown = unknownEpochs(await view(a2.p, a2.r));
    expect(unknown.length).toBeGreaterThan(0);
    const projectEpochs = async () => (await view(a2.p, a2.r)).state!.charter.epochs.get(made.scope)!;
    expect((await projectEpochs()).current).toEqual([]);
    // Known to be unknown since long before: the renewal comes after the short delay, not the long wait.
    a2.r = { ...a2.r, unknownSince: Object.fromEntries(unknown.map((x) => [x, at - UNKNOWN_MS - 1])) };
    a2.r = await keep(a2.p, a2.r, { now: at, random: () => 0.5 });
    expect((await projectEpochs()).current).toEqual([]);
    a2.r = await keep(a2.p, a2.r, { now: at + RENEW_DELAY_MS, random: () => 0.5 });
    expect((await projectEpochs()).current.length).toBe(1);
    // Unknown only since now: the same renewal would wait (the earlier test); and the epochs' keys are still not passed on.
    for (const x of unknown) expect(knowsAllBefore(await view(a2.p, a2.r))(x)).toBe(false);
  });
});

describe('adding someone to a project on a computer that has not received a removal (R6-3d-02)', () => {
  it('the person is given the project’s earlier keys this computer can vouch for, and none written after the removal', async () => {
    const { owner: a, others: [b, c, d] } = await joinedGroup(t, ['member', 'member', 'member']);
    const a2 = await anotherComputer(a, 'a2');
    const made = await restrictProject(a.p, a.r, 'Quiet two');
    a.r = made.record;
    for (const x of [b!, d!]) a.r = await addProjectMember(a.p, a.r, made.scope, await personOf(a, x));
    for (const x of [a, a2, b!, c!, d!]) await syncOnce(x);
    const before = (await view(a.p, a.r)).state!.charter.epochs.get(made.scope)!.valid;
    // A removes C, then takes D off the project: its renewal is written knowing C's removal.
    a.r = await removePerson(a.p, a.r, await personOf(a, c!), { now: true });
    a.r = await removeProjectMember(a.p, a.r, made.scope, await personOf(a, d!), { now: true });
    await syncOnce(a);
    const files = await filesOfKind(a, 'remove-person');
    await a.p.folder.remove(pathOf('charter', files[0]!));
    await syncOnce(a2);
    const v2 = await view(a2.p, a2.r);
    const e = v2.state!.charter.epochs.get(made.scope)!;
    const later = e.valid.filter((x) => !before.includes(x));
    // The request reached the check: A2 holds the later key, counts C as active, and cannot vouch for that epoch.
    expect(later.length).toBeGreaterThan(0);
    for (const x of later) expect((await heldKeys(a2.p, a2.r)).epochs.has(`${made.scope}\u0000${x}`)).toBe(true);
    expect(v2.state!.charter.devices.get(c!.r.device)!.state).toBe('active');
    for (const x of later) expect(knowsAllBefore(v2)(x)).toBe(false);
    a2.r = await addProjectMember(a2.p, a2.r, made.scope, await personOf(a2, c!));
    await syncOnce(a2);
    await syncOnce(c!);
    const kc = (await heldKeys(c!.p, c!.r)).epochs;
    for (const x of later) expect(kc.has(`${made.scope}\u0000${x}`)).toBe(false);
    expect(before.some((x) => kc.has(`${made.scope}\u0000${x}`))).toBe(true);
  });
});
