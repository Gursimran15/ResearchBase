import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applyDelta, type ProjectionDelta } from '@researchbase/domain/projection';
import { syntheticPdf, tempDir } from '../testing';
import { ftsQuery, LocalCore, RefusedError, titleFromFileName, UnavailableError } from './localCore';

let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 18, 9, 0, tick++)).toISOString();

beforeEach(async () => { t = tempDir(); tick = 0; core = await LocalCore.open({ dataDir: t.dir, now: clock }); });
afterEach(() => { core.close(); t.cleanup(); });

const pdf = (title = 'Synthetic paper') => syntheticPdf([[title, 'Abstract. A synthetic document for tests.']], { title });

describe('LocalCore: first start and identity', () => {
  it('creates a personal workspace and a local identity without account or network', () => {
    const s = core.getSnapshot();
    expect(s.workspaces).toHaveLength(1);
    expect(s.workspaces[0]).toMatchObject({ kind: 'personal', authority: 'this-device' });
    expect(s.me.role).toBe('owner');
    expect(s.me.email).toBe('');
    expect(s.settings.onboarded).toBe(false);
    expect(s.settings.aiEnabled).toBe(false);
    expect(s.capabilities).toMatchObject({ library: true, ai: false, sync: false, groupWorkspaces: false });
    expect(fs.existsSync(path.join(t.dir, 'app.db'))).toBe(true);
    expect(fs.existsSync(path.join(t.dir, 'workspaces', s.workspaces[0]!.id, 'workspace.db'))).toBe(true);
  });

  it('keeps the same identity and workspace across restarts, and the data', async () => {
    const s = core.getSnapshot();
    const { workId } = await core.importPdf(pdf(), 'Paper.pdf');
    core.close();
    core = await LocalCore.open({ dataDir: t.dir, now: clock });
    const s2 = core.getSnapshot();
    expect(s2.me.id).toBe(s.me.id);
    expect(s2.workspaces[0]!.id).toBe(s.workspaces[0]!.id);
    expect(s2.works.map((w) => w.work.id)).toEqual([workId]);
  });

  it('onboards for local use and refuses the options that need later features', async () => {
    await core.completeOnboarding('local');
    expect(core.getSnapshot().settings.onboarded).toBe(true);
    await expect(core.completeOnboarding('join')).rejects.toBeInstanceOf(UnavailableError);
  });

  it('accepts interface settings and refuses settings of features it does not have', async () => {
    await core.updateSettings({ theme: 'dark', density: 'compact' });
    expect(core.getSnapshot().settings).toMatchObject({ theme: 'dark', density: 'compact' });
    await core.updateSettings({ aiEnabled: false });
    await expect(core.updateSettings({ aiEnabled: true })).rejects.toBeInstanceOf(UnavailableError);
    await expect(core.updateSettings({ zotero: { connected: true, mode: 'linked', lastImport: null } })).rejects.toBeInstanceOf(UnavailableError);
    expect(core.getSnapshot().settings.aiEnabled).toBe(false);
  });

  it('sets the display name', async () => {
    await core.setDisplayName('  Dr Example Person ');
    expect(core.getSnapshot().me).toMatchObject({ name: 'Dr Example Person', initials: 'DE' });
    await expect(core.setDisplayName('   ')).rejects.toBeInstanceOf(RefusedError);
  });
});

describe('LocalCore: PDF versions (REQ-LIB-08, TC-LIB-07)', () => {
  const sendVersion = async (workId: string, b: Uint8Array, name: string) => {
    const id = core.versionBegin(workId, name, b.byteLength);
    for (let at = 0; at < b.byteLength; at += 4000) core.importChunk(id, b.subarray(at, Math.min(b.byteLength, at + 4000)));
    return core.importEnd(id);
  };
  const versionsOf = (workId: string) => core.getSnapshot().works.find((w) => w.work.id === workId)!.versions.map((v) => v.version);

  it('adds a changed PDF as a new version; the old version, its file and its notes stay reachable', async () => {
    const original = pdf('Draft');
    const { workId } = await core.importPdf(original, 'draft.pdf');
    const v1 = versionsOf(workId)[0]!;
    const anchor = { versionId: v1.id, pieceId: 'page-1', quote: 'synthetic', prefix: '', suffix: '', start: 0, end: 9, page: 1 };
    const note = await core.addAnnotation({ workId, anchor, category: 'claim', body: 'on the draft', audience: { kind: 'private' } });
    const revised = pdf('Revised');
    expect(await sendVersion(workId, revised, 'C:\\papers\\revised.pdf')).toEqual({ workId, duplicate: false });
    const versions = versionsOf(workId);
    expect(versions.map((v) => [v.label, v.fileName, v.kind])).toEqual([['Original', 'draft.pdf', 'pdf'], ['Version 2', 'revised.pdf', 'pdf']]);
    expect(Buffer.from((await core.readVersion(v1.id)).bytes).equals(Buffer.from(original))).toBe(true);
    expect(Buffer.from((await core.readVersion(versions[1]!.id)).bytes).equals(Buffer.from(revised))).toBe(true);
    core.focusWorks([workId]);
    expect(core.getSnapshot().annotations.find((x) => x.id === note)).toMatchObject({ workId, anchor: { versionId: v1.id } });
    // Asked for by paper, without opening the reader.
    core.focusWorks([]);
    expect(core.ownAnnotations([workId]).map((x) => x.id)).toEqual([note]);
    expect(core.ownAnnotations(['other_paper'])).toEqual([]);
    // One paper, with its details unchanged.
    expect(core.getSnapshot().works).toHaveLength(1);
  });

  it('takes a file whose only paper is in Trash as a version, as an import takes it as a new paper; restoring that paper keeps both (reviews M1-11, M13-07)', async () => {
    const trashed = await core.importPdf(pdf('Shared file'), 'old.pdf');
    await core.trashWorks([trashed.workId]);
    const { workId } = await core.importPdf(pdf('Live'), 'live.pdf');
    expect(await sendVersion(workId, pdf('Shared file'), 'again.pdf')).toEqual({ workId, duplicate: false });
    await core.restoreFromTrash(trashed.workId);
    const s = core.getSnapshot();
    expect(s.works.map((w) => w.work.id).sort()).toEqual([trashed.workId, workId].sort());
    expect(versionsOf(workId).map((v) => v.label)).toEqual(['Original', 'Version 2']);
    expect(versionsOf(trashed.workId)).toHaveLength(1);
    // One stored file serves both: each version reads it.
    const bytes = async (id: string) => Buffer.from((await core.readVersion(id)).bytes);
    expect((await bytes(versionsOf(workId)[1]!.id)).equals(await bytes(versionsOf(trashed.workId)[0]!.id))).toBe(true);
    // From now on, the file is a live paper's PDF: another version of it is refused as that paper's.
    const other = await core.importPdf(pdf('Third'), 'third.pdf');
    await expect(sendVersion(other.workId, pdf('Shared file'), 'x.pdf')).rejects.toThrow(/already the PDF of/);
  });

  it('recognises a version already held, and refuses another paper’s PDF as a version', async () => {
    const a = await core.importPdf(pdf('A'), 'a.pdf');
    const b = await core.importPdf(pdf('B'), 'b.pdf');
    expect(await sendVersion(a.workId, pdf('A'), 'a again.pdf')).toEqual({ workId: a.workId, duplicate: true });
    await expect(sendVersion(a.workId, pdf('B'), 'b.pdf')).rejects.toThrow(/b\.pdf is already the PDF of “b”/);
    expect(versionsOf(a.workId)).toHaveLength(1);
    expect(versionsOf(b.workId)).toHaveLength(1);
  });

  it('refuses a version for a paper that is unknown, or went to Trash while the file was sent, and keeps no file', async () => {
    expect(() => core.versionBegin('no-such-paper', 'v.pdf', 2000)).toThrow(RefusedError);
    const { workId } = await core.importPdf(pdf('Draft'), 'draft.pdf');
    const b = pdf('Revised');
    const id = core.versionBegin(workId, 'v2.pdf', b.byteLength);
    core.importChunk(id, b);
    await core.trashWorks([workId]);
    await expect(core.importEnd(id)).rejects.toThrow(RefusedError);
    // Only the draft's file is kept: the version's file, referenced by nothing, was removed again.
    const files = (core as unknown as { personal: { files: { present: () => Set<string> } } }).personal.files;
    expect(files.present().size).toBe(1);
  });
});

