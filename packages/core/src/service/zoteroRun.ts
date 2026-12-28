import { noteSources } from '@researchbase/domain/library/provenance';
import { createHash } from 'node:crypto';
import { takeStatus } from '@researchbase/domain/ai/privacy';
import { OPTIONAL_TEXT } from '@researchbase/domain/biblio/fields';
import { mergeRecordInto, recordToWork } from '@researchbase/domain/biblio/fileImport';
import type { ZoteroTreeNode } from '@researchbase/domain/biblio/zotero';
import { isBelow } from '@researchbase/domain/biblio/zoteroFiles';
import { markBody, placeMark, type ZoteroMark } from '@researchbase/domain/biblio/zoteroMarks';
import { importedFields, same, type ImportedField, type ImportedFields, type ItemPlan, type MatchReason, type PlannedAttachment, type ZoteroSourceLink } from '@researchbase/domain/biblio/zoteroPlan';
import type { ZoteroFileState, ZoteroLine, ZoteroLineKind, ZoteroResult } from '@researchbase/domain/biblio/zoteroReport';
import type { PaperNote, ZoteroApplyOptions, ZoteroApplyResult, ZoteroDecision } from '@researchbase/domain/biblio/zoteroView';
import type { PageTextMap } from '@researchbase/domain/pdftext';
import type { Annotation, Collection, FromZotero, Id, IsoDate, Membership, WikiPage, Work, WorkVersion } from '@researchbase/domain/types';
import { ZoteroPlanError, type FetchedPlan } from './zotero';
import type { NotCopied } from './zoteroFiles';

/**
 * Applies a Zotero plan (REQ-ZOT-02 to REQ-ZOT-09, D-55, D-107, ADR 0042), one item at a time through a narrow store.
 * The core gives each call a transaction and copies the files before it; nothing is remembered here between two calls,
 * so a step that failed leaves nothing behind.
 *
 * - An item becomes a paper, with a private source link (library, item key, version, values last imported).
 * - A selected collection becomes a folder of the destination project, under its parent; the mapping is kept, so another
 *   import reuses the folder.
 * - The PDF that Zotero opens first is the paper's PDF; further files are kept beside it.
 * - A note becomes a paper note, a note without an item a wiki page, an annotation a note on its place in the PDF. Each
 *   remembers its key: it comes once, follows Zotero while nobody changed it here, and stays away once deleted here.
 * - A possible duplicate waits until the person merges it or imports it as new; nothing merges silently.
 */

/** A Zotero collection's folder in ResearchBase. */
export interface ZoteroCollectionLink { id: Id; library: string; collectionKey: string; projectId: Id; collectionId: Id }
export type StoredSourceLink = ZoteroSourceLink & { id: Id };
/** Annotations that wait until the text of their PDF has been read. */
export interface WaitingMarks { id: Id; workId: Id; versionId: Id; library: string; marks: ZoteroMark[] }
export interface StoredFile { hash: string; size: number }
export type Remembered = { version: WorkVersion; annotation: Annotation; note: PaperNote; wiki: WikiPage };

/** What a run reads and writes; the core implements it inside one change. */
export interface ZoteroStore {
  now(): IsoDate;
  ownerId(): Id;
  workspaceId(): Id;
  newId(): Id;
  work(id: Id): Work | null;
  /** Whether a paper is in Trash. */
  inTrash(id: Id): boolean;
  /** Restores a paper from Trash; false when it cannot be (not there, or a paper merged into another). */
  restoreWork(id: Id): boolean;
  putWork(w: Work): void;
  link(library: string, itemKey: string): StoredSourceLink | null;
  putLink(l: StoredSourceLink): void;
  /** Forgets that papers of this item were deleted for good: the person wants it back. */
  forgive(library: string, itemKey: string): void;
  tagId(name: string): Id;
  collectionLinks(): readonly ZoteroCollectionLink[];
  putCollectionLink(l: ZoteroCollectionLink): void;
  /** Removes a mapping whose folder no longer exists (review M10-08). */
  removeCollectionLink(id: Id): void;
  collection(id: Id): Collection | null;
  createCollection(c: Collection): void;
  memberships(workId: Id): Membership[];
  addMembership(m: Membership): void;
  removeMembership(workId: Id, projectId: Id, collectionId: Id): void;
  /** What was made earlier from this entry of Zotero; `gone` when the person removed it. */
  made<K extends keyof Remembered>(type: K, library: string, key: string): { data: Remembered[K]; gone: boolean } | null;
  put<K extends keyof Remembered>(type: K, data: Remembered[K]): void;
  versions(workId: Id): WorkVersion[];
  fileSize(hash: string): number | null;
  /** Another paper in the library that has this file. */
  otherWith(hash: string, workId: Id | null): Id | null;
  /** Keeps a stored file as a version; `pdf`: its text is to be read. */
  addVersion(v: WorkVersion, pdf: boolean): void;
  text(versionId: Id): PageTextMap | null;
  waiting(versionId: Id): WaitingMarks | null;
  putWaiting(w: WaitingMarks): void;
  /** A title for a wiki page that no other page has and that links can hold. */
  pageTitle(wanted: string): string;
}

