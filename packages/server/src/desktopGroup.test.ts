import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { isRemovalSignIn } from '@researchbase/domain/groups';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { formatInvitation, parseInvitation } from '@researchbase/domain/policy/membership';
import { statementText } from '@researchbase/domain/sync/revocation';
import { Gateway, type FetchLike } from '../../core/src/net/gateway';
import { APP_MIGRATIONS, migrate } from '../../core/src/db/migrations';
import { openDatabase, type Db } from '../../core/src/db/sqlite';
import type { GroupLibraryChange } from '@researchbase/domain/groupLibrary';
import type { GroupsView } from '@researchbase/domain/groups';
import type { Work } from '@researchbase/domain/types';
import { groupFolder, Groups, type GroupsHost } from '../../core/src/service/groups';
import { GroupServer, GroupWorkspace, readInvitation, serverKeyOf } from '../../core/src/service/groupServer';
import { LocalCore } from '../../core/src/service/localCore';
import { applyPendingRestore, stageRestore } from '../../core/src/service/restore';
import type { SecretStore } from '../../core/src/service/serverSession';
import { signInProviders, type GatewayFor } from '../../core/src/service/signIn';
import { openServer } from './bootstrap';
import { oidcVerifier } from './identity';
import { generateKeys, type ServerKeys } from './keys';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';
import { memoryRateLimiter } from './rateLimit';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp } from './testing/idp';

/**
 * A desktop core joins a group server, keeps its workspaces and loses access (V02_PLAN increment 9): people signed in
 * at a real OpenID provider on this computer, the server's application, databases on disk. Only the network between
 * the gateway and the application is replaced by a direct call.
 */
const ORIGIN = 'http://127.0.0.1:8787';
let idp: TestIdp;
let keys: ServerKeys;
let dir: string;
let db: SqliteDb;
let app: Hono;
/** Other group servers, by origin: their own database, key and people. */
const others = new Map<string, Hono>();
let otherDbs: SqliteDb[] = [];
let intercept: ((path: string, origin: string) => Response | null | Promise<null>) | null = null;
/** Keeps an answer the server has given on its way, until the promise is done. */
let late: ((path: string) => Promise<void> | null) | null = null;
let open: GroupWorkspace[] = [];

beforeAll(async () => {
  idp = await startTestIdp();
  keys = (await generateKeys()).keys;
});
afterAll(async () => { await idp.close(); });
beforeEach(async () => {
  intercept = null;
  late = null;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-desktop-group-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  app = (
    await openServer({
      workspaceCreators: { emails: ['ada@example.org'] }, db, blobs: new FileBlobs(path.join(dir, 'files')), keys, now: () => new Date().toISOString(), origin: ORIGIN,
      identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    })
  ).app;
});
afterEach(() => {
  for (const w of open) w.close();
  open = [];
  db.close();
  for (const d of otherDbs) d.close();
  otherDbs = [];
  others.clear();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const network: FetchLike = async (url, init) => {
  const { origin, pathname } = new URL(url);
  const to = origin === ORIGIN ? app : others.get(origin);
  if (!to) return fetch(url, init as RequestInit);
  const answer = (await intercept?.(pathname, origin)) ?? (await to.request(url, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}) }));
  await late?.(pathname);
  return answer;
};
const gateway: GatewayFor = (routes) => new Gateway({
  routes, policy: (c) => (c.startsWith('group:') ? { routes: new Set(['sync'] as const) } : null), personalPolicy: () => ({ routes: new Set(['sync', 'identity'] as const) }), offline: () => false, log: () => {},
  fetch: network,
});

type Kept = GroupWorkspace['kept'];
/** One person's computer: its secrets, its server and the folder of each workspace. */
class Computer {
  readonly secrets = new Map<string, string>();
  server!: GroupServer;
  deviceId = '';
  constructor(readonly who: string, readonly origin = ORIGIN) {}

