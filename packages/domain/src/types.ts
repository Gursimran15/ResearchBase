/**
 * ResearchBase domain types shared by the interface and every CoreClient
 * implementation (the simulated core today, the TypeScript core in Electron later; D-49).
 *
 * Record boundaries follow the Phase 0 review correction P1-5: bibliographic
 * work, version and file, project membership, collection edges, file grants,
 * per-reader state and private overlays are separate records.
 */

export type Id = string;
export type IsoDate = string;

// ---------------------------------------------------------------- identity

export type Role = 'owner' | 'admin' | 'researcher' | 'contributor' | 'viewer';

export interface Member {
  id: Id;
  name: string;
  initials: string;
  /** Workspace role. Project overrides live on the project. */
  role: Role;
  email: string;
  status: 'active' | 'invited' | 'removed';
  devices: Device[];
}

export interface Device {
  id: Id;
  label: string;
  state: 'active' | 'revoked' | 'lost';
  lastSeen: IsoDate;
}

export interface Invitation {
  id: Id;
  workspaceId: Id;
  /** Invitation is bound to the intended identity (P1-10). */
  intendedEmail: string;
  role: Role;
  projectIds: Id[];
  expiresAt: IsoDate;
  state: 'pending' | 'accepted' | 'expired' | 'revoked';
  createdBy: Id;
}

// ---------------------------------------------------------------- structure

export type WorkspaceKind = 'personal' | 'group';

export interface Workspace {
  id: Id;
  name: string;
  kind: WorkspaceKind;
  /** Exactly one synchronization authority per shared workspace (REQ-SYNC-08). */
  authority: 'this-device' | 'group-server';
  /** Changes when the membership or device policy changes; used for revocation (P0-4). */
  revocationEpoch: number;
}

export type Visibility = 'private' | 'selected' | 'group';
export type AiPrivacyMode = 'disabled' | 'local-only' | 'lab-only' | 'cloud-confirm' | 'cloud-allowed';

export interface Project {
  id: Id;
  workspaceId: Id;
  name: string;
  description: string;
  goal: string;
  ownerId: Id;
  visibility: Visibility;
  /** Members allowed when visibility is 'selected'. */
  selectedMemberIds: Id[];
  /** Project-level role overrides (REQ-ACL-03). */
  roleOverrides: Record<Id, Role>;
  aiPolicy: AiPrivacyMode;
  /** Off: no paper of this project is sent to a service to start a search from (REQ-AI-04). Absent means allowed. */
  searches?: 'off' | 'on';
  /** When true, members may not keep offline copies (REQ-ACL-09 online-only). */
  onlineOnly: boolean;
  /**
   * The project administrator's policy for sharing files in this project (D-46). Absent means no files: a file is
   * published only when this policy permits it for the audience and the uploader confirms (REQ-SHR-09).
   */
  fileSharing?: FileSharingPolicy;
  /**
   * Internal Research Group Reading (D-235, ADR 0063): files whose rights basis is an institutional licence or unknown
   * may be shared with the project's members for internal reading, on the sharer's confirmation. Absent means off.
   */
  internalReading?: boolean;
  createdAt: IsoDate;
  color: string;
}

/** D-46: whether the administrator lets members share files in a project, and with which audience. */
export type FileSharingPolicy = 'any-audience' | 'selected-members' | 'none';

export interface Collection {
  id: Id;
  projectId: Id;
  parentId: Id | null;
  name: string;
  /** Narrower audience than the project; restrictions on ancestors always apply (P0-1). */
  restrictedTo: Id[] | null;
}

// ---------------------------------------------------------------- bibliography

export interface Author {
  given: string;
  family: string;
  /** Corporate authors are kept whole and protected in BibTeX. */
  corporate?: boolean;
}

/** `unknown` until someone says otherwise: an import never invents a status (review M1-01). */
export type PublicationStatus = 'published' | 'accepted' | 'preprint' | 'under-review' | 'unpublished' | 'unknown';
export type EntryType = 'article' | 'inproceedings' | 'incollection' | 'book' | 'techreport' | 'phdthesis' | 'mastersthesis' | 'dataset' | 'misc';

