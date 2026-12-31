import { describe, expect, it } from 'vitest';
import { judge } from './charter';
import { GROUP_SCOPE, keyOf, RECOVERY, type Pack, type Statement } from './types';
import { World } from './testing/sim';
import { judgeUnder, stateUnder, type Variant } from './testing/variants';

/**
 * The expectations of reviews R5-4b, R6-1 and R6-2, one named test each (ADR 0062 §15). Where a rule can be broken on
 * its own, `guarded` also runs the test against that deliberately broken variant and requires it to fail, so the test
 * is known to guard the rule.
 */
function guarded(variant: keyof Variant, f: (v: Variant) => void): void {
  f({});
  expect(() => f({ [variant]: true }), `the test must fail when ${variant} is broken`).toThrow();
}

const owner = (w: World) => [...w.devices.values()].find((d) => d.person === w.owner && d.state === 'active')!.id;
const ownerUnder = (w: World) => w.devices.get(owner(w))!.admit;
const firstDevice = (w: World, person: string) => w.persons.get(person)!.devices[0]!;
const allKeys = (w: World) => new Set(w.packs.map((p) => keyOf(p.scope, p.epoch)));
const stateOf = (w: World, v: Variant = {}) => stateUnder({ statements: w.statements, packs: w.packs }, allKeys(w), w.foundId, v);
const packValid = (w: World, id: string, v: Variant = {}) => stateOf(w, v).validPacks.has(id);
/** A statement written by hand: by anyone, naming anything, continuing that device's chain. */
const raw = (w: World, device: string, under: string | null, body: Statement['body']) => w.sign(device, under, body);
const adminGrantOf = (w: World, person: string) => w.persons.get(person)!.adminGrant!;
const rawPack = (w: World, device: string, scope: string, under: string, epoch = w.epochs.get(scope)!, prev?: string | null): Pack => {
  const d = w.devices.get(device)!;
  const p: Pack = { id: `p-hand-${w.packs.length}`, device, scope, epoch, prev: prev === undefined ? d.packs.get(scope) ?? null : prev, under, ops: [{ record: 'r', body: { by: device } }] };
  w.packs.push(p);
  d.packs.set(scope, p.id);
  return p;
};
/** The key of each epoch a device holds is added to every key the tests read packs with. */
const leaveRaw = (w: World, device: string, statements: string | null) => raw(w, device, null, { kind: 'leave', tips: { statements } });

describe('R6-1-01: who is an administrator is not timeless', () => {
  it('a device an administrator removed before its person was promoted stays removed', () => {
    guarded('allDevicesProtected', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const p = w.addPerson(owner(w), 'member') as string;
      const stolen = w.addDevice(p) as string;
      expect(w.removeDevice(firstDevice(w, a), stolen)).toBe(true);
      w.grantAdmin(p);
      expect(judgeUnder(w.statements, w.foundId, v).devices.get(stolen)?.state).toBe('removed');
    });
  });

  it('a person made a member by an administrator, then promoted: the packs written meanwhile stay valid', () => {
    guarded('noAdoption', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const p = w.addPerson(firstDevice(w, a), 'reader') as string;
      expect(w.setRole(firstDevice(w, a), p, 'member')).toBe(true);
      const pack = w.write(firstDevice(w, p), GROUP_SCOPE, 'r1') as string;
      w.grantAdmin(p);
      expect(packValid(w, pack, v)).toBe(true);
    });
  });

  it('a cut an administrator signs on another administrator is void, listed as void, and stays void after the target’s demotion', () => {
    guarded('unprotected', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      const b = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      w.grantAdmin(b);
      const db = firstDevice(w, b);
      const cut = raw(w, firstDevice(w, a), adminGrantOf(w, a), { kind: 'remove-person', person: b, tips: { [db]: w.tips(db) } });
      w.revokeAdmin(b);
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.persons.get(b)?.removed).toBe(false);
      expect(c.devices.get(db)?.state).toBe('active');
      expect(c.void.has(cut.id) && !c.valid.has(cut.id)).toBe(true);
    });
  });

  it('a removal concurrent with a promotion is void (the grant does not adopt it), and listed as void', () => {
    guarded('unprotected', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const p = w.addPerson(owner(w), 'member') as string;
      const dp = firstDevice(w, p);
      // The administrator removes p without having seen the promotion the owner writes at the same time.
      const cut = raw(w, firstDevice(w, a), adminGrantOf(w, a), { kind: 'remove-person', person: p, tips: { [dp]: w.tips(dp) } });
      w.grantAdmin(p);
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.persons.get(p)?.removed).toBe(false);
      expect(c.void.has(cut.id)).toBe(true);
    });
  });
});

describe('R6-1-02 and R6-1-03: the charter never depends on the keys a replica holds', () => {
  it('a device that wrote in the group and in a restricted project leaves: replicas with and without the project key agree', () => {
    const w = new World();
    const p = w.addPerson(owner(w), 'member') as string;
    const project = w.restrict(owner(w)) as string;
    w.addMember(owner(w), project, p);
    const dp = firstDevice(w, p);
    w.write(dp, GROUP_SCOPE, 'g1');
    w.write(dp, project, 'x1');
    w.write(dp, GROUP_SCOPE, 'g2');
    w.leave(dp);
    const keys = allKeys(w);
    const groupOnly = new Set([...keys].filter((k) => k.startsWith(`${GROUP_SCOPE}\u0000`)));
    const full = stateUnder({ statements: w.statements, packs: w.packs }, keys, w.foundId);
    const part = stateUnder({ statements: w.statements, packs: w.packs }, groupOnly, w.foundId);
    expect([...part.charter.valid].sort()).toEqual([...full.charter.valid].sort());
    expect([...part.validPacks].sort()).toEqual([...full.validPacks].filter((id) => w.packs.find((x) => x.id === id)!.scope === GROUP_SCOPE).sort());
    const inGroup = ([r]: [string, unknown]) => r.startsWith(`${GROUP_SCOPE}/`);
    expect([...part.records].filter(inGroup)).toEqual([...full.records].filter(inGroup));
    expect([...part.records].length).toBe(2);
    expect(part.unreadable.size).toBe(1);
  });

  it('two epochs written in the same round are both current; a device that joins later holds both and writes under either', () => {
    const w = new World();
    const p = w.addPerson(owner(w), 'member') as string;
    const e0 = w.epochs.get(GROUP_SCOPE)!;
    const readers = [owner(w), firstDevice(w, p)];
    const e1 = raw(w, owner(w), ownerUnder(w), { kind: 'epoch', scope: GROUP_SCOPE, follows: [e0], recipients: readers });
    const e2 = raw(w, firstDevice(w, p), p, { kind: 'epoch', scope: GROUP_SCOPE, follows: [e0], recipients: readers });
    const c = judge(w.statements, w.foundId);
    expect([...c.epochs.get(GROUP_SCOPE)!.current].sort()).toEqual([e1.id, e2.id].sort());
    const q = w.addPerson(owner(w), 'member') as string;
    const dq = firstDevice(w, q);
    raw(w, owner(w), ownerUnder(w), { kind: 'key-grant', scope: GROUP_SCOPE, epochs: [e1.id, e2.id], device: dq });
    const pa: Pack = { id: 'p-under-e1', device: dq, scope: GROUP_SCOPE, epoch: e1.id, prev: null, under: q, ops: [{ record: 'a' }] };
    const pb: Pack = { id: 'p-under-e2', device: dq, scope: GROUP_SCOPE, epoch: e2.id, prev: 'p-under-e1', under: q, ops: [{ record: 'b' }] };
    w.packs.push(pa, pb);
    const st = stateUnder({ statements: w.statements, packs: w.packs }, new Set([keyOf(GROUP_SCOPE, e1.id), keyOf(GROUP_SCOPE, e2.id)]), w.foundId);
    expect(st.validPacks.has(pa.id) && st.validPacks.has(pb.id)).toBe(true);
    // Both epochs still qualify: every holder, the new device included, reads the group.
    expect([...st.charter.epochs.get(GROUP_SCOPE)!.current].sort()).toEqual([e1.id, e2.id].sort());
  });
});

describe('R6-1-04: leaves', () => {
  it('two leaves on two branches of one device’s chain keep only what both keep', () => {
    guarded('leavesOnOneChain', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      const dp = firstDevice(w, p);
      const base = raw(w, dp, p, { kind: 'invite', invitation: 'iv-base', person: p });
      // A fork: two statements follow the same one, each followed by a leave that names it.
      const x1: Statement = { id: 'x1', group: w.group, signer: dp, prev: base.id, under: p, body: { kind: 'invite', invitation: 'iv-1', person: p } };
      const x2: Statement = { id: 'x2', group: w.group, signer: dp, prev: base.id, under: p, body: { kind: 'invite', invitation: 'iv-2', person: p } };
      const l1: Statement = { id: 'l1', group: w.group, signer: dp, prev: 'x1', under: null, body: { kind: 'leave', tips: { statements: 'x1' } } };
      const l2: Statement = { id: 'l2', group: w.group, signer: dp, prev: 'x2', under: null, body: { kind: 'leave', tips: { statements: 'x2' } } };
      w.statements.push(x1, x2, l1, l2);
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.valid.has(base.id)).toBe(true);
      expect(c.valid.has('x1') || c.valid.has('x2')).toBe(false);
      expect(c.setAside.has('x1') && c.setAside.has('x2')).toBe(true);
      expect(c.devices.get(dp)?.state).toBe('left');
    });
  });

  it('an owner device that left writes nothing more; the owner’s other devices go on', () => {
    const w = new World();
    const d2 = w.addDevice(w.owner) as string;
    const d1 = owner(w);
    w.leave(d1);
    const late = raw(w, d1, w.devices.get(d1)!.admit, { kind: 'invite', invitation: 'late', role: 'member' });
    const c = judge(w.statements, w.foundId);
    expect(c.devices.get(d1)?.state).toBe('left');
    expect(c.setAside.has(late.id)).toBe(true);
    expect(c.devices.get(d2)?.state).toBe('active');
  });

  it('a stolen administrator’s device that leaves with an empty tip cascades; the owner’s removal with the right tips restores', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    const da = firstDevice(w, a);
    const x = w.addPerson(da, 'member') as string;
    const before = w.tips(da);
    leaveRaw(w, da, null);
    expect(judge(w.statements, w.foundId).persons.has(x)).toBe(false);
    raw(w, owner(w), ownerUnder(w), { kind: 'remove-device', target: da, tips: before });
    const c = judge(w.statements, w.foundId);
    expect(c.persons.has(x)).toBe(true);
    expect(c.devices.get(firstDevice(w, x))?.state).toBe('active');
  });

  it('an accept after a leave adds to the set the leave left', () => {
    const w = new World();
    const p = w.addPerson(owner(w), 'member') as string;
    const dp = firstDevice(w, p);
    const kept = raw(w, dp, p, { kind: 'invite', invitation: 'kept', person: p });
    const tail = raw(w, dp, p, { kind: 'invite', invitation: 'tail', person: p });
    leaveRaw(w, dp, kept.id);
    expect(judge(w.statements, w.foundId).valid.has(tail.id)).toBe(false);
    raw(w, owner(w), ownerUnder(w), { kind: 'accept', ids: [tail.id] });
    expect(judge(w.statements, w.foundId).valid.has(tail.id)).toBe(true);
  });
});