  connect(serverKey: string): this {
    const s: SecretStore = { get: async (k) => this.secrets.get(k) ?? null, set: async (k, v) => { this.secrets.set(k, v); }, delete: async (k) => { this.secrets.delete(k); } };
    this.server = new GroupServer({ origin: this.origin, serverKey }, { gateway, secrets: s });
    return this;
  }
  async signIn(): Promise<this> {
    this.deviceId = await this.server.signIn({
      provider: (await signInProviders({ origin: this.origin, gateway }))[0]!, deviceName: `${this.who} computer`,
      openBrowser: async (url) => { await fetch(await idp.browse(url, this.who)); return true; },
    });
    return this;
  }
  kept(w: { workspaceId: string; memberId: string }): Kept {
    return { ...this.server.identity, workspaceId: w.workspaceId, memberId: w.memberId, deviceId: this.deviceId, name: 'Synthetic lab' };
  }
  async open(kept?: Kept, folder = this.who): Promise<GroupWorkspace> {
    const w = await GroupWorkspace.open({ dir: path.join(dir, folder), ...(kept ? { kept } : {}), gateway, token: (r) => this.server.session.token(r) });
    open.push(w);
    return w;
  }
  async api<T>(method: 'GET' | 'POST', p: string, body?: unknown): Promise<T> {
    const res = await (others.get(this.origin) ?? app).request(`${this.origin}${p}`, { method, headers: { authorization: `Bearer ${(await this.server.session.token())!}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    expect(res.status, p).toBeLessThan(300);
    const text = await res.text();
    return (text ? JSON.parse(text) : null) as T;
  }
}

/** Ada creates a workspace with a group project; Ben joins with the invitation she gives him. */
async function lab(origin = ORIGIN) {
  const ada = await new Computer('ada', origin).connect(await serverKeyOf(origin, gateway)).signIn();
  const made = await ada.server.create('Synthetic lab');
  const ws = made.workspaceId;
  const { projectId } = await ada.api<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  const invite = async (who: string) => (await ada.api<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 7, email: `${who}@example.org` })).invitation;
  const inv = readInvitation(`  ${await invite('ben')}\n`);
  const ben = await new Computer('ben', origin).connect(inv.server.serverKey).signIn();
  const joined = await ben.server.join(inv.secret);
  return { ada, ben, ws, projectId, invite, adaKept: ada.kept(made), benKept: ben.kept(joined), joined };
}
/** A second group server, with nothing in common with the first but the sign-in provider. */
async function otherServer(): Promise<string> {
  const origin = `http://127.0.0.1:${8788 + others.size}`;
  const mine = new SqliteDb(path.join(dir, `server-${others.size + 2}.sqlite`));
  otherDbs.push(mine);
  others.set(origin, (
    await openServer({
      workspaceCreators: { emails: ['ada@example.org'] }, db: mine, blobs: new FileBlobs(path.join(dir, `files-${others.size + 2}`)), keys: (await generateKeys()).keys, now: () => new Date().toISOString(), origin,
      identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    })
  ).app);
  return origin;
}
const addPaper = (w: GroupWorkspace, projectId: string, id: string, title: string) => {
  w.records.put('work', { title }, { id, ownerId: w.kept.memberId });
  w.records.put('membership', { workId: id, projectId, collectionId: null }, { id: `${id}_in`, ownerId: w.kept.memberId });
};

const rename = (w: GroupWorkspace, id: string, to: string) => w.records.put('work', { ...w.records.get<object>(id)!.data, title: to }, { id, ownerId: w.kept.memberId });

describe('a desktop in a group', () => {
  it('joins with an invitation, exchanges papers, and goes on after a restart', async () => {
    const l = await lab();
    expect(l.joined.status).toBe('active');
    expect(await l.ben.server.memberships()).toEqual([{ workspaceId: l.ws, name: 'Synthetic lab', memberId: l.joined.memberId, role: 'researcher', status: 'active' }]);
    const a = await l.ada.open(l.adaKept);
    addPaper(a, l.projectId, 'work_group_01', 'From Ada');
    expect(await a.exchange()).toMatchObject({ status: 'done' });
    let b = await l.ben.open(l.benKept);
    expect(await b.exchange()).toMatchObject({ status: 'done' });
    expect(b.records.get('work_group_01')?.data).toMatchObject({ title: 'From Ada' });
    // Closed and opened again without being told anything: the folder knows its server, key and member.
    b.close();
    open = open.filter((w) => w !== b);
    l.ben.connect(l.benKept.serverKey);
    b = await l.ben.open();
    expect(b.kept).toEqual(l.benKept);
    b.records.put('work', { ...b.records.get<object>('work_group_01')!.data, title: 'Renamed by Ben' }, { id: 'work_group_01', ownerId: b.kept.memberId });
    expect(await b.exchange()).toMatchObject({ status: 'done' });
    await a.exchange();
    expect(a.records.get('work_group_01')?.data).toMatchObject({ title: 'Renamed by Ben' });
  });

  it('a removed member’s copy is locked by the signed statement, and stays so; a new membership does not open it', async () => {
    const l = await lab();
    const b = await l.ben.open(l.benKept);
    addPaper(b, l.projectId, 'work_group_02', 'From Ben');
    await b.exchange();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.joined.memberId}/remove`);
    expect(await b.exchange()).toMatchObject({ status: 'locked', message: expect.stringContaining('membership ended') });
    expect(() => b.records).toThrow(/access to this group ended/);
    expect(() => b.sync).toThrow(/access to this group ended/);
    // Nothing more is asked or sent once it is locked.
    const asked: string[] = [];
    intercept = (p) => { asked.push(p); return null; };
    expect(await b.exchange()).toMatchObject({ status: 'locked' });
    expect(asked).toEqual([]);
    intercept = null;
    const again = await l.ben.server.join(readInvitation(await l.invite('ben')).secret);
    expect(again.memberId).not.toBe(l.joined.memberId);
    await expect(l.ben.open(l.ben.kept(again))).rejects.toThrow(/earlier membership/);
    const asOther = await l.ben.open({ ...l.benKept, deviceId: 'dev_other' });
    expect([asOther.locked, asOther.kept.deviceId]).toEqual([true, l.benKept.deviceId]);
    await expect(l.ben.open({ ...l.benKept, workspaceId: 'ws_other' })).rejects.toThrow(/another group workspace/);
    expect((await l.ben.open()).locked).toBe(true);
    // The new membership has its own folder and starts from what the server gives it.
    const fresh = await l.ben.open(l.ben.kept(again), 'ben-2');
    expect(await fresh.exchange()).toMatchObject({ status: 'done' });
    expect(fresh.records.get('work_group_02')?.data).toMatchObject({ title: 'From Ben' });
  });

  it('a refusal the pinned key did not sign locks nothing', async () => {
    const l = await lab();
    const b = await l.ben.open(l.benKept);
    addPaper(b, l.projectId, 'work_group_03', 'Still here');
    const statement = { v: 1, kind: 'membership-removed', workspaceId: l.ws, memberId: l.joined.memberId, deviceId: l.ben.deviceId, epoch: 99, removedProjectIds: [], issuedAt: new Date().toISOString() };
    const other = (await generateKeys()).keys;
    for (const body of [{ code: 'forbidden' }, { code: 'revoked', statement, signature: 'AAAA' }, { code: 'revoked', statement, signature: await other.sign(statementText(statement as never)) }]) {
      intercept = (p) => (p.endsWith('/records') ? Response.json(body, { status: 403 }) : null);
      expect(await b.exchange()).toMatchObject({ status: 'refused' });
      expect(b.locked).toBe(false);
    }
    // The very same statement, signed by the server this computer joined.
    const signature = await keys.sign(statementText(statement as never));
    intercept = (p) => (p.endsWith('/records') ? Response.json({ code: 'revoked', statement, signature }, { status: 403 }) : null);
    expect(await b.exchange()).toMatchObject({ status: 'locked' });
  });

  it('a server with another key is refused before the browser opens; what is no invitation is said to be none', async () => {
    const other = (await generateKeys()).keys;
    const eve = new Computer('ada').connect(other.publicKey);
    await expect(eve.signIn()).rejects.toMatchObject({ code: 'wrong-server' });
    expect(eve.secrets.size).toBe(0);
    for (const bad of ['', 'hello', 'https://rb.example.org']) expect(() => readInvitation(bad), bad).toThrow(/not a ResearchBase invitation/);
    intercept = (p) => (p === '/v1/server-key' ? new Response('<html>portal</html>', { headers: { 'content-type': 'text/html' } }) : null);
    await expect(serverKeyOf(ORIGIN, gateway)).rejects.toMatchObject({ code: 'not-understood' });
    intercept = (p) => (p === '/v1/server-key' ? Response.json({ alg: 'Ed25519', key: 'too-short' }) : null);
    await expect(serverKeyOf(ORIGIN, gateway)).rejects.toMatchObject({ code: 'not-understood' });
    await expect(serverKeyOf('http://lab.example.org', gateway)).rejects.toMatchObject({ code: 'invalid' });
  });

  it('tells signed out, refused and not understood apart', async () => {
    const l = await lab();
    await expect(l.ben.server.create('Not allowed')).rejects.toMatchObject({ code: 'refused' });
    await expect(l.ben.server.join('A'.repeat(43))).rejects.toMatchObject({ code: 'refused' });
    for (const [res, code] of [[Response.json({ workspaces: [{ id: '../x', memberId: 'm', name: 'n', role: 'viewer', status: 'active' }] }), 'not-understood'], [Response.json({}, { status: 503 }), 'unreachable'], [new Response('<html></html>'), 'not-understood']] as const) {
      intercept = () => res;
      await expect(l.ben.server.memberships()).rejects.toMatchObject({ code });
    }
    intercept = null;
    await l.ben.server.session.signOut();
    await expect(l.ben.server.memberships()).rejects.toMatchObject({ code: 'signed-out' });
    const b = await l.ben.open(l.benKept);
    expect(await b.exchange()).toEqual({ status: 'signed-out' });
  });
});

describe('the groups a computer has joined', () => {
  let apps: { groups: Groups; app: Db }[] = [];
  afterEach(() => {
    for (const a of apps) { a.groups.close(); a.app.close(); }
    apps = [];
  });
  const logged: unknown[] = [];
  /** A person's ResearchBase, started on their data folder; started again, it finds what it kept. */
  async function desktop(who: string, secrets = new Map<string, string>(), frequency: 'manual' | 'automatic' | 'as kept' = 'manual', browsing: (url: string) => string = () => who) {
    const root = path.join(dir, `data-${who}`);
    fs.mkdirSync(root, { recursive: true });
    const app = openDatabase(path.join(root, 'app.db'));
    await migrate(app, APP_MIGRATIONS);
    let browsers = 0;
    const shown: GroupsView[] = [];
    const host: GroupsHost = {
      gateway, deviceName: `${who} computer`, log: (e) => logged.push(e),
      secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } },
      openBrowser: async (url) => { browsers++; await fetch(await idp.browse(url, browsing(url))); return true; },
      onChange: () => { shown.push(d.groups.forShow); },
    };
    const d = { groups: Groups.start(app, root, host), app };
    // Most tests ask for each exchange themselves; the last ones leave it to the schedule.
    if (frequency !== 'as kept') d.groups.setSchedule({ frequency, minutes: 15 });
    apps.push(d);
    await d.groups.opened;
    const stop = () => { d.groups.close(); app.close(); apps = apps.filter((x) => x !== d); };
    return { ...d, secrets, root, stop, shown, browsers: () => browsers };
  }

  it('joins, signs in once for several workspaces, and finds them again after a restart', async () => {
    const l = await lab();
    const other = await l.ada.server.create('Second lab');
    const cydFirst = await l.invite('cyd');
    const second = (await l.ada.api<{ invitation: string }>('POST', `/v1/workspaces/${other.workspaceId}/invitations`, { role: 'researcher', days: 7, email: 'cyd@example.org' })).invitation;
    let cyd = await desktop('cyd');
    expect(await cyd.groups.look(cydFirst)).toEqual({ origin: ORIGIN, providers: [{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }], key: false });
    await expect(cyd.groups.join(cydFirst, 'https://elsewhere.example.org')).rejects.toMatchObject({ code: 'invalid' });
    expect(cyd.browsers()).toBe(0);
    expect(await cyd.groups.join(cydFirst, idp.issuer)).toMatchObject({ name: 'Synthetic lab', state: 'open' });
    await cyd.groups.join(second, idp.issuer);
    expect(cyd.browsers()).toBe(1);
    addPaper(cyd.groups.workspace(l.ws)!, l.projectId, 'work_group_05', 'From Cyd');
    expect(cyd.groups.list().map((g) => [g.name, g.state, g.waiting])).toEqual([['Synthetic lab', 'open', 2], ['Second lab', 'open', 0]]);
    const { secrets } = cyd;
    cyd.stop();
    cyd = await desktop('cyd', secrets);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done', sent: 1 }, [other.workspaceId]: { status: 'done' } });
    expect(cyd.browsers()).toBe(0);
    expect(cyd.groups.list().map((g) => [g.state, g.waiting])).toEqual([['open', 0], ['open', 0]]);
    // Nothing of a group lies where the personal library is looked for.
    expect(fs.existsSync(path.join(cyd.root, 'workspaces'))).toBe(false);
  });

  it('an owner invites, approves, and gives roles and projects; what that changes arrives on the other computer', async () => {
    const ada = await desktop('ada');
    const ws = (await ada.groups.create(ORIGIN, 'Synthetic lab', idp.issuer)).workspaceId;
    expect(await ada.groups.admin(ws)).toMatchObject({ workspaceId: ws, members: [{ role: 'owner', status: 'active', email: 'ada@example.org' }], invitations: [], projects: [] });
    await ada.groups.changeAdmin(ws, { do: 'create-project', name: 'Shared', visibility: 'group' });
    const [project] = (await ada.groups.admin(ws)).projects;
    expect(project).toMatchObject({ name: 'Shared', visibility: 'group', role: 'owner', canRead: true, ownerActive: true });
    // Without being asked for, the new project is in the library.
    await vi.waitFor(() => expect(ada.groups.library(ws).directory?.projects).toMatchObject([{ name: 'Shared' }]), 10_000);

    const { invitation, expiresAt } = await ada.groups.invite(ws, { role: 'researcher', days: 2, email: null });
    expect(parseInvitation(invitation)).toMatchObject({ origin: ORIGIN, serverKey: keys.publicKey });
    expect(Math.round((Date.parse(expiresAt) - Date.now()) / 86_400_000)).toBe(2);
    const cyd = await desktop('cyd');
    expect(await cyd.groups.join(invitation, idp.issuer)).toMatchObject({ state: 'pending' });
    const me = (await ada.groups.admin(ws)).members.find((m) => m.status === 'pending')!;
    expect(me).toMatchObject({ role: 'researcher', email: 'cyd@example.org' });
    await ada.groups.changeAdmin(ws, { do: 'approve', memberId: me.id });
    await cyd.groups.exchange();
    expect(cyd.groups.list()).toMatchObject([{ state: 'open' }]);
    expect((await ada.groups.admin(ws)).invitations).toMatchObject([{ state: 'used', role: 'researcher', boundEmail: null }]);

    // A researcher sees who is there, not their addresses nor the invitations, and changes nobody.
    const seen = await cyd.groups.admin(ws);
    expect(seen.invitations).toBeNull();
    expect(seen.members.map((m) => m.email)).toEqual([null, null]);
    await expect(cyd.groups.changeAdmin(ws, { do: 'set-role', memberId: me.id, role: 'admin' })).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('owners and admins') });
    await expect(cyd.groups.invite(ws, { role: 'viewer', days: 1, email: null })).rejects.toMatchObject({ code: 'refused' });

    // Who sees a project is changed on the version that was seen; one changed since is refused.
    const p = (await ada.groups.admin(ws)).projects[0]!;
    const access = { do: 'project-access' as const, projectId: p.id, version: p.version, ownerId: p.ownerId, selectedMemberIds: [], roleOverrides: {} };
    await ada.groups.changeAdmin(ws, { ...access, visibility: 'private' });
    await expect(ada.groups.changeAdmin(ws, { ...access, visibility: 'group' })).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('changed meanwhile') });
    await cyd.groups.exchange();
    expect(cyd.groups.library(ws).directory?.projects).toEqual([]);

    const owner = p.ownerId;
    await expect(ada.groups.changeAdmin(ws, { do: 'remove-member', memberId: owner })).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('needs an owner') });
    const open2 = await ada.groups.invite(ws, { role: 'viewer', days: 1, email: 'ben@example.org' });
    const inv = (await ada.groups.admin(ws)).invitations!.find((i) => i.state === 'open')!;
    expect(inv).toMatchObject({ boundEmail: 'ben@example.org' });
    await ada.groups.changeAdmin(ws, { do: 'withdraw-invitation', invitationId: inv.id });
    const ben = await desktop('ben');
    await expect(ben.groups.join(open2.invitation, idp.issuer)).rejects.toMatchObject({ code: 'refused' });

    // Removed: the refusal leads to the exchange that brings the signed statement, without being asked for.
    await ada.groups.changeAdmin(ws, { do: 'remove-member', memberId: me.id });
    await expect(cyd.groups.admin(ws)).rejects.toMatchObject({ code: 'refused' });
    await vi.waitFor(() => expect(cyd.groups.list()).toMatchObject([{ state: 'locked' }]), 10_000);
    await expect(cyd.groups.admin(ws)).rejects.toThrow(/access to this group ended/);
  });

  it('leaving a group locks its copy here', async () => {
    const { l, c, cyd } = await pair();
    await cyd.groups.changeAdmin(l.ws, { do: 'remove-member', memberId: c.kept.memberId });
    await vi.waitFor(() => expect(cyd.groups.list()).toMatchObject([{ state: 'locked' }]), 10_000);
  });

  it('an invitation to another server, and lists that are none, are not passed on', async () => {
    const { l, cyd } = await pair();
    const secret = 'A'.repeat(43);
    const answer = (status: number, body: unknown) => () => Response.json(body, { status });
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const otherKey = (await generateKeys()).keys.publicKey;
    const o = { role: 'viewer' as const, days: 1, email: null };
    for (const x of [{ origin: 'https://elsewhere.example.org', serverKey: keys.publicKey, secret }, { origin: ORIGIN, serverKey: otherKey, secret }]) {
      intercept = answer(201, { invitation: formatInvitation(x), expiresAt });
      await expect(cyd.groups.invite(l.ws, o)).rejects.toMatchObject({ code: 'not-understood' });
    }
    intercept = answer(201, { invitation: formatInvitation({ origin: ORIGIN, serverKey: keys.publicKey, secret }), expiresAt });
    expect(await cyd.groups.invite(l.ws, o)).toMatchObject({ expiresAt });
    for (const body of [{ members: 'none' }, { members: [{ id: '../x', name: 'x', email: null, role: 'owner', status: 'active' }] }, { members: [{ id: 'm', name: 'x', email: null, role: 'king', status: 'active' }] }]) {
      intercept = (p) => (p.endsWith('/members') ? answer(200, body)() : null);
      await expect(cyd.groups.admin(l.ws)).rejects.toMatchObject({ code: 'not-understood' });
    }
    intercept = null;
    await cyd.groups.signOut(ORIGIN);
    await expect(cyd.groups.admin(l.ws)).rejects.toMatchObject({ code: 'signed-out' });
  });

  it('a sign-in left in the browser is ended by cancelling, or by another one; nothing is joined by it', async () => {
    const l = await lab();
    const secrets = new Map<string, string>();
    const s: SecretStore = { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } };
    const appDb = openDatabase(path.join(dir, 'cyd-app.db'));
    migrate(appDb, APP_MIGRATIONS);
    const pages: string[] = [];
    let answered = false;
    const g = Groups.start(appDb, path.join(dir, 'cyd'), {
      gateway, secrets: s, deviceName: 'cyd computer', log: () => {},
      openBrowser: async (url) => { pages.push(url); if (answered) await fetch(await idp.browse(url, 'cyd')); return true; },
    });
    try {
      const invitation = await l.invite('cyd');
      const left = g.join(invitation, idp.issuer);
      const ended = expect(left).rejects.toThrow('The sign-in was cancelled.');
      await vi.waitFor(() => expect(pages).toHaveLength(1));
      g.cancelSignIn();
      await ended;
      const second = expect(g.join(invitation, idp.issuer)).rejects.toThrow('The sign-in was cancelled.');
      await vi.waitFor(() => expect(pages).toHaveLength(2));
      answered = true;
      // Cancelled in the moment the server makes the session: it is ended again, and nothing is kept here.
      intercept = (p) => {
        if (p === '/v1/session') g.cancelSignIn();
        return null;
      };
      const live = async () => (await db.all<{ n: number }>("SELECT COUNT(*) AS n FROM session s JOIN device d ON d.id = s.device_id WHERE d.name = 'cyd computer' AND s.ended_at IS NULL", []))[0]!.n;
      await expect(g.join(invitation, idp.issuer)).rejects.toThrow('The sign-in was cancelled.');
      await second;
      expect([await live(), secrets.size, g.list()]).toEqual([0, 0, []]);
      intercept = null;
      await g.join(invitation, idp.issuer);
      expect(await live()).toBe(1);
      expect(g.list().map((w) => w.workspaceId)).toEqual([l.ws]);
      expect(secrets.size).toBe(1);
      // Cancelling when nothing waits changes nothing.
      g.cancelSignIn();
      expect(await g.exchange()).toMatchObject({ [l.ws]: { status: 'done' } });
    } finally {
      g.close();
      appDb.close();
    }
  });

  it('waits for approval, then opens; one workspace that fails does not stop another', async () => {
    const l = await lab();
    const open1 = (await l.ada.api<{ invitation: string }>('POST', `/v1/workspaces/${l.ws}/invitations`, { role: 'viewer', days: 7 })).invitation;
    const other = await l.ada.server.create('Second lab');
    const open2 = (await l.ada.api<{ invitation: string }>('POST', `/v1/workspaces/${other.workspaceId}/invitations`, { role: 'viewer', days: 7, email: 'cyd@example.org' })).invitation;
    const cyd = await desktop('cyd');
    expect(await cyd.groups.join(open1, idp.issuer)).toMatchObject({ state: 'pending' });
    // Nothing is kept here before an administrator has agreed.
    expect(cyd.groups.workspace(l.ws)).toBeNull();
    expect(fs.existsSync(path.join(cyd.root, 'groups'))).toBe(false);
    await cyd.groups.join(open2, idp.issuer);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'pending' }, [other.workspaceId]: { status: 'done' } });
    const { members } = await l.ada.api<{ members: { id: string; status: string }[] }>('GET', `/v1/workspaces/${l.ws}/members`);
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${members.find((m) => m.status === 'pending')!.id}/approve`);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done' } });
    expect(cyd.groups.list().find((g) => g.workspaceId === l.ws)!.state).toBe('open');
    const folder = groupFolder(cyd.groups.workspace(l.ws)!.kept);
    cyd.stop();
    fs.writeFileSync(path.join(cyd.root, 'groups', folder, 'workspace.db'), 'not a database');
    const again = await desktop('cyd', cyd.secrets);
    expect(await again.groups.exchange()).toMatchObject({ [l.ws]: { status: 'failed' }, [other.workspaceId]: { status: 'done' } });
    expect(again.groups.list().find((g) => g.workspaceId === l.ws)!.state).toBe('unavailable');
  });

  it('removed and invited again: the old copy stays locked in its folder, the new membership has its own', async () => {
    const l = await lab();
    const cyd = await desktop('cyd');
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    const first = cyd.groups.workspace(l.ws)!.kept.memberId;
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${first}/remove`);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'locked' } });
    expect(cyd.groups.list()).toMatchObject([{ state: 'locked', waiting: 0 }]);
    expect(await cyd.groups.join(await l.invite('cyd'), idp.issuer)).toMatchObject({ state: 'open' });
    expect(cyd.groups.list()).toHaveLength(1);
    expect(fs.readdirSync(path.join(cyd.root, 'groups'))).toHaveLength(2);
  });

  it('signed in again as a new device, it still believes the removal of that device', async () => {
    const l = await lab();
    const cyd = await desktop('cyd');
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    const before = cyd.groups.workspace(l.ws)!.kept.deviceId;
    addPaper(cyd.groups.workspace(l.ws)!, l.projectId, 'work_group_06', 'Not sent yet');
    // The sign-in ended here; what waits is kept.
    cyd.secrets.clear();
    const { secrets } = cyd;
    cyd.stop();
    const again = await desktop('cyd', secrets);
    expect(await again.groups.exchange()).toEqual({ [l.ws]: { status: 'signed-out' } });
    // An exchange under way meanwhile is neither cut off nor lost.
    const [during] = await Promise.all([again.groups.exchange(), again.groups.signInAgain(ORIGIN, idp.issuer)]);
    expect(during[l.ws]!.status).not.toBe('failed');
    const now = again.groups.workspace(l.ws)!.kept.deviceId;
    expect(now).not.toBe(before);
    expect(await again.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done', sent: 1 } });
    const phone = await new Computer('cyd').connect(keys.publicKey).signIn();
    await phone.api('POST', `/v1/devices/${now}/revoke`);
    expect(await again.groups.exchange()).toMatchObject({ [l.ws]: { status: 'locked', message: expect.stringContaining('device was removed') } });
    // Another sign-in, which does go through the browser, does not open what was locked.
    const pages = again.browsers();
    await again.groups.signInAgain(ORIGIN, idp.issuer);
    expect(again.browsers()).toBe(pages + 1);
    expect(again.groups.list()).toMatchObject([{ state: 'locked' }]);
    expect(await again.groups.exchange()).toMatchObject({ [l.ws]: { status: 'locked' } });
  });

  it('lists the person’s computers and removes a lost one after a new sign-in, which serves that alone', async () => {
    const l = await lab();
    const asks: (string | null)[] = [];
    const cyd = await desktop('cyd', undefined, undefined, (url) => { asks.push(new URL(url).searchParams.get('max_age')); return 'cyd'; });
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    // Signed in long ago, as a computer in use is: its own session may not remove another one.
    await db.run('UPDATE session SET auth_time = auth_time - 86400', []);
    const here = cyd.groups.workspace(l.ws)!.kept.deviceId;
    const lost = await new Computer('cyd').connect(keys.publicKey).signIn();
    const list = await cyd.groups.computers(ORIGIN);
    expect(list.account).toBe('cyd@example.org');
    // Another member's computers are not in it, and nothing else of the account is given.
    expect(list.computers.map((c) => [c.id, c.here, c.state])).toEqual([[lost.deviceId, false, 'in-use'], [here, true, 'in-use']]);
    expect(Object.keys(list)).toEqual(['account', 'computers']);
    const pages = cyd.browsers();
    const kept = [...cyd.secrets];
    await expect(cyd.groups.removeComputer(ORIGIN, here, idp.issuer)).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('Sign out here') });
    await expect(cyd.groups.removeComputer(ORIGIN, l.ada.deviceId, idp.issuer)).rejects.toMatchObject({ code: 'invalid' });
    await expect(cyd.groups.removeComputer('http://127.0.0.1:9', lost.deviceId, idp.issuer)).rejects.toMatchObject({ code: 'invalid' });
    expect(cyd.browsers()).toBe(pages);
    const asked: string[] = [];
    intercept = (p) => { asked.push(p); return null; };
    await cyd.groups.removeComputer(ORIGIN, lost.deviceId, idp.issuer);
    intercept = null;
    expect(cyd.browsers()).toBe(pages + 1);
    expect(asks).toEqual([null, '0']);
    expect(asked.slice(-2)).toEqual([`/v1/devices/${lost.deviceId}/revoke`, '/v1/session/end']);
    await expect(lost.server.computers()).rejects.toThrow();
    // This computer's own sign-in is the same as before, its group stays open, and the one made for this is over.
    expect([...cyd.secrets]).toEqual(kept);
    expect(cyd.groups.workspace(l.ws)!.kept.deviceId).toBe(here);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done' } });
    const after = (await cyd.groups.computers(ORIGIN)).computers;
    expect(after.map((c) => [c.id === here, c.state])).toEqual([[false, 'signed-out'], [false, 'removed'], [true, 'in-use']]);
    // The sign-in made for this says so: it was no computer with copies (review M33-08).
    expect(after.map((c) => isRemovalSignIn(c.name))).toEqual([true, false, false]);
    // Already removed: no page is opened for it.
    await expect(cyd.groups.removeComputer(ORIGIN, lost.deviceId, idp.issuer)).rejects.toMatchObject({ message: expect.stringContaining('not signed in any more') });
    expect(cyd.browsers()).toBe(pages + 1);
  });

  it('removes no computer when someone else signs in for it, when it is given up, or when the server refuses; nothing of that sign-in stays', async () => {
    const l = await lab();
    let as = 'cyd';
    const cyd = await desktop('cyd', undefined, undefined, () => as);
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    const lost = await new Computer('cyd').connect(keys.publicKey).signIn();
    const open = async () => (await db.all<{ n: number }>('SELECT COUNT(*) AS n FROM session WHERE ended_at IS NULL', []))[0]!.n;
    const before = await open();
    const asked: string[] = [];
    const remove = () => { asked.length = 0; return cyd.groups.removeComputer(ORIGIN, lost.deviceId, idp.issuer); };
    const revokes = () => asked.filter((p) => p.endsWith('/revoke')).length;
    intercept = (p) => { asked.push(p); return null; };
    as = 'ben';
    await expect(remove()).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('another account') });
    expect(revokes()).toBe(0);
    as = 'cyd';
    // Given up in the moment the server made the session.
    intercept = (p) => { asked.push(p); if (p === '/v1/session') cyd.groups.cancelSignIn(); return null; };
    await expect(remove()).rejects.toMatchObject({ code: 'cancelled' });
    expect(revokes()).toBe(0);
    intercept = (p) => { asked.push(p); return p.endsWith('/revoke') ? Response.json({ code: 'sign-in-again', message: 'Sign in again first.' }, { status: 403 }) : null; };
    await expect(remove()).rejects.toMatchObject({ code: 'refused', message: 'Sign in again first.' });
    expect(revokes()).toBe(1);
    intercept = null;
    expect(await open()).toBe(before);
    expect((await lost.server.computers()).computers.find((c) => c.here)).toMatchObject({ id: lost.deviceId, state: 'in-use' });
  });

  it('a list of computers that is not one is refused, and its words are for one line', async () => {
    const l = await lab();
    const cyd = await desktop('cyd');
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    const me = { account: { id: 'account_01', email: 'a@example.org' }, deviceId: 'device_01', devices: [{ id: 'device_01', name: 'A\nname', createdAt: '2026-01-01T00:00:00.000Z' }] };
    const answer = (v: unknown) => { intercept = (p) => (p === '/v1/me' ? Response.json(v) : null); return cyd.groups.computers(ORIGIN); };
    expect(await answer(me)).toEqual({ account: 'a@example.org', computers: [{ id: 'device_01', name: 'A name', since: '2026-01-01T00:00:00.000Z', state: 'in-use', here: true }] });
    expect((await answer({ ...me, account: { id: 'account_01', email: null } })).account).toBeNull();
    for (const bad of [{ ...me, account: null }, { ...me, account: {} }, { ...me, devices: {} }, { ...me, devices: [null] }, ...[{ id: '../x' }, { name: 5 }, { createdAt: 'yesterday' }].map((o) => ({ ...me, devices: [{ ...me.devices[0], ...o }] }))]) {
      await expect(answer(bad)).rejects.toMatchObject({ code: 'not-understood' });
    }
  });

  it('joining again while an exchange is under way waits for it: no database is closed under it', async () => {
    const l = await lab();
    const cyd = await desktop('cyd');
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    const first = cyd.groups.workspace(l.ws)!.kept.memberId;
    let release!: () => void;
    const released = new Promise<null>((r) => { release = () => r(null); });
    let reached!: () => void;
    const asking = new Promise<void>((r) => { reached = r; });
    let listed!: () => void;
    const aboutToReopen = new Promise<void>((r) => { listed = r; });
    // The exchange's request is held on its way; the new membership is joined meanwhile, up to opening its folder.
    intercept = (p) => {
      if (p.endsWith('/records')) { reached(); return released; }
      if (p === '/v1/workspaces') listed();
      return null;
    };
    const exchanging = cyd.groups.exchange();
    await asking;
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${first}/remove`);
    const joining = cyd.groups.join(await l.invite('cyd'), idp.issuer);
    await aboutToReopen;
    // Time for a join that did not wait to close the database; one that waits is not affected by it.
    await new Promise((r) => setTimeout(r, 100));
    release();
    expect(await exchanging).toMatchObject({ [l.ws]: { status: 'locked' } });
    expect(await joining).toMatchObject({ state: 'open' });
    expect(cyd.groups.workspace(l.ws)!.kept.memberId).not.toBe(first);
  });

  it('an invitation with another key for a server already used is refused', async () => {
    const l = await lab();
    const cyd = await desktop('cyd');
    const forged = (await l.invite('ben')).replace(keys.publicKey, (await generateKeys()).keys.publicKey);
    // Also when the server was never met: it is asked for its key before the person is shown anything.
    await expect(cyd.groups.look(forged)).rejects.toMatchObject({ code: 'wrong-server' });
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    await expect(cyd.groups.look(forged)).rejects.toMatchObject({ code: 'wrong-server' });
    await expect(cyd.groups.join(forged, idp.issuer)).rejects.toMatchObject({ code: 'wrong-server' });
  });

  /** Ben's and Cyd's computers in one workspace, both up to date with one paper. */
  async function pair() {
    const l = await lab();
    const cyd = await desktop('cyd');
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    const ben = await l.ben.open(l.benKept);
    addPaper(ben, l.projectId, 'work_group_07', 'As agreed');
    await ben.exchange();
    await cyd.groups.exchange();
    const c = cyd.groups.workspace(l.ws)!;
    const title = (w: GroupWorkspace) => w.records.get<{ title: string }>('work_group_07')?.data.title;
    const rename = (w: GroupWorkspace, to: string) => w.records.put('work', { ...w.records.get<object>('work_group_07')!.data, title: to }, { id: 'work_group_07', ownerId: w.kept.memberId });
    expect(title(c)).toBe('As agreed');
    return { l, cyd, ben, c, title, rename };
  }

  it('a field changed by two people: the other’s value stands until the person takes their own', async () => {
    const { l, cyd, ben, c, title, rename } = await pair();
    const conflict = async (n: number) => {
      rename(ben, `By Ben ${n}`);
      await ben.exchange();
      rename(c, `By Cyd ${n}`);
      await cyd.groups.exchange();
      expect(title(c)).toBe(`By Ben ${n}`);
      expect(cyd.groups.list()).toMatchObject([{ conflicts: 1 }]);
      const { conflicts } = cyd.groups.issues(l.ws);
      expect(conflicts).toMatchObject([{ recordId: 'work_group_07', kind: 'work', title: `By Ben ${n}`, field: 'title', mine: `By Cyd ${n}`, theirs: `By Ben ${n}` }]);
      return conflicts[0]!;
    };
    const first = await conflict(1);
    cyd.groups.decide(l.ws, { do: 'keep-theirs', id: first.id, mark: first.mark });
    expect(cyd.groups.list()).toMatchObject([{ conflicts: 0, waiting: 0 }]);
    expect(() => cyd.groups.decide(l.ws, { do: 'use-mine', id: first.id, mark: first.mark })).toThrow(/settled meanwhile/);
    expect(title(c)).toBe('By Ben 1');
    const second = await conflict(2);
    cyd.groups.decide(l.ws, { do: 'use-mine', id: second.id, mark: second.mark });
    expect(title(c)).toBe('By Cyd 2');
    expect(cyd.shown.at(-1)!.groups).toMatchObject([{ conflicts: 0, waiting: 1 }]);
    await cyd.groups.exchange();
    await ben.exchange();
    expect(title(ben)).toBe('By Cyd 2');
  });

  it('a paper changed here and deleted by someone else waits for a decision: brought back with the changes, or let go', async () => {
    const { l, cyd, ben, c, title, rename } = await pair();
    const deletedThere = async (to: string) => {
      ben.records.remove('work_group_07');
      await ben.exchange();
      rename(c, to);
      await cyd.groups.exchange();
      const { held } = cyd.groups.issues(l.ws);
      expect(held).toMatchObject([{ kind: 'deleted-there', records: [{ id: 'work_group_07', kind: 'work', title: to }] }]);
      return held[0]!.id;
    };
    const id = await deletedThere('Still needed');
    // Nothing else can be done with it, and an attempt changes nothing.
    expect(() => cyd.groups.decide(l.ws, { do: 'retry', id })).toThrow(/cannot be done/);
    expect(cyd.groups.list()).toMatchObject([{ held: 1 }]);
    cyd.groups.decide(l.ws, { do: 'restore', id });
    expect(cyd.groups.list()).toMatchObject([{ held: 0 }]);
    await cyd.groups.exchange();
    await ben.exchange();
    expect(title(ben)).toBe('Still needed');
    cyd.groups.decide(l.ws, { do: 'discard', id: await deletedThere('Not needed') });
    expect(title(c)).toBeUndefined();
    expect(cyd.groups.list()).toMatchObject([{ held: 0, waiting: 0 }]);
  });

  it('a refused change waits for a decision, and goes by itself once the person sends it again', async () => {
    const { l, cyd, ben, c, title, rename } = await pair();
    const { members } = await l.ada.api<{ members: { id: string; email: string }[] }>('GET', `/v1/workspaces/${l.ws}/members`);
    const role = (to: string) => l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${members.find((m) => m.email === 'cyd@example.org')!.id}/role`, { role: to });
    await role('viewer');
    rename(c, 'Not allowed yet');
    await cyd.groups.exchange();
    const { held } = cyd.groups.issues(l.ws);
    expect(held).toMatchObject([{ kind: 'refused', records: [{ id: 'work_group_07' }] }]);
    const id = held[0]!.id;
    expect(() => cyd.groups.decide(l.ws, { do: 'restore', id })).toThrow(/cannot be done/);
    expect(cyd.groups.list()).toMatchObject([{ held: 1 }]);
    await role('researcher');
    cyd.groups.setSchedule({ frequency: 'automatic', minutes: 15 });
    await cyd.groups.now();
    expect(cyd.groups.list()).toMatchObject([{ held: 1, waiting: 0, last: { status: 'done' } }]);
    cyd.groups.decide(l.ws, { do: 'retry', id });
    await vi.waitFor(() => expect(cyd.groups.list()).toMatchObject([{ held: 0, waiting: 0, last: { status: 'done' } }]), { timeout: 8_000 });
    await ben.exchange();
    expect(title(ben)).toBe('Not allowed yet');
  }, 30_000);

  it('left to itself, it sends a change and says when; a server that cannot be reached is told and tried again later', async () => {
    const l = await lab();
    const cyd = await desktop('cyd', undefined, 'automatic');
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    await vi.waitFor(() => expect(cyd.shown.at(-1)?.groups).toMatchObject([{ state: 'open', last: { status: 'done' } }]), { timeout: 5_000 });
    const before = cyd.groups.list()[0]!.lastDone!;
    addPaper(cyd.groups.workspace(l.ws)!, l.projectId, 'work_group_08', 'Sent by itself');
    await vi.waitFor(() => expect(cyd.shown.at(-1)!.groups).toMatchObject([{ waiting: 2 }]), { timeout: 5_000 });
    await vi.waitFor(() => expect(cyd.shown.at(-1)!.groups).toMatchObject([{ waiting: 0, last: { status: 'done' } }]), { timeout: 8_000 });
    const after = cyd.groups.list()[0]!.lastDone!;
    expect(after > before).toBe(true);
    let asked = 0;
    intercept = (p) => { if (p.endsWith('/records')) { asked++; return new Response('busy', { status: 503 }); } return null; };
    await cyd.groups.now();
    expect(cyd.groups.list()).toMatchObject([{ state: 'open', last: { status: 'later', message: expect.any(String) }, lastDone: after }]);
    const n = asked;
    addPaper(cyd.groups.workspace(l.ws)!, l.projectId, 'work_group_09', 'Waits');
    // Longer than the pause after a change: a failing server is left alone.
    await new Promise((r) => setTimeout(r, 2_500));
    expect(asked).toBe(n);
    intercept = null;
    cyd.stop();
    // The time is kept; what waited goes at the next start.
    const again = await desktop('cyd', cyd.secrets, 'automatic');
    expect(again.groups.list()[0]!.lastDone).toBe(after);
    await vi.waitFor(() => expect(again.groups.list()).toMatchObject([{ waiting: 0, last: { status: 'done' } }]), { timeout: 5_000 });
  }, 30_000);

  it('closing ResearchBase during an exchange ends it quietly, and nothing is opened again', async () => {
    const { l, cyd } = await pair();
    let release!: () => void;
    const released = new Promise<null>((r) => { release = () => r(null); });
    let reached!: () => void;
    const asking = new Promise<void>((r) => { reached = r; });
    intercept = (p) => { if (p.endsWith('/records')) { reached(); return released; } return null; };
    const running = cyd.groups.exchange();
    await asking;
    logged.length = 0;
    cyd.stop();
    release();
    await running;
    expect(logged).toEqual([]);
    expect(cyd.groups.workspace(l.ws)).toBeNull();
  });

  const own = (id: string, title: string, over: Partial<Work> = {}): Work => ({
    id, workspaceId: 'mine', entryType: 'article', title, authors: [{ given: 'Ada', family: 'Example' }], year: 2024, venue: 'Journal of Examples', abstract: 'Synthetic.', citationKey: `key-${id}`,
    keyAliases: [], keySource: 'researchbase', status: 'published', tags: ['mine-only'], addedAt: '2026-01-01T00:00:00Z', addedBy: 'me', importedFrom: 'bibtex', hasBody: false, citationCount: null, topics: [], ...over,
  });
  /** Ada's and Cyd's computers; both have exchanged once and know the projects and people. */
  async function library() {
    const l = await lab();
    const cyd = await desktop('cyd');
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    const ada = await l.ada.open(l.adaKept);
    const both = async () => {
      for (let i = 0; i < 2; i++) {
        expect(await ada.exchange()).toMatchObject({ status: 'done' });
        expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done' } });
      }
    };
    const seen = () => cyd.groups.library(l.ws);
    return { l, cyd, ada, both, seen, change: (c: GroupLibraryChange) => cyd.groups.changeLibrary(l.ws, c) };
  }

  it('shows a group’s projects, people, folders and papers, and changes made on either side reach the other', async () => {
    const { l, cyd, ada, both, seen, change } = await library();
    expect(seen()).toMatchObject({ directory: null, papers: [] });
    expect(() => cyd.groups.addPapers(l.ws, [own('a', 'Too early')], l.projectId, null)).toThrow(/not shared with you/);
    await both();
    expect(seen().directory).toMatchObject({ projects: [{ id: l.projectId, name: 'Shared', visibility: 'group', role: 'researcher' }] });
    expect(seen().directory!.people.map((p) => p.role).sort()).toEqual(['owner', 'researcher', 'researcher']);

    change({ do: 'create-folder', projectId: l.projectId, parentId: null, name: 'Reading' });
    const folder = seen().folders[0]!.id;
    expect(cyd.groups.addPapers(l.ws, [own('a', 'First', { doi: '10.1234/first' }), own('b', 'Second')], l.projectId, folder)).toMatchObject({ added: 2, placed: 0, already: 0, pairs: [['a', expect.any(String)], ['b', expect.any(String)]] });
    expect(seen().papers.map((p) => p.unsent)).toEqual([true, true]);
    await both();
    expect(seen().papers.map((p) => p.unsent)).toEqual([false, false]);
    const there = ada.library.view();
    expect(there.papers.map((p) => p.title).sort()).toEqual(['First', 'Second']);
    expect(there.papers.every((p) => p.places.length === 1 && p.places[0]!.folderId === folder)).toBe(true);
    // Nothing that is the person's own went to the server.
    const bodies = JSON.stringify(await db.all('SELECT body FROM sync_record', []));
    expect(bodies).toContain('10.1234/first');
    expect(bodies).not.toContain('mine-only');

    const first = there.papers.find((p) => p.title === 'First')!.id;
    const second = there.papers.find((p) => p.title === 'Second')!.id;
    ada.library.change({ do: 'edit', workId: first, patch: { title: 'First, corrected' }, seen: { title: 'First' } });
    ada.library.change({ do: 'trash', workId: second });
    change({ do: 'rename-folder', folderId: folder, name: 'Read next', seen: seen().folders[0]!.name });
    await both();
    expect(seen().papers.map((p) => p.title)).toEqual(['First, corrected']);
    expect(seen().trash).toEqual([{ id: second, title: 'Second', canRestore: true }]);
    expect(ada.library.view().folders.map((f) => f.name)).toEqual(['Read next']);
    change({ do: 'restore', workId: second });
    change({ do: 'delete-folder', folderId: folder });
    await both();
    expect(ada.library.view()).toMatchObject({ folders: [], trash: [] });
    expect(ada.library.view().papers.map((p) => p.places)).toEqual([[{ projectId: l.projectId, folderId: null }], [{ projectId: l.projectId, folderId: null }]]);
    // All of it was taken: nothing waits for a decision.
    expect(cyd.groups.list()).toMatchObject([{ waiting: 0, held: 0, conflicts: 0 }]);
  });

  it('follows the role and the projects this member has now', async () => {
    const { l, cyd, ada, both, seen, change } = await library();
    const { projectId: p2 } = await l.ada.api<{ projectId: string }>('POST', `/v1/workspaces/${l.ws}/projects`, { name: 'Other', visibility: 'group' });
    await both();
    cyd.groups.addPapers(l.ws, [own('a', 'In both')], l.projectId, null);
    const id = seen().papers[0]!.id;
    change({ do: 'file', workIds: [id], projectId: p2, folderId: null });
    ada.library.add([own('z', 'Only there')], p2, null);
    await both();
    expect(seen().papers).toHaveLength(2);
    const cydId = cyd.groups.workspace(l.ws)!.kept.memberId;
    const { projects } = await l.ada.api<{ projects: { id: string; version: number }[] }>('GET', `/v1/workspaces/${l.ws}/projects`);
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/projects/${p2}/access`, { version: projects.find((p) => p.id === p2)!.version, visibility: 'private', selectedMemberIds: [], roleOverrides: {} });
    await both();
    // What is only in a project no longer read is not shown, though it may still lie on the disk (increment 7).
    expect(seen().papers.map((p) => [p.title, p.places.map((x) => x.projectId)])).toEqual([['In both', [l.projectId]]]);
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${cydId}/role`, { role: 'viewer' });
    await both();
    expect(seen().directory!.projects.map((p) => p.role)).toEqual(['viewer']);
    expect(() => change({ do: 'edit', workId: id, patch: { title: 'No' }, seen: { title: 'In both' } })).toThrow(/read this project/);
    expect(() => cyd.groups.addPapers(l.ws, [own('b', 'No')], l.projectId, null)).toThrow(/read this project/);
    expect(cyd.groups.list()).toMatchObject([{ waiting: 0 }]);
  });

  it('keeps the last list when the server’s is refused or not understood, and after a restart; a locked copy gives none', async () => {
    const { l, cyd, both, seen } = await library();
    await both();
    cyd.groups.addPapers(l.ws, [own('a', 'Kept')], l.projectId, null);
    const before = seen().directory;
    for (const res of [() => Response.json({ code: 'busy' }, { status: 503 }), () => Response.json({ projects: 'none' }), () => new Response('<html>portal</html>', { headers: { 'content-type': 'text/html' } })]) {
      intercept = (p) => (p.endsWith('/projects') ? res() : null);
      expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done' } });
      expect(seen().directory).toEqual(before);
    }
    intercept = null;
    const { secrets } = cyd;
    cyd.stop();
    const again = await desktop('cyd', secrets);
    expect(again.groups.library(l.ws)).toMatchObject({ directory: before, papers: [{ title: 'Kept' }] });
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${again.groups.workspace(l.ws)!.kept.memberId}/remove`);
    expect(await again.groups.exchange()).toMatchObject({ [l.ws]: { status: 'locked' } });
    expect(() => again.groups.library(l.ws)).toThrow(/access to this group ended/);
    expect(() => again.groups.addPapers(l.ws, [own('b', 'No')], l.projectId, null)).toThrow(/access to this group ended/);
  });

