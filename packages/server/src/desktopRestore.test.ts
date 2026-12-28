import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { parseInvitation } from '@researchbase/domain/policy/membership';
import { Gateway, type FetchLike } from '../../core/src/net/gateway';
import { GroupServer, GroupWorkspace } from '../../core/src/service/groupServer';
import { signInProviders, type GatewayFor } from '../../core/src/service/signIn';
import { openServer } from './bootstrap';
import { oidcVerifier } from './identity';
import type { ServerKeys } from './keys';
import type { AccessLedger } from './ledger';
import { adminCommand, backup, createBackupKey, DATA, restore, verifyBackup } from './node/admin';
import { readBackup } from './node/backupFile';
import { FileBlobs } from './node/fileBlobs';
import { SEEN_STEP } from './ledger';
import { FileLedger } from './node/fileLedger';
import { loadOrCreateKeyFile } from './node/keyFile';
import { SqliteDb } from './node/sqliteDb';
import { memoryRateLimiter } from './rateLimit';
import { records } from './records';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp } from './testing/idp';
import { whileOpen } from './testing/onDisk';

/**
 * A group server backed up and restored, with the computers of its members (docs/V02_PLAN.md increment 8, ADR 0022,
 * TC-REC-02): real files, databases, encryption and sign-ins on this computer. Only the network between the gateway
 * and the application is a direct call.
 */
const ORIGIN = 'http://127.0.0.1:8787';
let idp: TestIdp;
let dir: string;
let data: string;
let key: string;
let keys: ServerKeys;
let db: SqliteDb;
let app: Hono;
let ledger: AccessLedger;
let open: GroupWorkspace[] = [];
let requests: string[] = [];
/** The server's answer is lost on the way. */
let lost: ((method: string, path: string) => boolean) | null = null;
let failLedger = false;

beforeAll(async () => { idp = await startTestIdp(); });
afterAll(async () => { await idp.close(); });

let tidy: () => Promise<void>;
async function start(folder: string): Promise<void> {
  data = folder;
  fs.mkdirSync(data, { recursive: true });
  db = new SqliteDb(path.join(data, DATA.database));
  keys = await loadOrCreateKeyFile(path.join(data, DATA.key));
  const file = new FileLedger(path.join(data, DATA.ledger));
  const s = await openServer({
    workspaceCreators: 'anyone', db, blobs: new FileBlobs(path.join(data, DATA.files)), keys, now: () => new Date().toISOString(), origin: ORIGIN,
    identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    ledger: { read: () => file.read(), write: async (t) => { if (failLedger) throw Object.assign(new Error('x'), { code: 'ENOSPC' }); await file.write(t); } },
  });
  app = s.app;
  ledger = s.ledger!;
  tidy = s.tidy;
}
beforeEach(async () => {
  lost = null;
  failLedger = false;
  requests = [];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-restore-'));
  key = path.join(dir, 'keys', 'backup-key');
  createBackupKey(key);
  await start(path.join(dir, 'server'));
});
afterEach(() => {
  for (const w of open) w.close();
  open = [];
  try { db.close(); } catch { /* Closed by the test. */ }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const network: FetchLike = async (url, init) => {
  const u = new URL(url);
  if (u.origin !== ORIGIN) return fetch(url, init as RequestInit);
  const res = await app.request(url, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}) });
  requests.push(`${init.method} ${u.pathname.split('/').at(-1)} ${res.status}`);
  if (lost?.(init.method ?? 'GET', u.pathname)) throw new TypeError('fetch failed');
  return res;
};
const gateway: GatewayFor = (routes) => new Gateway({
  routes, policy: (c) => (c.startsWith('group:') ? { routes: new Set(['sync'] as const) } : null), personalPolicy: () => ({ routes: new Set(['sync', 'identity'] as const) }), offline: () => false, log: () => undefined, fetch: network,
});