/** A bibliographic work. One work can belong to several projects (REQ-WS-03). */
export interface Work {
  id: Id;
  workspaceId: Id;
  entryType: EntryType;
  title: string;
  authors: Author[];
  /** Null when unknown; never filled with a guess such as the import date. */
  year: number | null;
  venue: string;
  volume?: string;
  /** The issue of a journal, or the number of a report or in a series. */
  number?: string;
  pages?: string;
  publisher?: string;
  series?: string;
  /** Of a book or a collection. */
  editors?: Author[];
  doi?: string;
  arxiv?: string;
  url?: string;
  /** What OpenAlex calls the paper, where it was found there by its title: public, as a DOI is (D-108). */
  openalex?: string;
  abstract: string;
  /** Stable citation key. Never regenerated once set (P1-7). */
  citationKey: string;
  /** Earlier keys that still resolve to this work. */
  keyAliases: string[];
  /** Where the key came from, shown when sources disagree. */
  keySource: 'zotero-native' | 'better-bibtex' | 'extra-field' | 'researchbase' | 'user';
  status: PublicationStatus;
  /** The status a person gave it themselves, and when. One that a file, Zotero or a service gave has none, and opens nothing (U-24). */
  statusConfirmed?: { status: PublicationStatus; at: IsoDate };
  tags: Id[];
  addedAt: IsoDate;
  addedBy: Id;
  importedFrom: 'pdf' | 'zotero' | 'bibtex' | 'ris' | 'csl-json' | 'csv' | 'json' | 'doi' | 'arxiv' | 'discover' | 'shared';
  /** Synthetic sample papers carry a body for the reader; metadata-only works do not. */
  hasBody: boolean;
  /** The reader's rule for AI on this paper, in place of the one its state gives (`paperMode`). */
  aiPolicy?: AiPrivacyMode;
  /** Null when no citation source was asked; shown only when known. */
  citationCount: number | null;
  topics: string[];
  /**
   * Set while the details are proposals that nobody has checked: from the file
   * name, or read from the PDF. Cleared when the user saves the details.
   */
  metadataReview?: 'file-name' | 'pdf';
  /** Where each bibliographic value came from (Run 4 W1, `library/provenance.ts`). Absent on papers of earlier versions. */
  fieldSources?: Partial<Record<'title' | 'authors' | 'year' | 'venue' | 'entryType' | 'volume' | 'number' | 'pages' | 'publisher' | 'series' | 'editors' | 'doi' | 'arxiv' | 'url' | 'abstract', 'zotero' | 'pdf' | 'file-name' | 'file' | 'crossref' | 'openalex' | 'arxiv' | 'discovery' | 'person' | 'group' | 'example'>>;
}

/** A version of a work's file. The original stays immutable (P1-6). */
/** What something was made from in Zotero, so that another import knows it again (REQ-ZOT-09). */
export interface FromZotero {
  library: string;
  key: string;
  version: number | null;
  /** The hash of its words as they were taken over: while they still have it, nobody changed them here. */
  was?: string;
}

export interface WorkVersion {
  id: Id;
  workId: Id;
  label: string;
  fileHash: string;
  pages: number;
  sizeMb: number;
  addedAt: IsoDate;
  kind: 'pdf' | 'supplement';
  fileName: string;
  /** Reading the PDF's text (extractor process): absent for versions without a file of ours. */
  /**
   * Text extraction. `attempts` counts failed readings; a failure other than password, invalid or too large is
   * retried at start up to a limit, and the user can ask for another reading (review M2-05).
   */
  text?:
    | { state: 'pending'; attempts?: number }
    | { state: 'ready'; pages: number; truncatedAfter: number | null }
    | { state: 'failed'; reason: string; code?: 'password' | 'invalid' | 'too-large' | 'failed'; attempts?: number };
  /** Fetched by the reader's click from where a service named a copy under an open licence (REQ-LIB-07). */
  got?: { url: string; licence: string; by: string; at: IsoDate; version?: 'submitted' | 'accepted' | 'published' };
  from?: FromZotero;
}

