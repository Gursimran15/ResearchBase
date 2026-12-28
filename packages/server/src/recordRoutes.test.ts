import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { signalFromAnswer, verifyScope, type RevocationStatement, type SelfIds } from '@researchbase/domain/sync/revocation';
import { openServer } from './bootstrap';
import { generateKeys, type ServerKeys } from './keys';
import { memoryRateLimiter } from './rateLimit';
import { boundNonce } from './sessions';
import { oidcVerifier } from './identity';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';
import { SCHEMA_VERSION } from './schema';
import type { Answer, RecordView } from './records';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp, type TestIdentity } from './testing/idp';

/**
 * The exchange of records through the server's routes (docs/V02_PLAN.md increment 4; REQ-SYNC-01, REQ-WS-03), with
 * people signed in at a real OpenID provider on this computer: the gates of the workspace routes apply, and what a
 * pull returns follows the access the routes of increment 3 set.
 */
let idp: TestIdp;
let keys: ServerKeys;
let dir: string;
let db: SqliteDb;
let app: Hono;
const ORIGIN = 'https://rb.example.org';
const now = () => new Date().toISOString();

beforeAll(async () => {
  idp = await startTestIdp();
  keys = (await generateKeys()).keys;
});
afterAll(async () => {
  await idp.close();
});
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-record-routes-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  app = (
    await openServer({
      workspaceCreators: { emails: ['ada@example.org'] },
      db, blobs: new FileBlobs(path.join(dir, 'files')), keys, now, origin: ORIGIN,
      identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]),
      redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    })
  ).app;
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
const req = (method: string, url: string, token: string | null, body?: string) =>
  app.request(url, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body }) });
async function json<T>(res: Response | Promise<Response>, status: number): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect(r.status, `answered: ${text}`).toBe(status);
  return (text ? JSON.parse(text) : null) as T;
}
const post = (url: string, token: string, body: unknown) => req('POST', url, token, JSON.stringify(body));

let n = 0;
const paper = (projectId: string, title = 'A study of examples') => {
  const id = `work_${String(++n).padStart(6, '0')}`;
  return { opId: `op_${id}`, action: 'create', kind: 'work', id, baseVersion: 0, body: { title, year: 2024 }, place: { id: `in_${id}`, projectId, collectionId: null } };
};
type Pulled = { records: RecordView[]; cursor: string; more: boolean; restarted: boolean; epoch: number };
const push = (ws: string, token: string, ops: unknown[]) => req('POST', `/v1/workspaces/${ws}/records`, token, JSON.stringify({ ops }));
const pull = (ws: string, token: string, cursor?: string) => req('GET', `/v1/workspaces/${ws}/records${cursor ? `?cursor=${cursor}` : ''}`, token);
const titles = (p: Pulled) => p.records.filter((r) => r.kind === 'work').map((r) => r.body.title).sort();

/** Ada creates a workspace with a group project; Ben joins it as a researcher. */
async function group() {
  const ada = await signIn('ada');
  const ben = await signIn('ben');
  const { workspaceId: ws, memberId: adaId } = await json<{ workspaceId: string; memberId: string }>(post('/v1/workspaces', ada, { name: 'Synthetic lab' }), 201);
  const inv = await json<{ secret: string }>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'researcher', days: 7, email: 'ben@example.org' }), 201);
  const { memberId: benId } = await json<{ memberId: string }>(post('/v1/invitations/redeem', ben, { secret: inv.secret }), 200);
  const { projectId: shared } = await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ada, { name: 'Shared', visibility: 'group' }), 201);
  return { ada, ben, ws, adaId, benId, shared };
}

