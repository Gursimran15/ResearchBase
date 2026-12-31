import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * File access to a group's shared folder (ADR 0062 §9), behind a port so the stand-in synchronizer
 * (`testing/standIn.ts`) can inject what providers do: placeholders that fail a first read, locked files, a full disk.
 * Nothing here judges authority; names and bytes are never trusted by this layer's callers (§9).
 */

/** Why an access failed, as a replica must treat it (§9): only `missing` means the file is not there. */
export type FolderFailure =
  | 'missing' // no such file or folder
  | 'placeholder' // the provider has not brought the file to this device yet, or cannot now: retry, never damaged
  | 'locked' // another program holds it: retry
  | 'full' // no space left: stop writing, say so
  | 'other';

export class FolderError extends Error {
  constructor(readonly failure: FolderFailure, readonly rel: string, readonly code: string | undefined) {
    super(`${failure}: ${rel}${code ? ` (${code})` : ''}`);
  }
}

/** One name in a folder, stat-ed rather than trusted from the directory entry (§9 "Reading entries"). */
export interface FolderEntry {
  name: string;
  kind: 'file' | 'folder' | 'other';
  size: number;
  mtimeMs: number;
}

export type WriteResult = 'written' | 'present';

export interface FolderFs {
  /** The names in a folder under the root, each stat-ed. A missing folder lists as empty. */
  list(rel: string): Promise<FolderEntry[]>;
  read(rel: string): Promise<Uint8Array>;
  /**
   * Writes under a temporary name, flushes, reads back, then renames (§9). `present` when a file of that name already
   * holds the same bytes. A file of that name with other bytes is replaced only with `replace` (the reader's decision,
   * §9's 24 hours), else this throws `other`.
   */
  write(rel: string, bytes: Uint8Array, opts?: { replace?: boolean }): Promise<WriteResult>;
  /** Removes a file; a missing one is not an error. */
  remove(rel: string): Promise<void>;
  /**
   * For a folder only this process writes (a group's cache): a count that changes whenever any FolderFs of this process
   * writes or removes a file in that place (its first path segment). What the cache holds is then known without listing
   * it (R6-3b-12). Absent for a shared folder, which others change.
   */
  changes?(place: string): number;
}

/** The prefix of ResearchBase's temporary files in a shared folder; §9 removes those over a day old. */
export const TEMP_PREFIX = '~rb-';

const PLACEHOLDER_CODES = new Set(['UNKNOWN', 'ETIMEDOUT', 'EIO', 'ECANCELED', 'EAGAIN']);
const LOCKED_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

/**
 * Classifies a Node error. Windows cloud-file errors (a placeholder whose provider is offline or not running) reach
 * Node as `UNKNOWN` or `EIO`; a file another program holds as `EBUSY` or `EPERM`. This mapping is checked against the
 * stand-in only, not against each provider (ADR 0062 §15).
 */
export function failureOf(err: unknown): FolderFailure {
  const code = (err as { code?: unknown })?.code;
  if (typeof code !== 'string') return 'other';
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'full';
  if (LOCKED_CODES.has(code)) return 'locked';
  if (PLACEHOLDER_CODES.has(code)) return 'placeholder';
  return 'other';
}

const wrap = (rel: string, err: unknown): FolderError =>
  err instanceof FolderError ? err : new FolderError(failureOf(err), rel, (err as { code?: string })?.code);

/** A relative path inside the root: forward slashes, no `..`, no absolute form. */
export function inside(root: string, rel: string): string {
  if (rel === '') return root;
  if (rel.includes('\\') || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel) || rel.split('/').some((p) => p === '..' || p === '.' || p === '')) {
    throw new FolderError('other', rel, 'EBADPATH');
  }
  return path.join(root, ...rel.split('/'));
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.from(a.buffer, a.byteOffset, a.length).equals(Buffer.from(b.buffer, b.byteOffset, b.length));

/** Writes and removals under each root only this process writes, by first path segment (R6-3b-12). */
const counts = new Map<string, Map<string, number>>();
const countOf = (root: string) => {
  let c = counts.get(root);
  if (!c) counts.set(root, (c = new Map()));
  return c;
};

/**
 * The folder as Node sees it. `onlyWriter`: this process is the folder's only writer (a group's cache), so its writes and
 * removals are counted and `changes` is given; never for a shared folder.
 */