type Counted = Exclude<keyof ZoteroApplyResult, 'reportId' | 'stopped'>;
export type Counts = Record<Counted, number>;
export const NO_COUNTS: Readonly<Counts> = { imported: 0, merged: 0, updated: 0, removed: 0, skipped: 0, notes: 0, folders: 0, files: 0, marks: 0, pages: 0, waiting: 0 };
export interface LineChange { key: string; result: ZoteroResult; reason: string; file?: ZoteroFileState; workId?: Id; title?: string }
export interface Step { lines: LineChange[]; counts: Counts; /** Versions whose text is to be read. */ read: Id[] }
export type Got = ReadonlyMap<string, StoredFile | NotCopied>;

export const NOT_REACHED = 'The import ended before it came to this. Import again to go on.';
export const PLACED_LATER = 'It is placed as soon as the text of its PDF has been read.';
export const NO_SUCH_PAGE = 'The PDF here has no such page. Check that it is the same PDF as in Zotero.';
const hashOf = (s: string) => createHash('sha256').update(s).digest('hex');
const MATCH: Record<MatchReason, string> = { doi: 'the DOI is the same', arxiv: 'the arXiv identifier is the same', 'same-file': 'the PDF is the same file', 'title-author-year': 'title, first author and year are the same', title: 'the title is the same' };

const kindOf = (itemType: string, bare: boolean): ZoteroLineKind => (itemType === 'note' ? 'note' : itemType === 'annotation' ? 'mark' : itemType === 'attachment' && !bare ? 'file' : 'paper');

/** The report before anything is done: every entry of Zotero once, with the reason for what the plan leaves out. */
export function firstLines(f: FetchedPlan): ZoteroLine[] {
  const names = new Map<string, string>();
  const walk = (xs: readonly ZoteroTreeNode[], above: string) => { for (const x of xs) { names.set(x.key, above + x.name); walk(x.children, `${above}${x.name} / `); } };
  walk(f.tree, '');
  const entries = new Map(f.plan.entries.map((e) => [e.key, e]));
  // Of a paper deleted for good here, not even the title is kept again.
  const erased = new Set(f.plan.items.flatMap((it) => (it.kind === 'erased' ? [it.itemKey] : [])));
  const hidden = (key: string): boolean => { for (let k: string | null = key, n = 0; k && n < 4; k = entries.get(k)?.parent ?? null, n++) if (erased.has(k)) return true; return false; };
  return [
    ...f.plan.entries.map((e): ZoteroLine => {
      const left = f.plan.left.get(e.key);
      return {
        key: e.key, parent: e.parent, kind: kindOf(e.itemType, f.plan.bare.has(e.key)), title: hidden(e.key) ? '' : e.title, result: left === undefined ? 'failed' : 'left-out', reason: left ?? NOT_REACHED,
        ...(e.collections.length ? { folders: e.collections.slice(0, 100).map((k) => names.get(k) ?? 'A folder that is not there any more') } : {}),
      };
    }),
    ...f.unreadable.map((title, i): ZoteroLine => ({ key: `?${i + 1}`, parent: null, kind: 'unreadable', title, result: 'failed', reason: 'Zotero’s answer for it could not be understood. Try the import again.' })),
  ];
}

type WithRecord = Extract<ItemPlan, { record: unknown }>;

export class ZoteroRun {
  private readonly chosen = new Map<string, ZoteroDecision>();
  private readonly nodes = new Map<string, { node: ZoteroTreeNode; parent: string | null }>();
  private readonly lib: string;

