import { GROUP_SCOPE, keyOf, RECOVERY, type Body, type DeviceId, type Id, type Op, type Pack, type Request, type Role, type ScopeId, type Statement, type Tips } from '../types';

/**
 * An honest group, simulated in one sequential history (ADR 0062 §15, R6-1-11): every statement is written by someone
 * entitled to it, naming the grant it uses, its own previous statement, and, for a cut, everything its target has
 * written so far on the branch it knows. The simulator keeps its own book of who is in the group, with which role and
 * devices, and of every record's heads; that book is the sequential oracle the charter and the records are compared
 * with when every replica holds every file.
 *
 * It does what an honest window does (§7, §14): a leave is confirmed by someone who may cut the device (§3.5); a cut
 * or a leave that leaves a branch of a forked chain behind is followed by an `accept` of that branch (§14.2); a stale
 * cut is followed by an `accept` of what came after its tips; a grant adopts the person's admission and each adopted
 * device's (§3.6); a key grant names every epoch of the scope its wrapper holds (§5.3); a demotion renews the epochs
 * the person wrote (§5.2).
 *
 * Tests only. It replays the true creation order and knows everything at every moment.
 */

export interface SimPerson { id: Id; role: Role | 'owner'; admin: boolean; adminGrant?: Id; protected: boolean; removed: boolean; heads: Id[]; devices: DeviceId[]; admission: Id[] }
export interface SimDevice { id: DeviceId; person: Id; admit: Id; admits: Id[]; state: 'active' | 'removed' | 'left'; protected: boolean; last: Id | null; packs: Map<ScopeId, Id | null>; holds: Set<string> }

export class World {
  readonly group = 'group-1';
  readonly statements: Statement[] = [];
  readonly packs: Pack[] = [];
  readonly persons = new Map<Id, SimPerson>();
  readonly devices = new Map<DeviceId, SimDevice>();
  readonly projects = new Map<ScopeId, { members: Set<Id>; adds: Map<Id, Id[]> }>();
  readonly epochs = new Map<ScopeId, Id>();
  /** Who wrote each scope's current epoch. */
  readonly epochWriter = new Map<ScopeId, DeviceId>();
  /** Record heads as the honest writers see them, by record key (`scope/record`). */
  readonly heads = new Map<string, string[]>();
  readonly foundId: Id;
  readonly owner: Id;
  private n = 0;

  constructor() {
    const d0 = this.newDeviceId();
    const found = this.raw(d0, null, null, { kind: 'found', recovery: 'recovery-public-key', founder: { device: d0 } });
    this.foundId = found.id;
    this.owner = found.id;
    this.persons.set(found.id, { id: found.id, role: 'owner', admin: false, protected: true, removed: false, heads: [], devices: [d0], admission: [found.id] });
    this.devices.set(d0, { id: d0, person: found.id, admit: found.id, admits: [found.id], state: 'active', protected: true, last: found.id, packs: new Map(), holds: new Set() });
    this.rekey(GROUP_SCOPE);
  }

  private newDeviceId = () => `d${++this.n}`;
  private raw(signer: string, prev: Id | null, under: Id | null, body: Body): Statement {
    const s: Statement = { id: `s${++this.n}`, group: this.group, signer, prev, under, body };
    this.statements.push(s);
    return s;
  }
  stmt = (id: Id) => this.statements.find((s) => s.id === id)!;
  /** A statement by a device, continuing its chain. */
  sign(device: DeviceId, under: Id | null, body: Body): Statement {
    const d = this.devices.get(device)!;
    const s = this.raw(device, d.last, under, body);
    d.last = s.id;
    return s;
  }
  tips(device: DeviceId): Tips {
    const d = this.devices.get(device)!;
    return { statements: d.last, packs: Object.fromEntries(d.packs) };
  }
  /** A device's statements outside the branch its last statement continues: a fork's other branch (§14.2). */
  orphans(device: DeviceId): Id[] {
    const kept = new Set<Id>();
    let cur = this.devices.get(device)!.last;
    while (cur !== null && !kept.has(cur)) {
      kept.add(cur);
      cur = this.stmt(cur).prev;
    }
    return this.statements.filter((s) => s.signer === device && !kept.has(s.id)).map((s) => s.id);
  }
  /** After a cut or a leave, whoever made or confirmed it accepts the branches its tips left behind. */
  private settle(by: DeviceId, device: DeviceId, under: Id, extra: Id[] = []): void {
    const ids = [...this.orphans(device), ...extra];
    if (ids.length) this.sign(by, under, { kind: 'accept', ids });
  }

