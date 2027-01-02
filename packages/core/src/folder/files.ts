import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isPack } from '@researchbase/domain/folder/state';
import { GROUP_SCOPE, keyOf, type Op, type Pack } from '@researchbase/domain/folder/types';
import type { FileAnswer, FileTransport } from '../service/groupFiles';
import type { FolderFs } from './folderFs';
import { FOLDER_FILE_MAX, pathOf } from './layout';

export { FOLDER_FILE_MAX };
import { FOLDER_FILE_POLICY, memberIdOf } from './link';
import { decideFileSharing, recordedStatus, type RightsOutcome } from '@researchbase/domain/sharing/rights';
import { internalReadingProjects, READING_GRANT, readingGrants, type ReadingGrant } from './projectRules';
import type { RightsBasis } from '@researchbase/domain/types';
import type { HeldKeys, ReplicaView } from './replica';
import { deriveKeys, headerOf, nameOf, open, seal } from './seal';
import { publish } from './write';

/**
 * Papers' files through the group folder (ADR 0062 §9 `files/`, §8.3, D-183). The workspace's file client (`GroupFiles`)
 * is unchanged; this answers its requests as a server's file routes would, from the folder:
 *
 * - **A version of a file is a record** of the group scope, kind `file-version`, carried like the link's records
 *   (`{ kind, project, body, at }`); the workspace never sees it as a record of its own. Its body names the paper, the
 *   plaintext's SHA-256, size, kind, label, file name, the sealed file's name, and the projects it is shared with
 *   (grants). Withdrawing a grant is an edit of that record; a version without grants is not listed.
 * - **The bytes** are sealed whole under the group scope's current epoch (kind `file`, padded to 64 KB, the plain header
 *   naming scope and epoch only, never the plaintext's digest) and written as `files/<2>/<name>.rbf`, named by the
 *   SHA-256 of the sealed bytes. The sharer's cache keeps them, so they are published again when missing.
 * - **Fetching** reads the sealed file from the cache or the folder, checks its name, opens it with the epoch key its
 *   header names and gives the part asked for only if the whole plaintext has the listed digest.
 * - **Limits:** a file is sealed in memory, so files up to 256 MB are shared this way. There is no quota: the provider's.
 *   A removed person keeps the keys of the epochs they held, and so the files sealed under them (§10).
 */

export const FILE_KIND = 'file-version';
const BASES: readonly RightsBasis[] = ['open-licence', 'author-permission', 'own-work', 'institutional-licence', 'publisher-restricted', 'unknown'];
/** Parts a file is sent and fetched in (the client's unit of progress and of resuming). */
const PART = 8 * 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const SHA = /^[0-9a-f]{64}$/;
const BLOB = /^[a-z2-7]{52}$/;
const UPLOAD = /^[0-9a-f]{32}$/;

export interface FilesPorts {
  workspaceId: string;
  /** This device in the folder group. */
  device: string;
  view(): Promise<ReplicaView>;
  keys(): Promise<HeldKeys>;
  /** Writes one pack of these operations in a scope (the group's by default), in the group's queue; its id. Throws a `GroupError` when it cannot. */
  write(ops: Op[], scope?: string): Promise<string>;
  cache: FolderFs;
  folder: FolderFs;
  /** A folder of this computer's data folder for files being sent. */
  uploads: string;
  /** A sealed file the folder refused now: it joins the outbox, which every look writes again and tells of (R6-4-02). */
  unsent?: (place: 'files', name: string) => void;
  now?: () => string;
}

/** An ordinary grant, in the version's record, as ResearchBase 1.0.0-rc.6 writes it. */
interface Grant { id: string; projectId: string; by: string; at: string }
/**
 * A grant that holds now: an ordinary one, or one for internal reading (its own record, `projectRules.ts`) while its
 * project's option is on (D-235, ADR 0063 §3).
 */
type LiveGrant = Grant & { reading?: 'internal' };
interface VersionBody {
  workId: string; versionId: string; sha256: string; size: number; kind: 'pdf' | 'supplement'; label: string; fileName: string; blob: string; grants: Grant[];
}
interface Upload {
  workId: string; versionId: string; projectId: string; sha256: string; size: number; kind: 'pdf' | 'supplement'; label: string; fileName: string; parts: number;
  /** What the grant records (D-235); absent in an upload begun by an earlier version. */
  basis?: RightsBasis; licence?: string; reading?: 'internal';
  /** What was asked, decided again at the last part as a server does (R7-2-09); absent in an upload begun before it. */
  ask?: ShareAsk;
}