  /** Every decision is checked against the plan before anything is written. */
  constructor(readonly f: FetchedPlan, decisions: readonly ZoteroDecision[], private readonly opts: ZoteroApplyOptions, store: ZoteroStore) {
    this.lib = f.library.path;
    const byKey = new Map(f.plan.items.map((it) => [it.itemKey, it]));
    for (const d of decisions) {
      const it = byKey.get(d.itemKey);
      if (!it) throw new ZoteroPlanError('The import names an item the plan does not hold. Close the window and start the import again.');
      if (d.action === 'merge') {
        if (it.kind !== 'candidate' || !d.mergeInto || !it.matches.some((m) => m.workId === d.mergeInto)) throw new ZoteroPlanError(`“${it.kind === 'removed-at-source' ? it.itemKey : it.record.title || 'Untitled'}” can be merged only into a paper it may duplicate. Choose one of those shown.`);
        if (!store.work(d.mergeInto)) throw new ZoteroPlanError('The paper to merge into is no longer in the library; plan the import again.');
      } else if (d.action === 'import' && it.kind !== 'new' && it.kind !== 'candidate' && it.kind !== 'erased') {
        throw new ZoteroPlanError('Only a new item or a possible duplicate can be imported as a new paper. Choose another action for this entry.');
      } else if (d.action === 'restore' && it.kind !== 'in-trash') {
        throw new ZoteroPlanError('Only a paper in Trash can be restored. Look for it in the Library.');
      }
      this.chosen.set(d.itemKey, d);
    }
    for (const p of opts.files?.linked ?? []) if (!f.plan.folders.linked.some((x) => x.path === p)) throw new ZoteroPlanError('The import names a folder that was not shown. Close the window and start the import again.');
    const index = (xs: readonly ZoteroTreeNode[], parent: string | null) => { for (const x of xs) { this.nodes.set(x.key, { node: x, parent }); index(x.children, x.key); } };
    index(f.tree, null);
  }

  /** What happens to an item, seen with the library as it is now: the plan may be older (review M10-07). */
  private action(it: ItemPlan, s: ZoteroStore): { do: 'merge'; into: Id } | { do: 'new' | 'update' | 'place' | 'mark-removed' } | { do: 'skip'; result: ZoteroResult; reason: string; workId?: Id } {
    const d = this.chosen.get(it.itemKey);
    const skip = (result: ZoteroResult, reason: string, workId?: Id) => ({ do: 'skip' as const, result, reason, ...(workId ? { workId } : {}) });
    const chosenOut = () => skip('left-out', 'You chose to leave it out.');
    const trashed = 'Its paper is in Trash here. Restore it, or choose to restore it when you import again.';
    if (it.kind === 'removed-at-source') return d?.action === 'skip' || !s.link(this.lib, it.itemKey) ? chosenOut() : { do: 'mark-removed' };
    if (it.kind === 'unchanged') return s.work(it.workId) ? { do: 'place' } : skip('left-out', trashed);
    if (it.kind === 'update') return d?.action === 'skip' ? skip('left-out', 'You chose not to take over what changed in Zotero.', it.workId) : s.work(it.workId) ? { do: 'update' } : skip('left-out', trashed);
    if (it.kind === 'in-trash') return d?.action === 'restore' ? { do: 'update' } : skip('left-out', trashed);
    if (d?.action === 'skip') return chosenOut();
    const since = s.link(this.lib, it.itemKey);
    if (since && (s.work(since.workId) || s.inTrash(since.workId))) return skip('unchanged', 'It was imported since this import was prepared.', s.work(since.workId) ? since.workId : undefined);
    if (it.kind === 'erased') return d?.action === 'import' ? { do: 'new' } : skip('left-out', 'Its paper was deleted for good here.');
    if (it.kind === 'new' || d?.action === 'import') return { do: 'new' };
    if (d?.action === 'merge') return s.work(d.mergeInto!) ? { do: 'merge', into: d.mergeInto! } : skip('waiting', 'The paper you chose to join it with is not there any more. Import again to decide.');
    // A PDF without a record that is here already has nothing to decide: no detail of the paper changes.
    if (it.suggest && this.f.plan.bare.has(it.itemKey) && s.work(it.suggest)) return { do: 'merge', into: it.suggest };
    const first = it.matches.find((m) => s.work(m.workId)) ?? it.matches[0]!;
    return skip('waiting', `It may be a paper you have: ${MATCH[first.reason]}.${it.matches.length > 1 ? ` ${it.matches.length} papers come into question.` : ''} Import again to decide.`, first.workId);
  }

  /** The folder this file may be read from, or null. */
  private folderFor(a: PlannedAttachment): string | null {
    const { files } = this.opts;
    if (!files || a.state !== 'there' || !a.path) return null;
    if (a.kind === 'stored') return files.stored ? this.f.plan.folders.stored?.path ?? null : null;
    return files.linked.find((x) => isBelow(a.path!, x)) ?? null;
  }

