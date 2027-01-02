import { optionalDetails } from '@researchbase/domain/biblio/fields';
import { freeKey, keyMark, proposeKey } from '@researchbase/domain/biblio/bibtex';
import type { WorkPatch } from '@researchbase/domain/client';
import { mayEdit, paperMarks, type GroupDirectory, type GroupLibraryChange, type GroupLibraryView, type GroupPaper, type GroupProject } from '@researchbase/domain/groupLibrary';
import { folderMoveProblem, folderName, planFolderDelete } from '@researchbase/domain/library/folders';
import { applyWorkPatch, changedMeanwhile } from '@researchbase/domain/library/workPatch';
import { WORK_FIELDS } from '@researchbase/domain/sync/client';
import { strictness } from '@researchbase/domain/ai/privacy';
import type { Collection, Id, Membership, PublicationStatus, Work } from '@researchbase/domain/types';
import { transaction, type Db } from '../db/sqlite';
import { uuidv7 } from '../ids';
import type { RecordStore } from '../store/records';

/** A change that cannot be made, in words for the person. */
export class GroupLibraryError extends Error {}

/** More at once would hold up everything else for too long. */
export const ADD_MAX = 1_000;

type Place = { recordId: Id; m: Membership };

/**
 * Papers that two members gave a different status, one of them one that is not public, and nobody has decided yet. Until
 * then nobody's word opens the paper (M51-04): the server's status stays, as with every field, but without a confirmation.
 */
export function disputed(db: Db): Set<Id> {
  const rows = db.prepare("select c.record_id id, json_extract(c.mine, '$[0]') mine, json_extract(c.theirs, '$[0]') theirs, json_extract(r.data, '$.status') now from sync_conflict c join record r on r.id = c.record_id where c.field = 'status' and c.resolved_at is null").all() as { id: Id; mine: PublicationStatus | null; theirs: PublicationStatus | null; now: PublicationStatus | null }[];
  // Where the person has changed the status since, they have decided.
  return new Set(rows.filter((r) => r.now === r.theirs && strictness(r.mine ?? 'unknown') > 0).map((r) => r.id));
}

/**
 * Reads and changes one group workspace's papers, places and folders (V02_PLAN increment 9). Every change is an
 * ordinary write to the group's own store, so it is queued and sent like any other. What the person may do is checked
 * here to explain it at once; the server decides again.
 *
 * Only what belongs to a project in the directory is shown or changed: records of a project this member no longer
 * reads may still be in the store until they are removed (increment 7).
 */
export class GroupLibrary {
  constructor(
    private readonly db: Db,
    private readonly records: RecordStore,
    private readonly o: { workspaceId: Id; memberId: Id; directory: () => GroupDirectory | null; now?: () => string },
  ) {}

  // ---------------------------------------------------------------- reading

  view(): GroupLibraryView {
    const directory = this.o.directory();
    const base = { workspaceId: this.o.workspaceId, memberId: this.o.memberId, directory };
    if (!directory) return { ...base, folders: [], papers: [], trash: [] };
    const placesOf = this.placesByWork();
    const unsent = new Set(this.records.pendingOutbox().map((p) => p.recordId));
    const papers: GroupPaper[] = [];
    const open = disputed(this.db);
    for (const { id, data: w } of this.records.listData<Work>('work')) {
      const places = placesOf.get(id);
      if (!places) continue;
      papers.push({
        id, title: w.title, authors: w.authors ?? [], year: w.year ?? null, venue: w.venue ?? '', citationKey: w.citationKey ?? '', entryType: w.entryType ?? 'misc', status: w.status ?? 'unknown', ...(w.statusConfirmed && !open.has(id) ? { statusConfirmed: w.statusConfirmed } : {}),
        ...optionalDetails(w),
        places: places.map(({ m }) => ({ projectId: m.projectId, folderId: m.collectionId })),
        unsent: unsent.has(id) || places.some((p) => unsent.has(p.recordId)),
      });
    }
    const trash = this.records.list<Work>('work', { onlyDeleted: true }).flatMap((r) => {
      const places = placesOf.get(r.meta.id);
      return places ? [{ id: r.meta.id, title: r.data.title, canRestore: places.some((p) => this.editable(p.m.projectId)) }] : [];
    });
    return { ...base, folders: this.folders().map(({ id, projectId, parentId, name }) => ({ id, projectId, parentId, name })), papers, trash };
  }