describe('R6-2-02: what a left device’s key can still withdraw (scenarios 4 to 6)', () => {
  it('scenario 4: a left device’s second leave cannot take away a device a grant adopted', () => {
    guarded('noPins', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      const d1 = firstDevice(w, p);
      const d2 = w.addDevice(p) as string;
      w.leave(d1, false);
      w.grantAdmin(p);
      leaveRaw(w, d1, null);
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.get(d2)?.state).toBe('active');
      expect(c.devices.get(d2)?.protected).toBe(true);
      expect(c.persons.get(p)?.admin).toBe(true);
    });
  });

  it('scenario 4, unprotected: once a leave is confirmed, a second leave of that key changes nothing', () => {
    guarded('noConfirm', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      const d1 = firstDevice(w, p);
      const d2 = w.addDevice(p) as string;
      w.leave(d1, true);
      leaveRaw(w, d1, null);
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.get(d2)?.state).toBe('active');
      expect(c.devices.get(d1)?.state).toBe('left');
    });
  });

  it('scenario 5: an administrator’s leave with an empty tip cannot take away a person a grant promoted', () => {
    guarded('noPins', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const da = firstDevice(w, a);
      const x = w.addPerson(da, 'member') as string;
      w.grantAdmin(x);
      leaveRaw(w, da, null);
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.persons.has(x)).toBe(true);
      expect(c.devices.get(firstDevice(w, x))?.state).toBe('active');
      expect(c.persons.get(x)?.admin).toBe(true);
    });
  });

  it('scenario 6: a confirmed leave keeps the epoch its device wrote, and the packs under it', () => {
    guarded('noConfirm', (v) => {
      const w = new World();
      const m = w.addPerson(owner(w), 'member') as string;
      const dm = firstDevice(w, m);
      const e = raw(w, dm, m, { kind: 'epoch', scope: GROUP_SCOPE, follows: [w.epochs.get(GROUP_SCOPE)!], recipients: [owner(w), dm] });
      const pack = rawPack(w, owner(w), GROUP_SCOPE, ownerUnder(w), e.id);
      w.leave(dm, true);
      leaveRaw(w, dm, null);
      expect(packValid(w, pack.id, v)).toBe(true);
      expect(judgeUnder(w.statements, w.foundId, v).valid.has(e.id)).toBe(true);
    });
  });

  it('scenario 6, before any confirmation: the leave withdraws the epoch (stated, §10); a cut from above with the right tips restores it', () => {
    const w = new World();
    const m = w.addPerson(owner(w), 'member') as string;
    const dm = firstDevice(w, m);
    const e = raw(w, dm, m, { kind: 'epoch', scope: GROUP_SCOPE, follows: [w.epochs.get(GROUP_SCOPE)!], recipients: [owner(w), dm] });
    const pack = rawPack(w, owner(w), GROUP_SCOPE, ownerUnder(w), e.id);
    const before = w.tips(dm);
    leaveRaw(w, dm, null);
    expect(packValid(w, pack.id)).toBe(false);
    raw(w, owner(w), ownerUnder(w), { kind: 'remove-device', target: dm, tips: before });
    expect(packValid(w, pack.id)).toBe(true);
  });

  it('an owner device’s leave confirmed by a peer it does not rest on: a second leave of its key withdraws nothing', () => {
    guarded('noConfirm', (v) => {
      const w = new World();
      const d1 = owner(w);
      const d2 = w.addDevice(w.owner) as string;
      const x = w.addPerson(d2, 'member') as string;
      w.leave(d2, true);
      leaveRaw(w, d2, null);
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.persons.has(x)).toBe(true);
      expect(c.devices.get(d1)?.state).toBe('active');
    });
  });

  it('an owner device that rests on the one that left cannot confirm it (stated, §10): the recovery key’s cut with the leave’s tips restores', () => {
    const w = new World();
    const d1 = owner(w);
    const d2 = w.addDevice(w.owner) as string;
    w.leave(d1, true);
    const honest = w.statements.find((s) => s.signer === d1 && s.body.kind === 'leave')!;
    leaveRaw(w, d1, null);
    // d2 was added by d1, so its confirmation of d1's leave cannot carry its own admission: a least fixed point.
    expect(judge(w.statements, w.foundId).devices.has(d2)).toBe(false);
    w.statements.push({ id: 'r-confirm', group: w.group, signer: RECOVERY, prev: null, under: null, body: { kind: 'remove-owner-device', target: d1, tips: (honest.body as { tips: { statements: string } }).tips } });
    const c = judge(w.statements, w.foundId);
    expect(c.devices.get(d2)?.owner).toBe(true);
    expect(c.devices.get(d2)?.state).toBe('active');
  });
});

describe('R6-2-01: one admission, however many statements carry it (scenarios 1 to 3)', () => {
  it('scenario 1: the inviter signs the same add-person again; the person and their device stay, under one id', () => {
    guarded('duplicatesContest', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const da = firstDevice(w, a);
      const x = w.addPerson(da, 'member') as string;
      w.grantAdmin(x);
      const add = w.stmt(x) as Statement & { body: { kind: 'add-person'; device: { invite: string } } };
      w.statements.push({ id: 'dup-x', group: w.group, signer: da, prev: add.body.device.invite, under: adminGrantOf(w, a), body: add.body });
      const c = judgeUnder(w.statements, w.foundId, v);
      const dx = firstDevice(w, x);
      expect(c.persons.get(x)?.admin).toBe(true);
      expect(c.devices.get(dx)?.state).toBe('active');
      expect(c.devices.get(dx)?.person).toBe(x);
      expect(c.contested.has(dx)).toBe(false);
      expect(c.aliases.get('dup-x')).toBe(x);
    });
  });

  it('a person\u2019s key stays the same when a lower duplicate of their admission arrives (R6-2b-06)', () => {
    const w = new World();
    const x = w.addPerson(owner(w), 'member') as string;
    const before = judge(w.statements, w.foundId);
    const key = before.persons.get(x)!.key;
    const add = w.stmt(x)!;
    w.statements.push({ id: '0-dup', group: w.group, signer: add.signer, prev: add.prev, under: add.under, body: add.body });
    const after = judge(w.statements, w.foundId);
    const same = [...after.persons.values()].filter((p) => p.key === key);
    expect(same).toHaveLength(1);
    expect(after.devices.get(firstDevice(w, x))?.person).toBe(same[0]!.id);
    expect(after.persons.size).toBe(before.persons.size);
  });

  it('scenario 2: an owner device replays the recovery key’s request; the rescue device stays an owner device', () => {
    guarded('duplicatesContest', (v) => {
      const w = new World();
      const rescue = w.recover();
      const request = (w.statements.find((s) => s.signer === RECOVERY)!.body as { device: { device: string } }).device;
      const replay = raw(w, owner(w), ownerUnder(w), { kind: 'add-owner-device', device: request });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.get(rescue)?.owner).toBe(true);
      expect(c.devices.get(rescue)?.state).toBe('active');
      expect(c.contested.size).toBe(0);
      // An owner device adds a device only by answering an owner's device invitation (§7.4): the replay is void.
      expect(c.void.has(replay.id)).toBe(true);
    });
  });

  it('scenario 3: two computers approve the same request; the new computer is admitted once, by both', () => {
    guarded('duplicatesContest', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      w.addDevice(p);
      const d3 = w.addDevice(p, true) as string;
      w.addDevice(w.owner);
      const o3 = w.addDevice(w.owner, true) as string;
      const c = judgeUnder(w.statements, w.foundId, v);
      for (const d of [d3, o3]) {
        expect(c.devices.get(d)?.state, d).toBe('active');
        expect(c.devices.get(d)?.admits.length, d).toBe(2);
      }
      expect(c.devices.get(o3)?.owner).toBe(true);
    });
  });

  it('a key that answered two invitations is listed as contested and goes to one person, the first admission reached (R6-2b-01)', () => {
    guarded('contestExcludes', (v) => {
      const w = new World();
      const d = owner(w);
      const under = ownerUnder(w);
      const a = raw(w, d, under, { kind: 'invite', invitation: 'i-a', role: 'member' });
      const first = raw(w, d, under, { kind: 'add-person', role: 'member', invitation: 'i-a', device: { device: 'twice', invitation: 'i-a', invite: a.id } });
      const b = raw(w, d, under, { kind: 'invite', invitation: 'i-b', role: 'member' });
      const second = raw(w, d, under, { kind: 'add-person', role: 'member', invitation: 'i-b', device: { device: 'twice', invitation: 'i-b', invite: b.id } });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.contested.has('twice')).toBe(true);
      // Both admissions are in one step and one pass: the lower id takes the key; the other admits no one.
      const [lo, hi] = [first.id, second.id].sort();
      expect(c.devices.get('twice')?.person).toBe(lo);
      expect(c.persons.has(hi!)).toBe(false);
      expect(c.void.has(hi!)).toBe(true);
    });
  });

  it('a member who replays the request of the owner’s new device under an invitation of its own evicts no one', () => {
    guarded('duplicatesContest', (v) => {
      const w = new World();
      const d2 = w.addDevice(w.owner) as string;
      const m = w.addPerson(owner(w), 'member') as string;
      const dm = firstDevice(w, m);
      const request = (w.statements.find((s) => s.body.kind === 'add-owner-device')!.body as { device: { device: string; invitation?: string } }).device;
      raw(w, dm, m, { kind: 'invite', invitation: request.invitation!, person: m });
      raw(w, dm, m, { kind: 'add-device', device: request });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.get(d2)?.state).toBe('active');
      expect(c.devices.get(d2)?.owner).toBe(true);
      expect(c.contested.size).toBe(0);
    });
  });

  it('a member who replays a joiner’s request before it is approved does not take the joiner’s device', () => {
    guarded('unboundRequests', (v) => {
      const w = new World();
      const m = w.addPerson(owner(w), 'member') as string;
      const dm = firstDevice(w, m);
      // The owner invited someone; the joiner's request is in the folder, not yet approved.
      const inv = raw(w, owner(w), ownerUnder(w), { kind: 'invite', invitation: 'iv-join', role: 'member' });
      const request = { device: 'joiner', invitation: 'iv-join', invite: inv.id };
      raw(w, dm, m, { kind: 'invite', invitation: 'iv-join', person: m });
      raw(w, dm, m, { kind: 'add-device', device: request });
      expect(judgeUnder(w.statements, w.foundId, v).devices.has('joiner')).toBe(false);
    });
  });
});

