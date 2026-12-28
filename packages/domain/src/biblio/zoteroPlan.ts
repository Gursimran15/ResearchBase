import type { Author, EntryType, Id, IsoDate, PublicationStatus } from '../types';
import { optionalDetails, type OptionalDetails } from './fields';
import { checkRecord } from './fileImport';
import { CHILD_TYPES, noteText, zoteroItemToRecord, type ZoteroItemData, type ZoteroItemRecord } from './zotero';
import { deepEnough, folderOfPath, foldersOf, localPath, nameOfPath, samePath, storageOf, type NamedFolder } from './zoteroFiles';
import { markOf, type ZoteroMark } from './zoteroMarks';

/**
 * What a Zotero import or a linked-collection update will do, decided before anything is written (ZOTERO.md "Rules
 * for linked collections", corrections P1-7). Pure: the core fetches the items through the gateway and applies the
 * plan in one transaction per batch.
 *
 * - An item already imported from the same library (source link) is linked, never duplicated. A field the user
 *   corrected in ResearchBase is not overwritten; the difference is reported.
 * - Other matches (DOI, arXiv identifier, the same file, title with first author and year, or the title alone where the
 *   details here are unchecked) are candidates the user decides on; nothing is merged automatically, so distinct
 *   versions sharing a DOI stay distinct.
 * - A PDF without a record is a paper of its own. An item whose paper was deleted for good here waits for the user.
 * - Every entry that is not planned is named in `left`, with the reason (REQ-ZOT-09).
 * - An item deleted in Zotero is marked removed at the source; the paper and its notes stay.
 * - Citation keys are kept as they are; a key another paper already uses is reported, never changed.
 */

/** Values last imported for a work, compared on the next update. */
export interface ImportedFields extends OptionalDetails {
  entryType: EntryType;
  title: string;
  authors: Author[];
  year: number | null;
  venue: string;
  abstract: string;
  status: PublicationStatus;
}
export const IMPORTED_FIELDS = ['entryType', 'title', 'authors', 'editors', 'year', 'venue', 'volume', 'number', 'pages', 'publisher', 'series', 'doi', 'arxiv', 'url', 'abstract', 'status'] as const satisfies readonly (keyof ImportedFields)[];
export type ImportedField = (typeof IMPORTED_FIELDS)[number];

/** The private record of where an imported work came from (DATA_MODEL "Identifiers"). */
export interface ZoteroSourceLink {
  workId: Id;
  /** `local` for the desktop application's API; web cursors are kept apart. */
  instance: 'local' | 'web';
  /** `users/0` or `groups/<id>`. */
  library: string;
  itemKey: string;
  version: number | null;
  imported: ImportedFields;
  removedAtSource: IsoDate | null;
}

/** The parts of an existing work the plan compares. */
export type ExistingWork = ImportedFields & { id: Id; citationKey: string; metadataReview?: string };

export type MatchReason = 'doi' | 'arxiv' | 'same-file' | 'title-author-year' | 'title';
/** `sure`: more than a title speaks for it, so it may be joined together with others in one step. */
export interface PlanMatch { workId: Id; reason: MatchReason; sure: boolean }

export interface PlannedAttachment {
  key: string;
  /** `stored`: a copy Zotero keeps, which the importer may request. `linked`: a path on the user's disk, never read from Zotero's data. */
  kind: 'stored' | 'linked' | 'link-only';
  title: string;
  isPdf: boolean;
  /** Where its file is. Only `there` can be copied, once the person allowed its folder. */
  state: 'there' | 'not-here' | 'moved' | 'refused' | 'link' | 'web-page';
  /** A linked file at the top of a drive: reading it would need leave for the whole drive. */
  atTop?: true;
  path: string | null;
  size: number | null;
  name: string;
  version: number | null;
  /** Of an attachment that is only a web address. */
  url: string;
  /** The PDF that is read as the paper itself; the others are further files. */
  main: boolean;
}
/** The folders files would be read from, shown to the person before anything is. */
export interface PlannedFolders { stored: NamedFolder | null; linked: NamedFolder[] }