export type RightsBasis =
  | 'open-licence'
  | 'author-permission'
  | 'institutional-licence'
  | 'own-work'
  | 'publisher-restricted'
  | 'unknown';

/**
 * Explicit, rights-aware grant of a file version to a project audience (P0-2).
 * Without a 'shared' grant, a member sees metadata and a source link only.
 */
export interface FileGrant {
  id: Id;
  versionId: Id;
  projectId: Id;
  state: 'shared' | 'link-only' | 'withdrawn';
  rightsBasis: RightsBasis;
  licence: string;
  approvedBy: Id;
  approvedAt: IsoDate;
  note: string;
  /** D-46: what the grant was decided on. Present on grants made since D-46 was implemented. */
  decidedOn?: { policy: FileSharingPolicy; audience: 'selected' | 'group'; uploaderConfirmed: boolean };
  /** Shared for the project's internal reading only (D-235): it holds only while the project's option is on. */
  reading?: 'internal';
}

/** Edge: a work belongs to a project and optionally a collection in it. */
export interface Membership {
  workId: Id;
  projectId: Id;
  collectionId: Id | null;
  addedBy: Id;
  addedAt: IsoDate;
}

export interface Tag {
  id: Id;
  name: string;
}

// ---------------------------------------------------------------- reading

export type ReadingMode = 'standard' | 'pass1' | 'pass2' | 'pass3' | 'critical';

/** Pass 2 piece state; the order is fixed (READING_MODE.md). */
export type PieceState = 'unread' | 'read' | 'questioned' | 'answered' | 'checked' | 'clear';

export type ReadingStatus = 'unread' | 'skimmed' | 'reading' | 'read' | 'reference' | 'later' | 'stopped';

export interface Pass1Record {
  background: Record<Id, 'known' | 'lookup' | 'skip' | 'undecided'>;
  fiveCs: Record<'category' | 'context' | 'correctness' | 'contributions' | 'clarity', { text: string; checked: boolean }>;
  considered: Record<'credentials' | 'audience' | 'overt' | 'covert', string>;
  decision: 'undecided' | 'continue' | 'stop' | 'skip' | 'reference' | 'later' | 'assign';
  plan: string[];
  neighbours: Id[];
}

export interface Pass3Record {
  rebuild: string;
  rebuildFinished: boolean;
  /** Hints that were shown; counted by the core. */
  hintsUsed: number;
  /** The reader's own comparison with the paper, a point on each line. */
  own?: { leftOut: string; added: string; notChallenged: string };
}

/** Private per-reader state. Never enters the group outbox (P1-5). */
export interface ReaderState {
  readerId: Id;
  workId: Id;
  status: ReadingStatus;
  lastPiece: Id | null;
  mode: ReadingMode;
  pieces: Record<Id, PieceState>;
  pass1: Pass1Record;
  pass3: Pass3Record;
  showAiHighlights: boolean;
  /** As `Annotation.taken`. */
  taken?: TakenWords[];
  /** What happened with the paper, the oldest first (REQ-RDR-09). Absent where nothing was recorded, as before 2026-12-19. */
  history?: ReadingEvent[];
  updatedAt: IsoDate;
}

/** Words of a model, and the passage shown with them. */
export interface TakenWords {
  text: string;
  quote?: string;
  /** The other papers and projects the answer was made with: their rules hold where these words stand. */
  about?: Id[];
  /** The background term these words named, where the reader marked it. */
  term?: Id;
}

/** A status the paper was given, a mode it was read in, or a day on which the reader went on reading it. */
export type ReadingEvent = { at: IsoDate } & ({ did: 'status'; to: ReadingStatus } | { did: 'mode'; to: ReadingMode } | { did: 'read' });

