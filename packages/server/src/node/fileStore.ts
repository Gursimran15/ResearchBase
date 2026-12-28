import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AppCredential } from '@researchbase/adapters-microsoft/appSignIn';
import { sharePoint } from '@researchbase/adapters-microsoft/sharePoint';
import { Gateway, type FetchLike, type Route, type RouteSpec } from '@researchbase/core/net/gateway';
import { publicFetch } from '@researchbase/core/net/publicFetch';
import { PlaceError, type ObjectPlace } from '@researchbase/core/service/backupPlace';
import { BlobCorruptError, BlobStoreError, type BlobStore } from '../blobs';
import { FileBlobs } from './fileBlobs';
import { FolderObjectPlace, folderProblem } from './folderPlace';
import { SealedBlobs } from './sealedBlobs';

/**
 * Where a server keeps its files: the folder `files` in its data folder, or a SharePoint library when the operator set one
 * up (REQ-MS-02, docs/MICROSOFT_SETUP.md). A note in the data folder says where they are, and a start that does not fit it
 * is refused: a server that looked in the wrong place would take every file for lost.
 *
 * `RB_SHAREPOINT_DRIVE` (the library), `RB_SHAREPOINT_TENANT`, `RB_SHAREPOINT_CLIENT_ID`, one of `RB_SHAREPOINT_SECRET_FILE`
 * and `RB_SHAREPOINT_CERTIFICATE_FILE`, and `RB_SHAREPOINT_KEY_FILE` (made with `backup-key`; the files cannot be read without it).
 */
type Env = Record<string, string | undefined>;
const NOTE = 'file-store.json';
const FOLDER = 'files';

export class FileStoreError extends Error {}

/** For tests: another network. */
export interface Network { send: FetchLike; links: FetchLike; sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; now?: () => number }
/**
 * The longest one operation on the library may take while a member waits: 8 MB at 400 kbit/s. Pauses that Microsoft asks for
 * are kept far shorter (`sharePoint.ts`). A command waits as long as it is asked to.
 */
const MEMBER_WAITS_MS = 180_000;
const real = (): Network => ({ send: (url, init) => globalThis.fetch(url, init as RequestInit), links: publicFetch() });

const read = (file: string, what: string): string => {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    throw new FileStoreError(`${what} cannot be read.`);
  }
};

/** `drive`: the library's id, or the folder's whole path. */
interface Configured { kind: 'sharepoint' | 'shared-folder'; drive: string; blobs: SealedBlobs }
/** The SharePoint library of the environment, or null where none is named. Nothing is asked yet. */
export function configured(env: Env, log: (line: string) => void, net: Network = real(), limitMs?: number): Configured | null {
  const of = (n: string) => env[`RB_SHAREPOINT_${n}`]?.trim() || undefined;
  const all = ['DRIVE', 'TENANT', 'CLIENT_ID', 'SECRET_FILE', 'CERTIFICATE_FILE', 'KEY_FILE'].filter(of);
  if (!all.length) return null;
  const must = (n: string) => { const v = of(n); if (!v) throw new FileStoreError(`RB_SHAREPOINT_${n} is not set, but RB_SHAREPOINT_${all[0]} is.`); return v; };
  const drive = must('DRIVE');
  const registration = { tenant: must('TENANT'), clientId: must('CLIENT_ID') };
  const [secret, certificate] = [of('SECRET_FILE'), of('CERTIFICATE_FILE')];
  if (!secret === !certificate) throw new FileStoreError('Set either RB_SHAREPOINT_SECRET_FILE or RB_SHAREPOINT_CERTIFICATE_FILE.');
  const key = read(must('KEY_FILE'), 'The key file RB_SHAREPOINT_KEY_FILE');
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new FileStoreError('RB_SHAREPOINT_KEY_FILE holds no key. Make one with the command “backup-key”.');
  const own = (): AppCredential => (secret ? { secret: read(secret, 'The file RB_SHAREPOINT_SECRET_FILE') } : { certificate: read(certificate!, 'The file RB_SHAREPOINT_CERTIFICATE_FILE') });
  own();
  // Read again at each renewal. Then a file that cannot be read is trouble with the place, not with an object (review M44-04).
  const credential = (): AppCredential => {
    try {
      return own();
    } catch (e) {
      throw new PlaceError('not-set-up', (e as Error).message);
    }
  };
  // Method, host, status and outcome only, and only of what did not go as it should.
  const gateway = (fetch: FetchLike, allowed: Route[]) => (routes: Partial<Record<Route, RouteSpec>>) => new Gateway({
    routes, fetch, policy: () => null, personalPolicy: () => ({ routes: new Set(allowed) }), offline: () => false, log: (e) => { if (e.outcome !== 'sent' || (e.status ?? 0) >= 400) log(`file store: ${e.method} ${e.host} ${e.outcome} ${e.status ?? ''}`.trim()); },
  });
  let place: ObjectPlace;
  try {
    place = sharePoint({ registration, credential, drive, gateway: gateway(net.send, ['storage', 'identity']), links: gateway(net.links, ['storage-link']), ...(net.sleep ? { sleep: net.sleep } : {}), ...(net.now ? { now: net.now } : {}), ...(limitMs ? { limitMs } : {}) });
  } catch (e) {
    throw e instanceof PlaceError ? new FileStoreError(e.message) : e;
  }
  return { kind: 'sharepoint', drive, blobs: new SealedBlobs(place, Buffer.from(key, 'base64url')) };
}

