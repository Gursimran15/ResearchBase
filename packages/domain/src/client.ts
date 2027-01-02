import type { UpdateSettings, UpdateView } from './update/view';
import type { OptionalText } from './biblio/fields';
import type { DetectedMetadata } from './pdfmeta';
import type { ScopeId } from './ai/request';
import type { AiGrant, GrantPart } from './ai/grants';
import type { GroupsView } from './groups';
import type { Action, Target } from './policy/access';
import type { PaperDocument } from './document';
import type { IdeaLinks } from './ideas/idea';
import type { CellChange, TableChange } from './ideas/table';
import type { PaperLinks, Similar } from './graph/links';
import type { PageTextMap } from './pdftext';
import type { PaperFilter, SavedSearch } from './library/savedSearch';
import type { MergeChoices } from './library/mergeWorks';
import type {
  ActivityEvent,
  ComparisonTable,
  IdeaComparison,
  EntryType,
  PublicationStatus,
  AiFragment,
  Author,
  AiPrivacyMode,
  Annotation,
  AnnotationAudience,
  AuditEntry,
  Collection,
  Conflict,
  ContentClass,
  Device,
  Discussion,
  ExternalWork,
  FileGrant,
  HighlightCategory,
  MarkPart,
  OwnKind,
  Id,
  Idea,
  IdeaField,
  IdeaStatus,
  Invitation,
  Member,
  Membership,
  Nugget,
  NuggetLink,
  OpenProblem,
  OutboxOp,
  PieceState,
  Project,
  ReaderState,
  ReadingMode,
  ReadingSession,
  Residency,
  RightsBasis,
  Role,
  SyncRule,
  SyncSettings,
  Tag,
  TextAnchor,
  RegionAnchor,
  TransferJob,
  Visibility,
  WikiPage,
  Work,
  WorkVersion,
  Workspace,
} from './types';
import type { EffectiveSync } from './sync/scope';
import type { GeneratedPage, PageOf } from './wiki/generated';

/**
 * The only interface between screens and the core (D-21). The prototype
 * implements it with SimulatedCore over synthetic data; the desktop app will
 * implement it over the preload API to the TypeScript core (Electron, D-49). Screens never reach past it.
 *
 * Reads come from an immutable snapshot of everything the active identity may
 * see (already authorized); writes are async commands.
 */

export interface WorkView {
  work: Work;
  projectIds: Id[];
  collectionIds: Id[];
  /** `localOnly`: this computer holds the only copy and the file is not shared with anyone. */
  versions: { version: WorkVersion; fileAvailable: boolean; grant: FileGrant | null; downloaded: boolean; localOnly?: boolean }[];
  sync: EffectiveSync;
  reader: ReaderState | null;
  /** Locked after revocation: shown as unavailable, content inaccessible. */
  locked: boolean;
  /**
   * A paper of a group, read here with the person's own notes (B-08). `workId` is its identifier in the group.
   * `usable`: a file of it can be opened now; without it the notes are still the person's and stay.
   */
  group?: { workspaceId: Id; workId: Id; name: string; usable: boolean; ai?: { mode: AiPrivacyMode; because: string } };
}

/** What every place for encrypted copies of backups has. */
export interface CopyState {
  /** The person has the key file. Before that nothing is copied. One key file serves every place. */
  keyKept: boolean;
  /** How many copies of this library stay there. */
  keep: number;
  lastCopy: string | null;
  lastError: string | null;
  busy: { what: 'signing-in' | 'copying' | 'fetching'; part: number | null } | null;
}

export interface NewMark {
  workId: Id;
  anchor: TextAnchor | RegionAnchor;
  category: HighlightCategory;
  body: string;
  audience: AnnotationAudience;
  own?: OwnKind;
  part?: MarkPart;
  colour?: string;
  underline?: boolean;
  /** The proposal of a model that it was made from. */
  proposal?: Id;
}
/** null takes a property away. A new category without `own` ends one's own kind. */
export type MarkPatch = Partial<Pick<Annotation, 'body' | 'category' | 'audience'>> & { own?: OwnKind | null; part?: MarkPart | null; colour?: string | null; underline?: boolean };

export interface AppSettings {
  theme: 'light' | 'dark' | 'system';
  density: 'compact' | 'comfortable';
  aiEnabled: boolean;
  aiMode: AiPrivacyMode;
  aiProvider: AiProviderSettings;
  pass1Defaults: { topFew: number; randomBelowCut: number; outsideInterests: number };
  highlightColors: Record<HighlightCategory, string>;
  /** Kinds of mark the reader made, beside the five. */
  markKinds: OwnKind[];
  zotero: { connected: boolean; mode: 'one-time' | 'linked'; lastImport: string | null };
  /** Copies of one's own backups in OneDrive (REQ-MS-01). Optional; nothing else needs a Microsoft account. */
  microsoft: {
    connected: boolean;
    /** A copy goes there after each backup. */
    onedriveBackup: boolean;
    /** An application registered at Microsoft by the person or their institution; empty where ResearchBase's own is used. */
    clientId: string;
    /** This installation brings a registration of its own, used where `clientId` is empty (U-30). */
    builtIn: boolean;
    tenant: string;
    account: string | null;
  } & CopyState;
  backup: { lastBackup: string | null; location: string; encrypted: boolean };
  /** Encrypted copies of backups in a folder the person chose, such as one on another disk (D-104). `path` is empty where none is. */
  backupFolder: { path: string; /** On the disk of the library itself, which may fail with both. */ sameDisk: boolean; /** A copy goes there after each backup. */ auto: boolean } & CopyState;
  /** After how many days without a backup the person is reminded; null: never. */
  backupReminder: number | null;
  onboarded: boolean;
  /** Of the first steps on *Home*: those the library itself does not show, and whether the list was closed (U-18). */
  firstSteps: { marked: boolean; cited: boolean; closed: boolean };
  /** The tours taken, and the areas whose offer of a tour was turned down (ADR 0053); optional for older settings. */
  tours?: { done: string[]; declined: string[] };
  /** The updater's channel and automatic checks (ADR 0064 §6); optional for older settings, off by default. */
  updates?: UpdateSettings;
  /** Papers longer in Trash than this are deleted for good when ResearchBase starts; null: nothing is deleted by itself (U-14). */
  trashDays: number | null;
  discoveryProviders: Record<'openalex' | 'crossref' | 'arxiv' | 'unpaywall' | 'semanticscholar' | 'dblp', boolean>;
  /** The service for searching the internet, where the person has one (REQ-GRF-14). Without it a search opens in the browser. */
  webSearch: WebSearchSettings;
  /** Whether a key of the person's own is kept for OpenAlex and for Semantic Scholar (Run 4 W3); the keys themselves stay in the secret store. */
  discoveryKeys: { openalex: boolean; semanticscholar: boolean };
  /** The e-mail address sent to Crossref for its polite pool, where the person gave one; empty: none (Run 4 W3). */
  crossrefMailto: string;
  /** The agent asked to look papers up (REQ-GRF-15); null where it is the model of `aiProvider`. */
  lookupAgent: AiProviderSettings | null;
  /**
   * Whether "Add by identifier" may send a DOI to Crossref or an arXiv identifier to arXiv (D-54). It sends only when
   * the user asks, and only the identifier; off, nothing is sent.
   */
  identifierLookup: boolean;
  /** Whether identifiers found in new PDFs are looked up by themselves (D-94); null: the person was not asked yet. */
  lookupAfterImport: boolean | null;
  /** What the example added (REQ-REL-03), so that one action takes it away again; null where there is none. */
  example: ExampleRecord | null;
}

