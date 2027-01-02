import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import type { KeepScope, KeepSetting } from '@researchbase/domain/groupKeeping';
import type { FetchLike } from '../../core/src/net/gateway';
import { InProcessExtractor } from '../../core/src/pdf/inProcess';
import { openDatabase } from '../../core/src/db/sqlite';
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
 * What a computer keeps of a group (D-47, D-75, ADR 0024; TC-SHR-02, TC-SHR-06, TC-SYN-01): two whole cores, the server's
 * application, sign-ins at a real OpenID provider on this computer, real PDFs and databases on disk. Only the network
 * between the gateway and the application is a direct call. "Nothing is kept" is checked by a byte search of the whole
 * data folder while the application runs.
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
  down = false;
  asked = [];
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
  meanwhile = null;
  unproven = false;
  for (const c of open) c.close();
  open = [];
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

let down = false;
let asked: string[] = [];
let meanwhile: ((request: string) => Promise<void>) | null = null;
/** The server takes access away without its signed proof: this computer locks, and deletes nothing yet. */
let unproven = false;
const network: FetchLike = async (url, init) => {
  const u = new URL(url);
  if (u.origin !== ORIGIN) return fetch(url, init as RequestInit);
  if (down) throw new TypeError('fetch failed');
  asked.push(`${init.method} ${u.pathname.split('/').slice(4).join('/')}${u.search.replace(/&?(applied|cursor)=[^&]*/g, '').replace(/^\?$/, '')}`);
  const answer = await app.request(url, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}) });
  await meanwhile?.(asked.at(-1)!);
  if (!unproven || init.method !== 'GET' || !u.pathname.endsWith('/records')) return answer;
  const json = (await answer.json()) as { scope?: object };
  return Response.json({ ...json, ...(json.scope ? { scope: { ...json.scope, statements: [] } } : {}) }, { status: answer.status });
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
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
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

const filesOf = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesOf(path.join(d, e.name)) : [path.join(d, e.name)]));
/** In which files under a folder these characters stand, as text or inside a stored PDF. */
const holds = (d: string, words: string) => filesOf(d).filter((f) => fs.readFileSync(f).includes(words)).map((f) => path.basename(f));
/** The copies of PDFs in a person's groups. */
const pdfs = (home: string) => filesOf(path.join(home, 'groups')).filter((f) => /^[0-9a-f]{64}$/.test(path.basename(f))).length;
const papers = async (l: Lab) => (await l.ben.core.groupLibrary(l.ws)).papers;
const kept = async (l: Lab) => (await papers(l)).map((p) => p.keep!.residency);
const keep = (l: Lab, scope: KeepScope, setting: KeepSetting | null) => l.ben.core.groupKeep(l.ws, scope, setting);
const group = (l: Lab): KeepScope => ({ kind: 'workspace', workspaceId: l.ws });
const inProject = (id: string): KeepScope => ({ kind: 'project', projectId: id });
const onlineOnly = (l: Lab, on: boolean) => l.ada.core.groupAdminChange(l.ws, { do: 'online-only', projectId: l.project.id, onlineOnly: on });
const view = (l: Lab) => l.ben.core.getSnapshot().groups!.groups[0]!;
/** What a setting asks for again comes with an exchange of its own; nobody waits for it, so the test does. */
const settled = async (what: () => Promise<boolean>) => {
  for (let i = 0; i < 300 && !(await what()); i++) await wait(20);
  expect(await what()).toBe(true);
};
const privateNote = async (l: Lab, id: string, body: string) => {
  const quote = 'partition of graphs';
  const start = (await l.ben.core.groupText(l.ws, l.workId, l.versionId)).pages[0]!.text.indexOf(quote);
  return l.ben.core.addAnnotation({ workId: id, anchor: { versionId: l.versionId, pieceId: 'page-1', page: 1, start, end: start + quote.length, quote, prefix: '', suffix: '' }, category: 'question', body, audience: { kind: 'private' } });
};
/** Ada says something about the paper, and a page in the project beyond it. */
async function talk(l: Lab) {
  const on = await l.ada.core.groupSharedChange(l.ws, { do: 'start-discussion', projectId: l.project.id, workId: l.workId, title: 'zyxtitle of it', text: 'zyxcomment there' });
  await l.ada.core.groupSharedChange(l.ws, { do: 'write-page', projectId: l.project.id, workId: null, title: 'Minutes', text: 'zyxminutes of the meeting', handout: false });
  await l.ada.core.groupExchange();
  return on!;
}
const about = (l: Lab) => l.ben.core.groupShared(l.ws, { workId: l.workId });