  /** The files to copy before the item is applied. */
  wantedFiles(it: ItemPlan, s: ZoteroStore): { file: PlannedAttachment; folder: string }[] {
    const a = this.action(it, s);
    if (a.do === 'skip' || a.do === 'mark-removed') return [];
    return (this.f.plan.attachments.get(it.itemKey) ?? []).flatMap((file) => {
      const folder = this.folderFor(file);
      if (!folder || (!file.main && this.opts.supplements === false)) return [];
      const was = s.made('version', this.lib, file.key);
      if (was && (was.gone || (was.data.from?.version === file.version && s.fileSize(was.data.fileHash) === file.size))) return [];
      return [{ file, folder }];
    });
  }

  apply(it: ItemPlan, s: ZoteroStore, got: Got = new Map()): Step {
    const step: Step = { lines: [], counts: { ...NO_COUNTS }, read: [] };
    const a = this.action(it, s);
    if (a.do === 'mark-removed') {
      s.putLink({ ...s.link(this.lib, it.itemKey)!, removedAtSource: s.now() });
      step.counts.removed++;
      return step;
    }
    if (a.do === 'skip') return this.leave(step, it, a.result, a.reason, a.workId);
    if (a.do === 'merge') return this.join(step, it as WithRecord, s, s.work(a.into)!, got);
    if (a.do === 'new') return this.create(step, it as WithRecord, s, got);
    if (a.do === 'update') return this.update(step, it as Extract<ItemPlan, { kind: 'update' | 'in-trash' }>, s, got);
    return this.rest(step, it as WithRecord, s, s.work((it as Extract<ItemPlan, { kind: 'unchanged' }>).workId)!, got, 'unchanged');
  }

  private create(step: Step, it: WithRecord, s: ZoteroStore, got: Got): Step {
    const { record } = it;
    const bare = this.f.plan.bare.has(it.itemKey);
    if (bare) {
      // Without its file it would be a paper of a file name and nothing else.
      const file = this.f.plan.attachments.get(it.itemKey)![0]!;
      const no = this.notThere(file, got);
      if (no) return this.leave(step, it, no.file === 'not-asked' ? 'left-out' : 'failed', no.reason, undefined, no.file);
      const twin = s.otherWith((got.get(file.key) as StoredFile).hash, null);
      if (twin) return this.join(step, it, s, s.work(twin)!, got);
    }
    const work = recordToWork(record, { id: s.newId(), workspaceId: s.workspaceId(), addedBy: s.ownerId(), addedAt: s.now(), importedFrom: 'zotero', tagId: () => '' });
    work.tags = this.tags(it, s);
    if (bare) work.metadataReview = 'file-name';
    // The key and where it came from are kept as Zotero has them (REQ-ZOT-05); Extra's other key stays an alias.
    if (record.citationKey) work.keySource = record.keySource ?? 'user';
    if (record.keyConflict) work.keyAliases = [record.keyConflict.extra];
    s.putWork(work);
    s.forgive(this.lib, it.itemKey);
    step.counts.imported++;
    return this.rest(step, it, s, work, got, 'new', bare ? ['A PDF without a record in Zotero. Check the details that were read from it.'] : []);
  }

  /** An item that is a paper here already. A file name says nothing better than what the paper has. */
  private join(step: Step, it: WithRecord, s: ZoteroStore, target: Work, got: Got): Step {
    const bare = this.f.plan.bare.has(it.itemKey);
    const work = bare ? { ...target, tags: [...new Set([...target.tags, ...this.tags(it, s)])] } : noteSources(target, mergeRecordInto(target, it.record, this.tags(it, s)), 'zotero');
    s.putWork(work);
    s.forgive(this.lib, it.itemKey);
    step.counts.merged++;
    return this.rest(step, it, s, work, got, 'joined', bare ? ['The same PDF was here already.'] : []);
  }

  private update(step: Step, it: Extract<ItemPlan, { kind: 'update' | 'in-trash' }>, s: ZoteroStore, got: Got): Step {
    if (it.kind === 'in-trash' && !s.work(it.workId) && !s.restoreWork(it.workId)) return this.leave(step, it, 'left-out', 'Its paper was merged with another. Restore it in Trash.');
    const w = s.work(it.workId);
    if (!w) return this.leave(step, it, 'left-out', 'Its paper is not there any more.');
    // Only fields still as they were when planned: a change made since then is kept.
    const changes = Object.fromEntries(Object.entries(it.changes).filter(([k]) => same(w[k as ImportedField], it.base[k as ImportedField]))) as Partial<ImportedFields>;
    const work: Work = { ...w, ...(changes as Partial<Work>), tags: [...new Set([...w.tags, ...this.tags(it, s)])] };
    for (const k of [...OPTIONAL_TEXT, 'editors'] as const) if (k in changes && !changes[k]) delete work[k];
    // Zotero never takes away what a person said, nor the mark of a paper that is not public (U-36).
    work.status = w.status;
    if (changes.status !== undefined) takeStatus(work, changes.status);
    s.putWork(noteSources(w, work, 'zotero'));
    step.counts.updated++;
    const emptied = it.kept.filter((k) => k.source === null || k.source === '' || (Array.isArray(k.source) && !k.source.length));
    const mine = it.kept.filter((k) => !emptied.includes(k));
    return this.rest(step, it, s, work, got, 'updated', [
      ...(mine.length ? [`Kept as you wrote it: ${mine.map((k) => k.field).join(', ')}.`] : []),
      ...(emptied.length ? [`Kept, although Zotero has none now: ${emptied.map((k) => k.field).join(', ')}.`] : []),
    ]);
  }

