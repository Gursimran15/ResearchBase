import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PlaceError, type ObjectPlace } from '@researchbase/core/service/backupPlace';

/**
 * A group server's files in a folder that a provider's own application synchronizes: Google Drive for desktop, OneDrive,
 * a SharePoint library synchronized to this computer, Dropbox, or a network folder (ADR 0058 §7, the hybrid). It sits
 * under `SealedBlobs`, beside SharePoint: the folder gets every object sealed, under a sealed name.
 *
 * - **Never written over.** An object is written whole to a temporary name in its own folder, flushed, and then linked to
 *   its name, which fails if the name exists (renamed where the file system has no links, after a check).
 * - **Only its own names.** A listing gives only names of the form an `ObjectPlace` has (small letters, digits, `.`, `_`,
 *   `-`, not beginning with a dot). The files a provider or a system puts in a synchronized folder (`desktop.ini`,
 *   `.DS_Store`, conflict copies such as `name (1).rbo` or `name-COMPUTER.rbo`, temporary files) are never of that form, or
 *   are left out by name (review R5-4a-10).
 * - **A folder that is away** (not there, a share not connected, a placeholder the provider cannot fetch, a file that is
 *   locked) is said as `away`, never as an object missing or damaged. Its folder is never created: the server is told.
 * - Temporary files of this place older than a day are removed when their folder is listed.
 */
const NAME = /^[a-z0-9_-][a-z0-9._-]{0,199}$/;
const TEMP = '.rb-part-';
const STALE_MS = 24 * 60 * 60 * 1000;
/** Lowercase names that systems put in folders. */
const SYSTEM = new Set(['desktop.ini', 'thumbs.db']);

type Fail = NodeJS.ErrnoException;
const code = (e: unknown) => (e as Fail)?.code ?? '';

export class FolderObjectPlace implements ObjectPlace {
  constructor(readonly root: string, private readonly now: () => number = Date.now) {
    if (!path.isAbsolute(root)) throw new Error('an absolute folder');
  }

  private away(e: unknown): PlaceError {
    const why = code(e) === 'ENOENT' ? 'it is not there' : code(e) === 'EACCES' || code(e) === 'EPERM' ? 'it may not be read or written' : code(e) === 'EBUSY' ? 'a file in it is in use' : 'it does not answer';
    return new PlaceError('away', `The folder for the server’s files cannot be used now: ${why}. Check that it is connected and synchronized (${this.root}).`);
  }
  private failed(e: unknown): PlaceError {
    if (e instanceof PlaceError) return e;
    return code(e) === 'ENOSPC' || code(e) === 'EDQUOT' ? new PlaceError('full', 'The folder for the server’s files is full.') : this.away(e);
  }

  /** The folder itself must be there: it is never made here, since one that is missing may be a share not connected. */
  private async there(): Promise<void> {
    let ok = false;
    try { ok = (await fsp.stat(this.root)).isDirectory(); } catch (e) { throw this.away(e); }
    if (!ok) throw new PlaceError('away', `The folder for the server’s files is not a folder (${this.root}).`);
  }

  private dir(folder: string | null): string {
    if (folder !== null && !NAME.test(folder)) throw new PlaceError('refused', 'Not a name of this place.');
    return folder === null ? this.root : path.join(this.root, folder);
  }

  private file(folder: string | null, name: string): string {
    if (!NAME.test(name)) throw new PlaceError('refused', 'Not a name of this place.');
    return path.join(this.dir(folder), name);
  }

  /**
   * Whether the folder holds anything of ours at its top. A folder in use always does (the store's mark), so one with
   * nothing is a share not mounted, a provider still fetching, or a folder made again: away, not files lost (R5-4b-13).
   */
  private async holdsOurs(): Promise<boolean> {
    try {
      return (await fsp.readdir(this.root)).some((n) => NAME.test(n) && !SYSTEM.has(n));
    } catch (e) {
      throw this.away(e);
    }
  }