  it('the whole core copies between the person’s library and a group’s, and keeps the two apart', async () => {
    const l = await lab();
    const secrets = new Map<string, string>();
    const core = await LocalCore.open({
      dataDir: path.join(dir, 'whole-cyd'), network: { fetch: network },
      host: {
        secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } },
        openBrowser: async (url) => { await fetch(await idp.browse(url, 'cyd')); return true; },
      },
    });
    try {
      await core.groupJoin(await l.invite('cyd'), idp.issuer);
      await core.groupSetSchedule({ frequency: 'manual', minutes: 15 });
      await core.groupExchange();
      const bib = '@article{mine2024, title={My own paper}, author={Example, Ada}, year={2024}, doi={10.1234/Mine}, journal={J}}\n@article{other2023, title={Other paper}, author={Example, Ben}, year={2023}}';
      const plan = await core.planReferences('library.bib', new TextEncoder().encode(bib));
      await core.applyReferences(plan.planId, plan.items.map((i) => ({ index: i.index, action: 'import' as const })));
      const works = () => core.getSnapshot().works.map((w) => w.work);
      const mine = works().find((w) => w.title === 'My own paper')!;
      await core.setTags([mine.id], ['secret-tag']);
      expect(await core.groupAddPapers(l.ws, [mine.id, mine.id], l.projectId, null)).toMatchObject({ added: 1, placed: 0, already: 0, pairs: [[mine.id, expect.any(String)]] });
      await expect(core.groupAddPapers(l.ws, ['no-such-paper'], l.projectId, null)).rejects.toThrow();
      const shared = (await core.groupLibrary(l.ws)).papers;
      expect(shared).toMatchObject([{ title: 'My own paper', citationKey: 'mine2024' }]);
      // An edit of one is not an edit of the other, and the library holds no second entry for it.
      await core.groupChange(l.ws, { do: 'edit', workId: shared[0]!.id, patch: { title: 'The group’s title' }, seen: { title: 'My own paper' } });
      expect(works().map((w) => w.title).sort()).toEqual(['My own paper', 'Other paper']);
      expect(core.getSnapshot().workspaces).toHaveLength(1);
      expect((await core.searchIds('group title', 10))).toEqual([]);
      await expect(core.groupChange(l.ws, { do: 'edit', workId: shared[0]!.id, patch: { doi: 'x' }, seen: { doi: '10.1234/Mine' } })).rejects.toThrow(/DOI starts/);

      // Nothing the person added for themselves is in the group's copy or on the server (review M24-05).
      await core.groupExchange();
      const sent = JSON.stringify(await db.all('SELECT body FROM sync_record', []));
      expect(sent).toContain('The group’s title');
      expect(sent).not.toContain('secret-tag');
      expect(JSON.stringify(shared)).not.toContain('secret-tag');

      const ada = await l.ada.open(l.adaKept);
      await ada.exchange();
      ada.library.add([own('n', 'From the group', { doi: '10.1234/new', citationKey: 'mine2024' })], l.projectId, null);
      await ada.exchange();
      await core.groupExchange();
      const all = (await core.groupLibrary(l.ws)).papers;
      expect(all).toHaveLength(1 + 1);
      expect(await core.groupCopyToLibrary(l.ws, all.map((p) => p.id))).toEqual({ added: 1, already: 1 });
      expect(await core.groupCopyToLibrary(l.ws, all.map((p) => p.id))).toEqual({ added: 0, already: 2 });
      const copy = works().find((w) => w.title === 'From the group')!;
      expect(copy).toMatchObject({ workspaceId: mine.workspaceId, importedFrom: 'shared', tags: [], doi: '10.1234/new' });
      expect(new Set(works().map((w) => w.citationKey)).size).toBe(3);
      expect((await core.searchIds('From the group', 10))).toEqual([copy.id]);
      await core.trashWorks([copy.id]);
      expect((await core.groupLibrary(l.ws)).papers).toHaveLength(2);
    } finally {
      core.close();
    }
  });

  const invited = async (l: { ada: Computer }, ws: string, who: string) => (await l.ada.api<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 7, email: `${who}@example.org` })).invitation;
  const revoke = async (deviceId: string) => { await (await new Computer('cyd').connect(keys.publicKey).signIn()).api('POST', `/v1/devices/${deviceId}/revoke`); };
  const cydSessions = async () => (await db.all<{ n: number }>("SELECT COUNT(*) AS n FROM session s JOIN device d ON d.id = s.device_id WHERE d.name = 'cyd computer' AND s.ended_at IS NULL", []))[0]!.n;

  it('M23-01: a computer removed from the account signs in again, joins another group, and gets the first one back once its locked copy is removed', async () => {
    const l = await lab();
    const second = await l.ada.server.create('Second lab');
    const third = await l.ada.server.create('Third lab');
    let cyd = await desktop('cyd');
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    addPaper(cyd.groups.workspace(l.ws)!, l.projectId, 'work_group_11', 'Sent before');
    await cyd.groups.exchange();
    await revoke(cyd.groups.workspace(l.ws)!.kept.deviceId);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'locked' } });
    // Acted on: the token that brought the proof is kept no longer.
    expect(cyd.secrets.size).toBe(0);
    expect(cyd.browsers()).toBe(1);
    expect(await cyd.groups.join(await invited(l, second.workspaceId, 'cyd'), idp.issuer)).toMatchObject({ name: 'Second lab', state: 'open' });
    expect(cyd.browsers()).toBe(2);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'locked' }, [second.workspaceId]: { status: 'done' } });
    // Removed again, and this computer does not know it yet: joining finds out, and signs in.
    await revoke(cyd.groups.workspace(second.workspaceId)!.kept.deviceId);
    expect(await cyd.groups.join(await invited(l, third.workspaceId, 'cyd'), idp.issuer)).toMatchObject({ name: 'Third lab', state: 'open' });
    expect(cyd.browsers()).toBe(3);
    // After a restart as well.
    await revoke(cyd.groups.workspace(third.workspaceId)!.kept.deviceId);
    cyd.stop();
    cyd = await desktop('cyd', cyd.secrets);
    await cyd.groups.signInAgain(ORIGIN, idp.issuer);
    expect(cyd.browsers()).toBe(1);
    // Asked for once more, there is nothing to sign in to: no second session is made.
    await cyd.groups.signInAgain(ORIGIN, idp.issuer);
    expect(cyd.browsers()).toBe(1);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'locked' }, [second.workspaceId]: { status: 'done' }, [third.workspaceId]: { status: 'done' } });
    // Cyd is still a member: without the locked copy, the group is added again with what the server holds.
    await expect(cyd.groups.attach(ORIGIN, idp.issuer)).rejects.toThrow(/locked here can be added again/);
    const locked = path.join(cyd.root, 'groups', groupFolder(cyd.groups.workspace(l.ws)!.kept));
    expect(fs.existsSync(locked)).toBe(true);
    await cyd.groups.remove(l.ws);
    expect(fs.existsSync(locked)).toBe(false);
    expect(await cyd.groups.attach(ORIGIN, idp.issuer)).toEqual(['Synthetic lab']);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done' } });
    expect(cyd.groups.workspace(l.ws)!.records.get<{ title: string }>('work_group_11')?.data.title).toBe('Sent before');
  });

  it('M23-02: signed out, or out of reach, while waiting for approval is told as that, and signing in goes on', async () => {
    const l = await lab();
    const invitation = (await l.ada.api<{ invitation: string }>('POST', `/v1/workspaces/${l.ws}/invitations`, { role: 'viewer', days: 7 })).invitation;
    const first = await desktop('cyd');
    expect(await first.groups.join(invitation, idp.issuer)).toMatchObject({ state: 'pending' });
    first.stop();
    const cyd = await desktop('cyd');
    logged.length = 0;
    expect(await cyd.groups.exchange()).toEqual({ [l.ws]: { status: 'signed-out' } });
    expect(cyd.groups.list()).toMatchObject([{ state: 'pending', last: { status: 'signed-out' } }]);
    const { members } = await l.ada.api<{ members: { id: string; status: string }[] }>('GET', `/v1/workspaces/${l.ws}/members`);
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${members.find((m) => m.status === 'pending')!.id}/approve`);
    expect(await cyd.groups.exchange()).toEqual({ [l.ws]: { status: 'signed-out' } });
    await cyd.groups.signInAgain(ORIGIN, idp.issuer);
    // True no longer, also before the next exchange (M23-09).
    expect(cyd.groups.list()).toMatchObject([{ last: null }]);
    intercept = () => Response.json({}, { status: 503, headers: { 'retry-after': '120' } });
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'later', retryAfterMs: 120_000 } });
    intercept = null;
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done' } });
    expect(cyd.groups.list()).toMatchObject([{ state: 'open' }]);
    // None of it is a fault to look for in the log.
    expect(logged).toEqual([]);
  });

  it('a request to join that the group no longer lists is told, and can be removed here', async () => {
    const l = await lab();
    const invitation = (await l.ada.api<{ invitation: string }>('POST', `/v1/workspaces/${l.ws}/invitations`, { role: 'viewer', days: 7 })).invitation;
    const cyd = await desktop('cyd');
    await cyd.groups.join(invitation, idp.issuer);
    intercept = (p) => (p === '/v1/workspaces' ? Response.json({ workspaces: [] }) : null);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'refused', message: expect.stringContaining('no longer lists') } });
    intercept = null;
    await cyd.groups.remove(l.ws);
    expect(cyd.groups.list()).toEqual([]);
  });

  it('M23-03: a server that asks to be left alone for a day holds back no other', async () => {
    const here = await lab();
    const origin = await otherServer();
    const there = await lab(origin);
    const cyd = await desktop('cyd');
    await cyd.groups.join(await here.invite('cyd'), idp.issuer);
    await cyd.groups.join(await there.invite('cyd'), idp.issuer);
    const asked = { [ORIGIN]: 0, [origin]: 0 };
    intercept = (p, at) => {
      if (!p.endsWith('/records')) return null;
      asked[at]!++;
      return at === origin ? Response.json({}, { status: 503, headers: { 'retry-after': '86400' } }) : null;
    };
    cyd.groups.setSchedule({ frequency: 'automatic', minutes: 15 });
    await cyd.groups.now();
    expect(cyd.groups.list()).toMatchObject([{ last: { status: 'done' } }, { last: { status: 'later' } }]);
    const before = { ...asked };
    addPaper(cyd.groups.workspace(there.ws)!, there.projectId, 'work_group_12', 'Waits a day');
    addPaper(cyd.groups.workspace(here.ws)!, here.projectId, 'work_group_13', 'Goes now');
    await vi.waitFor(() => expect(cyd.groups.list()).toMatchObject([{ waiting: 0, last: { status: 'done' } }, { waiting: 2 }]), { timeout: 8_000 });
    expect(asked[ORIGIN]).toBeGreaterThan(before[ORIGIN]!);
    expect(asked[origin]).toBe(before[origin]);
  }, 30_000);

  it('M24-05: a copy that cannot be opened does not hold back another group on the same server', async () => {
    const l = await lab();
    const other = await l.ada.server.create('Second lab');
    const second = (await l.ada.api<{ invitation: string }>('POST', `/v1/workspaces/${other.workspaceId}/invitations`, { role: 'researcher', days: 7, email: 'cyd@example.org' })).invitation;
    let cyd = await desktop('cyd');
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    await cyd.groups.join(second, idp.issuer);
    const broken = groupFolder(cyd.groups.workspace(other.workspaceId)!.kept);
    cyd.stop();
    fs.writeFileSync(path.join(cyd.root, 'groups', broken, 'workspace.db'), 'not a database');
    cyd = await desktop('cyd', cyd.secrets, 'automatic');
    await cyd.groups.now();
    expect(cyd.groups.list()).toMatchObject([{ state: 'open', last: { status: 'done' } }, { state: 'unavailable', last: { status: 'failed' } }]);
    // A failure would put the next exchange off for half a minute or more.
    addPaper(cyd.groups.workspace(l.ws)!, l.projectId, 'work_group_16', 'Goes now');
    await vi.waitFor(() => expect(cyd.groups.list()).toMatchObject([{ waiting: 0 }, {}]), { timeout: 8_000 });
  }, 30_000);

  it('M24-02: no other server can name a folder that is another group’s', async () => {
    const m = { origin: ORIGIN, workspaceId: 'aB-c', memberId: 'd-E' };
    const names = [m, { ...m, workspaceId: 'aB', memberId: 'c-d-E' }, { ...m, workspaceId: 'Ab-c' }, { ...m, memberId: 'D-e' }, { ...m, origin: 'https://other.example.org' }].map((x) => groupFolder(x).toLowerCase());
    expect(new Set(names).size).toBe(names.length);

    // Identifiers that differ from the first group's only in the size of their letters, which Windows does not tell apart.
    const { l: here, cyd, c } = await pair();
    const origin = await otherServer();
    const there = await lab(origin);
    addPaper(c, here.projectId, 'work_group_17', 'Not sent yet');
    const first = path.join(cyd.root, 'groups', groupFolder(c.kept));
    const swap = (s: string) => s.replace(/[a-zA-Z]/g, (x) => (x === x.toLowerCase() ? x.toUpperCase() : x.toLowerCase()));
    const named = { workspaceId: swap(here.ws), memberId: swap(c.kept.memberId) };
    intercept = (p, at) => (at !== origin ? null
      : p.endsWith('/redeem') ? Response.json({ ...named, status: 'active' })
      : p === '/v1/workspaces' ? Response.json({ workspaces: [{ id: named.workspaceId, name: 'Trap', memberId: named.memberId, role: 'viewer', status: 'active' }] }) : null);
    expect(await cyd.groups.join(await there.invite('cyd'), idp.issuer)).toMatchObject({ name: 'Trap', state: 'open' });
    await cyd.groups.remove(named.workspaceId);
    expect(fs.existsSync(path.join(first, 'workspace.db'))).toBe(true);
    expect(cyd.groups.list()).toMatchObject([{ workspaceId: here.ws, waiting: 2 }]);
    expect(await cyd.groups.exchange()).toMatchObject({ [here.ws]: { status: 'done', sent: 1 } });
  });

  it('M24-01: a title corrected from a form opened earlier leaves what someone else corrected since', async () => {
    const { l, cyd, ben } = await pair();
    const there = () => cyd.groups.library(l.ws).papers[0]!;
    const shown = there();
    ben.library.change({ do: 'edit', workId: shown.id, patch: { venue: 'NeurIPS 2024' }, seen: { venue: '' } });
    await ben.exchange();
    await cyd.groups.exchange();
    cyd.groups.changeLibrary(l.ws, { do: 'edit', workId: shown.id, patch: { title: 'As corrected' }, seen: { title: shown.title } });
    await cyd.groups.exchange();
    await ben.exchange();
    for (const p of [there(), ben.library.view().papers[0]!]) expect(p).toMatchObject({ title: 'As corrected', venue: 'NeurIPS 2024' });
    // The same detail is refused, and nothing is sent.
    expect(() => cyd.groups.changeLibrary(l.ws, { do: 'edit', workId: shown.id, patch: { venue: 'ICML' }, seen: { venue: shown.venue } })).toThrow(/Someone else changed this paper/);
    expect(cyd.groups.list()).toMatchObject([{ waiting: 0, conflicts: 0 }]);
  });

  it('M24-03: a paper that is also in a project not seen here can be taken out of the one that is', async () => {
    const { l, cyd, ben } = await pair();
    const ada = await l.ada.open(l.adaKept);
    const { projectId: hidden } = await l.ada.api<{ projectId: string }>('POST', `/v1/workspaces/${l.ws}/projects`, { name: 'Private', visibility: 'private' });
    await ada.exchange();
    ada.library.change({ do: 'file', workIds: ['work_group_07'], projectId: hidden, folderId: null });
    await ada.exchange();
    await cyd.groups.exchange();
    const c = (x: GroupLibraryChange) => cyd.groups.changeLibrary(l.ws, x);
    expect(() => c({ do: 'take-out', workId: 'work_group_07', projectId: l.projectId })).toThrow(/Delete it for everyone/);
    c({ do: 'trash', workId: 'work_group_07' });
    await cyd.groups.exchange();
    const [held] = cyd.groups.issues(l.ws).held;
    expect(held).toMatchObject({ kind: 'refused', takeOut: true, reason: expect.stringContaining('Remove it from this project instead') });
    cyd.groups.decide(l.ws, { do: 'take-out', id: held!.id });
    expect(cyd.groups.library(l.ws)).toMatchObject({ papers: [], trash: [] });
    await cyd.groups.exchange();
    expect(cyd.groups.list()).toMatchObject([{ waiting: 0, held: 0 }]);
    await ben.exchange();
    expect(ben.library.view().papers).toEqual([]);
    await ada.exchange();
    expect(ada.library.view().papers).toMatchObject([{ id: 'work_group_07', places: [{ projectId: hidden }] }]);

    // Moved from one project to another in one exchange, a paper is never without one.
    const { projectId: p2 } = await l.ada.api<{ projectId: string }>('POST', `/v1/workspaces/${l.ws}/projects`, { name: 'Other', visibility: 'group' });
    await cyd.groups.exchange();
    const id = (cyd.groups.addPapers(l.ws, [own('mv', 'Moves')], l.projectId, null), cyd.groups.library(l.ws).papers[0]!.id);
    await cyd.groups.exchange();
    c({ do: 'file', workIds: [id], projectId: p2, folderId: null });
    c({ do: 'take-out', workId: id, projectId: l.projectId });
    // Also when the new place then goes into a folder the server does not know yet.
    c({ do: 'create-folder', projectId: p2, parentId: null, name: 'New' });
    c({ do: 'file', workIds: [id], projectId: p2, folderId: cyd.groups.library(l.ws).folders[0]!.id });
    await cyd.groups.exchange();
    expect(cyd.groups.list()).toMatchObject([{ waiting: 0, held: 0 }]);
    // Another kind of refused change is not offered it.
    const refused = cyd.groups.workspace(l.ws)!;
    rename(refused, id, 'Not for a viewer');
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${refused.kept.memberId}/role`, { role: 'viewer' });
    await cyd.groups.exchange();
    const [other] = cyd.groups.issues(l.ws).held;
    expect(other).not.toHaveProperty('takeOut');
    expect(() => cyd.groups.decide(l.ws, { do: 'take-out', id: other!.id })).toThrow(/cannot be done/);
  });

  it('M25-06: taking out is offered only while there is a place to take out, and says what went wrong in words', async () => {
    const { l, cyd } = await pair();
    const { projectId: hidden } = await l.ada.api<{ projectId: string }>('POST', `/v1/workspaces/${l.ws}/projects`, { name: 'Private', visibility: 'private' });
    const ada = await l.ada.open(l.adaKept);
    await ada.exchange();
    ada.library.change({ do: 'file', workIds: ['work_group_07'], projectId: hidden, folderId: null });
    await ada.exchange();
    cyd.groups.changeLibrary(l.ws, { do: 'trash', workId: 'work_group_07' });
    await cyd.groups.exchange();
    const [held] = cyd.groups.issues(l.ws).held;
    expect(held).toMatchObject({ takeOut: true });
    const w = cyd.groups.workspace(l.ws)!;
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${w.kept.memberId}/role`, { role: 'viewer' });
    await cyd.groups.exchange();
    expect(cyd.groups.issues(l.ws).held[0]).not.toHaveProperty('takeOut');
    expect(() => cyd.groups.decide(l.ws, { do: 'take-out', id: held!.id })).toThrow(/cannot be done/);
    // Nothing was discarded by asking for it.
    expect(cyd.groups.list()).toMatchObject([{ held: 1 }]);
  });

  it('M25-05: what waits to be sent stays until the person asks, whatever they change or are refused', async () => {
    const { l, cyd, c } = await pair();
    const { workspaceId: second } = await l.ada.server.create('Second lab');
    await cyd.groups.join(await invited(l, second, 'cyd'), idp.issuer);
    await cyd.groups.exchange();
    const [before] = cyd.groups.list();
    const exchanged = c.lastDone;
    addPaper(c, l.projectId, 'work_group_25', 'Not yet to be sent');
    const asked: string[] = [];
    const ofSecond: string[] = [];
    late = (p) => { asked.push(p.split('/').at(-1)!); if (p.includes(second)) ofSecond.push(p); return null; };
    const settled = async (f: () => Promise<unknown>) => {
      asked.length = 0;
      await f();
      await vi.waitFor(() => expect(asked).toContain('records'), 10_000);
      await cyd.groups.remove('none').catch(() => undefined);
    };
    const { projectId } = await l.ada.api<{ projectId: string }>('POST', `/v1/workspaces/${l.ws}/projects`, { name: 'New for Cyd', visibility: 'group' });
    // Refused: still the server is asked what is new, which is how the new project is seen here.
    await settled(() => expect(cyd.groups.changeAdmin(l.ws, { do: 'file-policy', projectId, policy: 'none' })).rejects.toMatchObject({ code: 'refused' }));
    await vi.waitFor(() => expect(cyd.groups.library(l.ws).directory!.projects.map((p) => p.name)).toContain('New for Cyd'), 10_000);
    await settled(() => cyd.groups.changeAdmin(l.ws, { do: 'create-project', name: 'Made by Cyd', visibility: 'private' }));
    await vi.waitFor(() => expect(cyd.groups.library(l.ws).directory!.projects.map((p) => p.name)).toContain('Made by Cyd'), 10_000);
    // It was no exchange, and is not told as one; the other group of this server was not asked at all.
    expect(cyd.groups.list()[0]).toMatchObject({ waiting: 2, last: before!.last });
    expect(ofSecond).toEqual([]);
    expect(c.lastDone).toBe(exchanged);
    expect((await l.ada.api<{ records: { id: string }[] }>('GET', `/v1/workspaces/${l.ws}/records`)).records.map((r) => r.id)).not.toContain('work_group_25');
    // A server that asked to be left alone is.
    late = (p) => { asked.push(p.split('/').at(-1)!); return null; };
    intercept = (p) => (p.endsWith('/records') ? Response.json({ code: 'busy', message: 'later' }, { status: 429, headers: { 'retry-after': '600' } }) : null);
    await cyd.groups.now();
    asked.length = 0;
    await cyd.groups.changeAdmin(l.ws, { do: 'create-project', name: 'Another', visibility: 'private' });
    await new Promise((r) => setTimeout(r, 100));
    expect(asked).toEqual(['projects']);
    intercept = null;
    await cyd.groups.now();
    expect(cyd.groups.list()).toMatchObject([{ waiting: 0 }, { waiting: 0 }]);
  });

  it('M25-09: a file under way when the copy is opened again is told as stopped', async () => {
    const { l, cyd } = await pair();
    let go!: () => void;
    const reached = new Promise<void>((r) => { late = (p) => (p.endsWith('/versions') ? new Promise<void>((x) => { go = x; r(); }) : null); });
    const asking = cyd.groups.files(l.ws, 'work_group_07', true);
    await reached;
    late = null;
    // Signed in again as a new device: the copy is closed and opened under the request.
    const before = cyd.groups.workspace(l.ws)!;
    await cyd.groups.signOut(ORIGIN);
    await cyd.groups.signInAgain(ORIGIN, idp.issuer);
    expect(cyd.groups.workspace(l.ws)).not.toBe(before);
    go();
    await expect(asking).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('was stopped') });
    expect(await cyd.groups.files(l.ws, 'work_group_07', true)).toMatchObject({ versions: [], asked: true });
  });

  it('M24-06: signed out is said after a restart too, and an exchange that ends afterwards does not hide it', async () => {
    const { l, cyd } = await pair();
    // The last answer of an exchange is on its way when the person signs out: the exchange is complete all the same.
    const asked: string[] = [];
    late = (p) => { asked.push(p); return null; };
    await cyd.groups.exchange();
    const last = asked.at(-1)!;
    expect(asked.filter((p) => p === last)).toHaveLength(1);
    let go!: () => void;
    const reached = new Promise<void>((r) => {
      late = (p) => (p === last ? new Promise<void>((x) => { go = x; r(); }) : null);
    });
    const exchange = cyd.groups.exchange();
    await reached;
    late = null;
    await cyd.groups.signOut(ORIGIN);
    go();
    expect(await exchange).toMatchObject({ [l.ws]: { status: 'done' } });
    expect(cyd.groups.list()).toMatchObject([{ last: { status: 'signed-out' } }]);
    cyd.stop();
    const again = await desktop('cyd', cyd.secrets);
    expect(again.groups.list()).toMatchObject([{ workspaceId: l.ws, state: 'open', last: { status: 'signed-out' } }]);
    await again.groups.signInAgain(ORIGIN, idp.issuer);
    expect(again.groups.list()).toMatchObject([{ last: null }]);
  });

  it('files: shown on their way, one sent at a time, cancelled, saved by another member, and withdrawn', async () => {
    const { l, cyd, ben } = await pair();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/projects/${l.projectId}/file-policy`, { policy: 'any-audience' });
    await cyd.groups.exchange();
    expect(cyd.groups.library(l.ws).directory!.projects).toMatchObject([{ filePolicy: 'any-audience' }]);
    const size = 9 * 1024 * 1024;
    const bytes = new Uint8Array(size).fill(7);
    const file = path.join(dir, 'mine.pdf');
    fs.writeFileSync(file, bytes);
    const source = { path: file, size, sha256: createHash('sha256').update(bytes).digest('hex'), fileName: 'mine.pdf' };
    const o = { workId: 'work_group_07', projectId: l.projectId, kind: 'pdf' as const, label: '', rights: { basis: 'own-work' as const, licence: '', unpublished: false, institutionApproved: false }, confirmed: true };
    // The second part stays on the way until it is given up, as a real request then is.
    let giveUp!: () => void;
    intercept = (p) => (p.endsWith('/parts/1') ? new Promise<null>((_, no) => { giveUp = () => no(new Error('aborted')); }) : null);
    const first = cyd.groups.shareFile(l.ws, source, o);
    expect(() => cyd.groups.shareFile(l.ws, source, o)).toThrow(/Another file is being sent/);
    await vi.waitFor(() => expect(cyd.groups.forShow.transfers).toMatchObject([{ direction: 'up', fileName: 'mine.pdf', done: 1, of: 2 }]), { interval: 1, timeout: 10_000 });
    await vi.waitFor(() => expect(giveUp).toBeTypeOf('function'));
    cyd.groups.cancelTransfer(cyd.groups.forShow.transfers![0]!.id);
    giveUp();
    await expect(first).rejects.toThrow('Cancelled.');
    intercept = null;
    expect(cyd.groups.forShow.transfers).toBeUndefined();
    expect((await cyd.groups.files(l.ws, 'work_group_07', true)).usage).toMatchObject({ usedBytes: 0, reservedBytes: 0 });
    expect(await cyd.groups.shareFile(l.ws, source, o)).toMatchObject({ shared: true });

    const { versions } = await ben.filed((f) => f.versions('work_group_07'));
    expect((await ben.filed((f) => f.open('work_group_07', versions[0]!.id))).bytes.length).toBe(size);
    const folder = path.join(dir, 'ben', 'files');
    const kept = () => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
    expect(kept()).toBe(1);
    // A busy server says nothing about the file.
    intercept = (p) => (p.includes('/parts/') ? Response.json({ code: 'server-error', message: 'inner' }, { status: 500 }) : null);
    const [mine] = (await cyd.groups.files(l.ws, 'work_group_07', true)).versions;
    await expect(cyd.groups.openFile(l.ws, 'work_group_07', mine!.id)).rejects.toMatchObject({ code: 'unreachable', message: expect.stringContaining('busy') });
    intercept = null;
    // Gone with the paper, without anyone asking for its files.
    cyd.groups.changeLibrary(l.ws, { do: 'trash', workId: 'work_group_07' });
    await cyd.groups.exchange();
    await ben.exchange();
    expect(kept()).toBe(0);
    cyd.groups.changeLibrary(l.ws, { do: 'restore', workId: 'work_group_07' });
    await cyd.groups.exchange();
    const [back] = (await cyd.groups.files(l.ws, 'work_group_07', true)).versions;
    await cyd.groups.withdrawFile(l.ws, back!.grants[0]!.id);
    expect((await cyd.groups.files(l.ws, 'work_group_07', true)).versions).toEqual([]);
    // With the access, the way to the files ends: also for an answer that was on its way.
    let go!: () => void;
    const reached = new Promise<void>((r) => { late = (p) => (p.endsWith('/versions') ? new Promise<void>((x) => { go = x; r(); }) : null); });
    const asking = cyd.groups.files(l.ws, 'work_group_07', true);
    await reached;
    late = null;
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${cyd.groups.workspace(l.ws)!.kept.memberId}/remove`);
    await cyd.groups.exchange();
    go();
    await expect(asking).rejects.toThrow(/access to this group ended/);
    const asked: string[] = [];
    late = (p) => { asked.push(p); return null; };
    await expect(cyd.groups.files(l.ws, 'work_group_07', false)).rejects.toThrow(/access to this group ended/);
    await expect(cyd.groups.files(l.ws, 'work_group_07', true)).rejects.toThrow(/access to this group ended/);
    await expect(cyd.groups.shareFile(l.ws, source, o)).rejects.toThrow(/access to this group ended/);
    expect(asked).toEqual([]);
  }, 60_000);

  it('files: closing ResearchBase in the middle of an upload sends no more of it', async () => {
    const { l, cyd } = await pair();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/projects/${l.projectId}/file-policy`, { policy: 'any-audience' });
    const bytes = new Uint8Array(17 * 1024 * 1024).fill(3);
    const file = path.join(dir, 'long.pdf');
    fs.writeFileSync(file, bytes);
    const asked: string[] = [];
    let go!: () => void;
    const reached = new Promise<void>((r) => {
      late = (p) => { asked.push(p.split('/').slice(-2).join('/')); return p.endsWith('/parts/0') ? new Promise<void>((x) => { go = x; r(); }) : null; };
    });
    const sending = cyd.groups.shareFile(l.ws, { path: file, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), fileName: 'long.pdf' }, { workId: 'work_group_07', projectId: l.projectId, kind: 'pdf', label: '', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true });
    await reached;
    cyd.stop();
    go();
    await expect(sending).rejects.toThrow();
    expect(asked.at(-1)).toBe('parts/0');
  });

  it('a server cannot take the place of another server’s group by naming its identifier', async () => {
    const here = await lab();
    const origin = await otherServer();
    const there = await lab(origin);
    const cyd = await desktop('cyd');
    await cyd.groups.join(await here.invite('cyd'), idp.issuer);
    const invitation = await there.invite('cyd');
    intercept = (p, at) => (at === origin && p === '/v1/invitations/redeem' ? Response.json({ workspaceId: here.ws, memberId: 'member_of_theirs', status: 'active' }) : null);
    await expect(cyd.groups.join(invitation, idp.issuer)).rejects.toMatchObject({ code: 'not-understood' });
    expect(cyd.groups.list()).toMatchObject([{ workspaceId: here.ws, origin: ORIGIN, state: 'open' }]);
  });

  it('M23-04: restoring a backup of the personal library leaves the groups of this computer as they are', async () => {
    const l = await lab();
    const second = await l.ada.server.create('Second lab');
    const secrets = new Map<string, string>();
    const dataDir = path.join(dir, 'restored-cyd');
    const start = () => LocalCore.open({
      dataDir, network: { fetch: network },
      host: {
        secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } },
        openBrowser: async (url) => { await fetch(await idp.browse(url, 'cyd')); return true; },
      },
    });
    let core = await start();
    await core.groupSetSchedule({ frequency: 'manual', minutes: 15 });
    await core.groupJoin(await l.invite('cyd'), idp.issuer);
    const name = path.basename((await core.runBackup()).dir);
    await core.groupJoin(await invited(l, second.workspaceId, 'cyd'), idp.issuer);
    await core.groupExchange();
    core.close();
    stageRestore(dataDir, name, new Date().toISOString());
    expect(await applyPendingRestore(dataDir, new Date().toISOString())).toMatchObject({ restored: { name } });
    core = await start();
    try {
      await vi.waitFor(async () => expect((await core.groupList()).map((g) => [g.name, g.state])).toEqual([['Synthetic lab', 'open'], ['Second lab', 'open']]));
      await core.groupExchange();
      expect(await core.groupList()).toMatchObject([{ last: { status: 'done' } }, { last: { status: 'done' } }]);
    } finally {
      core.close();
    }
  });

  it('M23-04: a group missing from the list, as after a backup restored over a damaged one, is added again with what was not sent', async () => {
    const { l, cyd, c } = await pair();
    addPaper(c, l.projectId, 'work_group_17', 'Only here');
    cyd.stop();
    const appDb = openDatabase(path.join(cyd.root, 'app.db'));
    appDb.prepare("delete from setting where key = 'groups'").run();
    appDb.close();
    const again = await desktop('cyd', cyd.secrets);
    expect(again.groups.list()).toEqual([]);
    expect(await again.groups.attach(ORIGIN, idp.issuer)).toEqual(['Synthetic lab']);
    expect(again.groups.list()).toMatchObject([{ state: 'open', waiting: 2 }]);
    expect(await again.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done', sent: 1 } });
  });

  it('M23-05: signing out ends the sign-in here and there, keeps the copy readable, and sends nothing', async () => {
    const { l, cyd, c, title } = await pair();
    addPaper(c, l.projectId, 'work_group_14', 'Not sent yet');
    expect(await cydSessions()).toBe(1);
    expect(await cyd.groups.signOut(ORIGIN)).toBe(true);
    expect([cyd.secrets.size, await cydSessions()]).toEqual([0, 0]);
    expect(cyd.groups.list()).toMatchObject([{ state: 'open', last: { status: 'signed-out' }, waiting: 2 }]);
    expect(await cyd.groups.exchange()).toEqual({ [l.ws]: { status: 'signed-out' } });
    expect(title(cyd.groups.workspace(l.ws)!)).toBe('As agreed');
    await cyd.groups.signInAgain(ORIGIN, idp.issuer);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done', sent: 1 } });
    // Out of reach: signed out here all the same, and it is said that the server does not know.
    intercept = () => Response.json({}, { status: 503 });
    expect(await cyd.groups.signOut(ORIGIN)).toBe(false);
    expect(cyd.secrets.size).toBe(0);
    await expect(cyd.groups.signOut('https://never.example.org')).rejects.toMatchObject({ code: 'invalid' });
  });

  describe('M26-03: joined again before this computer heard of the end', () => {
    const left = (cyd: { root: string }, word: string) => fs.readdirSync(cyd.root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && fs.readFileSync(path.join(e.parentPath, e.name)).includes(word));
    async function rejoined(before: (cyd: Awaited<ReturnType<typeof desktop>>) => void = () => {}) {
      const { l, cyd, c } = await pair();
      addPaper(c, l.projectId, 'work_group_26', 'Only here zyxmarker');
      await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${c.kept.memberId}/remove`);
      before(cyd);
      await cyd.groups.join(await l.invite('cyd'), idp.issuer);
      return { l, cyd, old: c.kept.memberId };
    }

    it('the earlier copy asks for its own end, is removed, and what was not sent is told', async () => {
      const { l, cyd } = await rejoined();
      // Only when asked: without an exchange of the person's.
      await vi.waitFor(() => expect(fs.readdirSync(path.join(cyd.root, 'groups'))).toHaveLength(1), 10_000);
      await vi.waitFor(() => expect(cyd.groups.list()).toMatchObject([{ state: 'open', ended: [{ projectId: null, name: 'Synthetic lab', removed: true, unsent: 2 }] }]));
      expect(left(cyd, 'zyxmarker')).toEqual([]);
      await cyd.groups.exchange();
      expect(cyd.groups.library(l.ws).papers.map((p) => p.title)).toEqual(['As agreed']);
      // It stays until it is seen, whatever else ends meanwhile.
      const { projects } = await l.ada.api<{ projects: { id: string; version: number }[] }>('GET', `/v1/workspaces/${l.ws}/projects`);
      await l.ada.api('POST', `/v1/workspaces/${l.ws}/projects/${l.projectId}/access`, { version: projects[0]!.version, visibility: 'private', selectedMemberIds: [], roleOverrides: {} });
      await cyd.groups.exchange();
      expect(cyd.groups.list()[0]!.ended!.map((e) => e.projectId)).toEqual([null, l.projectId]);
      cyd.groups.decide(l.ws, { do: 'seen-ended', projectId: l.projectId });
      // Another earlier membership adds to it; one noted twice, after an interruption, counts once (review M27-10).
      const now = (cyd.groups as unknown as { open: Map<string, GroupWorkspace> }).open.get(l.ws)!;
      for (const [m, count] of [['earlier_1', 3], ['earlier_1', 3], ['earlier_2', 1]] as const) now.noteEarlier(m, count);
      expect(now.ended).toMatchObject([{ projectId: null, unsent: 6 }]);
      cyd.groups.decide(l.ws, { do: 'seen-ended', projectId: null });
      expect(cyd.groups.list()[0]).not.toHaveProperty('ended.0');
      now.noteEarlier('earlier_3', 1);
      expect(now.ended).toMatchObject([{ unsent: 1 }]);
    });

    it('without the signed statement nothing is removed, also over a restart; a later exchange ends it', async () => {
      const { l, cyd, old } = await rejoined(() => {
        intercept = (p) => (p.endsWith('/records') ? Response.json({ code: 'removed', message: 'You were removed.' }, { status: 403 }) : null);
      });
      await cyd.groups.exchange();
      const folder = path.join(cyd.root, 'groups', groupFolder({ origin: ORIGIN, workspaceId: l.ws, memberId: old }));
      expect(fs.existsSync(folder)).toBe(true);
      cyd.stop();
      let asked = 0;
      intercept = (p) => { if (p.endsWith('/records')) asked++; return null; };
      const again = await desktop('cyd', cyd.secrets);
      // A start asks nobody by itself: the person chose so.
      expect([asked, fs.existsSync(folder), left(again, 'zyxmarker').length > 0]).toEqual([0, true, true]);
      await again.groups.exchange();
      expect([fs.existsSync(folder), left(again, 'zyxmarker')]).toEqual([false, []]);
      // Done with, it is not kept in mind either.
      const look = openDatabase(path.join(cyd.root, 'app.db'));
      expect(String(look.prepare("select value from setting where key = 'groups'").get()!.value)).not.toContain(old);
      look.close();
    });

    it('a removal that another program interrupted is finished at the next start', async () => {
      const { l, cyd, c } = await pair();
      await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${c.kept.memberId}/remove`);
      const busy = () => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); };
      const kept = path.join(cyd.root, 'groups', groupFolder(c.kept), 'files', 'kept');
      fs.mkdirSync(path.dirname(kept), { recursive: true });
      fs.writeFileSync(kept, 'zyxmarker');
      const rm = vi.spyOn(fs, 'rmSync').mockImplementation(busy);
      const rename = vi.spyOn(fs, 'renameSync').mockImplementation(busy);
      await cyd.groups.exchange();
      expect(left(cyd, 'zyxmarker')).toHaveLength(1);
      rm.mockRestore();
      await cyd.groups.join(await l.invite('cyd'), idp.issuer);
      await cyd.groups.exchange();
      // Its content went; its folder is still held.
      expect(left(cyd, 'zyxmarker')).toEqual([]);
      expect(fs.readdirSync(path.join(cyd.root, 'groups'))).toHaveLength(2);
      rename.mockRestore();
      cyd.stop();
      const again = await desktop('cyd', cyd.secrets);
      expect(fs.readdirSync(path.join(again.root, 'groups'))).toHaveLength(1);
      expect(again.groups.list()).toMatchObject([{ state: 'open' }]);
      logged.length = 0;
    });
  });

  it('M23-05: removing a group deletes its copies and, with the last one, the sign-in; the member stays a member', async () => {
    const l = await lab();
    const cyd = await desktop('cyd');
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${cyd.groups.workspace(l.ws)!.kept.memberId}/remove`);
    await cyd.groups.exchange();
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    await cyd.groups.exchange();
    // The earlier membership's copy went when its end was known; one that could not be ended goes with the group.
    expect(fs.readdirSync(path.join(cyd.root, 'groups'))).toHaveLength(1);
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${cyd.groups.workspace(l.ws)!.kept.memberId}/remove`);
    const { memberId } = cyd.groups.workspace(l.ws)!.kept;
    intercept = (p) => (p.endsWith('/records') ? Response.json({}, { status: 503 }) : null);
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    await cyd.groups.exchange();
    intercept = null;
    expect(fs.readdirSync(path.join(cyd.root, 'groups'))).toContain(groupFolder({ origin: ORIGIN, workspaceId: l.ws, memberId }));
    expect(fs.readdirSync(path.join(cyd.root, 'groups'))).toHaveLength(2);
    await cyd.groups.remove(l.ws);
    expect(fs.readdirSync(path.join(cyd.root, 'groups'))).toEqual([]);
    expect(cyd.groups.list()).toEqual([]);
    expect(cyd.shown.at(-1)!.groups).toEqual([]);
    await vi.waitFor(async () => expect([cyd.secrets.size, await cydSessions()]).toEqual([0, 0]));
    await expect(cyd.groups.remove(l.ws)).rejects.toMatchObject({ code: 'invalid' });
    const { members } = await l.ada.api<{ members: { status: string }[] }>('GET', `/v1/workspaces/${l.ws}/members`);
    expect(members.filter((m) => m.status === 'active')).toHaveLength(3);
    // An invitation is not what a member needs; the way back is said and works.
    const open1 = (await l.ada.api<{ invitation: string }>('POST', `/v1/workspaces/${l.ws}/invitations`, { role: 'viewer', days: 7 })).invitation;
    await expect(cyd.groups.join(open1, idp.issuer)).rejects.toThrow(/already a member.*Add a group you belong to/);
    expect(await cyd.groups.attach(ORIGIN, idp.issuer)).toEqual(['Synthetic lab']);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done' } });
  });

  it('what a removal left behind is deleted at the next start', async () => {
    const { l, cyd } = await pair();
    cyd.stop();
    const left = path.join(cyd.root, 'groups', '.removed-x');
    fs.mkdirSync(left);
    fs.writeFileSync(path.join(left, 'workspace.db'), 'x');
    const again = await desktop('cyd', cyd.secrets);
    expect(fs.existsSync(left)).toBe(false);
    expect(again.groups.list()).toMatchObject([{ workspaceId: l.ws, state: 'open' }]);
  });

  // Elsewhere a folder in use can be renamed, and the removal simply works.
  it.runIf(process.platform === 'win32')('a group whose files another program holds is not removed, and stays usable', async () => {
    const { l, cyd, c } = await pair();
    const held = openDatabase(path.join(cyd.root, 'groups', groupFolder(c.kept), 'workspace.db'));
    try {
      await expect(cyd.groups.remove(l.ws)).rejects.toThrow(/still here/);
    } finally {
      held.close();
    }
    expect(cyd.groups.list()).toMatchObject([{ state: 'open' }]);
    expect(await cyd.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done' } });
    await cyd.groups.remove(l.ws);
    expect(cyd.groups.list()).toEqual([]);
  });

  it('M23-06: a decision is taken on the field as it is now, never on a value the person did not see', async () => {
    const { l, cyd, ben, c, title, rename } = await pair();
    const one = () => cyd.groups.issues(l.ws).conflicts;
    const disagree = async (theirs: string, mine: string) => {
      rename(ben, theirs);
      await ben.exchange();
      rename(c, mine);
      await cyd.groups.exchange();
      expect(one()).toMatchObject([{ mine, theirs }]);
      return one()[0]!;
    };
    const next = async (to: string) => {
      rename(ben, to);
      await ben.exchange();
      await cyd.groups.exchange();
    };
    const seen = await disagree('B', 'A');
    await next('C');
    expect(one()).toMatchObject([{ id: seen.id, mine: 'A', theirs: 'C' }]);
    for (const what of ['use-mine', 'keep-theirs'] as const) expect(() => cyd.groups.decide(l.ws, { do: what, id: seen.id, mark: seen.mark })).toThrow(/changed again meanwhile/);
    expect([title(c), one().length]).toEqual(['C', 1]);
    cyd.groups.decide(l.ws, { do: 'use-mine', id: seen.id, mark: one()[0]!.mark });
    await cyd.groups.exchange();
    await ben.exchange();
    expect([title(c), title(ben), one()]).toEqual(['A', 'A', []]);
    // Edited past, it asks nothing any more, also after that edit was sent and someone changed it again.
    await disagree('B2', 'A2');
    rename(c, 'A new title');
    expect(one()).toEqual([]);
    expect(cyd.groups.list()).toMatchObject([{ conflicts: 0 }]);
    await cyd.groups.exchange();
    await ben.exchange();
    await next('B3');
    expect([title(c), one()]).toEqual(['B3', []]);
    // Two disagreements about one field leave one question, and one the other settled by taking ours leaves none.
    await disagree('B4', 'A4');
    await disagree('B5', 'A5');
    await next('A5');
    expect(one()).toEqual([]);
  });

  it('M23-09: a disagreement about a folder is shown with the folders’ names', async () => {
    const { l, cyd, ben, c } = await pair();
    const folder = (id: string, name: string) => ben.records.put('collection', { name, parentId: null, projectId: l.projectId }, { id, ownerId: ben.kept.memberId });
    folder('folder_one_1', 'To read');
    folder('folder_two_2', 'Read');
    await ben.exchange();
    await cyd.groups.exchange();
    const file = (w: GroupWorkspace, collectionId: string) => w.records.put('membership', { ...w.records.get<object>('work_group_07_in')!.data, collectionId }, { id: 'work_group_07_in', ownerId: w.kept.memberId });
    file(ben, 'folder_one_1');
    await ben.exchange();
    file(c, 'folder_two_2');
    await cyd.groups.exchange();
    expect(cyd.groups.issues(l.ws).conflicts).toMatchObject([{ field: 'collectionId', mine: 'Read', theirs: 'To read' }]);
  });

  it('M23-07: the choice of when is kept over a restart; a chosen interval counts from the last exchange, also one before the start', async () => {
    const { l, cyd, c } = await pair();
    let asked = 0;
    intercept = (p) => { if (p.endsWith('/records')) asked++; return null; };
    const folder = path.join(cyd.root, 'groups', groupFolder(c.kept), 'workspace.db');
    cyd.groups.setSchedule({ frequency: 'scheduled', minutes: 60 });
    cyd.stop();
    const soon = await desktop('cyd', cyd.secrets, 'as kept');
    expect(soon.groups.forShow.schedule).toEqual({ frequency: 'scheduled', minutes: 60 });
    addPaper(soon.groups.workspace(l.ws)!, l.projectId, 'work_group_15', 'Waits for the hour');
    await new Promise((r) => setTimeout(r, 2_500));
    expect(asked).toBe(0);
    soon.stop();
    const at = openDatabase(folder);
    at.prepare("update meta set value = ? where key = 'last-exchange'").run(JSON.stringify(new Date(Date.now() - 61 * 60_000).toISOString()));
    at.close();
    const late = await desktop('cyd', cyd.secrets, 'as kept');
    await vi.waitFor(() => expect(late.groups.list()).toMatchObject([{ waiting: 0, last: { status: 'done' } }]), { timeout: 8_000 });
  }, 30_000);

  it('M23-07: what an exchange brings asks for no other exchange', async () => {
    const { l, cyd, ben, c, title, rename } = await pair();
    cyd.groups.setSchedule({ frequency: 'automatic', minutes: 15 });
    await cyd.groups.now();
    rename(ben, 'New for Cyd');
    await ben.exchange();
    let asked = 0;
    intercept = (p) => { if (p.endsWith('/records')) asked++; return null; };
    await cyd.groups.now();
    expect(title(c)).toBe('New for Cyd');
    const once = asked;
    await new Promise((r) => setTimeout(r, 3_000));
    expect(asked).toBe(once);
    expect(cyd.groups.list()).toMatchObject([{ workspaceId: l.ws, waiting: 0 }]);
  }, 30_000);

  it('M23-07: a secret store that fails ends a sign-in or an exchange as a failure, and nothing is lost', async () => {
    const l = await lab();
    const cyd = await desktop('cyd');
    const refuse = () => { throw new Error('the store is broken'); };
    const set = cyd.secrets.set.bind(cyd.secrets);
    cyd.secrets.set = refuse;
    await expect(cyd.groups.join(await l.invite('cyd'), idp.issuer)).rejects.toThrow('the store is broken');
    // No session is left open on the server that nobody here knows of (M23-08).
    expect([cyd.groups.list(), await cydSessions()]).toEqual([[], 0]);
    cyd.secrets.set = set;
    await cyd.groups.join(await l.invite('cyd'), idp.issuer);
    addPaper(cyd.groups.workspace(l.ws)!, l.projectId, 'work_group_16', 'Kept');
    cyd.stop();
    const again = await desktop('cyd', cyd.secrets);
    const get = again.secrets.get.bind(again.secrets);
    again.secrets.get = refuse;
    logged.length = 0;
    expect(await again.groups.exchange()).toEqual({ [l.ws]: { status: 'failed', opened: true } });
    expect(logged).toHaveLength(1);
    again.secrets.get = get;
    expect(await again.groups.exchange()).toMatchObject({ [l.ws]: { status: 'done', sent: 1 } });
  });

  it('M23-07: nobody waits for the groups to open: they are told as opening, then as open', async () => {
    const { l, cyd } = await pair();
    cyd.stop();
    const appDb = openDatabase(path.join(cyd.root, 'app.db'));
    const g = Groups.start(appDb, cyd.root, { gateway, deviceName: 'cyd computer', log: (e) => logged.push(e), secrets: { get: async () => null, set: async () => {}, delete: async () => {} }, openBrowser: async () => false });
    try {
      expect(g.list()).toMatchObject([{ workspaceId: l.ws, state: 'opening' }]);
      expect(() => g.library(l.ws)).toThrow(/not open/);
      await g.opened;
      expect(g.list()).toMatchObject([{ workspaceId: l.ws, state: 'open' }]);
    } finally {
      g.close();
      appDb.close();
    }
  });

  it('M23-08: one server has one name, however its address is written', () => {
    const at = (origin: string) => readInvitation(`researchbase-invite/1#${origin}#${keys.publicKey}#${'A'.repeat(43)}`).server.origin;
    expect(at('https://2130706433:8787')).toBe('https://127.0.0.1:8787');
    expect(at(ORIGIN)).toBe(ORIGIN);
  });
});
