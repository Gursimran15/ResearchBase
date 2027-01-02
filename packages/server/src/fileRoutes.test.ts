import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { openServer } from './bootstrap';
import { generateKeys, type ServerKeys } from './keys';
import { memoryRateLimiter } from './rateLimit';
import { boundNonce } from './sessions';
import { oidcVerifier } from './identity';
import { FileBlobs } from './node/fileBlobs';
import { createBackupKey } from './node/admin';
import { openFileStore } from './node/fileStore';
import { BlobStoreError, type BlobStore } from './blobs';
import { SqliteDb } from './node/sqliteDb';
import { PART_SIZE } from './files';
import type { RecordDb, Statement } from './db';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp, type TestIdentity } from './testing/idp';
import { NOT_FOUND_MESSAGE } from './messages';

/**
 * Files shared with projects through the server's routes (docs/V02_PLAN.md increment 5, ADR 0015; TC-SHR-01,
 * TC-SHR-04, TC-HOST-02 on the server), with people signed in at a real OpenID provider on this computer.
 */
let idp: TestIdp;
let keys: ServerKeys;
let dir: string;
let db: SqliteDb;
let app: Hono;
let store: BlobStore;
const ORIGIN = 'https://rb.example.org';
let clock = Date.now();
const now = () => new Date(clock).toISOString();

async function server(quota?: number, through: RecordDb = db, blobs: BlobStore = store) {
  return (
    await openServer({
      workspaceCreators: { emails: ['ada@example.org'] },
      db: through, blobs, keys, now, origin: ORIGIN,
      identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]),
      redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
      ...(quota !== undefined ? { storageQuotaBytes: quota } : {}),
    })
  ).app;
}

beforeAll(async () => {
  idp = await startTestIdp();
  keys = (await generateKeys()).keys;
});
afterAll(async () => {
  await idp.close();
});
beforeEach(async () => {
  clock = Date.now();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-file-routes-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  store = new FileBlobs(path.join(dir, 'files'));
  app = await server();
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function signIn(who: TestIdentity): Promise<string> {
  const ch = ((await (await app.request('/v1/identity/challenge', { method: 'POST' })).json()) as { challenge: string }).challenge;
  const { idToken } = await idp.signIn(who, { nonce: await boundNonce(ch, ORIGIN) });
  const res = await app.request('/v1/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken, challenge: ch, deviceName: who }) });
  expect(res.status).toBe(201);
  return ((await res.json()) as { accessToken: string }).accessToken;
}
const send = (method: string, url: string, token: string, body?: unknown) =>
  app.request(url, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': body instanceof Uint8Array ? 'application/octet-stream' : 'application/json' },
    ...(body === undefined ? {} : { body: body instanceof Uint8Array ? body : JSON.stringify(body) }),
  });
async function json<T>(res: Response | Promise<Response>, status: number): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect(r.status, `answered: ${text}`).toBe(status);
  return (text ? JSON.parse(text) : null) as T;
}

let n = 0;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
type Usage = { usedBytes: number; reservedBytes: number; quotaBytes: number; warning: boolean };
type Share = { status: string; uploadId?: string; parts?: number; received?: number; versionId?: string; grantId?: string; outcome?: { share: string; explanation: string }; usage: Usage };
type Version = { id: string; sha256: string; size: number; parts: number; grants: { id: string; projectId: string; canWithdraw: boolean; reading?: 'internal' }[] };

/**
 * Ada creates a workspace with a group project and a selected-members project; Ben joins as a researcher and Cyd as
 * a viewer; Ben adds a paper to the group project.
 */
async function lab() {
  const ada = await signIn('ada');
  const ben = await signIn('ben');
  const cyd = await signIn('cyd');
  const { workspaceId: ws, memberId: adaId } = await json<{ workspaceId: string; memberId: string }>(send('POST', '/v1/workspaces', ada, { name: 'Synthetic lab' }), 201);
  const join = async (token: string, email: string, role: string) => {
    const inv = await json<{ secret: string }>(send('POST', `/v1/workspaces/${ws}/invitations`, ada, { role, days: 7, email }), 201);
    return (await json<{ memberId: string }>(send('POST', '/v1/invitations/redeem', token, { secret: inv.secret }), 200)).memberId;
  };
  const benId = await join(ben, 'ben@example.org', 'researcher');
  const cydId = await join(cyd, 'cyd@example.org', 'viewer');
  const { projectId: group } = await json<{ projectId: string }>(send('POST', `/v1/workspaces/${ws}/projects`, ada, { name: 'Group', visibility: 'group' }), 201);
  const { projectId: inner } = await json<{ projectId: string }>(send('POST', `/v1/workspaces/${ws}/projects`, ada, { name: 'Inner', visibility: 'selected' }), 201);
  await json(send('POST', `/v1/workspaces/${ws}/projects/${inner}/access`, ada, { version: 1, visibility: 'selected', selectedMemberIds: [adaId, benId], roleOverrides: {} }), 200);
  const workId = await addPaper(ws, ben, group);
  return { ada, ben, cyd, ws, adaId, benId, cydId, group, inner, workId };
}
async function addPaper(ws: string, token: string, projectId: string, id = `work_${String(++n).padStart(6, '0')}`, more: Record<string, unknown> = {}) {
  const op = { opId: `op_${id}_${projectId.slice(0, 6)}`, action: 'create', kind: 'work', id, baseVersion: 0, body: { title: `Paper ${id}`, year: 2024, ...more }, place: { id: `in_${id}_${projectId.slice(0, 6)}`.slice(0, 64), projectId, collectionId: null } };
  const answer = await json<{ answers: { status: string }[] }>(send('POST', `/v1/workspaces/${ws}/records`, token, { ops: [op] }), 200);
  expect(answer.answers[0]!.status).toBe('accepted');
  return id;
}
const policy = (ws: string, token: string, projectId: string, p: string) => send('POST', `/v1/workspaces/${ws}/projects/${projectId}/file-policy`, token, { policy: p });
const request = (o: { workId: string; projectId: string; bytes: Uint8Array; versionId?: string; basis?: string; licence?: string; confirmed?: boolean; unpublished?: boolean }) => ({
  workId: o.workId, versionId: o.versionId ?? `ver_${o.workId}`, projectId: o.projectId, sha256: sha(o.bytes), size: o.bytes.length, kind: 'pdf', label: 'Accepted manuscript',
  fileName: 'paper.pdf', rights: { basis: o.basis ?? 'open-licence', licence: o.licence ?? 'CC BY 4.0', unpublished: o.unpublished ?? false, institutionApproved: false },
  confirmed: o.confirmed ?? true,
});
const part = (bytes: Uint8Array, i: number) => bytes.subarray(i * PART_SIZE, Math.min(bytes.length, (i + 1) * PART_SIZE));
const putPart = (ws: string, token: string, uploadId: string, i: number, bytes: Uint8Array) => send('PUT', `/v1/workspaces/${ws}/uploads/${uploadId}/parts/${i}`, token, bytes);
async function upload(ws: string, token: string, req: ReturnType<typeof request>, bytes: Uint8Array): Promise<Share> {
  const started = await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, token, req), 200);
  if (started.status !== 'upload') return started;
  let last: Share = started;
  for (let i = started.received!; i < started.parts!; i++) last = await json<Share>(putPart(ws, token, started.uploadId!, i, part(bytes, i)), 200);
  return last;
}
/** As this version of ResearchBase asks: it keeps a file for internal reading inside the application (R7-1-01). */
const READS = '?reading=internal';
const versions = (ws: string, token: string, workId: string, q = READS) => json<{ versions: Version[]; usage: Usage }>(send('GET', `/v1/workspaces/${ws}/works/${workId}/versions${q}`, token), 200);
async function fetchFile(ws: string, token: string, v: Version, q = READS): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < v.parts; i++) {
    const res = await send('GET', `/v1/workspaces/${ws}/versions/${v.id}/parts/${i}${q}`, token);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-researchbase-sha256')).toBe(v.sha256);
    chunks.push(new Uint8Array(await res.arrayBuffer()));
  }
  return Buffer.concat(chunks);
}
/** Everything in the store. In a folder, unfinished files too (a hosted store has none, and is asked itself). */
const blobFiles = async () => {
  const root = path.join(dir, 'files');
  const unfinished = fs.existsSync(root) ? fs.readdirSync(root).filter((p) => fs.statSync(path.join(root, p)).isFile()) : [];
  return [...await store.list(''), ...unfinished];
};

