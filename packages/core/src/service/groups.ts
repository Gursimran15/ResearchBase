import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/sqlite';
import { FolderGroups, type FolderGroupsHost } from '../folder/groups';
import { plainHttpHere, syncRoute } from '../net/syncRoute';
import { GroupServer, GroupServerError, GroupWorkspace, readInvitation, serverKeyOf, type GroupSync, type ServerIdentity } from './groupServer';
import type { GroupAdminChange, GroupAdminView } from '@researchbase/domain/groupAdmin';
import type { GroupFilesView, GroupShareResult, GroupTransfer, ShareFileInput } from '@researchbase/domain/groupFiles';
import type { GroupLibraryChange, GroupLibraryView } from '@researchbase/domain/groupLibrary';
import type { GroupAuditView } from '@researchbase/domain/groupAudit';
import { KEEP_DEFAULTS, type KeepDefaults, type KeepScope, type KeepSetting } from '@researchbase/domain/groupKeeping';
import type { GroupComputers, GroupDecision, GroupIssues, GroupSchedule, GroupsView, GroupView } from '@researchbase/domain/groups';
import type { PageTextMap } from '@researchbase/domain/pdftext';
import type { AiPrivacyMode, Id, Role, Work } from '@researchbase/domain/types';
import type { ExtractResult } from '../pdf/extract';
import type { StoredFile } from '../pdf/storedFile';
import { ExchangeSchedule, type RunEnd } from './exchangeSchedule';
import { GroupLibraryError } from './groupLibrary';
import type { SharedChange, SharedItem, SharedOverview, SharedScope } from '@researchbase/domain/groupShared';
import type { SecretStore } from './serverSession';
import { checkServer, signInProviders, type GatewayFor, type ServerCheck, type SignInProvider } from './signIn';
import { deviceKeyProblem, KEY_WAY, KEYS_UNREADABLE, KEYS_WITHOUT_PROTECTION, KeySignInError, signInWays, type DeviceKeyHost, type KeyReason, type KeyTokens } from './keySignIn';
import { checkCode } from '@researchbase/domain/keyAccounts';

/**
 * The group servers and workspaces this computer has joined (V02_PLAN increment 9). The list is in the application's
 * own database; each workspace is a folder under `groups/`, apart from `workspaces/`, which holds the personal library:
 * a group's copy is never taken for the person's library, nor put into its backup.
 */
export interface GroupsHost {
  gateway: GatewayFor;
  secrets: SecretStore;
  /** `signal`: the sign-in was given up, and what is asked about it has to end too. */
  openBrowser: (url: string, signal?: AbortSignal) => Promise<boolean>;
  deviceName: string;
  /** This computer's keys for servers without a sign-in provider (ADR 0052), kept by the main process. */
  deviceKey?: DeviceKeyHost;
  log: (e: unknown) => void;
  /** What `view` gives has changed. Told a moment later and once for many changes. */
  onChange?: () => void;
  /**
   * A member's access to some papers of a group ended, or to all (`null`): what is kept elsewhere about them has to go.
   * Told again until it did not throw, also for papers told of before.
   */
  onGone?: (from: { workspaceId: string; memberId: string; name: string }, papers: readonly Id[] | null) => void;
  /** This computer's keys for groups in a shared folder (ADR 0062 §8), kept by the main process; without them no folder group opens. */
  folderKeys?: FolderGroupsHost['keys'];
  /** Tests only: how a shared folder is reached (a stand-in's faults); the disk otherwise. */
  folderFs?: FolderGroupsHost['folderFs'];
}

interface Joined extends ServerIdentity {
  workspaceId: string;
  memberId: string;
  name: string;
  /** Redeemed, and waiting for an administrator: nothing is kept here yet. */
  pending: boolean;
  /** Earlier memberships of the same workspace, whose locked folders are still here. */
  earlier?: string[];
  /** Joined with this computer's key (ADR 0052). */
  key?: boolean;
}
/** A membership whose copy the person took off this computer: whether it ended is asked when the group is here again. */
interface Left { origin: string; workspaceId: string; memberId: string }
interface Known {
  /** This computer as each server knows it, by origin. */
  servers: Record<string, { serverKey: string; deviceId: string; key?: boolean }>;
  joined: Joined[];
  schedule?: GroupSchedule;
  keep?: KeepDefaults;
  left?: Left[];
}

/** `opened` is false when the copy here could not be opened, which no later exchange changes by itself. */
export type ExchangeResult = Record<string, GroupSync | { status: 'pending' } | { status: 'failed'; opened: boolean }>;

const SETTING = 'groups';
/** Said where a key's session ended because it signed in elsewhere (as the server says it, `keySignIn.ts` on the server). */
const KEY_USED_ELSEWHERE = 'This group was opened with your key on another computer. If that was not you, tell an owner. Sign in again here when you are ready.';
const AUTOMATIC: GroupSchedule = { frequency: 'automatic', minutes: 15 };
/** A folder being removed has this name first, so one left half removed is never opened again. */
const REMOVED = '.removed-';
/**
 * The folder of one membership. Server, workspace and member are all part of its name, and only together: identifiers
 * are the servers' to choose, so a name put together from them could be another group's folder (review M24-02), also on
 * a system that does not tell capital letters from small ones.
 */
export const groupFolder = (m: { origin: string; workspaceId: string; memberId: string }): string =>
  createHash('sha256').update(JSON.stringify([m.origin, m.workspaceId, m.memberId])).digest('hex').slice(0, 40);

/** Many records of one exchange are told to the interface together. */
const TOLD_AFTER_MS = 50;

/** A server's address as the person typed it, as an origin; refused in plain words when it is not one to use. */
function serverAddress(text: string): string {
  const t = text.trim().replace(/\/+$/, '');
  let u: URL | null = null;
  try {
    u = new URL(t);
    syncRoute(u.origin);
    if (u.pathname !== '/' || u.search || u.hash || u.username || u.password) throw new Error('more than an address');
    return u.origin;
  } catch {
    if (u?.protocol === 'http:' && !plainHttpHere(u.hostname)) {
      throw new GroupServerError('invalid', 'This is not the address of a group server that other computers can reach: they reach one over https:// only. Put a web server with a certificate in front of it, as the guide shows, and use its https:// address; on the server\'s own computer, http://127.0.0.1 with the port works too.');
    }
    throw new GroupServerError('invalid', 'This is not the address of a group server. It starts with https:// (or http://127.0.0.1: on the server\'s own computer) and has nothing after the name and port. Check the address you were given.');
  }
}

export class Groups {
  private readonly servers = new Map<string, GroupServer>();
  private readonly open = new Map<string, GroupWorkspace>();

  /** One for each server: what one asks for, or fails at, concerns no other (review M23-03). */
  private readonly schedules = new Map<string, ExchangeSchedule>();
  private choice: GroupSchedule;
  private readonly opening = new Set<string>();
  /** Ends when every workspace joined before was opened, or could not be. */
  readonly opened: Promise<void>;
  private readonly last = new Map<string, GroupView['last']>();
  private shown: GroupsView | null = null;
  private telling: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private signingIn: AbortController | null = null;
  /** Another computer used this computer's key at a server, as its last key sign-in said (ADR52S-01), by origin. */
  private readonly usedElsewhere = new Map<string, { at: string; deviceName: string | null }>();

  /** The groups in a shared folder (D-182): listed, opened and exchanged with the others. */
  readonly folders: FolderGroups | null;

