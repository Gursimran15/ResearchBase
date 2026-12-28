import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import type { Annotation } from '@researchbase/domain/types';
import { GroupWorkspace } from '../../core/src/service/groupServer';
import { openDatabase } from '../../core/src/db/sqlite';
import type { FetchLike } from '../../core/src/net/gateway';
import { InProcessExtractor } from '../../core/src/pdf/inProcess';
import { LocalCore } from '../../core/src/service/localCore';
import { syntheticPdf } from '../../core/src/testing';
import { openServer } from './bootstrap';
import { oidcVerifier } from './identity';
import { generateKeys, type ServerKeys } from './keys';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';
import { memoryRateLimiter } from './rateLimit';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp } from './testing/idp';

/**
 * Reading a group's PDF with one's own notes (B-08, ADR 0023, TC-SHR-01, TC-SHR-03, TC-SHR-05): two whole cores, the
 * server's application, sign-ins at a real OpenID provider on this computer, a real PDF and databases on disk. Only the
 * network between the gateway and the application is a direct call.
 */
const ORIGIN = 'http://127.0.0.1:8787';
const RESOURCES = path.dirname(createRequire(path.resolve('../core/package.json')).resolve('pdfjs-dist/package.json'));
let idp: TestIdp;
let keys: ServerKeys;
let dir: string;
let db: SqliteDb;
let app: Hono;
let open: LocalCore[] = [];

beforeAll(async () => {
  idp = await startTestIdp();
  keys = (await generateKeys()).keys;
});
afterAll(async () => { await idp.close(); });
beforeEach(async () => {
  unconfirmed = false;
  server = null;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-reading-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  app = (
    await openServer({
      workspaceCreators: 'anyone', db, blobs: new FileBlobs(path.join(dir, 'server-files')), keys, now: () => new Date().toISOString(), origin: ORIGIN,
      identity: oidcVerifier([{ issuer: idp.issuer, clientId: DESKTOP_CLIENT_ID }]), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    })
  ).app;
});
afterEach(() => {
  for (const c of open) c.close();
  open = [];
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** The server's signed statement that access ended is held back: the end is known and not confirmed (D-71). */
let unconfirmed = false;
/** How the server fails: not reached, taking the question without an answer, or answering that it is busy; or refuses. */
let server: 'away' | 'silent' | 'busy' | 'refuses' | null = null;
let release = () => {};
const network: FetchLike = async (url, init) => {
  if (new URL(url).origin !== ORIGIN) return fetch(url, init as RequestInit);
  if (server === 'away') throw new TypeError('fetch failed');
  if (server === 'busy') return Response.json({ code: 'busy', message: 'Busy' }, { status: 503 });
  if (server === 'refuses') return Response.json({ code: 'not-found', message: 'Not found. Check the invitation, or ask whoever invited you.' }, { status: 404 });
  if (server === 'silent') await new Promise<void>((r) => { release = r; });
  const r = await app.request(url, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}) });
  if (!unconfirmed || init.method !== 'GET' || !new URL(url).pathname.endsWith('/records')) return r;
  const json = (await r.json()) as { scope?: object };
  return Response.json({ ...json, ...(json.scope ? { scope: { ...json.scope, statements: [] } } : {}) }, { status: r.status });
};

const secrets = new Map<string, Map<string, string>>();
async function person(who: string): Promise<{ core: LocalCore; extractor: InProcessExtractor; home: string }> {
  const home = path.join(dir, who);
  const mine = secrets.get(home) ?? secrets.set(home, new Map()).get(home)!;
  const extractor = new InProcessExtractor(RESOURCES);
  const core = await LocalCore.open({
    dataDir: home, network: { fetch: network }, extractor,
    host: {
      secrets: { get: async (k) => mine.get(k) ?? null, set: async (k, v) => { mine.set(k, v); }, delete: async (k) => { mine.delete(k); } },
      openBrowser: async (url) => { await fetch(await idp.browse(url, who)); return true; },
    },
  });
  open.push(core);
  return { core, extractor, home };
}
const shut = (c: LocalCore) => { c.close(); open = open.filter((x) => x !== c); };
const until = async (what: () => boolean) => { for (let i = 0; i < 400 && !what(); i++) await new Promise((r) => setTimeout(r, 10)); expect(what()).toBe(true); };

const INSIDE = 'zyxinside partition of graphs';
const DOI = '10.1234/reading';

/** Ada shares a paper and its PDF with a project; Ben has joined and exchanged. */
async function lab() {
  const ada = await person('ada');
  const { workspaceId: ws } = await ada.core.groupCreate(ORIGIN, 'Synthetic lab', idp.issuer);
  await ada.core.groupSetSchedule({ frequency: 'manual', minutes: 15 });
  await ada.core.groupAdminChange(ws, { do: 'create-project', name: 'Shared', visibility: 'group' });
  const view = await ada.core.groupAdmin(ws);
  const project = view.projects[0]!;
  await ada.core.groupAdminChange(ws, { do: 'file-policy', projectId: project.id, policy: 'any-audience' });
  await ada.core.groupExchange();
  const { workId: mine } = await ada.core.importPdf(syntheticPdf([['A study of reading together', INSIDE], ['Second page', 'More of it.']]), 'Study.pdf');
  await ada.core.whenTextReady();
  await ada.core.updateWork(mine, { title: 'A study of reading together', doi: DOI });
  await ada.core.groupAddPapers(ws, [mine], project.id, null);
  await ada.core.groupExchange();
  const workId = (await ada.core.groupLibrary(ws)).papers[0]!.id;
  const version = ada.core.getSnapshot().works[0]!.versions[0]!.version;
  expect(await ada.core.groupShareVersion(ws, version.id, { workId, projectId: project.id, kind: 'pdf', label: 'Preprint', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true })).toMatchObject({ shared: true });
  const { invitation } = await ada.core.groupInvite(ws, { role: 'researcher', days: 1, email: 'ben@example.org' });
  const ben = await person('ben');
  await ben.core.groupJoin(invitation, idp.issuer);
  await ben.core.groupSetSchedule({ frequency: 'manual', minutes: 15 });
  await ben.core.groupExchange();
  const { versions } = await ben.core.groupVersions(ws, workId, true);
  /** Another PDF of Ada's, shared under a paper of the group. */
  const share = async (text: string, o: { workId?: string; projectId?: string } = {}) => {
    const { workId: own } = await ada.core.importPdf(syntheticPdf([[text]]), `${text}.pdf`);
    await ada.core.whenTextReady();
    const v = ada.core.getSnapshot().works.find((w) => w.work.id === own)!.versions[0]!.version.id;
    const how = { workId: o.workId ?? workId, projectId: o.projectId ?? project.id, kind: 'pdf' as const, label: text, rights: { basis: 'own-work' as const, licence: '', unpublished: false, institutionApproved: false }, confirmed: true };
    const r = await ada.core.groupShareVersion(ws, v, how);
    expect(r).toMatchObject({ shared: true });
    return (r as { versionId: string }).versionId;
  };
  return { ada, ben, ws, workId, project, share, versionId: versions[0]!.id };
}
type Lab = Awaited<ReturnType<typeof lab>>;
type Inner = { citedInGroup: Map<string, { texts: Map<string, unknown> }>; groupsHere: { textHere: (...a: string[]) => unknown }; inPieces: (work: Generator<undefined, unknown>) => Promise<unknown> };

