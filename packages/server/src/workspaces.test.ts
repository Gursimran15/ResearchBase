import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { parseInvitation } from '@researchbase/domain/policy/membership';
import { signalFromAnswer, type SelfIds } from '@researchbase/domain/sync/revocation';
import { openServer } from './bootstrap';
import { generateKeys, type ServerKeys } from './keys';
import { memoryRateLimiter, type RateRule } from './rateLimit';
import { boundNonce } from './sessions';
import { oidcVerifier } from './identity';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';
import type { RecordDb, Statement } from './db';
import type { WorkspaceCreators } from './workspaces';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp, type TestIdentity } from './testing/idp';

/**
 * Workspaces, members and invitations (docs/V02_PLAN.md increment 3; REQ-ACL-02, REQ-ACL-03; TC-ACL-01 for these
 * operations, TC-ACL-04 for invitations), through the server's routes with people signed in at a real OpenID
 * provider on this computer.
 */
let idp: TestIdp;
let keys: ServerKeys;
let dir: string;
let db: SqliteDb;
let app: Hono;
const ORIGIN = 'https://rb.example.org';
const now = () => new Date().toISOString();

async function server(o: { redeem?: RateRule; db?: RecordDb; creators?: WorkspaceCreators } = {}) {
  const opened = await openServer({
    // The organiser's address in another case than the provider gives it (review M16-07).
    workspaceCreators: o.creators ?? { emails: ['Ada@Example.org'] },
    db: o.db ?? db, blobs: new FileBlobs(path.join(dir, 'files')), keys, now, origin: ORIGIN,
    identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]),
    redeemLimiter: memoryRateLimiter(o.redeem ?? { limit: 1_000, windowMs: 600_000 }),
    clientKey: (c) => c.req.header('x-test-client') ?? 'local',
  });
  return opened.app;
}

beforeAll(async () => {
  idp = await startTestIdp();
  keys = (await generateKeys()).keys;
});
afterAll(async () => {
  await idp.close();
});
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-workspaces-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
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

const req = (method: string, url: string, token: string, body?: unknown) =>
  app.request(url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const post = (url: string, token: string, body?: unknown) => req('POST', url, token, body);
const get = (url: string, token: string) => req('GET', url, token);
async function json<T>(res: Response | Promise<Response>, status: number): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect(r.status, `${r.url} answered: ${text}`).toBe(status);
  return (text ? JSON.parse(text) : null) as T;
}

interface Made { id: string; secret: string; invitation: string; expiresAt: string }
interface Member { id: string; name: string | null; email: string | null; role: string; status: string }

/** Ada creates a workspace; Ben joins by an invitation bound to his email. */
async function group() {
  const ada = await signIn('ada');
  const ben = await signIn('ben');
  const { workspaceId: ws, memberId: adaId } = await json<{ workspaceId: string; memberId: string }>(post('/v1/workspaces', ada, { name: 'Synthetic lab' }), 201);
  const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'researcher', days: 7, email: 'Ben@example.org' }), 201);
  const joined = await json<{ memberId: string; status: string }>(post('/v1/invitations/redeem', ben, { secret: inv.secret }), 200);
  expect(joined.status).toBe('active');
  return { ada, ben, ws, adaId, benId: joined.memberId };
}
/**
 * The database, with every write matching `pattern` held until `n` of them are waiting, then released together: two
 * requests that race have both read what they read before either writes, as on a busy server.
 */
function heldWrites(inner: RecordDb, pattern: RegExp, n = 2): RecordDb {
  let waiting: (() => void)[] = [];
  // Only the first `n` matching writes are held: a change decided again after losing goes through at once.
  let toHold = n;
  const hold = async (sql: string) => {
    if (!pattern.test(sql) || toHold === 0) return;
    toHold -= 1;
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
      if (waiting.length >= n) {
        const go = waiting;
        waiting = [];
        for (const f of go) f();
      }
    });
  };
  return {
    all: (sql, params) => inner.all(sql, params),
    run: async (sql, params) => { await hold(sql); return inner.run(sql, params); },
    batch: async (statements: Statement[]) => { await hold(statements[0]?.sql ?? ''); return inner.batch(statements); },
  };
}

const members = async (ws: string, token: string) => (await json<{ members: Member[] }>(get(`/v1/workspaces/${ws}/members`, token), 200)).members;

describe('workspaces and invitations', () => {
  it('makes the creator the owner, and lets a bound invitation’s person join as an active member', async () => {
    const { ada, ben, ws, adaId, benId } = await group();
    expect((await json<{ workspaces: unknown[] }>(get('/v1/workspaces', ben), 200)).workspaces).toEqual([{ id: ws, name: 'Synthetic lab', memberId: benId, role: 'researcher', status: 'active' }]);
    expect((await members(ws, ada)).map((m) => [m.id, m.role, m.status, m.email])).toEqual([[adaId, 'owner', 'active', 'ada@example.org'], [benId, 'researcher', 'active', 'ben@example.org']]);
    // Emails are for those who administer the workspace.
    expect((await members(ws, ben)).map((m) => m.email)).toEqual([null, null]);
  });

  it('writes the server’s origin and key into the invitation’s text and keeps only a verifier of its secret', async () => {
    const ada = await signIn('ada');
    const { workspaceId: ws } = await json<{ workspaceId: string }>(post('/v1/workspaces', ada, { name: 'Lab' }), 201);
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 3 }), 201);
    expect(parseInvitation(inv.invitation)).toEqual({ origin: ORIGIN, serverKey: keys.publicKey, secret: inv.secret });
    const everything = JSON.stringify([await db.all('SELECT * FROM invitation'), await db.all('SELECT * FROM audit')]);
    expect(everything).not.toContain(inv.secret);
    expect(Date.parse(inv.expiresAt) - Date.now()).toBeGreaterThan(3 * 86_400_000 - 60_000);
    // The listing shows no secret either.
    expect(JSON.stringify(await json(get(`/v1/workspaces/${ws}/invitations`, ada), 200))).not.toContain(inv.secret);
  });

  it('refuses a bound invitation to another account, an unverified email, and a second use (TC-ACL-04)', async () => {
    const ada = await signIn('ada');
    const ben = await signIn('ben');
    const cyd = await signIn('cyd');
    const { workspaceId: ws } = await json<{ workspaceId: string }>(post('/v1/workspaces', ada, { name: 'Lab' }), 201);
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'researcher', days: 7, email: 'ben@example.org' }), 201);
    expect(await json(post('/v1/invitations/redeem', cyd, { secret: inv.secret }), 403)).toMatchObject({ code: 'identity' });
    await db.run("UPDATE account SET email_verified = 0 WHERE email = 'ben@example.org'");
    expect(await json(post('/v1/invitations/redeem', ben, { secret: inv.secret }), 403)).toMatchObject({ code: 'identity' });
    await db.run("UPDATE account SET email_verified = 1 WHERE email = 'ben@example.org'");
    await json(post('/v1/invitations/redeem', ben, { secret: inv.secret }), 200);
    expect(await json(post('/v1/invitations/redeem', cyd, { secret: inv.secret }), 403)).toMatchObject({ code: 'used' });
    // Refusals were audited, without the secret.
    expect((await db.all<{ outcome: string }>("SELECT outcome FROM audit WHERE action = 'redeem-invitation' ORDER BY seq")).map((r) => r.outcome)).toEqual(['refused:identity', 'refused:identity', 'ok:active', 'refused:used']);
  });

  it('makes an unbound invitation’s person pending until an admin approves; a pending member sees nothing', async () => {
    const { ada, ws } = await group();
    const cyd = await signIn('cyd');
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 2 }), 201);
    const { memberId: cydId, status } = await json<{ memberId: string; status: string }>(post('/v1/invitations/redeem', cyd, { secret: inv.secret }), 200);
    expect(status).toBe('pending');
    await json(get(`/v1/workspaces/${ws}/members`, cyd), 404);
    expect((await members(ws, ada)).find((m) => m.id === cydId)?.status).toBe('pending');
    await json(post(`/v1/workspaces/${ws}/members/${cydId}/approve`, ada), 204);
    expect((await members(ws, cyd)).find((m) => m.id === cydId)).toMatchObject({ role: 'viewer', status: 'active' });
    // Approving twice finds no pending member.
    await json(post(`/v1/workspaces/${ws}/members/${cydId}/approve`, ada), 404);
  });

  it('refuses an expired or withdrawn invitation, and a secret of the wrong form, as answers that name nothing', async () => {
    const { ada, ws } = await group();
    const cyd = await signIn('cyd');
    const a = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 1 }), 201);
    await db.run('UPDATE invitation SET expires_at = ? WHERE id = ?', [new Date(Date.now() - 1000).toISOString(), a.id]);
    expect(await json(post('/v1/invitations/redeem', cyd, { secret: a.secret }), 403)).toMatchObject({ code: 'expired' });
    const b = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 1 }), 201);
    await json(post(`/v1/workspaces/${ws}/invitations/${b.id}/revoke`, ada), 204);
    await json(post(`/v1/workspaces/${ws}/invitations/${b.id}/revoke`, ada), 409);
    expect(await json(post('/v1/invitations/redeem', cyd, { secret: b.secret }), 404)).toMatchObject({ code: 'not-found' });
    for (const secret of ['x', b.secret.slice(1), `${b.secret}x`, 7, null]) await json(post('/v1/invitations/redeem', cyd, { secret }), 404);
    const states = (await json<{ invitations: { id: string; state: string }[] }>(get(`/v1/workspaces/${ws}/invitations`, ada), 200)).invitations;
    expect(Object.fromEntries(states.map((s) => [s.id, s.state]))).toMatchObject({ [a.id]: 'expired', [b.id]: 'revoked' });
  });

  it('checks what an invitation may be: a role, 1 to 7 days, an email', async () => {
    const ada = await signIn('ada');
    const { workspaceId: ws } = await json<{ workspaceId: string }>(post('/v1/workspaces', ada, { name: 'Lab' }), 201);
    for (const body of [{ role: 'boss', days: 3 }, { role: 'viewer', days: 0 }, { role: 'viewer', days: 8 }, { role: 'viewer', days: 2.5 }, { role: 'viewer' }, { role: 'viewer', days: 3, email: 'not an email' }, { role: 'viewer', days: 3, email: 5 }]) {
      expect([body, (await post(`/v1/workspaces/${ws}/invitations`, ada, body)).status]).toEqual([body, 400]);
    }
    for (const name of ['', '   ', 'x'.repeat(121)]) await json(post('/v1/workspaces', ada, { name }), 400);
  });

  it('limits redemption attempts per address', async () => {
    app = await server({ redeem: { limit: 2, windowMs: 600_000 } });
    const cyd = await signIn('cyd');
    // Two wrong secrets, then refused for this address; sign-in has its own limit.
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await post('/v1/invitations/redeem', cyd, { secret: 'A'.repeat(43) })).status);
    expect(statuses).toEqual([404, 404, 429]);
  });

  it('answers "not found" to anyone outside the workspace, and for identifiers that are not the server’s', async () => {
    const { ws, adaId } = await group();
    const cyd = await signIn('cyd');
    for (const [m, url, body] of [
      ['GET', `/v1/workspaces/${ws}/members`],
      ['POST', `/v1/workspaces/${ws}/invitations`, { role: 'viewer', days: 2 }],
      ['GET', `/v1/workspaces/${ws}/invitations`],
      ['POST', `/v1/workspaces/${ws}/members/${adaId}/role`, { role: 'viewer' }],
      ['POST', `/v1/workspaces/${ws}/members/${adaId}/remove`],
      ['GET', '/v1/workspaces/not-an-id/members'],
      ['GET', '/v1/workspaces/01900000-0000-7000-8000-000000000000/members'],
    ] as [string, string, unknown?][]) {
      expect([url, (await req(m, url, cyd, body)).status]).toEqual([url, 404]);
    }
    // Without a session: 401.
    expect((await app.request(`/v1/workspaces/${ws}/members`)).status).toBe(401);
  });
});