/** What the example consists of. An idea, a problem and a table are kept with a digest of what they said: one that was changed since is the person's own. */
export interface ExampleRecord { projectId: Id | null; workIds: Id[]; pages: Id[]; ideas: Record<Id, string>; problems: Record<Id, string>; tables: Record<Id, string> }

/** An encrypted copy of a backup in OneDrive or in the folder the person chose. */
export interface CloudCopy { id: string; createdAt: string; bytes: number; otherLibrary: boolean; /** This backup is on this computer too. */ here: boolean }

export interface SyncStatus {
  online: boolean;
  serverReachable: boolean;
  settings: SyncSettings;
  outbox: OutboxOp[];
  conflicts: Conflict[];
  transfers: TransferJob[];
  lastSuccess: string | null;
  quota: { usedMb: number; limitMb: number; reservedMb: number };
  deviceFreeMb: number;
  locked: { workspaceIds: Id[]; projectIds: Id[]; message: string | null };
  quarantined: OutboxOp[];
  deleted: { id: Id; title: string; deletedBy: Id; at: string }[];
}

/** What deleting papers for good would remove. `merged`: merges that could not be undone any more; `along`: papers merged into one of these. */
/** `notes`: highlights, notes and links between papers; nuggets and open problems are counted apart. */
export interface ErasurePreview { papers: number; notes: number; nuggets: number; problems: number; files: number; megabytes: number; merged: number; along: number }

export interface CoreSnapshot {
  /** Bumped on every change, for cheap memo keys. */
  rev: number;
  /** Present while the library is served to an AI application on this computer (ADR 0051). */
  serving?: true;
  /** The updater, where this build has one (ADR 0064). */
  update?: UpdateView;
  me: Member;
  device: Device;
  personas: Member[];
  workspaces: Workspace[];
  members: Member[];
  projects: Project[];
  collections: Collection[];
  memberships: Membership[];
  works: WorkView[];
  tags: Tag[];
  /** This person's saved searches: dynamic collections, evaluated when shown (REQ-WS-05). */
  savedSearches: SavedSearch[];
  /** Annotations of the papers in focus (open in the reader; see focusWorks), not of the whole library (TC-PERF-02). */
  annotations: Annotation[];
  aiFragments: AiFragment[];
  wikiPages: WikiPage[];
  /** One's own pages that were deleted and can be had back. */
  deletedPages: { id: Id; title: string; at: string }[];
  /** Where the papers are that were merged into another: what names them leads there. */
  mergedPapers: { from: Id; to: Id }[];
  /** Citation keys that may mean several papers, for the person to decide (U-31, U-37). `same`: several papers store it now. */
  sharedKeys: { key: string; workIds: Id[]; same: boolean }[];
  ideas: Idea[];
  problems: OpenProblem[];
  nuggets: Nugget[];
  nuggetLinks: NuggetLink[];
  tables: ComparisonTable[];
  ideaComparisons: IdeaComparison[];
  discussions: Discussion[];
  sessions: ReadingSession[];
  /** Changes when other citations between papers were found: `paperLinks` may say something else then. */
  citationsRev: number;
  activity: ActivityEvent[];
  audit: AuditEntry[];
  invitations: Invitation[];
  settings: AppSettings;
  sync: SyncStatus;
  /** Toasts and notices produced by commands. */
  notices: { id: Id; kind: 'info' | 'success' | 'warning' | 'error'; text: string; /** Papers just moved to Trash: *Undo* restores them. */ undo?: { trashed: Id[] }; /** Leads to the backups, or to the updates (ADR 0064), and stays until it is dismissed. */ go?: 'backup' | 'updates' }[];
  /**
   * What the core behind this client really provides (D-51). Absent for the simulated core, which demonstrates
   * everything with labelled simulations; the interface hides or explains features reported as false.
   */
  capabilities?: Record<string, boolean>;
  /** The folder of the group server's files that came with this installation, for the commands that run one (step 9 of the Run 3 plan); null where none came. */
  serverFiles?: string | null;
  /** The groups this computer has joined; absent where the core offers none. */
  groups?: GroupsView;
  /** Papers of groups this person read here. They are not in the library; their notes and progress are private. */
  groupPapers?: WorkView[];
}

