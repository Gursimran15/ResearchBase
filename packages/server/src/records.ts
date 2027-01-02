import type { AiPrivacyMode, Collection, FileGrant, FileSharingPolicy, Member, Membership, Project, RightsBasis, Role, Visibility, Work, WorkVersion } from '@researchbase/domain/types';
import { authorizeShared, type CommentOn, type SharedAction, type SharedKind, type SharedRecord } from '@researchbase/domain/policy/shared';
import { canSeeProject, authorize, projectWork, type Action, type Decision, type PolicyWorld, type Principal, type Target, QUOTE_WITHOUT_FILE } from '@researchbase/domain/policy/access';
import { isSharedIdea } from '@researchbase/domain/groupShared';
import { first, reads, type RecordDb, type SqlValue, type Statement } from './db';
import type { Auth } from './sessions';
import { WorkspaceError } from './workspaces';
import { NOT_FOUND_MESSAGE } from './messages';

/**
 * The records members exchange through the group server, first part (docs/V02_PLAN.md increment 4; ADR 0014;
 * SYNC_PROTOCOL with D-42's corrections): papers' details (`work`), a paper's place in a project and folder
 * (`membership`) and folders (`collection`); then the shared work of a project (increment 6, ADR 0021): annotations
 * shared by their author, pages, discussions, comments and reading sessions.
 *
 * - Every decision is the domain's `authorize` over a policy world built from the server's own records.
 * - Every change is one batch whose statements re-check, when written, the base version, that the operation is new
 *   and the workspace's policy mark (migration 9). A change that lost a race is decided again from a fresh read, so
 *   it never succeeds under a decision or a state that no longer holds.
 * - An operation's answer is kept with its member and payload: a replay has exactly one effect.
 * - Deletion hides a record and keeps it; an edit or deletion based on an older version is a conflict, also against
 *   a deletion; restoring is its own authorized operation.
 * - A pull returns only what the member may read now. Its cursor is sealed, so it reveals neither the workspace's
 *   change numbers nor how many changes the member could not see.
 * - What a member may read changes in two ways, and neither may leave a record unsent behind their cursor:
 *   - through records: a paper is readable through its memberships, so creating, restoring or moving one gives its
 *     paper a new change number, and the paper is sent again to whoever pulls; so is what was said about it in that
 *     project, and the comments on something brought back;
 *   - through access: the cursor carries the policy mark it was made under, and a pull under another mark starts
 *     again from the beginning (`restarted`), so a member who gains access receives what was there before.
 */

export const PUSH_MAX_OPS = 200;
export const PUSH_MAX_BYTES = 1_048_576;
export const PULL_MAX = 500;
export const BODY_MAX = 262_144;
/** How often a change is decided again when the access state moved under it. */
export const DECIDE_TRIES = 4;
export const RECORD_RETENTION_DAYS = 90;
export const RECORD_ID = /^[A-Za-z0-9_-]{8,64}$/;

export type RecordKind = 'work' | 'membership' | 'collection' | SharedKind;
const KINDS: readonly RecordKind[] = ['work', 'membership', 'collection', 'shared-annotation', 'page', 'discussion', 'comment', 'session'];
/** The shared work of a project: each belongs to one project and has an author, both set by the server. */
const TALK: readonly RecordKind[] = ['shared-annotation', 'page', 'discussion', 'comment', 'session'];
const isTalk = (kind: RecordKind): kind is SharedKind => TALK.includes(kind);
/** What a record is about never changes: elsewhere it would be other words under the same replies. */
const FIXED: Record<SharedKind, readonly string[]> = { 'shared-annotation': ['workId', 'quote', 'page'], page: ['workId'], discussion: ['workId'], session: ['workId'], comment: ['on', 'onKind'] };
type OpAction = 'create' | 'edit' | 'delete' | 'restore';
const ACTIONS: readonly OpAction[] = ['create', 'edit', 'delete', 'restore'];

export interface PushOp {
  opId: string;
  action: OpAction;
  kind: RecordKind;
  id: string;
  /** The server version the change is based on; 0 for a creation. */
  baseVersion: number;
  body?: Record<string, unknown>;
  /** The project of a membership or folder being created. */
  projectId?: string;
  /** The first place of a paper being created: a membership created with it. */
  place?: { id: string; projectId: string; collectionId: string | null };
}

export interface RecordView {
  kind: RecordKind;
  id: string;
  projectId: string | null;
  version: number;
  deleted: boolean;
  body: Record<string, unknown>;
  /** For the shared work of a project: whose words it is, since when, and who removed it. */
  authorId?: string;
  createdAt?: string;
  removedBy?: string;
  /** It was removed, and what it said is no longer given to this reader. */
  withheld?: true;
  /** After a restore from a backup: the version it had in it. */
  restoredFrom?: number;
  /** Changed since that restore: its body in the backup, or null when that is not known or not this reader's to see. */
  restoredBody?: Record<string, unknown> | null;
}

export type Answer =
  | { opId: string; status: 'accepted'; version: number }
  | { opId: string; status: 'duplicate'; version: number }
  | { opId: string; status: 'conflict'; current: RecordView }
  | { opId: string; status: 'forbidden'; reason: string }
  | { opId: string; status: 'not-found' }
  | { opId: string; status: 'invalid'; reason: string }
  /** The workspace's access kept changing while the change was decided: send it again. */
  | { opId: string; status: 'retry' };

// ---------------------------------------------------------------- validation

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (max: number) => (v: unknown) => typeof v === 'string' && v.length <= max;
const oneOf = (values: readonly string[]) => (v: unknown) => typeof v === 'string' && values.includes(v);
const arrayOf = (each: (v: unknown) => boolean, max: number) => (v: unknown) => Array.isArray(v) && v.length <= max && v.every(each);
const recordId = (v: unknown) => typeof v === 'string' && RECORD_ID.test(v);
const author = (v: unknown) =>
  isObject(v) && text(500)(v.given) && text(500)(v.family) && (v.corporate === undefined || typeof v.corporate === 'boolean');

const STATUSES = ['published', 'accepted', 'preprint', 'under-review', 'unpublished', 'unknown'];
const words = (max: number) => (v: unknown) => text(max)(v) && (v as string).trim().length > 0;
const flag = (v: unknown) => typeof v === 'boolean';

/**
 * Known fields and their checks per kind. Other fields are kept as sent (SYNC_PROTOCOL "Schema versions"), except in
 * shared work, where they are refused: what a reader may have of a paper is exactly what is listed here (review M27-02).
 */
const FIELDS: Record<RecordKind, Record<string, (v: unknown) => boolean>> = {
  work: {
    title: (v) => text(2_000)(v) && (v as string).trim().length > 0,
    // A kind that a later version adds is kept: every computer shows one it does not know as “Other” (ADR 0041).
    entryType: (v) => typeof v === 'string' && /^[a-z][a-z-]{1,39}$/.test(v),
    authors: arrayOf(author, 2_000), editors: arrayOf(author, 2_000),
    year: (v) => v === null || (Number.isInteger(v) && (v as number) >= -3000 && (v as number) <= 3000),
    venue: text(1_000), volume: text(100), number: text(100), pages: text(100), publisher: text(1_000), series: text(1_000), doi: text(300), arxiv: text(100), url: text(2_000),
    abstract: text(100_000), citationKey: text(300), keyAliases: arrayOf(text(300), 100),
    keySource: oneOf(['zotero-native', 'better-bibtex', 'extra-field', 'researchbase', 'user']),
    status: oneOf(STATUSES),
    statusConfirmed: (v) => isObject(v) && oneOf(STATUSES)(v.status) && text(40)(v.at) && Object.keys(v).length === 2,
  },
  membership: { workId: recordId, collectionId: (v) => v === null || recordId(v) },
  collection: { name: (v) => text(200)(v) && (v as string).trim().length > 0, parentId: (v) => v === null || recordId(v) },
  // The quotation as every reader may have it (B-06): no more than this, and nothing of where it is but its page.
  'shared-annotation': {
    workId: recordId, category: oneOf(['highlight', 'question', 'claim', 'evidence', 'assumption', 'note']), text: text(20_000),
    quote: (v) => typeof v === 'string' && Array.from(v).length <= QUOTE_WITHOUT_FILE + 1, page: (v) => v === null || (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 100_000),
  },
  // `idea`, never required: a page that holds a research idea (D-148, ADR 0061), checked as every computer checks it.
  page: { title: words(300), text: text(200_000), workId: (v) => v === null || recordId(v), handout: flag, idea: (v) => isSharedIdea(v, recordId) },
  discussion: { title: words(300), workId: (v) => v === null || recordId(v), settled: flag },
  comment: { onKind: oneOf(['shared-annotation', 'page', 'discussion']), on: recordId, text: words(20_000) },
  session: {
    workId: recordId, date: (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v), presenterId: (v) => v === null || recordId(v), handoutPageId: (v) => v === null || recordId(v),
    archived: flag, questions: arrayOf(text(2_000), 100),
  },
};
const REQUIRED: Record<RecordKind, string[]> = { work: ['title'], membership: ['workId', 'collectionId'], collection: ['name', 'parentId'],
  'shared-annotation': ['workId', 'category', 'text', 'quote', 'page'], page: ['title', 'text', 'workId', 'handout'], discussion: ['title', 'workId', 'settled'],
  comment: ['onKind', 'on', 'text'], session: ['workId', 'date', 'presenterId', 'handoutPageId', 'archived', 'questions'],
};
/** Set by the server, or never acceptable as a field name. */
// `restrictedTo` is refused until the server enforces folder restrictions: stored and ignored, it would fail open (M19-07).
const BY_SERVER = new Set(['authorId', 'createdAt', 'removedBy', 'withheld']);
const RESERVED = new Set(['id', 'workspaceId', 'projectId', 'restrictedTo', '__proto__', 'constructor', 'prototype']);