export type ItemPlan =
  | { kind: 'new'; itemKey: string; record: ZoteroItemRecord; keyCollision: Id[] }
  /** `base`: the paper's values of the changed fields when planned; a field changed since then is left alone (M10-07). */
  | { kind: 'update'; itemKey: string; workId: Id; version: number | null; changes: Partial<ImportedFields>; base: Partial<ImportedFields>; kept: { field: ImportedField; local: unknown; source: unknown }[]; record: ZoteroItemRecord }
  /** Imported earlier, and its paper is now in Trash: skipped unless the user restores it, then updated (M10-01). */
  | { kind: 'in-trash'; itemKey: string; workId: Id; version: number | null; changes: Partial<ImportedFields>; base: Partial<ImportedFields>; kept: { field: ImportedField; local: unknown; source: unknown }[]; record: ZoteroItemRecord }
  | { kind: 'unchanged'; itemKey: string; workId: Id; record: ZoteroItemRecord }
  /** `suggest`: the one paper it is surely, and no other item fits that paper. */
  | { kind: 'candidate'; itemKey: string; record: ZoteroItemRecord; matches: PlanMatch[]; suggest?: Id; keyCollision: Id[] }
  /** Its paper was deleted for good here: brought back only on the person's word. */
  | { kind: 'erased'; itemKey: string; record: ZoteroItemRecord; keyCollision: Id[] }
  | { kind: 'removed-at-source'; itemKey: string; workId: Id };

export interface ZoteroPlan {
  items: ItemPlan[];
  /** Child notes as plain text, by parent item key. */
  notes: Map<string, { key: string; text: string; version: number | null }[]>;
  /** Notes that belong to no item; they become wiki pages. */
  ownNotes: { key: string; text: string; version: number | null }[];
  attachments: Map<string, PlannedAttachment[]>;
  /** Annotation items by parent attachment key (imported where supported). */
  annotations: Map<string, number>;
  marks: Map<string, ZoteroMark[]>;
  folders: PlannedFolders;
  /** Items that are a PDF without a record. */
  bare: Set<string>;
  /** What was cut or left out of an item's details, by its key. */
  said: Map<string, string[]>;
  /** Why an entry is not part of the plan, by its key. */
  left: Map<string, string>;
  /** The title of every entry, for the report. */
  entries: { key: string; parent: string | null; itemType: string; title: string; collections: string[] }[];
  /** Membership edges: item key to the selected collection keys that hold it. */
  memberships: Map<string, string[]>;
  counts: { new: number; update: number; unchanged: number; candidate: number; removed: number; inTrash: number; notes: number; attachments: number; standaloneNotes: number; keyConflicts: number; erased: number; bare: number };
  warnings: string[];
}

export interface PlanInput {
  library: string;
  instance: 'local' | 'web';
  items: readonly ZoteroItemData[];
  /** Keys reported deleted at the source (items in Zotero's trash are also treated as deleted). */
  deletedKeys?: readonly string[];
  /** The collection keys selected (with descendants already added); null when a whole library is imported. */
  collections: ReadonlySet<string> | null;
  links: readonly ZoteroSourceLink[];
  works: readonly ExistingWork[];
  /** Papers in Trash: an item linked to one is planned as `in-trash`, never imported again silently (M10-01). */
  trashed?: readonly ExistingWork[];
  /** Keys of items whose papers were deleted for good here. */
  erased?: ReadonlySet<string>;
  /** Papers here that have the very file of an attachment, by its key. */
  sameFile?: ReadonlyMap<string, readonly Id[]>;
  /** The paper that a file or note of Zotero was imported to earlier, by its key. */
  partOf?: ReadonlyMap<string, Id>;
  /** Whether a paper's first pages name this person and year. */
  inText?: (workId: Id, family: string, year: number) => boolean;
}

export const normDoi = (d: string | undefined) => (d ? d.trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '').replace(/^doi:\s*/, '') : '');
export const normArxiv = (a: string | undefined) => (a ? a.trim().toLowerCase().replace(/^arxiv:\s*/, '').replace(/v\d+$/, '') : '');
export const normTitle = (t: string) => t.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const firstFamily = (as: readonly Author[]) => (as[0] ? normTitle(as[0].family) : '');

/** Two field values are the same when they serialize the same; an absent optional field equals an empty one. */
export function same(a: unknown, b: unknown): boolean {
  const n = (v: unknown) => (v === undefined || v === '' ? '' : JSON.stringify(v));
  return n(a) === n(b);
}

export function importedFields(r: ZoteroItemRecord): ImportedFields {
  const out: ImportedFields = { entryType: r.entryType, title: r.title, authors: r.authors.map((a) => ({ ...a })), year: r.year, venue: r.venue, abstract: r.abstract, status: r.status, ...optionalDetails(r) };
  return out;
}