/**
 * A folder that a provider's application synchronizes, shared by the group, for the server's files (ADR 0058 §7):
 * `RB_FILES_FOLDER`, and `RB_FILES_KEY_FILE` made with `backup-key`. Null where neither is set.
 */
function sharedFolder(env: Env, data: string, firstUse: boolean): Configured | null {
  const [folder, keyFile] = [env.RB_FILES_FOLDER?.trim(), env.RB_FILES_KEY_FILE?.trim()];
  if (!folder && !keyFile) return null;
  if (!folder) throw new FileStoreError('RB_FILES_FOLDER is not set, but RB_FILES_KEY_FILE is.');
  if (!keyFile) throw new FileStoreError('RB_FILES_KEY_FILE is not set, but RB_FILES_FOLDER is. Make a key with the command “backup-key”, in a file outside the shared folder.');
  const wrong = folderProblem(folder, data, keyFile, firstUse);
  if (wrong) throw new FileStoreError(wrong);
  const key = read(keyFile, 'The key file RB_FILES_KEY_FILE');
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new FileStoreError('RB_FILES_KEY_FILE holds no key. Make one with the command “backup-key”.');
  const at = path.resolve(folder);
  return { kind: 'shared-folder', drive: at, blobs: new SealedBlobs(new FolderObjectPlace(at), Buffer.from(key, 'base64url'), 'base32') };
}

/** The place the environment names, SharePoint or a shared folder, or null for the data folder. */
function elsewhere(env: Env, data: string, log: (line: string) => void, net?: Network, limitMs?: number): Configured | null {
  const [library, folder] = [configured(env, log, net, limitMs), sharedFolder(env, data, noted(data) === null)];
  if (library && folder) throw new FileStoreError('Set the RB_SHAREPOINT_ settings or RB_FILES_FOLDER, not both: the server’s files are in one place.');
  return library ?? folder;
}

type Where = { kind: Configured['kind']; drive: string };
const named = (w: Where) => (w.kind === 'sharepoint' ? `the SharePoint library ${w.drive}` : `the shared folder ${w.drive}`);
const setting = (kind: Configured['kind']) => (kind === 'sharepoint' ? 'RB_SHAREPOINT_DRIVE and the settings beside it' : 'RB_FILES_FOLDER and RB_FILES_KEY_FILE');
const command = (kind: Configured['kind']) => (kind === 'sharepoint' ? 'move-files to-sharepoint' : 'move-files to-shared-folder');