describe('LocalCore: PDF import', () => {
  it('stores the file by hash and records a work with one version', async () => {
    const bytes = pdf();
    const { workId, duplicate } = await core.importPdf(bytes, 'C:\\papers\\Graph_Partitioning  Survey.pdf');
    expect(duplicate).toBe(false);
    const wv = core.getSnapshot().works.find((w) => w.work.id === workId)!;
    expect(wv.work).toMatchObject({ title: 'Graph Partitioning Survey', importedFrom: 'pdf', hasBody: false, authors: [] });
    // Nothing invented (review M1-01): no year, status, citation count or key until the details are checked.
    expect(wv.work).toMatchObject({ year: null, status: 'unknown', citationCount: null, citationKey: '', metadataReview: 'file-name' });
    expect(wv.versions).toHaveLength(1);
    expect(wv.versions[0]).toMatchObject({ fileAvailable: true, version: { fileName: 'Graph_Partitioning  Survey.pdf', kind: 'pdf' } });
    const read = await core.readVersion(wv.versions[0]!.version.id);
    expect(Buffer.from(read.bytes).equals(Buffer.from(bytes))).toBe(true);
  });

  it('does not import the same bytes twice', async () => {
    const a = await core.importPdf(pdf(), 'a.pdf');
    const b = await core.importPdf(pdf(), 'copy of a.pdf');
    expect(b).toEqual({ workId: a.workId, duplicate: true });
    expect(core.getSnapshot().works).toHaveLength(1);
  });

  it('refuses empty files and non-PDF files (the size limit: rpc.test.ts and the chunked-import test)', async () => {
    await expect(core.importPdf(new Uint8Array(), 'e.pdf')).rejects.toThrow(/empty/);
    await expect(core.importPdf(new TextEncoder().encode('<html>not a pdf</html>'), 'x.pdf')).rejects.toThrow(/not a PDF/);
    expect(core.getSnapshot().works).toHaveLength(0);
  });

  it('proposes a key when the details are checked, distinct for papers with the same proposed key', async () => {
    const a = await core.importPdf(pdf('One'), 'Same title.pdf');
    const b = await core.importPdf(pdf('Two'), 'Same title.pdf');
    const details = { authors: [{ given: 'Ana', family: 'Ruiz' }], year: 2024, title: 'Same title' };
    await core.updateWork(a.workId, details);
    await core.updateWork(b.workId, details);
    const works = core.getSnapshot().works.map((w) => w.work);
    expect(works.map((w) => w.citationKey).sort()).toEqual(['ruiz2024same', 'ruiz2024samea']);
    expect(works.every((w) => w.metadataReview === undefined && w.keySource === 'researchbase')).toBe(true);
    expect(a.workId).not.toBe(b.workId);
  });

  it('files the paper into a chosen project folder', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const p = await core.createProject({ workspaceId: ws, name: 'Thesis', description: '', visibility: 'private' });
    const folder = core.getSnapshot().collections.find((c) => c.projectId === p)!;
    const { workId } = await core.importPdf(pdf(), 'p.pdf', { projectId: p, collectionId: folder.id });
    expect(core.getSnapshot().works.find((w) => w.work.id === workId)).toMatchObject({ projectIds: [p], collectionIds: [folder.id] });
  });
  it('imports in parts: the stored file equals the original, and a duplicate sent in parts is recognised', async () => {
    const bytes = syntheticPdf(Array.from({ length: 30 }, (_, i) => [`Page ${i}`, 'x'.repeat(200)]), { title: 'Chunked' });
    const send = async (b: Uint8Array, name: string, part: number) => {
      const id = core.importBegin(name, b.byteLength);
      for (let at = 0; at < b.byteLength; at += part) core.importChunk(id, b.subarray(at, Math.min(b.byteLength, at + part)));
      return core.importEnd(id);
    };
    const a = await send(bytes, 'chunked.pdf', 1500);
    expect(a.duplicate).toBe(false);
    const v = core.getSnapshot().works.find((w) => w.work.id === a.workId)!.versions[0]!;
    expect(v.fileAvailable).toBe(true);
    expect(Buffer.from((await core.readVersion(v.version.id)).bytes)).toEqual(Buffer.from(bytes));
    expect(await send(bytes, 'again.pdf', 4000)).toEqual({ workId: a.workId, duplicate: true });
    expect(fs.readdirSync(path.join(path.join(t.dir, 'workspaces', core.getSnapshot().workspaces[0]!.id), 'files', 'incoming'))).toEqual([]);
  });

  it('refuses parts that are not a PDF, too long, incomplete or for an import that is not open, and leaves no partial file', async () => {
    const bytes = syntheticPdf(Array.from({ length: 10 }, (_, i) => [`Page ${i}`, 'y'.repeat(200)]));
    expect(bytes.byteLength).toBeGreaterThan(2000);
    const incoming = () => fs.readdirSync(path.join(path.join(t.dir, 'workspaces', core.getSnapshot().workspaces[0]!.id), 'files', 'incoming'));
    expect(() => core.importBegin('a.pdf', 0)).toThrow(RefusedError);
    expect(() => core.importBegin('a.pdf', 513 * 1024 * 1024)).toThrow(/512 MB/);
    expect(() => core.importBegin('a.pdf', 10, { projectId: null, collectionId: 'c' })).toThrow(RefusedError);
    let id = core.importBegin('notes.pdf', 2000);
    expect(() => core.importChunk(id, new TextEncoder().encode('hello'.repeat(400)))).toThrow(/not a PDF/);
    expect(() => core.importChunk(id, bytes)).toThrow(/no longer open/);
    id = core.importBegin('a.pdf', bytes.byteLength);
    expect(() => core.importChunk(id, bytes.subarray(0, 100))).toThrow(/first kilobyte/);
    id = core.importBegin('a.pdf', 1100);
    core.importChunk(id, bytes.subarray(0, 1100));
    expect(() => core.importChunk(id, bytes.subarray(1100, 1200))).toThrow(/longer than announced/);
    id = core.importBegin('a.pdf', bytes.byteLength);
    core.importChunk(id, bytes.subarray(0, 1100));
    await expect(core.importEnd(id)).rejects.toThrow(/incomplete/);
    await expect(core.importEnd('0193a000-0000-7000-8000-000000000000')).rejects.toThrow(/no longer open/);
    const ids = [1, 2, 3, 4].map(() => core.importBegin('a.pdf', 5000));
    expect(() => core.importBegin('a.pdf', 5000)).toThrow(/Four imports/);
    for (const x of ids) core.importAbort(x);
    expect(incoming()).toEqual([]);
    expect(core.getSnapshot().works).toEqual([]);
  });

  it('removes the partial file of an import that a closed session left behind', async () => {
    const id = core.importBegin('a.pdf', 5000);
    core.importChunk(id, syntheticPdf(Array.from({ length: 10 }, (_, i) => [`Page ${i}`, 'z'.repeat(200)])).subarray(0, 1024));
    const dir = path.join(path.join(t.dir, 'workspaces', core.getSnapshot().workspaces[0]!.id), 'files', 'incoming');
    // A crash leaves the file; closing normally removes it.
    fs.copyFileSync(path.join(dir, fs.readdirSync(dir)[0]!), path.join(dir, 'left-by-crash.tmp'));
    core.close();
    expect(fs.readdirSync(dir)).toEqual(['left-by-crash.tmp']);
    core = await LocalCore.open({ dataDir: t.dir, now: clock });
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe('LocalCore: library', () => {
  it('creates projects with a default folder, nested folders, and files papers into them', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    await expect(core.createProject({ workspaceId: ws, name: 'Shared', description: '', visibility: 'group' })).rejects.toBeInstanceOf(UnavailableError);
    const p = await core.createProject({ workspaceId: ws, name: '  Reading group ', description: 'd', visibility: 'private' });
    const s = core.getSnapshot();
    expect(s.projects[0]).toMatchObject({ id: p, name: 'Reading group', visibility: 'private', aiPolicy: 'cloud-confirm' });
    const root = s.collections.find((c) => c.projectId === p)!;
    const sub = await core.createCollection(p, root.id, 'Week 1');
    const { workId } = await core.importPdf(pdf(), 'x.pdf');
    await core.addToProject([workId], p, sub);
    await core.addToProject([workId], p, sub);
    expect(core.getSnapshot().memberships).toHaveLength(1);
    await core.removeFromCollection([workId], p);
    expect(core.getSnapshot().memberships).toHaveLength(0);
  });

  it('refuses group workspaces, shared visibility and folders of another project', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    await expect(core.createProject({ workspaceId: 'group-ws', name: 'x', description: '', visibility: 'group' })).rejects.toBeInstanceOf(UnavailableError);
    const a = await core.createProject({ workspaceId: ws, name: 'A', description: '', visibility: 'private' });
    const b = await core.createProject({ workspaceId: ws, name: 'B', description: '', visibility: 'private' });
    await expect(core.updateProject(a, { visibility: 'group' })).rejects.toBeInstanceOf(UnavailableError);
    const bFolder = core.getSnapshot().collections.find((c) => c.projectId === b)!;
    await expect(core.createCollection(a, bFolder.id, 'x')).rejects.toBeInstanceOf(RefusedError);
    const { workId } = await core.importPdf(pdf(), 'x.pdf');
    await expect(core.addToProject([workId], a, bFolder.id)).rejects.toBeInstanceOf(RefusedError);
  });

  it('renames, moves and deletes folders, keeping every paper in the project, and keeps the changes after a restart (REQ-WS-01, TC-LIB-02)', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const p = await core.createProject({ workspaceId: ws, name: 'P', description: '', visibility: 'private' });
    const q = await core.createProject({ workspaceId: ws, name: 'Q', description: '', visibility: 'private' });
    const root = core.getSnapshot().collections.find((c) => c.projectId === p)!.id;
    const qRoot = core.getSnapshot().collections.find((c) => c.projectId === q)!.id;
    const a = await core.createCollection(p, root, 'A');
    const b = await core.createCollection(p, a, 'B');
    const w1 = (await core.importPdf(pdf('One'), 'one.pdf')).workId;
    const w2 = (await core.importPdf(pdf('Two'), 'two.pdf')).workId;
    await core.addToProject([w1], p, b);
    await core.addToProject([w2], p, a);
    await core.addToProject([w2], p, b);
    await core.renameCollection(a, '  Methods ');
    await expect(core.renameCollection(a, '   ')).rejects.toBeInstanceOf(RefusedError);
    await expect(core.renameCollection('nope', 'x')).rejects.toBeInstanceOf(RefusedError);
    // Into itself, below itself or into another project: refused, nothing changed.
    await expect(core.moveCollection(a, b)).rejects.toThrow(/inside it/);
    await expect(core.moveCollection(a, a)).rejects.toBeInstanceOf(RefusedError);
    await expect(core.moveCollection(a, qRoot)).rejects.toThrow(/within its project/);
    await core.moveCollection(b, root);
    expect(core.getSnapshot().collections.find((c) => c.id === b)!.parentId).toBe(root);
    await core.moveCollection(b, a);
    core.close();
    core = await LocalCore.open({ dataDir: t.dir, now: clock });
    expect(core.getSnapshot().collections.find((c) => c.id === a)).toMatchObject({ name: 'Methods', parentId: root });
    expect(core.getSnapshot().collections.find((c) => c.id === b)!.parentId).toBe(a);
    // Deleting A deletes B too; w1 (only in B) and w2 (in A and B) end up once each in the folder above.
    await core.deleteCollection(a);
    const s = core.getSnapshot();
    expect(s.collections.filter((c) => c.projectId === p).map((c) => c.id)).toEqual([root]);
    expect(s.memberships.filter((m) => m.projectId === p).map((m) => [m.workId, m.collectionId]).sort()).toEqual([[w1, root], [w2, root]].sort());
    expect(s.works.map((w) => w.work.id).sort()).toEqual([w1, w2].sort());
    await expect(core.deleteCollection(a)).rejects.toBeInstanceOf(RefusedError);
  });

  it('deletes a project and its folders, and keeps its papers in the library and its ideas unlinked (TC-LIB-02)', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const p = await core.createProject({ workspaceId: ws, name: 'P', description: '', visibility: 'private' });
    const keep = await core.createProject({ workspaceId: ws, name: 'Keep', description: '', visibility: 'private' });
    const root = core.getSnapshot().collections.find((c) => c.projectId === p)!.id;
    await core.createCollection(p, root, 'Sub');
    const { workId } = await core.importPdf(pdf(), 'x.pdf');
    await core.addToProject([workId], p, root);
    await core.addToProject([workId], keep, null);
    await core.deleteProject(p);
    const s = core.getSnapshot();
    expect(s.projects.map((x) => x.id)).toEqual([keep]);
    expect(s.collections.every((c) => c.projectId === keep)).toBe(true);
    expect(s.memberships.map((m) => m.projectId)).toEqual([keep]);
    expect(s.works.map((w) => w.work.id)).toEqual([workId]);
    expect(s.works[0]!.projectIds).toEqual([keep]);
    await expect(core.deleteProject(p)).rejects.toBeInstanceOf(RefusedError);
  });

  it('saves searches as dynamic collections of this person, refuses bad ones and keeps them after a restart (REQ-WS-05)', async () => {
    const filter = { text: 'graphs', yearFrom: 2020, yearTo: null, venue: '', author: '', tagId: '', status: 'unread' as const, file: '' as const, importedFrom: '' as const, projectId: '' };
    const id = await core.saveSearch({ name: ' Unread graphs ', filter });
    await expect(core.saveSearch({ name: 'Everything', filter: { ...filter, text: '', yearFrom: null, status: '' } })).rejects.toThrow(/whole library/);
    await expect(core.saveSearch({ name: '', filter })).rejects.toBeInstanceOf(RefusedError);
    await expect(core.saveSearch({ name: 'x', filter: { ...filter, yearFrom: 2030, yearTo: 2020 } })).rejects.toBeInstanceOf(RefusedError);
    core.close();
    core = await LocalCore.open({ dataDir: t.dir, now: clock });
    expect(core.getSnapshot().savedSearches).toEqual([{ id, ownerId: core.getSnapshot().me.id, name: 'Unread graphs', filter, createdAt: expect.any(String) }]);
    await core.deleteSavedSearch(id);
    expect(core.getSnapshot().savedSearches).toEqual([]);
    await expect(core.deleteSavedSearch(id)).rejects.toBeInstanceOf(RefusedError);
  });

  it('tags papers, reusing tags case-insensitively', async () => {
    const { workId } = await core.importPdf(pdf(), 'x.pdf');
    await core.setTags([workId], ['Graphs', ' theory ']);
    await core.setTags([workId], ['graphs']);
    const s = core.getSnapshot();
    expect(s.tags.map((x) => x.name).sort()).toEqual(['Graphs', 'theory']);
    expect(s.works[0]!.work.tags).toHaveLength(2);
  });

  it('edits details, keeps the old citation key as an alias and validates input', async () => {
    const { workId } = await core.importPdf(pdf(), 'x.pdf');
    await core.updateWork(workId, { citationKey: 'first2024key' });
    // Changing only the key does not count as checking the details.
    expect(core.getSnapshot().works[0]!.work.metadataReview).toBe('file-name');
    await core.updateWork(workId, { title: 'Real title', citationKey: 'doe2026graphs', year: 2024, doi: 'https://doi.org/10.5555/synthetic', arxiv: 'arXiv:2507.01234v2', authors: [{ given: ' Jo ', family: ' Doe ' }, { given: '', family: '' }], status: 'preprint', entryType: 'article' });
    const w = core.getSnapshot().works[0]!.work;
    expect(w).toMatchObject({ title: 'Real title', citationKey: 'doe2026graphs', keySource: 'user', year: 2024, doi: '10.5555/synthetic', arxiv: '2507.01234', authors: [{ given: 'Jo', family: 'Doe' }], status: 'preprint', entryType: 'article' });
    expect(w.metadataReview).toBeUndefined();
    expect(w.keyAliases).toEqual(['first2024key']);
    await core.updateWork(workId, { year: null });
    expect(core.getSnapshot().works[0]!.work.year).toBeNull();
    await expect(core.updateWork(workId, { doi: '10.12/x' })).rejects.toBeInstanceOf(RefusedError);
    await expect(core.updateWork(workId, { arxiv: 'not-an-id' })).rejects.toBeInstanceOf(RefusedError);
    await expect(core.updateWork(workId, { citationKey: 'bad key{' })).rejects.toBeInstanceOf(RefusedError);
    await expect(core.updateWork(workId, { year: 1.5 })).rejects.toBeInstanceOf(RefusedError);
    await expect(core.updateWork('nope', { title: 'x' })).rejects.toBeInstanceOf(RefusedError);
  });

  it('moves papers to Trash and restores them, with search following', async () => {
    const { workId } = await core.importPdf(pdf(), 'Quantum annealing notes.pdf');
    const versionId = core.getSnapshot().works[0]!.versions[0]!.version.id;
    await core.trashWorks([workId]);
    expect(core.getSnapshot().works).toHaveLength(0);
    expect(core.trashedWorks().map((w) => w.id)).toEqual([workId]);
    expect(core.search('quantum')).toEqual([]);
    await expect(core.readVersion(versionId)).rejects.toThrow(/Trash/);
    await core.restoreFromTrash(workId);
    expect(core.getSnapshot().works).toHaveLength(1);
    expect(core.search('quantum').map((h) => h.workId)).toEqual([workId]);
    await expect(core.restoreFromTrash(workId)).rejects.toBeInstanceOf(RefusedError);
  });

  it('merges duplicates: memberships, versions, keys, notes and reading state move to the kept paper, and restoring undoes it (review M1-03)', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const p = await core.createProject({ workspaceId: ws, name: 'P', description: '', visibility: 'private' });
    const a = await core.importPdf(pdf('A'), 'a.pdf');
    const b = await core.importPdf(pdf('B'), 'b.pdf', { projectId: p, collectionId: null });
    await core.updateWork(a.workId, { citationKey: 'keep2024' });
    await core.updateWork(b.workId, { citationKey: 'dup2024' });
    const vb = core.getSnapshot().works.find((w) => w.work.id === b.workId)!.versions[0]!.version.id;
    const anchor = { versionId: vb, pieceId: 'page-1', quote: 'synthetic', prefix: '', suffix: '', start: 0, end: 9, page: 1 };
    const note = await core.addAnnotation({ workId: b.workId, anchor, category: 'claim', body: 'on B', audience: { kind: 'private' } });
    await core.setReadingStatus([b.workId], 'reading');
    const nug = await core.saveNugget({ workId: b.workId, kind: 'claim', text: 't', quote: 'q', pieceId: 'page-1', checked: false });
    const before = core.getSnapshot();

    core.focusWorks([a.workId, b.workId]);
    await core.mergeDuplicates(a.workId, b.workId);
    let s = core.getSnapshot();
    expect(s.works.map((w) => w.work.id)).toEqual([a.workId]);
    expect(s.works[0]!.versions).toHaveLength(2);
    expect(s.works[0]!.projectIds).toEqual([p]);
    expect(s.works[0]!.work.keyAliases).toEqual(['dup2024']);
    // Nothing of the merged paper disappears from view.
    expect(s.annotations.map((x) => [x.id, x.workId])).toEqual([[note, a.workId]]);
    expect(s.works[0]!.reader?.status).toBe('reading');
    expect(s.nuggets.map((x) => [x.id, x.workId])).toEqual([[nug, a.workId]]);

    await core.restoreFromTrash(b.workId);
    s = core.getSnapshot();
    const wa = s.works.find((w) => w.work.id === a.workId)!;
    const wb = s.works.find((w) => w.work.id === b.workId)!;
    expect(wa.versions).toHaveLength(1);
    expect(wb.versions.map((v) => v.version.id)).toEqual([vb]);
    expect(wa.work.keyAliases).toEqual([]);
    expect(wa.projectIds).toEqual([]);
    expect(wb.projectIds).toEqual([p]);
    expect(s.annotations.map((x) => x.workId)).toEqual([b.workId]);
    expect(wb.reader?.status).toBe('reading');
    expect(wa.reader).toBeNull();
    expect(s.nuggets.map((x) => x.workId)).toEqual([b.workId]);
    expect(s.works.map((w) => w.work)).toEqual(before.works.map((w) => w.work));
    await expect(core.mergeDuplicates(a.workId, a.workId)).rejects.toBeInstanceOf(RefusedError);
  });

  it('undoing a merge takes back annotations made meanwhile on the moved file (review M2-12)', async () => {
    const a = await core.importPdf(pdf('A'), 'a.pdf');
    const b = await core.importPdf(pdf('B'), 'b.pdf');
    const vb = core.getSnapshot().works.find((w) => w.work.id === b.workId)!.versions[0]!.version.id;
    const va = core.getSnapshot().works.find((w) => w.work.id === a.workId)!.versions[0]!.version.id;
    await core.mergeDuplicates(a.workId, b.workId);
    core.focusWorks([a.workId, b.workId]);
    const anchor = (versionId: string) => ({ versionId, pieceId: 'page-1', quote: 'synthetic', prefix: '', suffix: '', start: 0, end: 9, page: 1 });
    const onMoved = await core.addAnnotation({ workId: a.workId, anchor: anchor(vb), category: 'claim', body: 'made after the merge', audience: { kind: 'private' } });
    const onKept = await core.addAnnotation({ workId: a.workId, anchor: anchor(va), category: 'claim', body: 'on the kept file', audience: { kind: 'private' } });
    await core.restoreFromTrash(b.workId);
    const where = Object.fromEntries(core.getSnapshot().annotations.map((x) => [x.id, x.workId]));
    expect(where).toEqual({ [onMoved]: b.workId, [onKept]: a.workId });
  });

  it('a refused command leaves no notice behind; Trash restores only papers (review M2-08)', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const pageId = await core.saveWikiPage({ workspaceId: ws, title: 'Gone', body: 'x', tags: [], parentId: null, audience: { kind: 'private' } });
    await core.deleteWikiPage(pageId);
    const notices = core.getSnapshot().notices.length;
    await expect(core.restoreFromTrash(pageId)).rejects.toThrow(/not in Trash/);
    await core.createProject({ workspaceId: ws, name: 'Any command', description: '', visibility: 'private' });
    expect(core.getSnapshot().notices.map((n) => n.text)).not.toContain('Restored from Trash.');
    expect(core.getSnapshot().notices.length).toBeLessThanOrEqual(notices + 1);
    expect(core.getSnapshot().wikiPages.map((w) => w.id)).not.toContain(pageId);
  });

  it('marks reading status on many papers in one command without reading every reader record each time (review M2-02)', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) ids.push((await core.importPdf(pdf(`P${i}`), `p${i}.pdf`)).workId);
    await core.setReadingStatus(ids.slice(0, 10), 'reading');
    await core.setReadingStatus([...ids, ids[0]!], 'read');
    const st = core.getSnapshot().works.map((w) => w.reader?.status);
    expect(st.filter((s) => s === 'read')).toHaveLength(30);
    // One reader record per paper, also for the repeated one.
    core.close();
    core = await LocalCore.open({ dataDir: t.dir, now: clock });
    expect(core.getSnapshot().works.every((w) => w.reader?.status === 'read')).toBe(true);
  });

  it('keeps when a paper was read, for each paper and over a restart (REQ-RDR-09)', async () => {
    const { workId } = await core.importPdf(pdf(), 'x.pdf');
    const other = await core.importPdf(pdf('Another one'), 'y.pdf');
    const of = (id: string) => core.getSnapshot().works.find((w) => w.work.id === id)!.reader?.history?.map((e) => ('to' in e ? `${e.did} ${e.to}` : e.did));
    await core.setMode(workId, 'pass1');
    await core.setPieceState(workId, 'piece-0001', 'read');
    await core.setReadingStatus([workId, other.workId], 'read');
    await core.setReadingStatus([workId], 'read');
    const all = ['mode pass1', 'status reading', 'read', 'status read'];
    expect([of(workId), of(other.workId)]).toEqual([all, ['status read']]);
    core.close();
    core = await LocalCore.open({ dataDir: t.dir, now: clock });
    expect([of(workId), of(other.workId)]).toEqual([all, ['status read']]);
  });

  it('a repeated paper in one call cannot wedge the core (review M1-06)', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const p = await core.createProject({ workspaceId: ws, name: 'P', description: '', visibility: 'private' });
    const { workId } = await core.importPdf(pdf(), 'x.pdf');
    const deltas: unknown[] = [];
    core.onDelta((d) => deltas.push(d));
    await core.addToProject([workId, workId], p, null);
    expect(core.getSnapshot().memberships).toHaveLength(1);
    await core.setReadingStatus([workId], 'read');
    expect(core.getSnapshot().works[0]!.reader?.status).toBe('read');
    expect(deltas).toHaveLength(2);
  });

  it('two imports of the same bytes finishing together give one paper and one duplicate (review M3-05)', async () => {
    const bytes = pdf('Imported twice at once');
    const start = () => { const id = core.importBegin('same.pdf', bytes.byteLength); core.importChunk(id, bytes); return core.importEnd(id); };
    const [a, b] = await Promise.all([start(), start()]);
    expect(a.workId).toBe(b.workId);
    expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
    expect(core.getSnapshot().works).toHaveLength(1);
    expect(fs.readdirSync(path.join(t.dir, 'workspaces', core.getSnapshot().workspaces[0]!.id, 'files', 'incoming'))).toEqual([]);
  });

  it('refuses an import whose destination went while the file was stored, and keeps no orphaned file (review M3-04, M3-05)', async () => {
    const projectId = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'Destination', description: '', visibility: 'private' });
    const bytes = pdf('Destination goes away');
    const id = core.importBegin('gone.pdf', bytes.byteLength, { projectId, collectionId: null });
    core.importChunk(id, bytes);
    const ending = core.importEnd(id);
    // No command removes a project yet; the record is removed directly, while the file is being stored.
    (core as unknown as { personal: { records: { remove: (id: string) => boolean } } }).personal.records.remove(projectId);
    await expect(ending).rejects.toBeInstanceOf(RefusedError);
    expect(core.getSnapshot().works).toHaveLength(0);
    const files = (core as unknown as { personal: { files: { present: () => Set<string> } } }).personal.files;
    expect(files.present()).toEqual(new Set());
  });

  for (const refusedFirst of [true, false]) {
    it(`a refused import and an identical valid one finishing together leave the valid paper with its file (review M4-07, ${refusedFirst ? 'refused' : 'valid'} one first)`, async () => {
      const projectId = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'Destination', description: '', visibility: 'private' });
      const bytes = pdf('Refused and accepted at once');
      const begin = (dest?: { projectId: string; collectionId: null }) => { const id = core.importBegin('same.pdf', bytes.byteLength, dest); core.importChunk(id, bytes); return id; };
      const refusedId = begin({ projectId, collectionId: null });
      const validId = begin();
      const [refused, valid] = refusedFirst ? [core.importEnd(refusedId), core.importEnd(validId)] : (() => { const v = core.importEnd(validId); return [core.importEnd(refusedId), v]; })();
      (core as unknown as { personal: { records: { remove: (id: string) => boolean } } }).personal.records.remove(projectId);
      const [r, v] = await Promise.allSettled([refused, valid]);
      expect(r.status).toBe('rejected');
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(RefusedError);
      expect(v.status).toBe('fulfilled');
      const snap = core.getSnapshot();
      expect(snap.works).toHaveLength(1);
      expect(snap.works[0]!.versions[0]!.fileAvailable).toBe(true);
      const read = await core.readVersion(snap.works[0]!.versions[0]!.version.id);
      expect(Buffer.from(read.bytes).equals(Buffer.from(bytes))).toBe(true);
    });
  }

  it('removes the file when two identical imports are both refused (review M5-10)', async () => {
    const projectId = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'Gone', description: '', visibility: 'private' });
    const bytes = pdf('Refused twice');
    const begin = () => { const id = core.importBegin('same.pdf', bytes.byteLength, { projectId, collectionId: null }); core.importChunk(id, bytes); return id; };
    const files = (core as unknown as { personal: { files: { present: () => Set<string>; storeSealed: (...a: unknown[]) => Promise<unknown> } } }).personal.files;
    // The upload that reaches the store second is held there until the other has been refused: that one then cannot
    // remove the file (the held one counts), and the held one finds it stored (created: false). The uploads seal off
    // the event loop, so either may come second: the test waits for whichever is not held.
    const storeSealed = files.storeSealed.bind(files);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let calls = 0;
    files.storeSealed = async (...a: unknown[]) => { if (++calls === 2) await gate; return storeSealed(...a); };
    const outcomes = [begin(), begin()].map((id) => core.importEnd(id).then(() => 'imported', (e: unknown) => e));
    (core as unknown as { personal: { records: { remove: (id: string) => boolean } } }).personal.records.remove(projectId);
    expect(await Promise.race(outcomes)).toBeInstanceOf(RefusedError);
    expect(calls).toBe(2);
    expect(files.present().size).toBe(1);
    release();
    for (const o of await Promise.all(outcomes)) expect(o).toBeInstanceOf(RefusedError);
    expect(files.present().size).toBe(0);
  });

  it('leaves the search index alone for tags and reading state, and rewrites it for new details (review M4-09)', async () => {
    const { workId } = await core.importPdf(pdf('Indexed once'), 'indexed.pdf');
    await core.whenTextReady();
    const db = (core as unknown as { personal: { db: DatabaseSync } }).personal.db;
    const segments = () => db.prepare('select count(*) n, max(id) top from work_fts_data').get() as { n: number; top: number };
    const before = segments();
    await core.setTags([workId], ['graphs', 'spectral']);
    await core.setReadingStatus([workId], 'read');
    expect(segments()).toEqual(before);
    await core.updateWork(workId, { title: 'Indexed once, renamed' });
    expect(segments()).not.toEqual(before);
    expect(core.search('renamed').map((h) => h.workId)).toEqual([workId]);
  });

  it('re-importing a file whose only copy is in Trash creates a paper; a live copy is a duplicate (review M1-11)', async () => {
    const a = await core.importPdf(pdf('same'), 'a.pdf');
    await core.trashWorks([a.workId]);
    const b = await core.importPdf(pdf('same'), 'a.pdf');
    expect(b.duplicate).toBe(false);
    const c = await core.importPdf(pdf('same'), 'a again.pdf');
    expect(c).toEqual({ workId: b.workId, duplicate: true });
  });
});

