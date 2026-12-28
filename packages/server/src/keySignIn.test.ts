import fs from 'node:fs';
import type { webcrypto } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { checkCode, codeHash, commitmentOf, serverProofText, toB64url, utf8, keySignInText } from '@researchbase/domain/keyAccounts';
import { openServer } from './bootstrap';
import { generateKeys, verify, type ServerKeys } from './keys';
import { memoryRateLimiter } from './rateLimit';
import { boundNonce } from './sessions';
import { sha256 } from './keySignIn';
import type { RecordDb } from './db';
import { heldWrites } from './testing/heldWrites';
import { readSettings } from './settings';
import { COPIED } from './hosted/operator';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';

/**
 * Sign-in with a computer's own key (ADR 0052 §1 to §3; REQ-SYNC-13): accounts made only by spending a reason, the
 * creator's code, recovery, the check code's commitment, one session for each key, and the server's proof of its key.
 * Keys are real Ed25519 keys made here; signatures are made as the desktop's main process will make them.
 */
const ORIGIN = 'https://group.example.org';
const CREATOR_CODE = 'c'.repeat(43);
const RECOVERY_CODE = 'r'.repeat(43);
let dir: string;
let db: SqliteDb;
let keys: ServerKeys;
let offsetMs = 0;
const now = () => new Date(Date.now() + offsetMs).toISOString();
const dbs: SqliteDb[] = [];

async function server(o: { creatorCodeHash?: string; ownerRecovery?: { hash: string; workspaceId: string }; origin?: string; db?: RecordDb; now?: () => string } = {}): Promise<Hono> {
  const opened = await openServer({
    db: o.db ?? db, blobs: new FileBlobs(path.join(dir, 'files')), keys, now: o.now ?? now, origin: o.origin ?? ORIGIN,
    signIn: { provider: false, key: true },
    ...(o.creatorCodeHash ? { creatorCodeHash: o.creatorCodeHash } : {}),
    ...(o.ownerRecovery ? { ownerRecovery: o.ownerRecovery } : {}),
    limiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    refreshFailures: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    clientKey: () => 'local',
  });
  return opened.app;
}

interface Computer { publicKey: string; sign(text: string): Promise<string>; lastSession?: string }
async function computer(): Promise<Computer> {
  const pair = (await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
  const publicKey = toB64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  return { publicKey, sign: async (text) => toB64url(new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, utf8(text)))) };
}

const post = (app: Hono, url: string, body: unknown, token?: string) =>
  app.request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const get = (app: Hono, url: string, token: string) => app.request(url, { headers: { authorization: `Bearer ${token}` } });

/** A key sign-in as the desktop makes it: a challenge, the signature over the nonce bound to `origin`. */
async function signIn(app: Hono, c: Computer, extra: Record<string, unknown> = {}, origin = ORIGIN) {
  const { challenge } = (await (await post(app, '/v1/identity/challenge', {})).json()) as { challenge: string };
  const signature = await c.sign(keySignInText(await boundNonce(challenge, origin)));
  const res = await post(app, '/v1/session', { key: { publicKey: c.publicKey, signature }, challenge, deviceName: 'Laptop', ...(c.lastSession ? { lastSession: c.lastSession } : {}), ...extra });
  const body = (await res.json()) as Record<string, any>;
  if (res.status === 201) c.lastSession = body.sessionId;
  return { status: res.status, body };
}
const count = async (table: string) => (await db.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))[0]!.n;
const randomValue = () => toB64url(crypto.getRandomValues(new Uint8Array(32)));

/** A creator who made a group and an invitation to it: the group's identifier and the invitation's secret. */
async function groupWithInvitation(app: Hono) {
  const owner = await computer();
  const made = await signIn(app, owner, { reason: { creatorCode: CREATOR_CODE }, name: 'Organiser' });
  expect(made.status).toBe(201);
  const ws = (await (await post(app, '/v1/workspaces', { name: 'Reading group', commitment: await commitmentOf(sha256, randomValue()) }, made.body.accessToken)).json()) as { workspaceId: string };
  const inv = (await (await post(app, `/v1/workspaces/${ws.workspaceId}/invitations`, { role: 'researcher', days: 7 }, made.body.accessToken)).json()) as { secret: string };
  return { owner, token: made.body.accessToken as string, workspaceId: ws.workspaceId, secret: inv.secret };
}

