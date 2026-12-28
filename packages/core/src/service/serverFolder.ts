import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, webcrypto } from 'node:crypto';
import { looksCloudSynced, serverNameProblem, storageProblem, type PreparedServer, type ServerKind } from '@researchbase/domain/serverPrep';

/**
 * The administrator's wizard (ADR 0052 §4, §5): prepares, on this computer, everything a group server needs, and does
 * nothing at Cloudflare or anywhere else. Two generators sit behind one interface: one folder for Cloudflare, with a
 * constant script the administrator runs with `node deploy.mjs`; one for a group's own computer, with `server.env`.
 *
 * - **The folder** comes from the system's dialog only, in the main process. A folder named after the server is made
 *   in it, under a temporary name first and renamed once whole, so a failure leaves nothing half written.
 * - **Refused:** a folder a cloud service synchronises, this library's folder or one inside it, a Git working copy, and
 *   a folder that already holds a server's key (ADR52-08). *Upgrade* takes only a folder that holds one.
 * - **The creator's code** (ADR52-04) is 32 random bytes kept in this computer's vault; only its SHA-256 is written.
 *   The wizard uses it to create the first group once the address is pasted, then forgets it.
 * - **The keys** are made here with the same calls as the server's `generateKeys` (an Ed25519 JWK) and the same form
 *   as its operator's token (32 random bytes, base64url); a server test loads them with the server's own code.
 */
export class ServerFolderError extends Error {}

/** One way of running a server: what it writes into a new folder, and into an existing one on an upgrade. */
export interface ServerFolderGenerator {
  kind: ServerKind;
  /** Files of the installation it needs, relative to the server's files. */
  needs: string[];
  write(dir: string, o: { name: string; storageQuotaBytes: number; origin?: string; creatorHash: string; appVersion: string; files: string }): Promise<void>;
  /** Replaces the server and the constant files; keeps every key and setting byte for byte. */
  upgrade(dir: string, o: { files: string; appVersion: string }): Promise<void>;
}

const SETTINGS_FORMAT = 'researchbase-cloudflare/1';
/** The worker's compatibility date: that of the example configuration the hosted tests run under. */
export const COMPATIBILITY_DATE = '2026-12-01';

/** A string of files, written with no group or others access where the system has modes. */
function put(file: string, text: string, secret = false): void {
  fs.writeFileSync(file, text, { flag: 'wx', ...(secret ? { mode: 0o600 } : {}) });
}

/** An Ed25519 private key as a JWK, as the server's `generateKeys` makes it. */
async function serverKeyJwk(): Promise<string> {
  const pair = (await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as unknown as webcrypto.CryptoKeyPair;
  return `${JSON.stringify(await webcrypto.subtle.exportKey('jwk', pair.privateKey))}\n`;
}

/** Errors on Windows while another program, such as a virus scanner, holds a just-written file for a moment. */
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRY_MS = [25, 50, 100, 200, 400, 800, 1600];

/** A rename that waits a moment and tries again while such a program holds a file in what is renamed. */
export async function renameSoon(from: string, to: string, rename: (a: string, b: string) => void = fs.renameSync): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      rename(from, to);
      return;
    } catch (e) {
      if (i === RETRY_MS.length || !TRANSIENT.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await new Promise((r) => setTimeout(r, RETRY_MS[i]));
    }
  }
}

/** Writes `server/` whole beside the old one, then puts it in its place: a failure leaves the old one. */
async function replaceServer(dir: string, appVersion: string, files: string, wanted: string[]): Promise<void> {
  const next = path.join(dir, `.server-${randomUUID().slice(0, 8)}`);
  try {
    fs.mkdirSync(next);
    for (const f of wanted) fs.copyFileSync(path.join(files, f), path.join(next, f));
    put(path.join(next, 'VERSION.txt'), `The ResearchBase group server from ResearchBase ${appVersion}, prepared ${new Date().toISOString().slice(0, 10)}.\n`);
    const target = path.join(dir, 'server');
    const old = path.join(dir, `.server-old-${randomUUID().slice(0, 8)}`);
    const had = fs.existsSync(target);
    if (had) await renameSoon(target, old);
    try {
      await renameSoon(next, target);
    } catch (e) {
      // The old server goes back to its place.
      if (had) await renameSoon(old, target);
      throw e;
    }
    fs.rmSync(old, { recursive: true, force: true, maxRetries: 5 });
  } finally {
    fs.rmSync(next, { recursive: true, force: true });
  }
}

