import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { readingPieces } from '@researchbase/domain/ai/pieces';
import { PipeClient, readConnection } from '../mcp/client';
import { CONNECTION_FILE } from '../mcp/serving';
import { SCRIPT_IN_EXTENSION } from '../mcp/extensionScript';
import { callTool, MOST_LISTED, NOT_FOUND, NOTHING_SHARED, TOO_LONG } from '../mcp/serve';
import { InProcessExtractor } from '../pdf/inProcess';
import { pdfjsPackageDir } from '../pdf/extract';
import { syntheticPdf, tempDir } from '../testing';
import { LocalCore } from './localCore';
/** The papers' statuses as the dialog shows them, confirmed one by one (review R5-3-02). */
const seen = (c: LocalCore, ids: string[]) => ids.map((id) => ({ id, status: c.getSnapshot().works.find((w) => w.work.id === id)!.work.status }));

// ADR 0051 §3 on the real core: what an AI application on this computer may read is decided by the rules the AI service
// uses. Synthetic papers only.
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
beforeEach(async () => {
  t = tempDir();
  const kept = new Map<string, string>();
  // Serving sends nothing itself: every request of this core fails, so none could go unnoticed.
  core = await LocalCore.open({
    dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()), network: { fetch: async () => { throw new Error('no network in this test'); } },
    host: { openBrowser: async () => false, secrets: { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); }, delete: async (k) => { kept.delete(k); } } },
  });
  await core.updateSettings({ aiEnabled: true, aiMode: 'cloud-allowed' });
});
afterEach(() => { core.close(); t.cleanup(); });

/** A paper of two pages with its text read; public unless said otherwise. */
async function paper(title: string, status: 'published' | 'under-review' | null = 'published') {
  const r = await core.importPdf(syntheticPdf([[title, 'Moss grows on the north side.'], ['Second page about lichen.']], { title }), `${title}.pdf`, { projectId: null, collectionId: null });
  const version = core.getSnapshot().works.find((w) => w.work.id === r.workId)!.versions[0]!.version.id;
  await vi.waitFor(() => expect(core.getSnapshot().works.find((w) => w.work.id === r.workId)!.versions[0]!.version.text?.state).toBe('ready'));
  if (status) await core.updateWork(r.workId, { status });
  return { id: r.workId, version };
}
const call = (name: string, args: object = {}) => callTool(core.serveHost(), name, args);

describe('serving on the real core (ADR 0051 §3)', () => {
  it('a public paper is found and read; one under review or of unknown status is not, and is not named', async () => {
    const open = await paper('Moss on Walls');
    await paper('CANARY under review', 'under-review');
    await paper('CANARY unknown status', null);
    const found = call('search_papers', { query: 'moss' });
    expect(found.text).toContain(open.id);
    expect(call('read_passage', { id: open.id, page: 2 }).text).toContain('Second page about lichen.');
    const all = [call('search_papers', { query: 'canary' }), call('search_papers', { query: 'moss' }), call('list_projects')].map((r) => r.text).join('\n');
    expect(all).not.toContain('CANARY');
    for (const w of core.getSnapshot().works.filter((x) => x.work.title.startsWith('CANARY'))) expect(call('get_paper', { id: w.work.id }).text).toBe(NOT_FOUND);
  });

  it('a paper’s own rule that allows a cloud does not open it while it is not public (ADR51-01)', async () => {
    const p = await paper('CANARY own rule', 'under-review');
    await core.setPaperAiRule(p.id, 'cloud-allowed');
    expect(call('get_paper', { id: p.id }).text).toBe(NOT_FOUND);
    expect(call('search_papers', { query: 'canary' }).text).not.toContain('CANARY');
    await core.updateWork(p.id, { status: 'published' });
    expect(call('get_paper', { id: p.id }).text).toContain('CANARY own rule');
  });

  it('nor does it open a paper whose status nobody has said (ADR51-01)', async () => {
    const p = await paper('CANARY unknown own rule', null);
    await core.setPaperAiRule(p.id, 'cloud-allowed');
    expect(call('get_paper', { id: p.id }).text).toBe(NOT_FOUND);
    expect(call('search_papers', { query: 'canary' }).text).not.toContain('CANARY');
  });

  it('a project that keeps its papers here keeps them from serving, and is not listed; its own rule changed opens them', async () => {
    const p = await paper('Moss on Walls');
    const project = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'CANARY project', description: '', visibility: 'private' });
    await core.addToProject([p.id], project, null);
    await core.updateProject(project, { aiPolicy: 'local-only' });
    expect(call('get_paper', { id: p.id }).text).toBe(NOT_FOUND);
    expect(call('list_projects').text).not.toContain('CANARY');
    await core.updateProject(project, { aiPolicy: 'cloud-allowed' });
    expect(call('get_paper', { id: p.id }).text).toContain('Moss on Walls');
    expect(call('list_projects').text).toContain('CANARY project');
  });

  it('“ask each time” serves nothing that was not shared, and says so; AI turned off serves nothing at all', async () => {
    const p = await paper('Moss on Walls');
    await core.updateSettings({ aiMode: 'cloud-confirm' });
    expect(call('get_paper', { id: p.id }).text).toBe(NOT_FOUND);
    expect(call('search_papers', { query: 'moss' }).text).toContain(NOTHING_SHARED);
    await core.updateSettings({ aiEnabled: false });
    expect(call('search_papers', { query: 'moss' })).toMatchObject({ isError: true, text: expect.stringMatching(/AI is turned off/) });
  });

  it('in Pass 2 only a page whose parts are marked as read is served (ADR51-09)', async () => {
    const p = await paper('Moss on Walls');
    await core.setMode(p.id, 'pass2');
    expect(call('read_passage', { id: p.id, page: 1 }).text).toMatch(/second pass/);
    const pieces = readingPieces(core.readTextMap(p.version)!, p.version);
    const onFirst = pieces.filter((x) => x.spans.some((s) => s.page === 1));
    for (const x of onFirst) await core.setPieceState(p.id, x.id, 'read');
    expect(call('read_passage', { id: p.id, page: 1 }).text).toContain('Moss grows on the north side.');
    expect(call('read_passage', { id: p.id, page: 2 }).text).toMatch(/second pass/);
  });

  it('a paper in Trash, a group’s paper and a paper in a project kept out of searches are neither listed nor read (T4, T8, T9; review R4-M7-13)', async () => {
    const open1 = await paper('Moss on Walls');
    const trashed = await paper('CANARY in Trash');
    await core.trashWorks([trashed.id]);
    const quiet = await paper('CANARY quiet project');
    const project = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'Quiet', description: '', visibility: 'private' });
    await core.addToProject([quiet.id], project, null);
    await core.updateProject(project, { aiPolicy: 'cloud-allowed', searches: 'off' });
    // A group's paper is a record of its own kind; one stored here as a group would have it.
    const inside = core as unknown as { put<T extends { id: string }>(kind: string, data: T): T };
    inside.put('group-paper', { id: 'gp-canary', groupId: 'g1', memberId: 'm1', workId: 'w1', title: 'CANARY of a group', citation: {} });
    const all = [call('search_papers', { query: 'canary' }), call('search_papers', { query: 'moss' }), call('list_projects')].map((r) => r.text).join('\n');
    expect(all).toContain(open1.id);
    expect(all).not.toContain('CANARY');
    for (const id of [trashed.id, quiet.id, 'gp-canary']) {
      expect(call('get_paper', { id }).text, id).toBe(NOT_FOUND);
      expect(call('read_passage', { id, page: 1 }).text, id).toBe(NOT_FOUND);
    }
    expect(core.servingState().servable).toBe(1);
  });

  it('a merged-away id is served as the paper kept', async () => {
    const a = await paper('Moss on Walls');
    const b = await paper('Moss on walls copy');
    await core.mergeDuplicates(a.id, b.id);
    expect(call('get_paper', { id: b.id }).text).toContain(`"id": "${a.id}"`);
  });

  it('the record keeps counts and ids, no title or query; rows are summed by day; erasing the paper erases its rows', async () => {
    const p = await paper('Moss on Walls');
    call('search_papers', { query: 'north side secret words' });
    call('read_passage', { id: p.id, page: 1 });
    call('read_passage', { id: p.id, page: 2 });
    const log = core.servedLog();
    expect(log.map((r) => [r.tool, r.workId ?? null, r.calls])).toEqual(expect.arrayContaining([['search_papers', null, 1], ['read_passage', p.id, 2]]));
    expect(log.find((r) => r.workId === p.id)!.title).toBe('Moss on Walls');
    const stored = JSON.stringify(log.map(({ title: _t, ...row }) => row));
    expect(stored).not.toMatch(/Moss|secret|north/);
    await core.trashWorks([p.id]);
    await core.eraseWorks([p.id]);
    expect(core.servedLog().filter((r) => r.workId === p.id)).toEqual([]);
  });
});