/** Why a body is refused, or null. */
export function bodyProblem(kind: RecordKind, body: unknown): string | null {
  if (!isObject(body)) return 'The record must be an object.';
  if (JSON.stringify(body).length > BODY_MAX) return `A record may hold at most ${BODY_MAX} characters.`;
  for (const key of Object.keys(body)) {
    if (RESERVED.has(key) || (isTalk(kind) && BY_SERVER.has(key))) return `The field ${key} is set by the server.`;
    // Own fields only: a field named `valueOf` or `hasOwnProperty` is data, not a method (M19-11).
    const check = Object.hasOwn(FIELDS[kind], key) ? FIELDS[kind][key] : undefined;
    if (check ? !check(body[key]) : isTalk(kind)) return `The field ${key} is not valid.`;
  }
  for (const key of REQUIRED[kind]) if (!Object.hasOwn(body, key)) return `The field ${key} is required.`;
  return null;
}

/** The operations of a push, or why it is refused as a whole. */
export function parsePush(raw: unknown): PushOp[] | string {
  if (!isObject(raw) || !Array.isArray(raw.ops)) return 'Send { ops: [...] }.';
  if (raw.ops.length === 0 || raw.ops.length > PUSH_MAX_OPS) return `Send 1 to ${PUSH_MAX_OPS} operations at a time.`;
  const ops: PushOp[] = [];
  const seen = new Set<string>();
  for (const o of raw.ops) {
    if (!isObject(o) || !recordId(o.opId)) return 'Each operation needs an identifier (opId).';
    if (seen.has(o.opId as string)) return 'An operation identifier appears twice.';
    seen.add(o.opId as string);
    if (!ACTIONS.includes(o.action as OpAction) || !KINDS.includes(o.kind as RecordKind) || !recordId(o.id)) return 'Each operation needs an action, a kind and a record identifier.';
    if (!Number.isInteger(o.baseVersion) || (o.baseVersion as number) < 0 || !Number.isSafeInteger(o.baseVersion)) return 'Each operation needs its base version.';
    if (o.projectId !== undefined && !recordId(o.projectId)) return 'A project identifier is not valid.';
    let place: PushOp['place'];
    if (o.place !== undefined) {
      const p = o.place;
      if (!isObject(p) || !recordId(p.id) || !recordId(p.projectId) || !(p.collectionId === null || recordId(p.collectionId))) return 'A place is { id, projectId, collectionId }.';
      place = { id: p.id as string, projectId: p.projectId as string, collectionId: (p.collectionId as string | null) ?? null };
    }
    if (o.body !== undefined && !isObject(o.body)) return 'A record must be an object.';
    ops.push({
      opId: o.opId as string, action: o.action as OpAction, kind: o.kind as RecordKind, id: o.id as string, baseVersion: o.baseVersion as number,
      ...(o.body !== undefined ? { body: o.body as Record<string, unknown> } : {}),
      ...(o.projectId !== undefined ? { projectId: o.projectId as string } : {}),
      ...(place ? { place } : {}),
    });
  }
  return ops;
}

// ---------------------------------------------------------------- the world

interface RecordRow { id: string; kind: RecordKind; project_id: string | null; body: string; version: number; deleted: number; op_id: string; seq: number; author_id: string | null; created_at: string | null; removed_by: string | null; restored_from: number | null; restored_version: number | null }
interface MemberRow { id: string; account_id: string; role: Role; status: 'active' | 'pending' | 'removed' }
interface ProjectRow { id: string; owner_member_id: string; visibility: Visibility; selected: string; overrides: string; file_policy: FileSharingPolicy; online_only: number; ai_rule: AiPrivacyMode; internal_reading: number }