  private tags(it: WithRecord, s: ZoteroStore): Id[] {
    if (!this.opts.tags) return [];
    const own = new Set(this.opts.ownTags === false ? it.record.ownTags : []);
    return [...new Set(it.record.tags.filter((n) => n.trim() && !own.has(n)).map((n) => s.tagId(n)))];
  }

  fail(it: ItemPlan, reason: string): Step { return this.leave({ lines: [], counts: { ...NO_COUNTS }, read: [] }, it, 'failed', reason); }

  /** An item that does not come in, and with it everything that belongs to it. */
  private leave(step: Step, it: ItemPlan, result: ZoteroResult, reason: string, workId?: Id, file?: ZoteroFileState): Step {
    step.counts.skipped++;
    if (result === 'waiting') step.counts.waiting++;
    if (it.kind === 'removed-at-source') return step;
    const below: ZoteroResult = result === 'waiting' ? 'waiting' : 'left-out';
    const why = result === 'waiting' ? 'It waits with its paper.' : result === 'unchanged' ? reason : 'Its paper was not imported.';
    const { notes, attachments, marks, bare } = this.f.plan;
    step.lines.push({ key: it.itemKey, result, reason, ...(workId ? { workId } : {}), ...(file ? { file } : {}) });
    for (const n of notes.get(it.itemKey) ?? []) step.lines.push({ key: n.key, result: below, reason: why });
    for (const a of attachments.get(it.itemKey) ?? []) {
      if (!bare.has(a.key)) step.lines.push({ key: a.key, result: below, reason: why });
      for (const m of marks.get(a.key) ?? []) step.lines.push({ key: m.key, result: below, reason: why });
    }
    return step;
  }

  /** Everything that belongs to a paper that is now in the library. */
  private rest(step: Step, it: WithRecord, s: ZoteroStore, work: Work, got: Got, result: ZoteroResult, reasons: string[] = []): Step {
    const said = [...(this.f.plan.said.get(it.itemKey) ?? []), ...reasons];
    if (result !== 'unchanged') {
      const old = s.link(this.lib, it.itemKey);
      s.putLink({ id: old?.id ?? s.newId(), workId: work.id, instance: 'local', library: this.lib, itemKey: it.itemKey, version: it.record.zoteroVersion, imported: importedFields(it.record), removedAtSource: null });
    }
    this.place(step, s, work.id, it.itemKey);
    this.notes(step, s, work.id, it.itemKey);
    const bare = this.f.plan.bare.has(it.itemKey);
    let state: ZoteroFileState | undefined;
    for (const a of this.f.plan.attachments.get(it.itemKey) ?? []) {
      const { line, versionId } = this.file(step, s, work.id, a, got);
      if (!bare) step.lines.push({ ...line, workId: work.id });
      else { state = line.file; if (line.result === 'failed' || line.result === 'left-out') said.push(line.reason); }
      this.marks(step, s, work.id, a, versionId);
    }
    step.lines.push({ key: it.itemKey, result, reason: said.join(' '), workId: work.id, title: work.title || it.record.title, ...(state ? { file: state } : {}) });
    return step;
  }

