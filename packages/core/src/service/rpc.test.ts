import { syntheticPdf, tempDir } from '../testing';
import { LocalCore, RefusedError } from './localCore';
import { GroupError } from '../folder/group';
import { dispatch, RPC_METHODS } from './rpc';

let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let n = 0;
beforeEach(async () => { t = tempDir(); core = await LocalCore.open({ dataDir: t.dir }); });
afterEach(() => { core.close(); t.cleanup(); });

const call = (method: string, ...args: unknown[]) => dispatch(core, { t: 'call', id: ++n, method, args });

const okFilter = { text: 'graphs', yearFrom: null, yearTo: null, venue: '', author: '', tagId: '', status: '', file: '', importedFrom: '', projectId: '' };

describe('rpc dispatch', () => {
  it('runs a valid call and returns its value', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const r = await call('createProject', { workspaceId: ws, name: 'P', description: '', visibility: 'private' });
    expect(r).toMatchObject({ t: 'result', ok: true });
    expect(core.getSnapshot().projects).toHaveLength(1);
  });

  it('imports PDF bytes passed as an ArrayBuffer (copied, not transferred) and returns bytes for reading', async () => {
    const pdf = syntheticPdf([['Hello']]);
    const r = await call('importPdf', pdf.buffer.slice(0), 'h.pdf', { projectId: null, collectionId: null });
    expect(r).toMatchObject({ ok: true, value: { duplicate: false } });
    const v = core.getSnapshot().works[0]!.versions[0]!.version.id;
    const read = await call('readVersion', v);
    expect(read!.ok && (read!.value as { bytes: Uint8Array }).bytes.byteLength).toBe(pdf.byteLength);
  });

  it('refuses unknown methods, including inherited object properties', async () => {
    for (const m of ['nope', 'constructor', '__proto__', 'toString', 'close', 'open']) {
      expect(await call(m)).toMatchObject({ ok: false, error: { code: 'unknown-method' } });
    }
  });

  it('refuses invalid arguments before any command runs', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const bad: [string, unknown[]][] = [
      ['createProject', [{ workspaceId: ws, name: 'x', description: '', visibility: 'world' }]],
      ['createProject', [{ workspaceId: ws, name: 'x', description: '', visibility: 'private', extra: 1 }]],
      ['createProject', [{ workspaceId: '../etc', name: 'x', description: '', visibility: 'private' }]],
      ['setTags', [['a'], 'not a list']],
      ['updateSettings', [{ theme: 'neon' }]],
      ['updateSettings', [{ highlightColors: { claim: 'url(javascript:1)' } }]],
      ['importPdf', ['not bytes', 'x.pdf', { projectId: null, collectionId: null }]],
      ['search', ['q', 10_000]],
      ['searchIds', ['q', 0]],
      ['searchSnippets', ['q', Array.from({ length: 61 }, (_, i) => `w${i}`)]],
      ['searchSnippets', ['q', 'w1']],
      ['planReferences', ['refs.bib', 'not bytes']],
      ['planReferences', ['refs.bib', new ArrayBuffer(50 * 1024 * 1024 + 1)]],
      ['applyReferences', ['0190f0a0-0000-7000-8000-000000000000', [{ index: 0, action: 'delete' }], { projectId: null, collectionId: null }]],
      ['applyReferences', ['0190f0a0-0000-7000-8000-000000000000', [{ index: -1, action: 'import' }], { projectId: null, collectionId: null }]],
      ['applyReferences', ['0190f0a0-0000-7000-8000-000000000000', [{ index: 0, action: 'merge', mergeInto: '../x' }], { projectId: null, collectionId: null }]],
      ['addAnnotation', [{ workId: 'w', anchor: { versionId: 'v', pieceId: 'p', figureId: 'f', page: 1, rect: { x: 2, y: 0, w: 1, h: 1 } }, category: 'claim', body: '', audience: { kind: 'private' } }]],
      // A mark by area (ADR 0060): `area` is only `true`, its lines are parts of the page, at most 200 of them.
      ...[{ area: false }, { area: true, rects: [{ x: 0, y: 0, w: 1.5, h: 0.1 }] }, { area: true, rects: Array.from({ length: 201 }, () => ({ x: 0, y: 0, w: 0.1, h: 0.1 })) }, { area: true, rects: 'all' }].map(
        (more): [string, unknown[]] => ['addAnnotation', [{ workId: 'w', anchor: { versionId: 'v', pieceId: 'p', figureId: 'f', page: 1, rect: { x: 0, y: 0, w: 1, h: 1 }, ...more }, category: 'claim', body: '', audience: { kind: 'private' } }]],
      ),
      ['trashWorks', [['a'], 'surplus']],
    ];
    for (const [m, args] of bad) expect(await call(m, ...args), m).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(core.getSnapshot().projects).toHaveLength(0);
  });

  it('takes the services as the settings hold them, all six, as the window sends them (Run 4 W3)', async () => {
    const all = { openalex: true, crossref: false, arxiv: true, semanticscholar: true, unpaywall: false, dblp: false };
    expect(await call('updateSettings', { discoveryProviders: all })).toMatchObject({ ok: true });
    expect(core.getSnapshot().settings.discoveryProviders).toEqual(all);
    expect(await call('updateSettings', { discoveryProviders: { ...all, scholar: true } })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('setDiscoveryKey', 'google', 'k')).toMatchObject({ ok: false, error: { code: 'invalid' } });
  });

  it('takes a page of one’s own about a paper, and asks for a made page, as the window sends them (Run 4 W9)', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const project = await core.createProject({ workspaceId: ws, name: 'Walls', description: '', visibility: 'private' });
    const page = { title: 'Project: Walls', body: '', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: ws };
    const made = await call('saveWikiPage', { ...page, about: { kind: 'project', id: project } });
    expect(made).toMatchObject({ ok: true });
    expect(core.getSnapshot().wikiPages[0]!.about).toEqual({ kind: 'project', id: project });
    expect(await call('generatedPage', { kind: 'project', id: project })).toMatchObject({ ok: true, value: { title: 'Walls', own: (made as { value: string }).value } });
    expect(await call('saveWikiPage', { ...page, about: { kind: 'idea', id: project } })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('generatedPage', { kind: 'paper' })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('generatedPage', { kind: 'paper', id: project, more: 1 })).toMatchObject({ ok: false, error: { code: 'invalid' } });
  });

  it('refuses sizes over the limits and prototype keys at the validator (review M2-09)', async () => {
    const MAX_PDF = 512 * 1024 * 1024;
    const dest = { projectId: null, collectionId: null };
    const bad: [string, unknown[]][] = [
      ['importBegin', ['x.pdf', MAX_PDF + 1, dest]],
      ['importBegin', ['x.pdf', 0, dest]],
      ['versionBegin', ['w', 'x.pdf', MAX_PDF + 1]],
      ['versionBegin', ['w', 'x.pdf', 0]],
      ['versionBegin', ['w', 'x'.repeat(301), 10]],
      ['versionBegin', ['not an id!', 'x.pdf', 10]],
      ['versionBegin', ['w', 'x.pdf']],
      ['importChunk', ['0190f0a0-0000-7000-8000-000000000000', new ArrayBuffer(16 * 1024 * 1024 + 1)]],
      ['importPdf', [new ArrayBuffer(MAX_PDF + 1), 'x.pdf', dest]],
      ['importEnd', ['not an id!']],
      ['importAbort', [42]],
      ['focusWorks', [Array.from({ length: 51 }, (_, i) => `w${i}`)]],
      ['retryExtraction', [{}]],
      ['persistProposedKeys', [JSON.parse('{"__proto__": "x"}')]],
      ['persistProposedKeys', [{ constructor: 'x' }]],
      ['createProject', [{ workspaceId: 'w', name: 'x', description: '', visibility: 'private', constructor: 'x' }]],
      ['renameCollection', ['c', 'x'.repeat(201)]],
      ['moveCollection', ['c']],
      ['moveCollection', ['c', 'not an id!']],
      ['deleteCollection', [null]],
      ['deleteProject', [['p']]],
      ['saveSearch', [{ name: 'x', filter: { ...okFilter, extra: 1 } }]],
      ['saveSearch', [{ name: 'x', filter: { ...okFilter, status: 'finished' } }]],
      ['saveSearch', [{ name: 'x', filter: { ...okFilter, importedFrom: 'web' } }]],
      ['saveSearch', [{ name: 'x', filter: { ...okFilter, yearFrom: 2020.5 } }]],
      ['saveSearch', [{ name: 'x', filter: { ...okFilter, tagId: 'not an id!' } }]],
      ['saveSearch', [{ name: 'x', filter: { ...okFilter, text: 'x'.repeat(301) } }]],
      ['saveSearch', [{ name: 'x'.repeat(201), filter: okFilter }]],
      ['saveSearch', [{ name: 'x' }]],
      ['deleteSavedSearch', ['not an id!']],
    ];
    for (const [m, args] of bad) expect(await call(m, ...args), `${m} ${JSON.stringify(args).slice(0, 60)}`).toMatchObject({ ok: false, error: { code: 'invalid' } });
    // At the limit, the size is accepted (and the import then waits for its parts).
    expect(await call('importBegin', 'x.pdf', MAX_PDF, dest)).toMatchObject({ ok: true });
    // A version of a paper that does not exist is the core's refusal, not the validator's.
    expect(await call('versionBegin', 'missing', 'x.pdf', 10)).toMatchObject({ ok: false, error: { code: 'refused' } });
    expect(core.getSnapshot().works).toHaveLength(0);
  });

  it('reports the core refusals and unavailable features with their codes', async () => {
    expect(await call('updateWork', 'missing', { title: 'x' })).toMatchObject({ ok: false, error: { code: 'refused' } });
    expect(await call('completeOnboarding', 'join')).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await call('groupOverview', 'ws_1')).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await call('groupOverview', { all: true })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    // A filter of the right shape that selects the whole library is the core's refusal.
    expect(await call('saveSearch', { name: 'All', filter: { ...okFilter, text: '' } })).toMatchObject({ ok: false, error: { code: 'refused' } });
    expect(await call('saveSearch', { name: 'Graphs', filter: okFilter })).toMatchObject({ ok: true });
    expect(await call('deleteCollection', 'missing')).toMatchObject({ ok: false, error: { code: 'refused' } });
    // A restore names a backup folder, never a path; a well-formed name without a backup is the core's refusal.
    for (const bad of ['../app.db', 'backups/backup-2026', 'C:\\data', 'backup-x', 7]) {
      expect(await call('restoreBackup', bad)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    }
    expect(await call('restoreBackup', 'backup-2026-12-18T10-00-00-000Z')).toMatchObject({ ok: false, error: { code: 'refused', message: 'This backup has no readable manifest. Use another backup.' } });
    expect(await call('listBackups')).toMatchObject({ ok: true, value: [] });
  });

  it('keeps the interface’s preferences across a restart, and only short ones by their names (review M15-06)', async () => {
    expect(await call('getUiPrefs')).toMatchObject({ ok: true, value: {} });
    expect(await call('setUiPrefs', { 'researchbase.reader.fit': '0', 'researchbase.reader.pdfZoom': '125' })).toMatchObject({ ok: true });
    expect(await call('setUiPrefs', { 'researchbase.reader.fit': null })).toMatchObject({ ok: true });
    core.close();
    core = await LocalCore.open({ dataDir: t.dir });
    expect(await call('getUiPrefs')).toMatchObject({ ok: true, value: { 'researchbase.reader.pdfZoom': '125' } });
    for (const bad of [{ 'other.key': '1' }, { 'researchbase.': '1' }, { 'researchbase.x': 5 }, { 'researchbase.x': 'x'.repeat(20_001) }, { __proto__: null, 'researchbase.a b': '1' }, ['researchbase.x'], 'researchbase.x']) {
      expect(await call('setUiPrefs', bad)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    }
    // At most 200 are kept: a change beyond that is refused whole.
    const many = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`researchbase.k${i}`, 'v']));
    const more = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`researchbase.m${i}`, 'v']));
    expect(await call('setUiPrefs', many)).toMatchObject({ ok: true });
    expect(await call('setUiPrefs', more)).toMatchObject({ ok: false, error: { code: 'refused' } });
    expect(Object.keys(((await call('getUiPrefs')) as { value: object }).value)).toHaveLength(101);
  });

  it('hides internal error details', async () => {
    const logged: unknown[] = [];
    core.close();
    const r = await dispatch(core, { t: 'call', id: 1, method: 'search', args: ['x', 5] }, (e) => logged.push(e));
    expect(r).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(JSON.stringify(r)).not.toMatch(/[A-Z]:\\|\/tmp|at .*\.ts/);
    expect(logged).toHaveLength(1);
    core = await LocalCore.open({ dataDir: t.dir });
  });

  it('ignores messages that are not calls', async () => {
    for (const m of [null, 1, 'x', { t: 'result', id: 1 }, { t: 'call', id: 'x', method: 'getSnapshot', args: [] }]) expect(await dispatch(core, m)).toBeNull();
  });

  it('exposes no method that returns paths or closes the core', () => {
    expect(RPC_METHODS).not.toContain('close');
    expect(RPC_METHODS).not.toContain('open');
    expect(RPC_METHODS.filter((m) => /path|file|dir/i.test(m))).toEqual([]);
  });
});