/** A mark's kind. `highlight` is the plain one, a highlighter's yellow and nothing more (Run 4 W6). */
export type HighlightCategory = 'highlight' | 'question' | 'claim' | 'evidence' | 'assumption' | 'note';

/** A kind of mark that the reader made: a name, a colour and a sign beside the five that come with ResearchBase. */
export interface OwnKind { id: Id; name: string; colour: string; sign: string }
/** What a marked part of a page is. */
export type MarkPart = 'figure' | 'table' | 'equation' | 'other';

export interface TextAnchor {
  versionId: Id;
  pieceId: Id;
  quote: string;
  prefix: string;
  suffix: string;
  /** Character offsets inside the piece's text. */
  start: number;
  end: number;
  page: number;
}

export interface RegionAnchor {
  versionId: Id;
  pieceId: Id;
  figureId: Id;
  page: number;
  /** Normalized rectangle inside the figure, 0..1. For a mark by area, the box around its rectangles. */
  rect: { x: number; y: number; w: number; h: number };
  /**
   * A mark by area (ADR 0060): where the selected text could not be matched with the paper's text, the place where it
   * was drawn, one rectangle per line. Older versions read it as a region of `rect`.
   */
  area?: true;
  rects?: { x: number; y: number; w: number; h: number }[];
}

/** Annotation visibility: private by default; shared only by explicit choice. */
export type AnnotationAudience = { kind: 'private' } | { kind: 'project'; projectId: Id };

export interface Annotation {
  id: Id;
  /** On a group's paper: words of answers that were removed since and still stand in it. They go when access ends. */
  taken?: TakenWords[];
  workId: Id;
  authorId: Id;
  anchor: TextAnchor | RegionAnchor;
  category: HighlightCategory;
  /** One's own kind, as it was called when the mark was made; `category` is then `note`. */
  own?: OwnKind;
  /** On a part of a page: what it is, as the reader says. */
  part?: MarkPart;
  /** Proposed by a model and kept by the reader: by which, and when it was proposed. */
  fromAi?: { id: Id; model: string; at: IsoDate };
  body: string;
  /** A colour of its own (`#rrggbb`), as a mark from Zotero has; otherwise that of its kind. */
  colour?: string;
  /** Drawn as a line under the words. */
  underline?: true;
  from?: FromZotero;
  audience: AnnotationAudience;
  createdAt: IsoDate;
  replies: Reply[];
  /** Who removed it, while the server keeps it for restoring (B-06, review M11-02); absent while it is live. */
  removedBy?: Id;
  /** Removed because its making was undone: not listed among the deleted marks (Run 5 M2). */
  takenBack?: true;
  /**
   * Places the reader confirmed in other versions of the paper, by version (B-43, K-61). The original anchor is never
   * changed: it is the note's evidence of where it was made.
   */
  confirmedAnchors?: Record<Id, TextAnchor>;
}

export interface Reply {
  id: Id;
  authorId: Id;
  body: string;
  createdAt: IsoDate;
}

// ---------------------------------------------------------------- AI (simulated in the prototype)

export type Grounding = 'paper' | 'background' | 'interpretation' | 'unverified';
export type AiFragmentKind =
  | 'highlight'
  | 'background'
  | 'five-c'
  | 'plan'
  | 'question'
  | 'feedback'
  | 'answer'
  | 'explanation'
  | 'comparison'
  | 'summary-check'
  | 'rebuild-hint'
  | 'rebuild-compare'
  | 'nugget'
  | 'link'
  | 'open-problem'
  | 'novelty'
  | 'handout'
  | 'review';

/**
 * Generated content with provenance (P1-8). `pieceIds` lists every piece of the
 * paper the fragment depends on; visibility is decided by aiVisible().
 */