/** The sharer's part of a request to share: why it may be passed on, and their confirmations. */
interface ShareAsk { rights: { basis: RightsBasis; licence: string; unpublished: boolean; institutionApproved: boolean }; confirmed: boolean; internalReading: boolean; publicChecked: boolean }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const json = (status: number, body: Record<string, unknown> | null): FileAnswer => ({ status, json: body, bytes: new Uint8Array(0) });
const refused = (status: number, message: string, code = 'refused') => json(status, { code, message });

function readGrant(v: unknown): Grant | null {
  if (!isObject(v) || !ID.test(String(v.id)) || !ID.test(String(v.projectId)) || typeof v.by !== 'string' || typeof v.at !== 'string') return null;
  return { id: String(v.id), projectId: String(v.projectId), by: v.by, at: v.at };
}

/** A version's body as another member wrote it: whole and well-formed, or nothing. */
function readBody(v: unknown): VersionBody | null {
  if (!isObject(v) || !ID.test(String(v.workId)) || !ID.test(String(v.versionId)) || !SHA.test(String(v.sha256)) || !BLOB.test(String(v.blob))) return null;
  if (!Number.isSafeInteger(v.size) || (v.size as number) <= 0 || (v.size as number) > FOLDER_FILE_MAX || (v.kind !== 'pdf' && v.kind !== 'supplement') || !Array.isArray(v.grants)) return null;
  const grants = (v.grants as unknown[]).map(readGrant);
  if (grants.some((g) => !g)) return null;
  return { workId: String(v.workId), versionId: String(v.versionId), sha256: String(v.sha256), size: v.size as number, kind: v.kind, label: text(v.label, 200), fileName: text(v.fileName, 255), blob: String(v.blob), grants: grants as Grant[] };
}

/** A version's record in one scope: the group's, or a restricted project's, whose files are sealed under its own key (§6.2). */
interface Held { id: string; scope: string; body: VersionBody; heads: string[] }
/**
 * A version as this computer sees it: its record in each scope it reads, the ordinary grants of all of them together,
 * and its grants for internal reading, each in the scope of one of those records, whether they hold now or not.
 */
interface Version { body: VersionBody; held: Held[]; internal: ReadingGrant[] }

const readingOf = (u: { reading?: 'internal' }): 'normal' | 'internal' => (u.reading === 'internal' ? 'internal' : 'normal');

export class FolderFiles implements FileTransport {
  /** The last file opened, whole: a fetch asks for its parts one after another. */
  private opened: { blob: string; plaintext: Uint8Array } | null = null;

  constructor(private readonly p: FilesPorts) {
    fs.mkdirSync(p.uploads, { recursive: true });
  }

  async send(method: 'GET' | 'POST' | 'PUT' | 'DELETE', at: string, body?: { json: unknown } | { bytes: Uint8Array }): Promise<FileAnswer> {
    const base = `/v1/workspaces/${encodeURIComponent(this.p.workspaceId)}`;
    if (!at.startsWith(`${base}/`)) return refused(404, 'This is not this group. Open the group again from Groups.', 'not-found');
    // What a server is told of the client (`?reading=internal`): this folder's own rules decide instead.
    const rest = at.slice(base.length).replace(/\?reading=internal$/, '');
    const v = await this.p.view();
    if (v.standing.kind !== 'ready' || !v.state) return refused(503, 'The group folder is not readable yet. Wait until its files have arrived on this computer, then try again.');
    const me = v.state.charter.devices.get(this.p.device);
    if (!me || me.state !== 'active') return refused(403, 'This computer is no longer in the group, so its files cannot be shared or opened here.');
    const m = (re: RegExp) => re.exec(rest);
    let x: RegExpExecArray | null;
    if (method === 'GET' && (x = m(/^\/works\/([^/]+)\/versions$/))) return json(200, { ...this.paper(v, decodeURIComponent(x[1]!)), usage: this.usage(v) });
    if (method === 'POST' && rest === '/versions') return this.papers(v, body);
    if (method === 'POST' && rest === '/files') return this.begin(v, body);
    if (method === 'PUT' && (x = m(/^\/uploads\/([0-9a-f]{32})\/parts\/(\d+)$/))) return this.part(v, x[1]!, Number(x[2]), body);
    if (method === 'DELETE' && (x = m(/^\/uploads\/([0-9a-f]{32})$/))) { this.forget(x[1]!); return json(204, null); }
    if (method === 'POST' && (x = m(/^\/grants\/([^/]+)\/withdraw$/))) return this.withdraw(v, decodeURIComponent(x[1]!));
    if (method === 'GET' && (x = m(/^\/versions\/([^/]+)\/parts\/(\d+)$/))) return this.fetchPart(v, decodeURIComponent(x[1]!), Number(x[2]));
    return refused(404, 'This is not something a group folder answers. Update ResearchBase on every computer of the group.', 'not-found');
  }