async function note(l: Lab, core: LocalCore, id: string, body: string, quote = 'partition of graphs'): Promise<string> {
  const map = await core.groupText(l.ws, l.workId, l.versionId);
  const start = map.pages[0]!.text.indexOf(quote);
  expect(start).toBeGreaterThanOrEqual(0);
  return core.addAnnotation({ workId: id, anchor: { versionId: l.versionId, pieceId: 'page-1', page: 1, start, end: start + quote.length, quote, prefix: 'zyxaround', suffix: '' }, category: 'question', body, audience: { kind: 'private' } });
}
const filesOf = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesOf(path.join(d, e.name)) : [path.join(d, e.name)]));
/** In how many files under a folder these characters stand. */
const holds = (d: string, words: string) => filesOf(d).filter((f) => fs.readFileSync(f).includes(words)).length;
const tableOf = (home: string, where: string, sql: string) => filesOf(path.join(home, where)).filter((f) => path.basename(f) === 'workspace.db').flatMap((f) => {
  const d = openDatabase(f);
  try { return d.prepare(sql).all(); } finally { d.close(); }
});
/** Ben is taken out of the project, or of the group, and his computer hears of it. */
async function ends(l: Lab, how: 'project' | 'group'): Promise<void> {
  if (how === 'project') {
    const p = (await l.ada.core.groupAdmin(l.ws)).projects.find((x) => x.id === l.project.id)!;
    await l.ada.core.groupAdminChange(l.ws, { do: 'project-access', projectId: p.id, version: p.version, ownerId: p.ownerId, visibility: 'private', selectedMemberIds: [], roleOverrides: {} });
  } else {
    const him = (await l.ada.core.groupAdmin(l.ws)).members.find((m) => m.email === 'ben@example.org')!;
    await l.ada.core.groupAdminChange(l.ws, { do: 'remove-member', memberId: him.id });
  }
}