describe('the switch (ADR 0051 §2)', () => {
  const open = (serving: { root: string } | { refused: string }) => LocalCore.open({ dataDir: path.join(t.dir, 'data'), extractor: new InProcessExtractor(pdfjsPackageDir()), serving });
  const connect = () => {
    const info = readConnection(fs.readFileSync(path.join(t.dir, CONNECTION_FILE), 'utf8'))!;
    const socket = net.connect(info.pipe);
    const client = new PipeClient({ write: (l) => { socket.write(l); }, close: () => socket.destroy() }, info);
    socket.on('data', client.feed);
    socket.on('error', () => client.fail('pipe'));
    socket.on('close', () => client.fail('closed'));
    return client;
  };

  it('a connection file left by an earlier run is removed at start while serving is off (review R4-M7-13)', async () => {
    fs.writeFileSync(path.join(t.dir, CONNECTION_FILE), JSON.stringify({ v: 1, pipe: `\\\\.\\pipe\\researchbase-mcp-${'0'.repeat(32)}`, token: '0'.repeat(64) }));
    const c = await open({ root: t.dir });
    try {
      expect(c.servingState()).toMatchObject({ on: false, listening: false });
      expect(fs.existsSync(path.join(t.dir, CONNECTION_FILE))).toBe(false);
    } finally {
      c.close();
    }
  });

  it('the token and the pipe’s name are in no snapshot and no answer of the window’s commands (T26, review R4-M7-13)', async () => {
    const c = await open({ root: t.dir });
    try {
      await c.setServing(true);
      const info = readConnection(fs.readFileSync(path.join(t.dir, CONNECTION_FILE), 'utf8'))!;
      const seen = JSON.stringify([c.getSnapshot(), c.servingState(), c.servedLog()]);
      expect(seen).not.toContain(info.token);
      expect(seen).not.toContain(info.pipe.slice(-32));
    } finally {
      c.close();
    }
  });

  it('is off at first; on, it writes the file and answers; off, the file is gone and connections end; it holds across a restart with a new pipe', async () => {
    let c = await open({ root: t.dir });
    try {
      expect(c.servingState()).toMatchObject({ available: true, on: false, listening: false });
      expect(fs.existsSync(path.join(t.dir, CONNECTION_FILE))).toBe(false);
      expect(await c.setServing(true)).toMatchObject({ on: true, listening: true });
      const client = connect();
      expect(await client.call('list_projects', {})).toMatchObject({ isError: true, text: expect.stringMatching(/AI is turned off/) });
      const first = readConnection(fs.readFileSync(path.join(t.dir, CONNECTION_FILE), 'utf8'))!;
      expect(await c.setServing(false)).toMatchObject({ on: false, listening: false });
      expect(fs.existsSync(path.join(t.dir, CONNECTION_FILE))).toBe(false);
      await expect(client.call('list_projects', {})).rejects.toThrow();
      await c.setServing(true);
      c.close();
      // Closed: the file is gone; opened again, serving starts by itself on a new pipe with a new token.
      expect(fs.existsSync(path.join(t.dir, CONNECTION_FILE))).toBe(false);
      c = await open({ root: t.dir });
      const again = readConnection(fs.readFileSync(path.join(t.dir, CONNECTION_FILE), 'utf8'))!;
      expect([again.pipe === first.pipe, again.token === first.token]).toEqual([false, false]);
      const old = await c.serveAgain();
      expect(old.listening).toBe(true);
      expect(readConnection(fs.readFileSync(path.join(t.dir, CONNECTION_FILE), 'utf8'))!.token).not.toBe(again.token);
    } finally {
      c.close();
    }
  });

  it('where it may not serve it says why and cannot be turned on; without the option it is not offered', async () => {
    const c = await open({ refused: 'This folder is synchronised with a cloud; serving is not offered from it.' });
    try {
      expect(c.servingState()).toMatchObject({ available: false, refused: expect.stringMatching(/synchronised/) });
      await expect(c.setServing(true)).rejects.toThrow(/synchronised/);
      expect(fs.existsSync(path.join(t.dir, CONNECTION_FILE))).toBe(false);
    } finally {
      c.close();
    }
    expect(core.servingState()).toMatchObject({ available: false, on: false });
    await expect(core.setServing(true)).rejects.toThrow(/desktop application/);
  });
});