beforeAll(async () => {
  keys = (await generateKeys()).keys;
});
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-keys-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  dbs.push(db);
  offsetMs = 0;
});
afterEach(() => {
  for (const d of dbs.splice(0)) d.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the settings of sign-in by key (ADR 0052 §3, §6)', () => {
  const base = { RB_SERVER_PUBLIC_ORIGIN: ORIGIN };
  it('RB_SIGN_IN: key, provider, both; contradictions refuse to start', async () => {
    expect(readSettings({ ...base, RB_SIGN_IN: 'key' }, () => {}).signIn).toEqual({ provider: false, key: true });
    expect(() => readSettings({ ...base, RB_SIGN_IN: 'provider' }, () => {})).toThrow(/RB_SERVER_OIDC_ISSUER/);
    expect(() => readSettings({ ...base, RB_SIGN_IN: 'keys' }, () => {})).toThrow(/provider, key, or provider,key/);
    expect(() => readSettings({ ...base, RB_SIGN_IN: 'key,key' }, () => {})).toThrow(/provider, key/);
    expect(() => readSettings({ ...base, RB_SIGN_IN: 'key', RB_WORKSPACE_CREATORS: '*' }, () => {})).toThrow(/creator’s code/);
    expect(readSettings(base, () => {}).signIn).toEqual({ provider: false, key: false });
  });
  it('the codes are hashes of the right form, and only with sign-in by key', async () => {
    const hash = await codeHash(sha256, CREATOR_CODE);
    expect(readSettings({ ...base, RB_SIGN_IN: 'key', RB_CREATOR_CODE: hash }, () => {}).creatorCodeHash).toBe(hash);
    expect(() => readSettings({ ...base, RB_SIGN_IN: 'key', RB_CREATOR_CODE: CREATOR_CODE }, () => {})).toThrow(/RB_CREATOR_CODE/);
    expect(() => readSettings({ ...base, RB_CREATOR_CODE: hash }, () => {})).toThrow(/RB_SIGN_IN/);
    expect(readSettings({ ...base, RB_SIGN_IN: 'key', RB_OWNER_RECOVERY: `${hash}:${'w'.repeat(22)}` }, () => {}).ownerRecovery).toEqual({ hash, workspaceId: 'w'.repeat(22) });
    expect(() => readSettings({ ...base, RB_SIGN_IN: 'key', RB_OWNER_RECOVERY: hash }, () => {})).toThrow(/RB_OWNER_RECOVERY/);
  });
  it('a move copies the key accounts, the codes’ use and the check values (ADR52R-09)', () => {
    expect(COPIED).toEqual(expect.arrayContaining(['account_key', 'code_use', 'member_check']));
    expect(COPIED.indexOf('account_key')).toBeGreaterThan(COPIED.indexOf('account'));
  });
});