describe('LocalCore: search over your notes (REQ-LIB-06, TC-LIB-06)', () => {
  const ids = (q: string) => core.searchIds(q);
  const anchorOn = (workId: string) => {
    const v = core.getSnapshot().works.find((w) => w.work.id === workId)!.versions[0]!.version.id;
    return { versionId: v, pieceId: 'page-1', quote: 'synthetic', prefix: '', suffix: '', start: 0, end: 9, page: 1 };
  };

  it('finds a paper by the words of an annotation, a reading note or the writing in its reading state', async () => {
    const a = await core.importPdf(pdf('First'), 'First.pdf');
    const b = await core.importPdf(pdf('Second'), 'Second.pdf');
    const c = await core.importPdf(pdf('Third'), 'Third.pdf');
    await core.addAnnotation({ workId: a.workId, anchor: anchorOn(a.workId), category: 'question', body: 'Is the eigengap assumption realistic?', audience: { kind: 'private' } });
    await core.saveNugget({ workId: b.workId, kind: 'idea', text: 'Try a quasilinear relaxation', quote: '', pieceId: 'page-1', checked: false });
    await core.updatePass1(c.workId, { fiveCs: { category: { text: 'A benchmark of hypergraph tools', checked: true }, context: { text: '', checked: false }, correctness: { text: '', checked: false }, contributions: { text: '', checked: false }, clarity: { text: '', checked: false } } });
    expect(ids('eigengap')).toEqual([a.workId]);
    expect(ids('quasilinear')).toEqual([b.workId]);
    expect(ids('hypergraph')).toEqual([c.workId]);
    const hit = core.searchSnippets('eigengap', [a.workId])[0]!;
    expect(hit.snippet).toMatch(/^Your notes: .*\uE000eigengap\uE001/);
    // Accents and prefixes as for papers.
    expect(ids('eigen')).toEqual([a.workId]);
  });

  it('follows edits, removals, Trash and merges of notes and papers', async () => {
    const a = await core.importPdf(pdf('Keep'), 'Keep.pdf');
    const b = await core.importPdf(pdf('Merge'), 'Merge.pdf');
    const note = await core.addAnnotation({ workId: b.workId, anchor: anchorOn(b.workId), category: 'note', body: 'mentions zeolites', audience: { kind: 'private' } });
    expect(ids('zeolites')).toEqual([b.workId]);
    await core.updateAnnotation(note, { body: 'mentions perovskites' });
    expect(ids('zeolites')).toEqual([]);
    expect(ids('perovskites')).toEqual([b.workId]);
    await core.trashWorks([b.workId]);
    expect(ids('perovskites')).toEqual([]);
    await core.restoreFromTrash(b.workId);
    expect(ids('perovskites')).toEqual([b.workId]);
    await core.mergeDuplicates(a.workId, b.workId);
    expect(ids('perovskites')).toEqual([a.workId]);
    await core.deleteAnnotation(note);
    expect(ids('perovskites')).toEqual([]);
  });

  it('lists papers found by their details and text first, and keeps room for papers found only by notes', async () => {
    const many: string[] = [];
    for (let i = 0; i < 12; i++) many.push((await core.importPdf(pdf(`Spectral ${i}`), `Spectral paper ${i}.pdf`)).workId);
    const noted = await core.importPdf(pdf('Plain'), 'Plain.pdf');
    await core.saveNugget({ workId: noted.workId, kind: 'claim', text: 'spectral methods would help here', quote: '', pieceId: 'page-1', checked: false });
    const found = core.searchIds('spectral', 8);
    expect(found).toHaveLength(8);
    expect(found.at(-1)).toBe(noted.workId);
    expect(found.slice(0, 7).every((id) => many.includes(id))).toBe(true);
  });

  it('fills the results with papers found only by notes when details and text find fewer (measured on 10,000 papers)', async () => {
    const noted: string[] = [];
    for (let i = 0; i < 10; i++) {
      const { workId } = await core.importPdf(pdf(`Plain ${i}`), `Plain ${i}.pdf`);
      await core.saveNugget({ workId, kind: 'claim', text: `idea about solitons number ${i}`, quote: '', pieceId: 'page-1', checked: false });
      noted.push(workId);
    }
    // At most 8 asked: all 8 come from notes, not a quarter of them.
    const found = core.searchIds('solitons', 8);
    expect(found).toHaveLength(8);
    expect(found.every((id) => noted.includes(id))).toBe(true);
    expect(new Set(core.searchIds('solitons', 50))).toEqual(new Set(noted));
    for (const h of core.searchSnippets('solitons', found)) expect(h.snippet).toMatch(/^Your notes: .*\uE000solitons\uE001/);
  });
});

