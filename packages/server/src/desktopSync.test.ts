import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { signalFromAnswer, type SelfIds } from '@researchbase/domain/sync/revocation';
import { migrate as migrateWorkspace, WORKSPACE_MIGRATIONS } from '../../core/src/db/migrations';
import { openDatabase, type Db } from '../../core/src/db/sqlite';
import { Gateway } from '../../core/src/net/gateway';
import { gatewayTransport, syncRoute } from '../../core/src/net/syncRoute';
import { SyncEngine } from '../../core/src/service/syncEngine';
import { RecordStore } from '../../core/src/store/records';
import { SyncStore } from '../../core/src/store/syncStore';
import { openServer } from './bootstrap';
import { oidcVerifier } from './identity';
import { generateKeys, type ServerKeys } from './keys';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';
import { memoryRateLimiter } from './rateLimit';
import { boundNonce } from './sessions';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdentity, type TestIdp } from './testing/idp';

/**
 * The desktop core's synchronization (store, engine and gateway route, ADR 0017) against the server's application,
 * with people signed in at a real OpenID provider on this computer: TC-SYN-01 to TC-SYN-04 for papers, places and
 * folders, between databases on disk. Only the network between them is replaced: the gateway calls the application
 * directly, so a test can lose an answer on its way back.
 */

const ORIGIN = 'https://rb.example.org';
const now = () => new Date().toISOString();
let idp: TestIdp;
let keys: ServerKeys;
let dir: string;
let db: SqliteDb;
let app: Hono;
let open: Desktop[] = [];

class Desktop {
  db!: Db;
  records!: RecordStore;
  sync!: SyncStore;
  engine!: SyncEngine;
  offline = false;
  /** Answers to lose on the way back, by what was asked. */
  lose: ((method: string) => boolean) | null = null;
  /** Runs before a request reaches the server, once. */
  before: { method: string; run: () => void | Promise<void> } | null = null;
  readonly asked: string[] = [];
  /** Every request body sent, as sent. */
  readonly pushes: string[] = [];

  constructor(readonly name: string, readonly file: string, readonly token: string, readonly ws: string, readonly memberId: string) {}

  async start(): Promise<this> {
    this.db = openDatabase(this.file);
    await migrateWorkspace(this.db, WORKSPACE_MIGRATIONS);
    this.records = new RecordStore(this.db, { workspaceId: this.ws, deviceId: `dev-${this.name}`, synchronized: true });
    this.sync = new SyncStore(this.db, this.records, { workspaceId: this.ws, memberId: this.memberId });
    const gateway = new Gateway({
      routes: { sync: syncRoute(ORIGIN) }, policy: () => ({ routes: new Set(['sync'] as const) }), personalPolicy: () => ({ routes: new Set() }),
      offline: () => this.offline, log: () => {},
      fetch: async (url, init) => {
        this.asked.push(init.method);
        if (this.before?.method === init.method) {
          const { run } = this.before;
          this.before = null;
          await run();
        }
        if (init.method === 'POST') this.pushes.push(new TextDecoder().decode(init.body));
        const res = await app.request(url, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}) });
        if (this.lose?.(init.method)) {
          this.lose = null;
          throw new TypeError('connection lost');
        }
        return res;
      },
    });
    this.engine = new SyncEngine(this.sync, gatewayTransport({ gateway, origin: ORIGIN, memberId: this.memberId, token: async () => this.token, contexts: () => ['proj_any'] }), this.ws);
    return this;
  }

  /** The program ends and starts again. */
  async restart(): Promise<void> {
    this.db.close();
    await this.start();
  }

  put(type: string, id: string, data: Record<string, unknown>): void {
    const was = this.records.get<Record<string, unknown>>(id, { includeDeleted: true });
    this.records.put(type, { ...was?.data, ...data }, { id, ownerId: this.memberId });
  }
  data(id: string): Record<string, unknown> | null {
    return this.records.get<Record<string, unknown>>(id)?.data ?? null;
  }
  async done(): Promise<void> {
    expect(await this.engine.run()).toMatchObject({ status: 'done' });
  }
  get idle() {
    return { ...this.sync.counts(), inFlight: this.sync.inFlight() };
  }
}
const IDLE = { waiting: 0, held: 0, conflicts: 0, inFlight: false };

beforeAll(async () => {
  idp = await startTestIdp();
  keys = (await generateKeys()).keys;
});
afterAll(async () => {
  await idp.close();
});
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-desktop-sync-'));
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
  for (const d of open) d.db.close();
  open = [];
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const send = (method: string, url: string, token: string | null, body?: unknown) =>
  app.request(url, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function json<T>(res: Response | Promise<Response>, status: number): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect(r.status, `answered: ${text}`).toBe(status);
  return (text ? JSON.parse(text) : null) as T;
}
async function signIn(who: TestIdentity): Promise<string> {
  const { challenge } = await json<{ challenge: string }>(send('POST', '/v1/identity/challenge', null), 200);
  const { idToken } = await idp.signIn(who, { nonce: await boundNonce(challenge, ORIGIN) });
  return (await json<{ accessToken: string }>(send('POST', '/v1/session', null, { idToken, challenge, deviceName: who }), 201)).accessToken;
}