  async list(folder: string | null): Promise<{ files: string[]; folders: string[] }> {
    await this.there();
    const at = this.dir(folder);
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(at, { withFileTypes: true });
    } catch (e) {
      if (folder !== null && code(e) === 'ENOENT') return { files: [], folders: [] };
      throw this.away(e);
    }
    for (const t of entries) {
      if (!t.name.startsWith(TEMP)) continue;
      try {
        const p = path.join(at, t.name);
        if (this.now() - (await fsp.stat(p)).mtimeMs > STALE_MS) await fsp.rm(p, { force: true });
      } catch { /* in use, or gone already */ }
    }
    const ours = (t: fs.Dirent) => NAME.test(t.name) && !SYSTEM.has(t.name);
    return {
      files: entries.filter((t) => t.isFile() && ours(t)).map((t) => t.name).sort(),
      folders: folder === null ? entries.filter((t) => t.isDirectory() && ours(t)).map((t) => t.name).sort() : [],
    };
  }

  async get(folder: string | null, name: string): Promise<Uint8Array | null> {
    const file = this.file(folder, name);
    await this.there();
    try {
      return new Uint8Array(await fsp.readFile(file));
    } catch (e) {
      if (code(e) !== 'ENOENT') throw this.away(e);
    }
    // The store's mark is at the top, and a new folder is rightly empty there; every part is in a folder below it.
    if (folder !== null && !(await this.holdsOurs())) throw new PlaceError('away', `The folder for the server’s files is empty: it may not be connected, or its provider may still be fetching it (${this.root}).`);
    return null;
  }

  async put(folder: string | null, name: string, bytes: Uint8Array): Promise<void> {
    const file = this.file(folder, name);
    await this.there();
    const dir = path.dirname(file);
    const temp = path.join(dir, `${TEMP}${randomBytes(8).toString('hex')}`);
    try {
      if (folder !== null) await fsp.mkdir(dir);
    } catch (e) {
      if (code(e) !== 'EEXIST') throw this.failed(e);
    }
    const taken = () => new PlaceError('exists', 'There is an object of this name already.');
    if (await exists(file)) throw taken();
    try {
      const h = await fsp.open(temp, 'wx');
      try {
        // A write may take fewer bytes than given, on a full disk or a network folder (R5-4b-11): written until all are.
        for (let at = 0; at < bytes.length; ) {
          const { bytesWritten } = await h.write(bytes, at, bytes.length - at);
          if (bytesWritten <= 0) throw Object.assign(new Error('nothing written'), { code: 'EIO' });
          at += bytesWritten;
        }
        await h.sync();
      } finally {
        await h.close();
      }
      try {
        await fsp.link(temp, file);
      } catch (e) {
        if (code(e) === 'EEXIST') throw taken();
        // A file system without links (FAT, some virtual drives of providers): renamed, after the check, since a rename
        // on Windows would replace a file of that name.
        if (await exists(file)) throw taken();
        await fsp.rename(temp, file);
      }
    } catch (e) {
      throw this.failed(e);
    } finally {
      // The object is stored by now, or nothing is: a temporary file left in use is cleared when the folder is listed.
      await fsp.rm(temp, { force: true }).catch(() => undefined);
    }
  }

  async remove(folder: string | null, name: string): Promise<void> {
    const file = this.file(folder, name);
    await this.there();
    try {
      await fsp.unlink(file);
    } catch (e) {
      if (code(e) !== 'ENOENT') throw this.away(e);
    }
  }
}

const exists = (file: string) => fsp.access(file).then(() => true, (e: unknown) => {
  if (code(e) === 'ENOENT') return false;
  throw e;
});

/**
 * The longest path below the folder that the server writes: `u.<32 hex>` and a part's sealed name in base32
 * (`SealedBlobs` with `base32`; 16 bytes of nonce, a part index of up to six digits, `/` and a digest of 64).
 */
export const LONGEST_BELOW = 2 + 32 + 1 + Math.ceil(((16 + 6 + 1 + 64) * 8) / 5) + 4;
/** Windows' limit on a whole path, which Explorer, many applications and some providers' clients still keep. */
export const LONGEST_PATH = 259;

/**
 * What is wrong with a folder for the server's files, or null. It must be absolute, there (when `mustBeThere`, at its first
 * use), short enough, and apart from the
 * server's data folder and key file: a folder inside the data folder would be backed up and moved with it, and one that
 * holds the key would give the key to everyone who has the folder.
 */
export function folderProblem(root: string, data: string, keyFile: string, mustBeThere = true): string | null {
  if (!path.isAbsolute(root)) return 'RB_FILES_FOLDER must be a whole path, beginning at a drive or at /.';
  const [r, d, k] = [path.resolve(root), path.resolve(data), path.resolve(keyFile)];
  const within = (inner: string, outer: string) => { const rel = path.relative(outer, inner); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
  if (within(r, d) || within(d, r)) return 'RB_FILES_FOLDER must be apart from the server’s data folder: neither inside it nor holding it.';
  if (within(k, r)) return 'The key file must not be in RB_FILES_FOLDER: everyone who has the folder would have the key.';
  if (r.length + 1 + LONGEST_BELOW > LONGEST_PATH) return `RB_FILES_FOLDER is too long a path for the files below it: at most ${LONGEST_PATH - 1 - LONGEST_BELOW} characters, and it has ${r.length}. Choose a folder nearer the top of the drive.`;
  // Once in use, a folder that is away is said by the place, and the server starts without its files and asks again.
  if (!mustBeThere) return null;
  try {
    if (!fs.statSync(r).isDirectory()) return 'RB_FILES_FOLDER is not a folder.';
  } catch {
    return 'RB_FILES_FOLDER cannot be reached: make the folder, or connect the drive it is on.';
  }
  return null;
}
