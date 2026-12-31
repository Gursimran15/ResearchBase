import fs from 'node:fs';
import path from 'node:path';
import type { Work } from '@researchbase/domain/types';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_MIGRATIONS, migrate } from '../db/migrations';
import { openDatabase, type Db } from '../db/sqlite';
import { FolderGroups, type FolderGroupsHost } from './groups';
import { FolderError, nodeFolderFs, type FolderFailure } from './folderFs';
import { memoryKeys } from './testing/memoryKeys';
import { tempDirs } from './testing/groupKit';


/**
 * The group's work through a shared folder (RUN6 goal §5, acceptance C-6, M5): what was tested only through a group's
 * server, now between computers that share nothing but a folder. Folders inside a project, ideas, reading sessions,
 * discussions and their comments, each written on one computer and read, changed or refused on the others.
 */
const t = tempDirs();
const closing: (() => void)[] = [];
afterEach(() => {
  for (const c of closing.splice(0)) c();
  t.cleanup();
});

/** One computer whose shared folder refuses writes while `refuse.now` is set. */
async function computer(tag: string, again?: { keys: FolderGroupsHost['keys']; data: string }) {
  const data = again?.data ?? t.path(`data-${tag}`);
  const app: Db = openDatabase(path.join(data, 'app.db'));
  await migrate(app, APP_MIGRATIONS);
  const keys: FolderGroupsHost['keys'] = again?.keys ?? Object.assign(memoryKeys(), { available: async () => true, forget: async (): Promise<void> => undefined });
  const refuse: { now: FolderFailure | null; tried: number; unread: (rel: string) => boolean; as: FolderFailure } = { now: null, tried: 0, unread: () => false, as: 'placeholder' };
  const folderFs = (root: string) => {
    const real = nodeFolderFs(root);
    return { ...real, read: async (rel: string) => {
      // A file the provider has not brought to this computer yet (a placeholder), or one that cannot be read: read later.
      if (refuse.unread(rel)) throw new FolderError(refuse.as, rel, 'EIO');
      return real.read(rel);
    }, write: async (rel: string, bytes: Uint8Array, o?: { replace?: boolean }) => {
      if (refuse.now) { refuse.tried++; throw new FolderError(refuse.now, rel, refuse.now === 'full' ? 'ENOSPC' : 'EACCES'); }
      return real.write(rel, bytes, o);
    } };
  };
  const g = new FolderGroups(app, data, { keys, log: () => undefined, manual: true, folderFs });
  let open = true;
  const close = () => { if (open) { open = false; g.close(); app.close(); } };
  closing.push(close);
  await g.opened;
  return { g, refuse, keys, data, close };
}

async function three() {
  const shared = t.path('shared');
  fs.mkdirSync(shared, { recursive: true });
  const a = await computer('a');
  const b = await computer('b');
  const { workspaceId: ws } = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
  const code = await a.g.invite(ws, 'member');
  const asked = await b.g.join({ folder: shared, code, name: 'Grace' });
  const [request] = await a.g.requests(ws);
  await a.g.approve(ws, request!.id, asked.checkCode);
  const c = await computer('c');
  const readerCode = await a.g.invite(ws, 'reader');
  const askedC = await c.g.join({ folder: shared, code: readerCode, name: 'Lin' });
  const requestC = (await a.g.requests(ws)).find((r) => r.name === 'Lin');
  await a.g.approve(ws, requestC!.id, askedC.checkCode);
  for (let i = 0; i < 3; i++) await round(a, b, c);
  for (const x of [b, c]) expect(x.g.list().find((g) => g.workspaceId === ws)?.state).toBe('open');
  const project = await a.g.createProject(ws, 'Reading');
  for (let i = 0; i < 2; i++) await round(a, b, c);
  return { shared, a, b, c, ws, project };
}


type Computer = Awaited<ReturnType<typeof computer>>;
const round = async (...cs: Computer[]) => { for (const c of cs) await c.g.exchange(); };
const lib = (c: Computer, ws: string) => c.g.workspace(ws)!.library;
const shared = (c: Computer, ws: string) => c.g.workspace(ws)!.shared;
const paper = (id: string, title: string): Work => ({
  id, workspaceId: 'mine', entryType: 'article', title, authors: [{ given: 'Ada', family: 'Example' }], year: 2024, venue: 'Journal of Examples', abstract: 'Synthetic.', citationKey: `key-${id}`,
  keyAliases: [], keySource: 'researchbase', status: 'published', tags: ['mine-only'], addedAt: '2026-01-01T00:00:00Z', addedBy: 'me', importedFrom: 'bibtex', hasBody: false, citationCount: null, topics: [],
});
const idOf = (c: Computer, ws: string, name: string) => lib(c, ws).view().directory!.people.find((p) => p.name === name)!.id;

