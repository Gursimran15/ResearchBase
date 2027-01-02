import { KEY_WAY, KEYS_UNREADABLE, type DeviceKeyHost } from './keySignIn';
import { PreparedServers, ServerFolderError, isServerOrigin } from './serverFolder';
import type { PreparedServer, ServerKind } from '@researchbase/domain/serverPrep';
import type { MarkPatch, NewMark, ServedRow, ServedView, ServingState, AiPlaceView, AiGrantView, ShareWithAi, ShareResult, ReadableView, ServingTest } from '@researchbase/domain/client';
import { covers, grantParts, MOST_GRANTS, projectListed, readGrants, whyServed, type AiGrant, type ServeFacts, type WhyServed } from '@researchbase/domain/ai/grants';
import { modeRefuses, NOTHING_SHARED, servable, type ServeHost, type ServeNote } from '../mcp/serve';
import { forgetConnection, startServing, type Serving } from '../mcp/serving';
import { testServing } from '../mcp/selfTest';
import { newToken } from '../mcp/handshake';
import { SCRIPT_IN_EXTENSION, storedEntry } from '../mcp/extensionScript';
import { setupFor, type AiClientSetup } from '@researchbase/domain/ai/clients';
import { KIND_COLOURS, kindColours, markStamp, newMark, ownKindsProblem, patchedMark, tidyKind } from '@researchbase/domain/library/marks';
import type { OwnKind } from '@researchbase/domain/types';
import { namesOf, optionalDetails } from '@researchbase/domain/biblio/fields';
import { applyDetected } from '@researchbase/domain/library/readDetails';
import { detectMetadata, type DetectedMetadata, type Embedded } from '@researchbase/domain/pdfmeta';
import { applyPendingRestore, BackupError, listBackups as listBackupFolders, stageRestore } from './restore';
import { backup, DatabaseSync, type StatementSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { proposeKey, freeKey, keyMark, takenKeys } from '@researchbase/domain/biblio/bibtex';
import { IMPORTED_FROM, mergeRecordInto, recordToWork } from '@researchbase/domain/biblio/fileImport';
import { anchorFromRange, documentText, relocate, sameQuotation, type PageTextMap } from '@researchbase/domain/pdftext';
import { buildSnippet, queryTerms } from '@researchbase/domain/snippet';
import type { AppSettings, BackupListing, CloudCopy, CoreSnapshot, DetailsReadAgain, DiscoveryBudget, DiscoveryAsk, DiscoveryPreview, DiscoveryView, ErasurePreview, ExampleRecord, IdentifierLookupView, WebSearchSettings, ReferenceDecision, ReferencePlanView, SurveyView, SyncStatus, TriageView, WorkPatch, WorkView } from '@researchbase/domain/client';
import { emptyFields, IDEA_PAPERS, linkedAfter, noveltyAfter, type IdeaLinks } from '@researchbase/domain/ideas/idea';
import { changeCell, changeTable, mergeRows, withoutRows, splitRows, TABLE, tableProblem, withoutNugget, type CellChange, type MergedRow, type TableChange } from '@researchbase/domain/ideas/table';
import { diffProjection, deltaIsEmpty, type ProjectionDelta } from '@researchbase/domain/projection';
import type {
  ActivityEvent, AiFragment, AiPrivacyMode, Annotation, Collection, ComparisonTable, Device, Id, Idea, IdeaField, IdeaStatus, Member, Membership, FromModel, TakenWords, TextPlace, Nugget, NuggetLink, OpenProblem, PieceState,
  Project, ReaderState, ReadingMode, Role, Tag, Visibility, WikiPage, Work, WorkVersion, Workspace, IdeaComparison,
} from '@researchbase/domain/types';
import { pageCalled, pagesOnPapers, parentProblem, renameLinks, titleProblem } from '@researchbase/domain/wiki/links';
import { paperPage, projectPage, type GeneratedPage, type PageOf } from '@researchbase/domain/wiki/generated';
import { applyWorkPatch } from '@researchbase/domain/library/workPatch';
import { importSource, noteSources } from '@researchbase/domain/library/provenance';
import { folderAndBelow, folderMoveProblem, folderName, planFolderDelete } from '@researchbase/domain/library/folders';
import { checkSavedSearch, type SavedSearch } from '@researchbase/domain/library/savedSearch';
import { relatedPapers, type ReaderContext, type RelatedCandidate, type RelatedItem } from '@researchbase/domain/library/related';
import { withHistory } from '@researchbase/domain/readingHistory';
import { uuidv7 } from '../ids';
import { APP_MIGRATIONS, migrate, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { openDatabase, transaction, type Db } from '../db/sqlite';
import { FileStore, hashFileAsync, type FileUpload } from '../store/files';
import { indexable, indexedFields, SearchIndex } from '../store/searchIndex';
import { RecordStore } from '../store/records';
import type { Extractor } from '../pdf/extractor';
import { CitableIndex, referenceList, type Citation, type ReferenceList } from '@researchbase/domain/graph/references';
import { Citations } from './citations';
import type { CitationEdge, PublicationStatus } from '@researchbase/domain/types';
import { madeLinks, proposedLinks, sharedReferences, type GroupLinks, type PaperLinks, type Similar } from '@researchbase/domain/graph/links';
import { RecordCache } from '../store/recordCache';
import { buildPlan, planRecords } from './references';
import { ActivityLog, describeActivity, type ActivityKind, type ActivityTargetKind } from '../store/activity';
import { planLookup } from './lookup';
import type { GroupAdminChange, GroupAdminView } from '@researchbase/domain/groupAdmin';
import { internalOnly, type GroupFilesView, type GroupShareResult, type ShareFileInput } from '@researchbase/domain/groupFiles';
import type { GroupAuditView } from '@researchbase/domain/groupAudit';
import type { KeepDefaults, KeepScope, KeepSetting } from '@researchbase/domain/groupKeeping';
import type { SharedChange, SharedItem, SharedOverview, SharedScope } from '@researchbase/domain/groupShared';
import { mergeWorks, unmergeWork, type MergeChoices } from '@researchbase/domain/library/mergeWorks';
import { paperMarks, type GroupLibraryChange, type GroupLibraryView } from '@researchbase/domain/groupLibrary';
import { WORK_FIELDS } from '@researchbase/domain/sync/client';
import { computerName, type GroupComputers, type GroupDecision, type GroupIssues, type GroupSchedule, type GroupView } from '@researchbase/domain/groups';
import { Groups } from './groups';
import { GroupError, type CutPlan } from '../folder/group';
import type { FolderGroupsHost, FolderPerson } from '../folder/groups';
import type { FolderRequest, FolderRestricted } from '@researchbase/domain/groups';
import { allOwn, groupPaperId, keptNotes, remembering, rememberingRests, type GroupPaperRecord } from './groupReading';
import { GroupServerError } from './groupServer';
import type { SecretStore } from './serverSession';
import { AiService, aiKeyName, type GivenIdea, type Rule as AiRule } from './ai';
import { aiAddress } from '../net/aiRoute';
import { discoveryKeyName, discoveryRoute, KEYED, Scholarly, SearchError, type Budget } from '../adapters/scholarly';
import { CopyError, openCopy, openCopyRoute, plainHttps } from '../adapters/openCopy';
import { publicFetch } from '../net/publicFetch';
import { backupDue } from '@researchbase/domain/library/backupDue';
import { BackupKeys } from './backupKeys';
import { CloudBackups } from './cloudBackups';
import { FolderPlace, tryFolder } from './folderPlace';
import { SealedCopies } from './sealedCopies';
import type { MakePlace } from './backupPlace';
import { RefusedError } from './errors';
import { readerText } from '@researchbase/domain/sync/overlays';
import { buildExample, takeExampleAway } from '../example/workspace';

export { RefusedError };
import { Turns, type Pacing, pauseSaid } from '../adapters/turns';
import { webSearch, type WebSearch } from '../adapters/webSearch';
import { Completion, type Answered } from './completion';
import { Discovery } from './discovery';
import { plainWords, SERVICE_IDS, SERVICES, type Found, type SeedIdentifier, type Service } from '@researchbase/domain/discovery/found';
import { ownIdentifier, type CompletionPreview, type CompletionView } from '@researchbase/domain/library/complete';
import { survey, type SurveyPaper } from '@researchbase/domain/discovery/survey';
import { inOrder, Interests, person, triage, type Fit, type Interest, type KnownAs, type TriagePaper } from '@researchbase/domain/library/triage';
import { normTitle } from '@researchbase/domain/biblio/zoteroPlan';
import { likeTitle } from '@researchbase/domain/discovery/agent';
import { planFileImport } from '@researchbase/domain/biblio/fileImport';
import type { WebStep } from '@researchbase/domain/discovery/web';
import { OwnMethod } from './aiMethod';
import { awaitsStatus, isConfirmed, isPublic, keptFromSearches, paperMode, keptByState } from '@researchbase/domain/ai/privacy';
import { planErasure, type Erasure } from '@researchbase/domain/library/erasure';
import { earlierKeys, sharedNow, type SharedKey } from '@researchbase/domain/library/earlierKeys';
import { asWords } from '@researchbase/domain/ai/answer';
import { piecesOnPage, readingPieces, textOfPiece } from '@researchbase/domain/ai/pieces';
import { aiRequestAllowed, isMarkedRead } from '@researchbase/domain/policy/aiVisibility';
import { restsOn, wordsOfModel } from '@researchbase/domain/ai/own';
import { RELATIONS } from '@researchbase/domain/ai/pass3';
import { QuoteFinder } from '@researchbase/domain/ai/quotes';
import type { ScopeId } from '@researchbase/domain/ai/request';
import type { AiCheck, LocalModelServer, AiMethodState, AiPreview, AiProviderSettings, AiRequest, AiResult, NewComparison, NewLink, NewNugget, Pass1Patch, Pass3Patch, WikiPageChange, WikiPageInput, TableInput } from '@researchbase/domain/client';
import { SignInError, type GatewayFor, type ServerCheck, type SignInProvider } from './signIn';
import { Gateway, type FetchLike, type GatewayLogEntry, type Route, type RouteSpec } from '../net/gateway';
import { IdentifierLookup, LookupError } from '../adapters/identifierLookup';
import { ZoteroLocalApi, ZoteroUnavailableError } from '../adapters/zoteroLocal';
import { fetchZoteroPlan, planAgain, selectionWithDescendants, zoteroLibraries, ZoteroPlanError, type FetchedPlan } from './zotero';
import { zoteroTree } from '@researchbase/domain/biblio/zotero';
import { filesAlreadyHere, ZoteroImport } from './zoteroImport';
import { ZoteroReports } from './zoteroReports';
import { keyProtection, protectionAnew } from './systemWords';
import { importSaid, markToAnnotation, NO_SUCH_PAGE, type LineChange, type Remembered, type StoredSourceLink, type WaitingMarks, type ZoteroCollectionLink, type ZoteroStore } from './zoteroRun';
import type { PaperNote, PaperSource, ZoteroAllowed, ZoteroApplyOptions, ZoteroApplyResult, ZoteroDecision, ZoteroCheckView, ZoteroLibraryView, ZoteroMeasureView, ZoteroPlanView, ZoteroProgress, ZoteroReadProgressView, ZoteroTimingView } from '@researchbase/domain/biblio/zoteroView';
import type { ZoteroReport, ZoteroReportHead } from '@researchbase/domain/biblio/zoteroReport';
import { GatewayDeniedError, GatewayFailedError, ROUTES } from '../net/gateway';
import type { UpdateTarget } from '@researchbase/domain/update/version';
import { DEFAULT_UPDATE_SETTINGS, type UpdateView } from '@researchbase/domain/update/view';
import { GITHUB, GitHubReleases, updatesRoute, type GitHubPlace } from '../update/releases';
import { UpdateService, type InstallAnswer, type InstallRequest } from '../update/service';
import { migrateAll, type MigrationSteps } from '../db/migrateAll';
import { Updater } from '../update/updater';
import { UPDATE_KEYS, type UpdateKey } from '../update/updateKeys';
import type { FilePlan } from '@researchbase/domain/biblio/fileImport';
import type { WrittenRecords } from '@researchbase/domain/biblio/written';

/** A command the real core does not offer yet. The interface shows the message instead of pretending (ADR 0009). */
export class UnavailableError extends Error {
  readonly code = 'unavailable';
}


/** What this build of the core really does; the interface hides or explains everything else. */
const NONE: readonly never[] = Object.freeze([]);

/** The latest fifty earlier versions of a page, fewer of a very long one: they are written with it at each save. */
function keptVersions(all: WikiPage['history']): WikiPage['history'] {
  let room = 2_000_000;
  const from = all.findLastIndex((h) => (room -= h.body.length) < 0);
  return all.slice(Math.max(from + 1, all.length - 50));
}
/** To see later whether a text is still the one written then, without keeping it twice. */
const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex');
const sameItems = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export const CAPABILITIES = {
  library: true,
  pdfImport: true,
  /** BibTeX, BibLaTeX, RIS, CSL-JSON, CSV and ResearchBase JSON files (REQ-LIB-02, REQ-LIB-03). */
  referenceImport: true,
  search: true,
  annotations: true,
  wiki: true,
  ideas: true,
  backup: true,
  /** Text read from PDFs in the extractor process. */
  pdfText: false,
  /**
   * Pages of a PDF displayed in the reader, with selection and highlights in the text map's offsets (REQ-RDR-01, REQ-RDR-06).
   * The display needs the text map, so like `pdfText` it is reported only when an extractor is present.
   */
  pdfReader: false,
  /** Groups need the network and a place for sign-ins: reported where this installation has them (ADR 0018). */
  groupWorkspaces: false,
  sync: false,
  /** AI needs the network, also for a model on this computer; whether one is set up is a setting (ADR 0025). */
  ai: false,
  discovery: false,
  identifierLookup: false,
  zotero: false,
  microsoft: false,
  /** Encrypted copies in a folder the person chooses: needs the desktop's dialog. */
  backupFolder: false,
} as const;
export type Capabilities = typeof CAPABILITIES;

type DeviceSettings = Omit<AppSettings, 'theme' | 'density'>;

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  density: 'comfortable',
  aiEnabled: false,
  aiMode: 'disabled',
  aiProvider: { kind: 'none', label: 'No AI provider configured', endpoint: '' },
  pass1Defaults: { topFew: 10, randomBelowCut: 5, outsideInterests: 5 },
  highlightColors: KIND_COLOURS,
  markKinds: [],
  firstSteps: { marked: false, cited: false, closed: false },
  zotero: { connected: false, mode: 'one-time', lastImport: null },
  microsoft: { connected: false, onedriveBackup: false, lastError: null, clientId: '', builtIn: false, tenant: 'common', account: null, keyKept: false, keep: 5, lastCopy: null, busy: null },
  backup: { lastBackup: null, location: '', encrypted: false },
  backupFolder: { path: '', sameDisk: false, auto: true, keyKept: false, keep: 5, lastCopy: null, lastError: null, busy: null },
  backupReminder: 14,
  onboarded: false,
  trashDays: null,
  // On: nothing is asked of them but by the reader's click, after they saw what is sent (D-86).
  discoveryProviders: { openalex: true, crossref: true, arxiv: true, unpaywall: false, semanticscholar: false, dblp: false },
  webSearch: { kind: 'none', address: '' },
  discoveryKeys: { openalex: false, semanticscholar: false },
  crossrefMailto: '',
  lookupAgent: null,
  // On: a lookup is sent only when the user asks, and only the identifier (D-54).
  identifierLookup: true,
  lookupAfterImport: null,
  example: null,
};

const PROJECT_COLORS = ['#2f6f9f', '#7a4fa0', '#a0522d', '#3d7a4f', '#8a6d1f'];
const MAX_PDF_BYTES = 512 * 1024 * 1024;

/** Where nothing lasts: without the desktop's main process a key is kept until ResearchBase closes. */
const memorySecrets = (): SecretStore => {
  const kept = new Map<string, string>();
  return { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); }, delete: async (k) => { kept.delete(k); } };
};

interface Identity {
  memberId: Id;
  deviceId: Id;
  name: string;
  deviceLabel: string;
  createdAt: string;
}

interface WorkspaceHandle {
  workspace: Workspace;
  db: Db;
  records: RecordStore;
  files: FileStore;
  search: SearchIndex;
  dir: string;
}

/** What a folder is asked for: the main process titles its dialog after it. */
export type FolderPurpose = 'backups' | 'server' | 'server-upgrade' | 'group-create' | 'group-join' | 'group-recover';

export interface OpenOptions {
  /** Root of the application data (ADR 0008: the local, non-roaming application-data folder). */
  dataDir: string;
  /** Shown for the device in the interface; never sent anywhere. */
  deviceLabel?: string;
  /** The application's version, recorded in backups. */
  appVersion?: string;
  /** Reads the text of imported PDFs (the extractor process in the application). Without one, the reader is unavailable. */
  extractor?: Extractor;
  /**
   * The network, for the gateway's routes (the application passes Node's fetch). Without it nothing can be sent and
   * the features that need it are reported unavailable; tests pass a recording fake.
   */
  /** `files`: in place of the connection that goes to the internet only, for PDFs; given by tests alone. */
  network?: { fetch: FetchLike; files?: FetchLike };
  /** Tests only: the clock by which requests to one service wait for each other. */
  pacing?: Pacing;
  /**
   * Tests only: the address of a synthetic Zotero local API (a free loopback port), in place of localhost:23119. The
   * route keeps every other limit; the application never passes it.
   */
  zoteroBase?: string;
  /**
   * Tests only: the first time limit of a read of Zotero, in place of 15 s (then twice and four times it). The application
   * passes it only from an unpacked build (Run 4 W2).
   */
  zoteroAttemptMs?: number;
  /** Whether Zotero's program is installed here, where the host can tell; only for the words of the connection check (Run 4 W2.1). */
  zoteroInstalled?: () => boolean | null;
  /**
   * What only the main process can do for groups: keep sign-ins with the operating system's protection, and open the
   * system browser. Without it, or without `network`, groups are unavailable.
   */
  host?: { secrets: SecretStore; openBrowser: (url: string, signal?: AbortSignal) => Promise<boolean>; /** The system's dialog for a folder, titled for its purpose; null where the person closed it. */ chooseFolder?: (purpose: FolderPurpose) => Promise<string | null>; /** This computer's keys for groups without a sign-in provider (ADR 0052), in the main process. */ deviceKey?: DeviceKeyHost; /** This computer's keys for groups in a shared folder (ADR 0062 §8), in the main process. */ folderKeys?: FolderGroupsHost['keys']; /** Tests only: how a shared folder is reached. */ folderFs?: FolderGroupsHost['folderFs'] };
  /** A place outside for encrypted copies of backups (REQ-MS-01): an adapter from outside the core. */
  backupPlace?: MakePlace;
  /** The application this installation registered at Microsoft, used where the person names none (U-30). */
  microsoftApp?: { clientId: string; tenant: string };
  /** The folder of the group server's files that came with this installation (`server.mjs`, `trial.mjs`). */
  serverFiles?: string;
  /** Where unexpected background errors are reported. */
  log?: (e: unknown) => void;
  now?: () => string;
  /**
   * Serving the library to an AI application on this computer (ADR 0051): the application's own folder, beside the
   * vault, where the switch and the connection file are kept; or why it cannot be offered here. Without it, it is not.
   */
  serving?: { root: string; extension?: string } | { refused: string };
  /**
   * The updater (ADR 0064): how this copy was installed, and the main process's way of starting an installer. `place`
   * and `keys` are for tests of an unpacked build only; a packaged build's main process never gives them (§9.2).
   */
  /** Tests only: the schema steps a start migrates every database with (`migrateAll`). */
  migrationSteps?: MigrationSteps;
  update?: { target: UpdateTarget | null; install?: (r: InstallRequest) => Promise<InstallAnswer>; place?: GitHubPlace; keys?: readonly UpdateKey[]; previous?: UpdateView['said'] };
}

export interface SearchHit {
  workId: Id;
  title: string;
  snippet: string;
}

/** A paper in one of these states was read: what it is about is something the reader knows. */
/** What a proposal becomes when it is taken. */
const TAKEN_AS = ['nugget', 'nugget-link', 'problem'] as const;
type TakenAs = (typeof TAKEN_AS)[number];
const RELATION: Record<NuggetLink['relation'], string> = { fits: 'Fits into', changes: 'Changes', agrees: 'Agrees with', extends: 'Extends', contradicts: 'Contradicts' };
const KNOWS: readonly string[] = ['read', 'skimmed', 'reading', 'reference'] satisfies ReaderState['status'][];

const citationOf = (w: Work): GroupPaperRecord['citation'] => ({
  title: w.title, authors: w.authors ?? [], year: w.year ?? null, venue: w.venue ?? '', entryType: w.entryType ?? 'misc', status: w.status ?? 'unknown', citationKey: w.citationKey || proposeKey(w), ...optionalDetails(w),
});

/** The first pages of a paper, for what can only be told from them. */
const money = (n: number) => `$${n.toFixed(2)}`;
/** OpenAlex's budget in words (Run 4 W3): “$0.82 of $1.00 left today; full again at 17:23”. */
function budgetView(b: Budget): DiscoveryBudget {
  const when = b.resets !== null && b.resets > b.at ? pauseSaid(b.resets - b.at, b.at) : null;
  // “until 17:23” is “at 17:23”, “until tomorrow at 9:05” is “tomorrow at 9:05”, “for 30 s” is “in 30 s”.
  const reset = when ? `; full again ${when.replace(/^until tomorrow at /, 'tomorrow at ').replace(/^until /, 'at ').replace(/^for /, 'in ')}` : '';
  return { left: b.left, of: b.of, key: b.key, said: `${money(b.left)} of ${money(b.of)} left today${b.key ? ' on your key' : ' for this network, without a key'}${reset}.` };
}
const frontOf = (map: PageTextMap): string => map.pages.slice(0, 2).map((p) => p.text).join('\n');
/** What a file says of itself, within bounds: a file can hold any amount of it. */
function keptInfo(e: Embedded): string | null {
  const s = JSON.stringify(e, (_k, v: unknown) => (typeof v === 'string' ? v.slice(0, 5_000) : v));
  return s.length <= 100_000 ? s : null;
}

export function emptyReader(readerId: Id, workId: Id, now: string): ReaderState {
  return {
    readerId, workId, status: 'unread', lastPiece: null, mode: 'standard', pieces: {}, showAiHighlights: false, updatedAt: now,
    pass1: {
      background: {},
      fiveCs: { category: { text: '', checked: false }, context: { text: '', checked: false }, correctness: { text: '', checked: false }, contributions: { text: '', checked: false }, clarity: { text: '', checked: false } },
      considered: { credentials: '', audience: '', overt: '', covert: '' },
      decision: 'undecided', plan: [], neighbours: [],
    },
    pass3: { rebuild: '', rebuildFinished: false, hintsUsed: 0 },
  };
}

/** An item of Zotero whose paper was deleted here for good. Nothing of the paper itself. */
interface ErasedSource { id: Id; library: string; itemKey: string; at: string }

/** A key of 1.0.0-rc.1 that may mean several papers, until the person decides. */
interface SharedKeyRecord extends SharedKey { id: Id }

/** What a merge moved, so that restoring the merged paper from Trash can move it back (review M1-03). */
interface MergeRecord {
  id: Id;
  keepId: Id;
  mergeId: Id;
  at: string;
  moved: { versions: Id[]; annotations: Id[]; nuggets: Id[]; problems: Id[]; readers: Id[]; memberships: Id[]; notes?: Id[]; sourceLinks?: Id[]; links?: Id[]; answers?: Id[]; inside?: Id[]; linkTargets?: Id[];
    /** Ideas that named the merged paper, and whether they named the kept one too; rows of tables as they were. */
    ideas?: { id: Id; both: boolean }[]; rows?: MergedRow[];
    /** Notes made of what was written in the passes of the merged paper, and the mark of their text, to see whether it was changed. */
    passNotes?: Id[]; passMarks?: Record<Id, string> };
  aliasesAdded: string[];
  tagsAdded: Id[];
  /** The kept record before and after, so that undoing gives every field back (U-01). Absent in merges made by 1.0.0-rc.1. */
  was?: Work;
  became?: Work;
}

const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || 'ME';

/** The last part of a file name from the interface, with either separator (review M1-15: not the host's rules). */
export const baseName = (name: string): string => name.split(/[\\/]/).pop() ?? name;

/** Title from a file name: no extension, separators to spaces, trimmed. Marked for review (`metadataReview`). */
export function titleFromFileName(name: string): string {
  const base = baseName(name).replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return base || 'Untitled PDF';
}

/** Pages of the search index written again in one step after a deletion for good. */
const ERASE_PAGES = 64;
/** Readings tried at most this often in all, counting the first (review M2-05). */
export const MAX_TEXT_ATTEMPTS = 3;
/** An undo or redo that finds the mark changed since, in another tab, window or pane (Run 5 M2). */
export const MARK_CHANGED = 'This mark was changed since, in another place, so nothing was done to it. Change it by hand if you still want to.';
/** Interface preferences kept per device, and the longest value of one (an open-tabs list is the largest). */
export const UI_PREFS_MAX = 200;
export const UI_PREF_MAX = 20_000;
/** A failure that another reading can cure: not a password, an invalid file or one too large. */
export function retryable(text: { code?: string; attempts?: number }): boolean {
  return (text.code === undefined || text.code === 'failed') && (text.attempts ?? 1) < MAX_TEXT_ATTEMPTS;
}

/** FTS5 query from user text: every word must match, the last one as a prefix; no FTS syntax reaches SQLite. */
export function ftsQuery(text: string): string | null {
  const words = text.normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 16);
  if (!words.length) return null;
  return words.map((w, i) => `"${w.replace(/"/g, '""')}"${i === words.length - 1 ? '*' : ''}`).join(' ');
}

/**
 * The local core (D-49, D-51): one personal workspace on this computer, with an authorized metadata projection for the
 * interface and entity-level deltas after each command. Runs in a utility process in the desktop application and
 * directly under Node in tests. Group workspaces, synchronization, AI and providers are not part of this build and
 * are reported as unavailable through `capabilities`.
 */
/** The papers found through notes, best note first (REQ-LIB-06); exported so the measurement times this very statement. */
export const NOTES_RANK_SQL = 'select r.work_id workId from note_fts n join note_fts_row r on r.row = n.rowid where note_fts match ? order by n.rank';

/** How a reading status is named in activity, as the interface names it (ui/format.tsx). */
const READING_STATUS_LABEL: Record<ReaderState['status'], string> = {
  unread: 'Unread', skimmed: 'Pass 1 done', reading: 'Reading', read: 'Read', reference: 'Saved for reference', later: 'Read later', stopped: 'Stopped',
};

/** In a backup's settings only: the text of `ai/method.json`. */
const METHOD_OF_BACKUP = 'ai-method';
/** When updates were last looked for (ADR 0064 §1): automatic checks are at most once a day across starts. */
const UPDATE_LAST_CHECK = 'update-last-check';
/** The newest version an automatic check has told of, so that it is told once. */
const UPDATE_TOLD = 'update-told';

/** What a folder group's refusal tells the person, with the next step (U-18); refusals with a message of their own keep it. */
const FOLDER_REFUSALS: Record<GroupError['code'], string> = {
  'check-code': 'The check code does not match. Ask the person who wants to join to read it again from their screen, and type it exactly.',
  'already-admitted': 'This computer is already in the group. Close this request.',
  spent: 'This invitation was already used to let someone in. Make a new invitation for this person, and ask them to join with it.',
  'bad-code': 'This is not an invitation code, or part of it is missing. Copy the whole code again from the message you were sent.',
  'no-request': 'The request could not be read from the folder. Ask the person who wants to join to send it again.',
  'no-authority': 'Only the group\u2019s owner or an administrator can do this. Ask one of them.',
  'no-keys': 'This computer does not hold the group\u2019s keys yet. Wait until the approval has arrived through the folder, then try again.',
  'not-read-yet': 'Not yet: this computer cannot read some changes that may be theirs, under keys another computer of the group still holds. Wait until that computer has exchanged with the group, then try again; or do it now, and what of theirs this computer has not read is set aside for everyone.',
  'not-in-project': 'Some changes that may be theirs are in a restricted project this computer is not in. Waiting does not help: add yourself in Restricted projects to the restricted projects they are in and you are not, wait until this computer has exchanged with the group, and do this again; or do it now, and those changes are set aside for everyone.',
  'not-whole': 'Not yet: the group\u2019s files have not all arrived on this computer, so this could set aside for everyone what they hold. Wait until the group\u2019s card no longer says that files are waiting or missing, then try again.',
  'keys-to-come': 'Not yet: another computer of the group still holds keys your lost computers held. Wait until it has exchanged with the group, then cut them; or cut them now, and what they wrote that this computer has not yet received is set aside.',
  'not-removable': 'This cannot be done for this person, as the group stands now. Close this window and look again.',
  'not-written': 'ResearchBase could not write into this folder. Check that your storage provider\u2019s application is running and that you may change this folder, then try again.',
  'not-this-group': 'This folder is not the group your invitation is for. Choose the folder that was shared with you for this group.',
};

/** A folder group's refusal in the window's words: the flows' own short notes (lower case) by their code; a sentence kept. */
const folderRefusal = (e: GroupError) => new RefusedError(/^[a-z]/.test(e.message) ? FOLDER_REFUSALS[e.code] : e.message, undefined, e.code);

/**
 * A group in a shared folder needs the system's protection for its keys (R6-6b-01); nothing was written or chosen. On a
 * computer that already keeps such a group's keys the protection is there but locked (R6-7-10): unlocking is the remedy.
 */
function folderNoProtection(held: boolean): RefusedError {
  return new RefusedError(held
    ? `This computer\u2019s keys for groups in a shared folder are kept with ${keyProtection()}, which is not available now. Unlock it, or sign in to this computer as you usually do, then start ResearchBase again. Nothing was changed.`
    : `This computer cannot keep a group\u2019s keys safely: ${keyProtection()} is not available here. Set it up, or use a computer where it is. Nothing was changed.`);
}

export class LocalCore {
  private snap: CoreSnapshot | null = null;
  private rev = 1;
  private notices: CoreSnapshot['notices'] = [];
  private readonly listeners = new Set<(d: ProjectionDelta) => void>();

  private constructor(
    private readonly dataDir: string,
    private readonly app: Db,
    private readonly identity: Identity,
    private readonly personal: WorkspaceHandle,
    private readonly now: () => string,
    private readonly appVersion: string,
    private readonly cache: RecordCache,
  ) {
    this.startedAt = now();
    this.activityLog = new ActivityLog(personal.db, { now });
  }

  /** Recent activity in this workspace (REQ-WS-04, REQ-WS-06): what was done, never content. */
  private readonly activityLog: ActivityLog;
  /** Moves with every event, so the projection's activity is rebuilt when one is recorded. */
  private activityRev = 0;
  /** Events one command may record: a bulk change of 10,000 papers is not 10,000 events (B-37). */
  private static readonly ACTS_PER_CHANGE = 50;
  private actsLeft = LocalCore.ACTS_PER_CHANGE;

  /** The latest events as the interface shows them, named as the records are now. */
  private activityEvents(works: readonly Work[], projects: readonly Project[], wiki: readonly WikiPage[], ideas: readonly Idea[]): ActivityEvent[] {
    const byId = <T extends { id: Id }>(xs: readonly T[]) => new Map(xs.map((x) => [x.id, x]));
    const w = byId(works);
    const p = byId(projects);
    const pages = byId(wiki);
    const ideasById = byId(ideas);
    const names = {
      name: (kind: ActivityTargetKind, id: string): string | null => {
        if (kind === 'work') return w.get(id)?.title ?? this.personal.records.get<Work>(id, { includeDeleted: true })?.data.title ?? null;
        if (kind === 'project') return p.get(id)?.name ?? null;
        if (kind === 'wiki') return pages.get(id)?.title ?? null;
        return ideasById.get(id)?.title ?? null;
      },
      project: (id: string) => p.get(id)?.name ?? null,
    };
    try {
      return this.activityLog.recentWithProjects(200, 50).map((e) => ({
        id: e.id, at: e.at, actorId: e.actorId, workspaceId: this.personal.workspace.id, projectId: e.projectId, text: describeActivity(e, names), target: e.target,
      }));
    } catch {
      return [];
    }
  }

  /** Records an event in the change's transaction; it never makes the change fail. */
  private act(kind: ActivityKind, target: { kind: ActivityTargetKind; id: Id }, projectId: Id | null = null, detail = ''): void {
    if (this.actsLeft <= 0) return;
    this.actsLeft--;
    try {
      this.activityLog.add({ actorId: this.ownerId(), projectId, kind, target, detail });
      this.activityRev++;
    } catch {
      // Activity is a convenience: losing an event never loses the change.
    }
  }

  private readonly startedAt: string;
  private extractor: Extractor | null = null;
  /** DOI and arXiv lookup through the gateway (REQ-LIB-02); null without a network. */
  private lookupService: IdentifierLookup | null = null;
  private zoteroApi: ZoteroLocalApi | null = null;
  /** The gateway's recent decisions (no request data), newest last, for a future network log in Settings. */
  private readonly netLog: GatewayLogEntry[] = [];
  /** The latest requests first (Run 4 W10): services, answers, times and sizes, never content. */
  networkLog(): GatewayLogEntry[] { return this.netLog.map((e) => ({ ...e })).reverse(); }
  private netLogged(e: GatewayLogEntry): void {
    this.netLog.push(e);
    if (this.netLog.length > 200) this.netLog.shift();
  }
  private groupsHere: Groups | null = null;
  private updatesHere: UpdateService | null = null;
  private cloudHere: CloudBackups | null = null;
  private folderHere: SealedCopies<AppSettings['backupFolder']> | null = null;
  private keysHere: BackupKeys | null = null;
  private chooseFolder: (() => Promise<string | null>) | null = null;
  private chooseGroupFolder: ((purpose: 'group-create' | 'group-join' | 'group-recover') => Promise<string | null>) | null = null;
  private prepsHere: PreparedServers | null = null;
  private daily: ReturnType<typeof setInterval> | null = null;

  // ------------------------------------------------------------------ groups (V02_PLAN increment 9)

  /** Runs a command about groups; what went wrong there reaches the person in its own words. */
  private async group<T>(f: (g: Groups) => Promise<T> | T): Promise<T> {
    if (!this.groupsHere) throw new UnavailableError('Groups are not available here. Use the desktop application.');
    try {
      return await f(this.groupsHere);
    } catch (e) {
      if (e instanceof GroupServerError || e instanceof SignInError) throw new RefusedError(e.message);
      // A folder group's refusal reached through a command of both kinds (removing a group, R6-3c-05): told as below.
      if (e instanceof GroupError) throw folderRefusal(e);
      throw e;
    }
  }
  groupList(): Promise<GroupView[]> { return this.group((g) => g.list()); }
  groupLook(invitation: string): Promise<{ origin: string; providers: SignInProvider[]; key: boolean; keyProblem?: string }> { return this.group((g) => g.look(invitation)); }
  groupProviders(origin: string): Promise<SignInProvider[]> { return this.group((g) => g.providers(origin)); }
  groupCheckServer(origin: string): Promise<ServerCheck> { return this.group((g) => g.check(origin)); }
  groupJoin(invitation: string, issuer: string): Promise<GroupView> { return this.group((g) => g.join(invitation, issuer)); }
  /** Joins with this computer's key (ADR 0052): `name` is the name the group will see. */
  groupJoinWithKey(invitation: string, name: string): Promise<GroupView> { return this.group((g) => g.join(invitation, KEY_WAY, name)); }
  /** The check code a pending key member reads out to whoever approves them; null when there is none here. */
  groupCheckCode(workspaceId: string): Promise<string | null> { return this.group((g) => g.checkCode(workspaceId)); }
  groupWays(origin: string): Promise<{ providers: SignInProvider[]; key: boolean }> { return this.group((g) => g.ways(origin)); }
  /** Owner again of the group a recovery code names, which the server's administrator set (ADR 0052 §3). */
  groupRecover(origin: string, code: string, name: string): Promise<GroupView> { return this.group((g) => g.recover(origin, code, name)); }

  // ------------------------------------------------------------------ the administrator's wizard (ADR 0052 §4, §5)

  /** Runs a command of the wizard; what went wrong reaches the person in its own words. */
  private async prep<T>(f: (p: PreparedServers) => Promise<T>): Promise<T> {
    if (!this.prepsHere) throw new UnavailableError('Preparing a group server needs the desktop application. Open ResearchBase on your computer to prepare one.');
    try {
      return await f(this.prepsHere);
    } catch (e) {
      if (e instanceof ServerFolderError) throw new RefusedError(e.message);
      throw e;
    }
  }
  /** The servers this computer prepared; never their secrets. */
  serverPrepared(): Promise<PreparedServer[]> { return this.prep((p) => p.list()); }
  /** Asks for a folder and prepares a server in it; null when the person closed the dialog. Nothing is sent anywhere. */
  async serverPrepare(o: { kind: ServerKind; name: string; storageGb: number; origin?: string | undefined }): Promise<PreparedServer | null> {
    // The group's first owner is this computer, by its own key, and the creator's code waits in the vault that the
    // same protection keeps: without it, the folder, the account and the deployment would all come before a refusal
    // at *Create the group* (review R4-3-06). Asked before the folder dialog.
    const keys = await this.group((g) => g.keyState());
    if (keys === 'no-host') throw new RefusedError('This version of ResearchBase cannot create a group with this computer’s own key. Update ResearchBase before you prepare a server.');
    if (keys === 'no-protection') throw new RefusedError(`The group’s first owner will be this computer, by a key it keeps with ${keyProtection()}, and that is not available here. Set it up, or prepare the server on a computer where it is. Nothing was prepared.`);
    if (keys === 'unreadable') throw new RefusedError(KEYS_UNREADABLE);
    return this.prep((p) => p.prepare({ kind: o.kind, name: o.name, storageGb: o.storageGb, ...(o.origin !== undefined ? { origin: o.origin } : {}) }));
  }
  /** Gives a prepared folder this installation's server; its key and settings stay. */
  serverUpgrade(): Promise<{ folder: string; kind: ServerKind; name: string } | null> { return this.prep((p) => p.upgrade()); }
  /**
   * The address was pasted: signs in there with this computer's key and the creator's code kept since the folder was
   * prepared, creates the first group, and forgets the code once that worked (ADR 0052 §3).
   */
  async serverFinish(id: string, origin: string, groupName: string, personName: string): Promise<GroupView> {
    const { code } = await this.prep((p) => p.code(id));
    if (!isServerOrigin(origin, true)) throw new RefusedError('Paste the address the script showed at its end, starting with https://.');
    // The key the wizard wrote, not the one the address announces: the code goes only to a server that proves it.
    const serverKey = await this.prep((p) => p.pinnedKey(id));
    const group = await this.group((g) => g.create(new URL(origin.trim()).origin, groupName, KEY_WAY, { creatorCode: code, personName, ...(serverKey ? { serverKey } : {}) }));
    await this.prep((p) => p.used(id, group.origin));
    return group;
  }
  /** Forgets a prepared server, and its creator's code if still kept; its folder stays. */
  serverForget(id: string): Promise<void> { return this.prep((p) => p.forget(id)); }
  groupCreate(origin: string, name: string, issuer: string, key?: { creatorCode?: string | undefined; personName?: string | undefined }): Promise<GroupView> {
    const o = { ...(key?.creatorCode ? { creatorCode: key.creatorCode } : {}), ...(key?.personName !== undefined ? { personName: key.personName } : {}) };
    return this.group((g) => g.create(origin, name, issuer, o));
  }
  groupSignInAgain(origin: string, issuer: string): Promise<void> { return this.group((g) => g.signInAgain(origin, issuer)); }

  // Groups in a shared folder (ADR 0062, D-182). The folder is chosen in the system's dialog, never typed in the window.
  /** Creates a group in a new, empty folder of the person's synchronized storage; null when the dialog was closed. */
  async folderGroupCreate(groupName: string, personName: string): Promise<{ workspaceId: string; recoveryCode: string } | null> {
    await this.folderKeysKept();
    const folder = await this.groupFolderChosen('group-create');
    return folder === null ? null : this.folderGroups((f) => f.create({ folder, groupName, personName }));
  }
  /** Asks to join the group in a folder shared with this computer; the check code is read to the approver. Null: closed. */
  async folderGroupJoin(code: string, name: string): Promise<{ workspaceId: string; checkCode: string } | null> {
    await this.folderKeysKept();
    const folder = await this.groupFolderChosen('group-join');
    return folder === null ? null : this.folderGroups((f) => f.join({ folder, code, name }));
  }
  /** Recovers ownership of a group in a folder with its recovery code, when every computer of the owner is lost (ADR 0062 §8.6). */
  async folderGroupRecover(code: string, name: string): Promise<{ workspaceId: string; lost: number } | null> {
    await this.folderKeysKept();
    const folder = await this.groupFolderChosen('group-recover');
    return folder === null ? null : this.folderGroups((f) => f.recover({ folder, code, name }));
  }
  folderGroupCutLost(workspaceId: string, code: string, now = false, devices?: string[], readNow = false): Promise<void> { return this.folderGroups((f) => f.cutLost(workspaceId, code, now, devices, readNow)); }
  folderGroupLostComputers(workspaceId: string, devices?: string[]): Promise<CutPlan | null> { return this.folderGroups((f) => f.lostComputers(workspaceId, devices)); }
  folderGroupInvite(workspaceId: string, role: 'member' | 'reader'): Promise<string> { return this.folderGroups((f) => f.invite(workspaceId, role)); }
  /** An invitation for another computer of this person (ADR 0062 §7.4). */
  folderGroupInviteDevice(workspaceId: string): Promise<string> { return this.folderGroups((f) => f.inviteDevice(workspaceId)); }
  async folderGroupRequests(workspaceId: string): Promise<FolderRequest[]> {
    return (await this.folderGroups((f) => f.requests(workspaceId))).map((r) => ({ id: r.id, name: r.name, role: r.role, admitted: r.admitted, spent: r.spent }));
  }
  folderGroupApprove(workspaceId: string, requestId: string, checkCode: string): Promise<void> { return this.folderGroups((f) => f.approve(workspaceId, requestId, checkCode)); }
  folderGroupPeople(workspaceId: string): Promise<FolderPerson[]> { return this.folderGroups((f) => f.people(workspaceId)); }
  folderGroupRemovePerson(workspaceId: string, personKey: string, now = false, readNow = false): Promise<void> { return this.folderGroups((f) => f.removePerson(workspaceId, personKey, now, readNow)); }
  folderGroupRemoveComputer(workspaceId: string, device: string, now = false, readNow = false): Promise<void> { return this.folderGroups((f) => f.removeComputer(workspaceId, device, now, readNow)); }
  folderGroupSetRole(workspaceId: string, personKey: string, role: 'member' | 'reader', now = false, readNow = false): Promise<void> { return this.folderGroups((f) => f.setRole(workspaceId, personKey, role, now, readNow)); }
  folderGroupSetAdmin(workspaceId: string, personKey: string, admin: boolean, readNow = false): Promise<void> { return this.folderGroups((f) => f.setAdmin(workspaceId, personKey, admin, readNow)); }
  folderGroupCreateProject(workspaceId: string, name: string): Promise<string> { return this.folderGroups((f) => f.createProject(workspaceId, name)); }
  folderGroupSetInternalReading(workspaceId: string, projectId: string, on: boolean): Promise<void> { return this.folderGroups((f) => f.setInternalReading(workspaceId, projectId, on)); }
  folderGroupRestrictProject(workspaceId: string, name: string, personKeys: string[]): Promise<string> {
    return this.folderGroups(async (f) => {
      const id = await f.restrictProject(workspaceId, name);
      for (const k of personKeys) await f.addProjectMember(workspaceId, id, k);
      return id;
    });
  }
  folderGroupRestricted(workspaceId: string): Promise<FolderRestricted[]> { return this.folderGroups((f) => f.restricted(workspaceId)); }
  folderGroupProjectMember(workspaceId: string, project: string, personKey: string, member: boolean, now = false, readNow = false): Promise<void> {
    return this.folderGroups((f) => (member ? f.addProjectMember(workspaceId, project, personKey) : f.removeProjectMember(workspaceId, project, personKey, now, readNow)));
  }

  /** Without the system's protection a group's keys cannot be kept: said before the folder dialog, not after (R6-6b-01). */
  private folderKeysKept(): Promise<void> {
    return this.folderGroups(async (f) => { if (!(await f.keysKept())) throw folderNoProtection(f.list().length > 0); });
  }
  private async groupFolderChosen(purpose: 'group-create' | 'group-join' | 'group-recover'): Promise<string | null> {
    if (!this.chooseGroupFolder) throw new UnavailableError('Choosing a folder needs the desktop application. Open ResearchBase on your computer.');
    return this.chooseGroupFolder(purpose);
  }
  private async folderGroups<T>(f: (g: NonNullable<Groups['folders']>) => Promise<T>): Promise<T> {
    return this.group(async (g) => {
      if (!g.folders) throw new UnavailableError('Groups in a shared folder need the desktop application\u2019s keys. Restart ResearchBase; if this stays, reinstall it.');
      try {
        return await f(g.folders);
      } catch (e) {
        // The flows' own short notes (lower case) are told in the window's words; a sentence of the manager's is kept.
        if (e instanceof GroupError) throw folderRefusal(e);
        if ((e as { code?: unknown } | null)?.code === 'no-protection') throw folderNoProtection(g.folders.list().length > 0);
        throw e;
      }
    });
  }
  groupAttach(origin: string, issuer: string): Promise<string[]> { return this.group((g) => g.attach(origin, issuer)); }
  groupSignOut(origin: string): Promise<boolean> { return this.group((g) => g.signOut(origin)); }
  /** The person's computers at a group server: asked each time and not kept. */
  groupComputers(origin: string): Promise<GroupComputers> { return this.group((g) => g.computers(origin)); }
  groupRemoveComputer(origin: string, computerId: Id, issuer: string): Promise<void> { return this.group((g) => g.removeComputer(origin, computerId, issuer)); }
  groupRemove(workspaceId: string, forgetKey = false): Promise<void> { return this.group((g) => g.remove(workspaceId, { forgetKey })); }
  groupKeysUnreadable(): Promise<{ groups: string[]; reason: 'unreadable' | 'no-protection'; message?: string } | null> { return this.group((g) => g.keysUnreadable()); }
  groupStartKeysAgain(): Promise<void> { return this.group((g) => g.startKeysAgain()); }
  /** Members, invitations and projects: asked of the group's server each time and not kept. */
  groupAdmin(workspaceId: string): Promise<GroupAdminView> { return this.group((g) => g.admin(workspaceId)); }
  groupAdminChange(workspaceId: string, change: GroupAdminChange): Promise<void> { return this.group((g) => g.changeAdmin(workspaceId, change)); }
  groupInvite(workspaceId: string, o: { role: Role; days: number; email: string | null }): Promise<{ invitation: string; expiresAt: string }> { return this.group((g) => g.invite(workspaceId, o)); }
  groupCancelSignIn(): Promise<void> { return this.group((g) => g.cancelSignIn()); }
  groupExchange(): Promise<void> { return this.group((g) => g.now()); }
  groupSetSchedule(schedule: GroupSchedule): Promise<void> { return this.group((g) => g.setSchedule(schedule)); }
  groupVersions(workspaceId: string, workId: Id, ask: boolean): Promise<GroupFilesView> { return this.group((g) => g.files(workspaceId, workId, ask)); }
  /** Shares the file of one of the person's own papers with a group's project. The server decides whether it may be. */
  groupShareVersion(workspaceId: string, versionId: Id, o: ShareFileInput): Promise<GroupShareResult> {
    return this.group((g) => {
      const v = this.getData<WorkVersion>('version', versionId);
      if (!this.personal.records.get(v.workId)) throw new RefusedError('That paper is in Trash. Restore it from Trash first.');
      const file = this.personal.files.info(v.fileHash);
      if (!file || !this.personal.files.has(v.fileHash)) throw new RefusedError('The file of this version is not on this computer. Add the PDF again, or get it from the group.');
      return g.shareFile(workspaceId, { path: this.personal.files.pathOf(v.fileHash), sha256: v.fileHash, size: file.size, fileName: v.fileName }, { ...o, kind: v.kind });
    });
  }
  /** A group's file, to read in ResearchBase (the reader, the wiki's parts of pages); `internalOnly` as in the listing (R7-2-01). */
  groupOpenVersion(workspaceId: string, workId: Id, versionId: Id): Promise<{ bytes: Uint8Array; fileName: string; internalOnly: boolean }> { return this.group((g) => g.openFile(workspaceId, workId, versionId)); }
  /**
   * A group's file, to save a copy of outside ResearchBase. Not one the person may use only for internal reading: that
   * is read in ResearchBase, inside its project (D-235, ADR 0063 §3).
   */
  groupSaveVersion(workspaceId: string, workId: Id, versionId: Id): Promise<{ bytes: Uint8Array; fileName: string }> {
    return this.group(async (g) => {
      // Decided on the listing now, or offline on the last one; a file in neither is not handed out (R7-1-04).
      const view = await g.files(workspaceId, workId, true).catch(() => g.files(workspaceId, workId, false));
      const v = view.versions.find((x) => x.id === versionId);
      if (!v) throw new RefusedError('This file is not shared with you now. Look at the paper’s files again.');
      if (internalOnly(v)) throw new RefusedError('This file is shared for internal reading in its project only. Read it in ResearchBase; it is not saved outside it.');
      return g.openFile(workspaceId, workId, versionId);
    });
  }
  groupWithdrawGrant(workspaceId: string, grantId: Id): Promise<void> { return this.group((g) => g.withdrawFile(workspaceId, grantId)); }
  groupCancelTransfer(id: string): Promise<void> { return this.group((g) => g.cancelTransfer(id)); }
  groupIssues(workspaceId: string): Promise<GroupIssues> { return this.group((g) => g.issues(workspaceId)); }
  groupDecide(workspaceId: string, decision: GroupDecision): Promise<void> { return this.group((g) => g.decide(workspaceId, decision)); }
  groupLibrary(workspaceId: string): Promise<GroupLibraryView> { return this.group((g) => g.library(workspaceId)); }
  groupShared(workspaceId: string, scope: SharedScope): Promise<SharedItem[]> { return this.group((g) => g.shared(workspaceId, scope)); }
  /** What this computer keeps of a group, of a place in it or of a paper; null leaves it to what is above (ADR 0024). */
  groupKeep(workspaceId: string, scope: KeepScope, setting: KeepSetting | null): Promise<void> { return this.group((g) => g.keepScope(workspaceId, scope, setting)); }
  groupKeepDefaults(defaults: KeepDefaults): Promise<void> { return this.group((g) => g.keepDefaults(defaults)); }
  groupDropCopies(workspaceId: string): Promise<void> { return this.group((g) => g.dropCopies(workspaceId)); }
  /** Words that do not stay here, for as long as they are shown: each call is followed by one to give them back. */
  groupBorrow(workspaceId: string, scope: SharedScope): Promise<void> { return this.group((g) => g.borrow(workspaceId, scope)); }
  groupGiveBack(workspaceId: string, scope: SharedScope): Promise<void> { return this.group((g) => g.giveBack(workspaceId, scope)); }
  groupAudit(workspaceId: string, projectId: Id | null, before: number | null): Promise<GroupAuditView> { return this.group((g) => g.audit(workspaceId, projectId, before)); }
  groupOverview(workspaceId: string): Promise<SharedOverview> { return this.group((g) => g.overview(workspaceId)); }
  groupSharedChange(workspaceId: string, change: SharedChange): Promise<Id | null> { return this.group((g) => g.changeShared(workspaceId, change)); }
  groupChange(workspaceId: string, change: GroupLibraryChange): Promise<void> { return this.group((g) => g.changeLibrary(workspaceId, change)); }

  // ------------------------------------------------------------------ reading a group's paper (B-08, ADR 0023)

  /**
   * Opens a PDF of a group's paper for reading here. The file and its text stay in the group's copy, and go with it. What
   * the person writes about it is in the personal library's database, which is never exchanged. Returns the identifier
   * under which the reader knows the paper.
   */
  async groupRead(workspaceId: string, workId: Id, versionId: Id): Promise<Id> {
    const map = await this.groupText(workspaceId, workId, versionId);
    return this.group((g) => {
      const { memberId, name } = g.membership(workspaceId);
      const w = g.paper(workspaceId, workId);
      const v = g.readable(workspaceId, memberId, workId).find((x) => x.id === versionId);
      if (!v) throw new RefusedError('This file is no longer shared with you. Ask the person who shared it to share it again.');
      const id = groupPaperId(workspaceId, memberId, workId);
      return this.change(() => {
        const was = this.personal.records.get<GroupPaperRecord>(id)?.data;
        // The one opened last is the one the reader shows.
        const version = { id: versionId, label: v.label, fileName: v.fileName, size: v.size, pages: map.pageCount, read: map.pages.length, truncatedAfter: map.truncated ? map.truncated.afterPage : null, openedAt: this.now() };
        this.put<GroupPaperRecord>('group-paper', {
          id, title: w.title, groupId: workspaceId, memberId, workId, groupName: name,
          citation: citationOf(w),
          versions: [...(was?.versions ?? []).filter((x) => x.id !== versionId), version],
        });
        // Asked for by name, it is being read; what the person set later stays.
        if (!was) this.updateReader(id, (r) => ({ ...r, status: 'reading' }), this.readerIndex());
        return id;
      });
    });
  }

  /** The text of a group's PDF, as the reader needs it to place notes. */
  groupText(workspaceId: string, workId: Id, versionId: Id): Promise<PageTextMap> {
    const { extractor } = this;
    if (!extractor) throw new RefusedError('This installation cannot read the text of PDFs, so it cannot show them with notes. Save a copy of the file instead.');
    return this.group((g) => g.fileText(workspaceId, workId, versionId, (file) => extractor.extract(file)));
  }

  /** The papers of groups read here, as the reader takes them. */
  private groupPapers(): WorkView[] {
    const records = this.list<GroupPaperRecord>('group-paper');
    const all = this.list<ReaderState>('reader');
    return this.memo('groupPapers', [records, all, this.groupsHere?.forShow], () => {
      const readers = new Map(all.map((r) => [r.workId, r]));
      return records.map((p) => {
        const open = new Set(this.groupsHere?.readable(p.groupId, p.memberId, p.workId).map((v) => v.id));
        // As the group has it now: its title and state may have changed since it was opened here (review M33-01).
        const now = this.groupsHere?.paperNow(p.groupId, p.memberId, p.workId);
        const c = now ? citationOf(now) : p.citation;
        return {
          work: {
            ...c, id: p.id, workspaceId: p.groupId, abstract: '', keyAliases: [], keySource: 'researchbase', tags: [], addedAt: p.versions[0]!.openedAt, addedBy: this.ownerId(), importedFrom: 'shared', hasBody: false,
            citationCount: null, topics: [],
          },
          projectIds: [], collectionIds: [],
          versions: p.versions.map((v) => ({
            version: {
              id: v.id, workId: p.id, label: v.label, fileHash: '', pages: v.pages, sizeMb: v.size / 2 ** 20, addedAt: v.openedAt, kind: 'pdf' as const, fileName: v.fileName,
              text: { state: 'ready' as const, pages: v.read, truncatedAfter: v.truncatedAfter },
            },
            fileAvailable: open.has(v.id), grant: null, downloaded: true,
          })),
          sync: { residency: 'offline' as const, because: 'Your notes on it stay on this computer', ruleId: null, cappedByPolicy: false },
          reader: readers.get(p.id) ?? null, locked: false,
          group: { workspaceId: p.groupId, workId: p.workId, name: p.groupName, usable: p.versions.some((v) => open.has(v.id)), ai: this.groupAi(p) },
        };
      });
    });
  }

  /** Where the group lets a model read its paper (ADR 0026). */
  private groupAi(p: GroupPaperRecord): { mode: AiPrivacyMode; because: string } {
    const r = this.groupsHere?.aiRule(p.groupId, p.memberId, p.workId);
    if (!r) return { mode: 'disabled', because: `the group “${p.groupName}”, whose copy cannot be used here now` };
    return { mode: r.mode, because: r.project ? `the project “${r.project}” of the group “${p.groupName}”` : `the group “${p.groupName}”` };
  }

  /** Left out, not empty, when nothing was read: an application that uses no group has no trace of it. */
  private readInGroups(): Pick<CoreSnapshot, 'groupPapers'> {
    const papers = this.groupPapers();
    return { groupPapers: papers.length ? papers : undefined };
  }

  /** What the reader may see now of the answers about the papers on the screen; what is withheld does not reach the window. */
  private aiShown(): AiFragment[] {
    const of = (type: string) => this.list(type);
    return this.memo('ai', [of('ai'), of('reader'), of('work'), of('membership'), of('project'), this.groupPapers(), this.settingsRev, this.focus], () =>
      [...this.focus].flatMap((id) => (['work', 'group-paper'].includes(this.personal.records.get(id)?.meta.type ?? '') ? this.aiHere?.visible(id) ?? [] : [])));
  }

  private groupPaper(id: Id): GroupPaperRecord | null {
    const p = this.personal.records.get<GroupPaperRecord>(id);
    return p?.meta.type === 'group-paper' ? p.data : null;
  }

  /** A paper the person can write about: one of the library, or a group's that was read here. */
  private mustBePaper(workId: Id): void {
    const type = this.personal.records.get(workId)?.meta.type;
    if (type !== 'work' && type !== 'group-paper') throw new RefusedError('Unknown work. It may have been deleted: look in Trash.');
  }
  private mustBeVersionOf(workId: Id, versionId: Id, otherwise: string): void {
    const p = this.personal.records.get<GroupPaperRecord>(workId);
    const ok = p?.meta.type === 'group-paper' ? p.data.versions.some((v) => v.id === versionId) : this.getData<WorkVersion>('version', versionId).workId === workId;
    if (!ok) throw new RefusedError(otherwise);
  }
  private textOf(workId: Id, versionId: Id): PageTextMap | null {
    const p = this.personal.records.get<GroupPaperRecord>(workId);
    return p?.meta.type === 'group-paper' ? (this.groupsHere?.textHere(p.data.groupId, p.data.memberId, p.data.workId, versionId) ?? null) : this.readTextMapOrNull(versionId);
  }

  /**
   * Access to a group's papers ended (D-46, B-08): of what the person wrote about them, their own words are kept in the
   * library, with the paper's citation. Quotations, places and reading progress go, deleted notes included. Asked again
   * for the same papers it changes nothing.
   */
  private letGroupPapersGo(from: { workspaceId: string; memberId: string; name: string }, papers: readonly Id[] | null): void {
    this.citedInGroup.delete(from.workspaceId);
    if (this.closed) throw new Error('ResearchBase is closing');
    const these = papers && new Set(papers);
    const gone = this.list<GroupPaperRecord>('group-paper').filter((p) => p.groupId === from.workspaceId && p.memberId === from.memberId && (!these || these.has(p.workId)));
    this.letThese(gone, from.name);
  }

  /** The person gives up what they had of one such paper, except their own words (review M29-05). Whether there were any. */
  groupLetPaperGo(id: Id): boolean {
    const p = this.personal.records.get<GroupPaperRecord>(id);
    if (p?.meta.type !== 'group-paper') throw new RefusedError('Unknown paper. It may have been deleted: look in Trash.');
    return this.letThese([p.data], null) > 0;
  }

  /** `ended`: the group whose access ended, of which the person is told; null when they asked for it themselves. */
  private letThese(gone: readonly GroupPaperRecord[], ended: string | null): number {
    if (!gone.length) return 0;
    const n = this.change(() => {
      let kept = 0;
      const about = this.personal.db.prepare("select id, type, data, deleted_at from record where type in ('annotation', 'reader', 'note', 'ai', 'nugget', 'nugget-link', 'problem') and json_extract(data, '$.workId') = ?");
      for (const p of gone) {
        const rows = about.all(p.id) as unknown as { id: Id; type: string; data: string; deleted_at: string | null }[];
        const notes = keptNotes(p, rows.filter((r) => !r.deleted_at).map((r) => ({ type: r.type, data: JSON.parse(r.data) as unknown })), this.ownerId());
        if (notes.length) {
          const marks = new Set(paperMarks(p.citation));
          let workId = this.list<Work>('work').find((w) => paperMarks(w).some((m) => marks.has(m)))?.id;
          if (!workId) {
            workId = uuidv7();
            this.putWork({
              ...p.citation, id: workId, workspaceId: this.personal.workspace.id, abstract: '', citationKey: this.uniqueKey(p.citation.citationKey), keyAliases: [], keySource: 'researchbase', tags: [], addedAt: this.now(), addedBy: this.ownerId(),
              // Whether it is public is the group's to say, and the group says nothing any more: the person can lift this (review M34-02).
              aiPolicy: 'local-only', importedFrom: 'shared', hasBody: false, citationCount: null, topics: [],
            });
          }
          for (const body of notes) this.put<PaperNote>('note', { id: uuidv7(), workId, body, origin: { kind: 'user' }, authorId: this.ownerId(), createdAt: this.now() });
          kept++;
        }
        this.personal.records.erase([p.id, ...rows.map((r) => r.id)]);
      }
      if (kept && ended !== null) this.notify('info', `Your access to ${kept === 1 ? 'a paper' : `${kept} papers`} of “${ended}” ended. What you wrote about ${kept === 1 ? 'it' : 'them'} is in your library now, as notes on the paper. Quotations and highlights were removed.`);
      return kept;
    });
    // Best effort: what the journal still holds of the quotations goes now instead of with the next checkpoint.
    this.personal.db.prepare('pragma wal_checkpoint(truncate)').get();
    return n;
  }

  /** Puts copies of the person's own papers into a group's project: their bibliographic details, nothing private. */
  groupAddPapers(workspaceId: string, workIds: Id[], projectId: Id, folderId: Id | null): Promise<{ added: number; placed: number; already: number; pairs: [Id, Id][] }> {
    return this.group((g) => g.addPapers(workspaceId, [...new Set(workIds)].map((id) => this.getData<Work>('work', id)), projectId, folderId));
  }

  /** Copies a group's papers into the personal library, where they are the person's own; one already here is left. */
  groupCopyToLibrary(workspaceId: string, workIds: Id[]): Promise<{ added: number; already: number }> {
    return this.group((g) => {
      const papers = [...new Set(workIds)].map((id) => g.paper(workspaceId, id));
      return this.change(() => {
        const have = new Set(this.list<Work>('work').flatMap(paperMarks));
        const n = { added: 0, already: 0 };
        for (const w of papers) {
          const marks = paperMarks(w);
          if (marks.some((m) => have.has(m))) {
            n.already++;
            continue;
          }
          for (const m of marks) have.add(m);
          // What the group's members said of its status is a suggestion here: this library is another person's (M51-03).
          const details = Object.fromEntries(WORK_FIELDS.filter((f) => f !== 'statusConfirmed' && w[f] !== undefined).map((f) => [f, w[f]])) as unknown as Work;
          const id = uuidv7();
          this.putWork({
            ...details, id, workspaceId: this.personal.workspace.id, citationKey: this.uniqueKey(w.citationKey || proposeKey(w)), tags: [], addedAt: this.now(), addedBy: this.ownerId(),
            importedFrom: 'shared', hasBody: false, citationCount: null, topics: [],
          });
          this.act('imported', { kind: 'work', id });
          n.added++;
        }
        return n;
      });
    });
  }

  private log: (e: unknown) => void = () => undefined;
  private extracting: Promise<void> = Promise.resolve();
  private citationsHere: Citations | null = null;
  private get citations(): Citations {
    return (this.citationsHere ??= new Citations(this.personal.db));
  }
  private closed = false;

  static async open(opts: OpenOptions): Promise<LocalCore> {
    // A failed start closes what it opened, so the files are not held until the process ends: on Windows an open
    // database cannot be moved, which a restore or a second attempt needs.
    const opened: Db[] = [];
    try {
      return await LocalCore.openWith(opts, opened);
    } catch (e) {
      for (const d of opened.reverse()) {
        try { d.close(); } catch { /* already closed */ }
      }
      throw e;
    }
  }

  private static async openWith(opts: OpenOptions, opened: Db[]): Promise<LocalCore> {
    const now = opts.now ?? (() => new Date().toISOString());
    fs.mkdirSync(opts.dataDir, { recursive: true });
    // A restore the person asked for is done now, before any database is opened (restore.ts).
    const restore = await applyPendingRestore(opts.dataDir, now());
    // Every database brought to this version's schema at once, or all put back (ADR 0064 §9.5, REQ-UPD-06).
    const migrated = await migrateAll(opts.dataDir, { now, ...(opts.migrationSteps ? { steps: opts.migrationSteps } : {}) });
    // A group's copy that could not be read is left for its group to fetch again, as a group that fails to open is.
    for (const rel of migrated.skipped) opts.log?.(`migration: ${rel} could not be read, and was left out; its group opens it again or fetches it anew`);
    // Said, so a check of an upgrade can tell a migrated library from one left as it was (review R7-4-02).
    if (migrated.migrated.length) opts.log?.(`migration: ${migrated.migrated.join(', ')} brought to this version's data format; a copy of each made before is in the backups folder beside it`);
    const backups = path.join(opts.dataDir, 'backups');
    const app = openDatabase(path.join(opts.dataDir, 'app.db'));
    opened.push(app);
    await migrate(app, APP_MIGRATIONS, { backupDir: backups, label: 'app' });
    const startup: string[] = [];
    let identity = LocalCore.readSetting<Identity>(app, 'identity');
    let row = app.prepare("select id, name from workspace where kind = 'personal'").get() as { id: string; name: string } | undefined;
    // app.db lost or new, but a library folder from before is present: open that library again with its owner
    // instead of starting an empty one beside it (review M1-10). Only when exactly one candidate exists.
    const orphans = LocalCore.workspaceFolders(opts.dataDir).filter((f) => f.id !== row?.id);
    let recovered: { id: string; ownerId: string | null } | null = null;
    if (!row && orphans.length === 1 && orphans[0]!.readable) recovered = orphans[0]!;
    if (!identity) {
      identity = { memberId: recovered?.ownerId ?? uuidv7(), deviceId: uuidv7(), name: 'Me', deviceLabel: opts.deviceLabel ?? 'This computer', createdAt: now() };
      LocalCore.writeSetting(app, 'identity', identity);
    }
    if (!row) {
      row = { id: recovered?.id ?? uuidv7(), name: 'My library' };
      app.prepare("insert into workspace(id, name, kind, created_at) values (?, ?, 'personal', ?)").run(row.id, row.name, now());
      if (recovered) startup.push('Your library was opened again from its folder. Settings and the display name were reset because the application’s own settings file was missing.');
      // Review M2-07: a new, empty library beside earlier ones is never started silently.
      else if (orphans.length) startup.push(`A new, empty library was started because the application’s own settings file was missing and ${orphans.length === 1 ? 'the library folder found could not be read' : `${orphans.length} library folders were found, so it is not clear which one is yours`}. They are in ${path.join(opts.dataDir, 'workspaces')}; nothing in them was changed. Restore a backup to get your library back.`);
    } else if (orphans.length) {
      startup.push(`${orphans.length} other library folder${orphans.length > 1 ? 's were' : ' was'} found in ${path.join(opts.dataDir, 'workspaces')} and not opened. Nothing in them was changed.`);
    }
    const dir = path.join(opts.dataDir, 'workspaces', row.id);
    fs.mkdirSync(dir, { recursive: true });
    const db = openDatabase(path.join(dir, 'workspace.db'));
    opened.push(db);
    const cache = new RecordCache();
    await migrate(db, WORKSPACE_MIGRATIONS, { backupDir: path.join(dir, 'backups'), label: 'workspace' });
    db.prepare("insert into meta(key, value) values ('owner', ?) on conflict(key) do nothing").run(identity.memberId);
    const workspace: Workspace = { id: row.id, name: row.name, kind: 'personal', authority: 'this-device', revocationEpoch: 0 };
    const personal: WorkspaceHandle = {
      workspace, db, dir,
      records: new RecordStore(db, { workspaceId: row.id, deviceId: identity.deviceId, synchronized: false, now, onWrite: (type, id) => cache.touched(type, id) }),
      files: new FileStore(db, path.join(dir, 'files')),
      search: new SearchIndex(db),
    };
    // Partial files of an import that a previous session did not finish.
    const partial = personal.files.removePartial();
    const core = new LocalCore(opts.dataDir, app, identity, personal, now, opts.appVersion ?? 'unknown', cache);
    core.log = opts.log ?? (() => undefined);
    core.serverFiles = opts.serverFiles ?? null;
    for (const s of startup) core.notify('warning', s);
    if (restore && 'restored' in restore) {
      const when = restore.restored.createdAt.slice(0, 16).replace('T', ' ');
      core.notify('success', `${restore.earlier ? `The backup of ${when} was restored at an earlier start.` : `Restored the backup of ${when}.`} ${restore.keptAt ? `The library it replaced is kept, unchanged, in ${restore.keptAt}.` : 'There was no library to keep aside.'}`);
      opts.log?.(`restore: restored ${restore.restored.name}${restore.keptAt ? `; the replaced library is in ${restore.keptAt}` : ''}`);
      // The restored settings date from before that backup was written; it is the last backup at least (review M15-05).
      const s = LocalCore.readSetting<Partial<AppSettings>>(app, 'settings') ?? {};
      const last = s.backup?.lastBackup ?? null;
      if (!last || last < restore.restored.createdAt) {
        LocalCore.writeSetting(app, 'settings', { ...s, backup: { ...(s.backup ?? DEFAULT_SETTINGS.backup), lastBackup: restore.restored.createdAt } });
      }
    } else if (restore) {
      core.notify('warning', `The backup${restore.name ? ` ${restore.name}` : ''} was not restored: ${restore.failed} Your library was left as it was.`);
      opts.log?.(`restore: ${restore.name ?? 'a backup'} was not restored: ${restore.failed}`);
    }
    // The person's instructions to a model are a file of their own; a backup carries them in its copy of the settings.
    const method = LocalCore.readSetting<string>(app, METHOD_OF_BACKUP);
    if (method !== null) {
      try {
        core.method.put(method, now().replace(/[:.]/g, '-'));
        app.prepare('delete from setting where key = ?').run(METHOD_OF_BACKUP);
      } catch {
        core.notify('warning', `Your instructions to a model from the backup could not be written to ${core.method.where}. This is tried again at the next start.`);
      }
    }
    core.extractor = opts.extractor ?? null;
    if (opts.network) {
      // The personal library may send identifier lookups, only while the setting allows them (the gateway itself
      // refuses otherwise, whoever asks; review M9-04), and read Zotero's local API on this computer (D-55). No project
      // context is ever attached to them.
      const zoteroRoute = opts.zoteroBase ? { ...ROUTES['zotero-loopback']!, destinations: [opts.zoteroBase, new URL('../connector/ping', opts.zoteroBase).href] } : ROUTES['zotero-loopback']!;
      const gateway = new Gateway({
        routes: { ...ROUTES, 'zotero-loopback': zoteroRoute },
        fetch: opts.network.fetch,
        policy: () => null,
        personalPolicy: () => ({ routes: new Set(core.settings().identifierLookup ? (['identifier-lookup', 'zotero-loopback'] as const) : (['zotero-loopback'] as const)) }),
        offline: () => false,
        log: (e) => core.netLogged(e),
        now,
      });
      const turns = new Turns(opts.pacing);
      core.lookupService = new IdentifierLookup(gateway, [], undefined, turns);
      core.openDiscovery(opts.network.fetch, opts.host?.secrets ?? memorySecrets(), turns, now);
      const files = opts.network.files ?? publicFetch();
      core.copies = (url) => new Gateway({
        routes: { 'open-copy': openCopyRoute(url) }, fetch: files, policy: (c) => (c === 'reader' ? { routes: new Set(['open-copy'] as const) } : null),
        personalPolicy: () => ({ routes: new Set() }), offline: () => false, log: (e) => core.netLogged(e), now,
      });
      core.zoteroApi = new ZoteroLocalApi(gateway, zoteroRoute.destinations[0], [], { ...(opts.zoteroInstalled ? { installed: opts.zoteroInstalled } : {}), ...(opts.zoteroAttemptMs ? { attempts: [{ ms: opts.zoteroAttemptMs, page: 100 }, { ms: 2 * opts.zoteroAttemptMs, page: 50 }, { ms: 4 * opts.zoteroAttemptMs, page: 25 }] } : {}) });
      if (opts.host) core.openCopies(opts.host, now);
      if (opts.backupPlace && opts.host) core.openCloud(opts.backupPlace, opts.host, { fetch: opts.network.fetch, files }, now, opts.microsoftApp);
    } else if (opts.host) core.openCopies(opts.host, now);
    if (opts.network) core.aiHere = core.openAi(opts.network.fetch, opts.host?.secrets ?? memorySecrets(), now);
    if (opts.network && opts.host) {
      const { fetch: send } = opts.network;
      // Its own gateway for each use, open to one server's routes only. A group's content (`group:`) may go to its own
      // server by `sync` and nowhere else; what belongs to no workspace is the sign-in and the account's requests.
      const gateway: GatewayFor = (routes) => new Gateway({
        routes, fetch: send,
        policy: (context) => (context.startsWith('group:') ? { routes: new Set(['sync'] as const) } : null),
        personalPolicy: () => ({ routes: new Set(['sync', 'identity'] as const) }),
        offline: () => false, log: (e) => core.netLogged(e), now,
      });
      try {
        core.groupsHere = Groups.start(app, opts.dataDir, { gateway, ...opts.host, deviceName: computerName(identity.deviceLabel), log: core.log, onChange: () => core.publishGroups(), onGone: (from, papers) => core.letGroupPapersGo(from, papers) });
      } catch (e) {
        // The personal library never waits for a group.
        core.log(e);
      }
    }
    if (opts.network && opts.update) {
      const place = opts.update.place ?? GITHUB;
      const keys = opts.update.keys ?? UPDATE_KEYS;
      const gateway = new Gateway({
        routes: { updates: updatesRoute(place) }, fetch: opts.network.fetch, policy: () => null,
        personalPolicy: () => ({ routes: new Set(['updates'] as const) }), offline: () => false, log: (e) => core.netLogged(e), now,
      });
      const updater = new Updater({ source: new GitHubReleases(gateway, place), keys, running: core.appVersion, target: opts.update.target, dir: path.join(opts.dataDir, 'updates') });
      for (const n of updater.tidy()) opts.log?.(`update: removed the download ${n}, of this version or an older one`);
      core.updatesHere = new UpdateService({
        updater, running: core.appVersion, target: opts.update.target, keys: keys.length > 0,
        settings: () => core.settings().updates ?? DEFAULT_UPDATE_SETTINGS,
        lastCheck: () => LocalCore.readSetting<string>(core.app, UPDATE_LAST_CHECK) ?? null,
        setLastCheck: (at) => LocalCore.writeSetting(core.app, UPDATE_LAST_CHECK, at),
        now, backup: (version) => core.backupBeforeUpdate(version), ...(opts.update.install ? { install: opts.update.install } : {}),
        ...(opts.update.previous ? { previous: opts.update.previous } : {}),
        told: () => LocalCore.readSetting<string>(core.app, UPDATE_TOLD) ?? null,
        tell: (version) => {
          LocalCore.writeSetting(core.app, UPDATE_TOLD, version);
          core.change(() => core.notify('info', `ResearchBase ${version} is available. See what is new in it and install it from Settings › Updates.`, { go: 'updates' }));
        },
        changed: () => core.publishUpdate(), log: core.log,
      });
      core.updatesHere.start();
      // How the update before this start ended, told once.
      const previous = opts.update.previous;
      if (previous) core.notify(previous.kind === 'failed' ? 'warning' : 'success', previous.text, previous.kind === 'failed' ? { go: 'updates' } : {});
    }
    if (partial) core.log(new Error(`removed ${partial} partial file(s) of an unfinished import`));
    // Files imported before the last stop and not yet read are read now, and readings that failed for a passing reason
    // (the reader stopped, timed out or could not start) are tried again, up to MAX_TEXT_ATTEMPTS (review M2-05).
    const retry = core.list<WorkVersion>('version').filter((v) => v.text?.state === 'failed' && retryable(v.text));
    if (retry.length && core.extractor) core.change(() => { for (const v of retry) core.setTextPending(v.id); });
    for (const v of core.list<WorkVersion>('version')) if (v.text?.state === 'pending') core.queueExtraction(v.id);
    core.settleRc1Keys();
    core.zoteroReportsHere.broken();
    const days = core.settings().trashDays;
    if (days !== null) {
      // Never a reason not to open the library (M51-08): what is left is tried again at the next start.
      try {
        const old = core.longInTrash(days);
        if (old.length) core.eraseRecords(old, `longer than ${days} days in Trash`);
      } catch (e) {
        core.log(e);
      }
    }
    try { core.dropUnfinishedCopies(); } catch (e) { core.log(e); }
    void core.finishErasure().catch((e: unknown) => core.log(e));
    core.lookForCitations();
    core.noteNewestBackup();
    core.remindOfBackup();
    core.daily = setInterval(() => core.remindOfBackup(), 86_400_000);
    core.daily.unref();
    if (opts.serving) await core.openServing(opts.serving);
    return core;
  }

  /** Library folders under `workspaces/` that hold a workspace database, with the owner each one records. */
  private static workspaceFolders(dataDir: string): { id: string; ownerId: string | null; readable: boolean }[] {
    const root = path.join(dataDir, 'workspaces');
    if (!fs.existsSync(root)) return [];
    const out: { id: string; ownerId: string | null; readable: boolean }[] = [];
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      const file = path.join(root, e.name, 'workspace.db');
      if (!e.isDirectory() || !fs.existsSync(file)) continue;
      let ownerId: string | null = null;
      try {
        // Read-only: a folder that is not opened must not change (openDatabase would switch it to WAL mode).
        const db = new DatabaseSync(file, { readOnly: true });
        try {
          ownerId = (db.prepare("select value from meta where key = 'owner'").get() as { value: string } | undefined)?.value ?? null;
        } finally {
          db.close();
        }
      } catch {
        // Unreadable: reported, never opened as the library (review M2-07).
        out.push({ id: e.name, ownerId: null, readable: false });
        continue;
      }
      out.push({ id: e.name, ownerId, readable: true });
    }
    return out;
  }

  close(): void {
    this.closed = true;
    for (const id of [...this.uploads.keys()]) this.importAbort(id);
    this.extractor?.close();
    this.groupsHere?.close();
    this.updatesHere?.stop();
    this.aiHere?.close();
    this.discoveryHere?.closeAll();
    this.completionHere?.stop();
    this.cloudHere?.close();
    this.folderHere?.close();
    this.closeServing();
    if (this.daily) clearInterval(this.daily);
    this.stopCopy();
    this.personal.db.close();
    this.app.close();
  }

  // ------------------------------------------------------------------ projection

  onDelta(listener: (d: ProjectionDelta) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): CoreSnapshot {
    if (!this.snap) this.snap = this.buildSnapshot();
    return this.snap;
  }

  /** Runs a change, then publishes the delta of the projection. */
  private change<T>(fn: () => T): T {
    const before = this.getSnapshot();
    let result: T;
    const notices = this.notices;
    this.actsLeft = LocalCore.ACTS_PER_CHANGE;
    this.cache.beginTransaction();
    try {
      result = transaction(this.personal.db, fn);
      this.cache.commit();
    } catch (e) {
      // The cache may have read rows the rollback removed: those are read again from the database.
      this.cache.rollback();
      // A notice written by a change that failed would report something that did not happen (review M2-08).
      this.notices = notices;
      throw e;
    }
    this.publish(before);
    this.lookForCitations();
    // A request now running may no longer be allowed.
    this.aiHere?.changed();
    return result;
  }

  /** Only the groups changed: the rest of the projection stays as it is, however large the library (review M23-09). */
  private publishUpdate(): void {
    if (this.closed || !this.updatesHere) return;
    const before = this.getSnapshot();
    this.publish(before, { ...before, rev: this.rev + 1, update: this.updatesHere.view });
  }

  /** Checks for an update now (REQ-UPD-01). */
  async updateCheck(): Promise<UpdateView> { return this.updating().check(); }
  /** Downloads the update found, and checks it against its signed size and digest (REQ-UPD-02). */
  async updateDownload(): Promise<UpdateView> { return this.updating().download(); }
  /** Backs up every database, then has the main process start the installer (REQ-UPD-03 to 05). */
  async updateInstall(): Promise<UpdateView> { return this.updating().install(); }
  private updating(): UpdateService {
    if (!this.updatesHere) throw new RefusedError('This copy of ResearchBase has no updater. Download new versions from the releases page.');
    return this.updatesHere;
  }

  /**
   * The backup before an update (ADR 0064 §9.5): the personal library and `app.db` in the backup format an earlier
   * version restores, under the name its restore lists (`backup-<time>`), with `update.json` naming the update; the
   * stored PDFs are linked rather than copied where the disk allows (they are stored by their digest and never
   * changed); and a plain copy of each group's database beside it, which a restore leaves alone. A group's database that
   * cannot be read is not copied, and `update.json` names it (`groupsNotCopied`): the group holds it, and fetches it
   * again, while the person's own library must not wait for it (review R7-3-03).
   */
  async backupBeforeUpdate(version: string): Promise<{ dir: string; notCopied: string[] }> {
    const done = await this.writeBackup({ link: true });
    const notCopied: string[] = [];
    for (const kind of ['groups', 'folder-groups'] as const) {
      const from = path.join(this.dataDir, kind);
      if (!fs.existsSync(from)) continue;
      for (const f of fs.readdirSync(from, { recursive: true, withFileTypes: true })) {
        if (!f.isFile() || f.name !== 'workspace.db') continue;
        const src = path.join(f.parentPath, f.name);
        // A group's own copies made before a migration are not copied again.
        if (path.relative(from, src).split(path.sep).includes('backups')) continue;
        const to = path.join(done.dir, 'group-databases', kind, path.relative(from, src));
        fs.mkdirSync(path.dirname(to), { recursive: true });
        try {
          const db = openDatabase(src);
          try {
            await backup(db, to);
          } finally {
            db.close();
          }
        } catch (e) {
          fs.rmSync(to, { force: true });
          notCopied.push(path.join(kind, path.relative(from, src)).split(path.sep).join('/'));
          this.log(e);
        }
      }
    }
    fs.writeFileSync(path.join(done.dir, 'update.json'), JSON.stringify({ before: version, from: this.appVersion, at: this.now(), ...(notCopied.length ? { groupsNotCopied: notCopied } : {}) }, null, 2));
    return { dir: done.dir, notCopied };
  }

  private publishGroups(): void {
    if (this.closed || !this.groupsHere) return;
    this.citeAsNow();
    const before = this.getSnapshot();
    this.publish(before, { ...before, rev: this.rev + 1, groups: this.groupsHere.forShow, ...this.readInGroups(), aiFragments: this.aiShown() });
    // A group's rule, or the group itself, may be another now.
    this.aiHere?.changed();
  }

  /** What is kept of a group's paper when access ends is what the group said of it last, not at the first "Read" (review M34-02). */
  private citeAsNow(): void {
    const changed = this.list<GroupPaperRecord>('group-paper').flatMap((p) => {
      const now = this.groupsHere?.paperNow(p.groupId, p.memberId, p.workId);
      const citation = now && citationOf(now);
      return citation && JSON.stringify(citation) !== JSON.stringify(p.citation) ? [{ ...p, title: citation.title, citation }] : [];
    });
    if (changed.length) this.change(() => { for (const p of changed) this.put<GroupPaperRecord>('group-paper', p); });
  }

  /** Tells the interface what changed. */
  private publish(before: CoreSnapshot, next: CoreSnapshot | null = null): void {
    if (this.closed) return;
    this.rev++;
    this.snap = next;
    // The change is committed: nothing after this point may report failure (review M1-06). If the delta cannot be
    // computed, clients are told to fetch the whole projection again (a delta with an impossible base revision).
    let delta: ProjectionDelta;
    try {
      delta = diffProjection(before, this.getSnapshot());
    } catch {
      delta = { rev: this.rev, baseRev: -1, collections: {}, singles: {} } as ProjectionDelta;
    }
    if (!deltaIsEmpty(delta) || delta.rev !== delta.baseRev) for (const l of this.listeners) l(delta);
  }

  private notify(kind: CoreSnapshot['notices'][number]['kind'], text: string, more: Pick<CoreSnapshot['notices'][number], 'undo' | 'go'> = {}): void {
    this.notices = [...this.notices.slice(-4), { id: uuidv7(), kind, text, ...more }];
  }

  /**
   * The live records of a type, in identifier order, from the record cache (review M1-07): parsed once, re-read only
   * where a write touched them, frozen so that no caller can change what an earlier projection holds.
   */
  private list<T>(type: string): readonly T[] {
    return this.cache.list<T>(type, (t) => this.personal.records.listData<T>(t), (id) => this.personal.records.get<T>(id, { includeDeleted: true }));
  }

  /** The live records of a type by record identifier, from the record cache (no parsing, no query). */
  private entries<T>(type: string): ReadonlyMap<Id, T> {
    return this.cache.entries<T>(type, (t) => this.personal.records.listData<T>(t), (id) => this.personal.records.get<T>(id, { includeDeleted: true }));
  }

  private buildSnapshot(): CoreSnapshot {
    const id = this.identity;
    // lastSeen is the start of this session, not the time of each rebuild, so unrelated changes give empty deltas.
    const device: Device = { id: id.deviceId, label: id.deviceLabel, state: 'active', lastSeen: this.startedAt };
    const me: Member = { id: id.memberId, name: id.name, initials: initialsOf(id.name), role: 'owner', email: '', status: 'active', devices: [device] };
    // Joins are indexed by work (review M1-07); a duplicated membership key is shown once (review M1-06). Each derived
    // value is recomputed only when the records it comes from changed, and a paper's view is reused while its inputs
    // are the same objects, so the projection's diff compares unchanged entries by reference.
    const allMemberships = this.list<Membership>('membership');
    const memberships = this.memo('memberships', [allMemberships], () => {
      const seen = new Set<string>();
      return allMemberships.filter((m) => {
        const k = `${m.workId}|${m.projectId}|${m.collectionId ?? ''}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    });
    const byWork = <T extends { workId: Id }>(xs: readonly T[]) => {
      const m = new Map<Id, T[]>();
      for (const x of xs) {
        const list = m.get(x.workId);
        if (list) list.push(x);
        else m.set(x.workId, [x]);
      }
      return m;
    };
    const membersOf = this.memo('membersOf', [memberships], () => byWork(memberships));
    const allVersions = this.list<WorkVersion>('version');
    const versionsOf = this.memo('versionsOf', [allVersions], () => byWork(allVersions));
    const allReaders = this.list<ReaderState>('reader');
    const readers = this.memo('readers', [allReaders], () => new Map(allReaders.map((r) => [r.workId, r])));
    const allWorks = this.list<Work>('work');
    const works = this.memo('works', [allWorks, membersOf, versionsOf, readers, this.fileOkRev], () => {
      const seenIds = new Set<Id>();
      const out = allWorks.map((work) => {
        seenIds.add(work.id);
        const ms = membersOf.get(work.id) ?? NONE;
        const vs = versionsOf.get(work.id) ?? NONE;
        const reader = readers.get(work.id) ?? null;
        const avail = vs.map((v) => this.fileAvailable(v.fileHash));
        const prev = this.views.get(work.id);
        if (prev && prev.work === work && prev.reader === reader && sameItems(prev.ms, ms) && sameItems(prev.vs, vs) && sameItems(prev.avail, avail)) return prev.view;
        const view: WorkView = {
          work,
          projectIds: [...new Set(ms.map((m) => m.projectId))],
          collectionIds: ms.filter((m) => m.collectionId).map((m) => m.collectionId!),
          versions: vs.map((version, i) => ({ version, fileAvailable: avail[i]!, grant: null, downloaded: true })),
          sync: { residency: 'offline', because: 'Personal workspace: stored on this computer only', ruleId: null, cappedByPolicy: false },
          reader,
          locked: false,
        };
        this.views.set(work.id, { work, reader, ms, vs, avail, view });
        return view;
      });
      for (const id of this.views.keys()) if (!seenIds.has(id)) this.views.delete(id);
      return out;
    });
    const workIds = this.memo('workIds', [allWorks], () => new Set(allWorks.map((w) => w.id)));
    const allAnnotations = this.list<Annotation>('annotation');
    const groupPapers = this.groupPapers();
    const allWiki = this.list<WikiPage>('wiki');
    const projectList = this.list<Project>('project');
    const ideaList = this.list<Idea>('idea');
    const sync: SyncStatus = {
      online: false, serverReachable: false,
      settings: { rules: [], contentClasses: { metadata: true, pdfs: true, supplements: false, notes: true, annotations: true, wiki: true, ideas: true, ai: false, progress: false }, frequency: 'manual', intervalMinutes: 5 },
      outbox: [], conflicts: [], transfers: [], lastSuccess: null, quota: { usedMb: 0, limitMb: 0, reservedMb: 0 }, deviceFreeMb: this.freeMb(),
      locked: { workspaceIds: [], projectIds: [], message: null }, quarantined: [], deleted: [],
    };
    return {
      ...(this.served ? { serving: true as const } : {}),
      rev: this.rev,
      me, device, personas: [me],
      workspaces: [this.personal.workspace],
      members: [],
      projects: projectList as Project[],
      collections: this.list<Collection>('collection') as Collection[],
      memberships: this.memo('liveMemberships', [memberships, workIds], () => memberships.filter((m) => workIds.has(m.workId))),
      works,
      tags: this.list<Tag>('tag') as Tag[],
      savedSearches: this.list<SavedSearch>('saved-search') as SavedSearch[],
      annotations: this.memo('annotations', [allAnnotations, workIds, groupPapers, this.focus], () => {
        const read = new Set(groupPapers.map((p) => p.work.id));
        return allAnnotations.filter((a) => this.focus.has(a.workId) && (workIds.has(a.workId) || read.has(a.workId)));
      }),
      // Only what the reader may see now (READ-MODE-01 to 05): what is withheld does not reach the window.
      aiFragments: this.aiShown(),
      // Earlier bodies are content and are read on demand (readWikiRevision); the projection carries their dates and authors.
      wikiPages: this.memo('wiki', [allWiki], () => allWiki.map((p) => this.wikiView(p))),
      ideas: ideaList as Idea[],
      problems: this.list<OpenProblem>('problem') as OpenProblem[],
      nuggets: this.list<Nugget>('nugget') as Nugget[],
      nuggetLinks: this.list<NuggetLink>('nugget-link') as NuggetLink[],
      deletedPages: this.deletedPages(),
      mergedPapers: this.mergedPapers(),
      sharedKeys: this.sharedKeys(),
      tables: this.list<ComparisonTable>('table') as ComparisonTable[],
      ideaComparisons: this.comparisonsShown(),
      discussions: [], sessions: [], audit: [], invitations: [], citationsRev: this.citationsShown,
      activity: this.memo('activity', [this.activityRev, allWorks, projectList, allWiki, ideaList], () => this.activityEvents(allWorks, projectList, allWiki, ideaList)),
      settings: this.settings(),
      sync,
      notices: this.notices,
      serverFiles: this.serverFiles,
      capabilities: { ...CAPABILITIES, pdfText: this.extractor !== null, pdfReader: this.extractor !== null, identifierLookup: this.lookupService !== null, discovery: this.discoveryHere !== null, zotero: this.zoteroApi !== null, groupWorkspaces: this.groupsHere !== null, sync: this.groupsHere !== null, ai: this.aiHere !== null, microsoft: this.cloudHere !== null, backupFolder: this.chooseFolder !== null },
      ...(this.groupsHere ? { groups: this.groupsHere.forShow } : {}),
      ...(this.updatesHere ? { update: this.updatesHere.view } : {}),
      ...this.readInGroups(),
    };
  }

  private readonly views = new Map<Id, { work: Work; reader: ReaderState | null; ms: readonly Membership[]; vs: readonly WorkVersion[]; avail: readonly boolean[]; view: WorkView }>();
  private readonly memos = new Map<string, { deps: readonly unknown[]; value: unknown }>();
  private readonly wikiViews = new WeakMap<WikiPage, WikiPage>();
  /** Changes when a file's availability is learned, so paper views are rebuilt. */
  private fileOkRev = 0;

  /** A derived value, recomputed only when one of its inputs is a different object. */
  private memo<T>(key: string, deps: readonly unknown[], compute: () => T): T {
    const m = this.memos.get(key);
    if (m && sameItems(m.deps, deps)) return m.value as T;
    const value = compute();
    this.memos.set(key, { deps, value });
    return value;
  }

  /** A wiki page without the bodies of earlier versions, which are content and read on demand (readWikiRevision). */
  /** What the list of deleted pages shows, without reading their texts: this is asked at every save of any page (review M38-08). */
  private deletedPages(): CoreSnapshot['deletedPages'] {
    const which = this.personal.db.prepare("select id, deleted_at at from record where type = 'wiki' and deleted_at is not null order by deleted_at desc, id").all() as { id: Id; at: string }[];
    return this.memo('deletedPages', [JSON.stringify(which)], () => which.map(({ id, at }) => ({ id, at, title: this.personal.records.get<WikiPage>(id, { includeDeleted: true })!.data.title })));
  }
  private wikiView(p: WikiPage): WikiPage {
    let v = this.wikiViews.get(p);
    if (!v) {
      v = { ...p, history: p.history.map((h) => ({ ...h, body: '' })) };
      this.wikiViews.set(p, v);
    }
    return v;
  }

  private readonly fileOk = new Map<string, boolean>();
  private filesPresent: Set<string> | null = null;
  private focus: ReadonlySet<Id> = new Set();
  /** Whether a stored file is present; checked once per session and per import (a missing file is also caught on read). */
  private fileAvailable(hash: string): boolean {
    let ok = this.fileOk.get(hash);
    if (ok === undefined) {
      // The first projection learns every file at once (TC-PERF-02: 10,000 single checks took 200 ms).
      this.filesPresent ??= this.personal.files.present();
      // A file stored later in this session is recorded in fileOk by the command that stored it.
      ok = this.filesPresent.has(hash);
      this.fileOk.set(hash, ok);
    }
    return ok;
  }

  /** The body of an earlier version of a wiki page (0 = oldest kept). */
  readWikiRevision(pageId: Id, index: number): string {
    const page = this.getData<WikiPage>('wiki', pageId);
    const h = page.history[index];
    if (!h) throw new RefusedError('That version is not kept. Choose one from the history.');
    return h.body;
  }

  private freeMb(): number {
    try {
      const s = fs.statfsSync(this.dataDir);
      return Math.floor((s.bavail * s.bsize) / (1024 * 1024));
    } catch {
      return 0;
    }
  }

  // ------------------------------------------------------------------ settings

  private static readSetting<T>(db: Db, key: string): T | null {
    const r = db.prepare('select value from setting where key = ?').get(key) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as T) : null;
  }

  private static writeSetting(db: Db, key: string, value: unknown): void {
    db.prepare('insert into setting(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, JSON.stringify(value));
  }

  private settings(): AppSettings {
    const stored = LocalCore.readSetting<Partial<AppSettings>>(this.app, 'settings') ?? {};
    return { ...DEFAULT_SETTINGS, ...stored, highlightColors: kindColours(stored.highlightColors), microsoft: { ...DEFAULT_SETTINGS.microsoft, ...(stored.microsoft ?? {}), builtIn: this.microsoftApp !== null, busy: this.cloudHere?.busy ?? null }, backupFolder: { ...DEFAULT_SETTINGS.backupFolder, ...(stored.backupFolder ?? {}), keyKept: stored.microsoft?.keyKept ?? false, busy: this.folderHere?.busy ?? null }, backup: { ...DEFAULT_SETTINGS.backup, location: path.join(this.dataDir, 'backups'), ...(stored.backup ?? {}) } };
  }

  async updateSettings(patch: Partial<AppSettings>): Promise<void> {
    const allowed: (keyof AppSettings)[] = ['updates', 'theme', 'density', 'pass1Defaults', 'highlightColors', 'markKinds', 'onboarded', 'firstSteps', 'tours', 'identifierLookup', 'lookupAfterImport', 'discoveryProviders', 'trashDays', 'backupReminder'];
    for (const [k, v] of Object.entries(patch)) {
      if (allowed.includes(k as keyof AppSettings)) continue;
      // Turning AI off is always accepted.
      if ((k === 'aiEnabled' || k === 'aiMode') && (this.aiHere || v === false || v === 'disabled')) continue;
      throw new UnavailableError('This setting needs a feature that is not in this version yet (AI, Zotero, Microsoft or discovery providers). Use the desktop application.');
    }
    if (patch.markKinds) {
      const problem = ownKindsProblem(patch.markKinds);
      if (problem) throw new RefusedError(problem);
      patch = { ...patch, markKinds: patch.markKinds.map(tidyKind) };
    }
    this.change(() => {
      const next = { ...(LocalCore.readSetting<Partial<AppSettings>>(this.app, 'settings') ?? {}) };
      // Only the services that this version can ask are switched.
      if (patch.discoveryProviders) patch = { ...patch, discoveryProviders: { ...DEFAULT_SETTINGS.discoveryProviders, ...Object.fromEntries(SERVICE_IDS.map((s) => [s, patch.discoveryProviders![s] ?? this.settings().discoveryProviders[s]])) } };
      for (const k of [...allowed, 'aiEnabled', 'aiMode'] as const) if (patch[k] !== undefined) (next as Record<string, unknown>)[k] = patch[k];
      // Turned on for the first time, AI stays on this computer until the person allows more.
      if (patch.aiEnabled && (next.aiMode ?? 'disabled') === 'disabled') next.aiMode = 'local-only';
      this.writeSettings(next);
      if (next.aiEnabled === false || next.aiMode === 'disabled') this.discoveryHere?.closeAgents();
    });
    // The papers it was asked for are the first it is done for.
    if (patch.lookupAfterImport) this.lookUpNew(this.unaskedPdfs());
    // Automatic checks start or stop at once, not at the next start.
    if (patch.updates && this.updatesHere) {
      this.updatesHere.start();
      this.publishUpdate();
    }
  }

  // ------------------------------------------------------------------ the example (REQ-REL-03)

  private exampleBusy = false;
  async addExample(): Promise<void> {
    if (this.settings().example) throw new RefusedError('The example is in this library already. Remove it first.');
    await this.withExample(async () => {
      try {
        await buildExample(this, (r) => this.keepExample(r));
      } catch (e) {
        const { example } = this.settings();
        if (example) { await takeExampleAway(this, example); this.keepExample(null); }
        throw e;
      }
    });
    this.notify('success', 'The example is here: one project with four invented papers.');
  }

  async removeExample(): Promise<void> {
    const { example } = this.settings();
    if (!example) throw new RefusedError('There is no example in this library. Add it on Home.');
    await this.withExample(async () => { await takeExampleAway(this, example); this.keepExample(null); });
  }

  private async withExample(f: () => Promise<void>): Promise<void> {
    if (this.exampleBusy) throw new RefusedError('The example is being added or removed. Wait a moment, then try again.');
    this.exampleBusy = true;
    try { await f(); } finally { this.exampleBusy = false; }
  }
  private keepExample(example: ExampleRecord | null): void {
    this.change(() => this.writeSettings({ ...(LocalCore.readSetting<Partial<AppSettings>>(this.app, 'settings') ?? {}), example }));
  }

  private settingsRev = 0;
  private writeSettings(next: Partial<AppSettings>): void {
    LocalCore.writeSetting(this.app, 'settings', next);
    this.settingsRev++;
  }

  // ------------------------------------------------------------------ AI (ADR 0025)

  private aiHere: AiService | null = null;

  private openAi(send: FetchLike, secrets: SecretStore, now: () => string): AiService {
    return new AiService({
      mode: () => { const s = this.settings(); return s.aiEnabled ? s.aiMode : 'disabled'; },
      provider: (use) => { const s = this.settings(); return (use && s.lookupAgent) || s.aiProvider; },
      named: (names) => this.discovery().named(names),
      keptHere: (id) => this.titleStays(id),
      newest: () => this.discovery().newest(AbortSignal.timeout(60_000)),
      paper: (id) => this.aiPaper(id),
      text: (workId, versionId) => {
        this.mustBeVersionOf(workId, versionId, 'That version belongs to another paper. Open the paper again.');
        return this.textOf(workId, versionId);
      },
      gone: (workId, versionId) => {
        const p = this.groupPaper(workId);
        return p && !this.groupsHere?.readable(p.groupId, p.memberId, p.workId).some((v) => v.id === versionId) ? 'This file is no longer shared with you. Ask whoever shared it to share it again.' : null;
      },
      ask: async (workId) => {
        const p = this.groupPaper(workId);
        if (!p) return true;
        return this.groupsHere ? this.groupsHere.files(p.groupId, p.workId, true).then(() => true, () => false) : false;
      },
      reader: (workId) => this.reader(workId).r,
      related: (workId, versionId) => this.readerContext(workId, versionId).papers,
      knows: (workId) => ({
        nuggets: this.list<Nugget>('nugget').filter((n) => n.workId === workId).map((n) => ({ ...n, about: this.restsOn(workId, n.taken, n.text) })), links: this.list<NuggetLink>('nugget-link').filter((l) => l.workId === workId),
        problems: this.list<OpenProblem>('problem').filter((p) => p.workId === workId).map((p) => ({ ...p, about: [...(p.about ?? []), ...this.restsOn(workId, p.taken, p.title, p.whyItMatters)] })),
        projects: this.list<Project>('project').flatMap((p) => { const text = [p.description, p.goal].map((s) => s.trim()).filter(Boolean).join('\n'); return text ? [{ kind: 'project' as const, id: p.id, name: p.name, text, about: [p.id] }] : []; }),
      }),
      neighbour: (workId) => {
        const w = this.personal.records.get<Work>(workId);
        return w?.meta.type === 'work' ? { title: w.data.title, abstract: w.data.abstract, text: this.newestText(workId) } : null;
      },
      restsOn: (workId, text) => this.restsOn(workId, this.reader(workId).r.taken, text),
      fragments: (workId) => this.list<AiFragment>('ai').filter((f) => f.workId === workId),
      keep: (fragments) => this.change(() => {
        for (const f of fragments) this.put('ai', f);
        // Counted where it is kept, so that the number is of hints that were shown.
        const hint = fragments.find((f) => f.kind === 'rebuild-hint');
        if (hint) this.updateReader(hint.workId, (r) => ({ ...r, pass3: { ...r.pass3, hintsUsed: r.pass3.hintsUsed + 1 } }));
      }),
      idea: (ideaId) => this.ideaForAi(ideaId),
      keepComparison: (c) => {
        this.change(() => { this.dropComparisons((x) => x.ideaId === c.ideaId); this.put<IdeaComparison>('idea-comparison', { id: uuidv7(), ...c }); });
        this.emptyJournal();
      },
      method: () => this.method.current().method,
      gateway: (routes, policy) => new Gateway({ routes, fetch: send, policy, personalPolicy: () => ({ routes: new Set() }), offline: () => false, log: (e) => this.netLogged(e), now }),
      secrets, readerId: this.ownerId(), now,
    });
  }

  /** An idea, and what the reader has of each linked paper: the abstract, their nuggets, remarks and notes, each with what it rests on. */
  private ideaForAi(ideaId: Id): GivenIdea | null {
    const idea = this.list<Idea>('idea').find((i) => i.id === ideaId);
    if (!idea) return null;
    const of = <T extends { workId: Id }>(type: string, workId: Id) => this.list<T>(type).filter((x) => x.workId === workId);
    const papers = () => idea.linkedWorkIds.flatMap((workId) => {
      const w = this.list<Work>('work').find((x) => x.id === workId);
      if (!w) return [];
      const texts = [
        ...[w.abstract.trim() || this.abstractInText(workId)].map((s) => ({ text: s && `Abstract: ${s}`, about: [] as Id[] })),
        ...of<Nugget>('nugget', workId).map((n) => ({ text: `Nugget of the reader: ${[n.text, n.quote.trim() && `“${n.quote.trim()}”`].filter(Boolean).join(' ')}`, about: this.restsOn(workId, n.taken, n.text) })),
        ...of<Annotation>('annotation', workId).filter((a) => a.body.trim()).map((a) => ({ text: `Remark of the reader: ${a.body.trim()}`, about: this.restsOn(workId, a.taken, a.body) })),
        ...of<PaperNote>('note', workId).map((n) => ({ text: n.body.trim() && `Note of the reader: ${n.body.trim()}`, about: this.restsOn(workId, n.taken, n.body) })),
      ].filter((t) => t.text);
      return [{ workId, title: w.title, year: w.year, texts }];
    });
    return { idea, about: [...(idea.projectId ? [idea.projectId] : []), // Field by field: a short text is recognised only where it is all that stands there.
      ...[idea.title, ...Object.values(idea.fields)].flatMap((s) => restsOn(s, idea.taken ?? []))], papers };
  }

  /** The abstract as it stands in the newest version that was read; in Pass 2 only once its reader marked it as read (READ-MODE-03). */
  private abstractInText(workId: Id): string {
    const { mode, pieces: read } = this.reader(workId).r;
    for (const v of this.list<WorkVersion>('version').filter((x) => x.workId === workId).reverse()) {
      // A version is another object once its text was read again.
      let of = this.abstracts.get(v);
      if (of === undefined) {
        const map = this.readTextMap(v.id);
        const p = map && readingPieces(map, v.id).find((x) => x.kind === 'section' && /^abstract$/i.test(x.title.trim()));
        this.abstracts.set(v, (of = p ? { id: p.id, text: textOfPiece(map, p).replace(/^abstract\b[\s.:—-]*/i, '') } : null));
      }
      if (of) return mode === 'pass2' && !isMarkedRead(read[of.id]) ? '' : of.text;
    }
    return '';
  }
  private readonly abstracts = new WeakMap<WorkVersion, { id: Id; text: string } | null>();

  /** What a model said of ideas, as far as the reader lets AI say something about each paper (READ-MODE-05). */
  private comparisonsShown(): IdeaComparison[] {
    const all = this.list<IdeaComparison>('idea-comparison');
    const s = this.settings();
    if (!all.length || !s.aiEnabled || s.aiMode === 'disabled') return [];
    const off = (id: Id) => { const p = this.personal.records.get<Project>(id); return p?.meta.type === 'project' ? p.data.aiPolicy === 'disabled' : this.paperAiOff(id); };
    return all.flatMap((c) => {
      const idea = this.list<Idea>('idea').find((i) => i.id === c.ideaId);
      // It says something about the idea too: where a model may not be asked about that any more, none of it is shown (review M38-06).
      if (!idea || [...(c.about ?? []), ...(idea.projectId ? [idea.projectId] : [])].some(off)) return [];
      const points = c.points.filter((p) => !p.about.some(off)).map((p) => ({ ...p, workId: this.mergedInto(p.workId) }));
      return [{ ...c, points: points.filter((p) => idea.linkedWorkIds.includes(p.workId)) }];
    });
  }
  private paperAiOff(id: Id): boolean {
    const w = this.list<Work>('work').find((x) => x.id === this.mergedInto(id));
    if (!w) return true;
    const projects = new Set(this.list<Membership>('membership').filter((m) => m.workId === w.id).map((m) => m.projectId));
    return paperMode(w) === 'disabled' || this.list<Project>('project').some((p) => projects.has(p.id) && p.aiPolicy === 'disabled');
  }
  /** Erased and not only marked: nothing of a model stays on the disk once it was taken away. */
  private dropComparisons(which: (c: IdeaComparison) => boolean): void {
    this.personal.records.erase(this.list<IdeaComparison>('idea-comparison').filter(which).map((c) => c.id));
  }
  prepareIdeaAi(ideaId: Id): AiPreview {
    return this.ai().prepareIdea(ideaId);
  }
  /** A point of the comparison goes into the idea as the reader's text, with the rules of its paper. */
  async takeIdeaPoint(ideaId: Id, said: string): Promise<void> {
    this.change(() => {
      const idea = this.getData<Idea>('idea', ideaId);
      const p = this.comparisonsShown().find((c) => c.ideaId === ideaId)?.points.find((x) => x.text === said);
      if (!p) throw new RefusedError('This point is not there any more. Open the discussion again.');
      const text = asWords(p.text);
      if (idea.fields.novelty.split('\n').includes(text)) return;
      const fields = { ...idea.fields, novelty: [idea.fields.novelty.trim(), text].filter(Boolean).join('\n') };
      const { noveltyCheckedAt: _at, ...was } = idea;
      this.put('idea', { ...was, fields, taken: [...(idea.taken ?? []), { text, about: p.about }], updatedAt: this.now(), ...noveltyAfter(idea, { title: idea.title, fields }, undefined, this.now()) });
    });
  }
  async removeIdeaComparison(ideaId: Id): Promise<void> {
    this.change(() => this.dropComparisons((c) => c.ideaId === ideaId));
    this.emptyJournal();
  }
  /** What the database's journal still holds of something erased goes now instead of with the next checkpoint. */
  private emptyJournal(): void {
    this.personal.db.prepare('pragma wal_checkpoint(truncate)').get();
  }

  /** Where a paper is now that was merged into another: what was written about it went there too (review M35-05). */
  private mergedInto(id: Id): Id {
    const merges = this.list<MergeRecord>('merge');
    for (let hops = 0; hops < 20; hops++) {
      const m = merges.find((x) => x.mergeId === id);
      if (!m) break;
      id = m.keepId;
    }
    return id;
  }

  private sharedKeys(): (SharedKey & { same: boolean })[] {
    const [works, kept] = [this.list<Work>('work'), this.list<SharedKeyRecord>('shared-key')];
    return this.memo('sharedKeys', [works, kept], () => sharedNow(works, kept));
  }

  /** Once for a library of 1.0.0-rc.1: what may stand in manuscripts becomes an earlier key, or a question to the person (U-31, U-37). */
  private settleRc1Keys(): void {
    const db = this.personal.db;
    if (!db.prepare("select 1 from meta where key = 'rc1-keys'").get()) return;
    this.change(() => {
      const { aliases, shared } = earlierKeys(this.list<Work>('work'), this.trashedWorks());
      for (const [id, key] of aliases) { const w = this.getData<Work>('work', id); this.putWork({ ...w, keyAliases: [...w.keyAliases, key] }); }
      for (const s of shared) this.put<SharedKeyRecord>('shared-key', { id: uuidv7(), ...s });
      db.prepare("delete from meta where key = 'rc1-keys'").run();
    });
  }

  private mergedPapers(): { from: Id; to: Id }[] {
    const merges = this.list<MergeRecord>('merge');
    return this.memo('mergedPapers', [merges], () => merges.map((m) => ({ from: m.mergeId, to: this.mergedInto(m.mergeId) })));
  }

  /** The other papers and projects whose rules hold for a text of the reader about this paper. */
  private restsOn(workId: Id, taken: readonly TakenWords[] | undefined, ...texts: string[]): Id[] {
    const said = [...this.list<AiFragment>('ai').filter((f) => f.workId === workId && f.about?.length).flatMap(wordsOfModel), ...(taken ?? [])];
    return [...new Set(texts.flatMap((t) => restsOn(t, said)))];
  }

  private readonly method = new OwnMethod(() => this.dataDir);

  /** Which instructions are in use, and what of the person's own file cannot be. */
  aiMethod(): AiMethodState {
    const { own, problems } = this.method.current();
    return { where: this.method.where, own, problems };
  }

  /** Writes the built-in instructions into the person's file to be changed there; one that exists is never touched. */
  aiMethodCopy(): AiMethodState {
    try {
      this.method.copy();
    } catch {
      throw new RefusedError(`The file could not be written: ${this.method.where}. Check that its folder exists and can be written, then try again.`);
    }
    return this.aiMethod();
  }

  /** The reader's rule for one paper, in place of the one its state gives; null goes back to that. */
  async setPaperAiRule(workId: Id, rule: AiPrivacyMode | null): Promise<void> {
    this.change(() => {
      const { aiPolicy: _was, ...w } = this.getData<Work>('work', workId);
      this.putWork(rule === null ? w : { ...w, aiPolicy: rule });
    });
  }

  /** The title of a paper or project and every rule over it: its own, its projects', a group's (ADR 0025, ADR 0051). */
  private aiPaper(id: Id): { title: string; year: number | null; doi?: string; arxiv?: string; rules: AiRule[] } {
      const workId = this.mergedInto(id);
      const p = this.groupPaper(workId);
      if (p) {
        // The state the group gives it now, not the one it had when it was opened here; without one it is not public (review M33-01).
        const now = this.groupsHere?.paperNow(p.groupId, p.memberId, p.workId);
        const state = { status: now?.status ?? 'unknown', ...(now?.statusConfirmed ? { statusConfirmed: now.statusConfirmed } : {}) };
        return { title: now?.title ?? p.title, year: null, rules: [{ context: `paper:${workId}`, mode: now ? paperMode(state) : 'local-only', because: `the state of this paper: ${keptByState(state) ?? 'it is public'}` }, { context: `group:${p.groupId}:${p.workId}`, ...this.groupAi(p) }] };
      }
      const project = this.personal.records.get<Project>(workId);
      if (project?.meta.type === 'project') return { title: project.data.name, year: null, rules: [{ context: `project:${workId}`, mode: project.data.aiPolicy, because: `the project “${project.data.name}”` }] };
      const work = this.getData<Work>('work', workId);
      const projects = this.projectsOfWork().get(workId) ?? new Set<Id>();
      return {
        title: work.title, year: work.year, ...(work.doi ? { doi: work.doi } : {}), ...(work.arxiv ? { arxiv: work.arxiv } : {}),
        rules: [
          { context: `paper:${workId}`, mode: paperMode(work), because: work.aiPolicy ? 'the rule of this paper' : `the state of this paper: ${keptByState(work) ?? 'it is public'}`, ...(awaitsStatus(work) ? { awaits: true as const } : {}) },
          ...this.list<Project>('project').filter((p) => projects.has(p.id)).map((p) => ({ context: `project:${p.id}`, mode: p.aiPolicy, because: `the project “${p.name}”` })),
        ],
      };
  }

  // ------------------------------------------------------------------ serving to an AI application (ADR 0051)

  private servingAt: { root: string; extension?: string } | { refused: string } | null = null;
  private served: Serving | null = null;
  private refusedHandshakes = 0;
  private static readonly SERVING_FILE = 'mcp-serving.json';
  /** The grants kept on this computer, beside the switch and outside `data/`: in no backup, export or restore (ADR 0057). */
  private static readonly GRANTS_FILE = 'ai-grants.json';
  /** Grants for this session only: they end when serving stops or ResearchBase quits. */
  private sessionGrants: AiGrant[] = [];
  private lastServed: { tool: string; at: string; ok: boolean } | null = null;
  /** The key of *Test connection* for this run, kept in memory only (review R5-3-03). */
  private readonly ownTestKey = newToken();

  private servingOn(): boolean {
    const at = this.servingAt;
    if (!at || !('root' in at)) return false;
    try { return (JSON.parse(fs.readFileSync(path.join(at.root, LocalCore.SERVING_FILE), 'utf8')) as { on?: unknown }).on === true; } catch { return false; }
  }

  /** At start: the file of an earlier run is removed before anything listens; serving starts again if it was on. */
  private async openServing(at: { root: string; extension?: string } | { refused: string }): Promise<void> {
    this.servingAt = at;
    if (!('root' in at)) return;
    forgetConnection(at.root);
    // A script written for ChatGPT desktop or Codex by an earlier version is replaced by this version's, so that the
    // applications set up before run the script that matches (review R5-3-11). None is written where none was.
    try { if (fs.existsSync(this.clientScriptPath(at.root))) this.writeClientScript(at.root); } catch (e) { this.log(e); }
    if (this.servingOn()) await this.startServingNow().catch((e: unknown) => this.log(e));
  }

  /** One start at a time, so that two quick switches cannot open two listeners (review R4-M7-14). */
  private starting: Promise<void> | null = null;
  private async startServingNow(): Promise<void> {
    if (this.starting) return this.starting;
    const at = this.servingAt;
    if (!at || !('root' in at) || this.served) return;
    this.starting = (async () => {
      try {
        this.served = await startServing({ root: at.root, host: () => (this.closed || !this.servingOn() ? null : this.serveHost()), failed: () => { this.refusedHandshakes++; }, selfKey: this.ownTestKey });
      } catch (e) {
        // A start that failed leaves the switch off, so that Settings says what is so (review R4-M7-14).
        fs.writeFileSync(path.join(at.root, LocalCore.SERVING_FILE), JSON.stringify({ on: false }), { mode: 0o600 });
        throw e;
      } finally {
        this.starting = null;
      }
      this.publishServing();
    })();
    return this.starting;
  }

  private closeServing(): void {
    const at = this.servingAt;
    if (at && 'root' in at) forgetConnection(at.root);
    const was = this.served;
    void was?.stop();
    this.served = null;
    // Grants for this session end with it (ADR 0057).
    this.sessionGrants = [];
    if (was) this.publishServing();
  }

  /** Only whether serving is on changed: the status bar says so (ADR 0051 §5). */
  private publishServing(): void {
    if (this.closed) return;
    const before = this.getSnapshot();
    const { serving: _was, ...rest } = before;
    this.publish(before, { ...rest, rev: this.rev + 1, ...(this.served ? { serving: true as const } : {}) });
  }

  /** What Settings shows: whether it is on, how many papers may be read and why the others may not (ADR 0051 §5). */
  servingState(): ServingState {
    const at = this.servingAt;
    const host = this.serveHost();
    const mine = host.papers();
    const ids = new Set(mine.map((p) => p.id));
    const allowed = mine.filter((p) => servable(host, p.id, ids)).length;
    const grants = this.grantsNow().length;
    return {
      grants,
      projects: host.projects().filter((p) => p.listed).length,
      lastRequest: this.lastServed,
      grantsFile: at && 'root' in at ? path.join(at.root, LocalCore.GRANTS_FILE) : null,
      grantsProblem: this.grantsProblem(),
      available: !!at && 'root' in at,
      refused: at && 'refused' in at ? at.refused : at ? null : 'Serving is offered only in the desktop application.',
      on: this.servingOn(),
      listening: !!this.served,
      connections: this.served?.connections() ?? 0,
      refusedConnections: this.refusedHandshakes,
      papers: mine.length,
      servable: allowed,
      modeRefuses: modeRefuses(host.mode()) ?? (allowed === 0 && grants === 0 ? NOTHING_SHARED : null),
    };
  }

  /** Turns serving on or off; off removes the connection file and ends every connection at once. */
  async setServing(on: boolean): Promise<ServingState> {
    const at = this.servingAt;
    if (!at || !('root' in at)) throw new UnavailableError(at && 'refused' in at ? at.refused : 'Serving is offered only in the desktop application. Use the desktop application.');
    fs.writeFileSync(path.join(at.root, LocalCore.SERVING_FILE), JSON.stringify({ on }), { mode: 0o600 });
    if (on) await this.startServingNow();
    else this.closeServing();
    return this.servingState();
  }

  /** The desktop extension's file, for Settings to save where the person chooses (ADR 0051 §6). */
  extensionBytes(): Uint8Array {
    const at = this.servingAt;
    const file = at && 'root' in at ? at.extension : undefined;
    if (!file) throw new UnavailableError('The extension comes with the desktop application. Use the desktop application.');
    try { return new Uint8Array(fs.readFileSync(file)); } catch { throw new UnavailableError('The extension is missing from this installation. Install ResearchBase again.'); }
  }

  /** A new pipe and token: an application that had the old ones must read the file again. */
  async serveAgain(): Promise<ServingState> {
    this.closeServing();
    if (this.servingOn()) await this.startServingNow();
    return this.servingState();
  }

  /**
   * What the listener of the pipe asks (ADR 0051 §3): one's own papers only, never a group's; the rules the AI service
   * uses; the text of the newest version, a page at a time, as the reading method allows it.
   */
  serveHost(): ServeHost {
    const own = (id: Id) => (this.groupPaper(id) ? null : this.entries<Work>('work').get(id) ?? null);
    const pagesOf = (map: PageTextMap) => Array.from({ length: map.pageCount }, (_, i) => map.pages.find((p) => p.page === i + 1)?.text ?? '');
    // Read once for each host, that is for each call of a tool (review R4-M7-01).
    let facts: ((id: Id) => ServeFacts) | null = null;
    const grants = this.grantsNow();
    const s = this.settings();
    return {
      mode: () => (s.aiEnabled ? s.aiMode : 'disabled'),
      why: (id) => whyServed((facts ??= this.serveFacts(grants))(id)),
      notes: (id) => this.notesOf(id),
      nothingShared: () => (grants.length === 0 ? NOTHING_SHARED : null),
      // Records of the kind `work` only: a group's paper is a record of its own kind (`group-paper`), never listed here.
      papers: () => this.list<Work>('work').map((w) => ({
        id: w.id, title: w.title, authors: w.authors.map((a) => (a.corporate ? a.family : [a.given, a.family].filter(Boolean).join(' '))), year: w.year, venue: w.venue,
        ...(w.doi ? { doi: w.doi } : {}), ...(w.arxiv ? { arxiv: w.arxiv } : {}), ...(w.abstract ? { abstract: w.abstract } : {}),
      })),
      resolve: (id) => { const to = this.mergedInto(id); return own(to) ? to : null; },
      text: (id) => { const t = this.newestText(id); return t ? { versionId: t.versionId, pages: pagesOf(t.map) } : null; },
      pageAllowed: (id, versionId, page) => {
        const r = this.reader(id).r;
        const map = this.readTextMapOrNull(versionId);
        // Without the text of the version its pages cannot be told apart: allowed outside Pass 2, which allows every
        // page; withheld in Pass 2, where what is not proven read stays hidden (review R5-3-05).
        if (!map) return r.mode !== 'pass2';
        // The one rule of what AI may see (READ-MODE-01 to 05): in Pass 2, only a page whose every part is marked as read.
        const ids = piecesOnPage(map, readingPieces(map, versionId), page).map((p) => p.id);
        return aiRequestAllowed(ids, { aiEnabled: true, mode: r.mode, pieces: r.pieces, showAiHighlights: true }, r.readerId).visible;
      },
      projects: () => {
        const members = this.list<Membership>('membership');
        const on = s.aiEnabled;
        return this.list<Project>('project').map((p) => ({ id: p.id, name: p.name, listed: projectListed(on, s.aiMode, p.aiPolicy, p.id, grants), paperIds: [...new Set(members.filter((m) => m.projectId === p.id).map((m) => m.workId))] }));
      },
      record: (row) => this.recordServed(row),
    };
  }

  // ------------------------------------------------------------------ sharing with AI applications (ADR 0057)

  private grantsPath(): string | null {
    const at = this.servingAt;
    return at && 'root' in at ? path.join(at.root, LocalCore.GRANTS_FILE) : null;
  }
  private grantsKept(): AiGrant[] {
    const file = this.grantsPath();
    if (!file) return [];
    try { return readGrants(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { return []; }
  }
  /** Said when the list of what is shared is there but cannot be read: nothing is then shared (review R5-3-13). */
  private grantsProblem(): string | null {
    const file = this.grantsPath();
    if (!file || !fs.existsSync(file)) return null;
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8')) as { v?: unknown; grants?: unknown };
      if (v?.v === 1 && Array.isArray(v.grants)) return null;
    } catch { /* below */ }
    return 'The list of what is shared on this computer could not be read, so nothing is shared. Share again: the list is then written anew.';
  }
  /** Written whole to a file beside it, then put in its place, so that a crash leaves the old list or the new one. */
  private writeGrants(list: AiGrant[]): void {
    const file = this.grantsPath();
    if (!file) throw new UnavailableError('Sharing with AI applications is offered only in the desktop application. Use the desktop application.');
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ v: 1, grants: list }), { mode: 0o600 });
    fs.renameSync(temp, file);
  }
  /** Every grant in force: kept and for this session. */
  private grantsNow(): AiGrant[] {
    return [...this.grantsKept(), ...this.sessionGrants];
  }

  /** What the one rule needs to know of a paper of one's own, read once for many papers (ADR 0057). */
  private serveFacts(grants: readonly AiGrant[]): (id: Id) => ServeFacts {
    const s = this.settings();
    const works = this.entries<Work>('work');
    const projects = new Map(this.list<Project>('project').map((p) => [p.id, p]));
    const parent = new Map(this.list<Collection>('collection').map((c) => [c.id, c.parentId]));
    const byWork = new Map<Id, Membership[]>();
    for (const m of this.list<Membership>('membership')) byWork.set(m.workId, [...(byWork.get(m.workId) ?? []), m]);
    const chain = (c: Id | null): Id[] => { const out: Id[] = []; for (let at = c, n = 0; at && n < 64; at = parent.get(at) ?? null, n++) out.push(at); return out; };
    // Grants on papers by paper, so that each paper is given its own and the grants on projects and folders only
    // (review R5-3-13: 10,000 papers and 5,000 grants).
    const onPaper = new Map<Id, AiGrant[]>();
    for (const g of grants) if (g.target === 'paper') onPaper.set(g.targetId, [...(onPaper.get(g.targetId) ?? []), g]);
    const wider = grants.filter((g) => g.target !== 'paper');
    return (id) => {
      const w = works.get(id);
      const ms = byWork.get(id) ?? [];
      const inProjects = new Map<Id, Id[]>();
      for (const m of ms) if (projects.has(m.projectId)) inProjects.set(m.projectId, [...(inProjects.get(m.projectId) ?? []), ...chain(m.collectionId)]);
      const quiet = [...inProjects.keys()].map((p) => projects.get(p)!).find((p) => p.searches === 'off');
      return {
        aiOn: s.aiEnabled, mode: s.aiMode,
        paper: {
          id, status: w?.status ?? 'unknown', ...(w?.statusConfirmed ? { statusConfirmed: w.statusConfirmed } : {}), ...(w?.aiPolicy ? { aiPolicy: w.aiPolicy } : {}),
          ...(w ? { importedFrom: w.importedFrom } : {}), group: !w || !!this.groupPaper(id), keptOther: quiet ? `the project “${quiet.name}” keeps its papers out of searches` : null,
        },
        projects: [...inProjects].map(([pid, folders]) => { const p = projects.get(pid)!; return { id: pid, name: p.name, rule: p.aiPolicy, folders: [...new Set(folders)] }; }),
        grants: [...(onPaper.get(id) ?? []), ...wider],
      };
    };
  }

  /** One's own live marks on a paper, for `get_notes`, in the order of the paper. */
  private notesOf(id: Id): ServeNote[] {
    // One's own only: not a mark of anyone else, nor one brought from a group library of Zotero, which its members
    // made (review R5-3-13).
    const me = this.ownerId();
    return this.list<Annotation>('annotation').filter((a) => a.workId === id && !a.removedBy && a.authorId === me && !a.from?.library.startsWith('groups/')).map((a) => ({
      versionId: a.anchor.versionId, page: a.anchor.page, kind: a.own?.name ?? a.category,
      quote: 'quote' in a.anchor ? a.anchor.quote : null, note: a.body,
    })).sort((a, b) => a.page - b.page);
  }

  /** The grants, with the name of what each is on as it is now (Settings › AI applications). */
  aiGrants(): AiGrantView[] {
    const works = this.entries<Work>('work');
    const projects = new Map(this.list<Project>('project').map((p) => [p.id, p.name]));
    const folders = new Map(this.list<Collection>('collection').map((c) => [c.id, c.name]));
    return this.grantsNow().map((g) => ({ ...g, name: (g.target === 'paper' ? works.get(g.targetId)?.title : g.target === 'project' ? projects.get(g.targetId) : folders.get(g.targetId)) ?? null }));
  }

  /**
   * *Share with AI applications…* (ADR 0057, REQ-AI-14): one grant for each paper, project or folder, replacing one
   * on the same thing for as long. The status of a paper is never changed; a paper not confirmed public is shared only
   * with the person's confirmation for the status it has now. Says which papers stay unreadable, and why.
   */
  async shareWithAi(input: ShareWithAi): Promise<ShareResult> {
    if (!this.grantsPath()) throw new UnavailableError('Sharing with AI applications is offered only in the desktop application. Use the desktop application.');
    const works = this.entries<Work>('work');
    const folders = new Map(this.list<Collection>('collection').map((c) => [c.id, c]));
    const projectIds = new Set(this.list<Project>('project').map((p) => p.id));
    const parts = grantParts(input.parts);
    const refused: ShareResult['refused'] = [];
    const made: AiGrant[] = [];
    for (const id of [...new Set(input.ids)]) {
      if (input.target === 'paper') {
        const w = works.get(id);
        if (!w || this.groupPaper(id)) throw new RefusedError('This paper is not in your own library. Choose it again.');
        const confirmed = isPublic(w);
        const saw = input.confirm.find((x) => x.id === id);
        if (!confirmed && !saw) { refused.push({ id, title: w.title, why: 'Its status is not confirmed public, and sharing it was not confirmed.' }); continue; }
        // Confirmed for the status the person saw: one changed meanwhile is not confirmed blind.
        if (!confirmed && saw!.status !== w.status) { refused.push({ id, title: w.title, why: `Its status changed to “${w.status}” while you chose. Share it again to confirm it.` }); continue; }
        made.push({ id: uuidv7(), target: 'paper', targetId: id, parts, until: input.until, madeAt: this.now(), ...(confirmed ? {} : { confirmedFor: w.status }) });
      } else if (input.target === 'project') {
        if (!projectIds.has(id)) throw new RefusedError('This project is not there any more. Choose it again.');
        made.push({ id: uuidv7(), target: 'project', targetId: id, parts, until: input.until, madeAt: this.now() });
      } else {
        const f = folders.get(id);
        if (!f) throw new RefusedError('This folder is not there any more. Choose it again.');
        made.push({ id: uuidv7(), target: 'folder', targetId: id, projectId: f.projectId, parts, until: input.until, madeAt: this.now() });
      }
    }
    const same = (a: AiGrant, b: AiGrant) => a.target === b.target && a.targetId === b.targetId;
    const kept = this.grantsKept().filter((g) => !made.some((m) => m.until === 'revoked' && same(g, m)));
    const keep = [...kept, ...made.filter((m) => m.until === 'revoked')];
    if (keep.length > MOST_GRANTS) throw new RefusedError(`At most ${MOST_GRANTS.toLocaleString('en')} things can be shared on this computer. Remove some with Revoke in Settings › AI applications first; a project or a folder counts once for all its papers.`);
    // AI turned on only when something is shared, and never wider than "local only" (review R5-3-01). First, so that a
    // turn-on that fails leaves nothing shared (review R5-3b-06); under "local only" nothing is served without a grant.
    const s = this.settings();
    const aiTurnedOn = !!input.turnAiOn && made.length > 0 && (!s.aiEnabled || s.aiMode === 'disabled');
    if (aiTurnedOn) await this.updateSettings({ aiEnabled: true, aiMode: 'local-only' });
    if (made.some((m) => m.until === 'revoked')) this.writeGrants(keep);
    this.sessionGrants = [...this.sessionGrants.filter((g) => !made.some((m) => m.until === 'session' && same(g, m))), ...made.filter((m) => m.until === 'session')];
    // What stays unreadable among what was shared, and why: shown at once, on this screen only.
    const why = this.serveFacts(this.grantsNow());
    const touched = input.target === 'paper' ? made.map((m) => m.targetId) : [...works.keys()].filter((w) => made.some((m) => covers(m, w, why(w).projects)));
    for (const w of touched) {
      const r = whyServed(why(w));
      if (!r.served && refused.length < 200) refused.push({ id: w, title: works.get(w)?.title ?? '', why: `${r.refusal ?? ''}${r.action ? ` ${r.action}` : ''}` });
    }
    this.publishServing();
    return { made: made.length, refused, aiTurnedOn };
  }

  /** Ends one grant, or every grant with null. */
  async revokeAiGrant(id: Id | null): Promise<void> {
    if (!this.grantsPath()) throw new UnavailableError('Sharing with AI applications is offered only in the desktop application. Use the desktop application.');
    const kept = this.grantsKept();
    const left = id === null ? [] : kept.filter((g) => g.id !== id);
    if (left.length !== kept.length) this.writeGrants(left);
    this.sessionGrants = id === null ? [] : this.sessionGrants.filter((g) => g.id !== id);
    this.publishServing();
  }

  /** The inspector: the one rule over a paper of one's own, rule by rule, with what to do (ADR 0057). */
  whyServedFor(id: Id): WhyServed {
    const to = this.mergedInto(id);
    if (this.groupPaper(to)) return { served: false, parts: [], lines: [{ source: 'the group', says: 'a group’s paper', effect: 'refuses' }], refusal: 'Papers of groups are not served to AI applications in this version.', action: null, grants: [] };
    this.getData<Work>('work', to);
    return whyServed(this.serveFacts(this.grantsNow())(to));
  }

  /** Every paper an application may read now, and which parts: on this screen only. */
  readableByAi(): ReadableView[] {
    const host = this.serveHost();
    const papers = host.papers();
    const ids = new Set(papers.map((p) => p.id));
    if (host.mode() === 'disabled') return [];
    return papers.flatMap((p) => { if (!ids.has(p.id)) return []; const w = host.why(p.id); return w.served ? [{ id: p.id, title: p.title, parts: w.parts }] : []; }).sort((a, b) => a.title.localeCompare(b.title)).slice(0, 5_000);
  }

  /**
   * For ChatGPT desktop, Codex and any application that starts a local server itself (ADR 0057): the extension's own
   * script, written to `ai-applications/` beside the switch (outside the library), and what to paste. Written again
   * when this version's script differs, so that an update reaches the applications set up before.
   */
  async aiClientSetup(): Promise<AiClientSetup> {
    const at = this.servingAt;
    if (!at || !('root' in at)) throw new UnavailableError(at && 'refused' in at ? at.refused : 'Sharing with AI applications is offered only in the desktop application. Use the desktop application.');
    return setupFor(this.writeClientScript(at.root), at.root);
  }

  private clientScriptPath(root: string): string { return path.join(root, 'ai-applications', 'researchbase-mcp.cjs'); }
  /** The extension's own script, written where ChatGPT desktop and Codex are told to find it, when it differs. */
  private writeClientScript(root: string): string {
    const script = storedEntry(this.extensionBytes(), SCRIPT_IN_EXTENSION);
    if (!script) throw new UnavailableError('The extension of this installation has no script. Install ResearchBase again.');
    const file = this.clientScriptPath(root);
    let same = false;
    try { same = Buffer.from(fs.readFileSync(file)).equals(Buffer.from(script)); } catch { /* not there yet */ }
    if (!same) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, script);
      fs.renameSync(temp, file);
    }
    return file;
  }

  /** *Test connection*: through the pipe as an application would, from this process (plan M1.6). */
  async testServingNow(query: string | null = null): Promise<ServingTest> {
    const at = this.servingAt;
    if (!at || !('root' in at)) return { ok: false, steps: [{ step: 'serving', ok: false, said: at && 'refused' in at ? at.refused : 'Serving is offered only in the desktop application.' }] };
    if (!this.served) return { ok: false, steps: [{ step: 'serving', ok: false, said: 'Sharing with AI applications is turned off. Turn it on above.' }] };
    return testServing(at.root, query?.trim() ? query.trim().slice(0, 300) : null, this.ownTestKey);
  }

  /** One row a day for each tool, paper and reason, with counts only: no query, no title, no text (ADR 0051 §5). */
  private recordServed(row: { tool: string; paperId: Id | null; chars: number; refused?: string }): void {
    const now = this.now();
    this.lastServed = { tool: row.tool, at: now, ok: !row.refused };
    const day = now.slice(0, 10);
    const same = this.list<ServedRow>('served').find((x) => x.day === day && x.tool === row.tool && (x.workId ?? null) === row.paperId && (x.refused ?? null) === (row.refused ?? null));
    const next: ServedRow = same
      ? { ...same, calls: same.calls + 1, chars: same.chars + row.chars, last: now }
      : { id: uuidv7(), day, tool: row.tool, ...(row.paperId ? { workId: row.paperId } : {}), ...(row.refused ? { refused: row.refused } : {}), calls: 1, chars: row.chars, first: now, last: now };
    this.put('served', next);
  }

  /** What was served, newest first, for Settings. */
  servedLog(): ServedView[] {
    const titles = new Map(this.list<Work>('work').map((w) => [w.id, w.title]));
    return [...this.list<ServedRow>('served')].sort((a, b) => b.last.localeCompare(a.last)).slice(0, 500).map((x) => ({ ...x, title: x.workId ? titles.get(x.workId) ?? null : null }));
  }

  private ai(): AiService {
    if (!this.aiHere) throw new UnavailableError('This installation cannot reach a model. Continue by hand.');
    return this.aiHere;
  }

  /**
   * Which model answers, or with `use` which agent looks papers up; with none set for that it is the model in use. A key
   * belongs to the server it was given for: with another server it is forgotten, unless the other one is still there.
   */
  async setAiProvider(p: { kind: 'none' | 'local' | 'lab' | 'cloud'; endpoint: string; model: string; room: number }, use?: 'lookup'): Promise<void> {
    this.ai();
    const s = this.settings();
    const was = (use ? s.lookupAgent : s.aiProvider) ?? DEFAULT_SETTINGS.aiProvider;
    const beside = (use ? s.aiProvider : s.lookupAgent) ?? DEFAULT_SETTINGS.aiProvider;
    const origin = (s: string) => { try { return aiAddress(s).origin; } catch { return null; } };
    let next: AiProviderSettings = DEFAULT_SETTINGS.aiProvider;
    if (p.kind !== 'none') {
      let at;
      try {
        at = aiAddress(p.endpoint);
      } catch (e) {
        throw new RefusedError((e as Error).message);
      }
      const same = [was, beside].some((x) => x.keyKept && origin(x.endpoint) === at.origin);
      const unchanged = was.endpoint === at.base && was.model === p.model.trim();
      next = { kind: p.kind, endpoint: at.base, model: p.model.trim(), room: p.room, label: p.model.trim() ? `${p.model.trim()} at ${at.host}` : at.host, keyKept: same, json: unchanged && was.json === true, pictures: unchanged && was.pictures === true, ...(unchanged && was.searches !== undefined ? { searches: was.searches } : {}) };
    }
    const old = origin(was.endpoint);
    if (old && was.keyKept && old !== origin(next.endpoint) && !(beside.keyKept && origin(beside.endpoint) === old)) await this.aiSecrets((s) => s.delete(aiKeyName(old)));
    this.saveProvider(next, use);
  }

  /** The key for the server set up, or null to forget it. It goes to the operating system's protection and nowhere else. */
  async setAiKey(key: string | null, use?: 'lookup'): Promise<void> {
    const at = this.ai().address(use)?.at;
    if (!at) throw new RefusedError('Set up the model server first.');
    const clean = key?.trim() ?? '';
    if (/[^\x21-\x7e]/.test(clean)) throw new RefusedError('A key has no spaces or special characters. Copy it again.');
    await this.aiSecrets((s) => (clean ? s.set(aiKeyName(at.origin), clean) : s.delete(aiKeyName(at.origin))));
    // Both may be on one server: then it is the same key.
    const s = this.settings();
    const here = (x: AiProviderSettings | null): x is AiProviderSettings => { try { return !!x && aiAddress(x.endpoint).origin === at.origin; } catch { return false; } };
    if (here(s.aiProvider)) this.saveProvider({ ...s.aiProvider, keyKept: clean !== '' });
    if (here(s.lookupAgent)) this.saveProvider({ ...s.lookupAgent, keyKept: clean !== '' }, 'lookup');
  }

  /** Ollama and LM Studio on this computer, and their models; asked only now. */
  async findLocalModels(): Promise<LocalModelServer[]> {
    if (!this.settings().aiEnabled) throw new RefusedError('AI is turned off. Turn it on in Settings › AI and privacy first.');
    return this.ai().findLocal();
  }

  async checkAi(use?: 'lookup'): Promise<AiCheck> {
    const which = () => { const s = this.settings(); return (use && s.lookupAgent) || s.aiProvider; };
    const model = which();
    const r = await this.ai().check(use);
    const now = which();
    if (use) {
      // Nothing is said of an agent while it could not be found out.
      if (r.ok && r.answers && now.endpoint === model.endpoint && now.model === model.model) {
        const { searches: _was, ...rest } = now;
        this.saveProvider({ ...rest, json: r.json, ...(typeof r.searches === 'boolean' ? { searches: r.searches } : {}) }, this.settings().lookupAgent ? 'lookup' : undefined);
      }
      return r;
    }
    const found = r.ok ? { json: r.json, pictures: r.pictures === true } : null;
    if (found && (found.json !== (now.json === true) || found.pictures !== (now.pictures === true)) && now.endpoint === model.endpoint && now.model === model.model) this.saveProvider({ ...now, ...found });
    return r;
  }

  /**
   * The text of a group's file that does not stay here is kept in memory for the papers read last only. It is read
   * again for a request about one that is still open (review M33-07); why it cannot be is said by `prepareAi`.
   */
  async textForAi(workId: Id, versionId: Id): Promise<void> {
    const p = this.groupPaper(workId);
    if (p && !this.textIfThere(workId, versionId)) await this.groupText(p.groupId, p.workId, versionId).catch(() => undefined);
  }

  prepareAi(workId: Id, versionId: Id, request: AiRequest, scope?: ScopeId, notes?: boolean): AiPreview {
    return this.ai().prepare(workId, versionId, request, scope, notes);
  }

  /**
   * What the reader has in their own library for a paper they read (READ-PRIN-02): made anew when something it rests on
   * changed, so what they write about one paper is there for the next at once. Reading on in the paper itself, or
   * marking it, changes nothing: the whole library is not gone through at every pause (review M34-01).
   */
  readerContext(workId: Id, versionId: Id | null): ReaderContext {
    const others = (type: string) => this.list<{ workId: Id }>(type).filter((x) => x.workId !== workId);
    const work = this.groupPaper(workId) ? null : this.getData<Work>('work', workId);
    const on = [
      workId, versionId, versionId && this.textReadAt(workId, versionId), this.settingsRev, this.paperTitle(workId), work?.abstract, ...(work?.tags ?? []),
      ...this.list<Work>('work').filter((w) => w.id !== workId), ...this.list('project'), ...this.list('membership'),
      ...this.list('nugget-link'), ...others('problem'), ...others('nugget'), ...others('note'), ...others('annotation'), ...others('ai'), ...(others('reader') as ReaderState[]).map((r) => this.saidIn(r)),
    ];
    if (!this.lastContext || !sameItems(this.lastContext.on, on)) this.lastContext = { on, value: this.makeContext(workId, versionId) };
    return this.lastContext.value;
  }
  private lastContext: { on: readonly unknown[]; value: ReaderContext } | null = null;
  private readonly saidBy = new WeakMap<ReaderState, string>();
  /** What of a reading state says something for another paper: not how far it was read. */
  private saidIn(r: ReaderState): string {
    let s = this.saidBy.get(r);
    if (s === undefined) this.saidBy.set(r, (s = JSON.stringify([r.workId, KNOWS.includes(r.status), r.mode, r.mode === 'pass2' && r.pieces, r.pass1.fiveCs, r.pass1.background, r.pass3.rebuild, r.taken])));
    return s;
  }
  /** Changes when the text of a version is read, or read again; null while it is not there. */
  private textReadAt(workId: Id, versionId: Id): string | null {
    this.mustBeVersionOf(workId, versionId, 'That version belongs to another paper. Open the paper again.');
    if (this.groupPaper(workId)) return this.textOf(workId, versionId) && 'there';
    return (this.personal.db.prepare('select created_at at from text_map where version_id = ?').get(versionId) as { at: string } | undefined)?.at ?? null;
  }
  private paperTitle(workId: Id): string {
    const p = this.groupPaper(workId);
    return p ? this.groupsHere?.paperNow(p.groupId, p.memberId, p.workId)?.title ?? p.title : this.getData<Work>('work', workId).title;
  }

  /** Papers of groups are no source: what is said of them is not the reader's alone. */
  private makeContext(workId: Id, versionId: Id | null): ReaderContext {
    const work = this.groupPaper(workId) ? null : this.getData<Work>('work', workId);
    const text = versionId ? this.textIfThere(workId, versionId) : null;
    const places = new Map<Id, Id[]>();
    for (const m of this.list<Membership>('membership')) places.set(m.workId, [...(places.get(m.workId) ?? []), m.projectId]);
    const items = new Map<Id, RelatedItem[]>();
    const said = new Map<Id, TakenWords[]>();
    const termRests = new Map<string, Id[]>();
    const rest = (id: Id, term: unknown, on: readonly Id[]) => { const k = `${id} ${String(term)}`; termRests.set(k, [...new Set([...(termRests.get(k) ?? []), ...on])]); };
    for (const f of this.list<AiFragment>('ai')) {
      if (!f.about?.length) continue;
      said.set(f.workId, [...(said.get(f.workId) ?? []), ...wordsOfModel(f)]);
      if (f.kind === 'background') rest(f.workId, f.meta?.bgId, f.about);
    }
    const add = (id: Id, i: RelatedItem, taken: readonly TakenWords[] = []) => {
      if (!i.text.trim()) return;
      const about = [...new Set([...(i.about ?? []), ...restsOn(i.text, [...(said.get(id) ?? []), ...taken])])];
      const l = items.get(id) ?? items.set(id, []).get(id)!;
      l.push(about.length ? { ...i, about } : i);
    };
    for (const n of this.list<Nugget>('nugget')) add(n.workId, { kind: 'nugget', text: n.text, ...(n.quote ? { quote: n.quote } : {}) }, n.taken);
    const titles = new Map<Id, string>([...this.list<Work>('work').map((w): [Id, string] => [w.id, w.title]), ...this.list<Project>('project').map((p): [Id, string] => [p.id, p.name])]);
    const linked = new Set<Id>();
    for (const l of this.list<NuggetLink>('nugget-link')) {
      if (l.workId === workId) linked.add(l.target.id);
      if (l.target.id === workId) linked.add(l.workId);
      const to = titles.get(l.target.id);
      if (to !== undefined) add(l.workId, { kind: 'link', text: `${RELATION[l.relation]} “${to}”${l.remark || l.text ? `: ${l.remark || l.text}` : ''}`, about: [l.target.id, ...(l.remark ? [] : (l.about ?? []))] }, l.taken);
    }
    for (const p of this.list<OpenProblem>('problem')) if (p.workId && p.status !== 'dropped') add(p.workId, { kind: 'problem', text: p.title, ...(p.about?.length ? { about: p.about } : {}) }, p.taken);
    for (const n of this.list<PaperNote>('note')) add(n.workId, { kind: 'note', text: n.body }, n.taken);
    for (const a of this.list<Annotation>('annotation')) {
      const quote = 'quote' in a.anchor ? a.anchor.quote : '';
      add(a.workId, { kind: a.body.trim() ? 'note' : 'highlight', text: a.body.trim() || quote, ...(a.body.trim() && quote ? { quote } : {}), page: a.anchor.page }, a.taken);
    }
    const readers = new Map(this.list<ReaderState>('reader').map((r) => [r.workId, r]));
    for (const r of readers.values()) {
      for (const c of ['category', 'context', 'correctness', 'contributions', 'clarity'] as const) add(r.workId, { kind: 'five-c', text: r.pass1.fiveCs[c].text }, r.taken);
      add(r.workId, { kind: 'rebuild', text: r.pass3.rebuild }, r.taken);
      for (const w of r.taken ?? []) if (w.term && w.about) rest(r.workId, w.term, w.about);
    }
    const candidates: RelatedCandidate[] = [];
    const known: ReaderContext['known'] = [];
    for (const w of this.list<Work>('work')) {
      if (w.id === workId) continue;
      const r = readers.get(w.id);
      const ids = Object.entries(r?.pass1.background ?? {}).filter(([, v]) => v === 'known').map(([id]) => id);
      for (const bgId of ids) known.push({ bgId, workId: w.id, title: w.title });
      // A paper that was neither read nor written about says nothing of what the reader knows.
      if (!items.has(w.id) && !ids.length && !linked.has(w.id) && !KNOWS.includes(r?.status ?? 'unread')) continue;
      // As a model named it, where its words may be seen now; else as the identifier says it (review M34-07).
      const terms = new Map(ids.length ? this.aiHere?.visible(w.id).filter((f) => f.kind === 'background').map((f) => [f.meta?.bgId, String(f.meta?.term)]) : []);
      const named = ids.map((id) => ({ term: terms.get(id) ?? id.replace(/^bg-/, '').replace(/-/g, ' '), about: termRests.get(`${w.id} ${id}`) ?? [] }));
      const bound = named.filter((x) => x.about.length);
      candidates.push({
        workId: w.id, title: w.title, year: w.year, ...(w.doi ? { doi: w.doi } : {}), abstract: w.abstract, tags: w.tags, projects: places.get(w.id) ?? [], ...(linked.has(w.id) ? { linked: true } : {}),
        items: items.get(w.id) ?? [], known: named.map((x) => x.term),
        ...(bound.length ? { termAbout: Object.fromEntries(bound.map((x) => [x.term, x.about])) } : {}),
      });
    }
    const to = { title: this.paperTitle(workId), abstract: work?.abstract ?? '', tags: work?.tags ?? [], projects: places.get(workId) ?? [], text: text?.pages.map((p) => p.text).join('\n') ?? '' };
    return { papers: relatedPapers(to, candidates), known: known.slice(0, 2_000) };
  }

  private textIfThere(workId: Id, versionId: Id): PageTextMap | null {
    this.mustBeVersionOf(workId, versionId, 'That version belongs to another paper. Open the paper again.');
    return this.textOf(workId, versionId);
  }

  /** Where a request would go now, as the core decides it (not as declared), for the assistant's line (review R4-M7-02). */
  aiPlace(): AiPlaceView | null {
    const to = this.ai().address();
    const model = this.settings().aiProvider.model;
    return to && model ? { place: to.place, host: to.at.host, model } : null;
  }

  /** A question about no paper, for the assistant (ADR 0051 §7). */
  prepareAiQuestion(question: string): AiPreview {
    return this.ai().prepareQuestion(question);
  }

  async sendAi(id: Id, confirmed: boolean): Promise<AiResult> {
    return this.ai().send(id, confirmed);
  }

  cancelAi(id: Id): void {
    this.aiHere?.cancel(id);
  }

  /**
   * The reader's decision on a proposal. A text the reader changed keeps what the model had written. A nugget, a link or
   * an open problem that is taken becomes one of the reader's own, and goes again when the decision is taken back.
   */
  async decideFragment(id: Id, decision: AiFragment['decision'], editedText?: string): Promise<void> {
    this.change(() => {
      const f = this.getData<AiFragment>('ai', id);
      const text = editedText?.trim().slice(0, 20_000);
      const next: AiFragment = { ...f, decision, ...(text && text !== f.text ? { text, meta: { ...f.meta, original: String(f.meta?.original ?? f.text) } } : {}) };
      this.put('ai', next);
      if (decision === 'accepted' || decision === 'edited') this.takeOver(next);
      else for (const type of TAKEN_AS) for (const r of this.list<FromModel & { id: Id }>(type)) if (r.fragmentId === id) this.drop(type, r.id);
    });
  }

  /** Makes what was proposed one of the reader's own records, or brings its words up to date. */
  private takeOver(f: AiFragment): void {
    // Whose words they are: the model's, until the reader changed them.
    const from: FromModel = { fragmentId: f.id, ...(f.meta?.original === undefined ? { model: f.model } : {}) };
    const was = <T extends FromModel & { id: Id }>(type: string): T | undefined => this.list<T>(type).find((x) => x.fragmentId === f.id);
    if (f.kind === 'nugget') {
      const { model: _m, ...old } = was<Nugget>('nugget') ?? { id: uuidv7() };
      this.put<Nugget>('nugget', {
        workId: f.workId, kind: f.meta?.nuggetKind === 'method' || f.meta?.nuggetKind === 'idea' ? f.meta.nuggetKind : 'claim', quote: f.quote?.text ?? '', pieceId: f.quote?.pieceId ?? f.pieceIds[0] ?? '',
        ownerId: this.ownerId(), checked: f.checked, ...(f.versionId && f.quote?.at ? { versionId: f.versionId, at: f.quote.at } : {}), ...old, text: f.text, ...from,
      });
    } else if (f.kind === 'link') {
      if (!f.checked) throw new RefusedError('Read both passages first and say that you checked the link.');
      const { model: _m, ...old } = was<NuggetLink>('nugget-link') ?? { id: uuidv7() };
      const target = { kind: f.meta?.targetKind === 'project' ? ('project' as const) : ('work' as const), id: this.mergedInto(String(f.meta?.targetId)) };
      const nuggetId = f.meta?.nuggetId === undefined ? null : String(f.meta.nuggetId);
      this.mayLink(nuggetId, target, f.workId);
      const m = f.meta ?? {};
      this.put<NuggetLink>('nugget-link', {
        ...(nuggetId === null && f.quote ? { here: { text: f.quote.text, ...(f.versionId && f.quote.at ? { at: { versionId: f.versionId, ...f.quote.at } } : {}) } } : {}),
        ...(m.thereVersion === undefined ? {} : { thereAt: { versionId: String(m.thereVersion), page: Number(m.therePage), start: Number(m.thereStart), end: Number(m.thereEnd) } }),
        workId: f.workId, nuggetId, target, relation: f.meta?.relation as NuggetLink['relation'], there: String(f.meta?.there ?? ''), remark: '', ownerId: this.ownerId(), createdAt: this.now(),
        ...(f.about?.length ? { about: f.about } : {}), ...old, text: f.text, ...from,
      });
    } else if (f.kind === 'open-problem') {
      const { model: _m, ...old } = was<OpenProblem>('problem') ?? { id: uuidv7() };
      const nuggetId = String(f.meta?.nuggetId);
      this.put<OpenProblem>('problem', {
        whyItMatters: String(f.meta?.why ?? ''), nuggetId: this.list<Nugget>('nugget').some((n) => n.id === nuggetId) ? nuggetId : null, workId: f.workId, projectId: null, ownerId: this.ownerId(), status: 'open',
        ...(f.about?.length ? { about: f.about } : {}), ...old, title: f.text.slice(0, 300), ...from,
      });
    }
  }

  /** Whether a nugget, or without one the paper itself, can be linked to this; gives the paper. */
  private mayLink(nuggetId: Id | null, target: NuggetLink['target'], ofWork?: Id): Id {
    const n = nuggetId === null ? null : this.personal.records.get<Nugget>(nuggetId);
    if (nuggetId !== null && n?.meta.type !== 'nugget') throw new RefusedError('The nugget of this link is not there any more. Choose another nugget.');
    const workId = n?.data.workId ?? ofWork!;
    if (target.id === workId) throw new RefusedError(n ? 'A nugget belongs to this paper already. Choose another paper.' : 'A paper is not compared with itself. Choose another paper.');
    if (this.personal.records.get(target.id)?.meta.type !== target.kind) throw new RefusedError(target.kind === 'project' ? 'This project is not there any more. Choose another.' : 'This paper is not in your library any more. Choose another.');
    return workId;
  }

  /** Takes away a nugget, a link or an open problem, with what stands on it. */
  private drop(type: TakenAs, id: Id): void {
    if (type === 'problem' && this.getData<OpenProblem>('problem', id).status === 'promoted') throw new RefusedError('This open problem has become a research idea. Delete the idea instead.');
    if (type === 'nugget') {
      for (const l of this.list<NuggetLink>('nugget-link')) if (l.nuggetId === id) this.personal.records.remove(l.id);
      for (const p of this.list<OpenProblem>('problem')) if (p.nuggetId === id) this.put('problem', { ...p, nuggetId: null });
      for (const t of this.list<ComparisonTable>('table')) { const without = withoutNugget(t, id); if (without !== t) this.put('table', without); }
      for (const i of this.list<Idea>('idea')) if (i.nuggetIds?.includes(id)) this.put('idea', { ...i, nuggetIds: i.nuggetIds.filter((n) => n !== id) });
    }
    this.personal.records.remove(id);
  }

  /** The same by hand. A proposal it came from counts as refused, so that it is not made again (READ-PTHR-06). */
  private async dropByHand(type: TakenAs, id: Id): Promise<void> {
    this.change(() => {
      const { fragmentId } = this.getData<FromModel>(type, id);
      this.drop(type, id);
      const f = fragmentId ? this.list<AiFragment>('ai').find((x) => x.id === fragmentId) : undefined;
      if (f) this.put('ai', { ...f, decision: 'rejected' });
    });
  }
  removeNugget(id: Id): Promise<void> { return this.dropByHand('nugget', id); }
  removeLink(id: Id): Promise<void> { return this.dropByHand('nugget-link', id); }
  removeProblem(id: Id): Promise<void> { return this.dropByHand('problem', id); }

  async setFragmentChecked(id: Id, checked: boolean): Promise<void> {
    this.change(() => { this.put('ai', { ...this.getData<AiFragment>('ai', id), checked }); });
  }

  /** Deletes answers from this computer, without a mark that could bring them back: nobody else has them. */
  async removeFragments(ids: Id[]): Promise<void> {
    this.change(() => {
      const these = [...new Set(ids)];
      for (const id of these) {
        const f = this.getData<AiFragment>('ai', id);
        // What the reader took over from it into a note on a group's paper goes when their access ends (review M33-02).
        // And what rests on notes about other papers stays under their rules (review M35-01).
        const keep = this.groupPaper(f.workId) ? (x: { type: string; data: unknown }) => remembering(x, f) ?? rememberingRests(x, f) : f.about?.length ? (x: { type: string; data: unknown }) => rememberingRests(x, f) : null;
        if (keep) for (const type of ['annotation', 'reader', 'note', ...TAKEN_AS]) {
          for (const [recordId, data] of this.entries<{ workId: Id }>(type)) {
            const next = data.workId === f.workId ? keep({ type, data }) : null;
            if (next) this.personal.records.put(type, next as { workId: Id }, { id: recordId, ownerId: this.ownerId() });
          }
        }
      }
      this.personal.records.erase(these);
    });
    // What the journal still holds of them goes now instead of with the next checkpoint.
    this.personal.db.prepare('pragma wal_checkpoint(truncate)').get();
  }

  private aiSecrets(f: (s: SecretStore) => Promise<void>): Promise<void> {
    return f(this.ai().secrets).catch(() => { throw new RefusedError(`The key could not be stored on this computer. Try again; if it fails again, ${protectionAnew()}.`); });
  }

  private saveProvider(p: AiProviderSettings, use?: 'lookup'): void {
    const next = use ? { lookupAgent: p.kind === 'none' ? null : p } : { aiProvider: p };
    this.change(() => this.writeSettings({ ...(LocalCore.readSetting<Partial<AppSettings>>(this.app, 'settings') ?? {}), ...next }));
  }

  async setDisplayName(name: string): Promise<void> {
    const clean = name.trim().slice(0, 80);
    if (!clean) throw new RefusedError('A name is required. Enter one.');
    this.change(() => {
      this.identity.name = clean;
      LocalCore.writeSetting(this.app, 'identity', this.identity);
    });
  }

  async completeOnboarding(choice: 'local' | 'join' | 'create' | 'zotero' | 'microsoft' | 'server'): Promise<void> {
    // Zotero is read on this computer when importing (D-55): choosing it is local use, then the import (review M10-05).
    if (choice === 'zotero' && !this.zoteroApi) throw new UnavailableError('This installation cannot reach Zotero. Continue locally, and import a BibTeX or RIS file exported from Zotero.');
    if (choice !== 'local' && choice !== 'zotero' && choice !== 'microsoft' && !this.groupsHere) throw new UnavailableError('This installation cannot reach a group’s server. Continue locally.');
    if (choice === 'microsoft' && !this.cloudHere) throw new UnavailableError('This installation cannot reach Microsoft, and nothing needs it. Continue locally.');
    await this.updateSettings({ onboarded: true });
  }

  dismissNotice(id: Id): void {
    this.change(() => { this.notices = this.notices.filter((n) => n.id !== id); });
  }

  // ------------------------------------------------------------------ library

  private ownerId(): Id {
    return this.identity.memberId;
  }

  private put<T extends { id: Id }>(type: string, data: T, visibility: Visibility = 'private'): T {
    this.personal.records.put(type, data, { id: data.id, ownerId: this.ownerId(), visibility });
    return data;
  }

  private getData<T>(type: string, id: Id): T {
    const r = this.personal.records.get<T>(id);
    if (!r || r.meta.type !== type) throw new RefusedError(`Unknown ${type}. It may have been deleted. Open the list again.`);
    return r.data;
  }

  private requireWorkspace(workspaceId: Id): void {
    if (workspaceId !== this.personal.workspace.id) throw new UnavailableError('Group workspaces are not available in this version. Choose your personal library.');
  }

  async createProject(input: { workspaceId: Id; name: string; description: string; visibility: Visibility; parentProjectId?: Id | null }): Promise<Id> {
    this.requireWorkspace(input.workspaceId);
    // As updateProject: refused, not silently made private (review M1-16).
    if (input.visibility !== 'private') throw new UnavailableError('Personal projects are private; sharing needs a group workspace. Join a group under Sync and storage first.');
    return this.change(() => {
      const count = this.personal.records.count('project');
      const project: Project = {
        id: uuidv7(), workspaceId: input.workspaceId, name: input.name.trim().slice(0, 200) || 'Untitled project', description: input.description.slice(0, 5000), goal: '',
        ownerId: this.ownerId(), visibility: 'private', selectedMemberIds: [], roleOverrides: {}, aiPolicy: 'cloud-confirm', onlineOnly: false,
        createdAt: this.now(), color: PROJECT_COLORS[count % PROJECT_COLORS.length]!,
      };
      this.put('project', project);
      this.put('collection', { id: uuidv7(), projectId: project.id, parentId: null, name: 'Papers', restrictedTo: null } satisfies Collection);
      this.act('project-created', { kind: 'project', id: project.id }, project.id);
      return project.id;
    });
  }

  async updateProject(projectId: Id, patch: Partial<Pick<Project, 'name' | 'description' | 'goal' | 'visibility' | 'selectedMemberIds' | 'aiPolicy' | 'onlineOnly' | 'searches'>>): Promise<void> {
    if (patch.visibility && patch.visibility !== 'private') throw new UnavailableError('Personal projects are private; sharing needs a group workspace. Join a group under Sync and storage first.');
    this.change(() => {
      const p = this.getData<Project>('project', projectId);
      const next: Project = { ...p };
      if (patch.name !== undefined) next.name = patch.name.trim().slice(0, 200) || p.name;
      if (patch.description !== undefined) next.description = patch.description.slice(0, 5000);
      if (patch.goal !== undefined) next.goal = patch.goal.slice(0, 5000);
      if (patch.aiPolicy !== undefined) next.aiPolicy = patch.aiPolicy;
      if (patch.searches !== undefined) next.searches = patch.searches;
      this.put('project', next);
    });
  }

  async createCollection(projectId: Id, parentId: Id | null, name: string): Promise<Id> {
    return this.change(() => {
      this.getData<Project>('project', projectId);
      if (parentId) {
        const parent = this.getData<Collection>('collection', parentId);
        if (parent.projectId !== projectId) throw new RefusedError('The parent folder belongs to another project. Choose a folder of this project.');
      }
      return this.put('collection', { id: uuidv7(), projectId, parentId, name: name.trim().slice(0, 200) || 'New folder', restrictedTo: null } satisfies Collection).id;
    });
  }

  async renameCollection(collectionId: Id, name: string): Promise<void> {
    const n = folderName(name);
    if (!n) throw new RefusedError('Name the folder.');
    this.change(() => { this.put('collection', { ...this.getData<Collection>('collection', collectionId), name: n }); });
  }

  async moveCollection(collectionId: Id, parentId: Id | null): Promise<void> {
    this.change(() => {
      const c = this.getData<Collection>('collection', collectionId);
      const problem = folderMoveProblem(this.list<Collection>('collection'), collectionId, parentId);
      if (problem) throw new RefusedError(problem);
      if (c.parentId !== parentId) this.put('collection', { ...c, parentId });
    });
  }

  /** Deletes a folder and those below it; their papers stay in the project, filed in the folder above (TC-LIB-02). */
  async deleteCollection(collectionId: Id): Promise<void> {
    this.change(() => {
      this.getData<Collection>('collection', collectionId);
      const plan = planFolderDelete(this.list<Collection>('collection'), this.memberships(), collectionId);
      for (const { recordId, m } of plan.move) this.personal.records.put('membership', m, { id: recordId, ownerId: this.ownerId() });
      for (const id of plan.drop) this.personal.records.remove(id);
      for (const id of plan.removeFolders) this.personal.records.remove(id);
    });
  }

  /** Deletes a project and its folders; its papers stay in the library, and its ideas and problems lose the link. */
  async deleteProject(projectId: Id): Promise<void> {
    this.change(() => {
      this.getData<Project>('project', projectId);
      for (const { recordId, m } of this.memberships()) if (m.projectId === projectId) this.personal.records.remove(recordId);
      for (const c of this.list<Collection>('collection')) if (c.projectId === projectId) this.personal.records.remove(c.id);
      for (const i of this.list<Idea>('idea')) if (i.projectId === projectId) this.put('idea', { ...i, projectId: null });
      for (const t of this.list<ComparisonTable>('table')) if (t.projectId === projectId) this.put('table', { ...t, projectId: null });
      for (const o of this.list<OpenProblem>('problem')) if (o.projectId === projectId) this.put('problem', { ...o, projectId: null });
      for (const l of this.list<NuggetLink>('nugget-link')) if (l.target.id === projectId) this.personal.records.remove(l.id);
      this.personal.records.remove(projectId);
    });
  }

  /** Saves a search as a dynamic collection of this person's (REQ-WS-05). */
  async saveSearch(input: { name: string; filter: unknown }): Promise<Id> {
    const checked = checkSavedSearch(input);
    if (!checked.ok) throw new RefusedError(checked.reason);
    return this.change(() => {
      if (this.personal.records.count('saved-search') >= 200) throw new RefusedError('At most 200 saved searches. Delete one first.');
      return this.put('saved-search', { id: uuidv7(), ownerId: this.ownerId(), name: checked.name, filter: checked.filter, createdAt: this.now() } satisfies SavedSearch).id;
    });
  }

  async deleteSavedSearch(id: Id): Promise<void> {
    this.change(() => {
      this.getData<SavedSearch>('saved-search', id);
      this.personal.records.remove(id);
    });
  }

  private memberships(): { recordId: Id; m: Membership }[] {
    return [...this.entries<Membership>('membership')].map(([recordId, m]) => ({ recordId, m }));
  }

  async addToProject(workIds: Id[], projectId: Id, collectionId: Id | null): Promise<void> {
    this.change(() => {
      this.getData<Project>('project', projectId);
      if (collectionId && this.getData<Collection>('collection', collectionId).projectId !== projectId) throw new RefusedError('That folder belongs to another project. Choose a folder of this project.');
      const existing = new Set(this.memberships().map(({ m }) => `${m.workId}|${m.projectId}|${m.collectionId ?? ''}`));
      for (const workId of new Set(workIds)) {
        this.getData<Work>('work', workId);
        const key = `${workId}|${projectId}|${collectionId ?? ''}`;
        if (existing.has(key)) continue;
        existing.add(key);
        const m: Membership = { workId, projectId, collectionId, addedBy: this.ownerId(), addedAt: this.now() };
        this.personal.records.put('membership', m, { ownerId: this.ownerId() });
        this.act('added-to-project', { kind: 'work', id: workId }, projectId);
      }
    });
  }

  /**
   * Takes papers out of a project, or out of one folder with those below it: then they stay in the project, whose own
   * place they get where they have no other (U-15). Nothing is deleted.
   */
  async removeFromCollection(workIds: Id[], projectId: Id, collectionId: Id | null = null): Promise<void> {
    this.change(() => {
      this.getData<Project>('project', projectId);
      const ids = new Set(workIds);
      const here = this.memberships().filter(({ m }) => ids.has(m.workId) && m.projectId === projectId);
      if (collectionId === null) {
        for (const { recordId } of here) this.personal.records.remove(recordId);
        return;
      }
      if (this.getData<Collection>('collection', collectionId).projectId !== projectId) throw new RefusedError('That folder belongs to another project. Choose a folder of this project.');
      const folders = folderAndBelow(this.list<Collection>('collection'), collectionId);
      for (const workId of ids) {
        const places = here.filter(({ m }) => m.workId === workId);
        const out = places.filter(({ m }) => m.collectionId !== null && folders.has(m.collectionId));
        if (!out.length) continue;
        for (const { recordId } of out) this.personal.records.remove(recordId);
        if (out.length === places.length) this.personal.records.put('membership', { workId, projectId, collectionId: null, addedBy: this.ownerId(), addedAt: out[0]!.m.addedAt } satisfies Membership, { ownerId: this.ownerId() });
      }
    });
  }

  async setTags(workIds: Id[], tagNames: string[]): Promise<void> {
    this.change(() => {
      const tags = [...this.list<Tag>('tag')];
      const ids = tagNames.map((n) => n.trim().slice(0, 100)).filter(Boolean).map((name) => {
        let t = tags.find((x) => x.name.toLowerCase() === name.toLowerCase());
        if (!t) { t = this.put('tag', { id: uuidv7(), name }); tags.push(t); }
        return t.id;
      });
      for (const workId of workIds) {
        const w = this.getData<Work>('work', workId);
        this.putWork({ ...w, tags: [...new Set([...w.tags, ...ids])] });
      }
    });
  }

  /** Reader record identifiers by paper, from the cache; built once per command that touches many papers (review M2-02). */
  private readerIndex(): Map<Id, Id> {
    const idx = new Map<Id, Id>();
    for (const [recordId, r] of this.entries<ReaderState>('reader')) idx.set(r.workId, recordId);
    return idx;
  }

  private reader(workId: Id, idx: Map<Id, Id> = this.readerIndex()): { recordId: Id | null; r: ReaderState } {
    const recordId = idx.get(workId);
    const r = recordId ? this.entries<ReaderState>('reader').get(recordId) : undefined;
    return recordId && r ? { recordId, r } : { recordId: null, r: emptyReader(this.ownerId(), workId, this.now()) };
  }

  private updateReader(workId: Id, fn: (r: ReaderState) => ReaderState, idx: Map<Id, Id> = this.readerIndex()): void {
    this.mustBePaper(workId);
    const { recordId, r } = this.reader(workId, idx);
    const at = this.now();
    const next = { ...withHistory(r, fn(structuredClone(r)), at, (t) => new Date(t).toDateString()), updatedAt: at };
    const saved = this.personal.records.put('reader', next, { ...(recordId ? { id: recordId } : {}), ownerId: this.ownerId() });
    idx.set(workId, saved.meta.id);
  }

  async setReadingStatus(workIds: Id[], status: ReaderState['status']): Promise<void> {
    this.change(() => {
      const idx = this.readerIndex();
      for (const w of new Set(workIds)) {
        this.updateReader(w, (r) => ({ ...r, status }), idx);
        this.act('reading-status', { kind: 'work', id: w }, null, READING_STATUS_LABEL[status] ?? status);
      }
    });
  }

  /** Writes a work and its search index in the same transaction. */
  private putWork(work: Work): void {
    this.put('work', work);
    // The full text is written when the extractor has read the PDF (reindexFulltext) and kept across edits; the row
    // is found through its mapping, never by a condition on work_id (review M3-01).
    this.personal.search.put(work.id, indexedFields(work));
  }

  private reindexFulltext(workId: Id): void {
    const texts = this.list<WorkVersion>('version')
      .filter((v) => v.workId === workId)
      .map((v) => this.readTextMapOrNull(v.id))
      .filter((m): m is PageTextMap => m !== null)
      .map(documentText);
    this.personal.search.setFulltext(workId, indexable(texts.join('\f')));
  }

  /**
   * Saves bibliographic details. Saving any of them clears the review marker of an import, and a work without a key then
   * gets one proposed from the reviewed details (keys are never regenerated once set, P1-7), but none without an author
   * (U-31). The status is the person's own word from then on; it says nothing about the other details (U-24).
   */
  async updateWork(workId: Id, patch: WorkPatch): Promise<void> {
    this.change(() => this.editWork(workId, patch));
  }

  async saveDetails(changes: { workId: Id; patch: WorkPatch }[]): Promise<void> {
    this.change(() => {
      for (const { workId, patch } of changes) {
        try { this.editWork(workId, patch); } catch (e) {
          if (!(e instanceof RefusedError) || changes.length === 1) throw e;
          throw new RefusedError(`“${(this.personal.records.get<Work>(workId)?.data.title ?? 'A paper').slice(0, 60)}”: ${e.message} Nothing was saved.`);
        }
      }
    });
  }

  private editWork(workId: Id, patch: WorkPatch): void {
    {
      const w = this.getData<Work>('work', workId);
      const edited = applyWorkPatch(w, patch, this.now());
      if (!edited.ok) throw new RefusedError(edited.problem);
      // What the person saves is theirs: the fields they changed are marked as such (Run 4 W1, provenance).
      const next: Work = noteSources(w, edited.work, 'person');
      if (patch.citationKey !== undefined && keyMark(next.citationKey) !== keyMark(w.citationKey)) this.mustBeFreeKey(next.citationKey, workId);
      const bibliographic = (Object.keys(patch) as (keyof WorkPatch)[]).some((k) => k !== 'citationKey' && k !== 'status' && patch[k] !== undefined);
      if (bibliographic) {
        delete next.metadataReview;
        if (!next.citationKey && namesOf(next).length) {
          next.citationKey = this.uniqueKey(proposeKey(next), workId);
          next.keyAliases = next.keyAliases.filter((k) => keyMark(k) !== keyMark(next.citationKey));
          next.keySource = 'researchbase';
        }
      }
      this.putWork(next);
    }
  }

  async removeTag(workIds: Id[], tagId: Id): Promise<void> {
    this.change(() => {
      for (const id of new Set(workIds)) {
        const w = this.getData<Work>('work', id);
        if (w.tags.includes(tagId)) this.putWork({ ...w, tags: w.tags.filter((t) => t !== tagId) });
      }
    });
  }

  async renameTag(tagId: Id, name: string): Promise<void> {
    const n = name.trim();
    if (!n) throw new RefusedError('Give the tag a name.');
    this.change(() => {
      const t = this.getData<Tag>('tag', tagId);
      const same = this.list<Tag>('tag').find((x) => x.id !== tagId && x.name.toLowerCase() === n.toLowerCase());
      if (!same) { this.put('tag', { ...t, name: n }); return; }
      this.retag(tagId, same.id);
      this.personal.records.remove(tagId);
    });
  }

  async deleteTag(tagId: Id): Promise<void> {
    this.change(() => {
      this.getData<Tag>('tag', tagId);
      this.retag(tagId, null);
      this.personal.records.remove(tagId);
    });
  }

  /** Every paper and saved search that has the tag, also papers in Trash, which may come back. */
  private retag(tagId: Id, to: Id | null): void {
    const swap = (tags: readonly Id[]) => [...new Set(tags.flatMap((t) => (t !== tagId ? [t] : to ? [to] : [])))];
    for (const w of [...this.list<Work>('work')]) if (w.tags.includes(tagId)) this.putWork({ ...w, tags: swap(w.tags) });
    for (const r of this.personal.records.list<Work>('work', { onlyDeleted: true })) if (r.data.tags.includes(tagId)) this.personal.records.put('work', { ...r.data, tags: swap(r.data.tags) }, { id: r.meta.id, ownerId: r.meta.ownerId, visibility: r.meta.visibility, keepDeleted: true });
    for (const s of [...this.list<SavedSearch>('saved-search')]) if (s.filter.tagId === tagId) this.put('saved-search', { ...s, filter: { ...s.filter, tagId: to ?? '' } });
  }

  /** Says of several papers what they are; null confirms the status each has, and leaves those without one (U-24). */
  async setPublicationStatus(workIds: Id[], status: PublicationStatus | null): Promise<void> {
    this.change(() => {
      for (const id of new Set(workIds)) {
        const w = this.getData<Work>('work', id);
        const said = status ?? w.status;
        if (status === null && (said === 'unknown' || isConfirmed(w))) continue;
        const r = applyWorkPatch(w, { status: said }, this.now());
        if (r.ok) this.putWork(r.work);
      }
    });
  }

  async persistProposedKeys(keys: Record<Id, string>): Promise<void> {
    this.change(() => {
      // Compared with every paper, not only with those of one export (U-37); read once, as a whole library may come.
      const taken = takenKeys([...this.list<Work>('work'), ...this.trashedWorks()]);
      for (const [id, key] of Object.entries(keys)) {
        const w = this.getData<Work>('work', id);
        if (w.citationKey) continue;
        const own = new Set(w.keyAliases.map(keyMark));
        const citationKey = freeKey(key, { has: (k) => taken.has(k) && !own.has(k) });
        taken.add(keyMark(citationKey));
        this.putWork({ ...w, citationKey, keyAliases: w.keyAliases.filter((k) => keyMark(k) !== keyMark(citationKey)), keySource: 'researchbase' });
      }
    });
  }

  async settleSharedKey(key: string, workId: Id | null): Promise<void> {
    this.change(() => {
      const is = (k: string) => keyMark(k) === keyMark(key);
      const s = this.sharedKeys().find((x) => is(x.key));
      if (!s) throw new RefusedError('That key was decided already. Open the list again.');
      if (workId !== null && !s.workIds.includes(workId)) throw new RefusedError('Choose one of the papers shown with this key.');
      if (workId === null && s.same) throw new RefusedError('Several papers store this key. Choose the one that keeps it.');
      if (workId !== null) {
        const works = s.workIds.map((id) => this.getData<Work>('work', id));
        const taken = takenKeys([...this.list<Work>('work'), ...this.trashedWorks()]);
        for (const w of works) {
          if (w.id === workId) {
            if (!is(w.citationKey) && !w.keyAliases.some(is)) this.putWork({ ...w, keyAliases: [...w.keyAliases, s.key] });
            continue;
          }
          const keyAliases = w.keyAliases.filter((k) => !is(k));
          if (is(w.citationKey)) {
            // With a letter after it, as 1.0.0-rc.1 wrote the second of two into one export.
            const citationKey = freeKey(s.key, taken);
            taken.add(keyMark(citationKey));
            this.putWork({ ...w, citationKey, keyAliases, keySource: 'researchbase' });
          } else if (keyAliases.length !== w.keyAliases.length) this.putWork({ ...w, keyAliases });
        }
      }
      for (const r of [...this.list<SharedKeyRecord>('shared-key')]) if (is(r.key)) this.personal.records.remove(r.id);
    });
  }

  async trashWorks(workIds: Id[]): Promise<void> {
    this.change(() => {
      let n = 0;
      for (const id of workIds) {
        if (this.personal.records.get(id)?.meta.type !== 'work' || !this.personal.records.remove(id)) continue;
        this.act('moved-to-trash', { kind: 'work', id });
        // The search index keeps the row; searches skip papers in Trash (rankedRows). Deleting a row makes FTS5
        // tokenize its stored text again: 200 papers took 0.7 to 0.9 s at 10,000 papers (review M3-01).
        n++;
      }
      if (n) this.notify('info', `Moved ${n} paper${n > 1 ? 's' : ''} to Trash. Restore them from Library › Trash.`, { undo: { trashed: [...new Set(workIds)] } });
    });
  }

  trashedWorks(): Work[] {
    // Only the deleted rows are read (record_by_type covers type and deleted_at): Trash stays cheap in a large library.
    return this.personal.records.list<Work>('work', { onlyDeleted: true }).map((r) => r.data);
  }

  restoreFromTrash(workId: Id): Promise<void> {
    return this.restoreWorks([workId]);
  }

  async restoreWorks(workIds: Id[]): Promise<void> {
    this.change(() => {
      let separated = 0;
      // A paper that others were merged into comes first, whatever the order asked: their merges were made into it as it was.
      const merges = new Map(this.list<MergeRecord>('merge').map((m) => [m.mergeId, m.keepId]));
      const depth = (id: Id): number => { let n = 0; for (let x = merges.get(id); x && n < 1000; x = merges.get(x)) n++; return n; };
      const ids = [...new Set(workIds)].map((id) => ({ id, at: depth(id) })).sort((a, b) => a.at - b.at).map((x) => x.id);
      for (const id of ids) if (this.restoreOne(id)) separated++;
      const many = ids.length > 1;
      if (separated) this.notify('success', `Restored ${many ? `${ids.length} papers ` : ''}from Trash${many ? `, ${separated} of them` : ' and'} separated again from the paper they were merged into: files, notes and reading state are back.`);
      else this.notify('success', `Restored ${many ? `${ids.length} papers ` : ''}from Trash.`);
    });
  }

  /** True where a merge was undone with it. */
  private restoreOne(workId: Id): boolean {
    const merge = this.list<MergeRecord>('merge').find((m) => m.mergeId === workId);
    if (this.personal.records.get(workId, { includeDeleted: true })?.meta.type !== 'work' || !this.personal.records.restore(workId)) throw new RefusedError('That paper is not in Trash. Look for it in the Library.');
    this.act('restored', { kind: 'work', id: workId });
    if (merge) this.undoMerge(merge);
    this.putWork(this.getData<Work>('work', workId));
    this.reindexFulltext(workId);
    if (merge && this.personal.records.get(merge.keepId)) this.reindexFulltext(merge.keepId);
    return !!merge;
  }

  private erasure(workIds: readonly Id[]): Erasure {
    const trashed = new Set(this.trashedWorks().map((w) => w.id));
    // Deleted records too: they are content that is still on the disk.
    const parts = this.personal.db.prepare("select id, type, json_extract(data, '$.workId') workId from record where json_extract(data, '$.workId') is not null").all() as { id: Id; type: string; workId: Id }[];
    const versions = this.personal.records.list<WorkVersion>('version', { includeDeleted: true }).map(({ data }) => ({ id: data.id, workId: data.workId, fileHash: data.fileHash }));
    const links = this.personal.records.list<NuggetLink>('nugget-link', { includeDeleted: true }).map(({ data }) => ({ id: data.id, workId: data.workId, targetId: data.target.id }));
    return planErasure({ ids: workIds, trashed, parts: parts.filter((p) => p.type !== 'version'), versions, merges: this.list<MergeRecord>('merge'), links });
  }

  private longInTrash(days: number): Id[] {
    const before = new Date(Date.parse(this.now()) - days * 86_400_000).toISOString();
    return this.personal.records.list<Work>('work', { onlyDeleted: true }).filter((r) => r.meta.deletedAt! < before).map((r) => r.meta.id);
  }

  async previewTrashPeriod(days: number): Promise<{ papers: number; merged: number }> {
    const p = this.erasure(this.longInTrash(days));
    return { papers: p.works.length, merged: p.merged.length };
  }

  /** What would be deleted for good, for the question before it (U-14). */
  async previewErasure(workIds: Id[]): Promise<ErasurePreview> {
    const p = this.erasure(workIds);
    const bytes = p.files.reduce((n, h) => n + (this.personal.files.info(h)?.size ?? 0), 0);
    return { papers: p.works.length, notes: p.notes, nuggets: p.nuggets, problems: p.problems, files: p.files.length, megabytes: bytes / 1_000_000, merged: p.merged.length, along: p.along.length };
  }

  /**
   * Deletes papers in Trash for good (U-14): their records, text, search entries and the files no other paper uses. What
   * the person wrote elsewhere stays, without the paper. Backups and replaced libraries are not touched.
   */
  async eraseWorks(workIds: Id[]): Promise<void> {
    this.eraseRecords(workIds);
    await this.finishErasure();
  }

  private eraseRecords(workIds: readonly Id[], why = ''): void {
    const p = this.erasure(workIds);
    if (!p.works.length) throw new RefusedError('These papers are not in Trash any more. Look for them in the Library.');
    const gone = new Set(p.works);
    const { db } = this.personal;
    this.change(() => {
      // Only the key at the source, so that an import can say what was deleted here instead of bringing it back.
      for (const l of this.personal.records.list<StoredSourceLink>('zotero-link', { includeDeleted: true }).map((r) => r.data)) {
        if (gone.has(l.workId)) this.put<ErasedSource>('zotero-erased', { id: uuidv7(), library: l.library, itemKey: l.itemKey, at: this.now() });
      }
      this.dropComparisons((c) => c.points.some((x) => gone.has(x.workId)));
      // An idea is the person's own and stays, without what it named of these papers.
      const going = new Set(p.records);
      for (const i of [...this.list<Idea>('idea')]) {
        const problem = !!i.fromProblemId && going.has(i.fromProblemId);
        if (!problem && !i.linkedWorkIds.some((id) => gone.has(id)) && !i.nuggetIds?.some((id) => going.has(id))) continue;
        const next: Idea = { ...i, linkedWorkIds: i.linkedWorkIds.filter((id) => !gone.has(id)), ...(i.nuggetIds ? { nuggetIds: i.nuggetIds.filter((id) => !going.has(id)) } : {}) };
        if (problem) next.fromProblemId = null;
        this.put('idea', next);
      }
      for (const t of [...this.list<ComparisonTable>('table')]) if (t.workIds.some((id) => gone.has(id))) this.put('table', withoutRows(t, gone));
      for (const s of [...this.list<SharedKeyRecord>('shared-key')]) if (s.workIds.every((id) => gone.has(id))) this.personal.records.erase([s.id]);
      const ids = JSON.stringify(p.records);
      db.prepare('delete from text_map where version_id in (select value from json_each(?))').run(ids);
      for (const id of p.works) this.personal.search.remove(id);
      this.zoteroReportsHere.forget(p.works);
      db.prepare("delete from meta where key in (select 'found-online:' || value from json_each(?))").run(JSON.stringify(p.works));
      this.completionHere?.erased(p.works);
      this.personal.records.erase(p.records);
      // Named first: should this stop before the files are gone, the next start finishes it.
      db.prepare("insert into meta(key, value) values ('erase-files', ?) on conflict(key) do update set value = (select json_group_array(value) from (select value from json_each(meta.value) union select value from json_each(excluded.value)))").run(JSON.stringify(p.files));
      this.notify('info', `Deleted ${p.works.length} paper${p.works.length === 1 ? '' : 's'} for good${why && `, ${why}`}. Backups made before still hold ${p.works.length === 1 ? 'it' : 'them'}.`);
    });
  }

  /** Files that an import copied, where the program ended before it wrote their papers (M52-06). */
  private dropUnfinishedCopies(): void {
    const { db, files } = this.personal;
    const row = db.prepare("select value from meta where key = 'copied-files'").get() as { value: string } | undefined;
    if (!row) return;
    const used = new Set(this.personal.records.list<WorkVersion>('version', { includeDeleted: true }).map((v) => v.data.fileHash));
    for (const h of JSON.parse(row.value) as string[]) if (!used.has(h)) try { files.discard(h); } catch (e) { this.log(e); }
    db.prepare("delete from meta where key = 'copied-files'").run();
  }

  /**
   * Files that a deletion for good left to remove, and what the search index and the journal still hold of it. The index
   * is written again in steps, so that the core answers meanwhile: in one piece it took 4.6 s with 10,000 papers.
   */
  private async finishErasure(): Promise<void> {
    const { db, files } = this.personal;
    const row = db.prepare("select value from meta where key = 'erase-files'").get() as { value: string } | undefined;
    if (!row) return;
    const used = new Set(this.personal.records.list<WorkVersion>('version', { includeDeleted: true }).map((v) => v.data.fileHash));
    const left = (JSON.parse(row.value) as string[]).filter((h) => {
      // Imported again meanwhile: it is wanted.
      if (used.has(h)) return false;
      try { return !files.discard(h); } catch (e) { this.log(e); return true; }
    });
    db.prepare("update meta set value = ? where key = 'erase-files'").run(JSON.stringify(left));
    const written = () => (db.prepare('select total_changes() n').get() as { n: number }).n;
    for (const index of ['work_fts', 'note_fts']) {
      // The words of a deleted row stay in the index until its parts are merged; the first step, negative, takes all of them.
      for (let pages = -ERASE_PAGES; ; pages = ERASE_PAGES) {
        if (this.closed) return;
        const before = written();
        db.prepare(`insert into ${index}(${index}, rank) values ('merge', ?)`).run(pages);
        if (written() - before < 2) break;
        await new Promise<void>((ok) => { setImmediate(ok); });
      }
    }
    if (this.closed) return;
    // Another deletion may have named files since.
    db.prepare("delete from meta where key = 'erase-files' and value = '[]'").run();
    this.emptyJournal();
  }

  /** Moves back what a merge moved, as far as it still points at the kept paper (review M1-03). */
  private undoMerge(m: MergeRecord): void {
    // Where the kept paper was itself merged into another since, what came from this one went along: it comes back from there.
    const onward: Id[] = [];
    for (let x = this.list<MergeRecord>('merge').find((y) => y.mergeId === m.keepId); x && !onward.includes(x.keepId); x = this.list<MergeRecord>('merge').find((y) => y.mergeId === onward.at(-1))) onward.push(x.keepId);
    const keepers = new Set([m.keepId, ...onward]);
    const back = (type: string, ids: Id[]) => {
      for (const id of ids) {
        const r = this.personal.records.get<{ workId: Id }>(id);
        if (r && r.meta.type === type && keepers.has(r.data.workId)) this.personal.records.put(type, { ...r.data, workId: m.mergeId }, { id, ownerId: this.ownerId() });
      }
    };
    back('version', m.moved.versions);
    back('annotation', m.moved.annotations);
    // Annotations made after the merge on a version that goes back go with it (review M2-12).
    const movedVersions = new Set(m.moved.versions);
    const later = [...this.entries<Annotation>('annotation')].filter(([, a]) => keepers.has(a.workId) && movedVersions.has(a.anchor.versionId));
    for (const [id, a] of later) this.personal.records.put('annotation', { ...a, workId: m.mergeId }, { id, ownerId: this.ownerId() });
    back('nugget', m.moved.nuggets);
    back('problem', m.moved.problems);
    back('nugget-link', m.moved.links ?? []);
    back('ai', m.moved.answers ?? []);
    // So does what was kept, or answered, since from a version that goes back, and what hangs on a nugget that does (review M36-07).
    const goesBack = <T extends { id: Id; workId: Id | null }>(type: string, is: (x: T) => boolean) => {
      for (const x of [...this.list<T>(type)]) if (x.workId !== null && keepers.has(x.workId) && is(x)) this.personal.records.put(type, { ...x, workId: m.mergeId }, { id: x.id, ownerId: this.ownerId() });
    };
    const from = (x: { versionId?: Id }) => !!x.versionId && movedVersions.has(x.versionId);
    goesBack<Nugget>('nugget', from);
    goesBack<AiFragment>('ai', from);
    const theirs = new Set(this.list<Nugget>('nugget').filter((n) => n.workId === m.mergeId).map((n) => n.id));
    goesBack<NuggetLink>('nugget-link', (l) => (l.nuggetId === null ? from(l.here?.at ?? {}) : theirs.has(l.nuggetId)));
    goesBack<OpenProblem>('problem', (p) => !!p.nuggetId && theirs.has(p.nuggetId));
    // One made since, whose passage of the other paper stands in a file that goes back, leads there again (review M42-04).
    for (const l of [...this.list<NuggetLink>('nugget-link')]) if (l.target.id === m.keepId && from(l.thereAt ?? {})) this.put('nugget-link', { ...l, target: { ...l.target, id: m.mergeId } });
    for (const id of m.moved.linkTargets ?? []) {
      const l = this.personal.records.get<NuggetLink>(id);
      if (l?.meta.type === 'nugget-link' && l.data.target.id === m.keepId) this.put('nugget-link', { ...l.data, target: { ...l.data.target, id: m.mergeId } });
    }
    for (const id of m.moved.inside ?? []) this.personal.records.restore(id);
    for (const { id, both } of m.moved.ideas ?? []) {
      const i = this.list<Idea>('idea').find((x) => x.id === id);
      if (i?.linkedWorkIds.includes(m.keepId) && !i.linkedWorkIds.includes(m.mergeId)) this.put('idea', { ...i, linkedWorkIds: i.linkedWorkIds.flatMap((w) => (w !== m.keepId ? [w] : both ? [w, m.mergeId] : [m.mergeId])) });
    }
    for (const was of m.moved.rows ?? []) {
      const t = this.list<ComparisonTable>('table').find((x) => x.id === was.id);
      if (t) this.put('table', splitRows(t, was, m.keepId, m.mergeId));
    }
    back('note', m.moved.notes ?? []);
    // The reading state they were made from is there again.
    // A note that was changed since is the person's, and stays with the paper it was written on (M51-07).
    for (const id of m.moved.passNotes ?? []) {
      const n = this.personal.records.get<PaperNote>(id);
      if (n && hashOf(n.data.body) === m.moved.passMarks?.[id]) this.personal.records.remove(id);
    }
    back('zotero-link', m.moved.sourceLinks ?? []);
    back('reader', m.moved.readers);
    for (const id of m.moved.memberships) this.personal.records.remove(id);
    // Also where the kept paper is in Trash: otherwise it came back one day with what the merge gave it (M51-02).
    const keep = this.personal.records.get<Work>(m.keepId, { includeDeleted: true });
    const write = (w: Work, inTrash = !!keep!.meta.deletedAt) => {
      if (!inTrash) { this.putWork(w); return; }
      this.personal.records.put('work', w, { id: w.id, ownerId: this.ownerId(), keepDeleted: true });
      this.personal.search.put(w.id, indexedFields(w));
    };
    if (keep && m.was && m.became) write(unmergeWork(keep.data, m.was, m.became));
    else if (keep) {
      const aliases = new Set(m.aliasesAdded);
      const tags = new Set(m.tagsAdded);
      write({ ...keep.data, keyAliases: keep.data.keyAliases.filter((a) => !aliases.has(a)), tags: keep.data.tags.filter((t) => !tags.has(t)) });
    }
    // The keys of this paper mean it alone again, also where a later merge passed them on.
    for (const id of onward) {
      const w = this.personal.records.get<Work>(id, { includeDeleted: true });
      if (w && m.aliasesAdded.some((k) => w.data.keyAliases.includes(k))) write({ ...w.data, keyAliases: w.data.keyAliases.filter((k) => !m.aliasesAdded.includes(k)) }, !!w.meta.deletedAt);
    }
    this.personal.records.remove(m.id);
  }

  /** `choices`: the fields the person took from one side; the others follow the rules of `mergeWorks` (U-01, U-36). */
  async mergeDuplicates(keepId: Id, mergeId: Id, choices: MergeChoices = {}): Promise<void> {
    if (keepId === mergeId) throw new RefusedError('Choose two different papers.');
    this.change(() => {
      const keep = this.getData<Work>('work', keepId);
      const merge = this.getData<Work>('work', mergeId);
      const ms = this.memberships();
      for (const { m } of ms.filter((x) => x.m.workId === mergeId)) {
        if (!ms.some((x) => x.m.workId === keepId && x.m.projectId === m.projectId && x.m.collectionId === m.collectionId)) {
          this.personal.records.put('membership', { ...m, workId: keepId }, { ownerId: this.ownerId() });
        }
      }
      const record: MergeRecord = {
        id: uuidv7(), keepId, mergeId, at: this.now(),
        moved: { versions: [], annotations: [], nuggets: [], problems: [], readers: [], memberships: [] },
        aliasesAdded: [], tagsAdded: [],
      };
      const before = new Set(ms.map((x) => x.recordId));
      for (const [recordId, m] of this.entries<Membership>('membership')) {
        if (m.workId === keepId && !before.has(recordId)) record.moved.memberships.push(recordId);
      }
      // Everything that belongs to the merged paper moves with it, so nothing disappears from view (review M1-03).
      // From the cache: no type is read from the database whole (review M2-02).
      const move = (type: string, into: Id[]) => {
        const hits = [...this.entries<{ workId: Id | null }>(type)].filter(([, d]) => d.workId === mergeId);
        for (const [recordId, d] of hits) {
          this.personal.records.put(type, { ...d, workId: keepId }, { id: recordId, ownerId: this.ownerId() });
          into.push(recordId);
        }
      };
      move('version', record.moved.versions);
      move('annotation', record.moved.annotations);
      move('nugget', record.moved.nuggets);
      move('problem', record.moved.problems);
      record.moved.links = [];
      // A link between the two papers would lead from one paper to itself: it waits for the undo (review M36-07).
      record.moved.inside = this.list<NuggetLink>('nugget-link').filter((l) => [l.workId, l.target.id].every((id) => id === keepId || id === mergeId)).map((l) => l.id);
      for (const id of record.moved.inside) this.personal.records.remove(id);
      move('nugget-link', record.moved.links);
      // Answers too: they are shown and removed where the paper is, and what was taken from them is looked for there (review M36-02).
      record.moved.answers = [];
      move('ai', record.moved.answers);
      record.moved.linkTargets = this.list<NuggetLink>('nugget-link').filter((l) => l.target.id === mergeId).map((l) => this.put('nugget-link', { ...l, target: { ...l.target, id: keepId } }).id);
      // An idea or a table that names the merged paper names the kept one from now on.
      record.moved.ideas = this.list<Idea>('idea').filter((i) => i.linkedWorkIds.includes(mergeId)).map((i) => {
        this.put('idea', { ...i, linkedWorkIds: [...new Set(i.linkedWorkIds.map((w) => (w === mergeId ? keepId : w)))] });
        return { id: i.id, both: i.linkedWorkIds.includes(keepId) };
      });
      record.moved.rows = [...this.list<ComparisonTable>('table')].flatMap((t) => {
        const m = mergeRows(t, keepId, mergeId);
        if (!m) return [];
        this.put('table', m.table);
        return [m.was];
      });
      // Paper notes and Zotero links go with the paper, so a later Zotero import updates the kept paper (D-55).
      record.moved.notes = [];
      record.moved.sourceLinks = [];
      move('note', record.moved.notes);
      move('zotero-link', record.moved.sourceLinks);
      // They are placed on the paper their file belongs to then; here only so that they do not go with this one.
      for (const w of [...this.list<WaitingMarks>('zotero-marks')]) if (w.workId === mergeId) this.put('zotero-marks', { ...w, workId: keepId });
      // Reading state: the kept paper's own wins; the merged paper's moves only if the kept one has none.
      if (!this.readerIndex().has(keepId)) move('reader', record.moved.readers);
      else {
        // What was written in the passes of the other becomes a note of the kept paper, so that it can still be read (U-01).
        for (const r of this.list<ReaderState>('reader').filter((x) => x.workId === mergeId)) {
          const text = readerText(r);
          if (!text) continue;
          const id = uuidv7();
          const { body } = this.put('note', { id, workId: keepId, body: `From the guided reading of “${merge.title || 'Untitled'}”, before the two records were merged:\n\n${text}`, origin: { kind: 'user' }, authorId: this.ownerId(), createdAt: record.at, ...(r.taken ? { taken: r.taken } : {}) } satisfies PaperNote);
          record.moved.passNotes = [...(record.moved.passNotes ?? []), id];
          record.moved.passMarks = { ...record.moved.passMarks, [id]: hashOf(body) };
        }
      }
      const { work: merged } = mergeWorks(keep, merge, choices, record.at);
      record.aliasesAdded = merged.keyAliases.filter((k) => !keep.keyAliases.includes(k));
      record.tagsAdded = merged.tags.filter((t) => !keep.tags.includes(t));
      record.was = keep;
      record.became = merged;
      this.putWork(merged);
      // The kept paper's full text now includes the moved versions (review M2-12).
      this.reindexFulltext(keepId);
      this.personal.records.remove(mergeId);
      this.personal.search.remove(mergeId);
      this.put('merge', record);
      this.notify('success', `Merged into “${merged.title.slice(0, 60)}”. To undo, restore the other paper from Trash.`);
    });
  }

  /**
   * Imports one PDF: verified, stored by SHA-256 and recorded as a work with one version. The same bytes already in
   * this workspace are not imported twice; the existing paper is returned. Metadata comes from the file name until
   * the extractor reads the document (K-46); the work carries `metadataReview` until the user saves its details.
   */
  async importPdf(bytes: Uint8Array, fileName: string, destination: { projectId: Id | null; collectionId: Id | null } = { projectId: null, collectionId: null }): Promise<{ workId: Id; duplicate: boolean }> {
    this.checkImportSize(fileName, bytes.byteLength);
    this.checkPdfStart(fileName, bytes);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const existing = this.liveVersionWith(hash);
    if (existing) return { workId: existing.workId, duplicate: true };
    // The destination is checked before the file is written: a rollback removes rows, not files.
    this.checkDestination(destination);
    this.personal.files.add(bytes, { mediaType: 'application/pdf', originalName: baseName(fileName) });
    return this.registerImport(hash, bytes.byteLength, fileName, destination);
  }

  private checkImportSize(fileName: string, size: number): void {
    if (size === 0) throw new RefusedError(`${baseName(fileName)} is empty. Choose another file, or download it again.`);
    if (size > MAX_PDF_BYTES) throw new RefusedError(`${baseName(fileName)} is larger than 512 MB. Make it smaller with another program, then import it again.`);
  }

  private checkPdfStart(fileName: string, start: Uint8Array): void {
    if (Buffer.from(start.subarray(0, 1024)).indexOf('%PDF-') < 0) throw new RefusedError(`${baseName(fileName)} is not a PDF file. Choose a PDF. A download that failed often holds a web page: open it in your browser.`);
  }

  /** A copy in a live paper is a duplicate; one that only a paper in Trash holds is not (review M1-11). */
  private liveVersionWith(hash: string): WorkVersion | undefined {
    return this.list<WorkVersion>('version').find((v) => v.fileHash === hash && this.personal.records.get(v.workId));
  }

  private checkDestination(destination: { projectId: Id | null; collectionId: Id | null }): void {
    if (destination.collectionId && !destination.projectId) throw new RefusedError('A folder belongs to a project; choose the project too.');
    if (destination.projectId) {
      this.getData<Project>('project', destination.projectId);
      if (destination.collectionId && this.getData<Collection>('collection', destination.collectionId).projectId !== destination.projectId) {
        throw new RefusedError('That folder belongs to another project. Choose a folder of this project.');
      }
    }
  }

  // Imports in parts (review scenario 6): the interface sends a file in chunks of at most 16 MB, so neither it nor
  // the core holds a large PDF whole, and no message comes near a size limit. At most four are open at once; one left
  // idle for two minutes (a closed window) is discarded at the next start of an import.
  /** Streamed imports in progress. `versionOf` names the paper a new version is for (REQ-LIB-08); otherwise a new paper. */
  private readonly uploads = new Map<Id, { u: FileUpload; fileName: string; size: number; destination: { projectId: Id | null; collectionId: Id | null }; versionOf?: Id; got?: NonNullable<WorkVersion['got']>; touched: number }>();

  importBegin(fileName: string, size: number, destination: { projectId: Id | null; collectionId: Id | null } = { projectId: null, collectionId: null }): Id {
    this.checkImportSize(fileName, size);
    this.checkDestination(destination);
    const now = Date.now();
    for (const [id, up] of this.uploads) if (now - up.touched > 120_000) this.importAbort(id);
    if (this.uploads.size >= 4) throw new RefusedError('Four imports are already in progress; wait for one to finish.');
    const id = uuidv7();
    this.uploads.set(id, { u: this.personal.files.begin(), fileName, size, destination, touched: now });
    return id;
  }

  /**
   * Starts adding a changed PDF to a paper as a new version (REQ-LIB-08, TC-LIB-07). The parts follow through
   * `importChunk` and `importEnd`, as for a new paper. Earlier versions, their text and the notes made on them stay; the
   * reader opens the newest version and places older notes by their quotation.
   */
  versionBegin(workId: Id, fileName: string, size: number): Id {
    this.getData<Work>('work', workId);
    const id = this.importBegin(fileName, size);
    this.uploads.get(id)!.versionOf = workId;
    return id;
  }

  importChunk(uploadId: Id, bytes: Uint8Array): void {
    const up = this.uploads.get(uploadId);
    if (!up) throw new RefusedError('That import is no longer open; start it again.');
    try {
      if (up.u.size === 0) {
        if (bytes.byteLength < Math.min(1024, up.size)) throw new RefusedError('The first part of a file must hold its first kilobyte. Choose the file again.');
        this.checkPdfStart(up.fileName, bytes);
      }
      if (up.u.size + bytes.byteLength > up.size) throw new RefusedError(`${baseName(up.fileName)} is longer than announced. Choose the file again.`);
      up.u.append(bytes);
      up.touched = Date.now();
    } catch (e) {
      this.importAbort(uploadId);
      throw e;
    }
  }

  async importEnd(uploadId: Id): Promise<{ workId: Id; duplicate: boolean }> {
    const up = this.uploads.get(uploadId);
    if (!up) throw new RefusedError('That import is no longer open; start it again.');
    this.uploads.delete(uploadId);
    if (up.u.size !== up.size) {
      up.u.abort();
      throw new RefusedError(`${baseName(up.fileName)} arrived incomplete. Choose the file again.`);
    }
    const check = () => (up.versionOf ? void this.getData<Work>('work', up.versionOf) : this.checkDestination(up.destination));
    try {
      check();
    } catch (e) {
      up.u.abort();
      throw e;
    }
    const stored = await this.personal.files.finishAsync(up.u, { mediaType: 'application/pdf', originalName: baseName(up.fileName) });
    // Other calls ran while the file was flushed and checked: the destination may have gone meanwhile. A file this
    // upload stored, and that no version references, is then removed again (review M3-05).
    try {
      check();
      if (up.versionOf) {
        // The same file as another paper's PDF is that paper, not a version of this one.
        const other = this.liveVersionWith(stored.hash);
        if (other && other.workId !== up.versionOf) throw new RefusedError(`${baseName(up.fileName)} is already the PDF of “${this.getData<Work>('work', other.workId).title || 'Untitled'}”. Open that paper, or merge the two.`, other.workId);
      }
    } catch (e) {
      // Review M4-07: an identical upload may be finishing too. Once it has its result it registers its paper in the
      // same turn of the event loop, with no await in between; after one turn, it has either registered (the version
      // check below sees it) or it is still being stored (the file store keeps the file, and that upload removes it
      // if it is refused in turn). Neither depends on which continuation runs first. Every refused upload tries, not
      // only the one that created the file: when both are refused, the later one finds the file stored by the other
      // (review M5-10). Only versions reference stored files, so an unreferenced file is safe to remove.
      await new Promise<void>((r) => setImmediate(r));
      if (!this.personal.records.list<WorkVersion>('version', { includeDeleted: true }).some((r) => r.data.fileHash === stored.hash)) {
        // A file that cannot be removed now (held open on Windows) stays unreferenced; the refusal is what the user sees.
        try {
          if (!this.personal.files.discard(stored.hash)) this.log(new Error('A refused import left its file: an identical upload is still being stored and removes it if it is refused too.'));
        } catch (err) {
          this.log(err);
        }
      }
      throw e;
    }
    const existing = this.liveVersionWith(stored.hash);
    if (existing) return { workId: existing.workId, duplicate: true };
    if (up.versionOf) return this.registerVersion(up.versionOf, stored.hash, stored.size, up.fileName, up.got);
    return this.registerImport(stored.hash, stored.size, up.fileName, up.destination);
  }

  /** A new PDF version of a paper, labelled by its number among the paper's PDF versions; its text is read as usual. */
  private registerVersion(workId: Id, hash: string, size: number, fileName: string, got?: WorkVersion['got']): { workId: Id; duplicate: boolean } {
    const versionId = this.change(() => {
      this.fileOk.set(hash, true);
      this.fileOkRev++;
      const n = this.list<WorkVersion>('version').filter((v) => v.workId === workId && v.kind === 'pdf').length + 1;
      const version: WorkVersion = {
        id: uuidv7(), workId, label: n === 1 ? 'Original' : `Version ${n}`, fileHash: hash, pages: 0, sizeMb: Math.round((size / 1048576) * 100) / 100,
        addedAt: this.now(), kind: 'pdf', fileName: baseName(fileName), ...(got ? { got } : {}), ...(this.extractor ? { text: { state: 'pending' as const } } : {}),
      };
      this.put('version', version);
      return version.id;
    });
    if (this.extractor) this.queueExtraction(versionId);
    return { workId, duplicate: false };
  }

  // ------------------------------------------------------------------ bibliography files (REQ-LIB-02, REQ-LIB-03)

  /**
   * Plans read from files or from an identifier lookup and not yet applied, newest last; at most four are kept (one per
   * open dialog is enough). `label` names the source in the notice; `importedFrom` is recorded on new papers.
   */
  private readonly referencePlans = new Map<Id, { plan: FilePlan; importedFrom: Work['importedFrom']; label: string; told?: Pick<Work, 'citationCount' | 'topics'>[] }>();

  private keepPlan(planId: Id, p: { plan: FilePlan; importedFrom: Work['importedFrom']; label: string; told?: Pick<Work, 'citationCount' | 'topics'>[] }): void {
    this.referencePlans.set(planId, p);
    for (const old of this.referencePlans.keys()) if (this.referencePlans.size > 4) this.referencePlans.delete(old);
  }

  /**
   * Looks a DOI up at Crossref or an arXiv identifier at arXiv and plans adding it, without writing anything
   * (REQ-LIB-02); a paper that may already be in the library is a candidate (REQ-LIB-04). Applied with
   * `applyReferences`. Only the identifier is sent, only through the gateway, and only when the setting allows (D-54).
   */
  async lookupIdentifier(input: string): Promise<IdentifierLookupView> {
    if (!this.lookupService) throw new RefusedError('This installation has no network access for looking up identifiers. Import the PDF or a bibliography file instead.');
    if (!this.settings().identifierLookup) throw new RefusedError('Looking up identifiers is turned off in Settings. Turn it on to look up a DOI or arXiv identifier.');
    let result;
    try {
      result = await this.lookupService.lookup(input);
    } catch (e) {
      if (e instanceof LookupError) throw new RefusedError(e.message);
      throw e;
    }
    const works = this.list<Work>('work');
    const titles = new Map(works.map((w) => [w.id, w.title]));
    const stored = planLookup(uuidv7(), result, works, (id) => titles.get(id) || 'Untitled paper');
    this.keepPlan(stored.view.planId, { plan: stored.plan, importedFrom: stored.importedFrom, label: stored.label });
    return stored.view;
  }

  /**
   * Reads a bibliography file and plans its import without writing anything: what is new, what may duplicate a paper
   * in the library (REQ-LIB-04), which entries cannot be read and why (TC-LIB-03: errors name the entry).
   */
  planReferences(fileName: string, data: Uint8Array): ReferencePlanView {
    const works = this.list<Work>('work');
    const titles = new Map(works.map((w) => [w.id, w.title]));
    const stored = buildPlan(uuidv7(), baseName(fileName), data, works, (id) => titles.get(id) || 'Untitled paper');
    if (!stored) throw new RefusedError(`${baseName(fileName)} is not a BibTeX, BibLaTeX, RIS, CSL-JSON, CSV or ResearchBase JSON file. Export it again in one of these formats.`);
    this.keepPlan(stored.view.planId, { plan: stored.plan, importedFrom: IMPORTED_FROM[stored.view.format], label: stored.fileName });
    return stored.view;
  }

  /**
   * Applies a plan with the user's decisions. A record without a decision is imported when it is new and skipped
   * otherwise: nothing that may be a duplicate is imported or merged unless the user says so. Keys are kept as the
   * file gives them, also when another paper uses the same key (the plan reported it; an export resolves it).
   */
  async applyReferences(planId: Id, decisions: ReferenceDecision[], destination: { projectId: Id | null; collectionId: Id | null } = { projectId: null, collectionId: null }): Promise<{ imported: number; merged: number; skipped: number }> {
    const stored = this.referencePlans.get(planId);
    if (!stored) throw new RefusedError('That import is no longer open; choose the file again.');
    this.checkDestination(destination);
    const items = stored.plan.items;
    const chosen = new Map<number, ReferenceDecision>();
    for (const d of decisions) {
      const it = items[d.index];
      if (!it) throw new RefusedError('The import names a record the file does not hold. Choose the file again.');
      if (d.action === 'merge') {
        if (it.kind !== 'candidate' || !d.mergeInto || !it.matches.some((m) => m.workId === d.mergeInto)) throw new RefusedError(`“${it.record.title || 'Untitled'}” can be merged only into a paper it may duplicate. Choose one of those shown.`);
        if (!this.personal.records.get(d.mergeInto)) throw new RefusedError(`The paper to merge “${it.record.title || 'Untitled'}” into is no longer in the library; choose the file again.`);
      }
      chosen.set(d.index, d);
    }
    const counts = { imported: 0, merged: 0, skipped: 0 };
    this.change(() => {
      // Tags by lower-cased name: one lookup per keyword, not a scan of every tag (review M5-03).
      const tags = new Map<string, Id>();
      for (const t of this.list<Tag>('tag')) if (!tags.has(t.name.toLowerCase())) tags.set(t.name.toLowerCase(), t.id);
      const tagId = (name: string): Id => {
        const n = name.trim().slice(0, 100);
        let id = tags.get(n.toLowerCase());
        if (id === undefined) { id = this.put('tag', { id: uuidv7(), name: n }).id; tags.set(n.toLowerCase(), id); }
        return id;
      };
      const existing = new Set(this.memberships().map(({ m }) => `${m.workId}|${m.projectId}|${m.collectionId ?? ''}`));
      const place = (workId: Id) => {
        if (!destination.projectId) return;
        const key = `${workId}|${destination.projectId}|${destination.collectionId ?? ''}`;
        if (existing.has(key)) return;
        existing.add(key);
        this.personal.records.put('membership', { workId, projectId: destination.projectId, collectionId: destination.collectionId, addedBy: this.ownerId(), addedAt: this.now() } satisfies Membership, { ownerId: this.ownerId() });
      };
      for (const it of items) {
        const action = chosen.get(it.index)?.action ?? (it.kind === 'new' ? 'import' : 'skip');
        if (action === 'skip') { counts.skipped++; continue; }
        const tagIds = it.record.tags.filter((n) => n.trim()).map(tagId);
        // What a service said of it beside its details: how often it is cited, and its topics.
        const told = stored.told?.[it.index];
        const withTold = (w: Work): Work => (told ? { ...w, citationCount: told.citationCount ?? w.citationCount, topics: w.topics.length ? w.topics : told.topics } : w);
        if (action === 'merge') {
          const target = chosen.get(it.index)!.mergeInto!;
          const before = this.getData<Work>('work', target);
          this.putWork(withTold(noteSources(before, mergeRecordInto(before, it.record, tagIds), importSource(stored.importedFrom))));
          place(target);
          counts.merged++;
          continue;
        }
        const work = recordToWork(it.record, { id: uuidv7(), workspaceId: this.personal.workspace.id, addedBy: this.ownerId(), addedAt: this.now(), importedFrom: stored.importedFrom, tagId: () => '' });
        work.tags = [...new Set(tagIds)];
        this.putWork(withTold(work));
        place(work.id);
        this.act('imported', { kind: 'work', id: work.id });
        counts.imported++;
      }
      const parts = [`${counts.imported} reference${counts.imported === 1 ? '' : 's'} imported from ${stored.label}`];
      if (counts.merged) parts.push(`${counts.merged} merged into papers already in your library`);
      if (counts.skipped) parts.push(`${counts.skipped} skipped`);
      this.notify('success', `${parts.join(', ')}.`);
    });
    this.referencePlans.delete(planId);
    return counts;
  }

  // ------------------------------------------------------------------ searches outside the library (REQ-GRF-03 to 06, 11, 13 to 15)

  private discoveryHere: Discovery | null = null;
  private completionHere: Completion | null = null;
  private web: { send: (w: WebSearch) => Gateway; secrets: SecretStore; turns: Turns } | null = null;
  private scholarlyHere: Map<Service, Scholarly> | null = null;
  private webStop = new AbortController();

  private openDiscovery(send: FetchLike, secrets: SecretStore, turns: Turns, now: () => string): void {
    const on = (): Service[] => { const p = this.settings().discoveryProviders; return SERVICE_IDS.filter((s) => p[s]); };
    const gateway = (routes: Partial<Record<Route, RouteSpec>>, allowed: () => boolean) =>
      new Gateway({ routes, fetch: send, policy: (c) => (c === 'reader' && allowed() ? { routes: new Set(Object.keys(routes) as Route[]) } : null), personalPolicy: () => ({ routes: new Set() }), offline: () => false, log: (e) => this.netLogged(e), now });
    // A key is read from the store at each request, so that one removed is never sent again (Run 4 W3).
    const scholarly = new Map(SERVICE_IDS.map((s) => [s, new Scholarly(gateway({ discovery: discoveryRoute([s]) }, () => on().includes(s)), turns, {
      key: () => (KEYED.includes(s) && this.settings().discoveryKeys[s as keyof AppSettings['discoveryKeys']] ? secrets.get(discoveryKeyName(s)) : Promise.resolve(null)),
      mailto: () => this.settings().crossrefMailto,
    })]));
    this.scholarlyHere = scholarly;
    this.web = { secrets, turns, send: (w) => gateway({ 'web-search': w.route }, () => { const s = this.settings().webSearch; return s.kind !== 'none' && webSearch(s)?.keyName === w.keyName; }) };
    this.completionHere = new Completion({
      identifiers: () => this.settings().identifierLookup,
      services: on,
      paper: (id) => { const work = this.list<Work>('work').find((w) => w.id === id); return work ? { work, kept: this.keptHere(id), open: isPublic(work) } : null; },
      front: (id) => { const pdf = this.readablePdf(id); return pdf ? frontOf(pdf.map) : ''; },
      lookUp: (id, signal) => this.lookupService!.lookup(id.value, signal),
      atArxiv: (ids, signal) => this.lookupService!.many(ids, signal),
      ask: (service, url, signal) => scholarly.get(service)!.ask(service, url, signal),
      newId: uuidv7,
      saved: () => (this.personal.db.prepare("select value from meta where key >= 'found-online:' and key < 'found-online;'").all() as { value: string }[]).map((r) => JSON.parse(r.value) as Answered),
      save: (a) => { if (!this.closed) this.personal.db.prepare('insert into meta(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(`found-online:${a.workId}`, JSON.stringify(a)); },
    });
    // What was still to be asked when the program ended.
    this.lookUpNew(this.unaskedPdfs());
    this.discoveryHere = new Discovery({
      services: on,
      ask: (service, url, signal) => scholarly.get(service)!.ask(service, url, signal),
      seed: (id) => this.seedOf(id),
      kept: (n) => this.keptPapers().find((k) => likeTitle(k.title, n.title) || (!!n.identifier && k.ids.includes(n.identifier.value.toLowerCase()))) ?? null,
      known: (found) => this.knownAs(found),
      sizes: () => this.sizes(),
      fit: (found, library) => { const of = new Map(found.map((f) => [f.id, f])); const fitted = this.fitted(this.interests()); return triage(found.map((f, i): TriagePaper => {
        const mine = library[i]!.find((l) => l.reason === 'doi' || l.reason === 'arxiv')?.workId;
        return { id: f.id, title: f.record.title, abstract: f.record.abstract, topics: f.topics, authors: f.record.authors, citations: f.citations, links: [], ...(mine ? { same: mine } : {}) };
      }), { fit: (p) => fitted(of.get(p.id)!, p) }, { cut: 0, far: 0, below: 0, random: Math.random }).ranked; },
      newId: uuidv7, year: () => new Date(now()).getFullYear(), random: Math.random,
    });
  }

  /** A search grows by some papers at a time: what did not change is compared once. Interests are made anew whenever a paper of the library changes. */
  private readonly fits = new WeakMap<Interests, WeakMap<Found, Fit>>();
  private fitted(interests: Interests): (f: Found, p: TriagePaper) => Fit {
    const had = this.fits.get(interests) ?? new WeakMap<Found, Fit>();
    this.fits.set(interests, had);
    return (f, p) => { const x = had.get(f) ?? interests.fit(p); had.set(f, x); return x; };
  }

  /** How many are read first, and how many of the others are named: the reader's settings for a first pass. */
  private sizes() { const d = this.settings().pass1Defaults; return { cut: d.topFew, far: d.outsideInterests, below: d.randomBelowCut }; }

  /** What the reader has read, kept something of, or works on, in their own library. */
  private interests(): Interests {
    const [works, nuggets, problems, projects] = [this.list<Work>('work'), this.list<Nugget>('nugget'), this.list<OpenProblem>('problem'), this.list<Project>('project')];
    const read = this.list<ReaderState>('reader').filter((r) => KNOWS.includes(r.status)).map((r) => `${r.workId}|${r.status}`).sort().join(' ');
    return this.memo('interests', [works, nuggets, problems, projects, this.list<Tag>('tag'), read], () => {
      const kept = new Map<Id, string[]>();
      for (const n of nuggets) kept.set(n.workId, [...(kept.get(n.workId) ?? []), n.text]);
      const as = new Map((read ? read.split(' ') : []).map((x) => x.split('|') as [Id, KnownAs]));
      const known = new Set([...as.keys(), ...kept.keys()]);
      return new Interests([
        ...works.filter((w) => known.has(w.id)).map((w): Interest => ({ kind: 'read', as: as.get(w.id) ?? 'kept', id: w.id, title: w.title || 'Untitled paper', text: [w.abstract, ...(kept.get(w.id) ?? [])].join('\n'), topics: this.topicsOf(w), authors: w.authors })),
        ...projects.map((p): Interest => ({ kind: 'project', id: p.id, title: p.name, text: `${p.description}\n${p.goal}`, topics: [], authors: [] })),
        ...problems.filter((p) => p.status !== 'dropped').map((p): Interest => ({ kind: 'problem', id: p.id, title: p.title, text: p.whyItMatters, topics: [], authors: [] })),
      ]);
    });
  }
  private topicsOf(w: Work): string[] {
    const names = this.memo('tagNames', [this.list<Tag>('tag')], () => new Map(this.list<Tag>('tag').map((t) => [t.id, t.name])));
    return [...w.topics, ...w.tags.flatMap((t) => names.get(t) ?? [])];
  }
  /** Drawn once for each run of the program, so that looking again shows the same papers. */
  private readonly draws = Array.from({ length: 100 }, () => Math.random());

  async triage(workIds: readonly Id[]): Promise<TriageView> {
    const asked = new Set(workIds);
    const works = this.list<Work>('work').filter((w) => asked.has(w.id));
    const interests = this.interests();
    const { edges } = await this.paperLinks(works.map((w) => w.id), 'no');
    type Link = TriagePaper['links'][number];
    const links = new Map<Id, Link[]>();
    const cited = new Map<Id, number>();
    const add = (id: Id, l: Link) => { const x = links.get(id); if (x) x.push(l); else links.set(id, [l]); };
    for (const e of edges) if (e.kind === 'cites') { const u = e.unchecked ? { unchecked: true } : {}; add(e.from, { to: e.to, how: 'cites', ...u }); add(e.to, { to: e.from, how: 'cited', ...u }); cited.set(e.to, (cited.get(e.to) ?? 0) + 1); }
    let i = 0;
    const sizes = this.sizes();
    const { ranked, ...hidden } = await this.inPieces(inOrder(works.map((w): TriagePaper => ({
      id: w.id, title: w.title, abstract: w.abstract, topics: this.topicsOf(w), authors: w.authors, links: links.get(w.id) ?? [],
      // Where no service told how often it is cited, the papers of the library that cite it are counted.
      citations: w.citationCount ?? cited.get(w.id) ?? null,
    })), interests, { ...sizes, random: () => this.draws[i++ % this.draws.length]! }));
    const n = (kind: Interest['kind']) => interests.all.filter((x) => x.kind === kind).length;
    return { ranked: ranked.map(({ id, ...r }) => ({ workId: id, ...r })), cut: sizes.cut, ...hidden, asked: { far: sizes.far, below: sizes.below }, against: { read: n('read'), projects: n('project'), problems: n('problem') } };
  }

  async surveyLibrary(workIds: readonly Id[]): Promise<SurveyView> {
    const all = new Map(this.list<Work>('work').map((w) => [w.id, w]));
    const seeds = [...new Set(workIds)].filter((id) => all.has(id));
    const { edges } = await this.paperLinks(seeds, 'no');
    const of = (w: Work): SurveyPaper => ({
      id: w.id, cites: edges.filter((e) => e.kind === 'cites' && e.from === w.id).map((e) => e.to),
      authors: w.authors.flatMap((a) => { const id = person(a); return id ? [{ id, name: `${a.given} ${a.family}` }] : []; }), venue: normTitle(w.venue) ? { id: normTitle(w.venue), name: w.venue } : null,
    });
    const s = survey(seeds.map((id) => of(all.get(id)!)), (id) => { const w = all.get(id); return w && of(w); });
    return {
      shared: s.shared.map((x) => ({ id: x.id, title: all.get(x.id)!.title, by: x.by.length })), waiting: 0,
      authors: s.authors.map(({ papers, ...x }) => ({ ...x, papers: papers.length })), venues: s.venues.map(({ papers, ...x }) => ({ ...x, papers: papers.length })),
    };
  }

  private discovery(): Discovery {
    if (!this.discoveryHere) throw new UnavailableError('This installation has no network access for searches outside the library. Search in your library instead.');
    return this.discoveryHere;
  }

  /** Why a paper stays out of every search outside the library, also one an agent does; null where it may be used (REQ-AI-04). */
  private keptHere(id: Id): string | null {
    const workId = this.mergedInto(id);
    if (this.groupPaper(workId)) return 'it belongs to a group';
    const w = this.workById().get(workId);
    if (w?.status === 'unpublished' || w?.status === 'under-review') return 'it is not public';
    const projects = this.projectsOfWork().get(workId) ?? new Set<Id>();
    const keeps = this.list<Project>('project').find((p) => projects.has(p.id) && p.searches === 'off');
    return keeps ? `the project “${keeps.name}” keeps its papers out of searches` : null;
  }
  /** The works by id, and the projects of each work: read once for each change of the lists (review R4-M7-01). */
  private workById(): ReadonlyMap<Id, Work> {
    const works = this.list<Work>('work');
    return this.memo('workById', [works], () => new Map(works.map((w) => [w.id, w])));
  }
  private projectsOfWork(): ReadonlyMap<Id, ReadonlySet<Id>> {
    const members = this.list<Membership>('membership');
    return this.memo('projectsOfWork', [members], () => {
      const by = new Map<Id, Set<Id>>();
      for (const m of members) { const s = by.get(m.workId) ?? new Set<Id>(); s.add(m.projectId); by.set(m.workId, s); }
      return by;
    });
  }
  /**
   * The same for its title and details, which a search by an agent passes on. A paper nobody has said to be public stays
   * here like one that is not (M51-01); a search by its public identifier, which the person sees before, is asked above.
   */
  private titleStays(id: Id): string | null {
    const workId = this.mergedInto(id);
    const w = this.workById().get(workId);
    return this.keptHere(id) ?? (w ? keptFromSearches(w) : null);
  }
  /** All of them, by what they are called. */
  private keptPapers(): { title: string; ids: string[]; why: string }[] {
    const [works, members, projects, groups] = [this.list<Work>('work'), this.list<Membership>('membership'), this.list<Project>('project'), this.list<GroupPaperRecord>('group-paper')];
    return this.memo('keptPapers', [works, members, projects, groups], () => {
      const quiet = new Set(projects.filter((p) => p.searches === 'off').map((p) => p.id));
      const inQuiet = new Set(members.filter((m) => quiet.has(m.projectId)).map((m) => m.workId));
      return [
        ...works.filter((w) => w.title && (keptFromSearches(w) !== null || inQuiet.has(w.id))).map((w) => ({ title: w.title, ids: [w.doi, w.arxiv].flatMap((x) => (x ? [x.toLowerCase()] : [])), why: this.titleStays(w.id) ?? 'a rule keeps it here' })),
        ...groups.filter((g) => g.title).map((g) => ({ title: g.title, ids: [g.citation.doi, g.citation.arxiv].flatMap((x) => (x ? [x.toLowerCase()] : [])), why: 'it belongs to a group' })),
      ];
    });
  }

  /** A paper to start a search from: only its public identifier ever goes, and a paper or a project can keep it here. */
  private seedOf(id: Id): { title: string; identifier: SeedIdentifier | null; why: string | null; named?: boolean } | null {
    const w = this.list<Work>('work').find((x) => x.id === id);
    if (!w) return null;
    const identifier = ownIdentifier(w) ?? (w.openalex ? { kind: 'openalex' as const, value: w.openalex } : null);
    const kept = this.keptHere(id);
    return { title: w.title || 'Untitled paper', identifier, why: kept ?? (identifier ? null : 'it has no DOI and no arXiv identifier'), ...(!kept && !identifier ? { named: true } : {}) };
  }

  private knownAs(found: readonly Found[]) {
    const items = new Map(planFileImport(found.map((f) => f.record), this.list<Work>('work')).items.map((i) => [i.index, i]));
    return found.map((_, i) => { const it = items.get(i); return it?.kind === 'candidate' ? it.matches : []; });
  }

  /** What went wrong at a service reaches the reader in its own words. */
  private async outside<T>(f: (d: Discovery) => Promise<T> | T): Promise<T> {
    try {
      return await f(this.discovery());
    } catch (e) {
      if (e instanceof SearchError) throw new RefusedError(e.message);
      throw e;
    }
  }

  private completing(): Completion {
    if (!this.completionHere) throw new UnavailableError('This installation has no network access for looking up details. Enter the details yourself.');
    return this.completionHere;
  }
  /** What would be sent to complete these papers (REQ-LIB-11, D-108). Nothing is sent. */
  previewCompletion(workIds: Id[], titles: boolean): CompletionPreview { return this.completing().prepare(workIds, titles); }
  startCompletion(previewId: Id, workIds: Id[]): Promise<CompletionView> { return this.outside(() => this.completing().start(previewId, workIds)); }
  completion(): CompletionView { return this.completionHere?.view() ?? { running: false, done: 0, total: 0, found: [] }; }
  stopCompletion(): void { this.completionHere?.stop(); }
  forgetCompletion(workIds: Id[]): void { this.completionHere?.forget(workIds); }
  private unaskedPdfs(): Id[] { return this.list<Work>('work').filter((w) => w.metadataReview === 'pdf' && (w.doi || w.arxiv)).map((w) => w.id); }
  /** New papers whose PDF gave an identifier, where the person allowed it once and for all (D-94). */
  private lookUpNew(workIds: Id[]): void {
    if (!workIds.length || !this.completionHere || this.settings().lookupAfterImport !== true) return;
    setImmediate(() => { if (!this.closed) this.completionHere?.auto(workIds); });
  }

  previewDiscovery(ask: DiscoveryAsk): DiscoveryPreview { return this.discovery().prepare(ask); }
  startDiscovery(previewId: Id): Promise<DiscoveryView> { return this.outside((d) => d.start(previewId)); }
  moreDiscovery(searchId: Id, key: string): Promise<DiscoveryView> { return this.outside((d) => d.more(searchId, key)); }
  expandDiscovery(searchId: Id, foundId: Id, how: 'reference' | 'citing'): Promise<DiscoveryView> { return this.outside((d) => d.expand(searchId, foundId, how)); }
  recentDiscovery(searchId: Id, what: 'author' | 'venue', of: string): Promise<DiscoveryView> { return this.outside((d) => d.recent(searchId, what, of)); }
  confirmNamed(searchId: Id): Promise<DiscoveryView> { return this.outside((d) => d.confirm(searchId)); }
  seeDiscovery(searchId: Id): Promise<DiscoveryView> { return this.outside((d) => d.see(searchId)); }
  stopDiscovery(searchId: Id): void { this.discoveryHere?.stop(searchId); }
  closeDiscovery(searchId: Id): void { this.discoveryHere?.close(searchId); }

  /** Plans adding papers that were found, as for a file: what may be in the library already is for the reader to decide (REQ-GRF-04). */
  async planDiscovered(searchId: Id, foundIds: Id[]): Promise<ReferencePlanView> {
    const found = await this.outside((d) => d.chosen(searchId, foundIds));
    const works = this.list<Work>('work');
    const titles = new Map(works.map((w) => [w.id, w.title]));
    const stored = planRecords(uuidv7(), { fileName: 'a search', format: 'json', formatLabel: 'What was found' }, { format: 'json', records: found.map((f) => f.record), errors: [], warnings: [] }, works, (id) => titles.get(id) || 'Untitled paper');
    this.keepPlan(stored.view.planId, { plan: stored.plan, importedFrom: 'discover', label: 'a search outside your library', told: found.map((f) => ({ citationCount: f.citations, topics: f.topics })) });
    return stored.view;
  }

  private copies: ((url: string) => Gateway) | null = null;
  private copying: AbortController | null = null;

  /**
   * Fetches the PDF of one paper of the library where a service names a copy under an open licence (REQ-LIB-07). `url` is
   * the address the reader saw and agreed to. The file is then taken in like one of their own.
   */
  async getCopy(searchId: Id, foundId: Id, workId: Id, url: string): Promise<{ workId: Id; duplicate: boolean }> {
    const f = (await this.outside((d) => d.chosen(searchId, [foundId])))[0]!;
    const pdf = f.copy?.pdf;
    const to = pdf?.url === url ? plainHttps(url) : null;
    if (!pdf || !to || !this.copies) throw new RefusedError('No service names a PDF at this address that may be kept. Open the paper’s page in your browser instead.');
    const work = (): Work => {
      const w = this.getData<Work>('work', workId);
      if (!this.knownAs([f])[0]!.some((m) => m.workId === workId && (m.reason === 'doi' || m.reason === 'arxiv')) || !paperMarks(w).some((m) => pdf.of.includes(m))) throw new RefusedError('This is the PDF of another paper. Put the two papers together with Merge, or choose another file.');
      const why = this.keptHere(workId);
      if (why) throw new RefusedError(`Nothing is asked for this paper: ${why}. Enter its details yourself, or change what keeps it back.`);
      if (this.list<WorkVersion>('version').some((v) => v.workId === workId && v.kind === 'pdf')) throw new RefusedError('This paper has a PDF already. Choose “Add a new version…” to add another.');
      return w;
    };
    work();
    if (this.copying) throw new RefusedError('Another PDF is being fetched. Wait for it, or stop it.');
    const stop = (this.copying = new AbortController());
    let bytes: Uint8Array;
    try {
      bytes = await openCopy(this.copies(url), url, stop.signal);
    } catch (e) {
      if (e instanceof CopyError) throw new RefusedError(e.message);
      throw e;
    } finally {
      this.copying = null;
    }
    // Other calls ran meanwhile: the paper may have gone or have got its PDF.
    const { title } = work();
    const id = this.versionBegin(workId, `${title.replace(/[\u0000-\u001f\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) || 'paper'}.pdf`, bytes.byteLength);
    this.uploads.get(id)!.got = { url, licence: f.copy!.licence!, by: SERVICES[pdf.by].name, at: this.now(), ...(pdf.version ? { version: pdf.version } : {}) };
    for (let at = 0; at < bytes.byteLength; at += 8 * 2 ** 20) this.importChunk(id, bytes.subarray(at, at + 8 * 2 ** 20));
    const done = await this.importEnd(id);
    this.change(() => this.notify('success', `The PDF of “${title.slice(0, 60)}” from ${to.host} is in your library.`));
    return done;
  }
  stopCopy(): void { this.copying?.abort(); }

  prepareLookupAi(question: string, workIds: Id[]): AiPreview { return this.ai().prepareLookup(question, workIds); }

  /** The service for searching the internet. Its key belongs to it: with another service it is forgotten. */
  async setWebSearch(kind: WebSearchSettings['kind'], address: string): Promise<void> {
    if (!this.web) throw new UnavailableError('This installation has no network access for searches outside the library. Search in your library instead.');
    const was = this.settings().webSearch;
    let next: WebSearch | null;
    try {
      next = webSearch({ kind, address });
    } catch (e) {
      throw new RefusedError((e as Error).message);
    }
    const old = was.kind === 'none' ? null : webSearch(was);
    if (was.keyKept && old && old.keyName !== next?.keyName) await this.keySecret((s) => s.delete(old.keyName));
    this.saveWebSearch({ kind, address: kind === 'searxng' ? address.trim().replace(/\/+$/, '') : '', ...(was.keyKept && old?.keyName === next?.keyName ? { keyKept: true } : {}) });
  }

  async setWebSearchKey(key: string | null): Promise<void> {
    const s = this.settings().webSearch;
    const w = webSearch(s);
    if (!w) throw new RefusedError('Choose the search service first.');
    const clean = key?.trim() ?? '';
    if (/[^\x21-\x7e]/.test(clean)) throw new RefusedError('A key has no spaces or special characters. Copy it again.');
    await this.keySecret((x) => (clean ? x.set(w.keyName, clean) : x.delete(w.keyName)));
    this.saveWebSearch({ ...s, keyKept: clean !== '' });
  }

  private saveWebSearch(webSearch: WebSearchSettings): void {
    this.change(() => this.writeSettings({ ...(LocalCore.readSetting<Partial<AppSettings>>(this.app, 'settings') ?? {}), webSearch }));
  }

  private keySecret(f: (s: SecretStore) => Promise<void>): Promise<void> {
    return f(this.web!.secrets).catch(() => { throw new RefusedError(`The key could not be stored on this computer. Try again; if it fails again, ${protectionAnew()}.`); });
  }

  /** Looks words up across the internet at the service the reader set up (REQ-GRF-14). Only the words go, and nothing is kept. */
  async searchWeb(words: string, page: number): Promise<WebStep & { service: string }> {
    return this.outside(async () => {
      const w = webSearch(this.settings().webSearch);
      if (!w || !this.web) throw new SearchError('No service for searching the internet is set up. Open the search in your browser, or set one up in Settings.', 'refused');
      if (!plainWords(words)) throw new SearchError('Enter the words to search for.', 'refused');
      const { secrets, turns, send } = this.web;
      const key = await secrets.get(w.keyName);
      if (w.needsKey && !key) throw new SearchError(`${w.name} needs your key. Enter it in Settings › Discovery services.`, 'key');
      const gateway = send(w);
      return { ...(await w.ask(words, page, key, { send: (r) => gateway.request(r), turns, signal: this.webStop.signal })), service: w.name };
    });
  }

  /** A key for OpenAlex or Semantic Scholar, kept like every other secret; null removes it (Run 4 W3). */
  async setDiscoveryKey(service: 'openalex' | 'semanticscholar', key: string | null): Promise<void> {
    if (!this.web) throw new UnavailableError('This installation has no network access for searches outside the library. Search in your library instead.');
    const clean = key?.trim() ?? '';
    if (/[^\x21-\x7e]/.test(clean) || clean.length > 500) throw new RefusedError('A key has no spaces or special characters. Copy it again.');
    await this.keySecret((x) => (clean ? x.set(discoveryKeyName(service), clean) : x.delete(discoveryKeyName(service))));
    this.change(() => this.writeSettings({ ...(LocalCore.readSetting<Partial<AppSettings>>(this.app, 'settings') ?? {}), discoveryKeys: { ...this.settings().discoveryKeys, [service]: clean !== '' } }));
    this.scholarlyHere?.get(service)?.keyChanged(service);
  }

  /** The e-mail address Crossref asks for in its polite pool; empty sends none (Run 4 W3). */
  async setCrossrefMailto(address: string): Promise<void> {
    const a = address.trim();
    if (a && (a.length > 254 || !/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/.test(a))) throw new RefusedError('This is not an e-mail address. Check it, or leave the field empty.');
    this.change(() => this.writeSettings({ ...(LocalCore.readSetting<Partial<AppSettings>>(this.app, 'settings') ?? {}), crossrefMailto: a }));
  }

  /** What OpenAlex said of its budget in its last answer, in words; null before it said anything. */
  discoveryBudget(): DiscoveryBudget | null {
    const b: Budget | null = this.scholarlyHere?.get('openalex')?.budget() ?? null;
    return b && budgetView(b);
  }

  stopWebSearch(): void {
    this.webStop.abort();
    this.webStop = new AbortController();
  }

  /** Zotero plans read and not yet applied; at most two (one dialog). */
  private readonly zoteroPlans = new Map<Id, FetchedPlan>();

  /** Runs a Zotero read, with its failures said as a refusal the dialog shows. */
  private async zotero<T>(fn: (api: ZoteroLocalApi) => Promise<T>): Promise<T> {
    if (!this.zoteroApi) throw new RefusedError('This installation cannot reach Zotero. Export a BibTeX or RIS file from Zotero and use Import references instead.');
    try {
      return await fn(this.zoteroApi);
    } catch (e) {
      if (e instanceof ZoteroUnavailableError || e instanceof ZoteroPlanError) throw new RefusedError(e.message);
      if (e instanceof GatewayDeniedError) throw new RefusedError(e.message);
      if (e instanceof GatewayFailedError) {
        throw new RefusedError(
          // Only the chosen collections are read (Run 4 W2.2, ADR 0047), so fewer of them is advice that helps (review R4-1-15).
          e.outcome === 'timeout' ? 'Zotero did not answer in time. It may be busy syncing or indexing: wait until its sync icon stops, then Try again; what was read is kept. If it persists, choose fewer collections, or export a BibTeX or RIS file from Zotero and use Import references.'
            : e.outcome === 'too-large' ? 'One of Zotero’s answers was larger than 64 MB, more than ResearchBase reads. Export a BibTeX or RIS file from Zotero and use Import references instead.'
              : 'Zotero is not reachable. Start Zotero and allow other applications on this computer to communicate with it (Zotero settings, Advanced).',
        );
      }
      throw e;
    }
  }

  /** A read of Zotero under way (Run 4 W2.3): its progress, and a way to stop it. One at a time. */
  private zoteroRead: { progress: ZoteroReadProgressView; stop: AbortController } | null = null;
  zoteroReadProgress(): ZoteroReadProgressView | null { return this.zoteroRead ? { ...this.zoteroRead.progress } : null; }
  stopZoteroRead(): void { if (this.zoteroRead) { this.zoteroRead.progress.stopping = true; this.zoteroRead.stop.abort(); } }

  /** Runs a read of Zotero with progress and *Stop*; what was read stays for *Try again* (Run 4 W2.3 to W2.5). */
  private async zoteroReading<T>(fn: (api: ZoteroLocalApi) => Promise<T>, timings?: ZoteroTimingView[]): Promise<T> {
    if (this.zoteroRead) throw new RefusedError('Zotero is being read already. Wait until it is done, or stop it.');
    const stop = new AbortController();
    const read = { progress: { phase: 'collections' as ZoteroReadProgressView['phase'], read: 0, total: null as number | null, asking: '', stopping: false }, stop };
    this.zoteroRead = read;
    try {
      return await this.zotero((api) => api.reading({ signal: stop.signal, progress: (p) => { read.progress = { ...p, stopping: read.progress.stopping }; }, ...(timings ? { timings, fresh: true } : {}) }, () => fn(api)));
    } finally {
      this.zoteroRead = null;
    }
  }

  /** Whether Zotero can be read now, and if not, why and what to do (Run 4 W2.1). Nothing is imported. */
  async zoteroCheck(): Promise<ZoteroCheckView> {
    if (!this.zoteroApi) throw new RefusedError('This installation cannot reach Zotero. Export a BibTeX or RIS file from Zotero and use Import references instead.');
    return this.zoteroApi.check();
  }

  /**
   * Times each request of a read of Zotero without importing anything (Run 4 W2.0): counts and times only, shown here and
   * sent nowhere. The person may copy it for a report.
   */
  async zoteroMeasure(input: { library: string; collectionKeys: string[] | null }): Promise<ZoteroMeasureView> {
    const timings: ZoteroTimingView[] = [];
    const t0 = Date.now();
    let failed: string | null = null;
    let entries = 0;
    try {
      entries = await this.zoteroReading(async (api) => {
        const lib = (await api.libraries()).find((l) => l.path === input.library);
        if (!lib) throw new ZoteroPlanError('That Zotero library is no longer available. Open the dialog again.');
        const { collections } = await api.collections(lib);
        const keys = input.collectionKeys === null ? null : [...selectionWithDescendants(zoteroTree(collections).roots, input.collectionKeys)];
        const got = keys === null ? await api.items(lib, { includeTrashed: true }) : await api.collectionItems(lib, keys);
        return got.items.length + got.skipped;
      }, timings);
    } catch (e) {
      failed = e instanceof Error ? e.message : String(e);
    }
    return { timings: timings.slice(0, 5_000), entries, ms: Date.now() - t0, slowest: Math.max(0, ...timings.map((t) => t.ms)), failed };
  }

  /** The Zotero libraries on this computer and their collection trees, read from Zotero's local API (REQ-ZOT-01). */
  async zoteroLibraries(): Promise<ZoteroLibraryView[]> {
    return (await this.zotero((api) => zoteroLibraries(api))).map((l) => ({ ...l, before: this.zoteroProject(l.id) }));
  }

  /**
   * Reads a Zotero library and plans importing the chosen collections (with their subcollections) or the whole
   * library, without writing anything (REQ-ZOT-02 to REQ-ZOT-06): new items, updates, possible duplicates, items
   * removed at the source, and what is not imported.
   */
  async planZotero(input: { library: string; collectionKeys: string[] | null }): Promise<ZoteroPlanView> {
    const works = this.list<Work>('work');
    // Papers in Trash keep their links, so their items are not imported again silently (review M10-01). A paper
    // merged into another is in Trash too, but its links moved with the merge.
    const trashed = this.trashedWorks();
    const titles = new Map([...trashed, ...works].map((w) => [w.id, w.title]));
    const links = this.list<StoredSourceLink>('zotero-link').filter((l) => titles.has(l.workId));
    const erased = new Set(this.list<ErasedSource>('zotero-erased').flatMap((e) => (e.library === input.library ? [e.itemKey] : [])));
    const partOf = new Map(this.list<WorkVersion>('version').flatMap((v) => (v.from?.library === input.library ? [[v.from.key, v.workId] as const] : [])));
    const f = await this.zoteroReading((api) => fetchZoteroPlan(api, {
      planId: uuidv7(), library: input.library, collectionKeys: input.collectionKeys, links, works, trashed, erased, partOf, before: this.zoteroProject(input.library),
      titleOf: (id) => titles.get(id) || 'Untitled paper', inText: (id, family, year) => this.saysInFront(id, family, year),
    }));
    this.zoteroPlans.set(f.view.planId, f);
    for (const old of this.zoteroPlans.keys()) if (this.zoteroPlans.size > 2) this.zoteroPlans.delete(old);
    return f.view;
  }

  /** The project a library of Zotero was imported into last, while it is there. */
  private zoteroProject(library: string): Id | null {
    return this.list<ZoteroCollectionLink>('zotero-collection').filter((l) => l.library === library && this.personal.records.get(l.projectId)).at(-1)?.projectId ?? null;
  }

  /** Whether the first two pages of a paper's PDF name this person and this year. */
  private saysInFront(workId: Id, family: string, year: number): boolean {
    const front = ` ${normTitle(this.readablePdf(workId)?.map.pages.slice(0, 2).map((p) => p.text).join(' ') ?? '')} `;
    const name = normTitle(family);
    return !!name && front.includes(` ${name} `) && front.includes(String(year));
  }

  private planNamed(planId: Id): FetchedPlan {
    const f = this.zoteroPlans.get(planId);
    if (!f) throw new RefusedError('That Zotero import is no longer open; preview it again.');
    return f;
  }

  /** Once the person allowed the folders: the same plan, knowing which of Zotero's files are here already (U-06). */
  async compareZotero(planId: Id, allowed: ZoteroAllowed): Promise<ZoteroPlanView> {
    const f = this.planNamed(planId);
    if (allowed.linked.some((p) => !f.plan.folders.linked.some((x) => x.path === p))) throw new RefusedError('The import names a folder that was not shown. Close the window and start the import again.');
    const bySize = new Map<number, Map<string, Id[]>>();
    for (const v of this.list<WorkVersion>('version')) {
      const size = this.personal.records.get(v.workId) ? this.personal.files.info(v.fileHash)?.size : undefined;
      if (size === undefined) continue;
      const of = bySize.get(size) ?? bySize.set(size, new Map<string, Id[]>()).get(size)!;
      const ids = of.get(v.fileHash) ?? of.set(v.fileHash, []).get(v.fileHash)!;
      if (!ids.includes(v.workId)) ids.push(v.workId);
    }
    const next = planAgain(f, await filesAlreadyHere(f, allowed, bySize));
    // Closed meanwhile, or used.
    if (this.zoteroPlans.get(planId) === f) this.zoteroPlans.set(planId, next);
    return next.view;
  }

  /** The import that runs; one at a time. */
  private zoteroHere: ZoteroImport | null = null;
  zoteroProgress(): ZoteroProgress | null { return this.zoteroHere?.progress ?? null; }
  stopZotero(): void { this.zoteroHere?.stop(); }
  private get zoteroReportsHere(): ZoteroReports { return new ZoteroReports(this.personal.db); }
  zoteroReports(): ZoteroReportHead[] { return this.zoteroReportsHere.heads(); }

  zoteroReport(id: Id): ZoteroReport {
    const into = new Map(this.list<MergeRecord>('merge').map((m) => [m.mergeId, m.keepId]));
    const r = this.zoteroReportsHere.get(id, (workId) => {
      let at = workId;
      for (let n = 0; n < 20 && into.has(at); n++) at = into.get(at)!;
      return this.personal.records.get(at) ? at : null;
    });
    if (!r) throw new RefusedError('That report is not kept any more. Choose a newer one: the last ten are kept.');
    return r;
  }

  /** Applies a Zotero plan with the user's decisions, in parts (REQ-ZOT-02 to REQ-ZOT-09, D-55, D-107). */
  async applyZotero(planId: Id, decisions: ZoteroDecision[], options: ZoteroApplyOptions): Promise<ZoteroApplyResult> {
    const f = this.planNamed(planId);
    if (this.zoteroHere) throw new RefusedError('An import from Zotero is running already. Wait for it, or stop it.');
    this.checkDestination(options.destination);
    const made = this.madeFromZotero();
    const running = new ZoteroImport({
      files: this.personal.files, reports: this.zoteroReportsHere, change: (fn) => this.change(fn), store: () => this.zoteroStore(made),
      used: (hash) => this.list<WorkVersion>('version').some((v) => v.fileHash === hash) || this.personal.records.list<WorkVersion>('version', { onlyDeleted: true }).some((v) => v.data.fileHash === hash),
      read: (ids) => { if (this.extractor) for (const id of ids) this.queueExtraction(id); },
      copied: (hashes) => {
        const { db } = this.personal;
        if (hashes.length) db.prepare("insert into meta(key, value) values ('copied-files', ?) on conflict(key) do update set value = excluded.value").run(JSON.stringify(hashes));
        else db.prepare("delete from meta where key = 'copied-files'").run();
      },
      now: () => this.now(), closed: () => this.closed, log: (e) => this.log(e),
    }, f, uuidv7());
    this.zoteroHere = running;
    try {
      running.check(decisions, options);
      let { destination } = options;
      const name = destination.newProject?.trim();
      if (name) destination = { projectId: await this.createProject({ workspaceId: this.personal.workspace.id, name, description: '', visibility: 'private' }), collectionId: null };
      const r = await running.run(decisions, { ...options, destination });
      if (this.closed) return r;
      this.zoteroPlans.delete(planId);
      this.change(() => this.notify(r.stopped ? 'info' : 'success', `${r.stopped ? 'The import stopped. ' : ''}${importSaid(r, f.library.name)}`));
      return r;
    } catch (e) {
      if (e instanceof ZoteroPlanError) throw new RefusedError(e.message);
      throw e;
    } finally {
      this.zoteroHere = null;
    }
  }

  /** Which record was made from which entry of Zotero, also one the person removed since; one that is there counts first. */
  private madeFromZotero(): Map<string, Id> {
    const rows = this.personal.db.prepare(`select id, type, coalesce(json_extract(data, '$.from.library'), json_extract(data, '$.origin.library')) library, coalesce(json_extract(data, '$.from.key'), json_extract(data, '$.origin.itemKey')) key
      from record where type in ('version', 'annotation', 'note', 'wiki') order by deleted_at is null, id`).all() as { id: Id; type: string; library: string | null; key: string | null }[];
    return new Map(rows.flatMap((x) => (x.library && x.key ? [[`${x.type}|${x.library}|${x.key}`, x.id] as const] : [])));
  }

  /** Annotations of Zotero that waited for the text of their PDF. */
  private placeZoteroMarks(versionId: Id, map: PageTextMap | null): void {
    for (const w of [...this.list<WaitingMarks>('zotero-marks')]) {
      if (w.versionId !== versionId) continue;
      const v = this.personal.records.get<WorkVersion>(versionId)?.data;
      const lines: LineChange[] = [];
      if (map && v) {
        for (const m of w.marks) {
          const a = markToAnnotation(m, map, versionId, v.workId, w.library, { newId: () => uuidv7(), ownerId: () => this.ownerId(), now: () => this.now() });
          if (a) this.put('annotation', a);
          lines.push({ key: m.key, result: a ? 'new' : 'failed', reason: a ? '' : NO_SUCH_PAGE });
        }
        this.personal.records.erase([w.id]);
      } else for (const m of w.marks) lines.push({ key: m.key, result: 'failed', reason: 'The text of its PDF could not be read, so its place is not known yet. Choose “Read again” in the paper’s details.' });
      this.zoteroReportsHere.later(w.library, lines);
    }
  }

  /** The person's own annotations on some papers, for someone who asks about them without opening the reader. */
  ownAnnotations(workIds: readonly Id[]): Annotation[] {
    const ids = new Set(workIds);
    return this.list<Annotation>('annotation').filter((a) => ids.has(a.workId));
  }

  /** A paper's notes (D-55), oldest first. Plain text: the interface shows them as text, never as markup. */
  paperNotes(workId: Id): PaperNote[] {
    return this.list<PaperNote>('note').filter((n) => n.workId === workId).slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /**
   * What the person wrote and how they arranged it, for an export in documented formats (REQ-GEN-10): of some papers,
   * or with null of the whole library with its projects, pages and ideas. Papers in Trash are left out. Of papers of
   * groups only the person's own words: their quotations are the group's (ADR 0023).
   */
  writtenRecords(workIds: readonly Id[] | null): WrittenRecords {
    const live = new Set(this.list<Work>('work').map((w) => w.id));
    const wanted = workIds ? new Set(workIds.filter((id) => live.has(id))) : live;
    const of = <T extends { workId: Id }>(type: string) => this.list<T>(type).filter((x) => wanted.has(x.workId));
    const all = <T>(type: string): T[] => (workIds ? [] : [...this.list<T>(type)]);
    const about = <T extends { workId: Id }>(type: string, id: Id) => this.list<T>(type).filter((x) => x.workId === id).map((data) => ({ type, data }));
    const tags = workIds ? new Set(this.list<Work>('work').flatMap((w) => (wanted.has(w.id) ? w.tags : []))) : null;
    return {
      projects: all<Project>('project'), collections: all<Collection>('collection'), memberships: workIds ? [] : of<Membership>('membership'),
      tags: this.list<Tag>('tag').filter((t) => !tags || tags.has(t.id)), savedSearches: all<SavedSearch>('saved-search'),
      versions: of<WorkVersion>('version').map(({ id, workId, label, kind, fileName, fileHash, pages }) => ({ id, workId, label, kind, fileName, fileHash, pages })),
      annotations: of<Annotation>('annotation'), notes: of<PaperNote>('note').sort((a, b) => a.createdAt.localeCompare(b.createdAt)), readers: of<ReaderState>('reader'),
      nuggets: of<Nugget>('nugget'), nuggetLinks: of<NuggetLink>('nugget-link'), problems: all<OpenProblem>('problem').filter((p) => !p.workId || !this.groupPaper(p.workId)), ideas: all<Idea>('idea'), tables: all<ComparisonTable>('table'), mergedPapers: [...this.mergedPapers()], pages: all<WikiPage>('wiki'),
      groupPapers: all<GroupPaperRecord>('group-paper').map((p) => ({
        group: p.groupName, citation: { title: p.citation.title, authors: p.citation.authors, year: p.citation.year, ...(p.citation.doi ? { doi: p.citation.doi } : {}) },
        notes: keptNotes(p, [...about<Annotation>('annotation', p.id), ...about<ReaderState>('reader', p.id), ...about<PaperNote>('note', p.id), ...about<AiFragment>('ai', p.id), ...TAKEN_AS.flatMap((type) => about<{ workId: Id }>(type, p.id))], this.ownerId()),
      })).filter((p) => p.notes.length > 0),
    };
  }

  /** Where a paper was imported from, with Zotero's removal mark (review M10-08). */
  paperSources(workId: Id): PaperSource[] {
    return this.list<StoredSourceLink>('zotero-link')
      .filter((l) => l.workId === workId)
      .map((l) => ({ kind: 'zotero' as const, library: l.library.startsWith('groups/') ? ('group' as const) : ('personal' as const), removedAtSource: l.removedAtSource }));
  }

  /** The Zotero import's view of the records, for one part of it. `made`: from `madeFromZotero`, for the whole import. */
  private zoteroStore(made: Map<string, Id>): ZoteroStore {
    const tags = new Map<string, Id>();
    for (const tg of this.list<Tag>('tag')) if (!tags.has(tg.name.toLowerCase())) tags.set(tg.name.toLowerCase(), tg.id);
    const ms = new Map<Id, { recordId: Id; m: Membership }[]>();
    for (const x of this.memberships()) (ms.get(x.m.workId) ?? ms.set(x.m.workId, []).get(x.m.workId)!).push(x);
    const named = (library: string, key: string) => `${library}|${key}`;
    const links = new Map(this.list<StoredSourceLink>('zotero-link').flatMap((l) => (l.instance === 'local' ? [[named(l.library, l.itemKey), l] as const] : [])));
    return {
      now: () => this.now(),
      ownerId: () => this.ownerId(),
      workspaceId: () => this.personal.workspace.id,
      newId: () => uuidv7(),
      work: (id) => {
        const r = this.personal.records.get<Work>(id);
        return r && r.meta.type === 'work' ? r.data : null;
      },
      inTrash: (id) => {
        const r = this.personal.records.get<Work>(id, { includeDeleted: true });
        return !!r && r.meta.type === 'work' && !!r.meta.deletedAt;
      },
      restoreWork: (id) => {
        // A paper merged into another is restored only from Trash, which separates the two again.
        if (this.list<MergeRecord>('merge').some((m) => m.mergeId === id)) return false;
        if (this.personal.records.get(id, { includeDeleted: true })?.meta.type !== 'work' || !this.personal.records.restore(id)) return false;
        this.reindexFulltext(id);
        return true;
      },
      putWork: (w) => this.putWork(w),
      link: (library, itemKey) => links.get(named(library, itemKey)) ?? null,
      putLink: (l) => { this.put('zotero-link', l); links.set(named(l.library, l.itemKey), l); },
      forgive: (library, itemKey) => {
        const ids = this.list<ErasedSource>('zotero-erased').flatMap((e) => (e.library === library && e.itemKey === itemKey ? [e.id] : []));
        if (ids.length) this.personal.records.erase(ids);
      },
      tagId: (name) => {
        const n = name.trim().slice(0, 100);
        let id = tags.get(n.toLowerCase());
        if (id === undefined) { id = this.put('tag', { id: uuidv7(), name: n }).id; tags.set(n.toLowerCase(), id); }
        return id;
      },
      collectionLinks: () => [...this.list<ZoteroCollectionLink>('zotero-collection')],
      putCollectionLink: (l) => { this.put('zotero-collection', l); },
      removeCollectionLink: (id) => { this.personal.records.remove(id); },
      collection: (id) => {
        const r = this.personal.records.get<Collection>(id);
        return r && r.meta.type === 'collection' ? r.data : null;
      },
      createCollection: (c) => { this.put('collection', c); },
      memberships: (workId) => (ms.get(workId) ?? []).map((x) => x.m),
      addMembership: (m) => {
        const recordId = this.personal.records.put('membership', m, { ownerId: this.ownerId() }).meta.id;
        (ms.get(m.workId) ?? ms.set(m.workId, []).get(m.workId)!).push({ recordId, m });
      },
      removeMembership: (workId, projectId, collectionId) => {
        const list = ms.get(workId) ?? [];
        for (const x of list) if (x.m.projectId === projectId && x.m.collectionId === collectionId) this.personal.records.remove(x.recordId);
        ms.set(workId, list.filter((x) => !(x.m.projectId === projectId && x.m.collectionId === collectionId)));
      },
      made: <K extends keyof Remembered>(type: K, library: string, key: string) => {
        const id = made.get(`${type}|${library}|${key}`);
        const r = id ? this.personal.records.get<Remembered[K]>(id, { includeDeleted: true }) : null;
        return r ? { data: r.data, gone: !!r.meta.deletedAt } : null;
      },
      put: (type, data) => {
        this.put(type, data);
        const { from, origin } = data as Partial<Pick<WorkVersion, 'from'> & Pick<PaperNote, 'origin'>>;
        const at = from ?? (origin?.kind === 'zotero' ? { library: origin.library, key: origin.itemKey } : null);
        if (at) made.set(`${type}|${at.library}|${at.key}`, data.id);
      },
      versions: (workId) => this.list<WorkVersion>('version').filter((v) => v.workId === workId),
      fileSize: (hash) => this.personal.files.info(hash)?.size ?? null,
      otherWith: (hash, workId) => this.list<WorkVersion>('version').find((v) => v.fileHash === hash && v.workId !== workId && this.personal.records.get(v.workId))?.workId ?? null,
      addVersion: (v, pdf) => {
        this.fileOk.set(v.fileHash, true);
        this.fileOkRev++;
        this.put('version', { ...v, ...(pdf && this.extractor ? { text: { state: 'pending' as const } } : {}) } satisfies WorkVersion);
        made.set(`version|${v.from!.library}|${v.from!.key}`, v.id);
      },
      text: (versionId) => this.readTextMapOrNull(versionId),
      waiting: (versionId) => this.list<WaitingMarks>('zotero-marks').find((w) => w.versionId === versionId) ?? null,
      putWaiting: (w) => { this.put('zotero-marks', w); },
      pageTitle: (wanted) => {
        const t = wanted.replace(/[[\]|#\s]+/g, ' ').trim().replace(/^paper:/i, '').trim().slice(0, 100).trim() || 'Note from Zotero';
        const pages = this.list<WikiPage>('wiki');
        for (let n = 1; ; n++) {
          const title = n === 1 ? t : `${t} (${n})`;
          if (!titleProblem(pages, { audience: { kind: 'private' } }, title)) return title;
        }
      },
    };
  }

  importAbort(uploadId: Id): void {
    this.uploads.get(uploadId)?.u.abort();
    this.uploads.delete(uploadId);
  }

  /** Creates the paper and its version for a stored PDF. */
  private registerImport(hash: string, size: number, fileName: string, destination: { projectId: Id | null; collectionId: Id | null }): { workId: Id; duplicate: boolean } {
    const created = this.change(() => {
      this.fileOk.set(hash, true);
      this.fileOkRev++;
      // Nothing is invented (review M1-01): no year, no status, no citation count and no key until the details are
      // reviewed. The title comes from the file name and is marked for review.
      const work: Work = {
        id: uuidv7(), workspaceId: this.personal.workspace.id, entryType: 'misc', title: titleFromFileName(fileName), authors: [], year: null, venue: '', abstract: '',
        citationKey: '', keyAliases: [], keySource: 'researchbase', status: 'unknown', tags: [], addedAt: this.now(), addedBy: this.ownerId(),
        importedFrom: 'pdf', hasBody: false, citationCount: null, topics: [], metadataReview: 'file-name', fieldSources: { title: 'file-name' },
      };
      this.putWork(work);
      const version: WorkVersion = {
        id: uuidv7(), workId: work.id, label: 'Original', fileHash: hash, pages: 0, sizeMb: Math.round((size / 1048576) * 100) / 100,
        addedAt: this.now(), kind: 'pdf', fileName: baseName(fileName), ...(this.extractor ? { text: { state: 'pending' as const } } : {}),
      };
      this.put('version', version);
      if (destination.projectId) {
        this.personal.records.put('membership', { workId: work.id, projectId: destination.projectId, collectionId: destination.collectionId, addedBy: this.ownerId(), addedAt: this.now() } satisfies Membership, { ownerId: this.ownerId() });
      }
      this.act('imported', { kind: 'work', id: work.id }, destination.projectId);
      return { workId: work.id, versionId: version.id };
    });
    if (this.extractor) this.queueExtraction(created.versionId);
    return { workId: created.workId, duplicate: false };
  }

  // ------------------------------------------------------------------ PDF text (extractor process)

  /** The papers to look for in reference lists: also one that was merged into another, under whose title or DOI others cite it. */
  private citable(): readonly Work[] {
    const [works, merges] = [this.list<Work>('work'), this.list<MergeRecord>('merge')];
    return this.memo('citable', [works, merges], () => [...works, ...merges.flatMap((m) => { const w = this.personal.records.get<Work>(m.mergeId, { includeDeleted: true }); return w ? [w.data] : []; })]);
  }

  /** What was found when the window was last told. */
  private citationsShown = 0;
  private citationsTold = 0;
  private lookedAt: readonly unknown[] = [];
  private looking: Promise<void> | null = null;
  /** The window was told that lists are still being looked through: it is told when that ends. */
  private saidLooking = false;

  /** Looks for citations in the background while something is new; nothing is done when no paper and no text changed. */
  private lookForCitations(): void {
    const now = [this.list<Work>('work'), this.list<WorkVersion>('version'), this.list<MergeRecord>('merge')];
    if (this.looking || this.closed || sameItems(this.lookedAt, now)) return;
    this.looking = (async () => {
      let more = true;
      while (more) {
        await new Promise<void>((r) => setImmediate(r));
        if (this.closed) return;
        this.lookedAt = [this.list<Work>('work'), this.list<WorkVersion>('version'), this.list<MergeRecord>('merge')];
        more = this.citations.step(this.citable());
        if (!more && this.saidLooking) { this.saidLooking = false; this.citations.rev++; }
        // A large library is told about what was found now and then, not after each step.
        if (this.citations.rev !== this.citationsShown && (!more || Date.now() - this.citationsTold > 1000)) {
          this.change(() => { this.citationsShown = this.citations.rev; });
          this.citationsTold = Date.now();
        }
      }
    })().catch((e) => this.log(e)).finally(() => { this.looking = null; if (!this.closed) this.lookForCitations(); });
  }

  /** Resolves when every citation that can be found now was found (tests and measurements). */
  async whenCitationsFound(): Promise<void> {
    this.lookForCitations();
    while (this.looking) await this.looking;
  }

  /** Long work in short pieces, with other work between them. */
  private async inPieces<T>(work: Generator<undefined, T>): Promise<T> {
    for (let until = Date.now() + 12; ;) {
      const r = work.next();
      if (r.done) return r.value;
      if (Date.now() < until) continue;
      await new Promise<void>((go) => setImmediate(go));
      until = Date.now() + 12;
    }
  }

  /** What is known between these papers and the rest of the library (REQ-GRF-01, REQ-GRF-02, REQ-GRF-07); nothing is asked elsewhere. */
  async paperLinks(workIds: readonly Id[], similar: Similar): Promise<PaperLinks> {
    const [works, versions, merged] = [this.list<Work>('work'), this.list<WorkVersion>('version'), this.mergedPapers()];
    const known = this.memo('papersOfVersions', [works, versions, merged], () => {
      const live = new Set(works.map((w) => w.id));
      return { live, of: new Map(versions.filter((v) => live.has(v.workId)).map((v) => [v.id, v.workId])), into: new Map(merged.map((m) => [m.from, m.to])) };
    });
    const { live, into } = known;
    const asked = new Set(workIds.filter((w) => live.has(w)));
    const { edges, listed } = this.citations.around(asked, known);
    // Details that were read from a PDF and never confirmed can be another paper's: a citation found by them says so.
    const unchecked = this.memo('unchecked', [works], () => new Set(works.filter((w) => w.metadataReview).map((w) => w.id)));
    for (const e of edges) if (unchecked.has(e.to)) e.unchecked = true;
    const cited = edges.filter((e) => asked.has(e.from));
    const between = (e: CitationEdge) => live.has(e.from) && live.has(e.to) && (asked.has(e.from) || asked.has(e.to));
    // A proposal is words of a model: not there where AI is off for either paper (READ-MODE-05).
    // The rules are asked only about what is wanted here; a paper in Trash has none (review M39-01).
    const proposed = this.list<AiFragment>('ai').flatMap((f) => {
      if (f.kind !== 'link' || f.decision) return [];
      const targetId = into.get(String(f.meta?.targetId)) ?? String(f.meta?.targetId);
      return live.has(f.workId) && live.has(targetId) && (asked.has(f.workId) || asked.has(targetId)) && this.aiHere?.shows(f) && this.aiHere.on(targetId) ? [{ ...f, meta: { ...f.meta, targetId } } as AiFragment] : [];
    });
    this.lookForCitations();
    const looking = this.looking !== null;
    this.saidLooking ||= looking;
    const alike = similar === 'no' ? [] : await this.inPieces(sharedReferences(similar === 'among' ? cited : this.citations.around(new Set(cited.map((e) => e.to)), known).edges, asked));
    return { listed, looking, edges: [...edges, ...madeLinks(this.list<NuggetLink>('nugget-link')).filter(between), ...proposedLinks(proposed), ...alike] };
  }

  /**
   * The reference lists of a group's papers that one membership read here, so that no text is read twice; `cited` is what
   * they name of the papers as they are now. In memory only, and gone with the access.
   */
  private readonly citedInGroup = new Map<string, { memberId: string; key: string; index: CitableIndex; asked: number; texts: Map<string, { list: ReferenceList | null; cited?: Citation[] | null }> }>();

  /**
   * What is known between a group's papers (REQ-GRF-09, ADR 0036): only those this membership sees, from texts that were
   * read on this computer and may be used now, and from the person's own copies of the same papers. It is worked out
   * each time, written nowhere and told nobody, so nothing of it outlasts the access. A later question ends an earlier one.
   */
  async groupLinks(workspaceId: string, similar: boolean): Promise<GroupLinks> {
    const { papers, memberId } = await this.group((g) => g.library(workspaceId));
    const own = new Map<string, Id[]>();
    // An identifier that was read from a PDF and never confirmed can be another paper's (review M43-04).
    for (const w of this.list<Work>('work')) if (!w.metadataReview) for (const m of paperMarks(w)) own.set(m, [...(own.get(m) ?? []), w.id]);
    const read = new Set(this.list<GroupPaperRecord>('group-paper').map((p) => p.id));
    const mine = papers.flatMap((p) => {
      const here = groupPaperId(workspaceId, memberId, p.id);
      return [...new Set([...paperMarks(p).flatMap((m) => own.get(m) ?? []), ...(read.has(here) ? [here] : [])])].map((workId) => ({ paperId: p.id, workId }));
    });
    const copies = new Map<Id, Id[]>();
    for (const m of mine) copies.set(m.paperId, [...(copies.get(m.paperId) ?? []), m.workId]);
    const texts = new Map<Id, Id[]>();
    for (const v of this.list<WorkVersion>('version')) texts.set(v.workId, [...(texts.get(v.workId) ?? []), v.id]);

    const key = JSON.stringify(papers.map((p) => [p.id, p.title, p.year, p.doi, p.arxiv, p.authors[0]?.family]));
    let known = this.citedInGroup.get(workspaceId);
    if (known?.memberId !== memberId) this.citedInGroup.set(workspaceId, (known = { memberId, key: '', index: new CitableIndex([]), asked: 0, texts: new Map() }));
    if (known.key !== key) {
      Object.assign(known, { key, index: new CitableIndex(papers) });
      for (const t of known.texts.values()) delete t.cited;
    }
    const mem = known;
    const turn = ++mem.asked;
    const used = new Set<string>();
    const citedIn = (versionId: Id, paperId: Id, text: () => PageTextMap | null): Citation[] | null => {
      if (mem.asked !== turn) throw new RefusedError('The group’s papers were asked about again. Look at the new answer.');
      const at = `${paperId} ${versionId}`;
      let t = mem.texts.get(at);
      if (!t) {
        const map = text();
        if (!map) return null;
        mem.texts.set(at, (t = { list: referenceList(map) }));
      }
      used.add(at);
      return (t.cited ??= t.list && mem.index.citedIn(t.list, paperId));
    };
    const groups = this.groupsHere;
    const { edges, listed } = await this.inPieces((function* (textOf: (id: Id) => PageTextMap | null) {
      const edges = new Map<string, CitationEdge>();
      const listed = new Set<Id>();
      for (const p of papers) {
        const take = (found: Citation[] | null, source: string) => {
          if (found) listed.add(p.id);
          for (const c of found ?? []) {
            const id = `cites:${p.id}:${c.to}`;
            if (!edges.has(id)) edges.set(id, { id, from: p.id, to: c.to, kind: 'cites', source, evidence: 'reference-matched', by: c.by, page: c.page });
          }
        };
        yield undefined;
        for (const v of groups?.readable(workspaceId, memberId, p.id) ?? []) if (v.kind === 'pdf') { take(citedIn(v.id, p.id, () => groups!.textHere(workspaceId, memberId, p.id, v.id)), 'its own reference list'); yield undefined; }
        for (const id of copies.get(p.id) ?? []) for (const v of texts.get(id) ?? []) { take(citedIn(v, p.id, () => textOf(v)), 'the reference list of your own copy'); yield undefined; }
      }
      return { edges: [...edges.values()], listed };
    })((id) => this.readTextMapOrNull(id)));
    // What this time did not ask for is of a file that is no longer shared, or of a copy that is gone (review M43-03).
    if (mem.asked === turn) for (const at of mem.texts.keys()) if (!used.has(at)) mem.texts.delete(at);
    const alike = similar ? await this.inPieces(sharedReferences(edges)) : [];

    const paperOf = new Map(mine.map((m) => [m.workId, m.paperId]));
    const made = madeLinks(this.list<NuggetLink>('nugget-link').flatMap((l) => {
      const [from, to] = [paperOf.get(l.workId), paperOf.get(l.target.id)];
      return l.target.kind === 'work' && from && to && from !== to ? [{ ...l, workId: from, target: { ...l.target, id: to } }] : [];
    }));
    // Asked again: what went away meanwhile is not shown.
    const now = new Set(await this.group((g) => g.paperIds(workspaceId)));
    return {
      edges: [...edges, ...made, ...alike].filter((e) => now.has(e.from) && now.has(e.to)), listed: [...listed].filter((id) => now.has(id)), mine: mine.filter((m) => now.has(m.paperId)),
    };
  }

  private queueExtraction(versionId: Id): void {
    this.extracting = this.extracting.then(() => this.extractVersion(versionId)).catch((e) => this.log(e));
  }

  /** Resolves when the PDFs queued so far have been read (tests, and before closing). */
  whenTextReady(): Promise<void> {
    return this.extracting;
  }

  /** Marks a version's text to be read again, keeping the count of failed attempts. */
  private setTextPending(versionId: Id): void {
    const cur = this.personal.records.get<WorkVersion>(versionId, { includeDeleted: true });
    if (!cur || cur.meta.type !== 'version' || cur.data.text?.state !== 'failed') return;
    this.personal.records.put('version', { ...cur.data, text: { state: 'pending', attempts: cur.data.text.attempts ?? 1 } } satisfies WorkVersion, { id: versionId, ownerId: this.ownerId(), visibility: cur.meta.visibility, keepDeleted: true });
  }

  /** "Read again" in Details: another reading of a version whose text could not be read (review M2-05). */
  async retryExtraction(versionId: Id): Promise<void> {
    if (!this.extractor) throw new RefusedError('Reading PDF text is not available in this build. Enter the details yourself.');
    this.change(() => {
      const v = this.personal.records.get<WorkVersion>(versionId);
      if (!v || v.meta.type !== 'version' || v.data.text?.state !== 'failed') throw new RefusedError('That file is not waiting for another reading. Choose “Read the PDFs again” in the table of details.');
      if (!this.personal.records.get(v.data.workId)) throw new RefusedError('That paper is in Trash. Restore it from Trash first.');
      this.setTextPending(versionId);
    });
    this.queueExtraction(versionId);
  }

  /**
   * Reads a version's text in the extractor, stores the page text map, indexes the full text and, while the details
   * of the paper are still unchecked, proposes those the PDF carries, marked as read from the PDF.
   */
  private async extractVersion(versionId: Id): Promise<void> {
    if (!this.extractor || this.closed) return;
    const v = this.personal.records.get<WorkVersion>(versionId, { includeDeleted: true })?.data;
    if (!v || v.text?.state !== 'pending') return;
    // The extractor reads the stored file itself and checks its hash (review scenario 6: no copy through the core).
    const r = await this.extractor.extract({ path: path.resolve(this.personal.files.pathOf(v.fileHash)), hash: v.fileHash });
    if (this.closed) return;
    this.change(() => {
      const cur = this.personal.records.get<WorkVersion>(versionId, { includeDeleted: true });
      if (!cur || cur.data.text?.state !== 'pending') return;
      const visibility = cur.meta.visibility;
      if (!r.ok) {
        const attempts = (cur.data.text?.state === 'pending' ? cur.data.text.attempts ?? 0 : 0) + 1;
        this.personal.records.put('version', { ...cur.data, text: { state: 'failed', reason: r.message, code: r.code, attempts } } satisfies WorkVersion, { id: versionId, ownerId: this.ownerId(), visibility, keepDeleted: true });
        this.placeZoteroMarks(versionId, null);
        return;
      }
      this.personal.db.prepare('insert or replace into text_map(version_id, file_hash, extractor, page_count, map, created_at, info) values (?, ?, ?, ?, ?, ?, ?)')
        .run(versionId, cur.data.fileHash, `${r.map.extractor.library}@${r.map.extractor.version}`, r.map.pageCount, gzipSync(Buffer.from(JSON.stringify(r.map), 'utf8')), this.now(), r.embedded ? keptInfo(r.embedded) : null);
      this.citations.textRead(versionId);
      this.personal.records.put('version', {
        ...cur.data, pages: r.map.pageCount, text: { state: 'ready', pages: r.map.pages.length, truncatedAfter: r.map.truncated ? r.map.truncated.afterPage : null },
      } satisfies WorkVersion, { id: versionId, ownerId: this.ownerId(), visibility, keepDeleted: true });
      this.placeZoteroMarks(versionId, r.map);
      const w = this.personal.records.get<Work>(cur.data.workId, { includeDeleted: true });
      if (!w) return;
      this.reindexFulltext(w.data.id);
      if (w.data.metadataReview !== 'file-name') return;
      const proposed = applyDetected(w.data, r.metadata, frontOf(r.map));
      if (proposed.metadataReview === 'file-name') return;
      if (w.meta.deletedAt) this.personal.records.put('work', proposed, { id: proposed.id, ownerId: this.ownerId(), visibility: w.meta.visibility, keepDeleted: true });
      else { this.putWork(proposed); this.lookUpNew([proposed.id]); }
    });
  }

  /** The PDF of a paper whose text was read: the first one, which is the paper itself, before later ones. */
  private readablePdf(workId: Id): { map: PageTextMap; info: Embedded } | null {
    const versions = this.list<WorkVersion>('version').filter((v) => v.workId === workId && v.kind === 'pdf').sort((a, b) => a.addedAt.localeCompare(b.addedAt) || a.id.localeCompare(b.id));
    for (const v of versions) {
      const row = this.personal.db.prepare('select map, info from text_map where version_id = ?').get(v.id) as { map: Uint8Array; info: string | null } | undefined;
      if (row) return { map: JSON.parse(gunzipSync(row.map).toString('utf8')) as PageTextMap, info: row.info ? (JSON.parse(row.info) as Embedded) : {} };
    }
    return null;
  }

  async readDetails(workId: Id): Promise<DetectedMetadata | null> {
    this.mustBePaper(workId);
    const pdf = this.readablePdf(workId);
    return pdf && detectMetadata(pdf.info, pdf.map);
  }

  /**
   * What a file says of itself, for texts that 1.0.0-rc.1 read: it kept only the pages. Read from the stored file once; the
   * text stays as it is, since notes are anchored in it.
   */
  private async readEmbedded(workId: Id): Promise<void> {
    if (!this.extractor) return;
    const without = this.personal.db.prepare('select 1 from text_map where version_id = ? and info is null');
    for (const v of this.list<WorkVersion>('version')) {
      if (v.workId !== workId || v.kind !== 'pdf' || !without.get(v.id)) continue;
      const r = await this.extractor.extract({ path: path.resolve(this.personal.files.pathOf(v.fileHash)), hash: v.fileHash });
      if (this.closed) return;
      const info = r.ok && r.embedded ? keptInfo(r.embedded) : null;
      if (info) this.personal.db.prepare('update text_map set info = ? where version_id = ? and info is null').run(info, v.id);
    }
  }

  async readDetailsAgain(workIds: Id[]): Promise<DetailsReadAgain> {
    const out: DetailsReadAgain = { changed: [], same: 0, noText: 0, checked: 0 };
    for (const id of new Set(workIds)) {
      await this.readEmbedded(id);
      if (this.closed) break;
      const pdf = this.readablePdf(id);
      if (!pdf) { out.noText++; continue; }
      const found = detectMetadata(pdf.info, pdf.map);
      this.change(() => {
        const w = this.personal.records.get<Work>(id)?.data;
        if (!w) return;
        if (!w.metadataReview) { out.checked++; return; }
        const next = applyDetected(w, found, frontOf(pdf.map));
        if (JSON.stringify(next) === JSON.stringify(w)) { out.same++; return; }
        this.putWork(next);
        out.changed.push(id);
      });
      // Long lists leave room for the window's other questions.
      await new Promise((r) => setImmediate(r));
      if (this.closed) break;
    }
    return out;
  }

  async takeOffPdf(versionId: Id): Promise<Id> {
    const id = this.change(() => {
      const v = this.getData<WorkVersion>('version', versionId);
      const from = this.getData<Work>('work', v.workId);
      const work: Work = {
        id: uuidv7(), workspaceId: this.personal.workspace.id, entryType: 'misc', title: titleFromFileName(v.fileName), authors: [], year: null, venue: '', abstract: '',
        citationKey: '', keyAliases: [], keySource: 'researchbase', status: from.status, ...(from.aiPolicy ? { aiPolicy: from.aiPolicy } : {}), tags: [], addedAt: this.now(), addedBy: this.ownerId(),
        importedFrom: 'pdf', hasBody: false, citationCount: null, topics: [], metadataReview: 'file-name', fieldSources: { title: 'file-name' },
      };
      const pdf = this.personal.db.prepare('select map, info from text_map where version_id = ?').get(versionId) as { map: Uint8Array; info: string | null } | undefined;
      const map = pdf && (JSON.parse(gunzipSync(pdf.map).toString('utf8')) as PageTextMap);
      // It stays as closed as the paper it was on: its status is not made weaker by what its page says.
      this.putWork({ ...(map ? applyDetected(work, detectMetadata(pdf.info ? (JSON.parse(pdf.info) as Embedded) : {}, map), frontOf(map)) : work), status: from.status });
      this.put('version', { ...v, workId: work.id });
      // What was written on its pages goes with it.
      for (const a of [...this.list<Annotation>('annotation')]) if (a.anchor.versionId === versionId) this.put('annotation', { ...a, workId: work.id });
      const onIt = (x: { versionId?: Id }) => x.versionId === versionId;
      for (const w of [...this.list<WaitingMarks>('zotero-marks')]) if (onIt(w)) this.put('zotero-marks', { ...w, workId: work.id });
      for (const n of [...this.list<Nugget>('nugget')]) if (n.workId === from.id && onIt(n)) this.put('nugget', { ...n, workId: work.id });
      for (const a of [...this.list<AiFragment>('ai')]) if (a.workId === from.id && onIt(a)) this.put('ai', { ...a, workId: work.id });
      const theirs = new Set(this.list<Nugget>('nugget').filter((n) => n.workId === work.id).map((n) => n.id));
      for (const l of [...this.list<NuggetLink>('nugget-link')]) if (l.workId === from.id && (l.nuggetId === null ? onIt(l.here?.at ?? {}) : theirs.has(l.nuggetId))) this.put('nugget-link', { ...l, workId: work.id });
      for (const m of [...this.list<Membership>('membership')]) if (m.workId === from.id) this.personal.records.put('membership', { ...m, workId: work.id, addedAt: this.now() } satisfies Membership, { ownerId: this.ownerId() });
      this.reindexFulltext(from.id);
      this.reindexFulltext(work.id);
      return work.id;
    });
    return id;
  }

  /**
   * The papers open in the reader: only their annotations are in the projection (TC-PERF-02). One set per core, not
   * per window: with two windows, the last to report wins (K-52).
   */
  focusWorks(workIds: Id[]): void {
    const next = new Set(workIds);
    if (next.size === this.focus.size && [...next].every((x) => this.focus.has(x))) return;
    this.change(() => { this.focus = next; });
  }

  /** The page text map of a version, or null while it is being read, if reading failed, or for a version of another kind. */
  readTextMap(versionId: Id): PageTextMap | null {
    const v = this.getData<WorkVersion>('version', versionId);
    // Like readVersion: nothing of a paper in Trash is read (review M2-12).
    if (!this.personal.records.get(v.workId)) throw new RefusedError('That paper is in Trash. Restore it from Trash first.');
    return this.readTextMapOrNull(versionId);
  }

  private readTextMapOrNull(versionId: Id): PageTextMap | null {
    const row = this.personal.db.prepare('select map from text_map where version_id = ?').get(versionId) as { map: Uint8Array } | undefined;
    return row ? (JSON.parse(gunzipSync(row.map).toString('utf8')) as PageTextMap) : null;
  }

  /** `of`: the paper it is for, whose own earlier keys are free for it. */
  private uniqueKey(base: string, of?: Id): string {
    // Those in Trash too: a paper that comes back must still be the only one its key means.
    return freeKey(base, takenKeys([...this.list<Work>('work'), ...this.trashedWorks()], of));
  }
  private mustBeFreeKey(key: string, workId: Id): void {
    const means = (w: Work) => w.id !== workId && [w.citationKey, ...w.keyAliases].some((k) => k && keyMark(k) === keyMark(key));
    const here = this.list<Work>('work').find(means);
    // One in Trash too: it can come back, and a key means one paper (D-101).
    const other = here ?? this.trashedWorks().find(means);
    if (other) throw new RefusedError(`The key “${key}” already means another paper${here ? '' : ' in Trash'}: “${(other.title || 'Untitled').slice(0, 80)}”. Choose another key.`);
  }

  /** Bytes of a stored version, verified against its hash; only for versions of works in this workspace. */
  async readVersion(versionId: Id): Promise<{ bytes: Uint8Array; fileName: string }> {
    const v = this.getData<WorkVersion>('version', versionId);
    if (!this.personal.records.get(v.workId)) throw new RefusedError('That paper is in Trash. Restore it from Trash first.');
    // A plain Uint8Array (PDF.js refuses Node's Buffer subclass), read in parts off the event loop (review M2-02).
    return { bytes: await this.personal.files.readAsync(v.fileHash), fileName: v.fileName };
  }

  search(text: string, limit = 50): SearchHit[] {
    return this.snippetsFor(text, this.rankedRows(text, limit));
  }

  /**
   * The papers a search finds, best first, without snippets (review M3-02). Reading the stored text of 200 papers of
   * 200 KB and building their snippets cost more than the ranking; the interface asks `searchSnippets` for the rows
   * it shows.
   */
  searchIds(text: string, limit = 200): Id[] {
    return this.rankedRows(text, limit).map((r) => r.workId);
  }

  /** Snippets of a search for the given papers (the rows the interface shows), in the order given; at most 60. */
  searchSnippets(text: string, workIds: readonly Id[]): SearchHit[] {
    const rows: { id: number; workId: string }[] = [];
    for (const workId of workIds.slice(0, 60)) {
      const id = this.personal.search.rowOf(workId);
      if (id !== undefined) rows.push({ id, workId });
    }
    return this.snippetsFor(text, rows);
  }

  /** Prepared point lookups of the search, per database (review M5-10: prepared once, not on every search). */
  private readonly lookups = new WeakMap<object, { paperOf: StatementSync; fields: StatementSync }>();
  private searchLookups(): { paperOf: StatementSync; fields: StatementSync } {
    const db = this.personal.db;
    let s = this.lookups.get(db);
    if (!s) {
      s = {
        paperOf: db.prepare('select work_id workId from work_fts_row where row = ?'),
        fields: db.prepare('select title, abstract, fulltext, authors, venue, keys from work_fts where rowid = ?'),
      };
      this.lookups.set(db, s);
    }
    return s;
  }

  private rankedRows(text: string, limit: number): { id: number; workId: string }[] {
    const q = ftsQuery(text);
    if (!q) return [];
    // Review M2-02: identifiers are ranked alone; snippets are built for the rows asked for only. Papers in Trash keep
    // their rows (review M3-01), so the ranked rows are read one at a time until `n` papers not in Trash are found
    // (review M4-03: ranking more rows cost up to 6 times as much with 2,000 papers in Trash). Only the rowid is
    // read from the index, and work_fts_row maps it back to the paper: reading work_id from work_fts took about 7 ms
    // more for a rare word on 10,000 papers (measured; probably because FTS5 loads the whole stored row, full text
    // included, for any column but the rowid).
    const n = Math.max(1, Math.min(200, limit));
    const live = this.entries<Work>('work');
    const { paperOf } = this.searchLookups();
    // Papers found through the user's own notes (REQ-LIB-06), best note first. A quarter of the results is kept for
    // them, so a word found in many papers' text cannot push them out; when the papers found by details and text are
    // fewer, notes fill the rest (measured: a word in every note found only 50 of 10,000 papers when a quarter was
    // also the most). They follow the papers found by details and text.
    const byNotes: string[] = [];
    const seen = new Set<string>();
    for (const r of this.personal.db.prepare(NOTES_RANK_SQL).iterate(q) as Iterable<{ workId: string }>) {
      if (seen.has(r.workId) || !live.has(r.workId)) continue;
      seen.add(r.workId);
      byNotes.push(r.workId);
      if (byNotes.length === n) break;
    }
    const reserved = byNotes.slice(0, Math.max(1, Math.floor(n / 4)));
    const out: { id: number; workId: string }[] = [];
    const found = new Set<string>();
    // The ranking statement is prepared per search: the loop leaves its iterator early, and reusing a statement in
    // that state is not documented for node:sqlite. Preparing it costs microseconds.
    for (const r of this.personal.db.prepare('select rowid id from work_fts where work_fts match ? order by rank').iterate(q) as Iterable<{ id: number }>) {
      const workId = (paperOf.get(r.id) as { workId: string } | undefined)?.workId;
      if (workId === undefined || !live.has(workId)) continue;
      out.push({ id: r.id, workId });
      found.add(workId);
      if (out.length + reserved.filter((w) => !found.has(w)).length >= n) break;
    }
    for (const workId of byNotes) {
      if (found.has(workId) || out.length >= n) continue;
      const id = this.personal.search.rowOf(workId);
      if (id !== undefined) out.push({ id, workId });
    }
    return out;
  }

  /**
   * A snippet from the best-matching note on a paper, said whose it is: the person's own writing, or a note imported
   * from Zotero, which may be someone else's (review M13-06). Null when no note matches.
   */
  private noteSnippet(workId: Id, terms: ReturnType<typeof queryTerms>): string | null {
    // The paper's own notes, through the work_id index, matched here: asking FTS5 to match and then filter by paper
    // evaluated the match over every note, once per row (measured: 2.8 s for 45 rows when a word is in all 50,000).
    const rows = this.personal.db.prepare(`select n.text text, json_extract(rec.data, '$.origin.kind') origin from note_fts_row r join note_fts n on n.rowid = r.row
      left join record rec on rec.id = r.record_id where r.work_id = ? limit 500`).all(workId) as { text: string; origin: string | null }[];
    for (const row of rows) {
      const s = buildSnippet([row.text], terms);
      if (s) return `${row.origin === 'zotero' ? 'Notes from Zotero' : 'Your notes'}: ${s}`;
    }
    return null;
  }

  private snippetsFor(text: string, rows: readonly { id: number; workId: string }[]): SearchHit[] {
    const live = this.entries<Work>('work');
    const terms = queryTerms(text);
    const { fields } = this.searchLookups();
    const out: SearchHit[] = [];
    for (const r of rows) {
      const w = live.get(r.workId);
      if (!w) continue;
      const f = fields.get(r.id) as { title: string; abstract: string; fulltext: string; authors: string; venue: string; keys: string } | undefined;
      if (!f) continue;
      out.push({ workId: r.workId, title: w.title, snippet: buildSnippet([f.title, f.abstract, f.fulltext, f.authors, f.venue, f.keys], terms) ?? this.noteSnippet(r.workId, terms) ?? w.title });
    }
    return out;
  }

  // ------------------------------------------------------------------ reading

  async setMode(workId: Id, mode: ReadingMode): Promise<void> {
    this.change(() => this.updateReader(workId, (r) => ({ ...r, mode, status: r.status === 'unread' ? 'reading' : r.status })));
  }

  async setPieceState(workId: Id, pieceId: Id, state: PieceState): Promise<void> {
    this.change(() => this.updateReader(workId, (r) => ({ ...r, pieces: { ...r.pieces, [pieceId]: state }, lastPiece: pieceId, status: r.status === 'unread' ? 'reading' : r.status })));
  }

  async setShowAiHighlights(workId: Id, show: boolean): Promise<void> {
    this.change(() => this.updateReader(workId, (r) => ({ ...r, showAiHighlights: show })));
  }

  async updatePass1(workId: Id, { fiveCs, considered, ...patch }: Pass1Patch): Promise<void> {
    const status: Partial<Record<ReaderState['pass1']['decision'], ReaderState['status']>> = { later: 'later', reference: 'reference', stop: 'stopped', skip: 'stopped', continue: 'reading' };
    this.change(() => this.updateReader(workId, (r) => ({ ...r, pass1: { ...r.pass1, ...patch, fiveCs: { ...r.pass1.fiveCs, ...fiveCs }, considered: { ...r.pass1.considered, ...considered } }, status: (patch.decision && status[patch.decision]) || r.status })));
  }

  async updatePass3(workId: Id, { own, ...patch }: Pass3Patch): Promise<void> {
    this.change(() => this.updateReader(workId, (r) => ({ ...r, pass3: { ...r.pass3, ...patch, ...(own ? { own: { leftOut: '', added: '', notChallenged: '', ...r.pass3.own, ...own } } : {}) } })));
  }

  setLastPiece(workId: Id, pieceId: Id): void {
    if (this.reader(workId).r.lastPiece === pieceId) return;
    this.change(() => this.updateReader(workId, (r) => ({ ...r, lastPiece: pieceId })));
  }

  async addAnnotation(input: NewMark): Promise<Id> {
    if (input.audience.kind !== 'private') throw new UnavailableError('Sharing annotations needs a group workspace. Join a group under Sync and storage first.');
    return this.change(() => {
      this.mustBePaper(input.workId);
      this.mustBeVersionOf(input.workId, input.anchor.versionId, 'The anchor belongs to another paper. Open the paper again.');
      this.mustBeKind(input.own);
      const proposal = input.proposal ? this.getData<AiFragment>('ai', input.proposal) : null;
      if (proposal && (proposal.workId !== input.workId || proposal.kind !== 'highlight')) throw new RefusedError('This is not a proposed highlight of this paper. Open the paper again and choose from the list.');
      const a = newMark(input, proposal, { id: uuidv7(), authorId: this.ownerId(), createdAt: this.now(), audience: { kind: 'private' } });
      if (proposal) this.put('ai', { ...proposal, decision: 'accepted' });
      this.act('noted', { kind: 'work', id: input.workId });
      return this.put('annotation', a).id;
    });
  }

  private mustBeKind(own: OwnKind | null | undefined): void {
    const problem = own ? ownKindsProblem([own]) : null;
    if (problem) throw new RefusedError(problem);
  }

  /**
   * `expect`: the stamp of the mark the window's history saw (Run 5 M2, REQ-RDR-13). Compared here, inside the same
   * change as the write, never read first and written after: a mark changed since in another place is left as it is.
   */
  async updateAnnotation(id: Id, patch: MarkPatch, expect?: string): Promise<void> {
    if (patch.audience && patch.audience.kind !== 'private') throw new UnavailableError('Sharing annotations needs a group workspace. Join a group under Sync and storage first.');
    this.change(() => {
      this.mustBeKind(patch.own);
      const a = this.ownMark(this.getData<Annotation>('annotation', id), expect);
      this.put('annotation', patchedMark(a, patch));
    });
  }

  /** Only the person's own marks are changed or removed here (review R5-1, §1: there was no such check). */
  private ownMark(a: Annotation, expect: string | undefined): Annotation {
    if (a.authorId !== this.ownerId()) throw new RefusedError('This mark is someone else’s: only they can change or remove it. Write a reply to it instead.');
    if (expect !== undefined && markStamp(a) !== expect) throw new RefusedError(MARK_CHANGED);
    return a;
  }

  async confirmAnnotationPlace(id: Id, place: { versionId: Id; page: number; start: number; end: number }): Promise<void> {
    this.change(() => {
      const a = this.getData<Annotation>('annotation', id);
      if ('rect' in a.anchor) throw new RefusedError('A region of a figure or table is not found again by its text, so it has no place to confirm. Mark it again in this version.');
      this.mustBeVersionOf(a.workId, place.versionId, 'That version belongs to another paper. Open the paper again.');
      const map = this.textOf(a.workId, place.versionId);
      if (!map) throw new RefusedError('The text of this version has not been read yet. Open the paper once and wait until its pages show.');
      // On the note's own version only when its text there changed, as after a new reading of the file (review M18-03).
      if (place.versionId === a.anchor.versionId && relocate(a.anchor, map, place.versionId).status === 'exact') {
        throw new RefusedError('The note is where it was made in this version: there is no other place to confirm. Nothing needs to be done.');
      }
      let anchor;
      try {
        // Built from the version's own text: the quotation stored is what is there, whatever the window sent.
        anchor = anchorFromRange(map, place.versionId, place.page, place.start, place.end);
      } catch {
        throw new RefusedError('That place is not in this version. Choose a place in the pages shown.');
      }
      if (anchor.quote.length > 5000) throw new RefusedError('A place can hold at most 5,000 characters. Select less.');
      // Until a note can be placed by hand, a confirmed place holds the note's own passage (review M18-03).
      if (!sameQuotation(anchor.quote, a.anchor.quote)) throw new RefusedError('That place does not hold the note’s passage. Choose the place where its words stand.');
      this.put('annotation', { ...a, confirmedAnchors: { ...(a.confirmedAnchors ?? {}), [place.versionId]: anchor } });
    });
  }

  /** Forget the place confirmed for a note in one version, so that it can be chosen again (review M18-03). */
  async withdrawAnnotationPlace(id: Id, versionId: Id): Promise<void> {
    this.change(() => {
      const a = this.getData<Annotation>('annotation', id);
      if (!a.confirmedAnchors?.[versionId]) throw new RefusedError('No place was confirmed for this note in this version. Open the note and confirm its place.');
      const { [versionId]: _gone, ...rest } = a.confirmedAnchors;
      const { confirmedAnchors: _all, ...note } = a;
      this.put('annotation', Object.keys(rest).length ? { ...note, confirmedAnchors: rest } : note);
    });
  }

  /**
   * `takenBack`: the mark is removed because its making was undone; it is then left out of the paper's deleted marks,
   * since nobody kept it (Run 5 M2). Restoring it, as a redo does, clears that.
   */
  async deleteAnnotation(id: Id, opts: { expect?: string; takenBack?: boolean } = {}): Promise<void> {
    this.change(() => {
      const a = this.ownMark(this.getData<Annotation>('annotation', id), opts.expect);
      if (opts.takenBack) this.put('annotation', { ...a, takenBack: true });
      this.personal.records.remove(id);
    });
  }

  async restoreAnnotation(id: Id, expect?: string): Promise<void> {
    this.change(() => {
      const r = this.personal.records.get<Annotation>(id, { includeDeleted: true });
      if (!r || r.meta.type !== 'annotation') throw new RefusedError('This mark is not there any more. Make it again.');
      this.ownMark(r.data, expect);
      if (!r.meta.deletedAt) {
        // Brought back already, in another place: a redo or an undo that finds it so changes nothing.
        if (expect !== undefined) throw new RefusedError(MARK_CHANGED);
        return;
      }
      this.mustBePaper(r.data.workId);
      const { takenBack: _t, ...data } = r.data;
      this.put('annotation', data);
    });
  }

  /** The person's own marks of a paper that were deleted and can be brought back, the latest first (Run 5 M2). */
  deletedMarks(workId: Id): Annotation[] {
    this.mustBePaper(workId);
    return this.personal.records.list<Annotation>('annotation', { onlyDeleted: true })
      .filter((r) => r.data.workId === workId && !r.data.takenBack && r.data.authorId === this.ownerId())
      .sort((a, b) => (b.meta.deletedAt ?? '').localeCompare(a.meta.deletedAt ?? ''))
      .slice(0, 500)
      .map((r) => r.data);
  }

  // ------------------------------------------------------------------ knowledge

  async saveWikiPage(input: WikiPageInput): Promise<Id> {
    if (input.audience.kind !== 'private') throw new UnavailableError('Project wiki pages need a group workspace. Make a private page instead.');
    this.requireWorkspace(input.workspaceId);
    return this.change(() => {
      const title = input.title.trim().slice(0, 300);
      // A paper or project has one page of one's own text: asked for again, it is that one (Run 4 W9).
      const about = input.about;
      if (about && !input.id) {
        if (about.kind === 'paper' ? !this.list<Work>('work').some((w) => w.id === about.id) : !this.list<Project>('project').some((p) => p.id === about.id)) throw new RefusedError(`This ${about.kind} is not there any more, so nothing can be written on its page. Open another.`);
        // A page about a paper merged into this one is this paper's page too (review R4-2-03): no second is made.
        const live = this.list<WikiPage>('wiki').filter((p) => p.about?.kind === about.kind);
        const had = live.find((p) => p.about!.id === about.id) ?? (about.kind === 'paper' ? live.find((p) => this.mergedInto(p.about!.id) === about.id) : undefined);
        if (had) return had.id;
      }
      const existing = input.id ? this.personal.records.get<WikiPage>(input.id)?.data : undefined;
      if (input.id && !existing) throw new RefusedError('This page is not there any more. Open the wiki’s start page: deleted pages can be restored at its end.');
      if (existing && input.was !== undefined && existing.body !== input.was && existing.body !== input.body) throw new RefusedError('The page was changed in another place while this was written. Copy what you wrote, then open the page again.');
      const here = { ...(existing ? { id: existing.id } : {}), audience: input.audience };
      // Only what changes is checked: the text of a page from an older library can always be saved.
      const problem = (existing?.title === title ? null : titleProblem(this.list<WikiPage>('wiki'), here, title)) ?? (existing?.parentId === input.parentId ? null : parentProblem(this.list<WikiPage>('wiki'), here, input.parentId));
      if (problem) throw new RefusedError(problem);
      const now = this.now();
      // Writing that goes on is saved every few moments: what stood before it is kept once, and again after an hour.
      const kept = existing?.history.at(-1)?.replacedAt;
      const since = (at: string) => Date.parse(now) - Date.parse(at);
      const samePiece = !!(input.goesOn && existing && kept && since(existing.updatedAt) < 10 * 60_000 && since(kept) < 60 * 60_000);
      const page: WikiPage = existing
        ? { ...existing, title, body: input.body, tags: input.tags, parentId: input.parentId, updatedAt: now, updatedBy: this.ownerId(),
            history: existing.body === input.body || samePiece ? existing.history : keptVersions([...existing.history, { at: existing.updatedAt, replacedAt: now, authorId: existing.updatedBy, body: existing.body }]) }
        : { id: uuidv7(), workspaceId: input.workspaceId, title, body: input.body, tags: input.tags, parentId: input.parentId, audience: { kind: 'private' }, history: [], updatedAt: this.now(), updatedBy: this.ownerId(), serverVersion: 0, ...(about ? { about: { kind: about.kind, id: about.id } } : {}) };
      const saved = this.put('wiki', page);
      this.act('wiki-edited', { kind: 'wiki', id: saved.id });
      return saved.id;
    });
  }

  async changeWikiPage(id: Id, { addTag, removeTag, ...change }: WikiPageChange): Promise<void> {
    const p = this.list<WikiPage>('wiki').find((x) => x.id === id);
    if (!p) throw new RefusedError('This page is not there any more. Open the wiki’s start page: deleted pages can be restored at its end.');
    const tags = [...new Set([...p.tags.filter((t) => t !== removeTag), ...(addTag ? [addTag] : [])])];
    await this.saveWikiPage({ id, title: p.title, body: p.body, parentId: p.parentId, audience: p.audience, workspaceId: p.workspaceId, ...change, tags });
  }

  async renameWikiPage(id: Id, title: string): Promise<void> {
    const pages = this.list<WikiPage>('wiki');
    const page = pages.find((p) => p.id === id);
    if (!page) throw new RefusedError('Unknown page. It may have been deleted: look at the end of the wiki’s start page.');
    const clean = title.trim().slice(0, 300);
    const problem = titleProblem(pages, page, clean);
    if (problem) throw new RefusedError(problem);
    this.change(() => {
      const links = renameLinks(pages, id, clean);
      const changed = links.filter((c) => c.id !== id);
      this.put('wiki', { ...page, title: clean, body: links.find((c) => c.id === id)?.body ?? page.body, updatedAt: this.now(), updatedBy: this.ownerId() });
      for (const c of changed) this.put('wiki', { ...c, updatedAt: this.now(), updatedBy: this.ownerId() });
      this.notify('success', `Renamed. ${changed.length} linking page${changed.length === 1 ? ' was' : 's were'} updated.`);
    });
  }

  async deleteWikiPage(id: Id): Promise<void> {
    this.change(() => {
      const { parentId } = this.getData<WikiPage>('wiki', id);
      // The pages below it take its place.
      for (const p of this.list<WikiPage>('wiki')) if (p.parentId === id) this.put('wiki', { ...p, parentId });
      this.personal.records.remove(id);
    });
  }

  private deletedPage(id: Id): WikiPage {
    const r = this.personal.records.get<WikiPage>(id, { includeDeleted: true });
    if (r?.meta.type !== 'wiki' || !r.meta.deletedAt) throw new RefusedError('This page is not among the deleted ones. Look for it in the wiki: it may be back already.');
    return r.data;
  }

  async restoreWikiPage(id: Id): Promise<void> {
    const page = this.deletedPage(id);
    if (pageCalled(this.list<WikiPage>('wiki'), page, page.title)) throw new RefusedError(`Another page is called “${page.title}” by now. Rename that one first.`);
    this.change(() => { this.personal.records.restore(id); });
  }

  async eraseWikiPage(id: Id): Promise<void> {
    this.deletedPage(id);
    this.change(() => { this.personal.records.erase([id]); });
    this.emptyJournal();
  }

  async saveIdea(idea: Partial<Idea>): Promise<Id> {
    return this.change(() => {
      const existing = idea.id ? this.personal.records.get<Idea>(idea.id)?.data : undefined;
      if (idea.id && !existing) throw new RefusedError('Unknown idea. It may have been deleted. Open the list again.');
      if (idea.projectId) this.getData<Project>('project', idea.projectId);
      // A missing title keeps the saved one; a new idea needs one (review M1-16).
      const title = (idea.title ?? existing?.title ?? '').trim().slice(0, 300);
      if (!title) throw new RefusedError('An idea needs a title. Enter one.');
      const fields = { ...emptyFields(), ...(existing?.fields ?? {}), ...(idea.fields ?? {}) };
      const full: Idea = {
        id: existing?.id ?? uuidv7(), title, status: idea.status ?? existing?.status ?? 'proposed',
        projectId: idea.projectId !== undefined ? idea.projectId : (existing?.projectId ?? null), ownerId: existing?.ownerId ?? this.ownerId(), contributors: idea.contributors ?? existing?.contributors ?? [],
        fromProblemId: idea.fromProblemId ?? existing?.fromProblemId ?? null, linkedWorkIds: idea.linkedWorkIds ?? existing?.linkedWorkIds ?? [],
        nuggetIds: [...new Set(idea.nuggetIds ?? existing?.nuggetIds ?? [])], updatedAt: this.now(), fields, ...noveltyAfter(existing, { title, fields }, idea.noveltyVerified, this.now()),
        ...(existing?.taken ? { taken: existing.taken } : {}),
      };
      if (!existing) this.act('idea-added', { kind: 'idea', id: full.id }, full.projectId);
      return this.put('idea', full).id;
    });
  }

  async setIdeaStatus(id: Id, status: IdeaStatus): Promise<void> {
    this.getData<Idea>('idea', id);
    await this.saveIdea({ id, status });
  }

  async setIdeaField(id: Id, field: IdeaField, value: string): Promise<void> {
    this.getData<Idea>('idea', id);
    await this.saveIdea({ id, fields: { [field]: value } as Idea['fields'] });
  }

  async linkIdea(id: Id, change: IdeaLinks): Promise<void> {
    this.change(() => {
      const idea = this.getData<Idea>('idea', id);
      const next = linkedAfter(idea, change);
      if (next.linkedWorkIds.length > Math.max(IDEA_PAPERS, idea.linkedWorkIds.length)) throw new RefusedError(`An idea can be linked to at most ${IDEA_PAPERS} papers. Remove one first.`);
      this.put('idea', { ...idea, ...next, updatedAt: this.now() });
    });
  }

  async deleteIdea(id: Id): Promise<void> {
    this.change(() => {
      const { fromProblemId } = this.getData<Idea>('idea', id);
      this.dropComparisons((c) => c.ideaId === id);
      this.personal.records.erase([id]);
      const p = fromProblemId ? this.list<OpenProblem>('problem').find((x) => x.id === fromProblemId) : undefined;
      if (p?.status === 'promoted' && !this.list<Idea>('idea').some((i) => i.id !== id && i.fromProblemId === p.id)) this.put('problem', { ...p, status: 'open' });
    });
    this.emptyJournal();
  }

  async saveTable({ title, projectId, workIds, columns }: TableInput): Promise<Id> {
    return this.change(() => {
      if (projectId) this.getData<Project>('project', projectId);
      for (const w of workIds) this.mustBePaper(w);
      const table: ComparisonTable = {
        id: uuidv7(), title: title.trim().slice(0, TABLE.title), projectId, ownerId: this.ownerId(), workIds, columns: columns.map((c) => ({ id: c.id, label: c.label.trim().slice(0, TABLE.label) })),
        cells: {}, createdAt: this.now(), updatedAt: this.now(),
      };
      const problem = tableProblem(table);
      if (problem) throw new RefusedError(problem);
      return this.put('table', table).id;
    });
  }

  async changeTable(id: Id, change: TableChange): Promise<void> {
    this.change(() => {
      const was = this.getData<ComparisonTable>('table', id);
      if (change.do === 'papers') for (const w of change.add) this.mustBePaper(w);
      const table = changeTable(was, change);
      const problem = tableProblem(table, was.workIds.length);
      if (problem) throw new RefusedError(problem);
      this.put('table', { ...table, updatedAt: this.now() });
    });
  }

  async saveTableCell(tableId: Id, workId: Id, columnId: Id, change: CellChange): Promise<void> {
    this.change(() => {
      const nuggets = new Map(this.list<Nugget>('nugget').map((n) => [n.id, n]));
      const table = changeCell(this.getData<ComparisonTable>('table', tableId), workId, columnId, change, nuggets);
      if (typeof table === 'string') throw new RefusedError(table);
      this.put('table', { ...table, updatedAt: this.now() });
    });
  }

  async deleteTable(id: Id): Promise<void> {
    this.change(() => { this.getData<ComparisonTable>('table', id); this.personal.records.erase([id]); });
    this.emptyJournal();
  }

  async generatedPage(of: PageOf): Promise<GeneratedPage | null> {
    const snap = this.getSnapshot();
    // A paper merged into another has the page of the one it went into (review R4-2-03).
    if (of.kind === 'paper' && !snap.works.some((w) => w.work.id === of.id)) {
      const into = snap.mergedPapers.find((m) => m.from === of.id)?.to;
      return into && into !== of.id ? this.generatedPage({ kind: 'paper', id: into }) : null;
    }
    // Every paper that went into this one, also through another merge: their own pages are this paper's too.
    const merged = new Set([of.id]);
    if (of.kind === 'paper') for (let grew = true; grew;) { grew = false; for (const m of snap.mergedPapers) if (merged.has(m.to) && !merged.has(m.from)) { merged.add(m.from); grew = true; } }
    // The page about this paper itself first, then those about papers merged into it or restored beside it; oldest first (ids are UUIDv7).
    const mine = snap.wikiPages.filter((p) => p.about?.kind === of.kind && merged.has(p.about.id))
      .sort((a, b) => Number(b.about!.id === of.id) - Number(a.about!.id === of.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const own = mine[0]?.id ?? null;
    const alsoOwn = mine.slice(1).map((p) => p.id);
    const others = (p: { id: Id }) => !mine.some((x) => x.id === p.id);
    if (of.kind === 'project') {
      const project = snap.projects.find((p) => p.id === of.id);
      if (!project) return null;
      const papers = snap.works.filter((w) => w.projectIds.includes(project.id));
      const ids = new Set(papers.map((w) => w.work.id));
      const marks = new Map<Id, number>();
      for (const a of this.list<Annotation>('annotation')) if (ids.has(a.workId) && !a.removedBy) marks.set(a.workId, (marks.get(a.workId) ?? 0) + 1);
      return projectPage({
        project: { id: project.id, name: project.name, description: project.description, goal: project.goal },
        papers: papers.map((w) => ({ id: w.work.id, title: w.work.title, status: w.reader?.status ?? 'unread', marks: marks.get(w.work.id) ?? 0 })),
        ideas: snap.ideas.filter((i) => i.projectId === project.id),
        problems: snap.problems.filter((x) => x.projectId === project.id),
        pages: pagesOnPapers(snap.wikiPages, ids).filter(others).map((p) => ({ id: p.id, title: p.title })),
        own,
        alsoOwn,
      });
    }
    const here = snap.works.find((w) => w.work.id === of.id)!;
    const named = (id: Id) => { const w = snap.works.find((x) => x.work.id === id); return w ? [{ id, title: w.work.title }] : []; };
    const { edges } = await this.paperLinks([of.id], 'no');
    const cites = edges.filter((e) => e.kind === 'cites');
    return paperPage({
      work: here.work,
      reader: here.reader,
      marks: this.list<Annotation>('annotation').filter((a) => a.workId === of.id),
      ownKinds: snap.settings.markKinds,
      nuggets: snap.nuggets.filter((n) => n.workId === of.id),
      paperNotes: this.list<PaperNote>('note').filter((n) => n.workId === of.id),
      cites: [...new Set(cites.filter((e) => e.from === of.id).map((e) => e.to))].flatMap(named),
      citedBy: [...new Set(cites.filter((e) => e.to === of.id).map((e) => e.from))].flatMap(named),
      library: snap.works.filter((w) => !w.group).map((w) => ({ id: w.work.id, title: w.work.title, authors: w.work.authors })),
      mentions: pagesOnPapers(snap.wikiPages, merged).filter(others).map((p) => ({ id: p.id, title: p.title })),
      projects: snap.projects.filter((p) => here.projectIds.includes(p.id)).map((p) => ({ id: p.id, name: p.name })),
      own,
      alsoOwn,
    });
  }

  async remarks(workIds: readonly Id[]): Promise<Annotation[]> {
    const of = new Set(workIds);
    return this.list<Annotation>('annotation').filter((a) => of.has(a.workId) && a.body.trim() !== '');
  }

  async saveProblem(p: Partial<OpenProblem> & { title: string }): Promise<Id> {
    return this.change(() => {
      const existing = p.id ? this.personal.records.get<OpenProblem>(p.id)?.data : undefined;
      if (p.id && !existing) throw new RefusedError('Unknown open problem. It may have been deleted. Open the list again.');
      const title = (p.title ?? existing?.title ?? '').trim().slice(0, 300);
      if (!title) throw new RefusedError('An open problem needs a title. Enter one.');
      const full: OpenProblem = {
        id: existing?.id ?? uuidv7(), title, whyItMatters: p.whyItMatters ?? existing?.whyItMatters ?? '',
        nuggetId: p.nuggetId ?? existing?.nuggetId ?? null, workId: p.workId ?? existing?.workId ?? null, projectId: p.projectId !== undefined ? p.projectId : (existing?.projectId ?? null),
        ownerId: existing?.ownerId ?? this.ownerId(), status: p.status ?? existing?.status ?? 'open',
        ...(existing?.about ? { about: existing.about } : {}), ...(existing?.fragmentId ? { fragmentId: existing.fragmentId } : {}), ...(existing?.taken ? { taken: existing.taken } : {}),
      };
      if (!existing && p.workId) this.mustBePaper(p.workId);
      // The model's, as long as one of the two still stands as it wrote it.
      const f = existing?.model ? this.list<AiFragment>('ai').find((x) => x.id === existing.fragmentId) : undefined;
      const wrote = [...(f ? wordsOfModel(f) : []), ...(existing?.taken ?? [])].map((w) => w.text);
      const stands = (now: string, was: string) => now !== '' && (wrote.length ? wrote.some((w) => w.slice(0, 300) === now.slice(0, 300)) : now === was);
      if (existing?.model && (stands(full.title, existing.title) || stands(full.whyItMatters, existing.whyItMatters))) full.model = existing.model;
      return this.put('problem', full).id;
    });
  }

  async promoteProblem(problemId: Id): Promise<Id> {
    const pr = this.getData<OpenProblem>('problem', problemId);
    const paper = pr.workId ? this.groupPaper(pr.workId) : null;
    // An idea stays when access to the group's paper ends; what a model said about that paper does not (D-46).
    if (paper && !allOwn(pr, this.list<AiFragment>('ai').filter((f) => f.workId === pr.workId))) throw new RefusedError('This is about a paper of a group and still in the words of a model. Put it into your own words first.');
    const id = await this.saveIdea({ title: pr.title, projectId: pr.projectId, fromProblemId: pr.id, linkedWorkIds: pr.workId && !paper ? [pr.workId] : [], nuggetIds: pr.nuggetId && !paper ? [pr.nuggetId] : [], fields: { ...emptyFields(), problem: pr.title, motivation: pr.whyItMatters } });
    // What the problem says of a paper stays under that paper's rules also in the idea (review M35-01).
    const about = [...new Set([...(pr.workId ? [pr.workId, ...this.restsOn(pr.workId, pr.taken, pr.title, pr.whyItMatters)] : []), ...(pr.about ?? [])])];
    const taken = about.length ? [pr.title, pr.whyItMatters].filter((s) => s.trim()).map((text) => ({ text, about })) : [];
    if (taken.length) this.change(() => this.put('idea', { ...this.getData<Idea>('idea', id), taken }));
    await this.saveProblem({ ...pr, status: 'promoted' });
    return id;
  }

  async saveNugget({ versionId, at, ...n }: NewNugget): Promise<Id> {
    return this.change(() => {
      this.mustBePaper(n.workId);
      if (!n.text.trim()) throw new RefusedError('Write what to keep.');
      let place: Pick<Nugget, 'quote' | 'pieceId' | 'versionId' | 'at'> | undefined;
      if (versionId && at) {
        this.mustBeVersionOf(n.workId, versionId, 'That version belongs to another paper. Open the paper again.');
        const map = this.textOf(n.workId, versionId);
        if (!map) throw new RefusedError('The text of this version has not been read yet. Open the paper once and wait until its pages show.');
        try {
          const a = anchorFromRange(map, versionId, at.page, at.start, at.end);
          place = { quote: a.quote, pieceId: a.pieceId, versionId, at: { page: at.page, start: a.start, end: a.end } };
        } catch {
          throw new RefusedError('That passage is not in this version. Select it again in the paper.');
        }
        if (place.quote.length > 5000) throw new RefusedError('A passage can hold at most 5,000 characters. Select less.');
      }
      // Without words of their own the passage speaks for itself: then as it stands in the paper.
      const text = place && n.text.trim() === n.quote.trim() ? place.quote : n.text.trim();
      return this.put<Nugget>('nugget', { ...n, ...place, text, id: uuidv7(), ownerId: this.ownerId() }).id;
    });
  }

  async updateNugget(id: Id, patch: Partial<Pick<Nugget, 'text' | 'kind'>>): Promise<void> {
    this.change(() => {
      const { model, ...n } = this.getData<Nugget>('nugget', id);
      const text = patch.text?.trim() ?? n.text;
      if (!text) throw new RefusedError('Write what to keep.');
      this.put<Nugget>('nugget', { ...n, text, kind: patch.kind ?? n.kind, ...(model && text === n.text ? { model } : {}) });
    });
  }

  async saveLink(l: NewLink): Promise<Id> {
    return this.change(() => {
      if (l.id) return this.put('nugget-link', { ...this.getData<NuggetLink>('nugget-link', l.id), remark: l.remark.trim() }).id;
      if (l.nuggetId === null) throw new RefusedError('Choose a nugget.');
      const workId = this.mayLink(l.nuggetId, l.target);
      if (!(RELATIONS[l.target.kind] as readonly string[]).includes(l.relation)) throw new RefusedError('This relation does not go with that. Choose another relation.');
      if (this.list<NuggetLink>('nugget-link').some((x) => x.nuggetId === l.nuggetId && x.target.id === l.target.id && x.relation === l.relation)) throw new RefusedError('This link is there already. Choose another page or paper.');
      return this.put<NuggetLink>('nugget-link', {
        id: uuidv7(), workId, nuggetId: l.nuggetId, target: l.target, relation: l.relation, there: l.there.trim(), text: '', remark: l.remark.trim(), ownerId: this.ownerId(), createdAt: this.now(),
      }).id;
    });
  }

  /** A comparison by hand (READ-PTWO-06). Each passage is looked for in its paper; one that is not found there has no place, and is shown so. */
  async compareWith(c: NewComparison): Promise<Id> {
    return this.change(() => {
      const [here, there] = [c.here.trim(), c.there.trim()];
      if (!here || !there) throw new RefusedError('Give a passage of each paper.');
      const target = { kind: 'work' as const, id: c.otherId };
      this.mustBePaper(c.workId);
      if (c.versionId) this.mustBeVersionOf(c.workId, c.versionId, 'That version belongs to another paper. Open the paper again.');
      this.mayLink(null, target, c.workId);
      const find = (text: { versionId: Id; map: PageTextMap } | null, quote: string): { text: string; at?: TextPlace } => {
        if (!text) return { text: quote };
        const pieces = readingPieces(text.map, text.versionId);
        const at = new QuoteFinder(text.map, pieces).find(quote, pieces.flatMap((p) => p.spans), 'first');
        return at ? { text: at.text, at: { versionId: text.versionId, page: at.page, start: at.start, end: at.end } } : { text: quote };
      };
      const map = c.versionId ? this.textOf(c.workId, c.versionId) : null;
      const [mine, theirs] = [find(map && { versionId: c.versionId!, map }, here), find(this.newestText(c.otherId), there)];
      if (this.list<NuggetLink>('nugget-link').some((x) => x.nuggetId === null && x.workId === c.workId && x.target.id === c.otherId && x.relation === c.relation && x.here?.text === mine.text && x.there === theirs.text)) throw new RefusedError('This comparison is there already. Open it from the list.');
      return this.put<NuggetLink>('nugget-link', {
        id: uuidv7(), workId: c.workId, nuggetId: null, here: mine, target, relation: c.relation, there: theirs.text, ...(theirs.at ? { thereAt: theirs.at } : {}), text: '', remark: c.remark.trim(), ownerId: this.ownerId(), createdAt: this.now(),
      }).id;
    });
  }

  /** How the two are related, as the reader sees it: a model's proposal can be right in its passages and wrong in this. */
  async changeRelation(linkId: Id, relation: NuggetLink['relation']): Promise<void> {
    this.change(() => {
      const l = this.getData<NuggetLink>('nugget-link', linkId);
      if (!(RELATIONS[l.target.kind] as readonly string[]).includes(relation)) throw new RefusedError('This relation does not go with that. Choose another relation.');
      const { saidOf, ...rest } = l;
      const first = saidOf ?? l.relation;
      this.put('nugget-link', { ...rest, relation, ...(l.text && first !== relation ? { saidOf: first } : {}) });
    });
  }

  /** The newest text of one of one's own papers that is on this computer. */
  private newestText(workId: Id): { versionId: Id; map: PageTextMap } | null {
    for (const v of this.list<WorkVersion>('version').filter((x) => x.workId === workId && x.kind === 'pdf').reverse()) {
      const map = this.readTextMapOrNull(v.id);
      if (map) return { versionId: v.id, map };
    }
    return null;
  }

  // ------------------------------------------------------------------ backup

  /** The backups in the data folder for Settings (REQ-GEN-10). Reads manifests only; hashes nothing. */
  /**
   * The interface's own preferences on this device (panel widths, zoom, columns, open tabs; review M15-06), kept here
   * because the renderer's storage lasts only while the application runs (ADR 0008). Never content.
   */
  getUiPrefs(): Record<string, string> {
    return LocalCore.readSetting<Record<string, string>>(this.app, 'ui-prefs') ?? {};
  }

  /** Sets (a string) or removes (null) interface preferences; refused beyond UI_PREFS_MAX of them. */
  setUiPrefs(patch: Record<string, string | null>): void {
    const next: Record<string, string> = { ...this.getUiPrefs() };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete next[k];
      else next[k] = v;
    }
    if (Object.keys(next).length > UI_PREFS_MAX) throw new RefusedError('Too many interface preferences are kept; nothing was changed. Restart ResearchBase and try again.');
    LocalCore.writeSetting(this.app, 'ui-prefs', next);
  }

  async listBackups(): Promise<BackupListing[]> {
    return listBackupFolders(this.dataDir).map((r) =>
      r.ok
        ? {
            name: r.backup.name, createdAt: r.backup.createdAt, application: r.backup.application, files: r.backup.files, bytes: r.backup.bytes,
            otherLibrary: r.backup.workspaceId !== this.personal.workspace.id || r.backup.ownerId !== this.identity.memberId, problem: null,
          }
        : { name: r.name, createdAt: null, application: null, files: 0, bytes: 0, otherLibrary: false, problem: r.reason },
    );
  }

  private restartListener: (() => void) | null = null;

  /** Called once a restore is asked for: the host stops this core and starts it again, which does the restore. */
  onRestartRequested(listener: () => void): void {
    this.restartListener = listener;
  }

  /**
   * Asks for the named backup to be restored (REQ-GEN-10, REQ-DATA-04). Its manifest is checked now; the copy, the
   * checks of every file and the exchange happen when the core starts again, before any database is opened.
   */
  async restoreBackup(name: string): Promise<void> {
    try {
      stageRestore(this.dataDir, name, this.now());
    } catch (e) {
      if (e instanceof BackupError) throw new RefusedError(e.message);
      throw e;
    }
    this.restartListener?.();
  }

  // ------------------------------------------------------------------ copies in OneDrive (REQ-MS-01)

  /** The keys of encrypted copies, and the folder for them: both need what only the desktop has. */
  private openCopies(host: NonNullable<OpenOptions['host']>, now: () => string): void {
    // Noted in one place, for one key file opens the copies of every place.
    this.keysHere = new BackupKeys(host.secrets, (keyKept) => { if (!this.closed) this.setCopies('microsoft', { keyKept }); });
    this.keysHere.start(this.settings().microsoft.keyKept).catch((e: unknown) => this.log(e));
    this.chooseFolder = host.chooseFolder ? () => host.chooseFolder!('backups') : null;
    this.chooseGroupFolder = host.chooseFolder ? (purpose) => host.chooseFolder!(purpose) : null;
    if (host.chooseFolder) {
      const choose = host.chooseFolder;
      this.prepsHere = new PreparedServers(host.secrets, { files: this.serverFiles, dataDir: this.dataDir, appVersion: this.appVersion, chooseFolder: (purpose) => choose(purpose) });
    }
    const read = () => this.settings().backupFolder;
    this.folderHere = new SealedCopies({
      dataDir: this.dataDir, temp: 'folder-copy', libraryId: this.personal.workspace.id, keys: this.keysHere, where: 'your backup folder', read, now, log: (e) => this.log(e),
      place: new FolderPlace(() => read().path), missing: () => (read().path ? null : 'Choose a folder first.'),
      write: (patch) => { if (!this.closed) this.setCopies('backupFolder', patch); }, changed: () => this.copiesChanged(),
      backup: async () => path.basename((await this.writeBackup()).dir), notify: (kind, text) => { if (!this.closed) this.change(() => this.notify(kind, text)); },
    });
    this.folderHere.start();
  }

  private copiesChanged(): void {
    if (!this.closed) this.change(() => { this.settingsRev++; });
  }

  private setCopies<K extends 'microsoft' | 'backupFolder'>(key: K, patch: Partial<AppSettings[K]>): void {
    this.change(() => this.writeSettings({ ...(LocalCore.readSetting<Partial<AppSettings>>(this.app, 'settings') ?? {}), [key]: { ...this.settings()[key], ...patch, busy: null } }));
  }

  private folder(): SealedCopies<AppSettings['backupFolder']> {
    if (!this.folderHere || !this.chooseFolder) throw new UnavailableError('This installation cannot choose a folder. Use the desktop application.');
    return this.folderHere;
  }

  /** The person chooses in the system's dialog: no window can name a path. False where they closed it. */
  async chooseBackupFolder(): Promise<boolean> {
    this.folder().idle();
    const chosen = await this.chooseFolder!();
    if (chosen === null) return false;
    const is = await tryFolder(chosen, this.dataDir);
    if ('problem' in is) throw new RefusedError(is.problem);
    this.folder().idle();
    this.setCopies('backupFolder', { ...is, lastError: null, ...(is.path === this.settings().backupFolder.path ? {} : { lastCopy: null }) });
    return true;
  }

  /** The copies stay where they are. */
  async forgetBackupFolder(): Promise<void> {
    this.folder().idle();
    this.setCopies('backupFolder', { path: '', sameDisk: false, lastCopy: null, lastError: null });
  }
  async setBackupFolder(patch: { auto?: boolean; keep?: number }): Promise<void> { this.folder(); this.setCopies('backupFolder', patch); }
  stopBackupFolder(): void { this.folder().stop(); }
  async copyToBackupFolder(): Promise<void> { await this.folder().copy(); }
  async backupFolderCopies(): Promise<CloudCopy[]> { return this.folder().list(); }
  async fetchFromBackupFolder(id: string): Promise<string> { return this.folder().bring(id); }
  async removeFromBackupFolder(id: string): Promise<void> { await this.folder().remove(id); }

  private keys(): BackupKeys {
    if (!this.keysHere) throw new UnavailableError('This installation keeps no keys. Use a model that needs none.');
    return this.keysHere;
  }
  /** What the person saves as a file: it holds the key, so it is passed on and never logged. */
  async backupKey(): Promise<string> { return this.keys().file(); }
  async backupKeyKept(): Promise<void> { await this.keys().kept(); }
  async useBackupKey(text: string): Promise<void> { await this.keys().use(text); }

  /** Says when there is no recent backup: at the start, and once a day while ResearchBase stays open. */
  private remindOfBackup(): void {
    if (this.closed) return;
    const s = this.settings();
    const f = s.backupFolder;
    const example = new Set(s.example?.workIds ?? []);
    const firstPaper = this.list<Work>('work').reduce<string | null>((a, w) => (example.has(w.id) || (a !== null && a <= w.addedAt) ? a : w.addedAt), null);
    const due = backupDue({ now: this.now(), reminder: s.backupReminder, lastBackup: s.backup.lastBackup, toFolder: f.path !== '' && f.auto && f.keyKept, lastCopy: f.lastCopy, firstPaper });
    if (!due || this.notices.some((n) => n.go === 'backup')) return;
    const text = due.what === 'never' ? 'Your library was never backed up. If this disk fails, your papers and notes are lost.'
      : due.what === 'old' ? `Your last backup is ${due.days} days old.`
        : f.lastCopy ? `The last copy in your backup folder is ${due.days} days old.` : 'There is no copy in your backup folder yet.';
    this.change(() => this.notify('warning', text, { go: 'backup' }));
  }

  /** The settings in a backup were written before it was finished, so a restored library would not know of it. */
  private noteNewestBackup(): void {
    const own = listBackupFolders(this.dataDir).flatMap((r) => (r.ok && r.backup.workspaceId === this.personal.workspace.id ? [r.backup.createdAt] : [])).sort().at(-1);
    const { lastBackup } = this.settings().backup;
    if (!own || (lastBackup !== null && lastBackup >= own)) return;
    const s = LocalCore.readSetting<Partial<AppSettings>>(this.app, 'settings') ?? {};
    this.change(() => this.writeSettings({ ...s, backup: { ...(s.backup ?? DEFAULT_SETTINGS.backup), lastBackup: own } }));
  }

  private openCloud(make: MakePlace, host: NonNullable<OpenOptions['host']>, by: { fetch: FetchLike; files: FetchLike }, now: () => string, own?: { clientId: string; tenant: string }): void {
    // Two gateways: the token goes to the service's own addresses, and what it names at other hosts is reached without
    // it and on the internet only. Neither may carry content of a project or a group: only a personal backup goes there.
    const gateway = (fetch: FetchLike, allowed: Route[]) => (routes: Partial<Record<Route, RouteSpec>>) => new Gateway({
      routes, fetch, policy: () => null, personalPolicy: () => ({ routes: new Set(allowed) }), offline: () => false, log: (e) => this.netLogged(e), now,
    });
    const read = () => this.settings().microsoft;
    const write = (patch: Partial<AppSettings['microsoft']>) => {
      if (this.closed) return;
      this.change(() => {
        const s = LocalCore.readSetting<Partial<AppSettings>>(this.app, 'settings') ?? {};
        this.writeSettings({ ...s, microsoft: { ...read(), ...patch, busy: null } });
      });
    };
    // The person's or institution's registration comes first; otherwise the one this installation brings (U-30).
    const registration = () => {
      const s = read();
      return s.clientId || !this.microsoftApp ? s : this.microsoftApp;
    };
    const place = make({ gateway: gateway(by.fetch, ['storage', 'identity']), links: gateway(by.files, ['storage-link']), secrets: host.secrets, openBrowser: host.openBrowser, registration });
    const wrong = own ? place.problem(own) : null;
    if (wrong) this.log(new Error(`The Microsoft registration this installation brings is not used: ${wrong}`));
    this.microsoftApp = own && !wrong ? { clientId: own.clientId, tenant: own.tenant } : null;
    const cloud = (this.cloudHere = new CloudBackups({
      dataDir: this.dataDir, libraryId: this.personal.workspace.id, keys: this.keys(), read, write, changed: () => this.copiesChanged(), now, log: (e) => this.log(e),
      place,
      backup: async () => path.basename((await this.writeBackup()).dir),
      notify: (kind, text) => { if (!this.closed) this.change(() => this.notify(kind, text)); },
    }));
    cloud.start();
    cloud.compare().catch((e: unknown) => this.log(e));
  }

  private microsoftApp: { clientId: string; tenant: string } | null = null;
  private serverFiles: string | null = null;

  private cloud(): CloudBackups {
    if (!this.cloudHere) throw new UnavailableError('This installation cannot reach Microsoft. Copy your backups to a folder instead.');
    return this.cloudHere;
  }
  async setOneDrive(patch: { clientId?: string; tenant?: string; onedriveBackup?: boolean; keep?: number }): Promise<void> { await this.cloud().set(patch); }
  async connectOneDrive(): Promise<void> { await this.cloud().connect(); }
  async disconnectOneDrive(): Promise<void> { await this.cloud().disconnect(); }
  stopOneDrive(): void { this.cloud().stop(); }
  async copyToOneDrive(): Promise<void> { await this.cloud().copy(); }
  async oneDriveCopies(): Promise<CloudCopy[]> { return this.cloud().list(); }
  async fetchFromOneDrive(id: string): Promise<string> { return this.cloud().bring(id); }
  async removeFromOneDrive(id: string): Promise<void> { await this.cloud().remove(id); }

  private notCopied(where: string, e: unknown): void {
    if (!(e instanceof RefusedError)) this.log(e);
    else if (!this.closed) this.change(() => this.notify('warning', `The backup is on this computer, but not in ${where}. ${e.message}`));
  }

  /** A backup the person asked for; its copies go to OneDrive and to the folder where they chose that, and are not waited for. */
  async runBackup(): Promise<{ dir: string; files: number }> {
    const done = await this.writeBackup();
    const m = this.settings().microsoft;
    if (this.cloudHere && m.onedriveBackup && m.connected && m.keyKept) {
      // The settings say why it failed; a notice says that it did.
      this.cloudHere.copy(path.basename(done.dir)).catch((e: unknown) => this.notCopied('OneDrive', e));
    }
    const f = this.settings().backupFolder;
    if (this.folderHere && f.path && f.auto && f.keyKept) this.folderHere.copy(path.basename(done.dir)).catch((e: unknown) => this.notCopied('your backup folder', e));
    return done;
  }

  /**
   * A consistent copy of the personal workspace: the database through SQLite's backup interface, the referenced
   * files, and a manifest with SHA-256 of everything, in `backups/<timestamp>/`. Restore is a separate, verified step.
   */
  private async writeBackup(o: { link?: boolean } = {}): Promise<{ dir: string; files: number }> {
    const stamp = this.now().replace(/[:.]/g, '-');
    const dir = path.join(this.dataDir, 'backups', `backup-${stamp}`);
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    await backup(this.personal.db, path.join(dir, 'workspace.db'));
    // The application database holds identity and settings; it belongs to a complete backup (review M1-10).
    await backup(this.app, path.join(dir, 'app.db'));
    const method = this.method.text();
    if (method !== null) {
      const copy = openDatabase(path.join(dir, 'app.db'));
      try {
        LocalCore.writeSetting(copy, METHOD_OF_BACKUP, method);
      } finally {
        copy.close();
      }
    }
    const schema = (db: Db) => (db.prepare('pragma user_version').get() as { user_version: number }).user_version;
    const manifest = {
      format: 'researchbase-backup/1',
      workspaceId: this.personal.workspace.id,
      ownerId: this.identity.memberId,
      createdAt: this.now(),
      schema: { workspace: schema(this.personal.db), app: schema(this.app) },
      application: this.appVersion,
      entries: [] as { path: string; sha256: string; size: number }[],
    };
    // Hashed in parts off the event loop (review M2-02): the database with full text and the files can be large.
    const add = async (rel: string) => {
      const file = path.join(dir, rel);
      manifest.entries.push({ path: rel.replace(/\\/g, '/'), sha256: await hashFileAsync(file), size: (await fs.promises.stat(file)).size });
    };
    await add('workspace.db');
    await add('app.db');
    const hashes = new Set(this.personal.records.list<WorkVersion>('version', { includeDeleted: true }).map((v) => v.data.fileHash));
    let files = 0;
    for (const h of hashes) {
      if (!this.personal.files.has(h)) continue;
      // Copied by the file system and verified against its name; a damaged stored file fails the backup.
      const rel = path.join('files', h);
      // Before an update a stored file is linked where the disk allows: it is named by its digest and never changed.
      let linked: { sha256: string; size: number } | null = null;
      if (o.link) {
        try {
          fs.linkSync(this.personal.files.pathOf(h), path.join(dir, rel));
          linked = { sha256: h, size: fs.statSync(path.join(dir, rel)).size };
        } catch {
          linked = null;
        }
      }
      const { sha256, size } = linked ?? await this.personal.files.copyOut(h, path.join(dir, rel));
      manifest.entries.push({ path: rel.replace(/\\/g, '/'), sha256, size });
      files++;
    }
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    this.change(() => {
      const s = LocalCore.readSetting<Partial<AppSettings>>(this.app, 'settings') ?? {};
      LocalCore.writeSetting(this.app, 'settings', { ...s, backup: { ...(s.backup ?? DEFAULT_SETTINGS.backup), lastBackup: this.now(), location: path.join(this.dataDir, 'backups'), encrypted: false } });
      this.notify('success', `Backup written: ${files} file${files === 1 ? '' : 's'} and the library database.`);
    });
    return { dir, files };
  }
}

export type { DeviceSettings };
