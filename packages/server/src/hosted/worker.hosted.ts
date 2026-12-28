import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { generateKeys, type Ed25519Jwk } from '../keys';
import type { RecordDb } from '../db';
import { parseLedger, reconcileRestored } from '../ledger';
import { SCHEMA_VERSION } from '../schema';
import { adminCommand, createBackupKey } from '../node/admin';
import { HostedServer } from '../node/hosted';
import { SqliteDb } from '../node/sqliteDb';
import { boundNonce } from '../sessions';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdentity, type TestIdp } from '../testing/idp';
import { D1Db } from './d1Db';
import { AT_ONCE } from './limits';
import { COPIED } from './operator';
import type { D1Database, R2Bucket } from './platform';

/**
 * The server as it is deployed (`dist/worker.mjs`, built first), in Cloudflare's own runtime on this computer, with its
 * emulated D1 and R2 (E10, TC-HOST-04). No account, nothing deployed; the only thing it asks over the network is the
 * test's sign-in provider on this computer.
 */
const ORIGIN = 'https://rb.example.org';
const bundle = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'dist', 'worker.mjs'), 'utf8');
let idp: TestIdp;
let key: Ed25519Jwk;
let dir: string;
let mf: Miniflare;
const said: string[] = [];

/** Starts it with these settings over what earlier ones left. */
async function start(settings: Record<string, string> = {}, at = dir) {
  await mf?.dispose();
  said.length = 0;
  mf = new Miniflare(convertV4MiniflareOptions({
    cf: false, telemetry: { enabled: false }, resourcePersistencePath: at, handleStructuredLogs: (l) => { said.push(l.message); },
    modules: true, script: bundle, compatibilityDate: '2026-12-01', d1Databases: ['DB'], r2Buckets: ['FILES'], unsafeTriggerHandlers: true,
    bindings: {
      RB_SERVER_PUBLIC_ORIGIN: ORIGIN, RB_SERVER_OIDC_ISSUER: idp.issuer, RB_SERVER_OIDC_CLIENT_ID: DESKTOP_CLIENT_ID, RB_WORKSPACE_CREATORS: 'ada@example.org',
      RB_SERVER_KEY: JSON.stringify(key), ...settings,
    },
  }));
  await mf.ready;
}
const db = async () => new D1Db((await mf.getD1Database('DB')) as unknown as D1Database);
const bucket = async () => (await mf.getR2Bucket('FILES')) as unknown as R2Bucket;