  /** Why a file cannot come in, or null when it was copied. */
  private notThere(a: PlannedAttachment, got: Got): NotCopied | null {
    const no = (file: ZoteroFileState, reason: string): NotCopied => ({ ok: false, file, reason });
    if (a.state === 'link') return no('link', a.url ? `Only a web address: ${a.url.slice(0, 500)}` : 'Only a web address.');
    if (a.state === 'web-page') return no('web-page', 'A web page that Zotero saved. ResearchBase brings along PDFs and other documents.');
    if (!this.opts.files) return no('not-asked', 'You chose not to bring files along.');
    if (!a.main && this.opts.supplements === false) return no('not-asked', 'You chose not to bring further files along.');
    if (a.state === 'not-here') return no('not-here', 'The file is not on this computer. Open it once in Zotero, then import again.');
    if (a.state === 'moved') return no('moved', 'The file is not where Zotero expects it. Put it back, or correct its place in Zotero, then import again.');
    if (a.atTop) return no('refused', 'It lies at the top of a drive or in a main folder of this computer, and ResearchBase asks for no such place as a whole. Move it into a folder of its own in Zotero, or add it by hand.');
    if (a.state === 'refused') return no('refused', 'It lies where ResearchBase reads nothing: on another computer, or outside Zotero’s own folder. Add it by hand.');
    if (!this.folderFor(a)) return no('not-asked', 'You did not allow ResearchBase to read its folder.');
    const g = got.get(a.key);
    return !g ? no('unreadable', 'The file was not copied. Import again.') : 'ok' in g ? g : null;
  }

  private file(step: Step, s: ZoteroStore, workId: Id, a: PlannedAttachment, got: Got): { line: LineChange; versionId: Id | null } {
    const line = (result: ZoteroResult, file: ZoteroFileState, reason = ''): LineChange => ({ key: a.key, result, file, reason });
    const was = s.made('version', this.lib, a.key);
    if (was?.gone) return { line: line('left-out', 'not-asked', 'You removed this file here.'), versionId: null };
    const here = got.get(a.key);
    if (!here || 'ok' in here) {
      if (was) return { line: line('unchanged', 'here', was.data.workId === workId ? '' : 'It belongs to another paper here, as you arranged it.'), versionId: was.data.id };
      const no = this.notThere(a, got)!;
      return { line: line(no.file === 'link' || no.file === 'web-page' || no.file === 'not-asked' ? 'left-out' : 'failed', no.file, no.reason), versionId: null };
    }
    const from: FromZotero = { library: this.lib, key: a.key, version: a.version };
    if (was && was.data.fileHash === here.hash) {
      s.put('version', { ...was.data, from });
      return { line: line('unchanged', 'here'), versionId: was.data.id };
    }
    const owner = was?.data.workId ?? workId;
    const mine = s.versions(owner);
    const twin = mine.find((v) => v.fileHash === here.hash);
    if (twin) {
      s.put('version', { ...twin, from });
      return { line: line('unchanged', 'here', 'This very file was here already.'), versionId: twin.id };
    }
    // A PDF that the paper has already stays the one that opens.
    const pdfs = mine.filter((v) => v.kind === 'pdf').length;
    const kind = was ? was.data.kind : a.isPdf && a.main && !pdfs ? 'pdf' : 'supplement';
    const label = kind === 'supplement' ? a.title || a.name : pdfs ? `Version ${pdfs + 1}` : 'Original';
    const id = s.newId();
    const other = s.otherWith(here.hash, owner);
    s.addVersion({ id, workId: owner, label: label.slice(0, 200), fileHash: here.hash, pages: 0, sizeMb: Math.round((here.size / 1048576) * 100) / 100, addedAt: s.now(), kind, fileName: a.name, from }, a.isPdf);
    if (a.isPdf) step.read.push(id);
    step.counts.files++;
    const reasons = [
      was ? 'The file was changed in Zotero. The earlier one is kept.' : '',
      !was && a.isPdf && a.main && pdfs ? 'The paper had a PDF already, which stays the one that opens. This one is kept beside it.' : '',
      other ? 'The same file also belongs to another paper here. If the two are one paper, merge them.' : '',
    ];
    return { line: line(was ? 'updated' : 'new', 'here', reasons.filter(Boolean).join(' ')), versionId: id };
  }

  private notes(step: Step, s: ZoteroStore, workId: Id, itemKey: string): void {
    for (const n of this.f.plan.notes.get(itemKey) ?? []) {
      const line = (result: ZoteroResult, reason = '') => step.lines.push({ key: n.key, result, reason, workId });
      if (!this.opts.notes) { line('left-out', 'You chose not to bring notes along.'); continue; }
      const body = n.text.slice(0, 200_000);
      const origin: PaperNote['origin'] = { kind: 'zotero', library: this.lib, itemKey: n.key, version: n.version, was: hashOf(body) };
      const had = s.made('note', this.lib, n.key);
      if (!had) {
        s.put('note', { id: s.newId(), workId, body, origin, authorId: s.ownerId(), createdAt: s.now() });
        step.counts.notes++;
        line('new', body.length < n.text.length ? 'It was longer than 200,000 letters and is cut there.' : '');
      } else if (had.gone) line('left-out', 'You deleted it here.');
      else if (had.data.body === body) line('unchanged');
      else if (had.data.origin.kind === 'zotero' && had.data.origin.was === hashOf(had.data.body)) { s.put('note', { ...had.data, body, origin }); line('updated'); } else line('unchanged', 'It differs from Zotero’s; yours stays.');
    }
  }

