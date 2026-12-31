import { afterEach, describe, expect, it } from 'vitest';
import { GROUP_SCOPE } from '@researchbase/domain/folder/types';
import { addProjectMember, approve, completeJoin, cutLost, grantAdmin, removeProjectMember, restrictProject, GroupError, heldKeys, inviteDevice, keep, removeDevice, writePack, lostComputers, ownComputersIn, pendingRequests, recoverOwnership, requestToJoin, view, type Ports } from './group';
import { memoryKeys } from './testing/memoryKeys';
import { FAST, joinedGroup, syncOnce, tempDirs, type Computer } from './testing/groupKit';
import { emptyMemory } from './scan';

/**
 * Which computers of the owner's a cut names (R6-3b-08): those recorded as lost when a computer recovered, never one
 * added afterwards; or those the owner chooses, by name, on any computer of theirs, with the recovery code.
 */

const t = tempDirs();
afterEach(() => t.cleanup());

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

describe('the owner\u2019s computers a cut names (R6-3b-08)', () => {
  it('after a recovery and its cut, a computer the owner adds is never offered for cutting', async () => {
    const { folder, owner: a, others: [b], recoveryCode } = await joinedGroup(t, ['member']);
    const n: Computer = { p: { keys: memoryKeys(), folder, cache: t.dir('cache-n') }, r: { ...a.r, memory: emptyMemory() } };
    await syncOnce(n);
    n.r = (await recoverOwnership(n.p, { code: recoveryCode, name: 'Ada again' })).record;
    expect(n.r.lost).toEqual([a.r.device]);
    expect((await lostComputers(n.p, n.r))!.lost).toEqual([a.r.device]);
    for (const x of [n, b!]) await syncOnce(x);
    b!.r = await keep(b!.p, b!.r, { atOnce: true });
    for (const x of [b!, n]) await syncOnce(x);
    n.r = await cutLost(n.p, n.r, recoveryCode);
    expect(n.r.lost).toBeUndefined();
    expect(await lostComputers(n.p, n.r)).toBeNull();
    const m = await anotherComputer(n, 'm');
    expect(await lostComputers(n.p, n.r)).toBeNull();
    expect(ownComputersIn(await view(n.p, n.r), n.r.device)).toBe(1);
    // Chosen by name, it would be offered; nothing is chosen by itself.
    const plan = (await lostComputers(n.p, n.r, []))!;
    expect(plan.lost).toEqual([]);
    expect(plan.computers).toEqual([{ device: m.r.device, name: 'Computer m' }]);
  });

  it('an owner with two computers who loses one cuts it from the other, with the code; the other stays', async () => {
    const { owner: a, others: [b], recoveryCode } = await joinedGroup(t, ['member']);
    const a2 = await anotherComputer(a, 'a2');
    for (const x of [a, a2, b!]) await syncOnce(x);
    expect(ownComputersIn(await view(a.p, a.r), a.r.device)).toBe(1);
    // No computer was recorded as lost here: nothing is offered by itself.
    expect(await lostComputers(a.p, a.r)).toBeNull();
    // A member's computer is not the owner's to cut.
    await expect(cutLost(a.p, a.r, recoveryCode, { devices: [b!.r.device] })).rejects.toMatchObject({ code: 'not-removable' });
    // The wrong code cuts nothing.
    await expect(cutLost(a.p, a.r, 'aaaaa-bbbbb-ccccc-ddddd-eeeee-f', { devices: [a2.r.device] })).rejects.toBeInstanceOf(GroupError);
    a.r = await cutLost(a.p, a.r, recoveryCode, { devices: [a2.r.device] });
    for (const x of [a, b!]) await syncOnce(x);
    const c = (await view(b!.p, b!.r)).state!.charter;
    expect(c.devices.get(a.r.device)!.state).toBe('active');
    expect(c.devices.get(a2.r.device)!.state).not.toBe('active');
    expect(ownComputersIn(await view(a.p, a.r), a.r.device)).toBe(0);
  });

  it('a holder taken off a project does not hold back a recovery\u2019s cut: it gives no keys (R6-4h-04)', async () => {
    const { folder, owner: a, others: [b], recoveryCode } = await joinedGroup(t, ['member']);
    const made = await restrictProject(a.p, a.r, 'Quiet results');
    a.r = made.record;
    const bKey = (await view(a.p, a.r)).state!.charter.devices.get(b!.r.device)!.personKey;
    a.r = await addProjectMember(a.p, a.r, made.scope, bKey);
    for (const x of [a, b!, a, b!]) await syncOnce(x);
    a.r = (await writePack(a.p, a.r, [{ record: 'note-q', body: { kind: 'page', project: null, body: { text: 'in the project' }, at: new Date().toISOString() } }], made.scope)).record;
    a.r = await removeProjectMember(a.p, a.r, made.scope, bKey, { now: true });
    for (const x of [a, b!, a, b!]) await syncOnce(x);
    const ch = (await view(b!.p, b!.r)).state!.charter;
    // B still holds an epoch of the project, and no longer reads it.
    expect([...ch.epochs.get(made.scope)!.holders.values()].some((h) => h.has(b!.r.device))).toBe(true);
    expect(ch.readers.get(made.scope)?.has(b!.r.device)).toBe(false);
    // The owner's only computer is lost; a new one recovers. Only B holds what the lost one held: it never gives it.
    const n: Computer = { p: { keys: memoryKeys(), folder, cache: t.dir('cache-n') }, r: { ...a.r, memory: emptyMemory() } };
    await syncOnce(n);
    n.r = (await recoverOwnership(n.p, { code: recoveryCode, name: 'Ada again' })).record;
    for (const x of [n, b!]) await syncOnce(x);
    b!.r = await keep(b!.p, b!.r, { atOnce: true });
    for (const x of [b!, n]) await syncOnce(x);
    const plan = (await lostComputers(n.p, n.r))!;
    expect(plan.waiting).not.toContain(made.scope);
    expect(plan.unreachable.map((u) => u.scope)).toContain(made.scope);
    // And the cut goes through without *now* (R6-4i-07).
    n.r = await cutLost(n.p, n.r, recoveryCode);
    expect(n.r.lost).toBeUndefined();
    await syncOnce(n);
    expect((await view(n.p, n.r)).state!.charter.devices.get(a.r.device)!.state).not.toBe('active');
  });

  it('a member\u2019s computer cannot cut the owner\u2019s, even with the code', async () => {
    const { owner: a, others: [b], recoveryCode } = await joinedGroup(t, ['member']);
    await expect(cutLost(b!.p, b!.r, recoveryCode, { devices: [a.r.device] })).rejects.toMatchObject({ code: 'no-authority' });
  });
});