beforeAll(async () => {
  idp = await startTestIdp();
  key = (await generateKeys()).privateJwk;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-hosted-'));
  await start();
});
afterAll(async () => {
  await mf?.dispose();
  await idp.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

type Answer = { status: number; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer>; headers: { get(n: string): string | null } };
const ask = (method: string, at: string, o: { token?: string; body?: unknown; from?: string } = {}): Promise<Answer> =>
  mf.dispatchFetch(`${ORIGIN}${at}`, {
    method,
    headers: {
      'cf-connecting-ip': o.from ?? '192.0.2.1', ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
      'content-type': o.body instanceof Uint8Array ? 'application/octet-stream' : 'application/json',
    },
    ...(o.body === undefined ? {} : { body: o.body instanceof Uint8Array ? o.body : JSON.stringify(o.body) }),
  }) as Promise<Answer>;
async function json<T = Record<string, unknown>>(res: Promise<Answer>, status: number): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect(r.status, `answered: ${text}; said: ${said.join(' | ')}`).toBe(status);
  return (text ? JSON.parse(text) : null) as T;
}
async function signIn(who: TestIdentity) {
  const { challenge } = await json<{ challenge: string }>(ask('POST', '/v1/identity/challenge'), 200);
  const { idToken } = await idp.signIn(who, { nonce: await boundNonce(challenge, ORIGIN) });
  return (await json<{ accessToken: string }>(ask('POST', '/v1/session', { body: { idToken, challenge, deviceName: who } }), 201)).accessToken;
}
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
let n = 0;
const paper = (projectId: string) => {
  const id = `work_${String(++n).padStart(6, '0')}`;
  return { opId: `op_${id}`, action: 'create', kind: 'work', id, baseVersion: 0, body: { title: `Paper ${id}`, year: 2024 }, place: { id: `place_${id}`, projectId, collectionId: null } };
};
const request = (projectId: string, workId: string, bytes: Uint8Array, o: object = {}) => ({
  workId, versionId: `ver_${workId}`, projectId, sha256: sha(bytes), size: bytes.length, kind: 'pdf', label: '', fileName: 'paper.pdf',
  rights: { basis: 'open-licence', licence: 'CC BY 4.0', unpublished: false, institutionApproved: false }, confirmed: true, ...o,
});

let ada: string;
let ben: string;
let ws: string;
let project: string;
let benId: string;
let workId: string;
let file: Uint8Array;

it('starts on an empty database, signs people in, and takes a group, its members and its papers', async () => {
  expect(await json(ask('GET', '/v1/health'), 200)).toMatchObject({ ok: true, schema: SCHEMA_VERSION });
  expect(await json(ask('GET', '/v1/server-key'), 200)).toEqual({ alg: 'Ed25519', key: key.x });
  ada = await signIn('ada');
  ben = await signIn('ben');
  ws = (await json<{ workspaceId: string }>(ask('POST', '/v1/workspaces', { token: ada, body: { name: 'Synthetic lab' } }), 201)).workspaceId;
  // Who may create groups is the operator's decision here too.
  await json(ask('POST', '/v1/workspaces', { token: ben, body: { name: 'Another' } }), 403);
  project = (await json<{ projectId: string }>(ask('POST', `/v1/workspaces/${ws}/projects`, { token: ada, body: { name: 'Group', visibility: 'group' } }), 201)).projectId;
  const { secret } = await json<{ secret: string }>(ask('POST', `/v1/workspaces/${ws}/invitations`, { token: ada, body: { role: 'researcher', days: 7, email: 'ben@example.org' } }), 201);
  benId = (await json<{ memberId: string }>(ask('POST', '/v1/invitations/redeem', { token: ben, body: { secret } }), 200)).memberId;
  // More than it takes at once: the first ones are answered, and the computer sends the others next.
  const ops = Array.from({ length: 25 }, () => paper(project));
  const sent = (o: typeof ops) => json<{ answers: { opId: string; status: string }[] }>(ask('POST', `/v1/workspaces/${ws}/records`, { token: ben, body: { ops: o } }), 200);
  const taken = (await sent(ops)).answers;
  expect(taken.map((a) => [a.opId, a.status])).toEqual(ops.slice(0, AT_ONCE.changes).map((o) => [o.opId, 'accepted']));
  for (let k = AT_ONCE.changes; k < ops.length; k += AT_ONCE.changes) await sent(ops.slice(k));
  const got = await json<{ records: { kind: string }[] }>(ask('GET', `/v1/workspaces/${ws}/records`, { token: ada }), 200);
  expect(got.records.filter((r) => r.kind === 'work')).toHaveLength(25);
  workId = ops[0]!.id;
});

it('serves the page an invitation link opens, static and with its policy, in Cloudflare’s runtime too (ADR 0052 §2)', async () => {
  for (const method of ['GET', 'HEAD']) {
    const r = await ask(method, '/join?from=a-mail-scanner');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-security-policy')).toMatch(/^default-src 'none'; script-src 'sha256-[A-Za-z0-9+/]{43}='; style-src 'unsafe-inline'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'$/);
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    const text = await r.text();
    expect(method === 'GET' ? text : 'empty').toMatch(method === 'GET' ? /Sync and storage › Join with an invitation/ : /empty/);
  }
});

it('takes a file in one part, which R2 checks, and gives it back as it was', async () => {
  await json(ask('POST', `/v1/workspaces/${ws}/projects/${project}/file-policy`, { token: ada, body: { policy: 'any-audience' } }), 204);
  file = randomBytes(20_000_000);
  const asked = request(project, workId, file);
  const share = () => json<{ uploadId: string; parts: number; partSize: number }>(ask('POST', `/v1/workspaces/${ws}/files`, { token: ben, body: asked }), 200);
  let up = await share();
  expect(up).toMatchObject({ parts: 1, partSize: 64 * 1024 * 1024 });
  const put = (body: Uint8Array) => ask('PUT', `/v1/workspaces/${ws}/uploads/${up.uploadId}/parts/0`, { token: ben, body });
  expect(await json(put(file.subarray(1)), 400)).toMatchObject({ code: 'invalid' });
  // Other bytes of the same length: R2 stores nothing, and the upload is over.
  expect(await json(put(randomBytes(file.length)), 422)).toMatchObject({ code: 'digest-mismatch' });
  expect((await (await bucket()).list({ prefix: 'files/' })).objects).toEqual([]);
  up = await share();
  expect(await json(put(file), 200)).toMatchObject({ status: 'published' });
  const got = await ask('GET', `/v1/workspaces/${ws}/versions/${asked.versionId}/parts/0`, { token: ada });
  expect([got.status, got.headers.get('x-researchbase-sha256')]).toEqual([200, asked.sha256]);
  expect(sha(new Uint8Array(await got.arrayBuffer()))).toBe(asked.sha256);
  expect(await json(ask('POST', `/v1/workspaces/${ws}/files`, { token: ben, body: request(project, workId, file, { versionId: 'ver_large', sha256: 'a'.repeat(64), size: 64 * 1024 * 1024 + 1 }) }), 413)).toMatchObject({ code: 'file-too-large', message: expect.stringContaining('67 MB') });
});

it('counts attempts of one address over all its places, and forgets the addresses', async () => {
  const challenge = () => ask('POST', '/v1/identity/challenge', { from: '198.51.100.7' });
  for (let i = 0; i < 30; i++) expect((await challenge()).status).toBe(200);
  expect((await challenge()).status).toBe(429);
  // As another place that has counted nothing itself.
  await start();
  expect((await challenge()).status).toBe(429);
  expect((await ask('POST', '/v1/identity/challenge', { from: '198.51.100.8' })).status).toBe(200);
  await (await db()).run('UPDATE attempt SET started = 0');
  const daily = await (await mf.getWorker()).scheduled({ cron: '0 3 * * *' });
  expect(daily.outcome, said.join(' | ')).toBe('ok');
  expect(await (await db()).all('SELECT * FROM attempt')).toEqual([]);
});

