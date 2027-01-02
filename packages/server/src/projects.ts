import type { AiPrivacyMode, FileSharingPolicy, Member, Project, Role, Visibility } from '@researchbase/domain/types';
import { authorize, canSeeProject, projectRole, type PolicyWorld } from '@researchbase/domain/policy/access';
import { AUDIT_ACTIONS, type AuditAction, type AuditEntry } from '@researchbase/domain/groupAudit';
import { canAdministerProjects, canCreateProject, isRole, lostAccess } from '@researchbase/domain/policy/membership';
import { first, type RecordDb } from './db';
import { newId, type Auth } from './sessions';
import { WorkspaceError } from './workspaces';
import { NOT_FOUND_MESSAGE } from './messages';

/**
 * Projects of a group workspace with their visibility and role overrides (docs/V02_PLAN.md increment 3; REQ-ACL-03).
 * Every decision is the domain's `authorize` over a policy world built here from the server's own records: members
 * with their workspace role, and as devices the caller's account's devices that are neither revoked nor signed out.
 * Restricted folders come with the records they restrict (increment 4).
 */

export const PROJECT_NAME_MAX = 200;
const VISIBILITIES: readonly Visibility[] = ['private', 'selected', 'group'];
const CHANGED = 'The group’s members or projects were changed meanwhile. Look at it again, then make your change.';

interface MemberRow { id: string; account_id: string; role: Role; status: 'active' | 'pending' | 'removed'; name: string | null }
interface ProjectRow { id: string; name: string; owner_member_id: string; visibility: Visibility; selected: string; overrides: string; created_at: string; version: number; created_by: string | null; file_policy: FileSharingPolicy; online_only: number; ai_rule: AiPrivacyMode; internal_reading: number }

export interface ProjectView {
  id: string;
  name: string;
  ownerId: string;
  visibility: Visibility;
  /** Your role in this project; null for a project you administer without seeing it. */
  role: Role | null;
  /** Whether you see the project's content. Workspace owners and admins also list projects they do not see. */
  canRead: boolean;
  /** Whether its owner is still an active member: a project whose owner left waits for an administrator to give it to someone. */
  ownerActive: boolean;
  /** Visible to those who manage the project only; otherwise empty. */
  selectedMemberIds: string[];
  roleOverrides: Record<string, Role>;
  version: number;
  /** Whether its administrator allows files to be shared in it (D-46). */
  filePolicy: FileSharingPolicy;
  /** Computers keep no copy of its files and shared words after use (REQ-ACL-09). */
  onlineOnly: boolean;
  /** Where the text of its papers may be read by a model (REQ-AI-03, ADR 0026). */
  aiRule: AiPrivacyMode;
  /** Internal Research Group Reading is on (D-235, ADR 0063). */
  internalReading: boolean;
}

export interface ProjectAccess {
  /** A new owner, an active member (review M16-06). Omitted: the owner stays. */
  ownerId?: string;
  visibility: Visibility;
  selectedMemberIds: string[];
  roleOverrides: Record<string, Role>;
}

export interface Projects {
  create(auth: Auth, workspaceId: string, o: { name: string; visibility: Visibility }): Promise<{ projectId: string }>;
  list(auth: Auth, workspaceId: string): Promise<ProjectView[]>;
  /**
   * Changes who sees the project and with which role. `version` is the version the caller saw; a project changed
   * since is refused, so two managers do not overwrite each other unseen. Taking sight of the project from anyone
   * advances the workspace's revocation epoch in the same batch.
   */
  setAccess(auth: Auth, workspaceId: string, projectId: string, version: number, access: ProjectAccess): Promise<{ version: number; epoch: number }>;
  /** Whether computers may keep copies of the project's files and shared words; decided by who decides about its files. */
  setOnlineOnly(auth: Auth, workspaceId: string, projectId: string, onlineOnly: boolean): Promise<void>;
  /** Where the text of the project's papers may be read by a model; decided by the same people. */
  setAiRule(auth: Auth, workspaceId: string, projectId: string, rule: AiPrivacyMode): Promise<void>;
  /** Whether files may be shared for the project's internal reading (D-235); decided by the same people. */
  setInternalReading(auth: Auth, workspaceId: string, projectId: string, on: boolean): Promise<void>;
  /**
   * What was recorded, newest first (REQ-ACL-08): of the whole group for its owners and admins, of one project for
   * everyone who sees it. Nothing about a project or a file the caller may not know of; who opened a file only to who
   * decides about the project's files, and to the person themselves. `before`: entries older than that number.
   */
  audit(auth: Auth, workspaceId: string, o: { projectId: string | null; before: number | null }): Promise<{ entries: AuditEntry[]; next: number | null }>;
}