describe('one computer of a member cut on its own (§3.3, §14.3, D-15)', () => {
  const personOf = async (on: Computer, of: Computer) => (await view(on.p, on.r)).state!.charter.devices.get(of.r.device)!.personKey;
  const groupEpoch = async (c: Computer) => (await view(c.p, c.r)).state!.charter.epochs.get(GROUP_SCOPE)!;

  it('the cut names the computer\u2019s tips; its epochs stop counting and the group\u2019s key is renewed at once without it; its person stays', async () => {
    const { owner: a, others: [b] } = await joinedGroup(t, ['member']);
    const b2 = await anotherComputer(b!, 'b2');
    for (const x of [b2, b!, a, b2]) await syncOnce(x);
    const w = await writePack(b2.p, b2.r, [{ record: 'note-1', body: { kind: 'page', project: null, body: { text: 'from the desk' }, at: new Date().toISOString() } }]);
    b2.r = w.record;
    await syncOnce(a);
    const before = await groupEpoch(a);
    expect(before.current.some((e) => before.holders.get(e)?.has(b2.r.device))).toBe(true);
    a.r = await removeDevice(a.p, a.r, b2.r.device);
    const v = await view(a.p, a.r);
    const cut = v.statements.find((s) => s.body.kind === 'remove-device')!;
    // What it wrote up to the cut stays: its last pack is named.
    expect(cut.body).toEqual({ kind: 'remove-device', target: b2.r.device, tips: { statements: null, packs: { [GROUP_SCOPE]: w.id } } });
    expect(v.state!.charter.devices.get(b2.r.device)!.state).not.toBe('active');
    const person = [...v.state!.charter.persons.values()].find((x) => x.key === v.state!.charter.devices.get(b!.r.device)!.personKey)!;
    expect([person.removed, v.state!.charter.devices.get(b!.r.device)!.state]).toEqual([false, 'active']);
    // A new current epoch of the group, held by the owner and the member's other computer, not by the cut one.
    const now = await groupEpoch(a);
    expect(now.current).toHaveLength(1);
    expect(before.valid).not.toContain(now.current[0]);
    const holders = now.holders.get(now.current[0]!)!;
    expect([holders.has(a.r.device), holders.has(b!.r.device), holders.has(b2.r.device)]).toEqual([true, true, false]);
    for (const x of [b!, b2]) await syncOnce(x);
    expect((await heldKeys(b!.p, b!.r)).epochs.has(`${GROUP_SCOPE}\u0000${now.current[0]}`)).toBe(true);
    expect((await heldKeys(b2.p, b2.r)).epochs.has(`${GROUP_SCOPE}\u0000${now.current[0]}`)).toBe(false);
  });

  it('an administrator cuts a member\u2019s computer, never one of the owner\u2019s or of a protected person; a member cuts none', async () => {
    const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
    const c2 = await anotherComputer(c!, 'c2');
    for (const x of [c!, c2, a, b!]) await syncOnce(x);
    a.r = await grantAdmin(a.p, a.r, await personOf(a, b!));
    for (const x of [b!, a, b!]) await syncOnce(x);
    b!.r = await keep(b!.p, b!.r);
    const b2 = await anotherComputer(b!, 'b2');
    for (const x of [b2, b!, a, c!]) await syncOnce(x);
    await expect(removeDevice(c!.p, c!.r, c2.r.device)).rejects.toMatchObject({ code: 'no-authority' });
    await expect(removeDevice(b!.p, b!.r, a.r.device)).rejects.toMatchObject({ code: 'not-removable', message: expect.stringMatching(/recovery code/) });
    await expect(removeDevice(b!.p, b!.r, b2.r.device)).rejects.toMatchObject({ code: 'not-removable', message: expect.stringMatching(/^An administrator cannot cut a computer of the owner, of an administrator/) });
    b!.r = await removeDevice(b!.p, b!.r, c2.r.device);
    await syncOnce(a);
    // The administrator's cut stands on the owner's computer too.
    expect((await view(a.p, a.r)).state!.charter.devices.get(c2.r.device)!.state).not.toBe('active');
    // The owner cuts an administrator's other computer.
    a.r = await removeDevice(a.p, a.r, b2.r.device);
    expect((await view(a.p, a.r)).state!.charter.devices.get(b2.r.device)!.state).not.toBe('active');
  });
});