describe('sign-in by key (ADR 0052 §1)', () => {
  it('the server says how people sign in, and proves its key for its own address (ADR52R-04)', async () => {
    const app = await server();
    expect(await (await app.request('/v1/identity/ways')).json()).toEqual({ providers: [], signIn: ['key'] });
    // rc.2 desktops read the old address: a refusal they show, not a list they would not understand (ADR52S-06).
    const old = await app.request('/v1/identity/providers');
    expect([old.status, ((await old.json()) as { code: string }).code]).toEqual([409, 'key-sign-in']);
    const value = randomValue();
    const proof = (await (await post(app, '/v1/identity/prove', { value })).json()) as { origin: string; signature: string };
    expect(proof.origin).toBe(ORIGIN);
    expect(await verify(keys.publicKey, serverProofText(ORIGIN, value), proof.signature)).toBe(true);
    // A relaying server at another address cannot pass it off as its own.
    expect(await verify(keys.publicKey, serverProofText('https://other.example.org', value), proof.signature)).toBe(false);
    expect((await post(app, '/v1/identity/prove', { value: 'short' })).status).toBe(400);
  });

  it('a key without an account and without a reason is refused, and nothing is written but the audit', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const r = await signIn(app, await computer());
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('reason-needed');
    for (const t of ['account', 'account_key', 'device', 'session', 'token']) expect(await count(t), t).toBe(0);
  });

  it('a signature for another address, or a challenge used twice, is refused', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const c = await computer();
    expect((await signIn(app, c, { reason: { creatorCode: CREATOR_CODE }, name: 'A' }, 'https://other.example.org')).status).toBe(401);
    const { challenge } = (await (await post(app, '/v1/identity/challenge', {})).json()) as { challenge: string };
    const signature = await c.sign(keySignInText(await boundNonce(challenge, ORIGIN)));
    const body = { key: { publicKey: c.publicKey, signature }, challenge, deviceName: 'Laptop', reason: { creatorCode: CREATOR_CODE }, name: 'A' };
    expect((await post(app, '/v1/session', body)).status).toBe(201);
    expect((await post(app, '/v1/session', body)).status).toBe(401);
    // A provider's sign-in on a server without a provider says so.
    expect((await post(app, '/v1/session', { idToken: 'x', challenge, deviceName: 'L' })).status).toBe(503);
  });

  it('the creator’s code: wrong is refused; right makes the account a creator; once; and only under the hash configured now', async () => {
    const hash = await codeHash(sha256, CREATOR_CODE);
    let app = await server({ creatorCodeHash: hash });
    const a = await computer();
    const wrong = await signIn(app, a, { reason: { creatorCode: 'x'.repeat(43) }, name: 'Organiser' });
    expect([wrong.status, wrong.body.code]).toEqual([403, 'wrong-code']);
    expect(await count('account')).toBe(0);
    const ok = await signIn(app, a, { reason: { creatorCode: CREATOR_CODE }, name: 'Organiser' });
    expect(ok.status).toBe(201);
    expect(ok.body.creator).toBe(true);
    expect((await post(app, '/v1/workspaces', { name: 'Group' }, ok.body.accessToken)).status).toBe(400); // no commitment
    expect((await post(app, '/v1/workspaces', { name: 'Group', commitment: await commitmentOf(sha256, randomValue()) }, ok.body.accessToken)).status).toBe(201);
    // The same account again, as after a lost answer: done.
    expect((await signIn(app, a, { reason: { creatorCode: CREATOR_CODE } })).body.creator).toBe(true);
    // Another computer with the same code: refused, and no account made for it.
    const b = await computer();
    const other = await signIn(app, b, { reason: { creatorCode: CREATOR_CODE }, name: 'Someone' });
    expect([other.status, other.body.code]).toEqual([403, 'used-elsewhere']);
    expect(await count('account')).toBe(1);
    // A new secret ends the earlier creator's right.
    app = await server({ creatorCodeHash: await codeHash(sha256, 'n'.repeat(43)) });
    const later = await signIn(app, a);
    expect(later.body.creator).toBeUndefined();
    expect((await post(app, '/v1/workspaces', { name: 'Another', commitment: await commitmentOf(sha256, randomValue()) }, later.body.accessToken)).status).toBe(403);
    // The creator presents the new code, as an existing account (ADR52S-03), and may create again.
    const renewed = await signIn(app, a, { reason: { creatorCode: 'n'.repeat(43) } });
    expect(renewed.body.creator).toBe(true);
    expect((await post(app, '/v1/workspaces', { name: 'Another', commitment: await commitmentOf(sha256, randomValue()) }, renewed.body.accessToken)).status).toBe(201);
  });

  it('every workspace route, from the route table, answers a pending key account as for a group that does not exist; only its own reveal is taken (ADR 0052 row 2, review R4-W5S2-07)', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    const j = await signIn(app, await computer(), { reason: { invitation: g.secret, commitment: await commitmentOf(sha256, randomValue()) }, name: 'Ben' });
    expect(j.body.joined.status).toBe('pending');
    const owner = ((await (await get(app, `/v1/workspaces/${g.workspaceId}/members`, g.token)).json()) as { members: { id: string; role: string }[] }).members.find((m) => m.role === 'owner')!.id;
    const own = j.body.joined.memberId as string;
    // Every route under a group, as the application registered it; each parameter filled with a real or well-formed value.
    const routes = [...new Map(app.routes.filter((r) => r.path.startsWith('/v1/workspaces/:') && r.method !== 'ALL').map((r) => [`${r.method} ${r.path}`, r])).values()];
    expect(routes.length).toBeGreaterThan(20);
    const ask = async (r: { method: string; path: string }, ws: string) => {
      const at = r.path.replace(/:(\w+)/g, (_m, name: string) => (name === 'ws' ? ws : name === 'm' ? owner : name === 'n' ? '0' : 'A'.repeat(22)));
      const res = await app.request(at, { method: r.method, headers: { authorization: `Bearer ${j.body.accessToken}`, 'content-type': 'application/json' }, ...(r.method === 'GET' || r.method === 'HEAD' ? {} : { body: '{}' }) });
      return { status: res.status, body: await res.text() };
    };
    const told: string[] = [];
    let notFound = 0;
    for (const r of routes) {
      const mine = await ask(r, g.workspaceId);
      // Nothing to tell the group from one that does not exist: “not found”, or a request refused as malformed (400)
      // before any group is looked at, word for word the same for both.
      const none = await ask(r, 'Z'.repeat(22));
      if (![400, 404].includes(mine.status) || mine.status !== none.status || mine.body !== none.body) told.push(`${r.method} ${r.path}: ${mine.status} ${mine.body.slice(0, 80)} / ${none.status}`);
      if (mine.status === 404) notFound++;
    }
    expect(told).toEqual([]);
    expect(notFound).toBeGreaterThan(10);
    // Its own membership's reveal is the one thing it may send there: a wrong value is refused, not “not found”.
    expect((await post(app, `/v1/workspaces/${g.workspaceId}/members/${own}/reveal`, { value: randomValue() }, j.body.accessToken)).status).toBe(409);
  });

  it('joining with an invitation: pending, then approved only with the check code the computer shows (ADR52R-01)', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    const joiner = await computer();
    const value = randomValue();
    const commitment = await commitmentOf(sha256, value);
    expect((await signIn(app, joiner, { reason: { invitation: g.secret, commitment } })).status).toBe(400); // no name
    const j = await signIn(app, joiner, { reason: { invitation: g.secret, commitment }, name: 'Ada' });
    expect(j.status).toBe(201);
    expect(j.body.joined).toMatchObject({ workspaceId: g.workspaceId, status: 'pending' });
    const memberId = j.body.joined.memberId as string;
    // A pending member reads nothing.
    expect((await get(app, `/v1/workspaces/${g.workspaceId}/members`, j.body.accessToken)).status).toBe(404);
    const listed = (await (await get(app, `/v1/workspaces/${g.workspaceId}/members`, g.token)).json()) as { members: Record<string, unknown>[] };
    const pending = listed.members.find((m) => m.id === memberId);
    expect(pending).toMatchObject({ name: 'Ada', kind: 'key', status: 'pending', checkReady: false, email: null });
    const approve = (code?: string) => app.request(`/v1/workspaces/${g.workspaceId}/members/${memberId}/approve`, { method: 'POST', headers: { authorization: `Bearer ${g.token}`, 'content-type': 'application/json' }, body: JSON.stringify(code ? { checkCode: code } : {}) });
    expect((await approve('0000-0000-0000-0000')).status).toBe(409); // not ready: the value has not come
    // The value must be the one committed to; it is taken once.
    expect((await post(app, `/v1/workspaces/${g.workspaceId}/members/${memberId}/reveal`, { value: randomValue() }, j.body.accessToken)).status).toBe(409);
    expect((await post(app, `/v1/workspaces/${g.workspaceId}/members/${memberId}/reveal`, { value }, g.token)).status).toBe(404); // not the member's own computer
    expect((await post(app, `/v1/workspaces/${g.workspaceId}/members/${memberId}/reveal`, { value }, j.body.accessToken)).status).toBe(204);
    expect((await post(app, `/v1/workspaces/${g.workspaceId}/members/${memberId}/reveal`, { value }, j.body.accessToken)).status).toBe(204);
    const code = await checkCode(sha256, { origin: ORIGIN, workspaceId: g.workspaceId, memberId, publicKey: joiner.publicKey, value });
    expect((await approve()).status).toBe(403);
    const off = code.replace(/\d$/, (d) => String((Number(d) + 1) % 10));
    expect((await approve(off)).status).toBe(403);
    expect((await approve(code.replace(/-/g, ' '))).status).toBe(204);
    expect((await get(app, `/v1/workspaces/${g.workspaceId}/members`, j.body.accessToken)).status).toBe(200);
  });

  it('the same join again is answered as done, with the same member (ADR52R-07); another key with a used invitation is refused', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    const joiner = await computer();
    const reason = { invitation: g.secret, commitment: await commitmentOf(sha256, randomValue()) };
    const first = await signIn(app, joiner, { reason, name: 'Ada' });
    const again = await signIn(app, joiner, { reason, name: 'Ada' });
    expect(again.status).toBe(201);
    expect(again.body.joined).toEqual(first.body.joined);
    const late = await signIn(app, await computer(), { reason, name: 'Eve' });
    expect([late.status, late.body.code]).toEqual([403, 'used']);
    expect(await count('workspace_member')).toBe(2);
    // An account that exists, presenting a code another account used: refused, not answered as done.
    const taken = await signIn(app, joiner, { reason: { creatorCode: CREATOR_CODE } });
    expect([taken.status, taken.body.code]).toEqual([403, 'used-elsewhere']);
    expect(await db.all("SELECT 1 FROM code_use WHERE kind = 'creator'")).toHaveLength(1);
  });

  it('a key account joins a second group of the same server signed in, with a commitment; without one it is refused', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    const ws2 = (await (await post(app, '/v1/workspaces', { name: 'Second', commitment: await commitmentOf(sha256, randomValue()) }, g.token)).json()) as { workspaceId: string };
    const inv2 = (await (await post(app, `/v1/workspaces/${ws2.workspaceId}/invitations`, { role: 'viewer', days: 1 }, g.token)).json()) as { secret: string };
    const joiner = await computer();
    const j = await signIn(app, joiner, { reason: { invitation: g.secret, commitment: await commitmentOf(sha256, randomValue()) }, name: 'Ada' });
    expect((await post(app, '/v1/invitations/redeem', { secret: inv2.secret }, j.body.accessToken)).status).toBe(400);
    // A key account gives its name for each membership (review W5S1-08).
    expect((await post(app, '/v1/invitations/redeem', { secret: inv2.secret, commitment: await commitmentOf(sha256, randomValue()) }, j.body.accessToken)).status).toBe(400);
    const r = await post(app, '/v1/invitations/redeem', { secret: inv2.secret, commitment: await commitmentOf(sha256, randomValue()), name: 'Ada' }, j.body.accessToken);
    expect(r.status).toBe(200);
    // The creator's two groups and the joiner's two memberships each have one.
    expect(await count('member_check')).toBe(4);
    // An invitation from an existing account goes through the redeeming route; the sign-in says which way (ADR52S-03).
    const inv3 = (await (await post(app, `/v1/workspaces/${ws2.workspaceId}/invitations`, { role: 'viewer', days: 1 }, g.token)).json()) as { secret: string };
    const wrongWay = await signIn(app, joiner, { reason: { invitation: inv3.secret, commitment: await commitmentOf(sha256, randomValue()) } });
    expect([wrongWay.status, wrongWay.body.code]).toEqual([409, 'account-exists']);
  });

  it('one session for each key: a retry is quiet; another computer’s sign-in is told to both (ADR52R-05, ADR52S-01)', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const a = await computer();
    const first = await signIn(app, a, { reason: { creatorCode: CREATOR_CODE }, name: 'Organiser' });
    // A lost answer: the computer did not learn its new session and names the one before; within the minute, unused: quiet.
    const before = a.lastSession;
    const lost = await signIn(app, a);
    a.lastSession = before;
    const retried = await signIn(app, a);
    expect(retried.body.usedElsewhere).toBeUndefined();
    expect(((await (await post(app, '/v1/session/refresh', { refreshToken: lost.body.refreshToken })).json()) as { code: string }).code).toBe('session-ended');
    expect(((await (await post(app, '/v1/session/refresh', { refreshToken: first.body.refreshToken })).json()) as { code: string }).code).toBe('session-ended');
    // A copy of the key file, with the session identifier beside it, names the latest session: quiet for the copy …
    const copy: Computer = { publicKey: a.publicKey, sign: a.sign, lastSession: a.lastSession! };
    const copied = await signIn(app, copy);
    expect(copied.body.usedElsewhere).toBeUndefined();
    await get(app, '/v1/me', copied.body.accessToken);
    // … but this computer's next sign-in names a session that is no longer the latest, and is told (ADR52S-01).
    const back = await signIn(app, a);
    expect(back.body.usedElsewhere).toMatchObject({ deviceName: 'Laptop' });
    // And the copy's ended session is told at its refresh, after a cleanup, which keeps its tokens.
    await post(app, '/v1/identity/challenge', {});
    const r2 = await post(app, '/v1/session/refresh', { refreshToken: copied.body.refreshToken });
    expect(r2.status).toBe(401);
    expect((await r2.json()) as object).toMatchObject({ code: 'key-used-elsewhere', message: expect.stringMatching(/another computer/) });
    expect(await count('device')).toBe(1);
    expect(await db.all("SELECT 1 FROM audit WHERE action = 'key-used-elsewhere'")).toHaveLength(1);
  });

  it('a session used once, then a retry naming the one before: told, not quiet (ADR52S-01)', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const a = await computer();
    await signIn(app, a, { reason: { creatorCode: CREATOR_CODE }, name: 'Organiser' });
    const before = a.lastSession;
    const used = await signIn(app, a);
    expect((await get(app, '/v1/me', used.body.accessToken)).status).toBe(200);
    a.lastSession = before;
    expect((await signIn(app, a)).body.usedElsewhere).toBeDefined();
  });

  it('a session never used is a lost answer, however old: quiet (review W5S1-03)', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const a = await computer();
    await signIn(app, a, { reason: { creatorCode: CREATOR_CODE }, name: 'Organiser' });
    const before = a.lastSession;
    await signIn(app, a);
    offsetMs += 3_600_000;
    a.lastSession = before;
    expect((await signIn(app, a)).body.usedElsewhere).toBeUndefined();
  });

  it('a copy that signed in, made one request and signed out is told at this computer’s next sign-in (review W5S1-03)', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const a = await computer();
    await signIn(app, a, { reason: { creatorCode: CREATOR_CODE }, name: 'Organiser' });
    const copy: Computer = { publicKey: a.publicKey, sign: a.sign, lastSession: a.lastSession! };
    const c = await signIn(app, copy, { deviceName: 'Copy' });
    expect((await get(app, '/v1/me', c.body.accessToken)).status).toBe(200);
    expect((await post(app, '/v1/session/end', {}, c.body.accessToken)).status).toBe(204);
    expect(await db.all('SELECT 1 FROM session WHERE ended_at IS NULL')).toHaveLength(0);
    const back = await signIn(app, a);
    expect(back.body.usedElsewhere).toMatchObject({ deviceName: 'Copy' });
    // Told once: the next sign-in names the session it was just given.
    expect((await signIn(app, a)).body.usedElsewhere).toBeUndefined();
    // A computer that lost the file beside its key names nothing, and is told nothing (said in ADR 0052).
    expect((await signIn(app, { publicKey: a.publicKey, sign: a.sign })).body.usedElsewhere).toBeUndefined();
  });

  it('two sign-ins of one key at once leave one open session; the other decides again (review W5S1-03)', async () => {
    const app0 = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const a = await computer();
    await signIn(app0, a, { reason: { creatorCode: CREATOR_CODE }, name: 'Organiser' });
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE), db: heldWrites(db, /INSERT INTO session/) });
    const copy: Computer = { publicKey: a.publicKey, sign: a.sign, lastSession: a.lastSession! };
    const [x, y] = await Promise.all([signIn(app, a), signIn(app, copy, { deviceName: 'Copy' })]);
    expect([x.status, y.status]).toEqual([201, 201]);
    expect(await db.all('SELECT id FROM session WHERE ended_at IS NULL')).toEqual([{ id: (await db.all<{ last_session: string }>('SELECT last_session FROM account_key'))[0]!.last_session }]);
    expect(await count('device')).toBe(1);
  });

  it('a key account cannot revoke its device; signing out and in again keeps one device, in use (ADR52S-04)', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const a = await computer();
    const s1 = await signIn(app, a, { reason: { creatorCode: CREATOR_CODE }, name: 'Organiser' });
    const refused = await post(app, `/v1/devices/${s1.body.deviceId}/revoke`, {}, s1.body.accessToken);
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([403, 'key-account']);
    expect(await db.all('SELECT 1 FROM device WHERE revoked_at IS NOT NULL')).toHaveLength(0);
    expect((await post(app, '/v1/session/end', {}, s1.body.accessToken)).status).toBe(204);
    const s2 = await signIn(app, a);
    const me = (await (await get(app, '/v1/me', s2.body.accessToken)).json()) as { devices: { signedOutAt: string | null }[] };
    expect(me.devices).toHaveLength(1);
    expect(me.devices[0]!.signedOutAt).toBeNull();
    // A revoked row all the same (an older server's, a restored ledger's): this key opens nothing, and is told so.
    await db.run('UPDATE device SET revoked_at = ?', [now()]);
    const r = await signIn(app, a);
    expect([r.status, r.body.code]).toEqual([403, 'device-revoked']);
  });

  it('an existing member presenting the recovery code becomes owner of that group only (ADR52S-03)', async () => {
    let app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    const other = (await (await post(app, '/v1/workspaces', { name: 'Other', commitment: await commitmentOf(sha256, randomValue()) }, g.token)).json()) as { workspaceId: string };
    const otherInv = (await (await post(app, `/v1/workspaces/${other.workspaceId}/invitations`, { role: 'viewer', days: 1 }, g.token)).json()) as { secret: string };
    const member = await computer();
    const j = await signIn(app, member, { reason: { invitation: g.secret, commitment: await commitmentOf(sha256, randomValue()) }, name: 'Ada' });
    expect((await post(app, '/v1/invitations/redeem', { secret: otherInv.secret, commitment: await commitmentOf(sha256, randomValue()), name: 'Ada' }, j.body.accessToken)).status).toBe(200);
    app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE), ownerRecovery: { hash: await codeHash(sha256, RECOVERY_CODE), workspaceId: g.workspaceId } });
    const r = await signIn(app, member, { reason: { recoveryCode: RECOVERY_CODE, commitment: await commitmentOf(sha256, randomValue()) } });
    expect(r.body.owner.memberId).toBe(j.body.joined.memberId);
    const roles = await db.all<{ workspace_id: string; role: string; status: string }>('SELECT workspace_id, role, status FROM workspace_member m JOIN account_key k ON k.account_id = m.account_id WHERE k.public_key = ?', [member.publicKey]);
    expect(roles.find((x) => x.workspace_id === g.workspaceId)).toMatchObject({ role: 'owner', status: 'active' });
    expect(roles.find((x) => x.workspace_id === other.workspaceId)).toMatchObject({ role: 'viewer', status: 'pending' });
  });

  it('a repeat of the join with another commitment changes nothing; the second value is refused (ADR52S-02)', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    const joiner = await computer();
    const v1 = randomValue();
    const v2 = randomValue();
    const j = await signIn(app, joiner, { reason: { invitation: g.secret, commitment: await commitmentOf(sha256, v1) }, name: 'Ada' });
    const again = await signIn(app, joiner, { reason: { invitation: g.secret, commitment: await commitmentOf(sha256, v2) }, name: 'Ada' });
    expect(again.body.joined.memberId).toBe(j.body.joined.memberId);
    const reveal = (v: string) => post(app, `/v1/workspaces/${g.workspaceId}/members/${j.body.joined.memberId}/reveal`, { value: v }, again.body.accessToken);
    expect((await reveal(v2)).status).toBe(409);
    expect((await reveal(v1)).status).toBe(204);
  });

  it('a recovered owner who is then demoted or removed stays so: the code is used (review W5S1-01)', async () => {
    let app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE), ownerRecovery: { hash: await codeHash(sha256, RECOVERY_CODE), workspaceId: g.workspaceId } });
    const rescuer = await computer();
    const recover = async () => ({ recoveryCode: RECOVERY_CODE, commitment: await commitmentOf(sha256, randomValue()) });
    const r = await signIn(app, rescuer, { reason: await recover(), name: 'New owner' });
    const memberId = r.body.owner.memberId as string;
    // The lost answer's repeat: the same member, nothing written.
    expect((await signIn(app, rescuer, { reason: await recover() })).body.owner.memberId).toBe(memberId);
    expect(await db.all("SELECT 1 FROM audit WHERE action = 'owner-recovery'")).toHaveLength(1);
    // The other owner demotes it; presenting the code again changes nothing.
    expect((await post(app, `/v1/workspaces/${g.workspaceId}/members/${memberId}/role`, { role: 'viewer' }, (await signIn(app, g.owner)).body.accessToken)).status).toBe(204);
    const demoted = await signIn(app, rescuer, { reason: await recover() });
    expect([demoted.status, demoted.body.code]).toEqual([403, 'used']);
    expect(await db.all('SELECT role FROM workspace_member WHERE id = ?', [memberId])).toEqual([{ role: 'viewer' }]);
    // Removed: no new membership either.
    expect((await post(app, `/v1/workspaces/${g.workspaceId}/members/${memberId}/remove`, {}, (await signIn(app, g.owner)).body.accessToken)).status).toBe(200);
    expect((await signIn(app, rescuer, { reason: await recover() })).body.code).toBe('used');
    expect(await db.all("SELECT status FROM workspace_member m JOIN account a ON a.id = m.account_id WHERE a.name = 'New owner'")).toEqual([{ status: 'removed' }]);
    expect(await db.all("SELECT 1 FROM audit WHERE action = 'owner-recovery'")).toHaveLength(1);
  });

  it('two existing accounts presenting the recovery code at once: one becomes owner, the other is refused (review W5S1-01)', async () => {
    let app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    const inv2 = (await (await post(app, `/v1/workspaces/${g.workspaceId}/invitations`, { role: 'viewer', days: 1 }, g.token)).json()) as { secret: string };
    const [p, q] = [await computer(), await computer()];
    await signIn(app, p, { reason: { invitation: g.secret, commitment: await commitmentOf(sha256, randomValue()) }, name: 'P' });
    await signIn(app, q, { reason: { invitation: inv2.secret, commitment: await commitmentOf(sha256, randomValue()) }, name: 'Q' });
    app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE), ownerRecovery: { hash: await codeHash(sha256, RECOVERY_CODE), workspaceId: g.workspaceId }, db: heldWrites(db, /INSERT OR IGNORE INTO code_use/) });
    const recover = async () => ({ recoveryCode: RECOVERY_CODE, commitment: await commitmentOf(sha256, randomValue()) });
    const [x, y] = await Promise.all([signIn(app, p, { reason: await recover() }), signIn(app, q, { reason: await recover() })]);
    expect([x.status, y.status].sort()).toEqual([201, 403]);
    const lost = x.status === 403 ? x : y;
    expect(lost.body.code).toBe('used-elsewhere');
    expect(await db.all("SELECT COUNT(*) AS n FROM workspace_member WHERE workspace_id = ? AND role = 'owner' AND status = 'active'", [g.workspaceId])).toEqual([{ n: 2 }]);
    expect(await db.all("SELECT 1 FROM audit WHERE action = 'owner-recovery'")).toHaveLength(1);
  });

  it('the same account presenting the recovery code twice at once: owner once, both answered (review W5S1-01, W5S1-09)', async () => {
    let app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    const p = await computer();
    await signIn(app, p, { reason: { invitation: g.secret, commitment: await commitmentOf(sha256, randomValue()) }, name: 'P' });
    // One clock for both, so that the use of the code is recorded at the same moment by each.
    const at = new Date(Date.now() + 1_000).toISOString();
    app = await server({ ownerRecovery: { hash: await codeHash(sha256, RECOVERY_CODE), workspaceId: g.workspaceId }, db: heldWrites(db, /INSERT OR IGNORE INTO code_use/), now: () => at });
    const recover = async () => ({ recoveryCode: RECOVERY_CODE, commitment: await commitmentOf(sha256, randomValue()) });
    const [x, y] = await Promise.all([signIn(app, p, { reason: await recover() }), signIn(app, { ...p }, { reason: await recover() })]);
    expect([x.status, y.status]).toEqual([201, 201]);
    expect(x.body.owner).toEqual(y.body.owner);
    expect(await db.all("SELECT 1 FROM audit WHERE action = 'owner-recovery'")).toHaveLength(1);
    expect(await db.all('SELECT 1 FROM session s JOIN account_key k ON k.account_id = s.account_id WHERE k.public_key = ? AND s.ended_at IS NULL', [p.publicKey])).toHaveLength(1);
  });

  it('owner recovery: a new key becomes an owner of the one group named; once; another computer is refused (ADR52R-03)', async () => {
    let app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE), ownerRecovery: { hash: await codeHash(sha256, RECOVERY_CODE), workspaceId: g.workspaceId } });
    const rescuer = await computer();
    const wrong = await signIn(app, rescuer, { reason: { recoveryCode: 'x'.repeat(43), commitment: await commitmentOf(sha256, randomValue()) }, name: 'New owner' });
    expect(wrong.body.code).toBe('wrong-code');
    const recover = async () => ({ recoveryCode: RECOVERY_CODE, commitment: await commitmentOf(sha256, randomValue()) });
    expect((await signIn(app, rescuer, { reason: { recoveryCode: RECOVERY_CODE }, name: 'New owner' })).status).toBe(400); // no commitment
    expect((await signIn(app, rescuer, { reason: { recoveryCode: RECOVERY_CODE, commitment: 'short' }, name: 'New owner' })).status).toBe(400);
    expect(await count('code_use')).toBe(1);
    const r = await signIn(app, rescuer, { reason: await recover(), name: 'New owner' });
    expect(r.status).toBe(201);
    expect(r.body.owner.workspaceId).toBe(g.workspaceId);
    const { members: list } = (await (await get(app, `/v1/workspaces/${g.workspaceId}/members`, r.body.accessToken)).json()) as { members: { role: string; status: string }[] };
    expect(list.filter((m) => m.role === 'owner' && m.status === 'active')).toHaveLength(2);
    expect((await signIn(app, rescuer, { reason: await recover() })).body.owner.memberId).toBe(r.body.owner.memberId);
    const other = await signIn(app, await computer(), { reason: await recover(), name: 'Eve' });
    expect(await db.all('SELECT 1 FROM member_check WHERE member_id = ?', [r.body.owner.memberId])).toHaveLength(1);
    expect([other.status, other.body.code]).toEqual([403, 'used-elsewhere']);
    expect(await db.all("SELECT 1 FROM audit WHERE action = 'owner-recovery'")).toHaveLength(1);
  });
});

