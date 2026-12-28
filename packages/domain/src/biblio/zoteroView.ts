import type { Id, IsoDate, TakenWords } from '../types';
import type { ZoteroTreeNode } from './zotero';
import type { PlanMatch, PlannedFolders, ZoteroPlan } from './zoteroPlan';
import type { ZoteroFileState } from './zoteroReport';

/**
 * What the core shows of a Zotero import (D-55, ADR 0042): the libraries with their collection trees, and a plan's
 * preview. Plain data, shared by the core and the interface.
 */

export interface ZoteroLibraryView {
  /** `users/0` or `groups/<id>`. */
  id: string;
  name: string;
  kind: 'personal' | 'group';
  collections: ZoteroTreeNode[];
  warnings: string[];
  /** The project this library was imported into before. */
  before?: Id | null;
}

/** One row of the preview. */
export interface ZoteroPlanRow {
  itemKey: string;
  kind: 'new' | 'update' | 'unchanged' | 'candidate' | 'removed-at-source' | 'in-trash' | 'erased';
  title: string;
  authors: string;
  year: number | null;
  citationKey: string;
  /** A key disagreement or collision, said in words; null when there is none. */
  keyNote: string | null;
  /** For a candidate: the papers it may duplicate. */
  matches: (PlanMatch & { title: string })[];
  /** For a candidate: the one paper it surely is. Not chosen until the person says so. */
  suggest?: Id;
  /** For an update, unchanged, removed or in-Trash item: the paper it is linked to. */
  workId: Id | null;
  /** For an update: fields changed at the source and applied. */
  changes: string[];
  /** For an update: fields corrected in ResearchBase and kept, with the source's value. */
  /** `source` is null where Zotero has nothing there now (review R4-1-14). */
  kept: { field: string; local: string; source: string | null }[];
  notes: number;
  attachments: number;
  pdfs: number;
  annotations: number;
  /** A PDF that has no record in Zotero. */
  bare?: true;
}

export interface ZoteroPlanView {
  planId: Id;
  library: { id: string; name: string; kind: 'personal' | 'group' };
  rows: ZoteroPlanRow[];
  counts: ZoteroPlan['counts'] & { skippedMalformed: number; pdfs: number; annotations: number };
  warnings: string[];
  /** Every entry Zotero gave. */
  entries: number;
  folders: PlannedFolders;
  /** How many files are there, or where else they are. */
  files: Partial<Record<ZoteroFileState, number>>;
  /** Other libraries of this Zotero, which are not part of the import. */
  others: string[];
  before: Id | null;
}

/** `restore`: for an item whose paper is in Trash, restore that paper and update it (review M10-01). */
export type ZoteroDecision = { itemKey: string; action: 'import' | 'skip' | 'merge' | 'restore'; mergeInto?: Id };

/** Folders the person allows files to be read from, of those the plan showed. */
export interface ZoteroAllowed { stored: boolean; linked: string[] }

export interface ZoteroApplyOptions {
  tags: boolean;
  /** Also the tags Zotero set by itself. Left out: yes. */
  ownTags?: boolean;
  notes: boolean;
  /** Absent or null: no files. */
  files?: ZoteroAllowed | null;
  /** Further PDFs and other files of a paper. */
  supplements?: boolean;
  /** Highlights and notes made on the pages. */
  marks?: boolean;
  /** Folders are created only inside a project; null puts the papers in the library alone. */
  destination: { projectId: Id | null; collectionId: Id | null; newProject?: string };
}

/** A note on a paper (DATA_MODEL "Note"), here from Zotero. Plain text. */
export interface PaperNote {
  id: Id;
  workId: Id;
  body: string;
  origin: { kind: 'zotero'; library: string; itemKey: string; /** As `FromZotero`; absent for notes of 1.0.0-rc.1. */ version?: number | null; was?: string } | { kind: 'user' };
  authorId: Id;
  createdAt: IsoDate;
  /** As `Annotation.taken`. */
  taken?: TakenWords[];
}

/** Where a paper was imported from, shown in Details (review M10-08). */
export interface PaperSource {
  kind: 'zotero';
  library: 'personal' | 'group';
  /** When Zotero no longer had the item; the paper and its notes stay. */
  removedAtSource: IsoDate | null;
}

/** What an applied plan did. */
export interface ZoteroApplyResult {
  imported: number;
  merged: number;
  updated: number;
  removed: number;
  skipped: number;
  notes: number;
  folders: number;
  files: number;
  marks: number;
  pages: number;
  waiting: number;
  /** Of the kept report; absent where none is kept. */
  reportId?: Id;
  stopped?: true;
}

export interface ZoteroProgress { done: number; total: number; files: number; title: string; stopping: boolean }

/** Whether Zotero can be read now, and if not, why and what to do (Run 4 W2.1). */
export interface ZoteroCheckView {
  state: 'ok' | 'slow' | 'closed' | 'absent' | 'api-off' | 'unauthorized' | 'busy' | 'not-zotero';
  message: string;
  entries: number | null;
  ms: number;
}

/** A read of Zotero under way, before anything is planned (Run 4 W2.3). */
export interface ZoteroReadProgressView {
  phase: 'checking' | 'collections' | 'entries' | 'children';
  read: number;
  total: number | null;
  asking: string;
  retry?: { attempt: number; seconds: number };
  stopping: boolean;
}

/** One request of a measured read: counts and times only (Run 4 W2.0). */
export interface ZoteroTimingView { what: string; ms: number; status: number | 'timeout' | 'failed' | 'stopped'; entries: number }
export interface ZoteroMeasureView { timings: ZoteroTimingView[]; entries: number; ms: number; slowest: number; failed: string | null }