const parse = <T>(s: string, fallback: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

/** Rows that several parts of a query found, each once. */
const once = (rows: RecordRow[]): RecordRow[] => [...new Map(rows.map((r) => [r.id, r])).values()];
const COLUMNS = 'id, kind, project_id, body, version, deleted, op_id, seq, author_id, created_at, removed_by, restored_from, restored_version';

export interface State {
  mark: number;
  /** What members may read moved this often: a pull cursor carries it (migration 12). */
  sight: number;
  epoch: number;
  world: PolicyWorld;
  principal: Principal;
  memberId: string;
  records: Map<string, RecordRow>;
  /** The rows of `loadWorld`'s `also`. */
  also: Record<string, SqlValue>[];
}

/** What a decision reads: these records, and the places of these papers (the folders are always read). */
export interface Scope {
  ids: string[];
  works: string[];
}

/**
 * A condition that holds while the places of paper `workId` are as the decision read them (M19-10). Sight of a paper
 * comes from its places, which are records, not from the policy mark: a write decided over a place deleted or moved
 * meanwhile must fail. Every change of a place raises its version and rows are never removed, so the count of places
 * and the sum of their versions change with any of them.
 */
export function placesUnchanged(s: State, workspaceId: string, workId: string): { sql: string; params: SqlValue[] } {
  let count = 0;
  let versions = 0;
  for (const r of s.records.values()) {
    if (r.kind === 'membership' && parse<Record<string, unknown>>(r.body, {}).workId === workId) {
      count++;
      versions += r.version;
    }
  }
  return {
    sql: "(SELECT COUNT(*) || ':' || COALESCE(SUM(version), 0) FROM sync_record WHERE workspace_id = ? AND kind = 'membership' AND json_extract(body, '$.workId') = ?) = ?",
    params: [workspaceId, workId, `${count}:${versions}`],
  };
}

const view = (r: RecordRow): RecordView => ({
  kind: r.kind, id: r.id, projectId: r.project_id, version: r.version, deleted: r.deleted === 1, body: parse(r.body, {}),
  ...(r.restored_from === null ? {} : { restoredFrom: r.restored_from }),
  ...(isTalk(r.kind) ? { authorId: r.author_id ?? '', createdAt: r.created_at ?? '', ...(r.removed_by ? { removedBy: r.removed_by } : {}) } : {}),
});

interface VersionRow { id: string; work_id: string; sha256: string; size: number; kind: 'pdf' | 'supplement'; label: string; file_name: string; created_at: string }
interface GrantRow {
  id: string; project_id: string; version_id: string; basis: RightsBasis; licence: string; approved_by: string; approved_at: string;
  decided_policy: FileSharingPolicy; decided_audience: 'selected' | 'group'; decided_confirmed: number; reading: 'normal' | 'internal';
}

/**
 * The access state of a workspace for one caller, with its records. The policy mark is read first: a write
 * conditioned on it fails if anything that decides access changed after this read began. With `files`, the world
 * also holds the file versions and the grants that still hold (`grantHolds`), for the file routes (increment 5).
 * `also`: one more read, answered over the same state.
 */
export async function loadWorld(db: RecordDb, auth: Auth, workspaceId: string, now: () => string, opts: { files?: boolean; reads?: boolean; scope?: Scope; also?: Statement } = {}): Promise<State> {
  const scope = opts.scope ?? null;
  // With a scope, only what a decision needs: the records named, the places of the papers named, and the folders
  // (which decide paths and are few). The whole workspace was read for every operation before (M19-06). Named and
  // joined this way the places are found by their papers; SQLite by itself read them all (review M27-08).
  const recordsOf: Statement = scope
    ? {
        sql: `SELECT ${COLUMNS} FROM sync_record WHERE workspace_id = ? AND kind = 'collection'
         UNION ALL SELECT ${COLUMNS} FROM sync_record WHERE workspace_id = ? AND id IN (SELECT value FROM json_each(?))
         UNION ALL SELECT ${COLUMNS.split(', ').map((c) => `m.${c}`).join(', ')} FROM json_each(?) j CROSS JOIN sync_record m INDEXED BY sync_membership_work
           WHERE m.workspace_id = ? AND m.kind = 'membership' AND json_extract(m.body, '$.workId') = j.value`,
        params: [workspaceId, workspaceId, JSON.stringify([...new Set([...scope.ids, ...scope.works])]), JSON.stringify([...new Set(scope.works)]), workspaceId],
      }
    : { sql: `SELECT ${COLUMNS} FROM sync_record WHERE workspace_id = ?`, params: [workspaceId] };
  const ofWorks = scope ? ' AND work_id IN (SELECT value FROM json_each(?))' : '';
  const worksParams: SqlValue[] = scope ? [JSON.stringify(scope.works)] : [];
  const VERSIONS = `FROM file_version WHERE workspace_id = ?${ofWorks}`;
  const [[head], rows, devices, projectRows, found, also, versions = [], grantRows = []] = await reads<[
    { policy_mark: number; sight_mark: number; revocation_epoch: number }[], MemberRow[], { id: string }[], ProjectRow[], RecordRow[], Record<string, SqlValue>[], VersionRow[], GrantRow[],
  ]>(db, [
    { sql: 'SELECT policy_mark, sight_mark, revocation_epoch FROM workspace WHERE id = ?', params: [workspaceId] },
    { sql: 'SELECT id, account_id, role, status FROM workspace_member WHERE workspace_id = ?', params: [workspaceId] },
    { sql: 'SELECT id FROM device WHERE account_id = ? AND revoked_at IS NULL AND signed_out_at IS NULL', params: [auth.accountId] },
    { sql: 'SELECT id, owner_member_id, visibility, selected, overrides, file_policy, online_only, ai_rule, internal_reading FROM project WHERE workspace_id = ? AND deleted_at IS NULL', params: [workspaceId] },
    recordsOf,
    opts.also ?? { sql: 'SELECT 1 WHERE 0' },
    ...(opts.files ? [
      { sql: `SELECT id, work_id, sha256, size, kind, label, file_name, created_at ${VERSIONS}`, params: [workspaceId, ...worksParams] },
      {
        sql: `SELECT id, project_id, version_id, basis, licence, approved_by, approved_at, decided_policy, decided_audience, decided_confirmed, reading FROM file_grant
              WHERE workspace_id = ? AND withdrawn_at IS NULL AND version_id IN (SELECT id ${VERSIONS})`,
        params: [workspaceId, workspaceId, ...worksParams],
      },
    ] : []),
  ]);
  if (!head) throw new WorkspaceError(404, 'not-found', NOT_FOUND_MESSAGE);
  const me = rows.find((r) => r.account_id === auth.accountId && r.status === 'active');
  if (!me) throw new WorkspaceError(404, 'not-found', NOT_FOUND_MESSAGE);
  const recordRows = scope ? once(found) : found;
  const members: Member[] = rows.map((r) => ({
    id: r.id, name: '', initials: '', role: r.role, email: '', status: r.status === 'pending' ? 'invited' : r.status,
    devices: r.id === me.id ? devices.map((d) => ({ id: d.id, label: '', state: 'active' as const, lastSeen: now() })) : [],
  }));
  const projects: Project[] = projectRows.map((p) => ({
    id: p.id, workspaceId, name: '', description: '', goal: '', ownerId: p.owner_member_id, visibility: p.visibility,
    selectedMemberIds: parse<string[]>(p.selected, []), roleOverrides: parse<Record<string, Role>>(p.overrides, {}),
    aiPolicy: p.ai_rule, onlineOnly: p.online_only === 1, createdAt: '', color: '', fileSharing: p.file_policy, internalReading: p.internal_reading === 1,
  }));
  const collections: Collection[] = [];
  const memberships: Membership[] = [];
  const works: Work[] = [];
  const records = new Map<string, RecordRow>();
  for (const r of recordRows) {
    records.set(r.id, r);
    const body = parse<Record<string, unknown>>(r.body, {});
    // A deleted folder still decides who sees what was in it, so its papers keep their path through the project.
    if (r.kind === 'collection') collections.push({ id: r.id, projectId: r.project_id ?? '', parentId: (body.parentId as string | null) ?? null, name: '', restrictedTo: null });
    else if (r.kind === 'membership' && r.deleted === 0) memberships.push({ workId: body.workId as string, projectId: r.project_id ?? '', collectionId: (body.collectionId as string | null) ?? null, addedBy: '', addedAt: '' });
    // Only what `authorize` and `projectWork` read of a paper: whether it exists. Its details are sent as stored.
    else if (r.kind === 'work') works.push({ id: r.id, workspaceId } as Work);
  }
  const world: PolicyWorld = {
    workspaces: [{ id: workspaceId, name: '', kind: 'group', authority: 'group-server', revocationEpoch: head.revocation_epoch }],
    members,
    workspaceMembers: Object.fromEntries(rows.filter((r) => r.status === 'active').map((r) => [r.id, [workspaceId]])),
    projects, collections, memberships, works, versions: [], grants: [], annotations: [],
  };
  if (opts.files) {
    world.versions = versions.map((v): WorkVersion => ({
      id: v.id, workId: v.work_id, label: v.label, fileHash: v.sha256, pages: 0, sizeMb: v.size / 1_048_576, addedAt: v.created_at, kind: v.kind, fileName: v.file_name,
    }));
    const byId = new Map(projects.map((p) => [p.id, p]));
    world.grants = grantRows
      .filter((g) => {
        const project = byId.get(g.project_id);
        // A grant for internal reading counts only for a client that keeps such a file inside ResearchBase (R7-1-01).
        return project !== undefined && (g.reading !== 'internal' || opts.reads === true)
          && grantHolds(project.fileSharing ?? 'none', project.visibility, g.decided_audience, g.reading, project.internalReading === true);
      })
      .map((g): FileGrant => ({
        id: g.id, versionId: g.version_id, projectId: g.project_id, state: 'shared', rightsBasis: g.basis, licence: g.licence, approvedBy: g.approved_by,
        approvedAt: g.approved_at, note: '', decidedOn: { policy: g.decided_policy, audience: g.decided_audience, uploaderConfirmed: g.decided_confirmed === 1 },
        ...(g.reading === 'internal' ? { reading: 'internal' as const } : {}),
      }));
  }
  return { mark: head.policy_mark, sight: head.sight_mark, epoch: head.revocation_epoch, world, principal: { memberId: me.id, deviceId: auth.deviceId }, memberId: me.id, records, also };
}

/**
 * Whether a project's present policy and audience still allow a file shared with it (D-46). A grant is decided on
 * the policy and audience of its time; when the administrator narrows the policy, or opens a project limited to
 * selected members to the whole group, its grants are suspended, not withdrawn, until the policy allows them again.
 * A grant decided for selected members is also suspended while its project is open to the group, whatever the policy:
 * the uploader confirmed passing the file on to that audience, not to the group, and a manager who opens the project
 * need not be the uploader (M19-05). Sharing it again under the group audience decides it anew.
 * A grant for internal reading holds only while the project's option is on (D-235, ADR 0063 §3).
 */
export function grantHolds(
  policy: FileSharingPolicy, visibility: Visibility, decidedAudience: 'selected' | 'group' = 'group', reading: 'normal' | 'internal' = 'normal', internalReading = false,
): boolean {
  if (policy === 'none') return false;
  if (reading === 'internal' && !internalReading) return false;
  if (visibility === 'group' && decidedAudience === 'selected') return false;
  if (policy === 'selected-members') return visibility !== 'group';
  return true;
}

/** The facts of a shared record that decide, from the server's own row. */
function factsOf(r: RecordRow): SharedRecord {
  const body = parse<Record<string, unknown>>(r.body, {});
  return {
    id: r.id, kind: r.kind as SharedKind, projectId: r.project_id ?? '', authorId: r.author_id ?? '', workId: typeof body.workId === 'string' ? body.workId : null,
    ...(r.kind === 'comment' ? { on: { kind: body.onKind, id: body.on } as CommentOn } : {}), ...(r.removed_by ? { removedBy: r.removed_by } : {}),
  };
}

function decideTalk(s: State, action: SharedAction, facts: SharedRecord): Decision {
  return authorizeShared(s.world, s.principal, action, facts, (id) => {
    const o = s.records.get(id);
    return o && isTalk(o.kind) ? factsOf(o) : null;
  });
}

/**
 * What a pull sends of a record: the record, nothing, or, for words removed that this reader may no longer read, only
 * that they are gone. Without that their device would keep showing them.
 */
function viewFor(s: State, r: RecordRow): RecordView | null {
  if (canRead(s, r)) return view(r);
  if (!isTalk(r.kind) || !r.deleted) return null;
  const { removedBy: _removed, ...facts } = factsOf(r);
  return decideTalk(s, 'read', facts).allow ? { kind: r.kind, id: r.id, projectId: r.project_id, version: r.version, deleted: true, body: {}, withheld: true } : null;
}

/** Whether the caller may read a record now (a deleted one as it was). */
function canRead(s: State, r: RecordRow): boolean {
  if (isTalk(r.kind)) return decideTalk(s, 'read', factsOf(r)).allow;
  const body = parse<Record<string, unknown>>(r.body, {});
  switch (r.kind) {
    case 'work':
      return projectWork(s.world, s.principal, r.id) !== null;
    case 'membership': {
      const collectionId = (body.collectionId as string | null) ?? null;
      const target: Target = collectionId ? { kind: 'collection', id: collectionId } : { kind: 'project', id: r.project_id ?? '' };
      return authorize(s.world, s.principal, 'read', target).allow;
    }
    case 'collection':
      return authorize(s.world, s.principal, 'read', { kind: 'collection', id: r.id }).allow;
    default:
      return false;
  }
}

/** The folder chain of `parentId` upwards would reach `id`: making `parentId` its parent would close a cycle. */
function wouldCycle(s: State, id: string, parentId: string | null): boolean {
  const seen = new Set<string>();
  for (let at = parentId; at; ) {
    if (at === id || seen.has(at)) return true;
    seen.add(at);
    const row = s.records.get(at);
    at = row ? ((parse<Record<string, unknown>>(row.body, {}).parentId as string | null) ?? null) : null;
  }
  return false;
}

// ---------------------------------------------------------------- deciding a change

type Plan = { kind: 'answer'; answer: Answer } | { kind: 'write'; statements: Statement[]; main: number; version: number };

const sealDecision = (opId: string, action: Action, s: State, target: Target): Answer | null => {
  const d = authorize(s.world, s.principal, action, target);
  if (d.allow) return null;
  return d.code === 'not-found' ? { opId, status: 'not-found' } : { opId, status: 'forbidden', reason: d.reason };
};

/** What the change asks, decided over one read; a write whose statements re-check what the decision assumed. */
function plan(s: State, workspaceId: string, op: PushOp, payload: string, at: string): Plan {
  const answer = (a: Answer): Plan => ({ kind: 'answer', answer: a });
  const current = s.records.get(op.id) ?? null;
  const invalid = (reason: string) => answer({ opId: op.opId, status: 'invalid', reason });
  // The conditions every statement of the write repeats: the access state read, an operation not yet applied, and
  // the places of the paper concerned as they were read (M19-10).
  const currentBody = current ? parse<Record<string, unknown>>(current.body, {}) : {};
  const asked = op.action === 'create' ? op.body : currentBody;
  // What a comment is about may be about a paper, which decides who reaches both.
  const about = op.kind === 'comment' && typeof asked?.on === 'string' ? s.records.get(asked.on) : undefined;
  const concerned = op.kind === 'work' ? op.id : op.kind === 'collection' ? undefined : about ? parse<Record<string, unknown>>(about.body, {}).workId : asked?.workId;
  const paths = typeof concerned === 'string' ? placesUnchanged(s, workspaceId, concerned) : null;
  const guard = `(SELECT policy_mark FROM workspace WHERE id = ?) = ? AND NOT EXISTS (SELECT 1 FROM sync_op WHERE op_id = ?)${paths ? ` AND ${paths.sql}` : ''}`;
  const guardParams: SqlValue[] = [workspaceId, s.mark, op.opId, ...(paths?.params ?? [])];
  const live = (id: string, kind: RecordKind, projectId?: string) =>
    ({ sql: `EXISTS (SELECT 1 FROM sync_record WHERE workspace_id = ? AND id = ? AND kind = ? AND deleted = 0${projectId ? ' AND project_id = ?' : ''})`, params: [workspaceId, id, kind, ...(projectId ? [projectId] : [])] as SqlValue[] });
  const then = (id: string, opId: string): Statement[] => [
    { sql: 'UPDATE workspace SET sync_seq = sync_seq + 1 WHERE id = ? AND EXISTS (SELECT 1 FROM sync_record WHERE workspace_id = ? AND id = ? AND op_id = ?)', params: [workspaceId, workspaceId, id, opId] },
    { sql: 'UPDATE sync_record SET seq = (SELECT sync_seq FROM workspace WHERE id = ?) WHERE workspace_id = ? AND id = ? AND op_id = ?', params: [workspaceId, workspaceId, id, opId] },
  ];
  /** Gives paper `workId` a new change number, if record `id` now carries this operation. */
  const touch = (workId: string, id: string, opId: string): Statement[] => [
    { sql: 'UPDATE workspace SET sync_seq = sync_seq + 1 WHERE id = ? AND EXISTS (SELECT 1 FROM sync_record WHERE workspace_id = ? AND id = ? AND op_id = ?)', params: [workspaceId, workspaceId, id, opId] },
    {
      sql: `UPDATE sync_record SET seq = (SELECT sync_seq FROM workspace WHERE id = ?)
            WHERE workspace_id = ? AND id = ? AND EXISTS (SELECT 1 FROM sync_record WHERE workspace_id = ? AND id = ? AND op_id = ?)`,
      params: [workspaceId, workspaceId, workId, workspaceId, id, opId],
    },
  ];
  /**
   * Gives new change numbers, one each, to the shared work that record `id`, carrying this operation, makes readable
   * again: what was said in its project about a paper that is back there, and the comments on it and on what is back.
   */
  const again = (from: { workId: string; projectId: string } | { on: string }): Statement[] => {
    // Found by their indexes (`sync_shared_work`, `sync_comment_on`), each in a query of its own: joined by OR, every
    // place added read the whole workspace (review M27-08). The unary plus keeps the order from choosing an index instead.
    const onPaper = "SELECT id FROM sync_record WHERE workspace_id = ? AND kind IN ('shared-annotation', 'page', 'discussion', 'session') AND project_id = ? AND json_extract(body, '$.workId') = ?";
    const commentsOn = "SELECT id FROM sync_record WHERE workspace_id = ? AND kind = 'comment' AND json_extract(body, '$.on') = ?";
    // `+` takes the column's type away, with which the index on the expression could not be used.
    const commentsOnThese = `SELECT c.id FROM (${onPaper}) p CROSS JOIN sync_record c INDEXED BY sync_comment_on WHERE c.workspace_id = ? AND c.kind = 'comment' AND json_extract(c.body, '$.on') = +p.id`;
    const paper = 'on' in from ? [] : [workspaceId, from.projectId, from.workId];
    const about = 'on' in from
      ? { sql: commentsOn, params: [workspaceId, from.on] as SqlValue[] }
      : { sql: `${onPaper} UNION ALL ${commentsOnThese}`, params: [...paper, ...paper, workspaceId] as SqlValue[] };
    return [
      {
        sql: `UPDATE sync_record SET seq = n.seq FROM (SELECT id, (SELECT sync_seq FROM workspace WHERE id = ?) + ROW_NUMBER() OVER (ORDER BY +seq, id) AS seq FROM sync_record
                WHERE workspace_id = ? AND id IN (${about.sql}) AND EXISTS (SELECT 1 FROM sync_record WHERE workspace_id = ? AND id = ? AND op_id = ?)) n
              WHERE sync_record.workspace_id = ? AND sync_record.id = n.id`,
        params: [workspaceId, workspaceId, ...about.params, workspaceId, op.id, op.opId, workspaceId],
      },
      { sql: 'UPDATE workspace SET sync_seq = MAX(sync_seq, (SELECT COALESCE(MAX(seq), 0) FROM sync_record WHERE workspace_id = ?)) WHERE id = ?', params: [workspaceId, workspaceId] },
    ];
  };
  const remember = (id: string): Statement => ({
    sql: `INSERT INTO sync_op (op_id, workspace_id, member_id, payload, answer, at)
          SELECT ?, ?, ?, ?, json_object('status', 'accepted', 'version', version), ? FROM sync_record WHERE workspace_id = ? AND id = ? AND op_id = ?`,
    params: [op.opId, workspaceId, s.memberId, payload, at, workspaceId, id, op.opId],
  });

  const refuseTalk = (action: SharedAction, facts: SharedRecord): Answer | null => {
    const d = decideTalk(s, action, facts);
    if (d.allow) return null;
    return d.code === 'not-found' ? { opId: op.opId, status: 'not-found' } : { opId: op.opId, status: 'forbidden', reason: d.reason };
  };
  /** What a session's new values name: somebody who is a member now, and a page of the same project. */
  const named = (body: Record<string, unknown>, before: Record<string, unknown>, projectId: string, extra: { sql: string; params: SqlValue[] }[]): string | null => {
    if (op.kind !== 'session') return null;
    const { presenterId, handoutPageId } = body;
    if (presenterId && presenterId !== before.presenterId && !s.world.members.some((m) => m.id === presenterId && m.status === 'active')) return 'Who presents is not a member of this group.';
    if (handoutPageId && handoutPageId !== before.handoutPageId) {
      const p = s.records.get(handoutPageId as string);
      if (!p || p.kind !== 'page' || p.deleted || p.project_id !== projectId || !canRead(s, p)) return 'The handout is not a page of this project.';
      extra.push(live(handoutPageId as string, 'page', projectId));
    }
    return null;
  };

  if (op.action === 'create') {
    if (op.baseVersion !== 0) return invalid('A new record is based on version 0.');
    if (current) return canRead(s, current) ? answer({ opId: op.opId, status: 'conflict', current: view(current) }) : invalid('This record identifier is taken. Choose another.');
    const problem = bodyProblem(op.kind, op.body);
    if (problem) return invalid(problem);
    const body = op.body!;
    const extra: { sql: string; params: SqlValue[] }[] = [];
    let projectId: string | null = null;
    /** A paper whose readers this change may widen. */
    let touched: string | null = null;
    let placeStatements: Statement[] = [];
    if (op.kind === 'work') {
      const place = op.place;
      if (!place || place.id === op.id) return invalid('A new paper needs its place: { id, projectId, collectionId }.');
      if (s.records.has(place.id)) return invalid('The place identifier is taken. Choose another.');
      if (place.collectionId) {
        const c = s.records.get(place.collectionId);
        if (!c || c.kind !== 'collection' || c.project_id !== place.projectId) return answer({ opId: op.opId, status: 'not-found' });
        if (c.deleted) return invalid('This folder is deleted.');
        extra.push(live(place.collectionId, 'collection', place.projectId));
      }
      const refused = sealDecision(op.opId, 'add-paper', s, place.collectionId ? { kind: 'collection', id: place.collectionId } : { kind: 'project', id: place.projectId });
      if (refused) return answer(refused);
      extra.push({ sql: 'NOT EXISTS (SELECT 1 FROM sync_record WHERE workspace_id = ? AND id = ?)', params: [workspaceId, place.id] });
      const placeOp = `${op.opId}:place`;
      placeStatements = [
        {
          sql: `INSERT INTO sync_record (workspace_id, id, kind, project_id, body, version, deleted, op_id, by_member, at)
                SELECT ?, ?, 'membership', ?, ?, 1, 0, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sync_record WHERE workspace_id = ? AND id = ? AND op_id = ?)`,
          params: [workspaceId, place.id, place.projectId, JSON.stringify({ workId: op.id, collectionId: place.collectionId }), placeOp, s.memberId, at, workspaceId, op.id, op.opId],
        },
        ...then(place.id, placeOp),
      ];
    } else {
      if (!op.projectId) return invalid('A new record needs its project.');
      projectId = op.projectId;
      if (isTalk(op.kind)) {
        const facts: SharedRecord = { ...factsOf({ id: op.id, kind: op.kind, project_id: projectId, body: JSON.stringify(body), version: 1, deleted: 0, op_id: '', seq: 0, author_id: s.memberId, created_at: at, removed_by: null, restored_version: null, restored_from: null }) };
        const refused = refuseTalk('create', facts);
        if (refused) return answer(refused);
        if (facts.workId) {
          if (s.records.get(facts.workId)?.deleted !== 0) return invalid('This paper is deleted.');
          extra.push(live(facts.workId, 'work'));
        }
        if (facts.on) extra.push(live(facts.on.id, facts.on.kind, projectId));
        const wrong = named(body, {}, projectId, extra);
        if (wrong) return invalid(wrong);
      } else
      if (op.kind === 'membership') {
        const work = s.records.get(body.workId as string);
        if (!work || work.kind !== 'work' || !canRead(s, work)) return answer({ opId: op.opId, status: 'not-found' });
        if (work.deleted) return invalid('This paper is deleted.');
        const collectionId = body.collectionId as string | null;
        if (collectionId) {
          const c = s.records.get(collectionId);
          if (!c || c.kind !== 'collection' || c.project_id !== projectId) return answer({ opId: op.opId, status: 'not-found' });
          if (c.deleted) return invalid('This folder is deleted.');
          extra.push(live(collectionId, 'collection', projectId));
        }
        const refused = sealDecision(op.opId, 'add-paper', s, collectionId ? { kind: 'collection', id: collectionId } : { kind: 'project', id: projectId });
        if (refused) return answer(refused);
        const twin = [...s.records.values()].some((r) => r.kind === 'membership' && !r.deleted && r.project_id === projectId && parse<Record<string, unknown>>(r.body, {}).workId === body.workId);
        if (twin) return invalid('This paper is already in this project. Move it to another folder instead.');
        extra.push(live(body.workId as string, 'work'));
        extra.push({
          sql: "NOT EXISTS (SELECT 1 FROM sync_record WHERE workspace_id = ? AND kind = 'membership' AND deleted = 0 AND project_id = ? AND json_extract(body, '$.workId') = ?)",
          params: [workspaceId, projectId, body.workId as string],
        });
        touched = body.workId as string;
      } else {
        const parentId = body.parentId as string | null;
        if (parentId) {
          const p = s.records.get(parentId);
          if (!p || p.kind !== 'collection' || p.project_id !== projectId) return answer({ opId: op.opId, status: 'not-found' });
          if (p.deleted) return invalid('The parent folder is deleted.');
          extra.push(live(parentId, 'collection', projectId));
        }
        const refused = sealDecision(op.opId, 'edit-metadata', s, parentId ? { kind: 'collection', id: parentId } : { kind: 'project', id: projectId });
        if (refused) return answer(refused);
      }
    }
    const conditions = ['NOT EXISTS (SELECT 1 FROM sync_record WHERE workspace_id = ? AND id = ?)', guard, ...extra.map((e) => e.sql)].join(' AND ');
    return {
      kind: 'write', main: 0, version: 1,
      statements: [
        {
          sql: `INSERT INTO sync_record (workspace_id, id, kind, project_id, body, version, deleted, op_id, by_member, at, author_id, created_at)
                SELECT ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ? WHERE ${conditions}`,
          params: [workspaceId, op.id, op.kind, projectId, JSON.stringify(body), op.opId, s.memberId, at, s.memberId, at, workspaceId, op.id, ...guardParams, ...extra.flatMap((e) => e.params)],
        },
        ...then(op.id, op.opId),
        ...placeStatements,
        ...(touched ? [...touch(touched, op.id, op.opId), ...again({ workId: touched, projectId: projectId! })] : []),
        remember(op.id),
      ],
    };
  }

  // Edit, delete, restore: the record must exist for the caller, under the kind named.
  if (!current || current.kind !== op.kind || !canRead(s, current)) return answer({ opId: op.opId, status: 'not-found' });
  const conflict = answer({ opId: op.opId, status: 'conflict', current: view(current) });
  if (current.version !== op.baseVersion) return conflict;
  const body = parse<Record<string, unknown>>(current.body, {});
  const extra: { sql: string; params: SqlValue[] }[] = [];
  let next = body;
  let deleted = current.deleted;
  // A membership moved or restored may show its paper to members who could not see it.
  const touched = op.kind === 'membership' && op.action !== 'delete' ? (body.workId as string) : null;
  if (op.action === 'edit') {
    // An edit never brings a deleted record back: restoring is its own operation (D-42).
    if (current.deleted) return conflict;
    const problem = bodyProblem(op.kind, op.body);
    if (problem) return invalid(problem);
    next = op.body!;
    if (isTalk(op.kind)) {
      const refused = refuseTalk('edit', factsOf(current));
      if (refused) return answer(refused);
      if (FIXED[op.kind].some((f) => JSON.stringify(next[f]) !== JSON.stringify(body[f]))) return invalid('What this is about cannot be changed. Make a new one instead.');
      if (op.kind === 'comment') extra.push(live(body.on as string, body.onKind as RecordKind, current.project_id ?? ''));
      const wrong = named(next, body, current.project_id ?? '', extra);
      if (wrong) return invalid(wrong);
    } else if (op.kind === 'work') {
      const refused = sealDecision(op.opId, 'edit-metadata', s, { kind: 'work', id: op.id });
      if (refused) return answer(refused);
    } else if (op.kind === 'membership') {
      if (next.workId !== body.workId) return invalid('A membership keeps its paper. Remove it and add the paper again.');
      const refused = sealDecision(op.opId, 'add-paper', s, body.collectionId ? { kind: 'collection', id: body.collectionId as string } : { kind: 'project', id: current.project_id ?? '' });
      if (refused) return answer(refused);
      const to = next.collectionId as string | null;
      if (to) {
        const c = s.records.get(to);
        if (!c || c.kind !== 'collection' || c.project_id !== current.project_id) return answer({ opId: op.opId, status: 'not-found' });
        if (c.deleted) return invalid('This folder is deleted.');
        const into = sealDecision(op.opId, 'add-paper', s, { kind: 'collection', id: to });
        if (into) return answer(into);
        extra.push(live(to, 'collection', current.project_id ?? ''));
      }
    } else {
      const refused = sealDecision(op.opId, 'edit-metadata', s, { kind: 'collection', id: op.id });
      if (refused) return answer(refused);
      const to = next.parentId as string | null;
      if (to !== body.parentId) {
        if (to) {
          const p = s.records.get(to);
          if (!p || p.kind !== 'collection' || p.project_id !== current.project_id) return answer({ opId: op.opId, status: 'not-found' });
          if (p.deleted) return invalid('The parent folder is deleted.');
          const into = sealDecision(op.opId, 'edit-metadata', s, { kind: 'collection', id: to });
          if (into) return answer(into);
          // Concurrent moves never make a folder its own ancestor (SYNC_PROTOCOL "Conflicts"): checked now, and again
          // when written, over the chain of parents as it is then.
          if (wouldCycle(s, op.id, to)) return conflict;
          extra.push(live(to, 'collection', current.project_id ?? ''));
          extra.push({
            sql: `? NOT IN (WITH RECURSIVE up(id, n) AS (SELECT ?, 0 UNION ALL SELECT json_extract(r.body, '$.parentId'), up.n + 1 FROM sync_record r JOIN up ON r.workspace_id = ? AND r.id = up.id WHERE json_extract(r.body, '$.parentId') IS NOT NULL AND up.n < 10000) SELECT id FROM up)`,
            params: [op.id, to, workspaceId],
          });
        }
      }
    }
  } else if (op.action === 'delete') {
    if (current.deleted) return conflict;
    deleted = 1;
    const refused = isTalk(op.kind) ? refuseTalk('remove', factsOf(current)) : sealDecision(op.opId, op.kind === 'membership' ? 'add-paper' : 'edit-metadata', s, targetOf(current, body));
    if (refused) return answer(refused);
    if (op.kind === 'membership' && s.records.get(body.workId as string)?.deleted === 0) {
      // A paper never leaves its last project: nobody could reach it any more. It is deleted instead, and can be
      // restored (review M24-03). Decided on what is there when it is written, too.
      const projects = new Set(s.world.projects.map((p) => p.id));
      const elsewhere = [...s.records.values()].some((r) => r.kind === 'membership' && !r.deleted && r.id !== op.id && projects.has(r.project_id ?? '') && parse<Record<string, unknown>>(r.body, {}).workId === body.workId);
      if (!elsewhere) return invalid('This is the only project the paper is in. Delete the paper instead.');
      extra.push({
        sql: `EXISTS (SELECT 1 FROM sync_record o JOIN project p ON p.id = o.project_id AND p.workspace_id = o.workspace_id AND p.deleted_at IS NULL
                      WHERE o.workspace_id = ? AND o.kind = 'membership' AND o.deleted = 0 AND o.id <> ? AND json_extract(o.body, '$.workId') = ?)`,
        params: [workspaceId, op.id, body.workId as string],
      });
    }
    if (op.kind === 'work') {
      // A paper is deleted only by someone who may take it out of every place it is in: otherwise deleting it through
      // one project would take it from projects the deleter cannot see or change (M19-09). The places are re-checked
      // when written (the guard above).
      for (const r of s.records.values()) {
        if (r.kind !== 'membership' || r.deleted) continue;
        const m = parse<Record<string, unknown>>(r.body, {});
        if (m.workId !== op.id) continue;
        if (!authorize(s.world, s.principal, 'add-paper', targetOf(r, m)).allow) {
          return answer({ opId: op.opId, status: 'forbidden', reason: 'This paper is also in places you cannot change. Remove it from this project instead.' });
        }
      }
    }
  } else {
    if (!current.deleted) return conflict;
    deleted = 0;
    const refused = isTalk(op.kind) ? refuseTalk('restore', factsOf(current)) : sealDecision(op.opId, op.kind === 'membership' ? 'add-paper' : 'restore-record', s, targetOf(current, body));
    // A folder is restored by who may edit folders; `restore-record` is on the project's role as well.
    if (refused) return answer(refused);
    if (op.kind === 'comment') extra.push(live(body.on as string, body.onKind as RecordKind, current.project_id ?? ''));
    if (op.kind === 'collection' && body.parentId) {
      const p = s.records.get(body.parentId as string);
      if (!p || p.deleted) return invalid('Restore its parent folder first.');
      extra.push(live(body.parentId as string, 'collection', current.project_id ?? ''));
    }
    if (op.kind === 'membership') {
      const work = s.records.get(body.workId as string);
      if (!work || work.deleted) return invalid('Restore the paper first.');
      const twin = [...s.records.values()].some((r) => r.kind === 'membership' && !r.deleted && r.id !== current.id && r.project_id === current.project_id && parse<Record<string, unknown>>(r.body, {}).workId === body.workId);
      if (twin) return invalid('This paper is in this project again already.');
      extra.push({
        sql: "NOT EXISTS (SELECT 1 FROM sync_record WHERE workspace_id = ? AND kind = 'membership' AND deleted = 0 AND project_id = ? AND json_extract(body, '$.workId') = ?)",
        params: [workspaceId, current.project_id, body.workId as string],
      });
    }
  }
  const where = ['workspace_id = ? AND id = ? AND version = ?', guard, ...extra.map((e) => e.sql)].join(' AND ');
  const whereParams: SqlValue[] = [workspaceId, op.id, op.baseVersion, ...guardParams, ...extra.flatMap((e) => e.params)];
  return {
    kind: 'write', main: 1, version: current.version + 1,
    statements: [
      {
        sql: `INSERT INTO sync_revision (workspace_id, record_id, version, body, deleted, by_member, at, replaced_by_op)
              SELECT workspace_id, id, version, body, deleted, by_member, at, ? FROM sync_record WHERE ${where}`,
        params: [op.opId, ...whereParams],
      },
      {
        sql: `UPDATE sync_record SET body = ?, deleted = ?, version = version + 1, op_id = ?, by_member = ?, at = ?, removed_by = ? WHERE ${where}`,
        params: [JSON.stringify(next), deleted, op.opId, s.memberId, at, deleted && isTalk(op.kind) ? s.memberId : null, ...whereParams],
      },
      ...then(op.id, op.opId),
      ...(touched ? touch(touched, op.id, op.opId) : []),
      ...(op.action !== 'restore' ? [] : op.kind === 'membership' ? again({ workId: touched!, projectId: current.project_id ?? '' }) : op.kind === 'shared-annotation' || op.kind === 'discussion' ? again({ on: op.id }) : []),
      remember(op.id),
    ],
  };
}

/** Where a change to an existing record is authorized: a paper itself; a membership in its folder or project; a folder itself. */
function targetOf(r: RecordRow, body: Record<string, unknown>): Target {
  if (r.kind === 'work') return { kind: 'work', id: r.id };
  if (r.kind === 'collection') return { kind: 'collection', id: r.id };
  return body.collectionId ? { kind: 'collection', id: body.collectionId as string } : { kind: 'project', id: r.project_id ?? '' };
}

// ---------------------------------------------------------------- cursors

type AesKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s: string): Uint8Array | null => {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(s)) return null;
  try {
    return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
};

