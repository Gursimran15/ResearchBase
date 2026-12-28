import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import type { ShareFileInput } from '@researchbase/domain/groupFiles';
import { openDatabase } from '../../core/src/db/sqlite';
import { Gateway, type FetchLike } from '../../core/src/net/gateway';
import { GroupServer, GroupWorkspace } from '../../core/src/service/groupServer';
import { signInProviders, type GatewayFor } from '../../core/src/service/signIn';
import { openServer } from './bootstrap';
import { oidcVerifier } from './identity';
import { generateKeys, type ServerKeys } from './keys';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';
import { memoryRateLimiter } from './rateLimit';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp } from './testing/idp';

/**
 * What happens on a computer when access ends (TC-ACL-04, TC-SHR-05; ADR 0011, V02_PLAN increment 7): the server's
 * application, people signed in at a real OpenID provider on this computer, databases and files on disk. Only the
 * network between the gateway and the application is a direct call.
 */
const ORIGIN = 'http://127.0.0.1:8787';
const DAY = 24 * 60 * 60 * 1000;
let idp: TestIdp;
let keys: ServerKeys;
let dir: string;
let db: SqliteDb;
let app: Hono;
let open: GroupWorkspace[] = [];
/** Changes what the server says before it arrives. */
let rewrite: ((path: string, json: Record<string, unknown>) => unknown) | null = null;
/** Keeps an answer on its way until the promise is done. */
let late: ((path: string) => Promise<void> | null) | null = null;
let down = false;
let pushed: string[] = [];

