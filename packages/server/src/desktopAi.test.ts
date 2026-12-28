import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { pieceName, readingPieces } from '@researchbase/domain/ai/pieces';
import type { AiRequest, CoreSnapshot } from '@researchbase/domain/client';
import type { AiPrivacyMode, Id } from '@researchbase/domain/types';
import type { FetchLike } from '../../core/src/net/gateway';
import { InProcessExtractor } from '../../core/src/pdf/inProcess';
import { LocalCore } from '../../core/src/service/localCore';
import { testPicture } from '../../core/src/service/picture';
import { dispatch } from '../../core/src/service/rpc';
import { syntheticPdf } from '../../core/src/testing';
import { openServer } from './bootstrap';
import { oidcVerifier } from './identity';
import { generateKeys, type ServerKeys } from './keys';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';
import { memoryRateLimiter } from './rateLimit';
import { whileOpen } from './testing/onDisk';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp } from './testing/idp';

/**
 * AI for a paper read in a group (ADR 0026; REQ-AI-03): two whole cores, the server's application, sign-ins at a real
 * OpenID provider on this computer, real PDFs and databases. The network between the gateway and the application is a
 * direct call, and a recording stand-in answers in place of a model: no real model is used.
 */
const ORIGIN = 'http://127.0.0.1:8787';
const RESOURCES = path.dirname(createRequire(path.resolve('../core/package.json')).resolve('pdfjs-dist/package.json'));
const MODELS = { local: 'http://localhost:11434/v1', cloud: 'https://models.example.org/v1' };
const CLAIM = 'We assume a steady load on every machine.';
const ASK: AiRequest = { kind: 'ask', pieceIds: [], question: 'What does it assume?' };
let idp: TestIdp;
let keys: ServerKeys;
let dir: string;
let db: SqliteDb;
let app: Hono;
let open: LocalCore[] = [];
let down = false;
let hold: ((where: string) => Promise<void>) | null = null;
/** What reached the stand-in. */
let sent: { url: string; text: string }[] = [];
let model: (signal: AbortSignal) => Promise<Response> | Response;

beforeAll(async () => {
  idp = await startTestIdp();
  keys = (await generateKeys()).keys;
});
afterAll(async () => { await idp.close(); });
beforeEach(async () => {
  down = false;
  hold = null;
  sent = [];
  model = () => Response.json({ choices: [{ message: { content: JSON.stringify({ items: [{ text: 'zyxmodel says it is steady.', quote: CLAIM, basis: 'paper' }] }) }, finish_reason: 'stop' }] });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-group-ai-'));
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

const network: FetchLike = async (url, init) => {
  const u = new URL(url);
  if (Object.values(MODELS).some((m) => url.startsWith(m))) {
    sent.push({ url, text: init.body ? new TextDecoder().decode(init.body as Uint8Array) : '' });
    return model(init.signal);
  }
  if (u.origin !== ORIGIN) {
    // Only the sign-in on this computer is real. A test never reaches a service outside, also when what it tests is broken.
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') { sent.push({ url, text: '' }); throw new TypeError('fetch failed'); }
    return fetch(url, init as RequestInit);
  }
  if (down) throw new TypeError('fetch failed');
  await hold?.(u.pathname);
  return app.request(url, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}) });
};

async function person(who: string): Promise<{ core: LocalCore; home: string }> {
  const home = path.join(dir, who);
  const mine = new Map<string, string>();
  const core = await LocalCore.open({
    dataDir: home, network: { fetch: network }, extractor: new InProcessExtractor(RESOURCES),
    host: {
      secrets: { get: async (k) => mine.get(k) ?? null, set: async (k, v) => { mine.set(k, v); }, delete: async (k) => { mine.delete(k); } },
      openBrowser: async (url) => { await fetch(await idp.browse(url, who)); return true; },
    },
  });
  open.push(core);
  return { core, home };
}

