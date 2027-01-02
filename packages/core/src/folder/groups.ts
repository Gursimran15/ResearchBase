import fs from 'node:fs';
import path from 'node:path';
import type { FolderPerson, FolderRestricted, GroupView } from '@researchbase/domain/groups';
import type { Id } from '@researchbase/domain/types';
import type { KeepDefaults } from '@researchbase/domain/groupKeeping';
import { readReplica } from './replica';
import type { Db } from '../db/sqlite';
import { GroupWorkspace } from '../service/groupServer';
import { FolderError, nodeFolderFs, TEMP_PREFIX, type FolderFs } from './folderFs';
import { FolderFiles } from './files';
import { addProjectMember, adminGrantOf, approve, caughtUp, grantAdmin, revokeAdmin, forgetOpened, lostComputers, ownComputersIn, writeMarker, unreadOf, cutLost, completeJoin, createGroup, GroupError, heldKeys, invite, inviteDevice, keep, pendingRequests, recoverOwnership, removeDevice, removePerson, removeProjectMember, requestToJoin, restrictProject, setRole, view, writePack, type CutPlan, type GroupRecord, type KeyPort, type PendingRequest, type Ports } from './group';
import { decodeInvitation } from './invitation';
import { MARKER, pathOf, PLACES, type Place } from './layout';
import { emptyLinkState, FolderLink, linkKey, memberIdOf, personName, type LinkState } from './link';
import { applyScan, emptyMemory, noteUnsent, scan } from './scan';

/**
 * The folder groups of this computer (ADR 0062 §7, §14.1; D-182): each one's record, cache and workspace in its own
 * folder of the data folder, and the loop that keeps it up to date. The shared folder is the provider's: it is read and
 * written only through `scan` and the writer, and never holds a database (§9). The workspace is the one a server's group
 * has (D-181), so the window shows a folder group's papers, folders, shared notes and conflicts as it shows a server's.
 */

export interface FolderGroupsHost {
  keys: KeyPort & { available(): Promise<boolean>; forget(group: string): Promise<void> };
  log: (e: unknown) => void;
  onChange?: () => void;
  /**
   * Access to some of the group's papers ended (null: to all of them, the person was removed): what the person wrote
   * about them goes to their library, as for a server's group (ADR 0017). Throws when that could not be done; the
   * workspace says it again later, and removing the group waits for it.
   */
  onGone?: (from: { workspaceId: string; memberId: string; name: string }, papers: readonly Id[] | null) => void;
  /** Seconds between looks at the folder when nothing told of a change (§14.1: 60). */
  everySeconds?: number;
  /** Tests: no file watching, no timer. */
  manual?: boolean;
  /** Tests: the shared folder's port (a folder that refuses writes, say); by default the folder on disk. */
  folderFs?: (root: string) => FolderFs;
  /** What this computer keeps of a group by default, as Settings say (ADR 0024); without, the application's defaults. */
  defaults?: () => KeepDefaults;
}

/** One folder group as the application's database lists it. */
interface Entry {
  workspaceId: string;
  group: string;
  name: string;
  /** The shared folder, as the person chose it. */
  folder: string;
  /** This computer's own folder for the group, under the data folder. */
  dir: string;
}

/** What a look at the folder found, for the window. */
export interface FolderStatus {
  at: string;
  /** Every file the folder lists was read, and none waits for its provider. */
  complete: boolean;
  /** Files the provider has not delivered yet (placeholders, locked, partial). */
  waiting: number;
  /** More than half of what this computer holds is gone from the folder: nothing is published again until the person says. */
  massMissing: boolean;
  /** The folder is not this group's folder, or not reachable (unplugged, signed out of the provider). */
  away: boolean;
  /** Files the replica holds that it cannot open (no key yet, or from someone removed). */
  unreadable: number;
  /**
   * This computer's own files the folder refused at the last look (R6-4-02): its changes, requests and shared files that
   * are only on this computer. They are written again at every look until the folder takes them.
   */
  unsent: number;
  /** Why the folder refused them: no space (`full`), held or not writable (`locked`, also a folder one may only view), or another reason. */
  refused: 'full' | 'locked' | 'other' | null;
  message: string | null;
}

/** What the window says of this computer's files that the folder refused (R6-4-02), with what to do. */
export function unsentMessage(unsent: number, refused: FolderStatus['refused']): string | null {
  if (!unsent) return null;
  const what = `${unsent === 1 ? 'One change of yours is' : `${unsent} changes of yours are`} only on this computer:`;
  if (refused === 'full') return `${what} there is no space left for the shared folder. Free space in your storage provider (or on this disk), then choose Exchange now.`;
  if (refused === 'locked') return `${what} the shared folder refuses ResearchBase\u2019s writes. Check that you may edit the folder in your provider, not only view it, and that no other program holds its files; then choose Exchange now.`;
  return `${what} they could not be written to the shared folder. Check that the folder is still there and that you may edit it, then choose Exchange now.`;
}

export type { FolderPerson } from '@researchbase/domain/groups';

/**
 * A record as a start of the computer finds it (R6-3b-13, R6-3c-09): each wait for keys counts only the time the computer
 * ran. While it was off the provider delivered nothing to it, so the waits are moved on by the time between the last
 * look (`seenAt`) and now; a computer used for a few minutes at a time still reaches the ten minutes. A record without
 * `seenAt` counts its waits from now. The time an epoch has been unknown here (R6-3d-01) is moved on the same way.
 * The application's loop does the same when it wakes after a long gap without a restart (sleep, `resumeWaits`).
 */
export function restartWaits(r: GroupRecord, now: number): GroupRecord {
  if (!r.waits && !r.unknownSince) return r;
  const off = r.seenAt === undefined ? null : Math.max(0, now - r.seenAt);
  const moved = (since: number) => (off === null ? Math.max(since, now) : Math.min(now, since + off));
  return {
    ...r, seenAt: now,
    ...(r.waits ? { waits: Object.fromEntries(Object.entries(r.waits).map(([s, w]) => [s, { ...w, since: moved(w.since) }])) } : {}),
    ...(r.unknownSince ? { unknownSince: Object.fromEntries(Object.entries(r.unknownSince).map(([x, t]) => [x, moved(t)])) } : {}),
  };
}

/**
 * After a creation that was refused (R6-3d-04): removes, inside the folder, ResearchBase's own temporary files and the
 * folders left empty. Nothing else: a file creation did not write is someone else's.
 */