  // Who may do what, as the oracle sees it.
  active = (d: DeviceId) => this.devices.get(d)?.state === 'active' && !this.persons.get(this.devices.get(d)!.person)!.removed;
  isOwnerDevice = (d: DeviceId) => this.devices.get(d)?.person === this.owner;
  isAdminDevice = (d: DeviceId) => {
    const dev = this.devices.get(d);
    const p = dev && this.persons.get(dev.person);
    return !!p && p.admin && dev.protected;
  };
  writes = (p: Id) => { const x = this.persons.get(p)!; return x.role === 'owner' || x.role === 'member'; };
  reads = (p: Id, scope: ScopeId) => scope === GROUP_SCOPE || this.projects.get(scope)!.members.has(p);
  /** The grant an acting device names: an owner device's admission, or the administration grant. */
  authority(d: DeviceId): Id | null {
    if (!this.active(d)) return null;
    if (this.isOwnerDevice(d)) return this.devices.get(d)!.admit;
    if (this.isAdminDevice(d)) return this.persons.get(this.devices.get(d)!.person)!.adminGrant!;
    return null;
  }
  actors = () => [...this.devices.keys()].filter((d) => this.authority(d) !== null).sort(byNumber);
  activeDevices = () => [...this.devices.keys()].filter((d) => this.active(d)).sort(byNumber);
  ownerDevices = () => this.activeDevices().filter(this.isOwnerDevice);
  people = () => [...this.persons.keys()].filter((p) => p !== this.owner && !this.persons.get(p)!.removed).sort(byNumber);
  readersOf = (scope: ScopeId) => this.activeDevices().filter((d) => this.reads(this.devices.get(d)!.person, scope));
  /** A device that may write an epoch for a scope: active, its person writes and reads it. */
  keyWriter = (scope: ScopeId) => this.activeDevices().find((d) => this.writes(this.devices.get(d)!.person) && this.reads(this.devices.get(d)!.person, scope));