it('answers that it is closed, or not set up, without doing anything', async () => {
  for (const [value, status] of [['1', 503], ['yes', 503], ['0', 200], [' ', 200]] as const) {
    await start({ RB_CLOSED: value });
    expect((await ask('GET', '/v1/health')).status, `RB_CLOSED=${value}`).toBe(status);
  }
  await start({ RB_CLOSED: '1' });
  expect(await json(ask('GET', '/v1/health'), 503)).toMatchObject({ code: 'closed' });
  for (const [settings, why] of [
    [{ RB_SERVER_KEY: '' }, 'RB_SERVER_KEY is not set'], [{ RB_SERVER_KEY: 'x' }, 'not a signing key'], [{ RB_SERVER_OIDC_CLIENT_ID: '' }, 'Set both'],
    [{ RB_SERVER_PUBLIC_ORIGIN: '' }, 'RB_SERVER_PUBLIC_ORIGIN'], [{ RB_LARGEST_FILE_BYTES: '200000000' }, 'RB_LARGEST_FILE_BYTES'],
  ] as const) {
    await start(settings);
    const answer = await ask('GET', '/v1/health');
    const text = await answer.text();
    expect([answer.status, JSON.parse(text).code]).toEqual([503, 'not-ready']);
    // The reason is for the operator alone.
    expect(text).not.toContain('RB_');
    expect(said.join('\n')).toContain(why);
    expect(said.join('\n')).not.toContain(key.d);
  }
});