describe('a large library (review R4-M7-01, R4-M7-06)', () => {
  it('10,000 papers: the state, a search and the projects each read the library once, and a long listing is cut, not failed', async () => {
    const first = await paper('Moss on Walls');
    type Private = { list<T>(kind: string): T[]; put<T extends { id: string }>(kind: string, data: T): T };
    const inside = core as unknown as Private;
    const original = inside.list<{ id: string; title: string }>('work').find((w) => w.id === first.id)!;
    const ids: string[] = [];
    for (let i = 0; i < 10_000; i++) {
      const id = `w-large-${String(i).padStart(5, '0')}`;
      inside.put('work', { ...original, id, title: `Synthetic paper ${i} on lichen` });
      ids.push(id);
    }
    const project = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'Lichen', description: '', visibility: 'private' });
    await core.addToProject(ids.slice(0, 500), project, null);
    await core.updateProject(project, { aiPolicy: 'cloud-allowed' });

    // How many records are visited during each call: the measure that does not depend on the computer's load. One proxy
    // for each cached array, so that the core's memos still see the same array while nothing was written.
    let reads = 0;
    const list = inside.list.bind(core);
    const seen = new WeakMap<object, unknown[]>();
    const counted = <T,>(rows: T[]): T[] => {
      if (!seen.has(rows)) seen.set(rows, new Proxy(rows, { get: (target, key, receiver) => { if (typeof key === 'string' && /^\d+$/.test(key)) reads++; return Reflect.get(target, key, receiver); } }));
      return seen.get(rows) as T[];
    };
    inside.list = <T,>(kind: string): T[] => counted(list<T>(kind));
    const time = <T,>(f: () => T): [T, number, number] => { reads = 0; const t0 = performance.now(); const r = f(); return [r, performance.now() - t0, reads]; };
    const [state, stateMs, stateReads] = time(() => core.servingState());
    const [found, searchMs, searchReads] = time(() => call('search_papers', { query: 'lichen', limit: 20 }));
    const [listed, listMs, listReads] = time(() => call('list_projects'));
    console.log(`[R4-M7-01] 10,001 papers: servingState ${stateMs.toFixed(0)} ms, ${stateReads} reads; search_papers ${searchMs.toFixed(0)} ms, ${searchReads} reads; list_projects ${listMs.toFixed(0)} ms, ${listReads} reads`);
    expect(state).toMatchObject({ papers: 10_001, servable: 10_001 });
    expect(found.isError).toBe(false);
    expect((found.text.match(/w-large-/g) ?? []).length).toBe(20);
    // 500 servable papers in one project: named up to the limit, with a sentence, and recorded as sent (R4-M7-06).
    expect(listed.isError).toBe(false);
    expect((listed.text.match(/w-large-/g) ?? []).length).toBe(MOST_LISTED);
    expect(listed.text).toContain('use search_papers to find the others');
    const rows = core.servedLog().filter((r) => r.tool === 'list_projects');
    expect(rows.filter((r) => !r.workId)).toEqual([expect.objectContaining({ calls: 1, chars: listed.text.length })]);
    // Each paper the listing named is recorded by its id, with no characters of its own (review R4-M7-07).
    const named = rows.filter((r) => r.workId);
    expect(named).toHaveLength(MOST_LISTED);
    expect(named.every((r) => r.chars === 0 && r.calls === 1 && listed.text.includes(r.workId!))).toBe(true);
    // Linear: at most ten records visited for each paper in each call. Measured on 2026-12-21: about 40,500, 10,300 and
    // 12,200. Reading the library again for each paper, as before review R4-M7-01, visits about a hundred million. The
    // times are printed only: in the whole suite, run in parallel, they vary with the computer's load (alone: about
    // 1,200, 15 and 80 ms; before the correction 8,600, 8,900 and 110 ms).
    for (const [what, n] of [['servingState', stateReads], ['search_papers', searchReads], ['list_projects', listReads]] as const) expect(n, what).toBeLessThan(10 * 10_001);
  }, 300_000);
});