export function tidyAfterRefusal(folder: string): void {
  // Inside ResearchBase's own folders of the layout only (§9): a provider's folder there is left as it is.
  const walk = (dir: string): boolean => {
    let empty = true;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, e.name);
      if (e.isDirectory()) { if (walk(at)) fs.rmdirSync(at); else empty = false; }
      else if (e.isFile() && e.name.startsWith(TEMP_PREFIX)) fs.rmSync(at, { force: true });
      else empty = false;
    }
    return empty;
  };
  for (const place of PLACES) {
    const at = path.join(folder, place);
    if (fs.existsSync(at) && fs.statSync(at).isDirectory() && walk(at)) fs.rmdirSync(at);
  }
}

/** A gap between two looks longer than this is time the computer did not run (asleep, R6-3d-03). */
export const ASLEEP_MS = 5 * 60_000;

/**
 * A record as the loop finds it after `lastLook` (R6-3d-03): when the gap since this process last looked is longer than
 * `ASLEEP_MS`, the computer slept or the process was held; nothing could arrive then, so the waits move on as at a start.
 */
export function resumeWaits(r: GroupRecord, lastLook: number | null, now: number): GroupRecord {
  return lastLook !== null && now - lastLook > ASLEEP_MS ? restartWaits(r, now) : r;
}

/**
 * What the window says of records not shown because their identifier is in two places (R6-3b-06): a copy someone wrote
 * in the group's scope of a project's record (the project's is shown), or one record in two projects (neither is).
 */
export function hiddenMessage(hidden: FolderLink['hidden']): string | null {
  if (!hidden.length) return null;
  const by = [...new Set(hidden.flatMap((h) => h.by))].sort();
  const who = by.length ? ` The records involved were written by ${by.join(', ')}.` : '';
  const copies = hidden.filter((h) => h.shownIn !== null).length;
  const both = hidden.length - copies;
  const parts = [
    copies ? `${copies === 1 ? 'One record is' : `${copies} records are`} held in a project and in the group\u2019s own part under one identifier: the project\u2019s is shown, the other is not.` : '',
    both ? `${both === 1 ? 'One record is' : `${both} records are`} in two projects at once and shown in neither.` : '',
  ].filter(Boolean);
  return `${parts.join(' ')}${who} If you expected to see something that is missing, ask the group\u2019s owner.`;
}

const SETTING = 'folder-groups';
/** The directories of groups removed here whose removal may not have finished (R6-4g-03); kept by a restore (`GROUP_LISTS`). */
const REMOVING = 'folder-groups-removing';

/** Files read from their `.prev`: their next write keeps that copy, as the file itself cannot be read (R6-4b-04). */
const fellBack = new Set<string>();
/** The file, or the copy kept before its last write when the file cannot be read (R6-4-09). */
export const readJson = <T>(file: string): T | null => {
  for (const f of [file, `${file}.prev`]) {
    try {
      const value = JSON.parse(fs.readFileSync(f, 'utf8')) as T;
      if (f === file) fellBack.delete(file);
      else fellBack.add(file);
      return value;
    } catch {
      /* the next one */
    }
  }
  return null;
};
/**
 * Written whole or not at all (R6-4-09): flushed to the disk before it takes the file's place, and the file it replaces
 * kept as `.prev`, so that a crash or a power cut leaves one of the two readable.
 */
export const writeJson = (file: string, value: unknown) => {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(value));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (fs.existsSync(file) && !fellBack.has(file)) fs.copyFileSync(file, `${file}.prev`);
  fs.renameSync(tmp, file);
  fellBack.delete(file);
};

interface Live {
  entry: Entry;
  ports: Ports;
  record: GroupRecord;
  link: FolderLink | null;
  workspace: GroupWorkspace | null;
  status: FolderStatus | null;
  last: GroupView['last'];
  busy: Promise<unknown>;
  watcher: fs.FSWatcher | null;
  hint: ReturnType<typeof setTimeout> | null;
  /** Until when the folder's hints are this computer's own writes (R6-3-05). */
  quietUntil?: number;
  /** When this process last looked at the group: a long gap is time the computer slept (R6-3d-03). */
  lookedAt?: number;
  /** After a recovery: the owner's other computers not yet cut, as the last look found (§8.6). */
  lost?: number;
  /** On an owner's computer: the owner's other computers that still count (R6-3b-08). */
  own?: number;
  /** The founding statement's file name, once read: with the marker, what makes the folder the group's (§9, R6-3b-09). */
  founding?: string | null;
  /** When this computer last wrote its changes to the folder (ms): at most one pack every five minutes (§9 Batching). */
  sentAt: number;
  /** Shared files the folder refused (`place/name`), to join the outbox at the next look (R6-4-02). */
  unsentFiles: Set<string>;
  /** Since when (this computer's clock, at a look) each file the provider has not delivered has waited (R6-4-14). */
  waitingSince?: Map<string, number>;
}

/**
 * What the card says when most of the group's files are gone from the folder (R6-4-05): what ResearchBase does (it
 * publishes none of them again from here, while it still writes what is new) and what the person can do. No choice to
 * publish them all again from this computer exists yet (K-111).
 */
export const MASS_MISSING = 'Most of the group\u2019s files are gone from the shared folder on this computer, so ResearchBase does not publish them again from here. Check that this is the group\u2019s folder and that your provider has finished copying it; if they were deleted, restore them from your provider\u2019s recycle bin (on its website).';

/** A file not delivered for this long since this ResearchBase first found it waiting is named, with what to do (R6-4-14). */
export const STUCK_MS = 30 * 60_000;

/** What the window says of a file the provider has not delivered for `STUCK_MS` (R6-4-14). */
export function stuckMessage(rel: string, more: number): string {
  return `A file of the group\u2019s folder has not arrived on this computer for over half an hour: ${rel}${more ? ` (and ${more} more)` : ''}. In your provider, make the group\u2019s folder available on this computer (for example \u201cAlways keep on this device\u201d), and check that no other program holds the file. If it is not one of the group\u2019s files, delete it in your provider. Until it has arrived or is gone, this computer gives the group\u2019s keys to no new computer, and removing someone or changing a role waits unless you choose to go on now.`;
}

/** §9 Batching: what waits is written at most this often, unless the person asks (Exchange now, a new project, a flow). */
const SEND_EVERY_MS = 5 * 60_000;
/** What the window says this computer cannot read of someone's: keys that can come, and a project it is not in (R6-4f-01). */
const unreadOn = (...a: Parameters<typeof unreadOf>): { unread: number; outside?: number } => {
  const u = unreadOf(...a);
  return { unread: u.waiting, ...(u.outside ? { outside: u.outside } : {}) };
};

/** After this computer wrote keys or statements itself, the folder's hints are not looked at for this long. */
const QUIET_MS = 5_000;

export class FolderGroups {
  private readonly live = new Map<string, Live>();
  /** Groups whose own record on this computer could not be read (R6-4-09): listed as unavailable, and removable. */
  private readonly broken = new Map<string, Entry>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  readonly opened: Promise<void>;

