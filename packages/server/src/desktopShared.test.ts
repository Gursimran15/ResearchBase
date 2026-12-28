import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { sharedQuote, type SharedItem } from '@researchbase/domain/groupShared';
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
import { whileOpen } from './testing/onDisk';

/**
 * What a project's members say to each other, between computers (V02_PLAN increment 6, ADR 0021; TC-SHR-03, TC-ACL-03,
 * the hand-written handout of TC-RD-15): the server's application, people signed in at a real OpenID provider on this
 * computer, databases on disk. Only the network between the gateway and the application is a direct call.
 */
const ORIGIN = 'http://127.0.0.1:8787';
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

/** Ada's group with a project for everyone and one for Ben and her; Cyd is a viewer. One paper is in both projects. */
async function lab() {
  const ada = await person('ada');
  const made = await ada.server.create('Synthetic lab');
  const ws = made.workspaceId;
  const invite = async (who: string, role: string) => {
    const { invitation } = await ada.api<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role, days: 1, email: `${who}@example.org` });
    const p = await person(who);
    return { ...p, joined: await p.server.join(invitation.split('#').at(-1)!) };
  };
  const ben = await invite('ben', 'researcher');
  const cyd = await invite('cyd', 'viewer');
  const project = async (name: string, visibility: string) => (await ada.api<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name, visibility })).projectId;
  const open = await project('Open', 'group');
  const pair = await project('Pair', 'selected');
  /** Who sees the project for two, besides Ada. */
  const choose = async (...selectedMemberIds: string[]) => {
    const { projects } = await ada.api<{ projects: { id: string; version: number }[] }>('GET', `/v1/workspaces/${ws}/projects`);
    await ada.api('POST', `/v1/workspaces/${ws}/projects/${pair}/access`, { version: projects.find((p) => p.id === pair)!.version, visibility: 'selected', selectedMemberIds, roleOverrides: {} });
  };
  await choose(ben.joined.memberId);
  const [a, b, c] = [await ada.workspace(made), await ben.workspace(ben.joined), await cyd.workspace(cyd.joined)];
  const all = async (...ws: GroupWorkspace[]) => { for (const w of ws) expect(await w.exchange()).toMatchObject({ status: 'done' }); };
  await all(a);
  a.records.put('work', { title: 'A study of examples' }, { id: 'work_shared', ownerId: made.memberId });
  for (const [id, projectId] of [['place_open', open], ['place_pair', pair]] as const) a.records.put('membership', { workId: 'work_shared', projectId, collectionId: null }, { id, ownerId: made.memberId });
  await all(a, b, c);
  return { ada, ben, cyd, a, b, c, ws, open, pair, all, choose, ids: { ada: made.memberId, ben: ben.joined.memberId, cyd: cyd.joined.memberId } };
}
const paper = { workId: 'work_shared' };
const note = (projectId: string, text: string) => ({ do: 'share-annotation' as const, projectId, ...paper, category: 'question' as const, text, quote: 'we show that', page: 3 });
const seenIn = (w: GroupWorkspace, scope: Parameters<GroupWorkspace['shared']['view']>[0] = paper) => w.shared.view(scope);
const words = (items: SharedItem[]) => items.map((i) => [i.kind, 'text' in i ? i.text : 'title' in i ? i.title : i.date, i.comments.map((x) => x.text)]);

const onDiskOf = (who: string, words: string[]) => whileOpen(path.join(dir, who), words);