describe('roles and removal (TC-ACL-01)', () => {
  it('lets owners and admins manage members, keeps owners out of an admin’s reach, and others out of all of it', async () => {
    const { ada, ben, ws, adaId, benId } = await group();
    const cyd = await signIn('cyd');
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'contributor', days: 2, email: 'cyd@example.org' }), 201);
    const { memberId: cydId } = await json<{ memberId: string }>(post('/v1/invitations/redeem', cyd, { secret: inv.secret }), 200);
    // A researcher manages nobody.
    expect(await json(post(`/v1/workspaces/${ws}/members/${cydId}/role`, ben, { role: 'viewer' }), 403)).toMatchObject({ code: 'forbidden' });
    expect(await json(post(`/v1/workspaces/${ws}/invitations`, ben, { role: 'viewer', days: 2 }), 403)).toMatchObject({ code: 'forbidden' });
    await json(get(`/v1/workspaces/${ws}/invitations`, ben), 403);
    // Ben made admin: he manages Cyd, but no owner, and cannot make one.
    await json(post(`/v1/workspaces/${ws}/members/${benId}/role`, ada, { role: 'admin' }), 204);
    await json(post(`/v1/workspaces/${ws}/members/${cydId}/role`, ben, { role: 'viewer' }), 204);
    expect(await json(post(`/v1/workspaces/${ws}/members/${adaId}/role`, ben, { role: 'admin' }), 403)).toMatchObject({ code: 'forbidden' });
    expect(await json(post(`/v1/workspaces/${ws}/members/${cydId}/role`, ben, { role: 'owner' }), 403)).toMatchObject({ code: 'forbidden' });
    expect(await json(post(`/v1/workspaces/${ws}/invitations`, ben, { role: 'owner', days: 2 }), 403)).toMatchObject({ code: 'forbidden' });
    await json(post(`/v1/workspaces/${ws}/members/${adaId}/remove`, ben), 403);
    await json(post(`/v1/workspaces/${ws}/members/${cydId}/role`, ben, { role: 'boss' }), 400);
    expect((await members(ws, ada)).map((m) => m.role)).toEqual(['owner', 'admin', 'viewer']);
    expect((await db.all<{ outcome: string }>("SELECT outcome FROM audit WHERE action = 'set-role' ORDER BY seq")).map((r) => r.outcome)).toEqual(['ok:admin', 'ok:viewer']);
  });

  it('keeps the last owner: no demotion, removal or leaving until another member is an owner', async () => {
    const { ada, ben, ws, adaId, benId } = await group();
    expect(await json(post(`/v1/workspaces/${ws}/members/${adaId}/role`, ada, { role: 'admin' }), 409)).toMatchObject({ code: 'last-owner' });
    expect(await json(post(`/v1/workspaces/${ws}/members/${adaId}/remove`, ada), 409)).toMatchObject({ code: 'last-owner' });
    await json(post(`/v1/workspaces/${ws}/members/${benId}/role`, ada, { role: 'owner' }), 204);
    expect(await json<{ epoch: number }>(post(`/v1/workspaces/${ws}/members/${adaId}/remove`, ada), 200)).toEqual({ epoch: 1 });
    // Ada left: she is answered with her removal (B-07), not with the workspace.
    expect(await json(get(`/v1/workspaces/${ws}/members`, ada), 403)).toMatchObject({ code: 'revoked', statement: { kind: 'membership-removed', epoch: 1 } });
    expect((await members(ws, ben)).map((m) => [m.id, m.role])).toEqual([[benId, 'owner']]);
    expect(await json(post(`/v1/workspaces/${ws}/members/${benId}/remove`, ben), 409)).toMatchObject({ code: 'last-owner' });
  });

  it('of two owners demoting each other at once, one stays an owner', async () => {
    const { ada, ben, ws, adaId, benId } = await group();
    await json(post(`/v1/workspaces/${ws}/members/${benId}/role`, ada, { role: 'owner' }), 204);
    // Both demotions are checked against two owners before either is written.
    app = await server({ db: heldWrites(db, /^\s*UPDATE workspace_member SET role/) });
    const [x, y] = await Promise.all([
      post(`/v1/workspaces/${ws}/members/${benId}/role`, ada, { role: 'viewer' }),
      post(`/v1/workspaces/${ws}/members/${adaId}/role`, ben, { role: 'viewer' }),
    ]);
    // One wins; the other is refused, as forbidden (it was demoted first) or as the last owner (both were checked
    // before either change), depending on how the two interleave.
    const [won, lost] = [x.status, y.status].sort();
    expect([won, [403, 409].includes(lost!)]).toEqual([204, true]);
    expect(await db.all("SELECT COUNT(*) AS n FROM workspace_member WHERE workspace_id = ? AND role = 'owner' AND status = 'active'", [ws])).toEqual([{ n: 1 }]);
    // Two owners removing each other at once: the same.
    app = await server();
    const { ada: a2, ben: b2, ws: w2, adaId: aId, benId: bId } = await group();
    await json(post(`/v1/workspaces/${w2}/members/${bId}/role`, a2, { role: 'owner' }), 204);
    app = await server({ db: heldWrites(db, /^\s*UPDATE workspace_member SET status = 'removed'/) });
    const [p, q] = await Promise.all([post(`/v1/workspaces/${w2}/members/${bId}/remove`, a2), post(`/v1/workspaces/${w2}/members/${aId}/remove`, b2)]);
    const [kept, refused] = [p.status, q.status].sort();
    expect([kept, [404, 409].includes(refused!)]).toEqual([200, true]);
    expect(await db.all("SELECT COUNT(*) AS n FROM workspace_member WHERE workspace_id = ? AND role = 'owner' AND status = 'active'", [w2])).toEqual([{ n: 1 }]);
  });

  it('advances the revocation epoch once per removal, in the batch that records it, and a removed person rejoins as a new member', async () => {
    const { ada, ben, ws, benId } = await group();
    expect(await json(post(`/v1/workspaces/${ws}/members/${benId}/remove`, ada), 200)).toEqual({ epoch: 1 });
    await json(post(`/v1/workspaces/${ws}/members/${benId}/remove`, ada), 404);
    expect(await json(get(`/v1/workspaces/${ws}/members`, ben), 403)).toMatchObject({ code: 'revoked' });
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 2, email: 'ben@example.org' }), 201);
    const again = await json<{ memberId: string }>(post('/v1/invitations/redeem', ben, { secret: inv.secret }), 200);
    expect(again.memberId).not.toBe(benId);
    expect(await json(post(`/v1/workspaces/${ws}/members/${again.memberId}/remove`, ben), 200)).toEqual({ epoch: 2 });
    expect((await db.all<{ action: string }>("SELECT action FROM audit WHERE action IN ('remove-member', 'leave') ORDER BY seq")).map((r) => r.action)).toEqual(['remove-member', 'leave']);
    // A current member cannot redeem another invitation to the same workspace.
    const cydInv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 2 }), 201);
    expect(await json(post('/v1/invitations/redeem', ada, { secret: cydInv.secret }), 409)).toMatchObject({ code: 'already-member' });
  });

  it('gives one of two simultaneous redemptions of an invitation the membership', async () => {
    const { ada, ben, ws, benId } = await group();
    const cyd = await signIn('cyd');
    await json(post(`/v1/workspaces/${ws}/members/${benId}/remove`, ada), 200);
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 2 }), 201);
    // Both are checked against an unused invitation before either spends it.
    app = await server({ db: heldWrites(db, /^\s*UPDATE invitation SET consumed_at/) });
    const raced = await Promise.all([post('/v1/invitations/redeem', ben, { secret: inv.secret }), post('/v1/invitations/redeem', cyd, { secret: inv.secret })]);
    expect(raced.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(await db.all("SELECT COUNT(*) AS n FROM workspace_member WHERE workspace_id = ? AND status = 'pending'", [ws])).toEqual([{ n: 1 }]);
  });
});

