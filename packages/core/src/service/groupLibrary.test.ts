import path from 'node:path';
import type { GroupDirectory } from '@researchbase/domain/groupLibrary';
import type { Membership, Role, Work } from '@researchbase/domain/types';
import { migrate, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { openDatabase, type Db } from '../db/sqlite';
import { RecordStore } from '../store/records';
import { tempDir } from '../testing';
import { isPublic } from '@researchbase/domain/ai/privacy';
import { ADD_MAX, GroupLibrary, GroupLibraryError } from './groupLibrary';

let t: ReturnType<typeof tempDir>;
let db: Db;
let records: RecordStore;
let directory: GroupDirectory | null;
let lib: GroupLibrary;

const project = (id: string, role: Role) => ({ id, name: `Project ${id}`, visibility: 'group' as const, ownerId: 'm-ada', role });
const paper = (over: Partial<Work> = {}): Work => ({
  id: 'mine', workspaceId: 'ws-p', entryType: 'article', title: 'On synthetic lattices', authors: [{ given: 'Ada', family: 'Example' }], year: 2024, venue: 'Journal of Examples',
  abstract: '', citationKey: 'example2024synthetic', keyAliases: [], keySource: 'researchbase', status: 'published', tags: ['private-tag'], addedAt: '2026-01-01T00:00:00Z', addedBy: 'me', importedFrom: 'bibtex', ...over,
} as Work);

beforeEach(async () => {
  t = tempDir();
  db = openDatabase(path.join(t.dir, 'w.db'));
  await migrate(db, WORKSPACE_MIGRATIONS);
  records = new RecordStore(db, { workspaceId: 'ws-g', deviceId: 'dev-1', synchronized: true });
  directory = { projects: [project('p1', 'researcher'), project('p2', 'contributor'), project('pv', 'viewer')], people: [{ id: 'm-ada', name: 'Ada', role: 'owner' }] };
  lib = new GroupLibrary(db, records, { workspaceId: 'ws-g', memberId: 'm-ben', directory: () => directory });
});
afterEach(() => { db.close(); t.cleanup(); });

const refused = (f: () => unknown, words: RegExp) => {
  const before = records.pendingOutbox().length;
  let e: unknown;
  try { f(); } catch (x) { e = x; }
  expect(e).toBeInstanceOf(GroupLibraryError);
  expect((e as Error).message).toMatch(words);
  expect(records.pendingOutbox().length).toBe(before);
};
const only = () => lib.view().papers[0]!;
/** A record as the server gave it, of any project. */
const pulled = (type: string, id: string, data: object) => records.applyRemote(type, id, data, { ownerId: 'm-ada', deleted: false, serverVersion: 1 });

describe('adding papers to a group', () => {
  it('copies the bibliographic details and nothing private, with one place, and queues both', () => {
    const n = lib.add([paper({ metadataReview: 'needed' } as unknown as Partial<Work>)], 'p1', null);
    const p = only();
    // Each personal paper with the group's paper it became: how its PDF is found for sharing (ADR 0063 §5).
    expect(n).toEqual({ added: 1, placed: 0, already: 0, pairs: [['mine', p.id]] });
    expect(p).toMatchObject({ title: 'On synthetic lattices', citationKey: 'example2024synthetic', places: [{ projectId: 'p1', folderId: null }], unsent: true });
    expect(p.id).not.toBe('mine');
    const kept = records.get<Work>(p.id)!.data;
    expect(kept.tags).toEqual([]);
    expect(kept.addedBy).toBe('m-ben');
    expect(JSON.stringify(kept)).not.toContain('private-tag');
    expect(kept).not.toHaveProperty('metadataReview');
    expect(records.pendingOutbox().map((x) => x.type)).toEqual(['work', 'membership']);
  });

  it('places a paper the group has already instead of copying it, however its identifier is written', () => {
    lib.add([paper({ doi: '10.1234/AbC' })], 'p1', null);
    const theirs = only().id;
    expect(lib.add([paper({ id: 'mine-2', doi: 'https://doi.org/10.1234/abc' })], 'p2', null)).toEqual({ added: 0, placed: 1, already: 0, pairs: [['mine-2', theirs]] });
    expect(lib.add([paper({ id: 'mine-3', doi: '10.1234/abc' })], 'p2', null)).toEqual({ added: 0, placed: 0, already: 1, pairs: [['mine-3', theirs]] });
    expect(lib.view().papers).toHaveLength(1);
    expect(only().places.map((x) => x.projectId).sort()).toEqual(['p1', 'p2']);
    lib.add([paper({ arxiv: '2507.01234v2' })], 'p1', null);
    expect(lib.add([paper({ arxiv: '2507.01234' })], 'p1', null)).toMatchObject({ already: 1 });
  });

  it('counts the same paper twice in one go once, and gives another paper another key', () => {
    expect(lib.add([paper({ doi: '10.1234/a' }), paper({ doi: '10.1234/a' }), paper({ doi: '10.1234/b' })], 'p1', null)).toMatchObject({ added: 2, placed: 0, already: 1, pairs: expect.any(Array) });
    expect(lib.view().papers.map((p) => p.citationKey).sort()).toEqual(['example2024synthetic', 'example2024synthetica']);
  });

  it('does not tell of a paper in a project this member does not read', () => {
    pulled('work', 'hidden', paper({ id: 'hidden', doi: '10.1234/hidden' }));
    pulled('membership', 'mh', { workId: 'hidden', projectId: 'p-secret', collectionId: null });
    expect(lib.view().papers).toEqual([]);
    expect(lib.add([paper({ doi: '10.1234/hidden' })], 'p1', null)).toEqual({ added: 1, placed: 0, already: 0, pairs: [['mine', expect.not.stringMatching(/^hidden$/)]] });
    refused(() => lib.edit('hidden', { title: 'x' }, { title: 'On synthetic lattices' }), /no longer here/);
    refused(() => lib.trash('hidden'), /no longer here/);
    refused(() => lib.file(['hidden'], 'p1', null), /no longer here/);
  });

  it('refuses a viewer, an unknown project, a folder of another project and too many, and changes nothing', () => {
    const f2 = lib.createFolder('p2', null, 'Two');
    refused(() => lib.add([paper()], 'pv', null), /read this project/);
    refused(() => lib.add([paper()], 'nope', null), /not shared with you/);
    refused(() => lib.add([paper()], 'p1', f2), /not in this project/);
    refused(() => lib.add(Array.from({ length: ADD_MAX + 1 }, () => paper()), 'p1', null), /at most/);
    directory = null;
    refused(() => lib.add([paper()], 'p1', null), /not shared with you/);
    expect(lib.view()).toMatchObject({ directory: null, papers: [], folders: [], trash: [] });
  });

  it('undoes everything when one paper of many fails', () => {
    const bad = { ...paper({ doi: '10.1234/z' }) } as Record<string, unknown>;
    bad.venue = 10n; // cannot be written as JSON
    expect(() => lib.add([paper(), bad as unknown as Work], 'p1', null)).toThrow();
    expect(lib.view().papers).toEqual([]);
    expect(records.pendingOutbox()).toEqual([]);
  });
});

describe('changing a group’s papers', () => {
  it('edits with the same checks as the personal library', () => {
    lib.add([paper()], 'p1', null);
    const { id } = only();
    lib.edit(id, { title: '  New title ', citationKey: 'other' }, { title: 'On synthetic lattices', citationKey: 'example2024synthetic' });
    expect(only()).toMatchObject({ title: 'New title', citationKey: 'other' });
    expect(records.get<Work>(id)!.data.keyAliases).toEqual(['example2024synthetic']);
    refused(() => lib.edit(id, { doi: 'nonsense' }, { doi: '' }), /DOI starts/);
    refused(() => lib.edit(id, { year: 20 }, { year: 2024 }), /year/);
  });

  it('M24-01: writes only what the person changed, and nothing over what someone else changed since they saw it', () => {
    lib.add([paper({ venue: 'NeurIPS' })], 'p1', null);
    const { id } = only();
    records.put('work', { ...records.get<Work>(id)!.data, venue: 'NeurIPS 2024' }, { id, ownerId: 'm-ada' });
    lib.edit(id, { title: 'Corrected' }, { title: 'On synthetic lattices' });
    expect(only()).toMatchObject({ title: 'Corrected', venue: 'NeurIPS 2024' });
    refused(() => lib.edit(id, { title: 'Again', venue: 'ICML' }, { title: 'Corrected', venue: 'NeurIPS' }), /\(journal, conference or publisher\)/);
    expect(only()).toMatchObject({ title: 'Corrected', venue: 'NeurIPS 2024' });
    // What both wrote alike is no disagreement; a detail there never was and an empty one are the same.
    lib.edit(id, { venue: 'NeurIPS 2024', doi: '10.1234/x' }, { venue: 'NeurIPS', doi: '' });
    expect(only().doi).toBe('10.1234/x');
    refused(() => lib.edit(id, { doi: '' }, { doi: '10.1234/y' }), /\(DOI\)/);
  });

  it('keeps one place per project when filed in another folder', () => {
    const f = lib.createFolder('p1', null, 'One');
    lib.add([paper()], 'p1', null);
    const { id } = only();
    lib.file([id], 'p1', f);
    lib.file([id], 'p2', null);
    expect(only().places).toEqual(expect.arrayContaining([{ projectId: 'p1', folderId: f }, { projectId: 'p2', folderId: null }]));
    expect(only().places).toHaveLength(2);
    const n = records.pendingOutbox().length;
    lib.file([id], 'p1', f);
    expect(records.pendingOutbox()).toHaveLength(n);
  });

  it('takes a paper out of one of two projects, and not out of its only one', () => {
    lib.add([paper()], 'p1', null);
    const { id } = only();
    refused(() => lib.takeOut(id, 'p1'), /in no other project/);
    refused(() => lib.takeOut(id, 'p2'), /not in that project/);
    lib.file([id], 'p2', null);
    lib.takeOut(id, 'p1');
    expect(only().places).toEqual([{ projectId: 'p2', folderId: null }]);
  });

  it('moves to Trash and restores where it was; a viewer may do neither', () => {
    lib.add([paper()], 'p1', null);
    const { id } = only();
    lib.trash(id);
    expect(lib.view()).toMatchObject({ papers: [], trash: [{ id, title: 'On synthetic lattices', canRestore: true }] });
    refused(() => lib.trash(id), /no longer here/);
    directory!.projects[0]!.role = 'viewer';
    expect(lib.view().trash[0]!.canRestore).toBe(false);
    refused(() => lib.restore(id), /read this project/);
    directory!.projects[0]!.role = 'researcher';
    lib.restore(id);
    expect(only().places).toEqual([{ projectId: 'p1', folderId: null }]);
    refused(() => lib.restore(id), /not in Trash/);
  });

  it('does not delete a paper that is also where this member may only read', () => {
    lib.add([paper()], 'p1', null);
    const { id } = only();
    pulled('membership', 'm-v', { workId: id, projectId: 'pv', collectionId: null });
    refused(() => lib.trash(id), /cannot change/);
    refused(() => lib.takeOut(id, 'pv'), /read this project/);
    // Editing needs one project where they may edit, as on the server.
    lib.edit(id, { title: 'Allowed' }, { title: 'On synthetic lattices' });
    expect(only().title).toBe('Allowed');
  });
});

describe('a group’s folders', () => {
  it('creates, renames and moves them, and refuses a circle, an empty name and another project', () => {
    const a = lib.createFolder('p1', null, ' A ');
    const b = lib.createFolder('p1', a, 'B');
    const other = lib.createFolder('p2', null, 'Other');
    lib.renameFolder(b, 'B2', 'B');
    refused(() => lib.renameFolder(b, 'B3', 'B'), /is “B2” now/);
    expect(lib.view().folders.find((f) => f.id === b)).toEqual({ id: b, projectId: 'p1', parentId: a, name: 'B2' });
    expect(lib.view().folders.find((f) => f.id === a)!.name).toBe('A');
    refused(() => lib.moveFolder(a, b), /into itself/);
    refused(() => lib.moveFolder(a, other), /within its project/);
    refused(() => lib.renameFolder(a, '  ', 'A'), /Name the folder/);
    refused(() => lib.createFolder('p1', other, 'X'), /not in this project/);
    refused(() => lib.createFolder('pv', null, 'X'), /read this project/);
    lib.moveFolder(b, null);
    expect(lib.view().folders.find((f) => f.id === b)!.parentId).toBeNull();
  });

  it('deletes a folder with those below it and files their papers above', () => {
    const a = lib.createFolder('p1', null, 'A');
    const b = lib.createFolder('p1', a, 'B');
    const c = lib.createFolder('p1', b, 'C');
    lib.add([paper()], 'p1', c);
    lib.deleteFolder(b);
    expect(lib.view().folders.map((f) => f.id)).toEqual([a]);
    expect(only().places).toEqual([{ projectId: 'p1', folderId: a }]);
    expect(records.listData<Membership>('membership')).toHaveLength(1);
    refused(() => lib.deleteFolder(b), /no longer here/);
  });
});

describe('two members give a paper a different status (M51-04)', () => {
  const at = '2026-12-20T09:00:00.000Z';
  const conflict = (mine: string, theirs: string) => db.prepare("insert into sync_conflict(record_id, field, base, mine, theirs, at) values ('w', 'status', '[\"unknown\"]', ?, ?, ?)").run(JSON.stringify([mine]), JSON.stringify([theirs]), at);
  beforeEach(() => {
    pulled('work', 'w', paper({ id: 'w', status: 'published', statusConfirmed: { status: 'published', at } }));
    pulled('membership', 'm', { workId: 'w', projectId: 'p1', collectionId: null });
  });

  it('nobody’s word opens the paper while one of them says that it is not public', () => {
    expect(isPublic(only())).toBe(true);
    conflict('unpublished', 'published');
    expect([only().status, isPublic(only())]).toEqual(['published', false]);
    db.prepare("update sync_conflict set resolved_at = ?").run(at);
    expect(isPublic(only())).toBe(true);
  });

  it('two ways of being public are no reason, and the person’s own later change decides', () => {
    conflict('preprint', 'published');
    expect(isPublic(only())).toBe(true);
    conflict('under-review', 'published');
    expect(isPublic(only())).toBe(false);
    lib.edit('w', { status: 'accepted' }, { status: 'published' });
    expect([only().status, isPublic(only())]).toEqual(['accepted', true]);
  });
});