  private marks(step: Step, s: ZoteroStore, workId: Id, a: PlannedAttachment, versionId: Id | null): void {
    const marks = this.f.plan.marks.get(a.key) ?? [];
    if (!marks.length) return;
    const later: ZoteroMark[] = [];
    const map = versionId && this.opts.marks !== false ? s.text(versionId) : null;
    for (const m of marks) {
      const line = (result: ZoteroResult, reason = '') => step.lines.push({ key: m.key, result, reason, workId });
      if (this.opts.marks === false) { line('left-out', 'You chose not to bring annotations along.'); continue; }
      const had = s.made('annotation', this.lib, m.key);
      if (had?.gone) line('left-out', 'You deleted it here.');
      else if (had) {
        const body = markBody(m, had.data.anchor);
        if (had.data.body === body) line('unchanged');
        else if (had.data.from?.was === hashOf(had.data.body)) { s.put('annotation', { ...had.data, body, from: { ...had.data.from!, was: hashOf(body) } }); line('updated'); } else line('unchanged', 'It differs from Zotero’s; yours stays.');
      } else if (!versionId) line('left-out', 'Its file is not here.');
      else if (!map) { later.push(m); line('new', PLACED_LATER); } else {
        const made = markToAnnotation(m, map, versionId, workId, this.lib, s);
        if (made) { s.put('annotation', made); step.counts.marks++; line('new'); } else line('failed', NO_SUCH_PAGE);
      }
    }
    if (!later.length) return;
    const w = s.waiting(versionId!);
    const keys = new Set(later.map((m) => m.key));
    s.putWaiting({ id: w?.id ?? s.newId(), workId, versionId: versionId!, library: this.lib, marks: [...(w?.marks ?? []).filter((m) => !keys.has(m.key)), ...later] });
    step.counts.marks += later.length;
  }

  private selected(key: string): boolean { return this.f.collections === null || this.f.collections.has(key); }

  /** The folder of a collection, made when it is not there yet; a parent outside the selection stands for the destination. */
  private folders(step: Step, s: ZoteroStore): { of: Map<string, Id>; folder: (key: string) => Id | null } {
    const dest = this.opts.destination;
    const of = new Map<string, Id>();
    if (dest.projectId) for (const l of [...s.collectionLinks()]) {
      if (l.library !== this.lib || l.projectId !== dest.projectId) continue;
      if (s.collection(l.collectionId)) of.set(l.collectionKey, l.collectionId);
      else s.removeCollectionLink(l.id);
    }
    const folder = (key: string): Id | null => {
      if (!dest.projectId) return null;
      const have = of.get(key);
      if (have) return have;
      const n = this.nodes.get(key);
      if (!n) return null;
      const parentId = n.parent !== null && this.selected(n.parent) ? folder(n.parent) : dest.collectionId;
      const c: Collection = { id: s.newId(), projectId: dest.projectId, parentId, name: n.node.name.trim().slice(0, 200) || 'Zotero folder', restrictedTo: null };
      s.createCollection(c);
      s.putCollectionLink({ id: s.newId(), library: this.lib, collectionKey: key, projectId: dest.projectId, collectionId: c.id });
      of.set(key, c.id);
      step.counts.folders++;
      return c.id;
    };
    return { of, folder };
  }

  private place(step: Step, s: ZoteroStore, workId: Id, itemKey: string): void {
    const dest = this.opts.destination;
    if (!dest.projectId) return;
    const { of, folder } = this.folders(step, s);
    const want = new Set((this.f.plan.memberships.get(itemKey) ?? []).map((k) => folder(k)).filter((x): x is Id => !!x));
    const have = s.memberships(workId).filter((m) => m.projectId === dest.projectId);
    // A moved item: memberships in this library's folders within the selection follow Zotero.
    const scope = new Set([...of.entries()].filter(([k]) => this.selected(k)).map(([, id]) => id));
    const gone = have.filter((m) => m.collectionId && scope.has(m.collectionId) && !want.has(m.collectionId));
    for (const m of gone) s.removeMembership(workId, m.projectId, m.collectionId!);
    const left = have.filter((m) => !gone.includes(m));
    const haveIds = new Set(left.map((m) => m.collectionId));
    const add = (collectionId: Id | null) => s.addMembership({ workId, projectId: dest.projectId!, collectionId, addedBy: s.ownerId(), addedAt: s.now() });
    for (const id of want) if (!haveIds.has(id)) add(id);
    // An item in none of the selected folders (imported earlier, now moved out of them) still belongs to the project:
    // it goes where an import without folders puts it, the destination (review M10-08; D-55).
    if (!want.size && !left.length) add(dest.collectionId);
  }