describe('R6-2b-01: a key\u2019s second request that no one answers changes nothing (scenarios A to E)', () => {
  const second = (w: World, signer: string, device: string, tag: string): Statement => {
    const s: Statement = { id: `second-${tag}`, group: w.group, signer, prev: null, under: null, body: { kind: 'add-device', device: { device, invitation: `again-${tag}`, invite: `nowhere-${tag}` } } };
    w.statements.push(s);
    return s;
  };

  it('A: an administrator\u2019s key asks again; the administrator and the person it added and the owner promoted stay', () => {
    guarded('contestExcludes', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const da = firstDevice(w, a);
      const x = w.addPerson(da, 'member') as string;
      w.grantAdmin(x);
      raw(w, da, w.devices.get(da)!.admit, { kind: 'add-device', device: { device: da, invitation: 'z', invite: 'z2' } });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.contested.has(da)).toBe(true);
      expect(c.persons.get(a)?.admin).toBe(true);
      expect(c.persons.get(x)?.admin).toBe(true);
      expect(c.devices.get(da)?.state).toBe('active');
    });
  });

  it('B: after a confirmed leave, a second request for that key (signed by anyone) keeps the epoch it wrote and the packs under it', () => {
    guarded('contestExcludes', (v) => {
      const w = new World();
      const m = w.addPerson(owner(w), 'member') as string;
      const dm = firstDevice(w, m);
      const e = raw(w, dm, m, { kind: 'epoch', scope: GROUP_SCOPE, follows: [w.epochs.get(GROUP_SCOPE)!], recipients: [owner(w), dm] });
      const pack = rawPack(w, owner(w), GROUP_SCOPE, ownerUnder(w), e.id);
      w.leave(dm, true);
      second(w, 'evil1', dm, 'b');
      expect(judgeUnder(w.statements, w.foundId, v).valid.has(e.id)).toBe(true);
      expect(packValid(w, pack.id, v)).toBe(true);
    });
  });

  it('C: a member removed with full tips whose key asks again: the epoch it wrote and others\u2019 packs under it stay valid', () => {
    guarded('contestExcludes', (v) => {
      const w = new World();
      const m = w.addPerson(owner(w), 'member') as string;
      const dm = firstDevice(w, m);
      const e = raw(w, dm, m, { kind: 'epoch', scope: GROUP_SCOPE, follows: [w.epochs.get(GROUP_SCOPE)!], recipients: [owner(w), dm] });
      const pack = rawPack(w, owner(w), GROUP_SCOPE, ownerUnder(w), e.id);
      w.removePerson(owner(w), m);
      second(w, dm, dm, 'c');
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.epochs.get(GROUP_SCOPE)?.valid).toContain(e.id);
      expect(packValid(w, pack.id, v)).toBe(true);
    });
  });

  it('D: the rescue device\u2019s key asks again: the recovery key\u2019s add stays valid and its device an active owner device', () => {
    guarded('contestExcludes', (v) => {
      const w = new World();
      const rescue = w.recover();
      second(w, 'evil1', rescue, 'd');
      const c = judgeUnder(w.statements, w.foundId, v);
      for (const s of w.statements.filter((x) => x.signer === RECOVERY)) expect(c.valid.has(s.id)).toBe(true);
      expect(c.devices.get(rescue)?.owner).toBe(true);
      expect(c.devices.get(rescue)?.state).toBe('active');
    });
  });

  it('E: scenario 4 with a second request by the left device instead of a second leave: the adopted device and the person stay', () => {
    guarded('contestExcludes', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      const d1 = firstDevice(w, p);
      const d2 = w.addDevice(p) as string;
      w.leave(d1, false);
      w.grantAdmin(p);
      second(w, d1, d1, 'e');
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.get(d2)?.state).toBe('active');
      expect(c.devices.get(d2)?.protected).toBe(true);
      expect(c.persons.get(p)?.admin).toBe(true);
    });
  });

  // A colluding administrator's add-person for a key someone else admitted, with the lowest id of the folder.
  const collude = (w: World, admin: string, key: string): Statement => {
    const da = firstDevice(w, admin);
    const inv = raw(w, da, adminGrantOf(w, admin), { kind: 'invite', invitation: 'collude', role: 'member' });
    const s: Statement = { id: '0-collude', group: w.group, signer: da, prev: inv.id, under: adminGrantOf(w, admin), body: { kind: 'add-person', role: 'member', invitation: 'collude', device: { device: key, invitation: 'collude', invite: inv.id } } };
    w.statements.push(s);
    return s;
  };

  it('the owner\u2019s admission of a person keeps its key against a lower administrator\u2019s admission of it', () => {
    guarded('ownerAdmissionsLater', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const m = w.addPerson(owner(w), 'member') as string;
      const dm = firstDevice(w, m);
      const s = collude(w, a, dm);
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.contested.has(dm)).toBe(true);
      expect(c.devices.get(dm)?.person).toBe(m);
      expect(c.persons.has(s.id)).toBe(false);
      expect(c.void.has(s.id)).toBe(true);
    });
  });

  it('stated (§10): between administrators, the first admission reached keeps a key that asked twice; the owner\u2019s revocation of the colluder with earlier tips gives it back', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    const b = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    w.grantAdmin(b);
    const m = w.addPerson(firstDevice(w, a), 'member') as string;
    const dm = firstDevice(w, m);
    const db = firstDevice(w, b);
    const before = w.devices.get(db)!.last;
    const s = collude(w, b, dm);
    // L (R6-2c-01): what the owner is shown: the key is contested, and the admission that lost it is void.
    const taken = judge(w.statements, w.foundId);
    expect(taken.devices.get(dm)?.person).toBe(s.id);
    expect(taken.contested.has(dm)).toBe(true);
    expect(taken.void.has(m)).toBe(true);
    raw(w, owner(w), ownerUnder(w), { kind: 'revoke-admin', grants: [adminGrantOf(w, b)], tips: { [db]: before } });
    const c = judge(w.statements, w.foundId);
    expect(c.devices.get(dm)?.person).toBe(m);
    expect(c.persons.get(m)?.devices).toContain(dm);
  });
});

describe('R6-2c-01: a key that asks twice and an admitter reached first (scenarios I to L)', () => {
  /** An add-device by `taker`'s device, with the lowest id of the folder, for `key`, answering its own device invitation. */
  const take = (w: World, taker: string, key: string, id = '0-take'): Statement => {
    const dt = firstDevice(w, taker);
    const inv = raw(w, dt, w.devices.get(dt)!.admit, { kind: 'invite', invitation: `take-${id}`, person: taker });
    const s: Statement = { id, group: w.group, signer: dt, prev: inv.id, under: w.devices.get(dt)!.admit, body: { kind: 'add-device', device: { device: key, invitation: `take-${id}`, invite: inv.id } } };
    w.statements.push(s);
    w.devices.get(dt)!.last = s.id;
    return s;
  };
  /** The statements with the owner's `settle-key` of `device` for `person` added (the guarded part runs twice). */
  const settled = (w: World, device: string, person: string): Statement[] => [...w.statements, { id: 'zz-settle', group: w.group, signer: owner(w), prev: null, under: ownerUnder(w), body: { kind: 'settle-key', device, person, replaces: [] } }];
  /** An epoch of the group written by `device` and a pack of the owner's under it. */
  const epochAndPack = (w: World, device: string) => {
    const e = raw(w, device, w.devices.get(device)!.admit, { kind: 'epoch', scope: GROUP_SCOPE, follows: [w.epochs.get(GROUP_SCOPE)!], recipients: w.readersOf(GROUP_SCOPE) });
    const pack = rawPack(w, owner(w), GROUP_SCOPE, ownerUnder(w), e.id);
    return { e, pack };
  };

  it('I, stated (§10): a reader\u2019s device takes a member\u2019s further computer, whose epoch and the packs under it fall; the owner\u2019s settle-key gives all back', () => {
    const w = new World();
    const x = w.addPerson(owner(w), 'member') as string;
    const y = w.addPerson(owner(w), 'reader') as string;
    const x2 = w.addDevice(x) as string;
    const { e, pack } = epochAndPack(w, x2);
    take(w, y, x2);
    const c = judge(w.statements, w.foundId);
    expect(c.contested.has(x2)).toBe(true);
    expect(c.devices.get(x2)?.person).toBe(y);
    expect(c.valid.has(e.id)).toBe(false);
    expect(packValid(w, pack.id)).toBe(false);
    guarded('noReservations', (v) => {
      const st = settled(w, x2, x);
      const after = judgeUnder(st, w.foundId, v);
      expect(after.devices.get(x2)?.person).toBe(x);
      expect(after.valid.has(e.id)).toBe(true);
      expect(stateUnder({ statements: st, packs: w.packs }, allKeys(w), w.foundId, v).validPacks.has(pack.id)).toBe(true);
    });
  });

  it('I2, stated (§10): a removed member\u2019s further computer taken by a new person; the owner\u2019s cut of the taker with tips before its invite gives it back', () => {
    const w = new World();
    const x = w.addPerson(owner(w), 'member') as string;
    const x2 = w.addDevice(x) as string;
    const { e, pack } = epochAndPack(w, x2);
    w.removePerson(owner(w), x);
    const z = w.addPerson(owner(w), 'member') as string;
    const dz = firstDevice(w, z);
    const before = w.tips(dz);
    take(w, z, x2);
    expect(judge(w.statements, w.foundId).valid.has(e.id)).toBe(false);
    expect(packValid(w, pack.id)).toBe(false);
    raw(w, owner(w), ownerUnder(w), { kind: 'remove-device', target: dz, tips: before });
    const c = judge(w.statements, w.foundId);
    expect(c.devices.get(x2)?.person).toBe(x);
    expect(c.valid.has(e.id)).toBe(true);
    expect(packValid(w, pack.id)).toBe(true);
  });

  it('J: a device a grant adopted is reserved for its person: another administrator\u2019s lower add-device of its key is void, and the person it added and the owner promoted stays', () => {
    guarded('noReservations', (v) => {
      const w = new World();
      const p1 = w.addPerson(owner(w), 'member') as string;
      const k2 = w.addDevice(p1) as string;
      w.grantAdmin(p1);
      const x = w.addPerson(k2, 'member') as string;
      w.grantAdmin(x);
      const p2 = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(p2);
      const s = take(w, p2, k2);
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.get(k2)?.person).toBe(p1);
      expect(c.persons.get(x)?.admin).toBe(true);
      expect(c.void.has(s.id)).toBe(true);
    });
  });

  it('J2: a promoted person whose admission is reached late keeps the device the grant names', () => {
    guarded('noReservations', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const da = firstDevice(w, a);
      // The administrator's add-person of p1 has an id below the owner's add-person of the administrator, so step 6
      // reaches it only in its second round.
      const inv = raw(w, da, adminGrantOf(w, a), { kind: 'invite', invitation: 'late', role: 'member' });
      const add: Statement = { id: '00-p1', group: w.group, signer: da, prev: inv.id, under: adminGrantOf(w, a), body: { kind: 'add-person', role: 'member', invitation: 'late', device: { device: 'p1-dev', invitation: 'late', invite: inv.id } } };
      w.statements.push(add);
      raw(w, owner(w), ownerUnder(w), { kind: 'grant-admin', person: add.id, devices: { 'p1-dev': null }, adopts: [add.id, inv.id] });
      const p2 = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(p2);
      take(w, p2, 'p1-dev');
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.get('p1-dev')?.person).toBe(add.id);
      expect(c.persons.get(add.id)?.admin).toBe(true);
    });
  });

  it('K, stated (§10): the owner who approves a request by a key an administrator admitted takes that key; the owner\u2019s settle-key gives it back', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    const m = w.addPerson(firstDevice(w, a), 'member') as string;
    const dm = firstDevice(w, m);
    const { e, pack } = epochAndPack(w, dm);
    const inv = raw(w, owner(w), ownerUnder(w), { kind: 'invite', invitation: 'again', role: 'member' });
    const k = raw(w, owner(w), ownerUnder(w), { kind: 'add-person', role: 'member', invitation: 'again', device: { device: dm, invitation: 'again', invite: inv.id } });
    const c = judge(w.statements, w.foundId);
    expect(c.devices.get(dm)?.person).toBe(k.id);
    expect(c.valid.has(e.id)).toBe(false);
    expect(packValid(w, pack.id)).toBe(false);
    guarded('noReservations', (v) => {
      const st = settled(w, dm, m);
      const after = judgeUnder(st, w.foundId, v);
      expect(after.devices.get(dm)?.person).toBe(m);
      expect(after.valid.has(e.id)).toBe(true);
      expect(after.void.has(k.id)).toBe(true);
      expect(stateUnder({ statements: st, packs: w.packs }, allKeys(w), w.foundId, v).validPacks.has(pack.id)).toBe(true);
    });
  });
});