describe('answers that always fit (review R4-M7b-01)', () => {
  type Private = { list<T>(kind: string): T[]; put<T extends { id: string }>(kind: string, data: T): T };
  it('30 projects of 30 servable papers: list_projects still answers, with fewer papers named and saying so', async () => {
    const first = await paper('Moss on Walls');
    const inside = core as unknown as Private;
    const original = inside.list<{ id: string; title: string }>('work').find((w) => w.id === first.id)!;
    const ws = core.getSnapshot().workspaces[0]!.id;
    for (let p = 0; p < 30; p++) {
      const ids: string[] = [];
      for (let i = 0; i < 30; i++) {
        const id = `w-p${p}-${i}`;
        inside.put('work', { ...original, id, title: `A rather long synthetic title of paper ${i} in project ${p}, about lichen on walls and roofs` });
        ids.push(id);
      }
      const project = await core.createProject({ workspaceId: ws, name: `Project ${p} with a name of some length`, description: '', visibility: 'private' });
      await core.addToProject(ids, project, null);
      await core.updateProject(project, { aiPolicy: 'cloud-allowed' });
    }
    const listed = call('list_projects');
    expect(listed.isError).toBe(false);
    expect(Buffer.byteLength(JSON.stringify(listed.text))).toBeLessThan(64 * 1024);
    expect((listed.text.match(/Project \d+ with a name/g) ?? []).length).toBe(30);
    expect(listed.text).toMatch(/At most \d+ papers are named for each project; use search_papers to find the others\./);
    const named = (listed.text.match(/w-p\d+-\d+/g) ?? []).length;
    expect(named).toBeGreaterThan(30);
    expect(named).toBeLessThan(30 * MOST_LISTED);
  }, 120_000);

  it('an answer too long to send is refused, recorded as a refusal with no characters', async () => {
    const p = await paper('Moss on Walls');
    // Longer than the details form allows, as an import could bring it: the answer must still not break the frame.
    const inside = core as unknown as Private;
    const w = inside.list<{ id: string; abstract?: string }>('work').find((x) => x.id === p.id)!;
    inside.put('work', { ...w, abstract: 'lichen '.repeat(12_000) });
    const r = call('get_paper', { id: p.id });
    expect(r).toEqual({ text: TOO_LONG, isError: true });
    expect(core.servedLog().filter((x) => x.tool === 'get_paper')).toEqual([expect.objectContaining({ refused: 'too long', chars: 0, workId: p.id })]);
  });
});