/**
 * What importing a bibliography file would do (REQ-LIB-02, REQ-LIB-03, REQ-LIB-04), decided by the core before
 * anything is written: one item per record the file holds, with the papers it may duplicate.
 */
export interface ReferencePlanView {
  planId: Id;
  fileName: string;
  format: 'bibtex' | 'ris' | 'csl-json' | 'csv' | 'json';
  formatLabel: string;
  counts: { new: number; candidate: number; repeated: number; keyConflicts: number };
  /** Entries that cannot be imported, named by key and line or by position; the first 500, then one "N more" row. */
  errors: { entry: string; message: string }[];
  /** How many entries cannot be imported, all of them (review M6-06). */
  errorCount: number;
  warnings: string[];
  items: ReferencePlanItem[];
}

/** What is new of the first pass: of the five Cs and of what was considered only the ones that changed. */
export type Pass1Patch = Partial<Omit<ReaderState['pass1'], 'fiveCs' | 'considered'>> & { fiveCs?: Partial<ReaderState['pass1']['fiveCs']>; considered?: Partial<ReaderState['pass1']['considered']> };

export interface WikiPageInput {
  id?: Id;
  title: string;
  body: string;
  tags: string[];
  parentId: Id | null;
  audience: AnnotationAudience;
  workspaceId: Id;
  /** The text this one was written from: refused when the page has another by now, so nothing is written over. */
  was?: string;
  /** Part of writing that goes on: earlier versions are kept for each stretch of it and not for each save. */
  goesOn?: boolean;
  /** A new page that is the person's own text on the generated page of this paper or project (Run 4 W9). */
  about?: { kind: 'paper' | 'project'; id: Id };
}

/** What a looked-up identifier would add (REQ-LIB-02), planned like a one-record file; applied with applyReferences. */
export interface IdentifierLookupView {
  planId: Id;
  identifier: { kind: 'doi' | 'arxiv'; value: string };
  /** The service asked: Crossref or arXiv. */
  service: string;
  record: { title: string; authors: string[]; year: number | null; venue: string; entryType: EntryType; status: PublicationStatus; doi: string | null; arxiv: string | null; abstract: string };
  warnings: string[];
  /** new: added by default; candidate: may be a paper already in the library, skipped unless the user decides. */
  kind: 'new' | 'candidate';
  matches: { workId: Id; reason: ReferencePlanItem['matches'][number]['reason']; title: string }[];
}

export interface ReferencePlanItem {
  index: number;
  /** new: imported by default; candidate: may be a paper already in the library; repeated: the same identifier earlier in this file. */
  kind: 'new' | 'candidate' | 'repeated';
  title: string;
  authors: string;
  year: number | null;
  citationKey: string;
  matches: { workId: Id; reason: 'doi' | 'arxiv' | 'title-author-year' | 'citation-key' }[];
  /** Papers in the library (or earlier records of this file) that use the same citation key; the key is kept. */
  keyCollision: { workId: Id | null; title: string }[];
  repeatedOf?: number;
}

/** What the user decided for one record; records without a decision get the default of their kind. */
export interface ReferenceDecision {
  index: number;
  action: 'import' | 'skip' | 'merge';
  /** For merge: one of the item's matches. */
  mergeInto?: Id;
}

export interface ShareFileRequest {
  versionId: Id;
  projectId: Id;
  basis: RightsBasis;
  licence: string;
  note: string;
  /** The uploader confirms that redistributing the file to the project's audience is permitted (D-46). */
  confirmed: boolean;
}

export interface ImportPreviewItem {
  id: Id;
  title: string;
  authors: string;
  year: number;
  confidence: number;
  duplicateOf: Id | null;
  citationKey: string;
  keyNote: string | null;
  hasPdf: boolean;
  decision: 'import' | 'skip' | 'merge';
}

export type WorkPatch = Partial<Pick<Work, 'title' | 'authors' | 'citationKey' | 'venue' | 'year' | 'status' | 'entryType' | 'editors' | 'abstract' | 'openalex' | OptionalText>>;

/** `changed`: papers with other details now; `noText`: without a PDF whose text was read; `checked`: left as they are. */
export interface DetailsReadAgain { changed: Id[]; same: number; noText: number; checked: number }

/** Delimiters of a match in a search snippet (review M2-12). */
export const MATCH_START = '\uE000';
export const MATCH_END = '\uE001';

/** A backup as Settings lists it (REQ-GEN-10). */
export interface BackupListing {
  /** The backup folder's name; a restore names it, never a path. */
  name: string;
  createdAt: string | null;
  application: string | null;
  /** Stored PDF files and bytes in the backup. */
  files: number;
  bytes: number;
  /** The backup is of another library than the one open now (another workspace or owner). */
  otherLibrary: boolean;
  /** Why it cannot be restored, or null. */
  problem: string | null;
}

export interface CoreClient {
  subscribe(listener: () => void): () => void;
  getSnapshot(): CoreSnapshot;
  /** Text of a version, only when the identity may open it and it is resident or on demand while online. */
  openDocument(workId: Id, versionId?: Id): { doc: PaperDocument; versionId: Id } | { error: string };
  /** The page text map of a PDF version (null while it is being read or if reading failed). */
  readTextMap(versionId: Id): Promise<PageTextMap | null>;
  /** The PDF of a version, checked against its hash, for display in the reader. */
  readVersion(versionId: Id): Promise<{ bytes: Uint8Array; fileName: string }>;
  /** Full-text search over papers' details and the text of their PDFs: the papers found, best first (review M3-02). */
  searchText(query: string, limit?: number): Promise<Id[]>;
  /**
   * Snippets of a search for the given papers (the rows shown), at most 60. A snippet marks matches with MATCH_START
   * and MATCH_END, private-use characters that text does not contain, so brackets in a paper are not taken as matches.
   */
  searchSnippets(query: string, workIds: readonly Id[]): Promise<{ workId: Id; snippet: string }[]>;
  /**
   * The papers open in the reader (tabs and split views, at most 50). Their annotations are in the projection; the
   * annotations of other papers are not sent to the interface (TC-PERF-02: 50,000 annotations were 19 MB of it).
   */
  focusWorks(workIds: Id[]): void;