describe('projects: visibility and project roles (REQ-ACL-03)', () => {
  interface ProjectView { id: string; name: string; role: string; visibility: string; version: number; selectedMemberIds: string[]; roleOverrides: Record<string, string> }
  const list = async (ws: string, token: string) => (await json<{ projects: ProjectView[] }>(get(`/v1/workspaces/${ws}/projects`, token), 200)).projects;
  const epoch = async (ws: string) => (await db.all<{ e: number }>('SELECT revocation_epoch AS e FROM workspace WHERE id = ?', [ws]))[0]!.e;

  it('lets researchers and up create projects, and shows each member the projects visible to them', async () => {
    const { ada, ben, ws } = await group();
    const cyd = await signIn('cyd');
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'contributor', days: 2, email: 'cyd@example.org' }), 201);
    await json(post('/v1/invitations/redeem', cyd, { secret: inv.secret }), 200);
    expect(await json(post(`/v1/workspaces/${ws}/projects`, cyd, { name: 'Mine', visibility: 'group' }), 403)).toMatchObject({ code: 'forbidden' });
    await json(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Open', visibility: 'group' }), 201);
    await json(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Hidden', visibility: 'private' }), 201);
    expect((await list(ws, ben)).map((p) => [p.name, p.role])).toEqual([['Open', 'owner'], ['Hidden', 'owner']]);
    // A private project is its owner's alone: administering the workspace does not show it (SECURITY).
    expect((await list(ws, ada)).map((p) => [p.name, p.role])).toEqual([['Open', 'owner']]);
    expect((await list(ws, cyd)).map((p) => [p.name, p.role])).toEqual([['Open', 'contributor']]);
    // Managing details stay with those who manage the project.
    expect((await list(ws, cyd))[0]!.selectedMemberIds).toEqual([]);
    for (const body of [{ name: '', visibility: 'group' }, { name: 'x', visibility: 'everyone' }, { name: 'x'.repeat(201), visibility: 'group' }]) await json(post(`/v1/workspaces/${ws}/projects`, ben, body), 400);
  });

  it('changes visibility and project roles; narrowing advances the epoch, widening does not; a stale version is refused', async () => {
    const { ada, ben, ws, adaId, benId } = await group();
    const { projectId } = await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Study', visibility: 'group' }), 201);
    const [p] = await list(ws, ben);
    const url = `/v1/workspaces/${ws}/projects/${projectId}/access`;
    // Selected members, Ada not among them: she loses sight of it, so the epoch advances.
    const narrowed = await json<{ version: number; epoch: number }>(post(url, ben, { version: p!.version, visibility: 'selected', selectedMemberIds: [benId], roleOverrides: {} }), 200);
    expect(narrowed).toEqual({ version: 2, epoch: 1 });
    // Ada no longer sees it; as the workspace's owner she still administers it, without its content.
    expect(await list(ws, ada)).toMatchObject([{ name: 'Study', canRead: false, role: null }]);
    // The old version is refused.
    expect(await json(post(url, ben, { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: {} }), 409)).toMatchObject({ code: 'changed' });
    // Widening again, with Ada as a viewer in this project: no advance.
    expect(await json(post(url, ben, { version: 2, visibility: 'group', selectedMemberIds: [], roleOverrides: { [adaId]: 'viewer' } }), 200)).toEqual({ version: 3, epoch: 1 });
    expect((await list(ws, ada)).map((x) => x.role)).toEqual(['viewer']);
    // Ada is a viewer here, but she owns the workspace, so she manages who has access (SECURITY "Roles"; review M16-06).
    expect(await json(post(url, ada, { version: 3, visibility: 'selected', selectedMemberIds: [benId], roleOverrides: {} }), 200)).toEqual({ version: 4, epoch: 2 });
    expect(await list(ws, ada)).toMatchObject([{ name: 'Study', canRead: false, role: null, selectedMemberIds: [benId] }]);
    // A version ahead of the one stored is refused as stale too.
    expect(await json(post(url, ben, { version: 9, visibility: 'group', selectedMemberIds: [], roleOverrides: {} }), 409)).toMatchObject({ code: 'changed' });
    expect(await epoch(ws)).toBe(2);
    expect((await db.all<{ outcome: string }>("SELECT outcome FROM audit WHERE action = 'set-project-access' ORDER BY seq")).map((r) => r.outcome)).toEqual(['ok:selected:reduced:1', 'ok:group', 'ok:selected:reduced:1']);
  });

  it('refuses project roles and selections for people outside the workspace, an owner override, and unknown projects', async () => {
    const { ben, ws, benId } = await group();
    const cyd = await signIn('cyd');
    const { projectId } = await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Study', visibility: 'group' }), 201);
    const url = `/v1/workspaces/${ws}/projects/${projectId}/access`;
    const stranger = '01900000-0000-7000-8000-00000000abcd';
    for (const body of [
      { version: 1, visibility: 'selected', selectedMemberIds: [stranger], roleOverrides: {} },
      { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: { [stranger]: 'viewer' } },
      { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: { [benId]: 'owner' } },
      { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: { [benId]: 'boss' } },
      { version: 1, visibility: 'hidden', selectedMemberIds: [], roleOverrides: {} },
      { version: '1', visibility: 'group', selectedMemberIds: [], roleOverrides: {} },
      { version: 1, visibility: 'group', selectedMemberIds: 'x', roleOverrides: {} },
    ]) expect([body, (await post(url, ben, body)).status]).toEqual([body, 400]);
    await json(post(`/v1/workspaces/${ws}/projects/${stranger}/access`, ben, { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: {} }), 404);
    // Someone outside the workspace learns nothing.
    await json(post(url, cyd, { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: {} }), 404);
    await json(get(`/v1/workspaces/${ws}/projects`, cyd), 404);
  });

  it('applies the domain’s device rule: a device marked signed out is shown no project', async () => {
    const { ben, ws } = await group();
    await json(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Study', visibility: 'group' }), 201);
    const benDevice = (await db.all<{ id: string }>("SELECT d.id FROM device d JOIN account a ON a.id = d.account_id WHERE a.email = 'ben@example.org'"))[0]!.id;
    await db.run('UPDATE device SET signed_out_at = ? WHERE id = ?', [new Date().toISOString(), benDevice]);
    // Signing out ends the session as well (sessions.test.ts); here only the mark is set, to show that the policy
    // world built for a request counts the caller's signed-out device as inactive.
    expect((await get(`/v1/workspaces/${ws}/projects`, ben)).status).toBe(200);
    expect(await list(ws, ben)).toEqual([]);
  });
});