export interface AiFragment {
  id: Id;
  workId: Id;
  readerId: Id;
  kind: AiFragmentKind;
  pieceIds: Id[];
  category?: HighlightCategory;
  grounding: Grounding;
  text: string;
  /** The words are the paper's own where `verified`; `at` is their place in the text of `versionId`. */
  quote?: { pieceId: Id; text: string; verified: boolean; at?: { page: number; start: number; end: number } };
  /** The version it was made from; absent in the demonstration. */
  versionId?: Id;
  /** Where it was computed. */
  place?: 'local' | 'lab' | 'cloud';
  /** Other papers of the reader whose notes went with the request, and projects whose description did: their rules hold for these words too. */
  about?: Id[];
  checked: boolean;
  createdInMode: ReadingMode;
  model: string;
  createdAt: IsoDate;
  /** Reader decisions on proposals; null while undecided. */
  decision: null | 'accepted' | 'rejected' | 'edited';
  /** Kind-specific details (term, rung, five-C name, link target...). */
  meta?: Record<string, string | number | boolean>;
}

// ---------------------------------------------------------------- knowledge

export interface WikiRevision {
  at: IsoDate;
  /** When another text took its place; a stretch of writing begins there. */
  replacedAt?: IsoDate;
  authorId: Id;
  body: string;
}

export interface WikiPage {
  id: Id;
  workspaceId: Id;
  title: string;
  body: string;
  tags: string[];
  parentId: Id | null;
  audience: AnnotationAudience;
  history: WikiRevision[];
  updatedAt: IsoDate;
  updatedBy: Id;
  /** Server version for sync (P0-3); local edits keep the base they started from. */
  serverVersion: number;
  from?: FromZotero;
  /** The paper or project whose generated page this page's text belongs to (Run 4 W9): one such page for each. */
  about?: { kind: 'paper' | 'project'; id: Id };
}

/** Kept from a proposal of a model: which one, and which model worded it, until the reader writes it anew. */
export interface FromModel {
  fragmentId?: Id;
  model?: string;
  /** As `Annotation.taken`. */
  taken?: TakenWords[];
}

export interface Nugget extends FromModel {
  id: Id;
  workId: Id;
  kind: 'claim' | 'method' | 'idea';
  text: string;
  quote: string;
  pieceId: Id;
  ownerId: Id;
  checked: boolean;
  /** Where the quotation stands; absent for one typed by hand, and in records from before this was kept. */
  versionId?: Id;
  at?: { page: number; start: number; end: number };
}

/** Where a passage stands in the text of a version. */
export interface TextPlace { versionId: Id; page: number; start: number; end: number }

/**
 * What a nugget has to do with one's own work or with another paper, with a passage from each side (READ-PTHR-06), or what
 * a paper has to do with another one (READ-PTWO-06).
 */
export interface NuggetLink extends FromModel {
  id: Id;
  /** The nugget's paper. */
  workId: Id;
  /** Null where the paper itself is compared: then the link holds its passage. */
  nuggetId: Id | null;
  here?: { text: string; at?: TextPlace };
  target: { kind: 'project' | 'work'; id: Id };
  relation: 'fits' | 'changes' | 'agrees' | 'extends' | 'contradicts';
  /** The passage of the other side; the nugget holds that of its own. */
  there: string;
  /** Where it was found in the other paper. */
  thereAt?: TextPlace;
  /** Why, as it was proposed. */
  text: string;
  /** The relation `text` was written for, where the reader has changed it since. */
  saidOf?: NuggetLink['relation'];
  /** The reader's own words about it. */
  remark: string;
  /** What else went into `text`: their rules hold for it too. */
  about?: Id[];
  ownerId: Id;
  createdAt: IsoDate;
}

export interface OpenProblem extends FromModel {
  id: Id;
  /** Other papers and projects whose words went into it: their rules hold for it too. */
  about?: Id[];
  title: string;
  whyItMatters: string;
  nuggetId: Id | null;
  workId: Id | null;
  projectId: Id | null;
  ownerId: Id;
  status: 'open' | 'promoted' | 'dropped';
}