describe('sharing with AI applications (ADR 0057, D-137): the empty answers of rc.3 and the grants', () => {
  let c: LocalCore;
  const root = () => t.dir;
  const kept = new Map<string, string>();
  const openShared = () => LocalCore.open({
    dataDir: path.join(t.dir, 'data'), extractor: new InProcessExtractor(pdfjsPackageDir()), serving: { root: root() }, network: { fetch: async () => { throw new Error('no network in this test'); } },
    host: { openBrowser: async () => false, secrets: { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); }, delete: async (k) => { kept.delete(k); } } },
  });
  beforeEach(async () => { c = await openShared(); });
  afterEach(() => c.close());
  const ask = (name: string, args: object = {}) => callTool(c.serveHost(), name, args);
  /** A paper as an import leaves it: its status unknown and unconfirmed. */
  async function imported(title: string) {
    const r = await c.importPdf(syntheticPdf([[title, 'Moss grows on the north side.'], ['Second page about lichen.']], { title }), `${title}.pdf`, { projectId: null, collectionId: null });
    await vi.waitFor(() => expect(c.getSnapshot().works.find((w) => w.work.id === r.workId)!.versions[0]!.version.text?.state).toBe('ready'));
    return r.workId;
  }
  const ws = () => c.getSnapshot().workspaces[0]!.id;
  const status = (id: string) => c.getSnapshot().works.find((w) => w.work.id === id)!.work.status;

  it('reproduces each gate of rc.3 on a library with default settings and a default project, then serves what is shared', async () => {
    const id = await imported('Moss on Walls');
    const project = await c.createProject({ workspaceId: ws(), name: 'Mosses', description: '', visibility: 'private' });
    await c.addToProject([id], project, null);
    // Gate 1: AI is off by default.
    expect(ask('search_papers', { query: 'moss' })).toMatchObject({ isError: true, text: expect.stringMatching(/AI is turned off/) });
    // Gate 2: turned on, the mode becomes "this computer only", which in rc.3 served nothing; now only what is shared.
    await c.updateSettings({ aiEnabled: true });
    expect(c.getSnapshot().settings.aiMode).toBe('local-only');
    expect(ask('search_papers', { query: 'moss' })).toMatchObject({ isError: false, text: expect.stringContaining(NOTHING_SHARED) });
    // Gate 3 (as rc.3 answered it): "ask each time" served nothing; now it serves what is shared, and nothing is.
    await c.updateSettings({ aiMode: 'cloud-confirm' });
    expect(ask('search_papers', { query: 'moss' }).text).toContain(NOTHING_SHARED);
    // Gate 4: the default project asks for confirmation, so it is not named.
    expect(ask('list_projects').text).not.toContain('Mosses');
    // Gate 5: the paper's status is not confirmed; a project grant does not open it.
    await c.shareWithAi({ target: 'project', ids: [project], parts: ['details', 'abstract', 'text'], until: 'revoked', confirm: [] });
    expect(ask('list_projects').text).toContain('Mosses');
    expect(ask('get_paper', { id }).text).toBe(NOT_FOUND);
    expect(c.whyServedFor(id)).toMatchObject({ served: false, refusal: expect.stringMatching(/Nobody has confirmed that this paper is public/) });
    // Shared by itself, with its status confirmed for this: served, its status unchanged.
    const r = await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details', 'abstract', 'text'], until: 'revoked', confirm: seen(c, [id]) });
    expect(r).toEqual({ made: 1, refused: [], aiTurnedOn: false });
    expect(ask('search_papers', { query: 'moss' }).text).toContain(id);
    expect(ask('list_projects').text).toContain(id);
    expect(ask('read_passage', { id, page: 2 }).text).toContain('Second page about lichen.');
    expect(status(id)).toBe('unknown');
    expect(c.servingState()).toMatchObject({ grants: 2, servable: 1, projects: 1, modeRefuses: null });
    expect(c.readableByAi()).toEqual([{ id, title: 'Moss on Walls', parts: ['details', 'abstract', 'text'] }]);
  });

  it('a paper shared without confirming its status is refused and said so; a changed status suspends a confirmation', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const id = await imported('Moss on Walls');
    expect(await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: [] })).toMatchObject({ made: 0, refused: [{ id, why: expect.stringMatching(/not confirmed/) }] });
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: seen(c, [id]) });
    expect(ask('get_paper', { id }).text).toContain('Moss on Walls');
    await c.updateWork(id, { status: 'unpublished' });
    expect(ask('get_paper', { id }).text).toBe(NOT_FOUND);
    expect(c.whyServedFor(id).refusal).toMatch(/status has changed since/);
  });

  it('no grant opens a paper kept from a group, a project kept local, or a page Pass 2 keeps', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-allowed' });
    const kept = await imported('CANARY kept from a group');
    const local = await imported('CANARY local project');
    const reading = await imported('Moss on Walls');
    for (const w of [kept, local, reading]) await c.updateWork(w, { status: 'published' });
    const inside = c as unknown as { list<T>(kind: string): T[]; put<T extends { id: string }>(kind: string, data: T): T };
    const w = inside.list<{ id: string; importedFrom: string; aiPolicy?: string }>('work').find((x) => x.id === kept)!;
    inside.put('work', { ...w, importedFrom: 'shared' });
    const project = await c.createProject({ workspaceId: ws(), name: 'CANARY local', description: '', visibility: 'private' });
    // The group's paper is in no project, so that only its origin keeps it (review R5-3-09).
    await c.addToProject([local], project, null);
    await c.updateProject(project, { aiPolicy: 'local-only' });
    await c.shareWithAi({ target: 'paper', ids: [kept, local, reading], parts: ['details', 'text', 'passages', 'notes'], until: 'revoked', confirm: seen(c, [kept, local, reading]) });
    await c.shareWithAi({ target: 'project', ids: [project], parts: ['details', 'text'], until: 'revoked', confirm: [] });
    const all = [ask('search_papers', { query: 'canary' }), ask('list_projects'), ask('get_paper', { id: kept }), ask('get_paper', { id: local })].map((x) => x.text).join('\n');
    expect(all).not.toContain('CANARY');
    expect(c.whyServedFor(kept).served).toBe(false);
    await c.setMode(reading, 'pass2');
    expect(ask('read_passage', { id: reading, page: 1 }).text).toMatch(/second pass/);
  });

  it('sharing with AI applications opens no discovery service: a shared paper’s title stays out of searches sent to services (D-137)', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const id = await imported('CANARY shared with AI');
    const kept = () => (c as unknown as { keptPapers(): { title: string }[] }).keptPapers().map((k) => k.title);
    expect(kept()).toContain('CANARY shared with AI');
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details', 'abstract', 'text', 'passages', 'notes'], until: 'revoked', confirm: seen(c, [id]) });
    expect(ask('get_paper', { id }).text).toContain('CANARY shared with AI');
    expect(kept()).toContain('CANARY shared with AI');
    expect(c.getSnapshot().works.find((w) => w.work.id === id)!.work).toMatchObject({ status: 'unknown' });
    expect(c.getSnapshot().works.find((w) => w.work.id === id)!.work.aiPolicy).toBeUndefined();
  });

  it('get_notes gives one’s own marks as shared, on the pages allowed', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const id = await imported('Moss on Walls');
    const versionId = c.getSnapshot().works.find((x) => x.work.id === id)!.versions[0]!.version.id;
    const piece = readingPieces(c.readTextMap(versionId)!, versionId)[0]!;
    await c.addAnnotation({ workId: id, anchor: { versionId, pieceId: piece.id, quote: 'Moss grows', prefix: '', suffix: '', start: 0, end: 10, page: 1 }, category: 'question', body: 'Which side exactly?', audience: { kind: 'private' } } as never);
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details', 'notes'], until: 'revoked', confirm: seen(c, [id]) });
    const notes = ask('get_notes', { id }).text;
    expect(notes).toContain('Which side exactly?');
    expect(notes).not.toContain('Moss grows');
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details', 'notes', 'passages'], until: 'revoked', confirm: seen(c, [id]) });
    expect(ask('get_notes', { id }).text).toContain('Moss grows');
    expect(c.aiGrants()).toHaveLength(1);
  });

  it('grants are kept beside the switch, outside the library: in no backup, and a restore never brings one back', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const id = await imported('Moss on Walls');
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: seen(c, [id]) });
    const file = path.join(root(), 'ai-grants.json');
    expect(fs.existsSync(file)).toBe(true);
    expect(file.startsWith(path.join(t.dir, 'data'))).toBe(false);
    const backup = await c.runBackup();
    const names: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(d, e.name)); else names.push(e.name); } };
    walk(backup.dir);
    expect(names.some((n) => n.includes('grant'))).toBe(false);
    await c.revokeAiGrant(null);
    expect(ask('get_paper', { id }).text).toBe(NOT_FOUND);
    await c.restoreBackup(path.basename(backup.dir));
    c.close();
    c = await openShared();
    expect(c.aiGrants()).toEqual([]);
    expect(callTool(c.serveHost(), 'get_paper', { id }).text).toBe(NOT_FOUND);
  });

  it('session grants end when sharing stops; revoking one ends it at the next call', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const id = await imported('Moss on Walls');
    await c.setServing(true);
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'session', confirm: seen(c, [id]) });
    expect(fs.existsSync(path.join(root(), 'ai-grants.json'))).toBe(false);
    expect(ask('get_paper', { id }).text).toContain('Moss on Walls');
    await c.setServing(false);
    expect(c.aiGrants()).toEqual([]);
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: seen(c, [id]) });
    const [g] = c.aiGrants();
    await c.revokeAiGrant(g!.id);
    expect(ask('get_paper', { id }).text).toBe(NOT_FOUND);
  });

  it('a folder grant serves the papers of the folder and its subfolders, in a project asking for confirmation', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const inFolder = await imported('Moss in a subfolder');
    const outside = await imported('CANARY outside the folder');
    for (const w of [inFolder, outside]) await c.updateWork(w, { status: 'published' });
    const project = await c.createProject({ workspaceId: ws(), name: 'Mosses', description: '', visibility: 'private' });
    const top = await c.createCollection(project, null, 'Top');
    const sub = await c.createCollection(project, top, 'Sub');
    await c.addToProject([inFolder], project, sub);
    await c.addToProject([outside], project, null);
    await c.shareWithAi({ target: 'folder', ids: [top], parts: ['details'], until: 'revoked', confirm: [] });
    expect(ask('get_paper', { id: inFolder }).text).toContain('Moss in a subfolder');
    expect(ask('get_paper', { id: outside }).text).toBe(NOT_FOUND);
    // The folder's name is never served, nor is the project named by a folder grant.
    expect(ask('list_projects').text).not.toContain('Mosses');
  });

  it('Test connection goes through the pipe, step by step', async () => {
    expect(await c.testServingNow()).toMatchObject({ ok: false, steps: [{ step: 'serving', ok: false }] });
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    await c.setServing(true);
    const r = await c.testServingNow();
    expect(r.steps.map((s) => [s.step, s.ok])).toEqual([['connection file', true], ['handshake', true], ['list_projects', true]]);
    expect(r.ok).toBe(true);
    // *Test search*: as an application would search; before and after a paper is shared.
    const id = await imported('Moss on Walls');
    expect((await c.testServingNow('moss')).steps.at(-1)).toEqual({ step: 'search_papers', ok: true, said: 'Answered: no paper found, and nothing is shared yet.' });
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: seen(c, [id]) });
    expect((await c.testServingNow('moss')).steps.at(-1)).toEqual({ step: 'search_papers', ok: true, said: 'Answered: 1 paper found.' });
    // ResearchBase's own test is not an application (review R5-3-03): no last request, no row read, no connection.
    expect(c.servingState()).toMatchObject({ lastRequest: null, connections: 0 });
    expect(c.servedLog()).toEqual([]);
    // An application's call is recorded.
    const info = readConnection(fs.readFileSync(path.join(root(), CONNECTION_FILE), 'utf8'))!;
    const socket = net.connect(info.pipe);
    const app = new PipeClient({ write: (l) => { socket.write(l); }, close: () => socket.destroy() }, info);
    socket.on('data', app.feed);
    socket.on('close', () => app.fail('closed'));
    await app.ready;
    await app.call('search_papers', { query: 'moss' });
    expect(c.servingState()).toMatchObject({ lastRequest: { tool: 'search_papers', ok: true }, connections: 1 });
    expect(c.servedLog().map((r) => r.workId)).toContain(id);
    app.fail('done');
    // A forged self-test proof does not hide an application: a wrong key is an ordinary connection.
    const socket2 = net.connect(info.pipe);
    const forged = new PipeClient({ write: (l) => { socket2.write(l); }, close: () => socket2.destroy() }, info, {}, 'ab'.repeat(32));
    socket2.on('data', forged.feed);
    socket2.on('close', () => forged.fail('closed'));
    await forged.ready;
    const before = c.servedLog().length;
    await forged.call('get_paper', { id });
    expect(c.servedLog().length).toBe(before + 1);
    forged.fail('done');
  });
  it('the dialog’s confirmation is of each paper and of the status it showed: one left out, or changed since, is refused (review R5-3-02)', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const a = await imported('Moss on Walls');
    const b = await imported('Lichen on Roofs');
    // Only the first was confirmed: the second is refused though it was in the same selection.
    const r = await c.shareWithAi({ target: 'paper', ids: [a, b], parts: ['details'], until: 'revoked', confirm: seen(c, [a]) });
    expect(r).toMatchObject({ made: 1, refused: [{ id: b, why: expect.stringMatching(/not confirmed/) }] });
    expect(ask('get_paper', { id: b }).text).toBe(NOT_FOUND);
    // The dialog showed "unknown"; meanwhile the paper was marked unpublished: not shared.
    const shown = seen(c, [b]);
    await c.updateWork(b, { status: 'unpublished' });
    const r2 = await c.shareWithAi({ target: 'paper', ids: [b], parts: ['details'], until: 'revoked', confirm: shown });
    expect(r2).toMatchObject({ made: 0, refused: [{ id: b, why: expect.stringMatching(/Its status changed to “unpublished” while you chose/) }] });
    expect(ask('get_paper', { id: b }).text).toBe(NOT_FOUND);
  });

  for (const before of ['cloud-allowed', 'cloud-confirm', 'disabled'] as const) {
    it(`with AI off and “${before}” kept from before, sharing turns AI on with “local only”, and only once something was shared (review R5-3-01)`, async () => {
      await c.updateSettings({ aiEnabled: true, aiMode: before === 'disabled' ? 'local-only' : before });
      await c.updateSettings({ aiEnabled: false, ...(before === 'disabled' ? { aiMode: 'disabled' as const } : {}) });
      const id = await imported('Moss on Walls');
      const other = await imported('CANARY public, not shared');
      await c.updateWork(other, { status: 'published' });
      // Nothing shared: nothing changed.
      expect(await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: [], turnAiOn: true })).toMatchObject({ made: 0, aiTurnedOn: false });
      expect(c.getSnapshot().settings.aiEnabled).toBe(false);
      expect(await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: seen(c, [id]), turnAiOn: true })).toMatchObject({ made: 1, aiTurnedOn: true });
      expect(c.getSnapshot().settings).toMatchObject({ aiEnabled: true, aiMode: 'local-only' });
      expect(ask('get_paper', { id }).text).toContain('Moss on Walls');
      // Under "local only" a public paper that was not shared stays unreadable.
      expect(ask('get_paper', { id: other }).text).toBe(NOT_FOUND);
      expect(ask('search_papers', { query: 'canary' }).text).not.toContain('CANARY');
    });
  }

  it('a kept grant suspended by a change of status does not hide a fresh one for this session, on the core (review R5-3-04, R5-3b-06)', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'local-only' });
    const id = await imported('Moss on Walls');
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: seen(c, [id]) });
    expect(ask('get_paper', { id }).text).toContain('Moss on Walls');
    await c.updateWork(id, { status: 'under-review' });
    expect(ask('get_paper', { id }).text).toBe(NOT_FOUND);
    expect(c.whyServedFor(id).refusal).toMatch(/its status has changed since, so the sharing is suspended/);
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'session', confirm: seen(c, [id]) });
    expect(ask('get_paper', { id }).text).toContain('Moss on Walls');
    expect(c.aiGrants().map((g) => g.until).sort()).toEqual(['revoked', 'session']);
  });

  it('a turn-on of AI that fails leaves nothing shared (review R5-3b-06)', async () => {
    await c.updateSettings({ aiEnabled: false });
    const id = await imported('Moss on Walls');
    const real = c.updateSettings.bind(c);
    c.updateSettings = async () => { throw new Error('the settings could not be saved'); };
    try {
      await expect(c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: seen(c, [id]), turnAiOn: true })).rejects.toThrow('could not be saved');
    } finally {
      c.updateSettings = real;
    }
    expect(c.aiGrants()).toEqual([]);
  });

  it('without turnAiOn, AI stays off', async () => {
    await c.updateSettings({ aiEnabled: false });
    const id = await imported('Moss on Walls');
    expect(await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: seen(c, [id]) })).toMatchObject({ made: 1, aiTurnedOn: false });
    expect(c.getSnapshot().settings.aiEnabled).toBe(false);
  });

  it('get_notes: 300 long marks come in answers that fit, each saying how many and where to go on; one’s own marks only (review R5-3-05, R5-3-13)', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const id = await imported('Moss on Walls');
    const versionId = c.getSnapshot().works.find((x) => x.work.id === id)!.versions[0]!.version.id;
    const piece = readingPieces(c.readTextMap(versionId)!, versionId)[0]!;
    for (let n = 0; n < 300; n++) await c.addAnnotation({ workId: id, anchor: { versionId, pieceId: piece.id, quote: 'Moss grows', prefix: '', suffix: '', start: 0, end: 10, page: 1 }, category: 'question', body: `Note ${String(n).padStart(3, '0')} ${'x'.repeat(1_000)}`, audience: { kind: 'private' } } as never);
    // Another person's mark, and one brought from a group library of Zotero: neither is given.
    const inside = c as unknown as { list<T>(kind: string): T[]; put<T extends { id: string }>(kind: string, data: T): T };
    const [one] = inside.list<{ id: string; workId: string; body: string; authorId: string }>('annotation').filter((a) => a.workId === id);
    inside.put('annotation', { ...one!, id: 'an-other-person', authorId: 'someone-else', body: 'CANARY another person' });
    inside.put('annotation', { ...one!, id: 'an-zotero-group', body: 'CANARY group library', from: { library: 'groups/42', key: 'K', version: null, was: 'h' } });
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details', 'notes'], until: 'revoked', confirm: seen(c, [id]) });
    const got: string[] = [];
    let from = 0;
    for (let round = 0; round < 20; round++) {
      const r = ask('get_notes', { id, from });
      expect(r.isError).toBe(false);
      expect(r.text).not.toContain('CANARY');
      const marks = (JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)) as { marks: { note: string }[] }).marks;
      got.push(...marks.map((m) => m.note.slice(0, 8)));
      expect(r.text).toContain(`Marks ${from + 1} to ${from + marks.length} of 300.`);
      from += marks.length;
      if (from >= 300) { expect(r.text).not.toContain('Ask again'); break; }
      expect(r.text).toContain(`Ask again with "from": ${from} for the next.`);
    }
    expect(got).toHaveLength(300);
    expect(new Set(got).size).toBe(300);
  });

  it('get_notes: one mark too long in bytes is cut to fit and the marks after it are reached; past the end it says so (review R5-3b-03)', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const id = await imported('Moss on Walls');
    const versionId = c.getSnapshot().works.find((x) => x.work.id === id)!.versions[0]!.version.id;
    const piece = readingPieces(c.readTextMap(versionId)!, versionId)[0]!;
    const mark = (quote: string, body: string) => c.addAnnotation({ workId: id, anchor: { versionId, pieceId: piece.id, quote, prefix: '', suffix: '', start: 0, end: 10, page: 1 }, category: 'question', body, audience: { kind: 'private' } } as never);
    await mark('Moss grows', 'First mark');
    // 20,000 characters of three bytes each in the note and 5,000 in the quotation: within the limits, too long in bytes.
    await mark('漢'.repeat(5_000), `Long mark ${'漢'.repeat(19_990)}`);
    await mark('Moss grows', 'Third mark');
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details', 'notes', 'passages'], until: 'revoked', confirm: seen(c, [id]) });
    const notes: string[] = [];
    let from = 0;
    for (let round = 0; round < 5 && from < 3; round++) {
      const r = ask('get_notes', { id, from });
      expect(r.isError).toBe(false);
      const marks = (JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)) as { marks: { note: string }[] }).marks;
      if (marks.some((m) => m.note.startsWith('Long mark'))) {
        expect(r.text).toContain('The last mark is cut so that the answer fits.');
        expect(marks).toHaveLength(1);
      }
      notes.push(...marks.map((m) => m.note.slice(0, 10)));
      from += marks.length;
      if (from < 3) expect(r.text).toContain(`Ask again with "from": ${from} for the next.`);
    }
    expect(notes.sort()).toEqual(['First mark', 'Long mark ', 'Third mark']);
    const past = ask('get_notes', { id, from: 5 });
    expect(past.text).toContain('No further marks: there are 3.');
    expect(past.text).not.toMatch(/Marks \d+ to/);
  });

  it('get_notes: a mark on a version without text is given outside Pass 2 and withheld in Pass 2, saying so (review R5-3-05, R5-3-09)', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const id = await imported('Moss on Walls');
    const versionId = c.getSnapshot().works.find((x) => x.work.id === id)!.versions[0]!.version.id;
    const piece = readingPieces(c.readTextMap(versionId)!, versionId)[0]!;
    await c.addAnnotation({ workId: id, anchor: { versionId, pieceId: piece.id, quote: 'Moss grows', prefix: '', suffix: '', start: 0, end: 10, page: 1 }, category: 'question', body: 'On a page read', audience: { kind: 'private' } } as never);
    const inside = c as unknown as { list<T>(kind: string): T[]; put<T extends { id: string }>(kind: string, data: T): T };
    const [one] = inside.list<{ id: string; workId: string; anchor: object }>('annotation').filter((a) => a.workId === id);
    inside.put('annotation', { ...one!, id: 'an-no-text', anchor: { ...one!.anchor, versionId: 'version-without-text' }, body: 'On a scanned version' });
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details', 'notes'], until: 'revoked', confirm: seen(c, [id]) });
    const outside = ask('get_notes', { id }).text;
    expect(outside).toContain('On a scanned version');
    expect(outside).toContain('On a page read');
    // In Pass 2 on the real rule: nothing is marked as read, so both are withheld, and the answer says how many.
    await c.setMode(id, 'pass2');
    const inPass2 = ask('get_notes', { id }).text;
    expect(inPass2).not.toContain('On a scanned version');
    expect(inPass2).not.toContain('On a page read');
    expect(inPass2).toContain('2 marks are left out: on pages that the reading method of this paper does not allow.');
  });

  it('a merge ends a grant: the paper kept is not opened by a grant on the one merged into it (plan M1.8)', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const keep = await imported('Moss on Walls');
    const gone = await imported('Moss on Walls, a copy');
    await c.shareWithAi({ target: 'paper', ids: [gone], parts: ['details'], until: 'revoked', confirm: seen(c, [gone]) });
    expect(ask('get_paper', { id: gone }).text).toContain('a copy');
    await c.mergeDuplicates(keep, gone);
    expect(ask('get_paper', { id: gone }).text).toBe(NOT_FOUND);
    expect(ask('get_paper', { id: keep }).text).toBe(NOT_FOUND);
    expect(c.whyServedFor(keep).served).toBe(false);
  });

  it('a project kept out of searches keeps its papers from AI applications even with a grant (plan M1.8)', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-allowed' });
    const id = await imported('CANARY in a quiet project');
    await c.updateWork(id, { status: 'published' });
    const project = await c.createProject({ workspaceId: ws(), name: 'Quiet', description: '', visibility: 'private' });
    await c.addToProject([id], project, null);
    await c.updateProject(project, { searches: 'off' });
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: seen(c, [id]) });
    await c.shareWithAi({ target: 'project', ids: [project], parts: ['details'], until: 'revoked', confirm: [] });
    expect([ask('get_paper', { id }), ask('search_papers', { query: 'canary' })].map((x) => x.text).join('\n')).not.toContain('CANARY');
    expect(c.whyServedFor(id).refusal).toMatch(/keeps its papers out of searches/);
  });

  it('Serve again ends the grants for this session only (plan M1.8, review R5-3-13)', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const a = await imported('Moss on Walls');
    const b = await imported('Lichen on Roofs');
    await c.setServing(true);
    await c.shareWithAi({ target: 'paper', ids: [a], parts: ['details'], until: 'session', confirm: seen(c, [a]) });
    await c.shareWithAi({ target: 'paper', ids: [b], parts: ['details'], until: 'revoked', confirm: seen(c, [b]) });
    await c.serveAgain();
    expect(ask('get_paper', { id: a }).text).toBe(NOT_FOUND);
    expect(ask('get_paper', { id: b }).text).toContain('Lichen on Roofs');
  });

  it('an unreadable list of grants shares nothing and is said so (review R5-3-13)', async () => {
    await c.updateSettings({ aiEnabled: true, aiMode: 'cloud-confirm' });
    const id = await imported('Moss on Walls');
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: seen(c, [id]) });
    expect(c.servingState().grantsProblem).toBeNull();
    fs.writeFileSync(path.join(root(), 'ai-grants.json'), '{ not json');
    expect(ask('get_paper', { id }).text).toBe(NOT_FOUND);
    expect(c.servingState().grantsProblem).toMatch(/could not be read, so nothing is shared/);
    await c.shareWithAi({ target: 'paper', ids: [id], parts: ['details'], until: 'revoked', confirm: seen(c, [id]) });
    expect(c.servingState().grantsProblem).toBeNull();
  });
});