async function cursorKey(db: RecordDb): Promise<AesKey> {
  const row = await first<{ value: Uint8Array | ArrayBuffer | number[] }>(db, "SELECT value FROM server_secret WHERE name = 'cursor'");
  if (!row) throw new Error('The cursor key is missing: the record database was not migrated.');
  const bytes = row.value instanceof Uint8Array ? row.value : new Uint8Array(row.value as ArrayBuffer);
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** A pull position, and the policy mark it was made under, sealed for one member of one workspace: opaque to them, and useless elsewhere. */
async function sealCursor(key: AesKey, workspaceId: string, memberId: string, seq: number, mark: number): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(`${seq}:${mark}`);
  const ad = new TextEncoder().encode(`${workspaceId}/${memberId}`);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: ad }, key, data));
  const out = new Uint8Array(iv.length + sealed.length);
  out.set(iv);
  out.set(sealed, iv.length);
  return b64url(out);
}

async function openCursor(key: AesKey, workspaceId: string, memberId: string, cursor: string): Promise<{ seq: number; mark: number } | null> {
  const bytes = fromB64url(cursor);
  if (!bytes || bytes.length < 29) return null;
  try {
    const ad = new TextEncoder().encode(`${workspaceId}/${memberId}`);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: ad }, key, bytes.slice(12));
    const [seq, mark] = new TextDecoder().decode(plain).split(':').map(Number);
    return Number.isSafeInteger(seq) && seq! >= 0 && Number.isSafeInteger(mark) && mark! >= 0 ? { seq: seq!, mark: mark! } : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the service