  /** Whether this computer can keep a group's keys with the system's protection (R6-6b-01): asked before a folder is chosen. */
  keysKept(): Promise<boolean> {
    return this.host.keys.available();
  }

  constructor(private readonly app: Db, private readonly dataDir: string, private readonly host: FolderGroupsHost) {
    this.opened = (async () => {
      this.sweep();
      for (const e of this.entries()) {
        await this.openEntry(e).catch((err) => {
          this.host.log(err);
          // Listed once, as unavailable, and removed whole (R6-4b-03): not also as an entry that opened half way.
          const half = this.live.get(e.workspaceId);
          half?.watcher?.close();
          this.live.delete(e.workspaceId);
          this.broken.set(e.workspaceId, e);
        });
      }
      if (!host.manual) this.timer = setInterval(() => void this.look(), (host.everySeconds ?? 60) * 1000);
      this.timer?.unref?.();
    })();
  }

  // ------------------------------------------------------------------ the window's requests

  /**
   * Creates a group in a shared folder (§7.1): the folder must be empty, or hold nothing but what a provider puts in
   * every folder. Returns the recovery code, shown once.
   */
  async create(o: { folder: string; groupName: string; personName: string }): Promise<{ workspaceId: string; recoveryCode: string }> {
    const folder = this.usableFolder(o.folder, 'create');
    const groupName = o.groupName.trim().slice(0, 200);
    const personName = o.personName.trim().slice(0, 200);
    if (!groupName || !personName) throw new GroupError('bad-code', 'Give the group a name, and the name the others will see for you.');
    const dir = this.newDir();
    const ports = this.portsFor(folder, dir);
    let made: Awaited<ReturnType<typeof createGroup>>;
    try {
      made = await createGroup(ports, { groupName, personName });
    } catch (e) {
      // Nothing of a group that was not created stays on this computer (R6-3c-10), nor in the folder: only what creation
      // itself left there, empty folders and its own temporary files, so that creating it again is not refused as a
      // folder that is not empty (R6-3d-04). The person's error is what they see, whatever the tidying meets.
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (x) { this.host.log(x); }
      try { tidyAfterRefusal(folder); } catch (x) { this.host.log(x); }
      const group = (e as { group?: unknown }).group;
      if (typeof group === 'string') await this.host.keys.forget(group).catch((x: unknown) => this.host.log(x));
      throw e;
    }
    const entry = this.add(made.record, groupName, folder, dir);
    await this.openEntry(entry, made.record);
    return { workspaceId: entry.workspaceId, recoveryCode: made.recoveryCode };
  }

  /** Writes an invitation (§7.2); the code goes to the person by another way than the folder. */
  /** An invitation for another computer of this person (§7.4): approved here, with its check code. */
  async inviteDevice(workspaceId: string): Promise<string> {
    const l = this.must(workspaceId);
    return this.turn(l, async () => {
      const out = await inviteDevice(l.ports, l.record);
      this.save(l, out.record);
      return out.code;
    });
  }

  async invite(workspaceId: string, role: 'member' | 'reader'): Promise<string> {
    const l = this.must(workspaceId);
    return this.turn(l, async () => {
      const out = await invite(l.ports, l.record, role);
      this.save(l, out.record);
      return out.code;
    });
  }

  /** Asks to join (§7.3): returns the check code to read to the person who approves. */
  async join(o: { folder: string; code: string; name: string }): Promise<{ workspaceId: string; checkCode: string }> {
    const folder = this.usableFolder(o.folder, 'join');
    const name = o.name.trim().slice(0, 200);
    if (!name) throw new GroupError('bad-code', 'Give the name the others will see for you.');
    // One group once on a computer (R6-3-10), whatever folder it is reached through.
    const asking = decodeInvitation(o.code);
    if (asking) {
      this.notHereYet(asking.group);
      // The folder must be the group's, and its files must have arrived (R6-3-11): else nothing is written into it.
      let marked: unknown = null;
      try { marked = (JSON.parse(fs.readFileSync(path.join(folder, MARKER), 'utf8')) as { group?: unknown }).group; } catch { /* none */ }
      if (marked !== asking.group) throw new GroupError('not-this-group', marked ? 'This folder holds another group. Choose the folder that was shared with you for this group.' : 'The group\u2019s files have not arrived in this folder yet, or it is not the group\u2019s folder. Wait until your storage provider\u2019s application has copied the shared folder to this computer, check it is the one shared with you, and try again.');
    }
    const dir = this.newDir();
    const asked = await requestToJoin(this.portsFor(folder, dir), o.code, name);
    const entry = this.add(asked.record, `A group you asked to join (${path.basename(folder)})`, folder, dir);
    await this.openEntry(entry, asked.record);
    return { workspaceId: entry.workspaceId, checkCode: await asked.checkCode };
  }