export type IdeaStatus = 'proposed' | 'exploring' | 'active' | 'paused' | 'done';

export interface Idea {
  id: Id;
  title: string;
  status: IdeaStatus;
  projectId: Id | null;
  ownerId: Id;
  contributors: Id[];
  fromProblemId: Id | null;
  linkedWorkIds: Id[];
  /** What it builds on, passage by passage; absent in records from before this was kept. */
  nuggetIds?: Id[];
  fields: Record<IdeaField, string>;
  /** Said by a person, never by a model; taken back whenever the text changes (REQ-IDEA-04). */
  noveltyVerified: boolean;
  noveltyCheckedAt?: IsoDate;
  /** Words in the fields that came from elsewhere: the rules of their papers hold while they stand there. */
  taken?: TakenWords[];
  updatedAt: IsoDate;
}

/** What a model said when it compared an idea with one linked paper. */
export interface IdeaPoint {
  workId: Id;
  relation: 'same' | 'close' | 'differs';
  text: string;
  /** Found by the application in what was given about the paper. */
  quote: string;
  /** The papers and projects whose rules hold for it, its own paper among them. */
  about: Id[];
}
/** The last comparison of an idea by a model (REQ-IDEA-04): provisional always, and kept apart from the idea. */
export interface IdeaComparison {
  id: Id;
  ideaId: Id;
  model: string;
  place: 'local' | 'lab' | 'cloud';
  at: IsoDate;
  /** The papers it was given, with a point or without. */
  compared: Id[];
  points: IdeaPoint[];
  /** Points left out: without a quotation that is in what was given, or beyond the most that are taken. */
  left: number;
  /** The idea's project, and papers whose words stand in the idea: it is shown only while AI is allowed for all of them. */
  about?: Id[];
  /** Of the idea's words at that time: whether they changed since can be seen. */
  of: string;
}