/**
 * A Zotero item as a record held to the same checks and limits as a file's or a lookup's (`checkRecord`, review
 * M10-03), so an imported paper can be edited in Details without repair. The Zotero-only fields are kept; what was cut
 * or left out is said in the plan's warnings.
 */
function checkedRecord(d: ZoteroItemData, warnings: string[]): ZoteroItemRecord | null {
  const raw = zoteroItemToRecord(d);
  if (!raw) return null;
  const label = raw.title ? `“${raw.title.slice(0, 60)}${raw.title.length > 60 ? '…' : ''}”` : `item ${d.key}`;
  const checked = checkRecord(raw, label, warnings);
  if (typeof checked === 'string') return null;
  return { ...checked, keySource: raw.keySource, keyConflict: raw.keyConflict, zoteroKey: raw.zoteroKey, zoteroVersion: raw.zoteroVersion, collections: raw.collections, ownTags: raw.ownTags };
}

const isPdfFile = (d: ZoteroItemData) => d.contentType === 'application/pdf' || (!d.contentType && /\.pdf$/i.test(d.filename ?? d.path ?? d.title ?? ''));
/** A PDF that lies in Zotero by itself: a paper whose details nobody has written down yet. */
const isBare = (d: ZoteroItemData) => d.itemType === 'attachment' && !d.parentItem && d.linkMode !== 'linked_url' && isPdfFile(d);

function bareRecord(d: ZoteroItemData): ZoteroItemRecord {
  const name = (d.filename ?? (d.path ? nameOfPath(d.path.replace(/\\/g, '/')) : '')) || d.title || '';
  return {
    entryType: 'misc', title: name.replace(/\.pdf$/i, '').replace(/_+/g, ' ').trim().slice(0, 300) || 'Untitled PDF', authors: [], year: null, venue: '', abstract: '', citationKey: '', status: 'unknown',
    tags: [...new Set((d.tags ?? []).map((t) => t.tag.trim()).filter(Boolean))], ownTags: [], keySource: null, keyConflict: null, zoteroKey: d.key, zoteroVersion: typeof d.version === 'number' ? d.version : null, collections: [...(d.collections ?? [])],
  };
}

