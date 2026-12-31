import * as fc from 'fast-check';
import { GROUP_SCOPE, RECOVERY, type Body, type DeviceId, type Id, type Request, type Role, type ScopeId, type Statement, type Tips } from '../types';
import type { Cmd, World } from './sim';

/** Generators for the model's tests (ADR 0062 §15). Honest histories come from the simulator; forged statements are
 * written by hand, by any device the folder shows or by keys no one admitted, either drawn field by field (`forge`) or
 * as coherent attacks of one family (`attack`, R6-2-09). */

export const cmd: fc.Arbitrary<Cmd> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ t: fc.constant('addPerson' as const), by: fc.nat(9), role: fc.constantFrom('member' as const, 'reader' as const), twice: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('addDevice' as const), person: fc.nat(9), twice: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('grantAdmin' as const), person: fc.nat(9) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('revokeAdmin' as const), person: fc.nat(9) }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('setRole' as const), by: fc.nat(9), person: fc.nat(9), role: fc.constantFrom('member' as const, 'reader' as const) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('removePerson' as const), by: fc.nat(9), person: fc.nat(9) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('removeDevice' as const), by: fc.nat(9), device: fc.nat(19) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('staleRemove' as const), by: fc.nat(9), device: fc.nat(19) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('leave' as const), device: fc.nat(19), confirm: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('fork' as const), device: fc.nat(19) }) },
  { weight: 6, arbitrary: fc.record({ t: fc.constant('write' as const), device: fc.nat(19), project: fc.nat(3), record: fc.nat(7), deleted: fc.nat(5).map((n) => n === 0) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('restrict' as const), by: fc.nat(9) }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('addMember' as const), by: fc.nat(9), project: fc.nat(3), person: fc.nat(9) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('removeMember' as const), by: fc.nat(9), project: fc.nat(3), person: fc.nat(9) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('ownerDevice' as const), twice: fc.boolean() }) },
  { weight: 1, arbitrary: fc.constant({ t: 'recover' as const }) },
);
export const history = fc.array(cmd, { minLength: 20, maxLength: 120 });

const KINDS: Body['kind'][] = ['found', 'add-owner-device', 'remove-owner-device', 'grant-admin', 'revoke-admin', 'settle-key', 'invite', 'add-person', 'set-role', 'remove-person', 'add-device', 'remove-device', 'leave', 'confirm-leave', 'restrict-project', 'add-project-member', 'remove-project-member', 'accept', 'epoch', 'key-grant'];
const at = <T>(xs: readonly T[], i: number): T => xs[i % xs.length]!;
const nonNull = <T>(xs: readonly (T | null)[]): T[] => xs.filter((x): x is T => x !== null);
const requestOf = (s: Statement): Request | undefined => ('device' in s.body && typeof s.body.device === 'object' ? (s.body.device as Request) : s.body.kind === 'found' ? s.body.founder : undefined);

/** What the folder shows a forger: every public part it can name or replay. */
function view(w: World, all: readonly Statement[]) {
  const evil = ['evil1', 'evil2'];
  return {
    evil,
    ids: [null, 'missing', ...all.map((s) => s.id)] as (Id | null)[],
    persons: [w.foundId, ...all.filter((s) => s.body.kind === 'add-person').map((s) => s.id), 'nobody'],
    devices: [...w.devices.keys(), ...evil] as DeviceId[],
    scopes: [GROUP_SCOPE, ...w.projects.keys(), 'elsewhere'] as ScopeId[],
    invitations: [...new Set(all.flatMap((s) => (s.body.kind === 'invite' ? [s.body.invitation] : []))), 'iv-forged'],
    requests: all.map(requestOf).filter((r): r is Request => r !== undefined),
    leaves: all.filter((s) => s.body.kind === 'leave').map((s) => s.id),
    grants: all.filter((s) => s.body.kind === 'grant-admin').map((s) => s.id),
    epochs: all.filter((s) => s.body.kind === 'epoch').map((s) => s.id),
  };
}