/** Entries in one answer, and how many rows are read at most to find them. */
export const AUDIT_PAGE = 100;
const AUDIT_READ = 5_000;
/** How it ended, without the identifiers kept for deciding who is told: of projects, or of a computer. */
const toldOutcome = (action: AuditAction, outcome: string): string => {
  const parts = outcome.split(':');
  if (action === 'open-file') return parts[0]!;
  if (action === 'share-file') return parts.slice(0, -1).join(':');
  return action === 'refused-after-end' ? parts.slice(0, 2).join(':') : outcome;
};
const FILE_ACTIONS: ReadonlySet<AuditAction> = new Set(['share-file', 'withdraw-file-grant', 'open-file']);
const PROJECT_ACTIONS: ReadonlySet<AuditAction> = new Set(['create-project', 'set-project-access', 'admin-gives-self-sight', 'set-file-policy', 'set-online-only', 'set-ai-rule', 'set-internal-reading']);

const parse = <T>(s: string, fallback: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

export function projects(db: RecordDb, now: () => string): Projects {
  async function load(auth: Auth, workspaceId: string) {
    const rows = await db.all<MemberRow>(
      'SELECT m.id, m.account_id, m.role, m.status, a.name FROM workspace_member m JOIN account a ON a.id = m.account_id WHERE m.workspace_id = ?',
      [workspaceId],
    );
    const me = rows.find((r) => r.account_id === auth.accountId && r.status === 'active');
    if (!me) throw new WorkspaceError(404, 'not-found', NOT_FOUND_MESSAGE);
    const devices = await db.all<{ id: string }>('SELECT id FROM device WHERE account_id = ? AND revoked_at IS NULL AND signed_out_at IS NULL', [auth.accountId]);
    const projectRows = await db.all<ProjectRow>(
      'SELECT id, name, owner_member_id, visibility, selected, overrides, created_at, version, created_by, file_policy, online_only, ai_rule, internal_reading FROM project WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY created_at, id',
      [workspaceId],
    );
    const members: Member[] = rows.map((r) => ({
      id: r.id, name: r.name ?? '', initials: '', role: r.role, email: '',
      status: r.status === 'pending' ? 'invited' : r.status,
      // Only the caller's devices are needed: authorize asks about the caller.
      devices: r.id === me.id ? devices.map((d) => ({ id: d.id, label: '', state: 'active' as const, lastSeen: now() })) : [],
    }));
    const projectsList: Project[] = projectRows.map((p) => ({
      id: p.id, workspaceId, name: p.name, description: '', goal: '', ownerId: p.owner_member_id, visibility: p.visibility,
      selectedMemberIds: parse<string[]>(p.selected, []), roleOverrides: parse<Record<string, Role>>(p.overrides, {}),
      aiPolicy: p.ai_rule, onlineOnly: p.online_only === 1, createdAt: p.created_at, color: '', internalReading: p.internal_reading === 1,
    }));
    const world: PolicyWorld = {
      workspaces: [{ id: workspaceId, name: '', kind: 'group', authority: 'group-server', revocationEpoch: 0 }],
      members,
      workspaceMembers: Object.fromEntries(rows.filter((r) => r.status === 'active').map((r) => [r.id, [workspaceId]])),
      projects: projectsList, collections: [], memberships: [], works: [], versions: [], grants: [], annotations: [],
    };
    const creators = new Map(projectRows.map((p) => [p.id, p.created_by ?? p.owner_member_id]));
    return { me, rows, world, projectRows, creators, principal: { memberId: me.id, deviceId: auth.deviceId } };
  }
  /**
   * Which projects a workspace owner or admin administers without seeing them (SECURITY "Projects and visibility";
   * reviews M16-06, M17-02, M18-01, D-61): group and selected-members projects; a private project only by a workspace
   * owner, and only when its owner is no longer an active member or is not the one who created it (it was given to
   * them). Decided by the project's state, not by the request that changed it, so taking a project and then making it
   * private in a second request never hides it from the workspace's owners.
   */
  const administrableBy = (p: Project, active: ReadonlySet<string>, role: Role, createdBy: string | undefined) =>
    p.visibility !== 'private' || (role === 'owner' && (!active.has(p.ownerId) || (createdBy ?? p.ownerId) !== p.ownerId));
  const audience = (world: PolicyWorld, project: Project) =>
    new Set(world.members.filter((m) => m.status === 'active' && canSeeProject(world, m, project)).map((m) => m.id));

  /** Decides a change of who reaches a project and writes it; null when something the decision rests on changed before that. */
  const decideAccess = async (...[auth, workspaceId, projectId, version, access]: Parameters<Projects['setAccess']>): Promise<Awaited<ReturnType<Projects['setAccess']>> | null> => {
    const policy = (await first<{ mark: number }>(db, 'SELECT policy_mark AS mark FROM workspace WHERE id = ?', [workspaceId]))?.mark ?? null;
    const { world, principal, rows, me, projectRows, creators } = await load(auth, workspaceId);
    const project = world.projects.find((p) => p.id === projectId);
    if (!project) throw new WorkspaceError(404, 'not-found', NOT_FOUND_MESSAGE);
    const decision = authorize(world, principal, 'manage-project-members', { kind: 'project', id: projectId });
    // A workspace owner or admin administers a project they do not see (review M16-06).
    const activeIds = new Set(rows.filter((r) => r.status === 'active').map((r) => r.id));
    const administers = canAdministerProjects({ id: me.id, role: me.role, status: me.status }).ok && administrableBy(project, activeIds, me.role, creators.get(project.id));
    if (!decision.allow && !administers) {
      throw decision.code === 'forbidden' ? new WorkspaceError(403, 'forbidden', decision.reason) : new WorkspaceError(404, 'not-found', NOT_FOUND_MESSAGE);
    }
    // A change based on another state than the one read is refused before anything is decided over this read.
    if (projectRows.find((r) => r.id === projectId)!.version !== version) {
      throw new WorkspaceError(409, 'changed', 'This project’s access was changed meanwhile. Look at it again, then make your change.');
    }
    if (!VISIBILITIES.includes(access.visibility)) throw new WorkspaceError(400, 'invalid', 'Choose who sees the project: private, selected or group.');
    const active = new Set(rows.filter((r) => r.status === 'active').map((r) => r.id));
    const removed = new Set(rows.filter((r) => r.status === 'removed').map((r) => r.id));
    // Removed members are dropped, so a list sent back with someone removed since is accepted (review M16-06).
    const selected = [...new Set(access.selectedMemberIds)].filter((id) => !removed.has(id)).sort();
    if (selected.length > 1000 || selected.some((id) => !active.has(id))) throw new WorkspaceError(400, 'invalid', 'Choose members of this workspace.');
    const overrides = Object.entries(access.roleOverrides).filter(([id]) => !removed.has(id));
    if (overrides.length > 1000 || overrides.some(([id, r]) => !active.has(id) || !isRole(r) || r === 'owner')) {
      throw new WorkspaceError(400, 'invalid', 'Project roles are given to members of this workspace, and a project has one owner. Choose members of the group, and one owner.');
    }
    const ownerId = access.ownerId ?? project.ownerId;
    const ownerChanges = ownerId !== project.ownerId;
    if (ownerChanges) {
      // Who may give a project to someone else (reviews M17-01, M18-01, D-61): its owner; a workspace owner who
      // administers it; a workspace admin who administers it, unless a workspace owner owns it (re-checked when
      // written). A project role, even admin, does not include the owner's place. A project an admin takes, or gives
      // to someone who makes it private, stays in the workspace owners' sight (`administrableBy`).
      const ownerRow = rows.find((r) => r.id === project.ownerId);
      const ownerIsWorkspaceOwner = ownerRow?.status === 'active' && ownerRow.role === 'owner';
      const allowed =
        (me.id === project.ownerId) ||
        (administers && me.role === 'owner') ||
        (administers && me.role === 'admin' && !ownerIsWorkspaceOwner);
      if (!allowed) throw new WorkspaceError(403, 'forbidden', 'Only the project’s owner, or the group’s owners and admins, give a project to someone else. Ask one of them.');
      if (!active.has(ownerId)) throw new WorkspaceError(400, 'invalid', 'A project’s owner is an active member of the group. Choose another owner.');
    }
    // An owner who left stays named until someone who may gives the project to someone (review M17-01).
    const next: Project = {
      ...project, ownerId, visibility: access.visibility, selectedMemberIds: access.visibility === 'selected' ? selected : [],
      // The owner has no project role besides owner.
      roleOverrides: Object.fromEntries(overrides.filter(([id]) => id !== ownerId).sort(([a], [b]) => a.localeCompare(b))),
    };
    const nextWorld = { ...world, projects: world.projects.map((p) => (p.id === projectId ? next : p)) };
    const lost = lostAccess(audience(world, project), audience(nextWorld, next));
    // An administrator who gives themselves sight of a project they did not see is recorded as such (SECURITY).
    const meMember = world.members.find((m) => m.id === me.id)!;
    const gainsSight = !canSeeProject(world, meMember, project) && canSeeProject(nextWorld, meMember, next);
    const mark = newId();
    const at = now();
    const results = await db.batch([
      {
        // Re-checked when written: the version, the actor still the member read, and a new owner still active
        // (review M17-05).
        sql: `UPDATE project SET owner_member_id = ?, visibility = ?, selected = ?, overrides = ?, version = version + 1, change_mark = ?
              WHERE id = ? AND workspace_id = ? AND version = ? AND deleted_at IS NULL
              AND (SELECT policy_mark FROM workspace WHERE id = project.workspace_id) = ?
              AND EXISTS (SELECT 1 FROM workspace_member WHERE id = ? AND status = 'active' AND role = ?)
              AND (? = 0 OR EXISTS (SELECT 1 FROM workspace_member WHERE id = ? AND status = 'active'))
              AND (? = 0 OR NOT EXISTS (SELECT 1 FROM workspace_member WHERE id = ? AND status = 'active' AND role = 'owner'))`,
        params: [
          next.ownerId, next.visibility, JSON.stringify(next.selectedMemberIds), JSON.stringify(next.roleOverrides), mark, projectId, workspaceId, version, policy, me.id, me.role,
          ownerChanges ? 1 : 0, next.ownerId,
          // An admin's transfer: the project's owner must still not be a workspace owner when written (review M18-08).
          ownerChanges && me.role === 'admin' && me.id !== project.ownerId ? 1 : 0, project.ownerId,
        ],
      },
      ...(lost.length
        ? [
            { sql: 'UPDATE workspace SET revocation_epoch = revocation_epoch + 1 WHERE id = ? AND EXISTS (SELECT 1 FROM project WHERE change_mark = ?)', params: [workspaceId, mark] },
            // What each of them is told from now on, with the epoch just reached (increment 7).
            {
              sql: `INSERT INTO scope_reduction (workspace_id, member_id, project_id, epoch, issued_at)
                    SELECT ?, j.value, ?, (SELECT revocation_epoch FROM workspace WHERE id = ?), ? FROM json_each(?) j WHERE EXISTS (SELECT 1 FROM project WHERE change_mark = ?)`,
              params: [workspaceId, projectId, workspaceId, at, JSON.stringify(lost), mark],
            },
            {
              sql: 'DELETE FROM project_sight WHERE project_id = ? AND member_id IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM project WHERE change_mark = ?)',
              params: [projectId, JSON.stringify(lost), mark],
            },
          ]
        : []),
      {
        sql: 'INSERT INTO audit (at, workspace_id, actor, action, target, outcome) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM project WHERE change_mark = ?)',
        params: [at, workspaceId, principal.memberId, 'set-project-access', projectId, [`ok:${next.visibility}`, ...(lost.length ? [`reduced:${lost.length}`] : []), ...(next.ownerId !== project.ownerId ? ['owner'] : [])].join(':'), mark],
      },
      ...(gainsSight
        ? [{ sql: 'INSERT INTO audit (at, workspace_id, actor, action, target, outcome) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM project WHERE change_mark = ?)', params: [at, workspaceId, me.id, 'admin-gives-self-sight', projectId, 'ok', mark] }]
        : []),
    ]);
    if (results[0]!.changes !== 1) return null;
    const after = (await first<{ version: number }>(db, 'SELECT version FROM project WHERE id = ?', [projectId]))!;
    const epoch = (await first<{ e: number }>(db, 'SELECT revocation_epoch AS e FROM workspace WHERE id = ?', [workspaceId]))!.e;
    return { version: after.version, epoch };
  };

  /** One rule of a project, by who decides about its files: written and recorded together, or neither. */
  async function setRule(auth: Auth, workspaceId: string, projectId: string, column: 'online_only' | 'ai_rule' | 'internal_reading', value: number | string, action: AuditAction, outcome: string): Promise<void> {
    // The mark first: what changes after it moves it, and the write fails.
    const policy = (await first<{ mark: number }>(db, 'SELECT policy_mark AS mark FROM workspace WHERE id = ?', [workspaceId]))?.mark ?? null;
    const { world, principal } = await load(auth, workspaceId);
    const decision = authorize(world, principal, 'set-file-policy', { kind: 'project', id: projectId });
    if (!decision.allow) throw decision.code === 'forbidden' ? new WorkspaceError(403, 'forbidden', decision.reason) : new WorkspaceError(404, 'not-found', NOT_FOUND_MESSAGE);
    const [changed] = await db.batch([
      {
        sql: `UPDATE project SET ${column} = ? WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM workspace WHERE id = ? AND policy_mark = ?)`,
        params: [value, projectId, workspaceId, workspaceId, policy],
      },
      {
        sql: 'INSERT INTO audit (at, workspace_id, actor, action, target, outcome) SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1',
        params: [now(), workspaceId, principal.memberId, action, projectId, outcome],
      },
    ]);
    if (changed!.changes !== 1) throw new WorkspaceError(409, 'changed', CHANGED);
  }

  return {
    async create(auth, workspaceId, o) {
      const { me } = await load(auth, workspaceId);
      const decision = canCreateProject({ id: me.id, role: me.role, status: me.status });
      if (!decision.ok) throw new WorkspaceError(403, 'forbidden', decision.message);
      const name = o.name.trim();
      if (!name || name.length > PROJECT_NAME_MAX) throw new WorkspaceError(400, 'invalid', `Give the project a name of at most ${PROJECT_NAME_MAX} characters.`);
      if (!VISIBILITIES.includes(o.visibility)) throw new WorkspaceError(400, 'invalid', 'Choose who sees the project: private, selected or group.');
      const projectId = newId();
      await db.batch([
        {
          sql: "INSERT INTO project (id, workspace_id, name, owner_member_id, visibility, selected, overrides, created_at, version, created_by) VALUES (?, ?, ?, ?, ?, '[]', '{}', ?, 1, ?)",
          params: [projectId, workspaceId, name, me.id, o.visibility, now(), me.id],
        },
        { sql: 'INSERT INTO audit (at, workspace_id, actor, action, target, outcome) VALUES (?, ?, ?, ?, ?, ?)', params: [now(), workspaceId, me.id, 'create-project', projectId, `ok:${o.visibility}`] },
      ]);
      return { projectId };
    },

    async list(auth, workspaceId) {
      const { world, principal, projectRows, creators, me: meRow } = await load(auth, workspaceId);
      const me = world.members.find((m) => m.id === principal.memberId)!;
      const versions = new Map(projectRows.map((r) => [r.id, r.version]));
      const policies = new Map(projectRows.map((r) => [r.id, r.file_policy]));
      const isAdmin = canAdministerProjects({ id: meRow.id, role: meRow.role, status: meRow.status }).ok;
      const active = new Set(world.members.filter((m) => m.status === 'active').map((m) => m.id));
      const administrable = (p: Project) => administrableBy(p, active, meRow.role, creators.get(p.id));
      return world.projects
        .map((p) => ({ p, canRead: authorize(world, principal, 'read', { kind: 'project', id: p.id }).allow }))
        // Workspace owners and admins administer projects they do not see (review M16-06): its name and who has
        // access, never its content.
        .filter(({ p, canRead }) => canRead || (isAdmin && administrable(p)))
        .map(({ p, canRead }) => {
          const manages = (isAdmin && administrable(p)) || authorize(world, principal, 'manage-project-members', { kind: 'project', id: p.id }).allow;
          return {
            id: p.id, name: p.name, ownerId: p.ownerId, visibility: p.visibility, role: canRead ? projectRole(world, me, p) : null,
            canRead, ownerActive: active.has(p.ownerId),
            // Removed members are no longer shown, so a list sent back as shown is accepted.
            selectedMemberIds: manages ? p.selectedMemberIds.filter((id) => active.has(id)) : [],
            roleOverrides: manages ? Object.fromEntries(Object.entries(p.roleOverrides).filter(([id]) => active.has(id))) : {},
            version: versions.get(p.id)!,
            filePolicy: policies.get(p.id)!,
            onlineOnly: p.onlineOnly,
            aiRule: p.aiPolicy,
            internalReading: p.internalReading === true,
          };
        });
    },

    setOnlineOnly: (auth, workspaceId, projectId, onlineOnly) => setRule(auth, workspaceId, projectId, 'online_only', onlineOnly ? 1 : 0, 'set-online-only', onlineOnly ? 'ok:on' : 'ok:off'),
    setAiRule: (auth, workspaceId, projectId, rule) => setRule(auth, workspaceId, projectId, 'ai_rule', rule, 'set-ai-rule', `ok:${rule}`),
    setInternalReading: (auth, workspaceId, projectId, on) => setRule(auth, workspaceId, projectId, 'internal_reading', on ? 1 : 0, 'set-internal-reading', on ? 'ok:on' : 'ok:off'),

    async audit(auth, workspaceId, { projectId, before }) {
      const { world, principal, rows, me, creators } = await load(auth, workspaceId);
      const isAdmin = canAdministerProjects({ id: me.id, role: me.role, status: me.status }).ok;
      const active = new Set(rows.filter((r) => r.status === 'active').map((r) => r.id));
      const may = (action: 'read' | 'set-file-policy', id: string) => authorize(world, principal, action, { kind: 'project', id }).allow;
      const reads = new Set(world.projects.filter((p) => may('read', p.id)).map((p) => p.id));
      const decides = new Set([...reads].filter((id) => may('set-file-policy', id)));
      // Its name and who has access, as in `list`; never anything about its files.
      const knows = new Set(world.projects.filter((p) => reads.has(p.id) || (isAdmin && administrableBy(p, active, me.role, creators.get(p.id)))).map((p) => p.id));
      if (projectId !== null && !knows.has(projectId)) throw new WorkspaceError(404, 'not-found', NOT_FOUND_MESSAGE);
      if (projectId === null && !isAdmin) throw new WorkspaceError(403, 'forbidden', 'Only the group’s owners and admins see the whole record. Choose a project of yours to see its record.');
      const projectNames = new Map(world.projects.map((p) => [p.id, p.name]));
      const people = new Map(rows.map((r) => [r.id, r.name ?? '']));
      const entries: AuditEntry[] = [];
      let from = before ?? Number.MAX_SAFE_INTEGER;
      for (let read = 0; read < AUDIT_READ; ) {
        const page = await db.all<{ seq: number; at: string; actor: string | null; action: AuditAction; target: string | null; outcome: string }>(
          `SELECT seq, at, actor, action, target, outcome FROM audit WHERE workspace_id = ? AND seq < ? ${projectId === null ? '' : `AND (target = ? OR action IN ('share-file', 'withdraw-file-grant', 'open-file'))`} ORDER BY seq DESC LIMIT 500`,
          [workspaceId, from, ...(projectId === null ? [] : [projectId])],
        );
        if (!page.length) return { entries, next: null };
        read += page.length;
        const ids = JSON.stringify([...new Set(page.flatMap((r) => (FILE_ACTIONS.has(r.action) && r.target ? [r.target] : [])))]);
        // A withdrawal names the grant, the others the version; a version may be shared with several projects.
        const files = await db.all<{ grant_id: string; project_id: string; version_id: string; file_name: string }>(
          `SELECT g.id AS grant_id, g.project_id, g.version_id, v.file_name FROM file_grant g JOIN file_version v ON v.workspace_id = g.workspace_id AND v.id = g.version_id
           WHERE g.workspace_id = ? AND (g.version_id IN (SELECT value FROM json_each(?)) OR g.id IN (SELECT value FROM json_each(?)))`,
          [workspaceId, ids, ids],
        );
        for (const r of page) {
          from = r.seq;
          if (!AUDIT_ACTIONS.includes(r.action)) continue;
          let about: string | null = null;
          let project: string | null = null;
          if (FILE_ACTIONS.has(r.action)) {
            // A version may be shared with several projects. The entry says which it is about: the last part of a share,
            // all that gave the file to whoever opened it. Nobody learns of another one (review M30-04).
            const parts = r.outcome.split(':');
            const named = r.action === 'open-file' ? parts.slice(1) : parts.slice(-1);
            const at = files.filter((f) => (r.action === 'withdraw-file-grant' ? f.grant_id === r.target : f.version_id === r.target && named.includes(f.project_id)));
            // Who opened a file is for who decides about the project's files, and for the person themselves.
            const seen = at.find((f) => (projectId === null || f.project_id === projectId) && (r.action === 'open-file' && r.actor !== me.id ? decides : reads).has(f.project_id));
            // A share that was refused left no file there, and so no name: it is told by its project (review M31-05).
            const refusedIn = r.action === 'share-file' && reads.has(named[0]!) && (projectId === null || named[0] === projectId) ? named[0]! : null;
            const where = seen?.project_id ?? refusedIn;
            if (where === null) continue;
            [about, project] = [seen?.file_name ?? null, r.action === 'open-file' ? null : (projectNames.get(where) ?? null)];
          } else if (PROJECT_ACTIONS.has(r.action)) {
            if (!r.target || !knows.has(r.target)) continue;
            about = projectNames.get(r.target) ?? null;
          } else if (r.target) about = people.get(r.target) || null;
          entries.push({ seq: r.seq, at: r.at, actor: r.actor !== null && people.has(r.actor) ? { id: r.actor, name: people.get(r.actor)! } : null, action: r.action, about, project, outcome: toldOutcome(r.action, r.outcome) });
          if (entries.length === AUDIT_PAGE) return { entries, next: from };
        }
      }
      return { entries, next: from };
    },

    async setAccess(...change) {
      // Who loses sight follows from the members as well: decided again when anything of that changed until it was written
      // (review M26-05). What is refused only then was changed by someone else: the person looks at it again.
      for (let tries = 1; tries <= 3; tries++) {
        const done = await decideAccess(...change).catch((e: unknown) => {
          if (tries === 1 || !(e instanceof WorkspaceError)) throw e;
        });
        if (done) return done;
        if (done === undefined) break;
      }
      throw new WorkspaceError(409, 'changed', CHANGED);
    },
  };
}