describe('a group’s PDF read here', () => {
  it('opens with its text, takes the person’s notes and progress, and none of that is the group’s or the library’s', async () => {
    const l = await lab();
    const { core, extractor } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    expect(extractor.calls).toBe(1);
    const read = core.getSnapshot().groupPapers!;
    expect(read).toMatchObject([{
      work: { id, title: 'A study of reading together', doi: DOI }, group: { workspaceId: l.ws, workId: l.workId, name: 'Synthetic lab', usable: true },
      versions: [{ fileAvailable: true, version: { id: l.versionId, kind: 'pdf', label: 'Preprint', text: { state: 'ready', pages: 2 } } }],
    }]);
    expect(core.getSnapshot().capabilities).toMatchObject({ groupWorkspaces: true, sync: true });
    // It is no paper of the library, and not found there.
    expect(core.getSnapshot().works).toEqual([]);
    expect(core.searchIds('reading together')).toEqual([]);
    expect(read[0]!.reader!.status).toBe('reading');
    const a = await note(l, core, id, 'zyxmynote: is it balanced?');
    await core.setPieceState(id, 'page-1', 'read');
    expect(core.getSnapshot().annotations).toEqual([]);
    core.focusWorks([id]);
    expect(core.getSnapshot().annotations).toMatchObject([{ id: a, workId: id, audience: { kind: 'private' } }]);
    expect(core.getSnapshot().groupPapers![0]!.reader).toMatchObject({ lastPiece: 'page-1', status: 'reading' });
    expect(core.ownAnnotations([id])).toHaveLength(1);
    // Opened again: not read again, and one paper still.
    await core.setReadingStatus([id], 'read');
    expect(await core.groupRead(l.ws, l.workId, l.versionId)).toBe(id);
    expect(core.getSnapshot().groupPapers![0]!.reader!.status).toBe('read');
    expect([extractor.calls, core.getSnapshot().groupPapers!.length]).toEqual([1, 1]);

    await core.groupExchange();
    await l.ada.core.groupExchange();
    // Found again after a restart, also without the server.
    shut(core);
    expect([holds(path.join(l.ben.home, 'groups'), 'zyxmynote'), holds(l.ada.home, 'zyxmynote'), holds(path.join(dir, 'server-files'), 'zyxmynote'), fs.readFileSync(path.join(dir, 'server.sqlite')).includes('zyxmynote')]).toEqual([0, 0, 0, false]);
    expect(holds(path.join(l.ben.home, 'workspaces'), 'zyxmynote')).toBeGreaterThan(0);
    // The file and its text are in the group's copy only.
    expect(tableOf(l.ben.home, 'workspaces', 'select version_id from text_map')).toEqual([]);
    expect(tableOf(l.ben.home, 'groups', 'select version_id from text_map')).toEqual([{ version_id: l.versionId }]);
    expect(tableOf(l.ben.home, 'workspaces', 'select hash from file')).toEqual([]);
    const again = await person('ben');
    expect(again.core.getSnapshot().groupPapers).toMatchObject([{ work: { id } }]);
    await until(() => again.core.getSnapshot().groupPapers![0]!.group!.usable);
    expect((await again.core.groupText(l.ws, l.workId, l.versionId)).pages[0]!.text).toContain(INSIDE);
    expect((await again.core.groupOpenVersion(l.ws, l.workId, l.versionId)).bytes.length).toBeGreaterThan(100);
    expect(again.extractor.calls).toBe(0);
  });

  it('a place in the text is confirmed as in the library; what is not this paper’s is refused', async () => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    const a = await note(l, core, id, 'Here');
    await expect(core.confirmAnnotationPlace(a, { versionId: l.versionId, page: 1, start: 0, end: 5 })).rejects.toThrow(/is where it was made/);
    const anchor = (v: string) => ({ versionId: v, pieceId: 'page-1', page: 1, start: 0, end: 3, quote: 'abc', prefix: '', suffix: '' });
    const add = (workId: string, v: string) => core.addAnnotation({ workId, anchor: anchor(v), category: 'note', body: '', audience: { kind: 'private' } });
    await expect(add(id, 'ver_other')).rejects.toThrow(/another paper/);
    await expect(add('gp_unknown', l.versionId)).rejects.toThrow(/Unknown/);
    await expect(core.setReadingStatus([l.workId], 'read')).rejects.toThrow(/Unknown/);
    await expect(core.groupRead(l.ws, l.workId, 'ver_other')).rejects.toThrow(/not listed/);
    await expect(core.groupRead(l.ws, 'work_other', l.versionId)).rejects.toThrow();
    expect(core.getSnapshot().groupPapers).toHaveLength(1);
  });

  it('a file that is withdrawn can be read no more, and its text goes with it; the notes stay', async () => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, 'Mine');
    const grant = (await l.ada.core.groupVersions(l.ws, l.workId, true)).versions[0]!.grants[0]!;
    await l.ada.core.groupWithdrawGrant(l.ws, grant.id);
    await core.groupVersions(l.ws, l.workId, true);
    await until(() => core.getSnapshot().groupPapers![0]!.group!.usable === false);
    expect(core.getSnapshot().groupPapers![0]!.versions[0]!.fileAvailable).toBe(false);
    await expect(core.groupText(l.ws, l.workId, l.versionId)).rejects.toThrow(/not listed/);
    expect(core.ownAnnotations([id])).toHaveLength(1);
    shut(core);
    expect(tableOf(l.ben.home, 'groups', 'select version_id from text_map')).toEqual([]);
  });

  it.each(['withdrawn', 'policy', 'place'] as const)('M29-04: a file shared no more (%s) is not opened from the copy kept here, whether or not an exchange came first', async (how) => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, 'Mine');
    if (how === 'withdrawn') await l.ada.core.groupWithdrawGrant(l.ws, (await l.ada.core.groupVersions(l.ws, l.workId, true)).versions[0]!.grants[0]!.id);
    else if (how === 'policy') await l.ada.core.groupAdminChange(l.ws, { do: 'file-policy', projectId: l.project.id, policy: 'none' });
    else {
      // Ada files it in a project only she sees, and takes it out of the one Ben sees.
      await l.ada.core.groupAdminChange(l.ws, { do: 'create-project', name: 'Hers', visibility: 'private' });
      await l.ada.core.groupExchange();
      const hers = (await l.ada.core.groupAdmin(l.ws)).projects.find((p) => p.name === 'Hers')!.id;
      await l.ada.core.groupChange(l.ws, { do: 'file', workIds: [l.workId], projectId: hers, folderId: null });
      await l.ada.core.groupExchange();
      await l.ada.core.groupChange(l.ws, { do: 'take-out', workId: l.workId, projectId: l.project.id });
      await l.ada.core.groupExchange();
    }
    // What the reader calls, without an exchange and without looking at the list of files.
    const calls = [() => core.groupText(l.ws, l.workId, l.versionId), () => core.groupOpenVersion(l.ws, l.workId, l.versionId)];
    // Each is the first to ask in one of the cases: the first answer takes the copy away for both.
    for (const call of how === 'withdrawn' ? calls : calls.reverse()) await expect(call()).rejects.toThrow(/not listed|no longer/);
    await until(() => core.getSnapshot().groupPapers![0]!.group!.usable === false);
    // A note begun before he heard of it is still saved: it is his.
    const { anchor } = core.ownAnnotations([id])[0]!;
    await core.addAnnotation({ workId: id, anchor, category: 'note', body: 'Written meanwhile', audience: { kind: 'private' } });
    expect(core.ownAnnotations([id]).map((a) => a.body).sort()).toEqual(['Mine', 'Written meanwhile']);
    expect(tableOf(l.ben.home, 'groups', 'select version_id from text_map')).toEqual([]);
  });

  it('M29-04: after an exchange the copy of a withdrawn file is gone without anyone opening anything', async () => {
    const l = await lab();
    const { core } = l.ben;
    await core.groupRead(l.ws, l.workId, l.versionId);
    await l.ada.core.groupWithdrawGrant(l.ws, (await l.ada.core.groupVersions(l.ws, l.workId, true)).versions[0]!.grants[0]!.id);
    await core.groupExchange();
    await until(() => core.getSnapshot().groupPapers![0]!.group!.usable === false);
    expect(tableOf(l.ben.home, 'groups', 'select version_id from text_map')).toEqual([]);
    expect(filesOf(path.join(l.ben.home, 'groups')).filter((f) => /^[0-9a-f]{64}$/.test(path.basename(f)))).toEqual([]);
  });

  it('M29-04: what the server refuses to tell about is not opened from the copy kept here', async () => {
    const l = await lab();
    const { core } = l.ben;
    await core.groupRead(l.ws, l.workId, l.versionId);
    server = 'refuses';
    await expect(core.groupText(l.ws, l.workId, l.versionId)).rejects.toThrow('Not found. Check the invitation, or ask whoever invited you.');
    await expect(core.groupOpenVersion(l.ws, l.workId, l.versionId)).rejects.toThrow('Not found. Check the invitation, or ask whoever invited you.');
  });

  it.each(['away', 'silent', 'busy'] as const)('M29-04: while the server is %s the copy kept here opens, as last heard', async (how) => {
    const l = await lab();
    const { core } = l.ben;
    await core.groupRead(l.ws, l.workId, l.versionId);
    server = how;
    const from = Date.now();
    expect((await core.groupText(l.ws, l.workId, l.versionId)).pages[0]!.text).toContain(INSIDE);
    expect(Date.now() - from).toBeLessThan(8_000);
    if (how !== 'silent') expect((await core.groupOpenVersion(l.ws, l.workId, l.versionId)).bytes.length).toBeGreaterThan(100);
    server = null;
    release();
  });

  it('M29-05: a group taken off this computer, its member removed and invited again: the quotations of the first time go', async () => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, 'Of the first time');
    await core.groupRemove(l.ws);
    // His access has not ended, as far as anyone knows here: it stays as it was.
    expect(core.ownAnnotations([id])).toMatchObject([{ body: 'Of the first time', anchor: { quote: 'partition of graphs' } }]);
    await ends(l, 'group');
    const { invitation } = await l.ada.core.groupInvite(l.ws, { role: 'researcher', days: 1, email: 'ben@example.org' });
    await core.groupJoin(invitation, idp.issuer);
    await core.groupExchange();
    await until(() => core.getSnapshot().groupPapers === undefined);
    expect(core.paperNotes(core.getSnapshot().works[0]!.work.id)).toMatchObject([{ body: 'Your annotation in Synthetic lab\n\nOf the first time' }]);
    expect(holds(path.join(l.ben.home, 'workspaces'), 'zyxaround')).toBe(0);
  });

  it('M29-05: a group is not taken off while what was written about its papers could not be moved yet', async () => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, 'Still to be moved');
    await ends(l, 'project');
    const fails = vi.spyOn(LocalCore.prototype as unknown as { letGroupPapersGo(): void }, 'letGroupPapersGo').mockImplementation(() => { throw new Error('the disk is full'); });
    await core.groupExchange();
    await expect(core.groupRemove(l.ws)).rejects.toThrow(/could not be moved to your library/);
    expect(core.getSnapshot().groups!.groups).toHaveLength(1);
    fails.mockRestore();
    await core.groupRemove(l.ws);
    expect(core.getSnapshot().groups?.groups ?? []).toEqual([]);
    expect(core.paperNotes(core.getSnapshot().works[0]!.work.id)).toMatchObject([{ body: 'Your annotation in Synthetic lab\n\nStill to be moved' }]);
  });

  it('an export of everything holds their own words about a paper of the group, not its quotations; one of some papers holds neither', async () => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    expect(core.writtenRecords(null).groupPapers).toEqual([]);
    await note(l, core, id, 'zyxowned words');
    const all = core.writtenRecords(null);
    expect(all.groupPapers).toEqual([{ group: 'Synthetic lab', citation: expect.objectContaining({ title: 'A study of reading together', doi: DOI }), notes: ['Your annotation in Synthetic lab\n\nzyxowned words'] }]);
    expect(all).toMatchObject({ annotations: [], readers: [], versions: [] });
    // Nothing of the group but the paper's citation and the group's name: no quotation, no place, no identifier.
    const text = JSON.stringify(all);
    for (const s of ['partition of graphs', 'zyxaround', l.ws, l.workId, l.versionId, id]) expect(text).not.toContain(s);
    expect(core.writtenRecords([id])).toMatchObject({ annotations: [], groupPapers: [] });
  });

  it('M29-05: the person keeps only their own words when they ask, with the file shared or not; nothing else is touched', async () => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, 'zyxowned words');
    await core.setReadingStatus([id], 'read');
    await l.ada.core.groupWithdrawGrant(l.ws, (await l.ada.core.groupVersions(l.ws, l.workId, true)).versions[0]!.grants[0]!.id);
    await core.groupExchange();
    expect(core.getSnapshot().groupPapers).toHaveLength(1);
    expect(core.groupLetPaperGo(id)).toBe(true);
    expect(core.getSnapshot().groupPapers).toBeUndefined();
    // Their own wish is not told to them as an end of access.
    expect(core.getSnapshot().notices.map((n) => n.text).join()).not.toContain('ended');
    expect(core.paperNotes(core.getSnapshot().works[0]!.work.id)).toMatchObject([{ body: 'Your annotation in Synthetic lab\n\nzyxowned words' }]);
    expect(holds(path.join(l.ben.home, 'workspaces'), 'zyxaround')).toBe(0);
    expect(() => core.groupLetPaperGo(id)).toThrow(/Unknown paper/);
    expect(() => core.groupLetPaperGo(core.getSnapshot().works[0]!.work.id)).toThrow(/Unknown paper/);
    expect((await core.groupLibrary(l.ws)).papers).toHaveLength(1);
  });

  it('M29-05: taken off and joined again as the same member: notes, quotations and places are as they were', async () => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, 'Still his');
    await core.groupRemove(l.ws);
    await core.groupAttach(ORIGIN, idp.issuer);
    await core.groupExchange();
    await core.groupVersions(l.ws, l.workId, true);
    await until(() => core.getSnapshot().groupPapers?.[0]?.group?.usable === true);
    expect(core.ownAnnotations([id])).toMatchObject([{ body: 'Still his', anchor: { quote: 'partition of graphs' } }]);
  });

  it('two versions of a paper are one paper here, the one opened last shown last; a supplement is not read', async () => {
    const l = await lab();
    const { core, extractor } = l.ben;
    const second = await l.share('zyxaccepted version');
    const extra = await l.share('Supplement');
    await db.run("UPDATE file_version SET kind = 'supplement' WHERE id = ?", [extra]);
    await core.groupVersions(l.ws, l.workId, true);
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    expect(await core.groupRead(l.ws, l.workId, second)).toBe(id);
    const order = () => core.getSnapshot().groupPapers!.map((p) => p.versions.map((v) => v.version.id));
    expect(order()).toEqual([[l.versionId, second]]);
    await core.groupRead(l.ws, l.workId, l.versionId);
    expect(order()).toEqual([[second, l.versionId]]);
    expect(extractor.calls).toBe(2);
    await expect(core.groupRead(l.ws, l.workId, extra)).rejects.toThrow(/Only a PDF can be read here/);
    expect([order(), extractor.calls]).toEqual([[[second, l.versionId]], 2]);
    // One of the two withdrawn: the paper can still be read.
    const grant = (await l.ada.core.groupVersions(l.ws, l.workId, true)).versions.find((v) => v.id === second)!.grants[0]!;
    await l.ada.core.groupWithdrawGrant(l.ws, grant.id);
    await core.groupVersions(l.ws, l.workId, true);
    await until(() => core.getSnapshot().groupPapers![0]!.versions[0]!.fileAvailable === false);
    expect(core.getSnapshot().groupPapers).toMatchObject([{ group: { usable: true }, versions: [{ fileAvailable: false }, { fileAvailable: true }] }]);
  });

  it('a PDF whose text cannot be read is said so; one taken away while it was read is neither shown nor kept', async () => {
    const l = await lab();
    const { core, extractor } = l.ben;
    const extract = vi.spyOn(extractor, 'extract').mockResolvedValueOnce({ ok: false, reason: 'damaged', message: 'it is damaged' } as never);
    await expect(core.groupRead(l.ws, l.workId, l.versionId)).rejects.toThrow(/The text of this PDF could not be read \(it is damaged\).*Save a copy of it instead/);
    const real = extract.getMockImplementation() ?? InProcessExtractor.prototype.extract.bind(extractor);
    extract.mockImplementationOnce(async (f) => {
      const r = await real(f);
      const grant = (await l.ada.core.groupVersions(l.ws, l.workId, true)).versions[0]!.grants[0]!;
      await l.ada.core.groupWithdrawGrant(l.ws, grant.id);
      await core.groupVersions(l.ws, l.workId, true);
      return r;
    });
    await expect(core.groupRead(l.ws, l.workId, l.versionId)).rejects.toThrow(/no longer shared with you/);
    expect(core.getSnapshot().groupPapers).toBeUndefined();
    shut(core);
    expect(tableOf(l.ben.home, 'groups', 'select version_id from text_map')).toEqual([]);
  });

  it('a listing that changed between the text and the paper makes no paper', async () => {
    const l = await lab();
    const { core } = l.ben;
    const none = vi.spyOn(GroupWorkspace.prototype, 'readable').mockReturnValue([]);
    await expect(core.groupRead(l.ws, l.workId, l.versionId)).rejects.toThrow(/no longer shared with you/);
    none.mockRestore();
    expect(core.getSnapshot().groupPapers).toBeUndefined();
  });

  it('while an end of access is not confirmed, or the copy was away too long, nothing of it is shown and nothing is let go', async () => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, 'Kept meanwhile');
    const usable = () => core.getSnapshot().groupPapers?.[0]?.group?.usable;
    const away = vi.spyOn(GroupWorkspace.prototype as unknown as { away: string | null }, 'away', 'get').mockReturnValue('offline');
    await expect(core.groupText(l.ws, l.workId, l.versionId)).rejects.toThrow();
    (core as unknown as { groupsHere: { changed(): void } }).groupsHere.changed();
    await until(() => usable() === false);
    away.mockRestore();
    unconfirmed = true;
    await ends(l, 'project');
    await core.groupExchange();
    await until(() => core.getSnapshot().groups!.groups[0]!.ended?.length === 1);
    expect(usable()).toBe(false);
    await expect(core.groupText(l.ws, l.workId, l.versionId)).rejects.toThrow();
    expect([core.ownAnnotations([id]).length, core.getSnapshot().works]).toEqual([1, []]);
    unconfirmed = false;
    await core.groupExchange();
    await until(() => core.getSnapshot().groupPapers === undefined);
    expect(core.getSnapshot().works).toHaveLength(1);
  });

  it('taken off this computer by the person, the group leaves their notes, which are there when it is back', async () => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, 'Mine');
    await core.groupRemove(l.ws);
    expect(core.getSnapshot().groupPapers).toMatchObject([{ work: { id }, group: { usable: false } }]);
    expect(core.ownAnnotations([id])).toHaveLength(1);
    expect(core.getSnapshot().works).toEqual([]);
    await core.groupAttach(ORIGIN, idp.issuer);
    await core.groupExchange();
    await core.groupVersions(l.ws, l.workId, true);
    expect(await core.groupRead(l.ws, l.workId, l.versionId)).toBe(id);
    expect(core.getSnapshot().groupPapers![0]!.group!.usable).toBe(true);
  });
});