describe('sharing a file with a project', () => {
  it('through a server whose files are in a folder the group synchronizes: stored sealed, served exact (ADR 0058 §7)', async () => {
    for (const f of ['shared', 'data']) fs.mkdirSync(path.join(dir, f));
    createBackupKey(path.join(dir, 'files.key'));
    const env = { RB_FILES_FOLDER: path.join(dir, 'shared'), RB_FILES_KEY_FILE: path.join(dir, 'files.key') };
    store = await openFileStore(path.join(dir, 'data'), env, () => undefined);
    app = await server();
    const { ada, ben, cyd, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n% a synthetic paper\n'), randomBytes(PART_SIZE + 999)]);
    const req = request({ workId, projectId: group, bytes });
    expect(await upload(ws, ben, req, bytes)).toMatchObject({ status: 'published' });
    const [v] = (await versions(ws, cyd, workId)).versions;
    expect(sha(await fetchFile(ws, cyd, v!))).toBe(req.sha256);
    const inFolder = fs.readdirSync(path.join(dir, 'shared'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    expect(inFolder.length).toBe(3);
    for (const e of inFolder) {
      expect(e.name).not.toContain(req.sha256.slice(0, 12));
      expect(fs.readFileSync(path.join(e.parentPath, e.name)).includes('%PDF')).toBe(false);
    }
  });

  it('uploads in parts, resumes, publishes after the digest matches, and serves the exact bytes to another member (TC-SHR-01)', async () => {
    const { ada, ben, cyd, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(2 * PART_SIZE + 1234);
    const req = request({ workId, projectId: group, bytes });
    const started = await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, req), 200);
    expect(started).toMatchObject({ status: 'upload', parts: 3, received: 0 });
    expect(started.usage.reservedBytes).toBe(bytes.length);
    // Parts come in order; a part sent again after a lost answer is acknowledged, not stored twice.
    expect(await json(putPart(ws, ben, started.uploadId!, 1, part(bytes, 1)), 409)).toMatchObject({ code: 'out-of-order', received: 0 });
    await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200);
    expect(await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200)).toMatchObject({ status: 'received', received: 1 });
    // Asking again resumes the same upload where it stopped.
    expect(await json(send('POST', `/v1/workspaces/${ws}/files`, ben, req), 200)).toMatchObject({ status: 'upload', uploadId: started.uploadId, received: 1 });
    expect(await json(putPart(ws, ben, started.uploadId!, 1, part(bytes, 1).subarray(1)), 400)).toMatchObject({ code: 'invalid' });
    await json(putPart(ws, ben, started.uploadId!, 1, part(bytes, 1)), 200);
    const done = await json<Share>(putPart(ws, ben, started.uploadId!, 2, part(bytes, 2)), 200);
    expect(done).toMatchObject({ status: 'published', versionId: req.versionId });
    expect(done.usage).toMatchObject({ usedBytes: bytes.length, reservedBytes: 0 });
    // Cyd, a viewer of the group project, sees the version and gets the exact bytes.
    const listed = await versions(ws, cyd, workId);
    expect(listed.versions.map((v) => v.id)).toEqual([req.versionId]);
    const got = await fetchFile(ws, cyd, listed.versions[0]!);
    expect(sha(got)).toBe(req.sha256);
    expect(got.length).toBe(bytes.length);
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'share-file'")).toEqual([{ outcome: `ok:${group}` }]);
  });

  it('stores bytes only when the policy permits and the uploader confirms (TC-SHR-04)', async () => {
    const { ada, ben, ws, group, inner, workId } = await lab();
    const bytes = randomBytes(1000);
    const share = (o: Partial<Parameters<typeof request>[0]>) => json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: group, bytes, ...o })), 200);
    // The default policy is none.
    expect((await share({})).outcome).toMatchObject({ share: 'link-only', explanation: expect.stringContaining('has not allowed files') });
    // Only the project's administrators set it.
    expect(await json(policy(ws, ben, group, 'any-audience'), 403)).toMatchObject({ code: 'forbidden' });
    await json(policy(ws, ada, group, 'selected-members'), 204);
    expect((await share({})).outcome).toMatchObject({ share: 'link-only', explanation: expect.stringContaining('only in projects for selected members') });
    await json(policy(ws, ada, group, 'any-audience'), 204);
    expect((await share({ basis: 'institutional-licence', licence: '' })).outcome!.share).toBe('link-only');
    expect((await share({ basis: 'unknown', licence: '' })).outcome!.share).toBe('link-only');
    expect((await share({ basis: 'open-licence', licence: 'All rights reserved' })).outcome!.share).toBe('link-only');
    expect((await share({ confirmed: false })).outcome!.share).toBe('needs-confirmation');
    expect((await share({ basis: 'own-work', licence: '', unpublished: true })).outcome!.share).toBe('blocked');
    // Nothing was stored or begun for any of them.
    expect(await db.all('SELECT COUNT(*) AS n FROM file_upload')).toEqual([{ n: 0 }]);
    expect(await blobFiles()).toEqual([]);
    // A project Ben cannot grant files in: not found if he cannot see the paper there.
    expect(await json(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: inner, bytes })), 404)).toMatchObject({ code: 'not-found' });
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'set-file-policy'")).toEqual([{ outcome: 'ok:selected-members' }, { outcome: 'ok:any-audience' }]);
  });

  it('shows a member only the versions they may open, and nothing of the others (TC-SHR-01)', async () => {
    const { ada, ben, cyd, ws, group, inner, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    await json(policy(ws, ada, inner, 'selected-members'), 204);
    // The same paper in the inner project, with a second version shared only there.
    await addPaper(ws, ada, inner, workId).catch(() => undefined);
    const place = { opId: `op_place_${workId}`, action: 'create', kind: 'membership', id: `in_inner_${workId}`, baseVersion: 0, projectId: inner, body: { workId, collectionId: null } };
    expect((await json<{ answers: { status: string }[] }>(send('POST', `/v1/workspaces/${ws}/records`, ada, { ops: [place] }), 200)).answers[0]!.status).toBe('accepted');
    const v1 = randomBytes(3000);
    const v2 = randomBytes(4000);
    expect((await upload(ws, ben, request({ workId, projectId: group, bytes: v1, versionId: 'ver_one_000' }), v1)).status).toBe('published');
    expect((await upload(ws, ben, request({ workId, projectId: inner, bytes: v2, versionId: 'ver_two_000' }), v2)).status).toBe('published');
    expect((await versions(ws, ben, workId)).versions.map((v) => v.id).sort()).toEqual(['ver_one_000', 'ver_two_000']);
    const cyds = await versions(ws, cyd, workId);
    expect(cyds.versions.map((v) => v.id)).toEqual(['ver_one_000']);
    expect(JSON.stringify(cyds)).not.toContain(sha(v2));
    expect(await json(send('GET', `/v1/workspaces/${ws}/versions/ver_two_000/parts/0`, cyd), 404)).toEqual({ code: 'not-found', message: NOT_FOUND_MESSAGE });
    expect(await json(send('GET', `/v1/workspaces/${ws}/versions/ver_nobody_0/parts/0`, cyd), 404)).toEqual({ code: 'not-found', message: NOT_FOUND_MESSAGE });
  });

  it('refuses a file that does not match its digest, and discards the upload', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(PART_SIZE + 10);
    const started = await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: group, bytes })), 200);
    await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200);
    const wrong = Uint8Array.from(part(bytes, 1));
    wrong[0] = wrong[0]! ^ 1;
    expect(await json(putPart(ws, ben, started.uploadId!, 1, wrong), 422)).toMatchObject({ code: 'digest-mismatch' });
    expect(await db.all('SELECT COUNT(*) AS n FROM file_upload')).toEqual([{ n: 0 }]);
    expect(await db.all('SELECT COUNT(*) AS n FROM file_version')).toEqual([{ n: 0 }]);
    expect(await blobFiles()).toEqual([]);
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'share-file'")).toEqual([{ outcome: `refused:digest:${group}` }]);
  });

  it('refuses the last part when sharing was no longer allowed during the upload', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(PART_SIZE + 10);
    const started = await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: group, bytes })), 200);
    await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200);
    await json(policy(ws, ada, group, 'none'), 204);
    expect(await json(putPart(ws, ben, started.uploadId!, 1, part(bytes, 1)), 403)).toMatchObject({ code: 'not-shared' });
    expect(await db.all('SELECT COUNT(*) AS n FROM file_upload')).toEqual([{ n: 0 }]);
    expect(await blobFiles()).toEqual([]);
  });

  it('shares bytes the workspace already holds without sending them again, and counts them once', async () => {
    const { ada, ben, ws, group, inner, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    await json(policy(ws, ada, inner, 'any-audience'), 204);
    const bytes = randomBytes(5000);
    await upload(ws, ben, request({ workId, projectId: group, bytes }), bytes);
    const other = await addPaper(ws, ada, inner);
    const again = await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ada, request({ workId: other, projectId: inner, bytes, versionId: 'ver_again_0' })), 200);
    expect(again).toMatchObject({ status: 'published', usage: { usedBytes: 5000 } });
    // Sharing the same version with the same project again is answered with its grant.
    const repeat = await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ada, request({ workId: other, projectId: inner, bytes, versionId: 'ver_again_0' })), 200);
    expect(repeat.grantId).toBe(again.grantId);
    // A version is never given other bytes.
    expect(await json(send('POST', `/v1/workspaces/${ws}/files`, ada, request({ workId: other, projectId: inner, bytes: randomBytes(10), versionId: 'ver_again_0' })), 409)).toMatchObject({ code: 'version-differs' });
  });

  it('warns from 70 % of the quota and refuses an upload past it (TC-HOST-02)', async () => {
    app = await server(10_000);
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const first = randomBytes(6_000);
    const done = await upload(ws, ben, request({ workId, projectId: group, bytes: first, versionId: 'ver_first_0' }), first);
    expect(done.usage).toEqual({ usedBytes: 6_000, reservedBytes: 0, quotaBytes: 10_000, warning: false });
    const second = randomBytes(1_500);
    const started = await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: group, bytes: second, versionId: 'ver_second' })), 200);
    expect(started.usage).toMatchObject({ reservedBytes: 1_500, warning: true });
    const third = randomBytes(3_000);
    expect(await json(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: group, bytes: third, versionId: 'ver_third_' })), 507)).toMatchObject({ code: 'over-quota', usage: { usedBytes: 6_000, reservedBytes: 1_500 } });
  });

  it('counts the quota across the server\u2019s workspaces, and shows a member only their own workspace\u2019s figures', async () => {
    app = await server(10_000);
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const first = randomBytes(6_000);
    await upload(ws, ben, request({ workId, projectId: group, bytes: first }), first);
    // Another workspace of the same server.
    const { workspaceId: other } = await json<{ workspaceId: string }>(send('POST', '/v1/workspaces', ada, { name: 'Second lab' }), 201);
    const { projectId: p2 } = await json<{ projectId: string }>(send('POST', `/v1/workspaces/${other}/projects`, ada, { name: 'Group', visibility: 'group' }), 201);
    await json(policy(other, ada, p2, 'any-audience'), 204);
    const w2 = await addPaper(other, ada, p2);
    const small = randomBytes(1_500);
    const started = await json<Share>(send('POST', `/v1/workspaces/${other}/files`, ada, request({ workId: w2, projectId: p2, bytes: small })), 200);
    expect(started.usage).toEqual({ usedBytes: 0, reservedBytes: 1_500, quotaBytes: 10_000, warning: true });
    const big = randomBytes(3_000);
    expect(await json(send('POST', `/v1/workspaces/${other}/files`, ada, request({ workId: w2, projectId: p2, bytes: big, versionId: 'ver_big_000' })), 507)).toMatchObject({ code: 'over-quota', usage: { usedBytes: 0, reservedBytes: 1_500 } });
  });

  it('reserves room atomically: of two uploads that fit only one at a time, one is refused', async () => {
    app = await server(10_000);
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    // Each upload's reservation is held until both have read the usage and decided that they fit.
    const waiting: (() => void)[] = [];
    const held: RecordDb = {
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        if (/INSERT INTO file_upload/.test(s[0]?.sql ?? '')) {
          await new Promise<void>((go) => {
            waiting.push(go);
            if (waiting.length === 2) for (const w of waiting) w();
          });
        }
        return db.batch(s);
      },
    };
    app = await server(10_000, held);
    const a = randomBytes(6_000);
    const b = randomBytes(6_000);
    const answers = await Promise.all([
      send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: group, bytes: a, versionId: 'ver_a_00000' })),
      send('POST', `/v1/workspaces/${ws}/files`, ada, request({ workId, projectId: group, bytes: b, versionId: 'ver_b_00000' })),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 507]);
    expect(await db.all('SELECT COUNT(*) AS n FROM file_upload')).toEqual([{ n: 1 }]);
  });

  it('withdraws a grant, suspends grants while the policy forbids them, and lets only the approver or an administrator withdraw', async () => {
    const { ada, ben, cyd, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(2000);
    const done = await upload(ws, ben, request({ workId, projectId: group, bytes }), bytes);
    const listed = await versions(ws, ben, workId);
    expect(listed.versions[0]!.grants).toEqual([expect.objectContaining({ id: done.grantId, projectId: group, canWithdraw: true })]);
    expect((await versions(ws, cyd, workId)).versions[0]!.grants[0]!.canWithdraw).toBe(false);
    // Narrowing the policy suspends the grant; widening it again restores it.
    await json(policy(ws, ada, group, 'selected-members'), 204);
    expect((await versions(ws, cyd, workId)).versions).toEqual([]);
    await json(policy(ws, ada, group, 'any-audience'), 204);
    expect((await versions(ws, cyd, workId)).versions).toHaveLength(1);
    expect(await json(send('POST', `/v1/workspaces/${ws}/grants/${done.grantId}/withdraw`, cyd), 403)).toMatchObject({ code: 'forbidden' });
    await json(send('POST', `/v1/workspaces/${ws}/grants/${done.grantId}/withdraw`, ben), 204);
    expect((await versions(ws, cyd, workId)).versions).toEqual([]);
    expect(await json(send('GET', `/v1/workspaces/${ws}/versions/${listed.versions[0]!.id}/parts/0`, cyd), 404)).toMatchObject({ code: 'not-found' });
    expect(await json(send('POST', `/v1/workspaces/${ws}/grants/${done.grantId}/withdraw`, ben), 404)).toMatchObject({ code: 'not-found' });
  });

  it('accepts a part of 8 MB though other requests are limited to 1 MB, and nothing larger', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(PART_SIZE + 1);
    const started = await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: group, bytes })), 200);
    expect((await putPart(ws, ben, started.uploadId!, 0, randomBytes(PART_SIZE + 1))).status).toBe(413);
    await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200);
    // Another member cannot send parts of Ben's upload.
    expect(await json(putPart(ws, ada, started.uploadId!, 1, part(bytes, 1)), 404)).toMatchObject({ code: 'not-found' });
  });

  it('removes uploads left unfinished for 7 days, with their parts', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(PART_SIZE + 5);
    const started = await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: group, bytes })), 200);
    await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200);
    expect(await blobFiles()).toHaveLength(1);
    // Seven days pass for the upload (the session's own expiry is another matter).
    await db.run('UPDATE file_upload SET expires_at = ?', [new Date(clock - 1).toISOString()]);
    // The next share cleans up; the expired upload no longer takes parts.
    const other = randomBytes(100);
    await json(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: group, bytes: other, versionId: 'ver_other_0' })), 200);
    expect(await blobFiles()).toEqual([]);
    expect(await json(putPart(ws, ben, started.uploadId!, 1, part(bytes, 1)), 404)).toMatchObject({ code: 'not-found' });
  });
});