function plannedFile(c: ZoteroItemData): PlannedAttachment {
  const kind: PlannedAttachment['kind'] = c.linkMode === 'imported_file' || c.linkMode === 'imported_url' ? 'stored' : c.linkMode === 'linked_file' ? 'linked' : 'link-only';
  const out: PlannedAttachment = { key: c.key, kind, title: (c.title ?? c.filename ?? '').slice(0, 300), isPdf: isPdfFile(c), state: 'link', path: null, size: c.file?.size ?? null, name: (c.filename ?? c.title ?? c.key).slice(0, 300), version: c.version ?? null, url: /^https?:\/\//i.test(c.url ?? '') ? c.url! : '', main: false };
  if (kind === 'link-only') return out;
  if (/^(?:text\/html|application\/xhtml)/i.test(c.contentType ?? '')) return { ...out, state: 'web-page' };
  const gone = kind === 'stored' ? 'not-here' : 'moved';
  if (!c.file?.url) return { ...out, state: gone };
  const at = localPath(c.file.url);
  if ('refused' in at) return { ...out, state: 'refused' };
  if (kind === 'stored' && !storageOf(at.path, c.key)) return { ...out, state: 'refused' };
  if (kind === 'linked' && !deepEnough(folderOfPath(at.path))) return { ...out, state: 'refused', atTop: true };
  return { ...out, path: at.path, name: nameOfPath(at.path).slice(0, 300), state: c.file.size === null ? gone : 'there' };
}

export function planZoteroImport(input: PlanInput): ZoteroPlan {
  const warnings: string[] = [];
  const links = new Map<string, ZoteroSourceLink>();
  for (const l of input.links) if (l.library === input.library && l.instance === input.instance) links.set(l.itemKey, l);
  const works = new Map(input.works.map((w) => [w.id, w]));
  const trashed = new Map((input.trashed ?? []).map((w) => [w.id, w]));
  const byDoi = new Map<string, Id[]>();
  const byArxiv = new Map<string, Id[]>();
  const byTay = new Map<string, Id[]>();
  const byKey = new Map<string, Id[]>();
  const byTitle = new Map<string, Id[]>();
  const add = (m: Map<string, Id[]>, k: string, id: Id) => { if (k) (m.get(k) ?? m.set(k, []).get(k)!).push(id); };
  for (const w of input.works) {
    add(byDoi, normDoi(w.doi), w.id);
    add(byArxiv, normArxiv(w.arxiv), w.id);
    if (w.year !== null && normTitle(w.title)) add(byTay, `${normTitle(w.title)}|${firstFamily(w.authors)}|${w.year}`, w.id);
    add(byKey, w.citationKey, w.id);
    if (w.metadataReview) add(byTitle, normTitle(w.title), w.id);
  }

  const deleted = new Set(input.deletedKeys ?? []);
  const parents: ZoteroItemData[] = [];
  const children: ZoteroItemData[] = [];
  const seenKeys = new Set<string>();
  for (const it of input.items) {
    if (seenKeys.has(it.key)) { warnings.push(`Item ${it.key} appeared twice; the first copy is used.`); continue; }
    seenKeys.add(it.key);
    if (it.deleted) deleted.add(it.key);
    (CHILD_TYPES.has(it.itemType) && !isBare(it) ? children : parents).push(it);
  }
  const filesOf = new Map<string, string[]>();
  for (const c of children) if (c.itemType === 'attachment' && c.parentItem) add(filesOf, c.parentItem, c.key);

  const plan: ZoteroPlan = { items: [], notes: new Map(), attachments: new Map(), annotations: new Map(), marks: new Map(), ownNotes: [], folders: { stored: null, linked: [] }, bare: new Set(), left: new Map(), said: new Map(), entries: [], memberships: new Map(), counts: { new: 0, update: 0, unchanged: 0, candidate: 0, removed: 0, inTrash: 0, notes: 0, attachments: 0, standaloneNotes: 0, keyConflicts: 0, erased: 0, bare: 0 }, warnings };
  const outside = 'It lies in none of the folders you chose.';
  const included = new Set<string>();

  for (const d of parents) {
    if (deleted.has(d.key)) { plan.left.set(d.key, 'It is in Zotero’s trash.'); continue; }
    const inSel = input.collections === null ? [...(d.collections ?? [])] : (d.collections ?? []).filter((c) => input.collections!.has(c));
    // An item outside the selection is left alone, unless it was imported before (its update still applies).
    if (input.collections !== null && inSel.length === 0 && !links.has(d.key)) { plan.left.set(d.key, d.collections?.length ? outside : 'It lies in no folder of Zotero, and only folders were chosen.'); continue; }
    const bare = d.itemType === 'attachment';
    const said: string[] = [];
    const record = bare ? bareRecord(d) : checkedRecord(d, said);
    if (said.length) { warnings.push(...said); plan.said.set(d.key, said); }
    if (!record) { plan.left.set(d.key, 'It has neither title nor authors, or could not be read.'); continue; }
    included.add(d.key);
    if (bare) { plan.bare.add(d.key); plan.counts.bare++; }
    if (inSel.length) plan.memberships.set(d.key, inSel);
    if (record.keyConflict) plan.counts.keyConflicts++;
    const link = links.get(d.key);
    const work = link ? works.get(link.workId) : undefined;
    const diff = (w: ExistingWork, l: ZoteroSourceLink) => {
      const src = importedFields(record);
      const changes: Partial<ImportedFields> = {};
      const base: Partial<ImportedFields> = {};
      const kept: { field: ImportedField; local: unknown; source: unknown }[] = [];
      for (const f of IMPORTED_FIELDS) {
        if (same(src[f], l.imported[f])) continue; // unchanged at the source
        // Emptied in Zotero: a value here is never replaced by nothing; it is kept and said (Run 4 W1, REQ-LIB-14).
        if (blank(src[f]) && !blank(w[f])) { kept.push({ field: f, local: w[f], source: null }); continue; }
        if (same(w[f], l.imported[f])) {
          // Not corrected locally: the source's value is taken.
          (changes as Record<string, unknown>)[f] = src[f];
          (base as Record<string, unknown>)[f] = w[f];
        } else if (!same(w[f], src[f])) kept.push({ field: f, local: w[f], source: src[f] });
      }
      return { changes, base, kept };
    };
    const binned = link && !work ? trashed.get(link.workId) : undefined;
    if (link && binned) {
      plan.items.push({ kind: 'in-trash', itemKey: d.key, workId: binned.id, version: record.zoteroVersion, ...diff(binned, link), record });
      plan.counts.inTrash++;
      continue;
    }
    if (link && work) {
      if (link.removedAtSource === null && link.version !== null && record.zoteroVersion !== null && record.zoteroVersion <= link.version) {
        plan.items.push({ kind: 'unchanged', itemKey: d.key, workId: work.id, record });
        plan.counts.unchanged++;
        continue;
      }
      const u = diff(work, link);
      const anything = Object.keys(u.changes).length > 0 || u.kept.length > 0 || link.removedAtSource !== null || link.version !== record.zoteroVersion;
      plan.items.push(anything ? { kind: 'update', itemKey: d.key, workId: work.id, version: record.zoteroVersion, ...u, record } : { kind: 'unchanged', itemKey: d.key, workId: work.id, record });
      plan.counts[anything ? 'update' : 'unchanged']++;
      continue;
    }
    if (link && !work) warnings.push(`A paper imported earlier from item ${d.key} no longer exists; the item is offered again as new.`);
    const matches: PlanMatch[] = [];
    const seen = new Set<Id>();
    const push = (ids: readonly Id[] | undefined, reason: MatchReason, sure = true) => { for (const id of ids ?? []) if (!seen.has(id) && works.has(id)) { seen.add(id); matches.push({ workId: id, reason, sure }); } };
    push(byDoi.get(normDoi(record.doi)), 'doi');
    push(byArxiv.get(normArxiv(record.arxiv)), 'arxiv');
    if (record.year !== null && normTitle(record.title)) push(byTay.get(`${normTitle(record.title)}|${firstFamily(record.authors)}|${record.year}`), 'title-author-year');
    const files = bare ? [d.key] : filesOf.get(d.key) ?? [];
    for (const k of files) {
      push(input.sameFile?.get(k), 'same-file');
      // Its PDF came here before the item had a record in Zotero.
      const was = input.partOf?.get(k) ?? links.get(k)?.workId;
      if (was) push([was], 'same-file');
    }
    // The title alone, where the details here were only read from a PDF or a file name.
    if (!bare) for (const id of byTitle.get(normTitle(record.title)) ?? []) {
      const [who, when] = [record.authors[0]?.family, record.year];
      if (normTitle(record.title)) push([id], 'title', !!who && when !== null && !!input.inText?.(id, who, when));
    }
    const keyCollision = record.citationKey ? [...(byKey.get(record.citationKey) ?? [])] : [];
    if (keyCollision.length) plan.counts.keyConflicts++;
    if (input.erased?.has(d.key)) { plan.items.push({ kind: 'erased', itemKey: d.key, record, keyCollision }); plan.counts.erased++; }
    else if (matches.length) { plan.items.push({ kind: 'candidate', itemKey: d.key, record, matches, keyCollision }); plan.counts.candidate++; }
    else { plan.items.push({ kind: 'new', itemKey: d.key, record, keyCollision }); plan.counts.new++; }
    // A key used by two new items in the same import also collides.
    if (record.citationKey) add(byKey, record.citationKey, `zotero:${d.key}`);
  }

  for (const key of deleted) {
    const link = links.get(key);
    if (link && link.removedAtSource === null && works.has(link.workId)) {
      plan.items.push({ kind: 'removed-at-source', itemKey: key, workId: link.workId });
      plan.counts.removed++;
    }
  }

  // Where one paper fits one item, and more than a title says so, joining them is suggested. Nothing else is.
  const wanted = new Map<Id, number>();
  for (const it of plan.items) if (it.kind === 'candidate') for (const m of it.matches) wanted.set(m.workId, (wanted.get(m.workId) ?? 0) + 1);
  for (const it of plan.items) if (it.kind === 'candidate' && it.matches.length === 1 && it.matches[0]!.sure && wanted.get(it.matches[0]!.workId) === 1) it.suggest = it.matches[0]!.workId;

  const best = new Map(parents.flatMap((d) => (d.best ? [[d.key, d.best] as const] : [])));
  const parentLeft = (c: ZoteroItemData) => plan.left.set(c.key, deleted.has(c.key) ? 'It is in Zotero’s trash.' : !c.parentItem ? 'It belongs to nothing that was imported.' : seenKeys.has(c.parentItem) ? `What it belongs to was not imported. ${plan.left.get(c.parentItem) ?? ''}`.trim() : 'Zotero does not say what it belongs to.');
  const fileParent = new Map<string, string>();
  const keepFile = (c: ZoteroItemData, parent: string) => {
    (plan.attachments.get(parent) ?? plan.attachments.set(parent, []).get(parent)!).push(plannedFile(c));
    fileParent.set(c.key, parent);
    plan.counts.attachments++;
  };
  for (const d of parents) if (plan.bare.has(d.key)) keepFile(d, d.key);
  for (const c of children) {
    if (c.itemType === 'annotation') continue;
    if (deleted.has(c.key)) { parentLeft(c); continue; }
    if (c.itemType === 'note') {
      const text = noteText(c.note ?? '');
      const note = { key: c.key, text, version: c.version ?? null };
      if (!c.parentItem) {
        plan.counts.standaloneNotes++;
        const here = input.collections === null || (c.collections ?? []).some((k) => input.collections!.has(k));
        if (!here) plan.left.set(c.key, c.collections?.length ? outside : 'It lies in no folder of Zotero, and only folders were chosen.');
        else if (!text) plan.left.set(c.key, 'The note is empty.');
        else plan.ownNotes.push(note);
        continue;
      }
      if (!included.has(c.parentItem)) { parentLeft(c); continue; }
      if (!text) { plan.left.set(c.key, 'The note is empty.'); continue; }
      (plan.notes.get(c.parentItem) ?? plan.notes.set(c.parentItem, []).get(c.parentItem)!).push(note);
      plan.counts.notes++;
    } else if (c.parentItem && included.has(c.parentItem)) keepFile(c, c.parentItem);
    else if (c.parentItem) parentLeft(c);
    else plan.left.set(c.key, input.collections !== null && !(c.collections ?? []).some((k) => input.collections!.has(k)) ? outside : 'A file without a record that is no PDF. Give it a record in Zotero to bring it along.');
  }
  for (const c of children) {
    if (c.itemType !== 'annotation') continue;
    if (!c.parentItem || !fileParent.has(c.parentItem) || deleted.has(c.key)) { parentLeft(c); continue; }
    plan.annotations.set(c.parentItem, (plan.annotations.get(c.parentItem) ?? 0) + 1);
    const m = markOf(c);
    if (typeof m === 'string') plan.left.set(c.key, m);
    else (plan.marks.get(c.parentItem) ?? plan.marks.set(c.parentItem, []).get(c.parentItem)!).push(m);
  }

  // Zotero has one storage folder. A file that claims to lie in another one is not read.
  const all = [...plan.attachments.entries()];
  const stores: NamedFolder[] = [];
  for (const [, fs] of all) for (const f of fs) if (f.kind === 'stored' && f.path) { const root = storageOf(f.path, f.key)!; const s = stores.find((x) => samePath(x.path, root)); if (s) s.files++; else stores.push({ path: root, files: 1 }); }
  const store = stores.sort((a, b) => b.files - a.files)[0] ?? null;
  for (const [, fs] of all) for (const f of fs) if (f.kind === 'stored' && f.path && !samePath(storageOf(f.path, f.key)!, store!.path)) Object.assign(f, { state: 'refused', path: null });
  for (const [parent, fs] of all) {
    const pdfs = fs.filter((f) => f.isPdf && f.state !== 'link');
    const main = pdfs.find((f) => f.key === best.get(parent)) ?? pdfs.find((f) => f.state === 'there') ?? pdfs[0];
    if (main) main.main = true;
  }
  const there = all.flatMap(([, fs]) => fs.filter((f) => f.state === 'there'));
  const stored = there.filter((f) => f.kind === 'stored').length;
  plan.folders = { stored: store && stored ? { path: store.path, files: stored } : null, linked: foldersOf(there.flatMap((f) => (f.kind === 'linked' ? [f.path!] : []))) };
  for (const it of input.items) if (seenKeys.delete(it.key)) plan.entries.push({ key: it.key, parent: it.parentItem ?? null, itemType: it.itemType, title: entryTitle(it), collections: [...(it.collections ?? [])] });
  return plan;
}

function entryTitle(d: ZoteroItemData): string {
  const t = d.itemType === 'note' ? noteText(d.note ?? '').split('\n')[0] : d.itemType === 'annotation' ? d.annotationText || d.annotationComment || d.annotationType : d.title || d.filename;
  return (t ?? '').trim().slice(0, 300);
}

/** No value: null, an empty or blank text, an empty list. */
function blank(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && v.length === 0);
}
