import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import type { ShareFileInput } from '@researchbase/domain/groupFiles';
import { migrate, WORKSPACE_MIGRATIONS } from '../../core/src/db/migrations';
import { openDatabase, type Db } from '../../core/src/db/sqlite';
import { fileRoute, fileTransport } from '../../core/src/net/fileRoute';
import { Gateway, type FetchLike } from '../../core/src/net/gateway';
import { GroupFiles } from '../../core/src/service/groupFiles';
import { GroupServer } from '../../core/src/service/groupServer';
import { signInProviders, type GatewayFor } from '../../core/src/service/signIn';
import { FileStore } from '../../core/src/store/files';
import { openServer } from './bootstrap';
import { oidcVerifier } from './identity';
import { generateKeys, type ServerKeys } from './keys';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';
import { memoryRateLimiter } from './rateLimit';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp } from './testing/idp';

/** Files between two people's computers and the server's application (REQ-SHR-01 to 03); only the network is a direct call. */
const ORIGIN = 'http://127.0.0.1:8787';
const PART = 8 * 1024 * 1024;
let idp: TestIdp;
let keys: ServerKeys;
let dir: string;
let db: SqliteDb;
let app: Hono;
let opened: Db[] = [];
let calls: string[] = [];
let intercept: ((method: string, path: string) => Response | null) | null = null;

beforeAll(async () => {
  idp = await startTestIdp();
  keys = (await generateKeys()).keys;
});
afterAll(async () => { await idp.close(); });
beforeEach(async () => {
  calls = [];
  intercept = null;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-desktop-files-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  app = (await openServer({
    workspaceCreators: 'anyone', db, blobs: new FileBlobs(path.join(dir, 'files')), keys, now: () => new Date().toISOString(), origin: ORIGIN,
    identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
  })).app;
});
afterEach(() => {
  for (const d of opened) d.close();
  opened = [];
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const network: FetchLike = async (url, init) => {
  const u = new URL(url);
  if (u.origin !== ORIGIN) return fetch(url, init as RequestInit);
  init.signal.throwIfAborted();
  if (/\/(files|uploads|versions|grants)/.test(u.pathname)) calls.push(`${init.method} ${u.pathname.split('/').slice(4).map((x) => (/^([0-9a-f]{32}|[\w-]{22}|ver_\w+)$/.test(x) ? '*' : x)).join('/')}`);
  return intercept?.(init.method, u.pathname) ?? app.request(url, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}) });
};
const gateway: GatewayFor = (routes) => new Gateway({
  routes, policy: (c) => (c.startsWith('group:') ? { routes: new Set(['sync'] as const) } : null), personalPolicy: () => ({ routes: new Set(['sync', 'identity'] as const) }), offline: () => false, log: () => {}, fetch: network,
});