/**
 * What the caller may reach, from the read that decided the records beside it (ADR 0011): every project with the epoch
 * at which it was given, and the projects taken away after the epoch the device says it applied. The route signs them.
 */
export interface ScopeView {
  epoch: number;
  projects: Record<string, number>;
  reductions: { projectId: string; epoch: number; issuedAt: string }[];
  memberId: string;
}

/** What computers are told of a restore: every number they saw before it is at most `floor`. */
export interface RestoreTold {
  at: string;
  backupAt: string;
  floor: number;
  /** Shared words removed after the backup that it does not hold: a computer that did not hear of it lets them go. */
  removed?: string[];
}

const SAID_MAX = 200;

export interface Records {
  /** Applies each operation in order; each gets its own answer. */
  push(auth: Auth, workspaceId: string, ops: PushOp[]): Promise<{ answers: Answer[]; epoch: number }>;
  /** The last restore from a backup, or null (ADR 0022). */
  restored(workspaceId: string): Promise<RestoreTold | null>;
  /**
   * Up to `PULL_MAX` records (or `AtOnce.page`) changed after the cursor that the caller may read now, oldest change first, and the
   * cursor after them; `more` while changes remain. `applied`: the newest epoch the device has applied, if it says so. No cursor: from the start. `restarted`: access changed since the
   * cursor was made, so this pull started from the beginning; the client keeps what it holds and takes what comes.
   */
  pull(auth: Auth, workspaceId: string, cursor: string | null, applied?: number | null): Promise<{ records: RecordView[]; cursor: string; more: boolean; restarted: boolean; epoch: number; scope: ScopeView }>;
  /**
   * What members said about a paper, or in a project beyond its papers, with the comments on it, as the caller may read
   * it now: for a computer that keeps none of it (ADR 0024). At most `SAID_MAX` with their comments, from after `after`.
   */
  said(auth: Auth, workspaceId: string, about: { workId: string } | { projectId: string }, after: number): Promise<{ records: RecordView[]; next: number | null }>;
  /** Forgets answers and earlier states older than the retention period. */
  cleanup(): Promise<void>;
}

