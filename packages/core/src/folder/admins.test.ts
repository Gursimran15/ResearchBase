import { afterEach, describe, expect, it } from 'vitest';
import { GROUP_SCOPE } from '@researchbase/domain/folder/types';
import { addProjectMember, adminGrantOf, approve, completeJoin, grantAdmin, heldKeys, invite, inviteDevice, keep, pendingRequests, removePerson, removeProjectMember, requestToJoin, restrictProject, revokeAdmin, setRole, view, writePack, type Ports } from './group';
import { memoryKeys } from './testing/memoryKeys';
import { FAST, joinedGroup, syncOnce, tempDirs, type Computer } from './testing/groupKit';

// Administrators of a folder group (ADR 0062 §3.2, §3.6, §8.12, K-110): the owner's computer grants and ends
// administration; an administrator's computer invites, approves, removes, changes roles and manages restricted projects
// under the grant, never over a protected person; after a revocation what it signed before stands and it signs nothing.

const t = tempDirs();
afterEach(() => t.cleanup());

const charterOf = async (c: Computer) => (await view(c.p, c.r)).state!.charter;
const personOf = async (a: Computer, x: Computer) => (await charterOf(a)).devices.get(x.r.device)!.personKey;
const personAt = async (a: Computer, key: string) => [...(await charterOf(a)).persons.values()].find((p) => p.key === key)!;
const look = async (x: Computer) => { await syncOnce(x); x.r = await keep(x.p, x.r); };
/**
 * Nothing the administrator's computer signed while serving is set aside, void or unauthorized on these computers
 * (R6-4-06): an honest administrator leaves an honest history. Its kinds are returned, to show the check found some.
 */
async function honest(admin: Computer, ...on: Computer[]): Promise<string[]> {
  const kinds = new Set<string>();
  for (const c of on) {
    const v = await view(c.p, c.r);
    const ch = v.state!.charter;
    const signed = v.statements.filter((s) => s.signer === admin.r.device);
    for (const s of signed) kinds.add(s.body.kind);
    const bad = signed.filter((s) => ch.setAside.has(s.id) || ch.void.has(s.id) || ch.unauthorized.has(s.id)).map((s) => s.body.kind);
    expect(bad).toEqual([]);
  }
  return [...kinds].sort();
}
const note = (title: string) => [{ record: `page-${title}`, body: { kind: 'page', project: null, body: { title, text: '', workId: null, handout: false }, at: new Date().toISOString() } }];

/** A new person invited and approved by `by`, joined and reading. */
async function joinedBy(by: Computer, tag: string, role: 'member' | 'reader' = 'member'): Promise<Computer> {
  const inv = await invite(by.p, by.r, role);
  by.r = inv.record;
  const p: Ports = { keys: memoryKeys(), folder: by.p.folder, cache: t.dir(`cache-${tag}`) };
  const joined = await requestToJoin(p, inv.code, `Person ${tag}`, FAST);
  const x: Computer = { p, r: joined.record };
  await syncOnce(x);
  await syncOnce(by);
  const pending = (await pendingRequests(by.p, by.r)).find((q) => q.device === x.r.device)!;
  by.r = await approve(by.p, by.r, pending, await joined.checkCode, FAST);
  await syncOnce(x);
  x.r = (await completeJoin(p, x.r)).record;
  await syncOnce(x);
  return x;
}

/** A owner; B made an administrator, who has looked; C and D members. */
async function withAdmin() {
  const { owner: a, others: [b, c, d] } = await joinedGroup(t, ['member', 'member', 'member']);
  const bKey = await personOf(a, b!);
  a.r = await grantAdmin(a.p, a.r, bKey);
  await syncOnce(a);
  await look(b!);
  return { a, b: b!, c: c!, d: d!, bKey };
}

