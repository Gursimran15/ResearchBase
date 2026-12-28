import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { BlobCorruptError, BlobExistsError, BlobKeyError, checkBlobKey, type BlobStore } from '../blobs';

const TMP = '.tmp-';
/** A temporary file older than this is a crash's leftover. */
const STALE_TMP_MS = 60 * 60 * 1000;
const SHA256 = /^[0-9a-f]{64}$/;

/**
 * The file store as a folder (local and self-hosted use).
 *
 * - **Writes.** A write goes to a temporary file in the same folder, which is flushed to disk (`fsync`) and then
 *   hard-linked to its key, and the key's folder is flushed where the system allows. A reader never sees a partial
 *   object: an object is whole or absent. An existing object is never replaced by a different write (review M11-06).
 * - **Power loss.** On Linux and macOS the folder is flushed too, so an object reported stored survives a power loss.
 *   Windows cannot flush a folder from Node: there an object reported stored may be absent after a power loss (never
 *   partial), and the caller treats "recorded but missing" as an upload to repeat (review M12-11).
 * - **Damage.** An object can still be damaged afterwards, for example by the disk. Given the digest, `get` refuses an
 *   object that does not match, and `put` repairs it. A digest is accepted only with a content-addressed key, whose
 *   last segment is that digest, so the digest is bound to the key and a healthy object is never replaced by other
 *   content under its own digest (review M12-05). A repair that Windows refuses because another program holds the
 *   object open is retried for about two seconds; then the write fails, the damaged object stays and the next upload
 *   tries again.
 * - **File systems.** Hard links are required (NTFS, ext4, APFS, and most others). A folder whose file system has none
 *   (exFAT, some network shares) is refused when the store opens, rather than failing on the first upload.
 * - **Size.** Objects are read and written whole in memory: this adapter serves the server's first increments only.
 *   Streamed and ranged access come before file synchronization (docs/V02_PLAN.md, increment 5; review M11-05).
 */
export class FileBlobs implements BlobStore {
  /**
   * @param seam For tests only: called between writing the temporary file and linking it to the key, to reach the path
   *   where the key appears meanwhile (review M12-10).
   */
  constructor(
    private readonly root: string,
    private readonly seam: { beforeLink?: (target: string) => void } = {},
  ) {
    fs.mkdirSync(root, { recursive: true });
    // Temporary files left by a crash are never objects: remove them. Only files old enough that no running server
    // can still be writing them, so a second server opening the same folder leaves the first's writes alone (M12-11).
    const cutoff = Date.now() - STALE_TMP_MS;
    for (const name of fs.readdirSync(root)) {
      if (!name.startsWith(TMP)) continue;
      const f = path.join(root, name);
      try {
        if (fs.statSync(f).mtimeMs < cutoff) fs.rmSync(f, { force: true });
      } catch {
        // Gone already.
      }
    }
    this.probeLinks();
  }

  private probeLinks(): void {
    const a = path.join(this.root, `${TMP}probe-${randomUUID()}`);
    const b = `${a}-link`;
    try {
      fs.writeFileSync(a, '');
      fs.linkSync(a, b);
    } catch (e) {
      throw new Error(`The file store folder cannot hold hard links (${(e as NodeJS.ErrnoException).code ?? 'error'}): choose a folder on NTFS, ext4, APFS or a similar file system.`);
    } finally {
      fs.rmSync(a, { force: true });
      fs.rmSync(b, { force: true });
    }
  }

  private file(key: string): string {
    return path.join(this.root, ...checkBlobKey(key).split('/'));
  }

  async put(key: string, bytes: Uint8Array, opts: { sha256?: string } = {}): Promise<{ size: number }> {
    const target = this.file(key);
    if (opts.sha256 !== undefined && (!SHA256.test(opts.sha256) || key.split('/').pop() !== opts.sha256)) {
      throw new BlobKeyError('A digest is accepted only with a content-addressed key: its last segment must be the digest.');
    }
    // The bytes must be the digest's, also on a first write, or a damaged upload would be stored as that object (review M13-01).
    if (opts.sha256 !== undefined && digest(bytes) !== opts.sha256) throw new BlobCorruptError('The bytes sent do not match their digest.');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.existsSync(target)) return await this.existing(target, bytes, opts.sha256);
    const tmp = path.join(this.root, `${TMP}${randomUUID()}`);
    try {
      writeDurably(tmp, bytes);
      this.seam.beforeLink?.(target);
      try {
        // A hard link fails if the target appeared meanwhile, so an object is never replaced by a racing write.
        fs.linkSync(tmp, target);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') return await this.existing(target, bytes, opts.sha256);
        throw e;
      }
      syncFolder(path.dirname(target));
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    return { size: bytes.byteLength };
  }

  /** An object already under its content-addressed key: the same bytes are a retried write; damaged bytes are repaired. */
  private async existing(target: string, bytes: Uint8Array, sha256: string | undefined): Promise<{ size: number }> {
    if (!sha256) throw new BlobExistsError('The object exists.');
    if (digest(bytes) !== sha256) throw new BlobCorruptError('The bytes sent do not match their digest.');
    if (digest(fs.readFileSync(target)) === sha256) return { size: bytes.byteLength };
    // Damaged: replaced by a complete, flushed copy renamed over it, so a reader sees the old or the new bytes.
    const tmp = path.join(this.root, `${TMP}${randomUUID()}`);
    try {
      writeDurably(tmp, bytes);
      await renameRetrying(tmp, target);
      syncFolder(path.dirname(target));
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    return { size: bytes.byteLength };
  }

  async get(key: string, opts: { sha256?: string } = {}): Promise<Uint8Array | null> {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(fs.readFileSync(this.file(key)));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      // A place on the disk that can no longer be read: this object is damaged, the others are not.
      if ((e as NodeJS.ErrnoException).code === 'EIO') throw new BlobCorruptError('The stored object cannot be read.');
      throw e;
    }
    if (opts.sha256 && digest(bytes) !== opts.sha256) throw new BlobCorruptError('The stored object is damaged.');
    return bytes;
  }

  async delete(key: string): Promise<void> {
    fs.rmSync(this.file(key), { force: true });
  }

  async list(prefix: string): Promise<string[]> {
    const dir = prefix ? this.file(prefix) : this.root;
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
    const out: string[] = [];
    const walk = (d: string, rel: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith(TMP)) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(d, e.name), r);
        else out.push(r);
      }
    };
    walk(dir, prefix);
    return out.sort();
  }
}

export function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Renames over an existing file. On Windows another program (a virus scanner, the search indexer, a backup tool) may
 * hold the file open for a moment, and the rename then fails with EPERM, EBUSY or EACCES: it is retried for about two
 * seconds, then the error is reported and the damaged object stays (review M12-11; seen in the test suite).
 */
export async function renameRetrying(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= 10 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
      await new Promise((r) => setTimeout(r, Math.min(400, 10 * 2 ** attempt)));
    }
  }
}

/** Writes a new file and flushes it to disk; refused if the file exists. */
export function writeDurably(file: string, bytes: Uint8Array, mode = 0o666): void {
  const fd = fs.openSync(file, 'wx', mode);
  try {
    let off = 0;
    while (off < bytes.byteLength) off += fs.writeSync(fd, bytes, off, bytes.byteLength - off);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Flushes a folder's entry list where the system allows it (not on Windows, where folders cannot be opened so). */
export function syncFolder(dir: string): void {
  let fd: number | null = null;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'EISDIR' && code !== 'EPERM' && code !== 'EINVAL' && code !== 'EBADF' && code !== 'EACCES') throw e;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}