describe('the record routes', () => {
  it('are in the schema the server reports', async () => {
    expect(SCHEMA_VERSION).toBe(21);
    expect(await json(app.request('/v1/health'), 200)).toMatchObject({ schema: 21 });
  });

  it('exchange papers between two people signed in, each seeing what their access allows', async () => {
    const { ada, ben, ws, adaId, benId, shared } = await group();
    const { projectId: notebook } = await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ada, { name: 'Notebook', visibility: 'private' }), 201);
    const pushed = await json<{ answers: Answer[]; epoch: number }>(push(ws, ben, [paper(shared, 'From Ben')]), 200);
    expect(pushed.answers).toEqual([{ opId: expect.any(String), status: 'accepted', version: 1 }]);
    await json(push(ws, ada, [paper(notebook, 'Ada alone')]), 200);
    expect(titles(await json<Pulled>(pull(ws, ada), 200))).toEqual(['Ada alone', 'From Ben']);
    const first = await json<Pulled>(pull(ws, ben), 200);
    expect(titles(first)).toEqual(['From Ben']);
    // Nothing new: an empty page from Ben's cursor.
    expect((await json<Pulled>(pull(ws, ben, first.cursor), 200)).records).toEqual([]);
    // Ada lets Ben see her notebook: his next pull starts again and brings it.
    await json(post(`/v1/workspaces/${ws}/projects/${notebook}/access`, ada, { version: 1, visibility: 'selected', selectedMemberIds: [adaId, benId], roleOverrides: {} }), 200);
    const after = await json<Pulled>(pull(ws, ben, first.cursor), 200);
    expect(after.restarted).toBe(true);
    expect(titles(after)).toEqual(['Ada alone', 'From Ben']);
  });

  it('answer a removed member and a revoked device with their signed statements, and others with not found', async () => {
    const { ada, ben, ws, benId, shared } = await group();
    const phone = await signIn('ben');
    const cyd = await signIn('cyd');
    // Someone who is not a member learns nothing about the workspace.
    await json(pull(ws, cyd), 404);
    await json(push(ws, cyd, [paper(shared)]), 404);
    // Ben's phone is revoked: it is answered with its revocation, verified as the client will.
    const me = await json<{ deviceId: string }>(req('GET', '/v1/me', phone), 200);
    await json(req('POST', `/v1/devices/${me.deviceId}/revoke`, ben), 204);
    const revoked = await pull(ws, phone);
    expect(revoked.status).toBe(403);
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: keys.publicKey }, 'Ed25519', false, ['verify']);
    const verify = async (text: string, sig: string) => crypto.subtle.verify('Ed25519', key, Buffer.from(sig, 'base64url'), new TextEncoder().encode(text));
    const signal = await signalFromAnswer(
      { status: revoked.status, contentType: revoked.headers.get('content-type') ?? '', body: await revoked.json() },
      { workspaceId: ws, memberId: benId, deviceId: me.deviceId } as SelfIds,
      verify,
    );
    expect(signal).toMatchObject({ kind: 'device-revoked' });
    // Ben is removed: his pushes and pulls get his removal.
    await json(post(`/v1/workspaces/${ws}/members/${benId}/remove`, ada, undefined), 200);
    for (const res of [await pull(ws, ben), await push(ws, ben, [paper(shared)])]) {
      expect(res.status).toBe(403);
      expect(((await res.json()) as { statement: { kind: string } }).statement.kind).toBe('membership-removed');
    }
    // Without a session: 401.
    await json(req('GET', `/v1/workspaces/${ws}/records`, null), 401);
  });

  it('refuse malformed requests before reading anything', async () => {
    const { ada, ws, shared } = await group();
    expect(await json(req('POST', `/v1/workspaces/${ws}/records`, ada, '{not json'), 400)).toMatchObject({ code: 'invalid' });
    expect(await json(req('POST', `/v1/workspaces/${ws}/records`, ada, JSON.stringify({ ops: 'all' })), 400)).toMatchObject({ code: 'invalid' });
    expect(await json(push(ws, ada, []), 400)).toMatchObject({ code: 'invalid' });
    expect(await json(push(ws, ada, Array.from({ length: 201 }, () => paper(shared))), 400)).toMatchObject({ code: 'invalid' });
    // Over 1 MB: refused while the body streams, whatever its declared length.
    const big = JSON.stringify({ ops: [{ ...paper(shared), body: { title: 'x', abstract: 'a'.repeat(1_100_000) } }] });
    expect((await req('POST', `/v1/workspaces/${ws}/records`, ada, big)).status).toBe(413);
    expect(await json(pull(ws, ada, 'not*a*cursor'), 400)).toMatchObject({ code: 'invalid-cursor' });
    expect(await json(pull(ws, ada, 'A'.repeat(60)), 400)).toMatchObject({ code: 'invalid-cursor' });
    await json(pull('short', ada), 404);
  });

  type Scope = { epoch: number; projects: Record<string, number>; statements: { statement: RevocationStatement; signature: string }[] };
  const scope = async (ws: string, token: string, applied?: number) => (await json<{ scope: Scope }>(req('GET', `/v1/workspaces/${ws}/records${applied === undefined ? '' : `?applied=${applied}`}`, token), 200)).scope;
  const setAccess = async (ws: string, token: string, projectId: string, visibility: string, selectedMemberIds: string[] = []) => {
    const { projects } = await json<{ projects: { id: string; version: number }[] }>(req('GET', `/v1/workspaces/${ws}/projects`, token), 200);
    await json(post(`/v1/workspaces/${ws}/projects/${projectId}/access`, token, { version: projects.find((p) => p.id === projectId)!.version, visibility, selectedMemberIds, roleOverrides: {} }), 200);
  };
  const verifier = async () => {
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: keys.publicKey }, 'Ed25519', false, ['verify']);
    return async (text: string, sig: string) => crypto.subtle.verify('Ed25519', key, Buffer.from(sig, 'base64url'), new TextEncoder().encode(text));
  };

  it('say which projects a member may reach and since when; taking one away advances the epoch by one, giving one does not', async () => {
    const { ada, ben, ws, adaId, benId, shared } = await group();
    const { projectId: notebook } = await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ada, { name: 'Notebook', visibility: 'private' }), 201);
    const start = await scope(ws, ben, -1);
    expect(start).toEqual({ epoch: start.epoch, projects: { [shared]: start.epoch }, statements: [] });
    expect(Object.keys((await scope(ws, ada)).projects).sort()).toEqual([shared, notebook].sort());
    await setAccess(ws, ada, notebook, 'selected', [adaId, benId]);
    const given = await scope(ws, ben, start.epoch);
    expect(given).toEqual({ epoch: start.epoch, projects: { [shared]: start.epoch, [notebook]: start.epoch }, statements: [] });
    await setAccess(ws, ada, notebook, 'private');
    const taken = await scope(ws, ben, start.epoch);
    expect(taken).toMatchObject({ epoch: start.epoch + 1, projects: { [shared]: start.epoch }, statements: [{ statement: { kind: 'scope-reduced', workspaceId: ws, memberId: benId, epoch: start.epoch + 1, removedProjectIds: [notebook] } }] });
    expect(Object.keys(taken.projects)).toEqual([shared]);
    // As the client checks it: signed by the server's key, for this member.
    const self = { workspaceId: ws, memberId: benId, deviceId: taken.statements[0]!.statement.deviceId };
    expect((await verifyScope(taken, self, await verifier()))?.statements).toHaveLength(1);
    // Nobody else is told, and Ada keeps her own.
    expect(await scope(ws, ada, -1)).toMatchObject({ statements: [], projects: { [notebook]: expect.any(Number) } });
    // Given again: since the epoch that took it away, so the statement about that is older than the access.
    await setAccess(ws, ada, notebook, 'group');
    expect((await scope(ws, ben, start.epoch)).projects).toEqual({ [shared]: start.epoch, [notebook]: start.epoch + 1 });
  });

  it('repeat a statement until the device says it applied that epoch, and send none to a device that does not ask', async () => {
    const { ada, ben, ws, shared } = await group();
    const { epoch } = await scope(ws, ben, -1);
    await setAccess(ws, ada, shared, 'private');
    for (const applied of [-1, epoch, epoch]) expect((await scope(ws, ben, applied)).statements).toHaveLength(1);
    expect((await scope(ws, ben, epoch + 1)).statements).toEqual([]);
    expect((await scope(ws, ben)).statements).toEqual([]);
    // Taken away twice since the device was last here: the newer end is stated, once.
    await setAccess(ws, ada, shared, 'group');
    await setAccess(ws, ada, shared, 'private');
    expect((await scope(ws, ben, epoch)).statements.map((s) => s.statement.epoch)).toEqual([epoch + 2]);
    for (const bad of ['x', '1.5', '-2', '', '1e3']) await json(req('GET', `/v1/workspaces/${ws}/records?applied=${bad}`, ben), 400);
  });

  it('never state a project as reachable when it was taken away while the answer was made', async () => {
    const { ada, ben, ws, shared } = await group();
    const { epoch } = await scope(ws, ben, -1);
    const all = db.all.bind(db);
    for (const table of ['FROM project_sight', 'FROM scope_reduction']) {
      await setAccess(ws, ada, shared, 'group');
      const was = (await scope(ws, ben, epoch)).epoch;
      let once = true;
      db.all = (async (sql: string, params: never) => {
        const rows = await all(sql, params);
        if (once && sql.includes(table)) {
          once = false;
          await setAccess(ws, ada, shared, 'private');
        }
        return rows;
      }) as typeof db.all;
      const s = await scope(ws, ben, was);
      db.all = all;
      expect(once).toBe(false);
      expect(s, table).toMatchObject({ epoch: was + 1, projects: {}, statements: [{ statement: { epoch: was + 1, removedProjectIds: [shared] } }] });
    }
  });

  it('M26-05: whoever joined while a project was closed to others is told that they lost it', async () => {
    const { ada, ws, shared } = await group();
    const inv = await json<{ secret: string }>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'researcher', days: 7, email: 'cyd@example.org' }), 201);
    const cyd = await signIn('cyd');
    let cydId = '';
    const batch = db.batch.bind(db);
    let once = true;
    db.batch = (async (statements: { sql: string }[]) => {
      if (once && statements[0]!.sql.includes('UPDATE project SET owner_member_id')) {
        once = false;
        cydId = (await json<{ memberId: string }>(post('/v1/invitations/redeem', cyd, { secret: inv.secret }), 200)).memberId;
        expect((await scope(ws, cyd, -1)).projects).toHaveProperty(shared);
      }
      return batch(statements as never);
    }) as typeof db.batch;
    await setAccess(ws, ada, shared, 'selected');
    db.batch = batch;
    expect(once).toBe(false);
    expect(await scope(ws, cyd, -1)).toMatchObject({ projects: {}, statements: [{ statement: { memberId: cydId, removedProjectIds: [shared] } }] });
    expect(await db.all('SELECT member_id FROM project_sight', [])).toEqual([]);
    // One that never comes to rest is refused, and nothing of it is written.
    const all = db.all.bind(db);
    let moved = 0;
    db.batch = (async (statements: { sql: string }[]) => {
      if (statements[0]!.sql.includes('UPDATE project SET owner_member_id')) { moved++; await db.run('UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = ?', [ws] as never); }
      return batch(statements as never);
    }) as typeof db.batch;
    const { projects } = await json<{ projects: { id: string; version: number }[] }>(req('GET', `/v1/workspaces/${ws}/projects`, ada), 200);
    expect(await json(post(`/v1/workspaces/${ws}/projects/${shared}/access`, ada, { version: projects[0]!.version, visibility: 'group', selectedMemberIds: [], roleOverrides: {} }), 409)).toMatchObject({ code: 'changed' });
    db.batch = batch;
    expect(moved).toBe(3);
    // A fault on a later try is a fault, not a change by someone else.
    moved = 0;
    db.batch = (async (statements: { sql: string }[]) => {
      if (!statements[0]!.sql.includes('UPDATE project SET owner_member_id')) return batch(statements as never);
      if (moved++) throw new Error('the disk is full');
      await db.run('UPDATE workspace SET policy_mark = policy_mark + 1 WHERE id = ?', [ws] as never);
      return batch(statements as never);
    }) as typeof db.batch;
    await json(post(`/v1/workspaces/${ws}/projects/${shared}/access`, ada, { version: projects[0]!.version, visibility: 'group', selectedMemberIds: [], roleOverrides: {} }), 500);
    db.batch = batch;
    expect(moved).toBe(2);
    expect(await all('SELECT visibility FROM project WHERE id = ?', [shared])).toEqual([{ visibility: 'selected' }]);
  });

  it('do not note a project as given once it was taken away meanwhile', async () => {
    const { ada, ben, ws, shared } = await group();
    const run = db.run.bind(db);
    let once = true;
    db.run = (async (sql: string, params: never) => {
      if (once && sql.includes('INTO project_sight')) {
        once = false;
        await setAccess(ws, ada, shared, 'private');
      }
      return run(sql, params);
    }) as typeof db.run;
    expect((await scope(ws, ben, -1)).projects).toEqual({});
    db.run = run;
    expect(once).toBe(false);
    expect(await db.all('SELECT * FROM project_sight', [])).toEqual([]);
    await setAccess(ws, ada, shared, 'group');
    const s = await scope(ws, ben, -1);
    expect(s.projects[shared]).toBe(s.epoch);
    expect(s.statements.every((x) => x.statement.epoch <= s.projects[shared]!)).toBe(true);
  });

  it('do not accept one member\u2019s cursor from another', async () => {
    const { ada, ben, ws, shared } = await group();
    await json(push(ws, ada, [paper(shared)]), 200);
    const adas = await json<Pulled>(pull(ws, ada), 200);
    expect(await json(pull(ws, ben, adas.cursor), 400)).toMatchObject({ code: 'invalid-cursor' });
  });
});