describe('what review W5S1 asked of the server', () => {
  it('two new keys with one invitation, or one creator’s code, at once: one account, the other refused, nothing else written (W5S1-04)', async () => {
    const app0 = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app0);
    let app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE), db: heldWrites(db, /UPDATE invitation SET consumed_at/) });
    const before = [await count('account'), await count('device'), await count('workspace_member')];
    const join = async () => signIn(app, await computer(), { reason: { invitation: g.secret, commitment: await commitmentOf(sha256, randomValue()) }, name: 'Racer' });
    const [x, y] = await Promise.all([join(), join()]);
    expect([x.status, y.status].sort()).toEqual([201, 403]);
    expect([await count('account'), await count('device'), await count('workspace_member')]).toEqual(before.map((n) => n + 1));
    // The creator's code, on a server where it is not used yet.
    db = new SqliteDb(path.join(dir, 'second.sqlite'));
    dbs.push(db);
    app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE), db: heldWrites(db, /INSERT INTO account/) });
    const make = async () => signIn(app, await computer(), { reason: { creatorCode: CREATOR_CODE }, name: 'Creator' });
    const [m, n] = await Promise.all([make(), make()]);
    expect([m.status, n.status].sort()).toEqual([201, 403]);
    expect([await count('account'), await count('account_key'), await count('device'), await count('code_use')]).toEqual([1, 1, 1, 1]);
  });

  it('one key with two reasons at once: one account, both answered, no error (W5S1-09)', async () => {
    const app0 = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app0);
    const app = await server({ ownerRecovery: { hash: await codeHash(sha256, RECOVERY_CODE), workspaceId: g.workspaceId }, db: heldWrites(db, /INSERT INTO account \(/) });
    const k = await computer();
    const [x, y] = await Promise.all([
      signIn(app, k, { reason: { invitation: g.secret, commitment: await commitmentOf(sha256, randomValue()) }, name: 'Twice' }),
      signIn(app, { ...k, lastSession: undefined }, { reason: { recoveryCode: RECOVERY_CODE, commitment: await commitmentOf(sha256, randomValue()) }, name: 'Twice' }),
    ]);
    expect([x.status, y.status].every((s) => s === 201 || s === 403 || s === 409)).toBe(true);
    expect([x.status, y.status]).toContain(201);
    expect(await db.all("SELECT COUNT(*) AS n FROM account WHERE name = 'Twice'")).toEqual([{ n: 1 }]);
  });

  it('a key sent in another base64url text of the same bytes is the same account (W5S1-09)', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const a = await computer();
    await signIn(app, a, { reason: { creatorCode: CREATOR_CODE }, name: 'Organiser' });
    // The last character carries four unused bits: another text of the same 32 bytes.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(a.publicKey.at(-1)!);
    const other = a.publicKey.slice(0, -1) + alphabet[(last & ~3) | ((last + 1) & 3)];
    expect(other).not.toBe(a.publicKey);
    const r = await signIn(app, { ...a, publicKey: other });
    expect(r.status).toBe(201);
    expect([await count('account'), await count('account_key')]).toEqual([1, 1]);
    // A joiner whose first sign-in sent another text is approved with the code its computer makes from the canonical one.
    const ws = (await (await post(app, '/v1/workspaces', { name: 'Lab', commitment: await commitmentOf(sha256, randomValue()) }, r.body.accessToken)).json()) as { workspaceId: string };
    const { secret } = (await (await post(app, `/v1/workspaces/${ws.workspaceId}/invitations`, { role: 'viewer', days: 1 }, r.body.accessToken)).json()) as { secret: string };
    const b = await computer();
    const bl = alphabet.indexOf(b.publicKey.at(-1)!);
    const bOther = b.publicKey.slice(0, -1) + alphabet[(bl & ~3) | ((bl + 1) & 3)];
    const v = randomValue();
    const j = await signIn(app, { ...b, publicKey: bOther }, { reason: { invitation: secret, commitment: await commitmentOf(sha256, v) }, name: 'Ben' });
    expect((await post(app, `/v1/workspaces/${ws.workspaceId}/members/${j.body.joined.memberId}/reveal`, { value: v }, j.body.accessToken)).status).toBe(204);
    const code = await checkCode(sha256, { origin: ORIGIN, workspaceId: ws.workspaceId, memberId: j.body.joined.memberId, publicKey: b.publicKey, value: v });
    expect((await post(app, `/v1/workspaces/${ws.workspaceId}/members/${j.body.joined.memberId}/approve`, { checkCode: code }, (await signIn(app, a)).body.accessToken)).status).toBe(204);
  });

  it('redeeming the same invitation again is answered as done; the first commitment holds (W5S1-06)', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    const inv2 = (await (await post(app, `/v1/workspaces/${g.workspaceId}/invitations`, { role: 'viewer', days: 1 }, g.token)).json()) as { secret: string };
    const second = (await (await post(app, '/v1/workspaces', { name: 'Second', commitment: await commitmentOf(sha256, randomValue()) }, g.token)).json()) as { workspaceId: string };
    const inv3 = (await (await post(app, `/v1/workspaces/${second.workspaceId}/invitations`, { role: 'viewer', days: 1 }, g.token)).json()) as { secret: string };
    void inv2;
    const k = await computer();
    const j = await signIn(app, k, { reason: { invitation: g.secret, commitment: await commitmentOf(sha256, randomValue()) }, name: 'Ben' });
    const [v1, v2] = [randomValue(), randomValue()];
    const redeem = async (v: string) => (await post(app, '/v1/invitations/redeem', { secret: inv3.secret, commitment: await commitmentOf(sha256, v), name: 'Ben' }, j.body.accessToken)).json() as Promise<{ memberId: string; status: string }>;
    const first = await redeem(v1);
    const again = await redeem(v2);
    expect(again).toEqual(first);
    expect(await db.all('SELECT 1 FROM member_check WHERE member_id = ?', [first.memberId])).toHaveLength(1);
    const reveal = (v: string) => post(app, `/v1/workspaces/${second.workspaceId}/members/${first.memberId}/reveal`, { value: v }, j.body.accessToken);
    expect((await reveal(v2)).status).toBe(409);
    expect((await reveal(v2)).status).toBe(409);
    expect((await reveal(v1)).status).toBe(204);
    // A refused value is recorded once for each member.
    expect(await db.all("SELECT 1 FROM audit WHERE action = 'reveal-check'")).toHaveLength(1);
  });

  it('a key account cannot bind an invitation to an email (W5S1-07)', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    const before = await count('invitation');
    const r = await post(app, `/v1/workspaces/${g.workspaceId}/invitations`, { role: 'viewer', days: 1, email: 'ben@example.org' }, g.token);
    expect(r.status).toBe(400);
    expect(((await r.json()) as { message: string }).message).toMatch(/no email address/);
    expect(await count('invitation')).toBe(before);
  });

  it('the name is the membership’s: given at joining, unchanged by a later sign-in, its own in another group; the approver sees the computer (W5S1-08)', async () => {
    const app = await server({ creatorCodeHash: await codeHash(sha256, CREATOR_CODE) });
    const g = await groupWithInvitation(app);
    const second = (await (await post(app, '/v1/workspaces', { name: 'Second', commitment: await commitmentOf(sha256, randomValue()) }, g.token)).json()) as { workspaceId: string };
    const inv = (await (await post(app, `/v1/workspaces/${second.workspaceId}/invitations`, { role: 'viewer', days: 1 }, g.token)).json()) as { secret: string };
    const k = await computer();
    const j = await signIn(app, k, { reason: { invitation: g.secret, commitment: await commitmentOf(sha256, randomValue()) }, name: 'Ben', deviceName: 'Ben\u202E laptop' });
    // The device name loses its direction character before anyone sees it.
    expect(await db.all('SELECT d.name FROM device d JOIN account_key k ON k.account_id = d.account_id WHERE k.public_key = ?', [k.publicKey])).toEqual([{ name: 'Ben laptop' }]);
    void j;
    const later = await signIn(app, k, { name: 'Mallory' });
    expect((await post(app, '/v1/invitations/redeem', { secret: inv.secret, commitment: await commitmentOf(sha256, randomValue()) }, later.body.accessToken)).status).toBe(400);
    expect((await post(app, '/v1/invitations/redeem', { secret: inv.secret, commitment: await commitmentOf(sha256, randomValue()), name: 'B. in the second' }, later.body.accessToken)).status).toBe(200);
    const names = async (ws: string) => ((await (await get(app, `/v1/workspaces/${ws}/members`, g.token)).json()) as { members: { name: string; device?: string; status: string }[] }).members.filter((m) => m.status === 'pending');
    // The device keeps the name of its first sign-in: a later one, from a copy of the key perhaps, does not rename it (R4-W5S2-08).
    expect(await names(g.workspaceId)).toMatchObject([{ name: 'Ben', device: 'Ben laptop' }]);
    expect(await names(second.workspaceId)).toMatchObject([{ name: 'B. in the second' }]);
  });

  it('a server with no way to sign in says so on the ways route too, naming both ways (W5S1-09)', async () => {
    const opened = await openServer({ db, blobs: new FileBlobs(path.join(dir, 'files')), keys, now, origin: ORIGIN, signIn: { provider: false, key: false } });
    const r = await opened.app.request('/v1/identity/ways');
    expect(r.status).toBe(503);
    expect(((await r.json()) as { message: string }).message).toMatch(/sign-in provider nor sign-in with a computer’s key/);
  });
});
