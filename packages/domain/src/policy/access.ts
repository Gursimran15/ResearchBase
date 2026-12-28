import type {
  Annotation,
  Collection,
  FileGrant,
  Id,
  Member,
  Membership,
  Project,
  Role,
  Work,
  WorkVersion,
  Workspace,
} from '../types';

/**
 * Deny-by-default authorization over the actual record and attachment
 * (review P0-1). The group server will run the authoritative copy of this rule
 * on every protected operation; clients use the same rule only to explain
 * what they show. Nothing supplied by a client (owner, role, ACL, object key)
 * is trusted: every input here is looked up from the world.
 */

export interface PolicyWorld {
  workspaces: Workspace[];
  members: Member[];
  /** memberId -> workspaceIds the member belongs to */
  workspaceMembers: Record<Id, Id[]>;
  projects: Project[];
  collections: Collection[];
  memberships: Membership[];
  works: Work[];
  versions: WorkVersion[];
  grants: FileGrant[];
  annotations: Annotation[];
}

export interface Principal {
  memberId: Id;
  deviceId: Id;
}

export type Action =
  | 'read'
  | 'download-file'
  | 'annotate'
  | 'share-annotation'
  | 'comment'
  | 'add-paper'
  | 'grant-file'
  /** Withdraw a file grant: its approver while they may still grant files there, or the project's owner or admin (B-06). */
  | 'withdraw-file-grant'
  /** Set the project's file-sharing policy (D-46): the project administrator's decision (B-06). */
  | 'set-file-policy'
  /** Edit shared paper details and folders (SECURITY "Roles"). */
  | 'edit-metadata'
  /**
   * Remove an annotation from its audience: its author withdraws their own, a project's owner or admin removes a shared
   * one (moderation). The server records who removed it in `removedBy` (review M13-02).
   */
  | 'remove-annotation'
  /** Restore a deleted record from the server's retention (B-06). */
  | 'restore-record'
  /** Choose between conflicting versions of a shared record: the right to make the edit itself (B-06). */
  | 'resolve-conflict'
  | 'edit-project'
  | 'manage-project-members'
  | 'manage-workspace-members'
  | 'export-workspace';

export type Target =
  | { kind: 'workspace'; id: Id }
  | { kind: 'project'; id: Id }
  | { kind: 'collection'; id: Id }
  | { kind: 'work'; id: Id }
  | { kind: 'version'; id: Id }
  | { kind: 'annotation'; id: Id }
  | { kind: 'grant'; id: Id };

/**
 * 'not-found' is returned whenever the principal may not know the target
 * exists, so a denial reveals no identifiers, counts or titles.
 */
export type Decision = { allow: true } | { allow: false; code: 'not-found' | 'forbidden' | 'inactive'; reason: string };

const ALLOW: Decision = { allow: true };
const NOT_FOUND: Decision = { allow: false, code: 'not-found', reason: 'Not found or not shared with you. Ask the project’s owner if you need it.' };

/**
 * The role matrix of SECURITY "Roles", extended by B-06. A project role (or the workspace role where the project has
 * no override) decides project actions; `withdraw-file-grant` on a grant and `restore-record` and `resolve-conflict`
 * on an annotation have their own rules in `authorize`.
 */
const EDITOR: Action[] = ['read', 'download-file', 'annotate', 'share-annotation', 'comment', 'add-paper', 'edit-metadata', 'restore-record', 'resolve-conflict'];
const MANAGER: Action[] = [...EDITOR, 'grant-file', 'withdraw-file-grant', 'set-file-policy', 'edit-project', 'manage-project-members'];
const PROJECT_CAPS: Record<Role, ReadonlySet<Action>> = {
  owner: new Set<Action>(MANAGER),
  admin: new Set<Action>(MANAGER),
  researcher: new Set<Action>([...EDITOR, 'grant-file']),
  contributor: new Set<Action>(EDITOR),
  viewer: new Set<Action>(['read', 'download-file', 'annotate']),
};