describe('LocalCore: search', () => {
  it('finds papers by title words, prefix and accents, and never passes FTS syntax through', async () => {
    const { workId } = await core.importPdf(pdf(), 'Théorie des graphes spectraux.pdf');
    await core.importPdf(pdf('other'), 'Unrelated.pdf');
    expect(core.search('theorie graph').map((h) => h.workId)).toEqual([workId]);
    expect(core.search('spectr')[0]!.snippet).toContain('\uE000');
    // Brackets in a title are text, not a match (review M2-12).
    const br = await core.importPdf(pdf('brackets'), 'Results [12] on matroids.pdf');
    const hit = core.search('matroids').find((h) => h.workId === br.workId)!;
    expect(hit.snippet).toContain('[12]');
    expect(hit.snippet).toContain('\uE000matroids\uE001');
    expect(core.search('"unbalanced OR NEAR(')).toEqual([]);
    expect(core.search('   ')).toEqual([]);
    expect(ftsQuery('a "b" c')).toBe('"a" "b" "c"*');
  });

  it('ranks without snippets, then builds snippets for the papers asked for only (review M3-02)', async () => {
    const a = await core.importPdf(pdf(), 'Spectral graph theory.pdf');
    const b = await core.importPdf(pdf('two'), 'Spectral clustering.pdf');
    const c = await core.importPdf(pdf('three'), 'Lattice codes.pdf');
    const ids = core.searchIds('spectral');
    expect(new Set(ids)).toEqual(new Set([a.workId, b.workId]));
    expect(ids).toEqual(core.search('spectral', 200).map((h) => h.workId));
    // Snippets in the order asked, for the papers asked, with the matches marked; a paper the search did not find
    // gets its title, an unknown or trashed one nothing.
    await core.trashWorks([b.workId]);
    const s = core.searchSnippets('spectral', [a.workId, c.workId, b.workId, 'no-such-paper']);
    expect(s.map((h) => h.workId)).toEqual([a.workId, c.workId]);
    expect(s[0]!.snippet).toContain('\uE000Spectral\uE001');
    expect(s[1]!.snippet).toBe('Lattice codes');
    expect(core.searchIds('spectral')).toEqual([a.workId]);
    // Papers in Trash keep their index rows but never take a place in the limit (review M3-01).
    const more = [];
    for (let i = 0; i < 4; i++) more.push((await core.importPdf(pdf(`spectral ${i}`), `Spectral topic ${i}.pdf`)).workId);
    await core.trashWorks(more);
    expect(core.searchIds('spectral', 1)).toEqual([a.workId]);
    expect(core.search('spectral', 1).map((h) => h.workId)).toEqual([a.workId]);
    await core.restoreFromTrash(more[0]!);
    expect(new Set(core.searchIds('spectral'))).toEqual(new Set([a.workId, more[0]]));
    expect(core.searchSnippets('', [a.workId])[0]!.snippet).toBe('Spectral graph theory');
    expect(core.searchIds('   ')).toEqual([]);
  });
});