  /** The papers of `view`. */
  paperIds(): Id[] {
    if (!this.o.directory()) return [];
    const placesOf = this.placesByWork();
    return this.records.listData<Work>('work').flatMap(({ id }) => (placesOf.has(id) ? [id] : []));
  }

  /** A paper's details for a copy in the personal library. */
  paper(workId: Id): Work {
    return this.work(workId).w;
  }

  change(c: GroupLibraryChange): void {
    switch (c.do) {
      case 'edit': return this.edit(c.workId, c.patch, c.seen);
      case 'file': return this.file(c.workIds, c.projectId, c.folderId);
      case 'take-out': return this.takeOut(c.workId, c.projectId);
      case 'trash': return this.trash(c.workId);
      case 'restore': return this.restore(c.workId);
      case 'create-folder': this.createFolder(c.projectId, c.parentId, c.name); return;
      case 'rename-folder': return this.renameFolder(c.folderId, c.name, c.seen);
      case 'move-folder': return this.moveFolder(c.folderId, c.parentId);
      case 'delete-folder': return this.deleteFolder(c.folderId);
    }
  }

  // ---------------------------------------------------------------- papers

  /**
   * Adds copies of papers to a project. Only the bibliographic details go along: no tag, note, reading state or file.
   * A paper the group already has, by DOI or arXiv identifier, is placed in the project instead of copied.
   */
  add(works: readonly Work[], projectId: Id, folderId: Id | null): { added: number; placed: number; already: number; pairs: [Id, Id][] } {
    this.mustEdit(projectId);
    this.folderIn(projectId, folderId);
    if (works.length > ADD_MAX) throw new GroupLibraryError(`Add at most ${ADD_MAX} papers at a time.`);
    return this.together(() => {
      const placesOf = this.placesByWork();
      const known = new Map<string, Id>();
      const keys = new Set<string>();
      for (const { id, data } of this.records.listData<Work>('work')) {
        if (!placesOf.has(id)) continue;
        for (const k of paperMarks(data)) known.set(k, id);
        for (const k of [data.citationKey, ...(data.keyAliases ?? [])]) keys.add(keyMark(k));
      }
      const here = new Set([...placesOf].filter(([, ps]) => ps.some((p) => p.m.projectId === projectId)).map(([id]) => id));
      // `pairs`: each paper given and the group's paper it is there, so its PDF can follow (D-235, ADR 0063 §5).
      const n = { added: 0, placed: 0, already: 0, pairs: [] as [Id, Id][] };
      for (const w of works) {
        const same = paperMarks(w).map((k) => known.get(k)).find((id) => id !== undefined);
        if (same && here.has(same)) {
          n.already++;
          n.pairs.push([w.id, same]);
          continue;
        }
        let id = same;
        if (id) n.placed++;
        else {
          id = uuidv7();
          const from = w as unknown as Record<string, unknown>;
          const data = Object.fromEntries(WORK_FIELDS.filter((f) => from[f] !== undefined).map((f) => [f, from[f]])) as unknown as Work;
          data.citationKey = freeKey(w.citationKey || proposeKey(w), keys);
          keys.add(keyMark(data.citationKey));
          this.put('work', { ...data, id, workspaceId: this.o.workspaceId, tags: [], addedAt: this.now(), addedBy: this.o.memberId, importedFrom: 'shared', hasBody: false, citationCount: null, topics: [] } satisfies Work, id);
          for (const k of paperMarks(w)) known.set(k, id);
          n.added++;
        }
        this.place(id, projectId, folderId);
        here.add(id);
        n.pairs.push([w.id, id]);
      }
      return n;
    });
  }