/** Workspace-level actions come only from the workspace role, never a project override. */
const WORKSPACE_ACTIONS: ReadonlySet<Action> = new Set(['manage-workspace-members', 'export-workspace']);
const WORKSPACE_ADMIN_ROLES: ReadonlySet<Role> = new Set(['owner', 'admin']);

function activeMember(world: PolicyWorld, p: Principal): Member | null {
  const m = world.members.find((x) => x.id === p.memberId);
  if (!m || m.status !== 'active') return null;
  const d = m.devices.find((x) => x.id === p.deviceId);
  if (!d || d.state !== 'active') return null;
  return m;
}

function inWorkspace(world: PolicyWorld, memberId: Id, workspaceId: Id): boolean {
  return (world.workspaceMembers[memberId] ?? []).includes(workspaceId);
}

/**
 * Effective role in a project: the project's owner manages it; otherwise an
 * override replaces the workspace role for project actions only. Neither
 * confers workspace administration.
 */
export function projectRole(_world: PolicyWorld, member: Member, project: Project): Role {
  if (project.ownerId === member.id) return 'owner';
  return project.roleOverrides[member.id] ?? member.role;
}

export function canSeeProject(world: PolicyWorld, member: Member, project: Project): boolean {
  if (!inWorkspace(world, member.id, project.workspaceId)) return false;
  if (project.ownerId === member.id) return true;
  switch (project.visibility) {
    case 'group':
      return true;
    case 'selected':
      return project.selectedMemberIds.includes(member.id);
    case 'private':
      // Administration of membership does not confer reading of private content.
      return false;
  }
}

/** Restrictions on a collection and all its ancestors apply together. */
export function canSeeCollection(world: PolicyWorld, member: Member, collection: Collection): boolean {
  const project = world.projects.find((p) => p.id === collection.projectId);
  if (!project || !canSeeProject(world, member, project)) return false;
  let c: Collection | undefined = collection;
  const seen = new Set<Id>();
  while (c) {
    if (seen.has(c.id)) return false; // cycle: deny
    seen.add(c.id);
    if (c.restrictedTo && project.ownerId !== member.id && !c.restrictedTo.includes(member.id)) return false;
    c = c.parentId ? world.collections.find((x) => x.id === c!.parentId) : undefined;
  }
  return true;
}

/** Memberships of a work that this member can see. */
export function visibleMemberships(world: PolicyWorld, member: Member, workId: Id): Membership[] {
  return world.memberships.filter((ms) => {
    if (ms.workId !== workId) return false;
    const project = world.projects.find((p) => p.id === ms.projectId);
    if (!project || !canSeeProject(world, member, project)) return false;
    if (ms.collectionId) {
      const c = world.collections.find((x) => x.id === ms.collectionId);
      if (!c || !canSeeCollection(world, member, c)) return false;
    }
    return true;
  });
}

/** Active file grants for a version through projects the member can see. */
export function usableGrants(world: PolicyWorld, member: Member, version: WorkVersion): FileGrant[] {
  const paths = visibleMemberships(world, member, version.workId);
  const projects = new Set(paths.map((p) => p.projectId));
  return world.grants.filter((g) => g.versionId === version.id && g.state === 'shared' && projects.has(g.projectId));
}

/** Shared or link-only grants for a version through projects the member can see (withdrawn ones excluded). */
export function visibleGrants(world: PolicyWorld, member: Member, version: WorkVersion): FileGrant[] {
  const projects = new Set(visibleMemberships(world, member, version.workId).map((p) => p.projectId));
  return world.grants.filter((g) => g.versionId === version.id && g.state !== 'withdrawn' && projects.has(g.projectId));
}

