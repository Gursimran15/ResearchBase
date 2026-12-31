import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_MIGRATIONS, migrate } from '../db/migrations';
import { openDatabase, type Db } from '../db/sqlite';
import { FolderGroups, type FolderGroupsHost } from './groups';
import { FolderError, nodeFolderFs, type FolderFailure } from './folderFs';
import { memoryKeys } from './testing/memoryKeys';
import { tempDirs } from './testing/groupKit';


/**
 * Conflicts of a record that had several heads (re-review R6-4c-01): a change refused as out of date, or merged under a
 * change still to be sent, is offered to its person and stays so until decided, whatever the record's heads do; only a
 * conflict found between heads is settled when they become one again.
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

async function two() {
  const shared = t.path('shared');
  fs.mkdirSync(shared, { recursive: true });
  const a = await computer('a');
  const b = await computer('b');
  const { workspaceId: ws } = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
  const code = await a.g.invite(ws, 'member');
  const asked = await b.g.join({ folder: shared, code, name: 'Grace' });
  const [request] = await a.g.requests(ws);
  await a.g.approve(ws, request!.id, asked.checkCode);
  for (let i = 0; i < 2; i++) { await a.g.exchange(); await b.g.exchange(); }
  expect(b.g.list().find((x) => x.workspaceId === ws)?.state).toBe('open');
  return { shared, a, b, ws };
}

type Computer = Awaited<ReturnType<typeof computer>>;
const shared = (c: Computer, ws: string) => c.g.workspace(ws)!.shared;
const pageOf = (c: Computer, ws: string, project: string, page: string) => shared(c, ws).view({ projectId: project }).find((x) => x.id === page) as { title?: string; text?: string } | undefined;
const offered = (c: Computer, ws: string) => c.g.workspace(ws)!.issues().conflicts;
const round = async (...cs: Computer[]) => { for (const c of cs) await c.g.exchange(); };

/** A page with two heads on both computers: A's change and B's, to different fields, written without seeing each other. */
async function splitPage() {
  const { a, b, ws } = await two();
  const project = await a.g.createProject(ws, 'Reading');
  for (let i = 0; i < 2; i++) await round(a, b);
  const page = shared(a, ws).change({ do: 'write-page', projectId: project, workId: null, title: 'Reading notes', text: 'What we read.', handout: false }) as string;
  for (let i = 0; i < 2; i++) await round(a, b);
  await split(a, b, ws, page, { title: ['Reading notes', 'Notes on reading'] }, { text: ['What we read.', 'What we read, in order.'] });
  for (const c of [a, b]) expect(pageOf(c, ws, project, page)).toMatchObject({ title: 'Notes on reading', text: 'What we read, in order.' });
  for (const c of [a, b]) expect(offered(c, ws)).toEqual([]);
  return { a, b, ws, project, page };
}

/** A and B each change a field of the page while B cannot read A's new packs: two heads, then both read everything. */
async function split(a: Computer, b: Computer, ws: string, page: string, byA: Record<string, [unknown, unknown]>, byB: Record<string, [unknown, unknown]>) {
  const before = new Set(fs.readdirSync(path.join(a.g.list().find((x) => x.workspaceId === ws)!.folder!, 'ops'), { recursive: true }).map(String));
  b.refuse.unread = (rel) => rel.startsWith('ops/') && !before.has(rel.slice(4).split('/').join(path.sep));
  const change = (c: Computer, f: Record<string, [unknown, unknown]>) => shared(c, ws).change({ do: 'edit', id: page, patch: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v[1]])), seen: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v[0]])) });
  change(a, byA);
  await a.g.exchange();
  change(b, byB);
  await b.g.exchange();
  b.refuse.unread = () => false;
  for (let i = 0; i < 2; i++) await round(a, b);
}