  private constructor(private readonly app: Db, private readonly dataDir: string, private readonly host: GroupsHost) {
    this.folders = host.folderKeys ? new FolderGroups(app, dataDir, { keys: host.folderKeys, ...(host.folderFs ? { folderFs: host.folderFs } : {}), log: host.log, onChange: () => this.changed(), onGone: (from, papers) => this.host.onGone?.(from, papers), defaults: () => this.defaults }) : null;
    const { joined, schedule, keep } = this.known();
    this.choice = schedule ?? AUTOMATIC;
    this.defaults = keep ?? KEEP_DEFAULTS;
    for (const j of joined) if (!j.pending) this.opening.add(j.workspaceId);
    this.opened = Promise.all([...new Set(joined.map((j) => j.origin))].map((origin) => this.openAll(origin, joined.filter((j) => j.origin === origin)))).then(() => this.sweep());
  }

  /** Opens every workspace joined before, without making anyone wait for it (`opened`). */
  static start(app: Db, dataDir: string, host: GroupsHost): Groups {
    return new Groups(app, dataDir, host);
  }

  /** One that cannot be opened is reported and left; the others open. */
  private async openAll(origin: string, joined: readonly Joined[]): Promise<void> {
    await this.turn(origin, async () => {
      // Signed out before this start: said at once, not only after an exchange, which may be never (review M24-06).
      if (joined[0] && !(await this.server(joined[0]).session.kept().catch(() => true))) {
        for (const j of joined) this.last.set(j.workspaceId, { at: new Date().toISOString(), status: 'signed-out', message: null });
      }
      for (const j of joined) {
        if (this.closed) return;
        if (!j.pending) await this.openOne(j).catch((e) => { if (!this.closed) this.host.log(e); });
        await this.endEarlier(j, false);
        this.opening.delete(j.workspaceId);
        this.changed();
      }
    });
    this.scheduleOf(origin).start();
  }

  /** What a removal could not finish, because another program held a file. */
  private sweep(): void {
    try {
      const root = path.join(this.dataDir, 'groups');
      if (this.closed || !fs.existsSync(root)) return;
      for (const name of fs.readdirSync(root)) if (name.startsWith(REMOVED)) fs.rmSync(path.join(root, name), { recursive: true, force: true });
    } catch (e) {
      this.host.log(e);
    }
  }

  private scheduleOf(origin: string): ExchangeSchedule {
    let s = this.schedules.get(origin);
    if (!s) {
      s = new ExchangeSchedule(this.choice, () => this.scheduled(origin), () => this.lastDone(origin));
      if (this.closed) s.stop();
      this.schedules.set(origin, s);
    }
    return s;
  }

  /** The oldest of the last exchanges with a server; null when one of its workspaces never had one. */
  private lastDone(origin: string): number | null {
    const times = this.known().joined.filter((j) => j.origin === origin).flatMap((j) => {
      const w = this.open.get(j.workspaceId);
      return w && !w.locked ? [w.lastDone === null ? NaN : Date.parse(w.lastDone)] : [];
    });
    return times.length && !times.some(Number.isNaN) ? Math.min(...times) : null;
  }

  /** The sign-ins a server accepts, for someone who creates a workspace on it. */
  /** Whether an address leads to a group server, and whether it has a sign-in, as someone sets one up (step 9 of the Run 3 plan). */
  async check(origin: string): Promise<ServerCheck> {
    return checkServer({ origin: serverAddress(origin), gateway: this.host.gateway });
  }

  async providers(origin: string): Promise<SignInProvider[]> {
    return signInProviders({ origin: serverAddress(origin), gateway: this.host.gateway });
  }

  /**
   * What an invitation leads to, to show the person before anything is sent in their name. This computer's key is
   * offered only where the main process can keep and read one (ADR 0052 §1); where the server takes it and this computer
   * cannot, `keyProblem` says why, so a server without a provider is no dead end without a reason (review R4-W5S2-05).
   */
  async look(invitation: string): Promise<{ origin: string; providers: SignInProvider[]; key: boolean; keyProblem?: string }> {
    const { server } = readInvitation(invitation);
    await this.server(server).confirm();
    const ways = await signInWays({ origin: server.origin, gateway: this.host.gateway });
    if (!ways.key) return { origin: server.origin, providers: ways.providers, key: false };
    const state = await this.keyState();
    const problem = state === 'no-host'
      ? 'This version of ResearchBase cannot join a group with this computer’s own key. Update ResearchBase, or ask for a group with a sign-in provider.'
      : state === 'no-protection' ? deviceKeyProblem({ code: 'no-protection' })!.message
        : state === 'unreadable' ? KEYS_UNREADABLE : null;
    return { origin: server.origin, providers: ways.providers, key: !problem, ...(problem ? { keyProblem: problem } : {}) };
  }

  /** Whether this computer can keep and read a key for a group now; null when it can (ADR 0052 §1). */
  async keyState(): Promise<'no-host' | 'no-protection' | 'unreadable' | null> {
    const keys = this.host.deviceKey;
    if (!keys) return 'no-host';
    if (!(await keys.available())) return 'no-protection';
    return (await keys.readable().catch(() => true)) ? null : 'unreadable';
  }

  /**
   * Joins with an invitation, signing in first when this computer is not signed in there. With this computer's key
   * (`KEY_WAY`), `name` is the name the group will see.
   */
  async join(invitation: string, issuer: string, name?: string): Promise<GroupView> {
    const { server: identity, secret } = readInvitation(invitation);
    if (issuer === KEY_WAY) return this.joinWithKey(identity, secret, name ?? '');
    const server = await this.signedIn(identity, issuer);
    const made = await server.join(secret).catch((e: unknown) => {
      throw e instanceof GroupServerError && e.told.code === 'already-member'
        ? new GroupServerError('refused', 'You are already a member of this group. Choose “Add a group you belong to” to have it on this computer too.')
        : e;
    });
    return this.add(server, made.workspaceId, made.memberId, made.status === 'pending');
  }

  /**
   * Joining with this computer's key (ADR 0052 §2). The value of the check code is committed first, its commitment goes
   * with the redemption, and the value is sent once the server has named the membership. A computer that already has an
   * account there signs in and redeems; one that has none spends the invitation in its first sign-in.
   */
  private async joinWithKey(identity: ServerIdentity, secret: string, name: string): Promise<GroupView> {
    const keys = this.keys();
    if (!(await keys.available())) throw deviceKeyProblem({ code: 'no-protection' })!;
    // The same join again, after a lost answer, commits the same value (ADR52S-02).
    const tag = createHash('sha256').update(`researchbase-join\n${identity.origin}\n${secret}`).digest('hex');
    const commitment = await this.viaMain(() => keys.commit(identity.serverKey, tag));
    let server: GroupServer;
    let made: { workspaceId: string; memberId: string; status: 'active' | 'pending' };
    try {
      const r = await this.keySignedIn(identity, { create: true, reason: { invitation: secret, commitment }, name });
      if (!r.t.joined) throw new GroupServerError('not-understood', 'The server’s answer was not understood. Try again; if it stays, tell whoever runs the server.');
      server = r.server;
      made = r.t.joined;
    } catch (e) {
      if (!(e instanceof KeySignInError && e.told === 'account-exists')) throw e;
      server = await this.signedIn(identity, KEY_WAY);
      made = await server.join(secret, commitment, name).catch((x: unknown) => {
        throw x instanceof GroupServerError && x.told.code === 'already-member'
          ? new GroupServerError('refused', 'You are already a member of this group. Choose “Add a group you belong to” to have it on this computer too.')
          : x;
      });
    }
    await this.viaMain(() => keys.bind(identity.serverKey, commitment, made.workspaceId, made.memberId));
    await this.reveal(server, identity.serverKey, made).catch((e: unknown) => this.host.log(e));
    return this.add(server, made.workspaceId, made.memberId, made.status === 'pending', true);
  }

