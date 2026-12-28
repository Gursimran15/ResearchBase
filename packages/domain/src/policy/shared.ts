import { authorize, authorizeCreateSharedAnnotation, type Action, type Decision, type PolicyWorld, type Principal } from './access';
import type { Annotation, Id } from '../types';

/**
 * Who may do what with the shared work of a project (V02_PLAN increment 6, SECURITY "Roles"): annotations shared by
 * their author, Markdown pages, discussions, comments and reading sessions. Each belongs to exactly one project, so a
 * paper in two projects has separate discussions in each (REQ-WS-03, TC-ACL-03).
 *
 * - A **shared annotation** keeps its rules in `authorize` (B-06); this only asks them. It is a kind of its own, never
 *   `annotation`: that is the type of a person's private notes, which no synchronization knows (REQ-SHR-06).
 * - A **page** and a **session** are the project's: whoever may edit its papers' details may write, remove and restore them.
 * - A **discussion** and a **comment** are a person's words: whoever may comment starts one; only its author changes a
 *   comment's text; its author or the project's owner or an admin removes one. A discussion's title and whether it is
 *   settled may be changed by whoever may comment there.
 * - What was removed is brought back by whoever removed it: its author what they withdrew, an owner or admin what was
 *   moderated (as for annotations, review M12-09).
 */
export type SharedKind = 'shared-annotation' | 'page' | 'discussion' | 'comment' | 'session';
export type SharedAction = 'read' | 'create' | 'edit' | 'remove' | 'restore';

/** What a comment is about: another record of the same project. */
export type CommentOn = { kind: 'shared-annotation' | 'page' | 'discussion'; id: Id };

/** The facts a decision needs, read from the server's own records; nothing here is taken from a request. */
export interface SharedRecord {
  id: Id;
  kind: SharedKind;
  projectId: Id;
  authorId: Id;
  /** The paper it is about: then it is reached only through that paper's place in this project. */
  workId: Id | null;
  /** For a comment. */
  on?: CommentOn;
  /** Who removed it, while it is removed. */
  removedBy?: Id;
}

const ALLOW: Decision = { allow: true };
const NOT_FOUND: Decision = { allow: false, code: 'not-found', reason: 'Not found or not shared with you. Ask the project’s owner if you need it.' };
const no = (reason: string): Decision => ({ allow: false, code: 'forbidden', reason });

/** Whether the member reaches the place a shared record is in: its project, and its paper there if it has one. */
function reaches(world: PolicyWorld, principal: Principal, projectId: Id, workId: Id | null): Decision {
  const d = authorize(world, principal, 'read', { kind: 'project', id: projectId });
  if (!d.allow || workId === null) return d;
  // A path through another project does not count: what was said in one project stays there.
  const here: PolicyWorld = { ...world, memberships: world.memberships.filter((m) => m.projectId === projectId) };
  return authorize(here, principal, 'read', { kind: 'work', id: workId });
}

/**
 * Decides an action on a shared record. `others` gives the record a comment is about; a comment whose subject the
 * member may not read, or that was removed, is not found by them. Whatever may not be known gets the answer of a
 * missing identifier, for every action.
 */
export function authorizeShared(world: PolicyWorld, principal: Principal, action: SharedAction, r: SharedRecord, others: (id: Id) => SharedRecord | null): Decision {
  if (r.kind === 'shared-annotation') return onAnnotation(world, principal, action, r);
  const place = reaches(world, principal, r.projectId, r.workId);
  if (!place.allow) return place;
  const may = (a: 'comment' | 'edit-metadata' | 'set-file-policy') => authorize(world, principal, a, { kind: 'project', id: r.projectId });
  // The project's owner and admins (`moderates` in `access.ts`).
  const moderator = may('set-file-policy').allow;
  const author = r.authorId === principal.memberId;
  const own = r.kind === 'comment' || r.kind === 'discussion';

  if (r.kind === 'comment') {
    const subject = subjectOf(world, principal, r, others);
    if (!subject.allow) return subject;
    // Known to its author and the moderators, what was removed is discussed by nobody; a comment there can still be removed.
    if (subject.removed && action !== 'read' && action !== 'remove') return no('What this comment is about was removed; restore it first.');
  }
  if (r.removedBy !== undefined) {
    if (own && !author && !moderator) return NOT_FOUND;
    if (action === 'read') return ALLOW;
    if (action !== 'restore') return no('This was removed; restore it first.');
    if (!own) return may('edit-metadata');
    if (r.removedBy === r.authorId) return author ? may('comment') : no('Its author withdrew this; only they can bring it back.');
    return moderator ? ALLOW : no('This was removed by the project’s owner or admin; only they can restore it.');
  }
  switch (action) {
    case 'read':
      return ALLOW;
    case 'restore':
      return no('This is not removed.');
    case 'create':
      return may(own ? 'comment' : 'edit-metadata');
    case 'edit':
      if (r.kind === 'comment' && !author) return no('Only the author can change this comment.');
      return may(own ? 'comment' : 'edit-metadata');
    case 'remove':
      if (!own) return may('edit-metadata');
      // The author withdraws their own words whatever their role is now.
      return author || moderator ? ALLOW : no('Only its author, or the project’s owner or admin, can remove this.');
  }
}

/** A comment is reached only with what it is about, in the same project. */
function subjectOf(world: PolicyWorld, principal: Principal, r: SharedRecord, others: (id: Id) => SharedRecord | null): Decision & { removed?: boolean } {
  const on = r.on;
  if (!on) return NOT_FOUND;
  const s = others(on.id);
  if (!s || s.kind !== on.kind || s.projectId !== r.projectId) return NOT_FOUND;
  return { ...authorizeShared(world, principal, 'read', s, others), removed: s.removedBy !== undefined };
}

const ON_ANNOTATION: Record<Exclude<SharedAction, 'create'>, Action> = { read: 'read', edit: 'annotate', remove: 'remove-annotation', restore: 'restore-record' };

function onAnnotation(world: PolicyWorld, principal: Principal, action: SharedAction, r: SharedRecord): Decision {
  if (r.workId === null) return NOT_FOUND;
  const create = authorizeCreateSharedAnnotation(world, principal, r.workId, r.projectId);
  if (action === 'create') return create;
  // What the rules read of it: whose it is, where, and who removed it.
  const a: Annotation = {
    id: r.id, workId: r.workId, authorId: r.authorId, audience: { kind: 'project', projectId: r.projectId }, category: 'note', body: '', createdAt: '', replies: [],
    anchor: { versionId: '', pieceId: '', quote: '', prefix: '', suffix: '', start: 0, end: 0, page: 1 }, ...(r.removedBy !== undefined ? { removedBy: r.removedBy } : {}),
  };
  const d = authorize({ ...world, annotations: [a] }, principal, ON_ANNOTATION[action], { kind: 'annotation', id: r.id });
  // Its author changes it while they may still write here, like a comment (review M27-06); withdrawing is always theirs.
  return d.allow && action === 'edit' ? create : d;
}