beforeAll(async () => {
  idp = await startTestIdp();
  keys = (await generateKeys()).keys;
});
afterAll(async () => { await idp.close(); });
beforeEach(async () => {
  rewrite = null;
  late = null;
  down = false;
  pushed = [];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-desktop-access-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  app = (await openServer({
    workspaceCreators: 'anyone', db, blobs: new FileBlobs(path.join(dir, 'blobs')), keys, now: () => new Date().toISOString(), origin: ORIGIN,
    identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
  })).app;
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const w of open) w.close();
  open = [];
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const network: FetchLike = async (url, init) => {
  const u = new URL(url);
  if (u.origin !== ORIGIN) return fetch(url, init as RequestInit);
  if (down) throw new TypeError('fetch failed');
  const body = init.body as Uint8Array<ArrayBuffer> | undefined;
  if (init.method === 'POST' && u.pathname.endsWith('/records')) pushed.push(Buffer.from(body!).toString());
  let res = await app.request(url, { method: init.method, headers: init.headers, ...(body ? { body } : {}) });
  if (rewrite && res.status === 200 && /json/.test(res.headers.get('content-type') ?? '')) res = Response.json(rewrite(u.pathname, (await res.json()) as Record<string, unknown>));
  await late?.(u.pathname);
  return res;
};
const gateway: GatewayFor = (routes) => new Gateway({
  routes, policy: (c) => (c.startsWith('group:') ? { routes: new Set(['sync'] as const) } : null), personalPolicy: () => ({ routes: new Set(['sync', 'identity'] as const) }), offline: () => false, log: () => {}, fetch: network,
});

async function person(who: string) {
  const secrets = new Map<string, string>();
  const server = new GroupServer({ origin: ORIGIN, serverKey: keys.publicKey }, { gateway, secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } } });
  const deviceId = await server.signIn({ provider: (await signInProviders({ origin: ORIGIN, gateway }))[0]!, deviceName: who, openBrowser: async (url) => { await fetch(await idp.browse(url, who)); return true; } });
  const api = async <T>(method: string, p: string, body?: unknown): Promise<T> => {
    const r = await app.request(`${ORIGIN}${p}`, { method, headers: { authorization: `Bearer ${(await server.session.token())!}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await r.text();
    expect(r.status, `${p}: ${text}`).toBeLessThan(300);
    return (text ? JSON.parse(text) : null) as T;
  };
  const root = path.join(dir, who);
  let clock = 0;
  const logged: unknown[] = [];
  const workspace = async (m: { workspaceId: string; memberId: string }, onWrite?: () => void) => {
    const w = await GroupWorkspace.open({
      dir: root, gateway, token: (r) => server.session.token(r), now: () => new Date(Date.now() + clock).toISOString(), log: (e) => logged.push(e), ...(onWrite ? { onWrite } : {}),
      kept: { ...server.identity, workspaceId: m.workspaceId, memberId: m.memberId, deviceId, name: 'Synthetic lab' },
    });
    open.push(w);
    return w;
  };
  return { server, api, root, workspace, deviceId, logged, later: (ms: number) => { clock += ms; } };
}

/** Words that must be nowhere on a computer once access to them ended. */
const MARK = 'zyxmarker';
const FILE_MARK = `file-${MARK}`;

/**
 * Ada's group with two projects, and Ben in it with a copy of both. `Closing` holds a paper with a file; `Staying`
 * another; a third paper is in both, with a file shared with each.
 */
async function lab() {
  const ada = await person('ada');
  const made = await ada.server.create('Synthetic lab');
  const ws = made.workspaceId;
  const project = async (name: string) => {
    const { projectId } = await ada.api<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name, visibility: 'group' });
    await ada.api('POST', `/v1/workspaces/${ws}/projects/${projectId}/file-policy`, { policy: 'any-audience' });
    return projectId;
  };
  const closing = await project('Closing');
  const staying = await project('Staying');
  const { invitation } = await ada.api<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 1, email: 'ben@example.org' });
  const ben = await person('ben');
  const joined = await ben.server.join(invitation.split('#').at(-1)!);
  const a = await ada.workspace(made);
  expect(await a.exchange()).toMatchObject({ status: 'done' });
  const paper = (id: string, title: string, ...projects: string[]) => {
    a.records.put('work', { title }, { id, ownerId: made.memberId });
    for (const [i, projectId] of projects.entries()) a.records.put('membership', { workId: id, projectId, collectionId: null }, { id: `${id}_in_${i}`, ownerId: made.memberId });
  };
  paper('work_closing', `Closing ${MARK}`, closing);
  paper('work_staying', 'Staying paper', staying);
  paper('work_in_both', 'Paper in both', closing, staying);
  a.records.put('collection', { projectId: closing, parentId: null, name: `Folder ${MARK}`, restrictedTo: null }, { id: 'folder_closing', ownerId: made.memberId });
  expect(await a.exchange()).toMatchObject({ status: 'done' });
  const share = async (workId: string, projectId: string, text: string) => {
    const bytes = Buffer.from(text.repeat(50));
    const p = path.join(dir, `${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}.pdf`);
    fs.writeFileSync(p, bytes);
    const input: ShareFileInput = { workId, projectId, kind: 'pdf', label: '', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true };
    expect(await a.filed((f) => f.share({ path: p, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, fileName: 'synthetic.pdf' }, input))).toMatchObject({ shared: true });
  };
  await share('work_closing', closing, `${FILE_MARK} one `);
  await share('work_in_both', closing, `${FILE_MARK} two `);
  await share('work_in_both', staying, 'kept file ');
  const b = await ben.workspace(joined);
  expect(await b.exchange()).toMatchObject({ status: 'done' });
  for (const id of ['work_closing', 'work_in_both']) for (const v of (await b.filed((f) => f.versions(id))).versions) await b.filed((f) => f.open(id, v.id));
  /** Who sees `Closing`: everyone again, or Ada alone. */
  const access = async (projectId: string, visibility: 'group' | 'private') => {
    const { projects } = await ada.api<{ projects: { id: string; version: number }[] }>('GET', `/v1/workspaces/${ws}/projects`);
    await ada.api('POST', `/v1/workspaces/${ws}/projects/${projectId}/access`, { version: projects.find((p) => p.id === projectId)!.version, visibility, selectedMemberIds: [], roleOverrides: {} });
  };
  const titles = () => b.library.view().papers.map((p) => p.title).sort();
  const rename = (w: GroupWorkspace, id: string, title: string) => w.records.put('work', { ...w.records.get<object>(id)!.data, title }, { id, ownerId: w.kept.memberId });
  return { ada, ben, a, b, ws, joined, closing, staying, access, titles, rename };
}

/** The files under a folder in which a word is found. */
function holding(root: string, word: string): string[] {
  return fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name)).filter((f) => fs.readFileSync(f).includes(word)).map((f) => path.relative(root, f));
}
const noStatements = (p: string, json: Record<string, unknown>) => (p.endsWith('/records') && json.scope ? { ...json, scope: { ...(json.scope as object), statements: [] } } : json);

describe('when access to a project ends', () => {
  it('its papers, folders, files and unsent changes leave the disk; what is also elsewhere stays, and the rest goes on', async () => {
    const l = await lab();
    expect(l.titles()).toEqual([`Closing ${MARK}`, 'Paper in both', 'Staying paper']);
    expect(holding(l.ben.root, MARK)).not.toEqual([]);
    l.rename(l.b, 'work_closing', `Renamed ${MARK}`);
    fs.mkdirSync(path.join(l.ben.root, 'backups'));
    fs.writeFileSync(path.join(l.ben.root, 'backups', 'before-a-migration.db'), MARK);
    await l.access(l.closing, 'private');
    l.rename(l.b, 'work_staying', 'Staying, renamed by Ben');
    expect(await l.b.exchange()).toMatchObject({ status: 'done' });
    expect(l.titles()).toEqual(['Paper in both', 'Staying, renamed by Ben']);
    expect(l.b.library.view()).toMatchObject({ folders: [], directory: { projects: [{ name: 'Staying' }] } });
    // Nowhere under the person's folder: not in the database, its journal, an earlier copy of it, or a file.
    expect(holding(l.ben.root, MARK)).toEqual([]);
    expect(l.b.ended).toEqual([{ projectId: l.closing, name: 'Closing', at: expect.any(String), removed: true, unsent: 1 }]);
    expect(l.b.counts()).toEqual({ waiting: 0, held: 0, conflicts: 0 });
    const both = l.b.library.view().papers.find((p) => p.id === 'work_in_both')!;
    expect(both.places).toEqual([{ projectId: l.staying, folderId: null }]);
    const files = await l.b.filed((f) => f.last('work_in_both'));
    expect(files.versions).toMatchObject([{ here: true, grants: [{ projectId: l.staying }] }]);
    expect((await l.b.filed((f) => f.open('work_in_both', files.versions[0]!.id))).bytes.length).toBe(500);
    // Told until the person has seen it.
    l.b.decide({ do: 'seen-ended', projectId: l.closing });
    expect(l.b.ended).toEqual([]);
    // The other project's change arrived, and nothing was deleted for anyone else.
    await l.a.exchange();
    expect(l.a.records.get('work_staying')?.data).toMatchObject({ title: 'Staying, renamed by Ben' });
    expect(l.a.records.get('work_closing')?.data).toMatchObject({ title: `Closing ${MARK}` });

    // Given again: everything comes back, and the statement about its earlier end changes nothing.
    await l.access(l.closing, 'group');
    expect(await l.b.exchange()).toMatchObject({ status: 'done' });
    expect(l.titles()).toEqual([`Closing ${MARK}`, 'Paper in both', 'Staying, renamed by Ben']);
    expect(l.b.library.view().folders).toHaveLength(1);
    expect(await l.b.exchange()).toMatchObject({ status: 'done' });
    expect(l.titles()).toHaveLength(3);
    expect(l.b.ended).toEqual([]);
  });

  it('without a statement it can check it is only locked: not shown, not opened, not sent, not removed; given back, it goes on', async () => {
    const l = await lab();
    l.rename(l.b, 'work_closing', 'Renamed by Ben');
    await l.access(l.closing, 'private');
    const other = (await generateKeys()).keys;
    rewrite = (p, json) => {
      const scope = json.scope as { statements: { statement: unknown; signature: string }[] } | undefined;
      if (!p.endsWith('/records') || !scope) return json;
      return { ...json, scope: { ...scope, statements: [...scope.statements.map((s) => ({ ...s, signature: 'AAAA' })), { statement: null, signature: other.publicKey }] } };
    };
    const { versions } = await l.b.filed((f) => f.last('work_closing'));
    pushed = [];
    down = false;
    // The change goes out before the computer learns of the end; the server refuses it.
    expect(await l.b.exchange()).toMatchObject({ status: 'done' });
    expect(l.titles()).toEqual(['Paper in both', 'Staying paper']);
    expect(l.b.library.view().directory!.projects.map((p) => p.name)).toEqual(['Staying']);
    expect(() => l.b.library.paper('work_closing')).toThrow(/no longer here/);
    expect((await l.b.filed((f) => f.last('work_closing'))).versions).toEqual([]);
    await expect(l.b.filed((f) => f.open('work_closing', versions[0]!.id))).rejects.toMatchObject({ code: 'invalid' });
    expect(l.b.issues()).toEqual({ held: [], conflicts: [] });
    expect(l.b.counts()).toEqual({ waiting: 0, held: 0, conflicts: 0 });
    expect(l.b.ended).toMatchObject([{ name: 'Closing', removed: false, unsent: 0 }]);
    expect(l.b.records.get('work_closing')?.data).toMatchObject({ title: 'Renamed by Ben' });
    expect(holding(l.ben.root, FILE_MARK)).not.toEqual([]);
    // Nothing of it is sent, also after a restart.
    l.b.close();
    open = open.filter((w) => w !== l.b);
    const again = await l.ben.workspace(l.joined);
    expect(again.issues()).toEqual({ held: [], conflicts: [] });
    expect(again.counts().held).toBe(0);
    pushed = [];
    expect(await again.exchange()).toMatchObject({ status: 'done' });
    expect(again.library.view().papers.map((p) => p.title).sort()).toEqual(['Paper in both', 'Staying paper']);
    expect(again.issues()).toEqual({ held: [], conflicts: [] });
    expect(pushed).toEqual([]);

    await l.access(l.closing, 'group');
    expect(await again.exchange()).toMatchObject({ status: 'done' });
    expect(again.library.view().papers.map((p) => p.title).sort()).toEqual(['Paper in both', 'Renamed by Ben', 'Staying paper']);
    expect(again.ended).toEqual([]);
    expect(again.counts().held).toBe(1);
    again.decide({ do: 'retry', id: again.issues().held[0]!.id });
    await again.exchange();
    await l.a.exchange();
    expect(l.a.records.get('work_closing')?.data).toMatchObject({ title: 'Renamed by Ben' });
  });

  it('a change not yet sent waits while its project is locked, and a statement that arrives later removes it', async () => {
    const l = await lab();
    await l.access(l.closing, 'private');
    rewrite = noStatements;
    // Written between the answer about access and the end of the exchange.
    late = (p) => {
      if (p.endsWith('/records')) {
        late = null;
        l.rename(l.b, 'work_closing', `Meanwhile ${MARK}`);
      }
      return null;
    };
    pushed = [];
    expect(await l.b.exchange()).toMatchObject({ status: 'done' });
    expect(pushed).toEqual([]);
    expect(l.b.counts().waiting).toBe(0);
    expect(holding(l.ben.root, MARK)).not.toEqual([]);
    rewrite = null;
    // The newest manifest was applied; the statement is still asked for, since a project waits for it.
    const { epoch } = await l.ada.api<{ epoch: number }>('GET', `/v1/workspaces/${l.ws}/records`);
    expect(l.b.access).toMatchObject({ appliedEpoch: epoch, awaiting: { [l.closing]: expect.any(Number) } });
    expect(await l.b.exchange()).toMatchObject({ status: 'done' });
    expect(holding(l.ben.root, MARK)).toEqual([]);
    expect(l.b.ended).toMatchObject([{ name: 'Closing', removed: true, unsent: 1 }]);
  });

  it('a paper of a locked project that gets a place in another is shown, and its waiting change goes', async () => {
    const l = await lab();
    await l.access(l.closing, 'private');
    rewrite = noStatements;
    late = (p) => {
      if (p.endsWith('/records')) {
        late = null;
        l.rename(l.b, 'work_closing', 'Changed by Ben');
      }
      return null;
    };
    await l.b.exchange();
    expect(l.titles()).toEqual(['Paper in both', 'Staying paper']);
    l.a.records.put('membership', { workId: 'work_closing', projectId: l.staying, collectionId: null }, { id: 'place_second', ownerId: l.a.kept.memberId });
    await l.a.exchange();
    await l.b.exchange();
    expect(l.titles()).toEqual(['Changed by Ben', 'Paper in both', 'Staying paper']);
    await l.b.exchange();
    await l.a.exchange();
    expect(l.a.records.get('work_closing')?.data).toMatchObject({ title: 'Changed by Ben' });
  });

  it('the end counts at once when the list of projects cannot be read, and the ended one is not kept in the last list', async () => {
    const l = await lab();
    const list = () => (db2.prepare("select value from meta where key = 'directory'").get() as { value: string }).value;
    const db2 = openDatabase(path.join(l.ben.root, 'workspace.db'), { readOnly: true });
    try {
      for (const gone of [noStatements, null]) {
        await l.access(l.closing, 'private');
        rewrite = (p, json) => (p.endsWith('/projects') ? { projects: 'not a list' } : gone ? gone(p, json) : json);
        expect(await l.b.exchange()).toMatchObject({ status: 'done' });
        expect(l.b.library.view().directory!.projects.map((p) => p.name)).toEqual(['Staying']);
        expect(list().includes('Closing')).toBe(gone !== null);
        rewrite = null;
        await l.access(l.closing, 'group');
        await l.b.exchange();
        expect(l.titles()).toHaveLength(3);
      }
    } finally {
      db2.close();
    }
  });

  it('a change of a paper that is also in another project is not lost with the one that ended', async () => {
    const l = await lab();
    await l.access(l.closing, 'private');
    late = (p) => {
      if (p.endsWith('/records')) {
        late = null;
        l.rename(l.b, 'work_in_both', 'Renamed meanwhile');
      }
      return null;
    };
    expect(await l.b.exchange()).toMatchObject({ status: 'done' });
    expect(l.titles()).toEqual(['Renamed meanwhile', 'Staying paper']);
    await l.a.exchange();
    expect(l.a.records.get('work_in_both')?.data).toMatchObject({ title: 'Renamed meanwhile' });
  });

  it('an answer whose writing fails changes nothing about access either; the next one does', async () => {
    const l = await lab();
    l.b.close();
    open = open.filter((w) => w !== l.b);
    let fail = false;
    const b: GroupWorkspace = await l.ben.workspace(l.joined, () => {
      if (!fail) return;
      // Asked for inside the transaction that is about to be undone.
      expect(b.access.held).not.toHaveProperty(l.closing);
      throw new Error('the disk is full');
    });
    l.a.records.remove('work_closing');
    await l.a.exchange();
    l.rename(b, 'work_closing', 'Mine');
    await b.exchange();
    expect(b.issues().held).toHaveLength(1);
    const before = b.access;
    await l.access(l.closing, 'private');
    l.rename(l.a, 'work_staying', 'So that something is written');
    await l.a.exchange();
    // Only locked: what was removed could not be hidden.
    rewrite = noStatements;
    fail = true;
    await expect(b.exchange()).rejects.toThrow('the disk is full');
    fail = false;
    expect(b.access).toEqual(before);
    expect(b.library.view().papers).toHaveLength(3);
    // What needs a decision there is asked again too.
    expect(b.issues().held).toHaveLength(1);
    rewrite = null;
    expect(await b.exchange()).toMatchObject({ status: 'done' });
    expect(b.library.view().papers).toHaveLength(2);
    expect(holding(l.ben.root, MARK)).toEqual([]);
  });

  it('what another program holds open is locked at once, and removed at the next start', async () => {
    const l = await lab();
    await l.access(l.closing, 'private');
    const rm = fs.rmSync.bind(fs);
    const spy = vi.spyOn(fs, 'rmSync').mockImplementation((p, o) => {
      if (/[\\/][0-9a-f]{64}$/.test(String(p))) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      rm(p, o);
    });
    expect(await l.b.exchange()).toMatchObject({ status: 'done' });
    expect(l.titles()).toEqual(['Paper in both', 'Staying paper']);
    expect(l.ben.logged.length).toBeGreaterThan(0);
    expect(holding(l.ben.root, FILE_MARK)).toHaveLength(2);
    spy.mockRestore();
    l.b.close();
    open = open.filter((w) => w !== l.b);
    await l.ben.workspace(l.joined);
    expect(holding(l.ben.root, MARK)).toEqual([]);
  });

  it('a file on its way when its project ends is not kept', async () => {
    const l = await lab();
    const bytes = Buffer.from(`${FILE_MARK} three `.repeat(60));
    const p = path.join(dir, 'third.pdf');
    fs.writeFileSync(p, bytes);
    await l.a.filed((f) => f.share({ path: p, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, fileName: 'third.pdf' }, { workId: 'work_closing', projectId: l.closing, kind: 'supplement', label: '', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true }));
    const v = (await l.b.filed((f) => f.versions('work_closing'))).versions.find((x) => !x.here)!;
    let go!: () => void;
    const reached = new Promise<void>((r) => { late = (q) => (q.includes('/parts/') ? new Promise<void>((x) => { go = x; r(); }) : null); });
    const opening = l.b.filed((f) => f.open('work_closing', v.id));
    const ended = expect(opening).rejects.toThrow(/no longer shared with you/);
    await reached;
    late = null;
    await l.access(l.closing, 'private');
    await l.b.exchange();
    go();
    await ended;
    expect(holding(l.ben.root, MARK)).toEqual([]);
  });

  it('a manifest that is not understood takes nothing; a server that never sent one keeps working', async () => {
    const l = await lab();
    const before = l.b.access;
    l.rename(l.a, 'work_staying', 'Renamed by Ada');
    await l.a.exchange();
    const bad: unknown[] = [null, [], {}, { epoch: -1, projects: {}, statements: [] }, { epoch: 1, projects: { constructor: 0 }, statements: [] }, { epoch: 1, projects: { [l.staying]: 2 }, statements: [] }, { epoch: 1, projects: {} }];
    for (const scope of bad) {
      rewrite = (p, json) => (p.endsWith('/records') ? { ...json, scope } : json);
      expect(await l.b.exchange(), JSON.stringify(scope)).toMatchObject({ status: 'not-understood' });
      expect(l.b.access).toEqual(before);
      expect(l.titles()).toContain('Staying paper');
    }
    // One that said it before and says nothing now could keep what ended from being locked (review M26-07).
    const none = (p: string, { scope, ...json }: Record<string, unknown>) => (p.endsWith('/records') ? json : { ...json, ...(scope === undefined ? {} : { scope }) });
    rewrite = none;
    expect(await l.b.exchange()).toMatchObject({ status: 'not-understood' });
    expect(l.b.access).toEqual(before);
    // A copy that never had one goes by the server's list of projects.
    l.b.close();
    open = open.filter((w) => w !== l.b);
    fs.rmSync(l.ben.root, { recursive: true });
    const b = await l.ben.workspace(l.joined);
    expect(await b.exchange()).toMatchObject({ status: 'done' });
    expect(b.library.view().papers.map((p) => p.title)).toContain('Renamed by Ada');
    expect(b.access.appliedEpoch).toBe(-1);
    // The first manifest sets aside what waits for a project that ended before there were any.
    await l.access(l.closing, 'private');
    l.rename(b, 'work_closing', 'Renamed by Ben');
    rewrite = (p, json) => noStatements(p, json);
    pushed = [];
    expect(await b.exchange(false)).toMatchObject({ status: 'done' });
    expect(b.counts().waiting).toBe(0);
    expect(await b.exchange()).toMatchObject({ status: 'done' });
    expect(pushed).toEqual([]);
  });

  it('M26-02: taken away and given back before this computer heard of it, nothing of the person’s own is lost', async () => {
    const l = await lab();
    // One change refused and held for a decision, one not sent yet.
    l.a.records.remove('work_closing');
    await l.a.exchange();
    l.rename(l.b, 'work_closing', `Mine ${MARK}`);
    expect(await l.b.exchange()).toMatchObject({ status: 'done' });
    expect(l.b.issues().held).toHaveLength(1);
    l.rename(l.b, 'work_in_both', 'Not sent yet');
    const away = async () => { await l.access(l.closing, 'private'); await l.access(l.closing, 'group'); };
    await away();
    expect(await l.b.exchange(false)).toMatchObject({ status: 'done' });
    expect(l.b.ended).toEqual([]);
    expect(l.b.issues().held).toMatchObject([{ records: [{ id: 'work_closing', title: `Mine ${MARK}` }] }]);
    expect(l.b.counts()).toMatchObject({ waiting: 1, held: 1 });
    expect((await l.b.filed((f) => f.last('work_in_both'))).versions.filter((v) => v.here)).toHaveLength(2);
    // Also when it was locked here in between, without a statement.
    rewrite = noStatements;
    await l.access(l.closing, 'private');
    await l.b.exchange(false);
    expect(l.b.ended).toMatchObject([{ removed: false }]);
    rewrite = null;
    await l.access(l.closing, 'group');
    await l.b.exchange(false);
    expect(l.b.ended).toEqual([]);
    expect(l.b.counts()).toMatchObject({ waiting: 1, held: 1 });
    // What others did meanwhile arrives, and the change goes.
    await away();
    l.rename(l.a, 'work_staying', 'Meanwhile');
    await l.a.exchange();
    expect(await l.b.exchange()).toMatchObject({ status: 'done', sent: 1 });
    expect(l.titles()).toContain('Meanwhile');
    await l.a.exchange();
    expect(l.a.records.get('work_in_both')?.data).toMatchObject({ title: 'Not sent yet' });
  });

  it('M26-06: seen while it was only locked, the project is told by its name when it is removed', async () => {
    const l = await lab();
    rewrite = noStatements;
    await l.access(l.closing, 'private');
    await l.b.exchange();
    l.b.decide({ do: 'seen-ended', projectId: l.closing });
    expect(l.b.ended).toEqual([]);
    // Its name is in no list of projects any more.
    await l.b.exchange();
    rewrite = null;
    await l.b.exchange();
    expect(l.b.ended).toMatchObject([{ name: 'Closing', removed: true }]);
    expect(l.b.ended[0]).not.toHaveProperty('seen');
    l.b.decide({ do: 'seen-ended', projectId: l.closing });
    await l.b.exchange();
    expect(l.b.ended).toEqual([]);
    // Seen, not even its name is kept.
    const look = openDatabase(path.join(l.ben.root, 'workspace.db'));
    expect(look.prepare("select value from meta where key = 'ended'").get()).toEqual({ value: '[]' });
    look.close();
  });

  it('M26-07: a journal in use is not taken as emptied: said, and done at the next exchange', async () => {
    const l = await lab();
    const reader = openDatabase(path.join(l.ben.root, 'workspace.db'));
    reader.exec('begin');
    reader.prepare('select count(*) from record').get();
    await l.access(l.closing, 'private');
    expect(await l.b.exchange()).toMatchObject({ status: 'done' });
    expect(l.titles()).toEqual(['Paper in both', 'Staying paper']);
    expect(l.b.ended).toMatchObject([{ name: 'Closing', removed: true, removing: true }]);
    expect(String(l.ben.logged.at(-1))).toMatch(/journal/);
    reader.exec('rollback');
    reader.close();
    await l.b.exchange();
    expect(l.b.ended[0]).not.toHaveProperty('removing');
    expect(holding(l.ben.root, MARK)).toEqual([]);
  }, 30_000);
});

describe('when the membership ends', () => {
  it('everything of the group leaves the disk but the fact, also after an interruption', async () => {
    const l = await lab();
    // One change waits for a decision, one to be sent.
    l.a.records.remove('work_in_both');
    await l.a.exchange();
    l.rename(l.b, 'work_in_both', 'Not sent either');
    await l.b.exchange();
    expect(l.b.counts()).toMatchObject({ waiting: 0, held: 1 });
    l.rename(l.b, 'work_staying', 'Not sent');
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.joined.memberId}/remove`);
    // Nothing can be deleted in this run: it is locked all the same.
    const spy = vi.spyOn(fs, 'rmSync').mockImplementation(() => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); });
    expect(await l.b.exchange()).toMatchObject({ status: 'locked' });
    spy.mockRestore();
    expect(() => l.b.library).toThrow(/access to this group ended/);
    expect(holding(l.ben.root, FILE_MARK)).not.toEqual([]);
    expect(l.b.ended).toMatchObject([{ projectId: null, name: 'Synthetic lab', removed: true, unsent: 2 }]);
    l.b.close();
    open = open.filter((w) => w !== l.b);
    const again = await l.ben.workspace(l.joined);
    expect(again.locked).toBe(true);
    expect(fs.existsSync(path.join(l.ben.root, 'files'))).toBe(false);
    for (const word of [MARK, 'Staying', 'Not sent', 'Paper in both', 'ada@example.org']) expect(holding(l.ben.root, word), word).toEqual([]);
    expect(again.ended).toMatchObject([{ unsent: 2 }]);
    expect(again.counts()).toEqual({ waiting: 0, held: 0, conflicts: 0 });
  });

  it('a file that arrives after the removal is not kept', async () => {
    const l = await lab();
    const v = (await l.b.filed((f) => f.last('work_closing'))).versions[0]!;
    fs.rmSync(path.join(l.ben.root, 'files'), { recursive: true });
    let go!: () => void;
    const reached = new Promise<void>((r) => { late = (q) => (q.includes('/parts/') ? new Promise<void>((x) => { go = x; r(); }) : null); });
    const ended = expect(l.b.filed((f) => f.open('work_closing', v.id))).rejects.toThrow(/access to this group ended/);
    await reached;
    late = null;
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.joined.memberId}/remove`);
    expect(await l.b.exchange()).toMatchObject({ status: 'locked' });
    expect(holding(l.ben.root, MARK)).toEqual([]);
    expect(holding(l.ben.root, 'Staying')).toEqual([]);
    go();
    await ended;
    expect(holding(l.ben.root, MARK)).toEqual([]);
  });
});

describe('without the server', () => {
  it('the copy works for the offline period, is then locked and not removed, and opens when the server answers', async () => {
    const l = await lab();
    down = true;
    l.ben.later(29 * DAY);
    expect(l.titles()).toHaveLength(3);
    l.rename(l.b, 'work_staying', 'Renamed while away');
    expect(await l.b.exchange()).toMatchObject({ status: 'later' });
    l.ben.later(2 * DAY);
    expect(l.b.away).toBe('offline-period-ended');
    expect(() => l.titles()).toThrow(/has not answered for 30 days/);
    await expect(l.b.filed((f) => f.last('work_closing'))).rejects.toThrow(/Nothing was removed/);
    expect(() => l.b.issues()).toThrow(/locked/);
    // What waits is still counted, and an attempt that does not reach the server changes nothing.
    expect(l.b.counts().waiting).toBe(1);
    expect(await l.b.exchange()).toMatchObject({ status: 'later' });
    expect(l.b.away).toBe('offline-period-ended');
    expect(holding(l.ben.root, FILE_MARK)).not.toEqual([]);
    down = false;
    expect(await l.b.exchange()).toMatchObject({ status: 'done' });
    expect(l.b.away).toBeNull();
    expect(l.titles()).toContain('Renamed while away');
    await l.a.exchange();
    expect(l.a.records.get('work_staying')?.data).toMatchObject({ title: 'Renamed while away' });
  });

  it('a clock set back locks, also over a restart; the server’s answer opens it again', async () => {
    const l = await lab();
    l.ben.later(20 * DAY);
    expect(l.titles()).toHaveLength(3);
    l.ben.later(-15 * DAY);
    expect(l.b.away).toBe('clock-set-back');
    l.b.close();
    open = open.filter((w) => w !== l.b);
    const again = await l.ben.workspace(l.joined);
    expect(() => again.library).toThrow(/clock is earlier/);
    expect(await again.exchange()).toMatchObject({ status: 'done' });
    expect(again.away).toBeNull();
    expect(again.library.view().papers).toHaveLength(3);
  });

  it('access that ended while the copy was away is removed at the next contact', async () => {
    const l = await lab();
    l.ben.later(40 * DAY);
    await l.access(l.closing, 'private');
    expect(await l.b.exchange()).toMatchObject({ status: 'done' });
    expect(l.titles()).toEqual(['Paper in both', 'Staying paper']);
    expect(holding(l.ben.root, MARK)).toEqual([]);
  });
});
