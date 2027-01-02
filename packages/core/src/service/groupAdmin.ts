import type { GroupAdminChange, GroupAdminView, GroupInvitation, GroupMember, GroupProjectAccess, InvitationState } from '@researchbase/domain/groupAdmin';
import { AUDIT_ACTIONS, type AuditEntry, type GroupAuditView } from '@researchbase/domain/groupAudit';
import { isFilePolicy } from '@researchbase/domain/groupLibrary';
import { invitationLink, isRole, parseInvitation } from '@researchbase/domain/policy/membership';
import { isAiMode } from '@researchbase/domain/ai/privacy';
import type { Id, Role, Visibility } from '@researchbase/domain/types';

/**
 * Members, invitations and projects of one group, asked of its server and changed there (V02_PLAN increment 9). Nothing
 * is kept here, and nothing is queued: each change is the server's to decide, while the person waits.
 */
export type Ask = (method: 'GET' | 'POST', where: string, body: unknown, expected: number) => Promise<Record<string, unknown>>;

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const STATES: readonly InvitationState[] = ['open', 'used', 'expired', 'revoked', 'lapsed'];
const VISIBILITIES: readonly Visibility[] = ['private', 'selected', 'group'];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A server's words, for one line on the screen: without control, invisible or direction characters, which could make one name look like another. */
const line = (v: unknown, max: number): string | null =>
  // Joiners (U+200C, U+200D) stay: names in Persian and Indic scripts need them (ADR52S-06; review R4-W5S2b-03).
  typeof v === 'string' ? v.replace(/(?![\u200C\u200D])\p{Cf}/gu, '').replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim().slice(0, max) || null : null;

export class AdminAnswerError extends Error {}

const need = (ok: boolean): void => { if (!ok) throw new AdminAnswerError('the answer was not understood'); };
function list<T>(v: unknown, read: (x: Record<string, unknown>) => T): T[] {
  need(Array.isArray(v));
  return (v as unknown[]).map((x) => { need(isObject(x)); return read(x as Record<string, unknown>); });
}
const id = (v: unknown): Id => { need(typeof v === 'string' && ID.test(v)); return v as Id; };
const role = (v: unknown): Role => { need(isRole(v)); return v as Role; };
const time = (v: unknown): string => { need(typeof v === 'string' && !Number.isNaN(Date.parse(v))); return v as string; };

const member = (m: Record<string, unknown>): GroupMember => {
  need(m.status === 'active' || m.status === 'pending');
  return {
    id: id(m.id), name: line(m.name, 200), email: line(m.email, 320), role: role(m.role), status: m.status as GroupMember['status'],
    ...(m.kind === 'key' ? { kind: 'key' as const } : {}), ...(typeof m.checkReady === 'boolean' ? { checkReady: m.checkReady } : {}),
    // The computer's name, as the server tells it to owners and admins, on one line (review R4-W5S2-04).
    ...(m.kind === 'key' && 'device' in m ? { device: line(m.device, 100) } : {}),
  };
};
const invitation = (i: Record<string, unknown>): GroupInvitation => {
  need(STATES.includes(i.state as InvitationState));
  const by = isObject(i.usedBy) ? i.usedBy : null;
  return { id: id(i.id), role: role(i.role), boundEmail: line(i.boundEmail, 320), createdAt: time(i.createdAt), expiresAt: time(i.expiresAt), state: i.state as InvitationState, usedBy: by && (line(by.name, 200) ?? line(by.email, 320)) };
};
const project = (p: Record<string, unknown>): GroupProjectAccess => {
  need(VISIBILITIES.includes(p.visibility as Visibility) && typeof p.canRead === 'boolean' && typeof p.ownerActive === 'boolean' && Number.isSafeInteger(p.version) && Array.isArray(p.selectedMemberIds) && isObject(p.roleOverrides));
  return {
    id: id(p.id), name: line(p.name, 300) ?? '', ownerId: id(p.ownerId), visibility: p.visibility as Visibility, role: p.role === null ? null : role(p.role),
    canRead: p.canRead as boolean, ownerActive: p.ownerActive as boolean, selectedMemberIds: (p.selectedMemberIds as unknown[]).map(id),
    roleOverrides: Object.fromEntries(Object.entries(p.roleOverrides as Record<string, unknown>).map(([k, r]) => [id(k), role(r)])), version: p.version as number,
    // Absent from a server of an earlier version, where nobody could be told.
    filePolicy: isFilePolicy(p.filePolicy) ? p.filePolicy : 'none',
    onlineOnly: p.onlineOnly === true,
    aiRule: isAiMode(p.aiRule) ? p.aiRule : 'disabled',
    internalReading: p.internalReading === true,
    // An older server says nothing of it, and does not offer it (R7-1-01).
    readingOffered: typeof p.internalReading === 'boolean',
  };
};