export const cloudflareFolder: ServerFolderGenerator = {
  kind: 'cloudflare',
  needs: ['worker.mjs', 'THIRD_PARTY_NOTICES.txt', 'cloudflare/deploy.mjs', 'cloudflare/package.json', 'cloudflare/package-lock.json', 'cloudflare/README.txt'],
  async write(dir, o) {
    await this.upgrade(dir, o);
    // The version of wrangler is not kept here: deploy.mjs reads it from the package.json an upgrade replaces (R4-3-05).
    put(path.join(dir, 'settings.json'), `${JSON.stringify({ format: SETTINGS_FORMAT, name: o.name, storageQuotaBytes: o.storageQuotaBytes, compatibilityDate: COMPATIBILITY_DATE, signIn: 'key' }, null, 2)}\n`);
    put(path.join(dir, 'server-key.json'), await serverKeyJwk(), true);
    put(path.join(dir, 'operator.token'), `${randomBytes(32).toString('base64url')}\n`, true);
    put(path.join(dir, 'creator-code.sha256'), `${o.creatorHash}\n`);
  },
  async upgrade(dir, o) {
    await replaceServer(dir, o.appVersion, o.files, ['worker.mjs', 'THIRD_PARTY_NOTICES.txt']);
    // The constant files are the installation's: the script and the exact version of wrangler may have changed.
    for (const f of ['deploy.mjs', 'package.json', 'package-lock.json', 'README.txt']) fs.copyFileSync(path.join(o.files, 'cloudflare', f), path.join(dir, f));
  },
};

export const selfHostedFolder: ServerFolderGenerator = {
  kind: 'self-hosted',
  needs: ['server.mjs', 'THIRD_PARTY_NOTICES.txt'],
  async write(dir, o) {
    if (!o.origin) throw new ServerFolderError('Give the address members will use, starting with https://.');
    await this.upgrade(dir, o);
    // The server makes and keeps its own key in its data folder (ADR52-14); only the creator's code's hash is given.
    put(path.join(dir, 'server.env'), [
      '# The settings of a ResearchBase group server (docs/SELF_HOSTING.md), read with: node --env-file=server.env server/server.mjs',
      '# Keep this folder where only the server\'s account may read it.',
      `RB_SERVER_PUBLIC_ORIGIN=${o.origin}`,
      'RB_SERVER_DATA=data',
      'RB_SIGN_IN=key',
      `RB_CREATOR_CODE=${o.creatorHash}`,
      `RB_STORAGE_QUOTA_BYTES=${o.storageQuotaBytes}`,
      'RB_SERVER_PORT=8787',
      '# Set RB_SERVER_PROXY=1 once a web server on this computer passes every request on (docs/SELF_HOSTING.md, step 5).',
      '',
    ].join('\n'), true);
    put(path.join(dir, 'README.txt'), [
      `ResearchBase group server "${o.name}", for a computer of the group`,
      '',
      'ResearchBase prepared this folder. Nothing was sent anywhere.',
      '',
      '1. Copy this folder to the computer that is to run the server. It needs Node.js 22.13 or later.',
      '2. Put a web server with a certificate in front of it, for the address in server.env, as docs/SELF_HOSTING.md',
      '   shows (with Caddy, two lines). Then set RB_SERVER_PROXY=1 in server.env.',
      '3. In this folder, start it with:   node --env-file=server.env server/server.mjs',
      '   To start it with the computer, docs/SELF_HOSTING.md shows a service (Linux) and a scheduled task (Windows).',
      '4. In ResearchBase, paste the address in the window that prepared this folder.',
      '',
      'The server makes its signing key in the data folder at its first start. Back up that folder as the guide says.',
      '',
    ].join('\n'));
  },
  async upgrade(dir, o) {
    await replaceServer(dir, o.appVersion, o.files, ['server.mjs', 'THIRD_PARTY_NOTICES.txt']);
  },
};

