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
  /** `reading: 'internal'`: shared for that project's internal reading only (D-235, ADR 0063 §3). */
  grants: { id: Id; projectId: Id; approvedBy: Id; approvedAt: string; canWithdraw: boolean; reading?: 'internal' }[];
}

/** Whether a version reaches this member only for internal reading: then it is read inside its projects only (ADR 0063 §3). */
export const internalOnly = (v: Pick<GroupFileVersion, 'grants'>): boolean => v.grants.length > 0 && v.grants.every((g) => g.reading === 'internal');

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
  /** The person also confirms the members' authorization for internal reading (D-235); only read where the project allows it. */
  internalReading?: boolean;
  /** For internal reading: the sharer checked that this paper is published, accepted or a preprint, where nobody confirmed its status (R7-1-05). */
  publicChecked?: boolean;
}

export type GroupShareResult =
  /**
   * `reading`: how the group holds it now, which a share of a grant already held leaves as it was; absent where the
   * group did not say (a server before rc.7) (R7-2-02).
   */
  | { shared: true; versionId: Id; reading?: 'internal' | 'ordinary' }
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
