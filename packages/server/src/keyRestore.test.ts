import type { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { checkCode, codeHash, commitmentOf, fingerprint, keySignInText, toB64url, utf8 } from '@researchbase/domain/keyAccounts';
import { openServer } from './bootstrap';
import { sha256 } from './keySignIn';
import { adminCommand, backup, createBackupKey, DATA, restore } from './node/admin';
import { FileBlobs } from './node/fileBlobs';
import { FileLedger } from './node/fileLedger';
import { loadOrCreateKeyFile } from './node/keyFile';
import { SqliteDb } from './node/sqliteDb';
import { memoryRateLimiter } from './rateLimit';
import { boundNonce } from './sessions';

/**
 * Key accounts through a backup and a restore (ADR 0052 §3, ADR 0022, review W5S1-02 and W5S1-05): real files, the
 * access ledger and the commands' own functions. Every answer is checked, and none may be an error of the server.
 */
const ORIGIN = 'https://group.example.org';
const CREATOR_CODE = 'c'.repeat(43);
let dir: string;
let data: string;
let key: string;
let db: SqliteDb;
let app: Hono;
const answers: number[] = [];

async function start(folder: string) {
  data = folder;
  fs.mkdirSync(data, { recursive: true });
  db = new SqliteDb(path.join(data, DATA.database));
  const file = new FileLedger(path.join(data, DATA.ledger));
  app = (await openServer({
    db, blobs: new FileBlobs(path.join(data, DATA.files)), keys: await loadOrCreateKeyFile(path.join(data, DATA.key)), now: () => new Date().toISOString(), origin: ORIGIN,
    signIn: { provider: false, key: true }, creatorCodeHash: await codeHash(sha256, CREATOR_CODE),
    limiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    ledger: { read: () => file.read(), write: (t) => file.write(t) },
  })).app;
}
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-key-restore-'));
  key = path.join(dir, 'keys', 'backup-key');
  createBackupKey(key);
  answers.length = 0;
  await start(path.join(dir, 'server'));
});
afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  expect(answers.filter((s) => s >= 500)).toEqual([]);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

