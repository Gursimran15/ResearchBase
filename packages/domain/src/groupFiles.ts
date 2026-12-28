import type { Id, RightsBasis } from './types';

/**
 * Files shared in a group, as one member's computer knows them (V02_PLAN increment 5; ADR 0015). The server lists only
 * what this member may open; nothing here says that a file exists which is not listed.
 */
export interface GroupFileVersion {
  id: Id;
  workId: Id;
  sha256: string;
  size: number;
  parts: number;
  partSize: number;
  kind: 'pdf' | 'supplement';
  label: string;
  fileName: string;
  grants: { id: Id; projectId: Id; approvedBy: Id; approvedAt: string; canWithdraw: boolean }[];
}

/** The group's use of the server's file store. */
export interface GroupUsage {
  usedBytes: number;
  reservedBytes: number;
  quotaBytes: number;
  /** The store is at least 70 % full. */
  warning: boolean;
}

export interface GroupFilesView {
  /** `here`: kept on this computer, so it opens without the server. */
  versions: (GroupFileVersion & { here: boolean })[];
  /** Null when the server was not asked. */
  usage: GroupUsage | null;
  asked: boolean;
}

export interface ShareFileInput {
  workId: Id;
  projectId: Id;
  kind: 'pdf' | 'supplement';
  label: string;
  rights: { basis: RightsBasis; licence: string; unpublished: boolean; institutionApproved: boolean };
  /** The person confirms that passing the file on to the project's members is permitted (D-46). */
  confirmed: boolean;
}

export type GroupShareResult =
  | { shared: true; versionId: Id }
  /** Nothing was sent. `needsConfirmation`: only the person's confirmation is missing. */
  | { shared: false; needsConfirmation: boolean; explanation: string };

/** A file on its way, for the person who waits for it. */
export interface GroupTransfer {
  id: string;
  workspaceId: Id;
  workId: Id;
  direction: 'up' | 'down';
  fileName: string;
  /** Parts done, of how many; `of` is 0 until that is known. */
  done: number;
  of: number;
}
