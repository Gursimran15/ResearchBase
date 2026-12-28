import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Collection, Id, Membership, Work } from '@researchbase/domain/types';
import { isPublic, paperMode } from '@researchbase/domain/ai/privacy';
import type { ExistingWork } from '@researchbase/domain/biblio/zoteroPlan';
import { Gateway } from '../net/gateway';
import { listenOnLoopback } from '../net/loopback';
import { ZoteroLocalApi, ZoteroUnavailableError } from '../adapters/zoteroLocal';
import { tempDir } from '../testing';
import { LocalCore, RefusedError } from './localCore';
import { dispatch } from './rpc';
import type { PaperNote } from '@researchbase/domain/biblio/zoteroView';
import type { WikiPage } from '@researchbase/domain/types';
import { fetchZoteroPlan, zoteroLibraries, ZoteroPlanError } from './zotero';
import { applyZoteroPlan, type Remembered, type StoredSourceLink, type ZoteroCollectionLink, type ZoteroStore } from './zoteroRun';

// A simulated Zotero desktop application (ZOTERO.md "Tests"): real HTTP on loopback with a synthetic library, paged
// like the Web API v3. Items in the trash are listed only with includeTrashed=1, as Zotero does.
type Item = { key: string; version: number; data: Record<string, unknown> };
let items: Item[];
let collections: { data: Record<string, unknown> }[];
let up = true;
/** A Zotero whose collection listings also hold entries of its trash (review R4-1-03): not known of the real one, so tested. */
let trashListed = false;
let requests: string[] = [];
let server: http.Server;
let base: string;

const article = (key: string, version: number, extra: Record<string, unknown> = {}): Item => ({
  key, version,
  data: { key, version, itemType: 'journalArticle', title: `Paper ${key}`, creators: [{ creatorType: 'author', firstName: 'Ana', lastName: 'Ruiz' }], date: '2021', publicationTitle: 'Journal of Tests', collections: ['COLLAAAA'], tags: [{ tag: 'graphs' }], ...extra },
});
const child = (key: string, parentItem: string, data: Record<string, unknown>): Item => ({ key, version: 1, data: { key, version: 1, parentItem, ...data } });

function library(): void {
  collections = [
    { data: { key: 'COLLAAAA', name: 'Thesis', parentCollection: false } },
    { data: { key: 'COLLBBBB', name: 'Methods', parentCollection: 'COLLAAAA' } },
    { data: { key: 'COLLCCCC', name: 'Other', parentCollection: false } },
    { data: { key: 'bad key', name: 'x', parentCollection: false } },
  ];
  items = [
    article('ITEMAAAA', 5, { citationKey: 'ruiz2021a', extra: 'Citation Key: ruiz2021old' }),
    article('ITEMBBBB', 6, { collections: ['COLLBBBB'], DOI: '10.1234/dup' }),
    article('ITEMCCCC', 7, { collections: ['COLLCCCC'] }),
    article('ITEMDDDD', 8, { collections: ['COLLBBBB'], citationKey: 'taken2020' }),
    child('NOTEAAAA', 'ITEMAAAA', { itemType: 'note', note: '<p>First <b>note</b></p><script>alert(1)</script><p>&lt;tag&gt; &amp; more</p>' }),
    child('ATTAAAAA', 'ITEMAAAA', { itemType: 'attachment', linkMode: 'imported_file', contentType: 'application/pdf', filename: 'a.pdf' }),
    child('ANNOAAAA', 'ATTAAAAA', { itemType: 'annotation' }),
    { key: 'NOTEZZZZ', version: 1, data: { key: 'NOTEZZZZ', version: 1, itemType: 'note', note: 'standalone' } },
  ];
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push(req.url!);
    if (!up) { res.statusCode = 403; res.end(); return; }
    const u = new URL(req.url!, 'http://x');
    const start = Number(u.searchParams.get('start') ?? 0);
    const limit = Number(u.searchParams.get('limit') ?? 25);
    const send = (all: unknown[]) => {
      res.setHeader('total-results', String(all.length));
      res.setHeader('last-modified-version', '100');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(all.slice(start, start + limit)));
    };
    if (u.pathname === '/api/users/0/groups') send([{ id: 77, data: { name: 'Synthetic group' } }]);
    else if (u.pathname === '/api/users/0/collections') send(collections);
    else if (u.pathname === '/api/groups/77/collections') send([]);
    else if (u.pathname === '/api/users/0/items') send(items.filter((i) => u.searchParams.get('includeTrashed') === '1' || !i.data.deleted));
    // As Zotero's local API answers them: a collection's top-level items, and an item's children (Run 4 W2.2).
    else if (/^\/api\/users\/0\/collections\/[A-Z0-9]{8}\/items\/top$/.test(u.pathname)) { const k = u.pathname.split('/')[5]; send(items.filter((i) => (trashListed || !i.data.deleted) && !i.data.parentItem && ((i.data.collections ?? []) as string[]).includes(k!))); }
    else if (/^\/api\/users\/0\/items\/[A-Z0-9]{8}\/children$/.test(u.pathname)) { const k = u.pathname.split('/')[5]; send(items.filter((i) => !i.data.deleted && i.data.parentItem === k)); }
    else { res.statusCode = 404; res.end(); }
  });
  await listenOnLoopback(server);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const api = () => new ZoteroLocalApi(new Gateway({
  routes: { 'zotero-loopback': { destinations: [base], methods: ['GET'], timeoutMs: 5000, maxResponseBytes: 1 << 22, maxRedirects: 0, loopback: true, headers: ['zotero-api-version', 'accept'] } },
  policy: () => null,
  personalPolicy: () => ({ routes: new Set(['zotero-loopback']) }),
  offline: () => false,
  log: () => undefined,
}), base);