  /** Scopes whose keys could not be renewed, because no one left may write an epoch there. */
  readonly stale = new Set<ScopeId>();
  rekey(scope: ScopeId): void {
    const w = this.keyWriter(scope);
    if (!w) { this.stale.add(scope); return; }
    this.stale.delete(scope);
    const recipients = this.readersOf(scope);
    const before = this.epochs.get(scope);
    const e = this.sign(w, this.devices.get(w)!.admit, { kind: 'epoch', scope, follows: before ? [before] : [], recipients });
    this.epochs.set(scope, e.id);
    this.epochWriter.set(scope, w);
    for (const d of recipients) this.devices.get(d)!.holds.add(keyOf(scope, e.id));
  }
  /** Gives a device every epoch key of a scope its wrapper holds (§5.3), recorded by a key grant. The wrapper is `by`
   * when it holds the current key (the approving device for a further computer, R6-2-08), else any device that does. */
  wrap(scope: ScopeId, device: DeviceId, by?: DeviceId): void {
    const e = this.epochs.get(scope);
    if (!e) return;
    const holdsNow = (d: DeviceId) => d !== device && this.active(d) && this.devices.get(d)!.holds.has(keyOf(scope, e));
    const w = by !== undefined && holdsNow(by) ? by : this.activeDevices().find(holdsNow);
    if (!w) return;
    const prefix = `${scope}\u0000`;
    const epochs = [...this.devices.get(w)!.holds].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)).sort();
    this.sign(w, this.devices.get(w)!.admit, { kind: 'key-grant', scope, epochs, device });
    for (const x of epochs) this.devices.get(device)!.holds.add(keyOf(scope, x));
  }

  // Commands. Each returns false when the history does not allow it (the generator then skips it).
  /** `twice`: another device of the approver's person approves the same request too (honest double approval). */
  addPerson(by: DeviceId, role: Role, twice = false): Id | false {
    const under = this.authority(by);
    if (!under) return false;
    const invitation = `i${++this.n}`;
    const inv = this.sign(by, under, { kind: 'invite', invitation, role });
    const dev = this.newDeviceId();
    const body: Body = { kind: 'add-person', role, invitation, device: { device: dev, invitation, invite: inv.id } };
    const s = this.sign(by, under, body);
    const admits = [s.id];
    const other = this.devices.get(by)!.person;
    const second = twice ? this.activeDevices().find((d) => d !== by && this.devices.get(d)!.person === other && this.authority(d) !== null) : undefined;
    if (second) admits.push(this.sign(second, this.authority(second), body).id);
    // The person is shown under the lowest of the statements that admitted them (§3.3, R6-2-01).
    const id = [...admits].sort()[0]!;
    this.persons.set(id, { id, role, admin: false, protected: false, removed: false, heads: [id], devices: [dev], admission: [...admits, inv.id] });
    this.devices.set(dev, { id: dev, person: id, admit: id, admits, state: 'active', protected: false, last: null, packs: new Map(), holds: new Set() });
    this.wrap(GROUP_SCOPE, dev, by);
    return id;
  }
  /** `twice`: a second device of the person approves the same request too (honest double approval, R6-2-01). */
  addDevice(person: Id, twice = false): DeviceId | false {
    const p = this.persons.get(person);
    const mine = p && !p.removed ? p.devices.filter((d) => this.active(d)) : [];
    const by = mine[0];
    if (!p || !by) return false;
    const signer = this.devices.get(by)!;
    const invitation = `i${++this.n}`;
    const inv = this.sign(by, signer.admit, { kind: 'invite', invitation, person });
    const dev = this.newDeviceId();
    const request: Request = { device: dev, invitation, invite: inv.id };
    const body: Body = person === this.owner ? { kind: 'add-owner-device', device: request } : { kind: 'add-device', device: request };
    const s = this.sign(by, signer.admit, body);
    const admits = [s.id];
    const second = twice ? mine[1] : undefined;
    if (second) admits.push(this.sign(second, this.devices.get(second)!.admit, body).id);
    p.devices.push(dev);
    this.devices.set(dev, { id: dev, person, admit: s.id, admits, state: 'active', protected: signer.protected || (second !== undefined && this.devices.get(second)!.protected), last: null, packs: new Map(), holds: new Set() });
    for (const scope of [GROUP_SCOPE, ...this.projects.keys()]) if (this.reads(person, scope)) this.wrap(scope, dev, by);
    return dev;
  }
  /** What admitted a device, back to its person's admission: each admitting statement and the invite it answers. */
  admissionOf(device: DeviceId): Id[] {
    const out: Id[] = [];
    const seen = new Set<DeviceId>();
    let cur: DeviceId | null = device;
    while (cur !== null && !seen.has(cur)) {
      seen.add(cur);
      const dev: SimDevice = this.devices.get(cur)!;
      let next: DeviceId | null = null;
      for (const a of dev.admits) {
        const s = this.stmt(a);
        out.push(a);
        const invite = s.body.kind === 'add-device' || s.body.kind === 'add-owner-device' || s.body.kind === 'add-person' ? s.body.device.invite : undefined;
        if (invite) out.push(invite);
        if (s.body.kind === 'add-device') next = s.signer;
      }
      cur = next;
    }
    return out;
  }
  grantAdmin(person: Id): boolean {
    const by = this.ownerDevices()[0];
    const p = this.persons.get(person);
    if (!by || !p || p.removed || p.admin || person === this.owner) return false;
    // It adopts the person's active devices, their admissions and the person's, and every statement about the person.
    const about = this.statements.filter((s) => (s.body.kind === 'set-role' || s.body.kind === 'remove-project-member') && s.body.person === person).map((s) => s.id);
    const devices = p.devices.filter((d) => this.active(d));
    const adopts = [...new Set([...about, ...p.admission, ...devices.flatMap((d) => this.admissionOf(d))])];
    const g = this.sign(by, this.devices.get(by)!.admit, { kind: 'grant-admin', person, devices: Object.fromEntries(devices.map((d) => [d, this.devices.get(d)!.last])), adopts });
    p.admin = true;
    p.protected = true;
    p.adminGrant = g.id;
    for (const d of devices) this.devices.get(d)!.protected = true;
    return true;
  }
  revokeAdmin(person: Id): boolean {
    const by = this.ownerDevices()[0];
    const p = this.persons.get(person);
    if (!by || !p || !p.admin) return false;
    const under = this.devices.get(by)!.admit;
    this.sign(by, under, { kind: 'revoke-admin', grants: [p.adminGrant!], tips: Object.fromEntries(p.devices.map((d) => [d, this.devices.get(d)!.last])) });
    for (const d of p.devices) this.settle(by, d, under);
    p.admin = false;
    p.adminGrant = undefined;
    return true;
  }
  /** May `by` change something about `person`: the owner about anyone else, an administrator about the unprotected. */
  private over(by: DeviceId, person: Id): Id | null {
    const under = this.authority(by);
    if (!under || person === this.owner) return null;
    const p = this.persons.get(person);
    if (!p || p.removed) return null;
    if (this.isOwnerDevice(by)) return under;
    return p.protected || this.devices.get(by)!.person === person ? null : under;
  }
  setRole(by: DeviceId, person: Id, role: Role): boolean {
    const under = this.over(by, person);
    const p = this.persons.get(person);
    if (!under || !p || p.role === role) return false;
    const tips = Object.fromEntries(p.devices.map((d) => [d, Object.fromEntries(this.devices.get(d)!.packs)]));
    const s = this.sign(by, under, { kind: 'set-role', person, role, replaces: [...p.heads], tips });
    p.role = role;
    p.heads = [s.id];
    // A person who no longer writes no longer keeps an epoch current: the scopes they renewed are renewed (§5.2).
    if (role === 'reader') for (const [scope, w] of [...this.epochWriter]) if (this.devices.get(w)!.person === person) this.rekey(scope);
    return true;
  }
  removePerson(by: DeviceId, person: Id): boolean {
    const under = this.over(by, person);
    const p = this.persons.get(person);
    if (!under || !p) return false;
    const tips = Object.fromEntries(p.devices.map((d) => [d, this.tips(d)]));
    this.sign(by, under, { kind: 'remove-person', person, tips });
    for (const d of p.devices) this.settle(by, d, under);
    p.removed = true;
    for (const d of p.devices) this.devices.get(d)!.state = 'removed';
    for (const pr of this.projects.values()) pr.members.delete(person);
    this.rekeyAll();
    return true;
  }
  private mayRemove(by: DeviceId, device: DeviceId): Id | null {
    const d = this.devices.get(device);
    if (!d || d.state !== 'active' || device === by || this.isOwnerDevice(device)) return null;
    const under = this.authority(by);
    if (!under) return null;
    if (!this.isOwnerDevice(by) && (d.protected || this.devices.get(by)!.person === d.person)) return null;
    if (this.persons.get(d.person)!.removed) return null;
    return under;
  }
  removeDevice(by: DeviceId, device: DeviceId): boolean {
    const under = this.mayRemove(by, device);
    if (!under) return false;
    this.sign(by, under, { kind: 'remove-device', target: device, tips: this.tips(device) });
    this.settle(by, device, under);
    this.devices.get(device)!.state = 'removed';
    this.rekeyAll();
    return true;
  }
  /** A removal whose tips miss the device's last statement (the remover had not seen it): the window then offers to
   * accept what came after, and the remover does (R6-1-10, partial tips). */
  staleRemove(by: DeviceId, device: DeviceId): boolean {
    const under = this.mayRemove(by, device);
    if (!under) return false;
    const tips = this.tips(device);
    const d = this.devices.get(device)!;
    const tail = this.sign(device, d.admit, { kind: 'invite', invitation: `i${++this.n}`, person: d.person });
    this.sign(by, under, { kind: 'remove-device', target: device, tips });
    this.settle(by, device, under, [tail.id]);
    d.state = 'removed';
    this.rekeyAll();
    return true;
  }
  /** A device leaves; unless `confirm` is false, someone who may cut it confirms the leave at once (§3.5, R6-2-02). */
  leave(device: DeviceId, confirm = true): boolean {
    const d = this.devices.get(device);
    if (!d || !this.active(device)) return false;
    const ownerDevice = this.isOwnerDevice(device);
    if (ownerDevice && this.ownerDevices().length < 2) return false;
    const l = this.sign(device, null, { kind: 'leave', tips: this.tips(device) });
    d.state = 'left';
    const by = this.ownerDevices().find((x) => x !== device);
    if (by) {
      const under = this.devices.get(by)!.admit;
      if (confirm) this.sign(by, under, { kind: 'confirm-leave', target: device, leave: l.id });
      // An owner device's other branch would be accepted by the recovery key alone; the simulator never forks one.
      if (!ownerDevice) this.settle(by, device, under);
    }
    this.rekeyAll();
    return true;
  }
  /** A device restored from an older copy continues from an earlier statement: its chain forks (§14.2). */
  fork(device: DeviceId): boolean {
    const d = this.devices.get(device);
    if (!d || !this.active(device) || this.isOwnerDevice(device) || d.last === null) return false;
    const base = this.stmt(d.last).prev;
    if (base === null || this.stmt(base).signer !== device) return false;
    const s = this.raw(device, base, d.admit, { kind: 'invite', invitation: `i${++this.n}`, person: d.person });
    d.last = s.id;
    return true;
  }
  restrict(by: DeviceId): ScopeId | false {
    const under = this.authority(by);
    if (!under || !this.writes(this.devices.get(by)!.person)) return false;
    const person = this.devices.get(by)!.person;
    const project = this.sign(by, under, { kind: 'restrict-project' }).id;
    const add = this.sign(by, under, { kind: 'add-project-member', project, person });
    this.projects.set(project, { members: new Set([person]), adds: new Map([[person, [add.id]]]) });
    this.rekey(project);
    return project;
  }
  addMember(by: DeviceId, project: ScopeId, person: Id): boolean {
    const under = this.authority(by);
    const pr = this.projects.get(project);
    const p = this.persons.get(person);
    if (!under || !pr || !p || p.removed || pr.members.has(person)) return false;
    const add = this.sign(by, under, { kind: 'add-project-member', project, person });
    pr.members.add(person);
    pr.adds.set(person, [...(pr.adds.get(person) ?? []), add.id]);
    for (const d of p.devices) if (this.active(d)) this.wrap(project, d);
    return true;
  }
  removeMember(by: DeviceId, project: ScopeId, person: Id): boolean {
    const pr = this.projects.get(project);
    const p = this.persons.get(person);
    if (!pr || !p || !pr.members.has(person)) return false;
    const under = this.authority(by);
    if (!under || (!this.isOwnerDevice(by) && (p.protected || person === this.owner))) return false;
    const tips = Object.fromEntries(p.devices.map((d) => [d, this.devices.get(d)!.packs.get(project) ?? null]));
    this.sign(by, under, { kind: 'remove-project-member', project, person, ends: pr.adds.get(person) ?? [], tips });
    pr.members.delete(person);
    pr.adds.set(person, []);
    this.rekey(project);
    return true;
  }
  /** One operation on a record: an edit, or a deletion. It replaces the heads the writer sees. */
  write(device: DeviceId, scope: ScopeId, record: string, deleted = false): Id | false {
    const d = this.devices.get(device);
    if (!d || !this.active(device)) return false;
    const p = this.persons.get(d.person)!;
    if (!this.writes(p.id) || !this.reads(p.id, scope)) return false;
    const e = this.epochs.get(scope);
    if (!e || !d.holds.has(keyOf(scope, e))) return false;
    const under = p.role === 'owner' ? d.admit : p.heads[0]!;
    const key = `${scope}/${record}`;
    const op: Op = { record, body: { by: device, n: this.n + 1 }, replaces: [...(this.heads.get(key) ?? [])], ...(deleted ? { deleted: true } : {}) };
    const pack: Pack = { id: `p${++this.n}`, device, scope, epoch: e, prev: d.packs.get(scope) ?? null, under, ops: [op] };
    this.packs.push(pack);
    d.packs.set(scope, pack.id);
    this.heads.set(key, [`${pack.id}:0`]);
    return pack.id;
  }
  private rekeyAll(): void {
    for (const scope of [GROUP_SCOPE, ...this.projects.keys()]) this.rekey(scope);
  }
  /** The recovery key adds an owner device (§7.4). */
  recover(): DeviceId {
    const dev = this.newDeviceId();
    const s = this.raw(RECOVERY, this.statements.filter((x) => x.signer === RECOVERY).at(-1)?.id ?? null, null, { kind: 'add-owner-device', device: { device: dev } });
    this.persons.get(this.owner)!.devices.push(dev);
    this.devices.set(dev, { id: dev, person: this.owner, admit: s.id, admits: [s.id], state: 'active', protected: true, last: null, packs: new Map(), holds: new Set() });
    for (const scope of [GROUP_SCOPE, ...this.projects.keys()]) if (this.reads(this.owner, scope)) this.wrap(scope, dev);
    return dev;
  }
}

