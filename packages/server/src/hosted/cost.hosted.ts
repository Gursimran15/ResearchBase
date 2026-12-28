import { createHash, randomBytes } from 'node:crypto';
import type { Hono } from 'hono';
import { openServer } from '../bootstrap';
import { generateKeys } from '../keys';
import { oidcVerifier } from '../identity';
import { boundNonce } from '../sessions';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdentity, type TestIdp } from '../testing/idp';
import { newD1, newR2 } from '../testing/hosted/emulator';
import { longUsed } from '../testing/hosted/large';
import { D1Db } from './d1Db';
import type { D1Database, D1Result, D1Statement, R2Bucket } from './platform';
import { R2Blobs } from './r2Blobs';
import { R2Ledger } from './r2Ledger';
import { COPIED, operate } from './operator';
import { files } from '../files';
import { parseLedger, reconcileRestored } from '../ledger';
import { migrate, SCHEMA_VERSION } from '../schema';
import { AT_ONCE } from './limits';

/**
 * What a request costs at Cloudflare (ADR 0038): queries of D1, of which the free plan allows 50 in one request, rows
 * read and written, and operations of R2, counted around the emulator.
 */
const cost = { queries: 0, read: 0, written: 0, r2: 0 };
const meter = (db: D1Database): D1Database => {
  const raw = new WeakMap<D1Statement, D1Statement>();
  const count = (r: D1Result<unknown>) => { const m = r.meta as { rows_read?: number; rows_written?: number }; cost.read += m.rows_read ?? 0; cost.written += m.rows_written ?? 0; };
  const wrap = (s: D1Statement): D1Statement => {
    const w: D1Statement = {
      bind: (...p) => wrap(s.bind(...p)),
      all: async <T>() => { cost.queries++; const r = await s.all<T>(); count(r); return r; },
    };
    raw.set(w, s);
    return w;
  };
  return { prepare: (sql) => wrap(db.prepare(sql)), batch: async (l) => { cost.queries++; const r = await db.batch(l.map((x) => raw.get(x)!)); r.forEach(count); return r; } };
};
const metered = (b: R2Bucket): R2Bucket => new Proxy(b, { get: (t, k) => (...a: unknown[]) => { cost.r2++; return (t as unknown as Record<PropertyKey, (...x: unknown[]) => unknown>)[k]!(...a); } });