/** A zip as build.mjs writes it: local headers, stored. */
function storedZip(files: [string, string][]): Buffer {
  const parts: Buffer[] = [];
  for (const [name, body] of files) {
    const n = Buffer.from(name, 'utf8');
    const data = Buffer.from(body, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    parts.push(local, n, data);
  }
  parts.push(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  return Buffer.concat(parts);
}

describe('the script for ChatGPT desktop and Codex (review R5-3-11)', () => {
  const open = (root: string, extension: string) => LocalCore.open({
    dataDir: path.join(root, 'data'), extractor: new InProcessExtractor(pdfjsPackageDir()), serving: { root, extension }, network: { fetch: async () => { throw new Error('no network in this test'); } },
    host: { openBrowser: async () => false, secrets: { get: async () => null, set: async () => {}, delete: async () => {} } },
  });
  it('a script written by an earlier version is replaced at start; none is written where none was', async () => {
    const extension = path.join(t.dir, 'researchbase.mcpb');
    fs.writeFileSync(extension, storedZip([['manifest.json', '{}'], [SCRIPT_IN_EXTENSION, '// this version']]));
    const withScript = path.join(t.dir, 'with');
    const script = path.join(withScript, 'ai-applications', 'researchbase-mcp.cjs');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, '// an earlier version');
    const a = await open(withScript, extension);
    expect(fs.readFileSync(script, 'utf8')).toBe('// this version');
    a.close();
    const without = path.join(t.dir, 'without');
    fs.mkdirSync(without);
    const b = await open(without, extension);
    expect(fs.existsSync(path.join(without, 'ai-applications'))).toBe(false);
    b.close();
  });
});
