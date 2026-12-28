/**
 * The administrator's wizard (ADR 0052 §4, §5): what a prepared group server may be called and where it may be
 * prepared. The same patterns are checked again by `deploy.mjs`, which reads the folder's settings.json.
 */

/** Ways to run a group server that the wizard prepares a folder for. */
export type ServerKind = 'cloudflare' | 'self-hosted';

/** A server's name: also the worker's, the database's and, with `-files`, the bucket's at Cloudflare. */
export const SERVER_NAME = /^[a-z][a-z0-9-]{2,40}$/;

export function serverNameProblem(name: string): string | null {
  if (SERVER_NAME.test(name)) return null;
  return 'Give the server a name of 3 to 41 lower-case letters, digits or dashes, starting with a letter, such as reading-group.';
}

/** The storage limit the wizard offers: under the 10 GB that Cloudflare's R2 keeps without charge (K-79). */
export const DEFAULT_STORAGE_GB = 9;

export function storageProblem(gb: number): string | null {
  if (Number.isInteger(gb) && gb >= 1 && gb <= 10_000) return null;
  return 'Give the storage limit as a whole number of gigabytes, from 1 to 10000.';
}

/**
 * Folders a cloud service synchronises, known by a folder name in the path: a live SQLite database, a server's key or
 * an operator's token must never be placed in them (REQ-SYNC-05, ADR52-08). A folder synchronised under another name
 * is not recognised; the wizard's words ask for a folder that no service synchronises.
 */
export function looksCloudSynced(dir: string): boolean {
  return /[\\/](OneDrive|Dropbox|Google Drive|GoogleDrive|iCloud ?Drive|iCloudDrive|Box)([\\/ -]|$)/i.test(dir) || /Mobile Documents[\\/]com~apple~CloudDocs/i.test(dir);
}

/** What the person sees of a server they prepared: never a secret. */
export interface PreparedServer {
  id: string;
  kind: ServerKind;
  name: string;
  /** The folder on this computer, which the person chose. */
  folder: string;
  /** ISO time it was prepared. */
  at: string;
  /** Set once a group was created there with the creator's code, which then left this computer. */
  origin?: string;
  /** False once the creator's code was used and forgotten. */
  creatorCode: boolean;
}