describe('signed revocation statements (B-07, TC-ACL-04)', () => {
  /** The client's check: the domain's rule over the answer, with the server key pinned from the invitation. */
  async function signal(res: Response, self: SelfIds) {
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: keys.publicKey }, 'Ed25519', false, ['verify']);
    const verify = async (text: string, sig: string) =>
      crypto.subtle.verify('Ed25519', key, Buffer.from(sig, 'base64url'), new TextEncoder().encode(text));
    return signalFromAnswer({ status: res.status, contentType: res.headers.get('content-type') ?? '', body: await res.clone().json().catch(() => null) }, self, verify);
  }
  const deviceOf = async (token: string) => ((await json<{ deviceId: string }>(get('/v1/me', token), 200)).deviceId);

  it('answers a removed member with a statement the client believes, for itself only, the same each time', async () => {
    const { ada, ben, ws, benId } = await group();
    const benDevice = await deviceOf(ben);
    await json(post(`/v1/workspaces/${ws}/members/${benId}/remove`, ada), 200);
    const res = await get(`/v1/workspaces/${ws}/members`, ben);
    expect(await signal(res, { workspaceId: ws, memberId: benId, deviceId: benDevice })).toEqual({ kind: 'membership-removed', workspaceId: ws, epoch: 1 });
    // Not for another member or workspace, and not once changed.
    expect(await signal(res, { workspaceId: ws, memberId: 'someone-else', deviceId: benDevice })).toEqual({ kind: 'refused' });
    const body = (await res.clone().json()) as { statement: { epoch: number }; signature: string };
    const forged = new Response(JSON.stringify({ ...body, statement: { ...body.statement, epoch: 9 } }), { status: 403, headers: { 'content-type': 'application/json' } });
    expect(await signal(forged, { workspaceId: ws, memberId: benId, deviceId: benDevice })).toEqual({ kind: 'refused' });
    // Every route of the workspace answers it, and the same statement each time.
    const again = (await (await get(`/v1/workspaces/${ws}/projects`, ben)).json()) as typeof body;
    expect(again).toEqual(body);
    // Rejoining ends it: the new member is answered as a member.
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 2, email: 'ben@example.org' }), 201);
    await json(post('/v1/invitations/redeem', ben, { secret: inv.secret }), 200);
    await json(get(`/v1/workspaces/${ws}/members`, ben), 200);
  });

  it('answers a revoked device with its statement in each of its workspaces, advancing each epoch once', async () => {
    const { ada, ben, ws, benId } = await group();
    const phone = await signIn('ben');
    const phoneDevice = await deviceOf(phone);
    const laptopDevice = await deviceOf(ben);
    const other = await json<{ workspaceId: string }>(post('/v1/workspaces', ada, { name: 'Other lab' }), 201);
    await json(post(`/v1/devices/${phoneDevice}/revoke`, ben), 204);
    const res = await get(`/v1/workspaces/${ws}/members`, phone);
    expect(await signal(res, { workspaceId: ws, memberId: benId, deviceId: phoneDevice })).toEqual({ kind: 'device-revoked', workspaceId: ws, epoch: 1 });
    // Not believed by the laptop, which is not the device named.
    expect(await signal(res, { workspaceId: ws, memberId: benId, deviceId: laptopDevice })).toEqual({ kind: 'refused' });
    // A workspace Ben is not in: the phone is only told its session ended.
    expect((await get(`/v1/workspaces/${other.workspaceId}/members`, phone)).status).toBe(401);
    // Revoking again changes nothing; the laptop goes on.
    await json(post(`/v1/devices/${phoneDevice}/revoke`, ben), 204);
    expect(await db.all('SELECT revocation_epoch AS e FROM workspace WHERE id = ?', [ws])).toEqual([{ e: 1 }]);
    expect(await db.all('SELECT COUNT(*) AS n FROM revocation WHERE device_id = ?', [phoneDevice])).toEqual([{ n: 1 }]);
    await json(get(`/v1/workspaces/${ws}/members`, ben), 200);
    // An unknown token is a plain 401.
    expect((await get(`/v1/workspaces/${ws}/members`, 'A'.repeat(43))).status).toBe(401);
  });
});