describe('rpc dispatch of the group commands', () => {
  it('are unavailable without the main process and a network, and refuse bad arguments first', async () => {
    expect(await call('groupList')).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await call('groupJoin', 'x'.repeat(2_001), 'https://login.example.org')).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('groupCreate', 'https://lab.example.org', 5, 'x')).toMatchObject({ ok: false, error: { code: 'invalid' } });
  });

  it('take only a change to a library that is one, with exactly its fields', async () => {
    const good = [
      { do: 'edit', workId: 'w', patch: { title: 'T', year: null }, seen: { title: 'S', year: 2024 } }, { do: 'file', workIds: ['w'], projectId: 'p', folderId: null }, { do: 'take-out', workId: 'w', projectId: 'p' }, { do: 'trash', workId: 'w' }, { do: 'restore', workId: 'w' },
      { do: 'create-folder', projectId: 'p', parentId: null, name: 'F' }, { do: 'rename-folder', folderId: 'f', name: 'F', seen: 'E' }, { do: 'move-folder', folderId: 'f', parentId: 'g' }, { do: 'delete-folder', folderId: 'f' },
    ];
    for (const c of good) expect(await call('groupChange', 'ws_1', c), c.do).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const bad = [
      null, 'trash', {}, { do: 'erase', workId: 'w' }, { do: 'constructor' }, { do: '__proto__' }, { do: 'trash' }, { do: 'trash', workId: '../x' }, { do: 'trash', workId: 'w', projectId: 'p' }, { do: 'edit', workId: 'w', patch: { tags: ['t'] }, seen: {} }, { do: 'edit', workId: 'w', patch: { title: 'T' } }, { do: 'rename-folder', folderId: 'f', name: 'F' },
      { do: 'edit', workId: 'w', patch: { year: 5 }, seen: {} }, { do: 'file', workIds: 'w', projectId: 'p', folderId: null }, { do: 'file', workIds: Array.from({ length: 1001 }, () => 'w'), projectId: 'p', folderId: null }, { do: 'create-folder', projectId: 'p', parentId: null, name: 'x'.repeat(201) },
    ];
    for (const c of bad) expect(await call('groupChange', 'ws_1', c), JSON.stringify(c)?.slice(0, 80)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    // What the person saw is what the server took, also where a form takes less; only its names and size are checked (M25-02).
    const seen = (s: unknown) => call('groupChange', 'ws_1', { do: 'edit', workId: 'w', patch: { year: 1999 }, seen: s });
    for (const s of [{ year: 999, title: 'x'.repeat(1_500), authors: [{ given: 'A', family: 'B', orcid: 'x' }] }, {}]) expect(await seen(s)).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const circle: Record<string, unknown> = {};
    circle.title = circle;
    for (const s of [null, [], { tags: ['t'] }, { title: 'x'.repeat(300_000) }, circle]) expect(await seen(s)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('groupAddPapers', 'ws_1', ['w'], 'p', undefined)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('groupCopyToLibrary', 'ws_1', 'w')).toMatchObject({ ok: false, error: { code: 'invalid' } });
  });

  it('take an idea as it may be written, and as it was seen with parts a later version added (D-148, review R5-6k-01, -02)', async () => {
    const idea = { status: 'active', fields: { problem: 'P' }, workIds: ['work_0001'] };
    const later = { ...idea, priority: 'high' };
    const edit = (patch: unknown, seen: unknown) => call('groupSharedChange', 'ws_1', { do: 'edit', id: 'page_0001', patch: { idea: patch }, seen: { idea: seen } });
    // Valid as sent: the call then needs the main process, so it is unavailable here.
    expect(await edit(idea, later)).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await edit(idea, idea)).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const circle: Record<string, unknown> = { status: 'active', workIds: [] };
    circle.fields = { problem: 'P', self: circle };
    const full = { ...idea, fields: Object.fromEntries(['problem', 'motivation', 'gap', 'hypothesis', 'novelty', 'merit', 'impact', 'feasibility', 'evaluation', 'risks', 'venues'].map((k) => [k, 'x'.repeat(20_000)])) };
    for (const [patch, seen] of [[later, idea], [{ ...idea, status: 'finished' }, idea], [idea, { ...later, status: 'finished' }], [circle, idea], [idea, circle], [full, idea]]) {
      const r = await edit(patch, seen);
      expect(r, JSON.stringify(patch === circle || seen === circle ? 'circle' : [patch, seen]).slice(0, 80)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    }
    expect(JSON.stringify(await edit(full, idea))).toContain('200,000 characters in all');
    expect(await call('groupSharedChange', 'ws_1', { do: 'write-idea', projectId: 'proj_0001', title: 'T', idea: later })).toMatchObject({ ok: false, error: { code: 'invalid' } });
  });

  it('take only a file to share that is described as one', async () => {
    const good = { workId: 'w', projectId: 'p', kind: 'pdf', label: '', confirmed: true, rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false } };
    expect(await call('groupShareVersion', 'ws_1', 'v', good)).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    for (const bad of [null, {}, { ...good, rights: { ...good.rights, basis: 'because' } }, { ...good, kind: 'exe' }, { ...good, confirmed: 'yes' }, { ...good, path: 'C:/x' }, { ...good, workId: '../x' }]) {
      expect(await call('groupShareVersion', 'ws_1', 'v', bad), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    }
    expect(await call('groupOpenVersion', 'ws_1', 'w', '../v')).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('groupVersions', 'ws_1', 'w', 1)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    for (const m of ['groupRead', 'groupText']) {
      expect(await call(m, 'ws_1', 'w', '../v')).toMatchObject({ ok: false, error: { code: 'invalid' } });
      expect(await call(m, 'ws_1', 'w')).toMatchObject({ ok: false, error: { code: 'invalid' } });
      expect(await call(m, 'ws_1', 'w', 'v_1')).toMatchObject({ ok: false, error: { code: expect.not.stringMatching(/^invalid$/) } });
    }
  });

  it('take only known scopes and settings for what a computer keeps', async () => {
    const good = [{ kind: 'workspace', workspaceId: 'ws_1' }, { kind: 'project', projectId: 'p' }, { kind: 'collection', collectionId: 'f', includeDescendants: false }, { kind: 'paper', workId: 'w' }];
    for (const s of good) for (const k of ['excluded', 'metadata', 'online-only', 'on-demand', 'offline', null]) expect(await call('groupKeep', 'ws_1', s, k), JSON.stringify([s, k])).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    for (const [s, k] of [[{ kind: 'all' }, 'offline'], [{ kind: 'collection', collectionId: 'f' }, 'offline'], [{ ...good[3], projectId: 'p' }, 'offline'], [good[3], 'not-synced'], [good[3], undefined], [{ kind: 'paper', workId: '../w' }, null]]) {
      expect(await call('groupKeep', 'ws_1', s, k), JSON.stringify([s, k])).toMatchObject({ ok: false, error: { code: 'invalid' } });
    }
    const all = { all: 'on-demand', pdfs: true, supplements: true, words: false };
    expect(await call('groupKeepDefaults', all)).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    for (const bad of [{ ...all, all: 'excluded' }, { ...all, words: 1 }, { all: 'offline' }]) expect(await call('groupKeepDefaults', bad)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('groupBorrow', 'ws_1', { workId: 'w' })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await call('groupBorrow', 'ws_1', {})).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('groupAudit', 'ws_1', null, 0)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('groupAudit', 'ws_1', null, null)).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await call('groupLetPaperGo', 'gp_nothing')).toMatchObject({ ok: false, error: { code: expect.not.stringMatching(/^invalid$/) } });
  });

  it('tell the person what went wrong in plain words, and send nothing for what is no invitation', async () => {
    const other = tempDir();
    const asked: string[] = [];
    const c = await LocalCore.open({
      dataDir: other.dir, network: { fetch: async (url) => { asked.push(url); throw new TypeError('no network'); } },
      host: { secrets: { get: async () => null, set: async () => {}, delete: async () => {} }, openBrowser: async () => false },
    });
    try {
      const ask = (method: string, ...args: unknown[]) => dispatch(c, { t: 'call', id: ++n, method, args });
      expect(await ask('groupList')).toMatchObject({ ok: true, value: [] });
      expect(await ask('groupExchange')).toMatchObject({ ok: true });
      expect(await ask('groupCancelSignIn')).toMatchObject({ ok: true });
      expect(await ask('getSnapshot')).toMatchObject({ value: { groups: { groups: [], schedule: { frequency: 'automatic' } } } });
      expect(await ask('groupSetSchedule', { frequency: 'scheduled', minutes: 1 })).toMatchObject({ ok: false, error: { code: 'invalid' } });
      expect(await ask('groupSetSchedule', { frequency: 'scheduled', minutes: 30 })).toMatchObject({ ok: true });
      expect(await ask('getSnapshot')).toMatchObject({ value: { groups: { schedule: { frequency: 'scheduled', minutes: 30 } } } });
      // A change of the groups alone does not build the library's projection again (M23-09).
      const build = vi.spyOn(c as unknown as { buildSnapshot(): unknown }, 'buildSnapshot');
      const heard: unknown[] = [];
      const deaf = c.onDelta((d) => heard.push(d));
      await ask('groupSetSchedule', { frequency: 'manual', minutes: 30 });
      expect(build).not.toHaveBeenCalled();
      expect(heard).toMatchObject([{ collections: {}, singles: { groups: { schedule: { frequency: 'manual' } } } }]);
      expect(c.getSnapshot().rev).toBe((heard[0] as { rev: number }).rev);
      deaf();
      expect(await ask('groupIssues', 'ws_none')).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringContaining('not open') } });
      for (const bad of [{ do: 'erase', id: 1 }, { do: 'use-mine', id: 1 }, { do: 'keep-theirs', id: 1, mark: 5 }, { do: 'discard', id: 1, mark: 'x' }, { do: 'seen-ended', id: 1 }, { do: 'seen-ended', projectId: '../p' }, { do: 'seen-restored', id: 1 }]) {
        expect(await ask('groupDecide', 'ws_none', bad), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'invalid' } });
      }
      for (const good of [{ do: 'use-mine', id: 1, mark: 'x' }, { do: 'discard', id: 1 }, { do: 'seen-ended', projectId: 'p' }, { do: 'seen-restored' }]) expect(await ask('groupDecide', 'ws_none', good)).toMatchObject({ ok: false, error: { code: 'refused' } });
      const access = { do: 'project-access', projectId: 'p', version: 1, ownerId: 'm', visibility: 'group', selectedMemberIds: [], roleOverrides: { m: 'viewer' } };
      for (const bad of [{ do: 'constructor' }, { do: 'set-role', memberId: 'm', role: 'king' }, { do: 'approve', memberId: '../m' }, { ...access, version: -1 }, { ...access, roleOverrides: { m: 'king' } }, { do: 'create-project', name: 'x', visibility: 'public' }]) {
        expect(await ask('groupAdminChange', 'ws_none', bad), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'invalid' } });
      }
      for (const bad of [{ role: 'viewer', days: 8, email: null }, { role: 'viewer', days: 1 }]) expect(await ask('groupInvite', 'ws_none', bad)).toMatchObject({ ok: false, error: { code: 'invalid' } });
      for (const good of [access, { do: 'approve', memberId: 'm' }]) expect(await ask('groupAdminChange', 'ws_none', good)).toMatchObject({ ok: false, error: { code: 'refused' } });
      expect(await ask('groupAdmin', 'ws_none')).toMatchObject({ ok: false, error: { code: 'refused' } });
      expect(await ask('groupRemove', 'ws_none')).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringContaining('not on this computer') } });
      expect(await ask('groupRemove', '../workspaces')).toMatchObject({ ok: false, error: { code: 'invalid' } });
      expect(await ask('groupComputers', 'https://lab.example.org')).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringContaining('not joined') } });
      expect(await ask('groupRemoveComputer', 'https://lab.example.org', 'device_001', 'https://login.example.org')).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringContaining('not joined') } });
      expect(await ask('groupRemoveComputer', 'https://lab.example.org', '../device', 'https://login.example.org')).toMatchObject({ ok: false, error: { code: 'invalid' } });
      expect(await ask('groupSignOut', 'https://lab.example.org')).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringContaining('not joined') } });
      expect(await ask('groupAttach', 'https://lab.example.org', 5)).toMatchObject({ ok: false, error: { code: 'invalid' } });
      expect(await ask('groupLook', 'hello')).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringContaining('not a ResearchBase invitation') } });
      expect(asked).toEqual([]);
      expect(await ask('groupProviders', 'https://lab.example.org')).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringContaining('could not be reached') } });
      expect(asked).toEqual(['https://lab.example.org/v1/identity/providers']);
      // Plain http only where no name is asked of DNS (review M53-B-11).
      for (const bad of ['http://lab.example.org', 'lab', '', 'https://lab.example.org/path', 'https://me:pw@lab.example.org', 'http://x.localhost:8787', 'http://0.0.0.0:8787']) {
        for (const [method, ...rest] of [['groupProviders'], ['groupCreate', 'Lab', 'https://login.example.org'], ['groupCheckServer']] as const) {
          expect(await ask(method, bad, ...rest), `${method} ${bad}`).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringContaining('not the address of a group server') } });
        }
      }
      expect(asked).toHaveLength(1);
    } finally {
      c.close();
      other.cleanup();
    }
  });
});