/** Everything in the database; put back, it is what D1's Time Travel leaves. */
async function photograph(d: D1Db) {
  const tables = (await d.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")).map((t) => t.name);
  const triggers = await d.all<{ name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'");
  const rows = new Map<string, Record<string, never>[]>();
  for (const t of tables) rows.set(t, await d.all(`SELECT * FROM ${t}`));
  return () => d.batch([
    { sql: 'PRAGMA defer_foreign_keys = ON' },
    ...triggers.map((t) => ({ sql: `DROP TRIGGER ${t.name}` })), ...tables.map((t) => ({ sql: `DELETE FROM ${t}` })),
    ...tables.flatMap((t) => rows.get(t)!.map((r) => ({ sql: `INSERT INTO ${t} (${Object.keys(r).join(', ')}) VALUES (${Object.keys(r).map(() => '?').join(', ')})`, params: Object.values(r) }))),
    ...triggers.map((t) => ({ sql: t.sql })),
  ]);
}

it('does not answer on a database taken back to an earlier time, until its operator says so: then access is as it was last', async () => {
  await start();
  const back = await photograph(await db());
  const at = new Date().toISOString();
  ada = await signIn('ada');
  await json(ask('POST', `/v1/workspaces/${ws}/members/${benId}/remove`, { token: ada, body: {} }), 200);
  // D1's Time Travel puts the database back where it is; here its rows are.
  await back();
  expect(await (await db()).all('SELECT status FROM workspace_member WHERE id = ?', [benId])).toEqual([{ status: 'active' }]);
  // A place that is still running writes no older state over the ledger.
  const kept = async () => (await (await bucket()).get('access-ledger.json'))!.text();
  const before = await kept();
  expect((await ask('POST', '/v1/workspaces', { token: ada, body: { name: 'After' } })).status).toBeGreaterThanOrEqual(400);
  expect(await kept()).toBe(before);
  // From then on it answers nothing, as a new place would (review M45-08).
  expect(await json(ask('GET', '/v1/health'), 503)).toMatchObject({ code: 'not-ready' });
  await start();
  expect(await json(ask('GET', '/v1/health'), 503)).toMatchObject({ code: 'not-ready' });
  expect(said.join('\n')).toContain('older than the access ledger');

  await start({ RB_RESTORED_TO: at });
  expect(await json(ask('GET', '/v1/health'), 200)).toMatchObject({ ok: true });
  expect(await (await db()).all('SELECT status FROM workspace_member WHERE id = ?', [benId])).toEqual([{ status: 'removed' }]);
  // Everyone signs in again.
  expect((await ask('GET', '/v1/me', { token: ada })).status).toBe(401);
  ben = await signIn('ben');
  expect((await ask('GET', `/v1/workspaces/${ws}/records`, { token: ben })).status).toBeGreaterThanOrEqual(403);
  // Once: a start with the same setting changes nothing more, and whoever signed in stays.
  ada = await signIn('ada');
  await start({ RB_RESTORED_TO: at });
  expect((await ask('GET', '/v1/me', { token: ada })).status).toBe(200);
  const got = await ask('GET', `/v1/workspaces/${ws}/versions/ver_${workId}/parts/0`, { token: ada });
  expect(sha(new Uint8Array(await got.arrayBuffer()))).toBe(sha(file));
});

describe('a database taken back when only records changed since (review M45-02, M45-03)', () => {
  type Pulled = { cursor: string; records: { id: string; body: { title: string } }[]; more: boolean };
  const pull = async (token: string) => {
    const records: Pulled['records'] = [];
    let cursor = '';
    for (let more = true; more;) {
      const p: Pulled = await json<Pulled>(ask('GET', `/v1/workspaces/${ws}/records${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, { token }), 200);
      records.push(...p.records);
      ({ cursor, more } = p);
    }
    return { cursor, records };
  };
  const heads = async () => (await (await db()).all<{ seq: number; top: number }>('SELECT sync_seq AS seq, (SELECT MAX(seq) FROM sync_record WHERE workspace_id = workspace.id) AS top FROM workspace'))[0]!;
  const restores = async () => (await (await db()).all<{ at: string; n: number }>('SELECT backup_at AS at, COUNT(*) AS n FROM server_restore GROUP BY workspace_id, backup_at ORDER BY backup_at'));
  const restored = async () => (await (await db()).all<{ r: number }>('SELECT MAX(floor) AS r FROM server_restore'))[0]!.r;
  const send = async (token: string) => json<{ answers: { status: string }[] }>(ask('POST', `/v1/workspaces/${ws}/records`, { token, body: { ops: [paper(project)], restored: await restored() } }), 200);

  it('the daily writing lets it be noticed; named, it is repaired once however many ask first, and numbers rise above all that was seen', async () => {
    await start();
    ada = await signIn('ada');
    await send(ada);
    const back = await photograph(await db());
    const at = new Date().toISOString();
    const before = await restores();
    // More than one change: had only one been lost, the next one would bring the number back to what was seen.
    for (let i = 0; i < 3; i++) await send(ada);
    const seen = await pull(ada);
    const top = await heads();
    // Once a day the ledger is written, whatever changed.
    expect((await (await mf.getWorker()).scheduled({ cron: '0 3 * * *' })).outcome).toBe('ok');
    await back();
    expect((await heads()).seq).toBeLessThan(top.seq);
    // A place that is still running sees the numbers go back with the first change, and stops.
    expect((await ask('POST', `/v1/workspaces/${ws}/records`, { token: ada, body: { ops: [paper(project)], restored: await restored() } })).status).toBe(500);
    expect((await ask('GET', '/v1/health')).status).toBe(503);
    await start();
    expect(await json(ask('GET', '/v1/health'), 503)).toMatchObject({ code: 'not-ready' });

    await start({ RB_RESTORED_TO: at });
    const first = await Promise.all(Array.from({ length: 8 }, () => ask('GET', '/v1/health')));
    expect(first.map((r) => r.status), said.join(' | ')).toEqual(Array(8).fill(200));
    expect(await restores()).toEqual([...before, { at, n: 1 }]);
    // By this name a second place that begins the same repair fails whole.
    expect(await (await db()).all('SELECT id FROM server_restore WHERE backup_at = ?', [at])).toEqual([{ id: `taken-back:${at}:${ws}` }]);
    const now = await heads();
    expect(now.seq).toBeGreaterThan(top.seq);
    expect(now.seq).toBeGreaterThanOrEqual(now.top);
    ada = await signIn('ada');
    // The position of before is of no use any more: this computer starts anew and misses nothing.
    expect(await json(ask('GET', `/v1/workspaces/${ws}/records?cursor=${encodeURIComponent(seen.cursor)}`, { token: ada }), 400)).toMatchObject({ code: 'invalid-cursor' });
    const again = await pull(ada);
    await send(ada);
    const next = await json<Pulled>(ask('GET', `/v1/workspaces/${ws}/records?cursor=${encodeURIComponent(again.cursor)}`, { token: ada }), 200);
    expect(next.records.length).toBeGreaterThan(0);
    // The setting left there does nothing more.
    await start({ RB_RESTORED_TO: at });
    expect((await ask('GET', '/v1/me', { token: ada })).status).toBe(200);
    expect(await restores()).toEqual([...before, { at, n: 1 }]);
  });

  it('what no ledger has seen yet is repaired too once it is named, and a time to come is refused', async () => {
    const back = await photograph(await db());
    const at = new Date().toISOString();
    for (let i = 0; i < 3; i++) await send(ada);
    const top = await heads();
    await back();
    // The place that took them in knows them, and stops with the next change. One that is new does not.
    expect((await ask('POST', `/v1/workspaces/${ws}/records`, { token: ada, body: { ops: [paper(project)], restored: await restored() } })).status).toBe(500);
    expect((await ask('GET', '/v1/health')).status).toBe(503);
    await start({ RB_RESTORED_TO: new Date(Date.now() + 3_600_000).toISOString() });
    expect((await ask('GET', '/v1/health')).status).toBe(503);
    expect(said.join('\n')).toContain('RB_RESTORED_TO: the time');
    await start({ RB_RESTORED_TO: at });
    expect((await ask('GET', '/v1/health')).status).toBe(200);
    expect((await heads()).seq).toBeGreaterThan(top.seq);
    expect((await restores()).filter((r) => r.at === at)).toEqual([{ at, n: 1 }]);
    ada = await signIn('ada');
  });

  const gone = async (id: string) => (await (await db()).all<{ d: number }>('SELECT deleted AS d FROM sync_record WHERE id = ?', [id]))[0]!.d === 1;
  const kept = async () => (await (await bucket()).get('access-ledger.json'))!.text();
  const add = async () => { const op = paper(project); await json(ask('POST', `/v1/workspaces/${ws}/records`, { token: ada, body: { ops: [op], restored: await restored() } }), 200); return op.id; };
  const take = async (id: string) => expect((await json<{ answers: { status: string }[] }>(ask('POST', `/v1/workspaces/${ws}/records`, { token: ada, body: { ops: [{ opId: `op_gone_${id}`, action: 'delete', kind: 'work', id, baseVersion: (await (await db()).all<{ v: number }>('SELECT version AS v FROM sync_record WHERE id = ?', [id]))[0]!.v }], restored: await restored() } }), 200)).answers[0]!.status).toBe('accepted');

  it('another name for the same return is refused, and what was deleted stays so whatever time is typed (review M46-A01)', async () => {
    const id = await add();
    const back = await photograph(await db());
    const at = new Date().toISOString();
    await take(id);
    await back();
    expect(await gone(id)).toBe(false);
    // Typed later than the deletion by mistake: the ledger knows more than the database, so it counts.
    const late = new Date().toISOString();
    expect(JSON.parse(await kept()).at < late).toBe(true);
    await start({ RB_RESTORED_TO: late });
    expect(await json(ask('GET', '/v1/health'), 200)).toMatchObject({ ok: true });
    expect(await gone(id)).toBe(true);
    const before = await (await db()).all('SELECT id, version, restored_from FROM sync_record ORDER BY id');
    const rows = await restores();
    // Corrected without going back once more: nothing is repaired twice, and the operator is told.
    await start({ RB_RESTORED_TO: at });
    expect(await json(ask('GET', '/v1/health'), 503)).toMatchObject({ code: 'not-ready' });
    expect(said.join('\n')).toContain(`repaired already, with the time ${late}`);
    expect(await (await db()).all('SELECT id, version, restored_from FROM sync_record ORDER BY id')).toEqual(before);
    expect(await restores()).toEqual(rows);
    await start({ RB_RESTORED_TO: late });
    expect((await ask('GET', '/v1/health')).status).toBe(200);
    // A time after the repair looks like a new return, which nobody can tell from this one: the guide forbids it (review M47-02).
    const after = new Date().toISOString();
    await start({ RB_RESTORED_TO: after });
    expect((await ask('GET', '/v1/health')).status).toBe(200);
    expect(await restores()).toEqual([...rows, { at: after, n: 1 }]);
    ada = await signIn('ada');
  });

  it('a running place that loses one deletion and takes one new paper stops, and writes nothing over the ledger (review M46-A03)', async () => {
    const id = await add();
    const back = await photograph(await db());
    const at = new Date().toISOString();
    await take(id);
    const before = await kept();
    const top = await heads();
    await back();
    // With this paper the numbers of the records are no longer lower than they were.
    expect((await ask('POST', `/v1/workspaces/${ws}/records`, { token: ada, body: { ops: [paper(project)], restored: await restored() } })).status).toBe(500);
    expect((await heads()).seq).toBeGreaterThanOrEqual(top.seq);
    expect(await kept()).toBe(before);
    expect((await ask('GET', '/v1/health')).status).toBe(503);
    // So would a new place.
    await start();
    expect((await ask('GET', '/v1/health')).status).toBe(503);
    await start({ RB_RESTORED_TO: at });
    expect((await ask('GET', '/v1/health')).status).toBe(200);
    expect(await gone(id)).toBe(true);
    ada = await signIn('ada');
  });

  it('a file that was withdrawn since is noticed, in a running place and in a new one, and stays withdrawn', async () => {
    const grant = (await (await db()).all<{ id: string }>('SELECT id FROM file_grant WHERE withdrawn_at IS NULL LIMIT 1'))[0]!.id;
    const open = async () => (await (await db()).all('SELECT 1 FROM file_grant WHERE id = ? AND withdrawn_at IS NULL', [grant])).length === 1;
    const back = await photograph(await db());
    const at = new Date().toISOString();
    // Stands for many changes of access that leave nothing to repeat, such as a paper deleted and brought back.
    await (await db()).run('UPDATE access_change SET n = n + 50');
    await json(ask('POST', `/v1/workspaces/${ws}/grants/${grant}/withdraw`, { token: ada, body: {} }), 204);
    expect(await open()).toBe(false);
    await back();
    expect(await open()).toBe(true);
    expect((await ask('POST', `/v1/workspaces/${ws}/records`, { token: ada, body: { ops: [paper(project)], restored: await restored() } })).status).toBe(500);
    await start();
    expect((await ask('GET', '/v1/health')).status).toBe(503);
    await start({ RB_RESTORED_TO: at });
    expect((await ask('GET', '/v1/health')).status).toBe(200);
    expect(await open()).toBe(false);
    // Repaired, it is not older than its ledger for a place that begins later either.
    await start({ RB_RESTORED_TO: at });
    expect((await ask('GET', '/v1/health')).status, said.join(' | ')).toBe(200);
    // Shared again by a member, it is there again.
    ada = await signIn('ada');
    const up = await json<{ status: string; uploadId?: string }>(ask('POST', `/v1/workspaces/${ws}/files`, { token: ada, body: request(project, workId, file) }), 200);
    if (up.uploadId) expect(await json(ask('PUT', `/v1/workspaces/${ws}/uploads/${up.uploadId}/parts/0`, { token: ada, body: file }), 200)).toMatchObject({ status: 'published' });
    const got = await ask('GET', `/v1/workspaces/${ws}/versions/ver_${workId}/parts/0`, { token: ada });
    expect(sha(new Uint8Array(await got.arrayBuffer()))).toBe(sha(file));
  });

  it('of two places that repair it at the same moment one does, and the other changes nothing', async () => {
    const d = await db();
    const ledger = parseLedger(await (await (await bucket()).get('access-ledger.json'))!.text());
    const from = new Map((await d.all<{ id: string; version: number }>('SELECT id, version FROM sync_record')).map((r) => [r.id, r.version]));
    // Both have read everything before either writes.
    let reached = 0;
    let go = () => undefined as void;
    const both = new Promise<void>((ok) => { go = ok; });
    const held: RecordDb = { all: (s, p) => d.all(s, p), many: (s) => d.many(s), run: (s, p) => d.run(s, p), batch: async (s) => { if (++reached === 2) go(); await both; return d.batch(s); } };
    const at = new Date().toISOString();
    const one = () => reconcileRestored(held, { ledger }, { now: at, backupAt: at, schema: SCHEMA_VERSION, once: `taken-back:${at}` });
    expect((await Promise.allSettled([one(), one()])).map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await restores()).filter((r) => r.at === at)).toEqual([{ at, n: 1 }]);
    const now = await heads();
    expect(now.seq).toBeGreaterThanOrEqual(now.top);
    for (const r of await d.all<{ id: string; restored_from: number }>('SELECT id, restored_from FROM sync_record WHERE deleted = 0')) expect(r.restored_from, r.id).toBe(from.get(r.id));
    await start();
    ada = await signIn('ada');
  });
});

describe('a backup outside Cloudflare, and moving there and back (REQ-HOST-03, REQ-HOST-07, TC-HOST-04)', () => {
  const at = (...p: string[]) => path.join(dir, ...p);
  const token = () => fs.readFileSync(at('operator.token'), 'utf8').trim();
  const address = async () => (await mf.ready).origin;
  const run = (...args: string[]) => adminCommand(args, {});
  const tables = async (d: { all<T>(sql: string): Promise<T[]> }) => Object.fromEntries(await Promise.all(COPIED.map(async (t) => [t, await d.all(`SELECT * FROM ${t} ORDER BY rowid`)])));
  let hosted: Awaited<ReturnType<typeof tables>>;

  it('the operator alone reads it, and only where that is set up', async () => {
    createBackupKey(at('operator.token'));
    createBackupKey(at('backup.key'));
    createBackupKey(at('other.token'));
    await start();
    expect((await ask('GET', '/operator/state', { token: token() })).status).toBe(404);
    await expect(run('backup', at('backups'), '--key', at('backup.key'), '--hosted', await address(), '--token', at('operator.token'))).rejects.toThrow('no operator’s access');
    // As a file with a line end, piped into the secret.
    await start({ RB_OPERATOR_TOKEN: `${token()}\n` });
    ada = await signIn('ada');
    for (const t of [undefined, ada, fs.readFileSync(at('other.token'), 'utf8').trim()]) {
      for (const what of ['state', 'ledger', 'rows?table=account', `object?key=u/x/0/${'a'.repeat(64)}`]) expect((await ask('GET', `/operator/${what}`, t ? { token: t } : {})).status, what).toBe(401);
    }
    // What could be used to act as somebody is not given to the operator either.
    for (const table of ['token', 'session', 'server_secret', 'sign_in_challenge', 'sqlite_master', 'account; DROP TABLE account']) expect((await ask('GET', `/operator/rows?table=${encodeURIComponent(table)}`, { token: token() })).status, table).toBe(400);
    expect(await (await ask('GET', '/operator/rows?table=invitation', { token: token() })).text()).toMatch(/"verifier":"not kept /);
    for (const key of ['access-ledger.json', '../access-ledger.json', `u/../${'a'.repeat(64)}`]) expect((await ask('GET', `/operator/object?key=${encodeURIComponent(key)}`, { token: token() })).status, key).toBe(400);
    // Nothing is written into a server that people use, open or closed.
    const row = { table: 'account', rows: [{ id: 'x', issuer: 'https://id.example', subject: 's', created_at: 'now' }] };
    expect(await json(ask('POST', '/operator/rows', { token: token(), body: row }), 409)).toMatchObject({ code: 'open' });
    await start({ RB_OPERATOR_TOKEN: token(), RB_CLOSED: '1' });
    for (const [method, what, body] of [['POST', 'rows', row], ['PUT', 'ledger', {}], ['PUT', `object?key=u/x/0/${'a'.repeat(64)}`, new Uint8Array(3)]] as const) expect(await json(ask(method, `/operator/${what}`, { token: token(), body }), 409)).toMatchObject({ code: 'used' });
    expect(await (await db()).all("SELECT 1 FROM account WHERE id = 'x'")).toEqual([]);
    // Closed for the others it is open to its operator.
    expect((await ask('GET', '/v1/health')).status).toBe(503);
    expect((await ask('GET', '/operator/state', { token: token() })).status).toBe(200);
  });

  it('a backup of it is restored on a group’s own machine, and from there into another hosted server, with the same records, files and access', async () => {
    await start({ RB_OPERATOR_TOKEN: token() });
    // A lost computer of Ada's was removed: it is told so wherever the group moves (review M45-01).
    const lost = await signIn('ada');
    ada = await signIn('ada');
    const { deviceId } = await json<{ deviceId: string }>(ask('GET', '/v1/me', { token: lost }), 200);
    expect((await ask('POST', `/v1/devices/${deviceId}/revoke`, { token: ada, body: {} })).status).toBeLessThan(300);
    const told = async () => { const r = await ask('GET', `/v1/workspaces/${ws}/records`, { token: lost }); const b = JSON.parse(await r.text()) as Record<string, unknown>; return [r.status, b.code, Object.keys(b).sort()]; };
    const answer = await told();
    expect(answer[1]).not.toBe('unauthorized');
    // What a backup that was killed left in the temporary folder goes, not what one running beside this has there.
    const [killed, beside] = [0, 1].map(() => path.join(os.tmpdir(), `researchbase-hosted-${randomBytes(3).toString('hex')}`)) as [string, string];
    for (const f of [killed, beside]) fs.mkdirSync(f, { recursive: true });
    fs.utimesSync(killed, new Date(0), new Date(0));
    const words = await run('backup', at('backups'), '--key', at('backup.key'), '--hosted', await address(), '--token', at('operator.token'));
    expect([fs.existsSync(killed), fs.existsSync(beside)]).toEqual([false, true]);
    fs.rmdirSync(beside);
    expect(words).toContain('1 groups');
    expect(words).not.toContain('WARNING');
    expect(words).not.toContain(token());
    hosted = await tables(await db());
    const file = fs.readdirSync(at('backups')).find((f) => f.endsWith('.rbbackup'))!;
    fs.writeFileSync(at('server-key.json'), JSON.stringify(key), { mode: 0o600 });
    await run('restore', at('backups', file), '--key', at('backup.key'), '--into', at('own'), '--ledger', at('backups', 'access-ledger.json'), '--server-key', at('server-key.json'));
    const own = new SqliteDb(at('own', 'server.sqlite'));
    const mine = await tables(own);
    const plain = (rows: unknown[]) => (rows as { id: string; body?: string; kind?: string; status?: string; role?: string; sha256?: string }[]).map(({ id, body, kind, status, role, sha256 }) => ({ id, body, kind, status, role, sha256 }));
    for (const t of ['sync_record', 'workspace_member', 'project', 'file_object', 'file_version', 'file_grant', 'account'] as const) expect(plain(mine[t]!), t).toEqual(plain(hosted[t]!));
    expect(mine.sync_record!.length).toBeGreaterThan(40);

    // Into a new one: not while it is open.
    await start({ RB_OPERATOR_TOKEN: token() }, at('second'));
    const fill = async () => run('fill-hosted', await address(), '--token', at('operator.token'), '--from', at('own'));
    expect(await own.all('SELECT DISTINCT ended_reason AS why FROM session')).toEqual([{ why: 'device-revoked' }]);
    await expect(fill()).rejects.toThrow('Close the server first');
    await start({ RB_OPERATOR_TOKEN: token(), RB_CLOSED: '1' }, at('second'));
    // It breaks off in the middle and is run again.
    const good = globalThis.fetch;
    let left = 12;
    globalThis.fetch = (async (u: string, i: RequestInit) => { if (left-- <= 0) return new Response('', { status: 400 }); return good(u, i); }) as typeof fetch;
    await expect(fill()).rejects.toThrow('refused this (status 400)').finally(() => { globalThis.fetch = good; });
    // A file that cannot be read now is not a missing one.
    const object = own.all<{ upload_id: string; part_digests: string }>('SELECT upload_id, part_digests FROM file_object');
    const [{ upload_id, part_digests }] = (await object) as [{ upload_id: string; part_digests: string }];
    const stored = at('own', 'files', 'u', upload_id, '0', (JSON.parse(part_digests) as string[])[0]!);
    fs.renameSync(stored, `${stored}.kept`);
    fs.mkdirSync(stored);
    await expect(fill()).rejects.toThrow(/cannot be read \(E/);
    fs.rmdirSync(stored);
    fs.renameSync(`${stored}.kept`, stored);
    expect(await fill()).toContain(`${mine.sync_record!.length} records and 1 parts of files`);
    // Nothing but the ended sign-in of the removed computer, so it can still be filled again.
    expect(await (await db()).all('SELECT COUNT(*) AS n, COUNT(ended_at) AS e FROM session')).toEqual([{ n: 1, e: 1 }]);
    expect(await fill()).toContain('1 parts of files');
    expect(await tables(await db())).toEqual(mine);
    expect(await (await (await bucket()).get('access-ledger.json'))!.text()).toBe(fs.readFileSync(at('own', 'access-ledger.json'), 'utf8'));
    own.close();

    await start({ RB_OPERATOR_TOKEN: token() }, at('second'));
    expect(await told()).toEqual(answer);
    ada = await signIn('ada');
    const got = await ask('GET', `/v1/workspaces/${ws}/versions/ver_${workId}/parts/0`, { token: ada });
    expect(sha(new Uint8Array(await got.arrayBuffer()))).toBe(sha(file20()));
    ben = await signIn('ben');
    expect((await ask('GET', `/v1/workspaces/${ws}/records`, { token: ben })).status).toBeGreaterThanOrEqual(403);
    const ops = [paper(project)];
    // A computer first takes in what the restored server holds, and says so.
    expect(await json(ask('POST', `/v1/workspaces/${ws}/records`, { token: ada, body: { ops } }), 409)).toMatchObject({ code: 'restored' });
    const [{ restored }] = (await (await db()).all<{ restored: number }>('SELECT MAX(floor) AS restored FROM server_restore')) as [{ restored: number }];
    expect((await json<{ answers: { status: string }[] }>(ask('POST', `/v1/workspaces/${ws}/records`, { token: ada, body: { ops, restored } }), 200)).answers[0]!.status).toBe('accepted');
    await start({ RB_OPERATOR_TOKEN: token(), RB_CLOSED: '1' }, at('second'));
    await expect(fill()).rejects.toThrow('in use already');
  });
  const file20 = () => file;

  it('a group that changes while it is copied is copied again, and given up after a few times', async () => {
    let n = 0;
    const base = new HostedServer('https://rb.example.org', token(), async (u, i) => {
      const r = await mf.dispatchFetch(u, { method: i.method, headers: i.headers } as never) as unknown as Response;
      // A title changes when its table was read already: no count tells it.
      if (u.includes('table=sync_revision') && n-- > 0) await (await db()).run('UPDATE workspace SET sync_seq = sync_seq + 1');
      return r;
    }, async () => undefined);
    n = 1;
    // More rows than one page gives.
    await (await db()).run("INSERT INTO audit (at, action, outcome) SELECT 'now', 'x', 'ok' FROM (WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 450) SELECT i FROM c)");
    await base.database(at('copy.sqlite'));
    const d = new SqliteDb(at('copy.sqlite'));
    expect(await tables(d)).toEqual(await tables(await db()));
    d.close();
    n = 100;
    await expect(base.database(at('copy.sqlite'))).rejects.toThrow('kept changing');
  });

  it('asks only over https, follows nothing, and says what is wrong', async () => {
    expect(() => new HostedServer('http://rb.example.org', token())).toThrow('https://');
    expect(() => new HostedServer('https://rb.example.org', 'short')).toThrow('holds no operator’s token');
    const answers = (status: number) => { let n = 0; const s = new HostedServer('https://rb.example.org', token(), async (_u, i) => { n++; expect(i.redirect).toBe('manual'); return new Response('{}', { status }); }, async () => undefined); return s.state().then(() => 'answered', (e: Error) => [e.message, n]); };
    expect(await answers(401)).toEqual(['The hosted server does not know this token.', 1]);
    expect(await answers(302)).toEqual(['The hosted server refused this (status 302).', 1]);
    expect(await answers(503)).toEqual(['The hosted server has trouble (status 503). Its log says why.', 4]);
    const wrong = new HostedServer('https://rb.example.org', token(), async () => new Response('other bytes'), async () => undefined);
    await expect(wrong.blobs.get(`u/x/0/${'a'.repeat(64)}`)).rejects.toMatchObject({ why: 'unavailable' });
    // "Not here" is the server's word about an object. Without the secret its application answers 404 for everything (review M45-04).
    const nowhere = (body: string) => new HostedServer('https://rb.example.org', token(), async () => new Response(body, { status: 404 }), async () => undefined);
    for (const code of ['missing', 'damaged']) expect(await nowhere(JSON.stringify({ code })).blobs.get(`u/x/0/${'a'.repeat(64)}`)).toBeNull();
    for (const body of ['{"code":"not-found"}', '404 Not Found']) {
      await expect(nowhere(body).blobs.get(`u/x/0/${'a'.repeat(64)}`), body).rejects.toMatchObject({ why: 'unavailable' });
      await expect(nowhere(body).ledger(), body).rejects.toThrow('does not answer its operator');
    }
    expect(await nowhere('{"code":"missing"}').ledger()).toBeNull();
  });
});
