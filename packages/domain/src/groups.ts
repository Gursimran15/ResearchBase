import type { GroupTransfer } from './groupFiles';
import type { KeepDefaults } from './groupKeeping';

/** The groups this computer has joined, as the interface shows them (V02_PLAN increment 9). */
export interface GroupView {
  workspaceId: string;
  name: string;
  /** The server's address. */
  origin: string;
  /**
   * `opening`: just after the start. `pending`: an administrator has not agreed yet. `unavailable`: its copy here could
   * not be opened. `locked`: access ended. `away`: the server did not answer for longer than the copy may be used without it.
   */
  state: 'opening' | 'open' | 'pending' | 'locked' | 'away' | 'unavailable';
  /** Records with a change still to send. */
  waiting: number;
  /** Changes that need a decision, and fields changed here and by someone else. */
  held: number;
  conflicts: number;
  /** Records of the group not shown here, because something else on this computer has their identifier. */
  leftOut: number;
  /** How the latest exchange of this session ended; `message` is for the person. */
  last: { at: string; status: GroupExchangeStatus; message: string | null } | null;
  /** When an exchange was last completed, also before this session. */
  lastDone: string | null;
  /** Why it is `away`. */
  away?: 'offline-period-ended' | 'clock-set-back';
  /** Projects this member lost, told until the person has seen it; for a whole group that ended, one without a project. */
  ended?: EndedAccess[];
  /** The group's server was restored from a backup; told until the person has seen it. */
  restored?: RestoredServer;
  copies?: GroupCopies;
  /** Joined with this computer's key (ADR 0052), not with a sign-in provider. */
  key?: boolean;
  /** Another computer signed in with this computer's key since this one last did (ADR52S-01): when, and its name. */
  usedElsewhere?: { at: string; deviceName: string | null };
  /** A group in a shared folder (ADR 0062, D-182): the folder as the person chose it; `origin` is then empty. */
  folder?: string;
  /** On a computer that recovered ownership of a folder group: the owner's other computers not yet cut (§8.6, R6-3-06). */
  lostComputers?: number;
  /** On an owner's computer: how many other computers of the owner's still count, any of which can be cut with the code (R6-3b-08). */
  ownComputers?: number;
  /** What the last look at that folder found. */
  folderStatus?: {
    at: string;
    complete: boolean;
    waiting: number;
    massMissing: boolean;
    away: boolean;
    unreadable: number;
    /** This computer's own files the folder refused at the last look, and why (R6-4-02). */
    unsent?: number;
    refused?: 'full' | 'locked' | 'other' | null;
    message: string | null;
  };
}

/**
 * What cutting the lost owner computers of a folder group would do now (ADR 0062 §8.6, §8.8), decided scope by scope:
 * scopes whose keys another remaining computer can still give (`waiting`), and scopes with keys no remaining computer
 * holds (`unreachable`), with how many packs this computer cannot open in them.
 */
export interface FolderCutPlan {
  /** The computers to cut: those recorded as lost when this computer recovered, or those the person chose. */
  lost: string[];
  /** Every other computer of this person that still counts as the owner's, by name: what the person can choose from (R6-3b-08). */
  computers: { device: string; name: string }[];
  waiting: string[];
  unreachable: { scope: string; packs: number }[];
}

/** A person of a group in a shared folder, as its charter has them (ADR 0062 §3). */
/** A restricted project of a folder group (ADR 0062 §6.2): everyone sees that it exists and who is in it; its name only its members. */
export interface FolderRestricted {
  id: string;
  /** null where this computer does not read the project. */
  name: string | null;
  /** The people in it, by key (`FolderPerson.key`). */
  members: string[];
  mine: boolean;
}

/**
 * A request to join a folder group, as the window lists it (ADR 0062 §7.3). `admitted`: its computer is already in the
 * group. `spent`: its invitation already let someone in, so it cannot be approved (R6-3c-04).
 */
export interface FolderRequest {
  id: string;
  name: string;
  role: 'member' | 'reader' | 'device';
  admitted: boolean;
  spent: boolean;
}

export interface FolderPerson {
  /** Their stable key (R6-2c-05): what a removal names. */
  key: string;
  name: string;
  role: 'owner' | 'admin' | 'member' | 'reader' | 'unsettled';
  removed: boolean;
  computers: number;
  you: boolean;
  /**
   * The owner, an administrator or a former administrator (ADR 0062 §3.6, K-110): only an owner's computer changes
   * their role, removes them or takes them off a project; an administrator's would be void.
   */
  protected?: boolean;
  /**
   * Changes this computer cannot read yet, under keys their computers held that another computer can still give it
   * (ADR 0062 §8.8, R6-3-08): removing them or changing their role now sets those changes aside.
   */
  unread?: number;
  /**
   * Changes that may be theirs in a restricted project this computer is not in (R6-4f-01): its keys never come here, so
   * waiting does not help; going on sets them aside for everyone.
   */
  outside?: number;
  /** Their computers that still count (ADR 0062 §3.3, §14.3): one of several can be cut on its own. */
  devices?: FolderComputer[];
}

