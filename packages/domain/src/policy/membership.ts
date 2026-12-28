import { fromB64url, toB64url, utf8 } from '../keyAccounts';
import type { Id, Role } from '../types';

/**
 * Membership of a group workspace (REQ-ACL-02, REQ-ACL-03; docs/V02_PLAN.md increment 3; SECURITY "Identity and
 * invitations"). Pure rules, shared by the server, which decides, and the desktop, which explains. Nothing here
 * trusts what a client sends: the server looks every input up in its own records.
 *
 * - Workspace members are managed by its owners and admins. An admin never changes or removes an owner, and never
 *   makes anyone an owner; only an owner does.
 * - The last active owner can be neither demoted nor removed, nor leave (TC-ACL-01, "last owner removed").
 * - An invitation is single-use, expires within INVITATION_MAX_DAYS, carries one role no higher than its creator's,
 *   and is either bound to one identity (issuer and a verified email) or needs an admin's approval when redeemed.
 */

export const INVITATION_MAX_DAYS = 7;

/** Higher is more. Owners and admins administer the workspace; the other roles differ in projects only. */
export const ROLE_RANK: Readonly<Record<Role, number>> = { owner: 5, admin: 4, researcher: 3, contributor: 2, viewer: 1 };
export const ROLES: readonly Role[] = ['owner', 'admin', 'researcher', 'contributor', 'viewer'];

export function isRole(x: unknown): x is Role {
  return typeof x === 'string' && (ROLES as readonly string[]).includes(x);
}

export type MemberStatus = 'active' | 'pending' | 'removed';

/** A member of one workspace as the server records it. `pending`: redeemed an invitation awaiting approval. */
export interface WorkspaceMember {
  id: Id;
  role: Role;
  status: MemberStatus;
}

export type MembershipDecision = { ok: true } | { ok: false; code: 'not-found' | 'forbidden' | 'last-owner'; message: string };

const OK: MembershipDecision = { ok: true };
const NOT_MEMBER: MembershipDecision = { ok: false, code: 'not-found', message: 'Not found. Check the invitation, or ask whoever invited you.' };
const forbidden = (message: string): MembershipDecision => ({ ok: false, code: 'forbidden', message });
const LAST_OWNER: MembershipDecision = {
  ok: false,
  code: 'last-owner',
  message: 'A workspace needs an owner. Make another member an owner first.',
};

const administers = (m: WorkspaceMember) => m.status === 'active' && (m.role === 'owner' || m.role === 'admin');
const activeOwners = (members: readonly WorkspaceMember[]) => members.filter((m) => m.status === 'active' && m.role === 'owner');

/** May `actor` invite someone with `role`? */
export function canInvite(actor: WorkspaceMember | undefined, role: Role): MembershipDecision {
  if (!actor || actor.status !== 'active') return NOT_MEMBER;
  if (!administers(actor)) return forbidden('Only workspace owners and admins can invite.');
  if (role === 'owner' && actor.role !== 'owner') return forbidden('Only an owner can invite an owner.');
  return OK;
}

/** May `actor` approve a pending member, or revoke an invitation? The same as inviting with that role. */
export function canApprove(actor: WorkspaceMember | undefined, pending: WorkspaceMember | undefined): MembershipDecision {
  if (!actor || actor.status !== 'active') return NOT_MEMBER;
  // The actor's authority first, so a refusal tells someone without it nothing about the target (review M16-10).
  if (!administers(actor)) return forbidden('Only workspace owners and admins can approve members.');
  if (!pending || pending.status !== 'pending') return NOT_MEMBER;
  return canInvite(actor, pending.role);
}

/** May `actor` give `target` the role `role`? Changing one's own role follows the same rules. */
export function canChangeRole(members: readonly WorkspaceMember[], actorId: Id, targetId: Id, role: Role): MembershipDecision {
  const actor = members.find((m) => m.id === actorId);
  const target = members.find((m) => m.id === targetId);
  if (!actor || actor.status !== 'active') return NOT_MEMBER;
  if (!administers(actor)) return forbidden('Only workspace owners and admins can change roles.');
  if (!target || target.status !== 'active') return NOT_MEMBER;
  if (actor.role !== 'owner' && (target.role === 'owner' || role === 'owner')) return forbidden('Only an owner can change an owner’s role or make someone an owner.');
  if (target.role === 'owner' && role !== 'owner' && activeOwners(members).length === 1) return LAST_OWNER;
  return OK;
}