describe('R6-2c-02: confirmations of owner devices\u2019 leaves, in two fixed points (scenarios M and N)', () => {
  /** The founder device d1 adds d3 and x; the recovery key adds r1; d1 leaves honestly and r1 confirms; then d1\u2019s key leaves again with an empty tip. */
  const setup = () => {
    const w = new World();
    const d1 = owner(w);
    const r1 = w.recover();
    const d3 = w.addDevice(w.owner) as string;
    const x = w.addPerson(d1, 'member') as string;
    w.leave(d1, false);
    const honest = w.statements.filter((s) => s.signer === d1 && s.body.kind === 'leave').at(-1)!;
    raw(w, r1, w.devices.get(r1)!.admit, { kind: 'confirm-leave', target: d1, leave: honest.id });
    const empty = leaveRaw(w, d1, null);
    return { w, d1, r1, d3, x, honest, empty };
  };

  it('M: a device that rests on the left one confirms its empty leave: its confirmation does not count, and what the founder device signed stays', () => {
    guarded('confirmsInOnePass', (v) => {
      const { w, d1, d3, x, empty } = setup();
      raw(w, d3, w.devices.get(d3)!.admit, { kind: 'confirm-leave', target: d1, leave: empty.id });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.persons.has(x)).toBe(true);
      expect(c.devices.get(d3)?.owner).toBe(true);
    });
  });

  it('N, stated (§10): a second rescue device confirms the empty leave: the meet is empty and the founder device\u2019s past goes, until the recovery key cuts with the honest tips', () => {
    const { w, d1, d3, x, empty, honest } = setup();
    const r2 = w.recover();
    raw(w, r2, w.devices.get(r2)!.admit, { kind: 'confirm-leave', target: d1, leave: empty.id });
    const c = judge(w.statements, w.foundId);
    expect(c.persons.has(x)).toBe(false);
    expect(c.devices.get(d3)?.owner ?? false).toBe(false);
    w.statements.push({ id: 'r-restore', group: w.group, signer: RECOVERY, prev: null, under: null, body: { kind: 'remove-owner-device', target: d1, tips: (honest.body as { tips: { statements: string } }).tips } });
    const after = judge(w.statements, w.foundId);
    expect(after.persons.has(x)).toBe(true);
    expect(after.devices.get(d3)?.owner).toBe(true);
  });
});

describe('R6-2b-02 to 04: owner signers, confirmations, the owner\u2019s cut', () => {
  it('F, stated (§10): an owner device\u2019s statements are not pinned; its unconfirmed early leave sets aside a person it added and the owner promoted, and the recovery key\u2019s cut with the honest tips restores', () => {
    const w = new World();
    const d2 = w.addDevice(w.owner) as string;
    const x = w.addPerson(d2, 'member') as string;
    w.grantAdmin(x);
    w.leave(d2, false);
    const honest = w.statements.filter((s) => s.signer === d2 && s.body.kind === 'leave').at(-1)!;
    leaveRaw(w, d2, null);
    expect(judge(w.statements, w.foundId).persons.has(x)).toBe(false);
    w.statements.push({ id: 'r-restore', group: w.group, signer: RECOVERY, prev: null, under: null, body: { kind: 'remove-owner-device', target: d2, tips: (honest.body as { tips: { statements: string } }).tips } });
    const c = judge(w.statements, w.foundId);
    expect(c.persons.get(x)?.admin).toBe(true);
  });

  it('G: a second confirmation of a later leave never widens what the first confirmed leave kept', () => {
    guarded('confirmsWiden', (v) => {
      const w = new World();
      const m = w.addPerson(owner(w), 'member') as string;
      const dm = firstDevice(w, m);
      w.leave(dm, true);
      const inv = raw(w, dm, w.devices.get(dm)!.admit, { kind: 'invite', invitation: 'back', person: m });
      const add = raw(w, dm, w.devices.get(dm)!.admit, { kind: 'add-device', device: { device: 'm2', invitation: 'back', invite: inv.id } });
      const later = leaveRaw(w, dm, add.id);
      raw(w, owner(w), ownerUnder(w), { kind: 'confirm-leave', target: dm, leave: later.id });
      expect(judgeUnder(w.statements, w.foundId, v).devices.has('m2')).toBe(false);
    });
  });

  it('H: an administrator\u2019s later cut never overrides the owner\u2019s cut', () => {
    guarded('s2OverridesS1', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const m = w.addPerson(owner(w), 'member') as string;
      const dm = firstDevice(w, m);
      const early = w.tips(dm);
      const tail = raw(w, dm, m, { kind: 'invite', invitation: 'tail', person: m });
      raw(w, owner(w), ownerUnder(w), { kind: 'remove-device', target: dm, tips: early });
      const later = raw(w, firstDevice(w, a), adminGrantOf(w, a), { kind: 'remove-device', target: dm, tips: w.tips(dm) });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.valid.has(tail.id)).toBe(false);
      // R6-2c-05: the administrator's cut takes no effect, so it is void, not valid.
      expect(c.void.has(later.id)).toBe(true);
    });
  });

  it('a cut a grant adopted still counts beside the owner\u2019s cut: it stands as the owner\u2019s (R6-2c-05)', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    const m = w.addPerson(owner(w), 'member') as string;
    const dm = firstDevice(w, m);
    const early = w.tips(dm);
    raw(w, dm, m, { kind: 'invite', invitation: 'tail', person: m });
    const cut = raw(w, firstDevice(w, a), adminGrantOf(w, a), { kind: 'remove-device', target: dm, tips: early });
    raw(w, owner(w), ownerUnder(w), { kind: 'remove-device', target: dm, tips: w.tips(dm) });
    raw(w, owner(w), ownerUnder(w), { kind: 'grant-admin', person: m, devices: {}, adopts: [cut.id] });
    expect(judge(w.statements, w.foundId).valid.has(cut.id)).toBe(true);
  });

  it('an administrator\u2019s confirmation of an owner device\u2019s or a protected device\u2019s leave takes no effect', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    const b = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    w.grantAdmin(b);
    const d2 = w.addDevice(w.owner) as string;
    const db = firstDevice(w, b);
    w.leave(d2, false);
    w.leave(db, false);
    const lo = w.statements.filter((s) => s.signer === d2 && s.body.kind === 'leave').at(-1)!;
    const lb = w.statements.filter((s) => s.signer === db && s.body.kind === 'leave').at(-1)!;
    const co = raw(w, firstDevice(w, a), adminGrantOf(w, a), { kind: 'confirm-leave', target: d2, leave: lo.id });
    const cb = raw(w, firstDevice(w, a), adminGrantOf(w, a), { kind: 'confirm-leave', target: db, leave: lb.id });
    const c = judge(w.statements, w.foundId);
    expect(c.valid.has(co.id) || c.valid.has(cb.id)).toBe(false);
  });

  it('an invitation answered by add-device or by add-owner-device is spent once from one chain', () => {
    guarded('spendTwice', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      const dp = firstDevice(w, p);
      const iv = raw(w, dp, w.devices.get(dp)!.admit, { kind: 'invite', invitation: 'dev-once', person: p });
      raw(w, dp, w.devices.get(dp)!.admit, { kind: 'add-device', device: { device: 'n1', invitation: 'dev-once', invite: iv.id } });
      raw(w, dp, w.devices.get(dp)!.admit, { kind: 'add-device', device: { device: 'n2', invitation: 'dev-once', invite: iv.id } });
      const io = raw(w, owner(w), ownerUnder(w), { kind: 'invite', invitation: 'own-once', person: w.owner });
      raw(w, owner(w), ownerUnder(w), { kind: 'add-owner-device', device: { device: 'o1', invitation: 'own-once', invite: io.id } });
      raw(w, owner(w), ownerUnder(w), { kind: 'add-owner-device', device: { device: 'o2', invitation: 'own-once', invite: io.id } });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.has('n1') && c.devices.has('o1')).toBe(true);
      expect(c.devices.has('n2') || c.devices.has('o2')).toBe(false);
    });
  });

  it('a member\u2019s person invitation admits no one and is set aside: no grant permits it (R6-2b-07)', () => {
    const w = new World();
    const m = w.addPerson(owner(w), 'member') as string;
    const dm = firstDevice(w, m);
    const inv = raw(w, dm, w.devices.get(dm)!.admit, { kind: 'invite', invitation: 'by-member', role: 'member' });
    const c = judge(w.statements, w.foundId);
    expect(c.valid.has(inv.id)).toBe(false);
    expect(c.setAside.has(inv.id)).toBe(true);
  });

  it('a statement of another group is a stray (R6-2b-07)', () => {
    const w = new World();
    w.statements.push({ id: 'other-group', group: 'another', signer: owner(w), prev: null, under: null, body: { kind: 'invite', invitation: 'o', role: 'member' } });
    expect(judge(w.statements, w.foundId).malformed.has('other-group')).toBe(true);
  });
});