/**
 * One computer of a person in a folder group. `unread`: as `FolderPerson.unread`, under the keys this computer held; who
 * wrote a pack is sealed inside it, so these changes may be this computer's, and may be another's that held the keys.
 */
export interface FolderComputer {
  id: string;
  name: string;
  /** This computer. */
  here: boolean;
  unread?: number;
  /** As `FolderPerson.outside`, under the keys this computer held. */
  outside?: number;
}

/** A computer signed in at a group server with the person's account, as the server lists it. */
export interface GroupComputer {
  id: string;
  name: string;
  /** When it signed in. */
  since: string;
  state: 'in-use' | 'signed-out' | 'removed';
  /** This computer. */
  here: boolean;
}
const REMOVAL = ' (only to remove a computer)';
/** The name of a sign-in made only to remove a computer: the server lists each sign-in as a computer (review M33-08). */
export const removalSignIn = (deviceName: string): string => `${deviceName.trim().slice(0, 80 - REMOVAL.length)}${REMOVAL}`;
export const isRemovalSignIn = (name: string): boolean => name.endsWith(REMOVAL);

const SYSTEM_COMPUTER = { Windows: 'A Windows computer', macOS: 'A Mac', Linux: 'A Linux computer' } as const;
/**
 * What a computer is called at a group's server, and so in the list of one's own computers: by its system. A library
 * names its own computer "This computer (Windows)", which that list would show for every other computer as well; the
 * computer's host name is not used, because it often holds a person's name and the server's operator sees it. Names
 * sent before this, such as "This computer (Windows) (only to remove a computer)", are shown the same way.
 */
export const computerName = (name: string): string => {
  const m = /^This computer \((Windows|macOS|Linux)\)(.*)$/s.exec(name);
  return m ? `${SYSTEM_COMPUTER[m[1] as keyof typeof SYSTEM_COMPUTER]}${m[2]}` : name;
};

export interface GroupComputers {
  /** The account's address at the sign-in provider, when it told one. */
  account: string | null;
  computers: GroupComputer[];
}

/** Copies of a group's files on this computer (ADR 0024). */
export interface GroupCopies {
  files: number;
  bytes: number;
  /** Files that should always be available offline and are not here yet; `problem`: why the last one could not be fetched. */
  missing: number;
  problem: string | null;
}

export interface RestoredServer {
  /** When it was restored, and from when the backup was. */
  at: string;
  backupAt: string;
  /** Something here that the backup does not have still waits for the person's decision. */
  waits: boolean;
  /** Shared work of others that the restored server does not have: it stays here to be read until its authors send it again. */
  lost: number;
}

export interface EndedAccess {
  /** Null: the whole group; in a group that is open, an earlier membership in it. */
  projectId: string | null;
  name: string;
  at: string;
  /** False: locked here, until the server confirms it or gives the project back. */
  removed: boolean;
  /** Another program holds a file of it, which goes at the next exchange or start. */
  removing?: true;
  /** Records with changes of this person's that were not sent and went with it. */
  unsent: number;
}

export type GroupExchangeStatus = 'done' | 'later' | 'signed-out' | 'not-allowed' | 'refused' | 'not-understood' | 'locked' | 'pending' | 'failed';

/** When ResearchBase exchanges with group servers by itself (REQ-SYNC-11). */
export interface GroupSchedule {
  frequency: 'automatic' | 'scheduled' | 'manual';
  /** Used by `scheduled`. */
  minutes: number;
}

export interface GroupsView {
  groups: GroupView[];
  schedule: GroupSchedule;
  /** What this computer keeps of every group that has no setting of its own. */
  keep?: KeepDefaults;
  /** Files of groups on their way. */
  transfers?: GroupTransfer[];
}

/**
 * What needs the person's decision in one workspace. Values are text to read, never markup. `theirs` is the field as it
 * is now, and `mark` names that value: a decision carries it, so it is never taken on a value the person did not see.
 */
export interface GroupIssues {
  /** `restored`: newer here than on a server restored from a backup. `more`: records beyond those listed. */
  held: { id: number; kind: 'refused' | 'deleted-there' | 'restored'; reason: string; at: string; records: { id: string; kind: string; title: string }[]; more?: number; takeOut?: boolean }[];
  conflicts: { id: number; recordId: string; kind: string; title: string; field: string; mine: string; theirs: string; at: string; mark: string }[];
}

/**
 * The person's decision. `retry` sends refused changes again, or what a restored server lacks; `restore` brings back what was deleted on the server,
 * with the changes made here; `discard` takes the server's state; `take-out`, offered as `takeOut` for a paper the server
 * did not delete because it is in projects this member may not change, takes it out of those they may; `keep-theirs` and `use-mine` settle one field.
 */
/** The fields whose two versions can both be kept, one after the other: texts people write (Run 4 W5.5). */
export const BOTH_KEPT_FIELDS = ['text', 'abstract', 'questions'] as const;
export type GroupDecision = { do: 'retry' | 'restore' | 'discard' | 'take-out'; id: number } | { do: 'keep-theirs' | 'use-mine' | 'keep-both'; id: number; mark: string }
  /** The person has seen that a project ended. */
  | { do: 'seen-ended'; projectId: string | null }
  /** The person has seen that the server was restored. */
  | { do: 'seen-restored' };