  // ------------------------------------------------------------------ reading the records

  /**
   * What is read of one view, once (R7-2-05): a listing asked the projects with internal reading, and the map of every
   * operation, for each version again. A view is built anew for each request and after each write, so nothing here
   * outlives what it was read from.
   */
  private readonly perView = new WeakMap<ReplicaView, { ops?: Map<string, { op: Op; pack: Pack }>; readingOn?: Set<string>; versions?: Map<string, Version> }>();
  private once(v: ReplicaView) {
    let m = this.perView.get(v);
    if (!m) this.perView.set(v, m = {});
    return m;
  }

  private ops(v: ReplicaView): Map<string, { op: Op; pack: Pack }> {
    const m = this.once(v);
    if (m.ops) return m.ops;
    const valid = v.state!.validPacks;
    const out = new Map<string, { op: Op; pack: Pack }>();
    for (const raw of v.packs) {
      if (!isPack(raw) || !valid.has(raw.id)) continue;
      raw.ops.forEach((op, i) => out.set(`${raw.id}:${i}`, { op, pack: raw }));
    }
    return (m.ops = out);
  }

  /** The projects whose Internal Research Group Reading is on, as this view shows them. */
  private readingOn(v: ReplicaView): Set<string> {
    const m = this.once(v);
    return (m.readingOn ??= internalReadingProjects(v, this.ops(v)));
  }

  /** The scopes this computer reads now: the group's, and each restricted project it is in. */
  private readable(v: ReplicaView): Set<string> {
    const out = new Set([GROUP_SCOPE]);
    for (const [scope, readers] of v.state!.charter.readers) if (v.state!.charter.projects.has(scope) && readers.has(this.p.device)) out.add(scope);
    return out;
  }

  /** Where a file shared in a project lives: a restricted project's own scope, else the group's; false for a restricted project this computer is not in. */
  private scopeFor(v: ReplicaView, projectId: string): string | false {
    if (!v.state!.charter.projects.has(projectId)) return GROUP_SCOPE;
    return this.readable(v).has(projectId) ? projectId : false;
  }

  /** Every version of a file the records of the scopes this computer reads hold, by version id; what is malformed or deleted is not one. */
  private versions(v: ReplicaView): Map<string, Version> {
    const m = this.once(v);
    return (m.versions ??= this.readVersions(v));
  }
  private readVersions(v: ReplicaView): Map<string, Version> {
    const ops = this.ops(v);
    const reads = this.readable(v);
    const found = new Map<string, Held[]>();
    for (const [key, r] of [...v.state!.records].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const cut = key.indexOf('/');
      const scope = key.slice(0, cut);
      if (!reads.has(scope) || r.shown.deleted) continue;
      const b = ops.get(r.shown.op)?.op.body;
      if (!isObject(b) || b.kind !== FILE_KIND) continue;
      let body = readBody(b.body);
      if (!body || key !== `${scope}/file-${body.versionId}`) continue;
      // A restricted project's record speaks for that project alone; one of the group's for no restricted project, since
      // anyone who writes may write there (R6-3-03): such a grant is dropped.
      if (scope !== GROUP_SCOPE && body.grants.some((g) => g.projectId !== scope)) continue;
      const grants = scope === GROUP_SCOPE ? body.grants.filter((g) => !v.state!.charter.projects.has(g.projectId)) : body.grants;
      if (scope === GROUP_SCOPE && grants.length !== body.grants.length) {
        if (!grants.length) continue;
        body = { ...body, grants };
      }
      const held: Held = { id: key.slice(cut + 1), scope, body, heads: [...r.heads] };
      found.set(body.versionId, [...(found.get(body.versionId) ?? []), held]);
    }
    // The same version is one file, whatever the order of scopes (R6-3b-07): each scope holds at most one record of a
    // version, so records that name other bytes or another paper are in different scopes. A restricted project's record
    // is that project's: one of the group's scope that disagrees with it is someone's copy, and is not counted. Two
    // restricted projects that disagree say nothing about which is the copy: the version is listed in neither.
    const out = new Map<string, Version>();
    // The bytes, the paper, their size and kind must agree; the sealed file (`blob`) differs by scope, each copy sealed
    // under its own scope's key, and fetching tries each (`anyPlaintext`). Label and file name are shown from the first
    // agreeing copy by scope (R6-3c-06).
    const same = (a: Held, b: Held) => a.body.sha256 === b.body.sha256 && a.body.workId === b.body.workId && a.body.size === b.body.size && a.body.kind === b.body.kind;
    for (const [versionId, all] of found) {
      const projects = all.filter((h) => h.scope !== GROUP_SCOPE);
      if (projects.some((h) => !same(h, projects[0]!))) continue;
      const kept = projects.length ? all.filter((h) => same(h, projects[0]!)) : all;
      out.set(versionId, { body: { ...kept[0]!.body, grants: kept.flatMap((h) => h.body.grants) }, held: kept, internal: [] });
    }
    // A grant for internal reading counts where the version's record is, in the same scope, for the same paper.
    for (const g of readingGrants(v, ops, reads)) {
      const x = out.get(g.versionId);
      if (x && x.body.workId === g.workId && x.held.some((h) => h.scope === g.scope)) x.internal.push(g);
    }
    return out;
  }