describe('LocalCore: reading and annotations', () => {
  it('keeps private reader state per paper', async () => {
    const { workId } = await core.importPdf(pdf(), 'x.pdf');
    await core.setMode(workId, 'pass1');
    await core.updatePass1(workId, { decision: 'later' });
    await core.setPieceState(workId, 'p1', 'read');
    const r = core.getSnapshot().works[0]!.reader!;
    expect(r).toMatchObject({ mode: 'pass1', status: 'later', pieces: { p1: 'read' }, lastPiece: 'p1' });
    await core.setReadingStatus([workId], 'read');
    expect(core.getSnapshot().works[0]!.reader!.status).toBe('read');
  });

  it('stores private annotations anchored to a version of the same paper', async () => {
    const a = await core.importPdf(pdf('A'), 'a.pdf');
    const b = await core.importPdf(pdf('B'), 'b.pdf');
    const va = core.getSnapshot().works.find((w) => w.work.id === a.workId)!.versions[0]!.version.id;
    const anchor = { versionId: va, pieceId: 'page-1', quote: 'synthetic', prefix: 'A ', suffix: ' document', start: 12, end: 21, page: 1 };
    const id = await core.addAnnotation({ workId: a.workId, anchor, category: 'claim', body: 'note', audience: { kind: 'private' } });
    await core.updateAnnotation(id, { body: 'edited', category: 'evidence' });
    // Only the annotations of papers open in the reader are in the projection (TC-PERF-02).
    expect(core.getSnapshot().annotations).toHaveLength(0);
    let mirror = core.getSnapshot();
    core.onDelta((d) => { mirror = applyDelta(mirror, d); });
    core.focusWorks([a.workId]);
    expect(mirror.annotations.map((x) => x.id)).toEqual([id]);
    expect(core.getSnapshot().annotations[0]).toMatchObject({ id, body: 'edited', category: 'evidence', audience: { kind: 'private' } });
    await expect(core.addAnnotation({ workId: b.workId, anchor, category: 'claim', body: '', audience: { kind: 'private' } })).rejects.toThrow(/another paper/);
    await expect(core.addAnnotation({ workId: a.workId, anchor, category: 'claim', body: '', audience: { kind: 'project', projectId: 'p' } })).rejects.toBeInstanceOf(UnavailableError);
    await core.deleteAnnotation(id);
    expect(core.getSnapshot().annotations).toHaveLength(0);
    const again = await core.addAnnotation({ workId: a.workId, anchor, category: 'claim', body: 'kept', audience: { kind: 'private' } });
    expect(mirror.annotations.map((x) => x.id)).toEqual([again]);
    core.focusWorks([b.workId]);
    expect(mirror.annotations).toEqual([]);
    expect(core.getSnapshot().annotations).toEqual([]);
    core.focusWorks([a.workId]);
    expect(core.getSnapshot().annotations.map((x) => x.body)).toEqual(['kept']);
  });
});

