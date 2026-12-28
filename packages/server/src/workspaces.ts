import type { Role } from '@researchbase/domain/types';
import {
  canApprove, canChangeRole, canInvite, canRemove, invitationExpiry, isRole, redeemDecision,
  type Invitation, type MembershipDecision, type RedeemDecision as RedeemDecisionResult, type WorkspaceMember,
} from '@researchbase/domain/policy/membership';
import { first, type RecordDb, type Statement } from './db';
import { newId, tokenHash, type Auth } from './sessions';
import { NOT_FOUND_MESSAGE } from './messages';
import { B64URL_32, checkCode, commitmentOf, KEY_ISSUER, memberNameProblem, plainText, sameCheckCode } from '@researchbase/domain/keyAccounts';
import { creatorNow, sha256, type KeyCodes } from './keySignIn';

/**
 * Workspaces, members and invitations on the server (docs/V02_PLAN.md increment 3; REQ-ACL-02, REQ-ACL-03). The
 * rules are the domain's (`policy/membership.ts`); this file looks every input up in the server's own records and
 * writes each change as one batch whose statements re-check their own conditions, because two administrators may act
 * at once and D1 has no interactive transactions (db.ts).
 */

export class WorkspaceError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const NOT_FOUND = () => new WorkspaceError(404, 'not-found', NOT_FOUND_MESSAGE);
/** A change that kept losing to other changes of the members (review M16-08). */
const CHANGED = () => new WorkspaceError(409, 'changed', 'The members changed meanwhile. Try again.');

function fail(d: MembershipDecision): never {
  if (d.ok) throw new Error('not a refusal');
  throw d.code === 'not-found' ? NOT_FOUND() : new WorkspaceError(d.code === 'last-owner' ? 409 : 403, d.code, d.message);
}

/** The longest workspace name. */
export const NAME_MAX = 120;
/** Workspaces one account may create (review M16-07). */
export const WORKSPACES_PER_ACCOUNT = 20;
/** How often a change is decided again when the members changed under it (review M16-08). */
const TRIES = 3;

/**
 * Who may create a workspace on this server (review M16-07): the operator's choice. `anyone` signed in, or accounts
 * whose provider verified one of the listed emails. A sign-in creates an account for anyone the configured provider
 * authenticates, so a group's server lists its organisers.
 */
export type WorkspaceCreators = 'anyone' | { emails: readonly string[] };
const EMAIL_MAX = 320;

export interface MemberView {
  id: string;
  name: string | null;
  /** Shown to the workspace's owners and admins only. */
  email: string | null;
  role: Role;
  status: 'active' | 'pending';
  joinedAt: string | null;
  /** `key`: this computer's key, no verified address (ADR 0052 §2). */
  kind: 'provider' | 'key';
  /** For a pending key account: whether its computer has sent what its check code is made from. */
  checkReady?: boolean;
  /** For a key account, to its group's owners and admins: the name its computer gave itself (ADR 0052 §2). */
  device?: string | null;
}

export interface InvitationView {
  id: string;
  role: Role;
  boundEmail: string | null;
  createdAt: string;
  expiresAt: string;
  /** `lapsed`: its creator can no longer make it (demoted or removed), so it cannot be redeemed (review M17-05). */
  state: 'open' | 'used' | 'expired' | 'revoked' | 'lapsed';
  /** Who redeemed it, for a used one (SECURITY "Identity and invitations"). */
  usedBy: { name: string | null; email: string | null } | null;
}

interface MemberRow { id: string; account_id: string; role: Role; status: 'active' | 'pending' | 'removed' }