/** Ada owns a workspace with two group projects; Ben is a researcher and Cyd a viewer; each has a desktop. */
async function lab() {
  const tokens = { ada: await signIn('ada'), ben: await signIn('ben'), cyd: await signIn('cyd') };
  const { workspaceId: ws, memberId: adaId } = await json<{ workspaceId: string; memberId: string }>(send('POST', '/v1/workspaces', tokens.ada, { name: 'Synthetic lab' }), 201);
  const join = async (who: 'ben' | 'cyd', role: string) => {
    const inv = await json<{ secret: string }>(send('POST', `/v1/workspaces/${ws}/invitations`, tokens.ada, { role, days: 7, email: `${who}@example.org` }), 201);
    return (await json<{ memberId: string }>(send('POST', '/v1/invitations/redeem', tokens[who], { secret: inv.secret }), 200)).memberId;
  };
  const benId = await join('ben', 'researcher');
  const cydId = await join('cyd', 'viewer');
  const project = async (name: string) => (await json<{ projectId: string }>(send('POST', `/v1/workspaces/${ws}/projects`, tokens.ada, { name, visibility: 'group' }), 201)).projectId;
  const desktop = async (name: 'ada' | 'ben' | 'cyd', memberId: string, file: string = name) => {
    const d = await new Desktop(name, path.join(dir, `${file}.db`), tokens[name], ws, memberId).start();
    open.push(d);
    return d;
  };
  return {
    ws, tokens, adaId, benId, cydId, p: await project('Shared'), p2: await project('Second'), desktop,
    ada: await desktop('ada', adaId), ben: await desktop('ben', benId), cyd: await desktop('cyd', cydId),
  };
}
type Lab = Awaited<ReturnType<typeof lab>>;

const WORK = 'work_shared_01';
async function shared(l: Lab): Promise<void> {
  l.ben.put('work', WORK, { title: 'Shared paper', year: 2020, venue: 'Synthetic Letters', tags: ['ben-own-tag'] });
  l.ben.put('membership', 'place_shared_01', { workId: WORK, projectId: l.p, collectionId: null });
  for (const d of [l.ben, l.ada, l.cyd]) await d.done();
}
const onServer = async (id: string) => {
  const [r] = await db.all<{ version: number; deleted: number; body: string }>('SELECT version, deleted, body FROM sync_record WHERE id = ?', [id]);
  return r ? { version: r.version, deleted: r.deleted === 1, body: JSON.parse(r.body) as Record<string, unknown> } : null;
};