describe('shared work between computers', () => {
  it('only the note somebody shares reaches the others, with who wrote it; what is said in one project stays there (TC-SHR-03, TC-ACL-03)', async () => {
    const l = await lab();
    const id = l.b.shared.change(note(l.open, 'Is this so for n = 1?'))!;
    l.b.shared.change(note(l.pair, 'Between us: I doubt it.'));
    expect(seenIn(l.b).map((i) => i.unsent)).toEqual([true, true]);
    await l.all(l.b, l.c, l.a);
    expect(words(seenIn(l.c))).toEqual([['shared-annotation', 'Is this so for n = 1?', []]]);
    // A project's own list leaves out the notes on its papers.
    expect(seenIn(l.c, { projectId: l.open })).toEqual([]);
    expect(seenIn(l.c)[0]).toMatchObject({ authorId: l.ids.ben, category: 'question', quote: 'we show that', page: 3, unsent: false, may: { edit: false, remove: false, restore: false, comment: false } });
    expect(words(seenIn(l.a))).toHaveLength(2);
    l.a.shared.change({ do: 'comment', on: id, text: 'Yes, by the second lemma.' });
    await l.all(l.a, l.b, l.c);
    expect(words(seenIn(l.b))).toContainEqual(['shared-annotation', 'Is this so for n = 1?', ['Yes, by the second lemma.']]);
    expect(words(seenIn(l.c))).toEqual([['shared-annotation', 'Is this so for n = 1?', ['Yes, by the second lemma.']]]);
    // Nothing of the other project came to Cyd's computer, shown or not.
    expect(l.c.records.list('shared-annotation', { includeDeleted: true })).toHaveLength(1);
    // A viewer reads and writes nothing; what Cyd may not see is not there.
    expect(() => l.c.shared.change(note(l.open, 'Mine'))).toThrow(/role in this project/);
    expect(() => l.c.shared.change(note(l.pair, 'Mine'))).toThrow('That is no longer here.');
    expect(() => l.c.shared.change({ do: 'comment', on: id, text: 'Me too' })).toThrow(/role in this project/);
    expect(pushed.join()).not.toContain(l.ids.cyd);
  });

  it('the overview names what the others wrote last and the sessions by date, only of projects this member sees, without what was removed', async () => {
    const l = await lab();
    expect(l.c.shared.overview()).toEqual({ words: [], sessions: [] });
    const plan = (date: string, projectId = l.open) => ({ do: 'plan-session' as const, projectId, ...paper, date, presenterId: l.ids.ben, handoutPageId: null, questions: ['Why?'] });
    const mine = l.b.shared.change(note(l.open, 'Is this so for n = 1?'))!;
    l.b.shared.change({ ...note(l.open, ' '), quote: 'only a quotation' });
    l.b.shared.change(note(l.pair, 'Between us.'));
    l.b.shared.change({ do: 'write-page', projectId: l.open, workId: null, title: 'A page', text: 'x'.repeat(1000), handout: false });
    const gone = l.b.shared.change({ do: 'start-discussion', projectId: l.open, workId: null, title: 'Never mind', text: 'First words' })!;
    const [late, early] = [l.b.shared.change(plan('2027-02-01'))!, l.b.shared.change(plan('2027-01-01'))!];
    l.b.shared.change(plan('2027-01-15', l.pair));
    await l.all(l.b, l.a, l.c);
    const answer = l.a.shared.change({ do: 'comment', on: mine, text: '𝔸'.repeat(300) })!;
    l.b.shared.change({ do: 'remove', id: gone });
    await l.all(l.a, l.b, l.a, l.c);
    const said = l.c.shared.overview();
    expect(said.sessions).toEqual([early, late].map((id, i) => ({ id, projectId: l.open, workId: 'work_shared', date: i ? '2027-02-01' : '2027-01-01', presenterId: l.ids.ben, archived: false, questions: ['Why?'] })));
    // The newest first. A comment stands under what it is on; what was removed is gone with its comments.
    expect(said.words[0]).toEqual({ id: answer, kind: 'comment', projectId: l.open, workId: 'work_shared', authorId: l.ids.ada, createdAt: expect.any(String), words: '𝔸'.repeat(200), on: mine });
    expect(said.words.map((w) => w.words).slice(1).sort()).toEqual(['A page', 'Is this so for n = 1?', 'only a quotation']);
    expect(said.words.map((w) => w.createdAt)).toEqual(said.words.map((w) => w.createdAt).sort().reverse());
    // One's own words are not news; what others say about them is, also in the project for two.
    expect(l.b.shared.overview().words.map((w) => w.authorId)).toEqual([l.ids.ada]);
    expect(l.a.shared.overview().words.map((w) => w.words)).toContain('Between us.');
    expect(l.a.shared.overview().sessions.map((s) => s.date)).toEqual(['2027-01-01', '2027-01-15', '2027-02-01']);
    // Whoever may read what was removed finds it where it stood, not among the news.
    expect(seenIn(l.a, { projectId: l.open }).find((i) => i.id === gone)).toMatchObject({ removedBy: l.ids.ben });
    expect(l.a.shared.overview().words.map((w) => w.words)).not.toContain('Never mind');
    for (let i = 0; i < 60; i++) l.a.shared.change(note(l.open, `Remark ${i}`));
    await l.all(l.a, l.c);
    expect(l.c.shared.overview().words).toHaveLength(50);
  });

  it('no more of a paper travels than a short quotation', async () => {
    expect(sharedQuote(`  a\n b `)).toBe('a b');
    expect(Array.from(sharedQuote('😀'.repeat(400)))).toHaveLength(301);
    const l = await lab();
    l.b.shared.change({ ...note(l.open, ''), quote: `start ${'x'.repeat(2_000)} end-of-it` });
    await l.all(l.b, l.c);
    expect(pushed.join()).not.toContain('end-of-it');
    expect((seenIn(l.c)[0] as { quote: string }).quote).toHaveLength(301);
  });

  it('a discussion, written without the server, with its first words; two people answer at once; settled by one of them', async () => {
    const l = await lab();
    down = true;
    const id = l.b.shared.change({ do: 'start-discussion', projectId: l.open, ...paper, title: ' The second\n lemma ', text: 'Where is it used?' })!;
    expect(await l.b.exchange()).toMatchObject({ status: 'later' });
    down = false;
    await l.all(l.b, l.a);
    l.a.shared.change({ do: 'comment', on: id, text: 'In section 4.' });
    l.b.shared.change({ do: 'comment', on: id, text: 'Found it myself.' });
    l.a.shared.change({ do: 'edit', id, patch: { settled: true }, seen: { settled: false } });
    await l.all(l.a, l.b, l.a, l.c);
    for (const w of [l.a, l.b, l.c]) {
      const [d] = seenIn(w);
      expect(d).toMatchObject({ title: 'The second lemma', settled: true });
      expect(d!.comments.map((x) => x.text).sort()).toEqual(['Found it myself.', 'In section 4.', 'Where is it used?']);
    }
  });

  it('“Keep both” keeps their text and then one’s own, for texts only (Run 4 W5.5)', async () => {
    const l = await lab();
    const id = l.b.shared.change({ do: 'write-page', projectId: l.open, workId: null, title: 'Notation', text: 'One', handout: false })!;
    await l.all(l.b, l.a);
    l.a.shared.change({ do: 'edit', id, patch: { text: 'One, by Ada' }, seen: { text: 'One' } });
    l.b.shared.change({ do: 'edit', id, patch: { text: 'One, by Ben', title: 'Our notation' }, seen: { text: 'One', title: 'Notation' } });
    l.a.shared.change({ do: 'edit', id, patch: { title: 'Ada’s notation' }, seen: { title: 'Notation' } });
    await l.all(l.a, l.b);
    const conflicts = l.b.issues().conflicts;
    const text = conflicts.find((c) => c.field === 'text')!;
    const title = conflicts.find((c) => c.field === 'title')!;
    expect(() => l.b.decide({ do: 'keep-both', id: title.id, mark: title.mark })).toThrow(/Only two texts can both be kept/);
    l.b.decide({ do: 'keep-both', id: text.id, mark: text.mark });
    await l.all(l.b, l.a);
    expect(seenIn(l.a, { projectId: l.open })[0]).toMatchObject({ text: 'One, by Ada\n\nOne, by Ben' });
    expect(l.b.issues().conflicts.map((c) => c.field)).toEqual(['title']);
  });

  it('two people change one page without knowing: both texts are kept, and the person decides', async () => {
    const l = await lab();
    const id = l.b.shared.change({ do: 'write-page', projectId: l.open, workId: null, title: 'Notation', text: 'One', handout: false })!;
    await l.all(l.b, l.a);
    l.a.shared.change({ do: 'edit', id, patch: { text: 'One, by Ada' }, seen: { text: 'One' } });
    l.b.shared.change({ do: 'edit', id, patch: { text: 'One, by Ben', title: 'Our notation' }, seen: { text: 'One', title: 'Notation' } });
    await l.all(l.a, l.b);
    const [conflict] = l.b.issues().conflicts;
    expect(conflict).toMatchObject({ kind: 'page', title: 'Our notation', field: 'text', mine: 'One, by Ben', theirs: 'One, by Ada' });
    l.b.decide({ do: 'use-mine', id: conflict!.id, mark: conflict!.mark });
    await l.all(l.b, l.a);
    expect(words(seenIn(l.a, { projectId: l.open }))).toEqual([['page', 'One, by Ben', []]]);
    // A form opened before someone else's change does not write over it, nor change what it was not asked to.
    expect(() => l.a.shared.change({ do: 'edit', id, patch: { text: 'Old form' }, seen: { text: 'One' } })).toThrow(/Someone else changed this/);
    l.a.shared.change({ do: 'edit', id, patch: { text: 'One', title: 'Notation 2' }, seen: { text: 'One', title: 'Our notation' } });
    expect(seenIn(l.a, { projectId: l.open })[0]).toMatchObject({ title: 'Notation 2', text: 'One, by Ben' });
    expect(() => l.a.shared.change({ do: 'edit', id, patch: { settled: true }, seen: { settled: false } })).toThrow('That cannot be changed here.');
    for (const title of ['', '  ']) expect(() => l.a.shared.change({ do: 'edit', id, patch: { title }, seen: { title: 'Notation 2' } })).toThrow('Give it a title.');
  });

  it('words taken back leave the disk also when they went with a look at the paper, or the exchange broke off after them (review M32-10)', async () => {
    const l = await lab();
    const take = (text: string) => l.b.shared.change(note(l.open, text))!;
    const [one, two] = [take('First zyxlooked'), take('Second zyxbroken')];
    await l.all(l.b, l.c);
    expect(onDiskOf('cyd', ['zyxlooked', 'zyxbroken'])).not.toEqual([]);
    l.b.shared.change({ do: 'remove', id: one });
    await l.all(l.b);
    await l.c.borrow(paper);
    expect(words(seenIn(l.c))).toEqual([['shared-annotation', 'Second zyxbroken', []]]);
    expect(onDiskOf('cyd', ['zyxlooked'])).toEqual([]);
    expect(onDiskOf('cyd', ['zyxbroken'])).not.toEqual([]);
    l.b.shared.change({ do: 'remove', id: two });
    await l.all(l.b);
    // The first page arrives and says that there is more; then the server cannot be reached.
    rewrite = (p, json) => { if (!p.endsWith('/records') || !('more' in json)) return json; down = true; return { ...json, more: true }; };
    expect(await l.c.exchange()).not.toMatchObject({ status: 'done' });
    expect(seenIn(l.c)).toEqual([]);
    expect(onDiskOf('cyd', ['zyxbroken'])).toEqual([]);
  });

  it('what its author withdraws is gone from every other computer, words and all; they can bring it back', async () => {
    const l = await lab();
    const id = l.b.shared.change(note(l.open, 'Not for long zyxmarker'))!;
    await l.all(l.b, l.a, l.c);
    l.c.records.list('shared-annotation');
    l.b.shared.change({ do: 'remove', id });
    expect(seenIn(l.b)[0]).toMatchObject({ removedBy: l.ids.ben, may: { edit: false, remove: false, restore: true, comment: false } });
    await l.all(l.b, l.a, l.c);
    expect(seenIn(l.c)).toEqual([]);
    expect(JSON.stringify(l.c.records.get(id, { includeDeleted: true }))).not.toContain('zyxmarker');
    expect(onDiskOf('cyd', ['zyxmarker'])).toEqual([]);
    // The search finds what is there: Ada may still read it.
    expect(onDiskOf('ada', ['zyxmarker'])).not.toEqual([]);
    expect(l.c.issues()).toEqual({ held: [], conflicts: [] });
    // An owner still reads it, and cannot bring back what its author withdrew.
    expect(seenIn(l.a)[0]).toMatchObject({ text: 'Not for long zyxmarker', removedBy: l.ids.ben, may: { restore: false } });
    expect(() => l.a.shared.change({ do: 'restore', id })).toThrow(/Its author withdrew/);
    expect(() => l.a.shared.change({ do: 'comment', on: id, text: 'Why?' })).toThrow(/restore it first/);
    l.b.shared.change({ do: 'restore', id });
    await l.all(l.b, l.c);
    expect(words(seenIn(l.c))).toEqual([['shared-annotation', 'Not for long zyxmarker', []]]);
    // Removed by an admin instead, its author cannot undo that.
    await l.all(l.a);
    l.a.shared.change({ do: 'remove', id });
    await l.all(l.a, l.b);
    expect(seenIn(l.b)[0]).toMatchObject({ removedBy: l.ids.ada, may: { restore: false } });
    expect(() => l.b.shared.change({ do: 'restore', id })).toThrow(/only they can restore it/);
  });

  it('what a page’s project may bring back says who removed it last, also before the server heard of it', async () => {
    const l = await lab();
    const id = l.b.shared.change({ do: 'write-page', projectId: l.open, workId: null, title: 'Notation', text: 'One', handout: false })!;
    await l.all(l.b, l.a);
    l.a.shared.change({ do: 'remove', id });
    await l.all(l.a, l.b);
    const page = () => seenIn(l.b, { projectId: l.open })[0];
    expect(page()).toMatchObject({ removedBy: l.ids.ada, may: { restore: true } });
    l.b.shared.change({ do: 'restore', id });
    expect(page()).not.toHaveProperty('removedBy');
    l.b.shared.change({ do: 'remove', id });
    expect(page()).toMatchObject({ removedBy: l.ids.ben });
  });

  it('a role given or taken shows and hides what was removed, never an empty shell of it', async () => {
    const l = await lab();
    const role = (who: string, r: string) => l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${who}/role`, { role: r });
    const id = l.a.shared.change({ do: 'start-discussion', projectId: l.open, ...paper, title: 'Lemma 2', text: 'First words' })!;
    await l.all(l.a, l.b, l.c);
    // Cyd has only the news of a removal. An admin may read what was removed: the server sends the words then.
    const first = seenIn(l.a)[0]!.comments[0]!.id;
    l.a.shared.change({ do: 'remove', id: first });
    await l.all(l.a, l.c);
    expect(JSON.stringify(l.c.records.get(first, { includeDeleted: true }))).not.toContain('First words');
    expect(seenIn(l.c)[0]!.comments).toEqual([]);
    await role(l.ids.cyd, 'admin');
    await l.all(l.c);
    expect(seenIn(l.c)[0]!.comments).toMatchObject([{ text: 'First words', removedBy: l.ids.ada }]);
    // Ben reads what was removed while he is an admin, and not afterwards.
    await role(l.ids.ben, 'admin');
    const second = l.a.shared.change({ do: 'comment', on: id, text: 'Second words' })!;
    await l.all(l.a, l.b);
    l.a.shared.change({ do: 'remove', id: second });
    await l.all(l.a, l.b);
    expect(seenIn(l.b)[0]!.comments).toContainEqual(expect.objectContaining({ text: 'Second words', removedBy: l.ids.ada }));
    await role(l.ids.ben, 'researcher');
    await l.all(l.b);
    expect(seenIn(l.b)[0]!.comments).toEqual([]);
    // Nor are they on Ben's disk (review M27-01).
    expect(JSON.stringify(l.b.records.get(second, { includeDeleted: true }))).not.toContain('Second words');
    expect(onDiskOf('ben', ['Second words'])).toEqual([]);
  });

  it('M27-01: the comments on words that were removed leave the others’ disks too, and come back with them; one not sent yet stays', async () => {
    const l = await lab();
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.cyd}/role`, { role: 'contributor' });
    const id = l.b.shared.change(note(l.open, 'zyxnote of Ben'))!;
    await l.all(l.b, l.a, l.c);
    l.a.shared.change({ do: 'comment', on: id, text: 'zyxanswer of Ada' });
    l.c.shared.change({ do: 'comment', on: id, text: 'zyxown of Cyd' });
    await l.all(l.a, l.c);
    l.b.shared.change({ do: 'remove', id });
    const late = l.c.shared.change({ do: 'comment', on: id, text: 'Not sent yet' })!;
    await l.all(l.b, l.c);
    expect(l.c.records.list('comment', { includeDeleted: true }).map((r) => r.meta.id)).toEqual([late]);
    expect(l.c.issues().held).toMatchObject([{ records: [{ id: late, title: 'Not sent yet' }] }]);
    const onDisk = () => fs.readdirSync(path.join(dir, 'cyd'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
      .flatMap((e) => ['zyxnote', 'zyxanswer', 'zyxown'].filter((w) => fs.readFileSync(path.join(e.parentPath, e.name)).includes(w)));
    // Not only once the database is closed, which empties its journal: ResearchBase may end without that.
    expect(onDiskOf('cyd', ['zyxnote', 'zyxanswer', 'zyxown'])).toEqual([]);
    l.c.close();
    open = open.filter((w) => w !== l.c);
    expect(onDisk()).toEqual([]);
    const c = await l.cyd.workspace(l.cyd.joined);
    l.b.shared.change({ do: 'restore', id });
    await l.all(l.b, c);
    expect(seenIn(c)[0]!.comments.map((x) => x.text).sort()).toEqual(['Not sent yet', 'zyxanswer of Ada', 'zyxown of Cyd']);
  });

  it('a page the form takes but the server would not, for its many lines, is held with the reason and nothing of it is lost', async () => {
    const l = await lab();
    const text = 'a\n'.repeat(95_000);
    const id = l.b.shared.change({ do: 'write-page', projectId: l.open, workId: null, title: 'Many lines', text, handout: false })!;
    await l.all(l.b, l.a);
    expect(l.b.issues().held).toMatchObject([{ reason: 'This is larger than the server takes. Make it smaller, then try again.', records: [{ id }] }]);
    const pages = (w: GroupWorkspace) => seenIn(w, { projectId: l.open });
    expect(words(pages(l.b))).toEqual([['page', text, []]]);
    expect(pages(l.a)).toEqual([]);
    l.b.shared.change({ do: 'edit', id, patch: { text: 'Short' }, seen: { text } });
    await l.all(l.b, l.a);
    expect(pages(l.a)).toMatchObject([{ id, text: 'Short' }]);
    expect(l.b.counts()).toEqual({ waiting: 0, held: 0, conflicts: 0 });
  });

  it('M27-04: the server says when something was written, also to the one who wrote it on a computer with a wrong clock', async () => {
    const l = await lab();
    l.ben.later(3_600_000);
    const id = l.b.shared.change(note(l.open, 'From the future'))!;
    const mine = seenIn(l.b)[0]!.createdAt;
    await l.all(l.b, l.a);
    expect(seenIn(l.a)[0]!.createdAt).not.toBe(mine);
    expect(seenIn(l.b)[0]!.createdAt).toBe(seenIn(l.a)[0]!.createdAt);
    // A change made before that was heard goes on.
    const second = l.b.shared.change({ do: 'comment', on: id, text: 'One' })!;
    late = (p) => { if (p.endsWith('/records') && pushed.join().includes(second)) { late = null; l.b.shared.change({ do: 'edit', id: second, patch: { text: 'Two' }, seen: { text: 'One' } }); } return null; };
    await l.all(l.b, l.b, l.a);
    const said = (w: GroupWorkspace) => seenIn(w)[0]!.comments.map((x) => [x.text, x.createdAt]);
    expect(said(l.a)).toEqual([['Two', expect.any(String)]]);
    expect(said(l.b)).toEqual(said(l.a));
  });

  it('M27-05: a discussion the server refused is let go with what was said in it, and a session without its handout goes on', async () => {
    const l = await lab();
    const role = (r: string) => l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.ben}/role`, { role: r });
    const id = l.b.shared.change({ do: 'start-discussion', projectId: l.open, ...paper, title: 'Refused', text: 'First words' })!;
    const handout = l.b.shared.change({ do: 'write-page', projectId: l.open, workId: null, title: 'Refused too', text: '', handout: true })!;
    const session = l.b.shared.change({ do: 'plan-session', projectId: l.open, ...paper, date: '2027-01-12', presenterId: null, handoutPageId: handout, questions: [] })!;
    await role('viewer');
    await l.all(l.b);
    const { held } = l.b.issues();
    // Each was refused, also what builds on another; written afterwards, a comment waits for its discussion.
    expect(held).toHaveLength(4);
    await role('researcher');
    await l.all(l.b);
    l.b.shared.change({ do: 'comment', on: id, text: 'Later words' });
    await l.all(l.b);
    expect(l.b.counts()).toMatchObject({ waiting: 1, held: 4 });
    for (const h of held.filter((x) => [id, handout].includes(x.records[0]!.id))) l.b.decide({ do: 'discard', id: h.id });
    await l.all(l.b, l.a);
    expect(l.b.counts()).toEqual({ waiting: 0, held: 0, conflicts: 0 });
    // The words are still there for the one who wrote them; only the session reached the others.
    expect(seenIn(l.b).find((i) => i.id === id)).toMatchObject({ removedBy: l.ids.ben, comments: [{ text: 'First words' }, { text: 'Later words' }] });
    expect(seenIn(l.a)).toMatchObject([{ id: session, handoutPageId: null }]);
  });

  it('goes out of sight with its paper, and comes back with it', async () => {
    const l = await lab();
    l.b.shared.change(note(l.pair, 'About this paper'));
    await l.all(l.b, l.a);
    expect(l.a.shared.overview().words).toHaveLength(1);
    l.a.library.change({ do: 'take-out', workId: 'work_shared', projectId: l.pair });
    expect(seenIn(l.a)).toEqual([]);
    expect(l.a.shared.overview().words).toEqual([]);
    expect(() => l.a.shared.change(note(l.pair, 'More'))).toThrow('That is no longer here.');
    await l.all(l.a, l.b);
    expect(seenIn(l.b)).toEqual([]);
    l.a.library.change({ do: 'file', workIds: ['work_shared'], projectId: l.pair, folderId: null });
    await l.all(l.a, l.b);
    expect(words(seenIn(l.b))).toEqual([['shared-annotation', 'About this paper', []]]);
  });

  it('shows no empty shell to someone who may read what was removed and has not been sent it yet', async () => {
    const l = await lab();
    const id = l.b.shared.change({ do: 'start-discussion', projectId: l.open, ...paper, title: 'Lemma 2', text: '' })!;
    await l.all(l.b, l.a);
    expect(words(seenIn(l.a))).toHaveLength(1);
    // As between an admin's new role and the next exchange: only the news is here.
    const { workId, projectId } = l.a.records.get<{ workId: string; projectId: string }>(id)!.data;
    l.a.records.put('discussion', { workId, projectId, withheld: true }, { id, ownerId: 'me' });
    l.a.records.remove(id);
    expect(seenIn(l.a)).toEqual([]);
  });

  it('what somebody was changing when it was removed by its author stays with them', async () => {
    const l = await lab();
    const id = l.b.shared.change({ do: 'start-discussion', projectId: l.open, ...paper, title: 'Lemma 2', text: '' })!;
    await l.ada.api('POST', `/v1/workspaces/${l.ws}/members/${l.ids.cyd}/role`, { role: 'contributor' });
    await l.all(l.b, l.c);
    l.b.shared.change({ do: 'comment', on: id, text: 'Said about it' });
    await l.all(l.b, l.c);
    expect(seenIn(l.c)[0]!.comments).toHaveLength(1);
    l.b.shared.change({ do: 'remove', id });
    l.c.shared.change({ do: 'edit', id, patch: { title: 'Lemma 2 and 3' }, seen: { title: 'Lemma 2' } });
    await l.all(l.b, l.c);
    expect(onDiskOf('cyd', ['Said about it'])).toEqual([]);
    const { held } = l.c.issues();
    expect(held).toMatchObject([{ records: [{ kind: 'discussion', title: 'Lemma 2 and 3' }] }]);
    // Only what was being changed stays, not what others said about it (review M27-01).
    expect(l.c.records.list('comment', { includeDeleted: true })).toEqual([]);
    l.c.decide({ do: 'discard', id: held[0]!.id });
    expect(seenIn(l.c)).toEqual([]);
    expect(JSON.stringify(l.c.records.get(id, { includeDeleted: true }))).not.toContain('Lemma');
    expect(onDiskOf('cyd', ['Lemma 2', 'Said about it'])).toEqual([]);
    await l.all(l.c);
    expect(l.c.counts()).toEqual({ waiting: 0, held: 0, conflicts: 0 });
  });

  it('an idea in a project: written by one member, read with its fields and papers by the others, commented on, changed without writing over, removed and brought back (D-148, ADR 0061)', async () => {
    const l = await lab();
    const idea = { status: 'exploring' as const, fields: { problem: 'Examples are scarce.', hypothesis: 'Two suffice.', gap: '  ' }, workIds: ['work_shared'] };
    const id = l.b.shared.change({ do: 'write-idea', projectId: l.open, title: ' Fewer\n examples ', idea })!;
    await l.all(l.b, l.a, l.c);
    // Fields without text are not sent; the idea is a page of the project, about no single paper.
    const theirs = seenIn(l.c, { projectId: l.open });
    expect(theirs).toEqual([expect.objectContaining({ kind: 'page', title: 'Fewer examples', text: '', workId: null, handout: false, authorId: l.ids.ben, idea: { status: 'exploring', fields: { problem: 'Examples are scarce.', hypothesis: 'Two suffice.' }, workIds: ['work_shared'] } })]);
    expect(seenIn(l.c)).toEqual([]);
    // A viewer reads it and may not write, change or comment; the others may comment.
    expect(theirs[0]!.may).toEqual({ edit: false, remove: false, restore: false, comment: false });
    expect(() => l.c.shared.change({ do: 'write-idea', projectId: l.open, title: 'Mine', idea })).toThrow(/role in this project/);
    l.a.shared.change({ do: 'comment', on: id, text: 'Which two?' });
    await l.all(l.a, l.b, l.c);
    expect(words(seenIn(l.c, { projectId: l.open }))).toEqual([['page', '', ['Which two?']]]);
    expect(l.c.shared.overview().words.find((w) => w.id === id)).toMatchObject({ kind: 'page', words: 'Fewer examples', idea: true });
    // Changed by another member of the project; a form opened before does not write over it.
    const active = { ...idea, status: 'active' as const, fields: { ...idea.fields, evaluation: 'Count the lemmas.' } };
    l.a.shared.change({ do: 'edit', id, patch: { idea: active }, seen: { idea: theirs[0]!.kind === 'page' ? theirs[0]!.idea! : idea } });
    expect(() => l.b.shared.change({ do: 'edit', id, patch: { idea: { ...idea, status: 'paused' } }, seen: { idea: { ...idea, fields: { problem: 'Examples are scarce.', hypothesis: 'Two suffice.' } } } })).not.toThrow();
    await l.all(l.a, l.b, l.a, l.c);
    // Both changed the idea at once: Ben is asked, and the conflict reads as words, not as data.
    const [conflict] = l.b.issues().conflicts;
    expect(conflict).toMatchObject({ field: 'idea' });
    expect(conflict!.theirs).toContain('Status: active');
    expect(conflict!.theirs).toContain('Evaluation plan: Count the lemmas.');
    expect(conflict!.theirs).toContain('Papers it builds on: 1');
    expect(conflict!.theirs).not.toContain('{');
    l.b.decide({ do: 'keep-theirs', id: conflict!.id, mark: conflict!.mark });
    await l.all(l.b, l.a, l.c);
    const after = seenIn(l.c, { projectId: l.open })[0]!;
    expect(after.kind === 'page' && after.idea).toEqual({ status: 'active', fields: { problem: 'Examples are scarce.', hypothesis: 'Two suffice.', evaluation: 'Count the lemmas.' }, workIds: ['work_shared'] });
    // An idea is no handout, and a page does not become an idea by a change.
    expect(() => l.b.shared.change({ do: 'plan-session', projectId: l.open, ...paper, date: '2027-03-01', presenterId: null, handoutPageId: id, questions: [] })).toThrow('An idea is not a handout');
    const page = l.b.shared.change({ do: 'write-page', projectId: l.open, workId: null, title: 'Notation', text: 'One', handout: false })!;
    expect(() => l.b.shared.change({ do: 'edit', id: page, patch: { idea }, seen: {} })).toThrow('That cannot be changed here.');
    // Only papers of its project: the paper of the project for two is in "Pair", not in a project it is not in.
    l.a.records.put('work', { title: 'Only in Pair' }, { id: 'work_pair', ownerId: l.ids.ada });
    l.a.records.put('membership', { workId: 'work_pair', projectId: l.pair, collectionId: null }, { id: 'place_pair2', ownerId: l.ids.ada });
    await l.all(l.a, l.b);
    expect(() => l.b.shared.change({ do: 'write-idea', projectId: l.open, title: 'Elsewhere', idea: { ...idea, workIds: ['work_pair'] } })).toThrow('A paper the idea builds on is not in this project.');
    // Removed by a member who may edit the project, read under "Removed", brought back.
    l.a.shared.change({ do: 'remove', id });
    await l.all(l.a, l.b, l.c);
    // Like a page, it stays readable under "Removed" for the project's members; whoever may edit the project brings it back.
    expect(seenIn(l.c, { projectId: l.open }).find((i) => i.id === id)).toMatchObject({ removedBy: l.ids.ada, may: { restore: false } });
    expect(seenIn(l.b, { projectId: l.open }).find((i) => i.id === id)).toMatchObject({ removedBy: l.ids.ada, may: { restore: true } });
    expect(l.c.shared.overview().words.map((w) => w.id)).not.toContain(id);
    l.b.shared.change({ do: 'restore', id });
    await l.all(l.b, l.c);
    expect(seenIn(l.c, { projectId: l.open }).find((i) => i.id === id)).not.toHaveProperty('removedBy');
  });

  it('the group server keeps an idea only as the template says: a field outside it, a status unknown, too long a text or too many papers is refused', async () => {
    const l = await lab();
    const push = (idea: unknown) => l.ben.api<{ answers: { status: string; reason?: string }[] }>('POST', `/v1/workspaces/${l.ws}/records`, {
      ops: [{ opId: `op-${Math.random().toString(36).slice(2, 10)}`, action: 'create', kind: 'page', id: `page_${Math.random().toString(36).slice(2, 12)}`, baseVersion: 0, projectId: l.open, body: { title: 'An idea', text: '', workId: null, handout: false, idea } }],
    });
    const ok = { status: 'active', fields: { problem: 'P' }, workIds: [] };
    expect((await push(ok)).answers[0]).toMatchObject({ status: 'accepted' });
    for (const bad of [
      { ...ok, fields: { secret: 'not a field of the template' } }, { ...ok, status: 'finished' }, { ...ok, fields: { problem: 'x'.repeat(20_001) } },
      { ...ok, workIds: Array.from({ length: 101 }, (_, i) => `work_${String(i).padStart(4, '0')}`) }, { ...ok, workIds: ['work_shared', 'work_shared'] }, { ...ok, extra: true }, 'an idea', null,
    ]) expect((await push(bad)).answers[0], JSON.stringify(bad).slice(0, 80)).toMatchObject({ status: 'invalid', reason: 'The field idea is not valid.' });
    // Too large as a whole for one record, though each field is within its limit (review R5-6j-08).
    const all = { ...ok, fields: { problem: 'x'.repeat(20_000), motivation: 'x'.repeat(20_000), gap: 'x'.repeat(20_000), hypothesis: 'x'.repeat(20_000), novelty: 'x'.repeat(20_000), merit: 'x'.repeat(20_000), impact: 'x'.repeat(20_000), feasibility: 'x'.repeat(20_000), evaluation: 'x'.repeat(20_000), risks: 'x'.repeat(20_000), venues: 'x'.repeat(20_000) } };
    expect((await push(all)).answers[0]).toMatchObject({ status: 'invalid' });

    // Review R5-6j-09: what the server itself decides, pinned as it is. A viewer may not write an idea.
    const asCyd = await l.cyd.api<{ answers: { status: string; reason?: string }[] }>('POST', `/v1/workspaces/${l.ws}/records`, {
      ops: [{ opId: 'op-cyd-idea', action: 'create', kind: 'page', id: 'page_cydidea01', baseVersion: 0, projectId: l.open, body: { title: 'Mine', text: '', workId: null, handout: false, idea: ok } }],
    });
    expect(asCyd.answers[0]!.status).not.toBe('accepted');
    // "An idea is not a handout" and "a page becomes an idea only by being written again" are kept by the program
    // (ADR 0061): the server, which gives no one more access by them, takes such records from a member who may write.
    const op = (o: Record<string, unknown>) => l.ben.api<{ answers: { status: string }[] }>('POST', `/v1/workspaces/${l.ws}/records`, { ops: [{ opId: `op-${Math.random().toString(36).slice(2, 10)}`, ...o }] });
    expect((await op({ action: 'create', kind: 'page', id: 'page_plain0001', baseVersion: 0, projectId: l.open, body: { title: 'Plain', text: 'T', workId: null, handout: false } })).answers[0]).toMatchObject({ status: 'accepted' });
    expect((await op({ action: 'edit', kind: 'page', id: 'page_plain0001', baseVersion: 1, projectId: l.open, body: { title: 'Plain', text: 'T', workId: null, handout: false, idea: ok } })).answers[0]).toMatchObject({ status: 'accepted' });
    expect((await op({ action: 'create', kind: 'session', id: 'sess_handidea1', baseVersion: 0, projectId: l.open, body: { workId: 'work_shared', date: '2027-01-12', presenterId: null, handoutPageId: 'page_plain0001', archived: false, questions: [] } })).answers[0]).toMatchObject({ status: 'accepted' });
  });

  it('a reading session with a handout written by hand, returned for the next reader (READ-PTHR-10, TC-RD-15)', async () => {
    const l = await lab();
    // All written before anything was sent: each goes after what it names.
    const page = l.b.shared.change({ do: 'write-page', projectId: l.open, ...paper, title: 'Handout', text: '# Claims\n\n1. See p. 3.\n\n**For discussion:** why n > 1?', handout: true })!;
    const session = { do: 'plan-session' as const, projectId: l.open, ...paper, date: '2027-01-12', presenterId: l.ids.ben, handoutPageId: page, questions: [' Why n > 1? ', ' '] };
    const id = l.b.shared.change(session)!;
    l.b.shared.change({ do: 'comment', on: page, text: 'Please read before.' });
    await l.all(l.b, l.c);
    expect(seenIn(l.c, { projectId: l.open })).toMatchObject([{ kind: 'page', handout: true, workId: 'work_shared', comments: [{ text: 'Please read before.' }] }, { kind: 'session', handoutPageId: page, questions: ['Why n > 1?'], archived: false }]);
    // It is found at the paper too, by whoever reads it next.
    expect(seenIn(l.c).map((i) => i.kind)).toEqual(['page', 'session']);
    l.b.shared.change({ do: 'edit', id, patch: { archived: true }, seen: { archived: false } });
    await l.all(l.b, l.c);
    expect(seenIn(l.c)[1]).toMatchObject({ archived: true });
    const elsewhere = l.b.shared.change({ do: 'write-page', projectId: l.pair, workId: null, title: 'Other', text: '', handout: false })!;
    for (const handoutPageId of [elsewhere, id, 'none_here']) expect(() => l.b.shared.change({ ...session, handoutPageId })).toThrow('The handout is not a page of this project.');
    expect(() => l.b.shared.change({ do: 'edit', id, patch: { handoutPageId: elsewhere }, seen: { handoutPageId: page } })).toThrow('The handout is not a page of this project.');
    expect(() => l.b.shared.change({ do: 'comment', on: id, text: 'On a session' })).toThrow('That is no longer here.');
    expect(() => l.b.shared.change({ do: 'comment', on: page, text: '  ' })).toThrow('Write something first.');
    const [comment] = seenIn(l.b)[0]!.comments;
    expect(() => l.b.shared.change({ do: 'edit', id: comment!.id, patch: { text: ' ' }, seen: { text: comment!.text } })).toThrow('Write something first.');
  });

  it('a decision names people and pages', async () => {
    const l = await lab();
    const write = (title: string) => l.b.shared.change({ do: 'write-page', projectId: l.open, ...paper, title, text: '', handout: true })!;
    const [first, second] = [write('First sheet'), write('Second sheet')];
    const id = l.b.shared.change({ do: 'plan-session', projectId: l.open, ...paper, date: '2027-01-12', presenterId: l.ids.ben, handoutPageId: null, questions: [] })!;
    await l.all(l.b, l.a);
    const seen = { presenterId: l.ids.ben, handoutPageId: null };
    l.b.shared.change({ do: 'edit', id, patch: { presenterId: null, handoutPageId: first }, seen });
    l.a.shared.change({ do: 'edit', id, patch: { presenterId: l.ids.ada, handoutPageId: second }, seen });
    await l.all(l.a, l.b);
    const shown = Object.fromEntries(l.b.issues().conflicts.map((c) => [c.field, [c.mine, c.theirs]]));
    expect(shown).toEqual({ presenterId: ['Not decided', expect.stringMatching(/^Ada/)], handoutPageId: ['First sheet', 'Second sheet'] });
  });

  it('goes with the project when access to it ends, what was not sent included, and stays elsewhere', async () => {
    const l = await lab();
    l.a.shared.change(note(l.pair, 'Pair zyxmarker'));
    l.a.shared.change(note(l.open, 'Open words'));
    await l.all(l.a, l.b);
    l.b.shared.change(note(l.pair, 'Unsent zyxmarker'));
    await l.choose();
    // First heard of without the proof: not shown, kept, not sent.
    rewrite = (p, json) => (p.endsWith('/records') && json.scope ? { ...json, scope: { ...(json.scope as object), statements: [] } } : json);
    pushed = [];
    await l.b.exchange();
    expect(words(seenIn(l.b))).toEqual([['shared-annotation', 'Open words', []]]);
    expect(l.b.records.list('shared-annotation')).toHaveLength(3);
    rewrite = null;
    await l.b.exchange();
    expect(words(seenIn(l.b))).toEqual([['shared-annotation', 'Open words', []]]);
    expect(l.b.records.list('shared-annotation', { includeDeleted: true })).toHaveLength(1);
    expect(l.b.ended).toMatchObject([{ projectId: l.pair, removed: true, unsent: 1 }]);
    const files = fs.readdirSync(l.ben.root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((f) => fs.readFileSync(f).includes('zyxmarker'))).toEqual([]);
  });
});