const sha256 = async (s: string) => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));

/**
 * How much one request does (ADR 0038): the operations taken, of which the others get no answer, so that the computer sends
 * them next; and the records of a page.
 */
export interface AtOnce { changes: number; page: number }

export function records(db: RecordDb, now: () => string, atOnce: AtOnce = { changes: PUSH_MAX_OPS, page: PULL_MAX }): Records {
  const priorOf = (op: PushOp): Statement => ({ sql: 'SELECT member_id, payload, answer FROM sync_op WHERE op_id = ?', params: [op.opId] });
  const replayed = async (op: PushOp, memberId: string, payload: string) => { const q = priorOf(op); return replay(await first(db, q.sql, q.params), op, memberId, payload); };
  function replay(row: Record<string, SqlValue> | null | undefined, op: PushOp, memberId: string, payload: string): Answer | null {
    if (!row) return null;
    const prior = row as { member_id: string; payload: string; answer: string };
    // Exactly one effect, and only for the same member and the same change.
    if (prior.member_id !== memberId || prior.payload !== payload) return { opId: op.opId, status: 'invalid', reason: 'This operation identifier was used for another change. Choose another.' };
    const stored = parse<{ status: string; version?: number; current?: RecordView }>(prior.answer, { status: 'invalid' });
    if (stored.status === 'accepted') return { opId: op.opId, status: 'duplicate', version: stored.version ?? 0 };
    if (stored.status === 'conflict' && stored.current) return { opId: op.opId, status: 'conflict', current: stored.current };
    return { opId: op.opId, status: 'invalid', reason: 'This operation was not applied.' };
  }

  /**
   * The scope of the caller under the access state `s`. A project they may see and were not yet told of is noted as
   * given now: in a write that holds only while access is as `s` read it, so it never outlives a removal.
   */
  async function scopeFor(workspaceId: string, s: State, applied: number | null): Promise<ScopeView> {
    const me = s.world.members.find((m) => m.id === s.memberId)!;
    const seen = s.world.projects.filter((p) => canSeeProject(s.world, me, p)).map((p) => p.id);
    const read = async () => new Map((await db.all<{ project_id: string; given_at: number }>('SELECT project_id, given_at FROM project_sight WHERE member_id = ?', [s.memberId])).map((r) => [r.project_id, r.given_at]));
    let given = await read();
    const fresh = seen.filter((id) => !given.has(id));
    if (fresh.length) {
      await db.run(
        'INSERT OR IGNORE INTO project_sight (project_id, member_id, given_at) SELECT j.value, ?, w.revocation_epoch FROM json_each(?) j JOIN workspace w ON w.id = ? WHERE w.policy_mark = ?',
        [s.memberId, JSON.stringify(fresh), workspaceId, s.mark],
      );
      given = await read();
    }
    const reductions = applied === null ? [] : await db.all<{ project_id: string; epoch: number; issued_at: string }>(
      'SELECT project_id, MAX(epoch) AS epoch, issued_at FROM scope_reduction WHERE workspace_id = ? AND member_id = ? AND epoch > ? AND epoch <= ? GROUP BY project_id ORDER BY epoch, project_id',
      [workspaceId, s.memberId, applied, s.epoch],
    );
    return {
      epoch: s.epoch, memberId: s.memberId, projects: Object.fromEntries(seen.flatMap((id) => (given.has(id) ? [[id, given.get(id)!]] : []))),
      reductions: reductions.map((r) => ({ projectId: r.project_id, epoch: r.epoch, issuedAt: r.issued_at })),
    };
  }

  /** The papers these records are about. */
  const papersOf = async (workspaceId: string, ids: readonly string[]): Promise<string[]> =>
    ids.length === 0 ? [] : (await db.all<{ work: string | null }>("SELECT DISTINCT json_extract(body, '$.workId') AS work FROM sync_record WHERE workspace_id = ? AND id IN (SELECT value FROM json_each(?))", [workspaceId, JSON.stringify(ids)]))
      .flatMap((r) => (typeof r.work === 'string' ? [r.work] : []));

  /** The records an operation's decision reads: the record, the paper it concerns with that paper's places, and those it names. */
  async function scopeOf(workspaceId: string, op: PushOp): Promise<Scope> {
    const str = (v: unknown): v is string => typeof v === 'string';
    const named = [op.kind === 'comment' ? op.body?.on : null, op.body?.handoutPageId].filter(str);
    const [[cur], papers] = await reads<[{ body: string }[], { work: string | null }[]]>(db, [
      { sql: 'SELECT body FROM sync_record WHERE workspace_id = ? AND id = ?', params: [workspaceId, op.id] },
      {
        // Two lookups joined: with OR, SQLite read every record of the group, and a hosted database counts the rows.
        sql: `SELECT json_extract(body, '$.workId') AS work FROM sync_record WHERE workspace_id = ? AND id IN (SELECT value FROM json_each(?))
              UNION SELECT json_extract(body, '$.workId') FROM sync_record WHERE workspace_id = ? AND id = (SELECT json_extract(body, '$.on') FROM sync_record WHERE workspace_id = ? AND id = ?)`,
        params: [workspaceId, JSON.stringify(named), workspaceId, workspaceId, op.id],
      },
    ]);
    const body = cur ? parse<Record<string, unknown>>(cur.body, {}) : {};
    const on = [op.kind === 'comment' ? op.body?.on : null, body.on].filter(str);
    // A handout may be about another paper than the session's: whether it may be read depends on that one (review M27-03).
    const works = [op.kind === 'work' ? op.id : null, op.body?.workId, body.workId, ...papers.map((r) => r.work)].filter(str);
    const ids = [op.id, op.place?.id, op.place?.collectionId, op.body?.collectionId, op.body?.parentId, body.collectionId, body.parentId, ...on, op.body?.handoutPageId].filter(str);
    return { ids, works };
  }

  async function apply(auth: Auth, workspaceId: string, op: PushOp): Promise<{ answer: Answer; epoch: number }> {
    const payload = await sha256(JSON.stringify([op.action, op.kind, op.id, op.baseVersion, op.body ?? null, op.projectId ?? null, op.place ?? null]));
    let epoch = 0;
    const scope = await scopeOf(workspaceId, op);
    for (let attempt = 0; attempt < DECIDE_TRIES; attempt++) {
      const s = await loadWorld(db, auth, workspaceId, now, { scope, also: priorOf(op) });
      epoch = s.epoch;
      const prior = replay(s.also[0], op, s.memberId, payload);
      if (prior) return { answer: prior, epoch };
      const at = now();
      const p = plan(s, workspaceId, op, payload, at);
      if (p.kind === 'answer') {
        // A conflict is kept, so the same operation sent again gets the same answer.
        if (p.answer.status === 'conflict') {
          await db.run('INSERT OR IGNORE INTO sync_op (op_id, workspace_id, member_id, payload, answer, at) VALUES (?, ?, ?, ?, ?, ?)', [
            op.opId, workspaceId, s.memberId, payload, JSON.stringify({ status: 'conflict', current: p.answer.current }), at,
          ]);
          return { answer: (await replayed(op, s.memberId, payload)) ?? p.answer, epoch };
        }
        return { answer: p.answer, epoch };
      }
      let results: Awaited<ReturnType<RecordDb['batch']>>;
      try {
        results = await db.batch(p.statements);
      } catch (e) {
        // The same operation sent twice at once: the second batch collides with the first's rows and rolls back
        // whole. It is answered as the replay it is (M19-11); any other failure is the server's.
        const again = await replayed(op, s.memberId, payload);
        if (again) return { answer: again, epoch };
        throw e;
      }
      if (results[p.main]!.changes === 1) return { answer: { opId: op.opId, status: 'accepted', version: p.version }, epoch };
      // Lost a race: to another change of the record, to a change of access, or to the same operation sent twice at
      // once. Decided again from a fresh read.
    }
    return { answer: { opId: op.opId, status: 'retry' }, epoch };
  }

  return {
    async push(auth, workspaceId, ops) {
      const answers: Answer[] = [];
      let epoch = 0;
      for (const op of ops.slice(0, atOnce.changes)) {
        const r = await apply(auth, workspaceId, op);
        answers.push(r.answer);
        epoch = r.epoch;
      }
      return { answers, epoch };
    },

    async pull(auth, workspaceId, cursor, applied = null) {
      const key = await cursorKey(db);
      for (let attempt = 0; attempt < DECIDE_TRIES; attempt++) {
        // Who the caller is decides how the cursor opens; the page is read before the world, so every record on it
        // is known to the world that decides it (a paper and its first place made together are decided together).
        const me = await first<{ id: string }>(db, "SELECT id FROM workspace_member WHERE workspace_id = ? AND account_id = ? AND status = 'active'", [workspaceId, auth.accountId]);
        if (!me) throw new WorkspaceError(404, 'not-found', NOT_FOUND_MESSAGE);
        const opened = cursor === null ? null : await openCursor(key, workspaceId, me.id, cursor);
        if (cursor !== null && !opened) throw new WorkspaceError(400, 'invalid-cursor', 'This position is not valid here. Start synchronizing again from the beginning.');
        // A cursor restarts only when what members may read can have changed (the sight mark), not on every change
        // of access such as a device signing out (M19-06).
        const marks = await first<{ policy_mark: number; sight_mark: number }>(db, 'SELECT policy_mark, sight_mark FROM workspace WHERE id = ?', [workspaceId]);
        const markNow = marks?.policy_mark;
        const restarted = opened !== null && opened.mark !== marks?.sight_mark;
        const after = opened && !restarted ? opened.seq : 0;
        const page = await db.all<RecordRow>(
          `SELECT ${COLUMNS} FROM sync_record WHERE workspace_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
          [workspaceId, after, atOnce.page + 1],
        );
        // The page's records, their papers and those papers' places: what deciding the page needs (M19-06).
        const pageBodies = page.map((r) => parse<Record<string, unknown>>(r.body, {}));
        const on = page.flatMap((r, i) => (r.kind === 'comment' && typeof pageBodies[i]!.on === 'string' ? [pageBodies[i]!.on as string] : []));
        const works = page.flatMap((r, i) => (r.kind === 'work' ? [r.id] : r.kind !== 'collection' && typeof pageBodies[i]!.workId === 'string' ? [pageBodies[i]!.workId as string] : []));
        const s = await loadWorld(db, auth, workspaceId, now, { scope: { ids: [...page.map((r) => r.id), ...on], works: [...works, ...(await papersOf(workspaceId, on))] } });
        const scope = await scopeFor(workspaceId, s, applied);
        // The access decided on is the one the cursor names, and it held while the world and the scope were read.
        const head = await first<{ policy_mark: number }>(db, 'SELECT policy_mark FROM workspace WHERE id = ?', [workspaceId]);
        if (s.memberId !== me.id || s.mark !== markNow || head?.policy_mark !== s.mark) continue;
        const more = page.length > atOnce.page;
        const shown = page.slice(0, atOnce.page);
        // A record's row on the page may be older than the world's; it is the page's row that is decided on and
        // sent. A later state has a later number and comes in a later page.
        // What the backup held of a record changed since the restore: a computer with a state from before it compares
        // with that, and not with what another computer has sent since (review M28-01).
        const since = shown.filter((r) => r.restored_from !== null && r.version !== r.restored_version);
        const was = new Map(since.length === 0 ? [] : (await db.all<{ id: string; body: string }>(
          `SELECT v.record_id AS id, v.body FROM sync_record r JOIN sync_revision v ON v.workspace_id = r.workspace_id AND v.record_id = r.id AND v.version = r.restored_version
           WHERE r.workspace_id = ? AND r.id IN (SELECT value FROM json_each(?))`, [workspaceId, JSON.stringify(since.map((r) => r.id))],
        )).map((v) => [v.id, v.body]));
        const changed = new Set(since.map((r) => r.id));
        const visible = shown.flatMap((r): RecordView[] => {
          const v = viewFor(s, r);
          if (!v || v.withheld || !changed.has(r.id)) return v ? [v] : [];
          // Earlier words are given to their author only; others are told that there were some.
          const body = isTalk(r.kind) && r.author_id !== s.memberId ? undefined : was.get(r.id);
          return [{ ...v, restoredBody: body === undefined ? null : parse(body, {}) }];
        });
        const last = shown.length ? shown[shown.length - 1]!.seq : after;
        return { records: visible, cursor: await sealCursor(key, workspaceId, s.memberId, last, s.sight), more, restarted, epoch: s.epoch, scope };
      }
      throw new WorkspaceError(503, 'busy', 'Access in this workspace is changing. Try again in a moment.');
    },

    async said(auth, workspaceId, about, after) {
      // Looked for only where the caller reads: how much there is elsewhere is not told either (review M30-09).
      const sight = await loadWorld(db, auth, workspaceId, now, { scope: { ids: [], works: [] } });
      const reads = JSON.stringify(sight.world.projects.filter((p) => authorize(sight.world, sight.principal, 'read', { kind: 'project', id: p.id }).allow).map((p) => p.id));
      const items = await db.all<RecordRow>(
        // By its index, named or SQLite reads every record of the group in the order of `seq`.
        `SELECT ${COLUMNS} FROM sync_record INDEXED BY sync_shared_work
         WHERE workspace_id = ? AND seq > ? AND project_id IN (SELECT value FROM json_each(?)) AND kind IN ('shared-annotation', 'page', 'discussion', 'session')
         AND ${'workId' in about ? "json_extract(body, '$.workId') = ?" : "kind <> 'shared-annotation' AND project_id = ?"} ORDER BY seq LIMIT ?`,
        [workspaceId, after, reads, 'workId' in about ? about.workId : about.projectId, SAID_MAX],
      );
      const comments = await db.all<RecordRow>(
        // Found by what they are on, not by reading all comments (as in review M27-08).
        `SELECT ${COLUMNS.split(', ').map((c) => `c.${c}`).join(', ')} FROM json_each(?) j CROSS JOIN sync_record c INDEXED BY sync_comment_on
         WHERE c.workspace_id = ? AND c.kind = 'comment' AND json_extract(c.body, '$.on') = j.value ORDER BY c.seq`,
        [JSON.stringify(items.map((r) => r.id)), workspaceId],
      );
      const rows = [...items, ...comments];
      // Decided over a world read after the rows: one changed since is decided as the caller may read it now.
      const s = await loadWorld(db, auth, workspaceId, now, { scope: { ids: rows.map((r) => r.id), works: [...new Set(items.flatMap((r) => { const w = parse<{ workId?: unknown }>(r.body, {}).workId; return typeof w === 'string' ? [w] : []; }))] } });
      return { records: rows.flatMap((r) => viewFor(s, r) ?? []), next: items.length === SAID_MAX ? items.at(-1)!.seq : null };
    },

    async restored(workspaceId) {
      const all = await db.all<{ at: string; backup_at: string; floor: number; removed: string }>('SELECT at, backup_at, floor, removed FROM server_restore WHERE workspace_id = ? ORDER BY floor DESC', [workspaceId]);
      const [r] = all;
      const removed = [...new Set(all.flatMap((x) => parse<string[]>(x.removed, [])))];
      return r ? { at: r.at, backupAt: r.backup_at, floor: r.floor, ...(removed.length ? { removed } : {}) } : null;
    },

    async cleanup() {
      const before = new Date(Date.parse(now()) - RECORD_RETENTION_DAYS * 86_400_000).toISOString();
      await db.batch([
        { sql: 'DELETE FROM sync_op WHERE at < ?', params: [before] },
        // Not the state a restored backup had: computers with something newer merge against it (review M29-01).
        { sql: 'DELETE FROM sync_revision WHERE at < ? AND NOT EXISTS (SELECT 1 FROM sync_record r WHERE r.workspace_id = sync_revision.workspace_id AND r.id = sync_revision.record_id AND r.restored_version = sync_revision.version)', params: [before] },
        // A device away longer keeps what it no longer receives locked, not deleted (ADR 0011).
        { sql: 'DELETE FROM scope_reduction WHERE issued_at < ?', params: [before] },
      ]);
    },
  };
}
