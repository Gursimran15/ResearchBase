import { canApprove, canChangeRole, canCreateProject, canInvite, canRemove, ROLES, type WorkspaceMember } from './policy/membership';
import type { AiPrivacyMode, FileSharingPolicy, Id, Role, Visibility } from './types';

/**
 * Members, invitations and projects of a group, as its server lists them for one member (V02_PLAN increment 9). Asked
 * for while the screen is open and never kept on this computer: it holds other people's addresses, and every change
 * needs the server anyway.
 */
export interface GroupMember {
  id: Id;
  name: string | null;
  /** Told to the group's owners and admins only. */
  email: string | null;
  role: Role;
  status: 'active' | 'pending';
  /** `key`: joined with this computer's key, no address anyone verified (ADR 0052): approved only with the check code. */
  kind?: 'provider' | 'key';
  /** For a pending key member: whether its computer has sent what the check code is made from. */
  checkReady?: boolean;
  /** For a key member, told to owners and admins: the name its computer gave at its first sign-in (ADR 0052 §2). */
  device?: string | null;
}

export type InvitationState = 'open' | 'used' | 'expired' | 'revoked' | 'lapsed';

export interface GroupInvitation {
  id: Id;
  role: Role;
  boundEmail: string | null;
  createdAt: string;
  expiresAt: string;
  state: InvitationState;
  usedBy: string | null;
}

export interface GroupProjectAccess {
  id: Id;
  name: string;
  ownerId: Id;
  visibility: Visibility;
  /** Null for a project one administers without seeing it. */
  role: Role | null;
  canRead: boolean;
  ownerActive: boolean;
  /** Told to those who manage the project only; otherwise empty. */
  selectedMemberIds: Id[];
  roleOverrides: Record<Id, Role>;
  version: number;
  filePolicy: FileSharingPolicy;
  /** Computers keep no copy of its files and shared words after use (REQ-ACL-09). */
  onlineOnly: boolean;
  /** Where a model may read its papers (ADR 0026). */
  aiRule: AiPrivacyMode;
  /** Internal Research Group Reading is on (D-235, ADR 0063). */
  internalReading: boolean;
  /** The server offers Internal Research Group Reading; an older one does not say (R7-1-01). */
  readingOffered: boolean;
}

export interface GroupAdminView {
  workspaceId: Id;
  memberId: Id;
  members: GroupMember[];
  /** Null for a member who may not see them. */
  invitations: GroupInvitation[] | null;
  projects: GroupProjectAccess[];
}

export type GroupAdminChange =
  /** `checkCode`: typed by the approver, as the person reads it out from their computer; required for a key member. */
  | { do: 'approve'; memberId: Id; checkCode?: string }
  | { do: 'set-role'; memberId: Id; role: Role }
  /** One's own identifier: leaving the group. */
  | { do: 'remove-member'; memberId: Id }
  | { do: 'withdraw-invitation'; invitationId: Id }
  | { do: 'create-project'; name: string; visibility: Visibility }
  | { do: 'file-policy'; projectId: Id; policy: FileSharingPolicy }
  | { do: 'online-only'; projectId: Id; onlineOnly: boolean }
  | { do: 'ai-rule'; projectId: Id; rule: AiPrivacyMode }
  /** Internal Research Group Reading (D-235): decided by who decides about the project's files. */
  | { do: 'internal-reading'; projectId: Id; on: boolean }
  /** `version` is the one the person saw; the server refuses a project changed since. */
  | { do: 'project-access'; projectId: Id; version: number; ownerId: Id; visibility: Visibility; selectedMemberIds: Id[]; roleOverrides: Record<Id, Role> };

const asRule = (m: GroupMember): WorkspaceMember => ({ id: m.id, role: m.role, status: m.status });

/** What this member may do, by the rules the server decides with. It only spares the person a refusal. */
export function adminRights(v: GroupAdminView) {
  const members = v.members.map(asRule);
  const me = members.find((m) => m.id === v.memberId);
  return {
    invite: ROLES.filter((r) => canInvite(me, r).ok),
    createProject: canCreateProject(me).ok,
    /** An invitation is withdrawn by whoever may make one with its role. */
    withdraw: (role: Role) => canInvite(me, role).ok,
    approve: (id: Id) => canApprove(me, members.find((m) => m.id === id)).ok,
    /** The roles this member may be given, without the present one. */
    roles: (id: Id) => ROLES.filter((r) => r !== members.find((m) => m.id === id)?.role && canChangeRole(members, v.memberId, id, r).ok),
    remove: (id: Id) => canRemove(members, v.memberId, id),
    /** Whether files may be shared in it: for its own owner and admins, who see it. */
    /** The whole group's record; that of a project is for everyone who sees it. */
    seeRecord: me?.status === 'active' && (me.role === 'owner' || me.role === 'admin'),
    filePolicy: (p: GroupProjectAccess) => me?.status === 'active' && p.canRead && (p.role === 'owner' || p.role === 'admin'),
    /** The project's owner and admins; the group's owners and admins also without seeing it (it is listed to them then). */
    manage: (p: GroupProjectAccess) => me?.status === 'active' && [p.role, me.role].some((r) => r === 'owner' || r === 'admin'),
    /** Giving it to someone else (D-61): its owner, the group's owners, and the group's admins unless an owner of the group has it. */
    giveAway: (p: GroupProjectAccess) =>
      me?.status === 'active' && (p.ownerId === me.id || me.role === 'owner' || (me.role === 'admin' && !members.some((m) => m.id === p.ownerId && m.status === 'active' && m.role === 'owner'))),
  };
}