  /** The projects of the group (§1.3): `project` records of the group scope, and the restricted projects this computer is in. */
  private projects(v: ReplicaView): Set<string> {
    const ops = this.ops(v);
    const out = new Set<string>();
    for (const [key, r] of v.state!.records) {
      if (!key.startsWith(`${GROUP_SCOPE}/`) || r.shown.deleted) continue;
      const b = ops.get(r.shown.op)?.op.body;
      if (isObject(b) && b.kind === 'project') out.add(key.slice(GROUP_SCOPE.length + 1));
    }
    for (const s of this.readable(v)) if (s !== GROUP_SCOPE) out.add(s);
    return out;
  }

  /**
   * The grants of a version that hold now: the ordinary ones, and those for internal reading whose project's option is on
   * (D-235, ADR 0063 §3). Those are suspended, not removed, while it is off: their records stay, and they hold again
   * when it is on.
   */
  private live(v: ReplicaView, h: Version, scope?: string): LiveGrant[] {
    const ordinary = scope === undefined ? h.body.grants : h.held.filter((x) => x.scope === scope).flatMap((x) => x.body.grants);
    const internal = h.internal.filter((g) => scope === undefined || g.scope === scope);
    if (!internal.length) return ordinary;
    const on = this.readingOn(v);
    return [...ordinary, ...internal.filter((g) => on.has(g.projectId)).map((g): LiveGrant => ({ id: g.id, projectId: g.projectId, by: g.by, at: g.at, reading: 'internal' }))];
  }

  /** A paper's details as the group's record of it shows them in a scope this computer reads; undefined when none does. */
  private work(v: ReplicaView, workId: string): unknown {
    const ops = this.ops(v);
    for (const scope of this.readable(v)) {
      const r = v.state!.records.get(`${scope}/${workId}`);
      const b = r && !r.shown.deleted ? ops.get(r.shown.op)?.op.body : undefined;
      if (isObject(b) && b.kind === 'work') return b.body;
    }
    return undefined;
  }

  private mine(v: ReplicaView): { person: string; manages: boolean } {
    const device = v.state!.charter.devices.get(this.p.device)!;
    const person = device.personKey;
    // People are listed by their shown id (`device.person`), not by their stable key.
    const p = v.state!.charter.persons.get(device.person);
    return { person, manages: !!p && (p.owner || p.admin) };
  }

  private shown(v: ReplicaView, h: Version): Record<string, unknown> {
    const me = this.mine(v);
    return {
      id: h.body.versionId, workId: h.body.workId, sha256: h.body.sha256, size: h.body.size, partSize: PART, parts: Math.ceil(h.body.size / PART),
      kind: h.body.kind, label: h.body.label, fileName: h.body.fileName,
      grants: this.live(v, h).map((g) => ({ id: g.id, projectId: g.projectId, approvedBy: memberIdOf(g.by), approvedAt: g.at, canWithdraw: me.manages || g.by === me.person, ...(g.reading ? { reading: g.reading } : {}) })),
    };
  }

  private paper(v: ReplicaView, workId: string): Record<string, unknown> {
    const listed = [...this.versions(v).values()].filter((h) => h.body.workId === workId && this.live(v, h).length > 0);
    // No project rule travels through a folder yet: files may be kept offline, and AI is not used on them (§8.3).
    return { workId, versions: listed.map((h) => this.shown(v, h)), onlineOnly: false, aiRule: 'disabled' };
  }

  private usage(v: ReplicaView): Record<string, unknown> {
    const listed = [...this.versions(v).values()].filter((h) => this.live(v, h).length > 0);
    return { usedBytes: listed.reduce((n, h) => n + h.body.size, 0), reservedBytes: 0, quotaBytes: 0, warning: false };
  }