export function authorize(world: PolicyWorld, principal: Principal, action: Action, target: Target): Decision {
  const member = activeMember(world, principal);
  if (!member) return { allow: false, code: 'inactive', reason: 'This member or device no longer has access. Ask an owner of the workspace if it still needs it.' };

  switch (target.kind) {
    case 'workspace': {
      if (!inWorkspace(world, member.id, target.id)) return NOT_FOUND;
      if (WORKSPACE_ACTIONS.has(action)) {
        return WORKSPACE_ADMIN_ROLES.has(member.role)
          ? ALLOW
          : { allow: false, code: 'forbidden', reason: 'Only workspace owners and admins can do this. Ask one of them.' };
      }
      return action === 'read' ? ALLOW : { allow: false, code: 'forbidden', reason: 'Not a workspace action.' };
    }
    case 'project': {
      const project = world.projects.find((p) => p.id === target.id);
      if (!project || !canSeeProject(world, member, project)) return NOT_FOUND;
      if (WORKSPACE_ACTIONS.has(action)) return authorize(world, principal, action, { kind: 'workspace', id: project.workspaceId });
      const role = projectRole(world, member, project);
      return PROJECT_CAPS[role].has(action)
        ? ALLOW
        : { allow: false, code: 'forbidden', reason: `Your role in this project (${role}) does not allow this. Ask the project’s owner or an admin.` };
    }
    case 'collection': {
      const c = world.collections.find((x) => x.id === target.id);
      if (!c || !canSeeCollection(world, member, c)) return NOT_FOUND;
      return authorize(world, principal, action, { kind: 'project', id: c.projectId });
    }
    case 'work': {
      const paths = visibleMemberships(world, member, target.id);
      if (paths.length === 0) return NOT_FOUND;
      if (action === 'download-file') {
        return { allow: false, code: 'forbidden', reason: 'Files are authorized per version. Choose a version.' };
      }
      // A grant belongs to one project: withdrawing it is authorized on the grant, never through another path to the
      // paper (review M11-08).
      if (action === 'withdraw-file-grant') return { allow: false, code: 'forbidden', reason: 'Withdraw file grants one by one.' };
      // Allowed if any visible path grants the action.
      for (const ms of paths) {
        const d = authorize(world, principal, action, { kind: 'project', id: ms.projectId });
        if (d.allow) return d;
      }
      return { allow: false, code: 'forbidden', reason: 'None of your projects with this paper allows this. Ask a project’s owner or admin.' };
    }
    case 'version': {
      const v = world.versions.find((x) => x.id === target.id);
      if (!v) return NOT_FOUND;
      if (visibleMemberships(world, member, v.workId).length === 0) return NOT_FOUND;
      if (action === 'read') return ALLOW;
      if (action !== 'download-file') return authorize(world, principal, action, { kind: 'work', id: v.workId });
      // Metadata access confers no file rights: an explicit active grant is required.
      const grants = usableGrants(world, member, v);
      if (grants.length === 0) {
        return { allow: false, code: 'forbidden', reason: 'This file is not shared with your projects. Use the source link.' };
      }
      return grants.some((g) => authorize(world, principal, 'download-file', { kind: 'project', id: g.projectId }).allow)
        ? ALLOW
        : { allow: false, code: 'forbidden', reason: 'Your role does not allow downloading files. Ask the project’s owner or an admin.' };
    }
    case 'grant': {
      const g = world.grants.find((x) => x.id === target.id);
      if (!g) return NOT_FOUND;
      const v = world.versions.find((x) => x.id === g.versionId);
      const project = world.projects.find((p) => p.id === g.projectId);
      // A grant is known only through a visible path to its work in its own project.
      if (!v || !project || !visibleMemberships(world, member, v.workId).some((m) => m.projectId === g.projectId)) return NOT_FOUND;
      if (action === 'read') return ALLOW;
      if (action !== 'withdraw-file-grant') return { allow: false, code: 'forbidden', reason: 'Not an action on a file grant.' };
      const role = projectRole(world, member, project);
      if (PROJECT_CAPS[role].has('withdraw-file-grant')) return ALLOW;
      // Its approver may withdraw it while they may still grant files in that project.
      if (g.approvedBy === member.id && PROJECT_CAPS[role].has('grant-file')) return ALLOW;
      return { allow: false, code: 'forbidden', reason: 'Only the person who shared this file, or the project’s owner or admin, can withdraw it. Ask one of them.' };
    }
    case 'annotation': {
      const a = world.annotations.find((x) => x.id === target.id);
      if (!a) return NOT_FOUND;
      const author = a.authorId === member.id;
      // Visibility first, for every action: whoever may not see the annotation gets the answer a missing identifier
      // gets, so no refusal confirms that it exists (review M12-04).
      let caps: ReadonlySet<Action> | null = null;
      let projectId: Id | null = null;
      if (a.audience.kind === 'private') {
        // A private annotation is its author's alone; nobody else learns that it exists.
        if (!author) return NOT_FOUND;
      } else {
        // A shared annotation is reached only through a visible path to its paper in its project, by its author too:
        // an author who lost the project keeps their own text on their device (own-notes policy), not the record.
        const project = world.projects.find((p) => p.id === (a.audience as { projectId: Id }).projectId);
        if (!project || !canSeeProject(world, member, project)) return NOT_FOUND;
        if (visibleMemberships(world, member, a.workId).every((m) => m.projectId !== project.id)) return NOT_FOUND;
        caps = PROJECT_CAPS[projectRole(world, member, project)];
        projectId = project.id;
      }
      // `removedBy` marks a removed annotation (the server records who removed it). Removed, it is known only to its
      // author, whose text it is, and to the project's owner and admins, who may restore what they removed. To every
      // other reader it no longer exists, so a removal takes effect for them (review M13-02).
      const removed = a.removedBy !== undefined;
      if (removed && !author && !(caps && moderates(caps))) return NOT_FOUND;
      // Only actions on an annotation exist for it; anything else is refused, for its author too (review M11-02).
      if (!ANNOTATION_ACTIONS.has(action)) return { allow: false, code: 'forbidden', reason: 'Not an action on an annotation.' };
      if (action === 'share-annotation') return author ? { allow: false, code: 'forbidden', reason: 'Choose the project to share it with.' } : { allow: false, code: 'forbidden', reason: 'Only the author can share this annotation. Ask its author.' };
      if (action === 'read') return ALLOW;
      // A removed annotation is only restored.
      if (action === 'restore-record') {
        if (!removed) return { allow: false, code: 'forbidden', reason: 'This annotation is not removed, so nothing needs restoring.' };
        if (a.audience.kind === 'private') return ALLOW;
        // Sharing is the author's act (D-46): what the author withdrew only the author brings back, while their role
        // still allows shared annotations. What someone else removed (moderation) only an owner or admin restores
        // (review M12-09).
        if (a.removedBy === a.authorId) {
          if (!author) return { allow: false, code: 'forbidden', reason: 'Its author withdrew this annotation; only they can share it again. Ask its author.' };
          return caps!.has('share-annotation') ? ALLOW : { allow: false, code: 'forbidden', reason: 'Your role here no longer allows shared annotations. Ask the project’s owner or an admin.' };
        }
        return moderates(caps!) ? ALLOW : { allow: false, code: 'forbidden', reason: 'This annotation was removed by the project’s owner or admin; only they can restore it. Ask them.' };
      }
      if (removed) return { allow: false, code: 'forbidden', reason: 'This annotation was removed; restore it first.' };
      if (action === 'remove-annotation') {
        // The author withdraws their own whatever their role; a shared one is also removed by the project's owner or admin.
        if (author) return ALLOW;
        return caps && moderates(caps) ? ALLOW : { allow: false, code: 'forbidden', reason: 'Only its author, or the project’s owner or admin, can remove this annotation. Ask one of them.' };
      }
      if (action === 'comment') {
        if (a.audience.kind === 'private') return { allow: false, code: 'forbidden', reason: 'A private annotation has no discussion. Share it first to discuss it.' };
        return authorize(world, principal, 'comment', { kind: 'project', id: projectId! });
      }
      // annotate (edit or withdraw) and resolve-conflict: the author's own annotation only.
      return author ? ALLOW : { allow: false, code: 'forbidden', reason: 'Only the author can change this annotation. Ask its author.' };
    }
  }
}