export interface Workspaces {
  /** A key account sends the commitment of its check code, as every key member does (ADR52S-02). */
  create(auth: Auth, name: string, commitment?: string): Promise<{ workspaceId: string; memberId: string }>;
  /** The workspaces the caller is an active or pending member of. */
  mine(auth: Auth): Promise<{ id: string; name: string; memberId: string; role: Role; status: 'active' | 'pending' }[]>;
  members(auth: Auth, workspaceId: string): Promise<MemberView[]>;
  /** A new invitation and its secret, which is shown once and never stored. */
  invite(auth: Auth, workspaceId: string, o: { role: Role; days: number; email: string | null }): Promise<{ id: string; secret: string; expiresAt: string }>;
  invitations(auth: Auth, workspaceId: string): Promise<InvitationView[]>;
  revokeInvitation(auth: Auth, workspaceId: string, invitationId: string): Promise<void>;
  /** A key account sends the commitment of its check code's value (ADR 0052 §2); a provider's account sends none. */
  redeem(auth: Auth, secret: string, commitment?: string, name?: string): Promise<{ workspaceId: string; memberId: string; status: 'active' | 'pending' }>;
  /** The value a joining key account committed to, sent once after the server named the membership (ADR52R-01). */
  reveal(auth: Auth, workspaceId: string, memberId: string, value: string): Promise<void>;
  /** A key account is approved only with the check code its computer shows, typed by the approver (D-124). */
  approve(auth: Auth, workspaceId: string, memberId: string, typedCode?: string): Promise<void>;
  setRole(auth: Auth, workspaceId: string, memberId: string, role: Role): Promise<void>;
  /** Removes a member (or the caller, leaving). Advances the workspace's revocation epoch in the same batch. */
  remove(auth: Auth, workspaceId: string, memberId: string): Promise<{ epoch: number }>;
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** What key accounts need here (ADR 0052): the address their check codes name, and the codes the server was given. */
export interface WorkspaceKeyOptions {
  origin: string;
  codes: KeyCodes;
}

export function workspaces(db: RecordDb, now: () => string, creators: WorkspaceCreators = 'anyone', key?: WorkspaceKeyOptions): Workspaces {
  // Asked of the account's issuer: a restore that lost the key row still knows the account (review W5S1-02).
  const isKeyAccount = async (accountId: string) => !!(await first(db, 'SELECT 1 AS x FROM account WHERE id = ? AND issuer = ?', [accountId, KEY_ISSUER]));
  const audit = (workspaceId: string | null, actor: string | null, action: string, target: string | null, outcome: string): Statement => ({
    sql: 'INSERT INTO audit (at, workspace_id, actor, action, target, outcome) VALUES (?, ?, ?, ?, ?, ?)',
    params: [now(), workspaceId, actor, action, target, outcome],
  });
  const log = (s: Statement) => db.run(s.sql, s.params);
  const roster = (workspaceId: string) =>
    db.all<MemberRow>("SELECT id, account_id, role, status FROM workspace_member WHERE workspace_id = ? AND status != 'removed'", [workspaceId]);
  const asMembers = (rows: MemberRow[]): WorkspaceMember[] => rows.map((r) => ({ id: r.id, role: r.role, status: r.status }));
  /** The caller's membership; a workspace they are not in is not found, whatever exists. */
  async function caller(auth: Auth, workspaceId: string): Promise<{ me: MemberRow; rows: MemberRow[] }> {
    const rows = await roster(workspaceId);
    const me = rows.find((r) => r.account_id === auth.accountId && r.status === 'active');
    if (!me) throw NOT_FOUND();
    return { me, rows };
  }
  const OWNERS_LEFT = "(SELECT COUNT(*) FROM workspace_member WHERE workspace_id = ? AND role = 'owner' AND status = 'active')";

  return {
    async create(auth, name, commitment) {
      const n = name.trim();
      if (!n || n.length > NAME_MAX) throw new WorkspaceError(400, 'invalid', `Give the group a name of at most ${NAME_MAX} characters.`);
      const keyAccount = await isKeyAccount(auth.accountId);
      if (keyAccount && (typeof commitment !== 'string' || !B64URL_32.test(commitment))) throw new WorkspaceError(400, 'invalid', 'Send the commitment of the check code.');
      if (keyAccount) {
        // A key account creates groups only under the creator's code configured now; RB_WORKSPACE_CREATORS never
        // applies to it (ADR52R-09).
        if (!key || !(await creatorNow({ db, codes: key.codes }, auth.accountId)).creator) throw new WorkspaceError(403, 'forbidden', 'This computer may not create groups on this server. Ask to be invited to one.');
      } else if (creators !== 'anyone') {
        const who = await first<{ email: string | null; email_verified: number }>(db, 'SELECT email, email_verified FROM account WHERE id = ?', [auth.accountId]);
        const listed = who?.email && who.email_verified === 1 && creators.emails.some((e) => e.trim().toLowerCase() === who.email!.trim().toLowerCase());
        if (!listed) throw new WorkspaceError(403, 'forbidden', 'This server’s operator has not allowed your account to create workspaces. Ask to be invited to one.');
      }
      const workspaceId = newId();
      const memberId = newId();
      const at = now();
      // The limit is checked in the statement, so creations at once cannot pass it together.
      const [made] = await db.batch([
        {
          sql: 'INSERT INTO workspace (id, name, created_at, created_by) SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM workspace WHERE created_by = ?) < ?',
          params: [workspaceId, n, at, auth.accountId, auth.accountId, WORKSPACES_PER_ACCOUNT],
        },
        {
          sql: "INSERT INTO workspace_member (id, workspace_id, account_id, role, status, created_at, joined_at) SELECT ?, ?, ?, 'owner', 'active', ?, ? WHERE EXISTS (SELECT 1 FROM workspace WHERE id = ?)",
          params: [memberId, workspaceId, auth.accountId, at, at, workspaceId],
        },
        { sql: 'INSERT INTO audit (at, workspace_id, actor, action, target, outcome) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM workspace WHERE id = ?)', params: [at, workspaceId, memberId, 'create-workspace', workspaceId, 'ok', workspaceId] },
        ...(keyAccount ? [{ sql: 'INSERT INTO member_check (member_id, commitment, value, name) SELECT ?, ?, NULL, (SELECT name FROM account WHERE id = ?) WHERE EXISTS (SELECT 1 FROM workspace_member WHERE id = ?)', params: [memberId, commitment!, auth.accountId, memberId] }] : []),
      ]);
      if (made!.changes !== 1) throw new WorkspaceError(403, 'limit', `One account creates at most ${WORKSPACES_PER_ACCOUNT} groups. Delete one you no longer use, or ask another member to create it.`);
      return { workspaceId, memberId };
    },

    async mine(auth) {
      return db.all(
        `SELECT w.id AS id, w.name AS name, m.id AS memberId, m.role AS role, m.status AS status
         FROM workspace_member m JOIN workspace w ON w.id = m.workspace_id
         WHERE m.account_id = ? AND m.status != 'removed' ORDER BY w.name`,
        [auth.accountId],
      );
    },

    async members(auth, workspaceId) {
      const { me } = await caller(auth, workspaceId);
      const admin = me.role === 'owner' || me.role === 'admin';
      // A key member's name is the one given when joining, kept with the membership (review W5S1-08).
      const rows = await db.all<{ id: string; name: string | null; email: string | null; role: Role; status: 'active' | 'pending'; joined_at: string | null; issuer: string; ready: number | null; device: string | null }>(
        `SELECT m.id, COALESCE(c.name, a.name) AS name, a.email, m.role, m.status, m.joined_at, a.issuer, c.value IS NOT NULL AS ready,
                (SELECT d.name FROM device d WHERE d.account_id = m.account_id ORDER BY d.created_at, d.id LIMIT 1) AS device
           FROM workspace_member m JOIN account a ON a.id = m.account_id LEFT JOIN member_check c ON c.member_id = m.id
         WHERE m.workspace_id = ? AND m.status != 'removed' ORDER BY m.created_at, m.id`,
        [workspaceId],
      );
      // Pending members are known to those who can approve them only.
      return rows
        .filter((r) => admin || r.status === 'active')
        .map((r) => ({
          id: r.id, name: r.name, email: admin ? r.email : null, role: r.role, status: r.status, joinedAt: r.joined_at, kind: r.issuer === KEY_ISSUER ? ('key' as const) : ('provider' as const),
          ...(r.issuer === KEY_ISSUER && r.status === 'pending' ? { checkReady: r.ready === 1 } : {}),
          ...(r.issuer === KEY_ISSUER && admin ? { device: r.device } : {}),
        }));
    },

    async invite(auth, workspaceId, o) {
      const { me } = await caller(auth, workspaceId);
      if (!isRole(o.role)) throw new WorkspaceError(400, 'invalid', 'Choose a role.');
      const decision = canInvite({ id: me.id, role: me.role, status: me.status }, o.role);
      if (!decision.ok) fail(decision);
      const at = now();
      const expiresAt = invitationExpiry(at, o.days);
      if (!expiresAt) throw new WorkspaceError(400, 'invalid', 'An invitation is valid for 1 to 7 days. Choose a time in that range.');
      const email = o.email?.trim() || null;
      if (email && (email.length > EMAIL_MAX || !/^[^\s@]+@[^\s@]+$/.test(email))) throw new WorkspaceError(400, 'invalid', 'That is not an email address. Check it, or leave it empty for a link anyone with it can use.');
      // Bound to the inviter's way of signing in: a key has no address anyone verified, so nobody could use it (review W5S1-07).
      if (email && (await isKeyAccount(auth.accountId))) throw new WorkspaceError(400, 'invalid', 'You joined with this computer’s key, which has no email address, so an invitation cannot be bound to one. Leave the address empty: you approve whoever uses the link.');
      // Bound to the inviter's provider: a group signs in with one provider (ADR 0012); the email must be verified
      // by it when the invitation is redeemed.
      const issuer = email ? (await first<{ issuer: string }>(db, 'SELECT issuer FROM account WHERE id = ?', [auth.accountId]))!.issuer : null;
      const secret = b64url(crypto.getRandomValues(new Uint8Array(32)));
      const id = newId();
      await db.batch([
        {
          sql: 'INSERT INTO invitation (id, workspace_id, verifier, role, bound_issuer, bound_email, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          params: [id, workspaceId, await tokenHash(secret), o.role, issuer, email, me.id, at, expiresAt],
        },
        audit(workspaceId, me.id, 'invite', id, email ? `ok:${o.role}:bound` : `ok:${o.role}:approval`),
      ]);
      return { id, secret, expiresAt };
    },

    async invitations(auth, workspaceId) {
      const { me, rows: members } = await caller(auth, workspaceId);
      if (me.role !== 'owner' && me.role !== 'admin') throw new WorkspaceError(403, 'forbidden', 'Only the group’s owners and admins can see invitations. Ask one of them.');
      const at = Date.parse(now());
      const creatorMay = (createdBy: string, role: Role) => {
        const c = members.find((m) => m.id === createdBy);
        return canInvite(c ? { id: c.id, role: c.role, status: c.status } : undefined, role).ok;
      };
      const rows = await db.all<{ id: string; role: Role; bound_email: string | null; created_at: string; expires_at: string; consumed_at: string | null; revoked_at: string | null; created_by: string; used_name: string | null; used_email: string | null }>(
        `SELECT i.id, i.role, i.bound_email, i.created_at, i.expires_at, i.consumed_at, i.revoked_at, i.created_by, a.name AS used_name, a.email AS used_email
           FROM invitation i LEFT JOIN account a ON a.id = i.consumed_by WHERE i.workspace_id = ? ORDER BY i.created_at DESC, i.id`,
        [workspaceId],
      );
      return rows.map((r) => ({
        id: r.id, role: r.role, boundEmail: r.bound_email, createdAt: r.created_at, expiresAt: r.expires_at,
        state: r.revoked_at ? 'revoked' : r.consumed_at ? 'used' : at >= Date.parse(r.expires_at) ? 'expired' : creatorMay(r.created_by, r.role) ? 'open' : 'lapsed',
        usedBy: r.consumed_at ? { name: r.used_name, email: r.used_email } : null,
      }));
    },

    async revokeInvitation(auth, workspaceId, invitationId) {
      const { me } = await caller(auth, workspaceId);
      // The actor's authority first: someone without it learns nothing about the invitation (review M16-10).
      if (me.role !== 'owner' && me.role !== 'admin') throw new WorkspaceError(403, 'forbidden', 'Only the group’s owners and admins can withdraw invitations. Ask one of them.');
      const inv = await first<{ role: Role }>(db, 'SELECT role FROM invitation WHERE id = ? AND workspace_id = ?', [invitationId, workspaceId]);
      if (!inv) throw NOT_FOUND();
      const decision = canInvite({ id: me.id, role: me.role, status: me.status }, inv.role);
      if (!decision.ok) fail(decision);
      const [changed] = await db.batch([
        { sql: 'UPDATE invitation SET revoked_at = ? WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL', params: [now(), invitationId] },
      ]);
      if (changed!.changes !== 1) throw new WorkspaceError(409, 'not-open', 'This invitation has already been used or withdrawn. Ask for a new one.');
      await log(audit(workspaceId, me.id, 'revoke-invitation', invitationId, 'ok'));
    },

    async redeem(auth, secret, commitment, givenName) {
      const keyAccount = await isKeyAccount(auth.accountId);
      if (keyAccount && (typeof commitment !== 'string' || !B64URL_32.test(commitment))) throw new WorkspaceError(400, 'invalid', 'Send the commitment of the check code.');
      const name = keyAccount ? plainText(givenName ?? '').trim() : null;
      const nameProblem = keyAccount ? memberNameProblem(name!) : null;
      if (nameProblem) throw new WorkspaceError(400, 'invalid', nameProblem);
      const row = await first<{ id: string; workspace_id: string; role: Role; created_at: string; expires_at: string; consumed_at: string | null; consumed_by: string | null; revoked_at: string | null; bound_issuer: string | null; bound_email: string | null; created_by: string }>(
        db,
        'SELECT id, workspace_id, role, created_at, expires_at, consumed_at, consumed_by, revoked_at, bound_issuer, bound_email, created_by FROM invitation WHERE verifier = ?',
        [await tokenHash(secret)],
      );
      // The same request again, after a lost answer (ADR52R-07, review W5S1-06): the membership this invitation made for
      // this account is answered, and nothing is written; the repeat's commitment is not taken, the first one holds.
      if (row && row.consumed_by === auth.accountId) {
        const made = await first<{ id: string; status: 'active' | 'pending' }>(db, "SELECT id, status FROM workspace_member WHERE invitation_id = ? AND account_id = ? AND status != 'removed'", [row.id, auth.accountId]);
        if (made) return { workspaceId: row.workspace_id, memberId: made.id, status: made.status };
      }
      const who = (await first<{ issuer: string; email: string | null; email_verified: number }>(db, 'SELECT issuer, email, email_verified FROM account WHERE id = ?', [auth.accountId]))!;
      const inv: Invitation | undefined = row
        ? {
            id: row.id, workspaceId: row.workspace_id, role: row.role, createdAt: row.created_at, expiresAt: row.expires_at, consumedAt: row.consumed_at, revokedAt: row.revoked_at,
            boundTo: row.bound_issuer && row.bound_email ? { issuer: row.bound_issuer, email: row.bound_email } : null,
          }
        : undefined;
      const members = row ? await roster(row.workspace_id) : [];
      const current = members.find((r) => r.account_id === auth.accountId);
      const creator = members.find((r) => r.id === row?.created_by);
      const at = now();
      let decision: RedeemDecisionResult = redeemDecision(inv, { issuer: who.issuer, email: who.email, emailVerified: who.email_verified === 1 }, at, current ? { id: current.id, role: current.role, status: current.status } : undefined);
      // An invitation lasts only while its creator could still make it: removing or demoting them ends the access they
      // arranged (review M16-05). It is then answered as an unknown one, as a withdrawn one is.
      let reason: string = decision.ok ? '' : decision.code;
      if (decision.ok && !canInvite(creator ? { id: creator.id, role: creator.role, status: creator.status } : undefined, row!.role).ok) {
        decision = { ok: false, code: 'not-found', message: 'This invitation is not valid. Ask for a new one.' };
        reason = 'creator';
      }
      if (!decision.ok) {
        // Refusals are audited without the secret, with the account that tried (review M16-10); an unknown secret
        // names no workspace.
        await log(audit(row?.workspace_id ?? null, `account:${auth.accountId}`, 'redeem-invitation', row?.id ?? null, `refused:${reason}`));
        throw new WorkspaceError(decision.code === 'already-member' ? 409 : decision.code === 'not-found' ? 404 : 403, decision.code, decision.message);
      }
      const memberId = newId();
      // The invitation is spent and the member added in one batch. Each statement re-checks, when written: the
      // invitation unused; its creator still able to make it; the account not yet a member (so neither the same
      // invitation sent twice at once, nor two invitations, give one account two memberships; review M16-08).
      const notMember = "NOT EXISTS (SELECT 1 FROM workspace_member WHERE workspace_id = ? AND account_id = ? AND status != 'removed')";
      const creatorMay = `EXISTS (SELECT 1 FROM workspace_member WHERE id = ? AND status = 'active' AND (role = 'owner' OR (role = 'admin' AND ? != 'owner')))`;
      const results = await db.batch([
        {
          sql: `UPDATE invitation SET consumed_at = ?, consumed_by = ? WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ? AND ${notMember} AND ${creatorMay}`,
          params: [at, auth.accountId, row!.id, at, row!.workspace_id, auth.accountId, row!.created_by, row!.role],
        },
        {
          sql: `INSERT INTO workspace_member (id, workspace_id, account_id, role, status, created_at, joined_at, invitation_id)
                SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM invitation WHERE id = ? AND consumed_by = ? AND consumed_at = ?) AND ${notMember}`,
          params: [memberId, row!.workspace_id, auth.accountId, row!.role, decision.status, at, decision.status === 'active' ? at : null, row!.id, row!.id, auth.accountId, at, row!.workspace_id, auth.accountId],
        },
        ...(keyAccount
          ? [{ sql: 'INSERT INTO member_check (member_id, commitment, value, name) SELECT ?, ?, NULL, ? WHERE EXISTS (SELECT 1 FROM workspace_member WHERE id = ? AND account_id = ?)', params: [memberId, commitment!, name, memberId, auth.accountId] }]
          : []),
      ]);
      if (results[0]!.changes !== 1 || results[1]!.changes !== 1) {
        // Refused only when written: said as it is, and audited like any other refusal (review M17-05).
        const now2 = await first<{ consumed_at: string | null; revoked_at: string | null }>(db, 'SELECT consumed_at, revoked_at FROM invitation WHERE id = ?', [row!.id]);
        const member = await first(db, "SELECT 1 AS x FROM workspace_member WHERE workspace_id = ? AND account_id = ? AND status != 'removed'", [row!.workspace_id, auth.accountId]);
        const [status, code, why, message] = member
          ? ([409, 'already-member', 'already-member', 'You are already a member of this workspace.'] as const)
          : now2?.consumed_at
            ? ([403, 'used', 'used', 'This invitation has already been used. Ask for a new one.'] as const)
            : ([404, 'not-found', now2?.revoked_at ? 'revoked' : 'creator', 'This invitation is not valid. Ask for a new one.'] as const);
        await log(audit(row!.workspace_id, `account:${auth.accountId}`, 'redeem-invitation', row!.id, `refused:${why}`));
        throw new WorkspaceError(status, code, message);
      }
      await log(audit(row!.workspace_id, memberId, 'redeem-invitation', row!.id, `ok:${decision.status}`));
      return { workspaceId: row!.workspace_id, memberId, status: decision.status };
    },

    async reveal(auth, workspaceId, memberId, value) {
      if (!B64URL_32.test(value)) throw new WorkspaceError(400, 'invalid', 'Send the value of 32 bytes in base64url.');
      // Only the member's own computer, pending or active; anyone else is answered as for a group they are not in.
      const row = await first<{ commitment: string; value: string | null }>(
        db,
        `SELECT c.commitment, c.value FROM member_check c JOIN workspace_member m ON m.id = c.member_id
          WHERE c.member_id = ? AND m.workspace_id = ? AND m.account_id = ? AND m.status != 'removed'`,
        [memberId, workspaceId, auth.accountId],
      );
      if (!row) throw NOT_FOUND();
      if (row.value === value) return;
      if (row.value !== null || (await commitmentOf(sha256, value)) !== row.commitment) {
        // Recorded once for each member: a pending member could otherwise fill the group's record (review W5S1-09).
        await db.run(
          "INSERT INTO audit (at, workspace_id, actor, action, target, outcome) SELECT ?, ?, ?, 'reveal-check', ?, 'refused:value' WHERE NOT EXISTS (SELECT 1 FROM audit WHERE workspace_id = ? AND action = 'reveal-check' AND target = ?)",
          [now(), workspaceId, memberId, memberId, workspaceId, memberId],
        );
        throw new WorkspaceError(409, 'check-value', 'This is not the value this computer committed to. Remove the group from this computer and join again with a new invitation.');
      }
      const done = await db.run('UPDATE member_check SET value = ? WHERE member_id = ? AND value IS NULL', [value, memberId]);
      if (done.changes !== 1) throw new WorkspaceError(409, 'check-value', 'The value was already sent. Open Groups to see your check code.');
    },

    async approve(auth, workspaceId, memberId, typedCode) {
      const { me, rows } = await caller(auth, workspaceId);
      const target = rows.find((r) => r.id === memberId);
      const decision = canApprove({ id: me.id, role: me.role, status: me.status }, target ? { id: target.id, role: target.role, status: target.status } : undefined);
      if (!decision.ok) fail(decision);
      // A key account has no address anyone verified: the approver types the code the person reads out (ADR 0052 §2).
      // Asked of the account's issuer, so a key account whose key row is missing is not approved without a code (review W5S1-02).
      const keyed = await first<{ public_key: string | null; value: string | null }>(
        db,
        'SELECT k.public_key, c.value FROM account a LEFT JOIN account_key k ON k.account_id = a.id LEFT JOIN member_check c ON c.member_id = ? WHERE a.id = ? AND a.issuer = ?',
        [memberId, target!.account_id, KEY_ISSUER],
      );
      if (keyed) {
        if (!key || keyed.value === null || keyed.public_key === null) {
          await log(audit(workspaceId, me.id, 'approve-member', memberId, 'refused:not-ready'));
          throw new WorkspaceError(409, 'check-not-ready', 'This person’s computer has not finished joining. Ask them to open Groups, then try again.');
        }
        const expected = await checkCode(sha256, { origin: key.origin, workspaceId, memberId, publicKey: keyed.public_key, value: keyed.value });
        if (typeof typedCode !== 'string' || !sameCheckCode(typedCode, expected)) {
          await log(audit(workspaceId, me.id, 'approve-member', memberId, 'refused:check-code'));
          throw new WorkspaceError(403, 'check-code', 'This is not the check code this person’s computer shows. Ask them to read it out again, by speaking, not in the message that carried the link.');
        }
      }
      const at = now();
      // The actor's authority is re-checked when written (review M16-08).
      const done = await db.run(
        `UPDATE workspace_member SET status = 'active', joined_at = ? WHERE id = ? AND workspace_id = ? AND status = 'pending'
         AND EXISTS (SELECT 1 FROM workspace_member WHERE id = ? AND status = 'active' AND role = ?)`,
        [at, memberId, workspaceId, me.id, me.role],
      );
      if (done.changes !== 1) throw NOT_FOUND();
      await log(audit(workspaceId, me.id, 'approve-member', memberId, 'ok'));
    },

    async setRole(auth, workspaceId, memberId, role) {
      if (!isRole(role)) throw new WorkspaceError(400, 'invalid', 'Choose a role.');
      for (let attempt = 0; attempt < TRIES; attempt++) {
        const { me, rows } = await caller(auth, workspaceId);
        const decision = canChangeRole(asMembers(rows), me.id, memberId, role);
        if (!decision.ok) fail(decision);
        const target = rows.find((r) => r.id === memberId)!;
        // Re-checked in the statement: the actor's role and the target's as read (so two owners who demote each other
        // at once do not both succeed; review M16-08), and the last owner stays an owner.
        const done = await db.run(
          `UPDATE workspace_member SET role = ? WHERE id = ? AND workspace_id = ? AND status = 'active' AND role = ?
           AND EXISTS (SELECT 1 FROM workspace_member WHERE id = ? AND status = 'active' AND role = ?)
           AND (role != 'owner' OR ? = 'owner' OR ${OWNERS_LEFT} > 1)`,
          [role, memberId, workspaceId, target.role, me.id, me.role, role, workspaceId],
        );
        if (done.changes === 1) {
          await log(audit(workspaceId, me.id, 'set-role', memberId, `ok:${role}`));
          return;
        }
        // The members changed meanwhile: decided again from what they are now.
      }
      throw CHANGED();
    },

    async remove(auth, workspaceId, memberId) {
      for (let attempt = 0; attempt < TRIES; attempt++) {
        const { me, rows } = await caller(auth, workspaceId);
        const decision = canRemove(asMembers(rows), me.id, memberId);
        if (!decision.ok) fail(decision);
        const target = rows.find((r) => r.id === memberId)!;
        const removal = newId();
        const at = now();
        const results = await db.batch([
          {
            // Re-checked when written: the target and the actor as read (review M16-08), and the last owner.
            sql: `UPDATE workspace_member SET status = 'removed', removed_at = ?, removal = ? WHERE id = ? AND workspace_id = ? AND status = ? AND role = ?
                  AND EXISTS (SELECT 1 FROM workspace_member WHERE id = ? AND status = 'active' AND role = ?)
                  AND (role != 'owner' OR status != 'active' OR ${OWNERS_LEFT} > 1)`,
            params: [at, removal, memberId, workspaceId, target.status, target.role, me.id, me.role, workspaceId],
          },
          // The invitations they made end with their membership (review M16-05).
          { sql: 'UPDATE invitation SET revoked_at = ? WHERE created_by = ? AND consumed_at IS NULL AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM workspace_member WHERE removal = ?)', params: [at, memberId, removal] },
          // Taking access away advances the epoch by one, in the batch that records it (V02_PLAN increment 7).
          { sql: 'UPDATE workspace SET revocation_epoch = revocation_epoch + 1 WHERE id = ? AND EXISTS (SELECT 1 FROM workspace_member WHERE removal = ?)', params: [workspaceId, removal] },
          // What the removed member is answered with from now on, signed when asked (B-07).
          {
            sql: `INSERT INTO revocation (workspace_id, member_id, device_id, kind, epoch, issued_at)
                  SELECT ?, ?, NULL, 'membership-removed', (SELECT revocation_epoch FROM workspace WHERE id = ?), ?
                  WHERE EXISTS (SELECT 1 FROM workspace_member WHERE removal = ?)`,
            params: [workspaceId, memberId, workspaceId, at, removal],
          },
          {
            sql: 'INSERT INTO audit (at, workspace_id, actor, action, target, outcome) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM workspace_member WHERE removal = ?)',
            params: [at, workspaceId, me.id, me.id === memberId ? 'leave' : 'remove-member', memberId, 'ok', removal],
          },
        ]);
        if (results[0]!.changes !== 1) continue; // the members changed meanwhile: decided again
        // The epoch this removal reached, as its batch recorded it (not read again after it; review M16-08).
        const epoch = (await first<{ e: number }>(db, "SELECT epoch AS e FROM revocation WHERE workspace_id = ? AND member_id = ? AND kind = 'membership-removed' ORDER BY seq DESC LIMIT 1", [workspaceId, memberId]))!.e;
        return { epoch };
      }
      throw CHANGED();
    },
  };
}