/**
 * An address of a server: https, a host, and nothing after it. With `loopback`, also a server on this computer
 * (`http://127.0.0.1:port`), as Groups take one for a trial: members never reach such an address.
 */
export function isServerOrigin(text: string, loopback = false): boolean {
  try {
    const u = new URL(text.trim());
    const plain = u.username === '' && u.password === '' && u.pathname === '/' && u.search === '' && u.hash === '';
    if (loopback && u.protocol === 'http:' && u.hostname === '127.0.0.1') return plain;
    return u.protocol === 'https:' && plain && u.hostname.includes('.');
  } catch {
    return false;
  }
}

const GENERATORS: Record<ServerKind, ServerFolderGenerator> = { cloudflare: cloudflareFolder, 'self-hosted': selfHostedFolder };

/** Whether `inner` is `outer` or inside it, case-insensitively where the system ignores case. */
function within(inner: string, outer: string): boolean {
  const a = path.resolve(inner);
  const b = path.resolve(outer);
  const rel = process.platform === 'win32' ? path.relative(b.toLowerCase(), a.toLowerCase()) : path.relative(b, a);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Whether the folder is in a Git working copy, such as a project's, from which a key could be committed. A home
 * folder kept in Git as a whole (settings files) does not count: it would refuse every folder of the person, and the
 * `.gitignore` written into each prepared folder keeps its files out of any enclosing working copy.
 */
function insideGit(dir: string, home: string): boolean {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    // The nearest .git is the working copy the folder belongs to, as for Git itself.
    if (fs.existsSync(path.join(d, '.git'))) return !samePath(d, home);
    if (path.dirname(d) === d) return false;
  }
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
}

/** Why a folder chosen to prepare a server in is refused, or null. */
export function folderProblem(folder: string, o: { dataDir: string; upgrade?: boolean; home?: string }): string | null {
  if (looksCloudSynced(folder)) return 'This folder is synchronised with a cloud service, which would copy the server’s key and token there. Choose a folder that no service synchronises.';
  if (within(folder, o.dataDir)) return 'This is the folder of your library, or a folder in it. Choose another folder.';
  // ResearchBase's own folder, which holds the library; a folder further up, such as the home folder, is the person's
  // to choose (review R4-3-11: it was refused as "the folder of your library").
  if (samePath(folder, path.dirname(o.dataDir))) return 'This is ResearchBase’s own folder, which holds your library. Choose another folder.';
  if (insideGit(folder, o.home ?? os.homedir())) return 'This folder is in a Git working copy, from which the server’s key could be committed. Choose another folder.';
  const holdsKey = fs.existsSync(path.join(folder, 'server-key.json')) || fs.existsSync(path.join(folder, 'server.env'));
  if (o.upgrade) {
    if (!holdsKey || !fs.existsSync(path.join(folder, 'server'))) return 'This folder holds no server ResearchBase prepared. Choose the folder that holds settings.json or server.env.';
  } else if (holdsKey) {
    return 'This folder already holds a server. To give it a newer version, choose Upgrade a server I prepared.';
  }
  return null;
}

const PREPS = 'server-preps';
/** The vault keeps a value of up to 8 KiB; one prepared server takes about 250 bytes. */
export const PREPARED_MAX = 20;

interface Stored extends Omit<PreparedServer, 'creatorCode'> {
  code?: string;
}

interface Vault {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

/** The servers this computer prepared, with the creator's codes, in the vault. */
export class PreparedServers {
  constructor(
    private readonly vault: Vault,
    private readonly o: { files: string | null; dataDir: string; appVersion: string; chooseFolder: (purpose: 'server' | 'server-upgrade') => Promise<string | null>; now?: () => Date; home?: string },
  ) {}

  private async all(): Promise<Stored[]> {
    const raw = await this.vault.get(PREPS);
    if (!raw) return [];
    try {
      const v = JSON.parse(raw) as unknown;
      return Array.isArray(v) ? (v as Stored[]) : [];
    } catch {
      return [];
    }
  }

  private static view(s: Stored): PreparedServer {
    return { id: s.id, kind: s.kind, name: s.name, folder: s.folder, at: s.at, ...(s.origin ? { origin: s.origin } : {}), creatorCode: typeof s.code === 'string' };
  }

