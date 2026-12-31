import { isSharedIdea } from '@researchbase/domain/groupShared';
import { IDEA_FIELDS } from '@researchbase/domain/ideas/idea';
import { createHash, webcrypto } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readInvitationInput } from '@researchbase/domain/policy/membership';
import type { GroupAdminChange, GroupAdminView } from '@researchbase/domain/groupAdmin';
import type { GroupAuditView } from '@researchbase/domain/groupAudit';
import { KEEP_DEFAULTS, type KeepDefaults, type KeepScope, type KeepSetting } from '@researchbase/domain/groupKeeping';
import { readDirectory, type GroupDirectory, type GroupKeepView, type GroupLibraryView, type GroupPaper, type KeepSpace, type PaperKeep } from '@researchbase/domain/groupLibrary';
import type { SharedScope } from '@researchbase/domain/groupShared';
import { removalSignIn, BOTH_KEPT_FIELDS } from '@researchbase/domain/groups';
import type { EndedAccess, GroupComputers, GroupCopies, GroupDecision, GroupIssues, RestoredServer } from '@researchbase/domain/groups';
import type { GroupFilesView } from '@researchbase/domain/groupFiles';
import type { PageTextMap } from '@researchbase/domain/pdftext';
import type { AiPrivacyMode, Id, Role, Work } from '@researchbase/domain/types';
import { canonical, type FieldConflict } from '@researchbase/domain/sync/merge';
import { applyScope, applySignal, INITIAL_ACCESS, offlineAccess, OFFLINE_DAYS, signalFromAnswer, verifyScope, type AccessState, type TransientSignal, type VerifiedRevocation, type VerifySignature } from '@researchbase/domain/sync/revocation';
import { migrate, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { openDatabase, transaction, type Db } from '../db/sqlite';
import { FileRouteError, fileRoute, fileTransport } from '../net/fileRoute';
import { gatewayTransport, SMALL_ANSWER, syncRoute, type SyncReply, type SyncTransport } from '../net/syncRoute';
import { FileStore } from '../store/files';
import { RecordStore } from '../store/records';
import { SyncStore, type SyncCounts } from '../store/syncStore';
import { AdminAnswerError, changeAdmin, invite, readAdmin, readAudit, type Ask } from './groupAdmin';
import { GroupFileError, GroupFiles, type FileTransport } from './groupFiles';
import { GroupKeeping, InUse } from './groupKeeping';
import { disputed, GroupLibrary, GroupLibraryError } from './groupLibrary';
import { GroupShared } from './groupShared';
import { ServerSession, type SecretStore } from './serverSession';
import { signIn, SignInError, type GatewayFor, type SignInProvider } from './signIn';
import { keySignIn, type DeviceKeyHost, type KeyReason, type KeyTokens } from './keySignIn';
import { readSaid, SyncEngine, type AccessTold, type SyncOutcome } from './syncEngine';

/**
 * A group server as this computer knows it, and the workspaces kept here from it (V02_PLAN increment 9).
 *
 * The server's key is pinned when the person joins, from the invitation an administrator gave them outside this
 * connection; whoever creates the first workspace takes it from the server itself. From then on, only what that key
 * signed ends access here (ADR 0011): no other answer locks anything.
 */
export interface ServerIdentity {
  origin: string;
  /** The server's Ed25519 public key, base64url. */
  serverKey: string;
}

export interface Membership {
  workspaceId: string;
  name: string;
  memberId: string;
  role: string;
  status: 'active' | 'pending';
}

export class GroupServerError extends Error {
  constructor(readonly code: 'signed-out' | 'unreachable' | 'not-allowed' | 'refused' | 'not-understood' | 'wrong-server' | 'invalid', message: string,
    /** The server's own word for a refusal, and how long it asks to be left alone. */
    readonly told: { code?: string; retryAfterMs?: number | null } = {}) {
    super(message);
  }
}

/** The invitation as the person pasted it: which server, its key, and the secret that joins. */
export function readInvitation(text: string): { server: ServerIdentity; secret: string } {
  const inv = readInvitationInput(text);
  if (inv === 'address-differs') throw new GroupServerError('invalid', 'This link names another server than the invitation inside it. Nothing was sent. Ask the group’s administrator for a new invitation.');
  if (!inv) throw new GroupServerError('invalid', 'This is not a ResearchBase invitation. Copy the whole link you were given.');
  try {
    syncRoute(inv.origin);
  } catch {
    throw new GroupServerError('invalid', 'This invitation names a server address that is not safe to use. Ask for a new invitation.');
  }
  // One spelling for one server: a numeric address has several (review M23-08).
  return { server: { origin: new URL(inv.origin).origin, serverKey: inv.serverKey }, secret: inv.secret };
}

/** Checks a signature with the pinned key. */
export function pinnedVerifier(serverKey: string): VerifySignature {
  return async (text, signature) => {
    const key = await webcrypto.subtle.importKey('raw', Buffer.from(serverKey, 'base64url'), { name: 'Ed25519' }, false, ['verify']);
    return webcrypto.subtle.verify({ name: 'Ed25519' }, key, Buffer.from(signature, 'base64url'), new TextEncoder().encode(text));
  };
}

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const notUnderstood = () => new GroupServerError('not-understood', 'The server’s answer was not understood. Try again; if it stays, tell whoever runs the server.');

export class GroupServer {
  readonly session: ServerSession;

  constructor(readonly identity: ServerIdentity, private readonly o: { gateway: GatewayFor; secrets: SecretStore }) {
    this.session = new ServerSession({ origin: identity.origin, gateway: o.gateway, secrets: o.secrets });
  }

  /** Asks the server who it is, and refuses to go on when it is not the one pinned. */
  async confirm(): Promise<void> {
    if ((await serverKeyOf(this.identity.origin, this.o.gateway)) !== this.identity.serverKey) {
      throw new GroupServerError('wrong-server', 'This server is not the one you joined: its key is different. Ask the person who runs it before you go on.');
    }
  }

  /** Signs in through the browser; the sign-in is kept for the next start. Returns this computer's device here. */
  async signIn(o: { provider: SignInProvider; deviceName: string; openBrowser: (url: string, signal?: AbortSignal) => Promise<boolean>; signal?: AbortSignal }): Promise<string> {
    await this.confirm();
    const t = await signIn({ origin: this.identity.origin, gateway: this.o.gateway, ...o });
    await this.session.adopt(t);
    if (o.signal?.aborted) {
      // Cancelled in the moment the server made the session.
      await this.session.signOut();
      throw new SignInError('cancelled', 'The sign-in was cancelled.');
    }
    return t.deviceId;
  }

  /** Whether the server takes this computer's sign-in now: one kept here may have ended there, or its computer been removed. */
  async accepted(): Promise<boolean> {
    try {
      await this.memberships();
      return true;
    } catch (e) {
      if (e instanceof GroupServerError && e.code === 'signed-out') return false;
      throw e;
    }
  }

  async memberships(): Promise<Membership[]> {
    const list = (await this.ask('GET', '/v1/workspaces', undefined, 200)).workspaces;
    if (!Array.isArray(list)) throw notUnderstood();
    return list.map((w: unknown) => {
      if (!isObject(w) || !isId(w.id) || !isId(w.memberId) || typeof w.name !== 'string' || typeof w.role !== 'string' || (w.status !== 'active' && w.status !== 'pending')) throw notUnderstood();
      return { workspaceId: String(w.id), name: w.name.slice(0, 300), memberId: String(w.memberId), role: w.role, status: w.status };
    });
  }

  /**
   * Signs in with this computer's key (ADR 0052), with a reason for a first sign-in; the sign-in is kept for the next
   * start. The main process signs only after the server proved its key for this address.
   */
  async signInWithKey(o: { keys: DeviceKeyHost; deviceName: string; create: boolean; reason?: KeyReason; name?: string; signal?: AbortSignal }): Promise<KeyTokens> {
    await this.confirm();
    const t = await keySignIn({ origin: this.identity.origin, serverKey: this.identity.serverKey, gateway: this.o.gateway, ...o });
    await this.session.adopt(t);
    return t;
  }

  /** Sends, once, the value a key member committed to; the same value again is answered as done (ADR52S-02). */
  async reveal(workspaceId: string, memberId: string, value: string): Promise<void> {
    await this.ask('POST', `/v1/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberId)}/reveal`, { value }, 204);
  }

  /** Joins with an invitation's secret; `pending` until an administrator approves. A key account sends its commitment. */
  /** A key account sends its commitment and the name this group will see (ADR 0052 §2, review W5S1-08). */
  async join(secret: string, commitment?: string, name?: string): Promise<{ workspaceId: string; memberId: string; status: 'active' | 'pending' }> {
    const r = await this.ask('POST', '/v1/invitations/redeem', { secret, ...(commitment ? { commitment } : {}), ...(name !== undefined ? { name } : {}) }, 200);
    if (!isId(r.workspaceId) || !isId(r.memberId) || (r.status !== 'active' && r.status !== 'pending')) throw notUnderstood();
    return { workspaceId: String(r.workspaceId), memberId: String(r.memberId), status: r.status };
  }

  async create(name: string, commitment?: string): Promise<{ workspaceId: string; memberId: string }> {
    const r = await this.ask('POST', '/v1/workspaces', { name, ...(commitment ? { commitment } : {}) }, 201);
    if (!isId(r.workspaceId) || !isId(r.memberId)) throw notUnderstood();
    return { workspaceId: String(r.workspaceId), memberId: String(r.memberId) };
  }

  /** The computers signed in with this account, the latest first. */
  async computers(): Promise<GroupComputers & { accountId: string }> {
    const { account, deviceId, devices } = await this.ask('GET', '/v1/me', undefined, 200);
    if (!isObject(account) || !isId(account.id) || !Array.isArray(devices)) throw notUnderstood();
    return {
      accountId: String(account.id),
      account: typeof account.email === 'string' ? oneLine(account.email).slice(0, 300) : null,
      computers: devices.map((d: unknown) => {
        if (!isObject(d) || !isId(d.id) || typeof d.name !== 'string' || typeof d.createdAt !== 'string' || Number.isNaN(Date.parse(d.createdAt))) throw notUnderstood();
        return {
          id: String(d.id), name: oneLine(d.name).slice(0, 200), since: d.createdAt, here: d.id === deviceId,
          state: d.revokedAt ? 'removed' as const : d.signedOutAt ? 'signed-out' as const : 'in-use' as const,
        };
      }).reverse(),
    };
  }

  /**
   * Removes another computer of the account: the server refuses it at once, and it locks its copies when it next asks.
   * The server wants the person to have just signed in for that (review M15-03). That sign-in serves this one request
   * and ends with it: this computer's own stays as it is, and nothing of it is kept.
   */
  async removeComputer(id: string, o: { provider: SignInProvider; deviceName: string; openBrowser: (url: string, signal?: AbortSignal) => Promise<boolean>; signal?: AbortSignal }): Promise<void> {
    await this.confirm();
    const { accountId, computers } = await this.computers();
    const it = computers.find((c) => c.id === id);
    if (it?.here) throw new GroupServerError('invalid', 'This is the computer you are using. Sign out here instead.');
    if (it?.state !== 'in-use') throw new GroupServerError('invalid', 'That computer is not signed in any more, so nothing needs removing. Open the list again.');
    const t = await signIn({ origin: this.identity.origin, gateway: this.o.gateway, ...o, deviceName: removalSignIn(o.deviceName), fresh: true });
    const token = async (refused: string | null) => (refused ? null : t.accessToken);
    try {
      if (o.signal?.aborted) throw new SignInError('cancelled', 'The sign-in was cancelled.');
      if (t.accountId !== accountId) throw new GroupServerError('refused', 'You signed in with another account than the one this computer uses here. Nothing was removed. Sign in with the account this computer uses.');
      await this.ask('POST', `/v1/devices/${id}/revoke`, undefined, 204, token);
    } finally {
      // Not told: it runs out by itself, and nobody holds it.
      await this.ask('POST', '/v1/session/end', undefined, 204, token).catch(() => undefined);
    }
  }

  /** One request about the account, outside any workspace. */
  private async ask(method: 'GET' | 'POST', where: string, body: unknown, expected: number, token = (r: string | null) => this.session.token(r)): Promise<Record<string, unknown>> {
    // No member yet: the header names none, and the server ignores one it does not know.
    const t = gatewayTransport({ gateway: this.o.gateway({ sync: syncRoute(this.identity.origin, SMALL_ANSWER) }), origin: this.identity.origin, memberId: '-', token, contexts: () => [] });
    return answered(await t.send(method, where, body), expected);
  }
}

/** A server that is busy or failing says nothing about the file; what it says of a damaged or too large one is passed on. */
function busyTold(t: ReturnType<typeof fileTransport>): FileTransport {
  return {
    async send(...a) {
      const r = await t.send(...a);
      if (r.status === 429 || (r.status >= 500 && r.status !== 507 && r.json?.code !== 'damaged')) throw new GroupServerError('unreachable', 'The group server is busy. Try again in a few minutes.', { retryAfterMs: r.retryAfterMs });
      return r;
    },
  };
}

function answered(r: SyncReply, expected: number): Record<string, unknown> {
  if (r.kind === 'unreachable') throw new GroupServerError('unreachable', 'The group server could not be reached. Check the network and that the server runs, then try again.');
  if (r.kind === 'not-allowed') throw new GroupServerError('not-allowed', r.reason);
  if (r.status === 401) throw new GroupServerError('signed-out', 'Sign in to this group server first.');
  if (r.status === 429 || r.status >= 500) throw new GroupServerError('unreachable', 'The group server is busy. Try again in a few minutes.', { retryAfterMs: r.retryAfterMs });
  if (expected === 204 && r.status === 204) return {};
  if (!isObject(r.json)) throw notUnderstood();
  if (r.status !== expected) throw new GroupServerError('refused', typeof r.json.message === 'string' ? oneLine(r.json.message).slice(0, 300) : 'The server refused this. Try again; if it stays, ask whoever runs the server.', typeof r.json.code === 'string' ? { code: r.json.code } : {});
  return r.json;
}

/** A server's words, for one line on the screen. */
const oneLine = (s: string) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();

/** The key a server says is its own: for the first person on it, who has no invitation to take it from. */
export async function serverKeyOf(origin: string, gateway: GatewayFor): Promise<string> {
  let route;
  try {
    route = syncRoute(origin, SMALL_ANSWER);
  } catch (e) {
    throw new GroupServerError('invalid', (e as Error).message);
  }
  const base = new URL(origin).origin;
  let json: unknown;
  try {
    const res = await gateway({ sync: route }).request({ route: 'sync', url: `${base}/v1/server-key`, method: 'GET', contexts: [], headers: { accept: 'application/json' } });
    json = res.status === 200 && /^application\/json\b/i.test(res.contentType) ? JSON.parse(new TextDecoder().decode(res.body)) : null;
  } catch {
    throw new GroupServerError('unreachable', 'The group server could not be reached. Check the network and that the server runs, then try again.');
  }
  if (!isObject(json) || json.alg !== 'Ed25519' || typeof json.key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(json.key)) throw notUnderstood();
  return json.key;
}

export type GroupSync =
  | Exclude<SyncOutcome, { status: 'access-answer' }>
  /** The server refused, without proof that access ended: nothing changes here. */
  | { status: 'refused'; message: string }
  /** The server's signed statement ended this member's or this computer's access. The content is locked. */
  | { status: 'locked'; message: string; computerRemoved?: boolean };

/**
 * What a workspace exchanges with in place of a server: a folder group's link (D-181). Its records answer as a
 * server's records route does; its statements of removal are checked with `verify`; `conflicts` gives what it found
 * between heads since the last call.
 */
export interface WorkspaceLink {
  records: SyncTransport;
  files: FileTransport;
  verify: VerifySignature;
  conflicts?: () => { open: ReadonlyMap<string, readonly FieldConflict[]>; settled: ReadonlySet<string> };
}

/** What is kept here about a workspace besides its records. */
interface Kept extends ServerIdentity {
  workspaceId: string;
  memberId: string;
  deviceId: string;
  name: string;
}

/**
 * One group workspace on this computer: its own folder and database, apart from the personal library's, so nothing of
 * one is ever written to the other.
 *
 * Access (ADR 0011, increment 7). Every answer to a pull says which projects this member may reach:
 * - one no longer listed is locked at once: not shown, its files not opened, its changes not sent;
 * - once a statement the pinned key signed names it, its records and files are removed from the disk;
 * - a signed end of the membership, or of this computer, locks everything first and then removes it;
 * - a server that did not answer for the offline period locks everything and removes nothing; its next answer unlocks.
 */
export class GroupWorkspace {
  private readonly papers: GroupLibrary;
  private readonly talk: GroupShared;
  private constructor(readonly kept: Kept, private readonly db: Db, private readonly store: RecordStore, private readonly syncStore: SyncStore, private readonly transport: SyncTransport, private readonly engine: SyncEngine, private readonly verify: VerifySignature, private readonly now: () => string, private readonly files: GroupFiles, private readonly dir: string, private readonly log: (e: unknown) => void, private readonly reach: Reach, private readonly onGone: (papers: readonly Id[] | null) => void) {
    const here = { workspaceId: kept.workspaceId, memberId: kept.memberId, directory: () => this.directory, now };
    this.papers = new GroupLibrary(db, store, here);
    this.talk = new GroupShared(db, store, { ...here, disk: { clear: () => writeMeta(db, 'clear-disk', true), settle: () => this.settle() } });
  }
  private keeps!: GroupKeeping;
  private link: WorkspaceLink | null = null;

  /** `kept` is given when the person joins; afterwards it is read back, and must be the same workspace. */
  static async open(o: { dir: string; kept?: Kept; gateway: GatewayFor; token: (refused: string | null) => Promise<string | null>; now?: () => string; onWrite?: (type: string, id: string) => void; log?: (e: unknown) => void; onGone?: (papers: readonly Id[] | null) => void; defaults?: () => KeepDefaults; link?: WorkspaceLink }): Promise<GroupWorkspace> {
    fs.mkdirSync(o.dir, { recursive: true });
    const db = openDatabase(path.join(o.dir, 'workspace.db'));
    try {
      await migrate(db, WORKSPACE_MIGRATIONS, { backupDir: path.join(o.dir, 'backups'), label: 'group' });
      const was = readMeta<Kept>(db, 'group');
      const kept = was ?? o.kept;
      if (!kept) throw new Error('this folder holds no group workspace');
      if (was && o.kept && (was.workspaceId !== o.kept.workspaceId || was.origin !== o.kept.origin || was.serverKey !== o.kept.serverKey)) throw new Error('this folder holds another group workspace');
      // A folder is one membership's. A new one may see less, and a lock ends with the removal of what it covers, not
      // with another sign-in: what the old one held is never opened under the new.
      if (was && o.kept && was.memberId !== o.kept.memberId) throw new Error('this folder is an earlier membership’s');
      // Signed in again, this computer is a new device there, and must know it to believe that device's removal.
      const locked = (readMeta<AccessState>(db, 'access') ?? INITIAL_ACCESS).revokedAt !== null;
      const now = locked ? kept : (o.kept ?? kept);
      writeMeta(db, 'group', now);
      const records = new RecordStore(db, { workspaceId: now.workspaceId, deviceId: now.deviceId, synchronized: true, ...(o.now ? { now: o.now } : {}), ...(o.onWrite ? { onWrite: o.onWrite } : {}) });
      const sync = new SyncStore(db, records, { workspaceId: now.workspaceId, memberId: now.memberId, ...(o.now ? { now: o.now } : {}) });
      // One context for the whole workspace: its content may travel to its own server and nowhere else.
      const context = `group:${now.workspaceId}`;
      // A folder group's workspace exchanges with its folder link instead (D-181); nothing of it reaches a network.
      const transport = o.link?.records ?? gatewayTransport({ gateway: o.gateway({ sync: syncRoute(now.origin) }), origin: now.origin, memberId: now.memberId, token: o.token, contexts: () => [context] });
      const reach = new Reach(db);
      const store = new FileStore(db, path.join(o.dir, 'files'));
      store.removePartial();
      const files = new GroupFiles(db, store, o.link?.files ?? busyTold(fileTransport({ gateway: o.gateway({ sync: fileRoute(now.origin) }), origin: now.origin, memberId: now.memberId, token: o.token, contexts: () => [context] })), now.workspaceId, (p) => reach.has(p),
        { stays: (workId, kind) => keeps.now()?.file(workId, kind) ?? true, told: (papers) => keeps.told(papers) });
      const keeps: GroupKeeping = new GroupKeeping(db, { workspaceId: now.workspaceId, directory: () => w.directory, defaults: o.defaults ?? (() => KEEP_DEFAULTS) });
      const access: AccessTold = { applied: () => reach.asksFrom, check: (scope) => w.told(scope) };
      const w: GroupWorkspace = new GroupWorkspace(now, db, records, sync, transport, new SyncEngine(sync, transport, now.workspaceId, access), o.link?.verify ?? pinnedVerifier(now.serverKey), o.now ?? (() => new Date().toISOString()), files, o.dir, o.log ?? (() => {}), reach, o.onGone ?? (() => {}));
      w.keeps = keeps;
      w.link = o.link ?? null;
      // What an interruption left of a removal is finished before anything is given out.
      if (w.locked) w.wipe();
      else {
        w.settle();
        sync.lock((p) => reach.has(p));
        w.letGo();
      }
      return w;
    } catch (e) {
      db.close();
      throw e;
    }
  }

  get access(): AccessState {
    return this.reach.state;
  }
  get locked(): boolean {
    return this.access.revokedAt !== null;
  }
  get records(): RecordStore {
    this.mustBeOpen();
    return this.store;
  }
  get sync(): SyncStore {
    this.mustBeOpen();
    return this.syncStore;
  }

  /** Its projects, folders and papers, as this member may read and change them. */
  get library(): GroupLibrary {
    this.mustBeOpen();
    return this.papers;
  }

  /** What its members say to each other about its papers. */
  get shared(): GroupShared {
    this.mustBeOpen();
    return this.talk;
  }

  private directoryRead: { value: GroupDirectory | null } | null = null;
  /** The people and the projects the server last listed, without those this member cannot use now. */
  private get directory(): GroupDirectory | null {
    if (!this.directoryRead) {
      const d = readMeta<GroupDirectory>(this.db, 'directory');
      this.directoryRead = { value: d && { ...d, projects: d.projects.filter((p) => this.reach.has(p.id)) } };
    }
    return this.directoryRead.value;
  }

  // ---------------------------------------------------------------- access that ended

  /** What an answer says about access: checked now, applied together with the answer's records. */
  private async told(raw: unknown): ReturnType<AccessTold['check']> {
    // A server of an earlier version says nothing: its directory stays the only word on the projects.
    const scope = raw === undefined ? undefined : await verifyScope(raw, this.kept, this.verify);
    // One that said it before and says nothing now is not understood, or what ended would never be locked (review M26-07).
    if (scope === null || (scope === undefined && this.access.appliedEpoch >= 0)) return null;
    let purged = false;
    return {
      apply: () => {
        this.contact();
        if (!scope) return;
        const was = this.access;
        const r = applyScope(was, scope);
        this.reach.state = r.state;
        // Taken away and given back since the last answer: the records stay, with what this person has not sent, and
        // this answer brings them up to date (review M26-02).
        const purge = new Set(r.purgeProjectIds.filter((p) => !Object.hasOwn(r.state.held, p)));
        // The first manifest of a copy made before there were any may lock what its directory showed (review M26-07).
        if (was.appliedEpoch >= 0 && !r.purgeProjectIds.length && !r.lockedProjectIds.length && !r.unlockedProjectIds.length) return;
        const unsent = this.syncStore.purge(purge, (p) => Object.hasOwn(r.state.held, p) || Object.hasOwn(r.state.awaiting, p), (papers) => {
          // Kept: a personal library restored from an older backup brings back what was written about them.
          writeMeta(this.db, 'gone-papers', [...new Set([...(readMeta<string[]>(this.db, 'gone-papers') ?? []), ...papers])]);
        });
        this.syncStore.lock((p) => Object.hasOwn(r.state.held, p));
        this.noteEnded(r.state, r.lockedProjectIds, [...purge], unsent);
        if (!purge.size) return;
        purged = true;
        // Until its files are gone too, also over a restart.
        writeMeta(this.db, 'purging', [...new Set([...(readMeta<string[]>(this.db, 'purging') ?? []), ...purge])]);
        const d = readMeta<GroupDirectory>(this.db, 'directory');
        if (d) writeMeta(this.db, 'directory', { ...d, projects: d.projects.filter((p) => !purge.has(p.id)) });
      },
      after: () => {
        this.directoryRead = null;
        if (purged) this.settle();
      },
    };
  }

  /**
   * Nothing is kept of the files of papers that are gone. Finishes removing what ended: its files, and what the journal and
   * earlier copies of the database still hold of it.
   */
  private settle(): void {
    const ended = readMeta<string[]>(this.db, 'purging');
    const gone = this.gonePapers();
    if (gone.length) this.tellGone(gone);
    try {
      const dropped = this.files.tidy((id) => this.store.get(id)?.meta.type === 'work', new Set(ended));
      if (dropped) this.copiesRead = null;
      const off = readMeta<true>(this.db, 'clear-disk') !== null;
      if (!ended && !dropped && !off) return;
      this.forgetOnDisk();
      this.db.prepare("delete from meta where key in ('purging', 'clear-disk')").run();
    } catch (e) {
      // Another program holds a file. Nothing gives it out any more, and it goes at the next exchange or start.
      this.log(e);
    }
  }

  /** The same where only words may have been taken back. */
  private settleWords(): void {
    if (!this.closed && !this.locked && readMeta<true>(this.db, 'clear-disk') !== null) this.settle();
  }

  // ---------------------------------------------------------------- what this computer keeps (ADR 0024)

  private readonly inUse = new InUse();

  /**
   * Takes off this computer what it does not keep, and what is not in use. The server has it, and is not told.
   * `exchanged`: all that is new has come, so a comment whose words are not here belongs to what was let go of before;
   * until then they may still be on their way.
   */
  private letGo(exchanged = false): void {
    this.backAgain();
    const now = this.keeps.now();
    if (!now) return;
    const works = new Set<string>();
    for (const id of now.papers()) if (now.certain(id) && now.paper(id).residency === 'not-synced') works.add(id);
    const words = new Map<string, `words:${Id}` | null>();
    const rows = this.db.prepare(`select r.id, json_extract(r.data, '$.projectId') projectId, r.type = 'comment' comment, coalesce(json_extract(a.data, '$.workId'), json_extract(r.data, '$.workId')) workId, a.id about
      from record r left join record a on r.type = 'comment' and a.id = json_extract(r.data, '$.on')
      where r.type in ('shared-annotation', 'page', 'discussion', 'session', 'comment')`).all() as unknown as { id: string; projectId: Id; comment: number; workId: Id | null; about: Id | null }[];
    for (const r of rows) {
      if (!this.reach.has(r.projectId) || !now.rules.known(r.projectId) || (r.workId !== null && !now.certain(r.workId)) || this.inUse.covers(r.workId, r.projectId)) continue;
      // Such a comment comes back with its words, which are remembered; by itself it asks for nothing (review M30-07).
      if (r.comment && !r.about) {
        if (exchanged && this.keeps.wordsAway) words.set(r.id, null);
      } else if (!now.words(r.workId, r.projectId)) words.set(r.id, `words:${r.workId ?? r.projectId}`);
    }
    if (!works.size && !words.size) return;
    // Erased and remembered in one step: what went without a trace would never be asked for again (review M31-02).
    const went = transaction(this.db, () => {
      const gone = this.syncStore.letGoOf(works, new Set(words.keys()));
      if (!gone.length) return false;
      this.keeps.letGo(gone.flatMap((id) => (words.has(id) ? (words.get(id) ?? []) : (`paper:${id}` as const))));
      writeMeta(this.db, 'clear-disk', true);
      return true;
    });
    if (!went) return;
    this.settle();
  }

  /** Something let go of is wanted again: it is asked for from the beginning at the next exchange. */
  private wantBack(): boolean {
    const now = this.keeps.now();
    // Forgotten as let go of only together with the position it is asked for from, also when this stops here.
    return now !== null && transaction(this.db, () => {
      if (!this.keeps.wantsBack(now)) return false;
      this.syncStore.resetCursor();
      return true;
    });
  }

  /** Follows a setting that changed. True when the server has to be asked for what is wanted again. */
  applyKeeping(): boolean {
    if (this.locked || this.away) return false;
    this.letGo();
    this.settle();
    this.copiesRead = null;
    return this.wantBack();
  }
  keep(scope: KeepScope, setting: KeepSetting | null): boolean {
    this.mustBeOpen();
    this.keeps.set(scope, setting);
    return this.applyKeeping();
  }

  /** A paper or page filed where nothing is kept would vanish here at once, and one already there is not seen. */
  mustKeep(projectId: Id, folderId: Id | null): void {
    const now = this.keeps.now();
    if (now?.rules.place(projectId, folderId).residency === 'not-synced') throw new GroupLibraryError('This computer keeps nothing of that project or folder (“Excluded”). Change what it keeps there first.');
  }

  libraryView(): GroupLibraryView {
    const v = this.library.view();
    const now = this.keeps.now();
    if (!now || !v.directory) return v;
    const own = (s: KeepScope) => now.rules.own(s);
    const of = (e: ReturnType<typeof now.paper>, s: KeepScope, words: boolean): PaperKeep => ({ residency: e.residency, because: e.because, words, own: own(s)?.residency ?? null });
    const here = new Set(v.papers.map((p) => p.id));
    const trash = new Set(v.trash.map((t) => t.id));
    const group = now.rules.group();
    // The space each place takes, from the files last listed; a file in several papers is counted once (Run 4 W5.4).
    const parent = new Map(v.folders.map((f) => [f.id, f.parentId]));
    const inFolder = (folderId: Id | null, top: Id) => {
      for (let f = folderId, steps = 0; f && steps <= parent.size; f = parent.get(f) ?? null, steps++) if (f === top) return true;
      return false;
    };
    const spaceOf = (papers: readonly GroupPaper[]): KeepSpace => {
      const files = new Map<string, { size: number; here: boolean }>();
      for (const p of papers) for (const f of this.files.last(p.id).versions) files.set(f.sha256, { size: f.size, here: f.here || (files.get(f.sha256)?.here ?? false) });
      let bytes = 0;
      let kept = 0;
      for (const f of files.values()) { bytes += f.size; if (f.here) kept += f.size; }
      return { papers: papers.length, files: files.size, bytes, here: kept };
    };
    const space = {
      group: spaceOf(v.papers),
      projects: Object.fromEntries(v.directory.projects.map((p) => [p.id, spaceOf(v.papers.filter((x) => x.places.some((at) => at.projectId === p.id)))])),
      folders: Object.fromEntries(v.folders.map((f) => [f.id, spaceOf(v.papers.filter((x) => x.places.some((at) => at.projectId === f.projectId && inFolder(at.folderId, f.id))))])),
    };
    const keeping: GroupKeepView = {
      space,
      group: of(group, { kind: 'workspace', workspaceId: this.kept.workspaceId }, now.wordsOf(group)),
      projects: Object.fromEntries(v.directory.projects.map((p) => { const e = now.rules.place(p.id); return [p.id, of(e, { kind: 'project', projectId: p.id }, now.wordsOf(e))]; })),
      folders: Object.fromEntries(v.folders.map((f) => {
        const s: KeepScope = { kind: 'collection', collectionId: f.id, includeDescendants: true };
        const e = now.rules.place(f.projectId, f.id);
        const rule = own(s);
        return [f.id, { ...of(e, s, now.wordsOf(e)), below: rule?.scope.kind !== 'collection' || rule.scope.includeDescendants }];
      })),
      excluded: [...now.papers()].flatMap((id) => (here.has(id) || trash.has(id) || !now.certain(id) || now.paper(id).residency !== 'not-synced' ? [] : [{ id, places: now.places(id).map(({ projectId, folderId }) => ({ projectId, folderId })), own: own({ kind: 'paper', workId: id }) !== null }])),
    };
    const lists = this.files.listedHere();
    const filesOf = (workId: Id): NonNullable<PaperKeep['files']> => {
      const l = lists.get(workId);
      return { pdfs: now.file(workId, 'pdf'), supplements: now.file(workId, 'supplement'), asked: l !== undefined, listed: l?.listed ?? 0, here: l?.here ?? 0 };
    };
    return { ...v, papers: v.papers.map((p) => { const e = now.paper(p.id); return { ...p, keep: { ...of(e, { kind: 'paper', workId: p.id }, now.wordsOf(e)), files: filesOf(p.id), capped: e.cappedByPolicy } }; }), keeping };
  }

  /** Whether words about a paper, or in a project, were said that this member may read and that are not here. */
  get wordsAway(): boolean {
    const now = this.keeps.now();
    return now !== null && this.keeps.wordsMissing(now);
  }

  /**
   * Brings what was said about a paper, or in a project, to this computer for as long as it is shown (`giveBack`). It
   * needs the server, which decides again what this member may read.
   */
  async borrow(scope: SharedScope): Promise<void> {
    this.inUse.take(scope);
    try {
      const where = 'workId' in scope ? `work=${encodeURIComponent(scope.workId)}` : `project=${encodeURIComponent(scope.projectId)}`;
      for (let after = 0; ; ) {
        const r = await this.asked((ask) => ask('GET', `/v1/workspaces/${encodeURIComponent(this.kept.workspaceId)}/said?${where}&after=${after}`, undefined, 200));
        const page = readSaid(r);
        if (!page) throw notUnderstood();
        this.mustBeOpen();
        if (this.syncStore.inFlight() || page.restored > this.syncStore.restoreTaken()) throw new GroupServerError('invalid', 'This group has to be synchronized first. Synchronize it, then try again.');
        this.syncStore.takeSaid(page.records);
        if (page.next === null) break;
        if (page.next <= after) throw notUnderstood();
        after = page.next;
      }
      this.settleWords();
    } catch (e) {
      this.giveBack(scope);
      this.settleWords();
      throw e;
    }
  }
  giveBack(scope: SharedScope): void {
    this.inUse.giveBack(scope);
    if (!this.closed && !this.locked) this.letGo();
  }

  private copiesRead: GroupCopies | null = null;
  private missing: Pick<GroupCopies, 'missing' | 'problem'> = { missing: 0, problem: null };
  get copies(): GroupCopies | null {
    if (this.locked || this.closed) return null;
    this.copiesRead ??= { ...this.files.here(), ...this.missing };
    return this.copiesRead.files || this.copiesRead.missing || this.copiesRead.problem ? this.copiesRead : null;
  }
  /** Copies kept because they were opened; those always available stay. */
  dropCopies(): void {
    this.mustBeOpen();
    const now = this.keeps.now();
    this.files.letGo(new Set(this.files.papers.filter((id) => now?.paper(id).residency !== 'offline')));
    writeMeta(this.db, 'clear-disk', true);
    this.settle();
    this.copiesRead = null;
  }

  private keeping: Promise<void> | null = null;
  private again = false;
  /**
   * Looks whether the files listed here are still shared, and fetches those that should always be here. It ends by
   * itself when the server cannot be reached; the next exchange goes on. One at a time.
   */
  keepUp(onChange: () => void = () => undefined): Promise<void> {
    this.again = this.keeping !== null;
    return (this.keeping ??= this.fetchOffline(onChange).finally(() => {
      this.keeping = null;
      if (this.again && !this.closed) void this.keepUp(onChange);
    }));
  }
  private async fetchOffline(onChange: () => void): Promise<void> {
    const told = (missing: number, problem: string | null) => {
      this.missing = { missing, problem };
      this.copiesRead = null;
      onChange();
    };
    let left = 0;
    try {
      const now = this.locked || this.away ? null : this.keeps.now();
      if (!now) return;
      const offline = new Set([...now.papers()].filter((id) => now.certain(id) && now.paper(id).residency === 'offline' && this.store.get(id)));
      const ask = [...new Set([...offline, ...this.files.papers])];
      if (!ask.length) {
        if (this.missing.missing || this.missing.problem) told(0, null);
        return;
      }
      await this.files.refresh(ask);
      const want = this.files.missing(offline);
      left = want.length;
      told(left, null);
      let problem: string | null = null;
      for (const v of want) {
        try {
          await this.files.bringHere(v);
          left--;
        } catch (e) {
          // This file only: the next may be whole.
          if (!(e instanceof GroupFileError)) throw e;
          problem = `${v.fileName}: ${e.message}`;
        }
        told(left, problem);
      }
    } catch (e) {
      if (this.closed || this.locked) return;
      const said = e instanceof FileRouteError || e instanceof GroupServerError || e instanceof GroupFileError;
      if (!said) this.log(e);
      told(left, said ? e.message : 'A file could not be kept on this computer. Its disk may be full.');
    }
  }

  /** What others keep about papers this member lost was not let go yet: this copy has to say it again. */
  owes = false;
  /** Says it again; true when it still could not be. */
  stillOwes(): boolean {
    if (this.owes) this.tellGone(this.locked ? null : this.gonePapers());
    return this.owes;
  }
  private gonePapers(): Id[] {
    return (readMeta<string[]>(this.db, 'gone-papers') ?? []).filter((id) => !this.store.get(id, { includeDeleted: true }));
  }
  /**
   * A paper that came again is none whose access ended: what is written about it from now on is not let go when a
   * setting takes the paper off this computer (review M30-01).
   */
  private backAgain(): void {
    const was = readMeta<string[]>(this.db, 'gone-papers') ?? [];
    const gone = was.length ? this.gonePapers() : was;
    if (gone.length !== was.length) writeMeta(this.db, 'gone-papers', gone);
  }
  private tellGone(papers: readonly Id[] | null): void {
    this.owes = true;
    try {
      this.onGone(papers);
      this.owes = false;
    } catch (e) {
      this.log(e);
    }
  }

  private forgetOnDisk(): void {
    fs.rmSync(path.join(this.dir, 'backups'), { recursive: true, force: true });
    // Another connection that reads keeps the journal as it is: said in the answer, not thrown (review M26-07).
    const { busy } = this.db.prepare('pragma wal_checkpoint(truncate)').get() as { busy: number };
    if (busy) throw new Error('the journal of a group’s database is in use and was not emptied');
  }

  /** After the lock: everything of the group leaves the disk, except which group this was and that access ended. */
  private wipe(): void {
    this.tellGone(null);
    try {
      this.files.stop();
      transaction(this.db, () => {
        for (const t of ['outbox', 'sync_sent', 'sync_held', 'record', 'file', 'text_map', 'activity']) this.db.prepare(`delete from ${t}`).run();
        this.db.prepare("delete from meta where key not in ('group', 'access', 'ended', 'last-exchange')").run();
      });
      this.directoryRead = null;
      fs.rmSync(path.join(this.dir, 'files'), { recursive: true, force: true });
      this.forgetOnDisk();
    } catch (e) {
      this.log(e);
    }
  }

  /** Projects this member lost, until the person has seen it; for a group that ended, what went with it unsent. */
  get ended(): EndedAccess[] {
    const left = new Set(readMeta<string[]>(this.db, 'purging'));
    return this.noted.filter((e) => !e.seen).map((e) => (e.projectId && left.has(e.projectId) ? { ...e, removing: true } : e));
  }
  /** With those the person has seen while they were locked only: their name is needed again (review M26-06). */
  private get noted(): (EndedAccess & { seen?: true })[] {
    return readMeta<(EndedAccess & { seen?: true })[]>(this.db, 'ended') ?? [];
  }
  /**
   * What the copy of an earlier membership had not sent when it went (review M26-03). Noted by membership, before the
   * copy is deleted: each counts once, also after an interruption, and several together (review M27-10).
   */
  noteEarlier(memberId: string, count: number): void {
    const each = { ...readMeta<Record<string, number>>(this.db, 'earlier'), [memberId]: count };
    const unsent = Object.values(each).reduce((a, b) => a + b, 0);
    transaction(this.db, () => {
      writeMeta(this.db, 'earlier', each);
      writeMeta(this.db, 'ended', [...this.noted.filter((e) => e.projectId !== null), { projectId: null, name: this.kept.name, at: this.now(), removed: true, unsent } satisfies EndedAccess]);
    });
  }

  private noteEnded(now: AccessState, locked: readonly string[], removed: readonly string[], unsent: ReadonlyMap<string, number>): void {
    const was = new Map(this.noted.map((e) => [e.projectId, e]));
    const names = new Map(readMeta<GroupDirectory>(this.db, 'directory')?.projects.map((p) => [p.id, p.name]));
    for (const [ids, gone] of [[locked, false], [removed, true]] as const) {
      for (const id of ids) {
        const before = was.get(id);
        was.set(id, { projectId: id, name: before?.name ?? names.get(id) ?? '', at: before?.at ?? this.now(), removed: gone, unsent: unsent.get(id) ?? 0 });
      }
    }
    // One that was given back did not end.
    writeMeta(this.db, 'ended', [...was.values()].filter((e) => e.projectId === null || !Object.hasOwn(now.held, e.projectId)).slice(-ENDED_MAX));
  }

  // ---------------------------------------------------------------- without the server

  private seen: string | null = null;
  /** The server answered this member now. */
  private contact(): void {
    const at = this.now();
    writeMeta(this.db, 'contact', at);
    writeMeta(this.db, 'seen', at);
    this.seen = at;
  }

  /**
   * Why the copy cannot be used until the server answers, or null (D-46): it did not answer for the offline period, or
   * this computer's clock was set back. A copy that never had an answer holds nothing of the group's.
   */
  get away(): 'offline-period-ended' | 'clock-set-back' | null {
    const last = this.locked ? null : (readMeta<string>(this.db, 'contact') ?? this.lastDone);
    if (last === null) return null;
    const now = this.now();
    this.seen ??= readMeta<string>(this.db, 'seen') ?? last;
    const r = offlineAccess(last, now, OFFLINE_DAYS.default, this.seen);
    if (!r.usable) return r.reason === 'offline-period-ended' ? r.reason : 'clock-set-back';
    if (Date.parse(now) > Date.parse(this.seen) + SEEN_EVERY_MS) writeMeta(this.db, 'seen', (this.seen = now));
    return null;
  }

  /** What waits here, also while it cannot be used. */
  counts(): SyncCounts {
    return this.locked ? { waiting: 0, held: 0, conflicts: 0 } : this.syncStore.counts();
  }

  /**
   * Asks which projects this member reads, in which role, and who the members are. Any other answer leaves the last
   * lists: a refusal that matters comes again, with its proof, at the next exchange of records.
   */
  private async askDirectory(): Promise<void> {
    const ws = encodeURIComponent(this.kept.workspaceId);
    const projects = await this.transport.send('GET', `/v1/workspaces/${ws}/projects`);
    if (projects.kind !== 'answer' || projects.status !== 200) return;
    const members = await this.transport.send('GET', `/v1/workspaces/${ws}/members`);
    if (members.kind !== 'answer' || members.status !== 200) return;
    const read = readDirectory(projects.json, members.json);
    if (!read) return;
    writeMeta(this.db, 'directory', read);
    this.directoryRead = { value: read };
    // It says of every project what was said with single papers before it.
    this.keeps.forgetTold();
  }

  /**
   * One exchange with the server; a refusal is acted on only when the pinned key signed it. Without `send` it only asks
   * what is new, and what waits here goes on waiting.
   */
  async exchange(send = true): Promise<GroupSync> {
    if (this.locked) {
      this.wipe();
      return { status: 'locked', message: LOCKED };
    }
    const out = await this.engine.run(send);
    // What the folder found between heads goes to the person as conflicts, as a server's refusals do (D-181).
    if (this.link?.conflicts) this.syncStore.noteHeads(this.link.conflicts());
    if (out.status === 'done') {
      await this.askDirectory();
      this.letGo(true);
      // Filed elsewhere, or a project's rule lifted: what was let go of before is wanted again, and asked for at once.
      if (this.wantBack()) {
        const more = await this.engine.run(false);
        if (more.status === 'done') this.letGo(true);
      }
      // A locked project's paper may have got a place in another one meanwhile.
      if (Object.keys(this.access.awaiting).length) this.syncStore.lock((p) => this.reach.has(p));
      this.settle();
      if (send) writeMeta(this.db, 'last-exchange', this.now());
    }
    // Broken off after a page that took words back: they leave the journal all the same (review M32-10).
    else this.settleWords();
    if (out.status !== 'access-answer') return out;
    const signal = await signalFromAnswer(out.answer, this.kept, this.verify);
    const r = applySignal(this.access, signal as TransientSignal | VerifiedRevocation);
    if (r.state.revokedAt !== null) {
      // Locked first, then removed (D-46). Interrupted between the two, the next start removes it.
      const unsent = this.syncStore.unsent();
      transaction(this.db, () => {
        this.reach.state = r.state;
        writeMeta(this.db, 'ended', [{ projectId: null, name: this.kept.name, at: this.now(), removed: true, unsent } satisfies EndedAccess]);
      });
      this.wipe();
    }
    return this.locked ? { status: 'locked', message: r.action.message, computerRemoved: signal.kind === 'device-revoked' } : { status: 'refused', message: r.action.message };
  }

  /** A request about this group while the person waits; nothing of it is kept or queued. */
  private async asked<T>(f: (ask: Ask) => Promise<T>): Promise<T> {
    this.mustBeOpen();
    try {
      return await f(async (method, where, body, expected) => answered(await this.transport.send(method, where, body), expected));
    } catch (e) {
      throw e instanceof AdminAnswerError ? notUnderstood() : e;
    }
  }
  /** Its members, invitations and projects, as the server lists them for this member now. */
  admin(): Promise<GroupAdminView> {
    return this.asked((ask) => readAdmin(ask, this.kept.workspaceId, this.kept.memberId));
  }
  audit(projectId: Id | null, before: number | null): Promise<GroupAuditView> {
    return this.asked((ask) => readAudit(ask, this.kept.workspaceId, projectId, before));
  }
  changeAdmin(c: GroupAdminChange): Promise<void> {
    return this.asked((ask) => changeAdmin(ask, this.kept.workspaceId, c));
  }
  invite(o: { role: Role; days: number; email: string | null }): Promise<{ invitation: string; expiresAt: string }> {
    return this.asked((ask) => invite(ask, this.kept.workspaceId, o, this.kept));
  }

  /** Something about the group's files. What ended meanwhile gives nothing out. */
  async filed<T>(f: (files: GroupFiles) => Promise<T> | T): Promise<T> {
    this.mustBeOpen();
    try {
      const r = await f(this.files);
      this.mustBeOpen();
      return r;
    } catch (e) {
      if (this.closed) throw new GroupServerError('invalid', 'This was stopped, because the group’s copy was closed or opened again. Try again.');
      // Stopped because access ended: that is what the person is told. Nothing that was on its way is kept (`bring`).
      if (this.locked) throw new GroupServerError('refused', LOCKED);
      if (e instanceof FileRouteError) throw new GroupServerError(e.code, e.code === 'unreachable' ? 'The group server could not be reached. Check the network and that the server runs, then try again.' : e.message);
      if (e instanceof GroupFileError) throw new GroupServerError(e.code === 'refused' || e.code === 'not-understood' ? e.code : 'invalid', e.message);
      throw e;
    }
  }

  /** The versions of a paper that may be opened now; none while the copy cannot be used. */
  readable(workId: Id): GroupFilesView['versions'] {
    return this.locked || this.away ? [] : this.files.last(workId).versions;
  }
  textHere(workId: Id, versionId: Id): PageTextMap | null {
    return this.locked || this.away ? null : this.files.textHere(workId, versionId);
  }

  paperNow(workId: Id): Work | null {
    if (this.closed || this.locked || this.away) return null;
    const r = this.store.get<Work>(workId);
    if (r?.meta.type !== 'work') return null;
    if (!r.data.statusConfirmed || !disputed(this.db).has(workId)) return r.data;
    const { statusConfirmed: _, ...w } = r.data;
    return w;
  }

  /** Where a model may read a paper (ADR 0026); nowhere while the copy cannot be used. */
  aiRule(workId: Id): { mode: AiPrivacyMode; project: string | null } | null {
    return this.closed || this.locked || this.away ? null : this.keeps.ai(workId);
  }

  /** Records of the group left out here, because something else has their identifier. */
  get leftOut(): number {
    return this.locked ? 0 : this.syncStore.passedOver().length;
  }

  /** Its server was restored from a backup, and the person has not seen that yet. */
  get restored(): RestoredServer | null {
    return this.syncStore.restoredTold();
  }

  /** When an exchange was last completed. */
  get lastDone(): string | null {
    return readMeta<string>(this.db, 'last-exchange');
  }

  /** What needs the person's decision. */
  issues(): GroupIssues {
    const sync = this.sync;
    const about = (id: string) => {
      const r = this.store.get<Record<string, unknown>>(id, { includeDeleted: true });
      // Words without a title are named by what they say.
      const t = r?.data.title ?? r?.data.name ?? (r?.data.text || r?.data.quote);
      return { kind: r?.meta.type ?? 'record', title: typeof t === 'string' ? oneLine(t).slice(0, 300) : '' };
    };
    // A folder is shown by its name, never by its identifier.
    const folder = (id: unknown) => {
      if (typeof id !== 'string') return 'No folder';
      const name = this.store.get<{ name?: unknown }>(id, { includeDeleted: true })?.data.name;
      return typeof name === 'string' && name ? name : 'A folder that is not here';
    };
    const text = (field: string, v: unknown) => {
      if (field === 'parentId' || field === 'collectionId') return folder(v);
      if (field === 'presenterId') return v === null ? 'Not decided' : (this.directory?.people.find((p) => p.id === v)?.name ?? 'Someone who left the group');
      if (field === 'handoutPageId') return v === null ? 'No page' : about(String(v)).title || 'A page that is not here';
      if (field === 'idea') return ideaText(v);
      return fieldText(v);
    };
    return {
      held: sync.held().map(({ recordIds, ...h }) => ({ ...h, records: recordIds.slice(0, HELD_LISTED).map((id) => ({ id, ...about(id) })), ...(recordIds.length > HELD_LISTED ? { more: recordIds.length - HELD_LISTED } : {}), ...(this.refusedDeletion(h.kind, recordIds) ? { takeOut: true } : {}) })),
      conflicts: sync.conflicts().map((c) => ({ id: c.id, recordId: c.recordId, ...about(c.recordId), field: c.field, mine: text(c.field, c.mine), theirs: text(c.field, c.theirs), at: c.at, mark: markOf(c.theirs) })),
    };
  }

  /** Carries out a decision; one about something settled meanwhile is refused and changes nothing. */
  decide(d: GroupDecision): void {
    const sync = this.sync;
    if (d.do === 'seen-ended') {
      if (d.projectId === null) writeMeta(this.db, 'earlier', {});
      writeMeta(this.db, 'ended', this.noted.flatMap((e) => (e.projectId !== d.projectId ? [e] : e.removed ? [] : [{ ...e, seen: true as const }])));
      return;
    }
    if (d.do === 'seen-restored') return sync.seenRestored();
    transaction(this.db, () => {
      if (d.do === 'keep-theirs' || d.do === 'use-mine' || d.do === 'keep-both') {
        const c = sync.conflicts().find((x) => x.id === d.id);
        if (!c) throw new GroupServerError('invalid', SETTLED);
        if (d.mark !== markOf(c.theirs)) throw new GroupServerError('invalid', 'This was changed again meanwhile. Look at it once more before you decide.');
        if (d.do === 'keep-both' && !(BOTH_KEPT_FIELDS as readonly string[]).includes(c.field)) throw new GroupServerError('invalid', 'Only two texts can both be kept. Choose “Keep theirs…” or “Use mine”.');
        if (d.do === 'use-mine' || d.do === 'keep-both') {
          const r = this.store.get<Record<string, unknown>>(c.recordId);
          if (!r) throw new GroupServerError('invalid', 'It has been deleted meanwhile, so it cannot be kept as yours. Choose “Keep theirs…” to settle this.');
          const data = { ...r.data };
          // Both: theirs first, as the group has it, then this person's, apart by an empty line.
          const kept = d.do === 'keep-both' ? [c.theirs, c.mine].filter((x): x is string => typeof x === 'string' && x.trim() !== '').join('\n\n') : c.mine;
          if (kept === undefined) delete data[c.field];
          else data[c.field] = kept;
          // Chosen by a person, so it is their word (U-24).
          if (c.field === 'status') data.statusConfirmed = { status: c.mine, at: new Date().toISOString() };
          this.store.put(r.meta.type, data, { id: c.recordId, ownerId: r.meta.ownerId });
        }
        sync.resolveConflict(c.id);
        return;
      }
      const h = sync.held().find((x) => x.id === d.id);
      if (!h) throw new GroupServerError('invalid', SETTLED);
      if (d.do === 'discard') sync.discard(h.id);
      else if (d.do === 'take-out' && this.refusedDeletion(h.kind, h.recordIds)) {
        // The paper is back as the group has it, and leaves the projects this member may change (review M24-03).
        sync.discard(h.id);
        this.papers.takeOutOfMine(h.recordIds[0]!);
      }
      else if (d.do === 'retry' && h.kind !== 'deleted-there') sync.retry(h.id);
      else if (d.do === 'restore' && h.kind === 'deleted-there') for (const id of h.recordIds) sync.restoreThere(id);
      else throw new GroupServerError('invalid', 'That cannot be done with this change. Choose one of the ways the list offers.');
    });
    this.settle();
  }

  /** A paper deleted here that the server did not delete, with a place this member may change: there is something to take out. */
  private refusedDeletion(kind: string, recordIds: readonly string[]): boolean {
    const r = kind === 'refused' && recordIds.length === 1 ? this.store.get(recordIds[0]!, { includeDeleted: true }) : null;
    return r?.meta.type === 'work' && r.meta.deletedAt !== null && this.papers.canTakeOutOfMine(recordIds[0]!);
  }

  private closed = false;
  close(): void {
    this.closed = true;
    this.files.stop();
    this.db.close();
  }

  private mustBeOpen(): void {
    if (this.locked) throw new GroupServerError('refused', LOCKED);
    const away = this.away;
    if (away) throw new GroupServerError('refused', AWAY[away]);
  }
}

/** After a restore one decision is about everything newer here: enough of it is named to recognise it. */
const HELD_LISTED = 20;

/** Which projects this member may use, as last told and applied. Kept in memory, since every command asks. */
class Reach {
  private read: AccessState | null = null;
  constructor(private readonly db: Db) {}

  get state(): AccessState {
    const s = this.read ?? readMeta<AccessState>(this.db, 'access') ?? INITIAL_ACCESS;
    // What a transaction wrote may still be undone.
    if (!this.db.isTransaction) this.read = s;
    return s;
  }
  set state(s: AccessState) {
    writeMeta(this.db, 'access', s);
    this.read = null;
  }
  /**
   * The statements to ask for: those newer than the last manifest applied. While a project is locked without one, those
   * newer than its access, or a statement that did not arrive or verify once would never come again.
   */
  get asksFrom(): number {
    const s = this.state;
    return Math.min(s.appliedEpoch, ...Object.values(s.awaiting));
  }
  /** Until a server has said which projects there are, its directory is the only word on them. */
  has(projectId: string): boolean {
    const s = this.state;
    return s.appliedEpoch < 0 || Object.hasOwn(s.held, projectId);
  }
}

/** Enough to tell the person. */
const ENDED_MAX = 50;
/** How often the time is noted, to see a clock that is set back later. */
const SEEN_EVERY_MS = 60_000;
const AWAY = {
  'offline-period-ended': `The group server has not answered for ${OFFLINE_DAYS.default} days, so this copy is locked until it does. Nothing was removed. Check the network, or ask whoever runs the server whether it runs.`,
  'clock-set-back': 'This computer’s clock is earlier than it was, so this copy is locked until the group server answers. Nothing was removed. Set the clock right, then sync again.',
};

const SETTLED = 'This was settled meanwhile. Open the list again to see how.';

/** Names a value, so a decision can say which one the person saw. */
const markOf = (v: unknown) => createHash('sha256').update(canonical(v)).digest('hex').slice(0, 16);

/** A field's value as text to read. */
/** An idea in a conflict, in words: its status, each field written, and how many papers it builds on (D-148). */
function ideaText(v: unknown): string {
  // Open: an idea a later version added parts to still reads as words (review R5-6k-01).
  if (!isSharedIdea(v, (x) => typeof x === 'string', true)) return fieldText(v);
  const fields = IDEA_FIELDS.flatMap(({ field, label }) => (v.fields[field] ? [`${label}: ${v.fields[field]}`] : []));
  return [`Status: ${v.status}`, ...fields, ...(v.workIds.length ? [`Papers it builds on: ${v.workIds.length}`] : [])].join('\n');
}

function fieldText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(fieldText).join(', ');
  if (typeof v === 'object') {
    const p = v as { given?: unknown; family?: unknown };
    return typeof p.family === 'string' ? `${typeof p.given === 'string' ? `${p.given} ` : ''}${p.family}`.trim() : JSON.stringify(v);
  }
  return String(v);
}

const LOCKED = 'Your access to this group ended. Its papers and files are removed from this computer. Ask an owner of the group to invite you again if you still need it.';

function readMeta<T>(db: Db, key: string): T | null {
  const r = db.prepare('select value from meta where key = ?').get(key) as { value: string } | undefined;
  return r ? (JSON.parse(r.value) as T) : null;
}
function writeMeta(db: Db, key: string, value: unknown): void {
  db.prepare('insert into meta(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, JSON.stringify(value));
}