describe('R6-1-04 and B-4: concurrency', () => {
  it('a removal concurrent with a leave: the person is removed, the device is no longer active, what both kept stays valid', () => {
    const w = new World();
    const p = w.addPerson(owner(w), 'member') as string;
    const dp = firstDevice(w, p);
    const kept = raw(w, dp, p, { kind: 'invite', invitation: 'kept', person: p });
    const tips = w.tips(dp);
    raw(w, dp, null, { kind: 'leave', tips });
    w.statements.push({ id: 'rm-concurrent', group: w.group, signer: owner(w), prev: w.devices.get(owner(w))!.last, under: ownerUnder(w), body: { kind: 'remove-person', person: p, tips: { [dp]: tips } } });
    const c = judge(w.statements, w.foundId);
    expect(c.persons.get(p)?.removed).toBe(true);
    expect(c.devices.get(dp)?.state).not.toBe('active');
    expect(c.valid.has(kept.id)).toBe(true);
  });

  it('two administrators in the same round: both acts stand, and two role changes of one person leave the role unsettled with both heads', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    const b = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    w.grantAdmin(b);
    const z = w.addPerson(owner(w), 'member') as string;
    const y = w.addPerson(owner(w), 'member') as string;
    const head = w.persons.get(z)!.heads[0]!;
    const x = w.addPerson(firstDevice(w, a), 'member') as string;
    const rmY = raw(w, firstDevice(w, b), adminGrantOf(w, b), { kind: 'remove-person', person: y, tips: { [firstDevice(w, y)]: w.tips(firstDevice(w, y)) } });
    const toReader = raw(w, firstDevice(w, a), adminGrantOf(w, a), { kind: 'set-role', person: z, role: 'reader', replaces: [head], tips: {} });
    const toMember = raw(w, firstDevice(w, b), adminGrantOf(w, b), { kind: 'set-role', person: z, role: 'member', replaces: [head], tips: {} });
    const c = judge(w.statements, w.foundId);
    expect(c.persons.has(x)).toBe(true);
    expect(c.valid.has(rmY.id) && c.persons.get(y)?.removed).toBe(true);
    expect(c.persons.get(z)?.role).toBe('unsettled');
    expect([...c.persons.get(z)!.roleHeads].sort()).toEqual([toReader.id, toMember.id].sort());
  });

  it('concurrent promotions by two owner devices, each new administrator removing the other in the same round: both stay, both cuts void', () => {
    guarded('unprotected', (v) => {
      const w = new World();
      const d1 = owner(w);
      const d2 = w.addDevice(w.owner) as string;
      const p = w.addPerson(d1, 'member') as string;
      const q = w.addPerson(d1, 'member') as string;
      const dp = firstDevice(w, p);
      const dq = firstDevice(w, q);
      const gp = raw(w, d1, w.devices.get(d1)!.admit, { kind: 'grant-admin', person: p, devices: { [dp]: w.devices.get(dp)!.last }, adopts: [] });
      const gq = raw(w, d2, w.devices.get(d2)!.admit, { kind: 'grant-admin', person: q, devices: { [dq]: w.devices.get(dq)!.last }, adopts: [] });
      const pq = raw(w, dp, gp.id, { kind: 'remove-person', person: q, tips: { [dq]: w.tips(dq) } });
      const qp = raw(w, dq, gq.id, { kind: 'remove-person', person: p, tips: { [dp]: w.tips(dp) } });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.persons.get(p)?.admin && c.persons.get(q)?.admin).toBe(true);
      expect(c.persons.get(p)?.removed || c.persons.get(q)?.removed).toBe(false);
      expect(c.void.has(pq.id) && c.void.has(qp.id)).toBe(true);
    });
  });
});

describe('R5-4b-01 and the strata', () => {
  it('two owner devices that remove each other remove no one: only the recovery key cuts an owner device', () => {
    guarded('peersCut', (v) => {
      const w = new World();
      const d1 = owner(w);
      const d2 = w.addDevice(w.owner) as string;
      raw(w, d1, w.devices.get(d1)!.admit, { kind: 'remove-device', target: d2, tips: w.tips(d2) });
      raw(w, d2, w.devices.get(d2)!.admit, { kind: 'remove-device', target: d1, tips: w.tips(d1) });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.get(d1)?.state).toBe('active');
      expect(c.devices.get(d2)?.state).toBe('active');
    });
  });

  it('an administrator cannot remove the owner, nor an owner device', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    raw(w, firstDevice(w, a), adminGrantOf(w, a), { kind: 'remove-person', person: w.owner, tips: {} });
    raw(w, firstDevice(w, a), adminGrantOf(w, a), { kind: 'remove-device', target: owner(w), tips: {} });
    const c = judge(w.statements, w.foundId);
    expect(c.persons.get(w.owner)?.removed).toBe(false);
    expect(c.devices.get(owner(w))?.state).toBe('active');
  });

  it('the loop of R5-4b-01: an administrator’s grant-admin is void, so the person it names stays unprotected', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    const c2 = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    w.grantAdmin(c2);
    const b = w.addPerson(owner(w), 'member') as string;
    const db = firstDevice(w, b);
    const fake = raw(w, firstDevice(w, a), adminGrantOf(w, a), { kind: 'grant-admin', person: b, devices: { [db]: null }, adopts: [] });
    const rm = raw(w, firstDevice(w, c2), adminGrantOf(w, c2), { kind: 'remove-person', person: b, tips: { [db]: w.tips(db) } });
    const c = judge(w.statements, w.foundId);
    expect(c.setAside.has(fake.id) || c.void.has(fake.id)).toBe(true);
    expect(c.persons.get(b)?.protected).toBe(false);
    expect(c.persons.get(b)?.admin).toBe(false);
    expect(c.valid.has(rm.id) && c.persons.get(b)?.removed).toBe(true);
  });

  it('an administrator the owner removed: what their device signs afterwards is set aside', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    const da = firstDevice(w, a);
    w.removePerson(owner(w), a);
    const inv = raw(w, da, adminGrantOf(w, a), { kind: 'invite', invitation: 'after', role: 'member' });
    const add = raw(w, da, adminGrantOf(w, a), { kind: 'add-person', role: 'member', invitation: 'after', device: { device: 'late', invitation: 'after', invite: inv.id } });
    const c = judge(w.statements, w.foundId);
    expect(c.devices.has('late')).toBe(false);
    expect(c.setAside.has(inv.id) && c.setAside.has(add.id)).toBe(true);
  });

  it('an administrator’s accept never overrides the owner’s cut; the owner’s does', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    const m = w.addPerson(owner(w), 'member') as string;
    const dm = firstDevice(w, m);
    const early = w.tips(dm);
    const tail = raw(w, dm, m, { kind: 'invite', invitation: 'tail', person: m });
    raw(w, owner(w), ownerUnder(w), { kind: 'remove-device', target: dm, tips: early });
    raw(w, firstDevice(w, a), adminGrantOf(w, a), { kind: 'accept', ids: [tail.id] });
    expect(judge(w.statements, w.foundId).valid.has(tail.id)).toBe(false);
    raw(w, owner(w), ownerUnder(w), { kind: 'accept', ids: [tail.id] });
    expect(judge(w.statements, w.foundId).valid.has(tail.id)).toBe(true);
  });
});

describe('R6-1-05 and R5-4b-03: administration is never a writing grant', () => {
  it('a reader promoted to administrator writes nothing under the administration grant', () => {
    guarded('adminWrites', (v) => {
      const w = new World();
      const r = w.addPerson(owner(w), 'reader') as string;
      w.grantAdmin(r);
      const pack = rawPack(w, firstDevice(w, r), GROUP_SCOPE, adminGrantOf(w, r));
      expect(packValid(w, pack.id, v)).toBe(false);
    });
  });

  it('demote, write, promote, act, leave: one answer, the member’s packs valid, the revoked administrator’s later acts set aside', () => {
    const w = new World();
    const p = w.addPerson(owner(w), 'reader') as string;
    w.grantAdmin(p);
    w.revokeAdmin(p);
    w.setRole(owner(w), p, 'member');
    const pack = w.write(firstDevice(w, p), GROUP_SCOPE, 'r') as string;
    w.grantAdmin(p);
    const x = w.addPerson(firstDevice(w, p), 'member') as string;
    const grant = adminGrantOf(w, p);
    w.revokeAdmin(p);
    const late = raw(w, firstDevice(w, p), grant, { kind: 'invite', invitation: 'after-revoke', role: 'member' });
    w.leave(firstDevice(w, p));
    const c = judge(w.statements, w.foundId);
    expect(packValid(w, pack)).toBe(true);
    expect(c.persons.has(x)).toBe(true);
    expect(c.setAside.has(late.id)).toBe(true);
    expect(c.persons.get(p)?.admin).toBe(false);
    expect(c.persons.get(p)?.role).toBe('member');
  });
});

