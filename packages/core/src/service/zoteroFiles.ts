import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { isBelow, samePath } from '@researchbase/domain/biblio/zoteroFiles';
import type { ZoteroFileState } from '@researchbase/domain/biblio/zoteroReport';
import type { FileUpload } from '../store/files';

/**
 * Copies one file that Zotero named (ADR 0042). The address was checked as text; here the disk is asked: where the path
 * really leads, that it still lies below an allowed folder, that it is an ordinary file, and that it is what it says.
 */
export const MOST_BYTES = 512 * 1024 * 1024;
const STEP = 4 * 1024 * 1024;

export interface NotCopied { ok: false; file: ZoteroFileState; reason: string }
export const notCopied = (file: ZoteroFileState, reason: string): NotCopied => ({ ok: false, file, reason });

const slashes = (p: string) => p.replace(/^\\\\\?\\(?=[A-Za-z]:)/, '').replace(/\\/g, '/');
const onNetwork = (p: string) => /^\/\//.test(slashes(p));

/** The file, opened, or why not. `stored`: Zotero's own copy. The caller closes the handle. */
async function openNamed(path: string, folder: string, stored: boolean): Promise<{ ok: true; handle: fs.promises.FileHandle; size: number } | NotCopied> {
  const gone = stored ? notCopied('not-here', 'The file is not on this computer. Open it once in Zotero, then import again.') : notCopied('moved', 'The file is not where Zotero expects it.');
  let handle: fs.promises.FileHandle | null = null;
  try {
    const [real, root] = [await fs.promises.realpath(path), await fs.promises.realpath(folder)];
    if (onNetwork(real) || onNetwork(root)) return notCopied('refused', 'It lies on another computer or a network drive, where ResearchBase reads nothing unasked. Add the PDF by hand.');
    if (!isBelow(slashes(real), slashes(root))) return notCopied('refused', 'Its path leads out of the folder that was allowed.');
    handle = await fs.promises.open(real, 'r');
    const [opened, named] = [await handle.stat({ bigint: true }), await fs.promises.stat(real, { bigint: true })];
    const same = opened.ino === named.ino && opened.dev === named.dev && samePath(slashes(await fs.promises.realpath(path)), slashes(real));
    const problem = !opened.isFile() ? 'It is not an ordinary file.' : !same ? 'It was replaced while it was read. Import again.' : opened.size === 0n ? 'The file is empty.' : opened.size > BigInt(MOST_BYTES) ? 'The file is larger than 512 MB.' : null;
    if (problem) { await handle.close(); return notCopied('refused', problem); }
    return { ok: true, handle, size: Number(opened.size) };
  } catch (e) {
    await handle?.close().catch(() => undefined);
    const code = (e as NodeJS.ErrnoException).code ?? '';
    if (code === 'ENOENT' || code === 'ENOTDIR') return gone;
    return notCopied('unreadable', code === 'EBUSY' ? 'Another program is using the file. Import again when it is closed.' : code === 'EPERM' || code === 'EACCES' ? 'This computer does not let ResearchBase read the file.' : `The file could not be read (${code || 'unknown error'}).`);
  }
}

export interface Named { path: string; folder: string; stored: boolean; pdf: boolean }

/** Copies the file into an upload, abandoned when it is refused. A full disk is thrown: it stops the import. */
export async function copyNamed(f: Named, begin: () => FileUpload): Promise<{ ok: true; upload: FileUpload } | NotCopied> {
  const o = await openNamed(f.path, f.folder, f.stored);
  if (!o.ok) return o;
  let upload: FileUpload | null = null;
  try {
    const buffer = Buffer.allocUnsafe(Math.min(STEP, o.size));
    for (let at = 0; ;) {
      const { bytesRead } = await o.handle.read(buffer, 0, buffer.length, at);
      if (!bytesRead) break;
      const bytes = buffer.subarray(0, bytesRead);
      if (at === 0 && f.pdf && bytes.subarray(0, 1024).indexOf('%PDF-') < 0) return notCopied('unreadable', 'The file is not a PDF, although Zotero says so.');
      upload ??= begin();
      upload.append(bytes);
      at += bytesRead;
      if (at > MOST_BYTES) { upload.abort(); return notCopied('refused', 'The file is larger than 512 MB.'); }
    }
    if (!upload || upload.size !== o.size) { upload?.abort(); return notCopied('unreadable', 'The file changed while it was read. Import again.'); }
    return { ok: true, upload };
  } catch (e) {
    upload?.abort();
    if ((e as NodeJS.ErrnoException).code === 'ENOSPC') throw e;
    return notCopied('unreadable', `The file could not be copied (${(e as NodeJS.ErrnoException).code ?? 'unknown error'}).`);
  } finally {
    await o.handle.close().catch(() => undefined);
  }
}

/** The SHA-256 of a named file, to see whether it is here already; null when it cannot be read. */
export async function hashNamed(f: Named): Promise<string | null> {
  const o = await openNamed(f.path, f.folder, f.stored);
  if (!o.ok) return null;
  try {
    const h = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(STEP, o.size));
    for (let at = 0; ;) {
      const { bytesRead } = await o.handle.read(buffer, 0, buffer.length, at);
      if (!bytesRead) return h.digest('hex');
      h.update(buffer.subarray(0, bytesRead));
      at += bytesRead;
    }
  } catch {
    return null;
  } finally {
    await o.handle.close().catch(() => undefined);
  }
}