  // identity (prototype: persona switch stands in for another person's device)
  switchPersona(memberId: Id): Promise<void>;
  completeOnboarding(choice: 'local' | 'join' | 'create' | 'zotero' | 'microsoft' | 'server'): Promise<void>;

  // settings
  updateSettings(patch: Partial<AppSettings>): Promise<void>;
  setOnline(online: boolean): Promise<void>;
  resetDemo(): Promise<void>;
  dismissNotice(id: Id): void;

  // library
  createProject(input: { workspaceId: Id; name: string; description: string; visibility: Visibility; parentProjectId?: Id | null }): Promise<Id>;
  updateProject(projectId: Id, patch: Partial<Pick<Project, 'name' | 'description' | 'goal' | 'visibility' | 'selectedMemberIds' | 'aiPolicy' | 'onlineOnly' | 'fileSharing' | 'searches'>>): Promise<void>;
  createCollection(projectId: Id, parentId: Id | null, name: string): Promise<Id>;
  renameCollection(collectionId: Id, name: string): Promise<void>;
  /** Moves a folder under another of the same project, or to its top (null). */
  moveCollection(collectionId: Id, parentId: Id | null): Promise<void>;
  /** Deletes a folder and those below it; their papers stay in the project, in the folder above. */
  deleteCollection(collectionId: Id): Promise<void>;
  /** Deletes a project and its folders; its papers stay in the library. */
  deleteProject(projectId: Id): Promise<void>;
  saveSearch(input: { name: string; filter: PaperFilter }): Promise<Id>;
  deleteSavedSearch(id: Id): Promise<void>;
  addToProject(workIds: Id[], projectId: Id, collectionId: Id | null): Promise<void>;
  /** Out of a project, or with `collectionId` out of one folder with those below it. The papers stay in the library (U-15). */
  removeFromCollection(workIds: Id[], projectId: Id, collectionId?: Id | null): Promise<void>;
  setTags(workIds: Id[], tagNames: string[]): Promise<void>;
  removeTag(workIds: Id[], tagId: Id): Promise<void>;
  /** A name that another tag has puts both together. */
  renameTag(tagId: Id, name: string): Promise<void>;
  /** Takes a tag off every paper, also those in Trash. */
  deleteTag(tagId: Id): Promise<void>;
  setReadingStatus(workIds: Id[], status: ReaderState['status']): Promise<void>;
  /** Saving any bibliographic field marks the details as reviewed; a status alone does not, and counts as confirmed by the person (U-24). */
  updateWork(workId: Id, patch: WorkPatch): Promise<void>;
  /** Corrections of several papers, all or none; each then counts as checked. */
  saveDetails(changes: { workId: Id; patch: WorkPatch }[]): Promise<void>;
  /** What the PDF of a paper says of itself, read again from its text; null where there is no text to read. */
  readDetails(workId: Id): Promise<DetectedMetadata | null>;
  /** Reads the PDFs of these papers again and replaces details that nobody has checked. Keys stay. */
  readDetailsAgain(workIds: Id[]): Promise<DetailsReadAgain>;
  /** Takes a PDF off the paper it does not belong to: it becomes a paper of its own, with the notes made on it. Returns that paper. */
  takeOffPdf(versionId: Id): Promise<Id>;
  /** A person's word on several papers; null confirms the status each has, where it has one (U-24). */
  setPublicationStatus(workIds: Id[], status: PublicationStatus | null): Promise<void>;
  persistProposedKeys(keys: Record<Id, string>): Promise<void>;
  /** Says which paper a shared key means; null: none of them is known to be meant. The others get a key of their own where they stored it. */
  settleSharedKey(key: string, workId: Id | null): Promise<void>;
  /** `choices`: fields the person took from one side; the rest follows `mergeWorks` (U-01, U-36). */
  mergeDuplicates(keepId: Id, mergeId: Id, choices?: MergeChoices): Promise<void>;
  trashWorks(workIds: Id[]): Promise<void>;
  /** Personal works in Trash on this device. */
  trashedWorks(): Work[];
  restoreFromTrash(workId: Id): Promise<void>;
  /** Several at once, with their folders, notes and files; all or none. */
  restoreWorks(workIds: Id[]): Promise<void>;
  previewErasure(workIds: Id[]): Promise<ErasurePreview>;
  /** What is longer in Trash than so many days, and would go at the next start if that were the period. */
  previewTrashPeriod(days: number): Promise<{ papers: number; merged: number }>;
  /** Deletes papers in Trash for good. Cannot be undone; backups keep them. */
  eraseWorks(workIds: Id[]): Promise<void>;
  /** Reads a file's text again after a failed reading (review M2-05). */
  retryExtraction(versionId: Id): Promise<void>;
  /** Zotero libraries and collection tree, as read through the Zotero adapter. */
  zoteroTree(): { libraries: ZoteroLibraryNode[] };
  /**
   * Whether the current member may perform an action, decided by the same
   * authorization function the server applies. Screens use this instead of
   * comparing roles; the server re-checks every change regardless.
   */
  can(action: Action, target: Target): boolean;
  previewImport(source: { kind: 'files'; names: string[] } | { kind: 'identifier'; value: string } | { kind: 'zotero'; collectionKeys: string[]; options: ZoteroOptions }): ImportPreviewItem[];
  commitImport(items: ImportPreviewItem[], destination: { projectId: Id | null; collectionId: Id | null }, source: string): Promise<Id[]>;
  /** The backups in the data folder, newest first, each with what a restore would bring back or why it cannot. */
  listBackups(): Promise<BackupListing[]>;
  /**
   * Restores the named backup: checked now, done when the core starts again, which it does at once. The library it
   * replaces is kept whole in the data folder (REQ-GEN-10, REQ-DATA-04).
   */
  restoreBackup(name: string): Promise<void>;
  runBackup(): Promise<void>;
  /** Adds a small invented project to look around in (REQ-REL-03). */
  addExample(): Promise<void>;
  /** Takes it away again. Its papers go to Trash with the person's notes, its pages to the deleted ones; what the person changed stays. */
  removeExample(): Promise<void>;