const byNumber = (a: string, b: string) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, ''));

/** A command of a generated history; indices pick among what exists at that moment. */
export type Cmd =
  | { t: 'addPerson'; by: number; role: Role; twice: boolean }
  | { t: 'addDevice'; person: number; twice: boolean }
  | { t: 'grantAdmin'; person: number }
  | { t: 'revokeAdmin'; person: number }
  | { t: 'setRole'; by: number; person: number; role: Role }
  | { t: 'removePerson'; by: number; person: number }
  | { t: 'removeDevice'; by: number; device: number }
  | { t: 'staleRemove'; by: number; device: number }
  | { t: 'leave'; device: number; confirm: boolean }
  | { t: 'fork'; device: number }
  | { t: 'write'; device: number; project: number; record: number; deleted: boolean }
  | { t: 'restrict'; by: number }
  | { t: 'addMember'; by: number; project: number; person: number }
  | { t: 'removeMember'; by: number; project: number; person: number }
  | { t: 'ownerDevice'; twice: boolean }
  | { t: 'recover' };

const pick = <T>(xs: readonly T[], i: number): T | undefined => (xs.length ? xs[i % xs.length] : undefined);

export function run(w: World, cmds: readonly Cmd[]): World {
  for (const c of cmds) {
    const actors = w.actors();
    const people = w.people();
    const devices = w.activeDevices();
    const projects = [...w.projects.keys()];
    switch (c.t) {
      case 'addPerson': { const by = pick(actors, c.by); if (by) w.addPerson(by, c.role, c.twice); break; }
      case 'addDevice': { const p = pick([w.owner, ...people], c.person); if (p) w.addDevice(p, c.twice); break; }
      case 'grantAdmin': { const p = pick(people, c.person); if (p) w.grantAdmin(p); break; }
      case 'revokeAdmin': { const p = pick(people, c.person); if (p) w.revokeAdmin(p); break; }
      case 'setRole': { const by = pick(actors, c.by); const p = pick(people, c.person); if (by && p) w.setRole(by, p, c.role); break; }
      case 'removePerson': { const by = pick(actors, c.by); const p = pick(people, c.person); if (by && p) w.removePerson(by, p); break; }
      case 'removeDevice': { const by = pick(actors, c.by); const d = pick(devices, c.device); if (by && d) w.removeDevice(by, d); break; }
      case 'staleRemove': { const by = pick(actors, c.by); const d = pick(devices, c.device); if (by && d) w.staleRemove(by, d); break; }
      case 'leave': { const d = pick(devices, c.device); if (d) w.leave(d, c.confirm); break; }
      case 'fork': { const d = pick(devices, c.device); if (d) w.fork(d); break; }
      case 'write': { const d = pick(devices, c.device); const scope = pick([GROUP_SCOPE, ...projects], c.project); if (d && scope) w.write(d, scope, `r${c.record % 4}`, c.deleted); break; }
      case 'restrict': { const by = pick(actors, c.by); if (by) w.restrict(by); break; }
      case 'addMember': { const by = pick(actors, c.by); const pr = pick(projects, c.project); const p = pick([w.owner, ...people], c.person); if (by && pr && p) w.addMember(by, pr, p); break; }
      case 'removeMember': { const by = pick(actors, c.by); const pr = pick(projects, c.project); const p = pick([w.owner, ...people], c.person); if (by && pr && p) w.removeMember(by, pr, p); break; }
      case 'ownerDevice': w.addDevice(w.owner, c.twice); break;
      case 'recover': w.recover(); break;
    }
  }
  return w;
}