describe('LocalCore: knowledge', () => {
  it('saves wiki pages with history and renames links in other pages', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const a = await core.saveWikiPage({ title: 'Spectral methods', body: 'v1', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: ws });
    await core.saveWikiPage({ id: a, title: 'Spectral methods', body: 'v2', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: ws });
    const b = await core.saveWikiPage({ title: 'Index', body: 'See [[Spectral methods]].', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: ws });
    await core.renameWikiPage(a, 'Spectral graph methods');
    const pages = core.getSnapshot().wikiPages;
    expect(pages.find((p) => p.id === a)).toMatchObject({ title: 'Spectral graph methods', body: 'v2' });
    // Earlier bodies are not in the projection; they are read on demand (review M1-07).
    expect(pages.find((p) => p.id === a)!.history.map((h) => h.body)).toEqual(['']);
    expect(core.readWikiRevision(a, 0)).toBe('v1');
    expect(() => core.readWikiRevision(a, 1)).toThrow(RefusedError);
    expect(pages.find((p) => p.id === b)!.body).toContain('[[Spectral graph methods]]');
    await expect(core.saveWikiPage({ title: 'x', body: '', tags: [], parentId: null, audience: { kind: 'project', projectId: 'p' }, workspaceId: ws })).rejects.toBeInstanceOf(UnavailableError);
    await core.deleteWikiPage(b);
    expect(core.getSnapshot().wikiPages).toHaveLength(1);
  });

  it('a page has a title links can hold, once, and a place that is no circle; deleting it moves the pages below up (REQ-WIKI-02, 03)', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const save = (title: string, parentId: string | null = null, o: { id?: string; body?: string } = {}) => core.saveWikiPage({ title, body: o.body ?? '', tags: [], parentId, audience: { kind: 'private' }, workspaceId: ws, ...(o.id ? { id: o.id } : {}) });
    const find = (id: string) => core.getSnapshot().wikiPages.find((p) => p.id === id)!;
    const a = await save('Caches');
    const b = await save('Eviction', a, { body: 'Of [[caches]], see [[Eviction]] and `[[Caches]]`.' });
    const c = await save('LRU', b);
    await expect(save('caches')).rejects.toThrow('already exists');
    await expect(save('a | b')).rejects.toBeInstanceOf(RefusedError);
    await expect(core.renameWikiPage(b, 'CACHES')).rejects.toThrow('already exists');
    for (const [id, title, to] of [[a, 'Caches', c], [a, 'Caches', a], [b, 'Eviction', 'no-such-page']] as const) await expect(save(title, to, { id })).rejects.toBeInstanceOf(RefusedError);
    expect([find(a).parentId, find(b).parentId, find(c).parentId]).toEqual([null, a, b]);
    await core.renameWikiPage(b, 'Eviction policies');
    expect(find(b).body).toBe('Of [[caches]], see [[Eviction policies]] and `[[Caches]]`.');
    // Renamed again by its own title in other letters.
    await core.renameWikiPage(a, 'CACHES');
    expect(find(b)).toMatchObject({ title: 'Eviction policies', body: 'Of [[CACHES]], see [[Eviction policies]] and `[[Caches]]`.' });
    await core.deleteWikiPage(b);
    expect(find(c).parentId).toBe(a);
    await core.deleteWikiPage(a);
    expect(find(c).parentId).toBeNull();
  });

  describe('a page that is written for a while (review M37)', () => {
    let at: number;
    const PAGE = { title: 'P', tags: [], parentId: null, audience: { kind: 'private' as const } };
    const ws = () => core.getSnapshot().workspaces[0]!.id;
    const find = (id: string) => core.getSnapshot().wikiPages.find((p) => p.id === id);
    const bodies = (id: string) => find(id)!.history.map((_, i) => core.readWikiRevision(id, i));
    beforeEach(async () => {
      core.close();
      at = Date.UTC(2026, 11, 19, 9);
      core = await LocalCore.open({ dataDir: t.dir, now: () => new Date(at).toISOString() });
    });

    it('is one version for each stretch of writing, not for each save', async () => {
      const id = await core.saveWikiPage({ ...PAGE, workspaceId: ws(), body: 'start' });
      const write = (body: string, minutes: number, goesOn = true) => { at += minutes * 60_000; return core.saveWikiPage({ ...PAGE, id, workspaceId: ws(), body, goesOn }); };
      await write('a', 1);
      await write('ab', 1);
      await write('abc', 9);
      expect(bodies(id)).toEqual(['start']);
      // After a rest what stood there is kept.
      await write('next day', 11);
      expect(bodies(id)).toEqual(['start', 'abc']);
      for (let i = 1; i <= 8; i++) await write(`on and on ${i}`, 8);
      // Also within an hour of writing without a rest.
      expect(bodies(id)).toEqual(['start', 'abc', 'on and on 7']);
      // A save that replaces the page keeps what was there.
      await write('restored', 1, false);
      expect(bodies(id).at(-1)).toBe('on and on 8');
    });

    it('is never written over a change from elsewhere, and not brought into being again once it is gone', async () => {
      const id = await core.saveWikiPage({ ...PAGE, workspaceId: ws(), body: 'start' });
      await core.saveWikiPage({ ...PAGE, id, workspaceId: ws(), body: 'start and a figure', was: 'start' });
      await expect(core.saveWikiPage({ ...PAGE, id, workspaceId: ws(), body: 'mine', was: 'start', goesOn: true })).rejects.toThrow('changed in another place');
      expect(find(id)!.body).toBe('start and a figure');
      // The same text twice is no conflict.
      await core.saveWikiPage({ ...PAGE, id, workspaceId: ws(), body: 'start and a figure', was: 'start' });
      await core.deleteWikiPage(id);
      await expect(core.saveWikiPage({ ...PAGE, id, workspaceId: ws(), body: 'mine' })).rejects.toThrow('not there any more');
      expect(core.getSnapshot().wikiPages).toEqual([]);
    });

    it('keeps fifty versions, fewer of a very long page, and always the last', async () => {
      const id = await core.saveWikiPage({ ...PAGE, workspaceId: ws(), body: '0' });
      for (let i = 1; i <= 52; i++) await core.saveWikiPage({ ...PAGE, id, workspaceId: ws(), body: String(i) });
      expect([bodies(id).length, bodies(id)[0]]).toEqual([50, '2']);
      for (const c of ['a', 'b', 'c', 'd']) await core.saveWikiPage({ ...PAGE, id, workspaceId: ws(), body: c.repeat(900_000) });
      expect(bodies(id).map((b) => b[0])).toEqual(['b', 'c']);
    });

    it('can be had back after it was deleted, or goes for good with its versions (review M37-10)', async () => {
      const id = await core.saveWikiPage({ ...PAGE, workspaceId: ws(), body: 'zyxfirst' });
      await core.saveWikiPage({ ...PAGE, id, workspaceId: ws(), body: 'zyxsecond' });
      await expect(core.restoreWikiPage(id)).rejects.toThrow('not among the deleted ones');
      await expect(core.eraseWikiPage(id)).rejects.toThrow('not among the deleted ones');
      await core.deleteWikiPage(id);
      expect(core.getSnapshot().deletedPages).toEqual([{ id, title: 'P', at: expect.any(String) }]);
      // Only pages: another record that was deleted is none.
      const idea = await core.saveIdea({ title: 'I' });
      await core.deleteIdea(idea);
      await expect(core.eraseWikiPage(idea)).rejects.toThrow('not among the deleted ones');
      const other = await core.saveWikiPage({ ...PAGE, title: 'p', workspaceId: ws(), body: '' });
      await expect(core.restoreWikiPage(id)).rejects.toThrow('Another page is called “P” by now.');
      await core.renameWikiPage(other, 'Q');
      await core.restoreWikiPage(id);
      expect([find(id)!.body, bodies(id), core.getSnapshot().deletedPages]).toEqual(['zyxsecond', ['zyxfirst'], []]);
      await core.deleteWikiPage(id);
      await core.eraseWikiPage(id);
      expect(core.getSnapshot().deletedPages).toEqual([]);
      const dir = path.join(t.dir, 'workspaces', ws());
      for (const f of fs.readdirSync(dir).filter((x) => x.startsWith('workspace.db'))) expect([f, fs.readFileSync(path.join(dir, f)).includes('zyx')]).toEqual([f, false]);
    });
  });

  it('what names a merged paper leads to the kept one, also after another merge, and back after the undo (review M37-03)', async () => {
    const ids: string[] = [];
    for (const x of ['A', 'B', 'C']) ids.push((await core.importPdf(pdf(x), `${x}.pdf`)).workId);
    const [a, b, c] = ids as [string, string, string];
    expect(core.getSnapshot().mergedPapers).toEqual([]);
    await core.mergeDuplicates(b, a);
    await core.mergeDuplicates(c, b);
    expect(core.getSnapshot().mergedPapers).toEqual(expect.arrayContaining([{ from: a, to: c }, { from: b, to: c }]));
    expect(core.writtenRecords(null).mergedPapers).toContainEqual({ from: a, to: c });
    await core.restoreFromTrash(b);
    expect(core.getSnapshot().mergedPapers).toEqual([{ from: a, to: b }]);
  });

  it('two of the first pass’s words saved at the same moment are both kept (review M37-13)', async () => {
    const { workId } = await core.importPdf(pdf(), 'x.pdf');
    await Promise.all([
      core.updatePass1(workId, { fiveCs: { context: { text: 'one', checked: false } } }),
      core.updatePass1(workId, { fiveCs: { clarity: { text: 'two', checked: true } }, considered: { overt: 'three' } }),
      core.updatePass1(workId, { considered: { covert: 'four' } }),
    ]);
    expect(core.getSnapshot().works[0]!.reader!.pass1).toMatchObject({ fiveCs: { context: { text: 'one' }, clarity: { text: 'two' }, category: { text: '' } }, considered: { overt: 'three', covert: 'four', audience: '' } });
  });

  it('refuses ideas and problems without a title and folders of another project (review M1-16)', async () => {
    await expect(core.saveIdea({ status: 'proposed' } as never)).rejects.toBeInstanceOf(RefusedError);
    await expect(core.saveProblem({ whyItMatters: 'x' } as never)).rejects.toBeInstanceOf(RefusedError);
    const idea = await core.saveIdea({ title: 'Kept title' });
    await core.saveIdea({ id: idea, status: 'exploring' } as never);
    expect(core.getSnapshot().ideas.find((i) => i.id === idea)).toMatchObject({ title: 'Kept title', status: 'exploring' });
    await expect(core.saveIdea({ id: 'missing', title: 'x' })).rejects.toBeInstanceOf(RefusedError);
    const ws = core.getSnapshot().workspaces[0]!.id;
    const a = await core.createProject({ workspaceId: ws, name: 'A', description: '', visibility: 'private' });
    const b = await core.createProject({ workspaceId: ws, name: 'B', description: '', visibility: 'private' });
    const folderOfB = core.getSnapshot().collections.find((c) => c.projectId === b)!.id;
    await expect(core.importPdf(pdf(), 'x.pdf', { projectId: a, collectionId: folderOfB })).rejects.toThrow(/another project/);
    await expect(core.importPdf(pdf(), 'x.pdf', { projectId: null, collectionId: folderOfB })).rejects.toBeInstanceOf(RefusedError);
    expect(core.getSnapshot().works).toHaveLength(0);
    // Nothing was written for the refused imports.
    const files = path.join(t.dir, 'workspaces', ws, 'files');
    const written = fs.existsSync(files) ? (fs.readdirSync(files, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(files, f)).isFile()) : [];
    expect(written).toEqual([]);
  });

  it('promotes an open problem to an idea and keeps the link', async () => {
    const { workId } = await core.importPdf(pdf(), 'x.pdf');
    const pr = await core.saveProblem({ title: 'Unclear bound', whyItMatters: 'It limits scaling', workId });
    const idea = await core.promoteProblem(pr);
    await core.setIdeaField(idea, 'hypothesis', 'A tighter bound holds');
    await core.setIdeaStatus(idea, 'exploring');
    const s = core.getSnapshot();
    expect(s.problems[0]!.status).toBe('promoted');
    expect(s.ideas[0]).toMatchObject({ fromProblemId: pr, linkedWorkIds: [workId], status: 'exploring', fields: { problem: 'Unclear bound', motivation: 'It limits scaling', hypothesis: 'A tighter bound holds' } });
    const n = await core.saveNugget({ workId, kind: 'claim', text: 't', quote: 'q', pieceId: 'p1', checked: false } as never);
    expect(core.getSnapshot().nuggets.map((x) => x.id)).toEqual([n]);
  });
});