describe('when access to it ends (D-46)', () => {
  it.each(['project', 'group'] as const)('the %s: the person’s own words stay in their library with the citation; quotations, places and progress go', async (how) => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, 'My own question');
    await note(l, core, id, '');
    const rect = { x: 0.1234567, y: 0.2, w: 0.3, h: 0.1 };
    await core.addAnnotation({ workId: id, anchor: { versionId: l.versionId, pieceId: 'page-1', figureId: 'page-1', page: 1, rect }, category: 'note', body: 'On the drawing', audience: { kind: 'private' } });
    const thrown = await note(l, core, id, 'zyxthrownaway');
    await core.deleteAnnotation(thrown);
    await core.updatePass3(id, { rebuild: 'Rebuilt by me' });
    await core.setPieceState(id, 'page-1', 'read');
    core.focusWorks([id]);
    await ends(l, how);
    await core.groupExchange();
    const s = core.getSnapshot();
    expect([s.groupPapers, s.annotations]).toEqual([undefined, []]);
    expect(s.works).toMatchObject([{ work: { title: 'A study of reading together', doi: DOI, abstract: '', importedFrom: 'shared' }, versions: [], reader: null }]);
    const kept = core.paperNotes(s.works[0]!.work.id);
    expect(kept.map((n) => n.body).sort()).toEqual(['Your annotation in Synthetic lab\n\nMy own question', 'Your annotation in Synthetic lab\n\nOn the drawing', 'Your reading notes in Synthetic lab\n\nRebuilt from memory:\nRebuilt by me']);
    expect(kept.every((n) => n.origin.kind === 'user')).toBe(true);
    expect(s.notices.map((n) => n.text).join()).toContain('Your access to a paper of “Synthetic lab” ended.');
    expect(core.searchIds('My own question')).toEqual([s.works[0]!.work.id]);
    // Another exchange finds nothing more to do.
    await core.groupExchange();
    expect(core.paperNotes(s.works[0]!.work.id)).toHaveLength(3);
    // Already while ResearchBase runs, the journal of the database included.
    for (const words of ['zyxaround', '"quote"']) expect([words, holds(path.join(l.ben.home, 'workspaces'), words)]).toEqual([words, 0]);
    shut(core);
    for (const words of ['zyxaround', 'zyxthrownaway', '"quote"', 'page-1', '0.1234567']) expect([words, holds(path.join(l.ben.home, 'workspaces'), words)]).toEqual([words, 0]);
    expect(tableOf(l.ben.home, 'groups', 'select version_id from text_map')).toEqual([]);
  });

  it('words about a paper that is in the library too go to that one; without words nothing is added', async () => {
    const l = await lab();
    const { core } = l.ben;
    const plan = await core.planReferences('a.bib', new TextEncoder().encode(`@article{own2024, title={A study, as Ben cites it}, author={Example, Ada}, year={2024}, doi={${DOI}}}`));
    await core.applyReferences(plan.planId, plan.items.map((i) => ({ index: i.index, action: 'import' as const })));
    const own = core.getSnapshot().works[0]!.work;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, 'To my own copy');
    await ends(l, 'project');
    await core.groupExchange();
    expect(core.getSnapshot().works.map((w) => w.work)).toEqual([own]);
    expect(core.paperNotes(own.id)).toMatchObject([{ body: 'Your annotation in Synthetic lab\n\nTo my own copy' }]);
  });

  it('read without a word written, it leaves nothing behind and says nothing', async () => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, '');
    await ends(l, 'project');
    await core.groupExchange();
    const s = core.getSnapshot();
    expect([s.works, s.groupPapers, s.notices]).toEqual([[], undefined, []]);
  });

  it.each(['project', 'group'] as const)('the %s: a personal backup from before brings quotations back only until the next start', async (how) => {
    const l = await lab();
    const first = l.ben.core;
    const id = await first.groupRead(l.ws, l.workId, l.versionId);
    await note(l, first, id, 'Written before the backup');
    await first.runBackup();
    await ends(l, how);
    await first.groupExchange();
    expect(first.getSnapshot().groupPapers).toBeUndefined();
    await first.restoreBackup((await first.listBackups())[0]!.name);
    shut(first);
    const { core } = await person('ben');
    await until(() => core.getSnapshot().groupPapers === undefined);
    const s = core.getSnapshot();
    expect(core.paperNotes(s.works[0]!.work.id)).toMatchObject([{ body: 'Your annotation in Synthetic lab\n\nWritten before the backup' }]);
    expect((core as unknown as { list: (t: string) => Annotation[] }).list('annotation')).toEqual([]);
  });

  it.each(['project', 'group'] as const)('the %s: a failure of the personal library in that moment is made up for at the next start', async (how) => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, 'Mine');
    const fails = vi.spyOn(core as unknown as { letGroupPapersGo: () => void }, 'letGroupPapersGo').mockImplementation(() => { throw new Error('disk full'); });
    await ends(l, how);
    await core.groupExchange();
    expect(fails).toHaveBeenCalled();
    // The file and the text are gone in any case.
    await until(() => core.getSnapshot().groupPapers![0]!.group!.usable === false);
    await expect(core.groupText(l.ws, l.workId, l.versionId)).rejects.toThrow();
    shut(core);
    expect(tableOf(l.ben.home, 'groups', 'select version_id from text_map')).toEqual([]);
    const again = await person('ben');
    await until(() => again.core.getSnapshot().groupPapers === undefined);
    expect(again.core.paperNotes(again.core.getSnapshot().works[0]!.work.id)).toMatchObject([{ body: 'Your annotation in Synthetic lab\n\nMine' }]);
  });

  it.each([false, true])('removed and invited again: what the earlier membership wrote is let go, and the new one starts empty (failing once: %s)', async (failing) => {
    const l = await lab();
    const { core } = l.ben;
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    const first = await note(l, core, id, 'Of the first time');
    await core.groupLinks(l.ws, false);
    const texts = () => [...((core as unknown as Inner).citedInGroup.get(l.ws)?.texts.keys() ?? [])];
    expect(texts()).toEqual([`${l.workId} ${l.versionId}`]);
    const fails = vi.spyOn(core as unknown as { letGroupPapersGo: () => void }, 'letGroupPapersGo');
    if (failing) fails.mockImplementation(() => { throw new Error('disk full'); });
    await ends(l, 'group');
    const { invitation } = await l.ada.core.groupInvite(l.ws, { role: 'researcher', days: 1, email: 'ben@example.org' });
    await core.groupJoin(invitation, idp.issuer);
    await core.groupExchange();
    // What its file cites was kept in memory for the earlier membership alone (review M43-02).
    if (failing) {
      // What the earlier membership read is not opened by the new one, which lists the same file, and goes alone.
      await core.groupVersions(l.ws, l.workId, true);
      await core.groupLinks(l.ws, false);
      expect(texts()).toEqual([]);
      const mine = await core.groupRead(l.ws, l.workId, l.versionId);
      await note(l, core, mine, 'Of the second time');
      expect(core.getSnapshot().groupPapers!.map((p) => [p.work.id, p.group!.usable]).sort()).toEqual([[id, false], [mine, true]].sort());
      const { start, end } = core.ownAnnotations([mine])[0]!.anchor as { start: number; end: number };
      const there = { versionId: l.versionId, page: 1, start, end };
      await expect(core.confirmAnnotationPlace(first, there)).rejects.toThrow('has not been read yet');
      fails.mockRestore();
      await core.groupExchange();
      await until(() => core.getSnapshot().groupPapers?.length === 1);
      expect(core.getSnapshot().groupPapers).toMatchObject([{ work: { id: mine } }]);
      expect(core.ownAnnotations([mine])).toMatchObject([{ body: 'Of the second time' }]);
      expect(core.paperNotes(core.getSnapshot().works[0]!.work.id)).toMatchObject([{ body: 'Your annotation in Synthetic lab\n\nOf the first time' }]);
      return;
    }
    fails.mockRestore();
    await core.groupExchange();
    await until(() => core.getSnapshot().groupPapers === undefined);
    expect(core.paperNotes(core.getSnapshot().works[0]!.work.id)).toMatchObject([{ body: 'Your annotation in Synthetic lab\n\nOf the first time' }]);
    await core.groupVersions(l.ws, l.workId, true);
    const now = await core.groupRead(l.ws, l.workId, l.versionId);
    expect(now).not.toBe(id);
    expect(core.ownAnnotations([now])).toEqual([]);
    // Its end is not the end of this membership.
    await core.groupExchange();
    await until(() => core.getSnapshot().groupPapers?.[0]?.group?.usable === true);
    expect(core.getSnapshot().groupPapers).toMatchObject([{ work: { id: now } }]);
  });

  it('one project’s end lets only its papers go; access given again starts afresh, and is not ended by the old end', async () => {
    const l = await lab();
    const { core } = l.ben;
    await l.ada.core.groupAdminChange(l.ws, { do: 'create-project', name: 'Other', visibility: 'group' });
    await l.ada.core.groupExchange();
    const other = (await l.ada.core.groupAdmin(l.ws)).projects.find((p) => p.name === 'Other')!;
    await l.ada.core.groupAdminChange(l.ws, { do: 'file-policy', projectId: other.id, policy: 'any-audience' });
    const { workId: own } = await l.ada.core.importPdf(syntheticPdf([['Cover of the second']]), 'Cover.pdf');
    await l.ada.core.updateWork(own, { title: 'The second paper' });
    await l.ada.core.groupAddPapers(l.ws, [own], other.id, null);
    await l.ada.core.groupExchange();
    const second = (await l.ada.core.groupLibrary(l.ws)).papers.find((p) => p.title === 'The second paper')!.id;
    const v2 = await l.share('Second paper text', { workId: second, projectId: other.id });
    await core.groupExchange();
    const first = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, first, 'On the first');
    await core.groupVersions(l.ws, second, true);
    const stays = await core.groupRead(l.ws, second, v2);
    await core.setReadingStatus([stays], 'read');
    await ends(l, 'project');
    await core.groupExchange();
    expect(core.getSnapshot().groupPapers).toMatchObject([{ work: { id: stays, title: 'The second paper' }, reader: { status: 'read' }, group: { usable: true } }]);
    expect(core.getSnapshot().works).toHaveLength(1);
    // Said of one group, nothing of another is let go, whatever a server calls its members.
    const lets = core as unknown as { letGroupPapersGo(from: object, papers: null): void };
    const { memberId } = await core.groupLibrary(l.ws);
    lets.letGroupPapersGo({ workspaceId: 'ws_other_group', memberId, name: 'Another' }, null);
    expect(core.getSnapshot().groupPapers).toHaveLength(1);

    const p = (await l.ada.core.groupAdmin(l.ws)).projects.find((x) => x.id === l.project.id)!;
    await l.ada.core.groupAdminChange(l.ws, { do: 'project-access', projectId: p.id, version: p.version, ownerId: p.ownerId, visibility: 'group', selectedMemberIds: [], roleOverrides: {} });
    await core.groupExchange();
    await core.groupVersions(l.ws, l.workId, true);
    const again = await core.groupRead(l.ws, l.workId, l.versionId);
    expect(core.ownAnnotations([again])).toEqual([]);
    await note(l, core, again, 'Second time');
    await core.groupExchange();
    expect(core.ownAnnotations([again])).toMatchObject([{ body: 'Second time' }]);
    expect(core.getSnapshot().groupPapers).toHaveLength(2);
  });

  it('a paper that is also in a project he still sees stays readable, with its notes', async () => {
    const l = await lab();
    const { core } = l.ben;
    await l.ada.core.groupAdminChange(l.ws, { do: 'create-project', name: 'Other', visibility: 'group' });
    await l.ada.core.groupExchange();
    const other = (await l.ada.core.groupAdmin(l.ws)).projects.find((p) => p.name === 'Other')!;
    await l.ada.core.groupAdminChange(l.ws, { do: 'file-policy', projectId: other.id, policy: 'any-audience' });
    await l.ada.core.groupExchange();
    const mine = l.ada.core.getSnapshot().works[0]!;
    await l.ada.core.groupAddPapers(l.ws, [mine.work.id], other.id, null);
    await l.ada.core.groupExchange();
    await l.ada.core.groupShareVersion(l.ws, mine.versions[0]!.version.id, { workId: l.workId, projectId: other.id, kind: 'pdf', label: 'Preprint', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true });
    await core.groupExchange();
    await core.groupVersions(l.ws, l.workId, true);
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    await note(l, core, id, 'Stays');
    await ends(l, 'project');
    await core.groupExchange();
    // The same version, now by the other project's grant alone.
    const left = await core.groupVersions(l.ws, l.workId, true);
    expect(left.versions.map((v) => v.id)).toEqual([l.versionId]);
    await until(() => core.getSnapshot().groups!.groups[0]!.ended?.length === 1);
    expect(core.getSnapshot()).toMatchObject({ works: [], groupPapers: [{ work: { id }, group: { usable: true } }] });
    expect(core.ownAnnotations([id])).toMatchObject([{ body: 'Stays' }]);
    expect((await core.groupText(l.ws, l.workId, l.versionId)).pages).toHaveLength(2);
  });
});