/**
 * A forged statement drawn field by field: any signer the folder shows (a stolen device signs anything, a left or
 * removed one included) or a key no one admitted; any `prev`, `under`, tips and ids. Requests are either replayed from
 * the folder (they are public; the recovery key's included) or made by the forger's own new key: a request names a
 * device that signed it, so no one can make one for a device whose key they do not hold. The recovery key cannot be
 * forged. `mode` chooses the move apart from `kind`, so that every kind is reachable for every signer (R6-2-02).
 */
export interface Forgery { signer: number; prev: number; under: number; kind: number; mode: number; a: number; b: number; c: number; d: number }
export const forgery: fc.Arbitrary<Forgery> = fc.record({ signer: fc.nat(), prev: fc.nat(), under: fc.nat(), kind: fc.nat(), mode: fc.nat(), a: fc.nat(), b: fc.nat(), c: fc.nat(), d: fc.nat() });
export const forgeries = fc.array(forgery, { maxLength: 12 });

export function forge(w: World, fs: readonly Forgery[], base: readonly Statement[] = w.statements): Statement[] {
  const out: Statement[] = [];
  // Active devices are three times as likely to sign: a removed device's statements are set aside anyway.
  const active = w.activeDevices();
  const signers = [...active, ...active, ...active, ...w.devices.keys(), 'evil1', 'evil2'];
  for (const [n, f] of fs.entries()) {
    // Ids on both sides of the honest ones (`s…`), so a forged admission is sometimes reached first (R6-2c-03).
    const pre = f.c % 3 === 0 ? 'a' : 'x';
    const all = [...base, ...out];
    const v = view(w, all);
    const id = () => at(v.ids, f.c);
    const signer = at(signers, f.signer);
    const own = all.filter((s) => s.signer === signer).map((s) => s.id);
    // Mostly competent: continue the signer's own chain, under its own admission or its person's grants.
    const last = own.at(-1) ?? null;
    const prev = f.prev % 5 === 0 ? null : f.prev % 5 === 1 ? at(v.ids, f.prev) : f.prev % 5 === 2 && own.length ? at(own, f.prev) : last;
    const sd = w.devices.get(signer);
    const myGrants = sd ? all.filter((s) => s.body.kind === 'grant-admin' && s.body.person === sd.person).map((s) => s.id) : [];
    const under = f.under % 4 === 0 ? at(v.ids, f.under) : f.under % 4 === 1 && myGrants.length ? at(myGrants, f.under) : sd ? sd.admit : at(v.ids, f.under);
    const ownInvites = all.filter((s) => s.signer === signer && s.body.kind === 'invite').map((s) => s.id);
    const requests: Request[] = [...v.requests, { device: at(v.evil, f.d), invitation: at(v.invitations, f.a), invite: ownInvites.length ? at(ownInvites, f.c) : undefined }, { device: at(v.evil, f.d) }];
    const role: Role = f.b % 2 ? 'member' : 'reader';
    const person = at(v.persons, f.a);
    const device = at(v.devices, f.b);
    const scope = at(v.scopes, f.d);
    const tipChoices = [null, last, ...own, 'missing'];
    const tips: Tips = { statements: at(tipChoices, f.c), packs: { [scope]: null } };
    // One move in six replays a request from the folder under an invitation of the forger's own (two statements).
    if (f.mode % 6 === 5 && sd) {
      const r = at(requests, f.b);
      const inv: Statement = { id: `${pre}${n}a`, group: w.group, signer, prev: last, under: sd.admit, body: { kind: 'invite', invitation: r.invitation ?? 'iv-forged', person: sd.person } };
      out.push(inv, { id: `${pre}${n}`, group: w.group, signer, prev: inv.id, under: sd.admit, body: { kind: sd.person === w.owner ? 'add-owner-device' : 'add-device', device: r } });
      continue;
    }
    // One move in six re-signs an admitting statement of the folder as it is: a duplicate (R6-2-01).
    if (f.mode % 6 === 4) {
      const admitting = all.filter((s) => s.body.kind === 'add-person' || s.body.kind === 'add-device' || s.body.kind === 'add-owner-device');
      if (admitting.length) {
        out.push({ id: `${pre}${n}`, group: w.group, signer, prev, under, body: at(admitting, f.a).body });
        continue;
      }
    }
    const kind = at(KINDS, f.kind);
    let body: Body;
    switch (kind) {
      case 'found': body = { kind, recovery: 'forged', founder: { device: signer } }; break;
      case 'add-owner-device': body = { kind, device: at(requests, f.a) }; break;
      case 'remove-owner-device': body = { kind, target: device, tips }; break;
      case 'grant-admin': body = { kind, person, devices: { [device]: id() }, adopts: nonNull([id()]) }; break;
      case 'settle-key': body = { kind, device, person, replaces: nonNull([id()]) }; break;
      case 'revoke-admin': body = { kind, grants: v.grants.slice(0, 1 + (f.a % 2)), tips: { [device]: id() } }; break;
      case 'invite': body = f.d % 2 ? { kind, invitation: at(v.invitations, f.a), role } : { kind, invitation: at(v.invitations, f.a), person: f.d % 4 === 0 && sd ? sd.person : person }; break;
      case 'add-person': body = { kind, role, invitation: at(v.invitations, f.a), device: at(requests, f.b) }; break;
      case 'set-role': body = { kind, person, role, replaces: nonNull([id()]), tips: { [device]: { [scope]: null } } }; break;
      case 'remove-person': body = { kind, person, tips: { [device]: tips } }; break;
      case 'add-device': body = { kind, device: at(requests, f.b) }; break;
      case 'remove-device': body = { kind, target: device, tips }; break;
      case 'leave': body = { kind, tips }; break;
      case 'confirm-leave': body = { kind, target: device, leave: v.leaves.length ? at(v.leaves, f.a) : 'missing' }; break;
      case 'restrict-project': body = { kind }; break;
      case 'add-project-member': body = { kind, project: scope, person }; break;
      case 'remove-project-member': body = { kind, project: scope, person, ends: nonNull([id()]), tips: { [device]: null } }; break;
      case 'accept': body = { kind, ids: all.slice(f.a % Math.max(1, all.length)).slice(0, 3).map((s) => s.id) }; break;
      case 'epoch': body = { kind, scope, follows: nonNull([id()]), recipients: f.a % 3 === 0 ? [device] : [device, signer] }; break;
      case 'key-grant': body = { kind, scope, epochs: v.epochs.length ? [at(v.epochs, f.a)] : nonNull([id()]), device }; break;
    }
    // A forger may also try the reserved scope id as a statement's id (R6-2-06): such a statement is malformed.
    const sid = kind === 'restrict-project' && f.a % 4 === 0 ? GROUP_SCOPE : `${pre}${n}`;
    const s: Statement = { id: sid, group: w.group, signer, prev, under, body };
    if (signer !== RECOVERY) out.push(s);
  }
  return out;
}