describe('answers to review M16', () => {
  async function signal(res: Response, self: SelfIds) {
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: keys.publicKey }, 'Ed25519', false, ['verify']);
    const verify = async (text: string, sig: string) =>
      crypto.subtle.verify('Ed25519', key, Buffer.from(sig, 'base64url'), new TextEncoder().encode(text));
    return signalFromAnswer({ status: res.status, contentType: res.headers.get('content-type') ?? '', body: await res.clone().json().catch(() => null) }, self, verify);
  }
  const deviceOf = async (token: string) => (await json<{ deviceId: string }>(get('/v1/me', token), 200)).deviceId;
  /** A request from a device that says which member it knows itself as. */
  const asMember = (url: string, token: string, memberId: string) =>
    app.request(url, { headers: { authorization: `Bearer ${token}`, 'x-researchbase-member': memberId } });
  async function signInFull(who: TestIdentity): Promise<{ accessToken: string; refreshToken: string }> {
    const ch = ((await (await app.request('/v1/identity/challenge', { method: 'POST' })).json()) as { challenge: string }).challenge;
    const { idToken } = await idp.signIn(who, { nonce: await boundNonce(ch, ORIGIN) });
    return json(app.request('/v1/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken, challenge: ch, deviceName: who }) }), 201);
  }
  const join = async (ada: string, ws: string, who: TestIdentity, role: string) => {
    const token = await signIn(who);
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role, days: 2, email: `${who}@example.org` }), 201);
    const { memberId } = await json<{ memberId: string }>(post('/v1/invitations/redeem', token, { secret: inv.secret }), 200);
    return { token, memberId };
  };

  it('M16-01: a member removed, then their device revoked, is answered with the removal on that device', async () => {
    const { ada, ben, ws, benId } = await group();
    const phone = await signIn('ben');
    const phoneDevice = await deviceOf(phone);
    await json(post(`/v1/workspaces/${ws}/members/${benId}/remove`, ada), 200);
    await json(post(`/v1/devices/${phoneDevice}/revoke`, ben), 204);
    const res = await get(`/v1/workspaces/${ws}/members`, phone);
    expect(await signal(res, { workspaceId: ws, memberId: benId, deviceId: phoneDevice })).toEqual({ kind: 'membership-removed', workspaceId: ws, epoch: 1 });
  });

  it('M16-01: removed, invited again and removed again, each device is answered as the member it knows', async () => {
    const { ada, ben: laptop, ws, benId: m1 } = await group();
    const phone = await signIn('ben');
    const phoneDevice = await deviceOf(phone);
    const laptopDevice = await deviceOf(laptop);
    await json(post(`/v1/workspaces/${ws}/members/${m1}/remove`, ada), 200);
    // Back, pending an approval: the phone, which knew m1, is answered with m1's removal when it asks as m1.
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 2 }), 201);
    const { memberId: m2, status } = await json<{ memberId: string; status: string }>(post('/v1/invitations/redeem', laptop, { secret: inv.secret }), 200);
    expect(status).toBe('pending');
    const url = `/v1/workspaces/${ws}/members`;
    expect(await signal(await asMember(url, phone, m1), { workspaceId: ws, memberId: m1, deviceId: phoneDevice })).toEqual({ kind: 'membership-removed', workspaceId: ws, epoch: 1 });
    await json(get(url, phone), 404); // as the pending member it now is
    await json(post(`/v1/workspaces/${ws}/members/${m2}/approve`, ada), 204);
    expect(await signal(await asMember(url, phone, m1), { workspaceId: ws, memberId: m1, deviceId: phoneDevice })).toEqual({ kind: 'membership-removed', workspaceId: ws, epoch: 1 });
    await json(get(url, phone), 200);
    // Removed a second time: each device is answered with the removal of the member it knows.
    await json(post(`/v1/workspaces/${ws}/members/${m2}/remove`, ada), 200);
    expect(await signal(await asMember(url, laptop, m2), { workspaceId: ws, memberId: m2, deviceId: laptopDevice })).toEqual({ kind: 'membership-removed', workspaceId: ws, epoch: 2 });
    expect(await signal(await asMember(url, phone, m1), { workspaceId: ws, memberId: m1, deviceId: phoneDevice })).toEqual({ kind: 'membership-removed', workspaceId: ws, epoch: 1 });
    // Without saying, the latest removal; naming another account's member serves nothing of theirs.
    expect(await signal(await get(url, phone), { workspaceId: ws, memberId: m2, deviceId: phoneDevice })).toEqual({ kind: 'membership-removed', workspaceId: ws, epoch: 2 });
    const someoneElse = (await db.all<{ id: string }>("SELECT id FROM workspace_member WHERE workspace_id = ? AND role = 'owner'", [ws]))[0]!.id;
    const other = await asMember(url, phone, someoneElse);
    // Nothing of the named member is served, and nothing is said about them (review M17-05).
    expect(other.status).toBe(404);
    expect(((await other.json()) as { statement?: unknown }).statement).toBeUndefined();
  });

  it('M16-02: a revoked device whose access token the server forgot is answered when it presents its refresh token', async () => {
    const { ben, ws, benId } = await group();
    const phone = await signInFull('ben');
    const phoneDevice = await deviceOf(phone.accessToken);
    const sessionOf = 'SELECT id FROM session WHERE device_id = ?';
    // The phone's access token expires and the server's cleanup (at any challenge) forgets it.
    await db.run(`UPDATE token SET expires_at = 0 WHERE kind = 'access' AND session_id IN (${sessionOf})`, [phoneDevice]);
    await app.request('/v1/identity/challenge', { method: 'POST' });
    expect(await db.all(`SELECT COUNT(*) AS n FROM token WHERE kind = 'access' AND session_id IN (${sessionOf})`, [phoneDevice])).toEqual([{ n: 0 }]);
    await json(post(`/v1/devices/${phoneDevice}/revoke`, ben), 204);
    const url = `/v1/workspaces/${ws}/members`;
    expect((await get(url, phone.accessToken)).status).toBe(401);
    expect(await signal(await get(url, phone.refreshToken), { workspaceId: ws, memberId: benId, deviceId: phoneDevice })).toEqual({ kind: 'device-revoked', workspaceId: ws, epoch: 1 });
    // A device whose whole session had expired before its revocation is no longer recognised: it is told only that
    // its session ended (KNOWN_ISSUES K-66). It cannot do anything without signing in again.
    const tablet = await signInFull('ben');
    const tabletDevice = await deviceOf(tablet.accessToken);
    await db.run(`UPDATE token SET expires_at = 0 WHERE session_id IN (${sessionOf})`, [tabletDevice]);
    await app.request('/v1/identity/challenge', { method: 'POST' });
    await json(post(`/v1/devices/${tabletDevice}/revoke`, ben), 204);
    expect((await get(url, tablet.refreshToken)).status).toBe(401);
  });

  it('M16-05: an invitation ends when its creator could no longer make it, by demotion or removal', async () => {
    const { ada, ben, ws, benId } = await group();
    const cyd = await signIn('cyd');
    await json(post(`/v1/workspaces/${ws}/members/${benId}/role`, ada, { role: 'owner' }), 204);
    const forOwner = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ben, { role: 'owner', days: 2, email: 'cyd@example.org' }), 201);
    // Ben, demoted to admin, could no longer invite an owner: his invitation is answered as an unknown one.
    await json(post(`/v1/workspaces/${ws}/members/${benId}/role`, ada, { role: 'admin' }), 204);
    // Listed as lapsed, not open (review M17-05).
    expect((await json<{ invitations: { id: string; state: string }[] }>(get(`/v1/workspaces/${ws}/invitations`, ada), 200)).invitations.find((i) => i.id === forOwner.id)!.state).toBe('lapsed');
    expect(await json(post('/v1/invitations/redeem', cyd, { secret: forOwner.secret }), 404)).toMatchObject({ code: 'not-found' });
    // An invitation he makes as an admin is withdrawn when he is removed.
    const forViewer = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ben, { role: 'viewer', days: 2, email: 'cyd@example.org' }), 201);
    await json(post(`/v1/workspaces/${ws}/members/${benId}/remove`, ada), 200);
    expect((await json<{ invitations: { id: string; state: string }[] }>(get(`/v1/workspaces/${ws}/invitations`, ada), 200)).invitations.find((i) => i.id === forViewer.id)!.state).toBe('revoked');
    await json(post('/v1/invitations/redeem', cyd, { secret: forViewer.secret }), 404);
    // The refusals are audited with the account that tried, never the secret.
    const refusals = await db.all<{ actor: string; outcome: string }>("SELECT actor, outcome FROM audit WHERE action = 'redeem-invitation' AND outcome LIKE 'refused:%' ORDER BY seq");
    expect(refusals.map((r) => r.outcome)).toEqual(['refused:creator', 'refused:not-found']);
    expect(refusals.every((r) => r.actor.startsWith('account:'))).toBe(true);
  });

  it('M16-06: a removed owner\u2019s projects are administered by the workspace\u2019s owner, and given to someone', async () => {
    const { ada, ben, ws, adaId, benId } = await group();
    const cyd = await join(ada, ws, 'cyd', 'contributor');
    const notebook = (await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Notebook', visibility: 'private' }), 201)).projectId;
    const pair = (await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Pair', visibility: 'selected' }), 201)).projectId;
    await json(post(`/v1/workspaces/${ws}/projects/${pair}/access`, ben, { version: 1, visibility: 'selected', selectedMemberIds: [benId, cyd.memberId], roleOverrides: {} }), 200);
    const list = async (token: string) => (await json<{ projects: { id: string; name: string; canRead: boolean; ownerActive: boolean; selectedMemberIds: string[]; version: number; role: string | null }[] }>(get(`/v1/workspaces/${ws}/projects`, token), 200)).projects;
    // While Ben is a member, his private project is his alone; the selected one Ada administers without seeing it.
    expect((await list(ada)).map((p) => [p.name, p.canRead])).toEqual([['Pair', false]]);
    await json(post(`/v1/workspaces/${ws}/members/${benId}/remove`, ada), 200);
    const shown = await list(ada);
    expect(shown.map((p) => [p.name, p.canRead, p.ownerActive])).toEqual([['Notebook', false, false], ['Pair', false, false]]);
    // Ben is no longer listed among Pair's members, and the list as it was is still accepted.
    expect(shown.find((p) => p.id === pair)!.selectedMemberIds).toEqual([cyd.memberId]);
    await json(post(`/v1/workspaces/${ws}/projects/${pair}/access`, ada, { version: 2, visibility: 'selected', selectedMemberIds: [benId, cyd.memberId], roleOverrides: {}, ownerId: cyd.memberId }), 200);
    // The private one goes to Cyd, who now owns and sees it.
    await json(post(`/v1/workspaces/${ws}/projects/${notebook}/access`, ada, { version: 1, visibility: 'private', selectedMemberIds: [], roleOverrides: {}, ownerId: cyd.memberId }), 200);
    expect((await list(cyd.token)).map((p) => [p.name, p.role])).toEqual([['Notebook', 'owner'], ['Pair', 'owner']]);
    // It was given to Cyd, so Ada still administers it without its content (review M18-01).
    expect((await list(ada)).map((p) => [p.name, p.canRead])).toEqual([['Notebook', false], ['Pair', false]]);
    // Ada giving herself sight of Pair is recorded as such.
    await json(post(`/v1/workspaces/${ws}/projects/${pair}/access`, ada, { version: 3, visibility: 'selected', selectedMemberIds: [cyd.memberId, adaId], roleOverrides: {} }), 200);
    expect(await db.all("SELECT actor, target FROM audit WHERE action = 'admin-gives-self-sight'")).toEqual([{ actor: adaId, target: pair }]);
  });

  it('M16-07: only the organisers the operator listed create workspaces, each up to a limit', async () => {
    const ben = await signIn('ben');
    expect(await json(post('/v1/workspaces', ben, { name: 'Unlisted' }), 403)).toMatchObject({ code: 'forbidden' });
    const ada = await signIn('ada');
    for (let i = 0; i < 20; i++) await json(post('/v1/workspaces', ada, { name: `Lab ${i}` }), 201);
    expect(await json(post('/v1/workspaces', ada, { name: 'One more' }), 403)).toMatchObject({ code: 'limit' });
    // An operator who allows anyone.
    app = await server({ creators: 'anyone' });
    await json(post('/v1/workspaces', ben, { name: 'Open server' }), 201);
  });

  it('M16-08: of three owners, two who demote each other at once do not both succeed', async () => {
    const { ada, ben, ws, benId } = await group();
    const cyd = await join(ada, ws, 'cyd', 'owner');
    await json(post(`/v1/workspaces/${ws}/members/${benId}/role`, ada, { role: 'owner' }), 204);
    app = await server({ db: heldWrites(db, /^\s*UPDATE workspace_member SET role/) });
    const [x, y] = await Promise.all([
      post(`/v1/workspaces/${ws}/members/${cyd.memberId}/role`, ben, { role: 'admin' }),
      post(`/v1/workspaces/${ws}/members/${benId}/role`, cyd.token, { role: 'admin' }),
    ]);
    expect([x.status, y.status].sort()).toEqual([204, 403]);
    expect(await db.all("SELECT COUNT(*) AS n FROM workspace_member WHERE workspace_id = ? AND role = 'owner' AND status = 'active'", [ws])).toEqual([{ n: 2 }]);
  });

  it('M16-08: of two managers changing a project at once, one is told it changed', async () => {
    const { ada, ben, ws, adaId } = await group();
    const { projectId } = await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Study', visibility: 'group' }), 201);
    const url = `/v1/workspaces/${ws}/projects/${projectId}/access`;
    app = await server({ db: heldWrites(db, /^\s*UPDATE project SET owner_member_id/) });
    const [x, y] = await Promise.all([
      post(url, ben, { version: 1, visibility: 'selected', selectedMemberIds: [], roleOverrides: {} }),
      post(url, ada, { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: { [adaId]: 'viewer' } }),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
  });

  it('M16-08: a change is refused when the state read is older than the version it names (a lagging read)', async () => {
    const { ben, ws, benId } = await group();
    const { projectId } = await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Study', visibility: 'group' }), 201);
    const url = `/v1/workspaces/${ws}/projects/${projectId}/access`;
    await json(post(url, ben, { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: {} }), 200);
    // The next read of the projects is the state before that change (version 1), as a lagging replica would give;
    // the client names the version it was told, 2. Deciding over the old state would compute the wrong audience.
    let stale = true;
    const lagging: RecordDb = {
      all: async (sql, params) => {
        const rows = await db.all(sql, params);
        if (stale && /FROM project WHERE workspace_id/.test(sql)) {
          stale = false;
          return rows.map((r) => ({ ...(r as Record<string, unknown>), version: (r as { version: number }).version - 1 })) as never;
        }
        return rows as never;
      },
      run: (sql, params) => db.run(sql, params),
      batch: (s) => db.batch(s),
    };
    app = await server({ db: lagging });
    expect(await json(post(url, ben, { version: 2, visibility: 'selected', selectedMemberIds: [benId], roleOverrides: {} }), 409)).toMatchObject({ code: 'changed' });
  });

  it('M16-08: one account redeeming two invitations at once joins once, and is answered, not failed', async () => {
    const { ada, ws } = await group();
    const cyd = await signIn('cyd');
    const one = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 2 }), 201);
    const two = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'researcher', days: 2 }), 201);
    app = await server({ db: heldWrites(db, /^\s*UPDATE invitation SET consumed_at/) });
    const [x, y] = await Promise.all([post('/v1/invitations/redeem', cyd, { secret: one.secret }), post('/v1/invitations/redeem', cyd, { secret: two.secret })]);
    // The loser is told why, and its refusal is audited (review M17-05).
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'redeem-invitation' AND outcome LIKE 'refused:%'")).toEqual([{ outcome: 'refused:already-member' }]);
    expect(await db.all("SELECT COUNT(*) AS n FROM workspace_member m JOIN account a ON a.id = m.account_id WHERE m.workspace_id = ? AND a.email = 'cyd@example.org'", [ws])).toEqual([{ n: 1 }]);
    // The other stays open, for the administrator to withdraw.
    expect((await json<{ invitations: { state: string }[] }>(get(`/v1/workspaces/${ws}/invitations`, ada), 200)).invitations.filter((i) => i.state === 'open')).toHaveLength(1);
  });

  it('M16-10: a bound invitation matches the provider\u2019s email whatever its case; an admin may leave', async () => {
    const { ada, ws } = await group();
    const cyd = await signIn('cyd');
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'admin', days: 2, email: 'Cyd@EXAMPLE.org' }), 201);
    const { memberId, status } = await json<{ memberId: string; status: string }>(post('/v1/invitations/redeem', cyd, { secret: inv.secret }), 200);
    expect(status).toBe('active');
    await json(post(`/v1/workspaces/${ws}/members/${memberId}/remove`, cyd), 200);
    await json(get(`/v1/workspaces/${ws}/members`, cyd), 403);
  });

  it('M16-10: the actor is checked first, a pending member can be removed, an admin cannot approve an owner, used invitations say by whom', async () => {
    const { ada, ben, ws, benId } = await group();
    const cyd = await signIn('cyd');
    // An unbound invitation for an owner; Ben, made admin, cannot approve it.
    const forOwner = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'owner', days: 2 }), 201);
    const { memberId: cydId } = await json<{ memberId: string }>(post('/v1/invitations/redeem', cyd, { secret: forOwner.secret }), 200);
    await json(post(`/v1/workspaces/${ws}/members/${benId}/role`, ada, { role: 'admin' }), 204);
    expect(await json(post(`/v1/workspaces/${ws}/members/${cydId}/approve`, ben), 403)).toMatchObject({ code: 'forbidden' });
    // A pending member is removed like any other.
    await json(post(`/v1/workspaces/${ws}/members/${cydId}/remove`, ada), 200);
    expect(await json(get('/v1/workspaces', cyd), 200)).toEqual({ workspaces: [] });
    // A viewer asking to approve or remove is refused for lack of authority, whatever the target.
    const dan = await join(ada, ws, 'cyd', 'viewer');
    for (const target of [benId, 'A'.repeat(22)]) {
      expect(await json(post(`/v1/workspaces/${ws}/members/${target}/approve`, dan.token), 403)).toMatchObject({ code: 'forbidden' });
      expect(await json(post(`/v1/workspaces/${ws}/members/${target}/remove`, dan.token), 403)).toMatchObject({ code: 'forbidden' });
    }
    // The invitation listing says who used each one.
    const listed = (await json<{ invitations: { id: string; usedBy: { email: string | null } | null }[] }>(get(`/v1/workspaces/${ws}/invitations`, ada), 200)).invitations;
    expect(listed.find((i) => i.id === forOwner.id)!.usedBy).toMatchObject({ email: 'cyd@example.org' });
  });
});

