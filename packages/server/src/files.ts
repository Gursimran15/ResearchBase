import { paperMode, strictest } from '@researchbase/domain/ai/privacy';
import type { AiPrivacyMode, FileSharingPolicy, RightsBasis, Visibility, Work } from '@researchbase/domain/types';
import { authorize, visibleGrants, visibleMemberships, type Decision } from '@researchbase/domain/policy/access';
import { decideFileSharing, recordedStatus, type RightsOutcome } from '@researchbase/domain/sharing/rights';
import { BlobCorruptError, type BlobStore } from './blobs';
import { first, type RecordDb, type SqlValue, type Statement } from './db';
import { grantHolds, loadWorld, placesUnchanged, RECORD_ID, type Scope, type State } from './records';
import { WorkspaceError } from './workspaces';
import { newId, type Auth } from './sessions';
import { Sha256, type Sha256State } from './sha256';
import { NOT_FOUND_MESSAGE, NO_ROOM_MESSAGE } from './messages';

/**
 * Files shared with a project by explicit grant (docs/V02_PLAN.md increment 5, ADR 0015; D-40, D-46).
 *
 * - **Sharing.** A member who may grant files in a project (`grant-file`) shares a version of a paper the project
 *   holds. The domain's `decideFileSharing` decides on the rights basis, the project's policy and audience and the
 *   uploader's confirmation; only `file` stores bytes. The others are answered with their explanation and store
 *   nothing (TC-SHR-04).
 * - **Upload.** In parts of 8 MB, in order, resumable for 7 days. The digest's state is kept after each part, so
 *   the last part is verified without reading the others again. The file is published only after its digest matches
 *   and the grant is decided again under the access of that moment: a permission withdrawn during the upload refuses
 *   the last part and discards the upload (SYNC_PROTOCOL "Files").
 * - **Objects.** Per workspace and SHA-256. A file the workspace already holds is shared without its bytes. Each part
 *   is written under its upload and its own digest (`u/<upload>/<index>/<sha256>`), so a part sent again is the same
 *   object, two copies of one part never overwrite each other, and a false upload claiming someone else's digest never
 *   touches stored bytes. The row records the parts' digests together with the file digest's state, in one
 *   compare-and-set, so what is verified is what is stored.
 * - **Download.** Per version and part, authorized by `download-file` on the version: a usable grant in a project
 *   the member reaches the paper through, under the project's present policy (`grantHolds`). A version without one
 *   is not listed and answers not found (TC-SHR-01). The client verifies the whole digest before use.
 * - **Quota.** Stored bytes and open uploads count against the workspace's quota; an upload past it is refused,
 *   and every answer about files carries the usage, with a warning from 70 % (TC-HOST-02).
 */


/** A paper's status from its record's body as stored (`recordedStatus`). */
export function statusOf(body: string | undefined): ReturnType<typeof recordedStatus> {
  try { return recordedStatus(JSON.parse(body ?? '{}')); } catch { return undefined; }
}
export const LISTED_MAX = 200;
/** The size of a part, where a server sets no other (`FileOptions.partSize`). */
export const PART_SIZE = 8 * 1024 * 1024;
export const FILE_MAX = 2 * 1024 * 1024 * 1024;
export const UPLOAD_DAYS = 7;
/** An upload with no part after this long lets its room go (review M19-04). */
export const UPLOAD_IDLE_MS = 60 * 60 * 1000;
/** The expiry written into an upload being cancelled or removed: closed at once, for every condition that asks for an open one (review M20-04). */
/** D1 can be taken back by 30 days. */
const LEFT_MS = 31 * 24 * 60 * 60_000;
/** A request may ask its stores only so often; the next day goes on. */
const LEFT_AT_ONCE = 30;
const CLOSED = '1970-01-01T00:00:00.000Z';
/** What one member may hold reserved in open uploads at once: one file of the largest size (review M19-04). */
export const MEMBER_RESERVE = 2 * 1024 * 1024 * 1024;
export const WARN_AT = 0.7;
const SHA256 = /^[0-9a-f]{64}$/;
const BASES: readonly RightsBasis[] = ['open-licence', 'own-work', 'author-permission', 'institutional-licence', 'publisher-restricted', 'unknown'];
const POLICIES: readonly FileSharingPolicy[] = ['none', 'selected-members', 'any-audience'];

export class FileError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 413 | 422 | 503 | 507,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
const NOT_FOUND = () => new FileError(404, 'not-found', NOT_FOUND_MESSAGE);

export interface ShareRequest {
  workId: string;
  versionId: string;
  projectId: string;
  sha256: string;
  size: number;
  kind: 'pdf' | 'supplement';
  label: string;
  fileName: string;
  rights: { basis: RightsBasis; licence: string; unpublished: boolean; institutionApproved: boolean };
  /** The uploader confirms that passing the file on to the project's members is permitted (D-46). */
  confirmed: boolean;
  /** The uploader confirms the members' authorization for internal reading (D-235); read only where the project allows it. */
  internalReading?: boolean;
  /** For internal reading: the uploader confirms this paper is published, accepted or a preprint, where nobody confirmed its status (R7-1-05). */
  publicChecked?: boolean;
}

/**
 * A workspace's use of the server's file store. The quota is the server's: what its store may hold for all its
 * workspaces together, below what the provider gives free (HOSTING). A member sees their own workspace's figures, and
 * of the other workspaces only whether the server's store is at 70 % of the quota (review of increment 5's draft).
 */
export interface Usage {
  usedBytes: number;
  /** Bytes of open uploads, reserved until they finish or expire. */
  reservedBytes: number;
  quotaBytes: number;
  /** The server's store, all workspaces together, at or above 70 % of the quota. */
  warning: boolean;
}

export type ShareAnswer =
  | { status: 'not-shared'; outcome: RightsOutcome; usage: Usage }
  /** `reading`: that of the grant that holds now, which a share of a grant already held leaves as it was (R7-2-02). */
  | { status: 'published'; versionId: string; grantId: string; reading: 'normal' | 'internal'; usage: Usage }
  | { status: 'upload'; uploadId: string; partSize: number; parts: number; received: number; usage: Usage };

/** What an upload keeps of its request, to decide again at its last part. */
const uploadRights = (req: ShareRequest): string =>
  JSON.stringify({ ...req.rights, confirmed: req.confirmed, ...(req.internalReading === true ? { internalReading: true } : {}), ...(req.publicChecked === true ? { publicChecked: true } : {}) });

export type PartAnswer = { status: 'received'; received: number; parts: number } | { status: 'published'; versionId: string; grantId: string; reading: 'normal' | 'internal'; usage: Usage };

export interface VersionView {
  id: string;
  workId: string;
  sha256: string;
  size: number;
  kind: 'pdf' | 'supplement';
  label: string;
  fileName: string;
  parts: number;
  partSize: number;
  /** The grants of this version the member can see, with whether they may withdraw each. */
  grants: { id: string; projectId: string; approvedBy: string; approvedAt: string; canWithdraw: boolean; reading?: 'internal' }[];
}

