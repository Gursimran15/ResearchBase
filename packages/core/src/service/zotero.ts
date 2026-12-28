import type { Id } from '@researchbase/domain/types';
import { zoteroTree, type ZoteroTreeNode } from '@researchbase/domain/biblio/zotero';
import { planZoteroImport, type ExistingWork, type ItemPlan, type PlanInput, type ZoteroPlan, type ZoteroSourceLink } from '@researchbase/domain/biblio/zoteroPlan';
import type { ZoteroFileState } from '@researchbase/domain/biblio/zoteroReport';
import type { ZoteroLibraryView, ZoteroPlanRow, ZoteroPlanView } from '@researchbase/domain/biblio/zoteroView';
import type { ZoteroLibrary, ZoteroLocalApi } from '../adapters/zoteroLocal';

/**
 * Zotero import in the core (REQ-ZOT-01 to REQ-ZOT-09, ZOTERO.md, D-55, ADR 0042): read the desktop application's
 * local API through the gateway and plan with `planZoteroImport`. `zoteroRun.ts` applies the user's decisions. Zotero is only read, never written, and its database is never opened.
 */

/** The libraries and their collection trees. */
export async function zoteroLibraries(api: ZoteroLocalApi): Promise<ZoteroLibraryView[]> {
  const libs = await api.libraries();
  const out: ZoteroLibraryView[] = [];
  for (const lib of libs) {
    const { collections, skipped } = await api.collections(lib);
    const { roots, warnings } = zoteroTree(collections);
    if (skipped) warnings.push(`${skipped} collection${skipped === 1 ? '' : 's'} could not be read and ${skipped === 1 ? 'is' : 'are'} not shown.`);
    out.push({ id: lib.path, name: lib.name, kind: lib.kind, collections: roots, warnings });
  }
  return out;
}

/** The collection keys a selection means: each selected key with every collection below it. */
export function selectionWithDescendants(roots: readonly ZoteroTreeNode[], selected: readonly string[]): Set<string> {
  const want = new Set(selected);
  const out = new Set<string>();
  const walk = (xs: readonly ZoteroTreeNode[], on: boolean) => {
    for (const x of xs) {
      const here = on || want.has(x.key);
      if (here) out.add(x.key);
      walk(x.children, here);
    }
  };
  walk(roots, false);
  return out;
}

export interface FetchedPlan {
  plan: ZoteroPlan;
  library: ZoteroLibrary;
  /** Selected collection keys with descendants; null for the whole library. */
  collections: Set<string> | null;
  /** Each collection's name and parent, for the folders. */
  tree: ZoteroTreeNode[];
  view: ZoteroPlanView;
  /** What it was planned from, to plan again when files were compared. */
  input: PlanInput;
  /** Titles or keys of entries that could not be read. */
  unreadable: string[];
  warnings: string[];
  asked: { library: string; collectionKeys: string[] | null };
  titleOf: (id: Id) => string;
}

/**
 * Reads the chosen collections, or the whole library (trashed items included, so an item moved to the trash counts as
 * removed), then plans. After a whole read, an item linked earlier and absent now was deleted at the source.
 */
export async function fetchZoteroPlan(
  api: ZoteroLocalApi,
  input: {
    planId: Id; library: string; collectionKeys: readonly string[] | null; links: readonly ZoteroSourceLink[]; works: readonly ExistingWork[]; trashed?: readonly ExistingWork[];
    titleOf: (id: Id) => string; before?: Id | null;
  } & Pick<PlanInput, 'erased' | 'partOf' | 'inText'>,
): Promise<FetchedPlan> {
  const libs = await api.libraries();
  const library = libs.find((l) => l.path === input.library);
  if (!library) throw new ZoteroPlanError('That Zotero library is no longer available. Open the dialog again.');
  const { collections } = await api.collections(library);
  const { roots, warnings } = zoteroTree(collections);
  const selection = input.collectionKeys === null ? null : selectionWithDescendants(roots, input.collectionKeys);
  if (selection && selection.size === 0) throw new ZoteroPlanError('None of the chosen collections is in this library any more. Open the window again and choose others.');
  // Only what was chosen is read (Run 4 W2.2). A paper is planned as removed in Zotero only after a whole read, trash
  // included, no longer holds its key (review M10-06, M11-13): a read of chosen collections never plans a removal, since a
  // paper that left a collection is usually still in Zotero.
  const whole = selection === null;
  const read = whole ? await api.items(library, { includeTrashed: true }) : await api.collectionItems(library, [...selection]);
  // An entry in Zotero's trash is a removal only when the whole library was read; from chosen collections it is left out,
  // whatever Zotero's listing of a collection holds (review R4-1-03).
  const items = whole ? read.items : read.items.filter((i) => !i.deleted);
  const { unreadable } = read;
  const present = new Set(items.map((i) => i.key));
  const deletedKeys = whole ? input.links.filter((l) => l.library === library.path && l.instance === 'local' && !present.has(l.itemKey)).map((l) => l.itemKey) : [];
  if (!whole) warnings.push('Only the chosen collections were read: nothing is marked as removed in Zotero by this import. Import the whole library to find papers removed there.');
  return planned({
    library, collections: selection, tree: roots, unreadable, warnings, titleOf: input.titleOf, asked: { library: input.library, collectionKeys: input.collectionKeys && [...input.collectionKeys] },
    input: { library: library.path, instance: 'local', items, deletedKeys, collections: selection, links: input.links, works: input.works, trashed: input.trashed ?? [], erased: input.erased, partOf: input.partOf, inText: input.inText },
  }, { planId: input.planId, others: libs.filter((l) => l !== library).map((l) => l.name), before: input.before ?? null });
}