/** The core's records, in memory. */
class MemoryStore implements ZoteroStore {
  works = new Map<Id, Work>();
  links_: StoredSourceLink[] = [];
  tags = new Map<string, Id>();
  folders = new Map<Id, Collection>();
  folderLinks: ZoteroCollectionLink[] = [];
  members: Membership[] = [];
  notes_: PaperNote[] = [];
  private n = 0;
  now() { return '2026-12-18T00:00:00.000Z'; }
  ownerId() { return 'me'; }
  workspaceId() { return 'ws'; }
  newId() { return `id${++this.n}`; }
  /** Papers in Trash: kept in `works`, hidden from `work`. */
  binned = new Set<Id>();
  work(id: Id) { return this.binned.has(id) ? null : this.works.get(id) ?? null; }
  inTrash(id: Id) { return this.binned.has(id); }
  restoreWork(id: Id) { return this.binned.delete(id); }
  putWork(w: Work) { this.works.set(w.id, structuredClone(w)); }
  links() { return this.links_.map((l) => structuredClone(l)); }
  link(library: string, itemKey: string) { return this.links().find((l) => l.library === library && l.itemKey === itemKey) ?? null; }
  forgive() { /* Nothing is deleted for good here. */ }
  putLink(l: StoredSourceLink) { this.links_ = [...this.links_.filter((x) => x.id !== l.id), structuredClone(l)]; }
  tagId(name: string) { const k = name.toLowerCase(); if (!this.tags.has(k)) this.tags.set(k, `tag-${k}`); return this.tags.get(k)!; }
  collectionLinks() { return [...this.folderLinks]; }
  putCollectionLink(l: ZoteroCollectionLink) { this.folderLinks.push(l); }
  removeCollectionLink(id: Id) { this.folderLinks = this.folderLinks.filter((l) => l.id !== id); }
  collection(id: Id) { return this.folders.get(id) ?? null; }
  createCollection(c: Collection) { this.folders.set(c.id, c); }
  memberships(workId: Id) { return this.members.filter((m) => m.workId === workId); }
  addMembership(m: Membership) { this.members.push(m); }
  removeMembership(workId: Id, projectId: Id, collectionId: Id) { this.members = this.members.filter((m) => !(m.workId === workId && m.projectId === projectId && m.collectionId === collectionId)); }
  notes(workId: Id) { return this.notes_.filter((x) => x.workId === workId); }
  pages: WikiPage[] = [];
  made<K extends keyof Remembered>(type: K, _library: string, key: string) {
    const data = type === 'note' ? this.notes_.find((n) => n.origin.kind === 'zotero' && n.origin.itemKey === key) : type === 'wiki' ? this.pages.find((p) => p.from?.key === key) : undefined;
    return data ? { data: structuredClone(data) as Remembered[K], gone: false } : null;
  }
  put<K extends keyof Remembered>(type: K, data: Remembered[K]) {
    if (type === 'note') this.notes_ = [...this.notes_.filter((n) => n.id !== data.id), data as PaperNote];
    if (type === 'wiki') this.pages = [...this.pages.filter((p) => p.id !== data.id), data as WikiPage];
  }
  // Files and what stands in them: zoteroImport.test.ts, with the real store.
  versions() { return []; }
  fileSize() { return null; }
  otherWith() { return null; }
  addVersion() { throw new Error('no files here'); }
  text() { return null; }
  waiting() { return null; }
  putWaiting() { throw new Error('no files here'); }
  pageTitle(t: string) { return t; }
  existing(): ExistingWork[] { return [...this.works.values()].filter((w) => !this.binned.has(w.id)).map((w) => ({ ...w })); }
  trashed(): ExistingWork[] { return [...this.works.values()].filter((w) => this.binned.has(w.id)).map((w) => ({ ...w })); }
  byKey(itemKey: string): Work { const l = this.links_.find((x) => x.itemKey === itemKey)!; return this.works.get(l.workId)!; }
  folderNamed(name: string) { return [...this.folders.values()].find((c) => c.name === name)!; }
}

const plan = (s: MemoryStore, collectionKeys: string[] | null = ['COLLAAAA']) =>
  fetchZoteroPlan(api(), { planId: 'p1', library: 'users/0', collectionKeys, links: s.links(), works: s.existing(), trashed: s.trashed(), titleOf: (id) => s.works.get(id)?.title ?? '' });
const DEST = { projectId: 'proj', collectionId: 'papers' };
const ALL = { tags: true, notes: true, destination: DEST };

beforeEach(() => { library(); up = true; requests = []; trashListed = false; });