/** May `actor` remove `target`? Anyone may leave; owners and admins remove others (an admin, no owner). */
export function canRemove(members: readonly WorkspaceMember[], actorId: Id, targetId: Id): MembershipDecision {
  const actor = members.find((m) => m.id === actorId);
  const target = members.find((m) => m.id === targetId);
  if (!actor || actor.status !== 'active') return NOT_MEMBER;
  if (actorId !== targetId && !administers(actor)) return forbidden('Only workspace owners and admins can remove members.');
  if (!target || target.status === 'removed') return NOT_MEMBER;
  if (actorId !== targetId) {
    if (target.role === 'owner' && actor.role !== 'owner') return forbidden('Only an owner can remove an owner.');
  }
  if (target.status === 'active' && target.role === 'owner' && activeOwners(members).length === 1) return LAST_OWNER;
  return OK;
}

// ------------------------------------------------------------------ invitations

/** An invitation as the server records it; the secret itself is never stored, only a verifier. */
export interface Invitation {
  id: Id;
  workspaceId: Id;
  role: Role;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
  revokedAt: string | null;
  /** Bound to one identity: the provider's issuer and an email the provider verified. Null: needs approval. */
  boundTo: { issuer: string; email: string } | null;
}

/** Who is redeeming, as the server's verified sign-in knows them. */
export interface RedeemingIdentity {
  issuer: string;
  email: string | null;
  emailVerified: boolean;
}

export type RedeemDecision =
  | { ok: true; status: 'active' | 'pending' }
  | { ok: false; code: 'not-found' | 'expired' | 'used' | 'identity' | 'already-member'; message: string };

/** Checks an invitation's expiry against INVITATION_MAX_DAYS; the creator chooses at most that. */
export function invitationExpiry(createdAt: string, days: number): string | null {
  if (!Number.isInteger(days) || days < 1 || days > INVITATION_MAX_DAYS) return null;
  const at = Date.parse(createdAt);
  return Number.isFinite(at) ? new Date(at + days * 86_400_000).toISOString() : null;
}

const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * May `who` redeem `inv` now? A revoked invitation is answered as an unknown one. A bound invitation needs the same
 * issuer and the same email, verified by the provider (TC-ACL-04: another account of the provider, or the same email
 * under another issuer, is refused); it makes the member active. An unbound one makes them pending an admin's
 * approval. `member` is the redeeming account's current membership of the workspace, if any.
 */
export function redeemDecision(inv: Invitation | undefined, who: RedeemingIdentity, now: string, member: WorkspaceMember | undefined): RedeemDecision {
  if (!inv || inv.revokedAt) return { ok: false, code: 'not-found', message: 'This invitation is not valid. Ask for a new one.' };
  if (inv.consumedAt) return { ok: false, code: 'used', message: 'This invitation has already been used. Ask for a new one.' };
  if (Date.parse(now) >= Date.parse(inv.expiresAt)) return { ok: false, code: 'expired', message: 'This invitation has expired. Ask for a new one.' };
  if (member && member.status !== 'removed') return { ok: false, code: 'already-member', message: 'You are already a member of this workspace.' };
  if (inv.boundTo) {
    const matches = who.issuer === inv.boundTo.issuer && who.email !== null && who.emailVerified && sameEmail(who.email, inv.boundTo.email);
    if (!matches) return { ok: false, code: 'identity', message: 'This invitation is for another account. Sign in with the account it was sent to.' };
    return { ok: true, status: 'active' };
  }
  return { ok: true, status: 'pending' };
}

// ------------------------------------------------------------------ the invitation's text

/**
 * What a person passes on: `researchbase-invite/1#<origin>#<server key>#<secret>`. An origin never contains `#`.
 * The desktop pins the key when it joins and refuses a server whose `/v1/server-key` differs, so the pin never rests
 * on that route alone (review M11-12). Only the secret is sent to the server.
 */
export const INVITE_PREFIX = 'researchbase-invite/1#';

export interface InvitationText {
  origin: string;
  serverKey: string;
  secret: string;
}

/** 32 bytes in base64url without padding: the server key and the secret. */
const KEY32 = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
/**
 * An origin as `URL.origin` writes it: https with a lower-case host name, or http on this computer only, with a port
 * only when it is not the scheme's default. No user, path, query or fragment.
 */
const ORIGIN = /^(https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]))(?::([1-9][0-9]{0,4}))?$/;

/** Whether `origin` is one a desktop may join: https, or http on loopback (see ORIGIN). */
export function joinableOrigin(origin: string): boolean {
  const m = ORIGIN.exec(origin);
  if (!m) return false;
  if (m[2] === undefined) return true;
  const port = Number(m[2]);
  return port <= 65535 && !(origin.startsWith('https:') && port === 443) && !(origin.startsWith('http:') && port === 80);
}