/** One part as it arrives: held whole, or as it comes in with the length its sender gave. */
export type PartBody = Uint8Array | { size: number; stream: ReadableStream<Uint8Array> };

export interface FileOptions {
  quotaBytes: number;
  /** The size of the parts files are sent in (default `PART_SIZE`). */
  partSize?: number;
  /** A larger file is refused. A hosted server takes files of one part only: their digest is checked by the store. */
  largestFile?: number;
}

export interface Files {
  setPolicy(auth: Auth, workspaceId: string, projectId: string, policy: FileSharingPolicy): Promise<void>;
  share(auth: Auth, workspaceId: string, req: ShareRequest): Promise<ShareAnswer>;
  part(auth: Auth, workspaceId: string, uploadId: string, index: number, bytes: PartBody): Promise<PartAnswer>;
  /** `reads`: the client keeps a file for internal reading inside ResearchBase (`?reading=internal`); else such grants are not counted (R7-1-01). */
  versions(auth: Auth, workspaceId: string, workId: string, reads?: boolean): Promise<{ versions: VersionView[]; onlineOnly: boolean; aiRule: AiPrivacyMode; usage: Usage }>;
  /** The same of several papers, in one read: at most `LISTED_MAX`. `onlineOnly`: no computer keeps a copy of their files. `aiRule`: where a model may read them (ADR 0026). */
  listed(auth: Auth, workspaceId: string, workIds: readonly string[], reads?: boolean): Promise<{ papers: { workId: string; versions: VersionView[]; onlineOnly: boolean; aiRule: AiPrivacyMode }[]; usage: Usage }>;
  download(auth: Auth, workspaceId: string, versionId: string, index: number, reads?: boolean): Promise<{ bytes: Uint8Array | ReadableStream<Uint8Array>; bytesLength: number; sha256: string; parts: number; size: number }>;
  withdraw(auth: Auth, workspaceId: string, grantId: string): Promise<void>;
  /** Abandons the caller's own open upload; its parts and its reserved room are given back at once. */
  cancel(auth: Auth, workspaceId: string, uploadId: string): Promise<void>;
  /** Removes expired uploads and their parts; returns how many. */
  cleanup(): Promise<number>;
  /** Removes parts of files that nothing names any more, some each day, where the store can tell how old they are. */
  sweep(): Promise<void>;
}

/** Why a share request is not acceptable, or null. */
export function shareProblem(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'Send the file to share.';
  const r = raw as Record<string, unknown>;
  if (![r.workId, r.versionId, r.projectId].every((x) => typeof x === 'string' && RECORD_ID.test(x))) return 'Name the paper, the version and the project.';
  if (typeof r.sha256 !== 'string' || !SHA256.test(r.sha256)) return 'The digest is 64 lowercase hexadecimal characters.';
  if (!Number.isSafeInteger(r.size) || (r.size as number) < 1 || (r.size as number) > FILE_MAX) return `A file has 1 byte to ${FILE_MAX} bytes.`;
  if (r.kind !== 'pdf' && r.kind !== 'supplement') return 'A file is a PDF or a supplement.';
  if (typeof r.label !== 'string' || r.label.length > 200) return 'A label has at most 200 characters.';
  if (typeof r.fileName !== 'string' || r.fileName.length === 0 || r.fileName.length > 255 || /[\\/\0]/.test(r.fileName)) return 'A file name has 1 to 255 characters and no path.';
  const rights = r.rights as Record<string, unknown> | undefined;
  if (typeof rights !== 'object' || rights === null || !BASES.includes(rights.basis as RightsBasis)) return 'Say on what basis the file may be shared.';
  if (typeof rights.licence !== 'string' || rights.licence.length > 200) return 'A licence has at most 200 characters.';
  if (typeof rights.unpublished !== 'boolean' || typeof rights.institutionApproved !== 'boolean') return 'Say whether the work is unpublished and approved for storage.';
  if (typeof r.confirmed !== 'boolean') return 'Say whether you confirm that sharing the file is permitted.';
  if (r.internalReading !== undefined && typeof r.internalReading !== 'boolean') return 'Say whether you confirm the members’ authorization for internal reading.';
  if (r.publicChecked !== undefined && typeof r.publicChecked !== 'boolean') return 'Say whether you confirm that the paper is published, accepted or a preprint.';
  return null;
}

const hexId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
const partLength = (u: { size: number; parts: number; part_size: number }, index: number) => (index < u.parts - 1 ? u.part_size : u.size - u.part_size * (u.parts - 1));
const fail = (d: Decision): never => {
  if (d.allow) throw new Error('fail() on an allowed decision');
  throw d.code === 'not-found' ? NOT_FOUND() : new FileError(403, 'forbidden', d.reason);
};

interface UploadRow {
  id: string; member_id: string; work_id: string; version_id: string; project_id: string; sha256: string; size: number;
  kind: 'pdf' | 'supplement'; label: string; file_name: string; rights: string; parts: number; part_size: number; received: number; digest_state: string; part_digests: string; created_at: string; expires_at: string;
}