describe('files after review M19', () => {
  const files = (ws: string) => `/v1/workspaces/${ws}/files`;
  /** A database whose batches containing `pattern` run `before` first (once each, in order of arrival). */
  const intercept = (pattern: RegExp, before: (s: Statement[]) => Promise<void>): RecordDb => ({
    all: (sql, params) => db.all(sql, params),
    run: (sql, params) => db.run(sql, params),
    batch: async (s: Statement[]) => {
      if (s.some((x) => pattern.test(x.sql))) await before(s);
      return db.batch(s);
    },
  });

  it('M19-01: a digest alone neither gives a file nor answers, before the bytes are sent, whether the workspace holds it; the true bytes publish and count once (what the usage then shows: review M20-03)', async () => {
    const { ada, ben, cyd, ws, cydId, inner } = await lab();
    // Cyd, now a researcher, is not in the inner project, where Ben shares a file.
    await json(send('POST', `/v1/workspaces/${ws}/members/${cydId}/role`, ada, { role: 'researcher' }), 204);
    await json(policy(ws, ada, inner, 'any-audience'), 204);
    const innerWork = await addPaper(ws, ben, inner);
    const bytes = randomBytes(PART_SIZE + 100);
    expect((await upload(ws, ben, request({ workId: innerWork, projectId: inner, bytes }), bytes)).status).toBe('published');
    // Cyd's own private project, with files allowed, and any paper in it.
    const { projectId: mine } = await json<{ projectId: string }>(send('POST', `/v1/workspaces/${ws}/projects`, cyd, { name: 'Mine', visibility: 'private' }), 201);
    await json(policy(ws, cyd, mine, 'any-audience'), 204);
    const cydWork = await addPaper(ws, cyd, mine);
    const claim = request({ workId: cydWork, projectId: mine, bytes, versionId: 'ver_claim_0' });
    // Claiming Ben's digest is answered as for any digest: send the bytes.
    const started = await json<Share>(send('POST', files(ws), cyd, claim), 200);
    expect(started).toMatchObject({ status: 'upload', parts: 2, received: 0 });
    const unknown = await json<Share>(send('POST', files(ws), cyd, request({ workId: cydWork, projectId: mine, bytes: randomBytes(PART_SIZE + 100), versionId: 'ver_unknown' })), 200);
    expect(unknown).toMatchObject({ status: 'upload', parts: 2, received: 0 });
    await json(send('DELETE', `/v1/workspaces/${ws}/uploads/${unknown.uploadId}`, cyd), 204);
    // Other bytes under that digest are refused at the last part.
    const fake = randomBytes(bytes.length);
    await json(putPart(ws, cyd, started.uploadId!, 0, part(fake, 0)), 200);
    expect(await json(putPart(ws, cyd, started.uploadId!, 1, part(fake, 1)), 422)).toMatchObject({ code: 'digest-mismatch' });
    expect((await versions(ws, cyd, cydWork)).versions).toEqual([]);
    // With the true bytes, the share publishes; the bytes are stored and counted once.
    const done = await upload(ws, cyd, claim, bytes);
    expect(done).toMatchObject({ status: 'published', usage: { usedBytes: bytes.length, reservedBytes: 0 } });
    expect(await db.all('SELECT COUNT(*) AS n FROM file_object')).toEqual([{ n: 1 }]);
    expect(await db.all('SELECT COUNT(*) AS n FROM file_upload')).toEqual([{ n: 0 }]);
    expect(await blobFiles()).toHaveLength(2);
    expect(sha(await fetchFile(ws, cyd, (await versions(ws, cyd, cydWork)).versions[0]!))).toBe(claim.sha256);
    // Ben, who may open the stored bytes, still shares them without sending them; with a size that is not theirs, never.
    const other = await addPaper(ws, ben, inner);
    expect(await json(send('POST', files(ws), ben, { ...request({ workId: other, projectId: inner, bytes, versionId: 'ver_ben_two' }), size: bytes.length + 1 }), 422)).toMatchObject({ code: 'size-differs' });
    expect(await json<Share>(send('POST', files(ws), ben, request({ workId: other, projectId: inner, bytes, versionId: 'ver_ben_two' })), 200)).toMatchObject({ status: 'published' });
    // A recorded share is one with a grant.
    expect((await db.all<{ outcome: string }>("SELECT outcome FROM audit WHERE action = 'share-file'")).map((r) => r.outcome)).toEqual([`ok:${inner}`, `refused:digest:${mine}`, `ok:${mine}`, `ok:${inner}`]);
  });

  it('M19-02: an upload whose publication was interrupted is finished by sending its last part again', async () => {
    const { ada, ben, cyd, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    let stop = true;
    app = await server(undefined, intercept(/INSERT OR IGNORE INTO file_object/, async () => {
      if (stop) {
        stop = false;
        throw new Error('the server stopped');
      }
    }));
    const bytes = randomBytes(PART_SIZE + 77);
    const req = request({ workId, projectId: group, bytes });
    const started = await json<Share>(send('POST', files(ws), ben, req), 200);
    await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200);
    expect((await putPart(ws, ben, started.uploadId!, 1, part(bytes, 1))).status).toBe(500);
    // Asking again finds every part in; the last part sent again publishes.
    expect(await json(send('POST', files(ws), ben, req), 200)).toMatchObject({ status: 'upload', uploadId: started.uploadId, received: 2, parts: 2 });
    expect(await json(putPart(ws, ben, started.uploadId!, 1, part(bytes, 1)), 200)).toMatchObject({ status: 'published', versionId: req.versionId });
    expect(sha(await fetchFile(ws, cyd, (await versions(ws, cyd, workId)).versions[0]!))).toBe(req.sha256);
  });

  it('M19-03: no object is stored for an upload that expired meanwhile, nor for a version that took other bytes', async () => {
    const { ada, ben, ws, group, inner, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    await json(policy(ws, ada, inner, 'any-audience'), 204);
    // Path 3: cleanup removes the upload between its last part's compare-and-set and its publication.
    let expire = true;
    app = await server(undefined, intercept(/INSERT OR IGNORE INTO file_object/, async () => {
      if (expire) {
        expire = false;
        // As cleanup does: the parts (the only blobs stored so far), then the row.
        for (const k of await store.list('')) await store.delete(k);
        await db.run('DELETE FROM file_upload');
      }
    }));
    const lost = randomBytes(500);
    const started = await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes: lost, versionId: 'ver_lost_00' })), 200);
    expect((await putPart(ws, ben, started.uploadId!, 0, lost)).status).toBe(409);
    expect(await db.all('SELECT COUNT(*) AS n FROM file_object')).toEqual([{ n: 0 }]);
    expect(await db.all('SELECT storage_bytes AS n FROM workspace WHERE id = ?', [ws])).toEqual([{ n: 0 }]);

    // Path 1: one version identifier, two contents, two projects, both publications decided before either is written.
    const place = { opId: `op_m1903_${workId}`, action: 'create', kind: 'membership', id: `in_m1903_${workId}`, baseVersion: 0, projectId: inner, body: { workId, collectionId: null } };
    expect((await json<{ answers: { status: string }[] }>(send('POST', `/v1/workspaces/${ws}/records`, ada, { ops: [place] }), 200)).answers[0]!.status).toBe('accepted');
    const waiting: (() => void)[] = [];
    app = await server(undefined, intercept(/INSERT OR IGNORE INTO file_object/, () =>
      new Promise<void>((go) => {
        waiting.push(go);
        if (waiting.length === 2) for (const w of waiting) w();
        if (waiting.length > 2) go();
      })));
    const a = randomBytes(700);
    const b = randomBytes(900);
    const startA = await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes: a, versionId: 'ver_same_00' })), 200);
    const startB = await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: inner, bytes: b, versionId: 'ver_same_00' })), 200);
    const answers = await Promise.all([putPart(ws, ben, startA.uploadId!, 0, a), putPart(ws, ben, startB.uploadId!, 0, b)]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    // One object, the one the version holds, counted once; the other upload and its part are gone.
    const objects = await db.all<{ sha256: string; size: number }>('SELECT sha256, size FROM file_object');
    expect(objects).toHaveLength(1);
    expect(await db.all('SELECT sha256 FROM file_version')).toEqual([{ sha256: objects[0]!.sha256 }]);
    expect(await db.all('SELECT storage_bytes AS n FROM workspace WHERE id = ?', [ws])).toEqual([{ n: objects[0]!.size }]);
    expect(await db.all('SELECT COUNT(*) AS n FROM file_upload')).toEqual([{ n: 0 }]);
    expect(await blobFiles()).toHaveLength(1);
  });

  it('two uploads of the same bytes finishing at once store one object and count it once (ADR 0015)', async () => {
    const { ada, ben, ws, group, inner, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    await json(policy(ws, ada, inner, 'any-audience'), 204);
    const other = await addPaper(ws, ada, inner);
    const waiting: (() => void)[] = [];
    app = await server(undefined, intercept(/INSERT OR IGNORE INTO file_object/, () =>
      new Promise<void>((go) => {
        waiting.push(go);
        if (waiting.length === 2) for (const w of waiting) w();
        if (waiting.length > 2) go();
      })));
    const bytes = randomBytes(1500);
    const startA = await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes, versionId: 'ver_twin_a0' })), 200);
    const startB = await json<Share>(send('POST', files(ws), ada, request({ workId: other, projectId: inner, bytes, versionId: 'ver_twin_b0' })), 200);
    expect([startA.status, startB.status]).toEqual(['upload', 'upload']);
    const answers = await Promise.all([putPart(ws, ben, startA.uploadId!, 0, bytes), putPart(ws, ada, startB.uploadId!, 0, bytes)]);
    expect(await Promise.all(answers.map(async (r) => [r.status, ((await r.json()) as Share).status]))).toEqual([[200, 'published'], [200, 'published']]);
    expect(await db.all('SELECT COUNT(*) AS n FROM file_object')).toEqual([{ n: 1 }]);
    expect(await db.all('SELECT id FROM file_version ORDER BY id')).toEqual([{ id: 'ver_twin_a0' }, { id: 'ver_twin_b0' }]);
    expect(await db.all('SELECT storage_bytes AS n FROM workspace WHERE id = ?', [ws])).toEqual([{ n: 1500 }]);
    expect(await db.all('SELECT COUNT(*) AS n FROM file_upload')).toEqual([{ n: 0 }]);
    // The loser's part is removed; the object's own part stays and serves both versions.
    expect(await blobFiles()).toHaveLength(1);
    for (const v of (await versions(ws, ada, other)).versions) expect(sha(await fetchFile(ws, ada, v))).toBe(sha(bytes));
  });

  it('M19-03: a missing part marks the file, and sending its bytes again repairs it without counting them twice', async () => {
    const { ada, ben, cyd, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(PART_SIZE + 300);
    const req = request({ workId, projectId: group, bytes });
    const done = await upload(ws, ben, req, bytes);
    const v = (await versions(ws, cyd, workId)).versions[0]!;
    await store.delete((await store.list('')).find((k) => k.split('/')[2] === '1')!);
    expect(await json(send('GET', `/v1/workspaces/${ws}/versions/${v.id}/parts/1`, cyd), 503)).toMatchObject({ code: 'damaged' });
    expect((await db.all<{ d: string | null }>('SELECT damaged_at AS d FROM file_object'))[0]!.d).not.toBeNull();
    // Ben may open the file, but a damaged one is not shared without its bytes: he sends them, and it is whole again.
    const again = await upload(ws, ben, req, bytes);
    expect(again).toMatchObject({ status: 'published', grantId: done.grantId, usage: { usedBytes: bytes.length, reservedBytes: 0 } });
    expect(await db.all('SELECT damaged_at AS d FROM file_object')).toEqual([{ d: null }]);
    expect(sha(await fetchFile(ws, cyd, v))).toBe(req.sha256);
    // The damaged object's remaining part is gone; only the repaired parts are stored.
    expect(await blobFiles()).toHaveLength(2);
  });

  it('M19-04: an upload is abandoned at once, one person reserves at most one largest file, and an idle upload lets its room go', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(PART_SIZE + 9);
    const started = await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes })), 200);
    // Idle: an hour to send the first part; the first part keeps it for 7 days from its start.
    const row = async () => (await db.all<{ created_at: string; expires_at: string }>('SELECT created_at, expires_at FROM file_upload'))[0]!;
    let r = await row();
    expect(Date.parse(r.expires_at) - Date.parse(r.created_at)).toBe(60 * 60 * 1000);
    await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200);
    r = await row();
    expect(Date.parse(r.expires_at) - Date.parse(r.created_at)).toBe(7 * 86_400_000);
    // Only its owner abandons it; its parts and its room go at once.
    expect(await json(send('DELETE', `/v1/workspaces/${ws}/uploads/${started.uploadId}`, ada), 404)).toMatchObject({ code: 'not-found' });
    await json(send('DELETE', `/v1/workspaces/${ws}/uploads/${started.uploadId}`, ben), 204);
    expect(await blobFiles()).toEqual([]);
    expect((await versions(ws, ben, workId)).usage.reservedBytes).toBe(0);
    // One largest file reserved; a second reservation by the same person waits for it, another person's does not.
    const huge = { ...request({ workId, projectId: group, bytes: randomBytes(10), versionId: 'ver_huge_00' }), size: 2 * 1024 * 1024 * 1024 };
    expect(await json<Share>(send('POST', files(ws), ben, huge), 200)).toMatchObject({ status: 'upload' });
    expect(await json(send('POST', files(ws), ben, request({ workId, projectId: group, bytes: randomBytes(10), versionId: 'ver_small_0' })), 409)).toMatchObject({ code: 'uploads-open' });
    expect(await json<Share>(send('POST', files(ws), ada, request({ workId, projectId: group, bytes: randomBytes(10), versionId: 'ver_small_1' })), 200)).toMatchObject({ status: 'upload' });
    // An hour without a part: the reservation lapses and the room is given back.
    await db.run('UPDATE file_upload SET expires_at = ? WHERE size = ?', [new Date(clock - 1).toISOString(), 2 * 1024 * 1024 * 1024]);
    expect(await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes: randomBytes(10), versionId: 'ver_small_0' })), 200)).toMatchObject({ status: 'upload' });
  });

  it('M19-05: a file shared for selected members is suspended when its project opens to the group, until it is shared again', async () => {
    const { ada, ben, cyd, ws, inner } = await lab();
    await json(policy(ws, ada, inner, 'any-audience'), 204);
    const innerWork = await addPaper(ws, ben, inner);
    const bytes = randomBytes(1200);
    const req = request({ workId: innerWork, projectId: inner, bytes });
    const done = await upload(ws, ben, req, bytes);
    expect((await versions(ws, ben, innerWork)).versions).toHaveLength(1);
    // A manager opens the project to the whole group: the grant, decided for selected members, no longer holds.
    await json(send('POST', `/v1/workspaces/${ws}/projects/${inner}/access`, ada, { version: 2, visibility: 'group', selectedMemberIds: [], roleOverrides: {} }), 200);
    expect((await versions(ws, ben, innerWork)).versions).toEqual([]);
    expect((await versions(ws, cyd, innerWork)).versions).toEqual([]);
    // Ben shares it again under the group audience: decided anew, without sending the bytes, the same grant.
    expect(await json<Share>(send('POST', files(ws), ben, req), 200)).toMatchObject({ status: 'published', grantId: done.grantId });
    expect(await db.all('SELECT decided_audience AS a FROM file_grant')).toEqual([{ a: 'group' }]);
    expect(sha(await fetchFile(ws, cyd, (await versions(ws, cyd, innerWork)).versions[0]!))).toBe(req.sha256);
  });

  it('M19-12: a deleted paper\u2019s file is neither listed nor served', async () => {
    const { ada, ben, cyd, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(800);
    await upload(ws, ben, request({ workId, projectId: group, bytes }), bytes);
    const v = (await versions(ws, cyd, workId)).versions[0]!;
    const del = { opId: `op_del_${workId}`, action: 'delete', kind: 'work', id: workId, baseVersion: 1 };
    expect((await json<{ answers: { status: string }[] }>(send('POST', `/v1/workspaces/${ws}/records`, ben, { ops: [del] }), 200)).answers[0]!.status).toBe('accepted');
    expect((await versions(ws, cyd, workId)).versions).toEqual([]);
    expect(await json(send('GET', `/v1/workspaces/${ws}/versions/${v.id}/parts/0`, cyd), 404)).toMatchObject({ code: 'not-found' });
  });

  it('M19-12: a viewer cannot share a file, and nothing is begun or stored', async () => {
    const { ada, cyd, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(900);
    const r = await send('POST', files(ws), cyd, request({ workId, projectId: group, bytes }));
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ code: 'forbidden' });
    expect(await db.all('SELECT COUNT(*) AS n FROM file_upload')).toEqual([{ n: 0 }]);
    expect(await blobFiles()).toEqual([]);
  });

  it('M19-12: a member removed during an upload cannot finish it, and a revoked device reaches no file route', async () => {
    const { ada, ben, cyd, ws, group, workId, benId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(PART_SIZE + 10);
    const started = await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes })), 200);
    await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200);
    await json(send('POST', `/v1/workspaces/${ws}/members/${benId}/remove`, ada), 200);
    const last = await putPart(ws, ben, started.uploadId!, 1, part(bytes, 1));
    expect([401, 403, 404]).toContain(last.status);
    expect(await db.all('SELECT COUNT(*) AS n FROM file_version')).toEqual([{ n: 0 }]);
    // Cyd revokes her own device: her token opens no file route any more.
    const { deviceId } = await json<{ deviceId: string }>(send('GET', '/v1/me', cyd), 200);
    await json(send('POST', `/v1/devices/${deviceId}/revoke`, cyd), 204);
    // Answered with the signed statement of the revocation, which the device acts on (D-56).
    for (const url of [`/v1/workspaces/${ws}/works/${workId}/versions`, `/v1/workspaces/${ws}/versions/ver_${workId}/parts/0`]) {
      expect(await json(send('GET', url, cyd), 403)).toMatchObject({ code: 'revoked', statement: { kind: 'device-revoked', deviceId } });
    }
  });

  it('M19-12: a paper removed from its project takes its file out of that project’s reach', async () => {
    const { ada, ben, cyd, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(700);
    await upload(ws, ben, request({ workId, projectId: group, bytes }), bytes);
    const v = (await versions(ws, cyd, workId)).versions[0]!;
    const [place] = await db.all<{ id: string; version: number }>("SELECT id, version FROM sync_record WHERE kind = 'membership' AND json_extract(body, '$.workId') = ?", [workId]);
    const del = { opId: `op_unplace_${workId}`, action: 'delete', kind: 'membership', id: place!.id, baseVersion: place!.version };
    const push = async (who: string, op: object) => (await json<{ answers: { status: string }[] }>(send('POST', `/v1/workspaces/${ws}/records`, who, { ops: [op] }), 200)).answers[0]!.status;
    // Not out of its only project (review M24-03): Ada keeps the paper in one of her own first.
    expect(await push(ben, del)).toBe('invalid');
    expect((await versions(ws, cyd, workId)).versions).toHaveLength(1);
    const { projectId: hers } = await json<{ projectId: string }>(send('POST', `/v1/workspaces/${ws}/projects`, ada, { name: 'Hers', visibility: 'private' }), 201);
    expect(await push(ada, { opId: `op_hers_${workId}`, action: 'create', kind: 'membership', id: `in_hers_${workId}`, baseVersion: 0, projectId: hers, body: { workId, collectionId: null } })).toBe('accepted');
    expect(await push(ben, { ...del, opId: `op_unplace2_${workId}` })).toBe('accepted');
    expect(await json(send('GET', `/v1/workspaces/${ws}/versions/${v.id}/parts/0`, cyd), 404)).toMatchObject({ code: 'not-found' });
    // Listed as an unknown paper is: nothing, so the answer does not tell that it exists.
    expect((await versions(ws, cyd, workId)).versions).toEqual([]);
    expect((await versions(ws, cyd, 'work_nobody')).versions).toEqual([]);
  });
});