/** The project roles that moderate shared annotations: its owner and admins (review M12-09: named, not inferred at each use). */
function moderates(caps: ReadonlySet<Action>): boolean {
  return caps.has('set-file-policy');
}

/** What can be done to an annotation; any other action on one is refused (review M11-02). */
const ANNOTATION_ACTIONS: ReadonlySet<Action> = new Set<Action>(['read', 'annotate', 'share-annotation', 'comment', 'remove-annotation', 'restore-record', 'resolve-conflict']);

/** The authorized projection of a work: only versions the member may open are listed as available. */
export interface WorkProjection {
  work: Work;
  projectIds: Id[];
  versions: { version: WorkVersion; fileAvailable: boolean; grant: FileGrant | null }[];
}

export function projectWork(world: PolicyWorld, principal: Principal, workId: Id): WorkProjection | null {
  const member = activeMember(world, principal);
  if (!member) return null;
  const work = world.works.find((w) => w.id === workId);
  if (!work) return null;
  const paths = visibleMemberships(world, member, workId);
  if (paths.length === 0) return null;
  // Only versions the reader may see (review F-06): a version with a usable file
  // grant in full; a link-only version without its hash or file name; a version
  // with no grant in any project only to members who may share files on a path
  // to the work (so they can decide to share it), also without its hash.
  const mayGrant = paths.some((ms) => authorize(world, principal, 'grant-file', { kind: 'project', id: ms.projectId }).allow);
  const redact = (v: WorkVersion): WorkVersion => ({ ...v, fileHash: '', fileName: '' });
  const versions: WorkProjection['versions'] = [];
  for (const version of world.versions.filter((v) => v.workId === workId)) {
    const grant = usableGrants(world, member, version)[0] ?? visibleGrants(world, member, version)[0] ?? null;
    const fileAvailable = authorize(world, principal, 'download-file', { kind: 'version', id: version.id }).allow;
    if (fileAvailable) versions.push({ version, fileAvailable, grant });
    // An ungranted version is listed only if no project holds a grant for it: a version granted
    // only in a project the member cannot see stays invisible (review R2-05).
    else if (grant || (mayGrant && !world.grants.some((g) => g.versionId === version.id && g.state !== 'withdrawn'))) versions.push({ version: redact(version), fileAvailable: false, grant });
  }
  return { work, projectIds: [...new Set(paths.map((p) => p.projectId))], versions };
}