  /** What belongs to no item: folders that hold nothing yet (D-55, review M10-08), and notes of their own. */
  finish(s: ZoteroStore): Step {
    const step: Step = { lines: [], counts: { ...NO_COUNTS }, read: [] };
    if (this.opts.destination.projectId) {
      const { folder } = this.folders(step, s);
      for (const key of this.nodes.keys()) if (this.selected(key)) folder(key);
    }
    for (const n of this.f.plan.ownNotes) {
      const line = (result: ZoteroResult, reason = '') => step.lines.push({ key: n.key, result, reason });
      if (!this.opts.notes) { line('left-out', 'You chose not to bring notes along.'); continue; }
      const body = n.text.slice(0, 200_000);
      const from: FromZotero = { library: this.lib, key: n.key, version: n.version, was: hashOf(body) };
      const had = s.made('wiki', this.lib, n.key);
      const page = (title: string) => `It is the wiki page “${title}”.`;
      if (!had) {
        const title = s.pageTitle(body.split('\n')[0]!);
        s.put('wiki', { id: s.newId(), workspaceId: s.workspaceId(), title, body, tags: [], parentId: null, audience: { kind: 'private' }, history: [], updatedAt: s.now(), updatedBy: s.ownerId(), serverVersion: 0, from });
        step.counts.pages++;
        line('new', page(title));
      } else if (had.gone) line('left-out', 'You deleted its wiki page here.');
      else if (had.data.body === body) line('unchanged', page(had.data.title));
      else if (had.data.from?.was === hashOf(had.data.body)) { s.put('wiki', { ...had.data, body, from, updatedAt: s.now(), updatedBy: s.ownerId() }); line('updated', page(had.data.title)); } else line('unchanged', `${page(had.data.title)} It differs from Zotero’s; yours stays.`);
    }
    return step;
  }
}

/** A mark as a note here. What its colour means is the person's own, so it gets no kind but “note”, and keeps its colour. */
export function markToAnnotation(m: ZoteroMark, map: PageTextMap, versionId: Id, workId: Id, library: string, s: Pick<ZoteroStore, 'newId' | 'ownerId' | 'now'>): Annotation | null {
  const anchor = placeMark(map, versionId, m);
  if (!anchor) return null;
  const body = markBody(m, anchor);
  return {
    id: s.newId(), workId, authorId: s.ownerId(), anchor, category: 'note', body, ...(m.colour ? { colour: m.colour } : {}), ...(m.type === 'underline' ? { underline: true as const } : {}),
    from: { library, key: m.key, version: null, was: hashOf(body) }, audience: { kind: 'private' }, createdAt: s.now(), replies: [],
  };
}

export function addCounts(to: Counts, more: Readonly<Counts>): void {
  for (const k of Object.keys(to) as Counted[]) to[k] += more[k];
}

/** The whole plan in one go, without files: what the rules say, for the tests. */
export function applyZoteroPlan(f: FetchedPlan, decisions: readonly ZoteroDecision[], opts: ZoteroApplyOptions, store: ZoteroStore): ZoteroApplyResult {
  const run = new ZoteroRun(f, decisions, opts, store);
  const res = { ...NO_COUNTS };
  for (const it of f.plan.items) addCounts(res, run.apply(it, store).counts);
  addCounts(res, run.finish(store).counts);
  return res;
}
/** What an import from Zotero did, in one sentence. */
export function importSaid(r: ZoteroApplyResult, library: string): string {
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const parts = [`${n(r.imported, 'paper')} imported from Zotero (${library})`];
  if (r.files) parts.push(`${n(r.files, 'file')} copied`);
  if (r.updated) parts.push(`${r.updated} updated`);
  if (r.merged) parts.push(`${r.merged} merged into papers already in your library`);
  if (r.removed) parts.push(`${r.removed} marked as removed in Zotero`);
  if (r.notes) parts.push(`${n(r.notes, 'note')} added`);
  if (r.marks) parts.push(`${n(r.marks, 'annotation')} added`);
  if (r.pages) parts.push(`${n(r.pages, 'wiki page')} added`);
  if (r.folders) parts.push(`${n(r.folders, 'folder')} created`);
  if (r.waiting) parts.push(`${r.waiting} waiting for your decision`);
  if (r.skipped > r.waiting) parts.push(`${r.skipped - r.waiting} skipped`);
  return `${parts.join(', ')}.`;
}