/** The same import, planned again when files here were compared with Zotero's. */
export function planAgain(f: FetchedPlan, sameFile: ReadonlyMap<string, readonly Id[]>): FetchedPlan {
  return planned({ ...f, input: { ...f.input, sameFile } }, f.view);
}

function planned(f: Omit<FetchedPlan, 'plan' | 'view'>, v: Pick<ZoteroPlanView, 'planId' | 'others' | 'before'>): FetchedPlan {
  const plan = planZoteroImport(f.input);
  plan.warnings.unshift(...f.warnings);
  const skipped = f.unreadable.length;
  if (skipped) plan.warnings.push(`${skipped} item${skipped === 1 ? '' : 's'} could not be read and ${skipped === 1 ? 'is' : 'are'} left out.`);
  const attachments = [...plan.attachments.values()].flat();
  const files: Partial<Record<ZoteroFileState, number>> = {};
  for (const a of attachments) { const at = a.state === 'there' ? 'here' : a.state; files[at] = (files[at] ?? 0) + 1; }
  const view: ZoteroPlanView = {
    planId: v.planId, others: v.others, before: v.before, files, folders: plan.folders, entries: plan.entries.length + skipped,
    library: { id: f.library.path, name: f.library.name, kind: f.library.kind },
    rows: plan.items.map((it) => row(it, plan, f.titleOf)),
    counts: { ...plan.counts, skippedMalformed: skipped, pdfs: attachments.filter((a) => a.isPdf).length, annotations: [...plan.annotations.values()].reduce((a, b) => a + b, 0) },
    warnings: plan.warnings,
  };
  return { ...f, plan, view };
}

export class ZoteroPlanError extends Error {}

/** Up to three family names, then “et al.”, as the reference import shows them. */
const authorLine = (as: readonly { family: string }[]) => (as.length > 3 ? `${as.slice(0, 3).map((a) => a.family).join(', ')} et al.` : as.map((a) => a.family).join(', '));

const showValue = (v: unknown): string => {
  if (v === undefined || v === null || v === '') return '(empty)';
  if (Array.isArray(v)) {
    // At most the first twenty names, and 300 characters, as for any other value (review M10-03).
    const names = v.slice(0, 20).map((a) => (typeof a === 'object' && a ? [(a as { given?: string }).given, (a as { family?: string }).family].filter(Boolean).join(' ') : String(a)));
    const line = `${names.join(', ')}${v.length > 20 ? ` and ${v.length - 20} more` : ''}`;
    return (line.length > 300 ? `${line.slice(0, 299)}…` : line) || '(empty)';
  }
  return String(v).slice(0, 300);
};

function row(it: ItemPlan, plan: ZoteroPlan, titleOf: (id: Id) => string): ZoteroPlanRow {
  const atts = plan.attachments.get(it.itemKey) ?? [];
  const base: ZoteroPlanRow = {
    itemKey: it.itemKey, kind: it.kind, title: '', authors: '', year: null, citationKey: '', keyNote: null, matches: [], workId: null, changes: [], kept: [],
    notes: plan.notes.get(it.itemKey)?.length ?? 0, attachments: atts.length, pdfs: atts.filter((a) => a.isPdf).length,
    annotations: atts.reduce((n, a) => n + (plan.annotations.get(a.key) ?? 0), 0),
  };
  if (it.kind === 'removed-at-source') return { ...base, title: titleOf(it.workId), workId: it.workId };
  if (plan.bare.has(it.itemKey)) base.bare = true;
  const r = it.record;
  const notes: string[] = [];
  if (r.keyConflict) notes.push(`Zotero's key “${r.keyConflict.native}” and the key “${r.keyConflict.extra}” in Extra differ. “${r.keyConflict.native}” is used; the other is kept as an alias.`);
  if ((it.kind === 'new' || it.kind === 'candidate' || it.kind === 'erased') && it.keyCollision.length) notes.push(`The key “${r.citationKey}” is already used by another paper. It is kept as it is; choose which one to cite when you export.`);
  const out: ZoteroPlanRow = { ...base, title: r.title || 'Untitled', authors: authorLine(r.authors), year: r.year, citationKey: r.citationKey, keyNote: notes.length ? notes.join(' ') : null };
  if (it.kind === 'candidate') {
    out.matches = it.matches.map((m) => ({ ...m, title: titleOf(m.workId) }));
    if (it.suggest) out.suggest = it.suggest;
  }
  // A paper in Trash is named as the library names it, which may differ from Zotero's title (review M11-13).
  if (it.kind === 'in-trash') out.title = titleOf(it.workId);
  if (it.kind === 'update' || it.kind === 'unchanged' || it.kind === 'in-trash') out.workId = it.workId;
  if (it.kind === 'update' || it.kind === 'in-trash') {
    out.changes = Object.keys(it.changes);
    out.kept = it.kept.map((k) => ({ field: k.field, local: showValue(k.local), source: k.source === null || k.source === undefined || k.source === '' || (Array.isArray(k.source) && !k.source.length) ? null : showValue(k.source) }));
  }
  return out;
}
