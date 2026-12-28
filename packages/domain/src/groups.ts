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
