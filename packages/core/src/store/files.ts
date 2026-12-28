import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/sqlite';

export class FileIntegrityError extends Error {}

/** Flushes a directory entry where the platform allows it (POSIX); Windows commits renames without it. */
function syncDir(dir: string): void {
  let fd: number | null = null;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch {
    // Not supported for directories on this platform.
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** The SHA-256 of a file, read in parts (a file of hundreds of megabytes is not held in memory to check it). */
function hashFile(file: string): string {
  const h = createHash('sha256');
  const buf = Buffer.allocUnsafe(8 * 1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

const PART = 8 * 1024 * 1024;

/**
 * The SHA-256 of a file, read in parts on the thread pool, the event loop free between parts (review M2-02: a
 * 400 MB read-back on the core's thread held every other call for over a second). With `into`, the bytes are also
 * copied there, for a caller that needs them.
 */
export async function hashFileAsync(file: string, into?: Uint8Array): Promise<string> {
  const h = createHash('sha256');
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = into ? null : Buffer.allocUnsafe(PART);
    let at = 0;
    for (;;) {
      const target = into ? into.subarray(at, Math.min(into.byteLength, at + PART)) : buf!;
      if (target.byteLength === 0) {
        // The file is longer than expected: hash the rest so the comparison fails.
        const extra = Buffer.allocUnsafe(PART);
        const { bytesRead } = await fh.read(extra, 0, extra.length, at);
        if (bytesRead === 0) break;
        h.update(extra.subarray(0, bytesRead));
        at += bytesRead;
        continue;
      }
      const { bytesRead } = await fh.read(target, 0, target.byteLength, at);
      if (bytesRead === 0) break;
      h.update(target.subarray(0, bytesRead));
      at += bytesRead;
    }
  } finally {
    await fh.close();
  }
  return h.digest('hex');
}

/** A file being written in parts, for example a large PDF imported chunk by chunk (review scenario 6). */
export class FileUpload {
  private fd: number | null;
  private readonly hash = createHash('sha256');
  size = 0;

  constructor(readonly tmp: string) {
    this.fd = fs.openSync(tmp, 'wx');
  }

  append(bytes: Uint8Array): void {
    if (this.fd === null) throw new Error('upload closed');
    let off = 0;
    while (off < bytes.byteLength) off += fs.writeSync(this.fd, bytes, off, bytes.byteLength - off);
    this.hash.update(bytes);
    this.size += bytes.byteLength;
  }

  /** Flushes and closes the file; returns the hash of what was appended. */
  seal(): string {
    if (this.fd === null) throw new Error('upload closed');
    try {
      fs.fsyncSync(this.fd);
    } finally {
      fs.closeSync(this.fd);
      this.fd = null;
    }
    return this.hash.digest('hex');
  }

  /** Like `seal`, with the flush on the thread pool, so the event loop is free while the disk writes. */
  async sealAsync(): Promise<string> {
    if (this.fd === null) throw new Error('upload closed');
    const fd = this.fd;
    this.fd = null;
    try {
      await new Promise<void>((resolve, reject) => fs.fsync(fd, (e) => (e ? reject(e) : resolve())));
    } finally {
      fs.closeSync(fd);
    }
    return this.hash.digest('hex');
  }

  abort(): void {
    if (this.fd !== null) {
      try { fs.closeSync(this.fd); } catch { /* already closed */ }
      this.fd = null;
    }
    fs.rmSync(this.tmp, { force: true });
  }
}

/**
 * Content-addressed files of one workspace: `files/<first two hex>/<sha256>` (DATA_MODEL). A file is written to a
 * temporary name in `files/incoming`, flushed, its hash verified by reading it back, then renamed, so a crash never
 * leaves a partial file under a valid name. Identical bytes are stored once per workspace.
 */
export class FileStore {
  constructor(private readonly db: Db, private readonly dir: string) {}

  /** Starts writing a file in parts. */
  begin(): FileUpload {
    const incoming = path.join(this.dir, 'incoming');
    fs.mkdirSync(incoming, { recursive: true });
    return new FileUpload(path.join(incoming, `${randomBytes(8).toString('hex')}.tmp`));
  }

  /** Stores a sealed-or-open upload under its hash; an identical stored file makes the upload a no-op. */
  finish(u: FileUpload, opts: { mediaType: string; originalName?: string }): { hash: string; size: number; created: boolean } {
    let hash: string;
    try {
      hash = u.seal();
      if (this.has(hash)) {
        u.abort();
        return { hash, size: u.size, created: false };
      }
      if (hashFile(u.tmp) !== hash) throw new FileIntegrityError('file changed while it was written');
      const target = this.pathOf(hash);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.renameSync(u.tmp, target);
      syncDir(path.dirname(target));
    } catch (e) {
      u.abort();
      throw e;
    }
    return this.register(hash, u.size, opts);
  }

  /** Stores of one hash in progress: a second upload of the same bytes waits for the first (review M3-05). */
  private readonly storing = new Map<string, Promise<unknown>>();
  /** Uploads of each hash between sealing and their result, waiting ones included (review M4-07). */
  private readonly holding = new Map<string, number>();

  /**
   * `finish` for large uploads: the flush and the read-back run off the event loop, so the core answers other calls
   * meanwhile (review M2-02). Uploads of the same bytes are stored one after the other: two renames onto one name
   * at once fail on Windows, and the later upload then finds the file stored and is a duplicate.
   */
  async finishAsync(u: FileUpload, opts: { mediaType: string; originalName?: string }): Promise<{ hash: string; size: number; created: boolean }> {
    let hash: string;
    try {
      hash = await u.sealAsync();
    } catch (e) {
      u.abort();
      throw e;
    }
    this.holding.set(hash, (this.holding.get(hash) ?? 0) + 1);
    try {
      // Checked and claimed with no await in between, so only one store per hash runs.
      while (this.storing.has(hash)) await this.storing.get(hash)!.catch(() => undefined);
      const work = this.storeSealed(u, hash, opts);
      this.storing.set(hash, work);
      try {
        return await work;
      } finally {
        if (this.storing.get(hash) === work) this.storing.delete(hash);
      }
    } finally {
      const n = this.holding.get(hash)! - 1;
      if (n) this.holding.set(hash, n);
      else this.holding.delete(hash);
    }
  }

  private async storeSealed(u: FileUpload, hash: string, opts: { mediaType: string; originalName?: string }): Promise<{ hash: string; size: number; created: boolean }> {
    try {
      if (this.has(hash)) {
        u.abort();
        return { hash, size: u.size, created: false };
      }
      if ((await hashFileAsync(u.tmp)) !== hash) throw new FileIntegrityError('file changed while it was written');
      const target = this.pathOf(hash);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      try {
        await fs.promises.rename(u.tmp, target);
      } catch (e) {
        // On Windows, replacing a file another process holds open (the extractor reading it) fails: if those are
        // the same bytes, already stored, this upload is a duplicate, not an error.
        if (this.has(hash)) {
          u.abort();
          return { hash, size: u.size, created: false };
        }
        throw e;
      }
      syncDir(path.dirname(target));
    } catch (e) {
      u.abort();
      throw e;
    }
    return this.register(hash, u.size, opts);
  }

  private register(hash: string, size: number, opts: { mediaType: string; originalName?: string }): { hash: string; size: number; created: boolean } {
    this.db.prepare('insert or replace into file(hash, size, media_type, original_name, created_at) values (?, ?, ?, ?, ?)')
      .run(hash, size, opts.mediaType, opts.originalName ?? null, new Date().toISOString());
    return { hash, size, created: true };
  }

  /** Removes partial files left by an earlier session that ended during a write (at start, before any upload). */
  removePartial(): number {
    let n = 0;
    const rm = (f: string) => { fs.rmSync(f, { force: true }); n++; };
    try {
      for (const name of fs.readdirSync(path.join(this.dir, 'incoming'))) rm(path.join(this.dir, 'incoming', name));
    } catch { /* none */ }
    // Earlier versions wrote the temporary file beside its target.
    let shards: string[] = [];
    try { shards = fs.readdirSync(this.dir).filter((s) => /^[0-9a-f]{2}$/.test(s)); } catch { /* none */ }
    for (const s of shards) for (const name of fs.readdirSync(path.join(this.dir, s))) if (name.endsWith('.tmp')) rm(path.join(this.dir, s, name));
    return n;
  }

  pathOf(hash: string): string {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('invalid file hash');
    return path.join(this.dir, hash.slice(0, 2), hash);
  }

  /** The hashes that are both registered and on disk: one directory listing per shard, not one check per file. */
  present(): Set<string> {
    const known = new Set((this.db.prepare('select hash from file').all() as { hash: string }[]).map((r) => r.hash));
    const out = new Set<string>();
    if (known.size === 0) return out;
    let shards: string[];
    try {
      shards = fs.readdirSync(this.dir);
    } catch {
      return out;
    }
    for (const shard of shards) {
      if (!/^[0-9a-f]{2}$/.test(shard)) continue;
      let names: string[];
      try {
        names = fs.readdirSync(path.join(this.dir, shard));
      } catch {
        continue;
      }
      for (const n of names) if (known.has(n)) out.add(n);
    }
    return out;
  }

  has(hash: string): boolean {
    return !!this.db.prepare('select 1 from file where hash = ?').get(hash) && fs.existsSync(this.pathOf(hash));
  }

  info(hash: string): { hash: string; size: number; mediaType: string; originalName: string | null } | null {
    const r = this.db.prepare('select hash, size, media_type mediaType, original_name originalName from file where hash = ?').get(hash) as
      { hash: string; size: number; mediaType: string; originalName: string | null } | undefined;
    return r ?? null;
  }

  add(bytes: Uint8Array, opts: { mediaType: string; originalName?: string }): { hash: string; size: number; created: boolean } {
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (this.has(hash)) return { hash, size: bytes.byteLength, created: false };
    // Written and flushed to the disk before it gets its final name (review M1-10), so a crash or power loss cannot
    // leave a partial file under a valid name while the database row survives.
    const u = this.begin();
    try {
      u.append(bytes);
    } catch (e) {
      u.abort();
      throw e;
    }
    return this.finish(u, opts);
  }

  /** Reads a file and verifies its hash; a mismatch (disk corruption, tampering) is an error, never silent. */
  read(hash: string): Uint8Array {
    const bytes = fs.readFileSync(this.pathOf(hash));
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new FileIntegrityError(`file ${hash.slice(0, 12)} failed its integrity check`);
    return bytes;
  }

  /** `read` in parts off the event loop (review M2-02): the whole file is still returned, as PDF.js needs it. */
  async readAsync(hash: string): Promise<Uint8Array> {
    const file = this.pathOf(hash);
    const { size } = await fs.promises.stat(file);
    const bytes = new Uint8Array(size);
    if ((await hashFileAsync(file, bytes)) !== hash) throw new FileIntegrityError(`file ${hash.slice(0, 12)} failed its integrity check`);
    return bytes;
  }

  /** Copies a stored file and returns the SHA-256 of what was copied, in parts off the event loop (backups). */
  async copyOut(hash: string, dest: string): Promise<{ sha256: string; size: number }> {
    await fs.promises.copyFile(this.pathOf(hash), dest);
    const sha256 = await hashFileAsync(dest);
    if (sha256 !== hash) throw new FileIntegrityError(`file ${hash.slice(0, 12)} failed its integrity check`);
    return { sha256, size: (await fs.promises.stat(dest)).size };
  }

  /**
   * Removes a stored file and its row: only for a file that nothing references (an import refused after storing).
   * Keeps it, and returns false, while another upload of the same bytes is being stored: that upload finds the file
   * stored and uses it, whichever of the two continues first (review M4-07).
   */
  discard(hash: string): boolean {
    if (this.holding.has(hash)) return false;
    this.db.prepare('delete from file where hash = ?').run(hash);
    fs.rmSync(this.pathOf(hash), { force: true });
    return true;
  }

  /** Removes the bytes (used for evicting cached copies; the record of the file stays). */
  evict(hash: string): boolean {
    const p = this.pathOf(hash);
    if (!fs.existsSync(p)) return false;
    fs.rmSync(p);
    return true;
  }
}