describe('answers to review M17', () => {
  const deviceOf = async (token: string) => (await json<{ deviceId: string }>(get('/v1/me', token), 200)).deviceId;
  const join = async (ada: string, ws: string, who: TestIdentity, role: string) => {
    const token = await signIn(who);
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role, days: 2, email: `${who}@example.org` }), 201);
    const { memberId } = await json<{ memberId: string }>(post('/v1/invitations/redeem', token, { secret: inv.secret }), 200);
    return { token, memberId };
  };
  const access = (ws: string, p: string, token: string, body: Record<string, unknown>) => post(`/v1/workspaces/${ws}/projects/${p}/access`, token, body);
  const ownerOf = async (p: string) => (await db.all<{ o: string }>('SELECT owner_member_id AS o FROM project WHERE id = ?', [p]))[0]!.o;
  const versionOf = async (p: string) => (await db.all<{ v: number }>('SELECT version AS v FROM project WHERE id = ?', [p]))[0]!.v;

  it('M17-01: a project role, even admin, does not let anyone take or give away the project', async () => {
    const { ada, ben, ws, benId } = await group();
    const cyd = await join(ada, ws, 'cyd', 'contributor');
    const { projectId } = await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Delegated', visibility: 'selected' }), 201);
    await json(access(ws, projectId, ben, { version: 1, visibility: 'selected', selectedMemberIds: [benId, cyd.memberId], roleOverrides: { [cyd.memberId]: 'admin' } }), 200);
    // Cyd manages the project's members, but cannot make herself, or anyone, its owner; as a viewer neither.
    for (const role of ['contributor', 'viewer']) {
      if (role === 'viewer') await json(post(`/v1/workspaces/${ws}/members/${cyd.memberId}/role`, ada, { role: 'viewer' }), 204);
      const v = await versionOf(projectId);
      expect(await json(access(ws, projectId, cyd.token, { version: v, visibility: 'private', selectedMemberIds: [], roleOverrides: {}, ownerId: cyd.memberId }), 403)).toMatchObject({ code: 'forbidden' });
      expect(await ownerOf(projectId)).toBe(benId);
      // Changing who sees it, without naming an owner, is still hers to do.
      await json(access(ws, projectId, cyd.token, { version: v, visibility: 'selected', selectedMemberIds: [benId, cyd.memberId], roleOverrides: { [cyd.memberId]: 'admin' } }), 200);
    }
    // Ben, its owner, gives it to Cyd.
    await json(access(ws, projectId, ben, { version: await versionOf(projectId), visibility: 'selected', selectedMemberIds: [benId, cyd.memberId], roleOverrides: {}, ownerId: cyd.memberId }), 200);
    expect(await ownerOf(projectId)).toBe(cyd.memberId);
  });

  it('M17-02: admins do not take projects for themselves where SECURITY keeps them out, and only owners take over a departed member\u2019s private project', async () => {
    const { ada, ben, ws, adaId, benId } = await group();
    const dan = await join(ada, ws, 'cyd', 'admin');
    const mk = async (token: string, name: string, visibility: string) => (await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, token, { name, visibility }), 201)).projectId;
    const adasGroup = await mk(ada, 'Owner’s', 'group');
    const bensGroup = await mk(ben, 'Researcher’s', 'group');
    const bensPrivate = await mk(ben, 'Notebook', 'private');
    // A workspace owner's project is never given away by an admin.
    expect(await json(access(ws, adasGroup, dan.token, { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: {}, ownerId: dan.memberId }), 403)).toMatchObject({ code: 'forbidden' });
    // An admin may take a researcher's project, even as private; the workspace's owner still administers it then
    // (review M18-01) and gives it on.
    await json(access(ws, bensGroup, dan.token, { version: 1, visibility: 'private', selectedMemberIds: [], roleOverrides: {}, ownerId: dan.memberId }), 200);
    expect((await json<{ projects: { id: string; canRead: boolean }[] }>(get(`/v1/workspaces/${ws}/projects`, ada), 200)).projects.find((p) => p.id === bensGroup)).toMatchObject({ canRead: false });
    await json(access(ws, bensGroup, ada, { version: 2, visibility: 'group', selectedMemberIds: [], roleOverrides: {}, ownerId: adaId }), 200);
    // Ben is removed: his private project is administered by the workspace's owner alone.
    await json(post(`/v1/workspaces/${ws}/members/${benId}/remove`, ada), 200);
    const names = async (token: string) => (await json<{ projects: { name: string }[] }>(get(`/v1/workspaces/${ws}/projects`, token), 200)).projects.map((p) => p.name).sort();
    expect(await names(dan.token)).toEqual(['Owner’s', 'Researcher’s']);
    await json(access(ws, bensPrivate, dan.token, { version: 1, visibility: 'private', selectedMemberIds: [], roleOverrides: {}, ownerId: dan.memberId }), 404);
    expect(await names(ada)).toEqual(['Notebook', 'Owner’s', 'Researcher’s']);
    // A pending member is never made owner (naming Ben, its departed owner, changes nothing).
    const again = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 2 }), 201);
    const { memberId: pending, status } = await json<{ memberId: string; status: string }>(post('/v1/invitations/redeem', ben, { secret: again.secret }), 200);
    expect(status).toBe('pending');
    await json(access(ws, bensPrivate, ada, { version: 1, visibility: 'private', selectedMemberIds: [], roleOverrides: {}, ownerId: pending }), 400);
    await json(access(ws, bensPrivate, ada, { version: 1, visibility: 'private', selectedMemberIds: [], roleOverrides: {}, ownerId: adaId }), 200);
  });

  it('M18-01: an admin who takes a project and makes it private in a second request does not hide it from the workspace\u2019s owners', async () => {
    const { ada, ben, ws, benId } = await group();
    const dan = await join(ada, ws, 'cyd', 'admin');
    const bens = (await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Researcher’s', visibility: 'group' }), 201)).projectId;
    await json(access(ws, bens, dan.token, { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: {}, ownerId: dan.memberId }), 200);
    await json(access(ws, bens, dan.token, { version: 2, visibility: 'private', selectedMemberIds: [], roleOverrides: {} }), 200);
    const adas = (await json<{ projects: { id: string; canRead: boolean; ownerActive: boolean }[] }>(get(`/v1/workspaces/${ws}/projects`, ada), 200)).projects;
    expect(adas.find((p) => p.id === bens)).toMatchObject({ canRead: false, ownerActive: true });
    // Ada gives it back to Ben, who created it; from then on it is his alone again.
    await json(access(ws, bens, ada, { version: 3, visibility: 'private', selectedMemberIds: [], roleOverrides: {}, ownerId: benId }), 200);
    expect((await json<{ projects: { id: string }[] }>(get(`/v1/workspaces/${ws}/projects`, ada), 200)).projects.map((p) => p.id)).not.toContain(bens);
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'set-project-access' AND target = ?", [bens])).toEqual([{ outcome: 'ok:group:owner' }, { outcome: 'ok:private:reduced:2' }, { outcome: 'ok:private:reduced:1:owner' }]);
  });

  it('M18-08: an admin\u2019s transfer is refused when the project\u2019s owner became a workspace owner before it was written', async () => {
    const { ada, ben, ws, benId } = await group();
    const dan = await join(ada, ws, 'cyd', 'admin');
    const bens = (await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Researcher’s', visibility: 'group' }), 201)).projectId;
    let once = true;
    const promoting: RecordDb = {
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        if (once && /UPDATE project SET owner_member_id/.test(s[0]?.sql ?? '')) {
          once = false;
          await db.run("UPDATE workspace_member SET role = 'owner' WHERE id = ?", [benId]);
        }
        return db.batch(s);
      },
    };
    app = await server({ db: promoting });
    expect(await json(access(ws, bens, dan.token, { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: {}, ownerId: dan.memberId }), 409)).toMatchObject({ code: 'changed' });
    expect(await db.all('SELECT owner_member_id FROM project WHERE id = ?', [bens])).toEqual([{ owner_member_id: benId }]);
  });

  /** The database, with `change` run once just before the first batch whose first statement matches `pattern`. */
  const changedBefore = (pattern: RegExp, change: () => Promise<unknown>): RecordDb => {
    let once = true;
    return {
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        if (once && pattern.test(s[0]?.sql ?? '')) {
          once = false;
          await change();
        }
        return db.batch(s);
      },
    };
  };

  it('M18-08: an invitation used by another account between reading and writing is refused as used, and audited', async () => {
    const { ada, ws, benId } = await group();
    const cyd = await signIn('cyd');
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 2 }), 201);
    const bens = (await db.all<{ account_id: string }>('SELECT account_id FROM workspace_member WHERE id = ?', [benId]))[0]!.account_id;
    app = await server({ db: changedBefore(/UPDATE invitation SET consumed_at/, () => db.run('UPDATE invitation SET consumed_at = ?, consumed_by = ? WHERE workspace_id = ? AND consumed_at IS NULL', [new Date().toISOString(), bens, ws])) });
    expect(await json(post('/v1/invitations/redeem', cyd, { secret: inv.secret }), 403)).toMatchObject({ code: 'used' });
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'redeem-invitation' AND outcome LIKE 'refused:%'")).toEqual([{ outcome: 'refused:used' }]);
  });

  it('M18-08: an invitation whose creator lost the right to invite between reading and writing is refused, and audited', async () => {
    const { ada, ben, ws, benId } = await group();
    const cyd = await signIn('cyd');
    await json(post(`/v1/workspaces/${ws}/members/${benId}/role`, ada, { role: 'admin' }), 204);
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ben, { role: 'viewer', days: 2 }), 201);
    app = await server({ db: changedBefore(/UPDATE invitation SET consumed_at/, () => db.run("UPDATE workspace_member SET role = 'viewer' WHERE id = ?", [benId])) });
    expect(await json(post('/v1/invitations/redeem', cyd, { secret: inv.secret }), 404)).toMatchObject({ code: 'not-found' });
    expect(await db.all("SELECT outcome FROM audit WHERE action = 'redeem-invitation' AND outcome LIKE 'refused:%'")).toEqual([{ outcome: 'refused:creator' }]);
    expect(await db.all("SELECT COUNT(*) AS n FROM workspace_member m JOIN account a ON a.id = m.account_id WHERE m.workspace_id = ? AND a.email = 'cyd@example.org'", [ws])).toEqual([{ n: 0 }]);
  });

  it('M18-08: a project admin who is not its owner never gives it to a third member; an admin gives on a departed workspace owner\u2019s project', async () => {
    const { ada, ben, ws, adaId, benId } = await group();
    const cy = await join(ada, ws, 'cyd', 'researcher');
    const bens = (await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Researcher’s', visibility: 'group' }), 201)).projectId;
    await json(access(ws, bens, ben, { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: { [cy.memberId]: 'admin' } }), 200);
    // Cyd manages the project, and may not give it to Ada, a third member.
    expect(await json(access(ws, bens, cy.token, { version: 2, visibility: 'group', selectedMemberIds: [], roleOverrides: { [cy.memberId]: 'admin' }, ownerId: adaId }), 403)).toMatchObject({ code: 'forbidden' });
    // A second workspace owner's project: a workspace admin may not give it away while that owner is active...
    await json(post(`/v1/workspaces/${ws}/members/${cy.memberId}/role`, ada, { role: 'admin' }), 204);
    await json(post(`/v1/workspaces/${ws}/members/${benId}/role`, ada, { role: 'owner' }), 204);
    const second = (await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ben, { name: 'Second owner’s', visibility: 'group' }), 201)).projectId;
    expect(await json(access(ws, second, cy.token, { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: {}, ownerId: cy.memberId }), 403)).toMatchObject({ code: 'forbidden' });
    // ...and may once they left the workspace.
    await json(post(`/v1/workspaces/${ws}/members/${benId}/remove`, ada), 200);
    await json(access(ws, second, cy.token, { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: {}, ownerId: cy.memberId }), 200);
  });

  it('M17-05: a change of access is refused when its actor was demoted between reading and writing', async () => {
    const { ada, ws, adaId } = await group();
    const dan = await join(ada, ws, 'cyd', 'admin');
    const { projectId } = await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ada, { name: 'Group', visibility: 'group' }), 201);
    let once = true;
    const demoting: RecordDb = {
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        if (once && /UPDATE project SET owner_member_id/.test(s[0]?.sql ?? '')) {
          once = false;
          await db.run("UPDATE workspace_member SET role = 'viewer' WHERE id = ?", [dan.memberId]);
        }
        return db.batch(s);
      },
    };
    app = await server({ db: demoting });
    expect(await json(access(ws, projectId, dan.token, { version: 1, visibility: 'selected', selectedMemberIds: [adaId], roleOverrides: {} }), 409)).toMatchObject({ code: 'changed' });
    expect(await versionOf(projectId)).toBe(1);
  });

  it('M17-05: a revoked device naming a member is answered with its own account\u2019s statements only', async () => {
    const { ada, ben, ws, benId: m1 } = await group();
    const phone = await signIn('ben');
    const phoneDevice = await deviceOf(phone);
    await json(post(`/v1/workspaces/${ws}/members/${m1}/remove`, ada), 200);
    const inv = await json<Made>(post(`/v1/workspaces/${ws}/invitations`, ada, { role: 'viewer', days: 2, email: 'ben@example.org' }), 201);
    const { memberId: m2 } = await json<{ memberId: string }>(post('/v1/invitations/redeem', ben, { secret: inv.secret }), 200);
    await json(post(`/v1/devices/${phoneDevice}/revoke`, ben), 204);
    const url = `/v1/workspaces/${ws}/members`;
    const ask = async (member: string) => {
      const res = await app.request(url, { headers: { authorization: `Bearer ${phone}`, 'x-researchbase-member': member } });
      expect(res.status).toBe(403);
      return ((await res.json()) as { statement: { kind: string; memberId: string } }).statement;
    };
    expect(await ask(m2)).toMatchObject({ kind: 'device-revoked', memberId: m2 });
    expect(await ask(m1)).toMatchObject({ kind: 'membership-removed', memberId: m1 });
    const adaMember = (await db.all<{ id: string }>("SELECT id FROM workspace_member WHERE workspace_id = ? AND role = 'owner'", [ws]))[0]!.id;
    expect(await ask(adaMember)).toMatchObject({ kind: 'device-revoked', memberId: m2 });
  });

  it('M17-03: after a revocation the server could not deliver, a new sign-in registers a new device: nothing refuses it (K-66)', async () => {
    const { ben, ws } = await group();
    const tablet = await signIn('ben');
    const tabletDevice = await deviceOf(tablet);
    // The tablet's whole session expires, the server forgets it, then the tablet is revoked.
    await db.run('UPDATE token SET expires_at = 0 WHERE session_id IN (SELECT id FROM session WHERE device_id = ?)', [tabletDevice]);
    await app.request('/v1/identity/challenge', { method: 'POST' });
    await json(post(`/v1/devices/${tabletDevice}/revoke`, ben), 204);
    expect((await get(`/v1/workspaces/${ws}/members`, tablet)).status).toBe(401);
    // Whoever can sign in as the account on that computer gets a new device, which works: the provider, not the
    // revocation, is what stops a thief.
    const again = await signIn('ben');
    const newDevice = await deviceOf(again);
    expect(newDevice).not.toBe(tabletDevice);
    await json(get(`/v1/workspaces/${ws}/members`, again), 200);
  });

  it('M17-05: a listed email counts only once its provider verified it, and with no list nobody creates a workspace', async () => {
    const ada = await signIn('ada');
    await db.run("UPDATE account SET email_verified = 0 WHERE email = 'ada@example.org'");
    expect(await json(post('/v1/workspaces', ada, { name: 'Unverified' }), 403)).toMatchObject({ code: 'forbidden' });
    await db.run("UPDATE account SET email_verified = 1 WHERE email = 'ada@example.org'");
    app = await server({ creators: { emails: [] } });
    expect(await json(post('/v1/workspaces', ada, { name: 'Nobody listed' }), 403)).toMatchObject({ code: 'forbidden' });
  });

  it('M17-05: a transfer is refused when its new owner was removed between reading and writing', async () => {
    const { ada, ws, benId } = await group();
    const { projectId } = await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ada, { name: 'Given', visibility: 'group' }), 201);
    let once = true;
    const removing: RecordDb = {
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      batch: async (s: Statement[]) => {
        if (once && /UPDATE project SET owner_member_id/.test(s[0]?.sql ?? '')) {
          once = false;
          await db.run("UPDATE workspace_member SET status = 'removed' WHERE id = ?", [benId]);
        }
        return db.batch(s);
      },
    };
    app = await server({ db: removing });
    expect(await json(access(ws, projectId, ada, { version: 1, visibility: 'group', selectedMemberIds: [], roleOverrides: {}, ownerId: benId }), 409)).toMatchObject({ code: 'changed' });
    expect(await ownerOf(projectId)).not.toBe(benId);
  });

  it('M17-05: a live device costs the session check alone; the revoked-device lookup runs only after a refusal', async () => {
    const { ben, ws } = await group();
    const phone = await signIn('ben');
    let lookups = 0;
    const counting: RecordDb = {
      all: (sql, params) => {
        if (/ended_reason = 'device-revoked'/.test(sql)) lookups++;
        return db.all(sql, params);
      },
      run: (sql, params) => db.run(sql, params),
      batch: (s: Statement[]) => db.batch(s),
    };
    app = await server({ db: counting });
    await json(get(`/v1/workspaces/${ws}/members`, ben), 200);
    expect(lookups).toBe(0);
    await json(post(`/v1/devices/${await deviceOf(phone)}/revoke`, ben), 204);
    expect((await get(`/v1/workspaces/${ws}/members`, phone)).status).toBe(403);
    expect(lookups).toBe(1);
  });

  it('M17-05: someone who neither manages nor administers a project cannot change it, nor learn that it exists', async () => {
    const { ada, ben, ws, adaId } = await group();
    const { projectId } = await json<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, ada, { name: 'Hidden', visibility: 'selected' }), 201);
    await json(access(ws, projectId, ada, { version: 1, visibility: 'selected', selectedMemberIds: [adaId], roleOverrides: {} }), 200);
    await json(access(ws, projectId, ben, { version: 2, visibility: 'group', selectedMemberIds: [], roleOverrides: {} }), 404);
  });
});