describe('rpc dispatch of the lookup and Zotero commands (review M9-09, D-55)', () => {
  it('passes a lookup to the core, which refuses it without a network, and refuses bad arguments first', async () => {
    expect(await call('lookupIdentifier', '10.1234/abc')).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringMatching(/no network access/) } });
    expect(await call('lookupIdentifier', 42)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('lookupIdentifier', 'x'.repeat(501))).toMatchObject({ ok: false, error: { code: 'invalid' } });
  });

  it('validates the Zotero calls before any command runs', async () => {
    expect(await call('zoteroLibraries')).toMatchObject({ ok: false, error: { code: 'refused' } });
    expect(await call('planZotero', { library: 'users/0', collectionKeys: [1] })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('planZotero', { library: 'users/0' })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    const opts = { tags: true, notes: true, destination: { projectId: null, collectionId: null } };
    expect(await call('applyZotero', 'not an id', [], opts)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('applyZotero', '0190a0a0-0000-7000-8000-000000000000', [{ itemKey: 'A', action: 'delete' }], opts)).toMatchObject({ ok: false, error: { code: 'invalid' } });
    // Restoring a paper from Trash is a decision the dialog sends (review M11-01): past the validator, refused only
    // because this plan does not exist.
    expect(await call('applyZotero', '0190a0a0-0000-7000-8000-000000000000', [{ itemKey: 'A', action: 'restore' }], opts)).toMatchObject({ ok: false, error: { code: 'refused' } });
    expect(await call('applyZotero', '0190a0a0-0000-7000-8000-000000000000', [], { ...opts, pdfs: true })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('applyZotero', '0190a0a0-0000-7000-8000-000000000000', [], opts)).toMatchObject({ ok: false, error: { code: 'refused' } });
    expect(await call('paperNotes', '0190a0a0-0000-7000-8000-000000000000')).toMatchObject({ ok: true, value: [] });
    expect(await call('paperSources', '0190a0a0-0000-7000-8000-000000000000')).toMatchObject({ ok: true, value: [] });
    expect(await call('writtenRecords', null)).toMatchObject({ ok: true, value: { annotations: [], groupPapers: [] } });
    expect(await call('writtenRecords', ['not an id'])).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('writtenRecords')).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await call('paperSources', 'not an id')).toMatchObject({ ok: false, error: { code: 'invalid' } });
  });

  it('a refusal carries its short code to the window, beside its words (R6-3b-15)', async () => {
    core.folderGroupProjectMember = async () => { throw new RefusedError('Not yet: this computer cannot read some changes that may be theirs.', undefined, 'not-read-yet'); };
    expect(await call('folderGroupProjectMember', 'ws-1', 'scope-1', 'p-1', false)).toMatchObject({ ok: false, error: { code: 'refused', reason: 'not-read-yet', message: expect.stringMatching(/^Not yet/) } });
    core.folderGroupProjectMember = async () => { throw new RefusedError('Refused without a code.'); };
    const plain = await call('folderGroupProjectMember', 'ws-1', 'scope-1', 'p-1', false);
    expect(plain).toMatchObject({ ok: false, error: { code: 'refused' } });
    expect((plain as { error: Record<string, unknown> }).error).not.toHaveProperty('reason');
  });

  it('a request to join carries whether its invitation was already used, through the core\u2019s mapping (R6-3c-04)', async () => {
    const listed = [
      { file: 'f1', id: 'req-1', invitation: 'i1', name: 'Grace', device: 'd1', role: 'member', admitted: false, spent: false },
      { file: 'f2', id: 'req-2', invitation: 'i1', name: 'Mallory', device: 'd2', role: 'member', admitted: false, spent: true },
    ];
    // The folder groups' own answer stands in for the folder; the mapping and the call are the core's.
    (core as unknown as { folderGroups: (f: (g: { requests: () => Promise<typeof listed> }) => Promise<unknown>) => Promise<unknown> }).folderGroups = (f) => f({ requests: async () => listed });
    expect(await call('folderGroupRequests', 'ws-1')).toMatchObject({ ok: true, value: [
      { id: 'req-1', name: 'Grace', role: 'member', admitted: false, spent: false },
      { id: 'req-2', name: 'Mallory', role: 'member', admitted: false, spent: true },
    ] });
  });

  it('removing a folder group that still owes the person their notes is refused in its own words (R6-3c-05)', async () => {
    const said = 'What you wrote about papers of this group could not be moved to your library. Start ResearchBase again and then remove the group.';
    // The groups of this computer stand in; the translation and the call are the core's.
    (core as unknown as { groupsHere: unknown }).groupsHere = { close: () => undefined, remove: async () => { throw new GroupError('not-removable', said); } };
    expect(await call('groupRemove', 'folder-1', false)).toMatchObject({ ok: false, error: { code: 'refused', message: said, reason: 'not-removable' } });
    // A flow's short note is told by its code.
    (core as unknown as { groupsHere: unknown }).groupsHere = { close: () => undefined, remove: async () => { throw new GroupError('no-authority', 'this device cannot remove anyone'); } };
    expect(await call('groupRemove', 'folder-1', false)).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringMatching(/^Only the group\u2019s owner/) } });
  });

  it('without the system\u2019s protection, creating, joining or recovering a folder group is refused in plain words before any folder is chosen (R6-6b-01)', async () => {
    const chosen = vi.fn(async () => 'C:/folder');
    (core as unknown as { chooseGroupFolder: unknown }).chooseGroupFolder = chosen;
    const made = vi.fn(async () => { throw Object.assign(new Error('This computer could not do that.'), { code: 'no-protection' }); });
    (core as unknown as { groupsHere: unknown }).groupsHere = { close: () => undefined, folders: { list: () => [], keysKept: async () => false, create: made, join: made, recover: made } };
    const plain = { ok: false, error: { code: 'refused', message: expect.stringMatching(/^This computer cannot keep a group\u2019s keys safely: .* is not available here\. Set it up, or use a computer where it is\. Nothing was changed\.$/) } };
    expect(await call('folderGroupCreate', 'Reading group', 'Ada')).toMatchObject(plain);
    expect(await call('folderGroupJoin', 'rbg1.x', 'Grace')).toMatchObject(plain);
    expect(await call('folderGroupRecover', 'code', 'Ada')).toMatchObject(plain);
    expect(chosen).not.toHaveBeenCalled();
    expect(made).not.toHaveBeenCalled();
    // Should the protection go away after the question, the host's refusal is told in the same words, not as a fault.
    (core as unknown as { groupsHere: unknown }).groupsHere = { close: () => undefined, folders: { list: () => [], keysKept: async () => true, create: made, join: made, recover: made } };
    expect(await call('folderGroupCreate', 'Reading group', 'Ada')).toMatchObject(plain);
    expect(chosen).toHaveBeenCalledTimes(1);
  });

  it('on a computer that already keeps a folder group\u2019s keys, a locked protection is told as locked, with unlocking as the remedy (R6-7-10)', async () => {
    const chosen = vi.fn(async () => 'C:/folder');
    (core as unknown as { chooseGroupFolder: unknown }).chooseGroupFolder = chosen;
    const locked = vi.fn(async () => { throw Object.assign(new Error('This computer could not do that.'), { code: 'no-protection' }); });
    (core as unknown as { groupsHere: unknown }).groupsHere = { close: () => undefined, folders: { list: () => [{ workspaceId: 'folder-1' }], keysKept: async () => false, create: locked, invite: locked } };
    const unlock = { ok: false, error: { code: 'refused', message: expect.stringMatching(/^This computer\u2019s keys for groups in a shared folder are kept with .*, which is not available now\. Unlock it, or sign in to this computer as you usually do, then start ResearchBase again\. Nothing was changed\.$/) } };
    // An invitation in the group already here, refused by the keys' host: locked, not missing.
    expect(await call('folderGroupInvite', 'folder-1', 'member')).toMatchObject(unlock);
    // A second group, asked before the folder dialog: the same words, and no folder chosen.
    expect(await call('folderGroupCreate', 'Another group', 'Ada')).toMatchObject(unlock);
    expect(chosen).not.toHaveBeenCalled();
  });

  it('a cut refused for changes in a project this computer is not in reaches the window with its code and the core\u2019s words (R6-4h-05)', async () => {
    const said = 'One change that may be theirs is in a restricted project this computer is not in. Its keys come only to the project\u2019s members, so waiting does not help.';
    (core as unknown as { groupsHere: unknown }).groupsHere = { close: () => undefined, folders: { removeComputer: async () => { throw new GroupError('not-in-project', said); } } };
    expect(await call('folderGroupRemoveComputer', 'folder-1', 'device-1', false, false)).toMatchObject({ ok: false, error: { code: 'refused', reason: 'not-in-project', message: said } });
    // A short note under the same code is told in the core's own words, which name the way that always exists.
    (core as unknown as { groupsHere: unknown }).groupsHere = { close: () => undefined, folders: { removeComputer: async () => { throw new GroupError('not-in-project', 'outside'); } } };
    expect(await call('folderGroupRemoveComputer', 'folder-1', 'device-1', false, false)).toMatchObject({ ok: false, error: { code: 'refused', reason: 'not-in-project', message: expect.stringMatching(/add yourself in Restricted projects to the restricted projects they are in and you are not/) } });
  });
});
