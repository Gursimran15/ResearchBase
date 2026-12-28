/**
 * Applies a queued group operation to group data. The same function is used
 * for the device's optimistic local copy and for the simulated server, but
 * only the server result counts: authorization is re-checked at apply time
 * with the server's current membership (P0-1, P0-3).
 */
import { applyOp } from '@researchbase/domain/sync/ops';
import { authorize, authorizeMove, type Action, type PolicyWorld, type Target } from '@researchbase/domain/policy/access';
import { decideFileSharing } from '@researchbase/domain/sharing/rights';
import type { Annotation, Discussion, FileGrant, Id, Idea, Invitation, Membership, OpenProblem, Project, ReadingSession, Collection, Role, WikiPage, Work, WorkVersion } from '@researchbase/domain/types';
import type { GroupData, GroupOp } from './state';

export type GroupApply =
  | { status: 'accepted' }
  | { status: 'duplicate' }
  | { status: 'conflict'; currentBody: string; currentBy: Id; currentDeleted: boolean; currentVersion: number }
  | { status: 'rejected'; reason: string };

export function policyWorld(g: GroupData): PolicyWorld {
  return {
    workspaces: [g.workspace],
    members: g.members,
    workspaceMembers: g.workspaceMembers,
    projects: g.projects,
    collections: g.collections,
    memberships: g.memberships,
    works: g.works,
    versions: g.versions,
    grants: g.grants,
    annotations: g.annotations,
  };
}

function check(g: GroupData, op: GroupOp, action: Action, target: Target): string | null {
  const d = authorize(policyWorld(g), { memberId: op.by, deviceId: op.deviceId }, action, target);
  return d.allow ? null : d.reason;
}

const replace = <T extends { id: Id }>(list: T[], item: T) => list.map((x) => (x.id === item.id ? item : x));