  // reading
  setMode(workId: Id, mode: ReadingMode): Promise<void>;
  setPieceState(workId: Id, pieceId: Id, state: PieceState): Promise<void>;
  setShowAiHighlights(workId: Id, show: boolean): Promise<void>;
  updatePass1(workId: Id, patch: Pass1Patch): Promise<void>;
  /** Of the reader's own comparison only the parts given are changed. */
  updatePass3(workId: Id, patch: Pass3Patch): Promise<void>;
  setLastPiece(workId: Id, pieceId: Id): void;
  addAnnotation(input: NewMark): Promise<Id>;
  /** `expect`: the mark's stamp (`markStamp`) as the caller saw it; the call is refused when the mark changed since. */
  updateAnnotation(id: Id, patch: MarkPatch, expect?: string): Promise<void>;
  deleteAnnotation(id: Id, opts?: { expect?: string; takenBack?: boolean }): Promise<void>;
  /** One's own deleted marks of a paper, the latest first, without those whose making was undone. */
  deletedMarks(workId: Id): Promise<Annotation[]>;
  /** Takes back a deletion of one's own mark. */
  restoreAnnotation(id: Id, expect?: string): Promise<void>;
  /**
   * Confirms where a note made on another version is in version `place.versionId` (B-43): the core builds the anchor
   * from that version's text at the place, and keeps it beside the original, which never changes.
   */
  confirmAnnotationPlace(id: Id, place: { versionId: Id; page: number; start: number; end: number }): Promise<void>;
  /** Forget the place confirmed for a note in one version, so that it can be chosen again (review M18-03). */
  withdrawAnnotationPlace(id: Id, versionId: Id): Promise<void>;
  replyAnnotation(id: Id, body: string): Promise<void>;

  // simulated AI (labelled as simulated everywhere it appears)
  generateAi(workId: Id, request: AiRequest): Promise<{ ok: true; fragmentIds: Id[] } | { ok: false; reason: string }>;
  decideFragment(id: Id, decision: AiFragment['decision'], editedText?: string): Promise<void>;
  setFragmentChecked(id: Id, checked: boolean): Promise<void>;

  // knowledge
  saveWikiPage(input: WikiPageInput): Promise<Id>;
  /** Changes only what is named of a page. `was` is the text a new one was written from. */
  changeWikiPage(id: Id, change: WikiPageChange): Promise<void>;
  /** One's own page, back from the deleted ones; refused while another has its title. */
  restoreWikiPage(id: Id): Promise<void>;
  /** A deleted page with its earlier versions goes from this computer for good. */
  eraseWikiPage(id: Id): Promise<void>;
  renameWikiPage(id: Id, title: string): Promise<void>;
  /** The body of an earlier version (index into `history`, 0 = oldest kept); not part of the snapshot. */
  readWikiRevision(pageId: Id, index: number): Promise<string>;

  /**
   * What is known between these papers and the others of the library: citations, links made by a person, proposals that
   * are not decided, and where asked for the papers that cite the same ones. Nothing is asked elsewhere.
   */
  paperLinks(workIds: readonly Id[], similar: Similar): Promise<PaperLinks>;
  /** These papers in the order in which they are near to what the reader has read and works on. Nothing is asked elsewhere. */
  triage(workIds: readonly Id[]): Promise<TriageView>;
  /** What these papers cite together, and who and where recurs, from the library alone. */
  surveyLibrary(workIds: readonly Id[]): Promise<SurveyView>;
  deleteWikiPage(id: Id): Promise<void>;
  /** With an `id` only what is given changes; a new idea needs a title. */
  saveIdea(idea: Partial<Idea>): Promise<Id>;
  linkIdea(id: Id, change: IdeaLinks): Promise<void>;
  /** An open problem it was made from is open again, unless another idea came from it. */
  deleteIdea(id: Id): Promise<void>;
  setIdeaStatus(id: Id, status: IdeaStatus): Promise<void>;
  setIdeaField(id: Id, field: IdeaField, value: string): Promise<void>;
  saveProblem(p: Partial<OpenProblem> & { title: string }): Promise<Id>;
  promoteProblem(problemId: Id): Promise<Id>;
  /** A comparison of papers (REQ-IDEA-06). Its cells are written one by one. */
  saveTable(table: TableInput): Promise<Id>;
  changeTable(id: Id, change: TableChange): Promise<void>;
  saveTableCell(tableId: Id, workId: Id, columnId: Id, change: CellChange): Promise<void>;
  /** The reader's remarks on these papers, also while none of them is open: the projection holds those of open papers only. */
  remarks(workIds: readonly Id[]): Promise<Annotation[]>;
  /** The page of a paper or a project, made from the library now (Run 4 W9); null when it is not there. Nothing is stored or sent. */
  generatedPage(of: PageOf): Promise<GeneratedPage | null>;
  deleteTable(id: Id): Promise<void>;
  /** One that became an idea stays. */
  removeProblem(id: Id): Promise<void>;
  /** With `versionId` and `at` the quotation is read from the text there, whatever is given. */
  saveNugget(n: NewNugget): Promise<Id>;
  updateNugget(id: Id, patch: Partial<Pick<Nugget, 'text' | 'kind'>>): Promise<void>;
  /** With its links; open problems that came from it stay. */
  removeNugget(id: Id): Promise<void>;
  /** With `id` only the remark changes. */
  saveLink(l: NewLink): Promise<Id>;
  compareWith(c: NewComparison): Promise<Id>;
  changeRelation(linkId: Id, relation: NuggetLink['relation']): Promise<void>;
  removeLink(id: Id): Promise<void>;