describe('the group\u2019s work through a shared folder (M5, C-6)', () => {
  it('folders inside a project: made, nested, filled, renamed and moved on one computer, the same on the others; a reader makes none', async () => {
    const { a, b, c, ws, project } = await three();
    lib(a, ws).change({ do: 'create-folder', projectId: project, parentId: null, name: 'Reading' });
    const reading = lib(a, ws).view().folders.find((f) => f.name === 'Reading')!.id;
    lib(a, ws).change({ do: 'create-folder', projectId: project, parentId: reading, name: 'Week one' });
    const week = lib(a, ws).view().folders.find((f) => f.name === 'Week one')!.id;
    lib(a, ws).add([paper('mine-1', 'Caches in the small')], project, week);
    for (let i = 0; i < 2; i++) await round(a, b, c);
    for (const x of [b, c]) {
      const v = lib(x, ws).view();
      expect(v.folders.map((f) => [f.name, f.parentId === null ? null : v.folders.find((p) => p.id === f.parentId)?.name]).sort()).toEqual([['Reading', null], ['Week one', 'Reading']]);
      expect(v.papers.find((p) => p.title === 'Caches in the small')?.places).toEqual([{ projectId: project, folderId: week }]);
    }
    // B, a member, renames the inner folder and moves it to the top; everyone sees it so.
    lib(b, ws).change({ do: 'rename-folder', folderId: week, name: 'Read next', seen: 'Week one' });
    lib(b, ws).change({ do: 'move-folder', folderId: week, parentId: null });
    for (let i = 0; i < 2; i++) await round(b, a, c);
    for (const x of [a, b, c]) expect(lib(x, ws).view().folders.map((f) => [f.name, f.parentId]).sort()).toEqual([['Read next', null], ['Reading', null]]);
    // A reader makes no folder, and nothing of theirs is sent.
    expect(() => lib(c, ws).change({ do: 'create-folder', projectId: project, parentId: null, name: 'Mine' })).toThrow(/You can read this project/);
    for (let i = 0; i < 2; i++) await round(c, a);
    expect(lib(a, ws).view().folders.map((f) => f.name)).not.toContain('Mine');
  });

  it('an idea in a project: written by a member, read with its fields by the others, commented on, changed; a reader writes none', async () => {
    const { a, b, c, ws, project } = await three();
    const idea = { status: 'exploring' as const, fields: { problem: 'Examples are scarce.', hypothesis: 'Two suffice.' }, workIds: [] };
    const id = shared(b, ws).change({ do: 'write-idea', projectId: project, title: 'Fewer examples', idea }) as string;
    for (let i = 0; i < 2; i++) await round(b, a, c);
    for (const x of [a, c]) {
      expect(shared(x, ws).view({ projectId: project }).find((s) => s.id === id)).toMatchObject({ kind: 'page', title: 'Fewer examples', authorId: idOf(x, ws, 'Grace'), idea: { status: 'exploring', fields: { problem: 'Examples are scarce.', hypothesis: 'Two suffice.' } } });
    }
    expect(() => shared(c, ws).change({ do: 'write-idea', projectId: project, title: 'Mine', idea })).toThrow(/role in this project \(viewer\)/);
    shared(a, ws).change({ do: 'comment', on: id, text: 'Which two?' });
    shared(b, ws).change({ do: 'edit', id, patch: { idea: { ...idea, status: 'active' } }, seen: { idea } });
    for (let i = 0; i < 2; i++) await round(a, b, c);
    const seenByC = shared(c, ws).view({ projectId: project }).find((s) => s.id === id) as { idea?: { status: string }; comments?: { text: string }[] } | undefined;
    expect(seenByC?.idea?.status).toBe('active');
    expect(JSON.stringify(shared(c, ws).view({ projectId: project }))).toContain('Which two?');
  });

  it('a reading session for a paper: planned by the owner with a presenter, read by the others in the overview; a reader plans none', async () => {
    const { a, b, c, ws, project } = await three();
    lib(a, ws).add([paper('mine-2', 'Margins of error')], project, null);
    for (let i = 0; i < 2; i++) await round(a, b, c);
    const workId = lib(a, ws).view().papers.find((p) => p.title === 'Margins of error')!.id;
    const grace = idOf(a, ws, 'Grace');
    const plan = { do: 'plan-session' as const, projectId: project, workId, date: '2027-01-15', presenterId: grace, handoutPageId: null, questions: ['What is measured?'] };
    shared(a, ws).change(plan);
    for (let i = 0; i < 2; i++) await round(a, b, c);
    for (const x of [b, c]) {
      expect(shared(x, ws).overview().sessions).toEqual([expect.objectContaining({ projectId: project, workId, date: '2027-01-15', presenterId: idOf(x, ws, 'Grace'), questions: ['What is measured?'] })]);
    }
    expect(() => shared(c, ws).change({ ...plan, date: '2027-02-01' })).toThrow(/role in this project \(viewer\)/);
  });

  it('a discussion and its comments: started by a member, answered by the owner, read by a reader, who answers nothing; only the author changes their words', async () => {
    const { a, b, c, ws, project } = await three();
    const id = shared(b, ws).change({ do: 'start-discussion', projectId: project, workId: null, title: 'Where to start?', text: 'Caches or margins?' }) as string;
    for (let i = 0; i < 2; i++) await round(b, a, c);
    const answer = shared(a, ws).change({ do: 'comment', on: id, text: 'Caches first.' }) as string;
    for (let i = 0; i < 2; i++) await round(a, b, c);
    const all = JSON.stringify(shared(c, ws).view({ projectId: project }));
    for (const words of ['Where to start?', 'Caches or margins?', 'Caches first.']) expect(all).toContain(words);
    expect(() => shared(c, ws).change({ do: 'comment', on: id, text: 'Me too' })).toThrow(/role in this project \(viewer\)/);
    // B cannot change A's words; A can.
    expect(() => shared(b, ws).change({ do: 'edit', id: answer, patch: { text: 'Margins first.' }, seen: { text: 'Caches first.' } })).toThrow(/Only the author can change/);
    shared(a, ws).change({ do: 'edit', id: answer, patch: { text: 'Caches first, then margins.' }, seen: { text: 'Caches first.' } });
    for (let i = 0; i < 2; i++) await round(a, b, c);
    for (const x of [b, c]) expect(JSON.stringify(shared(x, ws).view({ projectId: project }))).toContain('Caches first, then margins.');
  });
});