  private papers(v: ReplicaView, body: unknown): FileAnswer {
    const ids = isObject(body) && 'json' in body && isObject(body.json) ? body.json.workIds : null;
    if (!Array.isArray(ids) || ids.length > 200 || !ids.every((x) => typeof x === 'string' && ID.test(x))) return refused(400, 'The papers asked about were not understood. Try again.', 'invalid');
    return json(200, { papers: (ids as string[]).map((id) => this.paper(v, id)) });
  }

  // ------------------------------------------------------------------ sharing

  private uploadPaths(id: string) {
    return { meta: path.join(this.p.uploads, `${id}.json`), data: path.join(this.p.uploads, `${id}.part`) };
  }

  private forget(id: string): void {
    const at = this.uploadPaths(id);
    for (const f of [at.meta, at.data]) fs.rmSync(f, { force: true });
  }

  private async begin(v: ReplicaView, body: unknown): Promise<FileAnswer> {
    const j = isObject(body) && 'json' in body && isObject(body.json) ? body.json : null;
    if (!j || !ID.test(String(j.workId)) || !ID.test(String(j.versionId)) || !ID.test(String(j.projectId)) || !SHA.test(String(j.sha256)) || !Number.isSafeInteger(j.size) || (j.kind !== 'pdf' && j.kind !== 'supplement')) {
      return refused(400, 'The file to share was not understood. Choose it again.', 'invalid');
    }
    const size = j.size as number;
    if (size <= 0 || size > FOLDER_FILE_MAX) return refused(413, `Files up to ${FOLDER_FILE_MAX / 2 ** 20} MB can be shared through a group folder. Share a smaller file, or put this one in the folder yourself.`);
    if (!this.projects(v).has(String(j.projectId))) return refused(404, 'This project is not in the group (any more). Exchange with the group, then choose the project again.', 'not-found');
    const u: Upload = {
      workId: String(j.workId), versionId: String(j.versionId), projectId: String(j.projectId), sha256: String(j.sha256), size, kind: j.kind,
      label: text(j.label, 200), fileName: text(j.fileName, 255) || 'file', parts: Math.ceil(size / PART),
    };
    const scope = this.scopeFor(v, u.projectId);
    if (scope === false) return refused(403, 'You are not in this project (any more), so files cannot be shared in it from this computer.');
    // The rights rule, as a server applies it: the person's basis, unpublished work's approval and their confirmation.
    const rights = isObject(j.rights) ? j.rights : null;
    if (!rights || !BASES.includes(rights.basis as RightsBasis)) return refused(400, 'Why the file may be passed on was not understood. Choose it again.', 'invalid');
    const ask: ShareAsk = {
      rights: { basis: rights.basis as RightsBasis, licence: text(rights.licence, 200), unpublished: rights.unpublished === true, institutionApproved: rights.institutionApproved === true },
      confirmed: j.confirmed === true, internalReading: j.internalReading === true, publicChecked: j.publicChecked === true,
    };
    const outcome = this.decide(v, u, scope, ask);
    if (outcome.share !== 'file') return json(200, { status: 'not-shared', outcome });
    Object.assign(u, { basis: ask.rights.basis, licence: ask.rights.licence.trim(), ask }, outcome.reading === 'internal' ? { reading: 'internal' as const } : {});
    const known = this.versions(v).get(u.versionId);
    if (known) {
      if (known.body.sha256 !== u.sha256 || known.body.workId !== u.workId) return refused(409, 'Another file was shared under this version. Look at the paper\u2019s files again, then share it once more.');
      // A grant that holds is only answered, with its own reading, which may not be the one asked for (R7-2-02).
      const holds = this.live(v, known).find((g) => g.projectId === u.projectId);
      if (holds) return json(200, { status: 'published', reading: holds.reading === 'internal' ? 'internal' : 'normal' });
      const there = known.held.find((h) => h.scope === scope);
      if (there) {
        await this.grantIn(v, known, there, u);
        return json(200, { status: 'published', reading: readingOf(u) });
      }
      // Held in another scope: sealed again under this one's key, from the bytes this computer can open.
      const plaintext = await this.anyPlaintext(v, known);
      if (typeof plaintext !== 'string') {
        const blob = await this.sealAndPublish(v, plaintext, scope);
        await this.newVersion(v, { ...known.held[0]!.body, blob }, scope, u);
        return json(200, { status: 'published', reading: readingOf(u) });
      }
    }
    // One begun before, of the same version and file, goes on where it stopped.
    for (const n of fs.readdirSync(this.p.uploads)) {
      const id = n.replace(/\.json$/, '');
      if (!UPLOAD.test(id) || !n.endsWith('.json')) continue;
      const was = readUpload(this.uploadPaths(id).meta);
      if (was && was.versionId === u.versionId && was.sha256 === u.sha256 && was.size === u.size) {
        // Its bytes are these; its project, basis and reading are this request's, not the first one's (R7-2-02).
        fs.writeFileSync(this.uploadPaths(id).meta, JSON.stringify({ ...u, parts: was.parts }));
        const have = fs.existsSync(this.uploadPaths(id).data) ? fs.statSync(this.uploadPaths(id).data).size : 0;
        return json(200, { status: 'upload', uploadId: id, partSize: PART, parts: was.parts, received: Math.min(Math.floor(have / PART), was.parts) });
      }
    }
    const id = randomBytes(16).toString('hex');
    const at = this.uploadPaths(id);
    fs.writeFileSync(at.data, new Uint8Array(0));
    fs.writeFileSync(at.meta, JSON.stringify(u));
    return json(200, { status: 'upload', uploadId: id, partSize: PART, parts: u.parts, received: 0 });
  }