describe('LocalCore: deltas', () => {
  it('publishes deltas that keep a renderer copy equal to the projection', async () => {
    let held = core.getSnapshot();
    const deltas: ProjectionDelta[] = [];
    core.onDelta((d) => { deltas.push(d); held = applyDelta(held, d); });
    const ws = held.workspaces[0]!.id;
    const p = await core.createProject({ workspaceId: ws, name: 'P', description: '', visibility: 'private' });
    const { workId } = await core.importPdf(pdf(), 'x.pdf', { projectId: p, collectionId: null });
    await core.setTags([workId], ['t']);
    await core.trashWorks([workId]);
    await core.restoreFromTrash(workId);
    await core.updateSettings({ theme: 'dark' });
    expect(deltas.length).toBe(6);
    expect(JSON.parse(JSON.stringify(held))).toEqual(JSON.parse(JSON.stringify(core.getSnapshot())));
  });

  it('publishes nothing and changes nothing when a command is refused', async () => {
    const deltas: ProjectionDelta[] = [];
    core.onDelta((d) => deltas.push(d));
    const before = core.getSnapshot();
    await expect(core.updateWork('missing', { title: 'x' })).rejects.toThrow();
    expect(deltas).toHaveLength(0);
    expect(core.getSnapshot()).toBe(before);
  });
});

describe('LocalCore: backup', () => {
  it('writes a consistent database copy, the files and a manifest with hashes', async () => {
    const { workId } = await core.importPdf(pdf(), 'x.pdf');
    const r = await core.runBackup();
    const manifest = JSON.parse(fs.readFileSync(path.join(r.dir, 'manifest.json'), 'utf8')) as { entries: { path: string; sha256: string }[]; ownerId: string; schema: { workspace: number; app: number }; application: string };
    expect(r.files).toBe(1);
    expect(manifest.entries.map((e) => e.path).sort()).toEqual(['app.db', `files/${core.getSnapshot().works[0]!.versions[0]!.version.fileHash}`, 'workspace.db']);
    // Identity, schema versions and the application version are recorded (review M1-10).
    expect(manifest.ownerId).toBe(core.getSnapshot().me.id);
    expect(manifest.schema.workspace).toBeGreaterThan(0);
    expect(manifest.schema.app).toBeGreaterThan(0);
    expect(manifest.application).toBe('unknown');
    const copy = new DatabaseSync(path.join(r.dir, 'workspace.db'), { readOnly: true });
    expect(copy.prepare('select id from record where id = ?').get(workId)).toEqual({ id: workId });
    expect((copy.prepare('pragma integrity_check').get() as { integrity_check: string }).integrity_check).toBe('ok');
    copy.close();
    expect(core.getSnapshot().settings.backup.lastBackup).not.toBeNull();
  });
});