const partKey = (uploadId: string, index: number, digest: string) => `u/${uploadId}/${index}/${digest}`;
async function wholeOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream as unknown as ConstructorParameters<typeof Response>[0]).arrayBuffer());
}
async function partDigest(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function files(db: RecordDb, blobs: BlobStore, now: () => string, opts: FileOptions): Files {
  const partSize = opts.partSize ?? PART_SIZE;
  const largest = Math.min(opts.largestFile ?? FILE_MAX, FILE_MAX);
  /** The bytes the server's store holds or has reserved, all workspaces together (`SERVER_BYTES`'s parameter: now). */
  // Open uploads count only while their member is active: a removed member's reservation gives its room back at
  // once, and cleanup removes it (review M20-08). It can never be published: the last part decides the share again.
  const ACTIVE = "member_id IN (SELECT id FROM workspace_member WHERE status = 'active')";
  const SERVER_BYTES = `COALESCE((SELECT SUM(storage_bytes) FROM workspace), 0) + COALESCE((SELECT SUM(size) FROM file_upload WHERE expires_at > ? AND ${ACTIVE}), 0)`;
  /** The bytes one member has reserved in open uploads (parameters: member, now). */
  const MEMBER_BYTES = `COALESCE((SELECT SUM(size) FROM file_upload WHERE member_id = ? AND expires_at > ? AND ${ACTIVE}), 0)`;
  async function measure(workspaceId: string): Promise<{ usage: Usage; serverBytes: number }> {
    const at = now();
    const row = await first<{ used: number | null; reserved: number | null; server: number }>(
      db,
      `SELECT (SELECT storage_bytes FROM workspace WHERE id = ?) AS used, (SELECT SUM(size) FROM file_upload WHERE workspace_id = ? AND expires_at > ? AND ${ACTIVE}) AS reserved, ${SERVER_BYTES} AS server`,
      [workspaceId, workspaceId, at, at],
    );
    const serverBytes = row?.server ?? 0;
    return { usage: { usedBytes: row?.used ?? 0, reservedBytes: row?.reserved ?? 0, quotaBytes: opts.quotaBytes, warning: serverBytes >= WARN_AT * opts.quotaBytes }, serverBytes };
  }
  const usage = async (workspaceId: string) => (await measure(workspaceId)).usage;

  /** What a file decision reads: the papers named, with those holding versions of `sha256` when given (M19-06). */
  async function scopeFor(workspaceId: string, workIds: string[], sha256?: string): Promise<Scope> {
    const holders = sha256 ? (await db.all<{ work_id: string }>('SELECT work_id FROM file_version WHERE workspace_id = ? AND sha256 = ?', [workspaceId, sha256])).map((r) => r.work_id) : [];
    const works = [...new Set([...workIds, ...holders])];
    return { ids: works, works };
  }

  /** The project and the decision on sharing this file there now, or the refusal. */
  function decide(s: State, req: Pick<ShareRequest, 'workId' | 'projectId' | 'rights' | 'confirmed' | 'internalReading' | 'publicChecked'>): RightsOutcome {
    fail1(authorize(s.world, s.principal, 'grant-file', { kind: 'project', id: req.projectId }));
    const me = s.world.members.find((m) => m.id === s.memberId)!;
    // The paper must be in that project, on a path the member can see.
    if (!visibleMemberships(s.world, me, req.workId).some((m) => m.projectId === req.projectId)) throw NOT_FOUND();
    const project = s.world.projects.find((p) => p.id === req.projectId)!;
    return decideFileSharing({
      basis: req.rights.basis, licence: req.rights.licence, audience: project.visibility === 'group' ? 'group' : 'selected',
      unpublished: req.rights.unpublished, institutionApprovedExternalStore: req.rights.institutionApproved,
      projectPolicy: project.fileSharing ?? 'none', uploaderConfirmed: req.confirmed,
      // D-235: the project's option as the server holds it now, the sharer's confirmations, and the paper's status as
      // the group's record of it says, not as the sharer does (R7-1-05).
      internalReading: {
        projectAllows: project.internalReading === true, confirmed: req.internalReading === true, publicChecked: req.publicChecked === true,
        status: statusOf(s.records.get(req.workId)?.body),
      },
    });
  }
  const fail1 = (d: Decision) => {
    if (!d.allow) fail(d);
  };
  /**
   * Whether the caller may already open a version holding these bytes: only then are they shared without sending them
   * (M19-01). Not through a grant for internal reading: what is read only inside a project is not passed on from there
   * without the sharer sending a copy of their own (R7-2-06, R7-2-09; ADR 0063 §3).
   */
  const holdsBytes = (s: State, sha256: string) => {
    const ordinary = { ...s.world, grants: s.world.grants.filter((g) => g.reading !== 'internal') };
    return s.world.versions.some((v) => v.fileHash === sha256 && authorize(ordinary, s.principal, 'download-file', { kind: 'version', id: v.id }).allow);
  };
  /** The live grant of this version in this project, with these bytes, if any. */
  const liveGrant = (workspaceId: string, req: Pick<ShareRequest, 'versionId' | 'projectId' | 'sha256'>) =>
    first<{ id: string; approved_by: string; decided_audience: 'selected' | 'group'; reading: 'normal' | 'internal' }>(
      db,
      `SELECT g.id, g.approved_by, g.decided_audience, g.reading FROM file_grant g JOIN file_version v ON v.workspace_id = g.workspace_id AND v.id = g.version_id
       WHERE g.workspace_id = ? AND g.version_id = ? AND g.project_id = ? AND g.withdrawn_at IS NULL AND v.sha256 = ?`,
      [workspaceId, req.versionId, req.projectId, req.sha256],
    );
  /** Whether the caller may withdraw a grant: its approver while they may still grant files there, or the project's owner or admin. */
  const mayWithdraw = (s: State, g: { id: string; approved_by: string }, req: Pick<ShareRequest, 'versionId' | 'projectId'>) => {
    if (!s.world.grants.some((x) => x.id === g.id)) {
      s.world.grants.push({ id: g.id, versionId: req.versionId, projectId: req.projectId, state: 'shared', rightsBasis: 'unknown', licence: '', approvedBy: g.approved_by, approvedAt: '', note: '' });
    }
    return authorize(s.world, s.principal, 'withdraw-file-grant', { kind: 'grant', id: g.id }).allow;
  };
  /**
   * What sharing again does to a live grant (reviews M19-05, M20-05): a grant that holds for the project's present
   * audience is kept as it is, with its approver; only a suspended one is decided anew, by whoever shares it now.
   */
  const redecides = (project: { visibility: string; fileSharing?: FileSharingPolicy; internalReading?: boolean }, g: { decided_audience: 'selected' | 'group'; reading: 'normal' | 'internal' } | null) =>
    g !== null && !grantHolds(project.fileSharing ?? 'none', project.visibility as Visibility, g.decided_audience, g.reading, project.internalReading === true);

  /**
   * Publishes a version and its grant for an object already stored (`upload` null) or for the upload that brought it,
   * in one batch conditioned on the policy mark and the paper's places as read; null if either moved. An upload whose
   * bytes the workspace already holds is not stored twice; one whose stored object is damaged repairs it (M19-03).
   */
  async function publish(
    s: State, workspaceId: string, req: ShareRequest, project: { visibility: string; fileSharing?: FileSharingPolicy }, upload: { id: string; parts: number; partSize: number; partDigests: string[] } | null, redecide: boolean,
    outcome: Extract<RightsOutcome, { share: 'file' }>,
  ): Promise<{ grantId: string; reading: 'normal' | 'internal' } | 'moved' | 'closed'> {
    const reading = outcome.reading === 'internal' ? 'internal' : 'normal';
    const grantId = newId();
    const at = now();
    const places = placesUnchanged(s, workspaceId, req.workId);
    const unmoved = `EXISTS (SELECT 1 FROM workspace WHERE id = ? AND policy_mark = ?) AND ${places.sql}`;
    const unmovedParams: SqlValue[] = [workspaceId, s.mark, ...places.params];
    // Every write of an upload's publication needs the upload open, the version and grant too: when another upload
    // already stored the same bytes, a cancelled one would otherwise still publish them (review M21-09).
    const cond = upload ? `${unmoved} AND EXISTS (SELECT 1 FROM file_upload WHERE id = ? AND expires_at > ?)` : unmoved;
    const condParams: SqlValue[] = upload ? [...unmovedParams, upload.id, at] : unmovedParams;
    // Whether the batch's condition held, and whether the upload was still open, read from the batch itself: a grant
    // that already existed is never taken for one written now (review M20-08).
    const statements: Statement[] = [{ sql: `UPDATE workspace SET policy_mark = policy_mark WHERE id = ? AND ${unmoved}`, params: [workspaceId, ...unmovedParams] }];
    if (upload) statements.push({ sql: 'UPDATE file_upload SET received = received WHERE id = ? AND expires_at > ?', params: [upload.id, at] });
    const audience = project.visibility === 'group' ? 'group' : 'selected';
    if (upload) {
      // Stored only while the upload is open, not expired and not being cancelled (an upload is closed before its
      // parts are removed, reviews M19-03 and M20-04: `cond`), and only if the version identifier is free or holds
      // these bytes: an object nothing refers to is never stored.
      const writable = `NOT EXISTS (SELECT 1 FROM file_version WHERE workspace_id = ? AND id = ? AND sha256 <> ?)`;
      const writableParams: SqlValue[] = [workspaceId, req.versionId, req.sha256];
      statements.push({
        sql: `INSERT OR IGNORE INTO file_object (workspace_id, sha256, size, parts, part_size, upload_id, part_digests, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${cond} AND ${writable}`,
        params: [workspaceId, req.sha256, req.size, upload.parts, upload.partSize, upload.id, JSON.stringify(upload.partDigests), at, ...condParams, ...writableParams],
      });
      // Counted once: only while this upload is still open (it is closed below, in the same batch) and only if its
      // object is the one stored, so two uploads of the same bytes count them once.
      statements.push({
        sql: `UPDATE workspace SET storage_bytes = storage_bytes + ? WHERE id = ? AND policy_mark = ?
              AND (SELECT upload_id FROM file_object WHERE workspace_id = ? AND sha256 = ?) = ? AND EXISTS (SELECT 1 FROM file_upload WHERE id = ? AND expires_at > ?)`,
        params: [req.size, workspaceId, s.mark, workspaceId, req.sha256, upload.id, upload.id, at],
      });
      // A damaged object takes these verified parts in place of its own (after the count: a repair is not counted again).
      statements.push({
        sql: `UPDATE file_object SET upload_id = ?, parts = ?, part_size = ?, part_digests = ?, damaged_at = NULL WHERE workspace_id = ? AND sha256 = ? AND damaged_at IS NOT NULL AND size = ? AND ${cond} AND ${writable}`,
        params: [upload.id, upload.parts, upload.partSize, JSON.stringify(upload.partDigests), workspaceId, req.sha256, req.size, ...condParams, ...writableParams],
      });
    }
    statements.push(
      {
        sql: `INSERT INTO file_version (workspace_id, id, work_id, sha256, size, kind, label, file_name, created_by, created_at)
              SELECT ?, ?, ?, ?, size, ?, ?, ?, ?, ? FROM file_object WHERE workspace_id = ? AND sha256 = ? AND ${cond}
              AND NOT EXISTS (SELECT 1 FROM file_version WHERE workspace_id = ? AND id = ?)`,
        params: [workspaceId, req.versionId, req.workId, req.sha256, req.kind, req.label, req.fileName, s.memberId, at, workspaceId, req.sha256, ...condParams, workspaceId, req.versionId],
      },
      {
        sql: `INSERT OR IGNORE INTO file_grant (id, workspace_id, project_id, version_id, basis, licence, approved_by, approved_at, decided_policy, decided_audience, decided_confirmed, reading)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${cond}
              AND EXISTS (SELECT 1 FROM file_version WHERE workspace_id = ? AND id = ? AND sha256 = ? AND work_id = ?)`,
        params: [
          grantId, workspaceId, req.projectId, req.versionId, req.rights.basis, req.rights.licence.trim(), s.memberId, at, project.fileSharing ?? 'none',
          audience, req.confirmed ? 1 : 0, reading, ...condParams, workspaceId, req.versionId, req.sha256, req.workId,
        ],
      },
    );
    // Shared again while suspended: the live grant is decided anew, on this basis, policy, audience and confirmation
    // (M19-05). A grant that holds keeps its approver and basis (M20-05).
    if (redecide) statements.push(
      {
        sql: `UPDATE file_grant SET basis = ?, licence = ?, approved_by = ?, approved_at = ?, decided_policy = ?, decided_audience = ?, decided_confirmed = ?, reading = ?
              WHERE workspace_id = ? AND version_id = ? AND project_id = ? AND withdrawn_at IS NULL AND id <> ? AND ${cond}
              AND EXISTS (SELECT 1 FROM file_version WHERE workspace_id = ? AND id = ? AND sha256 = ?)`,
        params: [
          req.rights.basis, req.rights.licence.trim(), s.memberId, at, project.fileSharing ?? 'none', audience, req.confirmed ? 1 : 0, reading,
          workspaceId, req.versionId, req.projectId, grantId, ...condParams, workspaceId, req.versionId, req.sha256,
        ],
      },
    );
    statements.push(
      // Recorded only when a grant of these bytes holds (M19-12).
      {
        // Written from the grant that holds after this batch, not from the request: a share of a grant already held
        // leaves it as it was (R7-2-02). The project stays the last part (`audit` in projects.ts reads it there); an
        // internal share names its basis (D-235).
        sql: `INSERT INTO audit (at, workspace_id, actor, action, target, outcome)
              SELECT ?, ?, ?, ?, ?, CASE WHEN g.reading = 'internal' THEN 'ok:internal:' || g.basis || ':' || g.project_id ELSE 'ok:' || g.project_id END
              FROM file_grant g JOIN file_version v ON v.workspace_id = g.workspace_id AND v.id = g.version_id
              WHERE g.workspace_id = ? AND g.version_id = ? AND g.project_id = ? AND g.withdrawn_at IS NULL AND v.sha256 = ? AND ${cond} LIMIT 1`,
        params: [at, workspaceId, s.memberId, 'share-file', req.versionId, workspaceId, req.versionId, req.projectId, req.sha256, ...condParams],
      },
    );
    if (upload) statements.push({ sql: `DELETE FROM file_upload WHERE id = ? AND expires_at > ? AND ${cond}`, params: [upload.id, at, ...condParams] });
    const [held, open] = await db.batch(statements);
    if (held!.changes !== 1) return 'moved';
    if (upload && open!.changes !== 1) return 'closed';
    const g = await liveGrant(workspaceId, req);
    return g ? { grantId: g.id, reading: g.reading === 'internal' ? 'internal' : 'normal' } : 'moved';
  }

  async function existingVersion(workspaceId: string, req: ShareRequest) {
    const v = await first<{ work_id: string; sha256: string }>(db, 'SELECT work_id, sha256 FROM file_version WHERE workspace_id = ? AND id = ?', [workspaceId, req.versionId]);
    if (v && (v.work_id !== req.workId || v.sha256 !== req.sha256)) {
      throw new FileError(409, 'version-differs', 'This version is already stored with other content. Share it as a new version.');
    }
  }

  /**
   * Removes an upload's parts, unless a stored file refers to them (M19-03). Every key under the upload's prefix is
   * listed, so a part stored before a compare-and-set that failed is removed too (M19-12). False when the store failed
   * and some may be left (review M44-06).
   */
  async function removeParts(uploadId: string): Promise<boolean> {
    if (await first(db, 'SELECT 1 AS x FROM file_object WHERE upload_id = ?', [uploadId])) return true;
    try {
      for (const k of await blobs.list(`u/${uploadId}`)) await blobs.delete(k);
      return true;
    } catch {
      return false;
    }
  }
  /** Removes the parts of an upload that has no row any more. Where that fails it gets a closed one, by which the next cleanup finds them. */
  async function removeLeft(uploadId: string, like: UploadRow, workspaceId: string) {
    if (await removeParts(uploadId)) return;
    await db.run(
      `INSERT OR IGNORE INTO file_upload (id, workspace_id, member_id, work_id, version_id, project_id, sha256, size, kind, label, file_name, rights, parts, part_size, received, digest_state, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '{}', ?, ?, 0, '{}', ?, ?)`,
      [uploadId, workspaceId, like.member_id, like.work_id, like.version_id, like.project_id, like.sha256, like.size, like.kind, like.parts, like.part_size, like.created_at, CLOSED],
    );
  }
  /**
   * Ends an upload. It is closed first, so no publication can land on it once its parts are being removed (review
   * M20-04); then its parts, then its row, so a failure leaves a row cleanup will find again (M19-12).
   */
  async function dropUpload(uploadId: string) {
    await db.run('UPDATE file_upload SET expires_at = ? WHERE id = ?', [CLOSED, uploadId]);
    await removeClosed(uploadId);
  }
  async function removeClosed(uploadId: string) {
    if (await removeParts(uploadId)) await db.run('DELETE FROM file_upload WHERE id = ?', [uploadId]);
  }

  async function refuseUpload(workspaceId: string, up: UploadRow, why: string) {
    await dropUpload(up.id);
    await db.run('INSERT INTO audit (at, workspace_id, actor, action, target, outcome) VALUES (?, ?, ?, ?, ?, ?)', [now(), workspaceId, up.member_id, 'share-file', up.version_id, `refused:${why}:${up.project_id}`]);
  }
  async function otherBytes(workspaceId: string, up: UploadRow) {
    await refuseUpload(workspaceId, up, 'digest');
    return new FileError(422, 'digest-mismatch', 'The file received does not match its digest. Send it again.');
  }

  /** Verifies a complete upload and publishes it, deciding the share again now. */
  async function finish(auth: Auth, workspaceId: string, up: UploadRow, digestState: Sha256State, digests: string[]): Promise<PartAnswer> {
    const discard = (why: string) => refuseUpload(workspaceId, up, why);
    // The digest of a file of one part was checked as its part was stored (`part`).
    if (up.parts > 1 && new Sha256(digestState).hex() !== up.sha256) throw await otherBytes(workspaceId, up);
    const rights = JSON.parse(up.rights) as ShareRequest['rights'] & { confirmed: boolean; internalReading?: boolean; publicChecked?: boolean };
    const req: ShareRequest = {
      workId: up.work_id, versionId: up.version_id, projectId: up.project_id, sha256: up.sha256, size: up.size, kind: up.kind, label: up.label, fileName: up.file_name,
      rights: { basis: rights.basis, licence: rights.licence, unpublished: rights.unpublished, institutionApproved: rights.institutionApproved }, confirmed: rights.confirmed,
      ...(rights.internalReading === true ? { internalReading: true } : {}), ...(rights.publicChecked === true ? { publicChecked: true } : {}),
    };
    const scope = await scopeFor(workspaceId, [req.workId]);
    for (let attempt = 0; attempt < 4; attempt++) {
      // Decided again now: access withdrawn during the upload refuses its last part (SYNC_PROTOCOL).
      const s = await loadWorld(db, auth, workspaceId, now, { files: true, reads: true, scope });
      let outcome: RightsOutcome;
      try {
        outcome = decide(s, req);
        await existingVersion(workspaceId, req);
      } catch (e) {
        // A refusal discards the upload; a passing failure of the database leaves it to be finished again (M19-12).
        if (e instanceof FileError || e instanceof WorkspaceError) await discard(e instanceof FileError && e.code === 'version-differs' ? 'version-differs' : 'access');
        throw e;
      }
      if (outcome.share !== 'file') {
        await discard(outcome.share);
        throw new FileError(403, 'not-shared', outcome.explanation, { outcome });
      }
      const project = s.world.projects.find((p) => p.id === req.projectId)!;
      const before = await first<{ upload_id: string }>(db, 'SELECT upload_id FROM file_object WHERE workspace_id = ? AND sha256 = ?', [workspaceId, up.sha256]);
      const result = await publish(s, workspaceId, req, project, { id: up.id, parts: up.parts, partSize: up.part_size, partDigests: digests }, redecides(project, await liveGrant(workspaceId, req)), outcome);
      // Cancelled or expired meanwhile: its parts are being removed by whoever closed it; nothing was published.
      if (result === 'closed') throw new FileError(409, 'upload-closed', 'This upload was cancelled or expired before it was published. Share the file again.');
      if (result !== 'moved') {
        const { grantId, reading } = result;
        const object = await first<{ upload_id: string }>(db, 'SELECT upload_id FROM file_object WHERE workspace_id = ? AND sha256 = ?', [workspaceId, up.sha256]);
        // Another upload published the same bytes first: this upload's parts are not needed. A repaired object's
        // former parts are not needed either.
        if (object && object.upload_id !== up.id) await removeLeft(up.id, up, workspaceId);
        if (before && object && before.upload_id !== object.upload_id) await removeLeft(before.upload_id, up, workspaceId);
        return { status: 'published', versionId: req.versionId, grantId, reading, usage: await usage(workspaceId) };
      }
    }
    throw new FileError(409, 'retry', 'Access in this workspace kept changing. Send the last part again.');
  }

  return {
    async setPolicy(auth, workspaceId, projectId, policy) {
      if (!POLICIES.includes(policy)) throw new FileError(400, 'invalid', 'A policy is none, selected-members or any-audience. Update ResearchBase if it sent another.');
      const s = await loadWorld(db, auth, workspaceId, now, { scope: { ids: [], works: [] } });
      fail1(authorize(s.world, s.principal, 'set-file-policy', { kind: 'project', id: projectId }));
      const [changed] = await db.batch([
        {
          sql: 'UPDATE project SET file_policy = ? WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM workspace WHERE id = ? AND policy_mark = ?)',
          params: [policy, projectId, workspaceId, workspaceId, s.mark],
        },
        // Recorded only when the update above was applied: `changes()` is that statement's own count, so a mark moved
        // by something else never records a policy that was not set (review M20-08). Setting the same policy again is
        // applied, and recorded as such. (D1 runs a batch's statements in order on one connection; checked in E10.)
        {
          sql: 'INSERT INTO audit (at, workspace_id, actor, action, target, outcome) SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1',
          params: [now(), workspaceId, s.memberId, 'set-file-policy', projectId, `ok:${policy}`],
        },
      ]);
      if (changed!.changes !== 1) throw new FileError(409, 'changed', 'Access in this workspace changed meanwhile. Try again.');
    },

    async share(auth, workspaceId, req) {
      // Expired uploads are removed as new ones begin, as sign-in challenges are (no timer runs on Workers). A failure
      // there never blocks sharing (M19-12).
      try {
        await this.cleanup();
      } catch {
        // Tried again at the next share.
      }
      const scope = await scopeFor(workspaceId, [req.workId], req.sha256);
      for (let attempt = 0; attempt < 4; attempt++) {
        const s = await loadWorld(db, auth, workspaceId, now, { files: true, reads: true, scope });
        const outcome = decide(s, req);
        const { usage: use, serverBytes } = await measure(workspaceId);
        if (outcome.share !== 'file') {
          await db.run('INSERT INTO audit (at, workspace_id, actor, action, target, outcome) VALUES (?, ?, ?, ?, ?, ?)', [now(), workspaceId, s.memberId, 'share-file', req.versionId, `not-shared:${outcome.share}:${req.projectId}`]);
          return { status: 'not-shared', outcome, usage: use };
        }
        await existingVersion(workspaceId, req);
        const project = s.world.projects.find((p) => p.id === req.projectId)!;
        const stored = await first<{ size: number; damaged_at: string | null }>(db, 'SELECT size, damaged_at FROM file_object WHERE workspace_id = ? AND sha256 = ?', [workspaceId, req.sha256]);
        // Shared without sending the bytes only by someone who may already open them, or who decides again a grant
        // of this very version in this project. Anyone else sends them, so a digest alone never gives a file, nor
        // tells whether the workspace holds it (M19-01).
        // A suspended grant is decided again without the bytes only by someone who may withdraw it: its approver or
        // the project's owner or admin (review M20-02). A grant that holds is only answered (M20-05).
        const live = await liveGrant(workspaceId, req);
        // A grant that holds of this very version here is answered to whoever may open that version (it gives nothing new).
        const answered = live && !redecides(project, live) && authorize(s.world, s.principal, 'download-file', { kind: 'version', id: req.versionId }).allow;
        if (stored && !stored.damaged_at && (holdsBytes(s, req.sha256) || answered || (live && redecides(project, live) && mayWithdraw(s, live, req)))) {
          if (stored.size !== req.size) throw new FileError(422, 'size-differs', 'The size given is not the size of these bytes. Share the file again.');
          const result = await publish(s, workspaceId, req, project, null, redecides(project, live), outcome);
          if (typeof result === 'object') return { status: 'published', versionId: req.versionId, grantId: result.grantId, reading: result.reading, usage: await usage(workspaceId) };
          continue;
        }
        // An upload of this version by this member that is still open is resumed.
        if (req.size > largest) {
          throw new FileError(413, 'file-too-large', `This server takes files of at most ${Math.floor(largest / 1_000_000)} MB. Share a link to it instead.`, { usage: use });
        }
        const open = await first<UploadRow>(
          db,
          'SELECT * FROM file_upload WHERE workspace_id = ? AND member_id = ? AND version_id = ? AND project_id = ? AND sha256 = ? AND expires_at > ?',
          [workspaceId, s.memberId, req.versionId, req.projectId, req.sha256, now()],
        );
        if (open) {
          // Its bytes are these; what was decided is this request's, not the first one's (R7-2-02): the last part decides on it.
          await db.run('UPDATE file_upload SET rights = ?, kind = ?, label = ?, file_name = ? WHERE id = ? AND expires_at > ?', [uploadRights(req), req.kind, req.label, req.fileName, open.id, now()]);
          return { status: 'upload', uploadId: open.id, partSize: open.part_size, parts: open.parts, received: open.received, usage: use };
        }
        const tooMuch = async () => {
          const mine = await first<{ n: number }>(db, `SELECT ${MEMBER_BYTES} AS n`, [s.memberId, now()]);
          if ((mine?.n ?? 0) + req.size > MEMBER_RESERVE) {
            throw new FileError(409, 'uploads-open', `Wait until your other uploads finish, or cancel them: one person reserves at most ${MEMBER_RESERVE} bytes at a time.`, { usage: use });
          }
        };
        await tooMuch();
        if (serverBytes + req.size > opts.quotaBytes) {
          throw new FileError(507, 'over-quota', NO_ROOM_MESSAGE, { usage: use });
        }
        const id = hexId();
        const at = now();
        // An upload that receives no part within an hour lets its room go (M19-04); its first part extends it.
        const expires = new Date(Date.parse(at) + UPLOAD_IDLE_MS).toISOString();
        const [made] = await db.batch([
          {
            sql: `INSERT INTO file_upload (id, workspace_id, member_id, work_id, version_id, project_id, sha256, size, kind, label, file_name, rights, parts, part_size, received, digest_state, created_at, expires_at)
                  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ? WHERE EXISTS (SELECT 1 FROM workspace WHERE id = ? AND policy_mark = ?)
                  -- Reserved only if it still fits when written: two uploads at once never pass the quota, or one person's share of it, together.
                  AND ${SERVER_BYTES} + ? <= ? AND ${MEMBER_BYTES} + ? <= ?`,
            params: [
              id, workspaceId, s.memberId, req.workId, req.versionId, req.projectId, req.sha256, req.size, req.kind, req.label, req.fileName,
              uploadRights(req), Math.ceil(req.size / partSize), partSize, JSON.stringify(new Sha256().save()), at, expires, workspaceId, s.mark,
              at, req.size, opts.quotaBytes, s.memberId, at, req.size, MEMBER_RESERVE,
            ],
          },
        ]);
        if (made!.changes === 1) return { status: 'upload', uploadId: id, partSize, parts: Math.ceil(req.size / partSize), received: 0, usage: await usage(workspaceId) };
        // Not written: another reservation took the room, or access moved. Answered as the first, decided again as the second.
        await tooMuch();
        if ((await measure(workspaceId)).serverBytes + req.size > opts.quotaBytes) {
          throw new FileError(507, 'over-quota', NO_ROOM_MESSAGE, { usage: await usage(workspaceId) });
        }
      }
      throw new FileError(409, 'retry', 'Access in this workspace kept changing. Try again.');
    },

    async part(auth, workspaceId, uploadId, index, body) {
      const s0 = await loadWorld(db, auth, workspaceId, now, { scope: { ids: [], works: [] } });
      const up = await first<UploadRow>(db, 'SELECT * FROM file_upload WHERE id = ? AND workspace_id = ? AND member_id = ? AND expires_at > ?', [uploadId, workspaceId, s0.memberId, now()]);
      if (!up) throw NOT_FOUND();
      if (!Number.isSafeInteger(index) || index < 0 || index >= up.parts) throw new FileError(400, 'invalid', `Parts are numbered 0 to ${up.parts - 1}. Share the file again.`);
      // Every part is in, but the publication did not finish (the server stopped, or access kept moving): the last
      // part sent again finishes it from the digest's saved state (M19-02).
      if (up.received === up.parts && index === up.parts - 1) return finish(auth, workspaceId, up, JSON.parse(up.digest_state) as Sha256State, JSON.parse(up.part_digests) as string[]);
      // A part already received (an answer lost on the way) is acknowledged; parts come in order.
      if (index < up.received) return { status: 'received', received: up.received, parts: up.parts };
      if (index > up.received) throw new FileError(409, 'out-of-order', `Send part ${up.received} next.`, { received: up.received });
      const length = partLength(up, index);
      const wrongLength = () => new FileError(400, 'invalid', `Part ${index} has ${length} bytes. Share the file again.`);
      if ((body instanceof Uint8Array ? body.length : body.size) !== length) throw wrongLength();
      let saved = JSON.parse(up.digest_state) as Sha256State;
      let mine = up.sha256;
      if (up.parts === 1) {
        // The file's only part has the file's digest, which the store checks: nothing is computed twice, and on a hosted
        // server nothing here at all, whose processor time is counted (K-67).
        const key = partKey(up.id, 0, mine);
        try {
          const { size } = body instanceof Uint8Array ? await blobs.put(key, body, { sha256: mine })
            : blobs.putStream ? await blobs.putStream(key, body.stream, { sha256: mine, size: length }) : await blobs.put(key, await wholeOf(body.stream), { sha256: mine });
          if (size !== length) throw wrongLength();
        } catch (e) {
          if (e instanceof BlobCorruptError) throw await otherBytes(workspaceId, up);
          throw e;
        }
      } else {
        const bytes = body instanceof Uint8Array ? body : await wholeOf(body.stream);
        if (bytes.length !== length) throw wrongLength();
        saved = new Sha256(saved).update(bytes).save();
        mine = await partDigest(bytes);
        await blobs.put(partKey(up.id, index, mine), bytes, { sha256: mine });
      }
      const digests = [...(JSON.parse(up.part_digests) as string[]), mine];
      // The part's digest and the file digest's state are recorded together, once: what is verified is what is
      // stored. Receiving a part keeps the upload open for the full period from its start.
      const [moved] = await db.batch([
        {
          // Only while the upload is open: a cancelled or expired one is never opened again by a late part (M20-04).
          sql: 'UPDATE file_upload SET received = ?, digest_state = ?, part_digests = ?, expires_at = ? WHERE id = ? AND received = ? AND expires_at > ?',
          params: [index + 1, JSON.stringify(saved), JSON.stringify(digests), new Date(Date.parse(up.created_at) + UPLOAD_DAYS * 86_400_000).toISOString(), up.id, index, now()],
        },
      ]);
      if (moved!.changes !== 1) {
        const now2 = await first<{ part_digests: string }>(db, 'SELECT part_digests FROM file_upload WHERE id = ?', [up.id]);
        // Another copy of this part arrived first; this copy's object goes unless it holds the same bytes.
        if (!now2 || (JSON.parse(now2.part_digests) as string[])[index] !== mine) await blobs.delete(partKey(up.id, index, mine));
        throw new FileError(409, 'out-of-order', 'Another copy of this part arrived first. Nothing needs doing.');
      }
      if (index < up.parts - 1) return { status: 'received', received: index + 1, parts: up.parts };
      return finish(auth, workspaceId, { ...up, received: up.parts }, saved, digests);
    },

    async cancel(auth, workspaceId, uploadId) {
      const s = await loadWorld(db, auth, workspaceId, now, { scope: { ids: [], works: [] } });
      const up = await first<{ id: string }>(db, 'SELECT id FROM file_upload WHERE id = ? AND workspace_id = ? AND member_id = ? AND expires_at > ?', [uploadId, workspaceId, s.memberId, now()]);
      if (!up) throw NOT_FOUND();
      // Its room is given back at once (M19-04).
      await dropUpload(up.id);
    },

    async versions(auth, workspaceId, workId, reads = false) {
      const { papers, usage: used } = await this.listed(auth, workspaceId, [workId], reads);
      return { versions: papers[0]!.versions, onlineOnly: papers[0]!.onlineOnly, aiRule: papers[0]!.aiRule, usage: used };
    },

    async listed(auth, workspaceId, workIds, reads = false) {
      const s = await loadWorld(db, auth, workspaceId, now, { files: true, reads, scope: await scopeFor(workspaceId, [...workIds]) });
      const me = s.world.members.find((m) => m.id === s.memberId)!;
      const objects = new Map((await db.all<{ sha256: string; size: number; parts: number; part_size: number }>(
        `SELECT sha256, size, parts, part_size FROM file_object WHERE workspace_id = ? AND sha256 IN
          (SELECT sha256 FROM file_version WHERE workspace_id = ? AND work_id IN (SELECT value FROM json_each(?)))`, [workspaceId, workspaceId, JSON.stringify(workIds)],
      )).map((o) => [o.sha256, o]));
      const papers = workIds.map((workId) => {
        // Told with each answer, so a computer that has not heard of the project's rule yet keeps nothing either (ADR 0024).
        const shown = visibleMemberships(s.world, me, workId).flatMap((m) => s.world.projects.find((p) => p.id === m.projectId) ?? []);
        const onlineOnly = shown.some((p) => p.onlineOnly);
        // With the paper's own state: a member's computer may not have heard yet that it is not public (review M33-01).
        const { status = 'unknown', statusConfirmed } = JSON.parse(s.records.get(workId)?.body ?? '{}') as Partial<Pick<Work, 'status' | 'statusConfirmed'>>;
        const aiRule = shown.length ? strictest([...shown.map((p) => p.aiPolicy), paperMode({ status, ...(statusConfirmed ? { statusConfirmed } : {}) })]) : 'disabled';
        const out: VersionView[] = [];
        // A deleted paper's files are not offered (M19-12).
        for (const v of s.records.get(workId)?.deleted ? [] : s.world.versions.filter((x) => x.workId === workId)) {
          if (!authorize(s.world, s.principal, 'download-file', { kind: 'version', id: v.id }).allow) continue;
          const object = objects.get(v.fileHash);
          if (!object) continue;
          out.push({
            id: v.id, workId: v.workId, sha256: v.fileHash, size: object.size, kind: v.kind, label: v.label, fileName: v.fileName, parts: object.parts, partSize: object.part_size,
            grants: visibleGrants(s.world, me, v).map((g) => ({
              id: g.id, projectId: g.projectId, approvedBy: g.approvedBy, approvedAt: g.approvedAt,
              canWithdraw: authorize(s.world, s.principal, 'withdraw-file-grant', { kind: 'grant', id: g.id }).allow,
              ...(g.reading === 'internal' ? { reading: 'internal' as const } : {}),
            })),
          });
        }
        return { workId, versions: out, onlineOnly, aiRule };
      });
      return { papers, usage: await usage(workspaceId) };
    },

    async download(auth, workspaceId, versionId, index, reads = false) {
      const row = await first<{ work_id: string }>(db, 'SELECT work_id FROM file_version WHERE workspace_id = ? AND id = ?', [workspaceId, versionId]);
      const s = await loadWorld(db, auth, workspaceId, now, { files: true, reads, scope: await scopeFor(workspaceId, row ? [row.work_id] : []) });
      const decision = authorize(s.world, s.principal, 'download-file', { kind: 'version', id: versionId });
      // A version the member may not open is not found: its existence is not revealed (TC-SHR-01). Nor is the file
      // of a deleted paper (M19-12).
      if (!decision.allow || !row || s.records.get(row.work_id)?.deleted) throw NOT_FOUND();
      const v = s.world.versions.find((x) => x.id === versionId)!;
      const object = await first<{ size: number; parts: number; upload_id: string; part_digests: string }>(
        db,
        'SELECT size, parts, upload_id, part_digests FROM file_object WHERE workspace_id = ? AND sha256 = ?',
        [workspaceId, v.fileHash],
      );
      if (!object) throw NOT_FOUND();
      if (!Number.isSafeInteger(index) || index < 0 || index >= object.parts) throw new FileError(400, 'invalid', `Parts are numbered 0 to ${object.parts - 1}. Ask for the file again.`);
      const digest = (JSON.parse(object.part_digests) as string[])[index]!;
      const damaged = () => db.run('UPDATE file_object SET damaged_at = ? WHERE workspace_id = ? AND sha256 = ? AND upload_id = ? AND damaged_at IS NULL', [now(), workspaceId, v.fileHash, object.upload_id]);
      // Checked against the part's digest as read: a damaged stored part is refused, never sent (BlobCorruptError).
      // A missing or damaged part marks the file, so whoever shares its bytes again repairs it (M19-03).
      let bytes: Uint8Array | ReadableStream<Uint8Array> | undefined;
      let bytesLength = 0;
      try {
        const key = partKey(object.upload_id, index, digest);
        if (blobs.getStream) {
          const o = await blobs.getStream(key, { sha256: digest });
          [bytes, bytesLength] = [o?.body, o?.size ?? 0];
        } else {
          bytes = (await blobs.get(key, { sha256: digest })) ?? undefined;
          bytesLength = bytes?.length ?? 0;
        }
      } catch (e) {
        if (e instanceof BlobCorruptError) await damaged();
        throw e;
      }
      if (!bytes) {
        await damaged();
        throw new FileError(503, 'damaged', 'This part of the file is missing on the server. Share the file again to repair it.');
      }
      // Who got which file is recorded with its first part, once a day for each person (REQ-ACL-08), with the projects
      // that gave it to them: others are not told that it is shared there too, and who reads it (review M30-04).
      if (index === 0) {
        const at = now();
        const me = s.world.members.find((m) => m.id === s.memberId)!;
        const through = [...new Set(visibleGrants(s.world, me, v).map((g) => g.projectId))].sort();
        await db.run(
          `INSERT INTO audit (at, workspace_id, actor, action, target, outcome) SELECT ?, ?, ?, 'open-file', ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM audit WHERE workspace_id = ? AND action = 'open-file' AND actor = ? AND target = ? AND outcome = ? AND at > ?)`,
          [at, workspaceId, s.memberId, versionId, ['ok', ...through].join(':'), workspaceId, s.memberId, versionId, ['ok', ...through].join(':'), new Date(Date.parse(at) - 86_400_000).toISOString()],
        );
      }
      return { bytes, bytesLength, sha256: v.fileHash, parts: object.parts, size: object.size };
    },

    async withdraw(auth, workspaceId, grantId) {
      // A suspended grant (the policy narrowed) can still be withdrawn by whoever could withdraw it.
      const row = await first<{ id: string; project_id: string; version_id: string; approved_by: string; work_id: string }>(
        db,
        `SELECT g.id, g.project_id, g.version_id, g.approved_by, v.work_id FROM file_grant g JOIN file_version v ON v.workspace_id = g.workspace_id AND v.id = g.version_id
         WHERE g.id = ? AND g.workspace_id = ? AND g.withdrawn_at IS NULL`,
        [grantId, workspaceId],
      );
      const s = await loadWorld(db, auth, workspaceId, now, { files: true, reads: true, scope: await scopeFor(workspaceId, row ? [row.work_id] : []) });
      if (!row) throw NOT_FOUND();
      if (!s.world.grants.some((g) => g.id === row.id)) {
        s.world.grants.push({ id: row.id, versionId: row.version_id, projectId: row.project_id, state: 'shared', rightsBasis: 'unknown', licence: '', approvedBy: row.approved_by, approvedAt: '', note: '' });
      }
      fail1(authorize(s.world, s.principal, 'withdraw-file-grant', { kind: 'grant', id: grantId }));
      const at = now();
      const [changed] = await db.batch([
        {
          sql: 'UPDATE file_grant SET withdrawn_at = ?, withdrawn_by = ? WHERE id = ? AND withdrawn_at IS NULL AND EXISTS (SELECT 1 FROM workspace WHERE id = ? AND policy_mark = ?)',
          params: [at, s.memberId, grantId, workspaceId, s.mark],
        },
        {
          sql: 'INSERT INTO audit (at, workspace_id, actor, action, target, outcome) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM file_grant WHERE id = ? AND withdrawn_by = ? AND withdrawn_at = ?)',
          params: [at, workspaceId, s.memberId, 'withdraw-file-grant', grantId, 'ok', grantId, s.memberId, at],
        },
      ]);
      if (changed!.changes !== 1) throw new FileError(409, 'changed', 'This grant or access in the workspace changed meanwhile. Try again.');
    },

    async cleanup() {
      // Expired uploads, and those of members no longer active (review M20-08). Each is closed, then its parts are
      // removed, then its row: a failure leaves the row to be found again (M19-12).
      const ended = await db.all<{ id: string }>(`SELECT id FROM file_upload WHERE expires_at <= ? OR NOT ${ACTIVE}`, [now()]);
      let removed = 0;
      for (const u of ended) {
        // Closed only if it is still over: a part that arrived since the list was read has extended it (review M21-09).
        const closed = await db.run(`UPDATE file_upload SET expires_at = ? WHERE id = ? AND (expires_at <= ? OR NOT ${ACTIVE})`, [CLOSED, u.id, now()]);
        if (closed.changes !== 1) continue;
        await removeClosed(u.id);
        removed++;
      }
      return removed;
    },

    async sweep() {
      // Parts that nothing names: of a request that ended between its publication and the removal of what it did not need,
      // and of files shared after the time a database was taken back to (review M45-07). An upload has its row before its
      // first part, so nothing under way is among them; they stay
      // for a month after they were stored. Once a day, not with each sharing: it looks at up to 2,000 objects (review M46-A02).
      const left = (await blobs.someOlder?.('u', Date.parse(now()) - LEFT_MS)) ?? [];
      if (left.length) {
        const idOf = (key: string) => key.split('/')[1]!;
        const nameless = new Set((await db.all<{ id: string }>(
          'SELECT value AS id FROM json_each(?) WHERE value NOT IN (SELECT upload_id FROM file_object) AND value NOT IN (SELECT id FROM file_upload)', [JSON.stringify([...new Set(left.map(idOf))])],
        )).map((r) => r.id));
        for (const key of left.filter((k) => nameless.has(idOf(k))).slice(0, LEFT_AT_ONCE)) await blobs.delete(key);
      }
    },
  };
}