export function formatInvitation(x: InvitationText): string {
  return `${INVITE_PREFIX}${x.origin}#${x.serverKey}#${x.secret}`;
}

/** Reads an invitation's text, or null when it is not one. */
function parseText(s: string): InvitationText | null {
  if (s.length > 600 || !s.startsWith(INVITE_PREFIX)) return null;
  const parts = s.slice(INVITE_PREFIX.length).split('#');
  if (parts.length !== 3) return null;
  const [origin, serverKey, secret] = parts as [string, string, string];
  if (!joinableOrigin(origin) || !KEY32.test(serverKey) || !KEY32.test(secret)) return null;
  return { origin, serverKey, secret };
}

/**
 * The link of an invitation (ADR 0052 §2): `<origin>/join#rbi1.<base64url of its text>`. What follows `#` is never sent
 * to the server, whether a browser or a mail scanner opens the link; the page there only says what to do with it.
 */
export const LINK_MARK = '/join#rbi1.';

export function invitationLink(x: InvitationText): string {
  return `${x.origin}${LINK_MARK}${toB64url(utf8(formatInvitation(x)))}`;
}

/**
 * What was pasted: the invitation, `'address-differs'` for a link whose address is not the invitation's own, or null.
 * Takes the link, the link percent-encoded as some mail programs write it, or the invitation's text.
 */
export function readInvitationInput(raw: string): InvitationText | 'address-differs' | null {
  let s = raw.trim();
  if (s.length > 2_000) return null;
  if (!s.startsWith(INVITE_PREFIX) && s.includes('%')) {
    try {
      s = decodeURIComponent(s).trim();
    } catch {
      return null;
    }
  }
  if (s.startsWith(INVITE_PREFIX)) return parseText(s);
  // What mail and chat put around a link (`<…>`, quotes, a full stop after it), and a query a mail tool adds to the page's
  // address, are not part of it (review R4-W5S2b-03).
  s = s.replace(/^[<"'“‘(\[]+/u, '').replace(/[>"'”’)\].,;:]+$/u, '').replace(/\/join\?[^#]*#rbi1\./, LINK_MARK);
  const at = s.indexOf(LINK_MARK);
  if (at <= 0) return null;
  const encoded = s.slice(at + LINK_MARK.length);
  // Base64url only: the fragment holds no `#` and no `://`.
  if (!/^[A-Za-z0-9_-]{1,800}$/.test(encoded)) return null;
  let text = '';
  try {
    for (const b of fromB64url(encoded)) {
      if (b < 0x21 || b > 0x7e) return null;
      text += String.fromCharCode(b);
    }
  } catch {
    return null;
  }
  const inv = parseText(text);
  if (!inv) return null;
  return s.slice(0, at) === inv.origin ? inv : 'address-differs';
}

/** Reads an invitation as `readInvitationInput` does, or null when it is not one or its link names another address. */
export function parseInvitation(raw: string): InvitationText | null {
  const r = readInvitationInput(raw);
  return r === 'address-differs' ? null : r;
}

// ------------------------------------------------------------------ projects

/** Owners, admins and researchers create projects (SECURITY "Roles"). */
export function canCreateProject(actor: WorkspaceMember | undefined): MembershipDecision {
  if (!actor || actor.status !== 'active') return NOT_MEMBER;
  return actor.role === 'owner' || actor.role === 'admin' || actor.role === 'researcher'
    ? OK
    : forbidden('Owners, admins and researchers create projects.');
}

/**
 * May `actor` manage a project's members, visibility and owner without seeing its content (SECURITY "Projects and
 * visibility"; review M16-06)? The workspace's owners and admins: they administer membership, and a project whose
 * owner left must still be given to someone. Seeing the content is a separate decision (`canSeeProject`): an
 * administrator who adds themselves is recorded in the audit.
 */
export function canAdministerProjects(actor: WorkspaceMember | undefined): MembershipDecision {
  if (!actor || actor.status !== 'active') return NOT_MEMBER;
  return administers(actor) ? OK : forbidden('Only workspace owners and admins manage projects they do not own.');
}

/**
 * Who loses sight of a project when its access changes: members who could see it before and cannot after. A change
 * that takes access from anyone is a scope reduction and advances the workspace's revocation epoch (ADR 0011).
 */
export function lostAccess(before: ReadonlySet<Id>, after: ReadonlySet<Id>): Id[] {
  return [...before].filter((id) => !after.has(id)).sort();
}