  // group work
  postDiscussion(input: { projectId: Id; workId: Id | null; title: string; body: string }): Promise<Id>;
  replyDiscussion(id: Id, body: string): Promise<void>;
  scheduleSession(input: Omit<ReadingSession, 'id' | 'state'>): Promise<Id>;
  publishHandout(workId: Id, projectId: Id, body: string): Promise<Id>;

  // sharing and access
  shareFile(req: ShareFileRequest): Promise<{ outcome: 'file' | 'link-only' | 'blocked' | 'needs-confirmation'; explanation: string }>;
  withdrawGrant(grantId: Id): Promise<void>;
  inviteMember(input: { email: string; role: Role; projectIds: Id[] }): Promise<Id>;
  revokeInvitation(id: Id): Promise<void>;
  setMemberRole(memberId: Id, role: Role): Promise<void>;
  removeMember(memberId: Id): Promise<void>;
  revokeDevice(memberId: Id, deviceId: Id): Promise<void>;
  setProjectOverride(projectId: Id, memberId: Id, role: Role | null): Promise<void>;

  // synchronization
  addSyncRule(rule: Omit<SyncRule, 'id'>): Promise<void>;
  removeSyncRule(id: Id): Promise<void>;
  setContentClass(cls: ContentClass, on: boolean): Promise<void>;
  setSyncFrequency(f: SyncSettings['frequency'], intervalMinutes?: number): Promise<void>;
  syncNow(): Promise<void>;
  resolveConflict(id: Id, choice: 'mine' | 'theirs' | 'both'): Promise<void>;
  restoreDeleted(id: Id): Promise<void>;
  retryTransfer(id: Id): Promise<void>;
  downloadVersion(versionId: Id): Promise<void>;
  evictVersion(versionId: Id): Promise<void>;
  simulateRemoteEdit(): Promise<void>;
  simulateTransferInterruption(): Promise<void>;
  /** Replay the last accepted operation as if its acknowledgement was lost (idempotency demonstration). */
  simulateLostAck(): Promise<string>;

  // discovery (simulated providers)
  discover(seedIds: Id[], relations: ExternalWork['relation'][]): Promise<{ results: ExternalWork[]; page: number; pages: number; provider: string }>;
  importDiscovered(ids: Id[], destination: { projectId: Id; collectionId: Id | null }): Promise<Id[]>;
}

export interface ZoteroCollectionTreeNode {
  key: string;
  name: string;
  children: ZoteroCollectionTreeNode[];
  itemKeys: string[];
}

export interface ZoteroLibraryNode {
  id: string;
  name: string;
  kind: 'personal' | 'group';
  collections: ZoteroCollectionTreeNode[];
}

export interface ZoteroOptions {
  metadata: boolean;
  pdfs: boolean;
  notes: boolean;
  tags: boolean;
  annotations: boolean;
  mode: 'one-time' | 'linked';
  keyPolicy: 'keep-native' | 'prefer-bbt';
}

/** Its key is never part of the settings: only whether one is kept. */
/** What OpenAlex said of its budget in its last answer (Run 4 W3). */
export interface DiscoveryBudget { left: number; of: number; key: boolean; said: string }

export interface WebSearchSettings { kind: 'none' | 'brave' | 'searxng'; address: string; keyKept?: boolean }

export type DiscoveryRelation = 'reference' | 'citing' | 'shared-reference' | 'same-author' | 'recent';
export type DiscoveryAsk = { kind: 'around'; workIds: Id[]; relations: DiscoveryRelation[] } | { kind: 'words'; words: string };
/** Exactly what a search would send, and to whom, before anything is sent. */
export type DiscoveryPreview =
  | { ok: true; id: Id; to: { name: string; host: string }[]; words: string | null; identifiers: { title: string; value: string }[]; withheld: WithheldPaper[] }
  | { ok: false; reason: string; withheld?: WithheldPaper[] };
/** `named`: only an identifier is missing, so that the paper can be looked up by its title first (U-16). */
export interface WithheldPaper { title: string; why: string; named?: Id }
/** A paper found outside the library, for the search that is open (REQ-GRF-05). */
export interface FoundView {
  id: Id;
  title: string;
  authors: Author[];
  year: number | null;
  venue: string;
  doi: string | null;
  arxiv: string | null;
  citations: number | null;
  open: 'open' | 'closed' | 'unknown';
  /** A copy a service says is free to read; `pdf` where its licence lets anyone keep one, and who says so (REQ-LIB-07). */
  copy: { url: string; licence: string | null; pdf?: { url: string; by: string; of: string[]; version?: 'submitted' | 'accepted' | 'published' } } | null;
  topics: string[];
  retracted: boolean;
  /** The services that have it, and where they disagree. */
  from: string[];
  differs: { field: 'title' | 'year' | 'venue'; service: string; value: string }[];
  /** Null where the order is that of the services. */
  score: number | null;
  reasons: string[];
  to: { workId: Id; how: 'cited' | 'cites' | 'shares' | 'author' }[];
  /** Papers of the library it may be. */
  library: { workId: Id; reason: ReferencePlanItem['matches'][number]['reason'] }[];
  /** Whether what it cites, and what cites it, can be asked for. */
  canOpen: boolean;
  /** How near it is to what the reader has read and works on, by rules on this computer (READ-TRI-01). */
  fit: { score: number; reasons: string[]; /** Its place in that order. */ place: number };
  /** About something else than the papers the search began with. */
  apart: boolean;
  /** Drawn once for it: the smallest below a cut are named (`belowCut`). */
  draw: number;
}
/** An area as its papers show it: what those begun with cite together, and who and where recurs among these (READ-TRI-04). */
export interface SurveyView {
  /** `by`: how many of the papers begun with cite it. */
  shared: { id: Id; title: string; by: number }[];
  /** Cited together too, and not looked up yet: nothing but that is known of them. */
  waiting: number;
  authors: { id: string; name: string; papers: number }[];
  venues: { id: string; name: string; papers: number }[];
}
/** Papers of the library in the order in which they are near to what the reader has read and works on (READ-TRI-01, READ-TRI-03). */
export interface TriageView {
  ranked: { workId: Id; score: number; reasons: string[] }[];
  /** So many are to be read first. */
  cut: number;
  far: Id[];
  below: Id[];
  /** How many of each list were asked for; nought where the reader switched one off. */
  asked: { far: number; below: number };
  /** What they were compared with. */
  against: { read: number; projects: number; problems: number };
}
/** A paper an agent named, and whether a scholarly service has it. */
export interface NamedView {
  title: string;
  authors: string;
  year: number | null;
  identifier: string | null;
  why: string;
  /** `held`: not looked up on purpose, as it looks like a paper of the reader that stays here. */
  state: 'waiting' | 'found' | 'not-found' | 'not-asked' | 'held';
  foundId: Id | null;
  note: string;
}
export interface DiscoveryView {
  searchId: Id;
  kind: 'around' | 'words' | 'agent';
  /** What can be asked for further, each a page at a time. */
  /** `keyHelps`: a key of the person's own would help with what went wrong (Run 4 W3). */
  streams: { key: string; label: string; service: string; total: number | null; seen: number; more: boolean; problem?: string; keyHelps?: boolean; /** Left out as parts of papers (review R4-2-05). */ parts?: number }[];
  /** Papers to start from that gave nothing: no service has it, none could say so, or a rule keeps it here. */
  unknown: { title: string; why: string; how: 'unknown' | 'failed' | 'kept' }[];
  found: FoundView[];
  /** So many stand above the cut; of the others so many are named, so that no order hides them (READ-TRI-03): far from the subject, and drawn. */
  cut: number;
  asked: { far: number; below: number };
  /** For a search around papers that OpenAlex knows; people and places also where it began with one. */
  survey: SurveyView | null;
  full: boolean;
  named: NamedView[];
}