describe('files after review M20', () => {
  const files = (ws: string) => `/v1/workspaces/${ws}/files`;
  const access = async (ws: string, token: string, projectId: string, version: number, visibility: string, selectedMemberIds: string[]) =>
    (await json<{ version: number }>(send('POST', `/v1/workspaces/${ws}/projects/${projectId}/access`, token, { version, visibility, selectedMemberIds, roleOverrides: {} }), 200)).version;
  const placeIn = async (ws: string, token: string, workId: string, projectId: string) => {
    const op = { opId: `op_pl_${workId}_${projectId}`.slice(0, 64), action: 'create', kind: 'membership', id: `pl_${workId}_${projectId}`.slice(0, 64), baseVersion: 0, projectId, body: { workId, collectionId: null } };
    expect((await json<{ answers: { status: string }[] }>(send('POST', `/v1/workspaces/${ws}/records`, token, { ops: [op] }), 200)).answers[0]!.status).toBe('accepted');
  };

  it('M20-02: a suspended grant is decided again without its bytes only by someone who may withdraw it', async () => {
    const { ada, ben, cyd, ws, adaId, benId, cydId, inner, workId } = await lab();
    // Cyd becomes a researcher and joins the inner project; the paper is placed there.
    expect((await send('POST', `/v1/workspaces/${ws}/members/${cydId}/role`, ada, { role: 'researcher' })).status).toBe(204);
    let v = await access(ws, ada, inner, 2, 'selected', [adaId, benId, cydId]);
    await json(policy(ws, ada, inner, 'any-audience'), 204);
    await placeIn(ws, ada, workId, inner);
    const bytes = randomBytes(1200);
    const req = request({ workId, projectId: inner, bytes, versionId: 'ver_inner_m2002' });
    expect((await upload(ws, ben, req, bytes)).status).toBe('published');
    // Cyd opens it, so she knows its version, digest and size; then she leaves the list, and the project opens to the group.
    const seen = (await versions(ws, cyd, workId)).versions.find((x) => x.id === req.versionId)!;
    expect(seen).toMatchObject({ sha256: req.sha256, size: bytes.length });
    v = await access(ws, ada, inner, v, 'selected', [adaId, benId]);
    v = await access(ws, ada, inner, v, 'group', []);
    expect((await versions(ws, cyd, workId)).versions.map((x) => x.id)).not.toContain(req.versionId);
    // Cyd asks with the values she kept: she is asked for the bytes, and nothing is shared.
    expect(await json<Share>(send('POST', files(ws), cyd, req), 200)).toMatchObject({ status: 'upload' });
    expect((await versions(ws, cyd, workId)).versions.map((x) => x.id)).not.toContain(req.versionId);
    // Ben, its approver, decides it again for the group without sending it.
    expect(await json<Share>(send('POST', files(ws), ben, req), 200)).toMatchObject({ status: 'published' });
    expect((await versions(ws, cyd, workId)).versions.map((x) => x.id)).toContain(req.versionId);
  });

  it('M20-05: sharing a grant that holds again leaves it with its approver, who can still withdraw it', async () => {
    const { ada, ben, cyd, ws, cydId, group, workId } = await lab();
    expect((await send('POST', `/v1/workspaces/${ws}/members/${cydId}/role`, ada, { role: 'researcher' })).status).toBe(204);
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(900);
    const req = request({ workId, projectId: group, bytes, basis: 'open-licence', licence: 'CC BY 4.0' });
    const first = await upload(ws, ben, req, bytes);
    expect(first.status).toBe('published');
    const again = await json<Share>(send('POST', files(ws), cyd, { ...req, rights: { ...req.rights, licence: 'CC0 1.0' } }), 200);
    expect(again).toMatchObject({ status: 'published', grantId: first.grantId });
    expect(await db.all('SELECT approved_by, licence FROM file_grant WHERE id = ?', [first.grantId!])).toEqual([{ approved_by: expect.any(String), licence: 'CC BY 4.0' }]);
    const g = (await versions(ws, ben, workId)).versions[0]!.grants[0]!;
    expect(g.canWithdraw).toBe(true);
    await json(send('POST', `/v1/workspaces/${ws}/grants/${g.id}/withdraw`, ben), 204);
  });

  it('M20-04: an upload cancelled while its last part is published either publishes whole or not at all', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(PART_SIZE + 300);
    // The cancel runs inside the publication's batch, as an interleaving would place it.
    let cancelled: Response | null = null;
    let uploadId = '';
    app = await server(undefined, {
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        if (s.some((x) => /INSERT OR IGNORE INTO file_object/.test(x.sql)) && !cancelled) cancelled = await send('DELETE', `/v1/workspaces/${ws}/uploads/${uploadId}`, ben);
        return db.batch(s);
      },
    });
    const started = await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes })), 200);
    uploadId = started.uploadId!;
    await json(putPart(ws, ben, uploadId, 0, part(bytes, 0)), 200);
    const last = await putPart(ws, ben, uploadId, 1, part(bytes, 1));
    expect(cancelled!.status).toBe(204);
    expect(last.status).toBe(409);
    expect(await last.json()).toMatchObject({ code: 'upload-closed' });
    // Nothing published, nothing counted, nothing left.
    expect(await db.all('SELECT COUNT(*) AS n FROM file_object')).toEqual([{ n: 0 }]);
    expect(await db.all('SELECT COUNT(*) AS n FROM file_version')).toEqual([{ n: 0 }]);
    expect(await db.all('SELECT storage_bytes AS n FROM workspace WHERE id = ?', [ws])).toEqual([{ n: 0 }]);
    expect(await db.all('SELECT COUNT(*) AS n FROM file_upload')).toEqual([{ n: 0 }]);
    expect(await blobFiles()).toEqual([]);
    // A late part of a cancelled upload finds nothing to open again.
    expect((await putPart(ws, ben, uploadId, 1, part(bytes, 1))).status).toBe(404);
  });

  it('M21-09: an upload cancelled while it is published leaves no version or grant, also when the bytes were stored before', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(1200);
    // Ada shared the same bytes in a project Ben does not see, so he sends them himself.
    const { projectId: own } = await json<{ projectId: string }>(send('POST', `/v1/workspaces/${ws}/projects`, ada, { name: 'Ada only', visibility: 'selected' }), 201);
    await json(policy(ws, ada, own, 'any-audience'), 204);
    const adaWork = await addPaper(ws, ada, own);
    await upload(ws, ada, request({ workId: adaWork, projectId: own, bytes, versionId: 'ver_ada_first' }), bytes);
    let cancelled: Response | null = null;
    let uploadId = '';
    app = await server(undefined, {
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        if (s.some((x) => /INSERT OR IGNORE INTO file_object/.test(x.sql)) && !cancelled) cancelled = await send('DELETE', `/v1/workspaces/${ws}/uploads/${uploadId}`, ben);
        return db.batch(s);
      },
    });
    const started = await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes, versionId: 'ver_ben_second' })), 200);
    uploadId = started.uploadId!;
    const last = await putPart(ws, ben, uploadId, 0, bytes);
    expect(cancelled!.status).toBe(204);
    expect([last.status, ((await last.json()) as { code: string }).code]).toEqual([409, 'upload-closed']);
    expect(await db.all('SELECT id FROM file_version')).toEqual([{ id: 'ver_ada_first' }]);
    expect(await db.all('SELECT version_id AS v FROM file_grant')).toEqual([{ v: 'ver_ada_first' }]);
    expect(await db.all("SELECT target FROM audit WHERE action = 'share-file' AND outcome LIKE 'ok:%'")).toEqual([{ target: 'ver_ada_first' }]);
    // The stored file is untouched.
    const v = (await versions(ws, ada, adaWork)).versions[0]!;
    expect(sha(await fetchFile(ws, ada, v))).toBe(sha(bytes));
  });

  it('M44-06: parts that the store did not remove are found again by the next cleanup', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    let fails = true;
    const refusing: BlobStore = {
      put: (k, b, o) => store.put(k, b, o), get: (k, o) => store.get(k, o), list: (p) => store.list(p),
      delete: async (k) => { if (fails) throw new BlobStoreError('unavailable', 'no answer'); return store.delete(k); },
    };
    app = await server(undefined, db, refusing);
    const bytes = randomBytes(PART_SIZE + 50);
    const started = await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes })), 200);
    await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200);
    expect((await send('DELETE', `/v1/workspaces/${ws}/uploads/${started.uploadId}`, ben)).status).toBeLessThan(300);
    expect([(await store.list('')).length, (await db.all('SELECT id FROM file_upload')).length]).toEqual([1, 1]);
    // It is over for the member, and its size is no longer reserved.
    expect((await putPart(ws, ben, started.uploadId!, 1, part(bytes, 1))).status).toBe(404);
    expect((await versions(ws, ben, workId)).usage.reservedBytes).toBe(0);
    // Two people sent the same file: the parts of the second have no row of their own any more.
    const same = randomBytes(700);
    let once = true;
    const through: RecordDb = {
      all: (sql, params) => db.all(sql, params), run: (sql, params) => db.run(sql, params),
      batch: async (s) => {
        if (once && s.some((x) => /INSERT OR IGNORE INTO file_object/.test(x.sql))) {
          once = false;
          await upload(ws, ada, request({ workId, projectId: group, bytes: same, versionId: 'ver_m4406_ada' }), same);
        }
        return db.batch(s);
      },
    };
    app = await server(undefined, through, refusing);
    const second = await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes: same, versionId: 'ver_m4406_ben' })), 200);
    await putPart(ws, ben, second.uploadId!, 0, same);
    expect((await store.list('')).length).toBe(3);
    fails = false;
    app = await server(undefined, db, refusing);
    const next = randomBytes(90);
    await upload(ws, ada, request({ workId, projectId: group, bytes: next, versionId: 'ver_m4406_next' }), next);
    const left = (await db.all<{ u: string }>('SELECT upload_id AS u FROM file_object')).map((r) => r.u);
    expect((await store.list('')).map((k) => k.split('/')[1]).sort()).toEqual(left.sort());
    expect(await db.all('SELECT id FROM file_upload')).toEqual([]);
  });

  it('M21-09: cleanup leaves an upload that a part extended after cleanup listed it', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(PART_SIZE + 50);
    const req = request({ workId, projectId: group, bytes });
    const { uploadId } = await json<Share>(send('POST', files(ws), ben, req), 200);
    await json(putPart(ws, ben, uploadId!, 0, part(bytes, 0)), 200);
    await db.run('UPDATE file_upload SET expires_at = ? WHERE id = ?', [new Date(clock - 1000).toISOString(), uploadId!]);
    let extended = false;
    app = await server(undefined, {
      all: async (sql, params) => {
        const rows = await db.all(sql, params);
        if (/^SELECT id FROM file_upload WHERE expires_at/.test(sql) && rows.length && !extended) {
          extended = true;
          await db.run('UPDATE file_upload SET expires_at = ? WHERE id = ?', [new Date(clock + 3_600_000).toISOString(), uploadId!]);
        }
        return rows as never;
      },
      run: (sql, params) => db.run(sql, params),
      batch: (s: Statement[]) => db.batch(s),
    });
    const other = randomBytes(100);
    await json(send('POST', files(ws), ada, request({ workId, projectId: group, bytes: other, versionId: 'ver_ada_other' })), 200);
    expect(extended).toBe(true);
    expect(await json<Share>(putPart(ws, ben, uploadId!, 1, part(bytes, 1)), 200)).toMatchObject({ status: 'published' });
  });

  it('M20-08: a repair whose paper gains a place just before publication is decided again and made, not answered from the old grant', async () => {
    const { ada, ben, cyd, ws, group, inner, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(1500);
    const req = request({ workId, projectId: group, bytes });
    await upload(ws, ben, req, bytes);
    // A part goes missing; a download marks the file damaged.
    for (const k of await store.list('')) await store.delete(k);
    expect((await send('GET', `/v1/workspaces/${ws}/versions/${req.versionId}/parts/0`, cyd)).status).toBe(503);
    // Ben sends the bytes again; just before the publication's batch, Ada places the paper in her inner project too.
    let moved = false;
    app = await server(undefined, {
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        if (s.some((x) => /INSERT OR IGNORE INTO file_object/.test(x.sql)) && !moved) {
          moved = true;
          await db.run("UPDATE sync_record SET version = version + 1 WHERE kind = 'membership' AND json_extract(body, '$.workId') = ?", [workId]);
        }
        return db.batch(s);
      },
    });
    expect(inner).toBeTruthy();
    const again = await upload(ws, ben, req, bytes);
    expect(again.status).toBe('published');
    expect(moved).toBe(true);
    // The repair was made: the file opens whole again.
    expect(await db.all('SELECT damaged_at FROM file_object')).toEqual([{ damaged_at: null }]);
    const v = (await versions(ws, cyd, workId)).versions[0]!;
    expect(sha(await fetchFile(ws, cyd, v))).toBe(req.sha256);
  });

  it('M20-08: a middle part that arrives while its upload is cancelled leaves no part behind', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(PART_SIZE * 2 + 100);
    const real = new FileBlobs(path.join(dir, 'files'));
    let uploadId = '';
    let late: Response | null = null;
    // The cancel lists the upload's parts; just after that listing, the middle part arrives and runs to its end.
    const racing: BlobStore = {
      put: (k, b, o) => real.put(k, b, o),
      get: (k, o) => real.get(k, o),
      delete: (k) => real.delete(k),
      list: async (prefix) => {
        const keys = await real.list(prefix);
        if (!late && uploadId && prefix.includes(uploadId)) late = await putPart(ws, ben, uploadId, 1, part(bytes, 1));
        return keys;
      },
    };
    app = await server(undefined, db, racing);
    uploadId = (await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes })), 200)).uploadId!;
    await json(putPart(ws, ben, uploadId, 0, part(bytes, 0)), 200);
    expect((await send('DELETE', `/v1/workspaces/${ws}/uploads/${uploadId}`, ben)).status).toBe(204);
    // The part found the upload closed: nothing of it was stored, and nothing of the upload is left.
    expect(late!.status).toBe(404);
    expect(await blobFiles()).toEqual([]);
    expect(await db.all('SELECT COUNT(*) AS n FROM file_upload')).toEqual([{ n: 0 }]);
  });

  it('M20-08: a middle part whose upload is closed after it was found is not recorded, and its bytes go', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(PART_SIZE * 2 + 100);
    const real = new FileBlobs(path.join(dir, 'files'));
    let uploadId = '';
    let cancelled: Promise<Response> | null = null;
    let listed!: () => void;
    const listedOnce = new Promise<void>((r) => { listed = r; });
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    // The part was found open; before its bytes are stored, a cancel closes the upload and lists its parts, then
    // waits until the part's record is written before removing what it listed.
    const blobs: BlobStore = {
      put: async (k, b, o) => {
        if (!cancelled && uploadId && k.startsWith(`u/${uploadId}/1/`)) {
          cancelled = Promise.resolve(send('DELETE', `/v1/workspaces/${ws}/uploads/${uploadId}`, ben));
          await listedOnce;
        }
        return real.put(k, b, o);
      },
      get: (k, o) => real.get(k, o),
      delete: (k) => real.delete(k),
      list: async (prefix) => {
        const keys = await real.list(prefix);
        if (cancelled) {
          listed();
          await released;
        }
        return keys;
      },
    };
    const through: RecordDb = {
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        const out = await db.batch(s);
        if (s.some((x) => /SET received = /.test(x.sql))) release();
        return out;
      },
    };
    app = await server(undefined, through, blobs);
    uploadId = (await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes })), 200)).uploadId!;
    await json(putPart(ws, ben, uploadId, 0, part(bytes, 0)), 200);
    const middle = await putPart(ws, ben, uploadId, 1, part(bytes, 1));
    expect(cancelled).not.toBeNull();
    expect((await cancelled!).status).toBe(204);
    expect(middle.status).toBe(409);
    expect(await blobFiles()).toEqual([]);
    expect(await db.all('SELECT COUNT(*) AS n FROM file_upload')).toEqual([{ n: 0 }]);
  });

  it('M20-08: a removed member\u2019s open upload gives its room back at once and is removed', async () => {
    app = await server(10_000);
    const { ada, ben, ws, benId, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const big = randomBytes(8_000);
    expect(await json<Share>(send('POST', files(ws), ben, request({ workId, projectId: group, bytes: big })), 200)).toMatchObject({ status: 'upload' });
    const other = randomBytes(5_000);
    const ask = () => send('POST', files(ws), ada, request({ workId, projectId: group, bytes: other, versionId: 'ver_ada_room' }));
    expect((await ask()).status).toBe(507);
    expect((await versions(ws, ada, workId)).usage).toMatchObject({ reservedBytes: 8_000, warning: true });
    await json(send('POST', `/v1/workspaces/${ws}/members/${benId}/remove`, ada), 200);
    // Before any cleanup has run, his reservation no longer counts.
    // Neither in the workspace's figure nor in the server's sum, which the warning at 70 % is taken from.
    expect((await versions(ws, ada, workId)).usage).toMatchObject({ reservedBytes: 0, warning: false });
    expect(await json<Share>(ask(), 200)).toMatchObject({ status: 'upload', usage: { reservedBytes: 5_000 } });
    // The share ran cleanup: Ben's upload is gone.
    expect(await db.all('SELECT member_id FROM file_upload')).toEqual([{ member_id: expect.not.stringMatching(benId) }]);
  });

  it('M20-08: a policy set while the mark moved for another reason is not recorded as set', async () => {
    const { ada, ws, group } = await lab();
    // The policy write is refused because access moved between decision and write; no `ok` row is written.
    app = await server(undefined, {
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        if (s.some((x) => /SET file_policy/.test(x.sql))) await db.run('UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = ?', [ws]);
        return db.batch(s);
      },
    });
    expect((await policy(ws, ada, group, 'any-audience')).status).toBe(409);
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'set-file-policy'")).toEqual([]);
  });
});

