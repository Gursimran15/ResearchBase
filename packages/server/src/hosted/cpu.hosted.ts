import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { openServer } from '../bootstrap';
import type { RecordDb } from '../db';
import { generateKeys } from '../keys';
import { oidcVerifier } from '../identity';
import type { LedgerStore } from '../ledger';
import { FileBlobs } from '../node/fileBlobs';
import { SqliteDb } from '../node/sqliteDb';
import { boundNonce } from '../sessions';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdentity } from '../testing/idp';
import { longUsed } from '../testing/hosted/large';
import { AT_ONCE } from './limits';

/**
 * How long the server itself works on a request (ADR 0038): on Node, with the time inside the database taken off, for at
 * Cloudflare D1 is another machine. The free plan allows 10 ms. An estimate on this computer, not a measurement there;
 * it fails only where the plan's limit would surely be broken.
 * The times are taken by the clock, so `npm run test:hosted` runs this file alone, after the others: beside the emulated
 * server's tests a request seemed to take up to 170 ms, alone about 3 ms (2026-12-22).
 */
const ORIGIN = 'https://rb.example.org';
const TIMES = 25;
let inDb = 0;
/** The ledger as R2 keeps it: written from many places. */
const kept = (): LedgerStore => { let text: string | null = null; return { shared: true, read: async () => (text === null ? null : { text }), write: async (t) => { text = t; return true; } }; };
const timed = (db: RecordDb): RecordDb => {
  const t = <T>(f: () => T): T => { const from = performance.now(); try { return f(); } finally { inDb += performance.now() - from; } };
  return { all: (s, p) => t(() => db.all(s, p)), run: (s, p) => t(() => db.run(s, p)), batch: (l) => t(() => db.batch(l)) };
};

it('the server’s own time for each request of a group of 1,000 papers', async () => {
  const idp = await startTestIdp();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-cpu-'));
  const db = new SqliteDb(path.join(dir, 's.sqlite'));
  const keys = (await generateKeys()).keys;
  const ledger = kept();
  const open = (recordsAtOnce?: typeof AT_ONCE) => openServer({
    db: timed(db), blobs: new FileBlobs(path.join(dir, 'files')), ledger, keys, origin: ORIGIN, sharedLimits: true, ...(recordsAtOnce ? { recordsAtOnce } : {}),
    identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), workspaceCreators: 'anyone',
  });
  const filling = (await open()).app;
  let app: Hono = (await open(AT_ONCE)).app;
  const post = (url: string, body: unknown, token?: string, at = app) => at.request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const read = async <T>(r: Response | Promise<Response>) => { const x = await r; const text = await x.text(); expect(x.status, text).toBeLessThan(300); return (text ? JSON.parse(text) : null) as T; };
  const table: string[] = [];
  const middle: Record<string, number> = {};
  const told = async <T>(what: string, f: (i: number) => Promise<T>, times = TIMES): Promise<T> => {
    const took: number[] = [];
    let last: T;
    for (let i = 0; i < times; i++) {
      inDb = 0;
      const from = performance.now();
      last = await f(i);
      took.push(performance.now() - from - inDb);
    }
    const first = took[0]!;
    took.sort((a, b) => a - b);
    middle[what] = took[Math.floor(times / 2)]!;
    table.push(`${middle[what].toFixed(1).padStart(6)} ${took[Math.min(times - 1, Math.floor(times * 0.9))]!.toFixed(1).padStart(6)} ${first.toFixed(1).padStart(6)}   ${what}`);
    return last!;
  };
  const signIn = async (who: TestIdentity) => {
    const { challenge } = await read<{ challenge: string }>(post('/v1/identity/challenge', {}));
    const { idToken } = await idp.signIn(who, { nonce: await boundNonce(challenge, ORIGIN) });
    return read<{ accessToken: string; refreshToken: string }>(post('/v1/session', { idToken, challenge, deviceName: who }));
  };
  const ada = await signIn('ada');
  let t = ada.accessToken;
  const { workspaceId: ws } = await read<{ workspaceId: string }>(post('/v1/workspaces', { name: 'Synthetic lab' }, t));
  const { projectId: p } = await read<{ projectId: string }>(post(`/v1/workspaces/${ws}/projects`, { name: 'Group', visibility: 'group' }, t));
  let i = 0;
  const abstract = 'A synthetic abstract with words of about the usual length. '.repeat(25);
  const paper = () => { const id = String(i++).padStart(6, '0'); return { opId: `op_work_${id}`, action: 'create', kind: 'work', id: `work_${id}`, baseVersion: 0, body: { title: `Paper ${id}`, year: 2024, abstract }, place: { id: `place_${id}`, projectId: p, collectionId: null } }; };
  while (i < 1000) await read(post(`/v1/workspaces/${ws}/records`, { ops: Array.from({ length: 200 }, paper) }, t, filling));
  const get = (at: string) => app.request(`/v1/workspaces/${ws}${at}`, { headers: { authorization: `Bearer ${t}` } });
  await told('start', async () => { app = (await open(AT_ONCE)).app; });
  let refresh = ada.refreshToken;
  await told('refresh a session', async () => { ({ refreshToken: refresh, accessToken: t } = await read<{ refreshToken: string; accessToken: string }>(post('/v1/session/refresh', { refreshToken: refresh }))); });
  await told('1 new paper', () => read(post(`/v1/workspaces/${ws}/records`, { ops: [paper()] }, t)));
  await told(`${AT_ONCE.changes} new papers`, () => read(post(`/v1/workspaces/${ws}/records`, { ops: Array.from({ length: AT_ONCE.changes }, paper) }, t)));
  const page = await told('fetch, first page', () => read<{ cursor: string }>(get('/records')));
  await told('fetch, next page', () => read(get(`/records?cursor=${encodeURIComponent(page.cursor)}`)));
  await told('files of 200 papers', () => read(post(`/v1/workspaces/${ws}/versions`, { workIds: Array.from({ length: 200 }, (_, k) => `work_${String(k).padStart(6, '0')}`) }, t)));
  await told('members', () => read(get('/members')));
  for (const grants of [1_000, 5_000]) {
    await longUsed(db, { workspaceId: ws, projectId: p, grants, deleted: 500 });
    const n = grants.toLocaleString('en');
    await told(`start, ${n} files shared`, async () => { app = (await open(AT_ONCE)).app; });
    await told(`1 new paper, ${n} files shared`, () => read(post(`/v1/workspaces/${ws}/records`, { ops: [paper()] }, t)));
    await told(`delete a paper, ${n} files shared`, (k) => read(post(`/v1/workspaces/${ws}/records`, { ops: [{ opId: `op_delete_${grants}_${k}`, action: 'delete', kind: 'work', id: `work_${String(grants / 50 + k).padStart(6, '0')}`, baseVersion: 1 }] }, t)));
  }
  process.stdout.write(`${['median    90%  first   ms of the server itself', ...table].join('\n')}\n`);
  db.close();
  await idp.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  for (const [what, ms] of Object.entries(middle)) expect(ms, what).toBeLessThan(40);
});