interface Person { publicKey: string; sign(t: string): Promise<string>; token?: string; memberId?: string; value?: string }
async function person(): Promise<Person> {
  const pair = (await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
  return {
    publicKey: toB64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
    sign: async (t) => toB64url(new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, utf8(t)))),
  };
}
async function call(method: string, url: string, body?: unknown, token?: string): Promise<{ status: number; body: Record<string, any> }> {
  const r = await app.request(url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  answers.push(r.status);
  return { status: r.status, body: r.status === 204 ? {} : ((await r.json()) as Record<string, any>) };
}
async function signIn(p: Person, extra: Record<string, unknown> = {}) {
  const { challenge } = (await call('POST', '/v1/identity/challenge', {})).body as { challenge: string };
  const r = await call('POST', '/v1/session', { key: { publicKey: p.publicKey, signature: await p.sign(keySignInText(await boundNonce(challenge, ORIGIN))) }, challenge, deviceName: 'Laptop', ...extra });
  if (r.status === 201) p.token = r.body.accessToken;
  return r;
}
const value = () => toB64url(crypto.getRandomValues(new Uint8Array(32)));
/** The organiser's group and an invitation to it. */
async function lab() {
  const ada = await person();
  await signIn(ada, { reason: { creatorCode: CREATOR_CODE }, name: 'Ada' });
  ada.value = value();
  const ws = (await call('POST', '/v1/workspaces', { name: 'Synthetic lab', commitment: await commitmentOf(sha256, ada.value) }, ada.token)).body.workspaceId as string;
  return { ada, ws };
}
/** Someone joins with an invitation and sends their value; `approve`: the organiser approves them with their code. */
async function join(l: { ada: Person; ws: string }, name: string, approve: boolean): Promise<Person> {
  const p = await person();
  const { secret } = (await call('POST', `/v1/workspaces/${l.ws}/invitations`, { role: 'researcher', days: 7 }, l.ada.token)).body as { secret: string };
  p.value = value();
  const j = await signIn(p, { reason: { invitation: secret, commitment: await commitmentOf(sha256, p.value) }, name });
  expect(j.status).toBe(201);
  p.memberId = j.body.joined.memberId;
  expect((await call('POST', `/v1/workspaces/${l.ws}/members/${p.memberId}/reveal`, { value: p.value }, p.token)).status).toBe(204);
  if (approve) expect((await call('POST', `/v1/workspaces/${l.ws}/members/${p.memberId}/approve`, { checkCode: await codeOf(l.ws, p) }, l.ada.token)).status).toBe(204);
  return p;
}
const codeOf = (ws: string, p: Person) => checkCode(sha256, { origin: ORIGIN, workspaceId: ws, memberId: p.memberId!, publicKey: p.publicKey, value: p.value! });
const members = async (ws: string, token: string) => ((await call('GET', `/v1/workspaces/${ws}/members`, undefined, token)).body.members as { id: string; name: string; role: string; status: string }[]);
let copies = 0;
async function bringBack(file: string, o: { ledger: true } | { owners: string[] }) {
  const old = data;
  db.close();
  const into = path.join(dir, `restored-${++copies}`);
  const r = await restore({ file, key, into, serverKey: path.join(old, DATA.key), ...('ledger' in o ? { ledger: path.join(old, DATA.ledger) } : { owners: o.owners }) });
  await start(into);
  return r;
}

describe('key accounts in a backup and a restore (ADR 0052 §3)', () => {
  it('with the ledger: who joined after the backup keeps their key and membership; one still pending is approved only with their code (W5S1-02)', async () => {
    const l = await lab();
    const { file } = await backup({ data, out: path.join(dir, 'backups'), key });
    const ben = await join(l, 'Ben', true);
    const cyd = await join(l, 'Cyd', false);
    // Ada, from before the backup, joins a further group after it: its check row is in the ledger too.
    await bringBack(file, { ledger: true });
    for (const p of [l.ada, ben, cyd]) expect((await signIn(p)).status).toBe(201);
    const list = await members(l.ws, l.ada.token!);
    expect(list.map((m) => [m.name, m.status])).toEqual([['Ada', 'active'], ['Ben', 'active'], ['Cyd', 'pending']]);
    expect((await call('GET', '/v1/workspaces', undefined, ben.token)).body.workspaces).toMatchObject([{ id: l.ws, status: 'active' }]);
    const without = await call('POST', `/v1/workspaces/${l.ws}/members/${cyd.memberId}/approve`, {}, l.ada.token);
    expect([without.status, without.body.code]).toEqual([403, 'check-code']);
    expect((await call('POST', `/v1/workspaces/${l.ws}/members/${cyd.memberId}/approve`, { checkCode: await codeOf(l.ws, cyd) }, l.ada.token)).status).toBe(204);
  });

  it('a restore that lost the key rows finds the accounts by their keys, and approves no one without a code (W5S1-02)', async () => {
    const l = await lab();
    const cyd = await join(l, 'Cyd', false);
    await db.run('DELETE FROM account_key');
    const back = await signIn(cyd);
    expect(back.status).toBe(201);
    expect(await db.all('SELECT 1 FROM account_key')).toHaveLength(1);
    // Ada's key row is written again at her sign-in; until then her member is still a key member to approve with a code.
    await db.run('DELETE FROM account_key WHERE public_key = ?', [cyd.publicKey]);
    const refused = await call('POST', `/v1/workspaces/${l.ws}/members/${cyd.memberId}/approve`, { checkCode: await codeOf(l.ws, cyd) }, l.ada.token);
    expect([refused.status, refused.body.code]).toEqual([409, 'check-not-ready']);
  });

  it('without the ledger, an owner named by their key’s fingerprint is in; the other key owner waits and is approved with their code (W5S1-05)', async () => {
    const l = await lab();
    const ben = await join(l, 'Ben', true);
    expect((await call('POST', `/v1/workspaces/${l.ws}/members/${ben.memberId}/role`, { role: 'owner' }, l.ada.token)).status).toBe(204);
    const { file } = await backup({ data, out: path.join(dir, 'backups'), key });
    const old = data;
    db.close();
    // A fingerprint is compared exactly: changed in case it names nobody.
    const fp = await fingerprint(sha256, l.ada.publicKey);
    await expect(restore({ file, key, into: path.join(dir, 'no'), serverKey: path.join(old, DATA.key), owners: [`key:${fp.toLowerCase() === fp ? fp.toUpperCase() : fp.toLowerCase()}`] })).rejects.toThrow(/an owner of every group/);
    db = new SqliteDb(path.join(old, DATA.database));
    expect(await bringBack(file, { owners: [`key:${fp}`] })).toMatchObject({ toConfirm: 1 });
    for (const p of [l.ada, ben]) expect((await signIn(p)).status).toBe(201);
    expect((await members(l.ws, l.ada.token!)).map((m) => [m.name, m.role, m.status])).toEqual([['Ada', 'owner', 'active'], ['Ben', 'owner', 'pending']]);
    expect((await call('POST', `/v1/workspaces/${l.ws}/members/${ben.memberId}/approve`, { checkCode: '0000-0000-0000-0000' }, l.ada.token)).status).toBe(403);
    expect((await call('POST', `/v1/workspaces/${l.ws}/members/${ben.memberId}/approve`, { checkCode: await codeOf(l.ws, ben) }, l.ada.token)).status).toBe(204);
  });

  it('a restore with a new server key says that no key account comes back, and what to do; with the old key it says nothing of it (review R4-3-08)', async () => {
    const l = await lab();
    await join(l, 'Ben', true);
    const { file } = await backup({ data, out: path.join(dir, 'backups'), key });
    const old = data;
    db.close();
    const fp = await fingerprint(sha256, l.ada.publicKey);
    const base = ['restore', file, '--key', key, '--without-ledger', '--owner', `key:${fp}`];
    const fresh = await adminCommand([...base, '--into', path.join(dir, 'fresh'), '--new-server-key'], {});
    expect(fresh).toMatch(/The server has a new signing key\. 2 accounts joined with a computer's own key, which belongs to the old server key: none of them, owners included, can sign in again\. Before you start it, set RB_OWNER_RECOVERY/);
    expect(fresh).toMatch(/With the old server-key\.json, restore with --server-key instead/);
    expect(fresh).toMatch(/CLOUDFLARE_SETUP\.md says \("When no owner can sign in any more"; on a computer of the group, in server\.env, as SELF_HOSTING\.md adds\)/);
    expect(fresh).not.toMatch(/members add the group again/);
    const kept = await adminCommand([...base, '--into', path.join(dir, 'kept'), '--server-key', path.join(old, DATA.key)], {});
    expect(kept).not.toMatch(/new signing key|joined with a computer's own key/);
    db = new SqliteDb(path.join(old, DATA.database));
  });
});