type Entry = { seq: number; at: string; actor: { id: string; name: string } | null; action: string; about: string | null; project: string | null; outcome: string };
describe('a project whose content no computer keeps (REQ-ACL-09, ADR 0024)', () => {
  const online = (ws: string, token: string, projectId: string, onlineOnly: unknown) => send('POST', `/v1/workspaces/${ws}/projects/${projectId}/online-only`, token, { onlineOnly });
  const told = async (ws: string, token: string, projectId: string) =>
    (await json<{ projects: { id: string; onlineOnly: boolean }[] }>(send('GET', `/v1/workspaces/${ws}/projects`, token), 200)).projects.find((p) => p.id === projectId)?.onlineOnly;

  it('is decided by who decides about its files, told to its members, and recorded', async () => {
    const { ada, ben, cyd, ws, group, inner, workId } = await lab();
    expect(await told(ws, cyd, group)).toBe(false);
    expect(await json(online(ws, ben, group, true), 403)).toMatchObject({ code: 'forbidden' });
    expect(await json(online(ws, cyd, inner, true), 404)).toMatchObject({ code: 'not-found' });
    expect(await json(online(ws, ada, group, 'yes'), 400)).toMatchObject({ code: 'invalid' });
    expect(await json(send('GET', `/v1/workspaces/${ws}/works/${workId}/versions`, cyd), 200)).toMatchObject({ onlineOnly: false });
    const mark = async () => (await db.all<{ m: number }>('SELECT policy_mark AS m FROM workspace WHERE id = ?', [ws]))[0]!.m;
    const before = await mark();
    await json(online(ws, ada, group, true), 204);
    // What is decided meanwhile is decided again, and the access ledger is written.
    expect(await mark()).toBeGreaterThan(before);
    expect(await told(ws, cyd, group)).toBe(true);
    expect(await json(send('GET', `/v1/workspaces/${ws}/works/${workId}/versions`, cyd), 200)).toMatchObject({ onlineOnly: true });
    await json(online(ws, ada, group, false), 204);
    expect(await told(ws, cyd, group)).toBe(false);
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'set-online-only'")).toEqual([{ outcome: 'ok:on' }, { outcome: 'ok:off' }]);
  });

  it('holds for a paper that any of its visible projects keeps online, and says nothing of one the member does not see', async () => {
    const { ada, ben, cyd, ws, inner, workId } = await lab();
    await json(send('POST', `/v1/workspaces/${ws}/records`, ben, { ops: [{ opId: 'op_second_place', action: 'create', kind: 'membership', id: 'in_second_place', baseVersion: 0, projectId: inner, body: { workId, collectionId: null } }] }), 200);
    await json(online(ws, ada, inner, true), 204);
    expect(await json(send('GET', `/v1/workspaces/${ws}/works/${workId}/versions`, ben), 200)).toMatchObject({ onlineOnly: true });
    expect(await json(send('GET', `/v1/workspaces/${ws}/works/${workId}/versions`, cyd), 200)).toMatchObject({ onlineOnly: false });
  });

  it('is not written when access changed meanwhile, and then not recorded', async () => {
    const { ada, ws, group } = await lab();
    const racing: RecordDb = {
      all: (sql, params) => db.all(sql, params), run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        if (s.some((x) => /SET online_only/.test(x.sql))) await db.run('UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = ?', [ws]);
        return db.batch(s);
      },
    };
    app = await server(undefined, racing);
    expect(await json(online(ws, ada, group, true), 409)).toMatchObject({ code: 'changed' });
    expect(await db.all("SELECT 1 FROM audit WHERE action = 'set-online-only'")).toEqual([]);
  });
});