/** The model server a person set up (D-35). Its key is never part of the settings: only whether one is kept. */
export interface AiProviderSettings {
  kind: 'none' | 'local' | 'lab' | 'cloud';
  label: string;
  /** The address the requests are made under, often ending in /v1. */
  endpoint: string;
  model?: string;
  /** How many tokens the model takes at a time. */
  room?: number;
  /** The server was seen to accept a request for JSON. */
  json?: boolean;
  /** The model was seen to recognise a picture. */
  pictures?: boolean;
  /** Asked as a lookup agent, it found a paper that was too new to have learnt. */
  searches?: boolean;
  keyKept?: boolean;
}

/** What will be sent, exactly, and where (REQ-AI-02). Nothing is sent by preparing it. */
export type AiPreview =
  | {
      ok: true;
      id: Id;
      place: 'local' | 'lab' | 'cloud';
      host: string;
      model: string;
      mode: AiPrivacyMode;
      /** The reader must confirm this request (cloud with confirmation). */
      confirm: boolean;
      scope: ScopeId;
      scopes: { id: ScopeId; label: string }[];
      messages: { role: 'system' | 'user'; content: string }[];
      /** The picture that goes with them: a PNG in base64. */
      picture?: { data: string; width: number; height: number };
      /** About how many tokens it is. */
      tokens: number;
      /**
       * What the reader wrote about other papers (READ-PRIN-02): how many papers could go along, how many do, and how
       * many stay because of a rule of their own. Absent where a request does not use it, or there is nothing.
       */
      notes?: { papers: number; sent: number; kept: number };
      /** Parts that did not fit, and parts sent only in part. */
      left: string[];
      cut: string[];
      /** Earlier questions of this conversation that do not go: for want of room, and because of another paper's rule. */
      talk?: { left: number; kept: number };
    }
  /**
   * `notes`: it can be asked with what the reader wrote about this many related papers, and only so (review M36-03).
   * `status`: only the paper's unconfirmed status forbids it, so that the person can be asked what the paper is (U-24).
   */
  | { ok: false; reason: string; notes?: number; status?: true };

export type TableInput = Pick<ComparisonTable, 'title' | 'projectId' | 'workIds' | 'columns'>;
export type WikiPageChange = Partial<Pick<WikiPageInput, 'body' | 'parentId' | 'was' | 'goesOn'>> & { addTag?: string; removeTag?: string };
export type Pass3Patch = Partial<Omit<ReaderState['pass3'], 'hintsUsed' | 'own'>> & { own?: Partial<NonNullable<ReaderState['pass3']['own']>> };

/** Where a request would go now, as the core decides it from the address and the model (review R4-M7-02). */
export interface AiPlaceView { place: 'local' | 'lab' | 'cloud'; host: string; model: string }

export type AiResult = { ok: true; fragmentIds: Id[]; /** The search that holds what an agent named. */ searchId?: Id; /** The answer to a question about no paper, shown and not kept (ADR 0051 §7). */ said?: string; notice?: string } | { ok: false; reason: string; status?: true };

/** A model server on this computer at its usual address: its models, or why it did not answer. */
export interface LocalModelServer { name: 'Ollama' | 'LM Studio'; endpoint: string; models: string[] | null; reason?: string }

/** What a model server said of itself; `answers` is null while no model is chosen. */
/**
 * The steps of a check of a model server, in order (Run 4 W4): its address is allowed, the server is reached, it takes the
 * key, it lists its models, it knows the model named, and the model answers.
 */
export const AI_CHECK_STEPS = ['address', 'reach', 'key', 'models', 'model', 'answer'] as const;
export type AiCheckStep = (typeof AI_CHECK_STEPS)[number];

/**
 * What was served to an AI application on this computer (ADR 0051 §5): one row a day for each tool, paper and reason
 * for a refusal, with counts only. No query, no title, no text is kept.
 */