/** Ada shares a paper with a project; Ben reads it, with a model set up. */
async function lab(where: keyof typeof MODELS = 'cloud', status: 'published' | 'under-review' = 'published') {
  const ada = await person('ada');
  const { workspaceId: ws } = await ada.core.groupCreate(ORIGIN, 'Synthetic lab', idp.issuer);
  await ada.core.groupSetSchedule({ frequency: 'manual', minutes: 15 });
  await ada.core.groupAdminChange(ws, { do: 'create-project', name: 'Shared', visibility: 'group' });
  const project = (await ada.core.groupAdmin(ws)).projects[0]!;
  await ada.core.groupAdminChange(ws, { do: 'file-policy', projectId: project.id, policy: 'any-audience' });
  await ada.core.groupExchange();
  const { workId: own } = await ada.core.importPdf(syntheticPdf([['A Synthetic Cache', 'Abstract', 'Can a cache learn?', '1 Introduction', 'Memory is slow.'], ['2 Method', CLAIM, '3 Conclusion', 'It improved two traces.']]), 'Cache.pdf');
  await ada.core.whenTextReady();
  await ada.core.updateWork(own, { title: 'A Synthetic Cache', doi: '10.1234/cache', status });
  await ada.core.groupAddPapers(ws, [own], project.id, null);
  await ada.core.groupExchange();
  const workId = (await ada.core.groupLibrary(ws)).papers[0]!.id;
  const version = ada.core.getSnapshot().works[0]!.versions[0]!.version.id;
  expect(await ada.core.groupShareVersion(ws, version, { workId, projectId: project.id, kind: 'pdf', label: 'Preprint', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true })).toMatchObject({ shared: true });
  const { invitation } = await ada.core.groupInvite(ws, { role: 'researcher', days: 1, email: 'ben@example.org' });
  const ben = await person('ben');
  await ben.core.groupJoin(invitation, idp.issuer);
  await ben.core.groupSetSchedule({ frequency: 'manual', minutes: 15 });
  await ben.core.groupExchange();
  const versionId = (await ben.core.groupVersions(ws, workId, true)).versions[0]!.id;
  const paper = await ben.core.groupRead(ws, workId, versionId);
  await ben.core.setAiProvider({ kind: where, endpoint: MODELS[where], model: 'test-model', room: 8_000 });
  await ben.core.updateSettings({ aiEnabled: true, aiMode: 'cloud-allowed' });
  ben.core.focusWorks([paper]);
  const rule = (r: AiPrivacyMode) => ada.core.groupAdminChange(ws, { do: 'ai-rule', projectId: project.id, rule: r });
  const prepare = (r: AiRequest = ASK) => ben.core.prepareAi(paper, versionId, r);
  const ready = (r?: AiRequest): Id => {
    const v = prepare(r);
    if (!v.ok) throw new Error(v.reason);
    return v.id;
  };
  const seen = (s: CoreSnapshot = ben.core.getSnapshot()) => s.aiFragments;
  const shown = () => ben.core.getSnapshot().groupPapers![0]!.group!.ai!;
  return { ada, ben, ws, workId, versionId, project, paper, rule, prepare, ready, seen, shown };
}