async function person(who: string) {
  const secrets = new Map<string, string>();
  const server = new GroupServer({ origin: ORIGIN, serverKey: keys.publicKey }, { gateway, secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } } });
  await server.signIn({ provider: (await signInProviders({ origin: ORIGIN, gateway }))[0]!, deviceName: who, openBrowser: async (url) => { await fetch(await idp.browse(url, who)); return true; } });
  const api = async <T>(method: string, p: string, body?: unknown): Promise<T> => {
    const r = await app.request(`${ORIGIN}${p}`, { method, headers: { authorization: `Bearer ${(await server.session.token())!}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await r.text();
    expect(r.status, `${p}: ${text}`).toBeLessThan(300);
    return (text ? JSON.parse(text) : null) as T;
  };
  const files = async (ws: string, memberId: string) => {
    const root = path.join(dir, who);
    fs.mkdirSync(root, { recursive: true });
    const d = openDatabase(path.join(root, 'workspace.db'));
    opened.push(d);
    await migrate(d, WORKSPACE_MIGRATIONS);
    const store = new FileStore(d, path.join(root, 'files'));
    const transport = fileTransport({ gateway: gateway({ sync: fileRoute(ORIGIN) }), origin: ORIGIN, memberId, token: (r) => server.session.token(r), contexts: () => [`group:${ws}`] });
    return { store, root, db: d, transport, ws, files: new GroupFiles(d, store, transport, ws) };
  };
  return { server, api, files };
}

/** Ada's group with a paper in a project that allows files, and Ben in it. */
async function lab(policy = 'any-audience') {
  const ada = await person('ada');
  const made = await ada.server.create('Synthetic lab');
  const ws = made.workspaceId;
  const { projectId } = await ada.api<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  if (policy !== 'none') await ada.api('POST', `/v1/workspaces/${ws}/projects/${projectId}/file-policy`, { policy });
  await ada.api('POST', `/v1/workspaces/${ws}/records`, { ops: [{ opId: 'op_files_000001', action: 'create', kind: 'work', id: 'work_files_01', baseVersion: 0, body: { title: 'Synthetic paper' }, place: { id: 'place_files_01', projectId, collectionId: null } }] });
  const { invitation } = await ada.api<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 1, email: 'ben@example.org' });
  const ben = await person('ben');
  const joined = await ben.server.join(invitation.split('#').at(-1)!);
  return { ws, projectId, a: await ada.files(ws, made.memberId), b: await ben.files(ws, joined.memberId) };
}
function source(size: number) {
  const bytes = randomBytes(size);
  const p = path.join(dir, `source-${size}.pdf`);
  fs.writeFileSync(p, bytes);
  return { bytes, path: p, sha256: createHash('sha256').update(bytes).digest('hex'), size, fileName: 'synthetic.pdf' };
}
const input = (projectId: string, over: Partial<ShareFileInput> = {}): ShareFileInput => ({
  workId: 'work_files_01', projectId, kind: 'pdf', label: 'Preprint', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true, ...over,
});
const stored = (root: string) => fs.readdirSync(path.join(root, 'files'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);

describe('files of a group on the desktop', () => {
  it('a second person opens exactly the shared file; it is kept, opened without the server, and deleted when withdrawn', async () => {
    const { projectId, a, b } = await lab();
    const s = source(PART + 1000);
    const progress: number[][] = [];
    const shared = await a.files.share(s, input(projectId), (n, of) => progress.push([n, of]));
    expect(shared).toMatchObject({ shared: true });
    expect(progress).toEqual([[1, 2]]);
    const seen = await b.files.versions('work_files_01');
    expect(seen).toMatchObject({ asked: true, usage: { usedBytes: s.size, warning: false }, versions: [{ fileName: 'synthetic.pdf', size: s.size, here: false, grants: [{ projectId, canWithdraw: false }] }] });
    const id = seen.versions[0]!.id;
    const parts: number[][] = [];
    const got = await b.files.open('work_files_01', id, (n, of) => parts.push([n, of]));
    expect(parts).toEqual([[1, 2], [2, 2]]);
    expect(createHash('sha256').update(got.bytes).digest('hex')).toBe(s.sha256);
    expect(stored(b.root)).toEqual([s.sha256]);
    // Opened again without the server.
    calls = [];
    intercept = () => { throw new TypeError('fetch failed'); };
    expect((await b.files.open('work_files_01', id)).bytes.length).toBe(s.size);
    // Asked first whether it is still shared (review M29-04); nothing was fetched.
    expect(calls).toEqual(['GET works/work_files_01/versions']);
    expect(b.files.last('work_files_01')).toMatchObject({ asked: false, versions: [{ here: true }] });
    await expect(b.files.versions('work_files_01')).rejects.toMatchObject({ code: 'unreachable' });
    expect(stored(b.root)).toEqual([s.sha256]);
    intercept = null;
    const mine = (await a.files.versions('work_files_01')).versions[0]!;
    await a.files.withdraw(mine.grants[0]!.id);
    expect((await b.files.versions('work_files_01')).versions).toEqual([]);
    expect(stored(b.root)).toEqual([]);
    await expect(b.files.open('work_files_01', id)).rejects.toMatchObject({ code: 'not-here' });
  });

  it('files in one large part, as a hosted server takes them, and files of both sizes side by side after a move (ADR 0038)', async () => {
    const { projectId, a, b, ws } = await lab();
    const before = source(PART + 5);
    expect(await a.files.share(before, input(projectId))).toMatchObject({ shared: true });
    app = (await openServer({
      workspaceCreators: 'anyone', db, blobs: new FileBlobs(path.join(dir, 'files')), keys, now: () => new Date().toISOString(), origin: ORIGIN, partSize: 64 * 1024 * 1024,
      identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    })).app;
    calls = [];
    const large = source(3 * PART + 7);
    expect(await a.files.share(large, input(projectId))).toMatchObject({ shared: true });
    expect(calls.filter((c) => c.startsWith('PUT'))).toHaveLength(1);
    const { versions } = await b.files.versions('work_files_01');
    const got = await Promise.all([before, large].map(async (s) => {
      const bytes = (await b.files.open('work_files_01', versions.find((v) => v.size === s.size)!.id)).bytes;
      return createHash('sha256').update(bytes).digest('hex') === s.sha256;
    }));
    expect([versions.length, ...got, ws.length > 0]).toEqual([2, true, true, true]);
  });

  it('an interrupted upload goes on where it stopped; one given up gives its room back', async () => {
    const { projectId, a } = await lab();
    const s = source(2 * PART + 5);
    intercept = (m, p) => { if (m === 'PUT' && p.endsWith('/parts/1')) throw new TypeError('fetch failed'); return null; };
    const o = input(projectId);
    await expect(a.files.share(s, o)).rejects.toMatchObject({ code: 'unreachable' });
    expect((await a.files.versions('work_files_01')).usage).toMatchObject({ usedBytes: 0, reservedBytes: s.size });
    intercept = null;
    calls = [];
    expect(await a.files.share(s, o)).toMatchObject({ shared: true });
    expect(calls).toEqual(['POST files', 'PUT uploads/*/parts/1', 'PUT uploads/*/parts/2']);
    const other = source(2 * PART + 6);
    const stop = new AbortController();
    await expect(a.files.share(other, input(projectId), () => stop.abort(), stop.signal)).rejects.toThrow();
    expect((await a.files.versions('work_files_01')).usage).toMatchObject({ usedBytes: s.size, reservedBytes: 0 });
  });

  it('a token the server refuses is renewed once, in the middle of a file', async () => {
    const { projectId, a } = await lab();
    let refused = 0;
    intercept = (m) => (m === 'PUT' && refused++ === 0 ? Response.json({ code: 'unauthorized', message: 'no' }, { status: 401 }) : null);
    expect(await a.files.share(source(300), input(projectId))).toMatchObject({ shared: true });
    expect(refused).toBe(2);
    intercept = (m) => (m === 'GET' ? Response.json({ code: 'unauthorized', message: 'no' }, { status: 401 }) : null);
    await expect(a.files.versions('work_files_01')).rejects.toMatchObject({ code: 'signed-out' });
  });

  it('closing in the middle keeps what was sent, and nothing is asked afterwards', async () => {
    const { projectId, a } = await lab();
    const s = source(2 * PART + 7);
    await expect(a.files.share(s, input(projectId), () => a.files.stop())).rejects.toThrow();
    expect(calls).toEqual(['GET works/work_files_01/versions', 'POST files', 'PUT uploads/*/parts/0']);
    await expect(a.files.versions('work_files_01')).rejects.toThrow();
    // Not even handed to the network, which would first look for a sign-in.
    let handed = 0;
    const closed = new GroupFiles(a.db, a.store, { send: (...x) => { handed++; return a.transport.send(...x); } }, a.ws);
    closed.stop();
    const given = new AbortController();
    given.abort();
    await expect(closed.share(s, input(projectId), undefined, given.signal)).rejects.toThrow();
    expect(handed).toBe(0);
    const again = new GroupFiles(a.db, a.store, a.transport, a.ws);
    calls = [];
    expect(await again.share(s, input(projectId))).toMatchObject({ shared: true });
    expect(calls).toEqual(['POST files', 'PUT uploads/*/parts/1', 'PUT uploads/*/parts/2']);
  });

  it('a damaged copy here is fetched again, and the files of a paper that is gone are deleted', async () => {
    const { projectId, a, b } = await lab();
    const s = source(400);
    await a.files.share(s, input(projectId));
    const id = (await b.files.versions('work_files_01')).versions[0]!.id;
    await b.files.open('work_files_01', id);
    fs.writeFileSync(b.store.pathOf(s.sha256), 'damaged');
    expect((await b.files.open('work_files_01', id)).bytes.length).toBe(400);
    b.files.tidy(() => true);
    expect(stored(b.root)).toEqual([s.sha256]);
    b.files.tidy(() => false);
    expect(stored(b.root)).toEqual([]);
    expect(b.files.last('work_files_01').versions).toEqual([]);
  });

  it('nothing is sent without the policy, a basis and the confirmation', async () => {
    const { projectId, a } = await lab();
    const s = source(100);
    expect(await a.files.share(s, input(projectId, { confirmed: false }))).toMatchObject({ shared: false, needsConfirmation: true });
    expect(await a.files.share(s, input(projectId, { rights: { basis: 'unknown', licence: '', unpublished: false, institutionApproved: false } }))).toMatchObject({ shared: false, needsConfirmation: false, explanation: expect.stringContaining('Rights are unknown') });
    expect(calls.filter((c) => c.startsWith('PUT'))).toEqual([]);
  });

  it('what is not the listed file is never given out nor kept, and a file that is none of this paper’s is refused', async () => {
    const { projectId, a, b } = await lab();
    const s = source(500);
    await a.files.share(s, input(projectId));
    const id = (await b.files.versions('work_files_01')).versions[0]!.id;
    intercept = (m, p) => (m === 'GET' && p.includes('/parts/') ? new Response(new Uint8Array(500), { headers: { 'content-type': 'application/octet-stream' } }) : null);
    await expect(b.files.open('work_files_01', id)).rejects.toMatchObject({ code: 'damaged' });
    expect(stored(b.root)).toEqual([]);
    intercept = (m, p) => (m === 'GET' && p.includes('/parts/') ? new Response(new Uint8Array(499), { headers: { 'content-type': 'application/octet-stream' } }) : null);
    await expect(b.files.open('work_files_01', id)).rejects.toMatchObject({ code: 'not-understood' });
    expect(stored(b.root)).toEqual([]);
    intercept = null;
    expect((await b.files.open('work_files_01', id)).bytes.length).toBe(500);
    await expect(b.files.open('work_files_02', id)).rejects.toMatchObject({ code: 'not-here' });
    for (const bad of [{ sha256: '../x' }, { size: 0 }, { parts: 2 }, { workId: 'work_files_02' }]) {
      const v = { id, workId: 'work_files_01', sha256: s.sha256, size: 500, kind: 'pdf', label: '', fileName: 'x', parts: 1, partSize: PART, grants: [], ...bad };
      intercept = () => Response.json({ versions: [v], usage: { usedBytes: 1, reservedBytes: 0, quotaBytes: 2, warning: false } });
      await expect(b.files.versions('work_files_01'), JSON.stringify(bad)).rejects.toMatchObject({ code: 'not-understood' });
    }
    // A name is a name: no path of the server's choosing.
    intercept = () => Response.json({ versions: [{ id, workId: 'work_files_01', sha256: s.sha256, size: 500, kind: 'pdf', label: '', fileName: '..\\..\\a:b.pdf', parts: 1, partSize: PART, grants: [] }], usage: { usedBytes: 1, reservedBytes: 0, quotaBytes: 2, warning: false } });
    expect((await b.files.versions('work_files_01')).versions[0]!.fileName).toBe('.._.._a_b.pdf');
    // An ending is what it looks like: nothing turns the direction of reading or hides, and a PDF is offered as one (M25-09).
    const named = async (kind: string, fileName: string) => {
      intercept = () => Response.json({ versions: [{ id, workId: 'work_files_01', sha256: s.sha256, size: 500, kind, label: '', fileName, parts: 1, partSize: PART, grants: [] }], usage: { usedBytes: 1, reservedBytes: 0, quotaBytes: 2, warning: false } });
      return (await b.files.versions('work_files_01')).versions[0]!.fileName;
    };
    expect(await named('supplement', 'data\u202Efdp.exe')).toBe('datafdp.exe');
    expect(await named('supplement', '\u200B\uFEFF')).toBe('file');
    expect(await named('supplement', 'نامه\u200Cها.zip')).toBe('نامه\u200Cها.zip');
    expect(await named('pdf', 'report.exe')).toBe('report.exe.pdf');
    expect(await named('pdf', 'REPORT.PDF')).toBe('REPORT.PDF');
    expect((await named('pdf', 'x'.repeat(255))).length).toBe(255);
  });

  it('M25-09: an answer understood only in part changes nothing here', async () => {
    const { projectId, a, b } = await lab();
    const s = source(300);
    await a.files.share(s, input(projectId));
    const id = (await b.files.versions('work_files_01')).versions[0]!.id;
    await b.files.open('work_files_01', id);
    intercept = () => Response.json({ versions: [], usage: { usedBytes: -1 } });
    await expect(b.files.versions('work_files_01')).rejects.toMatchObject({ code: 'not-understood' });
    intercept = null;
    expect(b.files.last('work_files_01').versions).toMatchObject([{ id, here: true }]);
    expect(stored(b.root)).toEqual([s.sha256]);
  });

  it('M25-09: a file withdrawn while it is on its way is not kept', async () => {
    const { projectId, a, b } = await lab();
    const s = source(PART + 10);
    await a.files.share(s, input(projectId));
    const v = (await b.files.versions('work_files_01')).versions[0]!;
    let withdrawn: Promise<unknown> | null = null;
    const held = new GroupFiles(b.db, b.store, {
      send: async (m, p, body, signal) => {
        if (/\/parts\/1(\?|$)/.test(p)) {
          // The bytes have left the server when it is withdrawn and the list is read again.
          const r = await b.transport.send(m, p, body, signal);
          withdrawn = a.files.versions('work_files_01').then((x) => a.files.withdraw(x.versions[0]!.grants[0]!.id)).then(() => b.files.versions('work_files_01'));
          await withdrawn;
          return r;
        }
        return b.transport.send(m, p, body, signal);
      },
    }, b.ws);
    await expect(held.open('work_files_01', v.id)).rejects.toMatchObject({ code: 'not-here' });
    expect(withdrawn).not.toBeNull();
    expect(stored(b.root)).toEqual([]);
  });
});