describe('R6-1-06: restricted projects', () => {
  it('an add and a removal of the same project member, concurrent: the add the removal did not know keeps them a member', () => {
    guarded('removalEndsAllAdds', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const p = w.addPerson(owner(w), 'member') as string;
      const project = w.restrict(owner(w)) as string;
      w.addMember(owner(w), project, p);
      const first = w.projects.get(project)!.adds.get(p)!.slice();
      raw(w, firstDevice(w, a), adminGrantOf(w, a), { kind: 'add-project-member', project, person: p });
      raw(w, owner(w), ownerUnder(w), { kind: 'remove-project-member', project, person: p, ends: first, tips: {} });
      expect(judgeUnder(w.statements, w.foundId, v).projects.get(project)?.has(p)).toBe(true);
    });
  });

  it('a member taken off a project keeps the packs before the removal; later ones are set aside', () => {
    guarded('packsIgnoreProjectTips', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      const project = w.restrict(owner(w)) as string;
      w.addMember(owner(w), project, p);
      const dp = firstDevice(w, p);
      const before = w.write(dp, project, 'x') as string;
      w.removeMember(owner(w), project, p);
      const after = rawPack(w, dp, project, p);
      const st = stateOf(w, v);
      expect(st.validPacks.has(before)).toBe(true);
      expect(st.validPacks.has(after.id)).toBe(false);
      expect(st.setAsidePacks.has(after.id)).toBe(true);
    });
  });

  it('removing someone from the group who is not a project member leaves the project’s epoch current', () => {
    guarded('exclusionsStallAllScopes', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      const project = w.restrict(owner(w)) as string;
      const e = w.epochs.get(project)!;
      const statements = [...w.statements];
      // Removed, with no one renewing any key afterwards.
      statements.push({ id: 'rm', group: w.group, signer: owner(w), prev: w.devices.get(owner(w))!.last, under: ownerUnder(w), body: { kind: 'remove-person', person: p, tips: { [firstDevice(w, p)]: w.tips(firstDevice(w, p)) } } });
      const c = judgeUnder(statements, w.foundId, v);
      expect(c.epochs.get(project)?.current).toEqual([e]);
      expect(c.epochs.get(GROUP_SCOPE)?.current).toEqual([]);
    });
  });

  it('scenario 7: a person taken off a project cannot write its current epoch', () => {
    guarded('holdersWithoutWriter', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      const m = w.addPerson(owner(w), 'member') as string;
      const project = w.restrict(owner(w)) as string;
      w.addMember(owner(w), project, p);
      w.addMember(owner(w), project, m);
      w.removeMember(owner(w), project, p);
      const current = w.epochs.get(project)!;
      const forged = raw(w, firstDevice(w, p), p, { kind: 'epoch', scope: project, follows: [current], recipients: [firstDevice(w, m)] });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.epochs.get(project)?.current).toEqual([current]);
      expect(c.epochs.get(project)?.qualifying).not.toContain(forged.id);
    });
  });

  it('a person taken off a project cannot disqualify its current epoch with a key grant: only holders’ grants count', () => {
    guarded('grantsFromAnyone', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      const project = w.restrict(owner(w)) as string;
      w.addMember(owner(w), project, p);
      w.removeMember(owner(w), project, p);
      const current = w.epochs.get(project)!;
      const k = raw(w, firstDevice(w, p), p, { kind: 'key-grant', scope: project, epochs: [current], device: 'outsider' });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.epochs.get(project)?.current).toEqual([current]);
      expect(c.valid.has(k.id)).toBe(false);
    });
  });

  it('scenario 8: no project takes the reserved scope id; a statement with that id is malformed and changes nothing', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    const da = firstDevice(w, a);
    const before = judge(w.statements, w.foundId);
    w.statements.push({ id: GROUP_SCOPE, group: w.group, signer: da, prev: w.devices.get(da)!.last, under: adminGrantOf(w, a), body: { kind: 'restrict-project' } });
    const c = judge(w.statements, w.foundId);
    expect(c.malformed.has(GROUP_SCOPE)).toBe(true);
    expect(c.projects.size).toBe(0);
    expect([...c.readers.get(GROUP_SCOPE)!].sort()).toEqual([...before.readers.get(GROUP_SCOPE)!].sort());
    expect(c.epochs.get(GROUP_SCOPE)?.current).toEqual(before.epochs.get(GROUP_SCOPE)?.current);
  });
});

describe('R6-1-07 and R6-2-08: epochs', () => {
  it('a revocation with early tips makes the people that administrator added unauthorized, and the epoch they hold stops qualifying', () => {
    guarded('epochsByRemovalOnly', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const da = firstDevice(w, a);
      const early = w.tips(da).statements!;
      const x = w.addPerson(da, 'member') as string;
      const e = w.epochs.get(GROUP_SCOPE)!;
      expect(w.devices.get(firstDevice(w, x))!.holds.has(keyOf(GROUP_SCOPE, e))).toBe(true);
      raw(w, owner(w), ownerUnder(w), { kind: 'revoke-admin', grants: [adminGrantOf(w, a)], tips: { [da]: early } });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.persons.has(x)).toBe(false);
      expect(c.epochs.get(GROUP_SCOPE)?.current).not.toContain(e);
    });
  });

  it('a reader approves their own further computer and records its key; the computer is a holder, and its leave disqualifies the epoch', () => {
    const w = new World();
    const r = w.addPerson(owner(w), 'reader') as string;
    const d2 = w.addDevice(r) as string;
    const e = w.epochs.get(GROUP_SCOPE)!;
    const grant = w.statements.filter((s) => s.body.kind === 'key-grant').at(-1)!;
    expect(grant.signer).toBe(firstDevice(w, r));
    const c = judge(w.statements, w.foundId);
    expect(c.valid.has(grant.id)).toBe(true);
    expect(c.epochs.get(GROUP_SCOPE)?.holders.get(e)?.has(d2)).toBe(true);
    expect(c.epochs.get(GROUP_SCOPE)?.current).toEqual([e]);
    w.leave(d2);
    expect(judge(w.statements, w.foundId).epochs.get(GROUP_SCOPE)?.qualifying).not.toContain(e);
  });

  it('a current epoch whose key was never delivered: a writer that holds no current key writes one that follows it (§5.2)', () => {
    const w = new World();
    const m = w.addPerson(owner(w), 'member') as string;
    const e0 = w.epochs.get(GROUP_SCOPE)!;
    const readers = [owner(w), firstDevice(w, m)];
    const silent = raw(w, firstDevice(w, m), m, { kind: 'epoch', scope: GROUP_SCOPE, follows: [e0], recipients: readers });
    expect(judge(w.statements, w.foundId).epochs.get(GROUP_SCOPE)?.current).toEqual([silent.id]);
    const renewed = raw(w, owner(w), ownerUnder(w), { kind: 'epoch', scope: GROUP_SCOPE, follows: [silent.id], recipients: readers });
    expect(judge(w.statements, w.foundId).epochs.get(GROUP_SCOPE)?.current).toEqual([renewed.id]);
  });

  it('a person demoted to reader no longer keeps the epoch they wrote current', () => {
    const w = new World();
    const m = w.addPerson(owner(w), 'member') as string;
    const e = raw(w, firstDevice(w, m), m, { kind: 'epoch', scope: GROUP_SCOPE, follows: [w.epochs.get(GROUP_SCOPE)!], recipients: [owner(w), firstDevice(w, m)] });
    expect(judge(w.statements, w.foundId).epochs.get(GROUP_SCOPE)?.current).toEqual([e.id]);
    raw(w, owner(w), ownerUnder(w), { kind: 'set-role', person: m, role: 'reader', replaces: [m], tips: {} });
    const c = judge(w.statements, w.foundId);
    expect(c.epochs.get(GROUP_SCOPE)?.valid).toContain(e.id);
    expect(c.epochs.get(GROUP_SCOPE)?.qualifying).not.toContain(e.id);
  });
});

describe('R6-3c-01: a copy whose signature fails keeps the real id', () => {
  it('an ill-shaped claim of a statement\u2019s id never displaces it, for any statement of a group', () => {
    guarded('copiesDisplace', (v) => {
      const w = new World();
      const m = w.addPerson(owner(w), 'member') as string;
      const r = w.addPerson(owner(w), 'member') as string;
      const gone = w.addPerson(owner(w), 'member') as string;
      w.setRole(owner(w), r, 'reader');
      w.removePerson(owner(w), gone);
      const project = w.restrict(owner(w)) as string;
      w.addMember(owner(w), project, m);
      const founder = owner(w);
      w.recover();
      const lastByCode = w.statements.filter((x) => x.signer === RECOVERY).at(-1)!.id;
      w.statements.push({ id: 'r-cut', group: w.group, signer: RECOVERY, prev: lastByCode, under: null, body: { kind: 'remove-owner-device', target: founder, tips: w.tips(founder) } });
      const classes = (c: ReturnType<typeof judgeUnder>) => JSON.stringify({
        valid: [...c.valid].sort(), void: [...c.void].sort(), setAside: [...c.setAside].sort(), unauthorized: [...c.unauthorized].sort(), malformed: [...c.malformed].sort(),
        devices: [...c.devices].map(([d, i]) => [d, i.state, i.personKey]).sort(), persons: [...c.persons].map(([id, p]) => [id, p.removed, p.role]).sort(), projects: [...c.projects].map(([s, ms]) => [s, [...ms].sort()]).sort(),
      });
      const before = classes(judgeUnder(w.statements, w.foundId, v));
      // The request reached the choice: each kind the review named is in the group.
      const kinds = new Set(w.statements.map((s) => s.body.kind));
      for (const k of ['found', 'remove-person', 'set-role', 'restrict-project', 'remove-owner-device'] as const) expect(kinds.has(k)).toBe(true);
      for (const s of w.statements) {
        const copy = { ...s, body: { kind: 'malformed' } };
        expect(classes(judgeUnder([...w.statements, copy], w.foundId, v)), s.body.kind).toBe(before);
        expect(classes(judgeUnder([copy, ...w.statements], w.foundId, v)), s.body.kind).toBe(before);
      }
    });
  });
});

describe('R6-1-08: the joiner’s anchor', () => {
  it('a counterfeit founding statement and marker in the folder: the invitation’s founding id decides', () => {
    guarded('anyFound', (v) => {
      const w = new World();
      const fake: Statement = { id: 's0-fake', group: w.group, signer: 'dx', prev: null, under: null, body: { kind: 'found', recovery: 'attacker', founder: { device: 'dx' } } };
      w.statements.push(fake);
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.found).toBe(w.foundId);
      expect(c.devices.has('dx')).toBe(false);
    });
  });

  it('the recovery key removes the founder device with empty tips: the founding statement stays valid, and so does recovery', () => {
    const w = new World();
    const founder = owner(w);
    const rec = w.recover();
    w.statements.push({ id: 'r-rm', group: w.group, signer: RECOVERY, prev: null, under: null, body: { kind: 'remove-owner-device', target: founder, tips: { statements: null } } });
    const c = judge(w.statements, w.foundId);
    expect(c.valid.has(w.foundId)).toBe(true);
    expect(c.devices.get(founder)?.state).toBe('removed');
    expect(c.devices.get(rec)?.owner).toBe(true);
    expect(c.devices.get(rec)?.state).toBe('active');
  });
});