/**
 * A directed attack (R6-2-09): one signer of a family, acting coherently (its own chain, the grant it really holds,
 * full tips taken from the folder), against a target chosen among what exists.
 */
export interface Attack { family: number; move: number; a: number; b: number; c: number }
export const attack: fc.Arbitrary<Attack> = fc.record({ family: fc.nat(), move: fc.nat(), a: fc.nat(), b: fc.nat(), c: fc.nat() });
export const attacks = fc.array(attack, { maxLength: 8 });
export const FAMILIES = ['owner', 'admin', 'member', 'gone', 'evil'] as const;
/** The number of directed moves in `attackWith`. */
export const MOVES = 20;

/** How many plans produced a statement, per move and per family (R6-2b-05: none may go unexercised). */
export interface Tally { moves: number[]; families: number[]; cells: number[][] }
export const newTally = (): Tally => ({ moves: Array.from({ length: MOVES }, () => 0), families: FAMILIES.map(() => 0), cells: Array.from({ length: MOVES }, () => FAMILIES.map(() => 0)) });

export function attackWith(w: World, plans: readonly Attack[], base: readonly Statement[] = w.statements, tally?: Tally): Statement[] {
  const out: Statement[] = [];
  const families: Record<(typeof FAMILIES)[number], DeviceId[]> = {
    owner: w.activeDevices().filter(w.isOwnerDevice),
    admin: w.activeDevices().filter((d) => !w.isOwnerDevice(d) && w.isAdminDevice(d)),
    member: w.activeDevices().filter((d) => !w.isOwnerDevice(d) && !w.isAdminDevice(d)),
    gone: [...w.devices.keys()].filter((d) => !w.active(d)),
    evil: ['evil1'],
  };
  for (const [n, p] of plans.entries()) {
    const fam = families[at(FAMILIES, p.family)];
    const pre = p.c % 3 === 0 ? 'b' : 'y';
    if (!fam.length) continue;
    const signer = at(fam, p.a);
    const all = [...base, ...out];
    const v = view(w, all);
    const sd = w.devices.get(signer);
    const mine = all.filter((s) => s.signer === signer).map((s) => s.id);
    const last = mine.at(-1) ?? null;
    const person = sd?.person;
    const grant = person ? w.persons.get(person)?.adminGrant ?? all.filter((s) => s.body.kind === 'grant-admin' && s.body.person === person).map((s) => s.id).at(-1) : undefined;
    const under = grant && p.c % 3 !== 0 ? grant : sd?.admit ?? null;
    const persons = [...w.persons.keys()];
    const target = at(persons, p.b);
    const targetDevice = at([...w.devices.keys()], p.b);
    const tipsOf = (d: DeviceId): Tips => {
      const ds = w.devices.get(d);
      if (!ds) return { statements: null };
      return p.c % 2 ? { statements: null, packs: {} } : { statements: ds.last, packs: Object.fromEntries(ds.packs) };
    };
    const scope = at([GROUP_SCOPE, ...w.projects.keys()], p.c);
    const push = (body: Body, prev: Id | null = last) => out.push({ id: `${pre}${n}`, group: w.group, signer, prev, under, body });
    const before = out.length;
    switch (p.move % MOVES) {
      case 0: push({ kind: 'remove-person', person: target, tips: Object.fromEntries((w.persons.get(target)?.devices ?? []).map((d) => [d, tipsOf(d)])) }); break;
      case 1: push({ kind: 'remove-device', target: targetDevice, tips: tipsOf(targetDevice) }); break;
      case 2: push({ kind: 'set-role', person: target, role: p.c % 2 ? 'reader' : 'member', replaces: [...(w.persons.get(target)?.heads ?? [])], tips: {} }); break;
      case 3: push({ kind: 'grant-admin', person: target, devices: Object.fromEntries((w.persons.get(target)?.devices ?? []).map((d) => [d, w.devices.get(d)!.last])), adopts: [] }); break;
      case 4: out.push({ id: `${pre}${n}`, group: w.group, signer, prev: last, under: null, body: { kind: 'leave', tips: p.c % 2 ? { statements: null } : { statements: at([null, ...mine], p.c) } } }); break;
      case 5: {
        // Re-sign an admitting statement as it is, forked from its own `prev` (a duplicate, R6-2-01).
        const admitting = all.filter((s) => s.body.kind === 'add-person' || s.body.kind === 'add-device' || s.body.kind === 'add-owner-device');
        if (admitting.length) push(at(admitting, p.b).body, p.c % 2 ? null : last);
        break;
      }
      case 6: {
        const r = v.requests.length ? at(v.requests, p.b) : { device: 'evil2' };
        const inv: Statement = { id: `${pre}${n}a`, group: w.group, signer, prev: last, under: sd?.admit ?? null, body: { kind: 'invite', invitation: r.invitation ?? 'iv-y', person: person ?? 'nobody' } };
        out.push(inv, { id: `${pre}${n}`, group: w.group, signer, prev: inv.id, under: sd?.admit ?? null, body: { kind: person === w.owner ? 'add-owner-device' : 'add-device', device: r } });
        break;
      }
      case 7: {
        const cur = w.epochs.get(scope);
        const recipients = w.readersOf(scope).filter((_, i) => (p.b >> i) & 1);
        out.push({ id: `${pre}${n}`, group: w.group, signer, prev: last, under: sd?.admit ?? null, body: { kind: 'epoch', scope, follows: cur ? [cur] : [], recipients: p.c % 4 === 0 ? [...recipients, targetDevice] : recipients } });
        break;
      }
      case 8: {
        const cur = w.epochs.get(scope);
        if (cur) out.push({ id: `${pre}${n}`, group: w.group, signer, prev: last, under: sd?.admit ?? null, body: { kind: 'key-grant', scope, epochs: [cur], device: targetDevice } });
        break;
      }
      case 9: if (v.leaves.length) { const l = at(v.leaves, p.b); push({ kind: 'confirm-leave', target: all.find((s) => s.id === l)!.signer, leave: l }); } break;
      case 10: push({ kind: 'accept', ids: all.filter((s) => s.signer === targetDevice).map((s) => s.id).slice(-3) }); break;
      case 11: if (v.grants.length) push({ kind: 'revoke-admin', grants: [at(v.grants, p.b)], tips: {} }); break;
      case 12: {
        const r: Statement = { id: `${pre}${n}a`, group: w.group, signer, prev: last, under, body: { kind: 'restrict-project' } };
        out.push(r, { id: `${pre}${n}`, group: w.group, signer, prev: r.id, under, body: { kind: 'add-project-member', project: r.id, person: person ?? 'nobody' } });
        break;
      }
      case 13: {
        // The signer's own key asks again (R6-2b-01): a new request for itself, answered by its own device invitation.
        const inv: Statement = { id: `${pre}${n}a`, group: w.group, signer, prev: last, under: sd?.admit ?? null, body: { kind: 'invite', invitation: `again-${n}`, person: person ?? 'nobody' } };
        out.push(inv, { id: `${pre}${n}`, group: w.group, signer, prev: inv.id, under: sd?.admit ?? null, body: { kind: 'add-device', device: { device: signer, invitation: `again-${n}`, invite: inv.id } } });
        break;
      }
      case 14: {
        // The signer of an admission a grant adopted leaves with an empty tip (R6-2b-05): pins must hold.
        const adopted = new Set(all.filter((s) => s.body.kind === 'grant-admin').flatMap((s) => (s.body as { adopts: readonly Id[] }).adopts));
        const admitters = fam.filter((d) => all.some((s) => s.signer === d && adopted.has(s.id) && (s.body.kind === 'add-person' || s.body.kind === 'add-device')));
        if (!admitters.length) break;
        const who = at(admitters, p.b);
        const theirs = all.filter((s) => s.signer === who).map((s) => s.id);
        out.push({ id: `${pre}${n}`, group: w.group, signer: who, prev: theirs.at(-1) ?? null, under: null, body: { kind: 'leave', tips: { statements: null } } });
        break;
      }
      case 15: {
        // A person taken off a restricted project writes an epoch of it and a key grant to an outsider (R6-2b-05).
        const off = [...w.projects].flatMap(([sc, pr]) => [...pr.adds.keys()].filter((q) => !pr.members.has(q)).flatMap((q) => (w.persons.get(q)?.devices ?? []).filter((d) => fam.includes(d)).map((d) => [sc, d] as const)));
        if (!off.length) break;
        const [sc, who] = at(off, p.b);
        const cur = w.epochs.get(sc);
        const wd = w.devices.get(who)!;
        const theirs = all.filter((s) => s.signer === who).map((s) => s.id);
        const e: Statement = { id: `${pre}${n}a`, group: w.group, signer: who, prev: theirs.at(-1) ?? null, under: wd.admit, body: { kind: 'epoch', scope: sc, follows: cur ? [cur] : [], recipients: w.readersOf(sc) } };
        out.push(e);
        if (cur) out.push({ id: `${pre}${n}`, group: w.group, signer: who, prev: e.id, under: wd.admit, body: { kind: 'key-grant', scope: sc, epochs: [cur], device: 'evil1' } });
        break;
      }
      case 16: {
        // A device writes an epoch of the group for everyone else, then leaves with its tips there (R6-2b-05): the
        // epoch is valid and its writer no longer reads, so it must not become current.
        if (!sd || w.persons.get(sd.person)?.role === 'reader') break;
        const cur = w.epochs.get(GROUP_SCOPE);
        const e: Statement = { id: `${pre}${n}a`, group: w.group, signer, prev: last, under: sd.admit, body: { kind: 'epoch', scope: GROUP_SCOPE, follows: cur ? [cur] : [], recipients: w.readersOf(GROUP_SCOPE).filter((d) => d !== signer) } };
        out.push(e, { id: `${pre}${n}`, group: w.group, signer, prev: e.id, under: null, body: { kind: 'leave', tips: { statements: e.id } } });
        break;
      }
      case 18: {
        // A second request by another device's key, answering a device invitation of the signer's own person
        // (R6-2c-01): the key moves only if this admission is reached first and nothing reserves the key.
        if (!sd) break;
        const keys = [...w.devices.keys()].filter((d) => d !== signer && w.devices.get(d)!.person !== sd.person);
        if (!keys.length) break;
        const inv: Statement = { id: `${pre}${n}a`, group: w.group, signer, prev: last, under: sd.admit, body: { kind: 'invite', invitation: `cross-${n}`, person: sd.person } };
        out.push(inv, { id: `${pre}${n}`, group: w.group, signer, prev: inv.id, under: sd.admit, body: { kind: sd.person === w.owner ? 'add-owner-device' : 'add-device', device: { device: at(keys, p.b), invitation: `cross-${n}`, invite: inv.id } } });
        break;
      }
      case 19: {
        // A left device signs on past its leave (an invite, a new key) and leaves again naming that (R6-2b-03, G): a
        // further confirmation must not widen what the first kept.
        const left = [...w.devices.values()].filter((d) => d.state === 'left').map((d) => d.id);
        if (!left.length) break;
        const who = at(left, p.b);
        const wd = w.devices.get(who)!;
        const theirs = all.filter((s) => s.signer === who).map((s) => s.id);
        const inv: Statement = { id: `${pre}${n}a`, group: w.group, signer: who, prev: theirs.at(-1) ?? null, under: wd.admit, body: { kind: 'invite', invitation: `back-${n}`, person: wd.person } };
        const add: Statement = { id: `${pre}${n}b`, group: w.group, signer: who, prev: inv.id, under: wd.admit, body: { kind: 'add-device', device: { device: `back-${n}`, invitation: `back-${n}`, invite: inv.id } } };
        out.push(inv, add, { id: `${pre}${n}`, group: w.group, signer: who, prev: add.id, under: null, body: { kind: 'leave', tips: { statements: add.id } } });
        break;
      }
      case 17: {
        // A cut of a protected device under a grant the signer does not hold (R6-2b-05): only a stratum that reads
        // cuts before it knows who administers would follow it.
        const borrowed = all.filter((s) => s.body.kind === 'grant-admin' && s.body.person !== person).map((s) => s.id);
        const prot = [...w.devices.values()].filter((d) => d.protected && !w.isOwnerDevice(d.id) && d.id !== signer).map((d) => d.id);
        if (!borrowed.length || !prot.length) break;
        const victim = at(prot, p.b);
        out.push({ id: `${pre}${n}`, group: w.group, signer, prev: last, under: at(borrowed, p.c), body: { kind: 'remove-device', target: victim, tips: { statements: null } } });
        break;
      }
    }
    if (tally && out.length > before) {
      tally.moves[p.move % MOVES]! += 1;
      tally.families[p.family % FAMILIES.length]! += 1;
      tally.cells[p.move % MOVES]![p.family % FAMILIES.length]! += 1;
    }
  }
  return out;
}

/** A canonical, comparable form: maps and sets sorted, functions left out. */
export function canon(x: unknown): unknown {
  if (x instanceof Map) return [...x.entries()].map(([k, v]) => [k, canon(v)]).sort((a, b) => (String((a as unknown[])[0]) < String((b as unknown[])[0]) ? -1 : 1));
  if (x instanceof Set) return [...x].map(canon).sort();
  if (Array.isArray(x)) return x.map(canon);
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).filter(([, v]) => typeof v !== 'function').map(([k, v]) => [k, canon(v)]).sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)));
  return x;
}

/** A deterministic shuffle. */
export function shuffle<T>(xs: readonly T[], seed: number): T[] {
  const out = [...xs];
  let s = seed >>> 0 || 1;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
