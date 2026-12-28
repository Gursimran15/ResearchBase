import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as breathe } from 'node:timers/promises';
import { PlaceError, type BackupPlace, type PlacedFile } from './backupPlace';

/** What a place needs to hold copies; a folder has no account to sign in to. */
export type CopyStore = Pick<BackupPlace, 'list' | 'put' | 'get' | 'remove'>;

const PART = /^researchbase-[0-9a-f]{8}-[\dT-]+Z\.rbb\.part$/;
const STALE_MS = 86_400_000;
const PIECE = 1024 * 1024;

/** What the disk says, in words for the person. The path is shown in Settings and not repeated. */
function said(e: unknown): Error {
  if (e instanceof PlaceError) return e;
  switch ((e as NodeJS.ErrnoException | null)?.code) {
    case 'ENOENT': case 'ENOTDIR': case 'ENODEV': case 'ENXIO': case 'ENOTCONN': case 'EHOSTUNREACH': case 'EHOSTDOWN': case 'ETIMEDOUT':
      return new PlaceError('away', 'Your backup folder is not there now. Connect its disk and try again.');
    case 'ENOSPC': case 'EDQUOT':
      return new PlaceError('full', 'There is not enough room in your backup folder. Free some space there, or choose another folder.');
    case 'EFBIG':
      return new PlaceError('full', 'The disk of your backup folder takes no file of this size. A disk formatted as FAT32 ends at 4 GB; exFAT and NTFS do not. Choose a folder on such a disk.');
    case 'EACCES': case 'EPERM': case 'EROFS':
      return new PlaceError('not-allowed', 'ResearchBase may not write in your backup folder. Choose another one, or change who may write there.');
    case 'EIO': case 'UNKNOWN':
      return new PlaceError('broken', 'The disk of your backup folder answered with an error. It may be failing, or it was removed. Check the disk, or choose another folder.');
    default:
      return e instanceof Error ? e : new Error(String(e));
  }
}

async function copy(from: string, to: string, signal: AbortSignal, moved: (n: number) => void): Promise<void> {
  const r = await fs.promises.open(from, 'r');
  try {
    const w = await fs.promises.open(to, 'w');
    try {
      const piece = Buffer.alloc(PIECE);
      for (let at = 0; ;) {
        if (signal.aborted) throw new PlaceError('cancelled', 'Stopped.');
        const { bytesRead } = await r.read(piece, 0, PIECE, at);
        if (!bytesRead) break;
        for (let n = 0; n < bytesRead;) n += (await w.write(piece, n, bytesRead - n)).bytesWritten;
        at += bytesRead;
        moved(at);
        await breathe();
      }
      // A disk that is taken away after "copied" was said must have it.
      await w.sync();
    } finally {
      await w.close();
    }
  } finally {
    await r.close();
  }
}

async function marked(file: string, signal: AbortSignal): Promise<string> {
  const h = createHash('sha256');
  for await (const piece of fs.createReadStream(file, { highWaterMark: PIECE, signal })) h.update(piece as Buffer);
  return h.digest('hex');
}

/**
 * A folder the person chose, such as one on another disk or a share of their institution, as a place for encrypted copies
 * of backups (D-104). The disk may be away at any time: that is said, and nothing is made in its stead.
 */
export class FolderPlace implements CopyStore {
  constructor(private readonly folder: () => string) {}

  async list(): Promise<PlacedFile[]> {
    return this.saying(async (dir) => {
      const out: PlacedFile[] = [];
      for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
        // Links are not followed: what is listed can be fetched and removed.
        if (!e.isFile() || !e.name.endsWith('.rbb')) continue;
        out.push({ id: e.name, name: e.name, size: (await fs.promises.stat(path.join(dir, e.name))).size });
      }
      return out;
    });
  }

  /** Under another name until it is whole, so that a disk taken away meanwhile never holds what looks like a copy. */
  async put(name: string, file: string, o: { signal: AbortSignal; sent: (bytes: number) => void }): Promise<PlacedFile> {
    return this.saying(async (dir) => {
      await this.clear(dir);
      const to = path.join(dir, name);
      if (fs.existsSync(to)) throw new PlaceError('exists', 'A copy of this backup is there already, so nothing needs doing.');
      const part = `${to}.part`;
      try {
        await copy(file, part, o.signal, o.sent);
        const { size } = await fs.promises.stat(part);
        // Read again as the disk gives it: a bad stick is found out now, not on the day the copy is needed (M51-13).
        if (size !== (await fs.promises.stat(file)).size || (await marked(part, o.signal)) !== (await marked(file, o.signal))) throw new PlaceError('broken', 'The copy in your backup folder is not whole. Try again.');
        await fs.promises.rename(part, to);
        return { id: name, name, size };
      } catch (e) {
        await fs.promises.rm(part, { force: true }).catch(() => undefined);
        throw e;
      }
    });
  }

  async get(id: string, into: string, o: { signal: AbortSignal; got: (bytes: number) => void }): Promise<void> {
    await this.saying((dir) => copy(this.inside(dir, id), into, o.signal, o.got));
  }

  async remove(id: string): Promise<void> {
    await this.saying((dir) => fs.promises.rm(this.inside(dir, id)));
  }

  /** What an earlier attempt left when the program or the disk went away; a recent one may be another computer's, under way. */
  private async clear(dir: string): Promise<void> {
    for (const n of await fs.promises.readdir(dir)) {
      if (!PART.test(n)) continue;
      const f = path.join(dir, n);
      const s = await fs.promises.lstat(f).catch(() => null);
      if (s?.isFile() && Date.now() - s.mtimeMs > STALE_MS) await fs.promises.rm(f, { force: true }).catch(() => undefined);
    }
  }

  private inside(dir: string, id: string): string {
    if (path.basename(id) !== id) throw new PlaceError('not-found', 'This copy is not there any more. Open the list again.');
    return path.join(dir, id);
  }

  private async saying<T>(f: (dir: string) => Promise<T>): Promise<T> {
    try {
      return await f(this.folder());
    } catch (e) {
      throw said(e);
    }
  }
}

/** Whether copies can go there, tried by writing. `sameDisk`: a failing disk would take the copies too. */
export async function tryFolder(folder: string, dataDir: string): Promise<{ problem: string } | { path: string; sameDisk: boolean }> {
  try {
    const [real, lib] = [await fs.promises.realpath(folder), await fs.promises.realpath(dataDir)];
    const to = path.relative(lib, real);
    if (to === '' || (to !== '..' && !to.startsWith(`..${path.sep}`) && !path.isAbsolute(to))) return { problem: 'This folder belongs to the library itself. Choose one elsewhere, best on another disk.' };
    await fs.promises.rmdir(await fs.promises.mkdtemp(path.join(real, '.researchbase-')));
    return { path: real, sameDisk: (await fs.promises.stat(real)).dev === (await fs.promises.stat(lib)).dev };
  } catch (e) {
    const why = said(e);
    if (!(why instanceof PlaceError)) throw why;
    return { problem: why.code === 'not-allowed' ? 'ResearchBase may not write in this folder. Choose another one.' : why.message };
  }
}