  /**
   * Recovers ownership with the recovery code when every computer of the owner is lost (ADR 0062 §7.4, §8.6): this
   * computer becomes the owner's, and the lost ones are cut. The folder is read first, into this computer's new copy.
   */
  async recover(o: { folder: string; code: string; name: string }): Promise<{ workspaceId: string; lost: number }> {
    const folder = this.usableFolder(o.folder, 'join');
    const name = o.name.trim().slice(0, 200);
    if (!name) throw new GroupError('bad-code', 'Give the name the others will see for this computer.');
    try {
      const marker = JSON.parse(fs.readFileSync(path.join(folder, MARKER), 'utf8')) as { group?: unknown };
      if (typeof marker.group === 'string') this.notHereYet(marker.group);
    } catch (e) {
      if (e instanceof GroupError) throw e;
      // No marker, or not one of ours: the recovery refuses the folder itself.
    }
    const dir = this.newDir();
    try {
      const ports = this.portsFor(folder, dir);
      const s = await scan(ports.folder, ports.cache, emptyMemory(), { now: Date.now(), random: Math.random });
      if (s.away) throw new GroupError('not-this-group', 'this folder holds no group');
      await applyScan(ports.folder, ports.cache, s);
      const out = await recoverOwnership(ports, { code: o.code, name, whole: s.complete && !s.massMissing });
      const record = { ...out.record, memory: { ...s.memory, unsent: { ...s.memory.unsent, ...out.record.memory.unsent } } };
      const entry = this.add(record, out.view.groupName ?? path.basename(folder), folder, dir);
      await this.openEntry(entry, record);
      return { workspaceId: entry.workspaceId, lost: out.lost.length };
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  }

  /**
   * Cuts the lost computers after a recovery, with the code typed again (§8.6), from the group's own entry at any time;
   * refused while another computer can still give this one keys they held, unless `now` (R6-3-06), and while the folder
   * is not read whole, unless `readNow` (R6-4-03): two choices, never one for the other (R6-4c-02).
   */
  async cutLost(workspaceId: string, code: string, now = false, devices?: readonly string[], readNow = false): Promise<void> {
    const l = this.must(workspaceId);
    await this.turn(l, async () => {
      await this.wholeRead(l, readNow);
      this.save(l, await cutLost(l.ports, l.record, code, { now, ...(devices ? { devices } : {}) }));
      l.lost = (await lostComputers(l.ports, l.record))?.lost.length ?? 0;
      l.own = ownComputersIn(await view(l.ports, l.record), l.record.device);
    });
    void this.tick(l);
  }

  /**
   * What the cut would do now (§8.6): of the computers chosen, or by default of those recorded as lost at recovery; the
   * scopes still waiting for keys, those that never can, and every other computer of the owner's to choose from.
   */
  async lostComputers(workspaceId: string, devices?: readonly string[]): Promise<CutPlan | null> {
    const l = this.must(workspaceId);
    return this.turn(l, async () => {
      const plan = await lostComputers(l.ports, l.record, devices);
      if (!devices) l.lost = plan?.lost.length ?? 0;
      return plan;
    });
  }

  /** Requests to join that wait for this computer's approval. */
  async requests(workspaceId: string): Promise<PendingRequest[]> {
    const l = this.must(workspaceId);
    await this.lookNow(l);
    return pendingRequests(l.ports, l.record);
  }

  /** Approves a request with the check code its sender reads out (§7.3, contract 5). */
  async approve(workspaceId: string, requestId: string, typedCheckCode: string): Promise<void> {
    const l = this.must(workspaceId);
    await this.turn(l, async () => {
      const request = (await pendingRequests(l.ports, l.record)).find((r) => r.id === requestId);
      if (!request) throw new GroupError('no-request', 'This request is no longer in the folder. Ask the person to send it again.');
      this.save(l, await approve(l.ports, l.record, request, typedCheckCode));
    });
    void this.tick(l);
  }

  /** The group's people, as the charter has them. */
  async people(workspaceId: string): Promise<FolderPerson[]> {
    const l = this.must(workspaceId);
    const held = await heldKeys(l.ports, l.record);
    const v = await readReplica(l.ports.cache, held, l.record.group, l.record.found);
    if (!v.state) return [];
    const mine = v.state.charter.devices.get(l.record.device)?.personKey;
    return [...v.state.charter.persons.values()].map((p) => ({
      key: p.key,
      // The name given when the person was admitted; their further computers' names are those computers' own (§7.4).
      name: personName(v, p) ?? 'Unnamed member', role: p.owner ? 'owner' : p.admin ? 'admin' : p.role === 'owner' ? 'owner' : p.role,
      // The computers that still count (R6-4f-02): one cut, or lost and cut by the owner, is not counted.
      removed: p.removed, computers: p.devices.filter((d) => v.state!.charter.devices.get(d)?.state === 'active').length, you: p.key === mine, protected: p.owner || p.protected,
      // Their computers that still count, each with what this computer cannot read yet under keys it held (§3.3, §14.3):
      // who wrote a pack is sealed inside it, so this is what may be that computer's, not what surely is.
      devices: p.devices.map((d) => v.state!.charter.devices.get(d)!).filter((d) => d.state === 'active').map((d) => ({
        id: d.id, name: v.names.get(d.id) ?? 'A computer', here: d.id === l.record.device, ...(d.id !== l.record.device ? unreadOn(v, held, [d.id], l.record.device) : {}),
      })),
      // What of theirs this computer cannot read yet, whose keys can still come (R6-3-08): a removal or role change waits.
      ...(p.key !== mine && !p.removed ? unreadOn(v, held, p.devices, l.record.device) : {}),
    }));
  }

  /**
   * Before a flow that cuts or judges what someone wrote (R6-4-03): the folder is looked at now, and the flow is refused
   * while that read is not whole (files still arriving, most of them gone, or the folder away), unless the person chose to
   * go on now. What had not arrived would be set aside for everyone, and nothing brings it back.
   */
  private async wholeRead(l: Live, readNow: boolean): Promise<void> {
    await this.lookNow(l, true);
    const s = l.status;
    if (readNow || (s && s.complete && !s.massMissing && !s.away)) return;
    // Its own code: a refusal for keys still to come is `not-read-yet`, and going past one never goes past the other.
    throw new GroupError('not-whole', s?.away ? 'The group folder is not reachable from this computer now, so what was written lately cannot be read. Check that your provider\u2019s application is running, then try again.'
      : s?.massMissing ? 'Most of the group\u2019s files are gone from the shared folder on this computer, so what was written lately cannot be read. Check the folder in your provider first.'
      : `${s?.waiting ?? 'Some'} of the group\u2019s files have not arrived on this computer yet, and this change could set aside for everyone what they hold. Wait until they have arrived (the group\u2019s card says when), then try again.`);
  }

  /** Removes a person (§3.3): their computers stop reading what is written after, and their later writing counts for no one. */
  async removePerson(workspaceId: string, personKey: string, now = false, readNow = false): Promise<void> {
    const l = this.must(workspaceId);
    await this.turn(l, async () => {
      await this.wholeRead(l, readNow);
      this.save(l, await removePerson(l.ports, l.record, personKey, { now }));
    });
    void this.tick(l);
  }

  /**
   * Cuts one of a person's computers (§3.3, §14.3): a lost or stolen one, the person staying with their others. Refused
   * while the folder is not read whole, unless `readNow`, and while keys it held can still come, unless `now` (R6-4c-02).
   */
  async removeComputer(workspaceId: string, device: string, now = false, readNow = false): Promise<void> {
    const l = this.must(workspaceId);
    await this.turn(l, async () => {
      await this.wholeRead(l, readNow);
      this.save(l, await removeDevice(l.ports, l.record, device, { now }));
    });
    void this.tick(l);
  }

  /**
   * Makes a person an administrator, or ends their administration (ADR 0062 §3.6, §8.12, K-110), from an owner's
   * computer. Their computers act under the grant, or stop, at their next look.
   */
  async setAdmin(workspaceId: string, personKey: string, admin: boolean, readNow = false): Promise<void> {
    const l = this.must(workspaceId);
    await this.turn(l, async () => {
      await this.wholeRead(l, readNow);
      this.save(l, await (admin ? grantAdmin : revokeAdmin)(l.ports, l.record, personKey));
    });
    void this.tick(l);
  }

  /** Makes a person a member (who writes) or a reader (who reads only); an owner's or an administrator's computer, not over a protected person. */
  async setRole(workspaceId: string, personKey: string, role: 'member' | 'reader', now = false, readNow = false): Promise<void> {
    const l = this.must(workspaceId);
    await this.turn(l, async () => {
      await this.wholeRead(l, readNow);
      this.save(l, await setRole(l.ports, l.record, personKey, role, { now }));
    });
    void this.tick(l);
  }

  /** A project of the group, reached by every member at their next exchange. */
  async createProject(workspaceId: string, name: string): Promise<string> {
    const l = this.must(workspaceId);
    if (!l.link) throw new GroupError('no-keys', 'This computer is not in the group yet: wait for the approval.');
    const id = await this.turn(l, () => l.link!.createProject(name));
    void this.tick(l);
    return id;
  }

  /** Turns a project's Internal Research Group Reading on or off (D-235, ADR 0063 §4); an owner's or administrator's change. */
  async setInternalReading(workspaceId: string, projectId: string, on: boolean): Promise<void> {
    const l = this.must(workspaceId);
    if (!l.link) throw new GroupError('no-keys', 'This computer is not in the group yet: wait for the approval.');
    await this.turn(l, () => l.link!.setInternalReading(projectId, on));
    void this.tick(l);
  }

  /**
   * A restricted project (§6.2): only its members' computers hold its key, so its name, papers, notes and files are
   * readable by them alone. Its existence and its members are visible to everyone in the group.
   */
  async restrictProject(workspaceId: string, name: string): Promise<string> {
    const l = this.must(workspaceId);
    if (!name.trim()) throw new Error('A project needs a name.');
    const scope = await this.turn(l, async () => {
      const out = await restrictProject(l.ports, l.record, name);
      this.save(l, out.record);
      return out.scope;
    });
    void this.tick(l);
    return scope;
  }

  /** The restricted projects, with their members' keys; the name only where this computer reads the project. */
  async restricted(workspaceId: string): Promise<FolderRestricted[]> {
    const l = this.must(workspaceId);
    const v = await view(l.ports, l.record);
    if (!v.state) return [];
    const c = v.state.charter;
    const names = new Map<string, string>();
    for (const raw of v.packs) {
      const pack = raw as { id?: string; scope?: string; ops?: { record?: string; body?: { kind?: string; body?: { name?: unknown } } }[] };
      if (!pack.scope || !c.projects.has(pack.scope) || !v.state.validPacks.has(pack.id ?? '')) continue;
      for (const op of pack.ops ?? []) if (op.record === pack.scope && op.body?.kind === 'project' && typeof op.body.body?.name === 'string') names.set(pack.scope, op.body.body.name);
    }
    return [...c.projects].map(([id, members]) => ({
      id, name: c.readers.get(id)?.has(l.record.device) ? (names.get(id) ?? null) : null,
      members: [...members].map((m) => c.persons.get(m)?.key).filter((k): k is string => !!k).sort(),
      mine: !!c.readers.get(id)?.has(l.record.device),
    })).sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  async addProjectMember(workspaceId: string, project: string, personKey: string): Promise<void> {
    const l = this.must(workspaceId);
    await this.turn(l, async () => this.save(l, await addProjectMember(l.ports, l.record, project, personKey)));
    void this.tick(l);
  }

  async removeProjectMember(workspaceId: string, project: string, personKey: string, now = false, readNow = false): Promise<void> {
    const l = this.must(workspaceId);
    await this.turn(l, async () => {
      await this.wholeRead(l, readNow);
      this.save(l, await removeProjectMember(l.ports, l.record, project, personKey, { now }));
    });
    void this.tick(l);
  }

  // ------------------------------------------------------------------ the loop

  /** Looks at every folder group now, as the person asked: what the folder holds is taken in, and what waits is written. */
  async exchange(): Promise<Record<string, GroupView['last']>> {
    const out: Record<string, GroupView['last']> = {};
    await Promise.all([...this.live.values()].map(async (l) => { out[l.entry.workspaceId] = await this.tick(l); }));
    return out;
  }

  /** After a change of the person's: what arrived is taken in; what waits is written once five minutes have passed since the last write. */
  async soon(workspaceId: string): Promise<void> {
    const l = this.live.get(workspaceId);
    if (l) await this.tick(l, false);
  }

  /** What the timer does: takes in what arrived, and writes only what has waited five minutes since the last write. */
  async look(): Promise<void> {
    await Promise.all([...this.live.values()].map((l) => this.tick(l, false)));
  }

  /**
   * One look at a group. The timer and the folder's hints take in what arrived; they write what waits only when five
   * minutes have passed since the last write (`send` false). What waits stays in the workspace's outbox meanwhile.
   */
  private async tick(l: Live, send = true): Promise<GroupView['last']> {
    if (this.closed) return l.last;
    await this.turn(l, async () => {
      try {
        // Waits count only the time the computer ran, also across a sleep without a restart (R6-3d-03).
        const at = Date.now();
        const resumed = resumeWaits(l.record, l.lookedAt ?? null, at);
        l.lookedAt = at;
        if (resumed !== l.record) this.save(l, resumed);
        await this.lookNow(l, true);
        if (l.record.joining) {
          const done = await completeJoin(l.ports, l.record);
          this.save(l, done.record);
          if (!done.record.joining) {
            this.rename(l, done.view.groupName ?? l.entry.name);
            await this.openWorkspace(l);
          }
        }
        // Keys (§5.2, §5.3): a scope whose readers changed gets a new epoch, and a reader without the current key is given
        // it; only on a complete read of the folder (R6-3-05), never on one with files still arriving, most missing, or away.
        const whole = !!l.status && l.status.complete && !l.status.massMissing && !l.status.away;
        if (!l.record.joining && !whole) {
          // An administrator's authority follows what this computer has read, also on a read that is not whole (R6-4-14):
          // a revocation received stops its signing at once.
          const v = await view(l.ports, l.record);
          const me = v.state?.charter.devices.get(l.record.device);
          if (me && !me.owner) {
            const authority = adminGrantOf(v, l.record.device);
            if (authority !== l.record.authority) this.save(l, { ...l.record, authority });
          }
        }
        if (!l.record.joining && whole) {
          const kept = await keep(l.ports, l.record);
          // What this computer wrote itself is no news: the folder's hints just after it are not looked at (R6-3-05).
          // A record changed by `seenAt` alone wrote nothing (R6-3c-09).
          if (kept.last !== l.record.last || kept.memory !== l.record.memory) l.quietUntil = Date.now() + QUIET_MS;
          this.save(l, kept);
          l.lost = l.record.lost?.length ? (await lostComputers(l.ports, l.record))?.lost.length ?? 0 : 0;
        }
        if (l.workspace) {
          const writing = send || Date.now() - l.sentAt >= SEND_EVERY_MS;
          const out = await l.workspace.exchange(writing);
          if (writing) l.sentAt = Date.now();
          l.last = { at: new Date().toISOString(), status: out.status, message: 'reason' in out ? out.reason : 'message' in out ? out.message : null };
        }
      } catch (e) {
        this.host.log(e);
        l.last = { at: new Date().toISOString(), status: 'failed', message: e instanceof Error ? e.message : 'The group folder could not be read. Check that it is still there.' };
      }
    });
    this.host.onChange?.();
    return l.last;
  }

  /** The scan (§14.1): reads only what is new, publishes again what is missing, unless most of it is (`massMissing`). */
  private async lookNow(l: Live, inTurn = false): Promise<void> {
    const run = async () => {
      // The folder is the group's while it holds the marker or the founding statement's file (§9, R6-3b-09).
      if (l.founding === undefined) l.founding = (await view(l.ports, l.record)).foundingFile;
      // Shared files the folder refused join the outbox, which every look writes again (R6-4-02).
      if (l.unsentFiles.size) {
        let memory = l.record.memory;
        for (const k of l.unsentFiles) { const [place, name] = k.split('/') as [Place, string]; memory = noteUnsent(memory, place, name); }
        l.unsentFiles.clear();
        this.save(l, { ...l.record, memory });
      }
      const s = await scan(l.ports.folder, l.ports.cache, l.record.memory, { now: Date.now(), random: Math.random, ...(l.founding ? { founding: l.founding } : {}) });
      const applied = !s.massMissing && !s.away ? await applyScan(l.ports.folder, l.ports.cache, s) : null;
      this.save(l, { ...l.record, memory: s.memory });
      // What of the outbox the folder still refuses, and why: told, never only retried (R6-4-02).
      const outbox = Object.keys(s.memory.unsent).map((k) => { const [place, name] = k.split('/') as [Place, string]; return pathOf(place, name); });
      const refusedNow = applied ? applied.failed.filter((f) => outbox.includes(f.rel)) : [];
      const unsent = applied ? refusedNow.length : outbox.length;
      const kinds = new Set(refusedNow.map((f) => f.failure));
      const refused: FolderStatus['refused'] = kinds.has('full') ? 'full' : kinds.has('locked') ? 'locked' : refusedNow.length ? 'other' : null;
      // Files waiting for the provider, and since when (R6-4-14): one that never arrives is named, not only waited for.
      const since = l.waitingSince ?? new Map<string, number>();
      const at = l.lookedAt ?? Date.now();
      for (const k of [...since.keys()]) if (!s.waiting.some((w) => w.rel === k)) since.delete(k);
      for (const w of s.waiting) if (!since.has(w.rel)) since.set(w.rel, at);
      l.waitingSince = since;
      const stuck = [...since].filter(([, t]) => at - t >= STUCK_MS).map(([rel]) => rel).sort();
      const v = await view(l.ports, l.record);
      l.founding = v.foundingFile ?? l.founding;
      l.own = ownComputersIn(v, l.record.device);
      // A marker gone from a folder that still holds the founding statement (deleted while tidying, or never written at
      // creation) is written again: the founding file proves the folder is the group's.
      let marker: string | null = null;
      if (!s.away && s.marker === null && !l.record.joining) {
        marker = await writeMarker(l.ports, l.record).then(
          () => 'The group\u2019s marker file (researchbase-group.json) was missing from the shared folder; ResearchBase wrote it again. Ask the group not to delete it.',
          () => 'The group\u2019s marker file (researchbase-group.json) is missing from the shared folder and could not be written again. Check that you can still write to the folder in your provider.');
      }
      l.status = {
        at: new Date().toISOString(), complete: s.complete, waiting: s.waiting.length, massMissing: s.massMissing, away: s.away,
        unreadable: [...v.unreadable.values()].reduce((a, b) => a + b, 0), unsent, refused,
        message: s.away ? 'The group folder is not reachable, or is not this group\u2019s folder. Check that the provider\u2019s application is running and the folder is still shared with you.'
          : s.massMissing ? MASS_MISSING
          : unsent && refused ? unsentMessage(unsent, refused)
          : stuck.length ? stuckMessage(stuck[0]!, stuck.length - 1)
          : s.waiting.length ? `${s.waiting.length} files are still arriving from the provider. Wait; ResearchBase takes them in by itself.`
          : marker ?? hiddenMessage(l.link?.hidden ?? []),
      };
    };
    if (inTurn) await run();
    else await this.turn(l, run);
  }

  // ------------------------------------------------------------------ for `Groups`

  list(): GroupView[] {
    const broken: GroupView[] = [...this.broken.values()].map((e) => ({ workspaceId: e.workspaceId, name: e.name, origin: '', folder: e.folder, state: 'unavailable', waiting: 0, held: 0, conflicts: 0, leftOut: 0, last: null, lastDone: null }));
    return [...broken, ...[...this.live.values()].map((l) => {
      const w = l.workspace;
      const counts = w?.counts() ?? { waiting: 0, held: 0, conflicts: 0 };
      const state: GroupView['state'] = l.record.joining ? 'pending' : !w ? 'unavailable' : w.locked ? 'locked' : 'open';
      return { workspaceId: l.entry.workspaceId, name: l.entry.name, origin: '', folder: l.entry.folder, state, ...counts, leftOut: w?.leftOut ?? 0, last: l.last, lastDone: w?.lastDone ?? null, ...(l.status ? { folderStatus: l.status } : {}), ...(l.lost ? { lostComputers: l.lost } : {}), ...(l.own ? { ownComputers: l.own } : {}) };
    })];
  }

  /**
   * Takes a folder group off this computer: its workspace, cache and record are deleted, and its keys in the main process
   * are forgotten, so this computer comes back only by joining again. The shared folder and the group are not touched.
   */
  async forget(workspaceId: string): Promise<void> {
    const gone = this.broken.get(workspaceId);
    if (gone) {
      // Its record could not be read (R6-4-09): nothing of it can be moved to the library, and joining again needs it gone.
      // Noted before its entry goes, so that a removal cut short at any step is finished at the next start (R6-4h-03).
      this.broken.delete(workspaceId);
      this.noteRemoving([...this.removing(), gone.dir]);
      this.keepEntries(this.entries().filter((e) => e.workspaceId !== workspaceId));
      await this.host.keys.forget(gone.group).catch((e: unknown) => this.host.log(e));
      try {
        fs.rmSync(gone.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        this.noteRemoving(this.removing().filter((d) => d !== gone.dir));
      } catch (e) { this.host.log(e); }
      this.host.onChange?.();
      return;
    }
    const l = this.must(workspaceId);
    await this.turn(l, async () => {
      // What the person wrote about the group's papers goes to their library first, when it could not be before (as a
      // server's group, review M29-05).
      if (l.workspace?.stillOwes()) throw new GroupError('not-removable', 'What you wrote about papers of this group could not be moved to your library. Start ResearchBase again and then remove the group.');
      l.watcher?.close();
      if (l.hint) clearTimeout(l.hint);
      l.workspace?.close();
      this.live.delete(workspaceId);
      // Noted before its entry goes (R6-4h-03): a removal cut short at any step from here is finished at the next start
      // (`sweep`), which leaves a noted directory alone while an entry names it.
      this.noteRemoving([...this.removing(), l.entry.dir]);
      this.keepEntries(this.entries().filter((e) => e.workspaceId !== workspaceId));
      await this.host.keys.forget(l.entry.group).catch((e: unknown) => this.host.log(e));
      forgetOpened(l.entry.group);
      // Renamed first, so that a removal cut short is known as one; removed whichever step fails (R6-4g-03). Another
      // program may hold a file for a moment (on Windows a rename or a removal then fails): both are tried again, and
      // what is still left goes at the next start (`sweep`), under either name.
      const gone = path.join(path.dirname(l.entry.dir), `.removed-${path.basename(l.entry.dir)}`);
      let at = l.entry.dir;
      for (let i = 0; i < 5 && at !== gone; i++) {
        try { fs.renameSync(at, gone); at = gone; } catch (e) { if (i === 4) this.host.log(e); else await new Promise((r) => setTimeout(r, 100)); }
      }
      try {
        fs.rmSync(at, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        this.noteRemoving(this.removing().filter((d) => d !== l.entry.dir));
      } catch (e) { this.host.log(e); }
    });
    this.host.onChange?.();
  }

  workspace(workspaceId: string): GroupWorkspace | null {
    return this.live.get(workspaceId)?.workspace ?? null;
  }

  /** Every folder group's workspace open on this computer. */
  workspaces(): GroupWorkspace[] {
    return [...this.live.values()].flatMap((l) => (l.workspace ? [l.workspace] : []));
  }

  has(workspaceId: string): boolean {
    return this.live.has(workspaceId) || this.broken.has(workspaceId);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    for (const l of this.live.values()) {
      l.watcher?.close();
      if (l.hint) clearTimeout(l.hint);
      l.workspace?.close();
    }
  }

  // ------------------------------------------------------------------ inside

  /**
   * What a removal could not finish (R6-4g-03): a group's directory renamed for removal, and one whose rename failed,
   * which the removal noted by its name before trying (`REMOVING`). A directory no entry names for another reason (a
   * restore that could not read the current list, say) is left as it is: it may hold changes not yet sent. Only a
   * directory directly under `folder-groups` is removed; a note naming anything else is dropped (R6-4h-03).
   */
  private sweep(): void {
    const root = path.join(this.dataDir, 'folder-groups');
    try {
      const noted = this.removing();
      // Compared as the file system does: without case on Windows (R6-4i-07), as `usableFolder` does.
      const same = (x: string) => (process.platform === 'win32' ? path.resolve(x).toLowerCase() : path.resolve(x));
      const named = new Set(this.entries().map((e) => same(e.dir)));
      const left: string[] = [];
      for (const dir of noted) {
        if (named.has(same(dir))) continue;
        if (same(path.dirname(path.resolve(dir))) !== same(root) || path.basename(dir).startsWith('.')) { this.host.log(new Error('a removal note outside the groups\' directory was dropped')); continue; }
        try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch (e) { this.host.log(e); left.push(dir); }
      }
      this.noteRemoving(left);
      // Each on its own: one held by another program does not keep the next for another start (R6-4i-07).
      if (fs.existsSync(root)) {
        for (const n of fs.readdirSync(root)) {
          if (!n.startsWith('.removed-')) continue;
          try { fs.rmSync(path.join(root, n), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch (e) { this.host.log(e); }
        }
      }
    } catch (e) {
      this.host.log(e);
    }
  }

  /** The directories of groups this computer removed whose removal may not have finished; none when unreadable (R6-4h-03). */
  private removing(): string[] {
    const r = this.app.prepare('select value from setting where key = ?').get(REMOVING) as { value: string } | undefined;
    if (!r) return [];
    try {
      const v: unknown = JSON.parse(r.value);
      return Array.isArray(v) ? v.filter((d): d is string => typeof d === 'string' && d.length > 0) : [];
    } catch {
      return [];
    }
  }

  private noteRemoving(dirs: readonly string[]): void {
    if (!dirs.length) this.app.prepare('delete from setting where key = ?').run(REMOVING);
    else this.app.prepare('insert into setting(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(REMOVING, JSON.stringify([...new Set(dirs)]));
  }

  private entries(): Entry[] {
    const r = this.app.prepare('select value from setting where key = ?').get(SETTING) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as { groups: Entry[] }).groups : [];
  }
  private keepEntries(groups: Entry[]): void {
    this.app.prepare('insert into setting(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(SETTING, JSON.stringify({ groups }));
  }

  private newDir(): string {
    const root = path.join(this.dataDir, 'folder-groups');
    fs.mkdirSync(root, { recursive: true });
    return fs.mkdtempSync(path.join(root, 'g-'));
  }

  private portsFor(folder: string, dir: string): Ports {
    fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
    // The cache is this computer's alone: its writes are counted, so a view asked for again does not list it (R6-3b-12).
    return { keys: this.host.keys, folder: (this.host.folderFs ?? nodeFolderFs)(folder), cache: nodeFolderFs(path.join(dir, 'cache'), { onlyWriter: true }) };
  }

  /**
   * A folder that may hold a group (§7.1): it exists; for a new group it is empty but for what providers put in every
   * folder; it is not inside the data folder, nor the data folder inside it (no live database is ever synchronized).
   */
  private usableFolder(raw: string, purpose: 'create' | 'join'): string {
    const folder = path.resolve(raw.trim());
    if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new GroupError('bad-code', 'This folder does not exist. Choose the folder again.');
    // Compared as the system resolves them (R6-3-14): a junction, a link or a drive letter for a folder is that folder.
    const real = (p: string) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
    const same = (a: string, b: string) => (process.platform === 'win32' || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b);
    const inside = (a: string, b: string) => { const r = path.relative(b, a); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
    const at = real(folder);
    const data = real(this.dataDir);
    if (inside(at, data) || inside(data, at)) throw new GroupError('bad-code', 'This folder holds ResearchBase\u2019s own data folder, or lies in it. Choose a folder of its own in your synchronized storage.');
    if (this.entries().some((e) => same(real(e.folder), at))) throw new GroupError('bad-code', 'This computer already uses this folder for a group. Choose another folder.');
    if (purpose === 'create') {
      const ignored = /^(desktop\.ini|\.DS_Store|Thumbs\.db|Icon\r|\.dropbox.*|\.tmp\.drive.*)$/i;
      const there = fs.readdirSync(folder).filter((n) => !ignored.test(n));
      if (there.length) throw new GroupError('bad-code', there.includes(MARKER) ? 'This folder already holds a group. Join it with an invitation instead.' : 'This folder is not empty. Create a new, empty folder for the group in your synchronized storage, and choose it.');
    }
    return folder;
  }

  /** Refuses a group this computer already has, or asked to join (R6-3-10): a second entry would take the first one's place. */
  private notHereYet(group: string): void {
    if (this.entries().some((e) => e.group === group)) throw new GroupError('bad-code', 'This computer is already in this group, or has asked to join it, through another folder. Use the group as it is here; to join again, first remove it from this computer.');
  }

  private add(record: GroupRecord, name: string, folder: string, dir: string): Entry {
    const entry: Entry = { workspaceId: `folder-${record.group}`, group: record.group, name, folder, dir };
    writeJson(path.join(entry.dir, 'record.json'), record);
    this.keepEntries([...this.entries(), entry]);
    return entry;
  }

  private rename(l: Live, name: string): void {
    l.entry = { ...l.entry, name };
    this.keepEntries(this.entries().map((e) => (e.workspaceId === l.entry.workspaceId ? l.entry : e)));
  }

  private save(l: Live, record: GroupRecord): void {
    l.record = record;
    writeJson(path.join(l.entry.dir, 'record.json'), record);
  }

  private async openEntry(entry: Entry, made?: GroupRecord): Promise<void> {
    const kept = made ?? readJson<GroupRecord>(path.join(entry.dir, 'record.json'));
    if (!kept) throw new Error(`the record of a folder group is missing: ${entry.workspaceId}`);
    const record = restartWaits(kept, Date.now());
    const base = this.portsFor(entry.folder, entry.dir);
    // Nothing is written into a folder that is away (§9, R6-3-11): neither its marker nor its founding statement's file
    // is there, as the loop's scan judges it (R6-3b-09), so another folder may be mounted in its place. The write stays in the outbox and goes when the folder is back.
    const there = () => {
      if (fs.existsSync(path.join(entry.folder, MARKER))) return true;
      const founding = this.live.get(entry.workspaceId)?.founding;
      return !!founding && fs.existsSync(path.join(entry.folder, pathOf('charter', founding)));
    };
    const ports: Ports = { ...base, folder: { ...base.folder, write: async (rel, bytes, o) => {
      if (!there()) throw new FolderError('missing', rel, 'the group folder is away');
      return base.folder.write(rel, bytes, o);
    } } };
    const l: Live = { entry, ports, record, link: null, workspace: null, status: null, last: null, busy: Promise.resolve(), watcher: null, hint: null, sentAt: 0, unsentFiles: new Set() };
    this.live.set(entry.workspaceId, l);
    if (!record.joining) await this.openWorkspace(l);
    this.watch(l);
    void this.tick(l);
  }

  private async openWorkspace(l: Live): Promise<void> {
    const v = await view(l.ports, l.record);
    const me = v.state?.charter.devices.get(l.record.device);
    if (!me) return;
    const key = await linkKey();
    const linkFile = path.join(l.entry.dir, 'link.json');
    l.link = new FolderLink({
      workspaceId: l.entry.workspaceId, device: l.record.device,
      view: () => view(l.ports, l.record),
      write: async (ops, scope) => {
        const w = await writePack(l.ports, l.record, ops, scope);
        this.save(l, w.record);
        return w.id;
      },
      load: () => readJson<LinkState>(linkFile) ?? emptyLinkState(),
      save: (s) => writeJson(linkFile, s),
    }, key);
    const link = l.link;
    l.workspace = await GroupWorkspace.open({
      dir: path.join(l.entry.dir, 'workspace'),
      gateway: () => { throw new Error('a folder group never reaches a network'); },
      token: async () => null,
      // The computer's own defaults of what it keeps, as for a group on a server (ADR 0024).
      ...(this.host.defaults ? { defaults: this.host.defaults } : {}),
      kept: { origin: `folder:${l.entry.group}`, serverKey: 'folder', workspaceId: l.entry.workspaceId, memberId: memberIdOf(me.personKey), deviceId: l.record.device, name: l.entry.name },
      log: this.host.log,
      onGone: (papers) => {
        if (!this.host.onGone) throw new Error('no library to give the papers back to');
        this.host.onGone({ workspaceId: l.entry.workspaceId, memberId: memberIdOf(me.personKey), name: l.entry.name }, papers);
      },
      link: {
        records: link, verify: key.verify, conflicts: () => link.takeConflicts(),
        files: new FolderFiles({
          workspaceId: l.entry.workspaceId, device: l.record.device, cache: l.ports.cache, folder: l.ports.folder, uploads: path.join(l.entry.dir, 'uploads'),
          view: () => view(l.ports, l.record),
          keys: () => heldKeys(l.ports, l.record),
          unsent: (place, name) => { l.unsentFiles.add(`${place}/${name}`); },
          // Sharing is the person's, outside the loop: its pack waits its turn, then goes at once.
          write: (ops, scope) => this.turn(l, async () => {
            const w = await writePack(l.ports, l.record, ops, scope);
            this.save(l, w.record);
            return w.id;
          }),
        }),
      },
    });
  }

  /** A change in the folder is a hint (§14.1): looked at a moment later, once for many. */
  private watch(l: Live): void {
    if (this.host.manual) return;
    try {
      l.watcher = fs.watch(l.entry.folder, { recursive: true }, () => {
        // What this computer just wrote is no news (R6-3-05); a hint inside that quiet window is deferred to its end, not
        // dropped, since another computer's file may have come with it (R6-3b-13).
        const quiet = Math.max((l.quietUntil ?? 0) - Date.now(), 0);
        if (l.hint) clearTimeout(l.hint);
        l.hint = setTimeout(() => void this.tick(l, false), quiet + 2000);
      });
      l.watcher.on('error', (e) => this.host.log(e));
    } catch (e) {
      // Some network folders cannot be watched: the timer still looks every minute.
      this.host.log(e);
    }
  }

  private must(workspaceId: string): Live {
    const l = this.live.get(workspaceId);
    if (!l) throw new GroupError('not-this-group', 'This folder group is not on this computer. Choose it again in Groups.');
    return l;
  }

  /** One thing at a time with each group: a scan, a flow or an exchange. */
  private turn<T>(l: Live, f: () => Promise<T>): Promise<T> {
    // Each turn continues this device's own chains from what the cache holds (R6-3-08): an earlier turn may have
    // published and then failed before its record was saved.
    const g = async (): Promise<T> => {
      try {
        const r = await caughtUp(l.ports, l.record);
        if (r !== l.record) this.save(l, r);
      } catch (e) {
        this.host.log(e);
      }
      return f();
    };
    const next = l.busy.then(g, g);
    l.busy = next.catch(() => undefined);
    return next;
  }
}