  async list(): Promise<PreparedServer[]> {
    return (await this.all()).map(PreparedServers.view);
  }

  private files(kind: ServerKind): string {
    const files = this.o.files;
    const missing = files === null ? ['the server'] : GENERATORS[kind].needs.filter((f) => !fs.existsSync(path.join(files, f)));
    if (files === null || missing.length) throw new ServerFolderError('This installation does not hold the server’s files. Install ResearchBase again from its installer.');
    return files;
  }

  /** Asks for a folder, checks it, and writes the server's folder in it. Null when the person closed the dialog. */
  async prepare(o: { kind: ServerKind; name: string; storageGb: number; origin?: string }): Promise<PreparedServer | null> {
    const problem = serverNameProblem(o.name) ?? storageProblem(o.storageGb) ?? (o.kind === 'self-hosted' && !isServerOrigin(o.origin ?? '') ? 'Give the address members will use, starting with https://, such as https://rb.example.org.' : null);
    if (problem) throw new ServerFolderError(problem);
    const files = this.files(o.kind);
    // At Cloudflare a server is found by its name in the account: a second folder of a name this computer prepared
    // would be taken for the same server, and its new key would shut that group out (review R4-3-01). deploy.mjs
    // stops that too, for folders prepared elsewhere. A folder that is gone no longer counts (review R4-3b-01): a new
    // folder of that name is then how a lost server is adopted (`deploy.mjs --adopt`), and the script's question at
    // Cloudflare still stops one that would replace the server's key.
    const same = o.kind === 'cloudflare' ? (await this.all()).find((x) => x.kind === 'cloudflare' && x.name === o.name && fs.existsSync(path.join(x.folder, 'settings.json'))) : undefined;
    if (same) throw new ServerFolderError(`This computer already prepared a server named ${o.name} for Cloudflare, in ${same.folder}. A second folder of that name would be taken for the same server there, and give it a new key that shuts its members out. To deploy or upgrade that server, use its folder. For a new server, choose another name. If that folder was never put at Cloudflare and you want to start again, delete it, or choose Forget ${o.name} above.`);
    if ((await this.all()).length >= PREPARED_MAX) throw new ServerFolderError(`This computer keeps ${PREPARED_MAX} prepared servers at most. Forget one you no longer need, then prepare this one.`);
    const chosen = await this.o.chooseFolder('server');
    if (chosen === null) return null;
    const folderWhy = folderProblem(chosen, { dataDir: this.o.dataDir, ...(this.o.home ? { home: this.o.home } : {}) });
    if (folderWhy) throw new ServerFolderError(folderWhy);
    const dir = path.join(chosen, o.name);
    if (fs.existsSync(dir)) throw new ServerFolderError(`There is already a folder named ${o.name} there. Choose another place, or another name.`);
    const code = randomBytes(32).toString('base64url');
    const creatorHash = createHash('sha256').update(code, 'utf8').digest('hex');
    const temp = path.join(chosen, `.${o.name}-preparing-${randomUUID().slice(0, 8)}`);
    try {
      fs.mkdirSync(temp);
      // Ignored by any Git working copy around it, this file included (git add -f aside).
      put(path.join(temp, '.gitignore'), '# Written by ResearchBase: this folder holds a server key and a token, which never go into Git.\n*\n');
      await GENERATORS[o.kind].write(temp, { name: o.name, storageQuotaBytes: o.storageGb * 1_000_000_000, ...(o.origin ? { origin: new URL(o.origin).origin } : {}), creatorHash, appVersion: this.o.appVersion, files });
      await renameSoon(temp, dir);
    } catch (e) {
      fs.rmSync(temp, { recursive: true, force: true });
      if (e instanceof ServerFolderError) throw e;
      throw new ServerFolderError(`The folder could not be written (${(e as NodeJS.ErrnoException).code ?? 'unknown'}). Choose a folder you may write to, with some free space.`);
    }
    const stored: Stored = { id: randomUUID(), kind: o.kind, name: o.name, folder: dir, at: (this.o.now?.() ?? new Date()).toISOString(), code };
    await this.vault.set(PREPS, JSON.stringify([...(await this.all()), stored]));
    return PreparedServers.view(stored);
  }