export async function readAdmin(ask: Ask, workspaceId: Id, memberId: Id): Promise<GroupAdminView> {
  const at = `/v1/workspaces/${encodeURIComponent(workspaceId)}`;
  const members = list((await ask('GET', `${at}/members`, undefined, 200)).members, member);
  const projects = list((await ask('GET', `${at}/projects`, undefined, 200)).projects, project);
  const me = members.find((m) => m.id === memberId);
  const administers = me?.status === 'active' && (me.role === 'owner' || me.role === 'admin');
  const invitations = administers ? list((await ask('GET', `${at}/invitations`, undefined, 200)).invitations, invitation) : null;
  return { workspaceId, memberId, members, invitations, projects };
}

/** What the server recorded, as far as it tells this member. Kinds of entries a later version added are left out. */
export async function readAudit(ask: Ask, workspaceId: Id, projectId: Id | null, before: number | null): Promise<GroupAuditView> {
  const query = [projectId === null ? '' : `project=${encodeURIComponent(projectId)}`, before === null ? '' : `before=${before}`].filter(Boolean).join('&');
  const r = await ask('GET', `/v1/workspaces/${encodeURIComponent(workspaceId)}/audit${query ? `?${query}` : ''}`, undefined, 200);
  need(r.next === null || (Number.isSafeInteger(r.next) && (before === null || (r.next as number) < before)));
  const entries = list(r.entries, (x): AuditEntry | null => {
    need(Number.isSafeInteger(x.seq) && (x.actor === null || isObject(x.actor)) && typeof x.action === 'string' && typeof x.outcome === 'string');
    if (!(AUDIT_ACTIONS as readonly string[]).includes(x.action as string)) return null;
    const by = x.actor as Record<string, unknown> | null;
    return { seq: x.seq as number, at: time(x.at), actor: by && { id: id(by.id), name: line(by.name, 200) ?? '' }, action: x.action as AuditEntry['action'], about: line(x.about, 300), project: line(x.project, 300), outcome: line(x.outcome, 200) ?? '' };
  });
  return { entries: entries.filter((x) => x !== null), next: r.next as number | null };
}

export async function changeAdmin(ask: Ask, workspaceId: Id, c: GroupAdminChange): Promise<void> {
  const at = `/v1/workspaces/${encodeURIComponent(workspaceId)}`;
  const e = encodeURIComponent;
  switch (c.do) {
    case 'approve': await ask('POST', `${at}/members/${e(c.memberId)}/approve`, c.checkCode ? { checkCode: c.checkCode } : {}, 204); return;
    case 'set-role': await ask('POST', `${at}/members/${e(c.memberId)}/role`, { role: c.role }, 204); return;
    case 'remove-member': await ask('POST', `${at}/members/${e(c.memberId)}/remove`, {}, 200); return;
    case 'withdraw-invitation': await ask('POST', `${at}/invitations/${e(c.invitationId)}/revoke`, {}, 204); return;
    case 'create-project': await ask('POST', `${at}/projects`, { name: c.name, visibility: c.visibility }, 201); return;
    case 'file-policy': await ask('POST', `${at}/projects/${e(c.projectId)}/file-policy`, { policy: c.policy }, 204); return;
    case 'online-only': await ask('POST', `${at}/projects/${e(c.projectId)}/online-only`, { onlineOnly: c.onlineOnly }, 204); return;
    case 'ai-rule': await ask('POST', `${at}/projects/${e(c.projectId)}/ai-rule`, { rule: c.rule }, 204); return;
    case 'internal-reading': await ask('POST', `${at}/projects/${e(c.projectId)}/internal-reading`, { on: c.on }, 204); return;
    case 'project-access': {
      const { version, ownerId, visibility, selectedMemberIds, roleOverrides } = c;
      await ask('POST', `${at}/projects/${e(c.projectId)}/access`, { version, ownerId, visibility, selectedMemberIds, roleOverrides }, 200);
    }
  }
}

/**
 * Makes an invitation and returns it as a link (ADR 0052 §2), made from the text the server tells once. It must name
 * the server and key this computer knows: passed on, another address would send the invited person elsewhere.
 */
export async function invite(ask: Ask, workspaceId: Id, o: { role: Role; days: number; email: string | null }, known: { origin: string; serverKey: string }): Promise<{ invitation: string; expiresAt: string }> {
  const r = await ask('POST', `/v1/workspaces/${encodeURIComponent(workspaceId)}/invitations`, o, 201);
  const text = typeof r.invitation === 'string' ? parseInvitation(r.invitation) : null;
  need(text !== null && text.origin === known.origin && text.serverKey === known.serverKey);
  return { invitation: invitationLink(text!), expiresAt: time(r.expiresAt) };
}