describe('where a model may read a project’s papers (REQ-AI-03, ADR 0026)', () => {
  const ai = (ws: string, token: string, projectId: string, rule: unknown) => send('POST', `/v1/workspaces/${ws}/projects/${projectId}/ai-rule`, token, { rule });
  const told = async (ws: string, token: string, projectId: string) =>
    (await json<{ projects: { id: string; aiRule: string }[] }>(send('GET', `/v1/workspaces/${ws}/projects`, token), 200)).projects.find((p) => p.id === projectId)?.aiRule;
  const ofPaper = async (ws: string, token: string, workId: string) => (await json<{ aiRule: string }>(send('GET', `/v1/workspaces/${ws}/works/${workId}/versions`, token), 200)).aiRule;

  /** What a person says a paper is; without it the paper stays on one's own computer (U-24, D-99). */
  const say = async (workId: string, status: string, confirmed = status) => {
    const body = JSON.parse((await db.all<{ body: string }>('SELECT body FROM sync_record WHERE id = ?', [workId]))[0]!.body) as Record<string, unknown>;
    await db.run('UPDATE sync_record SET body = ? WHERE id = ?', [JSON.stringify({ ...body, status, statusConfirmed: { status: confirmed, at: '2026-12-20T08:00:00.000Z' } }), workId]);
  };

  it('is “this computer only” until who decides about its files says otherwise, told to its members, and recorded', async () => {
    const { ada, ben, cyd, ws, group, inner, workId } = await lab();
    await say(workId, 'published');
    expect(await told(ws, cyd, group)).toBe('local-only');
    expect(await ofPaper(ws, cyd, workId)).toBe('local-only');
    expect(await json(ai(ws, ben, group, 'cloud-allowed'), 403)).toMatchObject({ code: 'forbidden' });
    expect(await json(ai(ws, cyd, inner, 'disabled'), 404)).toMatchObject({ code: 'not-found' });
    for (const bad of ['anywhere', null, true, ['disabled']]) expect(await json(ai(ws, ada, group, bad), 400)).toMatchObject({ code: 'invalid' });
    const mark = async () => (await db.all<{ m: number }>('SELECT policy_mark AS m FROM workspace WHERE id = ?', [ws]))[0]!.m;
    const before = await mark();
    for (const rule of ['cloud-allowed', 'cloud-confirm', 'lab-only', 'disabled', 'local-only', 'cloud-allowed']) {
      await json(ai(ws, ada, group, rule), 204);
      expect([await told(ws, cyd, group), await ofPaper(ws, cyd, workId)]).toEqual([rule, rule]);
    }
    // What is decided meanwhile is decided again, and the access ledger is written.
    expect(await mark()).toBe(before + 6);
    expect((await db.all<{ outcome: string }>("SELECT outcome FROM audit WHERE action = 'set-ai-rule' ORDER BY seq")).slice(0, 2)).toEqual([{ outcome: 'ok:cloud-allowed' }, { outcome: 'ok:cloud-confirm' }]);
  });

  it('a paper that is not public stays on one’s own computer, whatever its projects allow (review M33-01)', async () => {
    const { ada, ben, cyd, ws, group, workId } = await lab();
    await json(ai(ws, ada, group, 'cloud-allowed'), 204);
    // Nobody has said anything of it yet.
    expect(await ofPaper(ws, cyd, workId)).toBe('local-only');
    for (const [status, confirmed, rule] of [['under-review', 'under-review', 'local-only'], ['unpublished', 'unpublished', 'local-only'], ['published', 'published', 'cloud-allowed'], ['published', 'under-review', 'local-only']] as const) {
      await say(workId, status, confirmed);
      expect([status, confirmed, await ofPaper(ws, cyd, workId), await ofPaper(ws, ben, workId)]).toEqual([status, confirmed, rule, rule]);
    }
    // A stricter project stays stricter.
    await json(ai(ws, ada, group, 'disabled'), 204);
    await say(workId, 'unpublished');
    expect(await ofPaper(ws, cyd, workId)).toBe('disabled');
  });

  it('the strictest of a paper’s visible projects holds, and nothing is said of one the member does not see', async () => {
    const { ada, ben, cyd, ws, group, inner, workId } = await lab();
    await say(workId, 'published');
    await json(send('POST', `/v1/workspaces/${ws}/records`, ben, { ops: [{ opId: 'op_second_place', action: 'create', kind: 'membership', id: 'in_second_place', baseVersion: 0, projectId: inner, body: { workId, collectionId: null } }] }), 200);
    await json(ai(ws, ada, group, 'cloud-allowed'), 204);
    await json(ai(ws, ada, inner, 'disabled'), 204);
    expect(await ofPaper(ws, ben, workId)).toBe('disabled');
    expect(await ofPaper(ws, cyd, workId)).toBe('cloud-allowed');
  });
});