  /** The rights rule for a request, as the view shows the project and the paper now. */
  private decide(v: ReplicaView, u: Upload, scope: string, ask: ShareAsk): RightsOutcome {
    return decideFileSharing({
      basis: ask.rights.basis, licence: ask.rights.licence, audience: scope === GROUP_SCOPE ? 'group' : 'selected',
      unpublished: ask.rights.unpublished, institutionApprovedExternalStore: ask.rights.institutionApproved,
      projectPolicy: FOLDER_FILE_POLICY, uploaderConfirmed: ask.confirmed, store: 'folder',
      internalReading: {
        projectAllows: this.readingOn(v).has(u.projectId), confirmed: ask.internalReading, publicChecked: ask.publicChecked,
        // The paper's status as the group's record of it says, not as the sharer does (R7-1-05).
        status: recordedStatus(this.work(v, u.workId)),
      },
    });
  }

  private grant(v: ReplicaView, projectId: string): Grant {
    return { id: `grant-${randomBytes(12).toString('hex')}`, projectId, by: this.mine(v).person, at: (this.p.now ?? (() => new Date().toISOString()))() };
  }

  /**
   * Shares a version held in this scope with the upload's project: an ordinary grant in the version's record, where a
   * grant of that project is decided anew as a server does (M19-05); or a grant for internal reading, a record of its
   * own, replacing this person's own suspended ones of that version and project (D-235).
   */
  private async grantIn(v: ReplicaView, known: Version, held: Held, u: Upload): Promise<void> {
    if (u.reading !== 'internal') {
      await this.writeVersion(held, { ...held.body, grants: [...held.body.grants.filter((g) => g.projectId !== u.projectId), this.grant(v, u.projectId)] });
      return;
    }
    const me = this.mine(v).person;
    const before = known.internal.filter((g) => g.scope === held.scope && g.projectId === u.projectId && g.by === me);
    const at = (this.p.now ?? (() => new Date().toISOString()))();
    const id = `grant-${randomBytes(12).toString('hex')}`;
    const body = { workId: u.workId, versionId: u.versionId, projectId: u.projectId, basis: u.basis!, licence: u.licence ?? '', by: me, at };
    await this.p.write([
      ...before.map((g): Op => ({ record: g.id, deleted: true, replaces: g.heads })),
      { record: id, body: { kind: READING_GRANT, project: held.scope === GROUP_SCOPE ? null : held.scope, body, at } },
    ], held.scope);
  }

  /** A new record of a version in a scope, shared with the upload's project. */
  private async newVersion(v: ReplicaView, body: Omit<VersionBody, 'grants'>, scope: string, u: Upload): Promise<void> {
    const internal = u.reading === 'internal';
    await this.writeVersion(null, { ...body, grants: internal ? [] : [this.grant(v, u.projectId)] }, scope);
    if (!internal) return;
    const after = await this.p.view();
    const x = this.versions(after).get(body.versionId);
    const held = x?.held.find((h) => h.scope === scope);
    if (!x || !held) throw new Error('The file’s record did not arrive on this computer. Share it again.');
    await this.grantIn(after, x, held, u);
  }