describe('a model and a paper read in a group', () => {
  it('only a model on one’s own computer reads it until the group decides; then what the strictest rule allows, and the answer stays private', async () => {
    const l = await lab();
    expect(l.shown()).toEqual({ mode: 'local-only', because: 'the project “Shared” of the group “Synthetic lab”' });
    expect(l.prepare()).toEqual({ ok: false, reason: 'Sending to a cloud service is not allowed by the project “Shared” of the group “Synthetic lab”. Nothing was sent.' });
    await l.rule('cloud-confirm');
    await l.ben.core.groupExchange();
    expect(l.prepare()).toMatchObject({ ok: true, confirm: true, place: 'cloud', mode: 'cloud-confirm' });
    expect(await l.ben.core.sendAi(l.ready(), false)).toEqual({ ok: false, reason: 'This needs your confirmation. Nothing was sent.' });
    expect(sent).toEqual([]);
    expect(await l.ben.core.sendAi(l.ready(), true)).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain(CLAIM);
    expect(l.seen()).toMatchObject([{ workId: l.paper, kind: 'answer', grounding: 'paper', quote: { text: CLAIM, verified: true } }]);
    // Nothing of it goes to the group.
    await l.ben.core.groupExchange();
    await l.ada.core.groupExchange();
    expect(whileOpen(l.ada.home, ['zyxmodel'])).toEqual([]);
    expect(JSON.stringify(await db.all('SELECT * FROM sync_record', []))).not.toContain('zyxmodel');
    // The reader's own setting is stricter: it holds.
    await l.ben.core.updateSettings({ aiMode: 'local-only' });
    expect(l.prepare()).toMatchObject({ ok: false, reason: expect.stringContaining('not allowed by your own setting') });
  });

  it('a group’s paper is not told to an agent that searches, wherever it runs and whatever the project allows (REQ-AI-04, review M41-11)', async () => {
    const l = await lab('local');
    await l.rule('cloud-allowed');
    await l.ben.core.groupExchange();
    for (const where of ['local', 'cloud'] as const) {
      await l.ben.core.setAiProvider({ kind: where, endpoint: MODELS[where], model: 'searcher', room: 8_000 }, 'lookup');
      expect(l.ben.core.prepareLookupAi('What is close to it?', [l.paper])).toEqual({ ok: false, reason: '“A Synthetic Cache” is not used for searches outside your library: it belongs to a group. Take it out of the question. Nothing was sent.' });
    }
    expect(sent).toEqual([]);
    // Where an agent names it by itself, it is not looked up, by its title or by its identifier.
    await l.ben.core.setAiProvider({ kind: 'local', endpoint: MODELS.local, model: 'searcher', room: 8_000 }, 'lookup');
    model = () => Response.json({ choices: [{ message: { content: JSON.stringify({ items: [{ title: 'The Synthetic Caches', year: 2020 }, { title: 'Something Else', doi: '10.1234/cache' }] }) }, finish_reason: 'stop' }] });
    const q = l.ben.core.prepareLookupAi('What is close to it?', []);
    if (!q.ok) throw new Error(q.reason);
    const { searchId } = (await l.ben.core.sendAi(q.id, true)) as { searchId: Id };
    let v = await l.ben.core.confirmNamed(searchId);
    while (v.named.some((n) => n.state === 'waiting')) v = await l.ben.core.confirmNamed(searchId);
    expect(v.named.map((n) => [n.state, n.note?.includes('it belongs to a group')])).toEqual([['held', true], ['held', true]]);
    expect(sent.map((s) => s.url)).toEqual([expect.stringContaining(MODELS.local)]);
    // Nor is it put in order with the reader’s own papers (ADR 0034 item 9).
    expect((await l.ben.core.triage([l.paper])).ranked).toEqual([]);
  });

  it('a paper that is not public stays on the computer whatever the project allows', async () => {
    const l = await lab('cloud', 'under-review');
    await l.rule('cloud-allowed');
    await l.ben.core.groupExchange();
    expect(l.prepare()).toMatchObject({ ok: false, reason: expect.stringContaining('the state of this paper: it is not public') });
  });

  it('the server is asked just before the text goes: a rule made stricter meanwhile holds, and without an answer nothing leaves the computer', async () => {
    const l = await lab();
    await l.rule('cloud-allowed');
    await l.ben.core.groupExchange();
    const first = l.ready();
    const second = l.ready();
    const third = l.ready();
    down = true;
    expect(await l.ben.core.sendAi(first, true)).toEqual({ ok: false, reason: 'The group’s server could not be asked whether the group still allows this. Nothing was sent.' });
    down = false;
    // Not exchanged since: this computer's own list still says that it is allowed.
    await l.rule('lab-only');
    expect(l.prepare()).toMatchObject({ ok: true });
    expect(await l.ben.core.sendAi(second, true)).toEqual({ ok: false, reason: 'Sending to a cloud service is no longer allowed by the group “Synthetic lab”. Nothing was sent.' });
    expect(l.prepare()).toMatchObject({ ok: false });
    await l.rule('cloud-allowed');
    // What was told with the paper's files counts until the next exchange.
    expect(l.prepare()).toMatchObject({ ok: false });
    await l.ben.core.groupExchange();
    expect(l.prepare()).toMatchObject({ ok: true });
    // The file itself was withdrawn.
    const grant = (await l.ada.core.groupVersions(l.ws, l.workId, true)).versions[0]!.grants[0]!.id;
    await l.ada.core.groupWithdrawGrant(l.ws, grant);
    expect(await l.ben.core.sendAi(third, true)).toEqual({ ok: false, reason: 'This file is no longer shared with you. Ask whoever shared it to share it again. Nothing was sent.' });
    expect(sent).toEqual([]);
  });

  it('stopping while the group’s server is asked sends nothing, and does not wait for it', async () => {
    const l = await lab();
    await l.rule('cloud-allowed');
    await l.ben.core.groupExchange();
    const id = l.ready();
    let go!: () => void;
    let asking!: () => void;
    const reached = new Promise<void>((r) => { asking = r; });
    hold = async (p) => { if (p.endsWith('/versions')) { asking(); await new Promise<void>((r) => { go = r; }); } };
    const r = l.ben.core.sendAi(id, true);
    await reached;
    l.ben.core.cancelAi(id);
    expect(await r).toEqual({ ok: false, reason: 'Stopped. Nothing was sent.' });
    go();
    expect(sent).toEqual([]);
  });

  it('a model on this computer also answers when the group’s server cannot be reached, unless the group turned AI off', async () => {
    const l = await lab('local');
    down = true;
    expect(await l.ben.core.sendAi(l.ready(), false)).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
    expect(l.seen()).toHaveLength(1);
    down = false;
    const id = l.ready();
    await l.rule('disabled');
    expect(await l.ben.core.sendAi(id, false)).toEqual({ ok: false, reason: 'AI was turned off by the group “Synthetic lab”. Nothing was sent.' });
    expect(sent).toHaveLength(1);
    // Answers from before are hidden with it, without any further step, and come back with the rule.
    await l.ben.core.groupExchange();
    await vi.waitFor(() => expect(l.seen()).toEqual([]));
    // The window hears of an exchange a moment after it.
    await vi.waitFor(() => expect(l.shown()).toEqual({ mode: 'disabled', because: 'the project “Shared” of the group “Synthetic lab”' }));
    await l.rule('local-only');
    await l.ben.core.groupExchange();
    await vi.waitFor(() => expect(l.seen()).toHaveLength(1));
  });

  it('a model on this computer does not wait for a server that never answers', async () => {
    const l = await lab('local');
    const id = l.ready();
    hold = (p) => (p.endsWith('/versions') ? new Promise(() => undefined) : Promise.resolve());
    expect(await Promise.race([l.ben.core.sendAi(id, false), new Promise((x) => setTimeout(x, 15_000, 'still waiting'))])).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
  });

  it('a rule made stricter while the model answers stops the request, and the answer is not kept', async () => {
    const l = await lab();
    await l.rule('cloud-allowed');
    await l.ben.core.groupExchange();
    model = (signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason), { once: true }));
    const r = l.ben.core.sendAi(l.ready(), true);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await l.rule('disabled');
    await l.ben.core.groupExchange();
    expect(await Promise.race([r, new Promise((x) => setTimeout(x, 5_000, 'not stopped'))])).toEqual({ ok: false, reason: 'AI was turned off by the project “Shared” of the group “Synthetic lab”. The answer was not kept.' });
    await l.rule('cloud-allowed');
    await l.ben.core.groupExchange();
    expect(l.seen()).toEqual([]);
  });

  it('a group taken off this computer lets no model read its papers', async () => {
    const l = await lab('local');
    const id = l.ready();
    await l.ben.core.groupRemove(l.ws);
    expect(l.shown()).toEqual({ mode: 'disabled', because: 'the group “Synthetic lab”, whose copy cannot be used here now' });
    expect(await l.ben.core.sendAi(id, false)).toMatchObject({ ok: false });
    expect(sent).toEqual([]);
  });

  it('nobody has said that it is public: it stays with a model on one’s own computer until a member does (U-24)', async () => {
    const l = await lab();
    await l.rule('cloud-allowed');
    // As a paper of 1.0.0-rc.1, or one whose status came from Zotero: published, and nobody's word.
    const held = (l.ada.core as unknown as { groupsHere: { open: Map<string, { store: { get(id: Id): { data: object }; put(t: string, d: object, o: object): void } }> } }).groupsHere.open.get(l.ws)!.store;
    const { statusConfirmed: _, ...before } = held.get(l.workId).data as { statusConfirmed?: unknown };
    held.put('work', before, { id: l.workId });
    await l.ada.core.groupExchange();
    await l.ben.core.groupExchange();
    expect(l.prepare()).toMatchObject({ ok: false, reason: expect.stringContaining('nobody has confirmed that it is public') });
    await l.ben.core.groupChange(l.ws, { do: 'edit', workId: l.workId, patch: { status: 'published' }, seen: { status: 'published' } });
    expect(l.prepare()).toMatchObject({ ok: true });
    expect(sent).toEqual([]);
  });

  it('the state the group gives a paper now counts, not the one it had when it was first opened (review M33-01)', async () => {
    const l = await lab();
    await l.rule('cloud-allowed');
    await l.ben.core.groupExchange();
    const early = l.ready();
    const own = (await l.ada.core.groupLibrary(l.ws)).papers[0]!;
    await l.ada.core.groupChange(l.ws, { do: 'edit', workId: l.workId, patch: { status: 'under-review', title: 'A Confidential Cache' }, seen: { status: own.status, title: own.title } });
    await l.ada.core.groupExchange();
    // Ben's computer has not heard of it: the server says so when it is asked, just before the text would go.
    expect(l.prepare()).toMatchObject({ ok: true });
    expect(await l.ben.core.sendAi(early, true)).toMatchObject({ ok: false, reason: expect.stringContaining('Nothing was sent') });
    expect(sent).toEqual([]);
    const meanwhile = await l.ben.core.groupExchange().then(() => l.prepare());
    // Never opened with "Read" again, and refused for what it is.
    expect(meanwhile).toMatchObject({ ok: false, reason: expect.stringContaining('the state of this paper: it is not public') });
    // Each paper of a group has a context of its own, so the gateway asks for this paper's rule (review M33-06).
    const host = (l.ben.core as unknown as { ai(): { host: { paper(id: Id): { rules: { context: string }[] } } } }).ai().host;
    expect(host.paper(l.paper).rules.map((r) => r.context)).toEqual([`paper:${l.paper}`, `group:${l.ws}:${l.workId}`]);
    await vi.waitFor(() => expect(l.ben.core.getSnapshot().groupPapers![0]!.work).toMatchObject({ title: 'A Confidential Cache', status: 'under-review' }));
    // Published again, it may go again.
    await l.ada.core.groupChange(l.ws, { do: 'edit', workId: l.workId, patch: { status: 'published' }, seen: { status: 'under-review' } });
    await l.ada.core.groupExchange();
    await l.ben.core.groupExchange();
    expect(await l.ben.core.sendAi(l.ready(), true)).toMatchObject({ ok: true });
  });

  it('the text of a paper that does not stay here is read again for a request, and without it the way out is said (review M33-07)', async () => {
    const l = await lab('local');
    await l.ada.core.groupAdminChange(l.ws, { do: 'online-only', projectId: l.project.id, onlineOnly: true });
    await l.ben.core.groupExchange();
    const prepare = () => dispatch(l.ben.core, { t: 'call', id: 1, method: 'prepareAi', args: [l.paper, l.versionId, ASK] });
    await l.ben.core.groupText(l.ws, l.workId, l.versionId);
    // Four others were read since: what is kept in memory for papers read here is gone.
    const forget = () => [...(l.ben.core as unknown as { groupsHere: { open: Map<string, { files: { maps: Map<string, unknown> } }> } }).groupsHere.open.values()].forEach((w) => w.files.maps.clear());
    forget();
    expect(l.prepare()).toEqual({ ok: false, reason: 'The text of this version is not there. Open the paper again.' });
    expect(await prepare()).toMatchObject({ ok: true, value: { ok: true } });
  });

  it('a note saved from an answer, and a draft taken over, keep only the reader’s words when access ends, also after the answer was removed (review M33-02)', async () => {
    const l = await lab('local');
    const me = l.ben.core;
    const said = (text: string, quote = CLAIM) => { model = () => Response.json({ choices: [{ message: { content: JSON.stringify({ items: [{ c: 'category', text, quote, basis: 'paper' }] }) }, finish_reason: 'stop' }] }); };
    const ask = async (r?: AiRequest) => { const a = await me.sendAi(l.ready(r), false); if (!a.ok) throw new Error(a.reason); return l.seen().find((f) => f.id === a.fragmentIds[0])!; };
    // As `saveQa` in the window writes it.
    const note = (own: string, text: string, quote: string) => me.addAnnotation({
      workId: l.paper, anchor: { versionId: l.versionId, pieceId: 'p', quote, prefix: '', suffix: '', start: 0, end: quote.length, page: 2 }, category: 'note', audience: { kind: 'private' },
      body: `Q: What does it assume?\nA: ${own}\nA (test-model, not checked by me): ${text}\n   “${quote}” (§2 Method, p. 2)`,
    });
    said('zyxmodel says it is steady.');
    const first = await ask();
    await note('My view of it.', first.text, CLAIM);
    said('zyxmodel says it got better.', 'It improved two traces.');
    const second = await ask();
    await note('My doubt about it.', second.text, 'It improved two traces.');
    await me.removeFragments([second.id]);
    // "Remove" deletes it: only the reader's own note has the words now.
    expect(JSON.stringify(l.seen())).not.toContain('got better');
    said('zyxmodel: a new tool for caches');
    const draft = await ask({ kind: 'pass1-fivecs' });
    const c = (text = '') => ({ text, checked: false });
    await me.updatePass1(l.paper, { fiveCs: { category: c(draft.text), context: c('My context'), correctness: c(), contributions: c(), clarity: c() } });
    const exported = JSON.stringify(me.writtenRecords(null));
    for (const own of ['My view of it.', 'My doubt about it.', 'My context']) expect(exported).toContain(own);
    for (const theirs of ['zyxmodel', CLAIM, 'It improved two traces.']) expect(exported).not.toContain(theirs);
    const ben = (await l.ada.core.groupAdmin(l.ws)).members.find((m) => m.role !== 'owner')!.id;
    await l.ada.core.groupAdminChange(l.ws, { do: 'remove-member', memberId: ben });
    await me.groupExchange();
    expect(me.getSnapshot().groupPapers).toBeUndefined();
    expect(whileOpen(l.ben.home, ['zyxmodel', CLAIM, 'It improved two traces.'])).toEqual([]);
    const kept = me.writtenRecords(null).notes.map((n) => n.body).join('\n');
    for (const own of ['My view of it.', 'My doubt about it.', 'My context']) expect(kept).toContain(own);
  });

  it('what a reader wrote about their own papers is there for a group’s paper, not the other way round, and follows their rules (READ-PRIN-02)', async () => {
    const l = await lab();
    const me = l.ben.core;
    const own = async (title: string) => {
      const { workId } = await me.importPdf(syntheticPdf([[title, 'Nothing else.']]), `${title}.pdf`);
      await me.whenTextReady();
      await me.updateWork(workId, { title, status: 'published' });
      return workId;
    };
    const earlier = await own('Another cache');
    const later = await own('A third cache');
    await me.saveNugget({ workId: earlier, kind: 'claim', text: 'zyxmine: admission decides', quote: '', pieceId: 'p', checked: true });
    const c = (text = '') => ({ text, checked: false });
    await me.updatePass1(l.paper, { background: { 'bg-load': 'known' }, fiveCs: { category: c(), context: c('zyxgroup: a cache at the edge'), correctness: c(), contributions: c(), clarity: c() } });
    expect(JSON.stringify(me.getSnapshot().groupPapers)).toContain('zyxgroup');
    expect(me.readerContext(l.paper, l.versionId).papers.map((p) => p.workId)).toEqual([earlier]);
    const there = me.readerContext(later, null);
    expect([there.papers.map((p) => p.workId), there.known]).toEqual([[earlier], []]);
    expect(JSON.stringify(there)).not.toContain('zyxgroup');
    await l.rule('cloud-allowed');
    await me.groupExchange();
    const prepare = (notes?: boolean) => {
      const v = me.prepareAi(l.paper, l.versionId, { kind: 'pass1-fivecs' }, undefined, notes);
      if (!v.ok) throw new Error(v.reason);
      return { id: v.id, notes: v.notes, has: JSON.stringify(v.messages).includes('zyxmine') };
    };
    expect(prepare()).toMatchObject({ notes: { papers: 1, sent: 0, kept: 0 }, has: false });
    expect(prepare(true)).toMatchObject({ notes: { papers: 1, sent: 1, kept: 0 }, has: true });
    await me.setPaperAiRule(earlier, 'local-only');
    expect(prepare(true)).toMatchObject({ notes: { papers: 0, sent: 0, kept: 1 }, has: false });
    expect(sent).toEqual([]);
  });

  it('when access ends, the paper kept for the reader’s words is the one the group had last, and goes to no cloud service unasked (review M34-02)', async () => {
    const l = await lab();
    const me = l.ben.core;
    const c = (text = '') => ({ text, checked: false });
    await me.updatePass1(l.paper, { fiveCs: { category: c(), context: c('zyxmine: a cache at the edge'), correctness: c(), contributions: c(), clarity: c() } });
    const own = (await l.ada.core.groupLibrary(l.ws)).papers[0]!;
    await l.ada.core.groupChange(l.ws, { do: 'edit', workId: l.workId, patch: { status: 'under-review', title: 'A Confidential Cache' }, seen: { status: own.status, title: own.title } });
    await l.ada.core.groupExchange();
    await me.groupExchange();
    await vi.waitFor(() => expect(me.writtenRecords(null).groupPapers[0]!.citation.title).toBe('A Confidential Cache'));
    const ben = (await l.ada.core.groupAdmin(l.ws)).members.find((m) => m.role !== 'owner')!.id;
    await l.ada.core.groupAdminChange(l.ws, { do: 'remove-member', memberId: ben });
    await me.groupExchange();
    const kept = me.getSnapshot().works.map((w) => w.work);
    expect(kept).toMatchObject([{ title: 'A Confidential Cache', status: 'under-review', aiPolicy: 'local-only' }]);
    const { workId } = await me.importPdf(syntheticPdf([['Another cache at the edge', 'Nothing else.']]), 'own.pdf');
    await me.whenTextReady();
    await me.updateWork(workId, { title: 'Another cache at the edge', status: 'published' });
    await me.setAiProvider({ kind: 'cloud', endpoint: 'https://models.example.org/v1', model: 'test-model', room: 8_000 });
    const version = me.getSnapshot().works.find((w) => w.work.id === workId)!.versions[0]!.version.id;
    const ask = () => me.prepareAi(workId, version, { kind: 'pass1-fivecs' }, undefined, true);
    expect(ask()).toMatchObject({ ok: true, notes: { papers: 0, sent: 0, kept: 1 } });
    expect(JSON.stringify(ask())).not.toContain('zyxmine');
    // Theirs to decide, like for every paper of their library.
    await me.setPaperAiRule(kept[0]!.id, 'cloud-allowed');
    expect(ask()).toMatchObject({ ok: true, notes: { papers: 1, sent: 1, kept: 0 } });
    expect(sent).toEqual([]);
  });

  it('when access ends, what the model wrote goes and the reader’s own answer stays', async () => {
    const l = await lab('local');
    const says = (...items: object[]) => { model = () => Response.json({ choices: [{ message: { content: JSON.stringify({ items }) }, finish_reason: 'stop' }] }); };
    const part = readingPieces(await l.ben.core.groupText(l.ws, l.workId, l.versionId), l.versionId).find((p) => pieceName(p) === '§2 Method')!.id;
    await l.ben.core.setMode(l.paper, 'pass2');
    expect(l.prepare({ kind: 'pass2-question', pieceId: part })).toMatchObject({ ok: false, reason: 'Mark this section as read first.' });
    await l.ben.core.setPieceState(l.paper, part, 'read');
    says({ text: 'zyxmodel asks what is assumed?', quote: CLAIM });
    expect(await l.ben.core.sendAi(l.ready({ kind: 'pass2-question', pieceId: part }), false)).toMatchObject({ ok: true });
    const question = l.seen().find((f) => f.kind === 'question')!.id;
    says({ side: 'right', text: 'zyxmodel agrees' }, { side: 'missed', text: 'zyxmodel misses the machines', quote: CLAIM });
    expect(await l.ben.core.sendAi(l.ready({ kind: 'pass2-feedback', pieceId: part, questionId: question, answer: 'That the load is steady, I think.' }), false)).toMatchObject({ ok: true });
    expect(l.seen()).toHaveLength(3);
    expect(whileOpen(l.ben.home, ['zyxmodel'])).not.toEqual([]);
    // An export has the reader's own answer, once, and nothing of the model or the paper.
    expect(l.ben.core.writtenRecords(null).groupPapers.map((p) => p.notes)).toEqual([[expect.stringContaining('That the load is steady, I think.')]]);
    expect(JSON.stringify(l.ben.core.writtenRecords(null))).not.toContain('zyxmodel');
    const me = (await l.ada.core.groupAdmin(l.ws)).members.find((m) => m.role !== 'owner')!.id;
    await l.ada.core.groupAdminChange(l.ws, { do: 'remove-member', memberId: me });
    await l.ben.core.groupExchange();
    expect(l.ben.core.getSnapshot().groupPapers).toBeUndefined();
    expect(whileOpen(l.ben.home, ['zyxmodel', CLAIM])).toEqual([]);
    // Once, although it stood beside two remarks of the model.
    const [work] = l.ben.core.getSnapshot().works;
    expect(work!.work.title).toBe('A Synthetic Cache');
    const notes = l.ben.core.writtenRecords(null).notes.map((n) => n.body);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('That the load is steady, I think.');
  });

  it('Pass 3 with a group’s paper: what was kept is private, and of it only the reader’s words stay when access ends', async () => {
    const l = await lab('local');
    const me = l.ben.core;
    const ask = async (kind: AiRequest['kind'], ...items: object[]) => {
      model = () => Response.json({ choices: [{ message: { content: JSON.stringify({ items }) }, finish_reason: 'stop' }] });
      const a = await me.sendAi(l.ready({ kind } as AiRequest), false);
      if (!a.ok) throw new Error(a.reason);
      return a.fragmentIds;
    };
    const page = (await me.groupText(l.ws, l.workId, l.versionId)).pages[1]!;
    const at = { page: 2, start: page.text.indexOf(CLAIM), end: page.text.indexOf(CLAIM) + CLAIM.length };
    // Kept without a word of one's own: the text is the paper's.
    await me.saveNugget({ workId: l.paper, kind: 'claim', text: CLAIM, quote: CLAIM, pieceId: 'page-2', checked: true, versionId: l.versionId, at });
    const mine = await me.saveNugget({ workId: l.paper, kind: 'claim', text: 'My own thought on loads', quote: '', pieceId: 'p', checked: true });
    const [kept] = await ask('nuggets', { kind: 'claim', text: 'zyxmodel found an improvement', quote: 'It improved two traces.' });
    await me.decideFragment(kept!, 'accepted');
    expect(me.getSnapshot().nuggets).toHaveLength(3);
    const thesis = await me.createProject({ workspaceId: me.getSnapshot().workspaces[0]!.id, name: 'Thesis', description: 'Caches for bursty loads', visibility: 'private' });
    const [link] = await ask('links', { n: 1, to: 1, relation: 'changes', text: 'zyxmodel: bursts are missing', quote: 'bursty loads' });
    await me.setFragmentChecked(link!, true);
    await me.decideFragment(link!, 'accepted');
    const made = me.getSnapshot().nuggetLinks[0]!;
    await me.saveLink({ id: made.id, nuggetId: made.nuggetId, target: made.target, relation: made.relation, there: made.there, remark: 'My remark on bursts' });
    await me.saveLink({ nuggetId: mine, target: { kind: 'project', id: thesis }, relation: 'fits', there: '', remark: 'My second remark' });
    await me.updatePass3(l.paper, { own: { leftOut: 'My gap in the argument', added: '', notChallenged: '' } });
    const [problem] = await ask('open-problems', { text: 'zyxmodel asks about bursts?', why: 'zyxmodel says they happen', n: 1, gap: 1 });
    await me.decideFragment(problem!, 'accepted');
    const p = me.getSnapshot().problems[0]!;
    await expect(me.promoteProblem(p.id)).rejects.toThrow(/Put it into your own words first/);
    await me.saveProblem({ ...p, title: 'My question about bursts' });
    // Why it matters is still the model's.
    await expect(me.promoteProblem(p.id)).rejects.toThrow(/Put it into your own words first/);
    // Nothing of it goes to the group or into an export as the model's or the paper's.
    const exported = JSON.stringify(me.writtenRecords(null));
    for (const theirs of ['zyxmodel', CLAIM]) expect(exported).not.toContain(theirs);
    await me.groupExchange();
    await l.ada.core.groupExchange();
    expect(JSON.stringify(await l.ada.core.groupShared(l.ws, { workId: l.workId }))).not.toMatch(/My |zyxmodel/);

    await me.saveProblem({ title: 'My solved worry', whyItMatters: 'My reason', workId: l.paper });
    const own = me.getSnapshot().problems.find((x) => x.title === 'My solved worry')!;
    const idea = await me.promoteProblem(own.id);
    // The idea names no paper that may go.
    expect(me.getSnapshot().ideas.find((i) => i.id === idea)).toMatchObject({ title: 'My solved worry', linkedWorkIds: [] });

    const ben = (await l.ada.core.groupAdmin(l.ws)).members.find((m) => m.role !== 'owner')!.id;
    await l.ada.core.groupAdminChange(l.ws, { do: 'remove-member', memberId: ben });
    await me.groupExchange();
    const after = me.getSnapshot();
    expect([after.groupPapers, after.nuggets, after.nuggetLinks, after.problems]).toEqual([undefined, [], [], []]);
    expect(after.ideas).toHaveLength(1);
    expect(whileOpen(l.ben.home, ['zyxmodel', CLAIM, 'It improved two traces.'])).toEqual([]);
    const notes = me.writtenRecords(null).notes.map((n) => n.body).join('\n');
    for (const words of ['My own thought on loads', 'My remark on bursts', 'My second remark', 'My gap in the argument', 'My question about bursts', 'My solved worry', 'My reason']) expect(notes).toContain(words);
  });

  it('Pass 3: a handout of a group’s paper is a page of its project, with its passages', async () => {
    const l = await lab('local');
    await l.ben.core.groupSharedChange(l.ws, { do: 'write-page', projectId: l.project.id, workId: l.workId, title: 'Handout: Cache', text: `> ${CLAIM}`, handout: true });
    await l.ben.core.groupExchange();
    await l.ada.core.groupExchange();
    expect(JSON.stringify(await l.ada.core.groupShared(l.ws, { workId: l.workId }))).toContain(CLAIM);
    expect(l.ben.core.getSnapshot().wikiPages).toEqual([]);
  });
});