it('what a group’s papers cite of each other: from the files read here and from own copies, only for what the member sees, and gone with the access (REQ-GRF-09)', async () => {
  const l = await lab();
  const { ada, ben, ws, project } = l;
  const add = async (title: string, doi: string, projectId: string) => {
    const { workId: own } = await ada.core.importPdf(syntheticPdf([[title, 'Sieves were measured.'], ['References', `[1] Example, A. A study of reading together. doi:${DOI}`, `[2] Example, A. ${title}. doi:${doi}`]]), `${title}.pdf`);
    await ada.core.whenTextReady();
    await ada.core.updateWork(own, { title, doi });
    await ada.core.groupAddPapers(ws, [own], projectId, null);
    await ada.core.groupExchange();
    const workId = (await ada.core.groupLibrary(ws)).papers.find((p) => p.title === title)!.id;
    const version = ada.core.getSnapshot().works.find((w) => w.work.id === own)!.versions[0]!.version.id;
    expect(await ada.core.groupShareVersion(ws, version, { workId, projectId, kind: 'pdf', label: title, rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true })).toMatchObject({ shared: true });
    return { own, workId };
  };
  const later = await add('Later Work on Sieves', '10.1234/later', project.id);
  await ada.core.groupAdminChange(ws, { do: 'create-project', name: 'Hidden', visibility: 'private' });
  const hiddenProject = (await ada.core.groupAdmin(ws)).projects.find((p) => p.name === 'Hidden')!.id;
  await ada.core.groupAdminChange(ws, { do: 'file-policy', projectId: hiddenProject, policy: 'any-audience' });
  await ada.core.groupExchange();
  const hidden = await add('Hidden Work on Sieves', '10.1234/hidden', hiddenProject);
  const study = ada.core.getSnapshot().works.find((w) => w.work.doi === DOI)!.work.id;
  const nugget = await ada.core.saveNugget({ workId: later.own, kind: 'claim', text: 'It was measured', quote: 'Sieves were measured.', pieceId: 'page-1', checked: true });
  await ada.core.saveLink({ nuggetId: nugget, target: { kind: 'work', id: study }, relation: 'extends', there: 'More of it.', remark: '' });

  const said = async (core: LocalCore, similar = false) => {
    const r = await core.groupLinks(ws, similar);
    return { edges: r.edges.map((e) => `${e.from} ${e.kind} ${e.to} · ${e.source}`).sort(), listed: r.listed, mine: r.mine };
  };
  // Ada has her own copies of all three, with their texts, and a link she made.
  const hers = await said(ada.core);
  expect(hers.edges).toEqual([`${hidden.workId} cites ${l.workId} · the reference list of your own copy`, `${later.workId} cites ${l.workId} · the reference list of your own copy`, `${later.workId} researcher ${l.workId} · you`].sort());
  expect(hers.mine).toContainEqual({ paperId: later.workId, workId: later.own });

  // Ben has read nothing yet: nothing is known, and nothing is there of what he may not see.
  await ben.core.groupExchange();
  expect(await said(ben.core)).toEqual({ edges: [], listed: [], mine: [] });
  const { versions } = await ben.core.groupVersions(ws, later.workId, true);
  const here = await ben.core.groupRead(ws, later.workId, versions[0]!.id);
  const inner = ben.core as unknown as Inner;
  const reads = vi.spyOn(inner.groupsHere, 'textHere');
  const his = { edges: [`${later.workId} cites ${l.workId} · its own reference list`], listed: [later.workId], mine: [{ paperId: later.workId, workId: here }] };
  expect(await said(ben.core)).toEqual(his);
  expect(JSON.stringify(await ben.core.groupLinks(ws, true))).not.toContain(hidden.workId);
  expect((await ben.core.groupLinks(ws, false)).edges[0]).toMatchObject({ by: 'doi', page: 2, evidence: 'reference-matched' });
  // A paper of the group that has another identifier now is not the one that is cited.
  const paper = (await ada.core.groupLibrary(ws)).papers.find((p) => p.id === l.workId)!;
  await ada.core.groupChange(ws, { do: 'edit', workId: l.workId, patch: { title: 'Another Study Altogether Now', doi: '10.1234/other' }, seen: { title: paper.title, doi: paper.doi! } });
  await ada.core.groupExchange();
  await ben.core.groupExchange();
  reads.mockClear();
  expect(await said(ben.core)).toEqual({ ...his, edges: [] });
  await ada.core.groupChange(ws, { do: 'edit', workId: l.workId, patch: { title: paper.title, doi: DOI }, seen: { title: 'Another Study Altogether Now', doi: '10.1234/other' } });
  await ada.core.groupExchange();
  await ben.core.groupExchange();
  expect(await said(ben.core)).toEqual(his);
  // Other papers are looked for in what was read before: no text is read again (review M43-01).
  expect(reads.mock.calls.filter((c) => c[2] === later.workId)).toEqual([]);
  // A later question ends an earlier one at its next text.
  const inPieces = inner.inPieces.bind(ben.core);
  const pieces = vi.spyOn(inner, 'inPieces');
  let second: ReturnType<typeof said> | null = null;
  pieces.mockImplementationOnce(async (work) => { second = said(ben.core); await second; return inPieces(work); });
  await expect(ben.core.groupLinks(ws, false)).rejects.toThrow('asked about again');
  expect(await second).toEqual(his);
  // It is written nowhere: the library's own table of citations knows nothing of it.
  expect(tableOf(ben.home, '.', 'select * from citation')).toEqual([]);

  // The file is withdrawn: what was known from it goes, though the paper stays.
  await ada.core.groupWithdrawGrant(ws, (await ada.core.groupVersions(ws, later.workId, true)).versions[0]!.grants[0]!.id);
  await ben.core.groupVersions(ws, later.workId, true);
  expect(await said(ben.core)).toMatchObject({ edges: [], listed: [] });
  expect(inner.citedInGroup.get(ws)!.texts.size).toBe(0);
  // Taken out, and his computer has heard of it: nothing is told of its papers any more.
  await ends(l, 'group');
  await ben.core.groupExchange();
  await expect(ben.core.groupLinks(ws, false)).rejects.toThrow('Your access to this group ended.');
});