  private async part(_v: ReplicaView, id: string, n: number, body: unknown): Promise<FileAnswer> {
    const at = this.uploadPaths(id);
    const u = readUpload(at.meta);
    if (!u || !fs.existsSync(at.data)) return refused(404, 'This sending was given up. Share the file again.', 'not-found');
    const bytes = isObject(body) && 'bytes' in body && body.bytes instanceof Uint8Array ? body.bytes : null;
    const have = fs.statSync(at.data).size;
    const expected = n < u.parts - 1 ? PART : u.size - PART * (u.parts - 1);
    if (!bytes || !Number.isSafeInteger(n) || n < 0 || n >= u.parts || bytes.length !== expected) return refused(400, 'A part of the file was not understood. Share the file again.', 'invalid');
    // A part sent again (an answer lost) replaces nothing: what was received stays.
    if (n * PART === have) fs.appendFileSync(at.data, bytes);
    else if (n * PART > have) return refused(409, 'A part of the file is missing. Share the file again; what arrived is kept.');
    if (n + 1 < u.parts) return json(200, { status: 'received', received: n + 1 });
    const plaintext = new Uint8Array(fs.readFileSync(at.data));
    if (plaintext.length !== u.size || createHash('sha256').update(plaintext).digest('hex') !== u.sha256) {
      this.forget(id);
      return refused(422, 'The file changed while it was being sent. Share it again.', 'damaged');
    }
    const after = await this.p.view();
    const scope = this.scopeFor(after, u.projectId);
    if (scope === false) {
      this.forget(id);
      return refused(403, 'You are not in this project (any more), so files cannot be shared in it from this computer.');
    }
    // Decided again at the last part, as a server does (R7-2-09): the option, the paper's status or the project may
    // have changed meanwhile. An upload begun before it carries no request: only the option is decided again.
    if (u.ask) {
      const now = this.decide(after, u, scope, u.ask);
      if (now.share !== 'file') {
        this.forget(id);
        return refused(403, `It was not shared: ${now.explanation}`, 'not-shared');
      }
      if (now.reading === 'internal') u.reading = 'internal';
      else delete u.reading;
    } else if (u.reading === 'internal' && !this.readingOn(after).has(u.projectId)) {
      this.forget(id);
      return refused(403, 'The project’s administrator turned Internal Research Group Reading off while the file was being sent, so it was not shared.', 'not-shared');
    }
    const blob = await this.sealAndPublish(after, plaintext, scope);
    // Another computer may have shared the same version meanwhile.
    const known = this.versions(after).get(u.versionId);
    const held = known?.held.find((h) => h.scope === scope);
    let reading = readingOf(u);
    if (known && held) {
      const holds = this.live(after, known, scope).find((x) => x.projectId === u.projectId);
      if (holds) reading = holds.reading === 'internal' ? 'internal' : 'normal';
      else await this.grantIn(after, known, held, u);
    } else await this.newVersion(after, { workId: u.workId, versionId: u.versionId, sha256: u.sha256, size: u.size, kind: u.kind, label: u.label, fileName: u.fileName, blob }, scope, u);
    this.forget(id);
    return json(200, { status: 'published', reading });
  }

  /** Seals under a scope's current epoch, keeps in the cache and writes to the folder: the sealed file's name. */
  private async sealAndPublish(v: ReplicaView, plaintext: Uint8Array, scope: string): Promise<string> {
    const keys = await this.p.keys();
    const current = v.state!.charter.epochs.get(scope)?.current ?? [];
    const epoch = [...current].sort().find((e) => keys.epochs.has(keyOf(scope, e)));
    if (!epoch) throw new Error('This computer holds no current key of the group or project yet. Exchange with the group, then share the file again.');
    const sealed = seal(deriveKeys(keys.epochs.get(keyOf(scope, epoch))!), 'file', { epoch, scope }, plaintext);
    const out = await publish(this.p.cache, this.p.folder, 'files', sealed);
    if (out.folder !== 'written' && out.folder !== 'present') this.p.unsent?.('files', out.name);
    return out.name;
  }

  /** Writes a version's record: an edit of the one held, in its scope, or a new one in the scope given. */
  private async writeVersion(held: Held | null, body: VersionBody, scope: string = GROUP_SCOPE): Promise<void> {
    const at = (this.p.now ?? (() => new Date().toISOString()))();
    const where = held?.scope ?? scope;
    await this.p.write([{ record: `file-${body.versionId}`, body: { kind: FILE_KIND, project: where === GROUP_SCOPE ? null : where, body, at }, ...(held ? { replaces: held.heads } : {}) }], where);
  }

