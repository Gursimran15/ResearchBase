import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { approve, heldKeys, invite, pendingRequests, requestToJoin, view, type Ports } from './group';
import { deviceIdOf, formOf, publicOf, signWith } from './identity';
import { checkCode, decodeInvitation, requestKey } from './invitation';
import { joinedGroup, FAST, syncOnce, tempDirs } from './testing/groupKit';
import { memoryKeys } from './testing/memoryKeys';
import { publish, sealRequest, sealStatement, signRequest, signStatement, type Author } from './write';

/**
 * An honest approver never admits a key an admitting statement it holds already names, effective or not (contract 5,
 * R6-3-04), never uses an invitation twice, and gives no key to a device the group does not admit (R6-3-07).
 */

const t = tempDirs();
afterEach(() => t.cleanup());

/** A device whose private key its owner holds: it signs whatever it likes, as a dishonest program would. */
function ownDevice(group: string): Author {
  const sign = generateKeyPairSync('ed25519');
  const box = generateKeyPairSync('x25519');
  const keys = { sign: publicOf(sign.publicKey), box: publicOf(box.publicKey) };
  return { group, device: deviceIdOf(keys), keys, sign: async (text) => { const f = formOf(text)!; return signWith(sign.privateKey, f.form, f.object); } };
}