/**
 * Moving a record requires the action in both the old and the new scope; a
 * link requires reading both endpoints (P0-1).
 */
export function authorizeMove(world: PolicyWorld, principal: Principal, fromProjectId: Id, toProjectId: Id): Decision {
  const a = authorize(world, principal, 'add-paper', { kind: 'project', id: fromProjectId });
  if (!a.allow) return a;
  return authorize(world, principal, 'add-paper', { kind: 'project', id: toProjectId });
}

/**
 * Sharing one's own private annotation with a project (B-06, TC-SHR-03), on the member's device: the annotation must be
 * the member's and still private, its paper must be in that project on a path the member can see, and their role there
 * must allow sharing annotations. An annotation already shared stays with its project: sharing it elsewhere is refused,
 * so neither it nor the replies written in its project travel (review M12-03).
 */
export function authorizeShareAnnotation(world: PolicyWorld, principal: Principal, annotationId: Id, projectId: Id): Decision {
  const member = activeMember(world, principal);
  if (!member) return { allow: false, code: 'inactive', reason: 'This member or device no longer has access. Ask an owner of the workspace if it still needs it.' };
  const a = world.annotations.find((x) => x.id === annotationId);
  if (!a || a.authorId !== member.id) return NOT_FOUND;
  if (a.audience.kind !== 'private') {
    // Visible to its author only through its own project's path; otherwise it does not exist for them.
    if (!authorize(world, principal, 'read', { kind: 'annotation', id: a.id }).allow) return NOT_FOUND;
    return { allow: false, code: 'forbidden', reason: 'This annotation is already shared with a project, so nothing needs doing.' };
  }
  return authorizeCreateSharedAnnotation(world, principal, a.workId, projectId);
}