describe('invitations, readers, pending, shapes', () => {
  it('an invitation is spent once from one device’s chain', () => {
    guarded('spendTwice', (v) => {
      const w = new World();
      const d = owner(w);
      const under = ownerUnder(w);
      const inv = raw(w, d, under, { kind: 'invite', invitation: 'once', role: 'member' });
      raw(w, d, under, { kind: 'add-person', role: 'member', invitation: 'once', device: { device: 'dx', invitation: 'once', invite: inv.id } });
      const second = raw(w, d, under, { kind: 'add-person', role: 'member', invitation: 'once', device: { device: 'dy', invitation: 'once', invite: inv.id } });
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.has('dx')).toBe(true);
      expect(c.devices.has('dy')).toBe(false);
      expect(c.persons.has(second.id)).toBe(false);
    });
  });

  it('an add-person whose role differs from its invitation’s admits no one', () => {
    const w = new World();
    const d = owner(w);
    const under = ownerUnder(w);
    const inv = raw(w, d, under, { kind: 'invite', invitation: 'as-reader', role: 'reader' });
    raw(w, d, under, { kind: 'add-person', role: 'member', invitation: 'as-reader', device: { device: 'dz', invitation: 'as-reader', invite: inv.id } });
    expect(judge(w.statements, w.foundId).devices.has('dz')).toBe(false);
  });

  it('a reader’s pack is refused, on every replica', () => {
    guarded('readersWrite', (v) => {
      const w = new World();
      const r = w.addPerson(owner(w), 'reader') as string;
      const pack = rawPack(w, firstDevice(w, r), GROUP_SCOPE, r);
      expect(packValid(w, pack.id, v)).toBe(false);
    });
  });

  it('a statement naming a grant that has not arrived is pending, not valid', () => {
    const w = new World();
    const p = w.addPerson(owner(w), 'member') as string;
    const s = raw(w, firstDevice(w, p), 'not-here-yet', { kind: 'invite', invitation: 'later', person: p });
    const c = judge(w.statements, w.foundId);
    expect(c.valid.has(s.id)).toBe(false);
    expect(c.pending.get(s.id)).toEqual(['not-here-yet']);
  });

  it('an add-person whose invite has not arrived is pending on it (R6-2-07)', () => {
    const w = new World();
    const add = raw(w, owner(w), ownerUnder(w), { kind: 'add-person', role: 'member', invitation: 'iv', device: { device: 'dn', invitation: 'iv', invite: 'invite-not-here' } });
    expect(judge(w.statements, w.foundId).pending.get(add.id)).toEqual(['invite-not-here']);
  });

  it('a withholder: everything that rests on two withheld statements is pending on them, and valid once they arrive (R6-2-09)', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    const x = w.addPerson(firstDevice(w, a), 'member') as string;
    const y = w.addDevice(x) as string;
    const z = w.addDevice(x) as string;
    const xAdd = w.stmt(x) as Statement & { body: { device: { invite: string } } };
    const withheld = [xAdd.body.device.invite, w.statements.find((s) => s.body.kind === 'invite' && s.signer === firstDevice(w, x))!.id];
    const held = w.statements.filter((s) => !withheld.includes(s.id));
    const c = judge(held, w.foundId);
    expect(c.devices.has(firstDevice(w, x)) || c.devices.has(y) || c.devices.has(z)).toBe(false);
    const rest = held.filter((s) => s.id === x || [firstDevice(w, x), y, z].includes(s.signer));
    expect(rest.length).toBeGreaterThan(3);
    for (const s of rest) expect(c.pending.get(s.id), `${s.id} ${s.body.kind}`).toContain(withheld[0]);
    const all = judge(w.statements, w.foundId);
    for (const s of rest) expect(all.valid.has(s.id), s.id).toBe(true);
  });

  it('a cut naming a tip that never arrived: the target’s statements are set aside and pending on that tip until it comes (R6-1-10)', () => {
    const w = new World();
    const p = w.addPerson(owner(w), 'member') as string;
    const dp = firstDevice(w, p);
    const kept = raw(w, dp, p, { kind: 'invite', invitation: 'kept', person: p });
    raw(w, owner(w), ownerUnder(w), { kind: 'remove-device', target: dp, tips: { statements: 'not-yet' } });
    const c = judge(w.statements, w.foundId);
    expect(c.setAside.has(kept.id)).toBe(true);
    expect(c.pending.get(kept.id)).toContain('not-yet');
    w.statements.push({ id: 'not-yet', group: w.group, signer: dp, prev: kept.id, under: p, body: { kind: 'invite', invitation: 'late', person: p } });
    const after = judge(w.statements, w.foundId);
    expect(after.valid.has(kept.id) && after.valid.has('not-yet')).toBe(true);
    expect(after.pending.size).toBe(0);
  });

  it('a cut with early tips sets aside the people its target admitted; an accept from above restores them', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    const da = firstDevice(w, a);
    const early = w.tips(da);
    const x = w.addPerson(da, 'member') as string;
    const pack = w.write(firstDevice(w, x), GROUP_SCOPE, 'r') as string;
    raw(w, owner(w), ownerUnder(w), { kind: 'remove-person', person: a, tips: { [da]: early } });
    expect(judge(w.statements, w.foundId).persons.has(x)).toBe(false);
    expect(packValid(w, pack)).toBe(false);
    const setAside = [...judge(w.statements, w.foundId).setAside].filter((id) => w.statements.find((s) => s.id === id)?.signer === da);
    raw(w, owner(w), ownerUnder(w), { kind: 'accept', ids: setAside });
    expect(judge(w.statements, w.foundId).persons.has(x)).toBe(true);
    expect(packValid(w, pack)).toBe(true);
  });

  it('a statement of no kind’s shape is malformed and judged no further (R6-2-11)', () => {
    const w = new World();
    const bad = [
      { id: 'b1', group: w.group, signer: owner(w), prev: null, under: ownerUnder(w), body: { kind: 'epoch', scope: GROUP_SCOPE, follows: [] } },
      { id: 'b2', group: w.group, signer: owner(w), prev: null, under: ownerUnder(w), body: { kind: 'revoke-admin', grants: [] } },
      { id: 'b3', group: w.group, signer: owner(w), prev: null, under: ownerUnder(w), body: { kind: 'no-such-kind' } },
      { id: 'b4', group: w.group, signer: owner(w), prev: null, under: ownerUnder(w), body: { kind: 'add-device' } },
      { id: 'b5', group: w.group, signer: owner(w), prev: null, under: ownerUnder(w), body: { kind: 'set-role', person: 'x', role: 'member', replaces: [], tips: { d: 'not-a-record' } } },
      { id: 'b6', group: w.group, signer: owner(w), prev: null, under: ownerUnder(w), body: { kind: 'remove-device', target: 'constructor', tips: { statements: null, packs: { toString: 'x' } } } },
    ];
    const c = judge([...w.statements, ...bad], w.foundId);
    for (const b of bad.slice(0, 5)) expect(c.malformed.has(b.id), b.id).toBe(true);
    // Keys an author chose never reach the prototype: a cut naming `constructor` and a scope `toString` is judged as any other.
    expect(c.malformed.has('b6')).toBe(false);
    expect(c.void.has('b6')).toBe(true);
  });
});

describe('R6-2-04: the pack rules', () => {
  it('a pack after the tips of a removal of its person, or of its device, is set aside', () => {
    guarded('packsIgnoreCuts', (v) => {
      for (const how of ['person', 'device'] as const) {
        const w = new World();
        const p = w.addPerson(owner(w), 'member') as string;
        const dp = firstDevice(w, p);
        const kept = w.write(dp, GROUP_SCOPE, 'k') as string;
        if (how === 'person') w.removePerson(owner(w), p);
        else w.removeDevice(owner(w), dp);
        const late = rawPack(w, dp, GROUP_SCOPE, p);
        expect(packValid(w, kept, v), how).toBe(true);
        expect(packValid(w, late.id, v), how).toBe(false);
      }
    });
  });

  it('a pack forked below a leave’s tip is set aside (R5-4b-02)', () => {
    guarded('packsIgnoreCuts', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      const dp = firstDevice(w, p);
      const kept = w.write(dp, GROUP_SCOPE, 'k') as string;
      w.leave(dp, false);
      const forked = rawPack(w, dp, GROUP_SCOPE, p, w.epochs.get(GROUP_SCOPE)!, null);
      expect(packValid(w, kept, v)).toBe(true);
      expect(packValid(w, forked.id, v)).toBe(false);
    });
  });

  it('a pack under a role grant a set-role replaced, after the set-role’s tips, is set aside', () => {
    guarded('packsIgnoreGrantTips', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      const dp = firstDevice(w, p);
      const kept = w.write(dp, GROUP_SCOPE, 'k') as string;
      w.setRole(owner(w), p, 'reader');
      const late = rawPack(w, dp, GROUP_SCOPE, p);
      expect(packValid(w, kept, v)).toBe(true);
      expect(packValid(w, late.id, v)).toBe(false);
    });
  });

  it('a pack naming another person’s writing grant is refused', () => {
    guarded('packsAnyGrant', (v) => {
      const w = new World();
      const r = w.addPerson(owner(w), 'reader') as string;
      const m = w.addPerson(owner(w), 'member') as string;
      const pack = rawPack(w, firstDevice(w, r), GROUP_SCOPE, m);
      expect(packValid(w, pack.id, v)).toBe(false);
    });
  });

  it('a pack naming an epoch of another scope is refused', () => {
    guarded('packsAnyEpoch', (v) => {
      const w = new World();
      const p = w.addPerson(owner(w), 'member') as string;
      const project = w.restrict(owner(w)) as string;
      w.addMember(owner(w), project, p);
      const pack = rawPack(w, firstDevice(w, p), GROUP_SCOPE, p, w.epochs.get(project)!);
      expect(packValid(w, pack.id, v)).toBe(false);
    });
  });

  it('a pack under an epoch whose statement is set aside is set aside with it, and returns when the statement is accepted (B-5, R5-4b-04)', () => {
    const w = new World();
    const m = w.addPerson(owner(w), 'member') as string;
    const dm = firstDevice(w, m);
    const early = w.tips(dm);
    const e = raw(w, dm, m, { kind: 'epoch', scope: GROUP_SCOPE, follows: [w.epochs.get(GROUP_SCOPE)!], recipients: [owner(w), dm] });
    const pack = rawPack(w, owner(w), GROUP_SCOPE, ownerUnder(w), e.id);
    raw(w, owner(w), ownerUnder(w), { kind: 'remove-device', target: dm, tips: early });
    expect(packValid(w, pack.id)).toBe(false);
    raw(w, owner(w), ownerUnder(w), { kind: 'accept', ids: [e.id] });
    expect(packValid(w, pack.id)).toBe(true);
  });

  it('a pack id an accept lists is restored; an accept from someone who does not read the scope restores nothing', () => {
    guarded('noPackAccept', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const da = firstDevice(w, a);
      const p = w.addPerson(owner(w), 'member') as string;
      const dp = firstDevice(w, p);
      const project = w.restrict(da) as string;
      w.addMember(da, project, p);
      const early = w.tips(dp);
      const late = w.write(dp, project, 'x') as string;
      raw(w, da, adminGrantOf(w, a), { kind: 'remove-device', target: dp, tips: early });
      expect(packValid(w, late, v)).toBe(false);
      // The owner may cut that device but does not read the project.
      raw(w, owner(w), ownerUnder(w), { kind: 'accept', ids: [late] });
      expect(packValid(w, late, v)).toBe(false);
      raw(w, da, adminGrantOf(w, a), { kind: 'accept', ids: [late] });
      expect(packValid(w, late, v)).toBe(true);
    });
  });

  it('an accept never makes a pack valid in a restricted project its person was taken off', () => {
    const w = new World();
    const p = w.addPerson(owner(w), 'member') as string;
    const project = w.restrict(owner(w)) as string;
    w.addMember(owner(w), project, p);
    w.removeMember(owner(w), project, p);
    const after = rawPack(w, firstDevice(w, p), project, p);
    raw(w, owner(w), ownerUnder(w), { kind: 'accept', ids: [after.id] });
    expect(packValid(w, after.id)).toBe(false);
  });
});