describe('approving (contract 5, R6-3-04, R6-3-07)', () => {
  it('a request signed by an admitted key under a new invitation is refused', async () => {
    const { owner: a } = await joinedGroup(t, []);
    const inv = await invite(a.p, a.r, 'member');
    a.r = inv.record;
    const i = decodeInvitation(inv.code)!;
    // A key admitted under one invitation, asked again under another (an honest program never asks twice with one key).
    const evil = ownDevice(a.r.group);
    const first = await invite(a.p, a.r, 'member');
    a.r = first.record;
    const fi = decodeInvitation(first.code)!;
    const r1 = await signRequest(evil, { name: 'Twice', invitation: fi.invitation, invite: fi.invite });
    await publish(a.p.cache, a.p.folder, 'requests', sealRequest(requestKey(fi.secret), r1.object));
    await syncOnce(a);
    const p1 = (await pendingRequests(a.p, a.r)).find((x) => x.device === evil.device)!;
    a.r = await approve(a.p, a.r, p1, await checkCode(p1.id, a.r.group, p1.invitation, FAST), FAST);
    const r2 = await signRequest(evil, { name: 'Twice', invitation: i.invitation, invite: i.invite });
    await publish(a.p.cache, a.p.folder, 'requests', sealRequest(requestKey(i.secret), r2.object));
    await syncOnce(a);
    const p2 = (await pendingRequests(a.p, a.r)).find((x) => x.device === evil.device && x.invitation === i.invitation)!;
    expect(p2.admitted).toBe(true);
    await expect(approve(a.p, a.r, p2, await checkCode(p2.id, a.r.group, p2.invitation, FAST), FAST)).rejects.toMatchObject({ code: 'already-admitted' });
  });

  it('a key that a held but not effective admitting statement names is refused', async () => {
    const { owner: a, others: [c] } = await joinedGroup(t, ['member']);
    const inv = await invite(a.p, a.r, 'member');
    a.r = inv.record;
    const i = decodeInvitation(inv.code)!;
    const x = ownDevice(a.r.group);
    const req = await signRequest(x, { name: 'Xavier', invitation: i.invitation, invite: i.invite });
    await publish(a.p.cache, a.p.folder, 'requests', sealRequest(requestKey(i.secret), req.object));
    // C, a member, cannot admit anyone; it writes an admitting statement naming X's key all the same.
    const cAuthor: Author = { group: c!.r.group, device: c!.r.device, keys: c!.r.keys, sign: (text) => c!.p.keys.sign(c!.r.device, text) };
    const st = await signStatement(cAuthor, { prev: c!.r.last, under: c!.r.authority, body: { kind: 'add-person', role: 'member', invitation: i.invitation, device: req.object } });
    await publish(c!.p.cache, c!.p.folder, 'charter', sealStatement((await heldKeys(c!.p, c!.r)).charter!, st.object));
    await syncOnce(a);
    expect((await view(a.p, a.r)).state!.charter.devices.get(x.device)?.state).not.toBe('active');
    const pending = (await pendingRequests(a.p, a.r)).find((r) => r.device === x.device)!;
    expect(pending.admitted).toBe(true);
    await expect(approve(a.p, a.r, pending, await checkCode(pending.id, a.r.group, pending.invitation, FAST), FAST)).rejects.toMatchObject({ code: 'already-admitted' });
  });

  it('a second request under a spent invitation is refused, and nothing is written for it', async () => {
    const { owner: a } = await joinedGroup(t, []);
    const inv = await invite(a.p, a.r, 'member');
    a.r = inv.record;
    const p1: Ports = { keys: memoryKeys(), folder: a.p.folder, cache: t.dir('cache-1') };
    const p2: Ports = { keys: memoryKeys(), folder: a.p.folder, cache: t.dir('cache-2') };
    const j1 = await requestToJoin(p1, inv.code, 'Grace', FAST);
    const j2 = await requestToJoin(p2, inv.code, 'Grace again', FAST);
    await syncOnce(a);
    const pending = await pendingRequests(a.p, a.r);
    const first = pending.find((r) => r.device === j1.record.device)!;
    a.r = await approve(a.p, a.r, first, await j1.checkCode, FAST);
    const second = (await pendingRequests(a.p, a.r)).find((r) => r.device === j2.record.device)!;
    expect(second.spent).toBe(true);
    const files = async () => [(await a.p.folder.list('charter')).length, (await a.p.folder.list('keys')).length];
    const before = await files();
    await expect(approve(a.p, a.r, second, await j2.checkCode, FAST)).rejects.toMatchObject({ code: 'spent' });
    expect(await files()).toEqual(before);
    const ch = (await view(a.p, a.r)).state!.charter;
    expect(ch.devices.get(j2.record.device)).toBeUndefined();
  });

  it('an unauthorized admitting statement naming an open invitation spends nothing (R6-3b-05)', async () => {
    const { owner: a, others: [c] } = await joinedGroup(t, ['member']);
    const inv = await invite(a.p, a.r, 'member');
    a.r = inv.record;
    const i = decodeInvitation(inv.code)!;
    await syncOnce(a);
    await syncOnce(c!);
    // C, a member, writes an add-person of its own naming the invitation, with a key of its own making, signed by C.
    const evil = ownDevice(a.r.group);
    const req = await signRequest(evil, { name: 'Squatter', invitation: i.invitation, invite: i.invite });
    const cAuthor: Author = { group: c!.r.group, device: c!.r.device, keys: c!.r.keys, sign: (text) => c!.p.keys.sign(c!.r.device, text) };
    const st = await signStatement(cAuthor, { prev: c!.r.last, under: null, body: { kind: 'add-person', role: 'member', invitation: i.invitation, device: req.object } });
    await publish(c!.p.cache, c!.p.folder, 'charter', sealStatement((await heldKeys(c!.p, c!.r)).charter!, st.object));
    // The genuine joiner asks.
    const jp: Ports = { keys: memoryKeys(), folder: a.p.folder, cache: t.dir('cache-j') };
    const joined = await requestToJoin(jp, inv.code, 'Joiner', FAST);
    const j = { p: jp, r: joined.record };
    await syncOnce(j);
    await syncOnce(a);
    // The request reached the check: the planted statement is in A's view, naming the invitation, and counts for nothing.
    const v = await view(a.p, a.r);
    const planted = v.statements.find((s) => s.id === st.id)!;
    expect((planted.body as { invitation: string }).invitation).toBe(i.invitation);
    expect(v.state!.charter.valid.has(st.id)).toBe(false);
    const pending = (await pendingRequests(a.p, a.r)).find((x) => x.device === j.r.device)!;
    expect(pending.spent).toBe(false);
    a.r = await approve(a.p, a.r, pending, await joined.checkCode, FAST);
    expect((await view(a.p, a.r)).state!.charter.devices.get(j.r.device)!.state).toBe('active');
    // Approved once, the invitation is spent: by the approver's own statement.
    await syncOnce(a);
    const again = await pendingRequests(a.p, a.r);
    expect(again.find((x) => x.device === j.r.device)!.spent).toBe(true);
  });
});