/** Where the note says the files are: a library or a shared folder, or null for the data folder. */
function noted(data: string): Where | null {
  const file = path.join(data, NOTE);
  if (!fs.existsSync(file)) return null;
  try {
    const n = JSON.parse(fs.readFileSync(file, 'utf8')) as { sharePoint?: unknown; sharedFolder?: unknown };
    if (typeof n.sharePoint === 'string' && n.sharePoint) return { kind: 'sharepoint', drive: n.sharePoint };
    if (typeof n.sharedFolder === 'string' && n.sharedFolder) return { kind: 'shared-folder', drive: n.sharedFolder };
  } catch { /* told below */ }
  throw new FileStoreError(`The file ${NOTE} in the data folder cannot be read. It says where the server’s files are.`);
}
function note(data: string, at: Where | null): void {
  const file = path.join(data, NOTE);
  if (at === null) return fs.rmSync(file, { force: true });
  const half = `${file}.half`;
  fs.writeFileSync(half, `${JSON.stringify(at.kind === 'sharepoint' ? { sharePoint: at.drive } : { sharedFolder: at.drive })}\n`, { flush: true });
  fs.renameSync(half, file);
}
/** The same place: a folder's path compared as its system does, without regard to case on Windows (R5-4b-16). */
const folded = (w: Where) => (w.kind === 'shared-folder' && process.platform === 'win32' ? path.resolve(w.drive).toLowerCase() : w.kind === 'shared-folder' ? path.resolve(w.drive) : w.drive);
const same = (a: Where, b: Where) => a.kind === b.kind && folded(a) === folded(b);
/** The note and the environment disagree: said in the words of the first place. */
function differs(at: Where, there: Where): string {
  return at.kind !== there.kind
    ? `This server’s files are in ${named(at)}, but the environment names ${named(there)}. Set ${setting(at.kind)} as before, and copy the files with “move-files to-folder” first if they are to move.`
    : at.kind === 'sharepoint' ? 'This server’s files are in another SharePoint library than RB_SHAREPOINT_DRIVE names.' : `This server’s files are in ${named(at)}, and RB_FILES_FOLDER names another folder.`;
}

type Named = { upload_id: string; part_digests: string };
/** The keys of every object the database names. */
function keysNamed(data: string): string[] {
  const file = path.join(data, 'server.sqlite');
  if (!fs.existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'file_object'").get()) return [];
    const rows = db.prepare('SELECT upload_id, part_digests FROM file_object UNION ALL SELECT id, part_digests FROM file_upload').all() as unknown as Named[];
    return rows.flatMap((r) => (JSON.parse(r.part_digests) as string[]).map((d, i) => `u/${r.upload_id}/${i}/${d}`));
  } finally {
    db.close();
  }
}

/**
 * A library that did not answer when the server started. The rest of the group goes on without it; what it is asked is
 * refused as unavailable until the library has answered once and is found to be the right one (review M44-01).
 */
class AskedLater implements BlobStore {
  private sound = false;
  private asking: Promise<void> | null = null;
  constructor(private readonly store: SealedBlobs, private readonly log: (line: string) => void) {}

  private async ready(): Promise<SealedBlobs> {
    if (!this.sound) await (this.asking ??= this.ask().finally(() => { this.asking = null; }));
    return this.store;
  }
  private async ask(): Promise<void> {
    const wrong = await this.store.check(false);
    if (wrong) {
      this.log(`the file store: ${wrong}`);
      throw new BlobStoreError('unavailable', wrong);
    }
    this.sound = true;
    this.log(`the file store: the ${this.store.word} answers again`);
  }
  async put(key: string, bytes: Uint8Array, o?: { sha256?: string }) { return (await this.ready()).put(key, bytes, o); }
  async get(key: string, o?: { sha256?: string }) { return (await this.ready()).get(key, o); }
  async delete(key: string) { return (await this.ready()).delete(key); }
  async list(prefix: string) { return (await this.ready()).list(prefix); }
}

/**
 * The store this server runs with. Asks the library once, so that what is wrong is said at the start. `forCommand`: a
 * command waits longer than a member, and ends when the library does not answer.
 */