  /**
   * Writes the details the person changed. One that someone else changed since the person saw it is never written over:
   * to the exchange that would look like a wish to take it back (review M24-01).
   */
  edit(workId: Id, patch: WorkPatch, seen: WorkPatch): void {
    const { w, places } = this.work(workId);
    if (!places.some((p) => this.editable(p.m.projectId))) throw new GroupLibraryError(READ_ONLY);
    const moved = changedMeanwhile(w, patch, seen);
    if (moved.length) throw new GroupLibraryError(`Someone else changed this paper while you did (${moved.map((f) => FIELD[f]).join(', ')}). Copy what you want to keep, then close this and open it again.`);
    const out = applyWorkPatch(w, patch, this.now());
    if (!out.ok) throw new GroupLibraryError(out.problem);
    this.put('work', out.work, workId);
  }

  /** Files a paper in a project, or moves it to another folder there: it has one place in each project. */
  file(workIds: readonly Id[], projectId: Id, folderId: Id | null): void {
    this.mustEdit(projectId);
    this.folderIn(projectId, folderId);
    this.together(() => {
      const placesOf = this.placesByWork();
      for (const id of new Set(workIds)) {
        const at = this.work(id, placesOf).places.find((p) => p.m.projectId === projectId);
        if (!at) this.place(id, projectId, folderId);
        else if (at.m.collectionId !== folderId) this.put('membership', { ...at.m, collectionId: folderId }, at.recordId);
      }
    });
  }

  /** Takes a paper out of one project. From its only one it goes to Trash instead, where it can be found again. */
  takeOut(workId: Id, projectId: Id): void {
    const { places } = this.work(workId);
    const at = places.find((p) => p.m.projectId === projectId);
    if (!at) throw new GroupLibraryError('This paper is not in that project. Open the project again.');
    this.mustEdit(projectId);
    if (places.length === 1) throw new GroupLibraryError('You see this paper in no other project. Delete it for everyone instead.');
    this.records.remove(at.recordId);
  }

  /** Moves a paper to Trash for everyone. Its places stay, so restoring it brings it back where it was. */
  trash(workId: Id): void {
    if (this.work(workId).places.some((p) => !this.editable(p.m.projectId))) throw new GroupLibraryError('This paper is also in a project you cannot change. Take it out of this project instead.');
    this.records.remove(workId);
  }

  /** Takes a paper out of every project this member may change: what is left to do when it is also in one they do not see. */
  takeOutOfMine(workId: Id): void {
    for (const p of this.work(workId).places) if (this.editable(p.m.projectId)) this.records.remove(p.recordId);
  }

  /** Whether that would leave the paper anywhere fewer. */
  canTakeOutOfMine(workId: Id): boolean {
    return (this.placesByWork().get(workId) ?? []).some((p) => this.editable(p.m.projectId));
  }

  restore(workId: Id): void {
    const r = this.records.get<Work>(workId, { includeDeleted: true });
    const places = this.placesByWork().get(workId) ?? [];
    if (!r || r.meta.type !== 'work' || !r.meta.deletedAt || !places.length) throw new GroupLibraryError('That paper is not in Trash. Look for it in the Library.');
    if (!places.some((p) => this.editable(p.m.projectId))) throw new GroupLibraryError(READ_ONLY);
    this.records.restore(workId);
  }

  // ---------------------------------------------------------------- folders

  createFolder(projectId: Id, parentId: Id | null, name: string): Id {
    this.mustEdit(projectId);
    this.folderIn(projectId, parentId);
    const id = uuidv7();
    this.put('collection', { id, projectId, parentId, name: named(name), restrictedTo: null } satisfies Collection, id);
    return id;
  }

  renameFolder(folderId: Id, name: string, seen: string): void {
    const f = this.folder(folderId);
    if (f.name !== seen && f.name !== name) throw new GroupLibraryError(`Someone else renamed this folder meanwhile: it is “${f.name}” now. Rename it again if you still want to.`);
    this.put('collection', { ...f, name: named(name) }, folderId);
  }

  moveFolder(folderId: Id, parentId: Id | null): void {
    const f = this.folder(folderId);
    const problem = folderMoveProblem(this.folders(), folderId, parentId);
    if (problem) throw new GroupLibraryError(problem);
    if (f.parentId !== parentId) this.put('collection', { ...f, parentId }, folderId);
  }

