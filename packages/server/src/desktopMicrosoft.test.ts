import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { oneDriveWith } from '@researchbase/adapters-microsoft/oneDrive';
import { FakeGraph, said } from '@researchbase/adapters-microsoft/testing';
import type { FetchLike } from '../../core/src/net/gateway';
import { InProcessExtractor } from '../../core/src/pdf/inProcess';
import { LocalCore } from '../../core/src/service/localCore';
import { syntheticPdf } from '../../core/src/testing';
import { openServer } from './bootstrap';
import { oidcVerifier } from './identity';
import { generateKeys, type ServerKeys } from './keys';
import { createBackupKey } from './node/admin';
import { digest } from './node/fileBlobs';
import { openFileStore } from './node/fileStore';
import { SqliteDb } from './node/sqliteDb';
import { memoryRateLimiter } from './rateLimit';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp } from './testing/idp';

/**
 * A group at work with its files in a SharePoint library while a member copies backups to OneDrive (TC-MS-02): two whole
 * cores and the server's application. Microsoft is a stand-in made from its documentation, one for each of the two.
 */
const ORIGIN = 'http://127.0.0.1:8787';
const APP = '11111111-2222-3333-4444-555555555555';
const TENANT = '99999999-2222-3333-4444-555555555555';
const RESOURCES = path.dirname(createRequire(path.resolve('../core/package.json')).resolve('pdfjs-dist/package.json'));
let [idp, keys]: [TestIdp, ServerKeys] = [null!, null!];
let [dir, data]: [string, string] = ['', ''];
let [db, app]: [SqliteDb, Hono] = [null!, null!];
let [library, drive]: [FakeGraph, FakeGraph] = [null!, null!];
let open: LocalCore[] = [];
let log: string[] = [];
let env: Record<string, string> = {};