describe('the desktop core synchronizes a group workspace', () => {
  it('papers, places and folders reach the others, complete enough to show; what is personal stays', async () => {
    const l = await lab();
    l.ben.put('collection', 'folder_inner_1', { name: 'Methods', parentId: null, projectId: l.p });
    await shared(l);
    l.ben.put('membership', 'place_shared_01', { collectionId: 'folder_inner_1' });
    l.ben.put('annotation', 'annotation_private', { workId: WORK, body: 'only mine' });
    await l.ben.done();
    await l.ada.done();
    expect(l.ada.data(WORK)).toMatchObject({ title: 'Shared paper', year: 2020, authors: [], keyAliases: [], tags: [], importedFrom: 'shared' });
    expect(l.ada.data('place_shared_01')).toMatchObject({ workId: WORK, projectId: l.p, collectionId: 'folder_inner_1' });
    expect(l.ada.data('folder_inner_1')).toMatchObject({ name: 'Methods', parentId: null });
    expect((await onServer(WORK))!.body.tags).toBeUndefined();
    // A kind that does not synchronize yet is neither sent nor dropped from the queue.
    expect(await onServer('annotation_private')).toBeNull();
    expect(l.ben.records.pendingOutbox().map((o) => o.recordId)).toEqual(['annotation_private']);
    for (const d of [l.ada, l.ben]) expect(d.idle).toEqual(IDLE);
    // Nothing new: one request, nothing sent.
    l.ada.asked.length = 0;
    await l.ada.done();
    expect(l.ada.asked).toEqual(['GET']);
  });

  it('a change whose answer was lost is sent again word for word, also after a restart and a newer change, with one effect', async () => {
    const l = await lab();
    await shared(l);
    l.ada.put('work', WORK, { year: 2021 });
    l.ada.lose = (m) => m === 'POST';
    expect(await l.ada.engine.run()).toMatchObject({ status: 'later' });
    const first = l.ada.pushes.at(-1)!;
    l.ada.pushes.length = 0;
    expect((await onServer(WORK))!).toMatchObject({ version: 2, body: { year: 2021 } });
    expect(l.ada.sync.inFlight()).toBe(true);
    // Nothing was pulled over the open question.
    expect(l.ada.asked.at(-1)).toBe('POST');
    await l.ada.restart();
    l.ada.put('work', WORK, { title: 'Renamed by Ada' });
    l.ben.put('work', WORK, { venue: 'Changed by Ben' });
    await l.ben.done();
    await l.ada.done();
    expect(l.ada.pushes[0]).toBe(first);
    expect(l.ada.pushes.length).toBeGreaterThan(1);
    await l.ben.done();
    for (const d of [l.ada, l.ben]) {
      expect(d.data(WORK)).toMatchObject({ title: 'Renamed by Ada', year: 2021, venue: 'Changed by Ben' });
      expect(d.idle).toEqual(IDLE);
    }
  });

  it('a conflict whose answer was lost is merged when asked again, not refused', async () => {
    const l = await lab();
    await shared(l);
    l.ben.put('work', WORK, { title: 'Ben’s title', venue: 'Ben’s venue' });
    await l.ben.done();
    l.ada.put('work', WORK, { title: 'Ada’s title', year: 1999 });
    l.ada.lose = (m) => m === 'POST';
    expect(await l.ada.engine.run()).toMatchObject({ status: 'later' });
    await l.ada.done();
    expect(l.ada.data(WORK)).toMatchObject({ title: 'Ben’s title', venue: 'Ben’s venue', year: 1999 });
    expect((await onServer(WORK))!.body).toMatchObject({ title: 'Ben’s title', year: 1999 });
    // Ada's own title is not lost: it waits for her.
    expect(l.ada.sync.conflicts()).toMatchObject([{ recordId: WORK, field: 'title', base: 'Shared paper', mine: 'Ada’s title', theirs: 'Ben’s title' }]);
    l.ada.sync.resolveConflict(l.ada.sync.conflicts()[0]!.id);
    expect(l.ada.idle).toEqual(IDLE);
  });

  it('an edit never brings back what was deleted there: it is held until the person restores or lets go (D-42)', async () => {
    const l = await lab();
    await shared(l);
    l.ben.records.remove(WORK);
    await l.ben.done();
    // Ada's edit is made after her push, just before her pull brings the deletion: her last push must not restore it.
    l.ada.before = { method: 'GET', run: () => l.ada.put('work', WORK, { title: 'Edited meanwhile' }) };
    await l.ada.done();
    expect((await onServer(WORK))!.deleted).toBe(true);
    expect(l.ada.data(WORK)).toMatchObject({ title: 'Edited meanwhile' });
    expect(l.ada.sync.held()).toMatchObject([{ kind: 'deleted-there', recordIds: [WORK] }]);
    // Nor does a further edit, nor another exchange.
    l.ada.put('work', WORK, { year: 2022 });
    await l.ada.done();
    expect((await onServer(WORK))!.deleted).toBe(true);
    // The further edit is held with the first: nothing is shown as still to be sent.
    expect(l.ada.idle).toEqual({ ...IDLE, held: 1 });
    expect(() => l.ada.sync.retry(l.ada.sync.held()[0]!.id)).toThrow(/only a refused change/);
    // Restored by her decision, with what she wrote.
    l.ada.sync.restoreThere(WORK);
    await l.ada.done();
    expect(await onServer(WORK)).toMatchObject({ deleted: false, body: { title: 'Edited meanwhile', year: 2022 } });
    expect(l.ada.idle).toEqual(IDLE);
    await l.ben.done();
    expect(l.ben.data(WORK)).toMatchObject({ title: 'Edited meanwhile', year: 2022, tags: ['ben-own-tag'] });
  });

  it('a record deleted there and restored by someone else takes the edit held here', async () => {
    const l = await lab();
    await shared(l);
    l.ben.records.remove(WORK);
    await l.ben.done();
    l.ada.put('work', WORK, { title: 'Edited meanwhile' });
    await l.ada.done();
    expect(l.ada.idle).toEqual({ ...IDLE, held: 1 });
    l.ben.records.restore(WORK);
    await l.ben.done();
    await l.ada.done();
    expect(l.ada.idle).toEqual(IDLE);
    expect(await onServer(WORK)).toMatchObject({ deleted: false, body: { title: 'Edited meanwhile' } });
  });

  it('a refused change that someone else made as well is settled', async () => {
    const l = await lab();
    await shared(l);
    l.cyd.put('work', WORK, { title: 'The right title' });
    await l.cyd.done();
    expect(l.cyd.idle).toEqual({ ...IDLE, held: 1 });
    l.ben.put('work', WORK, { title: 'The right title' });
    await l.ben.done();
    await l.cyd.done();
    expect(l.cyd.idle).toEqual(IDLE);
  });

  it('an edit that meets a deletion when it is sent can be let go', async () => {
    const l = await lab();
    await shared(l);
    l.ben.records.remove(WORK);
    await l.ben.done();
    l.ada.put('work', WORK, { title: 'Too late' });
    await l.ada.done();
    expect(l.ada.sync.held()).toMatchObject([{ kind: 'deleted-there' }]);
    l.ada.sync.discard(l.ada.sync.held()[0]!.id);
    expect(l.ada.data(WORK)).toBeNull();
    expect(l.ada.idle).toEqual(IDLE);
    await l.ada.done();
    expect((await onServer(WORK))!.deleted).toBe(true);
  });

  it('a record deleted there and then here as well is settled: nothing stays held, and restoring it later is a choice', async () => {
    const l = await lab();
    await shared(l);
    l.ben.records.remove(WORK);
    await l.ben.done();
    l.ada.put('work', WORK, { title: 'Too late' });
    await l.ada.done();
    expect(l.ada.sync.held()).toHaveLength(1);
    l.ada.records.remove(WORK);
    await l.ada.done();
    expect(l.ada.idle).toEqual(IDLE);
    expect((await onServer(WORK))!).toMatchObject({ deleted: true, version: 2 });
    l.ada.records.restore(WORK);
    await l.ada.done();
    expect(await onServer(WORK)).toMatchObject({ deleted: false, body: { title: 'Too late' } });
  });

  it('a refused change keeps its text through later pulls, and goes when it is allowed', async () => {
    const l = await lab();
    await shared(l);
    l.cyd.put('work', WORK, { title: 'A viewer’s title' });
    await l.cyd.done();
    expect(l.cyd.sync.held()).toMatchObject([{ kind: 'refused', recordIds: [WORK], reason: expect.any(String) }]);
    // Not sent again by itself.
    l.cyd.asked.length = 0;
    await l.cyd.done();
    expect(l.cyd.asked).toEqual(['GET']);
    l.ben.put('work', WORK, { year: 2030 });
    await l.ben.done();
    l.cyd.asked.length = 0;
    await l.cyd.done();
    // What came was merged under it, and that is no new change to send.
    expect(l.cyd.asked).toEqual(['GET']);
    expect(l.cyd.data(WORK)).toMatchObject({ title: 'A viewer’s title', year: 2030 });
    expect(l.cyd.sync.held()).toHaveLength(1);
    await json(send('POST', `/v1/workspaces/${l.ws}/members/${l.cydId}/role`, l.tokens.ada, { role: 'researcher' }), 204);
    l.cyd.sync.retry(l.cyd.sync.held()[0]!.id);
    await l.cyd.done();
    expect((await onServer(WORK))!.body).toMatchObject({ title: 'A viewer’s title', year: 2030 });
    expect(l.cyd.idle).toEqual(IDLE);
  });

  it('a refused change let go takes the server’s state; a paper the server never had goes to Trash with its place', async () => {
    const l = await lab();
    await shared(l);
    l.cyd.put('work', WORK, { title: 'A viewer’s title', tags: ['cyd-tag'] });
    l.cyd.put('work', 'work_refused_1', { title: 'A viewer’s paper' });
    l.cyd.put('membership', 'place_refused_1', { workId: 'work_refused_1', projectId: l.p, collectionId: null });
    await l.cyd.done();
    const held = l.cyd.sync.held();
    expect(held.map((h) => h.recordIds)).toEqual([[WORK], ['place_refused_1', 'work_refused_1']]);
    for (const h of held) l.cyd.sync.discard(h.id);
    expect(l.cyd.data(WORK)).toMatchObject({ title: 'Shared paper', tags: ['cyd-tag'] });
    expect(l.cyd.data('work_refused_1')).toBeNull();
    expect(l.cyd.data('place_refused_1')).toBeNull();
    expect(l.cyd.idle).toEqual(IDLE);
    await l.cyd.done();
    expect(await onServer('work_refused_1')).toBeNull();
  });

  it('two folder moves that together make a circle: the second is held, not sent for ever', async () => {
    const l = await lab();
    l.ada.put('collection', 'folder_aaaaaa', { name: 'A', parentId: null, projectId: l.p });
    l.ada.put('collection', 'folder_bbbbbb', { name: 'B', parentId: null, projectId: l.p });
    await l.ada.done();
    await l.ben.done();
    l.ada.put('collection', 'folder_aaaaaa', { parentId: 'folder_bbbbbb' });
    l.ben.put('collection', 'folder_bbbbbb', { parentId: 'folder_aaaaaa' });
    await l.ada.done();
    l.ben.asked.length = 0;
    await l.ben.done();
    expect(l.ben.asked.length).toBeLessThan(5);
    expect(l.ben.sync.held()).toMatchObject([{ kind: 'refused', recordIds: ['folder_bbbbbb'], reason: expect.stringContaining('inside itself') }]);
    l.ben.sync.discard(l.ben.sync.held()[0]!.id);
    for (const d of [l.ada, l.ben]) {
      await d.done();
      expect([d.data('folder_aaaaaa')!.parentId, d.data('folder_bbbbbb')!.parentId]).toEqual(['folder_bbbbbb', null]);
    }
  });

  it('a folder move held because it made a circle goes when it is sent again and no longer makes one', async () => {
    const l = await lab();
    l.ada.put('collection', 'folder_aaaaaa', { name: 'A', parentId: null, projectId: l.p });
    l.ada.put('collection', 'folder_bbbbbb', { name: 'B', parentId: null, projectId: l.p });
    await l.ada.done();
    await l.ben.done();
    l.ada.put('collection', 'folder_aaaaaa', { parentId: 'folder_bbbbbb' });
    l.ben.put('collection', 'folder_bbbbbb', { parentId: 'folder_aaaaaa' });
    await l.ada.done();
    await l.ben.done();
    expect(l.ben.idle).toEqual({ ...IDLE, held: 1 });
    l.ada.put('collection', 'folder_aaaaaa', { parentId: null });
    await l.ada.done();
    await l.ben.done();
    // The server keeps its answer to the first try, so the second needs an identifier of its own.
    l.ben.sync.retry(l.ben.sync.held()[0]!.id);
    await l.ben.done();
    expect(l.ben.idle).toEqual(IDLE);
    expect((await onServer('folder_bbbbbb'))!.body.parentId).toBe('folder_aaaaaa');
  });

  it('a paper the server already has keeps the new place it was sent with', async () => {
    const l = await lab();
    await shared(l);
    // Ben's second computer holds the paper from a copy of his library, never synchronized, and files it elsewhere.
    const other = await l.desktop('ben', l.benId, 'ben-second');
    other.put('work', WORK, { title: 'Shared paper', year: 2020, venue: 'Synthetic Letters', volume: '7' });
    other.put('membership', 'place_second_1', { workId: WORK, projectId: l.p2, collectionId: null });
    await other.done();
    expect(await onServer('place_second_1')).toMatchObject({ deleted: false, body: { workId: WORK } });
    expect((await onServer(WORK))!.body).toMatchObject({ volume: '7', title: 'Shared paper' });
    expect(other.idle).toEqual(IDLE);
  });

  it('M21-06: two hundred papers with long abstracts go in requests the server takes, and reach another member', async () => {
    const l = await lab();
    for (let i = 0; i < 200; i++) {
      l.ben.put('work', `work_many_${i + 100}`, { title: `Paper ${i}`, abstract: 'a'.repeat(6_000) });
      l.ben.put('membership', `place_many_${i + 100}`, { workId: `work_many_${i + 100}`, projectId: l.p, collectionId: null });
    }
    await l.ben.done();
    expect(l.ben.asked.filter((m) => m === 'POST')).toHaveLength(2);
    expect(l.ben.idle).toEqual(IDLE);
    await l.ada.done();
    expect(l.ada.records.count('work')).toBe(200);
  });

  it('more than one request holds is sent in several, and one unreadable operation does not stop the others', async () => {
    const l = await lab();
    for (let i = 0; i < 12; i++) {
      l.ben.put('work', `work_long_${i + 10}`, { title: `Long ${i}`, abstract: 'x'.repeat(99_000) });
      l.ben.put('membership', `place_long_${i + 10}`, { workId: `work_long_${i + 10}`, projectId: l.p, collectionId: null });
    }
    await l.ben.done();
    expect(l.ben.asked.filter((m) => m === 'POST').length).toBe(2);
    await l.ada.done();
    expect(l.ada.records.count('work')).toBe(12);
    l.ben.put('collection', 'folder_unreadable', { name: 'Bad', parentId: null, projectId: 'x' });
    l.ben.put('collection', 'folder_good_one', { name: 'Good', parentId: null, projectId: l.p });
    await l.ben.done();
    expect(await onServer('folder_good_one')).not.toBeNull();
    expect(l.ben.sync.held()).toMatchObject([{ kind: 'refused', recordIds: ['folder_unreadable'] }]);
  });

  it('a removed member gets the signed statement to act on, and loses nothing meanwhile; offline nothing is sent', async () => {
    const l = await lab();
    await shared(l);
    l.ben.offline = true;
    l.ben.asked.length = 0;
    l.ben.put('work', WORK, { title: 'Written on the train' });
    expect(await l.ben.engine.run()).toMatchObject({ status: 'not-allowed' });
    expect(l.ben.asked).toEqual([]);
    l.ben.offline = false;
    const { deviceId } = await json<{ deviceId: string }>(send('GET', '/v1/me', l.tokens.ben), 200);
    await json(send('POST', `/v1/workspaces/${l.ws}/members/${l.benId}/remove`, l.tokens.ada), 200);
    const out = await l.ben.engine.run();
    if (out.status !== 'access-answer') throw new Error(`answered ${out.status}`);
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: keys.publicKey }, 'Ed25519', false, ['verify']);
    const signal = await signalFromAnswer(
      out.answer, { workspaceId: l.ws, memberId: l.benId, deviceId } as SelfIds,
      async (text, sig) => crypto.subtle.verify('Ed25519', key, Buffer.from(sig, 'base64url'), new TextEncoder().encode(text)),
    );
    expect(signal).toMatchObject({ kind: 'membership-removed' });
    expect(l.ben.data(WORK)).toMatchObject({ title: 'Written on the train' });
    expect((await onServer(WORK))!.body.title).toBe('Shared paper');
  });
});