describe('what the server recorded, as far as a member may know it (REQ-ACL-08, ADR 0024)', () => {
  const audit = (ws: string, token: string, query = '') => json<{ entries: Entry[]; next: number | null }>(send('GET', `/v1/workspaces/${ws}/audit${query}`, token), 200);
  const actions = (r: { entries: Entry[] }) => r.entries.map((e) => e.action);

  it('shows the whole record to owners and admins, with names and newest first; others are refused', async () => {
    const { ada, ben, ws, adaId, group, benId } = await lab();
    const r = await audit(ws, ada);
    expect(r.next).toBeNull();
    expect(actions(r)).toEqual(['set-project-access', 'create-project', 'create-project', 'redeem-invitation', 'invite', 'redeem-invitation', 'invite', 'create-workspace']);
    expect(r.entries[0]).toMatchObject({ actor: { id: adaId }, about: 'Inner', outcome: expect.stringMatching(/^ok:selected/) });
    expect(r.entries.at(-3)).toMatchObject({ action: 'redeem-invitation', actor: { id: benId }, outcome: 'ok:active' });
    expect(r.entries[0]!.actor!.name).not.toBe('');
    expect(await json(send('GET', `/v1/workspaces/${ws}/audit`, ben), 403)).toMatchObject({ code: 'forbidden' });
    // Nothing but the group's: sign-ins are nobody else's business.
    expect(JSON.stringify(r)).not.toContain('sign-in');
    expect(await json(send('GET', `/v1/workspaces/${ws}/audit?before=x`, ada), 400)).toMatchObject({ code: 'invalid' });
    expect(await json(send('GET', `/v1/workspaces/${ws}/audit?project=${group}x`, ada), 404)).toMatchObject({ code: 'not-found' });
  });

  it('shows a project’s members that an admin gave themselves sight, and nothing of projects they do not see', async () => {
    const { ada, ben, cyd, ws, adaId, benId, cydId, group } = await lab();
    const { projectId: bens } = await json<{ projectId: string }>(send('POST', `/v1/workspaces/${ws}/projects`, ben, { name: 'Of Ben', visibility: 'selected' }), 201);
    expect(await json(send('GET', `/v1/workspaces/${ws}/audit?project=${bens}`, cyd), 404)).toMatchObject({ code: 'not-found' });
    await json(send('POST', `/v1/workspaces/${ws}/projects/${bens}/access`, ada, { version: 1, visibility: 'selected', selectedMemberIds: [adaId, benId, cydId], roleOverrides: {} }), 200);
    const seen = await audit(ws, cyd, `?project=${bens}`);
    expect(actions(seen)).toEqual(['admin-gives-self-sight', 'set-project-access', 'create-project']);
    expect(seen.entries[0]).toMatchObject({ actor: { id: adaId }, about: 'Of Ben' });
    // The record of another project holds none of it.
    expect(actions(await audit(ws, cyd, `?project=${group}`))).toEqual(['create-project']);
    // A private project is no news for an admin who may not know of it.
    await json(send('POST', `/v1/workspaces/${ws}/projects`, ben, { name: 'Private of Ben', visibility: 'private' }), 201);
    expect(JSON.stringify(await audit(ws, ada))).not.toContain('Private of Ben');
    expect(actions(await audit(ws, ada)).filter((a) => a === 'create-project')).toHaveLength(3);
  });

  it('records who got a file once a day, and shows it only to who decides about the project’s files and to the person', async () => {
    const { ada, ben, cyd, ws, cydId, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(PART_SIZE + 10);
    await upload(ws, ben, request({ workId, projectId: group, bytes }), bytes);
    const v = (await versions(ws, cyd, workId)).versions[0]!;
    await fetchFile(ws, cyd, v);
    await fetchFile(ws, cyd, v);
    const opened = async (token: string, query = `?project=${group}`) => (await audit(ws, token, query)).entries.filter((e) => e.action === 'open-file');
    expect(await opened(ada)).toEqual([expect.objectContaining({ actor: expect.objectContaining({ id: cydId }), about: 'paper.pdf', project: null, outcome: 'ok' })]);
    expect(await opened(ada, '')).toHaveLength(1);
    expect(await opened(cyd)).toHaveLength(1);
    expect(await opened(ben)).toEqual([]);
    await db.run("UPDATE audit SET at = ? WHERE action = 'open-file'", [new Date(clock - 25 * 3_600_000).toISOString()]);
    await fetchFile(ws, cyd, v);
    expect(await db.all("SELECT COUNT(*) AS n FROM audit WHERE action = 'open-file'")).toEqual([{ n: 2 }]);
    // Sharing and withdrawing it is for every member of the project, with its name and the project's.
    await json(send('POST', `/v1/workspaces/${ws}/grants/${v.grants[0]!.id}/withdraw`, ben), 204);
    const all = (await audit(ws, cyd, `?project=${group}`)).entries;
    expect(all.filter((e) => e.action !== 'open-file').map((e) => [e.action, e.about, e.project])).toEqual([
      ['withdraw-file-grant', 'paper.pdf', 'Group'], ['share-file', 'paper.pdf', 'Group'], ['set-file-policy', 'Group', null], ['create-project', 'Group', null],
    ]);
  });

  it('M30-04: one file in two projects: who fetched it, or failed to share it, is told only in the project through which they did', async () => {
    const { ada, ben, cyd, ws, adaId, benId, cydId, group, inner, workId } = await lab();
    // Ben decides in a project of his own that Cyd does not see; Cyd reads the paper in the group's.
    const { projectId: bens } = await json<{ projectId: string }>(send('POST', `/v1/workspaces/${ws}/projects`, ben, { name: 'Of Ben', visibility: 'private' }), 201);
    for (const [who, p] of [[ada, group], [ada, inner], [ben, bens]] as const) await json(policy(ws, who, p, p === group ? 'any-audience' : 'selected-members'), 204);
    await json(send('POST', `/v1/workspaces/${ws}/records`, ben, { ops: [bens, inner].map((projectId, i) => ({ opId: `op_place_${i}`, action: 'create', kind: 'membership', id: `in_place_${i}`, baseVersion: 0, projectId, body: { workId, collectionId: null } })) }), 200);
    const bytes = randomBytes(200);
    for (const projectId of [group, bens, inner]) expect((await upload(ws, ben, request({ workId, projectId, bytes }), bytes)).status).toBe('published');
    await fetchFile(ws, cyd, (await versions(ws, cyd, workId)).versions[0]!);
    const opened = async (token: string, p: string) => (await audit(ws, token, p && `?project=${p}`)).entries.filter((e) => e.action === 'open-file').map((e) => [e.actor!.id, e.outcome]);
    expect([await opened(ben, bens), await opened(ada, inner), await opened(ada, group), await opened(cyd, group)]).toEqual([[], [], [[cydId, 'ok']], [[cydId, 'ok']]]);
    // Ada reads it in two projects, and it is recorded for both; the answer names neither.
    await fetchFile(ws, ada, (await versions(ws, ada, workId)).versions[0]!);
    expect((await opened(ada, inner)).concat(await opened(ada, group))).toEqual([[adaId, 'ok'], [adaId, 'ok'], [cydId, 'ok']]);
    expect(await opened(ben, bens)).toEqual([]);
    // A share that was refused in Ben's project is no news for those of the group's.
    await json(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: bens, bytes, basis: 'publisher-restricted', licence: '' })), 200);
    const shares = async (token: string, p: string) => (await audit(ws, token, `?project=${p}`)).entries.filter((e) => e.action === 'share-file').map((e) => [e.actor!.id, e.outcome.split(':')[0]]);
    expect(await shares(ben, bens)).toEqual([[benId, 'not-shared'], [benId, 'ok']]);
    expect(await shares(cyd, group)).toEqual([[benId, 'ok']]);
    for (const p of [group, inner]) expect(JSON.stringify(await audit(ws, ada, `?project=${p}`))).not.toContain(bens);
  });

  it('M31-05: a first share that was refused is told in its project, without a name, and nowhere else', async () => {
    const { ada, ben, cyd, ws, benId, group, workId } = await lab();
    const { projectId: bens } = await json<{ projectId: string }>(send('POST', `/v1/workspaces/${ws}/projects`, ben, { name: 'Of Ben', visibility: 'private' }), 201);
    await json(send('POST', `/v1/workspaces/${ws}/records`, ben, { ops: [{ opId: 'op_place_0', action: 'create', kind: 'membership', id: 'in_place_0', baseVersion: 0, projectId: bens, body: { workId, collectionId: null } }] }), 200);
    const bytes = randomBytes(200);
    for (const projectId of [group, bens]) await json(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId, bytes })), 200);
    const shares = async (token: string, p: string) => (await audit(ws, token, p && `?project=${p}`)).entries.filter((e) => e.action === 'share-file').map((e) => [e.actor!.id, e.about, e.project, e.outcome.split(':')[0]]);
    expect(await shares(ada, group)).toEqual([[benId, null, 'Group', 'not-shared']]);
    expect(await shares(cyd, group)).toEqual([[benId, null, 'Group', 'not-shared']]);
    expect(await shares(ben, bens)).toEqual([[benId, null, 'Of Ben', 'not-shared']]);
    expect(await shares(ada, '')).toEqual([[benId, null, 'Group', 'not-shared']]);
    expect(JSON.stringify(await audit(ws, ada))).not.toContain(bens);
  });

  it('M30-08: a long run of entries that are not for the caller is passed, each part going on where the last one stopped', async () => {
    const { ada, cyd, ws, group } = await lab();
    const top = (await db.all<{ n: number }>('SELECT MAX(seq) AS n FROM audit'))[0]!.n;
    await db.batch(Array.from({ length: 5_200 }, (_, i) => ({ sql: "INSERT INTO audit (seq, at, workspace_id, actor, action, target, outcome) VALUES (?, '2026-12-01T00:00:00.000Z', ?, NULL, 'open-file', 'ver_unseen', 'ok')", params: [top + 1 + i, ws] })));
    const one = await audit(ws, cyd, `?project=${group}`);
    expect([one.entries, one.next]).toEqual([[], top + 201]);
    const two = await audit(ws, cyd, `?project=${group}&before=${one.next}`);
    expect([actions(two), two.next]).toEqual([['create-project'], null]);
    expect((await audit(ws, ada, `?before=${one.next}`)).entries).toHaveLength(8);
  });

  it('M30-10: records that a removed computer was refused, and names the member, not the computer', async () => {
    const { ada, ben, ws, benId } = await lab();
    const devices = await db.all<{ id: string }>('SELECT d.id FROM device d JOIN workspace_member m ON m.account_id = d.account_id WHERE m.id = ?', [benId]);
    const second = await signIn('ben');
    await json(send('POST', `/v1/devices/${devices[0]!.id}/revoke`, second), 204);
    for (let i = 0; i < 2; i++) expect((await send('GET', `/v1/workspaces/${ws}/records`, ben)).status).toBe(403);
    const r = await audit(ws, ada);
    expect(r.entries.filter((e) => e.action === 'refused-after-end')).toEqual([expect.objectContaining({ actor: null, outcome: 'refused:device', about: expect.stringMatching(/./) })]);
    expect(JSON.stringify(r)).not.toContain(devices[0]!.id);
  });

  it('tells an admin nothing about files of a project they only administer', async () => {
    const { ada, ben, ws, benId, workId } = await lab();
    const { projectId: bens } = await json<{ projectId: string }>(send('POST', `/v1/workspaces/${ws}/projects`, ben, { name: 'Of Ben', visibility: 'selected' }), 201);
    await json(policy(ws, ben, bens, 'selected-members'), 204);
    await json(send('POST', `/v1/workspaces/${ws}/records`, ben, { ops: [{ opId: 'op_bens_place', action: 'create', kind: 'membership', id: 'in_bens_place', baseVersion: 0, projectId: bens, body: { workId, collectionId: null } }] }), 200);
    const bytes = randomBytes(100);
    expect((await upload(ws, ben, { ...request({ workId, projectId: bens, bytes }), fileName: 'unseen.pdf' }, bytes)).status).toBe('published');
    for (const q of ['', `?project=${bens}`]) {
      const r = await audit(ws, ada, q);
      expect(JSON.stringify(r)).not.toContain('unseen.pdf');
      expect(actions(r)).not.toContain('share-file');
      expect(actions(r)).toContain('set-file-policy');
    }
    expect((await audit(ws, ben, `?project=${bens}`)).entries[0]).toMatchObject({ action: 'share-file', about: 'unseen.pdf', actor: { id: benId } });
  });

  it('records once a day that a removed member was refused (TC-ACL-04)', async () => {
    const { ada, cyd, ws, cydId } = await lab();
    await json(send('POST', `/v1/workspaces/${ws}/members/${cydId}/remove`, ada, {}), 200);
    for (let i = 0; i < 3; i++) expect((await send('GET', `/v1/workspaces/${ws}/records`, cyd)).status).toBe(403);
    const r = await audit(ws, ada);
    expect(actions(r).slice(0, 2)).toEqual(['refused-after-end', 'remove-member']);
    expect(actions(r).filter((a) => a === 'refused-after-end')).toHaveLength(1);
    expect(r.entries[0]).toMatchObject({ actor: null, outcome: 'refused:membership' });
    expect(r.entries[0]!.about).toBeTruthy();
  });

  it('comes in parts, each going on where the last ended', async () => {
    const { ada, ws, group } = await lab();
    for (let i = 0; i < 130; i++) await json(policy(ws, ada, group, i % 2 ? 'none' : 'any-audience'), 204);
    const one = await audit(ws, ada);
    expect([one.entries.length, one.next]).toEqual([100, one.entries.at(-1)!.seq]);
    const two = await audit(ws, ada, `?before=${one.next}`);
    expect([two.entries.length, two.next]).toEqual([38, null]);
    const seqs = [...one.entries, ...two.entries].map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => b - a));
    expect(new Set(seqs).size).toBe(138);
  });
});