  /**
   * Owner again by a recovery code that the server's administrator set for one group (ADR 0052 §3): presented with this
   * computer's key, on a first sign-in or by an account that exists. The same code again commits the same value, so an
   * answer that was lost is not a second membership.
   */
  async recover(origin: string, code: string, name: string): Promise<GroupView> {
    const identity = await this.identityAt(origin);
    const keys = this.keys();
    if (!(await keys.available())) throw deviceKeyProblem({ code: 'no-protection' })!;
    const tag = createHash('sha256').update(`researchbase-recover\n${identity.origin}\n${code}`).digest('hex');
    const commitment = await this.viaMain(() => keys.commit(identity.serverKey, tag));
    const r = await this.keySignedIn(identity, { create: true, reason: { recoveryCode: code, commitment }, name });
    const made = r.t.owner;
    if (!made) throw new GroupServerError('not-understood', 'The server’s answer was not understood. Try again; if it stays, tell whoever runs the server.');
    await this.viaMain(() => keys.bind(identity.serverKey, commitment, made.workspaceId, made.memberId));
    await this.reveal(r.server, identity.serverKey, made).catch((e: unknown) => this.host.log(e));
    return this.add(r.server, made.workspaceId, made.memberId, false, true);
  }

  /** Sends the value of a key member's check code, once; the same again is done, so it is sent whenever in doubt. */
  private async reveal(server: GroupServer, serverKey: string, m: { workspaceId: string; memberId: string }): Promise<void> {
    const value = await this.keys().value(serverKey, m.workspaceId, m.memberId);
    if (value) await server.reveal(m.workspaceId, m.memberId, value);
  }

  /**
   * The check code a key member reads out to whoever approves them (ADR 0052 §2), made from what this computer keeps;
   * null when this membership has none here. Sends the value first, in case it has not arrived.
   */
  async checkCode(workspaceId: string): Promise<string | null> {
    const j = this.known().joined.find((x) => x.workspaceId === workspaceId);
    if (!j?.key) return null;
    const keys = this.keys();
    const [value, publicKey] = await Promise.all([this.viaMain(() => keys.value(j.serverKey, j.workspaceId, j.memberId)), this.viaMain(() => keys.publicKey(j.serverKey))]);
    if (!value || !publicKey) return null;
    if (j.pending) await this.reveal(this.server(j), j.serverKey, j).catch((e: unknown) => this.host.log(e));
    const digest = async (d: Uint8Array) => new Uint8Array(createHash('sha256').update(d).digest());
    return checkCode(digest, { origin: j.origin, workspaceId: j.workspaceId, memberId: j.memberId, publicKey, value });
  }

  /**
   * The groups this computer joined with its key, where its keys cannot be read here (ADR 0052 §1, review R4-W5S2-01);
   * null when they can be, or when this computer keeps no keys. `no-protection`: the system's protection is not available
   * now, so the keys may well be whole: nothing is offered but to make it available (review R4-W5S2b-01).
   */
  async keysUnreadable(): Promise<{ groups: string[]; reason: 'unreadable' | 'no-protection'; message?: string } | null> {
    const keys = this.host.deviceKey;
    if (!keys) return null;
    const groups = () => this.known().joined.filter((j) => j.key).map((j) => j.name);
    try {
      return (await keys.readable()) ? null : { groups: groups(), reason: 'unreadable' };
    } catch (e) {
      if ((e as { code?: unknown } | null)?.code !== 'no-protection') { this.host.log(e); return null; }
      return { groups: groups(), reason: 'no-protection', message: KEYS_WITHOUT_PROTECTION() };
    }
  }

  /** On the person's explicit choice: the keys that cannot be read are set aside, and the next join makes a new key. */
  async startKeysAgain(): Promise<void> {
    await this.viaMain(() => this.keys().startAgain());
    this.changedNow();
  }

  /** How a server takes sign-ins: its providers, and whether with this computer's key (ADR 0052 §6). */
  async ways(origin: string): Promise<{ providers: SignInProvider[]; key: boolean }> {
    return signInWays({ origin: serverAddress(origin), gateway: this.host.gateway });
  }

  private keys(): DeviceKeyHost {
    if (!this.host.deviceKey) throw new GroupServerError('invalid', 'This computer cannot join a group with its own key. Update ResearchBase, or join with a sign-in the server offers.');
    return this.host.deviceKey;
  }