export async function openFileStore(data: string, env: Env, log: (line: string) => void, net?: Network, forCommand = false): Promise<BlobStore> {
  const [there, at] = [elsewhere(env, data, log, net, forCommand ? undefined : MEMBER_WAITS_MS), noted(data)];
  if (!there) {
    if (at?.kind === 'sharepoint') throw new FileStoreError('This server’s files are in a SharePoint library, and RB_SHAREPOINT_DRIVE and the settings beside it are not set. Set them, or bring the files back first with “move-files to-folder”.');
    if (at) throw new FileStoreError(`This server’s files are in ${named(at)}, and RB_FILES_FOLDER and RB_FILES_KEY_FILE are not set. Set them, or bring the files back first with “move-files to-folder”.`);
    return new FileBlobs(path.join(data, FOLDER));
  }
  if (at && !same(at, there)) throw new FileStoreError(differs(at, there));
  if (!at && keysNamed(data).length) throw new FileStoreError(there.kind === 'sharepoint' ? 'This server’s files are in its data folder. Copy them to the SharePoint library first, with “move-files to-sharepoint”.' : 'This server’s files are in its data folder. Copy them to the shared folder first, with “move-files to-shared-folder”.');
  let wrong: string | null;
  try {
    wrong = await there.blobs.check(!at);
  } catch (e) {
    // Which library it is stands fast, so the server starts and asks again when a file is wanted.
    if (!at || forCommand || !(e instanceof BlobStoreError)) throw e;
    log(`the file store: ${e.message} The server starts without its files and asks for them again.`);
    return new AskedLater(there.blobs, log);
  }
  if (wrong) throw new FileStoreError(wrong);
  if (!at) note(data, there);
  return there.blobs;
}

/**
 * Copies every file the database names to the other place, reads each back, and only then says that they are there. The
 * first place keeps its copies. Run with the server stopped; run again, also after it finished, it copies what is missing,
 * such as a file that was shared meanwhile by a server that was not stopped.
 */
const whole = (store: BlobStore, key: string, sha256: string) => store.get(key, { sha256 }).catch((e: unknown) => { if (e instanceof BlobCorruptError) return null; throw e; });

export async function moveFiles(data: string, to: 'sharepoint' | 'shared-folder' | 'folder', env: Env, log: (line: string) => void, net?: Network): Promise<{ moved: number; missing: string[] }> {
  if (!fs.existsSync(path.join(data, 'server.sqlite'))) throw new FileStoreError('There is no group server’s database in this data folder.');
  const there = elsewhere(env, data, log, net);
  // Without settings, the place to name is the one asked for, or for "to-folder" the one the note names (R5-4b-15).
  const meant = to === 'folder' ? (noted(data)?.kind ?? 'sharepoint') : to;
  if (!there) throw new FileStoreError(meant === 'shared-folder' ? 'Set RB_FILES_FOLDER and RB_FILES_KEY_FILE.' : 'Set RB_SHAREPOINT_DRIVE and the settings beside it.');
  if (to !== 'folder' && to !== there.kind) throw new FileStoreError(`The environment names ${named(there)}; use “${command(there.kind)}”.`);
  const at = noted(data);
  if (at && !same(at, there)) throw new FileStoreError(differs(at, there));
  if (to === 'folder' && at === null) throw new FileStoreError('This server’s files are in its data folder already.');
  const away = to !== 'folder';
  const wrong = await there.blobs.check(away);
  if (wrong) throw new FileStoreError(wrong);
  const folder = new FileBlobs(path.join(data, FOLDER));
  const [from, into] = away ? [folder, there.blobs] : [there.blobs, folder];
  const missing: string[] = [];
  let moved = 0;
  for (const key of keysNamed(data)) {
    const sha256 = key.split('/').pop()!;
    // One that is gone or damaged stays so; the server asks for it again. Any other trouble ends this, and nothing was changed.
    const there = at !== null && away ? await whole(into, key, sha256) : null;
    if (there) continue;
    const bytes = (await whole(from, key, sha256)) ?? (to === 'folder' ? await whole(into, key, sha256) : null);
    if (!bytes) { missing.push(key); continue; }
    await into.put(key, bytes, { sha256 });
    if (!(await whole(into, key, sha256))) throw new FileStoreError('A file that was copied could not be read back. Nothing was changed; run this again.');
    moved++;
  }
  note(data, away ? there : null);
  return { moved, missing };
}