it('what a group’s papers cite goes also when the access ends while it is worked out, and comes back only when the file is read again (review M43-02)', async () => {
  const l = await lab();
  const { ada, ben, ws } = l;
  const inner = ben.core as unknown as Inner;
  const { workId: own } = await ada.core.importPdf(syntheticPdf([['Later Work on Sieves'], ['References', `[1] Example, A. A study of reading together. doi:${DOI}`]]), 'Later.pdf');
  await ada.core.whenTextReady();
  await ada.core.updateWork(own, { title: 'Later Work on Sieves', doi: '10.1234/later' });
  await ada.core.groupAddPapers(ws, [own], l.project.id, null);
  await ada.core.groupExchange();
  const later = (await ada.core.groupLibrary(ws)).papers.find((p) => p.title === 'Later Work on Sieves')!.id;
  const version = ada.core.getSnapshot().works.find((w) => w.work.id === own)!.versions[0]!.version.id;
  await ada.core.groupShareVersion(ws, version, { workId: later, projectId: l.project.id, kind: 'pdf', label: 'Later', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true });
  await ben.core.groupExchange();
  const { versions } = await ben.core.groupVersions(ws, later, true);
  await ben.core.groupRead(ws, later, versions[0]!.id);
  const edges = async () => (await ben.core.groupLinks(ws, false)).edges.map((e) => `${e.from} ${e.to}`);
  expect(await edges()).toEqual([`${later} ${l.workId}`]);

  const inPieces = inner.inPieces.bind(ben.core);
  const pieces = vi.spyOn(inner, 'inPieces');
  /** The citations are found first, and then this happens, before they are answered. */
  const meanwhile = (f: () => Promise<unknown>) => pieces.mockImplementationOnce(async (work) => { const r = await inPieces(work); await f(); return r; });
  meanwhile(async () => { await ends(l, 'project'); await ben.core.groupExchange(); });
  expect(await ben.core.groupLinks(ws, false)).toEqual({ edges: [], listed: [], mine: [] });
  expect(inner.citedInGroup.has(ws)).toBe(false);
  // The project is his again: the file is listed, and its text is not here until he reads it.
  const p = (await ada.core.groupAdmin(ws)).projects.find((x) => x.id === l.project.id)!;
  await ada.core.groupAdminChange(ws, { do: 'project-access', projectId: p.id, version: p.version, ownerId: p.ownerId, visibility: 'group', selectedMemberIds: [], roleOverrides: {} });
  await ben.core.groupExchange();
  await ben.core.groupVersions(ws, later, true);
  expect(await edges()).toEqual([]);
  await ben.core.groupRead(ws, later, versions[0]!.id);
  expect(await edges()).toEqual([`${later} ${l.workId}`]);
  meanwhile(async () => { await ends(l, 'group'); await ben.core.groupExchange(); });
  await expect(ben.core.groupLinks(ws, false)).rejects.toThrow('Your access to this group ended.');
});