export function applyGroupOp(g0: GroupData, op: GroupOp): { data: GroupData; result: GroupApply } {
  const g: GroupData = { ...g0 };
  const reject = (reason: string) => ({ data: g0, result: { status: 'rejected' as const, reason } });
  const ok = () => ({ data: g, result: { status: 'accepted' as const } });
  const p = op.payload as Record<string, unknown>;

  switch (op.kind) {
    case 'wiki-create':
    case 'wiki-edit':
    case 'wiki-delete': {
      const page = (p.page as WikiPage | undefined) ?? g.wiki.find((w) => w.id === op.recordId);
      if (!page) return reject('Page not found.');
      if (page.audience.kind !== 'project') return reject('Personal pages are not synchronized.');
      const denied = check(g, op, 'comment', { kind: 'project', id: page.audience.projectId });
      if (denied) return reject(denied);
      const change =
        op.kind === 'wiki-create'
          ? { opId: op.opId, by: op.by, recordId: op.recordId, baseVersion: 0 as const, kind: 'create' as const, body: String(p.body ?? '') }
          : op.kind === 'wiki-edit'
            ? { opId: op.opId, by: op.by, recordId: op.recordId, baseVersion: op.baseVersion, kind: 'edit' as const, body: String(p.body ?? '') }
            : { opId: op.opId, by: op.by, recordId: op.recordId, baseVersion: op.baseVersion, kind: 'delete' as const };
      const { state, result } = applyOp(g.wikiRecords, change, true);
      if (result.status === 'conflict') return { data: g0, result: { status: 'conflict', currentBody: result.currentBody, currentBy: result.currentBy, currentDeleted: result.currentDeleted, currentVersion: result.currentVersion } };
      if (result.status === 'rejected') return reject(result.reason === 'missing-base' ? 'The page no longer exists on the server.' : 'Rejected by the server.');
      g.wikiRecords = state;
      const meta: WikiPage = { ...page, body: '', serverVersion: result.version, updatedAt: op.createdAt, updatedBy: op.by, title: String(p.title ?? page.title), tags: (p.tags as string[]) ?? page.tags };
      g.wiki = g.wiki.some((w) => w.id === page.id) ? replace(g.wiki, meta) : [...g.wiki, meta];
      return ok();
    }
    case 'wiki-rename': {
      const page = g.wiki.find((w) => w.id === op.recordId);
      if (!page || page.audience.kind !== 'project') return reject('Page not found.');
      const denied = check(g, op, 'comment', { kind: 'project', id: page.audience.projectId });
      if (denied) return reject(denied);
      g.wiki = replace(g.wiki, { ...page, title: String(p.title) });
      return ok();
    }
    case 'annotation-add': {
      const a = p.annotation as Annotation;
      if (a.audience.kind !== 'project') return reject('Only explicitly shared annotations are sent.');
      const denied = check(g, op, 'share-annotation', { kind: 'project', id: a.audience.projectId }) ?? check(g, op, 'read', { kind: 'work', id: a.workId });
      if (denied) return reject(denied);
      if (g.annotations.some((x) => x.id === a.id)) return { data: g0, result: { status: 'duplicate' } };
      g.annotations = [...g.annotations, { ...a, authorId: op.by }];
      return ok();
    }
    case 'annotation-update':
    case 'annotation-delete': {
      const a = g.annotations.find((x) => x.id === op.recordId);
      if (!a) return reject('Annotation not found.');
      if (a.authorId !== op.by) return reject('Only the author can change this annotation.');
      g.annotations = op.kind === 'annotation-delete' ? g.annotations.filter((x) => x.id !== a.id) : replace(g.annotations, { ...a, ...(p.patch as Partial<Annotation>) });
      return ok();
    }
    case 'annotation-reply': {
      const a = g.annotations.find((x) => x.id === op.recordId);
      if (!a) return reject('Annotation not found.');
      const denied = check(g, op, 'comment', { kind: 'annotation', id: a.id });
      if (denied) return reject(denied);
      g.annotations = replace(g.annotations, { ...a, replies: [...a.replies, { id: op.opId, authorId: op.by, body: String(p.body), createdAt: op.createdAt }] });
      return ok();
    }
    case 'discussion-post': {
      const d = p.discussion as Discussion;
      const denied = check(g, op, 'comment', { kind: 'project', id: d.projectId }) ?? (d.workId ? check(g, op, 'read', { kind: 'work', id: d.workId }) : null);
      if (denied) return reject(denied);
      g.discussions = [...g.discussions, d];
      return ok();
    }
    case 'discussion-reply': {
      const d = g.discussions.find((x) => x.id === op.recordId);
      if (!d) return reject('Discussion not found.');
      const denied = check(g, op, 'comment', { kind: 'project', id: d.projectId });
      if (denied) return reject(denied);
      g.discussions = replace(g.discussions, { ...d, messages: [...d.messages, { id: op.opId, authorId: op.by, body: String(p.body), createdAt: op.createdAt }] });
      return ok();
    }
    case 'grant-add': {
      const grant = p.grant as FileGrant;
      const denied = check(g, op, 'grant-file', { kind: 'project', id: grant.projectId }) ?? check(g, op, 'read', { kind: 'version', id: grant.versionId });
      if (denied) return reject(denied);
      if (grant.state === 'shared') {
        // D-46, decided again on the server from its own project record: the client's decision is not trusted.
        const project = g.projects.find((x) => x.id === grant.projectId);
        const work = g.works.find((w) => w.id === g.versions.find((x) => x.id === grant.versionId)?.workId);
        const decision = project && decideFileSharing({
          basis: grant.rightsBasis, licence: grant.licence, audience: project.visibility === 'group' ? 'group' : 'selected', unpublished: work?.status === 'unpublished',
          institutionApprovedExternalStore: false, projectPolicy: project.fileSharing, uploaderConfirmed: grant.decidedOn?.uploaderConfirmed === true,
        });
        if (!decision || decision.share !== 'file') return reject(decision ? decision.explanation : 'Project not found.');
        const v = g.versions.find((x) => x.id === grant.versionId);
        if (v && !g.grants.some((x) => x.versionId === v.id && x.state === 'shared')) g.storage = { ...g.storage, usedMb: +(g.storage.usedMb + v.sizeMb).toFixed(1) };
      }
      g.grants = [...g.grants.filter((x) => !(x.versionId === grant.versionId && x.projectId === grant.projectId)), grant];
      return ok();
    }
    case 'grant-withdraw': {
      const gr = g.grants.find((x) => x.id === op.recordId);
      if (!gr) return reject('Grant not found.');
      const denied = check(g, op, 'grant-file', { kind: 'project', id: gr.projectId });
      if (denied) return reject(denied);
      g.grants = replace(g.grants, { ...gr, state: 'withdrawn' });
      return ok();
    }
    case 'membership-add': {
      const ms = p.membership as Membership;
      const denied = check(g, op, 'add-paper', { kind: 'project', id: ms.projectId }) ?? (ms.collectionId ? check(g, op, 'add-paper', { kind: 'collection', id: ms.collectionId }) : null);
      if (denied) return reject(denied);
      // Adding an existing work requires reading it through some path; new works travel with work-add.
      if (g.works.some((w) => w.id === ms.workId) && !authorize(policyWorld(g), { memberId: op.by, deviceId: op.deviceId }, 'read', { kind: 'work', id: ms.workId }).allow) {
        return reject('Not found or not shared with you.');
      }
      if (g.memberships.some((m) => m.workId === ms.workId && m.projectId === ms.projectId && m.collectionId === ms.collectionId)) return { data: g0, result: { status: 'duplicate' } };
      g.memberships = [...g.memberships, ms];
      return ok();
    }
    case 'membership-remove': {
      const { workId, projectId } = p as { workId: Id; projectId: Id };
      const denied = check(g, op, 'add-paper', { kind: 'project', id: projectId });
      if (denied) return reject(denied);
      g.memberships = g.memberships.filter((m) => !(m.workId === workId && m.projectId === projectId));
      return ok();
    }
    case 'work-add': {
      const { work, versions, membership } = p as { work: Work; versions: WorkVersion[]; membership: Membership };
      const denied = check(g, op, 'add-paper', { kind: 'project', id: membership.projectId });
      if (denied) return reject(denied);
      if (g.works.some((w) => w.id === work.id)) return { data: g0, result: { status: 'duplicate' } };
      g.works = [...g.works, work];
      g.versions = [...g.versions, ...versions];
      g.memberships = [...g.memberships, membership];
      return ok();
    }
    case 'work-update': {
      const w = g.works.find((x) => x.id === op.recordId);
      if (!w) return reject('Paper not found.');
      const denied = check(g, op, 'add-paper', { kind: 'work', id: w.id });
      if (denied) return reject(denied);
      g.works = replace(g.works, { ...w, ...(p.patch as Partial<Work>) });
      return ok();
    }
    case 'idea-save':
    case 'problem-save': {
      const item = (p.item as Idea | OpenProblem);
      if (item.projectId) {
        const denied = check(g, op, 'comment', { kind: 'project', id: item.projectId });
        if (denied) return reject(denied);
      }
      if (op.kind === 'idea-save') {
        const idea = item as Idea;
        g.ideas = g.ideas.some((x) => x.id === idea.id) ? replace(g.ideas, idea) : [...g.ideas, idea];
      } else {
        const pr = item as OpenProblem;
        g.problems = g.problems.some((x) => x.id === pr.id) ? replace(g.problems, pr) : [...g.problems, pr];
      }
      return ok();
    }
    case 'project-create': {
      const { project, collections } = p as { project: Project; collections: Collection[] };
      if (!authorize(policyWorld(g), { memberId: op.by, deviceId: op.deviceId }, 'read', { kind: 'workspace', id: project.workspaceId }).allow) return reject('Not a member of this workspace.');
      const me = g.members.find((m) => m.id === op.by);
      if (!me || me.role === 'viewer') return reject('Viewers cannot create projects.');
      g.projects = [...g.projects, { ...project, ownerId: op.by }];
      g.collections = [...g.collections, ...collections];
      return ok();
    }
    case 'project-update': {
      const pr = g.projects.find((x) => x.id === op.recordId);
      if (!pr) return reject('Project not found.');
      const denied = check(g, op, 'edit-project', { kind: 'project', id: pr.id });
      if (denied) return reject(denied);
      g.projects = replace(g.projects, { ...pr, ...(p.patch as Partial<Project>) });
      return ok();
    }
    case 'collection-create': {
      const c = p.collection as Collection;
      const denied = check(g, op, 'add-paper', { kind: 'project', id: c.projectId }) ?? (c.parentId ? check(g, op, 'add-paper', { kind: 'collection', id: c.parentId }) : null);
      if (denied) return reject(denied);
      g.collections = [...g.collections, c];
      return ok();
    }
    case 'session-add': {
      const s = p.session as ReadingSession;
      const denied = check(g, op, 'comment', { kind: 'project', id: s.projectId });
      if (denied) return reject(denied);
      g.sessions = [...g.sessions, s];
      return ok();
    }
    case 'member-invite': {
      const inv = p.invitation as Invitation;
      const denied = check(g, op, 'manage-workspace-members', { kind: 'workspace', id: g.workspace.id });
      if (denied) return reject(denied);
      g.invitations = [...g.invitations, inv];
      return ok();
    }
    case 'invite-revoke': {
      const denied = check(g, op, 'manage-workspace-members', { kind: 'workspace', id: g.workspace.id });
      if (denied) return reject(denied);
      g.invitations = g.invitations.map((i) => (i.id === op.recordId ? { ...i, state: 'revoked' } : i));
      return ok();
    }
    case 'member-role':
    case 'member-remove':
    case 'device-revoke': {
      const denied = check(g, op, 'manage-workspace-members', { kind: 'workspace', id: g.workspace.id });
      if (denied) return reject(denied);
      const target = g.members.find((m) => m.id === op.recordId);
      if (!target) return reject('Member not found.');
      if (op.kind === 'member-role') {
        const role = p.role as Role;
        const owners = g.members.filter((m) => m.role === 'owner' && m.status === 'active');
        if (target.role === 'owner' && role !== 'owner' && owners.length <= 1) return reject('The last owner cannot be demoted. Add another owner first.');
        g.members = replace(g.members, { ...target, role });
      } else if (op.kind === 'member-remove') {
        const owners = g.members.filter((m) => m.role === 'owner' && m.status === 'active');
        if (target.role === 'owner' && owners.length <= 1) return reject('The last owner cannot be removed.');
        g.members = replace(g.members, { ...target, status: 'removed' });
        g.workspaceMembers = { ...g.workspaceMembers, [target.id]: [] };
        g.workspace = { ...g.workspace, revocationEpoch: g.workspace.revocationEpoch + 1 };
      } else {
        const deviceId = String(p.deviceId);
        g.members = replace(g.members, { ...target, devices: target.devices.map((d) => (d.id === deviceId ? { ...d, state: 'revoked' } : d)) });
        g.workspace = { ...g.workspace, revocationEpoch: g.workspace.revocationEpoch + 1 };
      }
      return ok();
    }
    case 'project-override': {
      const pr = g.projects.find((x) => x.id === op.recordId);
      if (!pr) return reject('Project not found.');
      const denied = check(g, op, 'manage-project-members', { kind: 'project', id: pr.id });
      if (denied) return reject(denied);
      const { memberId, role } = p as { memberId: Id; role: Role | null };
      const overrides = { ...pr.roleOverrides };
      if (role) overrides[memberId] = role;
      else delete overrides[memberId];
      g.projects = replace(g.projects, { ...pr, roleOverrides: overrides });
      return ok();
    }
  }
}

export { authorizeMove };