const ORIGIN = 'https://rb.example.org';
let idp: TestIdp;
let bucket: R2Bucket;
let app: Hono;
/** The same without the limit on changes, to fill the group quickly. */
let filling: Hono;
let plain: D1Db;
let d1: D1Database;
let open: (db: D1Database, recordsAtOnce?: typeof AT_ONCE) => ReturnType<typeof openServer>;
const table: string[] = [];
const most: Record<string, number> = {};
beforeAll(async () => {
  idp = await startTestIdp();
  bucket = metered(await newR2());
  const keys = (await generateKeys()).keys;
  open = async (db: D1Database, recordsAtOnce?: typeof AT_ONCE) => openServer({
    db: new D1Db(meter(db)), blobs: new R2Blobs(bucket), ledger: new R2Ledger(bucket), keys, origin: ORIGIN, sharedLimits: true, ...(recordsAtOnce ? { recordsAtOnce } : {}),
    identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), workspaceCreators: 'anyone', partSize: 64 * 1024 * 1024, largestFile: 64 * 1024 * 1024,
  });
  d1 = await newD1();
  plain = new D1Db(d1);
  await told('first start, empty database', async () => { filling = (await open(d1)).app; });
  await told('start', async () => { app = (await open(d1, AT_ONCE)).app; });
});
afterAll(async () => {
  await idp.close();
  process.stdout.write(`${['queries  read  written  R2   request', ...table].join('\n')}\n`);
});
async function told<T>(what: string, f: () => Promise<T>): Promise<T> {
  Object.assign(cost, { queries: 0, read: 0, written: 0, r2: 0 });
  const r = await f();
  most[what] = cost.queries;
  table.push(`${String(cost.queries).padStart(7)} ${String(cost.read).padStart(5)} ${String(cost.written).padStart(8)} ${String(cost.r2).padStart(3)}   ${what}`);
  return r;
}
const send = (method: string, url: string, token: string, body?: unknown, at = app) => at.request(url, {
  method, headers: { authorization: `Bearer ${token}`, 'content-type': body instanceof Uint8Array ? 'application/octet-stream' : 'application/json' },
  ...(body === undefined ? {} : { body: body instanceof Uint8Array ? body : JSON.stringify(body) }),
});
async function ok<T>(res: Response | Promise<Response>): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect(r.status, text).toBeLessThan(300);
  return (text ? JSON.parse(text) : null) as T;
}
async function signIn(who: TestIdentity) {
  const { challenge } = await told('challenge', () => ok<{ challenge: string }>(app.request('/v1/identity/challenge', { method: 'POST' })));
  const { idToken } = await idp.signIn(who, { nonce: await boundNonce(challenge, ORIGIN) });
  return told('sign in', () => ok<{ accessToken: string; refreshToken: string }>(app.request('/v1/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken, challenge, deviceName: who }) })));
}

it('what each request of a group of 1,000 papers costs', async () => {
  const ada = await signIn('ada');
  const ben = await signIn('ben');
  const t = ada.accessToken;
  await told('refresh a session', () => ok(app.request('/v1/session/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: ben.refreshToken }) })));
  const benNow = (await signIn('ben')).accessToken;
  const { workspaceId: ws } = await told('create a group', () => ok<{ workspaceId: string }>(send('POST', '/v1/workspaces', t, { name: 'Synthetic lab' })));
  const { projectId: p } = await told('create a project', () => ok<{ projectId: string }>(send('POST', `/v1/workspaces/${ws}/projects`, t, { name: 'Group', visibility: 'group' })));
  const { secret } = await told('invite', () => ok<{ secret: string }>(send('POST', `/v1/workspaces/${ws}/invitations`, t, { role: 'researcher', days: 7, email: 'ben@example.org' })));
  await told('join', () => ok(send('POST', '/v1/invitations/redeem', benNow, { secret })));
  const paper = (i: number) => ({ opId: `op_work_${i}`, action: 'create', kind: 'work', id: `work_${String(i).padStart(6, '0')}`, baseVersion: 0, body: { title: `Paper ${i}`, year: 2024 }, place: { id: `place_${String(i).padStart(6, '0')}`, projectId: p, collectionId: null } });
  let i = 0;
  const push = (n: number) => ok(send('POST', `/v1/workspaces/${ws}/records`, t, { ops: Array.from({ length: n }, () => paper(i++)) }));
  await told('1 new paper, the first', () => push(1));
  await told(`${AT_ONCE.changes} new papers`, () => push(AT_ONCE.changes));
  while (i < 1000) await ok(send('POST', `/v1/workspaces/${ws}/records`, t, { ops: Array.from({ length: Math.min(200, 1000 - i) }, () => paper(i++)) }, filling));
  await told('1 new paper of 1,000', () => push(1));
  await told(`${AT_ONCE.changes} new papers of 1,000`, () => push(AT_ONCE.changes));
  await told('change a title', () => ok(send('POST', `/v1/workspaces/${ws}/records`, t, { ops: [{ opId: 'op_change_1', action: 'edit', kind: 'work', id: 'work_000001', baseVersion: 1, body: { title: 'Changed', year: 2024 } }] })));
  // The dearest kind of change: somebody else was quicker with each of them.
  await push(AT_ONCE.changes);
  await told(`${AT_ONCE.changes} changes in conflict`, async () => {
    const ops = Array.from({ length: AT_ONCE.changes }, (_, k) => ({ opId: `op_conflict_${k}`, action: 'edit', kind: 'work', id: `work_${String(i - 1 - k).padStart(6, '0')}`, baseVersion: 1, body: { title: 'Late', year: 2024 } }));
    await ok(send('POST', `/v1/workspaces/${ws}/records`, t, { ops: ops.map((o) => ({ ...o, opId: `${o.opId}_first`, body: { title: 'Early', year: 2024 } })) }, filling));
    Object.assign(cost, { queries: 0, read: 0, written: 0, r2: 0 });
    const r = await ok<{ answers: { status: string }[] }>(send('POST', `/v1/workspaces/${ws}/records`, t, { ops }));
    expect(new Set(r.answers.map((a) => a.status))).toEqual(new Set(['conflict']));
  });
  let cursor: string | null = null;
  const pull = () => ok<{ cursor: string; more: boolean }>(send('GET', `/v1/workspaces/${ws}/records${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, benNow));
  const first = await told('fetch, first page', pull);
  cursor = first.cursor;
  for (let more = first.more; more;) ({ cursor, more } = await pull());
  await told('fetch, nothing new', pull);
  await told('files allowed', () => ok(send('POST', `/v1/workspaces/${ws}/projects/${p}/file-policy`, t, { policy: 'any-audience' })));
  const bytes = randomBytes(3_000_000);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const share = { workId: 'work_000001', versionId: 'ver_000001', projectId: p, sha256, size: bytes.length, kind: 'pdf', label: '', fileName: 'a.pdf', rights: { basis: 'open-licence', licence: 'CC BY 4.0', unpublished: false, institutionApproved: false }, confirmed: true };
  const { uploadId } = await told('share a file', () => ok<{ uploadId: string }>(send('POST', `/v1/workspaces/${ws}/files`, t, share)));
  await told('send the file', () => ok(send('PUT', `/v1/workspaces/${ws}/uploads/${uploadId}/parts/0`, t, bytes)));
  await told('files of 200 papers', () => ok(send('POST', `/v1/workspaces/${ws}/versions`, benNow, { workIds: Array.from({ length: 200 }, (_, k) => `work_${String(k).padStart(6, '0')}`) })));
  const got = await told('fetch the file', async () => send('GET', `/v1/workspaces/${ws}/versions/ver_000001/parts/0`, benNow));
  expect(Buffer.from(await got.arrayBuffer()).equals(bytes)).toBe(true);
  await told('remove someone', async () => { const { members } = await ok<{ members: { id: string; role: string }[] }>(send('GET', `/v1/workspaces/${ws}/members`, t)); cost.queries = 0; await ok(send('POST', `/v1/workspaces/${ws}/members/${members.find((m) => m.role === 'researcher')!.id}/remove`, t, {})); });
  await told('members', () => ok(send('GET', `/v1/workspaces/${ws}/members`, t)));
  // The same when the group has been in use for long: the access ledger holds every shared file and deleted record.
  for (const grants of [1_000, 5_000]) {
    await longUsed(plain, { workspaceId: ws, projectId: p, grants, deleted: 500 });
    const n = grants.toLocaleString('en');
    await told(`start, ${n} files shared`, async () => { app = (await open(d1, AT_ONCE)).app; });
    await told(`1 new paper, ${n} files shared`, () => push(1));
    await told(`delete a paper, ${n} files shared`, () => ok(send('POST', `/v1/workspaces/${ws}/records`, t, { ops: [{ opId: `op_delete_${grants}`, action: 'delete', kind: 'work', id: `work_${String(grants / 1000 + 100).padStart(6, '0')}`, baseVersion: 1 }] })));
    const more = randomBytes(1_000);
    const it = { ...share, workId: 'work_000002', versionId: `ver_more_${grants}`, sha256: createHash('sha256').update(more).digest('hex'), size: more.length };
    const up = await told(`share a file, ${n} files shared`, () => ok<{ uploadId: string }>(send('POST', `/v1/workspaces/${ws}/files`, t, it)));
    await told(`send a file, ${n} files shared`, () => ok(send('PUT', `/v1/workspaces/${ws}/uploads/${up.uploadId}/parts/0`, t, more)));
  }
  // The daily search for parts that nothing names, with more of them than one page of the store: some named, 100 not.
  const store = new R2Blobs(bucket);
  const parts = Array.from({ length: 1_500 }, (_, k) => `u/${k < 1_400 ? 'upload_seeded_' : 'left_'}${k}/0/a`);
  for (let k = 0; k < parts.length; k += 50) await Promise.all(parts.slice(k, k + 50).map((key) => store.put(key, new Uint8Array([1]))));
  const inAMonth = () => new Date(Date.now() + 32 * 24 * 60 * 60_000).toISOString();
  await told('the daily search for parts nothing names, 5,000 files shared', () => files(new D1Db(meter(d1)), store, inAMonth, { quotaBytes: 1e12 }).sweep());
  // What an operator does now and then, which no member's request carries: rows written count towards the limit of a day.
  const { text } = (await new R2Ledger(bucket).read())!;
  const at = new Date().toISOString();
  await told('repair after going back in time', () => reconcileRestored(new D1Db(meter(d1)), { ledger: parseLedger(text) }, { now: at, backupAt: at, schema: SCHEMA_VERSION, once: `taken-back:${at}` }));
  const fresh = await newD1();
  await migrate(new D1Db(fresh));
  const target = { db: new D1Db(meter(fresh)), blobs: store, ledger: new R2Ledger(await newR2()), token: 'A'.repeat(43), closed: true, log: () => undefined };
  let sent = 0;
  await told('fill a new server with all of it', async () => {
    for (const name of COPIED) for (let after = 0; ;) {
      const rows = await plain.all<Record<string, string | number | null> & { _at: number }>(`SELECT rowid AS _at, * FROM ${name} WHERE rowid > ? ORDER BY rowid LIMIT 50`, [after]);
      if (!rows.length) break;
      after = rows.at(-1)!._at;
      sent += rows.length;
      const answer = await operate(new Request(`${ORIGIN}/operator/rows`, { method: 'POST', headers: { authorization: `Bearer ${target.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ table: name, rows: rows.map(({ _at, ...row }) => ('verifier' in row ? { ...row, verifier: `not kept ${row.id}` } : row)) }) }), target);
      expect(answer!.status, name).toBe(200);
    }
  });
  table.push(`(${sent} rows in all; ${(await plain.all<{ n: number }>('SELECT COUNT(*) AS n FROM sync_record'))[0]!.n} records)`);
  for (const rare of ['repair after going back in time', 'fill a new server with all of it']) delete most[rare];
  // The first request of a place also opens the server. Creating the tables happens once, before anyone is there.
  const { start, ['first start, empty database']: _tables, ...requests } = most;
  for (const [what, n] of Object.entries(requests)) expect(n + start!, what).toBeLessThanOrEqual(50);
}, 600_000); // It counts and does not measure time; making the group takes some minutes when other suites run beside it.