describe('Zotero import in the core (REQ-ZOT-01 to REQ-ZOT-07, D-55)', () => {
  it('lists the libraries with their collection trees, and says what it could not read', async () => {
    const libs = await zoteroLibraries(api());
    expect(libs.map((l) => [l.id, l.name, l.kind])).toEqual([['users/0', 'My Library', 'personal'], ['groups/77', 'Synthetic group', 'group']]);
    expect(libs[0]!.collections.map((c) => [c.name, c.children.map((x) => x.name)])).toEqual([['Other', []], ['Thesis', ['Methods']]]);
    expect(libs[0]!.warnings).toEqual(['1 collection could not be read and is not shown.']);
  });

  it('plans a collection with its subcollections, and names what it will not import', async () => {
    const s = new MemoryStore();
    const f = await plan(s);
    expect(f.view.rows.map((r) => [r.itemKey, r.kind]).sort()).toEqual([['ITEMAAAA', 'new'], ['ITEMBBBB', 'new'], ['ITEMDDDD', 'new']]);
    const a = f.view.rows.find((r) => r.itemKey === 'ITEMAAAA')!;
    expect(a).toMatchObject({ title: 'Paper ITEMAAAA', authors: 'Ruiz', year: 2021, citationKey: 'ruiz2021a', notes: 1, attachments: 1, pdfs: 1, annotations: 1 });
    expect(a.keyNote).toMatch(/“ruiz2021a” and the key “ruiz2021old” in Extra differ/);
    // Files, annotations and notes of their own come along too (D-107): counted in the view, not excused in warnings.
    // Only the chosen collections are read, with what belongs to their papers (Run 4 W2.2): six entries, not the library's eight.
    expect(f.view).toMatchObject({ entries: 6, files: { 'not-here': 1 }, counts: { attachments: 1, annotations: 1 }, folders: { stored: null, linked: [] } });
    expect(f.view.warnings.join(' ')).not.toMatch(/not imported/);
    expect(f.view.warnings.join(' ')).toMatch(/Only the chosen collections were read/);
    // Never the whole library; nothing is written to Zotero (GET only, by the route).
    expect(requests.some((r) => /^\/api\/users\/0\/items\?/.test(r))).toBe(false);
    expect(requests).toEqual(expect.arrayContaining([expect.stringMatching(/^\/api\/users\/0\/collections\/COLLAAAA\/items\/top\?/), expect.stringMatching(/^\/api\/users\/0\/collections\/COLLBBBB\/items\/top\?/)]));
    // The whole library, when chosen, is read once with the trash.
    requests = [];
    await plan(new MemoryStore(), null);
    expect(requests.filter((r) => r.startsWith('/api/users/0/items')).every((r) => r.includes('includeTrashed=1'))).toBe(true);
  });

  it('imports papers, folders with their hierarchy, memberships, notes as plain text, tags and keys as Zotero has them', async () => {
    const s = new MemoryStore();
    const f = await plan(s);
    const res = applyZoteroPlan(f, [], ALL, s);
    expect(res).toMatchObject({ imported: 3, merged: 0, skipped: 0, notes: 1, folders: 2 });
    const thesis = s.folderNamed('Thesis');
    const methods = s.folderNamed('Methods');
    expect(thesis).toMatchObject({ projectId: 'proj', parentId: 'papers' });
    expect(methods.parentId).toBe(thesis.id);
    const a = s.byKey('ITEMAAAA');
    expect(a).toMatchObject({ importedFrom: 'zotero', citationKey: 'ruiz2021a', keySource: 'zotero-native', keyAliases: ['ruiz2021old'], tags: ['tag-graphs'] });
    expect(s.memberships(a.id).map((m) => m.collectionId)).toEqual([thesis.id]);
    expect(s.memberships(s.byKey('ITEMBBBB').id).map((m) => m.collectionId)).toEqual([methods.id]);
    // Markup is dropped, never kept or rendered; the script's text goes too.
    expect(s.notes_.map((n) => n.body)).toEqual(['First note\n<tag> & more']);
    expect(s.notes_[0]!.origin).toMatchObject({ kind: 'zotero', library: 'users/0', itemKey: 'NOTEAAAA', version: 1 });
    // The item outside the selection is not imported.
    expect(s.links_.map((l) => l.itemKey).sort()).toEqual(['ITEMAAAA', 'ITEMBBBB', 'ITEMDDDD']);
  });

  it('can import without tags, notes or a project: then no folders and no memberships', async () => {
    const s = new MemoryStore();
    const res = applyZoteroPlan(await plan(s), [], { tags: false, notes: false, destination: { projectId: null, collectionId: null } }, s);
    expect(res).toMatchObject({ imported: 3, notes: 0, folders: 0 });
    expect(s.members).toEqual([]);
    expect(s.folders.size).toBe(0);
    expect([...s.works.values()].every((w) => w.tags.length === 0)).toBe(true);
  });

  it('repeated, it duplicates nothing: no paper, folder, membership or note twice', async () => {
    const s = new MemoryStore();
    applyZoteroPlan(await plan(s), [], ALL, s);
    const again = await plan(s);
    expect(again.view.rows.every((r) => r.kind === 'unchanged')).toBe(true);
    const res = applyZoteroPlan(again, [], ALL, s);
    expect(res).toMatchObject({ imported: 0, updated: 0, notes: 0, folders: 0 });
    expect(s.works.size).toBe(3);
    expect(s.folders.size).toBe(2);
    expect(s.members).toHaveLength(3);
    expect(s.notes_).toHaveLength(1);
  });

  it('updates from the source but keeps a field corrected in ResearchBase, and says so', async () => {
    const s = new MemoryStore();
    applyZoteroPlan(await plan(s), [], ALL, s);
    const a = s.byKey('ITEMAAAA');
    s.putWork({ ...a, venue: 'Corrected venue' });
    items[0] = article('ITEMAAAA', 9, { citationKey: 'ruiz2021a', title: 'Renamed at the source', publicationTitle: 'Changed journal' });
    const f = await plan(s);
    const row = f.view.rows.find((r) => r.itemKey === 'ITEMAAAA')!;
    expect(row.kind).toBe('update');
    expect(row.changes).toEqual(['title']);
    expect(row.kept).toEqual([{ field: 'venue', local: 'Corrected venue', source: 'Changed journal' }]);
    expect(applyZoteroPlan(f, [], ALL, s).updated).toBe(1);
    expect(s.byKey('ITEMAAAA')).toMatchObject({ title: 'Renamed at the source', venue: 'Corrected venue' });
  });

  it('keeps a field changed after the preview: an update applies only fields still as planned (M10-07)', async () => {
    const s = new MemoryStore();
    applyZoteroPlan(await plan(s), [], ALL, s);
    items[0] = article('ITEMAAAA', 9, { citationKey: 'ruiz2021a', title: 'Renamed at the source', publicationTitle: 'Changed journal' });
    const f = await plan(s);
    expect(f.view.rows.find((r) => r.itemKey === 'ITEMAAAA')!.changes.sort()).toEqual(['title', 'venue']);
    // Corrected after the preview, before the import.
    s.putWork({ ...s.byKey('ITEMAAAA'), title: 'Corrected meanwhile' });
    applyZoteroPlan(f, [], ALL, s);
    expect(s.byKey('ITEMAAAA')).toMatchObject({ title: 'Corrected meanwhile', venue: 'Changed journal' });
  });

  it('never imports an item twice from two previews applied one after the other (M10-07)', async () => {
    const s = new MemoryStore();
    const first = await plan(s);
    const second = await plan(s);
    expect(applyZoteroPlan(first, [], ALL, s).imported).toBe(3);
    expect(applyZoteroPlan(second, [], ALL, s)).toMatchObject({ imported: 0, skipped: 3 });
    expect(s.works.size).toBe(3);
    expect(s.links_).toHaveLength(3);
  });

  it('gives a paper moved to Trash after the preview no folders or notes from an unchanged row (review M11-13)', async () => {
    const s = new MemoryStore();
    applyZoteroPlan(await plan(s), [], ALL, s);
    const a = s.byKey('ITEMAAAA');
    const notesBefore = s.notes(a.id).length;
    const membershipsBefore = s.memberships(a.id).length;
    // A new note in Zotero leaves the item unchanged and would be added on import.
    items.push(child('NOTEBBBB', 'ITEMAAAA', { itemType: 'note', note: '<p>Second note</p>' }));
    const f = await plan(s);
    expect(f.view.rows.find((r) => r.itemKey === 'ITEMAAAA')!.kind).toBe('unchanged');
    s.binned.add(a.id);
    applyZoteroPlan(f, [], ALL, s);
    expect(s.notes(a.id)).toHaveLength(notesBefore);
    expect(s.memberships(a.id)).toHaveLength(membershipsBefore);
    // Back from Trash, the next import adds the note.
    s.binned.delete(a.id);
    applyZoteroPlan(await plan(s), [], ALL, s);
    expect(s.notes(a.id)).toHaveLength(notesBefore + 1);
  });

  it('names a paper in Trash by its title in the library, not Zotero’s (review M11-13)', async () => {
    const s = new MemoryStore();
    applyZoteroPlan(await plan(s), [], ALL, s);
    const a = s.byKey('ITEMAAAA');
    s.putWork({ ...a, title: 'My own title for it' });
    s.binned.add(a.id);
    const f = await plan(s);
    expect(f.view.rows.find((r) => r.itemKey === 'ITEMAAAA')).toMatchObject({ kind: 'in-trash', title: 'My own title for it' });
  });

  it('skips an item whose paper is in Trash unless restored, and never points its link elsewhere (M10-01)', async () => {
    const s = new MemoryStore();
    applyZoteroPlan(await plan(s), [], ALL, s);
    const a = s.byKey('ITEMAAAA');
    s.binned.add(a.id);
    const f = await plan(s);
    const row = f.view.rows.find((r) => r.itemKey === 'ITEMAAAA')!;
    expect(row).toMatchObject({ kind: 'in-trash', workId: a.id });
    expect(f.view.counts).toMatchObject({ new: 0, inTrash: 1 });
    expect(f.view.warnings.join(' ')).not.toMatch(/offered again as new/);
    // By default: skipped, no new paper, the link still names the paper in Trash.
    expect(applyZoteroPlan(f, [], ALL, s)).toMatchObject({ imported: 0, skipped: 1 });
    expect(s.works.size).toBe(3);
    expect(s.links_.find((l) => l.itemKey === 'ITEMAAAA')!.workId).toBe(a.id);
    // A restore decision is checked, then restores and updates the same paper.
    expect(() => applyZoteroPlan(f, [{ itemKey: 'ITEMBBBB', action: 'restore' }], ALL, s)).toThrow(ZoteroPlanError);
    items[0] = article('ITEMAAAA', 9, { citationKey: 'ruiz2021a', title: 'Renamed at the source' });
    const g = await plan(s);
    expect(applyZoteroPlan(g, [{ itemKey: 'ITEMAAAA', action: 'restore' }], ALL, s)).toMatchObject({ updated: 1, imported: 0 });
    expect(s.inTrash(a.id)).toBe(false);
    expect(s.byKey('ITEMAAAA')).toMatchObject({ id: a.id, title: 'Renamed at the source' });
    expect(s.works.size).toBe(3);
  });

  it('keeps an item moved out of the chosen collections where it was, after a read of those collections (M10-08, Run 4 W2.2)', async () => {
    const s = new MemoryStore();
    applyZoteroPlan(await plan(s), [], ALL, s);
    items[1] = article('ITEMBBBB', 20, { collections: ['COLLCCCC'], DOI: '10.1234/dup' });
    const before = s.memberships(s.byKey('ITEMBBBB').id).map((m) => [m.projectId, m.collectionId]);
    // A read of the chosen collections does not see it: it stays where it was, and nothing is planned as removed (Run 4 W2.2).
    const partial = await plan(s);
    expect(partial.view.rows.some((r) => r.itemKey === 'ITEMBBBB')).toBe(false);
    applyZoteroPlan(partial, [], ALL, s);
    expect(s.memberships(s.byKey('ITEMBBBB').id).map((m) => [m.projectId, m.collectionId])).toEqual(before);
    expect(s.links_.some((l) => l.removedAtSource)).toBe(false);
  });

  it('after a whole read, an item moved to another collection in Zotero follows it there (M10-08, review R4-1-09)', async () => {
    const s = new MemoryStore();
    applyZoteroPlan(await plan(s, null), [], ALL, s);
    const id = s.byKey('ITEMBBBB').id;
    expect(s.memberships(id).map((m) => m.collectionId)).toEqual([s.folderNamed('Methods').id]);
    items[1] = article('ITEMBBBB', 20, { collections: ['COLLCCCC'], DOI: '10.1234/dup' });
    applyZoteroPlan(await plan(s, null), [], ALL, s);
    expect(s.memberships(id).map((m) => m.collectionId)).toEqual([s.folderNamed('Other').id]);
    expect(s.links_.some((l) => l.removedAtSource)).toBe(false);
  });

  it('a trashed entry that a collection listing holds is never planned as removed from a read of chosen collections (review R4-1-03)', async () => {
    const s = new MemoryStore();
    applyZoteroPlan(await plan(s), [], ALL, s);
    items[0]!.data.deleted = 1;
    trashListed = true;
    const f = await plan(s);
    expect(f.view.rows.filter((r) => r.kind === 'removed-at-source')).toEqual([]);
    expect(applyZoteroPlan(f, [], ALL, s).removed).toBe(0);
    expect(s.links_.some((l) => l.removedAtSource)).toBe(false);
  });

  it('creates a folder for every selected collection, also an empty one, and drops mappings to deleted folders (M10-08)', async () => {
    collections.push({ data: { key: 'COLLEEEE', name: 'Empty', parentCollection: 'COLLAAAA' } });
    const s = new MemoryStore();
    applyZoteroPlan(await plan(s), [], ALL, s);
    expect(s.folderNamed('Empty').parentId).toBe(s.folderNamed('Thesis').id);
    // The user deletes the Thesis folder; the next import makes a new one and forgets the dead mapping.
    const thesis = s.folderNamed('Thesis').id;
    s.folders.delete(thesis);
    applyZoteroPlan(await plan(s), [], ALL, s);
    expect(s.folderLinks.some((l) => l.collectionId === thesis)).toBe(false);
    expect(s.folderLinks.filter((l) => l.collectionKey === 'COLLAAAA')).toHaveLength(1);
    expect(s.folderNamed('Thesis').id).not.toBe(thesis);
  });

  it('follows a moved item to its new folder, within the selection', async () => {
    const s = new MemoryStore();
    applyZoteroPlan(await plan(s), [], ALL, s);
    items[1] = article('ITEMBBBB', 20, { collections: ['COLLAAAA'], DOI: '10.1234/dup' });
    applyZoteroPlan(await plan(s), [], ALL, s);
    expect(s.memberships(s.byKey('ITEMBBBB').id).map((m) => m.collectionId)).toEqual([s.folderNamed('Thesis').id]);
  });

  it('marks an item deleted or moved to the trash in Zotero as removed at the source; the paper and its notes stay', async () => {
    const s = new MemoryStore();
    applyZoteroPlan(await plan(s), [], ALL, s);
    items = items.filter((i) => i.key !== 'ITEMBBBB');
    items[0]!.data.deleted = 1;
    // A read of the chosen collections plans no removal: neither the item gone from them nor the one in the trash (Run 4 W2.2).
    expect((await plan(s)).view.rows.filter((r) => r.kind === 'removed-at-source')).toEqual([]);
    // A whole read, trash included, does.
    const f = await plan(s, null);
    expect(f.view.rows.filter((r) => r.kind === 'removed-at-source').map((r) => r.itemKey).sort()).toEqual(['ITEMAAAA', 'ITEMBBBB']);
    expect(applyZoteroPlan(f, [{ itemKey: 'ITEMCCCC', action: 'skip' }], ALL, s).removed).toBe(2);
    expect(s.works.size).toBe(3);
    expect(s.notes_).toHaveLength(1);
    expect(s.links_.filter((l) => l.removedAtSource).map((l) => l.itemKey).sort()).toEqual(['ITEMAAAA', 'ITEMBBBB']);
  });

  it('offers a possible duplicate as a candidate, skipped unless merged or imported, and checks every decision', async () => {
    const s = new MemoryStore();
    s.putWork({ id: 'w-old', workspaceId: 'ws', entryType: 'article', title: 'Old copy', authors: [], year: null, venue: '', abstract: '', doi: '10.1234/DUP', citationKey: 'old', keyAliases: [], keySource: 'user', status: 'unknown', tags: [], addedAt: '', addedBy: 'me', importedFrom: 'bibtex', hasBody: false, citationCount: null, topics: [] });
    const f = await plan(s);
    const b = f.view.rows.find((r) => r.itemKey === 'ITEMBBBB')!;
    expect(b.kind).toBe('candidate');
    expect(b.matches).toEqual([{ workId: 'w-old', reason: 'doi', sure: true, title: 'Old copy' }]);
    expect(b.suggest).toBe('w-old');
    expect(() => applyZoteroPlan(f, [{ itemKey: 'ITEMBBBB', action: 'merge', mergeInto: 'w-other' }], ALL, s)).toThrow(ZoteroPlanError);
    expect(() => applyZoteroPlan(f, [{ itemKey: 'NOPEAAAA', action: 'import' }], ALL, s)).toThrow(ZoteroPlanError);
    const res = applyZoteroPlan(f, [{ itemKey: 'ITEMBBBB', action: 'merge', mergeInto: 'w-old' }], ALL, s);
    expect(res).toMatchObject({ imported: 2, merged: 1 });
    // Merged: empty fields filled, nothing replaced; linked to the source for later updates.
    expect(s.works.get('w-old')).toMatchObject({ title: 'Old copy', year: 2021, venue: 'Journal of Tests', citationKey: 'old' });
    expect(s.links_.find((l) => l.itemKey === 'ITEMBBBB')!.workId).toBe('w-old');
  });

  it('says that a key is already used, and keeps it', async () => {
    const s = new MemoryStore();
    s.putWork({ id: 'w-taken', workspaceId: 'ws', entryType: 'misc', title: 'Other paper', authors: [], year: null, venue: '', abstract: '', citationKey: 'taken2020', keyAliases: [], keySource: 'user', status: 'unknown', tags: [], addedAt: '', addedBy: 'me', importedFrom: 'bibtex', hasBody: false, citationCount: null, topics: [] });
    const f = await plan(s);
    expect(f.view.rows.find((r) => r.itemKey === 'ITEMDDDD')!.keyNote).toMatch(/“taken2020” is already used by another paper/);
    applyZoteroPlan(f, [], ALL, s);
    expect(s.byKey('ITEMDDDD').citationKey).toBe('taken2020');
  });

  it('refuses a selection that no longer exists, and says when Zotero is not reachable', async () => {
    const s = new MemoryStore();
    await expect(plan(s, ['GONEGONE'])).rejects.toThrow(/None of the chosen collections/);
    up = false;
    await expect(plan(s)).rejects.toThrow(ZoteroUnavailableError);
  });
});