  private async withdraw(v: ReplicaView, grantId: string): Promise<FileAnswer> {
    const all = [...this.versions(v).values()];
    const held = all.flatMap((x) => x.held).find((h) => h.body.grants.some((g) => g.id === grantId));
    const internal = all.flatMap((x) => x.internal).find((g) => g.id === grantId);
    if (!held && !internal) return refused(404, 'This file is no longer shared there. Look at the paper\u2019s files again.', 'not-found');
    const by = held ? held.body.grants.find((x) => x.id === grantId)!.by : internal!.by;
    const me = this.mine(v);
    if (!me.manages && by !== me.person) return refused(403, 'Only the person who shared this file, or an owner or administrator of the group, can withdraw it.');
    if (held) await this.writeVersion(held, { ...held.body, grants: held.body.grants.filter((x) => x.id !== grantId) });
    else await this.p.write([{ record: internal!.id, deleted: true, replaces: internal!.heads }], internal!.scope);
    return json(204, null);
  }

  // ------------------------------------------------------------------ fetching

  private async fetchPart(v: ReplicaView, versionId: string, n: number): Promise<FileAnswer> {
    const held = this.versions(v).get(versionId);
    if (!held || this.live(v, held).length === 0) return refused(404, 'This file is no longer shared with the group. Look at the paper\u2019s files again.', 'not-found');
    const parts = Math.ceil(held.body.size / PART);
    if (!Number.isSafeInteger(n) || n < 0 || n >= parts) return refused(400, 'This part of the file does not exist. Open the file again.', 'invalid');
    const plaintext = await this.anyPlaintext(v, held);
    if (plaintext === 'missing') return refused(404, 'The file has not arrived in the group folder on this computer yet. Wait until the folder is up to date, then open it again.', 'not-found');
    // Its key not held here yet (R6-4-18): it comes with the group's next keys, not from the person who shared it.
    if (plaintext === 'no-key') return refused(404, 'This computer does not hold the key of this file yet: it comes from another computer of the group at its next exchange. Wait, then open it again.', 'not-found');
    if (plaintext === 'damaged') return refused(422, 'The file in the group folder is not the one that was shared. Ask the person who shared it to share it again.', 'damaged');
    return { status: 200, json: null, bytes: plaintext.subarray(n * PART, Math.min(held.body.size, (n + 1) * PART)) };
  }

  /** The whole file from the first of its records that gives it (each scope's is sealed under that scope's key). */
  private async anyPlaintext(v: ReplicaView, x: Version): Promise<Uint8Array | 'missing' | 'no-key' | 'damaged'> {
    let worst: 'missing' | 'no-key' | 'damaged' = 'missing';
    const rank = { missing: 0, 'no-key': 1, damaged: 2 } as const;
    for (const h of x.held) {
      if (!this.live(v, x, h.scope).length) continue;
      const got = await this.plaintext(h.body, h.scope);
      if (typeof got !== 'string') return got;
      if (rank[got] > rank[worst]) worst = got;
    }
    return worst;
  }

  /** The whole file, checked: its sealed bytes give their name, open under the epoch of its scope they name, and have the listed digest. */
  private async plaintext(b: VersionBody, scope: string): Promise<Uint8Array | 'missing' | 'no-key' | 'damaged'> {
    if (this.opened?.blob === b.blob) return this.opened.plaintext;
    const rel = pathOf('files', b.blob);
    let sealed: Uint8Array | null = null;
    for (const from of [this.p.cache, this.p.folder]) {
      try {
        const bytes = await from.read(rel);
        if (nameOf(bytes) === b.blob) { sealed = bytes; break; }
      } catch {
        // Not there, or not yet: the other place, then the person is told.
      }
    }
    // Under its own name the bytes are what was published; one that does not open as listed was published wrong.
    if (!sealed) return 'missing';
    const h = headerOf(sealed);
    const header = h?.header;
    if (!h || h.kind !== 'file' || !isObject(header) || header.scope !== scope || typeof header.epoch !== 'string') return 'damaged';
    const key = (await this.p.keys()).epochs.get(keyOf(scope, header.epoch));
    if (!key) return 'no-key';
    const opened = open(deriveKeys(key), sealed);
    if (!opened || opened.plaintext.length !== b.size || createHash('sha256').update(opened.plaintext).digest('hex') !== b.sha256) return 'damaged';
    this.opened = { blob: b.blob, plaintext: opened.plaintext };
    return opened.plaintext;
  }
}

function readUpload(file: string): Upload | null {
  try {
    const u = JSON.parse(fs.readFileSync(file, 'utf8')) as Upload;
    // A request that is not whole is not decided on: the sending is given up (R7-2-09).
    if (u.ask !== undefined && !(isObject(u.ask) && isObject(u.ask.rights) && BASES.includes(u.ask.rights.basis) && typeof u.ask.rights.licence === 'string')) return null;
    return typeof u.versionId === 'string' && typeof u.sha256 === 'string' && Number.isSafeInteger(u.size) && Number.isSafeInteger(u.parts) ? u : null;
  } catch {
    return null;
  }
}
