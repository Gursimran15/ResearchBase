/**
 * Plain-data state of the demonstration world: one simulated group server and
 * one simulated device per persona. Serializable to localStorage.
 */
import type { SavedSearch } from '@researchbase/domain/library/savedSearch';
import type { AppSettings } from '@researchbase/domain/client';
import type { ServerState } from '@researchbase/domain/sync/ops';
import type {
  ActivityEvent,
  AiFragment,
  Annotation,
  AuditEntry,
  CitationEdge,
  Collection,
  Conflict,
  Discussion,
  FileGrant,
  Id,
  Idea,
  Invitation,
  Member,
  Membership,
  ComparisonTable, Nugget, NuggetLink,
  OpenProblem,
  OutboxOp,
  Project,
  ReaderState,
  ReadingSession,
  SyncSettings,
  Tag,
  TransferJob,
  WikiPage,
  Work,
  WorkVersion,
  Workspace,
} from '@researchbase/domain/types';

export const STATE_VERSION = 5;

/** Content of the group workspace as held by the server, and as cached by a device after a pull. */
export interface GroupData {
  workspace: Workspace;
  members: Member[];
  workspaceMembers: Record<Id, Id[]>;
  projects: Project[];
  collections: Collection[];
  memberships: Membership[];
  works: Work[];
  versions: WorkVersion[];
  grants: FileGrant[];
  /** Explicitly shared annotations only; private ones never leave the device. */
  annotations: Annotation[];
  /** Wiki page metadata; bodies and versions live in wikiRecords. */
  wiki: WikiPage[];
  wikiRecords: ServerState;
  ideas: Idea[];
  problems: OpenProblem[];
  discussions: Discussion[];
  sessions: ReadingSession[];
  edges: CitationEdge[];
  activity: ActivityEvent[];
  audit: AuditEntry[];
  invitations: Invitation[];
  storage: { usedMb: number; limitMb: number; reservedMb: number };
  importedExternal: Id[];
}

export interface PersonalData {
  workspace: Workspace;
  projects: Project[];
  collections: Collection[];
  memberships: Membership[];
  works: Work[];
  versions: WorkVersion[];
  wiki: WikiPage[];
  deletedWiki?: WikiPage[];
  ideas: Idea[];
  problems: OpenProblem[];
  edges: CitationEdge[];
}

export type GroupOpKind =
  | 'wiki-create'
  | 'wiki-edit'
  | 'wiki-rename'
  | 'wiki-delete'
  | 'annotation-add'
  | 'annotation-update'
  | 'annotation-delete'
  | 'annotation-reply'
  | 'discussion-post'
  | 'discussion-reply'
  | 'grant-add'
  | 'grant-withdraw'
  | 'membership-add'
  | 'membership-remove'
  | 'idea-save'
  | 'problem-save'
  | 'project-create'
  | 'project-update'
  | 'collection-create'
  | 'work-add'
  | 'work-update'
  | 'session-add'
  | 'member-invite'
  | 'invite-revoke'
  | 'member-role'
  | 'member-remove'
  | 'device-revoke'
  | 'project-override';

export interface GroupOp extends OutboxOp {
  kind: GroupOpKind;
  by: Id;
  deviceId: Id;
}

export interface DeviceState {
  memberId: Id;
  deviceId: Id;
  online: boolean;
  cache: GroupData | null;
  knownEpoch: number;
  /** Server version of each page at the last pull; local edits are based on it, never on an optimistic local version. */
  pulledVersions?: Record<Id, number>;
  personal: PersonalData;
  privateAnnotations: Annotation[];
  readers: ReaderState[];
  ai: AiFragment[];
  nuggets: Nugget[];
  /** Absent in a demonstration saved before links were kept. */
  nuggetLinks?: NuggetLink[];
  tables?: ComparisonTable[];
  settings: Omit<AppSettings, 'theme' | 'density'>;
  sync: {
    settings: SyncSettings;
    outbox: GroupOp[];
    conflicts: Conflict[];
    transfers: TransferJob[];
    lastSuccess: string | null;
    downloaded: Id[];
    /** Files this member holds of group papers that are not shared: only copy, never evicted (R2-03). */
    localOnly?: Id[];
    deviceFreeMb: number;
    locked: { workspaceIds: Id[]; projectIds: Id[]; message: string | null };
    quarantined: GroupOp[];
  };
  /** Bodies of pending (unsent or conflicting) local wiki edits. */
  trash: Id[];
  tagOverlay: Record<Id, Id[]>;
  tags: Tag[];
  /** Saved searches of this person on this device (REQ-WS-05); absent in states saved before they existed. */
  savedSearches?: SavedSearch[];
  backup: { personal: PersonalData; readers: ReaderState[]; privateAnnotations: Annotation[]; at: string } | null;
}

export interface DemoState {
  version: number;
  rev: number;
  active: Id;
  ui: { theme: AppSettings['theme']; density: AppSettings['density'] };
  server: GroupData;
  devices: Record<Id, DeviceState>;
  seq: number;
  /** Simulation only: a copied record shows the synthetic pages of the paper it was copied from. */
  docAliases?: Record<Id, Id>;
}