export interface ServedRow {
  id: Id;
  day: string;
  tool: string;
  workId?: Id;
  refused?: string;
  calls: number;
  chars: number;
  first: string;
  last: string;
}
/** Serving the library to an AI application on this computer, as Settings shows it (ADR 0051). */
export interface ServingState {
  /** Whether this installation can serve at all: only the desktop application, from a folder of the user's own. */
  available: boolean;
  /** Why it cannot, in words; null where it can. */
  refused: string | null;
  /** The person's switch, kept on this computer only. */
  on: boolean;
  /** Whether the pipe is open now. */
  listening: boolean;
  connections: number;
  /** Connections that did not prove the token of this run since ResearchBase started. */
  refusedConnections: number;
  /** One's own papers, and how many of them may be read under the rules now. */
  papers: number;
  servable: number;
  /** Why nothing at all is served now, naming no paper; null where papers may be. */
  modeRefuses: string | null;
  /** Grants in force: kept on this computer and for this session (ADR 0057). */
  grants: number;
  /** Projects that may be named to an application now. */
  projects: number;
  /** The last request an application made since ResearchBase started, and whether it was answered; null when none. */
  lastRequest: { tool: string; at: string; ok: boolean } | null;
  /** Where the grants are kept on this computer, for the screen; null where serving is not offered. */
  grantsFile: string | null;
  /** The list of what is shared is there but unreadable: nothing is shared, and the screen says so. */
  grantsProblem: string | null;
}

/** A grant as Settings › AI applications shows it, with the name of what it is on as it is now (ADR 0057). */
export interface AiGrantView extends AiGrant {
  /** The paper's title, the project's or the folder's name; null when it is no longer in the library. */
  name: string | null;
}

/** What *Share with AI applications…* asks the core to do (ADR 0057, REQ-AI-14). */
export interface ShareWithAi {
  target: AiGrant['target'];
  ids: Id[];
  parts: GrantPart[];
  until: AiGrant['until'];
  /**
   * Papers not confirmed public that the person confirmed, each with the status they saw (review R5-3-02). A paper
   * not listed, or whose status is no longer the one listed, is refused; the others are shared.
   */
  confirm: { id: Id; status: PublicationStatus }[];
  /**
   * Where AI is off: turn it on with “local only” once something was shared, and only then (review R5-3-01, R5-3-07).
   * Never a wider mode: the person's own AI may then use a model on this computer only.
   */
  turnAiOn?: boolean;
}
export interface ShareResult {
  made: number;
  /** Papers not shared, with why, in words; their titles are shown only on this screen. */
  refused: { id: Id; title: string; why: string }[];
  /** AI was off and was turned on with “local only”, as asked. */
  aiTurnedOn: boolean;
}

/** A paper that an application may read now, and which parts (ADR 0057). */
export interface ReadableView { id: Id; title: string; parts: GrantPart[] }

/** *Test connection*: a real handshake and calls through the pipe, step by step (plan M1.6). */
export interface ServingTest {
  ok: boolean;
  steps: { step: 'serving' | 'connection file' | 'handshake' | 'list_projects' | 'search_papers'; ok: boolean; said: string }[];
}
/** A row as Settings shows it: with the paper's title as it is now, looked up when shown. */
export type ServedView = ServedRow & { title: string | null };
export type AiCheck = { ok: true; models: string[]; place: 'local' | 'lab' | 'cloud'; answers: boolean | null; json: boolean; /** Null when this could not be found out. */ pictures: boolean | null; searches?: boolean | null } | { ok: false; reason: string; /** The step that failed; those before it passed, but for `notTried`. */ step?: AiCheckStep; /** Steps before the failed one that were never tried, as when nothing was sent (R4-3-11). */ notTried?: AiCheckStep[] };

/** The instructions in use: the built-in ones, or those of the person's own file (READ-PRIN-05). */
export interface AiMethodState {
  /** The file, whether or not it exists. */
  where: string;
  own: boolean;
  /** Parts of the file that cannot be used; the built-in ones stand in their place. */
  problems: string[];
}

export type NewNugget = Pick<Nugget, 'workId' | 'kind' | 'text' | 'quote' | 'pieceId' | 'checked' | 'versionId' | 'at'>;
export type NewLink = Pick<NuggetLink, 'target' | 'relation' | 'there' | 'remark'> & { id?: Id; nuggetId: Id | null };
/** A comparison with another paper, made by hand: a passage of each, looked for in their texts (READ-PTWO-06). */
export interface NewComparison { workId: Id; versionId: Id | null; otherId: Id; relation: 'agrees' | 'extends' | 'contradicts'; here: string; there: string; remark: string }

export type AiRequest =
  | { kind: 'pass1-highlights' }
  | { kind: 'pass1-background' }
  | { kind: 'pass1-fivecs' }
  | { kind: 'pass1-plan' }
  | { kind: 'pass2-question'; pieceId: Id }
  | { kind: 'pass2-feedback'; pieceId: Id; questionId: Id; answer: string }
  /** `after`: an answer this question follows on; the core takes the conversation it belongs to with it. */
  | { kind: 'ask'; pieceIds: Id[]; question: string; after?: Id }
  /** `at` is the passage's place in the version's text; the core finds the parts it touches (`pieceIds`). */
  | { kind: 'contextual'; action: ContextualAction; pieceId: Id; selection: string; at?: { page: number; start: number; end: number }; region?: AiRegion; pieceIds?: Id[] }
  | { kind: 'summary-check'; summary: string }
  /** With a paper of the library that was kept as a neighbour in Pass 1 (READ-PTWO-06). */
  | { kind: 'neighbour'; otherId: Id }
  | { kind: 'rebuild-hint' }
  | { kind: 'rebuild-compare' }
  | { kind: 'nuggets' }
  | { kind: 'links' }
  | { kind: 'open-problems' }
  | { kind: 'handout' }
  | { kind: 'critical' }
  | { kind: 'standard-highlights' };

/** A marked part of a page, in fractions of it, and its picture (a PNG in base64) as the window drew it. */
export interface AiRegion { page: number; rect: { x: number; y: number; w: number; h: number }; picture: string }

export type ContextualAction = 'explain' | 'walkthrough' | 'assumption' | 'evidence' | 'compare' | 'question' | 'limits';

export type { Residency };