describe('LocalCore: the cached projection (review M1-07)', () => {
  it('after many commands, including refused ones, equals the projection of a freshly opened core, and the deltas rebuild it', async () => {
    const start = core.getSnapshot();
    let mirror = start;
    core.onDelta((d) => { mirror = applyDelta(mirror, d); });
    const ws = start.workspaces[0]!.id;
    const p = await core.createProject({ workspaceId: ws, name: 'P', description: '', visibility: 'private' });
    const a = await core.importPdf(pdf('A'), 'a.pdf', { projectId: p, collectionId: null });
    const b = await core.importPdf(pdf('B'), 'b.pdf');
    await core.updateWork(a.workId, { title: 'Alpha', year: 2020, authors: [{ given: 'Ana', family: 'Ruiz' }] });
    await expect(core.updateWork(b.workId, { doi: 'not a doi' })).rejects.toBeInstanceOf(RefusedError);
    await core.setTags([a.workId, b.workId], ['x', 'y']);
    await core.setReadingStatus([b.workId], 'reading');
    await core.addToProject([b.workId, b.workId], p, null);
    await core.saveIdea({ title: 'Idea' });
    const page = await core.saveWikiPage({ title: 'W', body: 'one', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: ws });
    await core.saveWikiPage({ id: page, title: 'W', body: 'two', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: ws });
    await core.mergeDuplicates(a.workId, b.workId);
    await expect(core.restoreFromTrash(a.workId)).rejects.toBeInstanceOf(RefusedError);
    await core.restoreFromTrash(b.workId);
    await core.trashWorks([a.workId]);
    const strip = (s: typeof start) => JSON.parse(JSON.stringify({ ...s, rev: 0, notices: [], sync: { ...s.sync, deviceFreeMb: 0 }, device: null, me: null, personas: [] }));
    const cached = core.getSnapshot();
    expect(strip(mirror)).toEqual(strip(cached));
    core.close();
    core = await LocalCore.open({ dataDir: t.dir, now: clock });
    expect(strip(core.getSnapshot())).toEqual(strip(cached));
  });
});

describe('LocalCore: recovery of the library folder (review M1-10)', () => {
  it('opens the existing library again, with its owner, when app.db is missing', async () => {
    const s = core.getSnapshot();
    const ws = s.workspaces[0]!.id;
    const p = await core.createProject({ workspaceId: ws, name: 'Kept', description: '', visibility: 'private' });
    const { workId } = await core.importPdf(pdf(), 'Paper.pdf');
    core.close();
    for (const f of fs.readdirSync(t.dir)) if (f.startsWith('app.db')) fs.rmSync(path.join(t.dir, f));
    core = await LocalCore.open({ dataDir: t.dir, now: clock });
    const s2 = core.getSnapshot();
    expect(s2.workspaces[0]!.id).toBe(ws);
    expect(s2.me.id).toBe(s.me.id);
    expect(s2.works.map((w) => w.work.id)).toEqual([workId]);
    expect(s2.projects.map((x) => x.id)).toEqual([p]);
    expect(s2.notices.map((n) => n.text).join(' ')).toMatch(/opened again from its folder/);
  });

  it('says so when app.db is missing and the earlier library cannot be chosen (review M2-07)', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    core.close();
    for (const f of fs.readdirSync(t.dir)) if (f.startsWith('app.db')) fs.rmSync(path.join(t.dir, f));
    // A second folder makes the choice ambiguous; an unreadable one is counted too.
    fs.mkdirSync(path.join(t.dir, 'workspaces', 'unreadable'), { recursive: true });
    fs.writeFileSync(path.join(t.dir, 'workspaces', 'unreadable', 'workspace.db'), 'not a database');
    core = await LocalCore.open({ dataDir: t.dir, now: clock });
    const s = core.getSnapshot();
    expect(s.workspaces[0]!.id).not.toBe(ws);
    expect(s.notices.map((n) => n.text).join(' ')).toMatch(/new, empty library was started.*2 library folders were found/);
    core.close();
    // Only the unreadable folder: not opened, and reported.
    const t2 = tempDir();
    try {
      fs.mkdirSync(path.join(t2.dir, 'workspaces', 'x'), { recursive: true });
      fs.writeFileSync(path.join(t2.dir, 'workspaces', 'x', 'workspace.db'), 'not a database');
      core = await LocalCore.open({ dataDir: t2.dir, now: clock });
      expect(core.getSnapshot().notices.map((n) => n.text).join(' ')).toMatch(/could not be read/);
      core.close();
    } finally { t2.cleanup(); }
    core = await LocalCore.open({ dataDir: t.dir, now: clock });
  });

  it('reports other library folders without opening or changing them', async () => {
    const other = path.join(t.dir, 'workspaces', 'other-library');
    fs.mkdirSync(other, { recursive: true });
    const db = new DatabaseSync(path.join(other, 'workspace.db'));
    db.exec("create table meta(key text primary key, value text not null) strict; insert into meta values ('owner', 'someone');");
    db.close();
    const before = fs.readFileSync(path.join(other, 'workspace.db'));
    core.close();
    core = await LocalCore.open({ dataDir: t.dir, now: clock });
    expect(core.getSnapshot().notices.map((n) => n.text).join(' ')).toMatch(/1 other library folder was found/);
    expect(fs.readFileSync(path.join(other, 'workspace.db')).equals(before)).toBe(true);
  });
});

describe('titleFromFileName', () => {
  it('derives a readable title', () => {
    expect(titleFromFileName('/x/y/My_Paper_v2.PDF')).toBe('My Paper v2');
    expect(titleFromFileName('C:\\x\\Windows_name.pdf')).toBe('Windows name');
    expect(titleFromFileName('.pdf')).toBe('Untitled PDF');
  });
});

describe('LocalCore: recent activity (REQ-WS-04, REQ-WS-06)', () => {
  const texts = () => core.getSnapshot().activity.map((e) => e.text);

  it('records what was done, names things as they are now, and holds no content', async () => {
    expect(core.getSnapshot().activity).toEqual([]);
    const projectId = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'Wetlands', description: '', visibility: 'private' });
    const { workId } = await core.importPdf(pdf(), 'Reed beds.pdf');
    await core.addToProject([workId], projectId, null);
    await core.setReadingStatus([workId], 'read');
    const v = core.getSnapshot().works.find((w) => w.work.id === workId)!.versions[0]!.version;
    await core.addAnnotation({ workId, anchor: { versionId: v.id, pieceId: 'page-1', quote: 'synthetic', prefix: '', suffix: '', start: 0, end: 9, page: 1 }, category: 'claim', body: 'a secret thought', audience: { kind: 'private' } });
    await core.saveIdea({ title: 'Floating sensors', projectId });
    expect(texts()).toEqual([
      'added the idea “Floating sensors” in Wetlands',
      'wrote a note on “Reed beds”',
      'marked “Reed beds” as Read',
      'added “Reed beds” to Wetlands',
      'imported “Reed beds”',
      'created the project “Wetlands”',
    ]);
    // Never the note's text.
    expect(JSON.stringify(core.getSnapshot().activity)).not.toContain('secret');
    // A renamed paper is named by its new title.
    await core.updateWork(workId, { title: 'Reed beds, revised' });
    expect(texts()).toContain('imported “Reed beds, revised”');
    // Trash and restore are recorded; the paper in Trash is still named.
    await core.trashWorks([workId]);
    expect(texts()[0]).toBe('moved “Reed beds, revised” to Trash');
    await core.restoreFromTrash(workId);
    expect(texts()[0]).toBe('restored “Reed beds, revised” from Trash');
    // Activity outlives the session.
    core.close();
    core = await LocalCore.open({ dataDir: t.dir, now: clock });
    expect(texts()[0]).toBe('restored “Reed beds, revised” from Trash');
  });

  it('records a bulk change as a bounded number of events, and a change that fails records none', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 60; i++) ids.push((await core.importPdf(pdf(`Paper ${i}`), `p${i}.pdf`)).workId);
    const before = core.getSnapshot().activity.length;
    await core.setReadingStatus(ids, 'later');
    expect(core.getSnapshot().activity.length - before).toBe(50);
    const n = core.getSnapshot().activity.length;
    await expect(core.addToProject(ids, 'no-such-project', null)).rejects.toThrow();
    expect(core.getSnapshot().activity.length).toBe(n);
  });

  it('keeps a quiet project\u2019s events in the snapshot after 201 others elsewhere (review M20-07)', async () => {
    const projectId = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'Quiet', description: '', visibility: 'private' });
    await core.saveIdea({ title: 'A slow idea', projectId });
    const ids: string[] = [];
    for (let i = 0; i < 60; i++) ids.push((await core.importPdf(pdf(`Busy ${i}`), `b${i}.pdf`)).workId);
    for (const status of ['later', 'read', 'reading'] as const) await core.setReadingStatus(ids, status);
    const snap = core.getSnapshot().activity;
    // The latest 200 are all elsewhere; the quiet project's two come after them.
    expect(snap).toHaveLength(202);
    expect(snap.slice(0, 200).every((e) => e.projectId !== projectId)).toBe(true);
    expect(snap.filter((e) => e.projectId === projectId).map((e) => e.text)).toEqual(['added the idea “A slow idea” in Quiet', 'created the project “Quiet”']);
  });
});