async function person(who: string) {
  const secrets = new Map<string, string>();
  const server = new GroupServer({ origin: ORIGIN, serverKey: keys.publicKey }, { gateway, secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } } });
  const signIn = async () => server.signIn({ provider: (await signInProviders({ origin: ORIGIN, gateway }))[0]!, deviceName: who, openBrowser: async (url) => { await fetch(await idp.browse(url, who)); return true; } });
  const deviceId = await signIn();
  const ask = async (method: string, p: string, body?: unknown) => {
    const r = await app.request(`${ORIGIN}${p}`, { method, headers: { authorization: `Bearer ${(await server.session.token())!}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, text: await r.text() };
  };
  const api = async <T>(method: string, p: string, body?: unknown): Promise<T> => {
    const r = await ask(method, p, body);
    expect(r.status, `${p}: ${r.text}`).toBeLessThan(300);
    return (r.text ? JSON.parse(r.text) : null) as T;
  };
  const workspace = async (m: { workspaceId: string; memberId: string }) => {
    const w = await GroupWorkspace.open({
      dir: path.join(dir, who), gateway, token: (r) => server.session.token(r), log: () => undefined,
      kept: { ...server.identity, workspaceId: m.workspaceId, memberId: m.memberId, deviceId, name: 'Synthetic lab' },
    });
    open.push(w);
    return w;
  };
  return { server, api, ask, signIn, workspace, deviceId };
}

/** Ada's group with a project for everyone and one for her and Ben; Cyd is a researcher too. One paper is in both projects. */
async function lab() {
  const ada = await person('ada');
  const made = await ada.server.create('Synthetic lab');
  const ws = made.workspaceId;
  const invite = async (who: string) => {
    const { invitation } = await ada.api<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 1, email: `${who}@example.org` });
    const p = await person(who);
    return { ...p, joined: await p.server.join(invitation.split('#').at(-1)!) };
  };
  const ben = await invite('ben');
  const cyd = await invite('cyd');
  const project = async (name: string, visibility: string) => (await ada.api<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name, visibility })).projectId;
  const opened = await project('Open', 'group');
  const pair = await project('Pair', 'selected');
  const choose = async (...selectedMemberIds: string[]) => {
    const { projects } = await ada.api<{ projects: { id: string; version: number }[] }>('GET', `/v1/workspaces/${ws}/projects`);
    await ada.api('POST', `/v1/workspaces/${ws}/projects/${pair}/access`, { version: projects.find((p) => p.id === pair)!.version, visibility: 'selected', selectedMemberIds, roleOverrides: {} });
  };
  await choose(ben.joined.memberId);
  const ids = { ada: made.memberId, ben: ben.joined.memberId, cyd: cyd.joined.memberId };
  const [a, b, c] = [await ada.workspace(made), await ben.workspace(ben.joined), await cyd.workspace(cyd.joined)];
  const all = async (...l: GroupWorkspace[]) => { for (const w of l) expect(await w.exchange()).toMatchObject({ status: 'done' }); };
  await all(a);
  a.records.put('work', { title: 'A study of examples', abstract: 'Old' }, { id: 'work_shared', ownerId: ids.ada });
  for (const [id, projectId] of [['place_open', opened], ['place_pair', pair]] as const) a.records.put('membership', { workId: 'work_shared', projectId, collectionId: null }, { id, ownerId: ids.ada });
  await all(a, b, c);
  return { ada, ben, cyd, a, b, c, ws, open: opened, pair, all, choose, ids };
}
type Lab = Awaited<ReturnType<typeof lab>>;

const back = async () => (await backup({ data, out: path.join(dir, 'backups'), key })).file;
let copies = 0;
/** The server stops, and the backup takes its place in a new folder. */
async function bringBack(file: string, o: { owners?: string[]; ledger?: string; now?: string } = {}) {
  const old = data;
  db.close();
  const into = path.join(dir, `restored-${++copies}`);
  const report = await restore({ file, key, into, serverKey: path.join(old, DATA.key), ...(o.now ? { now: () => o.now! } : {}), ...(o.owners ? { owners: o.owners } : { ledger: o.ledger ?? path.join(old, DATA.ledger) }) });
  await start(into);
  requests = [];
  return report;
}
/** Everyone learns that they are signed out, and signs in again. */
async function again(...l: [GroupWorkspace, { signIn(): Promise<string> }][]) {
  for (const [w, p] of l) {
    expect(await w.exchange()).toMatchObject({ status: 'signed-out' });
    await p.signIn();
  }
}
const note = (l: Lab, text: string, projectId = l.open) => ({ do: 'share-annotation' as const, projectId, workId: 'work_shared', category: 'question' as const, text, quote: 'we show', page: 3 });
const put = (w: GroupWorkspace, id: string, patch: object) => {
  const r = w.records.get<object>(id)!;
  w.records.put(r.meta.type, { ...r.data, ...patch }, { id, ownerId: r.meta.ownerId });
};
const newPaper = (l: Lab, w: GroupWorkspace, n: string, title: string) => {
  w.records.put('work', { title }, { id: `work_${n}`, ownerId: l.ids.ben });
  w.records.put('membership', { workId: `work_${n}`, projectId: l.open, collectionId: null }, { id: `place_${n}`, ownerId: l.ids.ben });
};
const title = (w: GroupWorkspace, id = 'work_shared') => w.records.get<{ title: string }>(id)?.data.title ?? null;
/** What stands there; removed words are listed for their author too, marked as removed. */
const said = (w: GroupWorkspace) => w.shared.view({ workId: 'work_shared' }).filter((i) => !i.removedBy && !i.lost).map((i) => ('text' in i ? i.text : ''));
/** What others wrote that the restored server does not have. */
const lostHere = (w: GroupWorkspace) => w.shared.view({ workId: 'work_shared' }).filter((i) => i.lost);
const copyOfLedger = () => {
  const to = path.join(dir, `ledger-${randomBytes(4).toString('hex')}.json`);
  fs.copyFileSync(path.join(data, DATA.ledger), to);
  return to;
};
const approve = (l: Lab, memberId: string) => l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${memberId}/approve`);
const heldIds = (w: GroupWorkspace) => w.issues().held.map((h) => [h.kind, h.records.map((r) => r.id).sort()]);

describe('a setting never takes what cannot be brought back (review M30-06, ADR 0024)', () => {
  const excluded = (w: GroupWorkspace) => w.keep({ kind: 'paper', workId: 'work_shared' }, 'excluded');
  const given = async (l: Lab, w: GroupWorkspace) => {
    w.keep({ kind: 'paper', workId: 'work_shared' }, null);
    await l.all(w);
    expect(title(w)).not.toBeNull();
  };

  it('a difference that is still to be decided', async () => {
    const l = await lab();
    put(l.a, 'work_shared', { title: 'By Ada' });
    put(l.b, 'work_shared', { title: 'By Ben' });
    await l.all(l.a, l.b);
    expect(l.b.issues().conflicts).toHaveLength(1);
    excluded(l.b);
    await l.all(l.b);
    expect([title(l.b), l.b.issues().conflicts]).toMatchObject(['By Ada', [{ mine: 'By Ben', theirs: 'By Ada' }]]);
  });

  it('a change of a paper that was deleted for everyone', async () => {
    const l = await lab();
    put(l.b, 'work_shared', { title: 'By Ben' });
    l.a.records.remove('work_shared');
    await l.all(l.a, l.b);
    expect(l.b.issues().held).toMatchObject([{ kind: 'deleted-there' }]);
    excluded(l.b);
    await l.all(l.b);
    expect([title(l.b), l.b.issues().held]).toMatchObject(['By Ben', [{ kind: 'deleted-there', records: [{ id: 'work_shared' }] }]]);
  });

  it('a change whose answer did not come: it goes once the answer is known, and not before', async () => {
    const l = await lab();
    put(l.b, 'work_shared', { title: 'By Ben' });
    lost = (m, p) => m === 'POST' && p.endsWith('/records');
    expect(await l.b.exchange()).toMatchObject({ status: 'later' });
    lost = null;
    excluded(l.b);
    expect(title(l.b)).toBe('By Ben');
    await l.all(l.b, l.a);
    expect([title(l.b), title(l.a)]).toEqual([null, 'By Ben']);
    await given(l, l.b);
  });

  it('what is newer than the backup the server was restored from, one’s own and others’', async () => {
    const l = await lab();
    await l.b.exchange();
    const file = await back();
    put(l.b, 'work_shared', { title: 'After the backup' });
    newPaper(l, l.b, 'second', 'Added after the backup');
    l.a.shared.change(note(l, 'Ada after the backup'));
    await l.all(l.b, l.a, l.b);
    await bringBack(file);
    await again([l.b, l.ben]);
    // Not told by an exchange yet, asking for words does not take a state in that is not known to be restored.
    await expect(l.b.borrow({ workId: 'work_shared' })).rejects.toThrow(/has to be synchronized first/);
    expect(said(l.b)).toEqual(['Ada after the backup']);
    await l.all(l.b);
    expect([heldIds(l.b), lostHere(l.b).map((i) => ('text' in i ? i.text : ''))]).toEqual([[['restored', ['place_second', 'work_second', 'work_shared']]], ['Ada after the backup']]);
    excluded(l.b);
    l.b.keep({ kind: 'paper', workId: 'work_second' }, 'excluded');
    l.b.keep({ kind: 'project', projectId: l.open }, 'metadata');
    await l.all(l.b);
    expect([title(l.b), title(l.b, 'work_second'), heldIds(l.b), lostHere(l.b)]).toMatchObject(['After the backup', 'Added after the backup', [['restored', ['place_second', 'work_second', 'work_shared']]], [{ text: 'Ada after the backup' }]]);
  });
});

describe('who may do what after a restore (TC-REC-02)', () => {
  it('records, revisions, files and permissions come back; what was taken away since the backup does not', async () => {
    const l = await lab();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/projects/${l.open}/file-policy`, { policy: 'any-audience' });
    const share = async (n: number, label: string) => {
      const bytes = randomBytes(n);
      const p = path.join(dir, `source-${n}.pdf`);
      fs.writeFileSync(p, bytes);
      const s = { path: p, sha256: createHash('sha256').update(bytes).digest('hex'), size: n, fileName: `${label}.pdf` };
      await l.a.filed((f) => f.share(s, { workId: 'work_shared', projectId: l.open, kind: 'pdf', label, rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true }));
      return bytes;
    };
    const kept = await share(9_000_000, 'Kept');
    await share(500, 'Withdrawn');
    put(l.a, 'work_shared', { title: 'A second study of examples' });
    const word = l.b.shared.change(note(l, 'Taken back later'))!;
    await l.all(l.a, l.b, l.c, l.a);
    const epoch = async () => (await db.all<{ e: number; s: number }>('SELECT revocation_epoch AS e, sync_seq AS s FROM workspace'))[0]!;
    const before = await epoch();
    const revisions = await db.all('SELECT record_id, body FROM sync_revision ORDER BY record_id, version');
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/invitations`, { role: 'researcher', days: 7 });
    const file = await back();

    // After the backup: another file shared, a file withdrawn, words removed, a project closed to Ben, Cyd removed, an invitation open.
    const versions = async (w: GroupWorkspace) => (await w.filed((f) => f.versions('work_shared'))).versions;
    await share(700, 'Shared later');
    const gone = (await versions(l.a)).find((v) => v.fileName === 'Withdrawn.pdf')!;
    await l.a.filed((f) => f.withdraw(gone.grants[0]!.id));
    l.b.shared.change({ do: 'remove', id: word });
    await l.all(l.b);
    await l.choose();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.cyd}/remove`);
    const { invitation } = await l.ada.api<{ invitation: string }>('POST', `/v1/workspaces/${l.ws}/invitations`, { role: 'researcher', days: 1 });
    const top = await epoch();
    expect(top.e).toBeGreaterThan(before.e);

    expect(await bringBack(file)).toMatchObject({ toConfirm: 0, workspaces: 1, about: { files: 2, missing: [] } });
    expect(await db.all('SELECT id FROM file_grant g WHERE NOT EXISTS (SELECT 1 FROM file_version v WHERE v.workspace_id = g.workspace_id AND v.id = g.version_id)')).toEqual([]);
    const now = await epoch();
    expect(now.e).toBeGreaterThan(top.e);
    expect(now.s).toBeGreaterThan(top.s);
    expect(await db.all('SELECT record_id, body FROM sync_revision ORDER BY record_id, version')).toEqual(revisions);
    // No session of before opens anything.
    expect(await l.a.exchange()).toMatchObject({ status: 'signed-out' });
    await l.ada.signIn();
    await l.ben.signIn();
    await l.all(l.a, l.b);
    expect(title(l.a)).toBe('A second study of examples');
    const members = await l.ada.api<{ members: { id: string }[] }>('GET', `/v1/workspaces/${l.ws}/members`);
    expect(members.members.map((m) => m.id).sort()).toEqual([l.ids.ada, l.ids.ben].sort());
    // The bytes are those that were shared; the withdrawn file is given to nobody.
    const listed = await versions(l.b);
    expect(listed.map((v) => v.fileName)).toEqual(['Kept.pdf']);
    expect(Buffer.compare((await l.b.filed((f) => f.open('work_shared', listed[0]!.id))).bytes, kept)).toBe(0);
    expect(said(l.b)).not.toContain('Taken back later');
    expect(said(l.a)).not.toContain('Taken back later');
    expect(l.b.shared.view({ workId: 'work_shared' })[0]).toMatchObject({ id: word, removedBy: l.ids.ben });
    // Ben sees the closed project no more, and the server says so with its signature: it leaves Ben's computer.
    expect(l.b.records.get('place_pair')).toBeNull();
    // Cyd signs in and is told the same as before the restore: the copy goes.
    expect(await l.c.exchange()).toMatchObject({ status: 'signed-out' });
    await l.cyd.signIn();
    expect(await l.c.exchange()).toMatchObject({ status: 'locked' });
    // The open invitation is void, and is not shown as open.
    expect(await db.all('SELECT revoked_at IS NOT NULL AS void FROM invitation WHERE consumed_at IS NULL')).toEqual([{ void: 1 }]);
    const dan = await l.cyd.ask('POST', '/v1/invitations/redeem', { secret: parseInvitation(invitation)!.secret });
    expect(dan.status).toBeGreaterThanOrEqual(400);
  });

  it('a removed computer is still told, with its old sign-in, that it was removed', async () => {
    const l = await lab();
    const file = await back();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.cyd}/remove`);
    // Ben's other computer removes this one.
    const other = await person('ben');
    await other.api('POST', `/v1/devices/${l.ben.deviceId}/revoke`);
    await bringBack(file);
    expect(await db.all('SELECT id FROM device WHERE revoked_at IS NOT NULL')).toEqual([{ id: l.ben.deviceId }]);
    expect(await l.b.exchange()).toMatchObject({ status: 'locked' });
  });

  it('without the ledger only the named owner is in; everyone else waits for approval', async () => {
    const l = await lab();
    const file = await back();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.cyd}/remove`);
    const old = data;
    db.close();
    await expect(restore({ file, key, into: path.join(dir, 'no'), newServerKey: true, owners: ['ben@example.org'] })).rejects.toThrow(/owner of every group/);
    expect(fs.readdirSync(dir).filter((n) => n.startsWith('.restoring') || n === 'no')).toEqual([]);
    db = new SqliteDb(path.join(old, DATA.database));
    expect(await bringBack(file, { owners: [' Ada@example.org '] })).toMatchObject({ toConfirm: 2 });
    await again([l.a, l.ada], [l.b, l.ben]);
    await l.all(l.a);
    expect(await l.b.exchange()).not.toMatchObject({ status: 'done' });
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.ben}/approve`);
    await l.all(l.b);
    expect(title(l.b)).toBe('A study of examples');
  });

  it('an older database put back by hand is refused, also when only a record changed since', async () => {
    const l = await lab();
    await ledger.close();
    const put1 = async () => {
      const copy = path.join(dir, `older-${randomBytes(4).toString('hex')}`);
      await db.run('VACUUM INTO ?', [copy]);
      return copy;
    };
    const older = await put1();
    put(l.a, 'work_shared', { title: 'Newer' });
    await l.all(l.a);
    await ledger.close();
    const now = await put1();
    db.close();
    const use = (copy: string) => {
      for (const n of [DATA.database, `${DATA.database}-wal`, `${DATA.database}-shm`]) fs.rmSync(path.join(data, n), { force: true });
      fs.copyFileSync(copy, path.join(data, DATA.database));
    };
    use(older);
    await expect(start(data)).rejects.toThrow(/older than the access ledger/);
    db.close();
    use(now);
    await start(data);
  });

  it('an older database in which only a right has changed since is refused too', async () => {
    const l = await lab();
    const at = () => db.all('SELECT sync_seq FROM workspace');
    const older = path.join(dir, 'older');
    await db.run('VACUUM INTO ?', [older]);
    const before = await at();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.cyd}/role`, { role: 'viewer' });
    expect(await at()).toEqual(before);
    db.close();
    for (const n of [DATA.database, `${DATA.database}-wal`, `${DATA.database}-shm`]) fs.rmSync(path.join(data, n), { force: true });
    fs.copyFileSync(older, path.join(data, DATA.database));
    await expect(start(data)).rejects.toThrow(/older than the access ledger/);
  });

  it('a change of access is written to the ledger before it is answered; where that fails, so does the request', async () => {
    const l = await lab();
    const kept = () => JSON.parse(fs.readFileSync(path.join(data, DATA.ledger), 'utf8')) as { tables: { workspace_member: { id: string; status: string }[] } };
    const status = () => kept().tables.workspace_member.find((m) => m.id === l.ids.cyd)!.status;
    failLedger = true;
    expect((await l.ada.ask('POST', `/v1/workspaces/${l.ws}/members/${l.ids.cyd}/remove`)).status).toBe(500);
    expect(status()).toBe('active');
    failLedger = false;
    // The next change of any kind writes what is missing.
    put(l.a, 'work_shared', { title: 'Any change' });
    await l.all(l.a);
    expect(status()).toBe('removed');
    // An ordinary change of a record writes nothing.
    const at = fs.statSync(path.join(data, DATA.ledger)).mtimeMs;
    put(l.a, 'work_shared', { title: 'Another' });
    await l.all(l.a);
    expect(fs.statSync(path.join(data, DATA.ledger)).mtimeMs).toBe(at);
  });
});

describe('what computers hold that is newer than the backup', () => {
  it('stays, waits for one decision, and is sent again; others take it', async () => {
    const l = await lab();
    const file = await back();
    put(l.a, 'work_shared', { title: 'Corrected by Ada' });
    await l.all(l.a, l.b);
    newPaper(l, l.b, 'newer', 'Found after the backup');
    const own = l.b.shared.change(note(l, 'Ben after the backup'))!;
    l.a.shared.change(note(l, 'Ada after the backup'));
    await l.all(l.b, l.a, l.b);
    // Not sent yet when the server is lost: Ben's abstract.
    put(l.b, 'work_shared', { abstract: 'Written offline' });
    await bringBack(file);
    await again([l.a, l.ada], [l.b, l.ben]);

    await l.all(l.b);
    // Nothing went before all was asked for.
    expect(requests.filter((r) => /records/.test(r) && !/401/.test(r)).slice(0, 2)).toEqual(['POST records 409', 'GET records 400']);
    expect(l.b.restored).toMatchObject({ waits: true, lost: 1, backupAt: expect.any(String) });
    expect(title(l.b)).toBe('Corrected by Ada');
    expect(title(l.b, 'work_newer')).toBe('Found after the backup');
    expect(heldIds(l.b)).toEqual([['restored', [own, 'place_newer', 'work_newer', 'work_shared'].sort()]]);
    expect(said(l.b)).toEqual(['Ben after the backup']);
    // Nothing of it reached the server by itself.
    expect(JSON.stringify(await db.all('SELECT body FROM sync_record'))).not.toMatch(/Corrected by Ada|after the backup|Written offline/);

    await l.all(l.a);
    // Ada's own note waits there. Ben's went to no server: it can be read, and nothing else, until he sends it again.
    expect(l.a.shared.overview().words).toMatchObject([{ words: 'Ben after the backup', lost: true }]);
    expect([said(l.a), lostHere(l.a)]).toMatchObject([['Ada after the backup'], [{ text: 'Ben after the backup', authorId: l.ids.ben, may: { edit: false, remove: false, comment: false } }]]);
    expect(() => l.a.shared.change({ do: 'comment', on: own, text: 'Me too' })).toThrow(/does not have this since it was restored/);
    l.b.decide({ do: 'retry', id: l.b.issues().held[0]!.id });
    await l.all(l.b, l.a);
    expect(l.b.issues()).toEqual({ held: [], conflicts: [] });
    // What Ben sent is what Ada has: only her note is left to decide.
    expect(l.a.issues().held.map((h) => h.records.map((r) => r.kind))).toEqual([['shared-annotation']]);
    expect(l.a.issues().conflicts).toEqual([]);
    expect(l.a.records.get('work_shared')!.data).toMatchObject({ title: 'Corrected by Ada', abstract: 'Written offline' });
    l.a.decide({ do: 'retry', id: l.a.issues().held[0]!.id });
    await l.all(l.a, l.b);
    for (const w of [l.a, l.b]) expect([said(w).sort(), lostHere(w)]).toEqual([['Ada after the backup', 'Ben after the backup'], []]);
    expect(l.b.restored).toMatchObject({ waits: false, lost: 0 });
    expect(l.b.shared.view({ workId: 'work_shared' }).map((i) => i.authorId).sort()).toEqual([l.ids.ada, l.ids.ben].sort());
    l.b.decide({ do: 'seen-restored' });
    expect(l.b.restored).toBeNull();
    // Told once: the next exchanges are ordinary ones.
    requests = [];
    put(l.b, 'work_shared', { title: 'Afterwards' });
    await l.all(l.b, l.a);
    expect(requests).not.toContain('POST records 409');
    expect([title(l.a), l.b.restored, l.a.issues().held]).toEqual(['Afterwards', null, []]);
  });

  it('the restored state instead: what the backup has takes its place, the rest goes to Trash', async () => {
    const l = await lab();
    const file = await back();
    put(l.a, 'work_shared', { title: 'Newer' });
    newPaper(l, l.a, 'newer', 'Found later');
    await l.all(l.a);
    await bringBack(file);
    await again([l.a, l.ada]);
    await l.all(l.a);
    l.a.decide({ do: 'discard', id: l.a.issues().held[0]!.id });
    await l.all(l.a);
    expect(title(l.a)).toBe('A study of examples');
    expect(l.a.records.get('work_newer')).toBeNull();
    expect(l.a.records.get('work_newer', { includeDeleted: true })).not.toBeNull();
    expect(l.a.issues().held).toEqual([]);
    expect(l.a.sync.counts().waiting).toBe(0);
  });

  it('a note someone else changed after the backup waits for its author only, and what was made and deleted since for nobody', async () => {
    const l = await lab();
    const id = l.a.shared.change(note(l, 'As in the backup'))!;
    await l.all(l.a, l.b);
    const file = await back();
    l.a.shared.change({ do: 'edit', id, patch: { text: 'Better words' }, seen: { text: 'As in the backup' } });
    newPaper(l, l.a, 'brief', 'Made and deleted');
    await l.all(l.a, l.b);
    l.a.records.remove('work_brief');
    await l.all(l.a, l.b);
    expect(said(l.b)).toEqual(['Better words']);
    await bringBack(file);
    await again([l.a, l.ada], [l.b, l.ben]);
    await l.all(l.b, l.a);
    expect([said(l.b), heldIds(l.b), l.b.sync.counts().waiting]).toEqual([['As in the backup'], [], 0]);
    expect([said(l.a), heldIds(l.a)]).toEqual([['Better words'], [['restored', [id]]]]);
    l.a.decide({ do: 'retry', id: l.a.issues().held[0]!.id });
    await l.all(l.a, l.b);
    expect(said(l.b)).toEqual(['Better words']);
  });

  it('a paper deleted since the backup is deleted on the restored server too, and what was said about it since goes with it', async () => {
    const l = await lab();
    const file = await back();
    const own = l.b.shared.change(note(l, 'Said before it was deleted'))!;
    // Ben's computer knows a later title, and not that the paper was deleted: nothing to ask him.
    put(l.b, 'work_shared', { title: 'Retitled before it was deleted' });
    await l.all(l.b, l.a);
    l.a.records.remove('work_shared');
    await l.all(l.a);
    await bringBack(file);
    expect(await db.all("SELECT deleted FROM sync_record WHERE id = 'work_shared'")).toEqual([{ deleted: 1 }]);
    await again([l.a, l.ada], [l.b, l.ben]);
    await l.all(l.a, l.b);
    for (const w of [l.a, l.b]) expect([title(w), heldIds(w), w.sync.counts().waiting]).toEqual([null, [], 0]);
    expect(l.b.records.get(own)).toBeNull();
  });

  it('without the ledger a paper of the backup that was deleted since waits with what was said about it, and comes back when the restored state is taken', async () => {
    const l = await lab();
    const file = await back();
    const own = l.b.shared.change(note(l, 'Said before it was deleted'))!;
    await l.all(l.b, l.a);
    l.a.records.remove('work_shared');
    await l.all(l.a, l.b);
    expect(title(l.b)).toBeNull();
    await bringBack(file, { owners: ['ada@example.org'] });
    await again([l.a, l.ada], [l.b, l.ben]);
    await approve(l, l.ids.ben);
    await l.all(l.b);
    expect(heldIds(l.b)).toEqual([['restored', [own, 'work_shared'].sort()]]);
    l.b.decide({ do: 'discard', id: l.b.issues().held[0]!.id });
    await l.all(l.b);
    expect([title(l.b), heldIds(l.b), l.b.sync.counts().waiting]).toEqual(['A study of examples', [], 0]);
    expect(l.b.records.get(own, { includeDeleted: true })).not.toBeNull();
  });

  it('a paper changed again while it waits goes with that change; the others still wait for the decision', async () => {
    const l = await lab();
    const file = await back();
    put(l.a, 'work_shared', { title: 'Newer' });
    newPaper(l, l.a, 'newer', 'Found later');
    await l.all(l.a);
    await bringBack(file);
    await again([l.a, l.ada]);
    await l.all(l.a);
    put(l.a, 'work_shared', { abstract: 'Written after the restore' });
    await l.all(l.a);
    expect(heldIds(l.a)).toEqual([['restored', ['place_newer', 'work_newer']]]);
    const there = await db.all<{ id: string; body: string }>("SELECT id, body FROM sync_record WHERE kind = 'work'");
    expect(there.map((r) => [r.id, JSON.parse(r.body)])).toMatchObject([['work_shared', { title: 'Newer', abstract: 'Written after the restore' }]]);
  });

  it('of many things that wait, enough are named; a copy that is locked says nothing of the restore', async () => {
    const l = await lab();
    const file = await back();
    for (let i = 0; i < 15; i++) newPaper(l, l.b, `many_${i}`, `Paper ${i}`);
    await l.all(l.b);
    await bringBack(file);
    await again([l.a, l.ada], [l.b, l.ben]);
    await l.all(l.b);
    expect(l.b.issues().held).toMatchObject([{ kind: 'restored', more: 10 }]);
    expect(l.b.issues().held[0]!.records).toHaveLength(20);
    expect(l.b.restored).not.toBeNull();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.ben}/remove`);
    expect(await l.b.exchange()).toMatchObject({ status: 'locked' });
    expect(l.b.restored).toBeNull();
  });

  it('a change made in time and not sent goes by itself; a change whose answer was lost is not sent twice', async () => {
    const l = await lab();
    put(l.a, 'work_shared', { title: 'Answer lost' });
    lost = (m, p) => m === 'POST' && p.endsWith('/records');
    expect(await l.a.exchange()).toMatchObject({ status: 'later' });
    lost = null;
    put(l.b, 'work_shared', { abstract: 'Not sent yet' });
    const file = await back();
    await bringBack(file);
    await again([l.a, l.ada], [l.b, l.ben]);
    await l.all(l.a, l.b, l.a);
    for (const w of [l.a, l.b]) {
      expect(w.records.get('work_shared')!.data).toMatchObject({ title: 'Answer lost', abstract: 'Not sent yet' });
      expect(w.issues()).toEqual({ held: [], conflicts: [] });
    }
  });

  it('a deletion made after the backup waits too; a restore that stops half-way goes on; a second restore is noticed', async () => {
    const l = await lab();
    newPaper(l, l.a, 'second', 'To be deleted');
    await l.all(l.a, l.b);
    const file = await back();
    l.a.records.remove('work_second');
    await l.all(l.a, l.b);
    await bringBack(file, { owners: ['ada@example.org'] });
    await again([l.a, l.ada], [l.b, l.ben]);
    lost = (m, p) => m === 'GET' && p.endsWith('/records');
    expect(await l.a.exchange()).toMatchObject({ status: 'later' });
    lost = null;
    await l.all(l.a);
    expect(heldIds(l.a)).toEqual([['restored', ['work_second']]]);
    expect(l.a.records.get('work_second')).toBeNull();
    l.a.decide({ do: 'retry', id: l.a.issues().held[0]!.id });
    await l.all(l.a);
    expect(await db.all("SELECT deleted FROM sync_record WHERE id = 'work_second'")).toEqual([{ deleted: 1 }]);
    put(l.a, 'work_shared', { title: 'After the first restore' });
    await l.all(l.a);
    await bringBack(file);
    await again([l.a, l.ada]);
    await l.all(l.a);
    // The deletion is in the ledger of the restored server.
    expect([heldIds(l.a), l.a.records.get('work_second')]).toEqual([[['restored', ['work_shared']]], null]);
    expect(title(l.a)).toBe('After the first restore');
  });

  describe('M28-01: whoever exchanges first, nobody’s newer work is written over', () => {
    /** Ben corrects the title, which Ada takes; then one of them adds an abstract the other does not hear of. */
    async function twice(ahead: 'ada' | 'ben') {
      const l = await lab();
      const file = await back();
      put(l.b, 'work_shared', { title: 'Corrected on Monday' });
      await l.all(l.b, l.a);
      const later = ahead === 'ada' ? l.a : l.b;
      put(later, 'work_shared', { abstract: 'Added on Tuesday' });
      await l.all(later);
      await bringBack(file);
      await again([l.a, l.ada], [l.b, l.ben]);
      return l;
    }
    const whole = { title: 'Corrected on Monday', abstract: 'Added on Tuesday' };
    const there = async () => JSON.parse((await db.all<{ body: string }>("SELECT body FROM sync_record WHERE id = 'work_shared'"))[0]!.body) as object;

    it('the other’s copy is older: it takes what was sent again, and holds nothing', async () => {
      const l = await twice('ben');
      await l.all(l.b);
      l.b.decide({ do: 'retry', id: l.b.issues().held[0]!.id });
      await l.all(l.b, l.a);
      expect(l.a.records.get('work_shared')!.data).toMatchObject(whole);
      expect(l.a.issues()).toEqual({ held: [], conflicts: [] });
      await l.all(l.a, l.b);
      expect(await there()).toMatchObject(whole);
      expect(l.b.records.get('work_shared')!.data).toMatchObject(whole);
    });

    it('the other’s copy is newer: what only it has waits, over what was sent', async () => {
      const l = await twice('ada');
      await l.all(l.b);
      l.b.decide({ do: 'retry', id: l.b.issues().held[0]!.id });
      await l.all(l.b, l.a);
      expect([heldIds(l.a), l.a.issues().conflicts]).toEqual([[['restored', ['work_shared']]], []]);
      expect(await there()).toMatchObject({ title: whole.title, abstract: 'Old' });
      l.a.decide({ do: 'retry', id: l.a.issues().held[0]!.id });
      await l.all(l.a, l.b);
      for (const s of [await there(), l.a.records.get('work_shared')!.data, l.b.records.get('work_shared')!.data]) expect(s).toMatchObject(whole);
    });

    it('a change made after the restore stands; another value from before is shown beside it, and only a decision takes it', async () => {
      const l = await twice('ada');
      await l.all(l.b);
      l.b.decide({ do: 'discard', id: l.b.issues().held[0]!.id });
      put(l.b, 'work_shared', { title: 'Ben afterwards' });
      await l.all(l.b, l.a);
      expect(l.a.issues().conflicts).toMatchObject([{ field: 'title', mine: 'Corrected on Monday', theirs: 'Ben afterwards' }]);
      expect(heldIds(l.a)).toEqual([['restored', ['work_shared']]]);
      l.a.decide({ do: 'retry', id: l.a.issues().held[0]!.id });
      await l.all(l.a);
      expect(await there()).toMatchObject({ title: 'Ben afterwards', abstract: 'Added on Tuesday' });
    });

    it('a paper the backup does not have, sent again by the one who has it as it was last', async () => {
      const l = await lab();
      const file = await back();
      newPaper(l, l.b, 'newer', 'First title');
      await l.all(l.b, l.a);
      put(l.b, 'work_newer', { title: 'Last title', abstract: 'Added' });
      await l.all(l.b);
      await bringBack(file);
      await again([l.a, l.ada], [l.b, l.ben]);
      await l.all(l.b);
      l.b.decide({ do: 'retry', id: l.b.issues().held[0]!.id });
      await l.all(l.b, l.a);
      expect(l.a.records.get('work_newer')!.data).toMatchObject({ title: 'Last title', abstract: 'Added' });
      expect(heldIds(l.a)).toEqual([]);
      expect(l.a.issues().conflicts).toMatchObject([{ field: 'title', mine: 'First title', theirs: 'Last title' }]);
    });
  });

  it('M28-06: in Trash in the backup, brought back and changed since: the change stays and is offered', async () => {
    const l = await lab();
    newPaper(l, l.a, 'second', 'As in the backup');
    await l.all(l.a);
    l.a.records.remove('work_second');
    await l.all(l.a, l.b);
    const file = await back();
    for (const id of ['work_second', 'place_second']) {
      const r = l.a.records.get<object>(id, { includeDeleted: true })!;
      if (r.meta.deletedAt) l.a.records.put(r.meta.type, r.data, { id, ownerId: r.meta.ownerId, restore: true });
    }
    await l.all(l.a);
    put(l.a, 'work_second', { title: 'Changed after it was back' });
    await l.all(l.a, l.b);
    const ledgerThen = copyOfLedger();
    await bringBack(file, { owners: ['ada@example.org'] });
    await again([l.a, l.ada], [l.b, l.ben]);
    await approve(l, l.ids.ben);
    await l.all(l.a, l.b);
    for (const w of [l.a, l.b]) {
      expect(title(w, 'work_second')).toBe('Changed after it was back');
      expect(w.issues().held.find((h) => h.records.some((r) => r.id === 'work_second'))).toMatchObject({ kind: 'deleted-there' });
    }
    // With the ledger it is there again, and only the change waits.
    await bringBack(file, { ledger: ledgerThen });
    expect(await db.all("SELECT deleted FROM sync_record WHERE id = 'work_second'")).toEqual([{ deleted: 0 }]);
  });

  it('M28-04: what others wrote stays to be read when nobody can send it again, until it is let go', async () => {
    const l = await lab();
    const file = await back();
    const page = l.b.shared.change({ do: 'write-page', projectId: l.open, workId: null, title: 'Long page', text: 'Much work', handout: false })!;
    const said1 = l.b.shared.change(note(l, 'Ben’s note'))!;
    await l.all(l.b, l.a);
    l.a.shared.change({ do: 'comment', on: said1, text: 'Ada on it' });
    l.b.shared.change({ do: 'comment', on: said1, text: 'Ben himself' });
    await l.all(l.a, l.b, l.a);
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.ben}/remove`);
    await bringBack(file);
    await again([l.a, l.ada]);
    await l.all(l.a);
    expect(l.a.shared.view({ projectId: l.open })).toMatchObject([{ id: page, lost: true, text: 'Much work', may: { edit: false } }]);
    expect(lostHere(l.a)).toMatchObject([{ id: said1, comments: [{ text: 'Ben himself', lost: true }, { text: 'Ada on it' }].sort((x) => (x.lost ? 1 : -1)) }]);
    expect(l.a.restored).toMatchObject({ lost: 3 });
    expect(() => l.a.shared.change({ do: 'edit', id: page, patch: { text: 'Mine' }, seen: { text: 'Much work' } })).toThrow(/Ask its author to send it again/);
    // It stays over further exchanges, and over another restore.
    await l.all(l.a);
    await bringBack(file);
    await again([l.a, l.ada]);
    await l.all(l.a);
    expect(l.a.shared.view({ projectId: l.open })).toMatchObject([{ id: page, lost: true }]);
    expect(JSON.stringify(await db.all('SELECT body FROM sync_record'))).not.toContain('Much work');
    expect(whileOpen(path.join(dir, 'ada'), ['Much work'])).not.toEqual([]);
    l.a.shared.change({ do: 'let-go', id: page });
    expect(whileOpen(path.join(dir, 'ada'), ['Much work'])).toEqual([]);
    expect([l.a.shared.view({ projectId: l.open }), l.a.records.get(page, { includeDeleted: true }), l.a.sync.counts().waiting]).toMatchObject([[], null, 0]);
    // With the comments on it, also Ada's own, which waited and belong to nothing else.
    l.a.shared.change({ do: 'let-go', id: said1 });
    expect([lostHere(l.a), l.a.issues().held, l.a.restored]).toMatchObject([[], [], { waits: false, lost: 0 }]);
    // Only what is lost can be let go like this.
    const mine = l.a.shared.change(note(l, 'Ada’s own'))!;
    expect(() => l.a.shared.change({ do: 'let-go', id: mine })).toThrow(/no longer here/);
  });

  it('M28-01: what a note said in the backup is told to its author only', async () => {
    const l = await lab();
    const id = l.b.shared.change(note(l, 'zyxearlier'))!;
    await l.all(l.b, l.a);
    await bringBack(await back());
    await again([l.a, l.ada], [l.b, l.ben]);
    await l.all(l.b);
    l.b.shared.change({ do: 'edit', id, patch: { text: 'Reworded' }, seen: { text: 'zyxearlier' } });
    await l.all(l.b);
    const told = async (p: typeof l.ada) => (await p.api<{ records: { id: string; body: object; restoredBody?: unknown }[] }>('GET', `/v1/workspaces/${l.ws}/records`)).records.find((r) => r.id === id);
    expect(await told(l.ada)).toMatchObject({ body: { text: 'Reworded' }, restoredBody: null });
    expect(await told(l.ben)).toMatchObject({ body: { text: 'Reworded' }, restoredBody: { text: 'zyxearlier' } });
    await l.all(l.a);
    expect([said(l.a), l.a.issues()]).toEqual([['Reworded'], { held: [], conflicts: [] }]);
  });

  it('M28-04: words taken back before the restore leave a computer that had not heard of it', async () => {
    const l = await lab();
    const before = l.b.shared.change(note(l, 'Removed before the backup'))!;
    await l.all(l.b);
    l.b.shared.change({ do: 'remove', id: before });
    await l.all(l.b);
    const file = await back();
    const id = l.b.shared.change(note(l, 'zyxtakenback'))!;
    await l.all(l.b, l.a);
    l.b.shared.change({ do: 'remove', id });
    await l.all(l.b);
    expect(said(l.a)).toEqual(['zyxtakenback']);
    await bringBack(file);
    // Only what the backup lacks: the other is in it as removed.
    expect(await db.all('SELECT removed FROM server_restore')).toEqual([{ removed: JSON.stringify([id]) }]);
    await again([l.a, l.ada], [l.b, l.ben]);
    await l.all(l.a, l.b);
    expect([said(l.a), lostHere(l.a), l.a.records.get(id, { includeDeleted: true })]).toEqual([[], [], null]);
    expect(whileOpen(path.join(dir, 'ada'), ['zyxtakenback'])).toEqual([]);
    expect(l.b.sync.counts().waiting).toBe(0);
  });

  it('M29-02: words taken back that their author was changing meanwhile are held for the author, not thrown away', async () => {
    const l = await lab();
    const file = await back();
    const id = l.b.shared.change(note(l, 'First wording'))!;
    await l.all(l.b, l.a);
    l.a.shared.change({ do: 'remove', id });
    await l.all(l.a);
    l.b.shared.change({ do: 'edit', id, patch: { text: 'zyxunsent wording' }, seen: { text: 'First wording' } });
    await bringBack(file);
    expect(await db.all('SELECT removed FROM server_restore')).toEqual([{ removed: JSON.stringify([id]) }]);
    await again([l.b, l.ben]);
    await l.all(l.b);
    expect(heldIds(l.b)).toEqual([['restored', [id]]]);
    expect(said(l.b)).toEqual(['zyxunsent wording']);
  });

  it('M28-08: a computer that comes after the restore is not told of it; a moderator’s removal that was not sent is kept', async () => {
    const l = await lab();
    const id = l.b.shared.change(note(l, 'Rude words'))!;
    await l.all(l.b, l.a, l.c);
    const file = await back();
    l.b.shared.change({ do: 'edit', id, patch: { text: 'Ruder words' }, seen: { text: 'Rude words' } });
    await l.all(l.b, l.a);
    l.a.shared.change({ do: 'remove', id });
    await bringBack(file);
    await again([l.a, l.ada]);
    await l.all(l.a);
    expect(heldIds(l.a)).toEqual([['restored', [id]]]);
    l.a.decide({ do: 'retry', id: l.a.issues().held[0]!.id });
    await l.all(l.a);
    expect(await db.all('SELECT deleted, removed_by IS NOT NULL AS r FROM sync_record WHERE id = ?', [id])).toEqual([{ deleted: 1, r: 1 }]);
    const { invitation } = await l.ada.api<{ invitation: string }>('POST', `/v1/workspaces/${l.ws}/invitations`, { role: 'researcher', days: 1, email: 'ben@example.org' });
    expect(invitation).toBeTruthy();
    const other = await person('ben');
    const fresh = await GroupWorkspace.open({ dir: path.join(dir, 'ben-second'), gateway, token: (r) => other.server.session.token(r), log: () => undefined,
      kept: { ...other.server.identity, workspaceId: l.ws, memberId: l.ids.ben, deviceId: other.deviceId, name: 'Synthetic lab' } });
    open.push(fresh);
    await l.all(fresh);
    expect([title(fresh), fresh.restored]).toEqual(['A study of examples', null]);
  });
});

describe('which ledger a restore takes (reviews M28-02, M28-03, M28-05)', () => {
  it('M28-02: restored twice with the same ledger, the second is noticed too, and nothing in between is lost', async () => {
    const l = await lab();
    const file = await back();
    await ledger.close();
    const first = copyOfLedger();
    await bringBack(file, { ledger: first });
    await again([l.a, l.ada], [l.b, l.ben]);
    put(l.a, 'work_shared', { title: 'In between' });
    await l.all(l.a, l.b);
    const epoch = async () => Number((await db.all<{ e: number }>('SELECT revocation_epoch AS e FROM workspace'))[0]!.e);
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.cyd}/remove`);
    const before = await epoch();
    await bringBack(file, { ledger: first });
    expect(await epoch()).toBeGreaterThan(before);
    await again([l.a, l.ada]);
    await l.all(l.a);
    expect([heldIds(l.a), l.a.restored?.waits]).toEqual([[['restored', ['work_shared']]], true]);
    l.a.decide({ do: 'retry', id: l.a.issues().held[0]!.id });
    await l.all(l.a);
    expect(JSON.stringify(await db.all("SELECT body FROM sync_record WHERE id = 'work_shared'"))).toContain('In between');
  });

  it('M28-02: on a machine whose clock is wrong the numbers rise above those of the ledger all the same', async () => {
    const l = await lab();
    const file = await back();
    put(l.a, 'work_shared', { title: 'After the backup' });
    await l.all(l.a);
    const last = Number((await db.all<{ v: number }>('SELECT MAX(version) AS v FROM sync_record'))[0]!.v);
    await bringBack(file, { now: '1970-01-01T00:00:00.001Z' });
    expect(Number((await db.all<{ f: number }>('SELECT floor AS f FROM server_restore'))[0]!.f)).toBeGreaterThan(Math.max(last, 100));
    await again([l.a, l.ada]);
    await l.all(l.a);
    expect(heldIds(l.a)).toEqual([['restored', ['work_shared']]]);
  });

  it('M29-02: a clock behind the backup and its ledger counts as theirs, for the numbers of this restore too', async () => {
    const l = await lab();
    const before = Date.now();
    const file = await back();
    const after = Date.now();
    while (Date.now() <= after) await new Promise((r) => setTimeout(r, 1));
    // Written after the backup, so the ledger is the later of the two.
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/projects/${l.open}/file-policy`, { policy: 'any-audience' });
    const newer = copyOfLedger();
    const floor = async () => Number((await db.all<{ f: number }>('SELECT max(floor) AS f FROM server_restore'))[0]!.f);
    await bringBack(file, { now: '1970-01-01T00:00:00.001Z', owners: ['ada@example.org'] });
    const withoutLedger = await floor();
    expect(withoutLedger).toBeGreaterThan(before);
    expect(withoutLedger).toBeLessThanOrEqual(after + 1);
    await bringBack(file, { now: '1970-01-01T00:00:00.001Z', ledger: newer });
    expect(await floor()).toBe(Date.parse((JSON.parse(fs.readFileSync(newer, 'utf8')) as { at: string }).at) + 1);
    expect(await floor()).toBeGreaterThan(withoutLedger);
  });

  it('M29-01: the state the backup had is kept for computers with something newer, however old it is', async () => {
    const l = await lab();
    const file = await back();
    put(l.a, 'work_shared', { title: 'Newer than the backup' });
    await l.all(l.a);
    await bringBack(file);
    await again([l.a, l.ada], [l.b, l.ben]);
    put(l.b, 'work_shared', { abstract: 'Ben goes on' });
    await l.all(l.b);
    await db.run("UPDATE sync_revision SET at = '2020-01-01T00:00:00.000Z'");
    await db.run("INSERT INTO sync_revision (workspace_id, record_id, version, body, deleted, by_member, at, replaced_by_op) SELECT workspace_id, record_id, 1, body, deleted, by_member, at, replaced_by_op FROM sync_revision WHERE record_id = 'work_shared' LIMIT 1");
    await records(db, () => new Date().toISOString()).cleanup();
    expect(await db.all("SELECT COUNT(*) AS n FROM sync_revision WHERE record_id = 'work_shared'")).toEqual([{ n: 1 }]);
    await l.all(l.a);
    expect(l.a.records.get('work_shared')!.data).toMatchObject({ title: 'Newer than the backup', abstract: 'Ben goes on' });
    expect(l.a.issues().conflicts).toEqual([]);
  });

  it('M28-02: restored without the ledger, then with it: the second is noticed, and changes are taken again', async () => {
    const l = await lab();
    const file = await back();
    await ledger.close();
    const first = copyOfLedger();
    await bringBack(file, { owners: ['ada@example.org'] });
    await again([l.a, l.ada]);
    put(l.a, 'work_shared', { title: 'In between' });
    await l.all(l.a);
    await bringBack(file, { ledger: first });
    await again([l.a, l.ada], [l.b, l.ben]);
    await l.all(l.a);
    expect(heldIds(l.a)).toEqual([['restored', ['work_shared']]]);
    put(l.b, 'work_shared', { abstract: 'Ben goes on' });
    await l.all(l.b);
    expect(JSON.stringify(await db.all("SELECT body FROM sync_record WHERE id = 'work_shared'"))).toContain('Ben goes on');
  });

  async function withFile() {
    const l = await lab();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/projects/${l.open}/file-policy`, { policy: 'any-audience' });
    const beforeSharing = copyOfLedger();
    const bytes = randomBytes(700);
    const p = path.join(dir, 'given.pdf');
    fs.writeFileSync(p, bytes);
    await l.a.filed((f) => f.share({ path: p, sha256: createHash('sha256').update(bytes).digest('hex'), size: 700, fileName: 'given.pdf' },
      { workId: 'work_shared', projectId: l.open, kind: 'pdf', label: 'Given', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true }));
    const withdraw = async () => l.a.filed(async (f) => f.withdraw((await f.versions('work_shared')).versions[0]!.grants[0]!.id));
    return { l, withdraw, beforeSharing };
  }

  it('M28-03: a ledger from before a role was lowered, or a file withdrawn, is refused for a backup made after it', async () => {
    const { l, withdraw, beforeSharing } = await withFile();
    const zero = await back();
    const early = copyOfLedger();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.cyd}/role`, { role: 'viewer' });
    const lowered = copyOfLedger();
    const one = await back();
    await withdraw();
    const two = await back();
    const now = copyOfLedger();
    db.close();
    const attempt = (file: string, ledgerFile: string, into: string) => restore({ file, key, into: path.join(dir, into), newServerKey: true, ledger: ledgerFile });
    for (const [file, old] of [[zero, beforeSharing], [one, early], [two, lowered]] as const) await expect(attempt(file, old, 'refused')).rejects.toThrow(/older than the backup/);
    // One that does not know a member or a project of the backup is of another server, whatever its numbers say.
    for (const table of ['workspace_member', 'project'] as const) {
      const other = JSON.parse(fs.readFileSync(now, 'utf8')) as { tables: Record<string, unknown[]> };
      expect(other.tables[table]!.pop()).toBeDefined();
      const name = path.join(dir, `without-${table}.json`);
      fs.writeFileSync(name, JSON.stringify(other));
      await expect(attempt(one, name, 'refused'), table).rejects.toThrow(/older than the backup/);
    }
    expect(fs.readdirSync(dir).filter((n) => n === 'refused' || n.startsWith('.restoring'))).toEqual([]);
    // One that is newer than the backup is what a restore is for.
    expect(await attempt(one, now, 'taken')).toMatchObject({ accessAt: expect.stringMatching(/^20/) });
    db = new SqliteDb(path.join(dir, 'taken', DATA.database));
    expect(await db.all('SELECT withdrawn_at IS NOT NULL AS w FROM file_grant')).toEqual([{ w: 1 }]);
  });

  it('M28-03: an older database put back by hand is refused when only a file was withdrawn since', async () => {
    const { withdraw } = await withFile();
    await ledger.close();
    const older = path.join(dir, 'older');
    await db.run('VACUUM INTO ?', [older]);
    await withdraw();
    db.close();
    for (const n of [DATA.database, `${DATA.database}-wal`, `${DATA.database}-shm`]) fs.rmSync(path.join(data, n), { force: true });
    fs.copyFileSync(older, path.join(data, DATA.database));
    await expect(start(data)).rejects.toThrow(/older than the access ledger/);
  });

  it('a file given to a further project since the backup is given to it again by hand; what was withdrawn stays so', async () => {
    const { l, withdraw } = await withFile();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/projects/${l.pair}/file-policy`, { policy: 'any-audience' });
    const file = await back();
    const p = path.join(dir, 'given.pdf');
    const give = (projectId: string) => l.a.filed((f) => f.share({ path: p, sha256: createHash('sha256').update(fs.readFileSync(p)).digest('hex'), size: 700, fileName: 'given.pdf' },
      { workId: 'work_shared', projectId, kind: 'pdf', label: 'Given', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true }));
    await withdraw();
    await give(l.pair);
    // A file that came and was withdrawn since is nowhere in the backup, and leaves nothing behind.
    const later = path.join(dir, 'later.pdf');
    fs.writeFileSync(later, randomBytes(300));
    await l.a.filed((f) => f.share({ path: later, sha256: createHash('sha256').update(fs.readFileSync(later)).digest('hex'), size: 300, fileName: 'later.pdf' },
      { workId: 'work_shared', projectId: l.open, kind: 'pdf', label: 'Later', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true }));
    await l.a.filed(async (f) => f.withdraw((await f.versions('work_shared')).versions.find((v) => v.label === 'Later')!.grants[0]!.id));
    await bringBack(file);
    expect(await db.all('SELECT id FROM file_grant g WHERE NOT EXISTS (SELECT 1 FROM file_version v WHERE v.id = g.version_id)')).toEqual([]);
    await again([l.a, l.ada]);
    await l.all(l.a);
    const live = () => db.all<{ p: string }>('SELECT project_id AS p FROM file_grant WHERE withdrawn_at IS NULL');
    expect(await live()).toEqual([]);
    await give(l.pair);
    expect(await live()).toEqual([{ p: l.pair }]);
  });

  it('M45-05: a ledger from before, with every shared file in it, is taken and written anew with those withdrawn alone', async () => {
    const { l } = await withFile();
    await ledger.close();
    const name = path.join(data, DATA.ledger);
    const now = JSON.parse(fs.readFileSync(name, 'utf8')) as { schema: number; grants?: number; mark?: string; tables: { file_grant: object[] } };
    expect([now.grants, now.tables.file_grant]).toEqual([1, []]);
    const before = { ...now, schema: now.schema - 1, tables: { ...now.tables, file_grant: await db.all<object>('SELECT * FROM file_grant') } };
    delete before.grants;
    fs.writeFileSync(name, JSON.stringify(before));
    const file = await back();
    const old = copyOfLedger();
    db.close();
    await start(data);
    expect(JSON.parse(fs.readFileSync(name, 'utf8'))).toMatchObject({ schema: now.schema, grants: 1, tables: { file_grant: [] } });
    // A restore takes the old form too.
    await bringBack(file, { ledger: old });
    await again([l.a, l.ada]);
    await l.all(l.a);
    expect((await l.a.filed((f) => f.versions('work_shared'))).versions).toHaveLength(1);
    // One that starts and finds its ledger true writes nothing.
    await ledger.close();
    const at = fs.statSync(path.join(data, DATA.ledger)).mtimeMs;
    db.close();
    await start(data);
    await ledger.close();
    expect(fs.statSync(path.join(data, DATA.ledger)).mtimeMs).toBe(at);
  });

  it('M45-02: the ledger follows the records too, every so many changes and once a day, so an older database is noticed', async () => {
    const l = await lab();
    const seen = () => Object.values((JSON.parse(fs.readFileSync(path.join(data, DATA.ledger), 'utf8')) as { seen: Record<string, number> }).seen)[0]!;
    const seq = async () => (await db.all<{ s: number }>('SELECT sync_seq AS s FROM workspace'))[0]!.s;
    const change = async (title: string) => { put(l.a, 'work_shared', { title }); await l.all(l.a); };
    await ledger.close();
    const from = seen();
    await change('One');
    expect(seen()).toBe(from);
    await db.run('UPDATE workspace SET sync_seq = ?', [from + SEEN_STEP - 2]);
    await change('Two');
    expect([seen(), await seq()]).toEqual([from, from + SEEN_STEP - 1]);
    await change('Three');
    expect([seen(), await seq()]).toEqual([from + SEEN_STEP, from + SEEN_STEP]);
    await change('Four');
    await tidy();
    expect(seen()).toBe(from + SEEN_STEP + 1);
  });

  it('M45-05: a restore with a ledger of thousands of rows is a few statements', async () => {
    const l = await lab();
    const file = await back();
    const kept = copyOfLedger();
    const text = JSON.parse(fs.readFileSync(kept, 'utf8')) as { at: string; tables: Record<string, object[]> };
    text.at = new Date(Date.now() + 1_000).toISOString();
    text.tables.deleted = [...Array.from({ length: 2_499 }, (_, i) => ({ workspace_id: l.ws, id: `gone_${i}`, version: 1, by_member: l.ids.ada, at: text.at })), { workspace_id: l.ws, id: 'place_pair', version: 1, by_member: l.ids.ada, at: text.at }];
    fs.writeFileSync(kept, JSON.stringify(text));
    let most = 0;
    const real = SqliteDb.prototype.batch;
    SqliteDb.prototype.batch = function batch(s) { most = Math.max(most, s.length); return real.call(this, s); };
    try {
      await bringBack(file, { ledger: kept });
    } finally {
      SqliteDb.prototype.batch = real;
    }
    expect(most).toBeLessThan(45);
    expect(await db.all("SELECT id, deleted, by_member AS m, at FROM sync_record WHERE id LIKE 'place_%' ORDER BY id")).toMatchObject([{ id: 'place_open', deleted: 0 }, { id: 'place_pair', deleted: 1, m: l.ids.ada, at: text.at }]);
  });

  it('a group made after the backup comes back empty, with its members and projects', async () => {
    const l = await lab();
    const file = await back();
    const second = await l.ben.server.create('Second lab');
    const p = await l.ben.api<{ projectId: string }>('POST', `/v1/workspaces/${second.workspaceId}/projects`, { name: 'New', visibility: 'group' });
    await bringBack(file);
    await l.ben.signIn();
    const { workspaces } = await l.ben.api<{ workspaces: { id: string; name: string }[] }>('GET', '/v1/workspaces');
    expect(workspaces.map((w) => w.name).sort()).toEqual(['Second lab', 'Synthetic lab']);
    expect(await db.all('SELECT id FROM project WHERE workspace_id = ?', [second.workspaceId])).toEqual([{ id: p.projectId }]);
    expect(await db.all('SELECT 1 FROM server_restore WHERE workspace_id = ?', [second.workspaceId])).toHaveLength(1);
  });

  it('M28-05: taken out of a project, deleted and brought back since the backup: as it was last, for everyone', async () => {
    const l = await lab();
    newPaper(l, l.a, 'second', 'Deleted in the backup');
    await l.all(l.a);
    l.a.records.remove('work_second');
    await l.all(l.a, l.b);
    const file = await back();
    const { data: second, meta } = l.a.records.get<object>('work_second', { includeDeleted: true })!;
    l.a.records.put('work', second, { id: 'work_second', ownerId: meta.ownerId, restore: true });
    l.a.records.remove('place_pair');
    await l.all(l.a);
    await bringBack(file);
    await again([l.a, l.ada], [l.b, l.ben]);
    // Ben’s computer had heard of neither.
    await l.all(l.b, l.a);
    for (const w of [l.a, l.b]) expect([title(w, 'work_second'), w.records.get('place_pair'), heldIds(w)]).toEqual(['Deleted in the backup', null, []]);
  });

  it('M28-05: a ledger written before the backup says nothing of what was deleted in it', async () => {
    const l = await lab();
    const early = copyOfLedger();
    l.a.records.remove('place_pair');
    await l.all(l.a);
    await bringBack(await back(), { ledger: early });
    expect(await db.all("SELECT deleted FROM sync_record WHERE id = 'place_pair'")).toEqual([{ deleted: 1 }]);
  });

  it('M28-05: without the ledger a file withdrawn since the backup is given again once members are approved: told to whoever restores', async () => {
    const { l, withdraw } = await withFile();
    const file = await back();
    await withdraw();
    const old = data;
    db.close();
    const into = path.join(dir, 'without');
    const text = await adminCommand(['restore', file, '--key', key, '--into', into, '--without-ledger', '--owner', 'ada@example.org', '--server-key', path.join(old, DATA.key)], {});
    expect(text).toMatch(/files that were withdrawn, removed words, deleted papers, and the roles and audiences of that time\. Look through them before you approve anyone/);
    expect(text).toContain(`The new access ledger is ${path.join(into, DATA.ledger)}`);
    await start(into);
    await l.ben.signIn();
    expect(await l.b.exchange()).not.toMatchObject({ status: 'done' });
    await l.ada.signIn();
    await approve(l, l.ids.ben);
    await l.all(l.b);
    expect((await l.b.filed((f) => f.versions('work_shared'))).versions).toHaveLength(1);
  });

  it('M28-09: a name changed without a change of access is in the ledger; a backup says when the ledger does not follow', async () => {
    const l = await lab();
    const file = await back();
    await db.run("UPDATE project SET name = 'Renamed' WHERE id = ?", [l.open]);
    put(l.a, 'work_shared', { title: 'Any change' });
    await l.all(l.a);
    expect(fs.readFileSync(path.join(data, DATA.ledger), 'utf8')).toContain('Renamed');
    const env = { RB_SERVER_DATA: data };
    const out = path.join(dir, 'disk');
    expect(await adminCommand(['backup', out, '--key', key], env)).not.toContain('WARNING');
    const behind = copyOfLedger();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.cyd}/remove`);
    expect(await adminCommand(['backup', out, '--key', key], { ...env, RB_SERVER_LEDGER: behind })).toMatch(/WARNING: the access ledger .* would refuse it/s);
    await bringBack(file);
    expect(await db.all('SELECT name FROM project WHERE id = ?', [l.open])).toEqual([{ name: 'Renamed' }]);
  }, 30_000);
});

describe('the backup file', () => {
  it('whoever opens it with its key finds no sign-in, no secret of the server and nothing an invitation is checked with', async () => {
    const l = await lab();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/invitations`, { role: 'researcher', days: 7 });
    const verifiers = (await db.all<{ verifier: string }>('SELECT verifier FROM invitation')).map((r) => String(r.verifier));
    const secrets = (await db.all<{ value: Uint8Array }>('SELECT value FROM server_secret')).map((r) => Buffer.from(r.value).toString('hex'));
    expect([verifiers.length, secrets.length > 0, (await db.all('SELECT 1 FROM token')).length > 0]).toEqual([3, true, true]);
    const parts: Buffer[] = [];
    await readBackup(await back(), Buffer.from(fs.readFileSync(key, 'utf8').trim(), 'base64url'), (e) => ({ piece: (p) => { if (e.name === 'database') parts.push(Buffer.from(p)); }, end: () => undefined }));
    const opened = path.join(dir, 'opened.sqlite');
    const bytes = Buffer.concat(parts);
    fs.writeFileSync(opened, bytes);
    // Nor in pages of the file that are no longer used (review M28-10): what is searched for is what the server keeps.
    const hashes = [...(await db.all<{ h: unknown }>('SELECT hash AS h FROM token')), ...(await db.all<{ h: unknown }>('SELECT value AS h FROM server_secret')), ...(await db.all<{ h: unknown }>('SELECT verifier AS h FROM invitation'))]
      .map((r) => (typeof r.h === 'string' ? Buffer.from(r.h) : Buffer.from(r.h as Uint8Array)));
    expect(hashes.length).toBeGreaterThan(6);
    expect(bytes.includes('Synthetic lab')).toBe(true);
    expect(hashes.filter((h) => bytes.includes(h))).toEqual([]);
    const copy = new SqliteDb(opened);
    try {
      for (const t of ['token', 'session', 'sign_in_challenge', 'file_upload']) expect(await copy.all(`SELECT * FROM ${t}`), t).toEqual([]);
      expect((await copy.all<{ verifier: string }>('SELECT verifier FROM invitation')).filter((r) => verifiers.includes(String(r.verifier)))).toEqual([]);
      expect((await copy.all<{ value: Uint8Array }>('SELECT value FROM server_secret')).filter((r) => secrets.includes(Buffer.from(r.value).toString('hex')))).toEqual([]);
      expect(await copy.all('SELECT name FROM workspace')).toEqual([{ name: 'Synthetic lab' }]);
    } finally {
      copy.close();
    }
  });

  it('holds no word as text and no credential, and is refused with another key, changed or cut short', async () => {
    const l = await lab();
    const { file, about } = await backup({ data, out: path.join(dir, 'backups'), key });
    expect(about).toMatchObject({ workspaces: 1, missing: [] });
    expect(fs.readdirSync(path.join(dir, 'backups'))).toEqual([path.basename(file)]);
    expect(fs.readdirSync(data).filter((n) => n.startsWith('.backup'))).toEqual([]);
    const bytes = fs.readFileSync(file);
    for (const s of ['SQLite format', 'study of examples', 'example.org']) expect(bytes.includes(s), s).toBe(false);
    const other = path.join(dir, 'keys', 'other');
    createBackupKey(other);
    await expect(verifyBackup({ file, key: other })).rejects.toThrow(/another backup key/);
    const changed = (b: Buffer) => {
      const f = path.join(dir, 'changed');
      fs.writeFileSync(f, b);
      return verifyBackup({ file: f, key });
    };
    const flipped = Buffer.from(bytes);
    flipped[bytes.length >> 1]! ^= 1;
    await expect(changed(flipped)).rejects.toThrow(/damaged or incomplete/);
    await expect(changed(bytes.subarray(0, bytes.length - 5))).rejects.toThrow(/damaged or incomplete/);
    await expect(changed(Buffer.concat([bytes, Buffer.from('x')]))).rejects.toThrow(/damaged or incomplete/);
    // Without its last frame it is cut between two frames, where every frame left is whole.
    let at = 46;
    let last = at;
    while (at < bytes.length) { last = at; at += 4 + bytes.readUInt32BE(at); }
    await expect(changed(bytes.subarray(0, last))).rejects.toThrow(/damaged or incomplete/);
    await expect(changed(Buffer.from('something else entirely, long enough to hold a header'))).rejects.toThrow(/not a backup/);
    // Inside: no session, token or secret that the server uses.
    const secret = (await db.all<{ value: Uint8Array }>("SELECT value FROM server_secret WHERE name = 'cursor'"))[0]!.value;
    db.close();
    const into = path.join(dir, 'look');
    await restore({ file, key, into, newServerKey: true, owners: ['ada@example.org'] });
    const inside = new SqliteDb(path.join(into, DATA.database));
    expect(await inside.all('SELECT (SELECT COUNT(*) FROM token) AS t, (SELECT COUNT(*) FROM session) AS s')).toEqual([{ t: 0, s: 0 }]);
    expect(Buffer.compare((await inside.all<{ value: Uint8Array }>("SELECT value FROM server_secret WHERE name = 'cursor'"))[0]!.value, secret)).not.toBe(0);
    inside.close();
    expect(fs.readFileSync(path.join(into, DATA.key), 'utf8')).not.toBe(fs.readFileSync(path.join(data, DATA.key), 'utf8'));
    expect(l.ws).toBeTruthy();
  });

  it('M28-07: gets its name also on a disk without hard links, and never the name of another', async () => {
    await lab();
    const at = '2026-12-19T10:00:00.000Z';
    const out = path.join(dir, 'exfat');
    const real = fs.linkSync;
    // The server's own file store is on a disk that has them.
    const link = vi.spyOn(fs, 'linkSync').mockImplementation((a, b) => { if (!String(b).startsWith(out)) return real(a, b); throw Object.assign(new Error('operation not permitted, link'), { code: 'EPERM' }); });
    try {
      const { file } = await backup({ data, out, key, now: () => at });
      expect(link.mock.calls.filter(([, b]) => String(b).startsWith(out))).toHaveLength(1);
      expect(fs.readdirSync(out)).toEqual([path.basename(file)]);
      expect(await verifyBackup({ file, key })).toMatchObject({ at });
      const bytes = fs.readFileSync(file);
      await expect(backup({ data, out, key, now: () => at })).rejects.toThrow();
      expect(Buffer.compare(fs.readFileSync(file), bytes)).toBe(0);
      expect(fs.readdirSync(out)).toHaveLength(1);
    } finally {
      link.mockRestore();
    }
  });

  it('made while a file is being shared: the file is whole in it, or not there at all', async () => {
    const { l, p, s, how } = await (async () => {
      const l0 = await lab();
      await l0.ada.api('POST', `/v1/workspaces/${l0.ws}/projects/${l0.open}/file-policy`, { policy: 'any-audience' });
      const bytes = randomBytes(300_000);
      const p0 = path.join(dir, 'under-way.pdf');
      fs.writeFileSync(p0, bytes);
      return { l: l0, p: bytes, s: { path: p0, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, fileName: 'x.pdf' },
        how: { workId: 'work_shared', projectId: l0.open, kind: 'pdf' as const, label: 'Preprint', rights: { basis: 'own-work' as const, licence: '', unpublished: false, institutionApproved: false }, confirmed: true } };
    })();
    let made: Promise<string>[] = [];
    // A backup at every request of the sharing.
    lost = (method, at) => { if (method !== 'GET') made.push(backup({ data, out: path.join(dir, 'backups', String(made.length)), key }).then((r) => r.file)); void at; return false; };
    await l.a.filed((f) => f.share(s, how));
    lost = null;
    const files = await Promise.all(made);
    made = [];
    expect(files.length).toBeGreaterThan(1);
    for (const f of files) expect((await verifyBackup({ file: f, key })).missing).toEqual([]);
    await bringBack(files[0]!);
    expect([await db.all('SELECT 1 FROM file_version'), await db.all('SELECT 1 FROM file_upload')]).toEqual([[], []]);
    await bringBack(files.at(-1)!, { ledger: path.join(dir, 'server', DATA.ledger) });
    await l.ada.signIn();
    const got = (await l.a.filed((f) => f.versions('work_shared'))).versions;
    for (const v of got) expect(Buffer.compare((await l.a.filed((f) => f.open('work_shared', v.id))).bytes, p)).toBe(0);
  });

  it('a file missing on the server is named, and whoever has it can share it again after the restore', async () => {
    const l = await lab();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/projects/${l.open}/file-policy`, { policy: 'any-audience' });
    const bytes = randomBytes(700);
    const p = path.join(dir, 'source.pdf');
    fs.writeFileSync(p, bytes);
    const s = { path: p, sha256: createHash('sha256').update(bytes).digest('hex'), size: 700, fileName: 'x.pdf' };
    const how = { workId: 'work_shared', projectId: l.open, kind: 'pdf' as const, label: 'Preprint', rights: { basis: 'own-work' as const, licence: '', unpublished: false, institutionApproved: false }, confirmed: true };
    await l.a.filed((f) => f.share(s, how));
    fs.rmSync(path.join(data, DATA.files, 'u'), { recursive: true });
    const { file, about } = await backup({ data, out: path.join(dir, 'backups'), key });
    expect(about.missing).toHaveLength(1);
    await bringBack(file);
    await l.ada.signIn();
    await l.ben.signIn();
    await l.a.filed((f) => f.share(s, how));
    await l.all(l.b);
    const [v] = (await l.b.filed((f) => f.versions('work_shared'))).versions;
    expect(Buffer.compare((await l.b.filed((f) => f.open('work_shared', v!.id))).bytes, bytes)).toBe(0);
  });

  it('the commands: key, backup, check and restore; a wrong use says how, and nothing is written over', async () => {
    const l = await lab();
    const env = { RB_SERVER_DATA: data };
    const k = path.join(dir, 'keys', 'second');
    const secret = await adminCommand(['backup-key', k], env);
    expect(secret).not.toContain(fs.readFileSync(k, 'utf8').trim());
    await expect(adminCommand(['backup-key', k], env)).rejects.toThrow(/never replaced/);
    const out = path.join(dir, 'disk');
    const text = await adminCommand(['backup', out, '--key', k], env);
    expect(text).toMatch(/Backed up to .* and read back: 1 groups, 3 records, 0 files/);
    const file = path.join(out, fs.readdirSync(out)[0]!);
    expect(await adminCommand(['verify-backup', file, '--key', k], {})).toMatch(/is whole/);
    await expect(adminCommand(['backup', path.join(data, 'b'), '--key', k], env)).rejects.toThrow(/outside the server/);
    await expect(adminCommand(['backup', path.join(dir, 'keys'), '--key', k], env)).rejects.toThrow(/another place/);
    for (const bad of [['nothing'], ['constructor'], ['backup'], ['backup', out], ['backup', out, '--into', 'x'], ['restore', file, '--key', k, '--into', 'x', '--new-server-key'],
      ['restore', file, '--key', k, '--into', 'x', '--new-server-key', '--without-ledger'], ['restore', file, '--key', k, '--into', 'x', '--ledger', 'l', '--owner', 'o', '--new-server-key'],
      ['restore', file, '--key', k, '--into', 'x', '--ledger', 'l']]) await expect(adminCommand(bad, env), bad.join(' ')).rejects.toThrow(/Commands/);
    db.close();
    const args = ['restore', file, '--key', k, '--ledger', path.join(data, DATA.ledger), '--server-key', path.join(data, DATA.key), '--into'];
    await expect(adminCommand([...args, data], {})).rejects.toThrow(/never writes over/);
    const into = path.join(dir, 'new');
    fs.mkdirSync(into);
    expect(await adminCommand([...args, into], {})).toMatch(/Everyone signs in again/);
    // The ledger of another server is refused.
    const other = path.join(dir, 'another-server');
    await start(other);
    await person('ada');
    await ledger.close();
    db.close();
    await expect(restore({ file, key: k, into: path.join(dir, 'mixed'), ledger: path.join(other, DATA.ledger), newServerKey: true })).rejects.toThrow(/not the one of the server/);
    expect(fs.existsSync(path.join(dir, 'mixed'))).toBe(false);
    expect(l.ws).toBeTruthy();
  });
});
