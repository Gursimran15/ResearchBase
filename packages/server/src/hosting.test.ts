import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import { forgetAttempts, sharedRateLimiter } from './attempts';
import { adminCommand } from './node/admin';
import { nodeClientKey, proxiedClientKey } from './node/clientKey';
import { SqliteDb } from './node/sqliteDb';
import { migrate } from './schema';
import { readSettings, wholeNumber } from './settings';

// What a hosted server and one behind a web server need beside the routes (ADR 0038, REQ-HOST-01, REQ-HOST-04).
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-hosting-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

describe('attempts counted in the database', () => {
  let db: SqliteDb;
  beforeEach(async () => { db = new SqliteDb(path.join(dir, 's.sqlite')); await migrate(db, () => new Date().toISOString()); });
  afterEach(() => db.close());

  it('the same windows as in memory, shared by every place that asks, each rule and address for itself', async () => {
    const rule = { limit: 3, windowMs: 1000 };
    const [here, there, other] = [sharedRateLimiter(db, 'sign-in', rule), sharedRateLimiter(db, 'sign-in', rule), sharedRateLimiter(db, 'redeem', rule)];
    expect([await here.take('a', 0), await there.take('a', 1), await here.allowed('a', 2), await here.take('a', 2), await there.allowed('a', 3), await there.take('a', 3)]).toEqual([true, true, true, true, false, false]);
    expect([await here.take('b', 3), await other.take('a', 3)]).toEqual([true, true]);
    expect([await here.take('a', 999), await here.allowed('a', 1000), await there.take('a', 1000)]).toEqual([false, true, true]);
  });

  it('a flood writes nothing past the limit, and windows that are over are removed', async () => {
    const limiter = sharedRateLimiter(db, 'sign-in', { limit: 2, windowMs: 1000 });
    for (let i = 0; i < 50; i++) await limiter.take('a', 5);
    expect(await db.all('SELECT key, started, n FROM attempt')).toEqual([{ key: 'a', started: 5, n: 2 }]);
    await limiter.take('b', 900);
    await limiter.take('c', 1005);
    expect(await db.all('SELECT key FROM attempt ORDER BY key')).toEqual([{ key: 'b' }, { key: 'c' }]);
    await forgetAttempts(db, 2000, 1000);
    expect(await db.all('SELECT key FROM attempt')).toEqual([{ key: 'c' }]);
  });
});

it('behind a web server on this machine each person is counted by the address that server saw', async () => {
  const app = new Hono().get('/own', (c) => c.text(nodeClientKey(c))).get('/through', (c) => c.text(proxiedClientKey(c)));
  const server = http.createServer(getRequestListener(app.fetch));
  await new Promise<void>((ok) => { server.listen(0, '127.0.0.1', ok); });
  const ask = async (p: string, forwarded?: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${p}`, forwarded === undefined ? {} : { headers: { 'x-forwarded-for': forwarded } })).text();
  expect(await ask('/through', '203.0.113.7')).toBe('v4:203.0.113.7');
  // What the client wrote itself stands before it and counts for nothing.
  expect(await ask('/through', '198.51.100.1, 203.0.113.7')).toBe('v4:203.0.113.7');
  expect([await ask('/through'), await ask('/through', 'nonsense')]).toEqual(['unknown', 'unknown']);
  // Without that setting the header is not looked at.
  expect(await ask('/own', '203.0.113.7')).toBe('v4:127.0.0.1');
  server.close();
  // A connection from elsewhere says nothing about others: its own address counts.
  const from = (address: string) => ({ env: { incoming: { socket: { remoteAddress: address, remotePort: 1, remoteFamily: 'IPv4' } } }, req: { header: () => '203.0.113.7' } }) as never;
  expect([proxiedClientKey(from('192.0.2.9')), proxiedClientKey(from('::1')), proxiedClientKey(from('::ffff:127.0.0.1'))]).toEqual(['v4:192.0.2.9', 'v4:203.0.113.7', 'v4:203.0.113.7']);
});

it('makes a signing key for a hosted server once, and never over another file', async () => {
  const file = path.join(dir, 'hosted.json');
  const said = await adminCommand(['server-key', file], {});
  const made = fs.readFileSync(file, 'utf8');
  expect(said).toContain('RB_SERVER_KEY');
  for (const v of Object.values(JSON.parse(made) as Record<string, unknown>)) if (typeof v === 'string' && v.length > 30) expect(said).not.toContain(v);
  await expect(adminCommand(['server-key', file], {})).rejects.toThrow('a file with this name already');
  expect(fs.readFileSync(file, 'utf8')).toBe(made);
});

describe('the operator’s settings', () => {
  const said: string[] = [];
  const read = (env: Record<string, string>, origin?: string) => { said.length = 0; return readSettings(env, (l) => said.push(l), origin); };
  it('are read, and what is not set up is said', () => {
    expect(read({}, 'http://127.0.0.1:8787')).toEqual({ origin: 'http://127.0.0.1:8787', workspaceCreators: { emails: [] }, signIn: { provider: false, key: false } });
    // Neither way to sign in: that alone is said, naming both (review W5S1-09).
    expect(said).toEqual([expect.stringMatching(/sign-in is not set up: .*RB_SERVER_OIDC_ISSUER.*RB_SIGN_IN=key/)]);
    // A key-only server without the creator's code: nobody could ever create a group, and it is said.
    read({ RB_SIGN_IN: 'key' }, 'https://a.example');
    expect(said).toEqual([expect.stringMatching(/no computer may create groups with its key: set RB_CREATOR_CODE/)]);
    // A provider without creators: said for the provider.
    read({ RB_SERVER_OIDC_ISSUER: 'https://id.example.org', RB_SERVER_OIDC_CLIENT_ID: 'app' }, 'https://a.example');
    expect(said).toEqual([expect.stringMatching(/nobody signed in with the provider may create workspaces/)]);
    const s = read({ RB_SERVER_PUBLIC_ORIGIN: 'https://rb.example.org', RB_SERVER_OIDC_ISSUER: 'https://id.example.org', RB_SERVER_OIDC_CLIENT_ID: 'app', RB_WORKSPACE_CREATORS: ' ada@example.org, ben@example.org ,', RB_STORAGE_QUOTA_BYTES: '1000' });
    expect(s).toMatchObject({ origin: 'https://rb.example.org', workspaceCreators: { emails: ['ada@example.org', 'ben@example.org'] }, storageQuotaBytes: 1000 });
    expect([said.length, typeof s.identity, read({ RB_WORKSPACE_CREATORS: '*' }, 'https://a.example').workspaceCreators]).toEqual([0, 'object', 'anyone']);
  });
  it('a mistake is reported at the start', () => {
    expect(() => read({})).toThrow('Set RB_SERVER_PUBLIC_ORIGIN');
    expect(() => read({ RB_SERVER_OIDC_ISSUER: 'https://id.example.org' }, 'https://a.example')).toThrow('or neither');
    expect(() => read({ RB_SERVER_OIDC_ISSUER: 'http://id.example.org', RB_SERVER_OIDC_CLIENT_ID: 'app' }, 'https://a.example')).toThrow('RB_SERVER_OIDC_ISSUER:');
    for (const bad of ['-1', '1.5', 'ten', '1e400']) expect(() => wholeNumber({ N: bad }, 'N'), bad).toThrow('N: a whole number');
    expect([wholeNumber({ N: ' ' }, 'N'), wholeNumber({}, 'N'), wholeNumber({ N: '0' }, 'N')]).toEqual([undefined, undefined, 0]);
  });
});