  /** Deletes a folder and those below it; their papers stay in the project, filed in the folder above. */
  deleteFolder(folderId: Id): void {
    this.folder(folderId);
    this.together(() => {
      const plan = planFolderDelete(this.folders(), [...this.placesByWork().values()].flat(), folderId);
      for (const { recordId, m } of plan.move) this.put('membership', m, recordId);
      for (const id of [...plan.drop, ...plan.removeFolders]) this.records.remove(id);
    });
  }

  // ---------------------------------------------------------------- inside

  private now(): string {
    return (this.o.now ?? (() => new Date().toISOString()))();
  }

  private project(projectId: Id): GroupProject | null {
    return this.o.directory()?.projects.find((p) => p.id === projectId) ?? null;
  }
  private editable(projectId: Id): boolean {
    const p = this.project(projectId);
    return p !== null && mayEdit(p.role);
  }
  private mustEdit(projectId: Id): void {
    if (!this.project(projectId)) throw new GroupLibraryError('This project is not shared with you. Ask its owner for access.');
    if (!this.editable(projectId)) throw new GroupLibraryError(READ_ONLY);
  }

  /** The live places in projects this member reads. */
  private places(): Place[] {
    const known = new Set(this.o.directory()?.projects.map((p) => p.id));
    return this.records.listData<Membership>('membership').filter((r) => known.has(r.data.projectId)).map((r) => ({ recordId: r.id, m: r.data }));
  }
  private placesByWork(): Map<Id, Place[]> {
    const out = new Map<Id, Place[]>();
    for (const p of this.places()) {
      const list = out.get(p.m.workId);
      if (list) list.push(p);
      else out.set(p.m.workId, [p]);
    }
    return out;
  }
  /** A paper with its places. Who asks for many gives the places, so that all of the group's are read once. */
  private work(workId: Id, placesOf = this.placesByWork()): { w: Work; places: Place[] } {
    const r = this.records.get<Work>(workId);
    const places = placesOf.get(workId);
    if (!r || r.meta.type !== 'work' || !places) throw new GroupLibraryError('That paper is no longer here. Open the list again.');
    return { w: { ...r.data, id: workId }, places };
  }

  private folders(): Collection[] {
    const known = new Set(this.o.directory()?.projects.map((p) => p.id));
    return this.records.listData<Collection>('collection').filter((r) => known.has(r.data.projectId)).map((r) => ({ ...r.data, id: r.id }));
  }
  /** A folder the person may change. */
  private folder(folderId: Id): Collection {
    const f = this.folders().find((x) => x.id === folderId);
    if (!f) throw new GroupLibraryError('That folder is no longer here. Open the project again.');
    this.mustEdit(f.projectId);
    return f;
  }
  private folderIn(projectId: Id, folderId: Id | null): void {
    if (folderId !== null && this.folders().find((f) => f.id === folderId)?.projectId !== projectId) throw new GroupLibraryError('That folder is not in this project. Choose a folder of this project.');
  }

  private place(workId: Id, projectId: Id, folderId: Id | null): void {
    this.put('membership', { workId, projectId, collectionId: folderId, addedBy: this.o.memberId, addedAt: this.now() } satisfies Membership, uuidv7());
  }

  private put(type: string, data: object, id: Id): void {
    this.records.put(type, data, { id, ownerId: this.o.memberId, visibility: 'group' });
  }

  private together<T>(f: () => T): T {
    return transaction(this.db, f);
  }
}

const FIELD: Record<keyof WorkPatch, string> = {
  title: 'title', authors: 'authors', editors: 'editors', volume: 'volume', number: 'issue or number', pages: 'pages', publisher: 'publisher', series: 'series', url: 'link',
  citationKey: 'citation key', venue: 'journal, conference or publisher', year: 'year', doi: 'DOI', arxiv: 'arXiv identifier', abstract: 'abstract', openalex: 'identifier at OpenAlex', status: 'publication status', entryType: 'type',
};
const READ_ONLY = 'You can read this project, but not change it. Ask an owner of the group for the right to change it.';

function named(name: string): string {
  const n = folderName(name);
  if (!n) throw new GroupLibraryError('Name the folder.');
  return n;
}