describe('administrators of a folder group (K-110)', () => {
  it('the owner makes B an administrator: B is protected and signs under the grant from B\u2019s next look', async () => {
    const { owner: a, others: [b] } = await joinedGroup(t, ['member']);
    expect(b!.r.authority).toBeNull();
    const bKey = await personOf(a, b!);
    a.r = await grantAdmin(a.p, a.r, bKey);
    await syncOnce(a);
    const onA = await personAt(a, bKey);
    expect([onA.admin, onA.protected, onA.role]).toEqual([true, true, 'member']);
    await look(b!);
    const grant = adminGrantOf(await view(b!.p, b!.r), b!.r.device);
    expect(grant).not.toBeNull();
    expect(b!.r.authority).toBe(grant);
    // Making them an administrator again changes nothing.
    const before = a.r.last;
    a.r = await grantAdmin(a.p, a.r, bKey);
    expect(a.r.last).toBe(before);
  });

  it('a computer of B\u2019s that the owner\u2019s grant missed, not yet received there, acts as an administrator\u2019s all the same (R6-4-07)', async () => {
    const { owner: a, others: [b] } = await joinedGroup(t, ['member']);
    const bKey = await personOf(a, b!);
    // B adds a second computer; the owner's computer has not received it when it makes B an administrator.
    const inv = await inviteDevice(b!.p, b!.r);
    b!.r = inv.record;
    const p: Ports = { keys: memoryKeys(), folder: b!.p.folder, cache: t.dir('cache-b2') };
    const joined = await requestToJoin(p, inv.code, 'Desk', FAST);
    const b2: Computer = { p, r: joined.record };
    await syncOnce(b2);
    await syncOnce(b!);
    const pending = (await pendingRequests(b!.p, b!.r)).find((q) => q.device === b2.r.device)!;
    b!.r = await approve(b!.p, b!.r, pending, await joined.checkCode, FAST);
    await syncOnce(b2);
    b2.r = (await completeJoin(p, b2.r)).record;
    // The owner's computer grants from what its cache holds, which lacks the desk's admission: the grant names B's first
    // computer only.
    expect((await charterOf(a)).devices.has(b2.r.device)).toBe(false);
    a.r = await grantAdmin(a.p, a.r, bKey);
    await syncOnce(a);
    for (const x of [b2, b!, a]) await look(x);
    // The desk was added by B's computer, which the grant protects: it is protected too, and signs under the grant.
    const grant = adminGrantOf(await view(a.p, a.r), b!.r.device);
    expect(grant).not.toBeNull();
    for (const x of [a, b!, b2]) expect(adminGrantOf(await view(x.p, x.r), b2.r.device)).toBe(grant);
    expect(b2.r.authority).toBe(grant);
    expect(await honest(a, a, b!, b2)).toEqual(expect.arrayContaining(['grant-admin']));
    // The desk acts as an administrator's: it invites and approves someone, who is admitted on every computer (R6-4b-07).
    const e = await joinedBy(b2, 'e');
    for (const x of [e, a, b!, b2]) await look(x);
    const eKey = (await charterOf(a)).devices.get(e.r.device)?.personKey;
    expect(eKey).toBeDefined();
    for (const x of [a, b!, b2, e]) expect(await personAt(x, eKey!)).toMatchObject({ removed: false, role: 'member' });
    expect(await honest(b2, a, b!, b2, e)).toEqual(expect.arrayContaining(['invite', 'add-person']));
    // Granting again writes nothing.
    const last = a.r.last;
    a.r = await grantAdmin(a.p, a.r, bKey);
    expect(a.r.last).toBe(last);
  });

  it('two administrators act in one round, on different people and on the same one: every computer comes to the same group (D-13)', async () => {
    const { owner: a, others: [b, c, d, e, f] } = await joinedGroup(t, ['member', 'member', 'member', 'member', 'member']);
    for (const x of [b!, c!]) a.r = await grantAdmin(a.p, a.r, await personOf(a, x));
    await syncOnce(a);
    for (const x of [b!, c!]) await look(x);
    const [dKey, eKey, fKey] = [await personOf(a, d!), await personOf(a, e!), await personOf(a, f!)];
    // In one round, neither having received the other's: B removes D and makes F a reader; C makes E a reader and removes F.
    b!.r = await removePerson(b!.p, b!.r, dKey, { now: true });
    b!.r = await setRole(b!.p, b!.r, fKey, 'reader', { now: true });
    c!.r = await setRole(c!.p, c!.r, eKey, 'reader', { now: true });
    c!.r = await removePerson(c!.p, c!.r, fKey, { now: true });
    for (let i = 0; i < 2; i++) for (const x of [b!, c!, a, e!]) await look(x);
    const seen = async (x: Computer) => [...(await charterOf(x)).persons.values()].map((p) => [p.key, p.role, p.removed, p.admin]).sort();
    const onA = await seen(a);
    for (const x of [b!, c!, e!]) expect(await seen(x)).toEqual(onA);
    expect((await personAt(a, dKey)).removed).toBe(true);
    expect((await personAt(a, eKey)).role).toBe('reader');
    expect((await personAt(a, fKey)).removed).toBe(true);
    // Nothing either administrator signed is set aside, void or unauthorized anywhere.
    for (const admin of [b!, c!]) expect(await honest(admin, a, b!, c!, e!)).toEqual(expect.arrayContaining(['remove-person', 'set-role']));
  });

  it('an administrator approves someone; the owner ends the administration before receiving it: the approval is set aside everywhere (R6-4-07)', async () => {
    const { a, b, bKey } = await withAdmin();
    // B approves E; the owner's computer has not received it when it ends B's administration.
    const inv = await invite(b.p, b.r, 'member');
    b.r = inv.record;
    const p: Ports = { keys: memoryKeys(), folder: b.p.folder, cache: t.dir('cache-e') };
    const joined = await requestToJoin(p, inv.code, 'Person E', FAST);
    const e: Computer = { p, r: joined.record };
    await syncOnce(e);
    await syncOnce(b);
    const pending = (await pendingRequests(b.p, b.r)).find((q) => q.device === e.r.device)!;
    b.r = await approve(b.p, b.r, pending, await joined.checkCode, FAST);
    const added = b.r.last;
    expect((await charterOf(a)).devices.has(e.r.device)).toBe(false);
    a.r = await revokeAdmin(a.p, a.r, bKey);
    for (let i = 0; i < 2; i++) for (const x of [a, b, e]) await syncOnce(x);
    for (const x of [a, b]) await look(x);
    // What the owner had not received when it ended the administration does not count, on every computer: E is not in
    // the group, and B's approval is set aside (kept, not applied), as the confirmation says before.
    for (const x of [a, b]) {
      const ch = await charterOf(x);
      expect(ch.devices.get(e.r.device)?.state === 'active').toBe(false);
    }
    const onA = await view(a.p, a.r);
    const statementsOfB = onA.statements.filter((s) => s.signer === b.r.device && s.body.kind === 'add-person');
    expect(statementsOfB.length).toBeGreaterThan(0);
    const ch = onA.state!.charter;
    for (const s of statementsOfB) expect(ch.valid.has(s.id)).toBe(false);
    expect(added).not.toBeNull();
    expect(adminGrantOf(await view(b.p, b.r), b.r.device)).toBeNull();
  });

  it('an administrator invites and approves a new person, who reads the group and writes; every computer counts them', async () => {
    const { a, b } = await withAdmin();
    const e = await joinedBy(b, 'e');
    await look(a);
    expect(await honest(b, a, b, e)).toEqual(expect.arrayContaining(['add-person', 'invite', 'key-grant']));
    const eKey = await personOf(a, e);
    expect((await personAt(a, eKey)).removed).toBe(false);
    expect((await charterOf(a)).devices.get(e.r.device)!.state).toBe('active');
    expect((await heldKeys(e.p, e.r)).epochs.size).toBeGreaterThan(0);
    e.r = (await writePack(e.p, e.r, note('From E'), GROUP_SCOPE)).record;
    await syncOnce(e);
    await syncOnce(a);
    expect((await view(a.p, a.r)).state!.records.has('page-From E') || [...(await view(a.p, a.r)).state!.records.keys()].some((k) => k.endsWith('page-From E'))).toBe(true);
  });

  it('an administrator removes a member, changes a member\u2019s role and manages a restricted project; each takes effect for the owner', async () => {
    const { a, b, c, d } = await withAdmin();
    const cKey = await personOf(a, c);
    const dKey = await personOf(a, d);
    b.r = await setRole(b.p, b.r, dKey, 'reader', { now: true });
    b.r = await removePerson(b.p, b.r, cKey, { now: true });
    const made = await restrictProject(b.p, b.r, 'Quiet');
    b.r = made.record;
    b.r = await addProjectMember(b.p, b.r, made.scope, dKey);
    await syncOnce(b);
    await look(a);
    expect(await honest(b, a, b, d)).toEqual(expect.arrayContaining(['remove-person', 'set-role', 'key-grant', 'restrict-project', 'add-project-member', 'epoch']));
    const ch = await charterOf(a);
    expect((await personAt(a, cKey)).removed).toBe(true);
    expect((await personAt(a, dKey)).role).toBe('reader');
    expect(ch.projects.has(made.scope)).toBe(true);
    expect(ch.readers.get(made.scope)?.has(d.r.device)).toBe(true);
    b.r = await removeProjectMember(b.p, b.r, made.scope, dKey, { now: true });
    await syncOnce(b);
    await syncOnce(a);
    expect((await charterOf(a)).readers.get(made.scope)?.has(d.r.device)).toBe(false);
  });

  it('an administrator\u2019s computer refuses to act on a protected person, and cannot make or end administrators', async () => {
    const { a, b, c } = await withAdmin();
    const aKey = await personOf(b, a);
    const cKey = await personOf(a, c);
    // C made an administrator too: protected.
    a.r = await grantAdmin(a.p, a.r, cKey);
    await syncOnce(a);
    await look(b);
    // The request reached the check: B holds authority, and C is an administrator on B's computer.
    expect(b.r.authority).not.toBeNull();
    expect((await personAt(b, cKey)).protected).toBe(true);
    const last = b.r.last;
    await expect(removePerson(b.p, b.r, cKey, { now: true })).rejects.toMatchObject({ code: 'not-removable', message: expect.stringMatching(/^An administrator cannot remove the owner, an administrator or a former administrator\. Ask the group\u2019s owner/) });
    await expect(setRole(b.p, b.r, cKey, 'reader', { now: true })).rejects.toMatchObject({ code: 'not-removable' });
    await expect(removePerson(b.p, b.r, aKey, { now: true })).rejects.toMatchObject({ code: 'not-removable' });
    await expect(grantAdmin(b.p, b.r, await personOf(b, c))).rejects.toMatchObject({ code: 'no-authority' });
    await expect(revokeAdmin(b.p, b.r, cKey)).rejects.toMatchObject({ code: 'no-authority' });
    expect(b.r.last).toBe(last);
  });

  it('the owner ends B\u2019s administration: what B did before stands, B signs nothing more, and B stays a protected member who writes', async () => {
    const { a, b, c, bKey } = await withAdmin();
    const cKey = await personOf(a, c);
    b.r = await removePerson(b.p, b.r, cKey, { now: true });
    await syncOnce(b);
    await look(a);
    a.r = await revokeAdmin(a.p, a.r, bKey);
    await syncOnce(a);
    await look(b);
    expect(b.r.authority).toBeNull();
    const onA = await personAt(a, bKey);
    expect([onA.admin, onA.protected, onA.removed, onA.role]).toEqual([false, true, false, 'member']);
    expect((await personAt(a, cKey)).removed).toBe(true);
    await expect(invite(b.p, b.r, 'member')).rejects.toMatchObject({ code: 'no-authority' });
    b.r = (await writePack(b.p, b.r, note('B writes on'), GROUP_SCOPE)).record;
    // Ended twice: nothing more is written.
    const before = a.r.last;
    a.r = await revokeAdmin(a.p, a.r, bKey);
    expect(a.r.last).toBe(before);
  });

  it('a removal an administrator signs after the revocation, on a computer that has not received it, counts for no one', async () => {
    const { a, b, d, bKey } = await withAdmin();
    const dKey = await personOf(a, d);
    a.r = await revokeAdmin(a.p, a.r, bKey);
    await syncOnce(a);
    // B has not looked since: it still signs under the grant.
    expect(b.r.authority).not.toBeNull();
    b.r = await removePerson(b.p, b.r, dKey, { now: true });
    await syncOnce(b);
    await look(a);
    expect((await personAt(a, dKey)).removed).toBe(false);
  });

  it('after a grant, its revocation and a second grant, the computer signs under the grant that stands, whatever their order', () => {
    // A view as `adminGrantOf` reads it, with ids chosen so that the ended grant sorts first.
    const valid = new Set(['g1', 'g2', 'r1']);
    const v = {
      statements: [
        { id: 'g1', body: { kind: 'grant-admin', person: 'p-b', devices: { 'd-b': null }, adopts: [] } },
        { id: 'r1', body: { kind: 'revoke-admin', grants: ['g1'], tips: { 'd-b': null } } },
        { id: 'g2', body: { kind: 'grant-admin', person: 'p-b', devices: { 'd-b': null }, adopts: [] } },
      ],
      state: { charter: {
        valid, aliases: new Map(),
        devices: new Map([['d-b', { state: 'active', owner: false, protected: true, person: 'p-b' }]]),
        persons: new Map([['p-b', { id: 'p-b', admin: true, removed: false }]]),
      } },
    } as unknown as Parameters<typeof adminGrantOf>[0];
    expect(adminGrantOf(v, 'd-b')).toBe('g2');
    // Not protected (a computer added before the grant and not adopted), or not an administrator: no grant.
    const ch = (v.state as unknown as { charter: { devices: Map<string, { protected: boolean }>; persons: Map<string, { admin: boolean }> } }).charter;
    ch.devices.get('d-b')!.protected = false;
    expect(adminGrantOf(v, 'd-b')).toBeNull();
    ch.devices.get('d-b')!.protected = true;
    ch.persons.get('p-b')!.admin = false;
    expect(adminGrantOf(v, 'd-b')).toBeNull();
  });
});