export interface ComparisonColumn {
  id: Id;
  label: string;
}
export interface ComparisonCell {
  text: string;
  nuggetIds: Id[];
}
/** Papers side by side (REQ-IDEA-06). */
export interface ComparisonTable {
  id: Id;
  title: string;
  projectId: Id | null;
  ownerId: Id;
  workIds: Id[];
  columns: ComparisonColumn[];
  /** By paper, then by column; only what is not empty. */
  cells: Record<Id, Record<Id, ComparisonCell>>;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export type IdeaField =
  | 'problem'
  | 'motivation'
  | 'literature'
  | 'gap'
  | 'hypothesis'
  | 'novelty'
  | 'merit'
  | 'impact'
  | 'feasibility'
  | 'evaluation'
  | 'risks'
  | 'venues'
  | 'people';

// ---------------------------------------------------------------- group work

export interface DiscussionMessage {
  id: Id;
  authorId: Id;
  body: string;
  createdAt: IsoDate;
}

export interface Discussion {
  id: Id;
  projectId: Id;
  workId: Id | null;
  title: string;
  messages: DiscussionMessage[];
  resolved: boolean;
}

export interface ReadingSession {
  id: Id;
  projectId: Id;
  workId: Id;
  date: IsoDate;
  presenterId: Id;
  handoutPageId: Id | null;
  state: 'upcoming' | 'archived';
  questions: string[];
}

// ---------------------------------------------------------------- graph

/** `author` and `venue`: computed on this computer between chosen papers (Run 4 W8); never kept or shared. */
export type EdgeKind = 'cites' | 'similar' | 'researcher' | 'ai-suggested' | 'author' | 'venue';

export interface CitationEdge {
  id: Id;
  /** Citing work for 'cites'; arrow points from citing to cited. */
  from: Id;
  to: Id;
  kind: EdgeKind;
  /** Provider or person that asserted the edge. */
  source: string;
  /** 'verified' needs matched endpoints and reference evidence (P1-9). */
  evidence: 'reference-matched' | 'provider-asserted' | 'computed' | 'human' | 'pending';
  score?: number;
  label?: string;
  /** Of a citation found in a reference list: by what, and on which page of the citing paper. */
  by?: 'doi' | 'arxiv' | 'title';
  page?: number;
  /** The cited paper's details were read from its PDF and nobody confirmed them. */
  unchecked?: true;
}

/** A discovered paper: session-only until imported (REQ-GRF-05). */
export interface ExternalWork {
  id: Id;
  title: string;
  authors: Author[];
  year: number | null;
  venue: string;
  doi?: string;
  arxiv?: string;
  citationCount: number | null;
  openAccess: 'open' | 'closed' | 'unknown';
  reason: string;
  relation: 'reference' | 'citing' | 'shared-reference' | 'same-author' | 'recent' | 'outside-interests' | 'random-below-cut';
  connectsTo: Id[];
  /** Where a paper has relations of more than one kind: with which paper, and how. Then `connectsTo` is not used. */
  links?: { to: Id; how: 'cited' | 'cites' | 'shares' | 'author' }[];
  /** The service that says so. */
  source?: string;
  duplicateOf: Id | null;
  score: number;
  topics: string[];
}

// ---------------------------------------------------------------- synchronization

/**
 * What this device keeps of an item (D-47, SYNC_PROTOCOL "Residency settings"), weakest first: records only;
 * records and attachments only while in use; attachments cached once opened; a synchronized copy. Excluded is a
 * rule value, not a residency.
 */
export type Residency = 'metadata' | 'online-only' | 'on-demand' | 'offline';

export type SyncScope =
  | { kind: 'all' }
  | { kind: 'workspace'; workspaceId: Id }
  | { kind: 'project'; projectId: Id }
  | { kind: 'collection'; collectionId: Id; includeDescendants: boolean }
  | { kind: 'paper'; workId: Id };

export interface SyncRule {
  id: Id;
  scope: SyncScope;
  /** 'excluded' removes a subtree or paper from a wider rule. */
  residency: Residency | 'excluded';
}

export type ContentClass =
  | 'metadata'
  | 'pdfs'
  | 'supplements'
  | 'notes'
  | 'annotations'
  | 'wiki'
  | 'ideas'
  | 'ai'
  | 'progress';

export interface SyncSettings {
  rules: SyncRule[];
  contentClasses: Record<ContentClass, boolean>;
  frequency: 'automatic' | 'scheduled' | 'manual';
  intervalMinutes: number;
}

export interface OutboxOp {
  /** Immutable operation id, used for idempotent replay (P0-3). */
  opId: Id;
  recordKind: 'wiki' | 'annotation' | 'discussion' | 'grant' | 'membership' | 'idea';
  recordId: Id;
  /** Server version this change was based on. */
  baseVersion: number;
  summary: string;
  createdAt: IsoDate;
  payload: unknown;
  state: 'pending' | 'sending' | 'quarantined';
}

export interface Conflict {
  id: Id;
  recordKind: 'wiki';
  recordId: Id;
  title: string;
  mine: string;
  theirs: string;
  theirAuthorId: Id;
  base: string;
  /** True when the base text could not be found: own and shared text cannot then be separated. */
  baseUnknown?: boolean;
  detectedAt: IsoDate;
  kind: 'concurrent-edit' | 'edit-after-delete';
}

export interface TransferJob {
  id: Id;
  label: string;
  direction: 'upload' | 'download';
  versionId: Id;
  totalMb: number;
  doneMb: number;
  state: 'running' | 'paused' | 'failed' | 'done';
  error?: string;
  /** For uploads: true once the server accepted the grant after verification. */
  published?: boolean;
}

export interface ActivityEvent {
  id: Id;
  at: IsoDate;
  actorId: Id;
  workspaceId: Id;
  projectId: Id | null;
  text: string;
  target?: { kind: 'work' | 'wiki' | 'idea' | 'project' | 'discussion'; id: Id };
}

export interface AuditEntry {
  id: Id;
  at: IsoDate;
  actorId: Id;
  action: string;
  detail: string;
}