describe('R6-2d: the residual of a key that asks twice, stated exactly, and its corrections', () => {
  /** An add-device signed by `signer` for `person`, with the id given, for `key`, answering its own device invitation. */
  const addBy = (w: World, signer: string, person: string, key: string, id: string): Statement => {
    const inv = raw(w, signer, w.devices.get(signer)!.admit, { kind: 'invite', invitation: `by-${id}`, person });
    const s: Statement = { id, group: w.group, signer, prev: inv.id, under: w.devices.get(signer)!.admit, body: { kind: 'add-device', device: { device: key, invitation: `by-${id}`, invite: inv.id } } };
    w.statements.push(s);
    w.devices.get(signer)!.last = s.id;
    return s;
  };
  const settle = (w: World, device: string, person: string, id: string, replaces: string[] = []): Statement => {
    const s: Statement = { id, group: w.group, signer: owner(w), prev: null, under: ownerUnder(w), body: { kind: 'settle-key', device, person, replaces } };
    w.statements.push(s);
    return s;
  };

  it('J3 (R6-2d-03): a device that signed a statement a grant adopts is reserved for its person, though no grant lists it', () => {
    guarded('reserveListedOnly', (v) => {
      const w = new World();
      const p1 = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(p1);
      const k2 = w.addDevice(p1) as string;
      const x = w.addPerson(k2, 'member') as string;
      w.grantAdmin(x);
      const p2 = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(p2);
      const s = addBy(w, firstDevice(w, p2), p2, k2, '0-take');
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.get(k2)?.person).toBe(p1);
      expect(c.persons.get(x)?.admin).toBe(true);
      expect(c.void.has(s.id)).toBe(true);
    });
  });

  it('L2, stated (§10): an administrator\u2019s person\u2019s only computer is taken by a protected person whatever the id; its own packs fall; settle-key gives all back', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    const m = w.addPerson(firstDevice(w, a), 'member') as string;
    const dm = firstDevice(w, m);
    const pack = rawPack(w, dm, GROUP_SCOPE, m);
    expect(packValid(w, pack.id)).toBe(true);
    const p2 = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(p2);
    addBy(w, firstDevice(w, p2), p2, dm, 'zz-take');
    const c = judge(w.statements, w.foundId);
    expect(c.devices.get(dm)?.person).toBe(p2);
    expect(c.persons.has(m)).toBe(false);
    expect(packValid(w, pack.id)).toBe(false);
    guarded('noReservations', (v) => {
      const st = [...w.statements, { id: 'zz-settle', group: w.group, signer: owner(w), prev: null, under: ownerUnder(w), body: { kind: 'settle-key', device: dm, person: m, replaces: [] } } as Statement];
      const after = judgeUnder(st, w.foundId, v);
      expect(after.devices.get(dm)?.person).toBe(m);
      expect(after.persons.has(m)).toBe(true);
      expect(stateUnder({ statements: st, packs: w.packs }, allKeys(w), w.foundId, v).validPacks.has(pack.id)).toBe(true);
    });
  });

  it('I-packs, stated (§10): the packs a taken device wrote itself fall, an accept does not bring them back, settle-key does', () => {
    const w = new World();
    const x = w.addPerson(owner(w), 'member') as string;
    const y = w.addPerson(owner(w), 'reader') as string;
    const x2 = w.addDevice(x) as string;
    const pack = rawPack(w, x2, GROUP_SCOPE, x);
    expect(packValid(w, pack.id)).toBe(true);
    addBy(w, firstDevice(w, y), y, x2, '0-take');
    expect(packValid(w, pack.id)).toBe(false);
    raw(w, owner(w), ownerUnder(w), { kind: 'accept', ids: [pack.id] });
    expect(packValid(w, pack.id)).toBe(false);
    settle(w, x2, x, 'zz-settle');
    expect(packValid(w, pack.id)).toBe(true);
  });

  it('K-cuts, stated (§10): what a taken device signed as an administrator stops counting: the person it removed is a member again', () => {
    const w = new World();
    const r = w.addPerson(owner(w), 'member') as string;
    const p1 = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(p1);
    const k = w.addDevice(p1) as string;
    w.removePerson(k, r);
    expect(judge(w.statements, w.foundId).persons.get(r)?.removed).toBe(true);
    const p2 = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(p2);
    addBy(w, firstDevice(w, p2), p2, k, '0-take');
    const c = judge(w.statements, w.foundId);
    expect(c.devices.get(k)?.person).toBe(p2);
    expect(c.persons.get(r)?.removed).toBe(false);
    settle(w, k, p1, 'zz-settle');
    expect(judge(w.statements, w.foundId).persons.get(r)?.removed).toBe(true);
  });

  it('Q, stated (§10, R6-2d-04): a removed protected person\u2019s computer added after the grant is taken by an administrator and is active again', () => {
    const w = new World();
    const p1 = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(p1);
    const k = w.addDevice(p1) as string;
    w.removePerson(owner(w), p1);
    expect(judge(w.statements, w.foundId).devices.get(k)?.state).toBe('removed');
    const p2 = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(p2);
    addBy(w, firstDevice(w, p2), p2, k, 'b-take');
    const c = judge(w.statements, w.foundId);
    expect(c.devices.get(k)?.person).toBe(p2);
    expect(c.devices.get(k)?.state).toBe('active');
  });

  /** b2's own add-device of `key`, with an id just after b2's admission (ids compare as strings). */
  const takeAfterAdmission = (w: World, b2: string, person: string, key: string): Statement => {
    const adm = w.devices.get(b2)!.admit;
    const inv = raw(w, b2, adm, { kind: 'invite', invitation: 'tk', person });
    const s: Statement = { id: `${adm}x`, group: w.group, signer: b2, prev: inv.id, under: adm, body: { kind: 'add-device', device: { device: key, invitation: 'tk', invite: inv.id } } };
    w.statements.push(s);
    w.devices.get(b2)!.last = s.id;
    return s;
  };
  /** The owner's grant to `person` that lists and adopts only its first device. */
  const grantFirstOnly = (w: World, person: string) => {
    const d1 = firstDevice(w, person);
    raw(w, owner(w), ownerUnder(w), { kind: 'grant-admin', person, devices: { [d1]: w.devices.get(d1)!.last }, adopts: [...w.persons.get(person)!.admission, ...w.admissionOf(d1)] });
  };

  it('S-A (R6-2d-02): another protected person\u2019s unprotected device takes a protected computer and is then cut: the computer stays protected', () => {
    guarded('stepSixTakesAny', (v) => {
      const w = new World();
      const a3 = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a3);
      const p2 = w.addPerson(owner(w), 'member') as string;
      const b2 = w.addDevice(p2) as string;
      const p1 = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(p1);
      const k = w.addDevice(p1) as string;
      const before = w.tips(b2);
      const take = takeAfterAdmission(w, b2, p2, k);
      expect(w.devices.get(b2)!.admit < take.id && take.id < w.devices.get(k)!.admit).toBe(true);
      raw(w, firstDevice(w, a3), adminGrantOf(w, a3), { kind: 'remove-device', target: b2, tips: before });
      grantFirstOnly(w, p2);
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.get(k)?.person).toBe(p1);
      expect(c.devices.get(k)?.protected).toBe(true);
      expect(c.valid.has(take.id)).toBe(false);
    });
  });

  it('S-B (R6-2d-02): the same take reached before a late-admitted protected person\u2019s own add: void, and the computer stays protected', () => {
    guarded('stepSixTakesAny', (v) => {
      const w = new World();
      const a = w.addPerson(owner(w), 'member') as string;
      w.grantAdmin(a);
      const da = firstDevice(w, a);
      // p1 is admitted by an administrator with an id below the owner's add-person of that administrator, so step 6
      // reaches p1 and p1's add of k only in its second round (as J2).
      const inv = raw(w, da, adminGrantOf(w, a), { kind: 'invite', invitation: 'late', role: 'member' });
      const add: Statement = { id: '00-p1', group: w.group, signer: da, prev: inv.id, under: adminGrantOf(w, a), body: { kind: 'add-person', role: 'member', invitation: 'late', device: { device: 'p1-dev', invitation: 'late', invite: inv.id } } };
      w.statements.push(add);
      w.devices.get(da)!.last = add.id;
      raw(w, owner(w), ownerUnder(w), { kind: 'grant-admin', person: add.id, devices: { 'p1-dev': null }, adopts: [add.id, inv.id] });
      w.statements.push(
        { id: 'inv-k', group: w.group, signer: 'p1-dev', prev: null, under: add.id, body: { kind: 'invite', invitation: 'kk', person: add.id } },
        { id: '0k-add', group: w.group, signer: 'p1-dev', prev: 'inv-k', under: add.id, body: { kind: 'add-device', device: { device: 'k-dev', invitation: 'kk', invite: 'inv-k' } } },
      );
      const p2 = w.addPerson(owner(w), 'member') as string;
      const b2 = w.addDevice(p2) as string;
      const take = takeAfterAdmission(w, b2, p2, 'k-dev');
      expect('0k-add' < w.devices.get(b2)!.admit).toBe(true);
      grantFirstOnly(w, p2);
      const c = judgeUnder(w.statements, w.foundId, v);
      expect(c.devices.get('k-dev')?.person).toBe(add.id);
      expect(c.devices.get('k-dev')?.protected).toBe(true);
      expect(c.void.has(take.id)).toBe(true);
    });
  });

  it('two settlements of one key (R6-2d-05): the one that replaces the other decides, whichever id is lower', () => {
    guarded('settleLowestId', (v) => {
      for (const fixId of ['a-fix', 'zzz-fix']) {
        const w = new World();
        const x = w.addPerson(owner(w), 'member') as string;
        const y = w.addPerson(owner(w), 'reader') as string;
        const x2 = w.addDevice(x) as string;
        addBy(w, firstDevice(w, y), y, x2, '0-take');
        const wrong = settle(w, x2, y, 'zz-wrong');
        settle(w, x2, x, fixId, [wrong.id]);
        expect(judgeUnder(w.statements, w.foundId, v).devices.get(x2)?.person, fixId).toBe(x);
      }
    });
  });

  it('a settlement that names each device\u2019s own person changes nothing (R6-2d-06)', () => {
    const w = new World();
    const a = w.addPerson(owner(w), 'member') as string;
    w.grantAdmin(a);
    const m = w.addPerson(firstDevice(w, a), 'member') as string;
    w.addDevice(m);
    const before = judge(w.statements, w.foundId);
    for (const [i, d] of [...before.devices.values()].entries()) settle(w, d.id, d.personKey, `zz-own-${i}`);
    const after = judge(w.statements, w.foundId);
    const view = (c: typeof before) => [...c.devices.values()].map((d) => [d.id, d.person, d.state, d.owner, d.protected]);
    expect(view(after)).toEqual(view(before));
    expect([...after.valid].filter((id) => !id.startsWith('zz-own-')).sort()).toEqual([...before.valid].sort());
  });
});