describe('the desktop core after review M22', () => {
  /** Ada changes the title and is away; Ben changes the year, and then deletes the paper. */
  async function apart(l: Lab) {
    await shared(l);
    l.ada.put('work', WORK, { title: 'By Ada' });
    l.ben.put('work', WORK, { year: 2021 });
    await l.ben.done();
    l.ben.records.remove(WORK);
    await l.ben.done();
    await l.ada.done();
  }
  const BOTH = { deleted: false, body: { title: 'By Ada', year: 2021 } };

  it('M22-01: a paper restored after a deletion keeps what others changed before they deleted it', async () => {
    const l = await lab();
    await apart(l);
    expect(l.ada.sync.held()).toMatchObject([{ kind: 'deleted-there' }]);
    expect(l.ada.data(WORK)).toMatchObject({ title: 'By Ada', year: 2021 });
    l.ada.sync.restoreThere(WORK);
    await l.ada.done();
    await l.ada.done();
    expect(await onServer(WORK)).toMatchObject(BOTH);
    expect(l.ada.idle).toEqual(IDLE);
  });

  it('M22-01: the same when the one who deleted it restores it', async () => {
    const l = await lab();
    await apart(l);
    l.ben.records.restore(WORK);
    await l.ben.done();
    await l.ada.done();
    expect(await onServer(WORK)).toMatchObject(BOTH);
    expect(l.ada.idle).toEqual(IDLE);
  });

  it('M22-01: the same when the deletion is pulled, not answered', async () => {
    const l = await lab();
    await shared(l);
    l.ben.put('work', WORK, { year: 2021 });
    await l.ben.done();
    l.ben.records.remove(WORK);
    await l.ben.done();
    l.ada.before = { method: 'GET', run: () => l.ada.put('work', WORK, { title: 'By Ada' }) };
    await l.ada.done();
    l.ada.sync.restoreThere(WORK);
    await l.ada.done();
    expect(await onServer(WORK)).toMatchObject(BOTH);
  });

  it('M22-01: a deletion taken back does not bring an older copy over a newer version', async () => {
    const l = await lab();
    await shared(l);
    l.ben.put('work', WORK, { year: 2021 });
    await l.ben.done();
    // Ada deletes it just before Ben's version arrives; her deletion does not get out.
    l.ada.before = { method: 'GET', run: () => {
      l.ada.records.remove(WORK);
      l.ada.before = { method: 'POST', run: () => { throw new TypeError('connection lost'); } };
    } };
    expect(await l.ada.engine.run()).toMatchObject({ status: 'later' });
    l.ada.records.restore(WORK);
    await l.ada.done();
    await l.ada.done();
    expect(await onServer(WORK)).toMatchObject({ deleted: false, body: { title: 'Shared paper', year: 2021 } });
    expect(l.ada.data(WORK)).toMatchObject({ year: 2021 });
  });

  it.each([['answered', false], ['pulled', true]] as const)('M22-01: deleted on both sides and restored later, it has what others changed and what one changed oneself (%s)', async (_, pulled) => {
    const l = await lab();
    await shared(l);
    l.ben.put('work', WORK, { year: 2021 });
    await l.ben.done();
    l.ben.records.remove(WORK);
    await l.ben.done();
    const remove = () => { l.ada.put('work', WORK, { title: 'By Ada' }); l.ada.records.remove(WORK); };
    if (pulled) l.ada.before = { method: 'GET', run: remove };
    else remove();
    await l.ada.done();
    expect(l.ada.idle).toEqual(IDLE);
    l.ada.records.restore(WORK);
    await l.ada.done();
    expect(await onServer(WORK)).toMatchObject(BOTH);
  });

  it('M22-01: the same field changed on both sides before the deletion is a conflict, told once the paper is back', async () => {
    const l = await lab();
    await shared(l);
    l.ada.put('work', WORK, { title: 'By Ada' });
    l.ben.put('work', WORK, { title: 'By Ben' });
    await l.ben.done();
    l.ben.records.remove(WORK);
    await l.ben.done();
    await l.ada.done();
    expect(l.ada.idle).toEqual({ ...IDLE, held: 1, conflicts: 1 });
    l.ada.sync.restoreThere(WORK);
    await l.ada.done();
    expect(await onServer(WORK)).toMatchObject({ deleted: false, body: { title: 'By Ben' } });
    expect(l.ada.sync.conflicts()).toMatchObject([{ field: 'title', mine: 'By Ada', theirs: 'By Ben' }]);
    // A paper in Trash asks nothing; restored, the question is there again.
    l.ada.records.remove(WORK);
    expect([l.ada.sync.conflicts(), l.ada.sync.counts().conflicts]).toEqual([[], 0]);
    l.ada.records.restore(WORK);
    expect(l.ada.sync.conflicts()).toHaveLength(1);
  });

  it('M22-05: a change of one’s own tags does not stand against a deletion', async () => {
    const l = await lab();
    await shared(l);
    l.ben.records.remove(WORK);
    await l.ben.done();
    l.ada.before = { method: 'GET', run: () => l.ada.put('work', WORK, { tags: ['later'] }) };
    await l.ada.done();
    expect(l.ada.data(WORK)).toBeNull();
    expect(l.ada.idle).toEqual(IDLE);
  });

  it('M22-05: writing to a paper deleted meanwhile does not restore it; only a restore does', async () => {
    const l = await lab();
    await shared(l);
    l.ben.records.remove(WORK);
    await l.ben.done();
    await l.ada.done();
    expect(() => l.ada.put('work', WORK, { title: 'From a stale window' })).toThrow(/deleted/);
    l.ada.records.put('work', { title: 'Background' }, { id: WORK, ownerId: l.adaId, keepDeleted: true });
    await l.ada.done();
    expect((await onServer(WORK))!.deleted).toBe(true);
    l.ada.records.restore(WORK);
    await l.ada.done();
    expect((await onServer(WORK))!.deleted).toBe(false);
  });

  it('M22-02: an identifier held here under another kind is passed over and told; the rest arrives', async () => {
    const l = await lab();
    await shared(l);
    l.ada.put('annotation', 'taken_elsewhere', { body: 'Ada’s own' });
    l.ada.put('collection', 'taken_as_folder', { name: 'Ada’s folder', parentId: null, projectId: 'proj_not_there' });
    l.ben.put('collection', 'taken_elsewhere', { name: 'Ben’s folder', parentId: null, projectId: l.p });
    l.ben.put('work', 'taken_as_folder', { title: 'Ben’s paper' });
    l.ben.put('membership', 'place_taken_01', { workId: 'taken_as_folder', projectId: l.p, collectionId: null });
    l.ben.put('collection', 'folder_after_it', { name: 'After it', parentId: null, projectId: l.p });
    await l.ben.done();
    await l.ada.done();
    await l.ada.done();
    expect(l.ada.data('taken_elsewhere')).toEqual({ body: 'Ada’s own' });
    expect(l.ada.data('taken_as_folder')).toMatchObject({ name: 'Ada’s folder' });
    expect(l.ada.data('folder_after_it')).toMatchObject({ name: 'After it' });
    expect(l.ada.sync.passedOver()).toEqual([{ id: 'taken_as_folder', kind: 'work' }, { id: 'taken_elsewhere', kind: 'collection' }]);
  });

  it('M23-08: a paper made here whose identifier is a folder on the server is refused once, and later exchanges go on', async () => {
    const l = await lab();
    await shared(l);
    l.ben.put('collection', 'taken_there_01', { name: 'Ben’s folder', parentId: null, projectId: l.p });
    await l.ben.done();
    l.ada.put('work', 'taken_there_01', { title: 'Ada’s paper' });
    l.ada.put('membership', 'place_taken_02', { workId: 'taken_there_01', projectId: l.p, collectionId: null });
    for (let i = 0; i < 3; i++) await l.ada.done();
    expect(l.ada.idle).toMatchObject({ inFlight: false, waiting: 0 });
    expect(l.ada.sync.held().flatMap((h) => h.recordIds)).toContain('taken_there_01');
    expect(l.ada.data('taken_there_01')).toMatchObject({ title: 'Ada’s paper' });
    l.ada.put('collection', 'folder_after_02', { name: 'After it', parentId: null, projectId: l.p });
    await l.ada.done();
    await l.ben.done();
    expect(l.ben.data('folder_after_02')).toMatchObject({ name: 'After it' });
  });

  it('M22-05: a paper in no project is not counted as waiting until it gets a place', async () => {
    const l = await lab();
    l.ada.put('work', 'work_nowhere1', { title: 'In no project' });
    await l.ada.done();
    expect(l.ada.idle).toEqual(IDLE);
    l.ada.put('membership', 'place_nowhere1', { workId: 'work_nowhere1', projectId: l.p, collectionId: null });
    expect(l.ada.idle.waiting).toBe(2);
    await l.ada.done();
    expect(l.ada.idle).toEqual(IDLE);
    // On the server by now: its changes count, also once it is in no project any more.
    l.ada.put('work', 'work_nowhere1', { title: 'Changed' });
    expect(l.ada.idle.waiting).toBe(1);
    l.ada.records.remove('place_nowhere1');
    expect(l.ada.idle.waiting).toBe(2);
    // Its place taken away again before anything was sent: only the place is left to settle.
    const other = l.ben;
    other.put('work', 'work_nowhere2', { title: 'Placed for a moment' });
    other.put('membership', 'place_nowhere2', { workId: 'work_nowhere2', projectId: l.p, collectionId: null });
    other.records.remove('place_nowhere2');
    expect(other.idle.waiting).toBe(1);
    await other.done();
    expect(other.idle).toEqual(IDLE);
  });

  it('M22-05: a network that answers with its own page is a wait, not a refusal', async () => {
    const t = gatewayTransport({
      gateway: new Gateway({
        routes: { sync: syncRoute(ORIGIN) }, policy: () => ({ routes: new Set(['sync'] as const) }), personalPolicy: () => ({ routes: new Set() }), offline: () => false, log: () => {},
        fetch: async () => new Response(null, { status: 302, headers: { location: 'http://portal.example.org/' } }),
      }),
      origin: ORIGIN, memberId: 'member_any', token: async () => 'token', contexts: () => ['proj_any'],
    });
    expect(await t.send('GET', '/v1/workspaces')).toMatchObject({ kind: 'unreachable' });
  });

  it('M22-04: a pull of several pages that breaks off goes on where it stopped', async () => {
    const l = await lab();
    await shared(l);
    for (let i = 0; i < 300; i++) {
      const n = String(i).padStart(4, '0');
      l.ben.put('work', `work_many_${n}`, { title: `Paper ${n}` });
      l.ben.put('membership', `place_many_${n}`, { workId: `work_many_${n}`, projectId: l.p, collectionId: null });
    }
    await l.ben.done();
    const count = () => (l.ada.db.prepare("select count(*) n from record where id like '%_many_%'").get() as { n: number }).n;
    let gets = 0;
    l.ada.lose = (m) => m === 'GET' && ++gets === 2;
    expect(await l.ada.engine.run()).toMatchObject({ status: 'later' });
    const first = count();
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(600);
    await l.ada.restart();
    l.ada.asked.length = 0;
    expect(await l.ada.engine.run()).toMatchObject({ status: 'done', received: 600 - first });
    expect(count()).toBe(600);
    expect(l.ada.asked).toEqual(['GET']);
  });

  it('M22-04: a database from before synchronization is brought up to date, and what waited in it is sent', async () => {
    const l = await lab();
    const file = path.join(dir, 'older.db');
    const old = openDatabase(file);
    await migrateWorkspace(old, WORKSPACE_MIGRATIONS.slice(0, 8));
    const r = new RecordStore(old, { workspaceId: l.ws, deviceId: 'dev-old', synchronized: true });
    r.put('work', { title: 'Written before' }, { id: 'work_older_01', ownerId: l.benId });
    r.put('work', { title: 'Written before, twice' }, { id: 'work_older_01', ownerId: l.benId });
    r.put('membership', { workId: 'work_older_01', projectId: l.p, collectionId: null }, { id: 'place_older_01', ownerId: l.benId });
    r.put('annotation', { body: 'private' }, { id: 'note_older_01', ownerId: l.benId });
    old.close();
    const ben = await l.desktop('ben', l.benId, 'older');
    expect(ben.idle).toEqual({ ...IDLE, waiting: 2 });
    await ben.done();
    expect(await onServer('work_older_01')).toMatchObject({ version: 1, body: { title: 'Written before, twice' } });
    expect(ben.idle).toEqual(IDLE);
    expect(ben.data('note_older_01')).toEqual({ body: 'private' });
  });

  it('M22-04: a member who gains access to a project receives what was in it before', async () => {
    const l = await lab();
    const { projectId } = await json<{ projectId: string }>(send('POST', `/v1/workspaces/${l.ws}/projects`, l.tokens.ada, { name: 'Closed', visibility: 'private' }), 201);
    l.ada.put('work', 'work_closed_01', { title: 'Seen later' });
    l.ada.put('membership', 'place_closed_01', { workId: 'work_closed_01', projectId, collectionId: null });
    await l.ada.done();
    await shared(l);
    expect(l.cyd.data('work_closed_01')).toBeNull();
    const { projects } = await json<{ projects: { id: string; version: number }[] }>(send('GET', `/v1/workspaces/${l.ws}/projects`, l.tokens.ada), 200);
    await json(send('POST', `/v1/workspaces/${l.ws}/projects/${projectId}/access`, l.tokens.ada, { version: projects.find((p) => p.id === projectId)!.version, visibility: 'group', selectedMemberIds: [], roleOverrides: {} }), 200);
    await l.cyd.done();
    expect(l.cyd.data('work_closed_01')).toMatchObject({ title: 'Seen later' });
    expect(l.cyd.data('place_closed_01')).toMatchObject({ projectId });
    expect(l.cyd.data(WORK)).toMatchObject({ title: 'Shared paper' });
  });
});