beforeAll(async () => { idp = await startTestIdp(); keys = (await generateKeys()).keys; });
afterAll(async () => { await idp.close(); });
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-microsoft-'));
  data = path.join(dir, 'server');
  fs.mkdirSync(data);
  [library, drive, log] = [new FakeGraph(), new FakeGraph(), []];
  createBackupKey(path.join(dir, 'files.key'));
  fs.writeFileSync(path.join(dir, 'secret'), 'the-secret');
  env = { RB_SHAREPOINT_DRIVE: library.drive, RB_SHAREPOINT_TENANT: TENANT, RB_SHAREPOINT_CLIENT_ID: APP, RB_SHAREPOINT_SECRET_FILE: path.join(dir, 'secret'), RB_SHAREPOINT_KEY_FILE: path.join(dir, 'files.key') };
  db = new SqliteDb(path.join(data, 'server.sqlite'));
  await serve();
});
/** Starts the server's application, as after a restart. */
async function serve(): Promise<void> {
  const blobs = await openFileStore(data, env, (l) => log.push(l), { send: library.service, links: library.link, sleep: async () => undefined });
  app = (await openServer({
    workspaceCreators: 'anyone', db, blobs, keys, now: () => new Date().toISOString(), origin: ORIGIN, log: (l) => log.push(l),
    identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
  })).app;
}
afterEach(() => {
  for (const c of open) c.close();
  open = [];
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

let nonce = '';
const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const network: FetchLike = async (url, init) => {
  const u = new URL(url);
  if (u.origin === ORIGIN) return app.request(url, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}) });
  if (u.host === 'graph.microsoft.com') return drive.graph(url, init);
  if (u.host !== 'login.microsoftonline.com') return fetch(url, init as RequestInit);
  const now = Math.floor(Date.now() / 1000);
  const id = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, tid: TENANT, aud: APP, sub: 's', nonce, iat: now, exp: now + 3600, preferred_username: 'ada@example.org' })}.c2ln`;
  return Response.json({ token_type: 'Bearer', scope: 'Files.ReadWrite.AppFolder', expires_in: 3600, access_token: drive.token, refresh_token: 'refresh', id_token: id });
};
async function person(who: string): Promise<LocalCore> {
  const mine = new Map<string, string>();
  const core = await LocalCore.open({
    dataDir: path.join(dir, who), network: { fetch: network, files: drive.link }, extractor: new InProcessExtractor(RESOURCES), backupPlace: oneDriveWith(async () => undefined),
    host: {
      secrets: { get: async (k) => mine.get(k) ?? null, set: async (k, v) => { mine.set(k, v); }, delete: async (k) => { mine.delete(k); } },
      openBrowser: async (url) => {
        const u = new URL(url);
        if (u.host !== 'login.microsoftonline.com') { await fetch(await idp.browse(url, who)); return true; }
        nonce = u.searchParams.get('nonce')!;
        const back = new URL(u.searchParams.get('redirect_uri')!);
        setTimeout(() => http.get({ host: '127.0.0.1', port: back.port, path: `${back.pathname}?code=c&state=${encodeURIComponent(u.searchParams.get('state')!)}`, headers: { host: back.host } }, (r) => r.resume()), 0);
        return true;
      },
    },
  });
  open.push(core);
  return core;
}

/** Ada has a group with Ben and a project that shares files; `paper` puts one more there with a PDF. */
async function lab() {
  const ada = await person('ada');
  const { workspaceId: ws } = await ada.groupCreate(ORIGIN, 'Synthetic lab', idp.issuer);
  await ada.groupSetSchedule({ frequency: 'manual', minutes: 15 });
  await ada.groupAdminChange(ws, { do: 'create-project', name: 'Shared', visibility: 'group' });
  const projectId = (await ada.groupAdmin(ws)).projects[0]!.id;
  await ada.groupAdminChange(ws, { do: 'file-policy', projectId, policy: 'any-audience' });
  await ada.groupExchange();
  const { invitation } = await ada.groupInvite(ws, { role: 'researcher', days: 1, email: 'ben@example.org' });
  const ben = await person('ben');
  await ben.groupJoin(invitation, idp.issuer);
  await ben.groupSetSchedule({ frequency: 'manual', minutes: 15 });
  const add = async (title: string) => {
    const { workId: own } = await ada.importPdf(syntheticPdf([[title, `Words of ${title}.`]]), `${title}.pdf`);
    await ada.whenTextReady();
    await ada.updateWork(own, { title });
    await ada.groupAddPapers(ws, [own], projectId, null);
    await ada.groupExchange();
    const workId = (await ada.groupLibrary(ws)).papers.find((p) => p.title === title)!.id;
    const version = ada.getSnapshot().works.find((w) => w.work.id === own)!.versions[0]!.version.id;
    return { workId, share: () => ada.groupShareVersion(ws, version, { workId, projectId, kind: 'pdf', label: title, rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true }) };
  };
  const read = async (workId: string) => {
    await ben.groupExchange();
    const { versions } = await ben.groupVersions(ws, workId, true);
    return (await ben.groupText(ws, workId, versions[0]!.id)).pages[0]!.text;
  };
  /** Ordinary work of the group goes on: a paper of Ada's reaches Ben. */
  const works = async (title: string) => { const p = await add(title); await ben.groupExchange(); expect((await ben.groupLibrary(ws)).papers.map((x) => x.id)).toContain(p.workId); return p; };
  return { ada, ben, ws, add, read, works };
}
const ready = async (core: LocalCore) => { await core.setOneDrive({ clientId: APP }); await core.connectOneDrive(); await core.backupKey(); await core.backupKeyKept(); };
const objects = () => [...library.files.values()].filter((f) => f.folder);

it('a group’s files lie in the library, unreadable there, while its member’s copies go to OneDrive (TC-MS-02)', async () => {
  const l = await lab();
  const first = await l.add('First paper');
  expect(await first.share()).toMatchObject({ shared: true });
  expect(await l.read(first.workId)).toContain('Words of First paper.');
  expect(objects()).toHaveLength(1);
  for (const f of library.files.values()) expect(Buffer.from(f.bytes).toString('latin1')).not.toMatch(/%PDF|First paper/);
  expect(fs.existsSync(path.join(data, 'files'))).toBe(false);

  await ready(l.ada);
  await l.ada.copyToOneDrive();
  const [copy] = await l.ada.oneDriveCopies();
  expect(drive.files.size).toBe(1);
  // What comes back from there is the backup as it was made, and the two places know nothing of each other.
  const made = fs.readdirSync(path.join(dir, 'ada'), { recursive: true, withFileTypes: true }).find((e) => e.name === 'manifest.json')!.parentPath;
  const all = (d: string) => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => { const f = path.join(e.parentPath, e.name); return `${path.relative(d, f)} ${digest(fs.readFileSync(f))}`; }).sort();
  fs.renameSync(made, path.join(dir, 'aside'));
  expect(await l.ada.fetchFromOneDrive(copy!.id)).toBe(path.basename(made));
  expect(all(made)).toEqual(all(path.join(dir, 'aside')));
  expect(all(made).length).toBeGreaterThan(2);
  expect([objects().length, drive.files.size]).toEqual([1, 1]);
});

it('OneDrive failing, refusing or full is said to its owner, and the group does not notice (TC-MS-02)', async () => {
  const l = await lab();
  await ready(l.ada);
  let n = 0;
  for (const [status, words] of [[403, 'Microsoft does not allow this'], [503, 'Microsoft is busy'], [507, 'There is no room left']] as const) {
    drive.before = (a) => (a.url.includes('/children') || a.url.includes('createUploadSession') ? said(status) : null);
    await expect(l.ada.copyToOneDrive(), String(status)).rejects.toThrow(words);
    expect(l.ada.getSnapshot().settings.microsoft.lastError).toContain(words);
    const p = await l.works(`Paper ${++n}`);
    expect(await p.share()).toMatchObject({ shared: true });
    expect(await l.read(p.workId)).toContain(`Words of Paper ${n}.`);
  }
  expect(drive.files.size).toBe(0);
  drive.before = () => null;
  await l.ada.copyToOneDrive();
  expect(await l.ada.oneDriveCopies()).toHaveLength(1);
});

it('a server started while the library is silent serves everything but files, and files again afterwards (review M44-01)', async () => {
  const l = await lab();
  const first = await l.add('First paper');
  await first.share();
  for (const status of [503, 429, 404]) {
    library.before = () => said(status, 'x', { 'retry-after': '1' });
    await serve();
    const p = await l.works(`Paper ${status}`);
    await expect(p.share(), String(status)).rejects.toThrow('The group server is busy.');
    await expect(l.read(first.workId), String(status)).rejects.toThrow('The group server is busy.');
    expect(await db.all('SELECT COUNT(*) AS n FROM file_object WHERE damaged_at IS NOT NULL')).toEqual([{ n: 0 }]);
    library.before = () => null;
    expect(await p.share()).toMatchObject({ shared: true });
  }
  expect(await l.read(first.workId)).toContain('Words of First paper.');
}, 120_000);

it('the library failing, refusing or full stops its files alone: nothing is taken for lost, and it goes on afterwards (TC-MS-02)', async () => {
  const l = await lab();
  const first = await l.add('First paper');
  await first.share();
  await ready(l.ada);
  let n = 0;
  for (const status of [403, 503, 507]) {
    library.before = () => said(status);
    const p = await l.works(`Paper ${++n}`);
    await expect(p.share(), String(status)).rejects.toThrow(status === 507 ? 'The server has no room for this file.' : 'The group server is busy.');
    await expect(l.read(first.workId), String(status)).rejects.toThrow(status === 507 ? 'no room' : 'The group server is busy.');
    expect(await db.all('SELECT COUNT(*) AS n FROM file_object WHERE damaged_at IS NOT NULL')).toEqual([{ n: 0 }]);
    // The other place is not touched by it.
    await l.ada.copyToOneDrive();
    library.before = () => null;
    expect(await p.share()).toMatchObject({ shared: true });
  }
  expect(await l.read(first.workId)).toContain('Words of First paper.');
  expect(log.join('\n')).toContain('the file store: There is no room left at Microsoft for this file.');
  expect(log.join('\n')).not.toMatch(/the-secret|token-1|tempauth|First paper/);
}, 120_000);
