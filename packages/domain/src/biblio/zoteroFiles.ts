/**
 * Which files that Zotero names may be read (ADR 0042, D-95). A program on Zotero's port names them, so nothing here
 * trusts the address: only ordinary local paths, stored files only from their place in Zotero's storage folder, linked
 * files only from folders the person allowed. Pure text rules; the core then follows links on the disk and checks again.
 */

export type FilePlace = { path: string } | { refused: 'network' | 'not-a-file' };

/** Names that Windows gives to devices, with or without an extension. */
const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\..*)?$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** The path in a `file:` address, with `/` between its parts; refused unless it is a plain absolute path on this computer. */
export function localPath(url: string): FilePlace {
  const m = /^file:\/\/([^/\\]*)(\/[^?#]*)$/i.exec(url);
  if (!m) return { refused: /^file:\/\/[^/\\]*[\\/]/i.test(url) ? 'not-a-file' : /^file:/i.test(url) ? 'network' : 'not-a-file' };
  if (m[1] && m[1].toLowerCase() !== 'localhost') return { refused: 'network' };
  let p: string;
  try { p = decodeURIComponent(m[2]!); } catch { return { refused: 'not-a-file' }; }
  if (CONTROL.test(p)) return { refused: 'not-a-file' };
  if (/^[\\/]{2}/.test(p)) return { refused: 'network' };
  const windows = /^\/[A-Za-z]:[\\/]/.test(p);
  if (windows) p = p.slice(1).replace(/\\/g, '/');
  const parts = p.split('/').slice(1);
  if (!parts.length || parts.some((s) => s === '' || s === '.' || s === '..')) return { refused: 'not-a-file' };
  // A colon would name a stream within a file; Windows drops dots and spaces at the end, so such a name means another.
  if (windows && parts.some((s) => /[:*?"<>|]/.test(s) || /[. ]$/.test(s) || DEVICE.test(s))) return { refused: 'not-a-file' };
  return { path: p };
}

export const folderOfPath = (path: string): string => path.slice(0, Math.max(path.lastIndexOf('/'), 0)) || '/';
export const nameOfPath = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** Windows does not tell large letters from small ones in paths. */
const fold = (p: string) => (/^[A-Za-z]:/.test(p) ? p.toLowerCase() : p).replace(/\/+$/, '');
export const isBelow = (path: string, folder: string): boolean => fold(path).startsWith(`${fold(folder)}/`);
export const samePath = (a: string, b: string): boolean => fold(a) === fold(b);

/** Zotero's storage folder, when this is the place of the stored file of that attachment: `…/storage/<key>/<name>`. */
export function storageOf(path: string, key: string): string | null {
  const inner = folderOfPath(path);
  const storage = folderOfPath(inner);
  return nameOfPath(inner) === key && nameOfPath(storage).toLowerCase() === 'storage' ? storage : null;
}

export interface NamedFolder { path: string; files: number }

/** The most folders a person is asked about at once; more are put together under the folder above them. */
const ASKED = 12;
/** A drive or the top of the disk is never offered: allowing it would allow everything (M52-03). */
export const deepEnough = (folder: string) => folder.split('/').filter(Boolean).length >= 2;

/** The folders in which linked files lie, with how many of the files each holds. Every file is below exactly one, except one at the top of a drive: it is below none. */
export function foldersOf(paths: readonly string[]): NamedFolder[] {
  const by = new Map<string, { path: string; files: number }>();
  const add = (path: string, files: number) => { const k = fold(path); const f = by.get(k); if (f) f.files += files; else by.set(k, { path, files }); };
  for (const p of paths) if (deepEnough(folderOfPath(p))) add(folderOfPath(p), 1);
  for (;;) {
    // A folder within another one that is named already goes with it.
    for (const [k, f] of by) {
      const above = [...by.values()].find((o) => o !== f && isBelow(f.path, o.path));
      if (above) { above.files += f.files; by.delete(k); }
    }
    if (by.size <= ASKED) break;
    const deepest = [...by.entries()].filter(([, f]) => deepEnough(folderOfPath(f.path))).sort((a, b) => b[1].path.split('/').length - a[1].path.split('/').length)[0];
    if (!deepest) break;
    by.delete(deepest[0]);
    add(folderOfPath(deepest[1].path), deepest[1].files);
  }
  return [...by.values()].sort((a, b) => b.files - a.files || a.path.localeCompare(b.path));
}