// The group's own list of papers is the part of the question that packages/core/src/perf/groupGraph.perf.ts gives ready-made.
it.skipIf(process.env.RB_PERF !== '1')('measures the question about a group of 3,000 papers (review M43-01)', async () => {
  const l = await lab();
  const { core } = l.ada;
  const bib = Array.from({ length: 3_000 }, (_, i) => `@article{n${i}, title = {Paper ${i} on topic ${i % 97}}, author = {Ruiz, Ana}, year = ${1990 + (i % 35)}, doi = {10.5555/n${i}}}`).join('\n');
  const plan = core.planReferences('a.bib', new TextEncoder().encode(bib));
  await core.applyReferences(plan.planId, [], { projectId: null, collectionId: null });
  const ids = core.getSnapshot().works.map((w) => w.work.id);
  for (let i = 0; i < ids.length; i += 1_000) await core.groupAddPapers(l.ws, ids.slice(i, i + 1_000), l.project.id, null);
  const { performance, monitorEventLoopDelay } = await import('node:perf_hooks');
  const groups = (core as unknown as { groupsHere: { library(ws: string): { papers: unknown[] }; paperIds(ws: string): string[] } }).groupsHere;
  const time = (f: () => unknown) => { const all = Array.from({ length: 15 }, () => { const at = performance.now(); f(); return performance.now() - at; }).sort((a, b) => a - b); return { p50: Math.round(all[7]!), max: Math.round(all[14]!) }; };
  expect(groups.library(l.ws).papers).toHaveLength(3_000 + 1);
  const out = { view: time(() => groups.library(l.ws)), ids: time(() => groups.paperIds(l.ws)) };
  const delay = monitorEventLoopDelay({ resolution: 1 });
  delay.enable();
  const at = performance.now();
  await core.groupLinks(l.ws, false);
  const whole = Math.round(performance.now() - at);
  await new Promise((r) => setTimeout(r, 20));
  delay.disable();
  process.stdout.write(`${JSON.stringify({ ...out, whole, waitMax: Math.round(delay.max / 1e6) })}\n`);
}, 600_000);