/** What is on the test picture, found by looking: one of the thirty it can be. */
function coloursOf(data: string): { left: string; right: string } {
  for (let l = 0; l < 6; l++) for (let r = 0; r < 5; r++) {
    const turns = [l, r];
    const made = testPicture(() => turns.shift()!);
    if (made.data === data) return { left: made.left, right: made.right };
  }
  throw new Error('not the test picture');
}

describe('pictures, conversations and a paper read in a group (review M35-08)', () => {
  it('a picture and a follow-up question go under the project’s rule as it is at that moment, and all of it goes when access ends', async () => {
    const l = await lab('local');
    const me = l.ben.core;
    const { data } = testPicture();
    model = () => {
      const asked = sent.at(-1)!;
      if (asked.url.endsWith('/models')) return Response.json({ data: [{ id: 'test-model' }] });
      const picture = /data:image\/png;base64,([A-Za-z0-9+/=]+)/.exec(asked.text)?.[1];
      const items = asked.text.includes('left and the right half') ? [coloursOf(picture!)]  : asked.text.includes('{\\"text\\":\\"ready\\"}') ? [{ text: 'ready' }] : [{ text: 'zyxmodel sees a curve.', basis: 'picture' }];
      return Response.json({ choices: [{ message: { content: JSON.stringify({ items }) }, finish_reason: 'stop' }] });
    };
    expect(await me.checkAi()).toMatchObject({ ok: true, pictures: true });
    sent = [];
    const picture: AiRequest = { kind: 'contextual', action: 'explain', pieceId: '', selection: '', region: { page: 2, rect: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, picture: data } };
    expect(await me.sendAi(l.ready(picture), false)).toMatchObject({ ok: true });
    expect(sent[0]!.text).toContain(data);
    const { id } = l.seen()[0]!;
    expect(l.seen()).toMatchObject([{ kind: 'explanation', grounding: 'unverified', meta: { regionPage: 2 } }]);
    // The picture itself is kept nowhere.
    expect(whileOpen(l.ben.home, [data.slice(0, 60)])).toEqual([]);
    expect(await me.sendAi(l.ready(), false)).toMatchObject({ ok: true });
    const first = l.seen().find((f) => f.id !== id)!;
    const next: AiRequest = { kind: 'ask', pieceIds: [], question: 'And then?', after: first.id };
    expect(await me.sendAi(l.ready(next), false)).toMatchObject({ ok: true });
    expect(sent.at(-1)!.text).toContain('Earlier in this conversation');
    // Stricter between the look and the sending: the server is asked just before, and nothing leaves.
    const [p, n] = [l.ready(picture), l.ready(next)];
    sent = [];
    await l.rule('disabled');
    for (const x of [p, n]) expect(await me.sendAi(x, true)).toMatchObject({ ok: false, reason: expect.stringMatching(/Nothing was sent/) });
    expect(sent).toEqual([]);
    const ben = (await l.ada.core.groupAdmin(l.ws)).members.find((m) => m.role !== 'owner')!.id;
    await l.ada.core.groupAdminChange(l.ws, { do: 'remove-member', memberId: ben });
    await me.groupExchange();
    expect(l.seen()).toEqual([]);
    expect(whileOpen(l.ben.home, ['zyxmodel', CLAIM])).toEqual([]);
  });
});