  /** Asks for a prepared folder and gives it this installation's server; its keys and settings stay as they are. */
  async upgrade(): Promise<{ folder: string; kind: ServerKind; name: string } | null> {
    const chosen = await this.o.chooseFolder('server-upgrade');
    if (chosen === null) return null;
    const why = folderProblem(chosen, { dataDir: this.o.dataDir, upgrade: true, ...(this.o.home ? { home: this.o.home } : {}) });
    if (why) throw new ServerFolderError(why);
    const kind: ServerKind = fs.existsSync(path.join(chosen, 'settings.json')) ? 'cloudflare' : 'self-hosted';
    let name = path.basename(chosen);
    if (kind === 'cloudflare') {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(chosen, 'settings.json'), 'utf8')) as { format?: unknown; name?: unknown };
        if (s.format !== SETTINGS_FORMAT || typeof s.name !== 'string') throw new Error('format');
        name = s.name;
      } catch {
        throw new ServerFolderError('settings.json in this folder is not one ResearchBase wrote. Choose the folder ResearchBase prepared.');
      }
    }
    const files = this.files(kind);
    try {
      await GENERATORS[kind].upgrade(chosen, { files, appVersion: this.o.appVersion });
    } catch (e) {
      // In the person's words, not as an internal error (review R4-3-11). Its keys and settings are not touched.
      if (e instanceof ServerFolderError) throw e;
      throw new ServerFolderError(`The folder could not be upgraded (${(e as NodeJS.ErrnoException).code ?? 'unknown'}): a file in it may be open in another program, or read-only. Close what may use it, then try again. Its key, token and settings were not changed.`);
    }
    return { folder: chosen, kind, name };
  }

  /** The creator's code of a prepared server, for creating its first group. */
  async code(id: string): Promise<{ code: string; server: PreparedServer }> {
    const s = (await this.all()).find((x) => x.id === id);
    if (!s) throw new ServerFolderError('This server is not among those prepared on this computer. Prepare it again.');
    if (!s.code) throw new ServerFolderError('The creator’s code of this server was already used, and this computer forgot it. Create a group there with Create a group, signing in with this computer.');
    return { code: s.code, server: PreparedServers.view(s) };
  }

  /**
   * The server key the wizard pins for the first sign-in, before the creator's code is sent (ADR 0052 §1): read from the
   * folder it wrote, never from the server's own `/v1/server-key` (note of review R4-W5S2 for R4-3). A Cloudflare folder
   * holds it from the start. A server for a group's own computer makes its key at its first start, in `data/`, so it is
   * pinned only where that server ran here; elsewhere null, and the key the server proves over HTTPS is taken.
   */
  async pinnedKey(id: string): Promise<string | null> {
    const s = (await this.all()).find((x) => x.id === id);
    if (!s) throw new ServerFolderError('This server is not among those prepared on this computer. Prepare it again.');
    const file = s.kind === 'cloudflare' ? path.join(s.folder, 'server-key.json') : path.join(s.folder, 'data', 'server-key.json');
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (s.kind !== 'cloudflare' && (e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new ServerFolderError(`The server’s key is no longer in ${s.folder}, so ResearchBase cannot check that the address is your server. Put the folder back where it was prepared, then try again.`);
    }
    let x: unknown;
    try {
      x = (JSON.parse(text) as { x?: unknown }).x;
    } catch { /* below */ }
    if (typeof x !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(x)) throw new ServerFolderError(`The server’s key in ${s.folder} is not one ResearchBase wrote. Put back the folder as it was prepared, then try again.`);
    return x;
  }

  /** The group was created: the code leaves the vault (ADR 0052 §3), the address is kept. */
  async used(id: string, origin: string): Promise<void> {
    const all = await this.all();
    await this.vault.set(PREPS, JSON.stringify(all.map((x) => (x.id === id ? { id: x.id, kind: x.kind, name: x.name, folder: x.folder, at: x.at, origin } : x))));
  }

  /** Forgets a prepared server and its code; the folder stays where it is. */
  async forget(id: string): Promise<void> {
    await this.vault.set(PREPS, JSON.stringify((await this.all()).filter((x) => x.id !== id)));
  }
}