describe('a conflict of a record that had several heads (R6-4c-01)', () => {
  it('a change refused as out of date, after the heads were joined by another\u2019s change, is offered and stays until decided', async () => {
    const { a, b, ws, project, page } = await splitPage();
    // Apart, both on the text; A's joins the two heads and reaches the folder first, and B's computer sees it before writing.
    shared(a, ws).change({ do: 'edit', id: page, patch: { text: 'Ada: start with caches.' }, seen: { text: 'What we read, in order.' } });
    shared(b, ws).change({ do: 'edit', id: page, patch: { text: 'Grace: start with margins.' }, seen: { text: 'What we read, in order.' } });
    await a.g.exchange();
    await b.g.exchange();
    for (const c of [a, b]) expect(pageOf(c, ws, project, page)?.text).toBe('Ada: start with caches.');
    expect(offered(b, ws)).toEqual([expect.objectContaining({ recordId: page, field: 'text', mine: 'Grace: start with margins.', theirs: 'Ada: start with caches.' })]);
    for (let i = 0; i < 2; i++) await round(a, b);
    expect(offered(b, ws)).toHaveLength(1);
    expect(offered(a, ws)).toEqual([]);
  });

  it('on a look that only takes in, a change merged under one still to be sent is offered and stays until decided', async () => {
    const { a, b, ws, project, page } = await splitPage();
    shared(a, ws).change({ do: 'edit', id: page, patch: { text: 'Ada: start with caches.' }, seen: { text: 'What we read, in order.' } });
    await a.g.exchange();
    // B wrote less than five minutes ago: its look takes in A's change and keeps its own to send later.
    shared(b, ws).change({ do: 'edit', id: page, patch: { text: 'Grace: start with margins.' }, seen: { text: 'What we read, in order.' } });
    await b.g.look();
    const seen = { b: offered(b, ws).map((x) => [x.field, x.mine, x.theirs]), text: pageOf(b, ws, project, page)?.text };
    for (let i = 0; i < 2; i++) await round(a, b);
    const texts = [a, b].map((c) => pageOf(c, ws, project, page)?.text);
    expect(texts[0]).toBe(texts[1]);
    // Whoever's text is not shown is offered theirs, and it stays until decided.
    const loser = texts[0] === 'Ada: start with caches.' ? b : a;
    const mine = loser === b ? 'Grace: start with margins.' : 'Ada: start with caches.';
    expect({ seen, offered: offered(loser, ws).map((x) => [x.field, x.mine]) }).toMatchObject({ offered: [['text', mine]] });
    expect(offered(loser === b ? a : b, ws)).toEqual([]);
  });

  it('a change refused as out of date stays offered while others\u2019 changes split the record and join it again', async () => {
    const { a, b, ws, project, page } = await splitPage();
    shared(a, ws).change({ do: 'edit', id: page, patch: { text: 'Ada: start with caches.' }, seen: { text: 'What we read, in order.' } });
    shared(b, ws).change({ do: 'edit', id: page, patch: { text: 'Grace: start with margins.' }, seen: { text: 'What we read, in order.' } });
    await a.g.exchange();
    await b.g.exchange();
    expect(offered(b, ws)).toHaveLength(1);
    // Split again, by both changing the title apart: a conflict between heads, offered to whoever's title is not shown.
    await split(a, b, ws, page, { title: ['Notes on reading', 'Reading, week one'] }, { title: ['Notes on reading', 'Reading, first week'] });
    const fields = () => [a, b].flatMap((c) => offered(c, ws).map((x) => x.field)).sort();
    expect(fields()).toEqual(['text', 'title']);
    // The next change of the title, by the person whose title is shown, joins the heads: the other's conflict is settled
    // by that alone (their own change would settle it anyway), and B's refused text stays B's to decide.
    const winner = offered(a, ws).some((x) => x.field === 'title') ? b : a;
    const shown = pageOf(winner, ws, project, page)!.title;
    shared(winner, ws).change({ do: 'edit', id: page, patch: { title: 'Reading, week two' }, seen: { title: shown } });
    for (let i = 0; i < 2; i++) await round(a, b);
    expect(pageOf(b, ws, project, page)).toMatchObject({ title: 'Reading, week two', text: 'Ada: start with caches.' });
    expect(fields()).toEqual(['text']);
    expect(offered(b, ws)).toEqual([expect.objectContaining({ field: 'text', mine: 'Grace: start with margins.' })]);
  });
});