/**
 * The server's rule for creating a shared annotation (B-06): private annotations never reach the server (B-08), so
 * sharing arrives there as a new record for a paper and a project. The paper must be in that project on a path the
 * member can see, and their role there must allow sharing annotations.
 */
export function authorizeCreateSharedAnnotation(world: PolicyWorld, principal: Principal, workId: Id, projectId: Id): Decision {
  const member = activeMember(world, principal);
  if (!member) return { allow: false, code: 'inactive', reason: 'This member or device no longer has access. Ask an owner of the workspace if it still needs it.' };
  if (!visibleMemberships(world, member, workId).some((m) => m.projectId === projectId)) return NOT_FOUND;
  return authorize(world, principal, 'share-annotation', { kind: 'project', id: projectId });
}

/** The most of an annotation's quotation shown to a reader who may not open the version it was made on (B-06). */
export const QUOTE_WITHOUT_FILE = 300;

/** What a reader sees of an annotation (B-06). */
export interface AnnotationProjection {
  annotation: Annotation;
  /** Whether the reader may open the version the annotation is anchored in. */
  fileAvailable: boolean;
  /** Whether the quotation was shortened, or a region's crop withheld, because the reader may not open that version. */
  reduced: boolean;
}

/**
 * The authorized projection of a shared annotation (B-06). A reader who may open the anchored version sees it whole.
 * A reader who may see the annotation but not that version's file sees its body, category, author, replies and page,
 * and of its anchor only the quotation, cut to `QUOTE_WITHOUT_FILE` characters, with no surrounding context and no
 * offsets; a region anchor keeps its page and rectangle but no crop of the file is ever served for it (crops are bytes
 * of the file). The version's hash and file name are never part of an annotation. Places confirmed in other versions
 * (B-43) quote those versions' text, so each is kept only for a reader who may open that version, and is otherwise
 * left out with its version's identifier (review M18-02).
 */
export function projectAnnotation(world: PolicyWorld, principal: Principal, annotationId: Id): AnnotationProjection | null {
  if (!authorize(world, principal, 'read', { kind: 'annotation', id: annotationId }).allow) return null;
  const found = world.annotations.find((x) => x.id === annotationId)!;
  const a = withOpenableConfirmations(world, principal, found);
  const fileAvailable = authorize(world, principal, 'download-file', { kind: 'version', id: a.anchor.versionId }).allow;
  if (fileAvailable) return { annotation: a, fileAvailable, reduced: false };
  // The anchored version is named only if the reader's own view of the paper lists it: a version hidden from them
  // (R2-05) is not revealed through an annotation (review M11-12).
  const listed = projectWork(world, principal, a.workId)?.versions.some((v) => v.version.id === a.anchor.versionId) ?? false;
  const versionId = listed ? a.anchor.versionId : '';
  if ('quote' in a.anchor) {
    const quote = Array.from(a.anchor.quote);
    const cut = quote.length > QUOTE_WITHOUT_FILE ? `${quote.slice(0, QUOTE_WITHOUT_FILE).join('')}…` : a.anchor.quote;
    return { annotation: { ...a, anchor: { ...a.anchor, versionId, quote: cut, prefix: '', suffix: '', start: 0, end: 0 } }, fileAvailable, reduced: true };
  }
  return { annotation: { ...a, anchor: { ...a.anchor, versionId } }, fileAvailable, reduced: true };
}

/** An annotation with only the confirmed places in versions the reader may open (review M18-02). */
function withOpenableConfirmations(world: PolicyWorld, principal: Principal, a: Annotation): Annotation {
  if (!a.confirmedAnchors) return a;
  const kept = Object.entries(a.confirmedAnchors).filter(([versionId]) => authorize(world, principal, 'download-file', { kind: 'version', id: versionId }).allow);
  const { confirmedAnchors: _all, ...rest } = a;
  return kept.length ? { ...rest, confirmedAnchors: Object.fromEntries(kept) } : rest;
}
