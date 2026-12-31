/**
 * Where each file of a folder group lives (ADR 0062 §9):
 *
 * ```
 * researchbase-group.json      plain marker; never trusted
 * charter/<name>.rbc           statements
 * keys/<name>.rbk              wraps
 * requests/<name>.rbreq        requests to join
 * ops/<2>/<name>.rbpack        packs, spread over 1,024 subfolders by the name's first two characters
 * files/<2>/<name>.rbf         PDFs
 * ```
 *
 * Names are lowercase base32, 52 characters (`nameOf`); every path is under 120 characters. A name read from a folder
 * is never trusted: `placeOf` says what a path would hold, and the reader checks its bytes against the name.
 */

export type Place = 'charter' | 'keys' | 'requests' | 'ops' | 'files';

const EXT: Record<Place, string> = { charter: 'rbc', keys: 'rbk', requests: 'rbreq', ops: 'rbpack', files: 'rbf' };
const SPREAD: ReadonlySet<Place> = new Set(['ops', 'files']);
export const MARKER = 'researchbase-group.json';
/** The largest file a group in a folder shares (its plaintext). */
export const FOLDER_FILE_MAX = 256 * 1024 * 1024;
export const PLACES: readonly Place[] = ['charter', 'keys', 'requests', 'ops', 'files'];
const NAME = /^[a-z2-7]{52}$/;

export const isName = (s: string): boolean => NAME.test(s);

/** The folder-relative path of a file named `name` in `place`, with forward slashes. */
export function pathOf(place: Place, name: string): string {
  if (!isName(name)) throw new Error('not a file name');
  return SPREAD.has(place) ? `${place}/${name.slice(0, 2)}/${name}.${EXT[place]}` : `${place}/${name}.${EXT[place]}`;
}

/** The directories a replica lists to see every file: the top places, and for spread places their subfolders as found. */
export const topDirs = (): string[] => [...PLACES];

/**
 * What a folder-relative path holds, by its shape alone: its place and name, or null for anything else (a provider's
 * stray, a conflict copy, a temporary file). A conflict copy is read by content elsewhere; here it is just not a name.
 */
export function placeOf(rel: string): { place: Place; name: string } | null {
  const parts = rel.split('/');
  for (const place of PLACES) {
    const ext = `.${EXT[place]}`;
    const file = parts.at(-1)!;
    if (parts[0] !== place || !file.endsWith(ext)) continue;
    const name = file.slice(0, -ext.length);
    if (!isName(name)) return null;
    if (SPREAD.has(place) ? parts.length === 3 && parts[1] === name.slice(0, 2) : parts.length === 2) return { place, name };
    return null;
  }
  return null;
}

/** The place a stray file's extension suggests, so a renamed or conflict copy is read as that kind (§9: read by content). */
export function placeByExtension(rel: string): Place | null {
  const file = rel.split('/').at(-1)!.toLowerCase();
  // OneDrive (`name-COMPUTER.rbc`), Google Drive (`name (1).rbc`) and Dropbox (`name (… conflicted copy).rbc`) keep it last.
  return PLACES.find((p) => file.endsWith(`.${EXT[p]}`)) ?? null;
}