describe('what a computer keeps of a group', () => {
  it('R5-5-01, R5-5-06: the keep view tells files never asked for from none, counts those listed and here, and says when a project caps a paper', async () => {
    const l = await lab();
    // lab() asked for the first paper's files: one listed, none here (on demand, not opened).
    expect((await papers(l))[0]!.keep).toMatchObject({ residency: 'on-demand', own: null, capped: false, because: 'Inherited from the setting for all groups', files: { pdfs: true, supplements: true, asked: true, listed: 1, here: 0 } });
    // A second paper with a file, shared after Ben joined: never asked about on his computer, so nothing is said of its files.
    const { workId: mine } = await l.ada.core.importPdf(syntheticPdf([['zyxanother study']]), 'Another.pdf');
    await l.ada.core.whenTextReady();
    await l.ada.core.updateWork(mine, { title: 'zyxanother study' });
    await l.ada.core.groupAddPapers(l.ws, [mine], l.project.id, null);
    await l.ada.core.groupExchange();
    const second = (await l.ada.core.groupLibrary(l.ws)).papers.find((p) => p.title === 'zyxanother study')!.id;
    await l.share('zyxits file', { workId: second });
    await l.ben.core.groupExchange();
    const of = async (id: string) => (await papers(l)).find((p) => p.id === id)!.keep!.files;
    expect(await of(second)).toEqual({ pdfs: true, supplements: true, asked: false, listed: 0, here: 0 });
    // Asked: listed, not here; opened: here (on demand keeps what was opened).
    const { versions } = await l.ben.core.groupVersions(l.ws, second, true);
    expect(await of(second)).toEqual({ pdfs: true, supplements: true, asked: true, listed: 1, here: 0 });
    await l.ben.core.groupOpenVersion(l.ws, second, versions[0]!.id);
    await settled(async () => (await of(second))!.here === 1);
    // Withdrawn: still asked, and none listed, which is then said as none.
    await l.ada.core.groupWithdrawGrant(l.ws, (await l.ada.core.groupVersions(l.ws, second, true)).versions[0]!.grants[0]!.id);
    await l.ben.core.groupExchange();
    await settled(async () => (await of(second))!.listed === 0);
    expect(await of(second)).toEqual({ pdfs: true, supplements: true, asked: true, listed: 0, here: 0 });
    // Set offline for the group, then the project is kept online only: the paper is capped, and the view says so.
    await keep(l, group(l), 'offline');
    await onlineOnly(l, true);
    await l.ben.core.groupExchange();
    await settled(async () => (await papers(l)).every((p) => p.keep!.residency === 'online-only'));
    expect((await papers(l)).map((p) => p.keep!.capped)).toEqual([true, true]);
    expect((await papers(l))[0]!.keep!.because).toMatch(/online-only policy/);
  });

  it('R5-5b-01: a paper excluded and included again has its files "not asked yet", not "none", until asked again', async () => {
    const l = await lab();
    // lab() asked for its files.
    expect((await papers(l))[0]!.keep!.files).toMatchObject({ asked: true, listed: 1 });
    await keep(l, inProject(l.project.id), 'excluded');
    expect(await papers(l)).toEqual([]);
    await keep(l, inProject(l.project.id), null);
    await settled(async () => (await papers(l)).length === 1);
    await l.ben.core.groupExchange();
    expect((await papers(l))[0]!.keep!.files).toEqual({ pdfs: true, supplements: true, asked: false, listed: 0, here: 0 });
    await l.ben.core.groupVersions(l.ws, l.workId, true);
    expect((await papers(l))[0]!.keep!.files).toMatchObject({ asked: true, listed: 1 });
  });

  it('R5-5b-02: a paper excluded by itself with changes not sent is told by its own rule alone', async () => {
    const l = await lab();
    down = true;
    await l.ben.core.groupChange(l.ws, { do: 'edit', workId: l.workId, patch: { venue: 'zyxheld venue' }, seen: { venue: (await papers(l))[0]!.venue } }).catch(() => undefined);
    await keep(l, { kind: 'paper', workId: l.workId }, 'excluded');
    expect((await papers(l))[0]).toMatchObject({ unsent: true, keep: { residency: 'not-synced', because: 'Set for this paper', own: 'excluded' } });
    down = false;
  });

  it('R5-5-04: a paper excluded with changes not sent stays listed, as Excluded and unsent, and goes once they are sent', async () => {
    const l = await lab();
    down = true;
    await l.ben.core.groupChange(l.ws, { do: 'edit', workId: l.workId, patch: { venue: 'zyxunsent venue' }, seen: { venue: (await papers(l))[0]!.venue } }).catch(() => undefined);
    await keep(l, inProject(l.project.id), 'excluded');
    const [p] = await papers(l);
    expect(p).toMatchObject({ id: l.workId, unsent: true, keep: { residency: 'not-synced', because: expect.stringContaining('Shared') } });
    down = false;
    await l.ben.core.groupExchange();
    await settled(async () => (await papers(l)).length === 0);
    expect((await l.ada.core.groupLibrary(l.ws)).papers.length).toBe(1);
    await l.ada.core.groupExchange();
    expect((await l.ada.core.groupLibrary(l.ws)).papers[0]!.venue).toBe('zyxunsent venue');
  });

  it('a project that keeps its content online: read with the server, nothing stays after use, nothing opens without it (TC-SHR-06)', async () => {
    const l = await lab();
    const on = await talk(l);
    await onlineOnly(l, true);
    await l.ben.core.groupExchange();
    // The details of the paper stay; what was said is not here, and that it is not is said.
    expect(await papers(l)).toMatchObject([{ title: 'A study of reading together', keep: { residency: 'online-only', words: false, because: expect.stringContaining('online-only policy') } }]);
    expect(await about(l)).toEqual([]);
    expect(await l.ben.core.groupOverview(l.ws)).toEqual({ words: [], sessions: [], partial: true });
    for (const words of ['zyxtitle', 'zyxcomment', 'zyxminutes']) expect([words, holds(l.ben.home, words)]).toEqual([words, []]);

    // While it is shown it is here, and can be answered.
    await l.ben.core.groupBorrow(l.ws, { workId: l.workId });
    const [d] = await about(l);
    expect(d).toMatchObject({ title: 'zyxtitle of it', comments: [{ text: 'zyxcomment there' }] });
    await l.ben.core.groupSharedChange(l.ws, { do: 'comment', on: d!.id, text: 'zyxanswer of Ben' });
    // An exchange meanwhile takes nothing away from under the reader.
    await l.ben.core.groupExchange();
    expect((await about(l))[0]).toMatchObject({ comments: [{}, { text: 'zyxanswer of Ben', unsent: false }] });
    await l.ben.core.groupGiveBack(l.ws, { workId: l.workId });
    expect(await about(l)).toEqual([]);
    for (const words of ['zyxtitle', 'zyxcomment', 'zyxanswer']) expect([words, holds(l.ben.home, words)]).toEqual([words, []]);
    // An answer that arrives to something not kept here is not kept either.
    await l.ada.core.groupBorrow(l.ws, { workId: l.workId });
    await l.ada.core.groupSharedChange(l.ws, { do: 'comment', on, text: 'zyxlater of Ada' });
    await l.ada.core.groupExchange();
    await l.ada.core.groupGiveBack(l.ws, { workId: l.workId });
    await l.ben.core.groupExchange();
    expect(holds(l.ben.home, 'zyxlater')).toEqual([]);
    // The rule is everybody's: Ada's computer keeps none of it either, her own words included.
    await l.ada.core.groupExchange();
    expect([await l.ada.core.groupShared(l.ws, { workId: l.workId }), holds(path.join(l.ada.home, 'groups'), 'zyxcomment')]).toEqual([[], []]);
    await l.ada.core.groupBorrow(l.ws, { workId: l.workId });
    expect((await l.ada.core.groupShared(l.ws, { workId: l.workId }))[0]).toMatchObject({ comments: [{}, { text: 'zyxanswer of Ben' }, { text: 'zyxlater of Ada' }] });

    // The PDF: its text and its bytes for the reader, then neither.
    const id = await l.ben.core.groupRead(l.ws, l.workId, l.versionId);
    const copy = openDatabase(filesOf(path.join(l.ben.home, 'groups')).find((f) => path.basename(f) === 'workspace.db')!, { readOnly: true });
    const texts = copy.prepare('select version_id from text_map').all();
    copy.close();
    expect(texts).toEqual([]);
    expect((await l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId)).bytes.length).toBeGreaterThan(100);
    expect((await l.ben.core.groupText(l.ws, l.workId, l.versionId)).pages[0]!.text).toContain(INSIDE);
    await l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId);
    expect([pdfs(l.ben.home), holds(l.ben.home, 'zyxinside')]).toEqual([0, []]);
    expect(l.ben.core.getSnapshot().groupPapers).toMatchObject([{ work: { id } }]);

    // Without the server.
    down = true;
    await expect(l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId)).rejects.toThrow(/could not be reached/);
    await expect(l.ben.core.groupBorrow(l.ws, { projectId: l.project.id })).rejects.toThrow(/could not be reached/);
    down = false;

    // The rule lifted: what was said comes back by itself.
    await onlineOnly(l, false);
    await l.ben.core.groupExchange();
    expect(await about(l)).toHaveLength(1);
    expect(await l.ben.core.groupShared(l.ws, { projectId: l.project.id })).toHaveLength(2);
    expect((await l.ben.core.groupOverview(l.ws)).partial).toBeUndefined();
  });

  it('a copy made before the project kept its content online goes with the next exchange; one opened before that is not kept either', async () => {
    const l = await lab();
    await l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId);
    await l.ben.core.groupText(l.ws, l.workId, l.versionId);
    expect(pdfs(l.ben.home)).toBe(1);
    await onlineOnly(l, true);
    // Not told by an exchange yet, but with the list of the files.
    await l.ben.core.groupVersions(l.ws, l.workId, true);
    expect(pdfs(l.ben.home)).toBe(0);
    await l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId);
    expect(pdfs(l.ben.home)).toBe(0);
    await onlineOnly(l, false);
    await l.ben.core.groupVersions(l.ws, l.workId, true);
    await l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId);
    expect(pdfs(l.ben.home)).toBe(1);
    await onlineOnly(l, true);
    await l.ben.core.groupExchange();
    expect([pdfs(l.ben.home), holds(l.ben.home, 'zyxinside')]).toEqual([0, []]);
  });

  it('excluded: the paper’s details, words and files leave this computer and nobody else’s, and return when it is included again', async () => {
    const l = await lab();
    await talk(l);
    await l.ben.core.groupExchange();
    await l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId);
    await keep(l, inProject(l.project.id), 'excluded');
    const now = await l.ben.core.groupLibrary(l.ws);
    expect(now.papers).toEqual([]);
    expect(now.trash).toEqual([]);
    expect(now.keeping).toMatchObject({ excluded: [{ id: l.workId, places: [{ projectId: l.project.id, folderId: null }], own: false }], projects: { [l.project.id]: { residency: 'not-synced', own: 'excluded', because: expect.stringContaining('Shared') } } });
    expect(pdfs(l.ben.home)).toBe(0);
    for (const words of ['A study of reading', 'zyxtitle', 'zyxminutes', 'zyxinside', DOI]) expect([words, holds(l.ben.home, words)]).toEqual([words, []]);
    // What changes there meanwhile does not bring it back.
    await l.ada.core.groupChange(l.ws, { do: 'edit', workId: l.workId, patch: { venue: 'zyxvenue' }, seen: { venue: (await l.ada.core.groupLibrary(l.ws)).papers[0]!.venue } });
    await l.ada.core.groupExchange();
    await l.ben.core.groupExchange();
    expect([await papers(l), holds(l.ben.home, 'zyxvenue')]).toEqual([[], []]);
    expect(view(l)).toMatchObject({ waiting: 0, held: 0 });
    expect((await l.ada.core.groupLibrary(l.ws)).papers).toHaveLength(1);
    // Nothing is filed where it would vanish.
    const { workId: own } = await l.ben.core.importPdf(syntheticPdf([['Of Ben']]), 'ben.pdf');
    await expect(l.ben.core.groupAddPapers(l.ws, [own], l.project.id, null)).rejects.toThrow(/keeps nothing/);

    await keep(l, inProject(l.project.id), null);
    await settled(async () => (await papers(l)).length === 1);
    expect(await papers(l)).toMatchObject([{ venue: 'zyxvenue', keep: { residency: 'on-demand' } }]);
    expect(await about(l)).toHaveLength(1);
    expect(await l.ben.core.groupShared(l.ws, { projectId: l.project.id })).toHaveLength(2);
  });

  it('always available offline: files come by themselves, new ones too, and open without the server; withdrawn ones go unasked', async () => {
    const l = await lab();
    await keep(l, group(l), 'offline');
    await until(() => pdfs(l.ben.home) === 1);
    const second = await l.share('zyxsecond file');
    await l.ben.core.groupExchange();
    await until(() => pdfs(l.ben.home) === 2);
    await until(() => view(l).copies?.files === 2);
    expect(view(l).copies).toMatchObject({ files: 2, missing: 0, problem: null });
    expect(view(l).copies!.bytes).toBeGreaterThan(200);
    down = true;
    expect((await l.ben.core.groupOpenVersion(l.ws, l.workId, second)).bytes.length).toBeGreaterThan(100);
    down = false;
    const { versions } = await l.ada.core.groupVersions(l.ws, l.workId, true);
    await l.ada.core.groupWithdrawGrant(l.ws, versions.find((v) => v.id === second)!.grants[0]!.id);
    asked = [];
    await l.ben.core.groupExchange();
    await until(() => pdfs(l.ben.home) === 1);
    // Asked for all papers together, and nothing fetched again.
    expect(asked.filter((a) => /version/.test(a))).toEqual(['POST versions?reading=internal']);
    // Copies that should always be here are not removed with those opened on demand.
    await l.ben.core.groupDropCopies(l.ws);
    expect(pdfs(l.ben.home)).toBe(1);
    await keep(l, group(l), 'on-demand');
    expect(pdfs(l.ben.home)).toBe(1);
    await l.ben.core.groupDropCopies(l.ws);
    expect([pdfs(l.ben.home), holds(l.ben.home, 'zyxinside')]).toEqual([0, []]);
    expect((await l.ben.core.groupVersions(l.ws, l.workId, false)).versions).toMatchObject([{ here: false }]);
  });

  it('a file that is not wanted any more when it arrives does not stay, also when the server is gone by then', async () => {
    const l = await lab();
    let came = false;
    meanwhile = async (request) => {
      if (came || !/parts/.test(request)) return;
      came = true;
      await keep(l, group(l), 'online-only');
      down = true;
    };
    await keep(l, group(l), 'offline');
    await until(() => came);
    await settled(async () => pdfs(l.ben.home) === 0 && view(l).copies?.files === 0);
    await wait(200);
    expect(pdfs(l.ben.home)).toBe(0);
  });

  it('the same file under two papers stays while one of them keeps it', async () => {
    const l = await lab();
    const own = l.ada.core.getSnapshot().works[0]!.versions[0]!.version.id;
    const { workId: other } = await l.ada.core.importPdf(syntheticPdf([['Another paper']]), 'Another.pdf');
    await l.ada.core.whenTextReady();
    await l.ada.core.groupAddPapers(l.ws, [other], l.project.id, null);
    await l.ada.core.groupExchange();
    const second = (await l.ada.core.groupLibrary(l.ws)).papers.find((p) => p.id !== l.workId)!.id;
    expect(await l.ada.core.groupShareVersion(l.ws, own, { workId: second, projectId: l.project.id, kind: 'pdf', label: 'The same', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true })).toMatchObject({ shared: true });
    await l.ben.core.groupExchange();
    await keep(l, { kind: 'paper', workId: second }, 'offline');
    await until(() => pdfs(l.ben.home) === 1);
    await l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId);
    await l.ben.core.groupDropCopies(l.ws);
    expect(pdfs(l.ben.home)).toBe(1);
    // The space each place takes counts the file once, and what of it is here (Run 4 W5.4).
    const space = async () => (await l.ben.core.groupLibrary(l.ws)).keeping!.space!;
    const one = (await space()).group;
    expect(one).toMatchObject({ papers: 2, files: 1 });
    expect(one.bytes).toBeGreaterThan(0);
    expect(one.here).toBe(one.bytes);
    expect((await space()).projects[l.project.id]).toEqual(one);
    await keep(l, { kind: 'paper', workId: second }, 'online-only');
    await l.ben.core.groupDropCopies(l.ws);
    expect(pdfs(l.ben.home)).toBe(0);
    expect((await space()).group).toEqual({ ...one, here: 0 });
  });

  it('a file that cannot be fetched is said and tried again; the others still come', async () => {
    const l = await lab();
    await l.share('Another one');
    await db.run("UPDATE file_object SET part_digests = replace(part_digests, substr(part_digests, 3, 1), CASE substr(part_digests, 3, 1) WHEN '0' THEN '1' ELSE '0' END) WHERE sha256 = (SELECT sha256 FROM file_version WHERE id = ?)", [l.versionId]);
    await keep(l, group(l), 'offline');
    await until(() => view(l).copies?.files === 1 && view(l).copies?.problem !== null);
    expect(view(l).copies).toMatchObject({ files: 1, missing: 1, problem: expect.stringContaining('Study.pdf') });
  });

  it('metadata only: nothing but the details stays, and lowering never takes what was not sent or is private (TC-SYN-01)', async () => {
    const l = await lab();
    const on = await talk(l);
    await l.ben.core.groupExchange();
    const id = await l.ben.core.groupRead(l.ws, l.workId, l.versionId);
    await privateNote(l, id, 'zyxprivate thought');
    await l.ben.core.groupSharedChange(l.ws, { do: 'comment', on, text: 'zyxunsent answer' });
    await keep(l, { kind: 'paper', workId: l.workId }, 'metadata');
    expect(await papers(l)).toMatchObject([{ title: 'A study of reading together', keep: { residency: 'metadata', words: false, own: 'metadata', because: 'Set for this paper' } }]);
    expect([pdfs(l.ben.home), holds(l.ben.home, 'zyxinside')]).toEqual([0, []]);
    // What waits stays with the words it answers; the page of the project follows another rule.
    expect(await about(l)).toMatchObject([{ title: 'zyxtitle of it', comments: [{ text: 'zyxunsent answer', unsent: true }] }]);
    expect(await l.ben.core.groupShared(l.ws, { projectId: l.project.id })).toHaveLength(2);
    expect(l.ben.core.getSnapshot().groupPapers).toHaveLength(1);
    expect(holds(path.join(l.ben.home, 'workspaces'), 'zyxprivate').length).toBeGreaterThan(0);
    await l.ben.core.groupExchange();
    expect([await about(l), holds(l.ben.home, 'zyxunsent')]).toEqual([[], []]);
    await l.ada.core.groupExchange();
    expect((await l.ada.core.groupShared(l.ws, { workId: l.workId }))[0]!.comments).toHaveLength(2);
  });

  it('a folder’s setting holds for what is put in it later, and a paper filed elsewhere comes back by itself (TC-SHR-02)', async () => {
    const l = await lab();
    await l.ada.core.groupChange(l.ws, { do: 'create-folder', projectId: l.project.id, parentId: null, name: 'Methods' });
    const methods = (await l.ada.core.groupLibrary(l.ws)).folders[0]!.id;
    await l.ada.core.groupExchange();
    await l.ben.core.groupExchange();
    await keep(l, { kind: 'collection', collectionId: methods, includeDescendants: true }, 'excluded');
    expect(await kept(l)).toEqual(['on-demand']);
    await l.ada.core.groupChange(l.ws, { do: 'create-folder', projectId: l.project.id, parentId: methods, name: 'Proofs' });
    const proofs = (await l.ada.core.groupLibrary(l.ws)).folders.find((f) => f.name === 'Proofs')!.id;
    await l.ada.core.groupChange(l.ws, { do: 'file', workIds: [l.workId], projectId: l.project.id, folderId: proofs });
    await l.ada.core.groupExchange();
    await l.ben.core.groupExchange();
    const now = await l.ben.core.groupLibrary(l.ws);
    expect(now.papers).toEqual([]);
    expect(now.keeping!.folders).toMatchObject({ [methods]: { own: 'excluded', below: true }, [proofs]: { own: null, residency: 'not-synced', because: expect.stringContaining('Methods') } });
    expect(holds(l.ben.home, 'A study of reading')).toEqual([]);
    // A folder's space counts what is in the folders inside it (Run 4 W5.4).
    const folders = async () => { const f = (await l.ada.core.groupLibrary(l.ws)).keeping!.space!.folders; return [f[methods]!.papers, f[proofs]!.papers]; };
    expect(await folders()).toEqual([1, 1]);
    await l.ada.core.groupChange(l.ws, { do: 'file', workIds: [l.workId], projectId: l.project.id, folderId: null });
    expect(await folders()).toEqual([0, 0]);
    await l.ada.core.groupExchange();
    await l.ben.core.groupExchange();
    expect(await papers(l)).toMatchObject([{ title: 'A study of reading together', keep: { residency: 'on-demand' } }]);
  });

  /** Another paper of Ada's in the project. */
  const another = async (l: Lab, title: string) => {
    const { workId: own } = await l.ada.core.importPdf(syntheticPdf([[title]]), `${title}.pdf`);
    await l.ada.core.whenTextReady();
    await l.ada.core.updateWork(own, { title });
    await l.ada.core.groupAddPapers(l.ws, [own], l.project.id, null);
    await l.ada.core.groupExchange();
    return (await l.ada.core.groupLibrary(l.ws)).papers.find((p) => p.title === title)!.id;
  };
  const access = async (l: Lab, visibility: 'private' | 'group') => {
    const p = (await l.ada.core.groupAdmin(l.ws)).projects.find((x) => x.id === l.project.id)!;
    await l.ada.core.groupAdminChange(l.ws, { do: 'project-access', projectId: p.id, version: p.version, ownerId: p.ownerId, visibility, selectedMemberIds: [], roleOverrides: {} });
  };

  it('M30-01: access that ended once and came back: excluding the paper takes nothing of what was written since', async () => {
    const l = await lab();
    const { core } = l.ben;
    await privateNote(l, await core.groupRead(l.ws, l.workId, l.versionId), 'Of the first time');
    await access(l, 'private');
    await core.groupExchange();
    await until(() => core.getSnapshot().groupPapers === undefined);
    await access(l, 'group');
    await core.groupExchange();
    await core.groupVersions(l.ws, l.workId, true);
    const id = await core.groupRead(l.ws, l.workId, l.versionId);
    const second = await privateNote(l, id, '');
    await core.setPieceState(id, 'page-1', 'read');
    const before = core.getSnapshot().groupPapers!.map((p) => [p.work.id, p.reader?.lastPiece]);
    const told = core.getSnapshot().notices.length;
    await keep(l, { kind: 'paper', workId: l.workId }, 'excluded');
    expect(await papers(l)).toEqual([]);
    await core.groupExchange();
    expect(core.getSnapshot().groupPapers!.map((p) => [p.work.id, p.reader?.lastPiece])).toEqual(before);
    expect(core.ownAnnotations([id])).toMatchObject([{ id: second, anchor: { quote: 'partition of graphs' } }]);
    expect(core.getSnapshot().notices).toHaveLength(told);
    // Its end is an end again.
    await access(l, 'private');
    await core.groupExchange();
    await until(() => core.getSnapshot().groupPapers === undefined);
  });

  it.each(['regular exchange', 'exchange of another inclusion'])('M30-02: included again while a page of the %s is on its way, it comes all the same', async (how) => {
    const l = await lab();
    const second = await another(l, 'A second paper');
    await l.ben.core.groupExchange();
    const one: KeepScope = { kind: 'paper', workId: l.workId };
    const two: KeepScope = { kind: 'paper', workId: second };
    await keep(l, one, 'excluded');
    await keep(l, two, 'excluded');
    await another(l, 'News meanwhile');
    let once = false;
    meanwhile = async (request) => {
      if (once || request !== 'GET records') return;
      once = true;
      await keep(l, two, null);
    };
    if (how === 'regular exchange') await l.ben.core.groupExchange();
    else await keep(l, one, null);
    await until(() => once);
    const titles = async () => (await papers(l)).map((p) => p.title).sort();
    const want = [...(how === 'regular exchange' ? [] : ['A study of reading together']), 'A second paper', 'News meanwhile'].sort();
    await settled(async () => JSON.stringify(await titles()) === JSON.stringify(want));
    // In the end the position is the last one: the next exchange asks once.
    await wait(100);
    meanwhile = null;
    asked = [];
    await l.ben.core.groupExchange();
    expect([await titles(), asked.filter((a) => a === 'GET records').length]).toEqual([want, 1]);
  });

  it('M30-03: the reader asks for the text and the bytes at once: the file comes one time, is not deleted under either, and does not stay', async () => {
    const l = await lab();
    await keep(l, group(l), 'online-only');
    const read = l.ben.extractor.extract.bind(l.ben.extractor);
    // The extractor has to start first: the bytes are given out long before it opens the file.
    l.ben.extractor.extract = async (file) => { await wait(150); return read(file); };
    asked = [];
    const [map, file] = await Promise.all([l.ben.core.groupText(l.ws, l.workId, l.versionId), l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId)]);
    expect([map.pages[0]!.text.includes(INSIDE), file.bytes.length > 100]).toEqual([true, true]);
    expect(asked.filter((a) => a.includes('/parts/'))).toHaveLength(1);
    expect(pdfs(l.ben.home)).toBe(0);
    // One after the other too: the copy waits for the reader, and goes when they have it.
    shut(l.ben.core);
    const again = await person('ben');
    l.ben = again;
    await until(() => again.core.getSnapshot().groups?.groups[0]?.state === 'open');
    asked = [];
    await again.core.groupText(l.ws, l.workId, l.versionId);
    expect(pdfs(again.home)).toBe(1);
    await again.core.groupExchange();
    await again.core.groupOpenVersion(l.ws, l.workId, l.versionId);
    expect([asked.filter((a) => a.includes('/parts/')).length, pdfs(again.home)]).toEqual([1, 0]);
  });

  it('M30-03: a copy that waits for the reader goes at once when the file is withdrawn', async () => {
    const l = await lab();
    await keep(l, group(l), 'online-only');
    await l.ben.core.groupText(l.ws, l.workId, l.versionId);
    expect(pdfs(l.ben.home)).toBe(1);
    const { versions } = await l.ada.core.groupVersions(l.ws, l.workId, true);
    await l.ada.core.groupWithdrawGrant(l.ws, versions[0]!.grants[0]!.id);
    await l.ben.core.groupVersions(l.ws, l.workId, true);
    expect(pdfs(l.ben.home)).toBe(0);
  });

  it('M30-03: one of two who wait for the same file gives up; the other still gets it', async () => {
    const l = await lab();
    const w = (l.ben.core as unknown as { groupsHere: { workspace(id: string): { files: import('../../core/src/service/groupFiles').GroupFiles } } }).groupsHere.workspace(l.ws);
    const stop = new AbortController();
    meanwhile = async (request) => { if (request.includes('/parts/')) { stop.abort(new Error('closed')); await wait(20); } };
    asked = [];
    const [first, second] = await Promise.allSettled([w.files.open(l.workId, l.versionId, undefined, stop.signal), w.files.open(l.workId, l.versionId)]);
    expect(first).toMatchObject({ status: 'rejected', reason: { message: 'closed' } });
    expect(second.status).toBe('fulfilled');
    expect(asked.filter((a) => a.includes('/parts/'))).toHaveLength(1);
    // Given up by the only one who waited, nothing of it is kept, and it can be asked for again.
    await l.ben.core.groupDropCopies(l.ws);
    const alone = new AbortController();
    meanwhile = async (request) => { if (request.includes('/parts/')) alone.abort(new Error('closed')); };
    await expect(w.files.open(l.workId, l.versionId, undefined, alone.signal)).rejects.toThrow('closed');
    meanwhile = null;
    await wait(30);
    expect(pdfs(l.ben.home)).toBe(0);
    expect((await l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId)).bytes.length).toBeGreaterThan(100);
  });

  it('M30-07: a comment on words that are not kept here asks for nothing more, and is there when they are wanted again', async () => {
    const l = await lab();
    const on = await talk(l);
    await l.ben.core.groupExchange();
    await keep(l, { kind: 'paper', workId: l.workId }, 'excluded');
    await l.ben.core.groupExchange();
    await l.ada.core.groupSharedChange(l.ws, { do: 'comment', on, text: 'zyxlater of Ada' });
    await l.ada.core.groupExchange();
    asked = [];
    await l.ben.core.groupExchange();
    expect(asked.filter((a) => a.startsWith('GET records'))).toEqual(['GET records']);
    expect(holds(l.ben.home, 'zyxlater')).toEqual([]);
    // Pages of the project are kept, so something of it is listed; that some is missing is said.
    expect((await l.ben.core.groupOverview(l.ws)).partial).toBe(true);
    await keep(l, { kind: 'paper', workId: l.workId }, null);
    await settled(async () => (await about(l)).length === 1);
    expect((await about(l))[0]).toMatchObject({ comments: [{ text: 'zyxcomment there' }, { text: 'zyxlater of Ada' }] });
  });

  it('M30-10: words of a project whose access ended are not called missing for good', async () => {
    const l = await lab();
    await talk(l);
    await l.ben.core.groupExchange();
    await keep(l, inProject(l.project.id), 'metadata');
    expect((await l.ben.core.groupOverview(l.ws)).partial).toBe(true);
    await access(l, 'private');
    await l.ben.core.groupExchange();
    expect((await l.ben.core.groupOverview(l.ws)).partial).toBeUndefined();
  });

  it('M30-10: a file of an online-only project does not stay while another place of its paper is locked', async () => {
    const l = await lab();
    await l.ada.core.groupAdminChange(l.ws, { do: 'create-project', name: 'Second', visibility: 'group' });
    const other = (await l.ada.core.groupAdmin(l.ws)).projects.find((p) => p.name === 'Second')!;
    await l.ada.core.groupExchange();
    await l.ada.core.groupChange(l.ws, { do: 'file', workIds: [l.workId], projectId: other.id, folderId: null });
    await onlineOnly(l, true);
    await l.ada.core.groupExchange();
    await l.ben.core.groupExchange();
    await l.ada.core.groupAdminChange(l.ws, { do: 'project-access', projectId: other.id, version: other.version, ownerId: other.ownerId, visibility: 'private', selectedMemberIds: [], roleOverrides: {} });
    unproven = true;
    await l.ben.core.groupExchange();
    expect((await papers(l)).map((p) => p.id)).toEqual([l.workId]);
    await l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId);
    expect(pdfs(l.ben.home)).toBe(0);
  });

  it('M31-04: nor when this computer’s own setting keeps no copies either', async () => {
    const l = await lab();
    await l.ada.core.groupAdminChange(l.ws, { do: 'create-project', name: 'Second', visibility: 'group' });
    const other = (await l.ada.core.groupAdmin(l.ws)).projects.find((p) => p.name === 'Second')!;
    await l.ada.core.groupExchange();
    await l.ada.core.groupChange(l.ws, { do: 'file', workIds: [l.workId], projectId: other.id, folderId: null });
    await onlineOnly(l, true);
    await l.ada.core.groupExchange();
    await l.ben.core.groupExchange();
    await keep(l, group(l), 'online-only');
    await l.ada.core.groupAdminChange(l.ws, { do: 'project-access', projectId: other.id, version: other.version, ownerId: other.ownerId, visibility: 'private', selectedMemberIds: [], roleOverrides: {} });
    unproven = true;
    await l.ben.core.groupExchange();
    expect((await papers(l)).map((p) => p.id)).toEqual([l.workId]);
    await l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId);
    expect(pdfs(l.ben.home)).toBe(0);
  });

  /** A part of the group's copy on Ben's computer, for what cannot be reached from outside. */
  const inside = (l: Lab) => (l.ben.core as unknown as { groupsHere: { workspace(id: string): { files: { waitMs: number }; keeps: { letGo: (of: Iterable<string>) => void } } } }).groupsHere.workspace(l.ws);

  it('M31-02: stopped between erasing a paper and remembering it, nothing is erased; it comes back when it is wanted', async () => {
    const l = await lab();
    const { keeps } = inside(l);
    const letGo = keeps.letGo.bind(keeps);
    let failed = 0;
    keeps.letGo = () => { failed++; throw new Error('stopped here'); };
    await keep(l, { kind: 'paper', workId: l.workId }, 'excluded').catch(() => undefined);
    expect(failed).toBeGreaterThan(0);
    expect(holds(l.ben.home, 'A study of reading together')).not.toEqual([]);
    keeps.letGo = letGo;
    shut(l.ben.core);
    const again = await person('ben');
    l.ben = again;
    await until(() => again.core.getSnapshot().groups?.groups[0]?.state === 'open');
    expect(await papers(l)).toEqual([]);
    await keep(l, { kind: 'paper', workId: l.workId }, null);
    await settled(async () => (await papers(l)).length === 1);
  });

  it('M31-03: a copy fetched for its text alone goes when the reader does not open it in time, and its text with it', async () => {
    const l = await lab();
    await keep(l, group(l), 'online-only');
    inside(l).files.waitMs = 300;
    await l.ben.core.groupText(l.ws, l.workId, l.versionId);
    expect(pdfs(l.ben.home)).toBe(1);
    await until(() => pdfs(l.ben.home) === 0);
    expect(holds(l.ben.home, INSIDE)).toEqual([]);
    // It can be asked for again.
    expect((await l.ben.core.groupText(l.ws, l.workId, l.versionId)).pages[0]!.text).toContain(INSIDE);
  });

  it('kinds of content are chosen apart, for all groups; the choice and the settings outlive a restart', async () => {
    const l = await lab();
    await talk(l);
    await l.ben.core.groupExchange();
    await l.ben.core.groupKeepDefaults({ all: 'offline', pdfs: false, supplements: true, words: false });
    expect(await papers(l)).toMatchObject([{ keep: { residency: 'offline', words: false } }]);
    expect(await about(l)).toEqual([]);
    await l.ben.core.groupExchange();
    await l.ben.core.groupOpenVersion(l.ws, l.workId, l.versionId);
    expect(pdfs(l.ben.home)).toBe(0);
    await keep(l, inProject(l.project.id), 'metadata');
    // Closed while words were shown: they go at the next start.
    await l.ben.core.groupBorrow(l.ws, { workId: l.workId });
    expect(await about(l)).toHaveLength(1);
    shut(l.ben.core);
    const again = await person('ben');
    l.ben = again;
    await until(() => again.core.getSnapshot().groups?.groups[0]?.state === 'open');
    expect(again.core.getSnapshot().groups!.keep).toEqual({ all: 'offline', pdfs: false, supplements: true, words: false });
    expect(await papers(l)).toMatchObject([{ keep: { residency: 'metadata' } }]);
    expect([await about(l), holds(again.home, 'zyxtitle')]).toEqual([[], []]);
    await again.core.groupKeepDefaults({ all: 'on-demand', pdfs: true, supplements: true, words: true });
    await keep(l, inProject(l.project.id), null);
    await settled(async () => (await about(l)).length === 1);
  });

  it('the record of a project is read through the desktop, and the whole group’s only by its administrators', async () => {
    const l = await lab();
    await onlineOnly(l, true);
    const whole = await l.ada.core.groupAudit(l.ws, null, null);
    expect(whole.entries[0]).toMatchObject({ action: 'set-online-only', outcome: 'ok:on', about: 'Shared', actor: { name: expect.stringMatching(/./) } });
    await expect(l.ben.core.groupAudit(l.ws, null, null)).rejects.toThrow(/owners and admins/);
    const his = await l.ben.core.groupAudit(l.ws, l.project.id, null);
    expect(his.entries.map((e) => e.action)).toEqual(['set-online-only', 'share-file', 'set-file-policy', 'create-project']);
    expect((await l.ben.core.groupAudit(l.ws, l.project.id, his.entries[1]!.seq)).entries.map((e) => e.action)).toEqual(['set-file-policy', 'create-project']);
  });
});
