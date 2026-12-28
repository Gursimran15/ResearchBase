import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { generateKeys, keysFromJwk, type Ed25519Jwk, type ServerKeys } from '../keys';
import { syncFolder } from './fileBlobs';

const TMP_KEY = '.tmp-key-';
/** A temporary key file this old is a crash's leftover, not a server starting now (review M13-08). */
export const STALE_KEY_TMP_MS = 60 * 60 * 1000;

/**
 * The signing key of a local or self-hosted server, in its own file beside the database, never in the record database
 * (review M11-07): a copy or backup of the database carries no key, and the file can be protected and backed up on its
 * own terms.
 *
 * - **Creation.** The key is written to a temporary file, flushed to disk and then hard-linked to its name, so the file
 *   appears whole or not at all, also after a power loss or to a second server starting at the same moment; whichever
 *   key was linked first is kept (review M12-11).
 * - **Access.** Where the system has modes (Linux, macOS) the file is created readable by the server's account only
 *   (600), and an existing file that its group or others may read is refused. Windows has no modes: the file takes the
 *   data folder's access rules, so keep the data folder where only the server's account may read it, such as inside
 *   that account's profile (docs/DEVELOPMENT.md). The server cannot check this on Windows.
 *
 * - **Leftovers.** A temporary file older than an hour, left by a crash between writing and linking, is removed at
 *   the next start (review M13-08).
 *
 * A hosted server takes the key from a secret binding instead (docs/V02_PLAN.md).
 */
export async function loadOrCreateKeyFile(file: string, nowMs = Date.now()): Promise<ServerKeys> {
  removeStaleKeyTmp(path.dirname(file), nowMs);
  const existing = await readKey(file);
  if (existing) return existing;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { privateJwk } = await generateKeys();
  const tmp = path.join(path.dirname(file), `${TMP_KEY}${randomUUID()}`);
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(privateJwk));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.linkSync(tmp, file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    // The new name is flushed too, so a key a client may already have pinned is still there after a power loss.
    syncFolder(path.dirname(file));
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  const keys = await readKey(file);
  if (!keys) throw new Error(`The server key file ${path.basename(file)} could not be created.`);
  return keys;
}

/**
 * Removes temporary key files a crash left behind (a private key, or a second name of the real one). A recent one may
 * belong to a server starting at the same moment and is kept.
 */
function removeStaleKeyTmp(dir: string, nowMs: number): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) {
    if (!n.startsWith(TMP_KEY)) continue;
    const f = path.join(dir, n);
    try {
      if (nowMs - fs.statSync(f).mtimeMs > STALE_KEY_TMP_MS) fs.rmSync(f, { force: true });
    } catch {
      // Gone meanwhile, or held open: left for the next start.
    }
  }
}

async function readKey(file: string): Promise<ServerKeys | null> {
  let text: string;
  try {
    if (process.platform !== 'win32' && (fs.statSync(file).mode & 0o077) !== 0) {
      throw new Error('others may read it; allow only the server’s account (chmod 600)');
    }
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`The server key file ${path.basename(file)} could not be read: ${(e as Error).message}`);
  }
  try {
    return await keysFromJwk(JSON.parse(text) as Ed25519Jwk);
  } catch (e) {
    throw new Error(`The server key file ${path.basename(file)} could not be read: ${(e as Error).message}`);
  }
}