it('an own copy whose details were never confirmed is not taken for a group’s paper (review M43-04)', async () => {
  const l = await lab();
  const { core } = l.ben;
  const { workId: own } = await core.importPdf(syntheticPdf([['Another paper', `doi:${DOI}`], ['References', '[1] Example, A. Something else.']]), 'Another.pdf');
  await core.whenTextReady();
  const work = () => core.getSnapshot().works.find((w) => w.work.id === own)!.work;
  expect(work()).toMatchObject({ doi: DOI });
  expect(work().metadataReview).toBeTruthy();
  expect(await core.groupLinks(l.ws, false)).toMatchObject({ listed: [], mine: [] });
  await core.updateWork(own, { title: 'A study of reading together' });
  expect(work().metadataReview).toBeUndefined();
  expect((await core.groupLinks(l.ws, false)).mine).toEqual([{ paperId: l.workId, workId: own }]);
});

it('the paper’s identifier here is not the group’s, and another membership’s is another', async () => {
  const { groupPaperId } = await import('../../core/src/service/groupReading');
  const ids = [groupPaperId('ws', 'm1', 'w'), groupPaperId('ws', 'm2', 'w'), groupPaperId('ws2', 'm1', 'w'), groupPaperId('ws', 'm1', 'w2'), groupPaperId('w', 's', 'm1w')];
  expect(new Set(ids).size).toBe(5);
  for (const id of ids) expect(id).toMatch(/^gp_[0-9a-f]{40}$/);
});