  /** A request to the main process's keys, its refusals in words. */
  private async viaMain<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (e) {
      throw deviceKeyProblem(e) ?? e;
    }
  }

  /** Signs in with this computer's key; one sign-in at a time, as in the browser. */
  private async keySignedIn(identity: ServerIdentity, o: { create: boolean; reason?: KeyReason; name?: string }): Promise<{ server: GroupServer; t: KeyTokens }> {
    const server = this.server(identity);
    this.signingIn?.abort();
    const mine = new AbortController();
    this.signingIn = mine;
    let t: KeyTokens;
    try {
      t = await server.signInWithKey({ keys: this.keys(), deviceName: this.host.deviceName, signal: mine.signal, ...o });
    } finally {
      if (this.signingIn === mine) this.signingIn = null;
    }
    if (t.usedElsewhere) this.usedElsewhere.set(identity.origin, t.usedElsewhere);
    else this.usedElsewhere.delete(identity.origin);
    await this.afterSignIn(identity, t.deviceId, true);
    // A membership still waiting sends its value again: a server restored from a backup may not have it (review W5S1).
    for (const j of this.known().joined.filter((x) => x.origin === identity.origin && x.key && x.pending)) {
      await this.reveal(server, j.serverKey, j).catch((e: unknown) => this.host.log(e));
    }
    return { server, t };
  }

  /** The server at an address. Without an invitation, one never met is taken at its word about its key. */
  /**
   * The server at an address, with the key it is known by here. `pinned`: the key the wizard wrote (ADR 0052 §1); a
   * server known here by another key is refused, and the key the address announces is not asked for.
   */
  private async identityAt(origin: string, pinned?: string): Promise<ServerIdentity> {
    const at = serverAddress(origin);
    const known = this.known().servers[at]?.serverKey;
    if (pinned && known && known !== pinned) throw new GroupServerError('wrong-server', 'This server is not the one you prepared: its key is different. Ask the person who runs it before you go on.');
    return { origin: at, serverKey: pinned ?? known ?? (await serverKeyOf(at, this.host.gateway)) };
  }

  /**
   * Adds the groups on a server that this person already belongs to: on another computer, or again on this one after
   * their copies were removed. One still listed here is left as it is. Returns the names of those added.
   */
  async attach(origin: string, issuer: string): Promise<string[]> {
    const server = await this.signedIn(await this.identityAt(origin), issuer);
    const { joined } = this.known();
    const missing = (await server.memberships()).filter((m) => !joined.some((j) => j.origin === server.identity.origin && j.workspaceId === m.workspaceId && j.memberId === m.memberId));
    if (!missing.length) throw new GroupServerError('invalid', 'There is no other group of yours on this server. One whose copy is locked here can be added again: remove that copy first.');
    for (const m of missing) await this.add(server, m.workspaceId, m.memberId, m.status === 'pending');
    return missing.map((m) => m.name);
  }

  /** Creates a workspace on a server whose operator allows this account to. There is no invitation to take its key from. */
  async create(origin: string, name: string, issuer: string, o: { creatorCode?: string; personName?: string; serverKey?: string } = {}): Promise<GroupView> {
    const identity = await this.identityAt(origin, o.serverKey);
    if (issuer !== KEY_WAY) {
      const server = await this.signedIn(identity, issuer);
      const made = await server.create(name);
      return this.add(server, made.workspaceId, made.memberId, false);
    }
    // With this computer's key: the creator's code on a first sign-in (the wizard's), then a commitment like any member's.
    const server = o.creatorCode
      ? (await this.keySignedIn(identity, { create: true, reason: { creatorCode: o.creatorCode }, ...(o.personName !== undefined ? { name: o.personName } : {}) })).server
      : await this.signedIn(identity, KEY_WAY);
    const keys = this.keys();
    const commitment = await this.viaMain(() => keys.commit(identity.serverKey));
    const made = await server.create(name, commitment);
    await this.viaMain(() => keys.bind(identity.serverKey, commitment, made.workspaceId, made.memberId));
    await this.reveal(server, identity.serverKey, made).catch((e: unknown) => this.host.log(e));
    return this.add(server, made.workspaceId, made.memberId, false, true);
  }

  /** Ends a sign-in that waits for the browser. What was asked for with it does not happen. */
  cancelSignIn(): void {
    this.signingIn?.abort();
  }

  /** Signs in again at a server already joined, after its sign-in ended or this computer was removed there. */
  async signInAgain(origin: string, issuer: string): Promise<void> {
    const known = this.known().servers[origin];
    if (!known) throw new GroupServerError('invalid', 'This computer has not joined that server. Join it with an invitation first.');
    await this.signedIn({ origin, serverKey: known.serverKey }, issuer);
    this.scheduleOf(origin).start();
  }

  private joinedServer(origin: string): ServerIdentity {
    const known = this.known().servers[origin];
    if (!known) throw new GroupServerError('invalid', 'This computer has not joined that server. Join it with an invitation first.');
    return { origin, serverKey: known.serverKey };
  }

  /** The person's computers at a server, asked of it each time and not kept. */
  async computers(origin: string): Promise<GroupComputers> {
    const { account, computers } = await this.server(this.joinedServer(origin)).computers();
    return { account, computers };
  }

  /** Removes another computer of the person's, after they signed in for it through the browser. */
  async removeComputer(origin: string, id: string, issuer: string): Promise<void> {
    const server = this.server(this.joinedServer(origin));
    await this.inBrowser(server.identity, issuer, (o) => server.removeComputer(id, o));
  }

  /**
   * Ends this computer's sign-in at a server. The copies of its groups stay and can be read; nothing is exchanged until
   * someone signs in again. False when the server could not be told, so that its side of the sign-in runs out by itself.
   */
  async signOut(origin: string): Promise<boolean> {
    const { servers, joined } = this.known();
    const known = servers[origin];
    if (!known) throw new GroupServerError('invalid', 'This computer has not joined that server. Join it with an invitation first.');
    this.signOuts.set(origin, (this.signOuts.get(origin) ?? 0) + 1);
    const told = await this.server({ origin, serverKey: known.serverKey }).session.signOut();
    for (const j of joined) {
      if (j.origin === origin && !this.open.get(j.workspaceId)?.locked) this.last.set(j.workspaceId, { at: new Date().toISOString(), status: 'signed-out', message: null });
    }
    this.changedNow();
    return told;
  }

  /**
   * Takes a group off this computer: its copy, and those of earlier memberships, are deleted, with what was not sent.
   * On the server nothing changes: the person stays a member. With the last group of a server, its sign-in ends too.
   * `forgetKey`, the person's explicit choice for the last group joined with this computer's key under that server key:
   * the key is deleted as well, so this computer comes back only with a new invitation, as a new member (ADR 0052 §1,
   * review R4-W5S2-03).
   */
  async remove(workspaceId: string, o: { forgetKey?: boolean } = {}): Promise<void> {
    if (this.folders?.has(workspaceId)) {
      await this.folders.forget(workspaceId);
      this.changedNow();
      return;
    }
    const listed = () => this.known().joined.find((j) => j.workspaceId === workspaceId);
    const origin = listed()?.origin;
    if (!origin) throw new GroupServerError('invalid', 'This group is not on this computer any more, so nothing needs removing.');
    const forget = o.forgetKey ? listed()! : null;
    if (forget && !forget.key) throw new GroupServerError('invalid', 'This group was not joined with this computer’s key, so there is no key to delete. Remove the group without it.');
    if (forget && this.known().joined.some((j) => j.key && j.serverKey === forget.serverKey && j.workspaceId !== workspaceId)) {
      throw new GroupServerError('refused', 'Another group on this computer uses the same key. Remove that group first, or keep the key.');
    }
    await this.turn(origin, async () => {
      const j = listed();
      if (!j) return;
      // What was written about its papers is told first that access ended, when that could not be done before (review M29-05).
      if (this.open.get(workspaceId)?.stillOwes()) throw new GroupServerError('refused', 'What you wrote about papers of this group could not be moved to your library. Start ResearchBase again and then remove the group.');
      this.shut(workspaceId);
      try {
        for (const memberId of [...(j.earlier ?? []), j.memberId]) await this.discardFolder({ origin, workspaceId, memberId });
      } catch (e) {
        this.host.log(e);
        if (!j.pending) await this.openOne(j).catch((x) => this.host.log(x));
        this.changedNow();
        throw new GroupServerError('refused', 'Another program is using the files of this group. Close it and try again; the group is still here.');
      }
      const k = this.known();
      const members = j.pending ? [] : [...(j.earlier ?? []), j.memberId];
      this.keep({ ...k, joined: k.joined.filter((x) => x.workspaceId !== workspaceId), left: [...(k.left ?? []).filter((x) => x.workspaceId !== workspaceId || x.origin !== origin || !members.includes(x.memberId)), ...members.map((memberId) => ({ origin, workspaceId, memberId }))] });
      this.last.delete(workspaceId);
    });
    const { servers, joined } = this.known();
    if (!joined.some((j) => j.origin === origin)) {
      this.schedules.get(origin)?.stop();
      this.schedules.delete(origin);
      // The server is told when it can be reached; nobody waits for that.
      const out = this.server({ origin, serverKey: servers[origin]!.serverKey }).session.signOut().catch((e) => { if (!this.closed) this.host.log(e); });
      // A key deleted after its session was ended, so the server does not wait for a refresh that will not come.
      if (forget) await out;
    }
    if (forget) await this.viaMain(() => this.keys().forget(forget.serverKey));
    this.changedNow();
  }

  /** Renamed first, which happens whole or not at all; deleted then, or at a later start. */
  private async discardFolder(m: { origin: string; workspaceId: string; memberId: string }): Promise<void> {
    const dir = this.folder(m);
    if (!fs.existsSync(dir)) return;
    const gone = path.join(path.dirname(dir), `${REMOVED}${randomUUID()}`);
    for (const wait of [50, 200, 800, null]) {
      try {
        fs.renameSync(dir, gone);
        break;
      } catch (e) {
        // Windows: a scanner may hold a file for a moment after it was closed.
        if (wait === null) throw e;
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    await fs.promises.rm(gone, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch((e) => this.host.log(e));
  }

  private folder(m: { origin: string; workspaceId: string; memberId: string }): string {
    return path.join(this.dataDir, 'groups', groupFolder(m));
  }

  list(): GroupView[] {
    return [...this.known().joined.map((j) => this.view(j)), ...(this.folders?.list() ?? [])];
  }

  /** For the interface: the same object until something in it changed. */
  get forShow(): GroupsView {
    this.shown ??= { groups: this.list(), schedule: this.choice, keep: this.defaults, ...(this.transfers.size ? { transfers: [...this.transfers.values()].map((t) => t.shown) } : {}) };
    return this.shown;
  }

  setSchedule(schedule: GroupSchedule): void {
    this.keep({ ...this.known(), schedule });
    this.choice = schedule;
    for (const s of this.schedules.values()) s.set(schedule);
    this.changedNow();
  }

  /** Exchanges now because the person asked; ends when it is over, its result shown at once, not after the change notice's delay (R6-7, as `changedNow`). */
  async now(): Promise<void> {
    await Promise.all([...this.origins().map((o) => this.scheduleOf(o).now()), this.folders?.exchange()]);
    if (this.telling) { clearTimeout(this.telling); this.telling = null; }
    this.changedNow();
  }

  private origins(): string[] {
    return [...new Set(this.known().joined.map((j) => j.origin))];
  }

  issues(workspaceId: string): GroupIssues {
    return this.mustHave(workspaceId).issues();
  }

  decide(workspaceId: string, decision: GroupDecision): void {
    const w = this.mustHave(workspaceId);
    w.decide(decision);
    this.changedNow();
    if (this.folders?.has(workspaceId)) void this.folders.soon(workspaceId).catch((e) => this.host.log(e));
    else this.scheduleOf(w.kept.origin).wrote();
  }

  // ---------------------------------------------------------------- papers

  library(workspaceId: string): GroupLibraryView {
    return this.mustHave(workspaceId).libraryView();
  }
  /** The papers of `library` alone. */
  paperIds(workspaceId: string): Id[] {
    return this.mustHave(workspaceId).library.paperIds();
  }
  paper(workspaceId: string, workId: Id): Work {
    return this.told(() => this.mustHave(workspaceId).library.paper(workId));
  }
  addPapers(workspaceId: string, works: readonly Work[], projectId: Id, folderId: Id | null): { added: number; placed: number; already: number; pairs: [Id, Id][] } {
    return this.told(() => {
      const w = this.mustHave(workspaceId);
      w.mustKeep(projectId, folderId);
      return w.library.add(works, projectId, folderId);
    });
  }
  changeLibrary(workspaceId: string, change: GroupLibraryChange): void {
    this.told(() => {
      const w = this.mustHave(workspaceId);
      if (change.do === 'file') w.mustKeep(change.projectId, change.folderId);
      w.library.change(change);
    });
  }
  shared(workspaceId: string, scope: SharedScope): SharedItem[] {
    return this.mustHave(workspaceId).shared.view(scope);
  }
  overview(workspaceId: string): SharedOverview {
    const w = this.mustHave(workspaceId);
    return { ...w.shared.overview(), ...(w.wordsAway ? { partial: true as const } : {}) };
  }
  changeShared(workspaceId: string, change: SharedChange): Id | null {
    return this.told(() => this.mustHave(workspaceId).shared.change(change));
  }
  // ---------------------------------------------------------------- what this computer keeps (ADR 0024)

  private defaults: KeepDefaults;
  /** Null: what is above it decides. What is wanted again is asked of the server; until that answers it is not here. */
  keepScope(workspaceId: string, scope: KeepScope, setting: KeepSetting | null): void {
    const w = this.mustHave(workspaceId);
    this.follow(w, w.keep(scope, setting));
    this.changedNow();
  }
  keepDefaults(defaults: KeepDefaults): void {
    this.keep({ ...this.known(), keep: defaults });
    this.defaults = defaults;
    // A folder group's too (M5): the computer's defaults are the same for both ways of sharing.
    for (const w of [...this.open.values(), ...(this.folders?.workspaces() ?? [])]) this.follow(w, w.applyKeeping());
    this.changedNow();
  }
  private follow(w: GroupWorkspace, ask: boolean): void {
    if (ask) this.askSoon(w);
    else this.keepUp(w);
  }
  dropCopies(workspaceId: string): void {
    this.mustHave(workspaceId).dropCopies();
    this.changedNow();
  }
  /** After the exchange under way, if there is one: both write what the server said. */
  async borrow(workspaceId: string, scope: SharedScope): Promise<void> {
    await this.withServer(workspaceId, (w) => this.turn(w.kept.origin, () => w.borrow(scope)), false);
    this.changed();
  }
  giveBack(workspaceId: string, scope: SharedScope): void {
    this.workspace(workspaceId)?.giveBack(scope);
  }
  private keepUp(w: GroupWorkspace): void {
    void w.keepUp(() => this.changed()).catch((e) => { if (!this.closed) this.host.log(e); });
  }

  private told<T>(f: () => T): T {
    try {
      return f();
    } catch (e) {
      throw e instanceof GroupLibraryError ? new GroupServerError('invalid', e.message) : e;
    }
  }

  // ---------------------------------------------------------------- members, invitations, projects

  admin(workspaceId: string): Promise<GroupAdminView> {
    return this.withServer(workspaceId, (w) => w.admin(), false);
  }
  audit(workspaceId: string, projectId: Id | null, before: number | null): Promise<GroupAuditView> {
    return this.withServer(workspaceId, (w) => w.audit(projectId, before), false);
  }
  changeAdmin(workspaceId: string, change: GroupAdminChange): Promise<void> {
    return this.withServer(workspaceId, (w) => w.changeAdmin(change), true);
  }
  invite(workspaceId: string, o: { role: Role; days: number; email: string | null }): Promise<{ invitation: string; expiresAt: string }> {
    return this.withServer(workspaceId, (w) => w.invite(o), false);
  }
  /**
   * After a change, which may show or hide projects, and after a refusal, which may mean that this member's access ended,
   * the server is asked what is new in this group: only that brings the signed statement. What waits to be sent is not
   * sent by it: when that goes is the person's choice (REQ-SYNC-11, review M25-05).
   */
  private async withServer<T>(workspaceId: string, f: (w: GroupWorkspace) => Promise<T>, changes: boolean): Promise<T> {
    const w = this.mustHave(workspaceId);
    try {
      const r = await f(w);
      if (changes) this.askSoon(w);
      return r;
    } catch (e) {
      if (e instanceof GroupServerError && e.code === 'refused') this.askSoon(w);
      throw e;
    }
  }
  private askSoon({ kept: { origin, workspaceId } }: GroupWorkspace): void {
    // A folder group has its own loop, which writes at most every five minutes (ADR 0062 §9): no server schedule for it.
    if (this.folders?.has(workspaceId)) {
      if (!this.closed) void this.folders.soon(workspaceId).catch((e) => this.host.log(e));
      return;
    }
    if (!this.closed && !this.scheduleOf(origin).resting) void this.exchangeWith(origin, workspaceId).catch((e) => this.host.log(e));
  }

  // ---------------------------------------------------------------- files

  /** A paper's files: asked of the server, or as it last listed them. */
  files(workspaceId: string, workId: Id, ask: boolean): Promise<GroupFilesView> {
    // What may be opened can be different now.
    return this.withServer(workspaceId, (w) => w.filed((f) => (ask ? f.versions(workId) : f.last(workId))), false).finally(() => { if (ask) this.changed(); });
  }
  shareFile(workspaceId: string, source: { path: string; sha256: string; size: number; fileName: string }, o: ShareFileInput): Promise<GroupShareResult> {
    if ([...this.transfers.values()].some((t) => t.shown.direction === 'up' && t.shown.workspaceId === workspaceId)) {
      throw new GroupServerError('invalid', 'Another file is being sent to this group. Wait for it, or cancel it first.');
    }
    return this.transfer(workspaceId, o.workId, 'up', source.fileName, (w, onPart, signal) => w.filed((f) => f.share(source, o, onPart, signal)));
  }
  openFile(workspaceId: string, workId: Id, versionId: Id): Promise<{ bytes: Uint8Array; fileName: string; internalOnly: boolean }> {
    return this.transfer(workspaceId, workId, 'down', '', (w, onPart, signal) => w.filed((f) => f.open(workId, versionId, onPart, signal)));
  }
  /** A shared PDF's text, read here when it is opened first. */
  fileText(workspaceId: string, workId: Id, versionId: Id, read: (file: StoredFile) => Promise<ExtractResult>): Promise<PageTextMap> {
    return this.transfer(workspaceId, workId, 'down', '', (w, onPart, signal) => w.filed((f) => f.text(workId, versionId, read, onPart, signal)));
  }
  /** The same, only if it was read before and may be used now by this membership. */
  textHere(workspaceId: string, memberId: string, workId: Id, versionId: Id): PageTextMap | null {
    // A server's group or a folder group's (M4: a folder group's paper read offline was refused here).
    const w = this.workspace(workspaceId);
    return w && w.kept.memberId === memberId ? w.textHere(workId, versionId) : null;
  }
  /** Whose copy of a group is open here. */
  membership(workspaceId: string): { memberId: string; name: string } {
    const { memberId, name } = this.mustHave(workspaceId).kept;
    return { memberId, name };
  }
  /** The versions of a paper this membership may open now, as the server last listed them. */
  readable(workspaceId: string, memberId: string, workId: Id): GroupFilesView['versions'] {
    const w = this.workspace(workspaceId);
    return w && w.kept.memberId === memberId ? w.readable(workId) : [];
  }
  /** Where a model may read a paper, and who says so; null when this membership's copy cannot be used here now. */
  aiRule(workspaceId: string, memberId: string, workId: Id): { mode: AiPrivacyMode; project: string | null } | null {
    const w = this.workspace(workspaceId);
    return w && w.kept.memberId === memberId ? w.aiRule(workId) : null;
  }
  /** A paper as the group has it now; null while this membership's copy cannot be used here, or does not have it. */
  paperNow(workspaceId: string, memberId: string, workId: Id): Work | null {
    const w = this.workspace(workspaceId);
    return w && w.kept.memberId === memberId ? w.paperNow(workId) : null;
  }
  withdrawFile(workspaceId: string, grantId: Id): Promise<void> {
    return this.withServer(workspaceId, (w) => w.filed((f) => f.withdraw(grantId)), false);
  }
  /** The person no longer wants it. Of an upload the server keeps nothing. */
  cancelTransfer(id: string): void {
    this.transfers.get(id)?.stop.abort();
  }

  private readonly transfers = new Map<string, { shown: GroupTransfer; stop: AbortController }>();
  private async transfer<T>(workspaceId: string, workId: Id, direction: GroupTransfer['direction'], fileName: string, f: (w: GroupWorkspace, onPart: (done: number, of: number) => void, signal: AbortSignal) => Promise<T>): Promise<T> {
    const id = randomUUID();
    const t = { shown: { id, workspaceId, workId, direction, fileName, done: 0, of: 0 }, stop: new AbortController() };
    this.transfers.set(id, t);
    this.changedNow();
    try {
      return await this.withServer(workspaceId, (w) => f(w, (done, of) => {
        t.shown = { ...t.shown, done, of };
        this.changed();
      }, t.stop.signal), false);
    } catch (e) {
      throw t.stop.signal.aborted ? new GroupServerError('invalid', 'Cancelled.') : e;
    } finally {
      this.transfers.delete(id);
      this.changedNow();
    }
  }

  workspace(workspaceId: string): GroupWorkspace | null {
    return this.open.get(workspaceId) ?? this.folders?.workspace(workspaceId) ?? null;
  }

  /** Exchanges with every server side by side. A workspace approved meanwhile is opened; one's failure never stops another's. */
  async exchange(): Promise<ExchangeResult> {
    const [servers, folders] = await Promise.all([
      Promise.all(this.origins().map((o) => this.exchangeWith(o))),
      this.folders?.exchange() ?? Promise.resolve({} as Record<string, GroupView['last']>),
    ]);
    const fromFolders: ExchangeResult = {};
    for (const [id, last] of Object.entries(folders)) fromFolders[id] = last ? ({ status: last.status, ...(last.message ? { reason: last.message, message: last.message } : {}) } as ExchangeResult[string]) : { status: 'pending' };
    return Object.assign({}, ...servers, fromFolders) as ExchangeResult;
  }

  private async scheduled(origin: string): Promise<RunEnd> {
    const out = Object.values(await this.exchangeWith(origin));
    const waits = out.map((r) => (r.status === 'later' ? (r.retryAfterMs ?? 0) : 0));
    // Only what a later try may change by itself counts as a failure.
    return { ok: !out.some((r) => r.status === 'later' || (r.status === 'failed' && r.opened)), retryAfterMs: Math.max(0, ...waits) };
  }

  /** How often the person signed out at each server: an exchange that one overtook says nothing over it. */
  private readonly signOuts = new Map<string, number>();

  /** With every group of a server; or, for `only` one, asking without sending. */
  private exchangeWith(origin: string, only?: string): Promise<ExchangeResult> {
    return this.turn(origin, async () => {
      const out: ExchangeResult = {};
      const signOuts = this.signOuts.get(origin);
      const here = this.known().joined.filter((j) => j.origin === origin);
      for (const j of here) {
        if (this.closed) return out;
        if (only && j.workspaceId !== only) continue;
        const r = (out[j.workspaceId] = await this.exchangeOne(j, !only));
        await this.endEarlier(j, true);
        // Asked without sending, it was no exchange to tell of, unless something stands in the way.
        const tell = r.status === 'locked' || (signOuts === this.signOuts.get(origin) && !(only && r.status === 'done'));
        if (tell) this.last.set(j.workspaceId, { at: new Date().toISOString(), status: r.status, message: 'message' in r ? r.message : 'reason' in r ? r.reason : null });
        this.changed();
      }
      // Told to every workspace it concerns: the sign-in of a removed computer is kept no longer.
      if (here.length && here.every((j) => j.pending || this.open.get(j.workspaceId)?.locked)) {
        await this.server(here[0]!).session.forgetRemoved(Object.values(out).some((r) => r.status === 'locked' && r.computerRemoved)).catch((e) => { if (!this.closed) this.host.log(e); });
      }
      return out;
    });
  }

  private async exchangeOne(j: Joined, send: boolean): Promise<ExchangeResult[string]> {
    let opened = true;
    try {
      if (j.pending) {
        const status = await this.approval(j);
        if (status === 'pending') return { status: 'pending' };
        if (status === 'none') return { status: 'refused', message: 'The group no longer lists your request. Ask an administrator for a new invitation.' };
      }
      let w = this.open.get(j.workspaceId);
      if (!w) {
        opened = false;
        w = await this.openOne(j);
        opened = true;
      }
      const before = w.leftOut;
      const r = await w.exchange(send);
      // A member here can be set back to waiting by the server, as after a restore without the ledger (ADR 0052 §3): it
      // then refuses the exchange. Asked, it says so, and the screen shows that again, with the check code of a key
      // member to read out (review R4-W5S2-06). What the computer holds stays; the exchange goes on once approved.
      if (r.status === 'refused' && (await this.approval(j).catch(() => null)) === 'pending') {
        j.pending = true;
        const k = this.known();
        this.keep({ ...k, joined: k.joined.map((x) => (x.workspaceId === j.workspaceId ? { ...x, pending: true } : x)) });
        if (j.key) await this.reveal(this.server(j), j.serverKey, j).catch((e: unknown) => this.host.log(e));
        return { status: 'pending' };
      }
      // Nobody waits for files.
      if (r.status === 'done') this.keepUp(w);
      if (w.leftOut > before) this.host.log(new Error(`${w.leftOut} records of a group are not shown: something else here has their identifiers`));
      return r;
    } catch (e) {
      // What the server said, or did not say, about the account itself. The person is told; it is no fault to look for.
      if (e instanceof GroupServerError) {
        switch (e.code) {
          case 'signed-out': return { status: 'signed-out' };
          case 'unreachable': return { status: 'later', reason: e.message, retryAfterMs: e.told.retryAfterMs ?? null };
          case 'not-allowed': return { status: 'not-allowed', reason: e.message };
          case 'not-understood': case 'wrong-server': return { status: 'not-understood', reason: e.message };
          default: return { status: 'refused', message: e.message };
        }
      }
      // Closing ResearchBase ends an exchange under way; that is no failure, and it goes on at the next start.
      if (!this.closed) this.host.log(e);
      return { status: 'failed', opened };
    }
  }

  close(): void {
    this.closed = true;
    this.signingIn?.abort();
    for (const s of this.schedules.values()) s.stop();
    if (this.telling) clearTimeout(this.telling);
    for (const w of this.open.values()) w.close();
    this.open.clear();
    this.folders?.close();
  }

  // ---------------------------------------------------------------- inside

  /** After a command of the person's: its result shows at once. */
  private changedNow(): void {
    this.shown = null;
    if (!this.closed) this.host.onChange?.();
  }

  private changed(): void {
    this.shown = null;
    if (this.closed || this.telling || !this.host.onChange) return;
    this.telling = setTimeout(() => { this.telling = null; this.host.onChange!(); }, TOLD_AFTER_MS);
  }

  private mustHave(workspaceId: string): GroupWorkspace {
    const w = this.open.get(workspaceId) ?? this.folders?.workspace(workspaceId);
    if (!w) throw new GroupServerError('invalid', 'This group workspace is not open on this computer. Open it again in Groups.');
    return w;
  }

  private readonly queues = new Map<string, Promise<unknown>>();
  /** One thing at a time with each server: a database is never closed and opened again under an exchange writing to it. */
  private turn<T>(origin: string, f: () => Promise<T>): Promise<T> {
    const mine = (this.queues.get(origin) ?? Promise.resolve()).then(f);
    this.queues.set(origin, mine.catch(() => undefined));
    return mine;
  }

  private shut(workspaceId: string): void {
    this.open.get(workspaceId)?.close();
    this.open.delete(workspaceId);
  }

  /**
   * The server with this computer signed in: as it is when the server still takes that, otherwise through the browser.
   * `issuer` names one of the server's providers; where it is and as whom this program signs in is the server's to say.
   */
  private async signedIn(identity: ServerIdentity, issuer: string): Promise<GroupServer> {
    const server = this.server(identity);
    // Without its entry in the list it is not known which device this computer is there, and so whose removal to believe.
    if (this.known().servers[identity.origin] && (await server.accepted())) {
      this.notSignedOut(identity.origin);
      return server;
    }
    if (issuer === KEY_WAY) return (await this.keySignedIn(identity, { create: false })).server;
    const deviceId = await this.inBrowser(identity, issuer, (o) => server.signIn(o));
    await this.afterSignIn(identity, deviceId, false);
    return server;
  }

  /** What a new sign-in changes here: which device this computer is at the server, and the copies that learn it. */
  private async afterSignIn(identity: ServerIdentity, deviceId: string, key: boolean): Promise<void> {
    const k = this.known();
    k.servers[identity.origin] = { serverKey: identity.serverKey, deviceId, ...(key ? { key: true } : {}) };
    this.keep(k);
    // The workspaces kept from this server learn which device this computer is now.
    await this.turn(identity.origin, async () => {
      for (const j of this.known().joined) {
        if (j.origin !== identity.origin) continue;
        if (j.pending) continue;
        this.shut(j.workspaceId);
        await this.openOne(j).catch((e) => this.host.log(e));
      }
    });
    this.notSignedOut(identity.origin);
  }

  /** One sign-in at a time: a new one takes the place of one left in the browser. */
  private async inBrowser<T>(identity: ServerIdentity, issuer: string, f: (o: { provider: SignInProvider; deviceName: string; openBrowser: GroupsHost['openBrowser']; signal: AbortSignal }) => Promise<T>): Promise<T> {
    const provider = (await signInProviders({ origin: identity.origin, gateway: this.host.gateway })).find((p) => p.issuer === issuer);
    if (!provider) throw new GroupServerError('invalid', 'This group server does not accept that sign-in. Choose one of the ways it offers.');
    this.signingIn?.abort();
    const mine = new AbortController();
    this.signingIn = mine;
    try {
      return await f({ provider, deviceName: this.host.deviceName, openBrowser: this.host.openBrowser, signal: mine.signal });
    } finally {
      if (this.signingIn === mine) this.signingIn = null;
    }
  }

  /** “You are signed out” is true no longer; what an exchange says comes with the next. */
  private notSignedOut(origin: string): void {
    for (const j of this.known().joined) if (j.origin === origin && this.last.get(j.workspaceId)?.status === 'signed-out') this.last.delete(j.workspaceId);
    this.changed();
  }

  /** One connection per server. A server met before must still be the same one, whatever an invitation says. */
  private server(identity: ServerIdentity): GroupServer {
    const known = this.known().servers[identity.origin];
    if (known && known.serverKey !== identity.serverKey) throw new GroupServerError('wrong-server', 'This invitation names another key for a server you already use. Ask the person who runs it before you go on.');
    let s = this.servers.get(identity.origin);
    if (!s || s.identity.serverKey !== identity.serverKey) {
      s = new GroupServer({ origin: identity.origin, serverKey: identity.serverKey }, this.host);
      this.servers.set(identity.origin, s);
    }
    return s;
  }

  private async add(server: GroupServer, workspaceId: string, memberId: string, pending: boolean, key = this.known().servers[server.identity.origin]?.key === true): Promise<GroupView> {
    const name = (await server.memberships()).find((m) => m.workspaceId === workspaceId)?.name ?? 'Group workspace';
    const j: Joined = { ...server.identity, workspaceId, memberId, name, pending, ...(key ? { key: true } : {}) };
    // Identifiers are the servers' to choose: one must not take the place of another's group.
    if (this.known().joined.some((x) => x.workspaceId === workspaceId && x.origin !== j.origin)) throw new GroupServerError('not-understood', 'This server names a group you have from another server. It was not added. Check the address of the server.');
    // Joined again after a removal: this membership has its own folder; what the earlier one held is ended below.
    await this.turn(j.origin, async () => {
      this.shut(workspaceId);
      this.last.delete(workspaceId);
      const k = this.known();
      const was = k.joined.find((x) => x.workspaceId === workspaceId);
      // With those whose copies were taken off this computer: notes on their papers may still be here (review M29-05).
      const [left, others] = [(k.left ?? []).filter((x) => x.workspaceId === workspaceId && x.origin === j.origin), (k.left ?? []).filter((x) => x.workspaceId !== workspaceId || x.origin !== j.origin)];
      const earlier = [...new Set([...left.map((x) => x.memberId), ...(was ? [...(was.earlier ?? []), was.memberId] : [])])].filter((m) => m !== memberId);
      if (earlier.length) j.earlier = earlier;
      this.keep({ ...k, left: others, joined: [...k.joined.filter((x) => x.workspaceId !== workspaceId), j] });
      if (!pending) await this.openOne(j);
    });
    this.changedNow();
    this.scheduleOf(j.origin).start();
    // Now and not only at the next exchange, which may be never; nobody waits for it.
    void this.turn(j.origin, () => this.endEarlier(j, true));
    return this.view(j);
  }

  /**
   * Ends the copies of earlier memberships in a group (review M26-03). One that had not heard of its end asks as the member
   * it was, and gets the signed statement that removes everything; then its folder goes too. Nothing is removed on less:
   * without the statement it stays as it is, never opened for anyone, until a later exchange. `ask`: the server may be asked.
   * One without a folder was taken off this computer by the person: it is asked the same way, in an empty one.
   */
  private async endEarlier(j: Joined, ask: boolean): Promise<void> {
    for (const memberId of j.earlier ?? []) {
      if (this.closed) return;
      const folder = { origin: j.origin, workspaceId: j.workspaceId, memberId };
      try {
        const there = fs.existsSync(this.folder(folder));
        const deviceId = this.known().servers[j.origin]?.deviceId;
        if (there || (ask && deviceId)) {
          const server = this.server(j);
          const { name, origin, serverKey, workspaceId } = j;
          const w = await GroupWorkspace.open({ ...(there ? {} : { kept: { workspaceId, memberId, name, origin, serverKey, deviceId: deviceId! } }), dir: this.folder(folder), gateway: this.host.gateway, token: (r) => server.session.token(r), log: this.host.log, onGone: this.goneFrom({ ...j, memberId }) });
          let unsent = 0;
          try {
            if (ask && !w.locked) await w.exchange(false);
            if (!w.locked || w.owes) continue;
            unsent = w.ended[0]?.unsent ?? 0;
          } finally {
            w.close();
          }
          // What went unsent is told where the person looks now; until that is open, the old folder remembers it.
          const now = this.open.get(j.workspaceId);
          if (!now) continue;
          if (unsent && !now.locked) now.noteEarlier(memberId, unsent);
          await this.discardFolder(folder);
        } else continue;
        const k = this.known();
        this.keep({ ...k, joined: k.joined.map((x) => (x.workspaceId === j.workspaceId ? { ...x, earlier: (x.earlier ?? []).filter((m) => m !== memberId) } : x)) });
        this.changed();
      } catch (e) {
        if (!this.closed) this.host.log(e);
      }
    }
  }

  private goneFrom({ workspaceId, memberId, name }: Joined): (papers: readonly Id[] | null) => void {
    return (papers) => this.host.onGone?.({ workspaceId, memberId, name }, papers);
  }

  private async approval(j: Joined): Promise<'active' | 'pending' | 'none'> {
    const m = (await this.server(j).memberships()).find((x) => x.workspaceId === j.workspaceId && x.memberId === j.memberId);
    if (m?.status !== 'active') return m ? 'pending' : 'none';
    j.pending = false;
    const k = this.known();
    this.keep({ ...k, joined: k.joined.map((x) => (x.workspaceId === j.workspaceId ? { ...x, name: m.name, pending: false } : x)) });
    return 'active';
  }

  private async openOne(j: Joined): Promise<GroupWorkspace> {
    const deviceId = this.known().servers[j.origin]?.deviceId;
    if (!deviceId) throw new Error('a group workspace without its server');
    if (this.closed) throw new Error('closed');
    const server = this.server(j);
    const dir = this.folder(j);
    const { workspaceId, memberId, name, origin, serverKey } = j;
    const w = await GroupWorkspace.open({
      dir, gateway: this.host.gateway, token: (r) => server.session.token(r), log: this.host.log, onGone: this.goneFrom(j),
      kept: { workspaceId, memberId, name, origin, serverKey, deviceId }, defaults: () => this.defaults,
      onWrite: () => {
        this.changed();
        // What arrives from the server is written too; only what waits to be sent asks for an exchange.
        this.wrote.add(workspaceId);
        this.wroteSoon ??= setTimeout(() => this.lookAtWrites(), 0);
      },
    });
    if (this.closed) {
      w.close();
      throw new Error('closed');
    }
    this.open.set(workspaceId, w);
    return w;
  }

  private readonly wrote = new Set<string>();
  private wroteSoon: ReturnType<typeof setTimeout> | null = null;
  private lookAtWrites(): void {
    this.wroteSoon = null;
    const ids = [...this.wrote];
    this.wrote.clear();
    for (const id of ids) {
      const w = this.open.get(id);
      if (w && w.counts().waiting > 0) this.scheduleOf(w.kept.origin).wrote();
    }
  }

  private view(j: Joined): GroupView {
    const w = this.open.get(j.workspaceId);
    const away = w?.away ?? null;
    const ended = w?.ended ?? [];
    const restored = w?.restored ?? null;
    const copies = w?.copies ?? null;
    const state = j.pending ? 'pending' : !w ? (this.opening.has(j.workspaceId) ? 'opening' : 'unavailable') : w.locked ? 'locked' : away ? 'away' : 'open';
    const counts = w?.counts() ?? { waiting: 0, held: 0, conflicts: 0 };
    let last = this.last.get(j.workspaceId) ?? null;
    // Signed out because this key signed in on another computer: said so, and not signed in again by itself (ADR 0052 §1).
    if (last?.status === 'signed-out' && this.servers.get(j.origin)?.session.endedElsewhere) last = { ...last, message: KEY_USED_ELSEWHERE };
    const elsewhere = this.usedElsewhere.get(j.origin);
    return {
      workspaceId: j.workspaceId, name: j.name, origin: j.origin, state, ...counts, leftOut: w?.leftOut ?? 0, last, lastDone: w?.lastDone ?? null,
      ...(copies ? { copies } : {}), ...(away ? { away } : {}), ...(ended.length ? { ended } : {}), ...(restored ? { restored } : {}),
      ...(j.key ? { key: true } : {}), ...(elsewhere ? { usedElsewhere: elsewhere } : {}),
    };
  }

  private known(): Known {
    const r = this.app.prepare('select value from setting where key = ?').get(SETTING) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as Known) : { servers: {}, joined: [] };
  }
  private keep(k: Known): void {
    this.app.prepare('insert into setting(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(SETTING, JSON.stringify(k));
  }
}