export function nodeFolderFs(root: string, o: { onlyWriter?: boolean } = {}): FolderFs {
  const key = path.resolve(root);
  const changed = (rel: string) => {
    if (!o.onlyWriter) return;
    const place = rel.split('/')[0]!;
    const c = countOf(key);
    c.set(place, (c.get(place) ?? 0) + 1);
  };
  const out: FolderFs = {
    async list(rel) {
      const dir = inside(root, rel);
      let names: string[];
      try {
        names = await fs.promises.readdir(dir);
      } catch (e) {
        if (failureOf(e) === 'missing') return [];
        throw wrap(rel, e);
      }
      const out: FolderEntry[] = [];
      for (const name of names.sort()) {
        try {
          const st = await fs.promises.stat(path.join(dir, name));
          out.push({ name, kind: st.isFile() ? 'file' : st.isDirectory() ? 'folder' : 'other', size: st.size, mtimeMs: st.mtimeMs });
        } catch (e) {
          // Gone between listing and stat-ing, or a placeholder that cannot be stat-ed now: listed as other, read later.
          if (failureOf(e) !== 'missing') out.push({ name, kind: 'other', size: 0, mtimeMs: 0 });
        }
      }
      return out;
    },

    async read(rel) {
      try {
        return new Uint8Array(await fs.promises.readFile(inside(root, rel)));
      } catch (e) {
        throw wrap(rel, e);
      }
    },

    async write(rel, bytes, opts) {
      const target = inside(root, rel);
      const dir = path.dirname(target);
      try {
        return await writeNow(rel, bytes, opts, target, dir);
      } finally {
        changed(rel);
      }
    },

    async remove(rel) {
      try {
        await fs.promises.rm(inside(root, rel), { force: true });
      } catch (e) {
        throw wrap(rel, e);
      } finally {
        changed(rel);
      }
    },
  };
  if (o.onlyWriter) out.changes = (place) => countOf(key).get(place) ?? 0;
  return out;

  async function writeNow(rel: string, bytes: Uint8Array, opts: { replace?: boolean } | undefined, target: string, dir: string): Promise<WriteResult> {
      try {
        // A file there is read to compare only when its size is the same: one of another size is not these bytes, and is
        // written over (or refused) unread, whatever its size, even beyond what can be read at once (R6-4d-01).
        let size = await fs.promises.stat(target).then((s) => s.size, (e: unknown) => (failureOf(e) === 'missing' ? null : Promise.reject(e)));
        const existing = size === bytes.length ? await fs.promises.readFile(target).catch((e: unknown) => (failureOf(e) === 'missing' ? null : Promise.reject(e))) : null;
        if (existing && same(new Uint8Array(existing), bytes)) return 'present';
        // Gone between the look at its size and the read: there is no file there now, and it is written (R6-4e-03).
        if (size === bytes.length && !existing) size = null;
        if (size !== null && !opts?.replace) throw new FolderError('other', rel, 'EEXIST');
        await fs.promises.mkdir(dir, { recursive: true });
        const temp = path.join(dir, `${TEMP_PREFIX}${randomBytes(8).toString('hex')}.tmp`);
        const h = await fs.promises.open(temp, 'wx');
        try {
          try {
            await h.writeFile(bytes);
            await h.sync();
          } finally {
            await h.close();
          }
          const back = new Uint8Array(await fs.promises.readFile(temp));
          if (!same(back, bytes)) throw new FolderError('other', rel, 'EREADBACK');
          await fs.promises.rename(temp, target);
        } catch (e) {
          await fs.promises.rm(temp, { force: true });
          throw e;
        }
        return 'written';
      } catch (e) {
        throw wrap(rel, e);
      }
  }
}

/** Removes ResearchBase's temporary files older than `ageMs` in the given folders (§9: over a day old). */
export async function removeStaleTemps(folder: FolderFs, dirs: readonly string[], now: number, ageMs = 24 * 3600_000): Promise<string[]> {
  const removed: string[] = [];
  for (const d of dirs) {
    for (const e of await folder.list(d)) {
      if (e.kind === 'file' && e.name.startsWith(TEMP_PREFIX) && now - e.mtimeMs > ageMs) {
        const rel = d ? `${d}/${e.name}` : e.name;
        await folder.remove(rel);
        removed.push(rel);
      }
    }
  }
  return removed;
}