describe('Zotero import through the core (D-55), over loopback HTTP with the real gateway', () => {
  let t0: ReturnType<typeof tempDir>;
  let core: LocalCore;
  beforeEach(async () => {
    t0 = tempDir();
    core = await LocalCore.open({ dataDir: t0.dir, network: { fetch: (url, init) => fetch(url, init as RequestInit) }, zoteroBase: base });
  });
  afterEach(() => { core.close(); t0.cleanup(); });

  it('reports the capability with a network only', async () => {
    expect(core.getSnapshot().capabilities?.zotero).toBe(true);
    await core.completeOnboarding('zotero');
    expect(core.getSnapshot().settings.onboarded).toBe(true);
    await expect(core.completeOnboarding('microsoft')).rejects.toThrow(/cannot reach Microsoft, and nothing needs it/);
    const t1 = tempDir();
    const off = await LocalCore.open({ dataDir: t1.dir });
    try {
      expect(off.getSnapshot().capabilities?.zotero).toBe(false);
      await expect(off.zoteroLibraries()).rejects.toBeInstanceOf(RefusedError);
      // Choosing Zotero at first start is refused without it, and says what to do instead (M10-05).
      await expect(off.completeOnboarding('zotero')).rejects.toThrow(/cannot reach Zotero/);
      expect(off.getSnapshot().settings.onboarded).toBe(false);
    } finally { off.close(); t1.cleanup(); }
  });

  it('imports into a project with folders, notes and tags, moves notes and links with a merge, and duplicates nothing when run again', async () => {
    const ws = core.getSnapshot().workspaces.find((w) => w.kind === 'personal')!.id;
    const projectId = await core.createProject({ workspaceId: ws, name: 'Thesis project', description: '', visibility: 'private' });
    const libs = await core.zoteroLibraries();
    expect(libs.map((l) => l.id)).toEqual(['users/0', 'groups/77']);
    const view = await core.planZotero({ library: 'users/0', collectionKeys: ['COLLAAAA'] });
    expect(view.counts.new).toBe(3);
    const res = await core.applyZotero(view.planId, [], { tags: true, notes: true, destination: { projectId, collectionId: null } });
    expect(res).toMatchObject({ imported: 3, notes: 1, folders: 2 });
    const snap = core.getSnapshot();
    const a = snap.works.find((w) => w.work.title === 'Paper ITEMAAAA')!;
    expect(a.work).toMatchObject({ importedFrom: 'zotero', citationKey: 'ruiz2021a', keyAliases: ['ruiz2021old'] });
    expect(snap.tags.find((x) => a.work.tags.includes(x.id))?.name).toBe('graphs');
    const thesis = snap.collections.find((c) => c.name === 'Thesis' && c.projectId === projectId)!;
    expect(snap.collections.find((c) => c.name === 'Methods')!.parentId).toBe(thesis.id);
    expect(core.paperNotes(a.work.id).map((n) => n.body)).toEqual(['First note\n<tag> & more']);
    // Found by its note, which is labelled as Zotero's, not as the person's own writing (review M13-06).
    expect(core.searchIds('first', 10)).toEqual([a.work.id]);
    expect(core.searchSnippets('first', [a.work.id])[0]!.snippet).toMatch(/^Notes from Zotero: \uE000First\uE001 note/);
    expect(snap.notices.at(-1)?.text).toMatch(/^3 papers imported from Zotero \(My Library\), 1 note added, 2 folders created/);

    // Again: nothing new, nothing twice.
    const again = await core.planZotero({ library: 'users/0', collectionKeys: ['COLLAAAA'] });
    expect(again.counts.new).toBe(0);
    await core.applyZotero(again.planId, [], { tags: true, notes: true, destination: { projectId, collectionId: null } });
    expect(core.getSnapshot().works).toHaveLength(3);
    expect(core.getSnapshot().collections.filter((c) => c.projectId === projectId && (c.name === 'Thesis' || c.name === 'Methods'))).toHaveLength(2);
    expect(core.paperNotes(a.work.id)).toHaveLength(1);

    // A merge moves the paper's notes and its Zotero link to the kept paper; an update then finds the kept paper.
    const b = core.getSnapshot().works.find((w) => w.work.title === 'Paper ITEMBBBB')!;
    await core.mergeDuplicates(b.work.id, a.work.id);
    expect(core.paperNotes(b.work.id)).toHaveLength(1);
    const after = await core.planZotero({ library: 'users/0', collectionKeys: ['COLLAAAA'] });
    expect(after.counts.new).toBe(0);
    expect(after.rows.find((r) => r.itemKey === 'ITEMAAAA')!.workId).toBe(b.work.id);
    // Undone (the merged paper restored from Trash), they go back: the notes and the Zotero link (M10-11).
    expect(core.paperSources(a.work.id)).toHaveLength(0);
    await core.restoreFromTrash(a.work.id);
    expect(core.paperNotes(a.work.id)).toHaveLength(1);
    expect(core.paperNotes(b.work.id)).toHaveLength(0);
    expect(core.paperSources(a.work.id)).toHaveLength(1);
    expect(core.paperSources(b.work.id)).toHaveLength(1);
    const undone = await core.planZotero({ library: 'users/0', collectionKeys: ['COLLAAAA'] });
    expect(undone.rows.find((r) => r.itemKey === 'ITEMAAAA')!.workId).toBe(a.work.id);
  });

  it('a dated conference paper of Zotero opens nothing, and an update never takes back that a paper is not public (U-24, U-36, M51-11)', async () => {
    items = [article('ITEMAAAA', 5, { itemType: 'conferencePaper', proceedingsTitle: 'Proceedings of Tests', date: '2019' }), article('ITEMBBBB', 6)];
    const run = async () => { const v = await core.planZotero({ library: 'users/0', collectionKeys: ['COLLAAAA'] }); await core.applyZotero(v.planId, [], { tags: false, notes: false, destination: { projectId: null, collectionId: null } }); };
    const at = (title: string) => core.getSnapshot().works.find((w) => w.work.title === title)!.work;
    await run();
    expect([at('Paper ITEMAAAA'), at('Paper ITEMBBBB')].map((w) => [w.status, isPublic(w), paperMode(w)])).toEqual([['published', false, 'local-only'], ['published', false, 'local-only']]);
    await core.updateWork(at('Paper ITEMAAAA').id, { status: 'unpublished' });
    items = [article('ITEMAAAA', 9, { itemType: 'conferencePaper', proceedingsTitle: 'Proceedings of Other Tests', date: '2020' }), article('ITEMBBBB', 6)];
    await run();
    const a = at('Paper ITEMAAAA');
    expect([a.year, a.status, isPublic(a)]).toEqual([2020, 'unpublished', false]);
  });

  it('does not import a paper in Trash again; restoring it from Trash gives one linked paper (M10-01)', async () => {
    const first = await core.planZotero({ library: 'users/0', collectionKeys: ['COLLAAAA'] });
    await core.applyZotero(first.planId, [], { tags: true, notes: true, destination: { projectId: null, collectionId: null } });
    const a = core.getSnapshot().works.find((w) => w.work.title === 'Paper ITEMAAAA')!.work;
    await core.trashWorks([a.id]);
    const again = await core.planZotero({ library: 'users/0', collectionKeys: ['COLLAAAA'] });
    expect(again.rows.find((r) => r.itemKey === 'ITEMAAAA')).toMatchObject({ kind: 'in-trash', workId: a.id });
    await core.applyZotero(again.planId, [], { tags: true, notes: true, destination: { projectId: null, collectionId: null } });
    expect(core.getSnapshot().works).toHaveLength(2);
    await core.restoreFromTrash(a.id);
    expect(core.getSnapshot().works.filter((w) => w.work.title === 'Paper ITEMAAAA')).toHaveLength(1);
    const later = await core.planZotero({ library: 'users/0', collectionKeys: ['COLLAAAA'] });
    expect(later.rows.find((r) => r.itemKey === 'ITEMAAAA')).toMatchObject({ kind: 'unchanged', workId: a.id });
    expect(core.paperNotes(a.id)).toHaveLength(1);
    // Restored through the import instead, sent as the window sends it: through the RPC validators (review M11-01).
    await core.trashWorks([a.id]);
    const restore = await core.planZotero({ library: 'users/0', collectionKeys: ['COLLAAAA'] });
    const applied = await dispatch(core, { t: 'call', id: 2, method: 'applyZotero', args: [restore.planId, [{ itemKey: 'ITEMAAAA', action: 'restore' }], { tags: true, notes: true, destination: { projectId: null, collectionId: null } }] });
    expect(applied).toMatchObject({ ok: true });
    expect(core.trashedWorks()).toHaveLength(0);
    expect(core.getSnapshot().works).toHaveLength(3);
  });

  it('holds imported records to the limits Details applies, so they can be saved unchanged (M10-03)', async () => {
    const many = Array.from({ length: 600 }, (_, i) => ({ creatorType: 'author', firstName: 'A', lastName: `Author${i}` }));
    items = [
      article('ITEMLONG', 1, { title: `Long ${'t'.repeat(1500)}\nwith a line break`, DOI: 'see publisher', creators: [{ creatorType: 'author', firstName: 'Mononym' }, ...many], extra: 'arXiv: not/an id here' }),
    ];
    const view = await core.planZotero({ library: 'users/0', collectionKeys: null });
    expect(view.warnings.join(' ')).toMatch(/title is longer than 1,000 characters/);
    expect(view.warnings.join(' ')).toMatch(/is not a DOI/);
    expect(view.warnings.join(' ')).toMatch(/\b601 authors are listed; the first 500 were kept/);
    await core.applyZotero(view.planId, [], { tags: true, notes: true, destination: { projectId: null, collectionId: null } });
    const w = core.getSnapshot().works[0]!.work;
    expect(w.title.length).toBeLessThanOrEqual(1000);
    expect(w.title).not.toMatch(/\n/);
    expect(w.doi).toBeUndefined();
    expect(w.authors).toHaveLength(500);
    expect(w.authors[0]).toEqual({ given: '', family: 'Mononym' });
    // Details accepts the paper's own values, unchanged.
    // Exactly what Details sends on save (WorkDetailsDialog): every field but the key.
    const saved = await dispatch(core, { t: 'call', id: 1, method: 'updateWork', args: [w.id, { title: w.title, authors: w.authors, year: w.year, entryType: w.entryType, venue: w.venue, doi: w.doi ?? '', arxiv: w.arxiv ?? '', status: w.status }] });
    expect(saved, JSON.stringify((saved as { error?: unknown }).error)).toMatchObject({ ok: true });
  });

  it('reads Zotero with identifier lookup turned off: the two settings are independent (M10-11)', async () => {
    await core.updateSettings({ identifierLookup: false });
    expect((await core.zoteroLibraries()).map((l) => l.id)).toEqual(['users/0', 'groups/77']);
  });

  it('an item that cannot be written leaves nothing of itself, is named in the report, and comes with the next import (M10-11, D-107)', async () => {
    const real = (core as unknown as { putWork: (w: Work) => void }).putWork.bind(core);
    const DEST0 = { projectId: null, collectionId: null };
    (core as unknown as { putWork: (w: Work) => void }).putWork = (w: Work) => { real(w); if (w.title === 'Paper ITEMAAAA') throw new Error('disk failure'); };
    const view = await core.planZotero({ library: 'users/0', collectionKeys: ['COLLAAAA'] });
    const r = await core.applyZotero(view.planId, [], { tags: true, notes: true, destination: DEST0 });
    expect(r).toMatchObject({ imported: 2, notes: 0 });
    expect(core.getSnapshot().works.map((w) => w.work.title).sort()).toEqual(['Paper ITEMBBBB', 'Paper ITEMDDDD']);
    expect(core.zoteroReport(r.reportId!).rows.filter((x) => x.kind === 'paper' && x.result === 'failed')).toEqual([expect.objectContaining({ key: 'ITEMAAAA', reason: expect.stringMatching(/could not be written here: disk failure/) })]);
    (core as unknown as { putWork: (w: Work) => void }).putWork = real;
    const again = await core.planZotero({ library: 'users/0', collectionKeys: ['COLLAAAA'] });
    expect(await core.applyZotero(again.planId, [], { tags: true, notes: true, destination: DEST0 })).toMatchObject({ imported: 1, notes: 1 });
    expect(core.getSnapshot().works).toHaveLength(3);
  });

  it('reads a library of more than one page, and brings back an item removed and then restored in Zotero (M10-11)', async () => {
    items = Array.from({ length: 150 }, (_, i) => article(`ITEM${String(i).padStart(4, '0')}`, i + 1, { title: `Paged paper ${i}`, collections: [] }));
    const view = await core.planZotero({ library: 'users/0', collectionKeys: null });
    expect(view.counts.new).toBe(150);
    await core.applyZotero(view.planId, [], { tags: false, notes: false, destination: { projectId: null, collectionId: null } });
    expect(core.getSnapshot().works).toHaveLength(150);
    const w = core.getSnapshot().works.find((x) => x.work.title === 'Paged paper 7')!.work;
    items[7]!.data.deleted = 1;
    const removed = await core.planZotero({ library: 'users/0', collectionKeys: null });
    await core.applyZotero(removed.planId, [], { tags: false, notes: false, destination: { projectId: null, collectionId: null } });
    expect(core.paperSources(w.id)[0]!.removedAtSource).not.toBeNull();
    delete items[7]!.data.deleted;
    items[7]!.version = 500;
    items[7]!.data.version = 500;
    const back = await core.planZotero({ library: 'users/0', collectionKeys: null });
    expect(back.rows.find((r) => r.workId === w.id)!.kind).toBe('update');
    await core.applyZotero(back.planId, [], { tags: false, notes: false, destination: { projectId: null, collectionId: null } });
    expect(core.paperSources(w.id)[0]!.removedAtSource).toBeNull();
    expect(core.getSnapshot().works).toHaveLength(150);
  });

  it('refuses a plan it does not hold, a decision the plan does not allow, and a destination that does not exist, writing nothing', async () => {
    await expect(core.applyZotero('0190a0a0-0000-7000-8000-000000000000', [], { tags: true, notes: true, destination: { projectId: null, collectionId: null } })).rejects.toThrow(/no longer open/);
    const view = await core.planZotero({ library: 'users/0', collectionKeys: null });
    await expect(core.applyZotero(view.planId, [{ itemKey: 'ITEMAAAA', action: 'merge', mergeInto: '0190a0a0-0000-7000-8000-000000000001' }], { tags: true, notes: true, destination: { projectId: null, collectionId: null } })).rejects.toBeInstanceOf(RefusedError);
    await expect(core.applyZotero(view.planId, [], { tags: true, notes: true, destination: { projectId: '0190a0a0-0000-7000-8000-000000000002', collectionId: null } })).rejects.toBeInstanceOf(RefusedError);
    expect(core.getSnapshot().works).toHaveLength(0);
  });

  it('says when Zotero is not running or its local API is off', async () => {
    up = false;
    await expect(core.zoteroLibraries()).rejects.toThrow(/local API is not enabled/);
    const t1 = tempDir();
    const gone = await LocalCore.open({ dataDir: t1.dir, network: { fetch: (url, init) => fetch(url, init as RequestInit) }, zoteroBase: 'http://127.0.0.1:9/api/' });
    try {
      await expect(gone.zoteroLibraries()).rejects.toThrow(/Zotero is not reachable/);
    } finally { gone.close(); t1.cleanup(); }
  });
});