describe('the files of several papers at once (ADR 0024)', () => {
  it('are listed as each alone would be, with the rule of their projects; a wrong question is refused', async () => {
    const { ada, ben, cyd, ws, group, inner, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(100);
    await upload(ws, ben, request({ workId, projectId: group, bytes }), bytes);
    const other = await addPaper(ws, ben, group);
    const unseen = await addPaper(ws, ben, inner);
    const many = (token: string, workIds: unknown) => send('POST', `/v1/workspaces/${ws}/versions`, token, { workIds });
    const r = await json<{ papers: { workId: string; versions: Version[]; onlineOnly: boolean }[]; usage: Usage }>(many(cyd, [workId, other, unseen, workId]), 200);
    const { versions: alone, usage } = await versions(ws, cyd, workId);
    expect(r).toMatchObject({ papers: [{ workId, versions: alone, onlineOnly: false }, { workId: other, versions: [], onlineOnly: false }, { workId: unseen, versions: [], onlineOnly: false }], usage });
    // Of a paper this member does not see, no rule is told, and that is no leave.
    expect((r.papers as unknown as { aiRule: string }[]).map((p) => p.aiRule)).toEqual(['local-only', 'local-only', 'disabled']);
    expect(alone).toHaveLength(1);
    await json(send('POST', `/v1/workspaces/${ws}/projects/${inner}/online-only`, ada, { onlineOnly: true }), 204);
    expect((await json<{ papers: { onlineOnly: boolean }[] }>(many(ben, [workId, unseen]), 200)).papers.map((p) => p.onlineOnly)).toEqual([false, true]);
    expect((await json<{ papers: { onlineOnly: boolean }[] }>(many(cyd, [unseen]), 200)).papers.map((p) => p.onlineOnly)).toEqual([false]);
    const unknown = (length: number) => Array.from({ length }, (_, i) => `work_unknown_${i}`);
    expect((await json<{ papers: unknown[] }>(many(cyd, unknown(200)), 200)).papers).toHaveLength(200);
    for (const wrong of [undefined, 'x', ['a b'], unknown(201)]) expect(await json(many(cyd, wrong), 400)).toMatchObject({ code: 'invalid' });
  });
});

describe('Internal Research Group Reading on a server (D-235, ADR 0063, TC-SHR-07)', () => {
  const reading = (ws: string, token: string, projectId: string, on: boolean) => send('POST', `/v1/workspaces/${ws}/projects/${projectId}/internal-reading`, token, { on });
  /** The sharer's two confirmations for internal reading: the members' authorization, and that the paper is public (R7-1-05). */
  const IR = { internalReading: true, publicChecked: true };
  const projectsOf = (ws: string, token: string) => json<{ projects: { id: string; internalReading: boolean }[] }>(send('GET', `/v1/workspaces/${ws}/projects`, token), 200);

  it('shares an institutional-licence or unknown PDF only with the option on and both confirmations, and keeps a publisher’s restriction and unpublished work out', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    const bytes = randomBytes(1000);
    const share = (o: Partial<Parameters<typeof request>[0]> & { internalReading?: boolean }) =>
      json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, { ...request({ workId, projectId: group, bytes, basis: 'institutional-licence', licence: '', ...o }), ...(o.internalReading === undefined ? {} : { internalReading: o.internalReading }) }), 200);
    // Off by default: as before D-235, whatever the sharer confirms.
    expect((await projectsOf(ws, ben)).projects.find((p) => p.id === group)!.internalReading).toBe(false);
    expect((await share({ internalReading: true })).outcome!.share).toBe('link-only');
    // Only who decides about the project's files turns it on; the request is checked.
    expect(await json(reading(ws, ben, group, true), 403)).toMatchObject({ code: 'forbidden' });
    expect(await json(send('POST', `/v1/workspaces/${ws}/projects/${group}/internal-reading`, ada, { on: 'yes' }), 400)).toMatchObject({ code: 'invalid' });
    expect(await json(send('POST', `/v1/workspaces/${ws}/files`, ben, { ...request({ workId, projectId: group, bytes }), internalReading: 'yes' }), 400)).toMatchObject({ code: 'invalid' });
    await json(reading(ws, ada, group, true), 204);
    expect((await projectsOf(ws, ben)).projects.find((p) => p.id === group)!.internalReading).toBe(true);
    // On: without the internal confirmation it asks for it; a publisher's restriction and unpublished work stay out.
    expect((await share({})).outcome).toMatchObject({ share: 'needs-confirmation', explanation: expect.stringContaining('authorized user') });
    expect((await share({ internalReading: true, confirmed: false })).outcome!.share).toBe('needs-confirmation');
    expect((await share({ basis: 'publisher-restricted', ...IR })).outcome!.share).toBe('link-only');
    expect((await share({ unpublished: true, ...IR })).outcome!.share).toBe('blocked');
    expect(await blobFiles()).toEqual([]);
    // The paper's status is the group's record's (R7-1-05): nobody confirmed it, so the sharer is asked, paper by paper.
    expect((await share({ internalReading: true })).outcome).toMatchObject({ share: 'needs-confirmation', explanation: expect.stringContaining('published, accepted or a preprint') });
    // Under review by the group's record, whatever the sharer says: the institution's approval, as for unpublished work.
    const draft = await addPaper(ws, ben, group, undefined, { status: 'under-review' });
    const shareDraft = (o: Record<string, unknown>) => json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, { ...request({ workId: draft, projectId: group, bytes, basis: 'unknown', licence: '' }), ...IR, ...o }), 200);
    expect((await shareDraft({})).outcome).toMatchObject({ share: 'blocked', explanation: expect.stringContaining('approval') });
    // A preprint a person confirmed is not asked about.
    const preprint = await addPaper(ws, ben, group, undefined, { status: 'preprint', statusConfirmed: { status: 'preprint', at: '2026-12-01T00:00:00.000Z' } });
    const sharePreprint = json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, { ...request({ workId: preprint, projectId: group, bytes: randomBytes(50), basis: 'unknown', licence: '' }), internalReading: true }), 200);
    expect((await sharePreprint).status).toBe('upload');
    expect(await json(send('POST', `/v1/workspaces/${ws}/files`, ben, { ...request({ workId, projectId: group, bytes }), publicChecked: 'yes' }), 400)).toMatchObject({ code: 'invalid' });
    // With both: shared, marked internal, recorded with its basis.
    const done = await upload(ws, ben, { ...request({ workId, projectId: group, bytes, basis: 'unknown', licence: '' }), ...IR } as ReturnType<typeof request>, bytes);
    expect(done.status).toBe('published');
    expect(await db.all('SELECT basis, reading FROM file_grant')).toEqual([{ basis: 'unknown', reading: 'internal' }]);
    const v = (await versions(ws, ada, workId)).versions[0]!;
    expect(v.grants[0]).toMatchObject({ projectId: group, reading: 'internal' });
    expect(await fetchFile(ws, ada, v)).toEqual(Buffer.from(bytes));
    expect(await db.all("SELECT outcome FROM audit WHERE action IN ('set-internal-reading', 'share-file') AND outcome LIKE 'ok:%' ORDER BY seq")).toEqual([
      { outcome: 'ok:on' }, { outcome: `ok:internal:unknown:${group}` },
    ]);
  });

  it('suspends internal-reading grants when the option is turned off, and only those; they hold again when it is on', async () => {
    const { ada, ben, cyd, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    await json(reading(ws, ada, group, true), 204);
    const other = await addPaper(ws, ben, group);
    const a = randomBytes(700);
    const b = randomBytes(800);
    expect((await upload(ws, ben, { ...request({ workId, projectId: group, bytes: a, basis: 'institutional-licence', licence: '' }), ...IR } as ReturnType<typeof request>, a)).status).toBe('published');
    expect((await upload(ws, ben, request({ workId: other, projectId: group, bytes: b }), b)).status).toBe('published');
    await json(reading(ws, ada, group, false), 204);
    const [internal] = (await versions(ws, cyd, workId)).versions;
    expect(internal).toBeUndefined();
    expect(await json(send('GET', `/v1/workspaces/${ws}/versions/ver_${workId}/parts/0`, cyd), 404)).toMatchObject({ code: 'not-found' });
    // The openly licensed file is untouched.
    expect((await versions(ws, cyd, other)).versions).toHaveLength(1);
    // Sharing it again while off is refused; turned on again, the grant holds as it was.
    expect((await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, { ...request({ workId, projectId: group, bytes: a, basis: 'institutional-licence', licence: '' }), ...IR }), 200)).outcome!.share).toBe('link-only');
    await json(reading(ws, ada, group, true), 204);
    expect(await fetchFile(ws, cyd, (await versions(ws, cyd, workId)).versions[0]!)).toEqual(Buffer.from(a));
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'set-internal-reading' ORDER BY seq")).toEqual([{ outcome: 'ok:on' }, { outcome: 'ok:off' }, { outcome: 'ok:on' }]);
  });

  it('lists and serves an internal-reading file only to a client that keeps it inside ResearchBase; an older one is not given it (R7-1-01)', async () => {
    const { ada, ben, cyd, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    await json(reading(ws, ada, group, true), 204);
    const a = randomBytes(600);
    expect((await upload(ws, ben, { ...request({ workId, projectId: group, bytes: a, basis: 'unknown', licence: '' }), ...IR } as ReturnType<typeof request>, a)).status).toBe('published');
    // A client that does not say `reading=internal`, as rc.6 does not: not listed, one by one or in a batch, not served.
    expect((await versions(ws, cyd, workId, '')).versions).toEqual([]);
    expect((await json<{ papers: { versions: Version[] }[] }>(send('POST', `/v1/workspaces/${ws}/versions`, cyd, { workIds: [workId] }), 200)).papers[0]!.versions).toEqual([]);
    expect(await json(send('GET', `/v1/workspaces/${ws}/versions/ver_${workId}/parts/0`, cyd), 404)).toMatchObject({ code: 'not-found' });
    expect(await json(send('GET', `/v1/workspaces/${ws}/versions/ver_${workId}/parts/0?reading=other`, cyd), 404)).toMatchObject({ code: 'not-found' });
    // This version of ResearchBase, which says so, is given it.
    const [v] = (await versions(ws, cyd, workId)).versions;
    expect(v!.grants.map((g) => g.reading)).toEqual(['internal']);
    expect(await fetchFile(ws, cyd, v!)).toEqual(Buffer.from(a));
    expect(await fetchFile(ws, cyd, v!, '?reading=internal')).toEqual(Buffer.from(a));
  });

  it('decides again at the last part: an option turned off during the upload publishes nothing', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    await json(reading(ws, ada, group, true), 204);
    const bytes = randomBytes(PART_SIZE + 10);
    const started = await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, { ...request({ workId, projectId: group, bytes, basis: 'unknown', licence: '' }), ...IR }), 200);
    expect(started.status).toBe('upload');
    await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200);
    await json(reading(ws, ada, group, false), 204);
    expect(await json(putPart(ws, ben, started.uploadId!, 1, part(bytes, 1)), 403)).toMatchObject({ code: 'not-shared' });
    expect(await db.all('SELECT COUNT(*) AS n FROM file_grant')).toEqual([{ n: 0 }]);
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'share-file' ORDER BY seq DESC LIMIT 1")).toEqual([{ outcome: `refused:link-only:${group}` }]);
  });

  it('tells the record in words: the option, and a share for internal reading with its basis', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    await json(reading(ws, ada, group, true), 204);
    const bytes = randomBytes(900);
    await upload(ws, ben, { ...request({ workId, projectId: group, bytes, basis: 'institutional-licence', licence: '' }), ...IR } as ReturnType<typeof request>, bytes);
    const entries = (await json<{ entries: { action: string; about: string | null; project: string | null; outcome: string }[] }>(send('GET', `/v1/workspaces/${ws}/audit?project=${group}`, ben), 200)).entries;
    expect(entries.slice(0, 2).map((e) => [e.action, e.about, e.project, e.outcome])).toEqual([
      ['share-file', 'paper.pdf', 'Group', 'ok:internal:institutional-licence'], ['set-internal-reading', 'Group', null, 'ok:on'],
    ]);
  });
  it('a file read only for internal reading is not shared on from there without its bytes being sent (R7-2-06, R7-2-09)', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    await json(reading(ws, ada, group, true), 204);
    const bytes = randomBytes(900);
    expect((await upload(ws, ben, { ...request({ workId, projectId: group, bytes, basis: 'institutional-licence', licence: '' }), ...IR } as ReturnType<typeof request>, bytes)).status).toBe('published');
    // Ada reads it in the project; sharing the same bytes as her own, for another paper, she is asked to send them.
    expect(await fetchFile(ws, ada, (await versions(ws, ada, workId)).versions[0]!)).toEqual(Buffer.from(bytes));
    const other = await addPaper(ws, ada, group);
    expect(await json(send('POST', `/v1/workspaces/${ws}/files`, ada, request({ workId: other, projectId: group, bytes, basis: 'own-work', licence: '' })), 200)).toMatchObject({ status: 'upload', received: 0 });
    // Someone who can open the bytes through an ordinary grant is not asked for them, as before.
    const plain = randomBytes(800);
    expect((await upload(ws, ben, request({ workId, projectId: group, bytes: plain, versionId: 'ver_plain' }), plain)).status).toBe('published');
    const third = await addPaper(ws, ada, group);
    expect(await json(send('POST', `/v1/workspaces/${ws}/files`, ada, request({ workId: third, projectId: group, bytes: plain, basis: 'own-work', licence: '' })), 200)).toMatchObject({ status: 'published', reading: 'normal' });
  });

  it('a resumed upload is decided on the request that resumed it; the answer and the audit follow the grant that holds (R7-2-02)', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    await json(reading(ws, ada, group, true), 204);
    const bytes = randomBytes(PART_SIZE + 77);
    // Begun on an open licence, interrupted after one part.
    const started = await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: group, bytes })), 200);
    await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200);
    // Resumed for internal reading, on both confirmations: the same upload goes on, under what was confirmed now.
    const internal = { ...request({ workId, projectId: group, bytes, basis: 'institutional-licence', licence: '' }), ...IR };
    expect(await json(send('POST', `/v1/workspaces/${ws}/files`, ben, internal), 200)).toMatchObject({ status: 'upload', uploadId: started.uploadId, received: 1 });
    expect(await json(putPart(ws, ben, started.uploadId!, 1, part(bytes, 1)), 200)).toMatchObject({ status: 'published', reading: 'internal' });
    expect(await db.all('SELECT basis, reading FROM file_grant')).toEqual([{ basis: 'institutional-licence', reading: 'internal' }]);
    // Shared again on an open licence: the grant that holds is answered as it is, and recorded as it is.
    expect(await json(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: group, bytes })), 200)).toMatchObject({ status: 'published', reading: 'internal' });
    expect(await db.all('SELECT basis, reading FROM file_grant')).toEqual([{ basis: 'institutional-licence', reading: 'internal' }]);
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'share-file' ORDER BY seq")).toEqual([
      { outcome: `ok:internal:institutional-licence:${group}` }, { outcome: `ok:internal:institutional-licence:${group}` },
    ]);
  });

  it('an ordinary share is answered and recorded as ordinary, also when it was begun for internal reading (R7-2-02)', async () => {
    const { ada, ben, ws, group, workId } = await lab();
    await json(policy(ws, ada, group, 'any-audience'), 204);
    await json(reading(ws, ada, group, true), 204);
    const bytes = randomBytes(PART_SIZE + 77);
    const internal = { ...request({ workId, projectId: group, bytes, basis: 'institutional-licence', licence: '' }), ...IR };
    const started = await json<Share>(send('POST', `/v1/workspaces/${ws}/files`, ben, internal), 200);
    await json(putPart(ws, ben, started.uploadId!, 0, part(bytes, 0)), 200);
    expect(await json(send('POST', `/v1/workspaces/${ws}/files`, ben, request({ workId, projectId: group, bytes })), 200)).toMatchObject({ status: 'upload', uploadId: started.uploadId });
    expect(await json(putPart(ws, ben, started.uploadId!, 1, part(bytes, 1)), 200)).toMatchObject({ status: 'published', reading: 'normal' });
    expect(await db.all('SELECT basis, reading FROM file_grant')).toEqual([{ basis: 'open-licence', reading: 'normal' }]);
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'share-file' ORDER BY seq")).toEqual([{ outcome: `ok:${group}` }]);
  });
});
