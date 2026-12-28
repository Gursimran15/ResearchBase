import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { KEY_ISSUER } from '@researchbase/domain/keyAccounts';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AccessLedger, ledgerLacks, parseLedger, reconcileRestored, type RestoredReport } from '../ledger';
import { migrate, SCHEMA_VERSION } from '../schema';
import { BlobCorruptError, BlobStoreError, type BlobStore } from '../blobs';
import { BackupError, BackupWriter, readBackup, type BackupEntry, type EntrySink } from './backupFile';
import { FileBlobs, renameRetrying, syncFolder, writeDurably } from './fileBlobs';
import { FileLedger } from './fileLedger';
import { FileStoreError, moveFiles, openFileStore, type Network } from './fileStore';
import { HostedError, HostedServer, withCopy } from './hosted';
import { loadOrCreateKeyFile } from './keyFile';
import { SqliteDb } from './sqliteDb';

/**
 * Backup and restore of a group server (docs/V02_PLAN.md increment 8, ADR 0022, REQ-HOST-07, TC-REC-02), run by whoever
 * runs the server.
 *
 * A backup is one encrypted file with the database and the files it names. It holds no session, no token, no secret
 * of the server and not its signing key. A restore builds a new data folder beside everything that exists and gives it
 * its name only when it is whole; it changes neither the backup nor the old folder.
 */
export const DATA = { database: 'server.sqlite', files: 'files', key: 'server-key.json', ledger: 'access-ledger.json' } as const;
const SNAPSHOT = '.backup-snapshot-';
const STALE_MS = 24 * 60 * 60 * 1000;
const FORMAT = 'researchbase-group-backup/1';

export interface BackupAbout {
  format: string;
  at: string;
  schema: number;
  workspaces: number;
  records: number;
  files: number;
  /** Objects the database names and the file store did not have whole. */
  missing: string[];
}

/** Makes a backup key: 32 random bytes in a file of their own, never shown. */
export function createBackupKey(file: string): void {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  try {
    writeDurably(file, Buffer.from(`${randomBytes(32).toString('base64url')}\n`), 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new BackupError('This file exists already. A backup key is never replaced: the backups made with it could not be opened any more.');
    throw e;
  }
}

function readBackupKey(file: string): Buffer {
  const text = readText(file, 'The backup key file cannot be read.').trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(text)) throw new BackupError('This file holds no backup key.');
  return Buffer.from(text, 'base64url');
}

const within = (dir: string, file: string) => {
  const r = path.relative(path.resolve(dir), path.resolve(file));
  return r === '' || (!/^\.\.([\\/]|$)/.test(r) && !path.isAbsolute(r));
};

function* pieces(file: string): Iterable<Uint8Array> {
  const fd = fs.openSync(file, 'r');
  try {
    for (;;) {
      const b = Buffer.alloc(1024 * 1024);
      const n = fs.readSync(fd, b, 0, b.byteLength, null);
      if (!n) return;
      yield b.subarray(0, n);
    }
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The database as it is at one moment, without what could be used to act as someone: sessions, tokens, sign-ins under
 * way, the server's own secret, and what invitations are checked with.
 */
function snapshot(data: string): string {
  for (const n of fs.readdirSync(data)) {
    const f = path.join(data, n);
    if (n.startsWith(SNAPSHOT) && Date.now() - fs.statSync(f).mtimeMs > STALE_MS) fs.rmSync(f, { force: true });
  }
  const file = path.join(data, `${SNAPSHOT}${randomUUID()}`);
  try {
    const live = new DatabaseSync(path.join(data, DATA.database), { readOnly: true });
    try {
      live.exec('PRAGMA busy_timeout = 5000');
      live.prepare('VACUUM INTO ?').run(file);
    } finally {
      live.close();
    }
    const copy = new DatabaseSync(file);
    try {
      copy.exec(`PRAGMA journal_mode = DELETE; PRAGMA foreign_keys = OFF;
        DELETE FROM token; DELETE FROM session; DELETE FROM sign_in_challenge; DELETE FROM file_upload;
        UPDATE server_secret SET value = randomblob(32); UPDATE invitation SET verifier = 'not kept ' || id; VACUUM;`);
    } finally {
      copy.close();
    }
  } catch (e) {
    fs.rmSync(file, { force: true });
    throw e;
  }
  return file;
}

/** Gives the finished file its name, never that of another. */
function name(partial: string, file: string): void {
  try {
    fs.linkSync(partial, file);
  } catch (e) {
    if (fs.existsSync(file)) throw e;
    // A disk without hard links (exFAT, some network shares), which a disk for backups often is (review M28-07).
    fs.renameSync(partial, file);
  }
}

const LEDGER_WAIT_MS = 3_000;
/** Whether the ledger knows all the access this copy of the database holds. It is written just after the database. */
async function ledgerFollows(copy: DatabaseSync, file: string): Promise<boolean> {
  const db = { all: async <T>(sql: string) => copy.prepare(sql).all() as T[] };
  for (const until = Date.now() + LEDGER_WAIT_MS; ;) {
    const ok = await (async () => !(await ledgerLacks(db, parseLedger(fs.readFileSync(file, 'utf8')))))().catch(() => false);
    if (ok || Date.now() > until) return ok;
    await new Promise((r) => setTimeout(r, 200));
  }
}

/**
 * Writes a backup into the folder `out` while the server may be running, reads it back whole, and returns where it is.
 * `blobs`: where the server keeps its files, if not in its data folder. `ledger`: the server's access ledger; `ledgerBehind` then says that it would not be taken with this backup.
 */
export async function backup(o: { data: string; out: string; key: string; ledger?: string; blobs?: BlobStore; now?: () => string }): Promise<{ file: string; about: BackupAbout; ledgerBehind: boolean }> {
  if (!fs.existsSync(path.join(o.data, DATA.database))) throw new BackupError('There is no group server’s database in this data folder.');
  if (within(o.data, o.out)) throw new BackupError('Keep backups outside the server’s data folder, best on another disk: they are for the day that folder is lost.');
  if (within(o.out, o.key)) throw new BackupError('Keep the backup key in another place than the backups: whoever has both can read everything.');
  const key = readBackupKey(o.key);
  const at = (o.now ?? (() => new Date().toISOString()))();
  fs.mkdirSync(o.out, { recursive: true });
  const file = path.join(o.out, `researchbase-group-${at.replace(/[:.]/g, '-')}.rbbackup`);
  const partial = `${file}.partial-${randomUUID()}`;
  let copy: string | null = null;
  let w: BackupWriter | null = null;
  try {
    copy = snapshot(o.data);
    const db = new DatabaseSync(copy, { readOnly: true });
    let about: BackupAbout;
    let objects: { upload_id: string; part_digests: string }[];
    let ledgerBehind = false;
    try {
      const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      about = {
        format: FORMAT, at, schema: n('SELECT MAX(version) AS n FROM schema_migrations'), workspaces: n('SELECT COUNT(*) AS n FROM workspace'),
        records: n('SELECT COUNT(*) AS n FROM sync_record'), files: n('SELECT COUNT(*) AS n FROM file_object'), missing: [],
      };
      objects = db.prepare('SELECT upload_id, part_digests FROM file_object ORDER BY workspace_id, sha256').all() as unknown as typeof objects;
      if (o.ledger) ledgerBehind = !(await ledgerFollows(db, o.ledger));
    } finally {
      db.close();
    }
    w = new BackupWriter(partial, key);
    w.entry({ name: 'database', size: fs.statSync(copy).size }, pieces(copy));
    fs.rmSync(copy, { force: true });
    copy = null;
    const blobs = o.blobs ?? new FileBlobs(path.join(o.data, DATA.files));
    for (const f of objects) {
      for (const [i, sha256] of (JSON.parse(f.part_digests) as string[]).entries()) {
        const k = `u/${f.upload_id}/${i}/${sha256}`;
        // An object that is gone or damaged does not stop the backup of all others; it is named, and can be sent again.
        // Anything else does: a store that cannot be reached would name every object as missing (review M44-04).
        const bytes = await blobs.get(k, { sha256 }).catch((e: unknown) => {
          if (e instanceof BlobCorruptError) return null;
          throw e instanceof BlobStoreError ? new BackupError(`The server’s files cannot be read: ${e.message}`) : e;
        });
        if (bytes) w.entry({ name: 'object', key: k, size: bytes.byteLength }, [bytes]);
        else about.missing.push(k);
      }
    }
    w.finish(about);
    // Only a file that was read back whole gets a backup's name.
    await verifyBackup({ file: partial, key: o.key });
    name(partial, file);
    syncFolder(o.out);
    return { file, about, ledgerBehind };
  } finally {
    w?.abandon();
    if (copy) fs.rmSync(copy, { force: true });
    fs.rmSync(partial, { force: true });
  }
}

function readAbout(v: unknown): BackupAbout {
  const a = v as BackupAbout;
  if (typeof v !== 'object' || v === null || a.format !== FORMAT || typeof a.at !== 'string' || !Array.isArray(a.missing)) throw new BackupError('This backup was made by a version of the server this one does not know.');
  return a;
}

/** Decrypts and checks every byte of a backup, and changes nothing. */
export async function verifyBackup(o: { file: string; key: string }): Promise<BackupAbout> {
  return readAbout(await readBackup(o.file, readBackupKey(o.key), () => ({ piece: () => undefined, end: () => undefined })));
}

export type RestoreOptions = {
  file: string;
  key: string;
  /** The new data folder: absent or empty. */
  into: string;
  now?: () => string;
} & ({ ledger: string } | { owners: string[] }) & ({ serverKey: string } | { newServerKey: true });

/**
 * `accessAt`: when the access ledger used was written, or null without one. `keyAccounts`: the accounts that sign in
 * with a computer's key, which belongs to the server's key: with a new one, none of them can come back (R4-3-08).
 */
export async function restore(o: RestoreOptions): Promise<RestoredReport & { about: BackupAbout; accessAt: string | null; keyAccounts: number }> {
  const into = path.resolve(o.into);
  if (fs.existsSync(into) && (!fs.statSync(into).isDirectory() || fs.readdirSync(into).length)) throw new BackupError('Choose a new or empty folder: a restore never writes over an existing one.');
  const ledger = 'ledger' in o ? parseLedger(readText(o.ledger, 'The access ledger cannot be read.')) : null;
  const serverKey = 'serverKey' in o ? readText(o.serverKey, 'The server’s signing key cannot be read.') : null;
  const key = readBackupKey(o.key);
  const now = o.now ?? (() => new Date().toISOString());
  fs.mkdirSync(path.dirname(into), { recursive: true });
  const work = path.join(path.dirname(into), `.restoring-${randomUUID()}`);
  fs.mkdirSync(work);
  let done = false;
  let db: SqliteDb | null = null;
  try {
    const file = path.join(work, DATA.database);
    const blobs = new FileBlobs(path.join(work, DATA.files));
    const about = readAbout(await readBackup(o.file, key, (e) => (e.name === 'database' ? intoFile(file) : intoStore(blobs, e))));
    if (!fs.existsSync(file)) throw new BackupError('The backup holds no database.');
    db = new SqliteDb(file);
    await migrate(db, now);
    const report = await reconcileRestored(db, ledger ? { ledger } : { owners: 'owners' in o ? o.owners : [] }, { now: now(), backupAt: about.at, schema: SCHEMA_VERSION });
    await noteMissing(db, blobs, now());
    const keyAccounts = Number((await db.all<{ n: number }>('SELECT COUNT(*) AS n FROM account WHERE issuer = ?', [KEY_ISSUER]))[0]?.n ?? 0);
    if ((await db.all<{ integrity_check: string }>('PRAGMA integrity_check'))[0]?.integrity_check !== 'ok' || (await db.all('PRAGMA foreign_key_check')).length) throw new BackupError('The restored database is not sound. Use another backup.');
    await AccessLedger.open(db, new FileLedger(path.join(work, DATA.ledger)), { now, schema: SCHEMA_VERSION, log: () => undefined });
    if (serverKey !== null) writeDurably(path.join(work, DATA.key), Buffer.from(serverKey), 0o600);
    // Read as the server reads it, so a file that holds no key is noticed now.
    await loadOrCreateKeyFile(path.join(work, DATA.key));
    db.close();
    db = null;
    if (fs.existsSync(into)) fs.rmdirSync(into);
    await renameRetrying(work, into);
    done = true;
    syncFolder(path.dirname(into));
    return { ...report, about, accessAt: ledger?.at ?? null, keyAccounts };
  } finally {
    db?.close();
    if (!done) fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Files whose bytes are not in the backup are marked, so that whoever has one can send it again. */
async function noteMissing(db: SqliteDb, blobs: FileBlobs, at: string): Promise<void> {
  const there = new Set(await blobs.list(''));
  for (const f of await db.all<{ workspace_id: string; sha256: string; upload_id: string; part_digests: string }>('SELECT workspace_id, sha256, upload_id, part_digests FROM file_object')) {
    if ((JSON.parse(f.part_digests) as string[]).every((d, i) => there.has(`u/${f.upload_id}/${i}/${d}`))) continue;
    await db.run('UPDATE file_object SET damaged_at = COALESCE(damaged_at, ?) WHERE workspace_id = ? AND sha256 = ?', [at, f.workspace_id, f.sha256]);
  }
}

function readText(file: string, problem: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    throw new BackupError(problem);
  }
}

function intoFile(file: string): EntrySink {
  const fd = fs.openSync(file, 'wx', 0o600);
  return {
    piece: (p) => { for (let at = 0; at < p.byteLength;) at += fs.writeSync(fd, p, at, p.byteLength - at); },
    end: () => {
      fs.fsyncSync(fd);
      fs.closeSync(fd);
    },
    abandon: () => fs.closeSync(fd),
  };
}

function intoStore(blobs: FileBlobs, e: BackupEntry): EntrySink {
  const parts: Uint8Array[] = [];
  return {
    piece: (p) => { parts.push(p); },
    end: async () => { await blobs.put(e.key ?? '', Buffer.concat(parts), { sha256: (e.key ?? '').split('/').pop() ?? '' }); },
  };
}

// ---------------------------------------------------------------- the commands

export const USAGE = `Commands (without one, the server runs; docs/DEVELOPMENT.md):
  backup-key <new file>                      make the key backups are encrypted with; keep it apart from them
  server-key <new file>                      make a signing key for a hosted server (docs/CLOUDFLARE_SETUP.md)
  backup <folder> --key <file>               back up the server of RB_SERVER_DATA, also while it runs
  verify-backup <backup> --key <file>        read a backup whole and check it
  backup <folder> --key <file> --hosted <https address> --token <file>
                                             the same for a hosted server; its access ledger is put beside the backups
  fill-hosted <https address> --token <file> --from <folder>
                                             put a restored folder into a new, closed hosted server
  restore <backup> --key <file> --into <new folder>
          (--ledger <access-ledger.json> | --without-ledger --owner <email | key:fingerprint>)
          (--server-key <server-key.json> | --new-server-key)
  move-files to-sharepoint | to-shared-folder | to-folder
                                            copy the stopped server's files to the SharePoint library of RB_SHAREPOINT_*,
                                            or to the shared folder of RB_FILES_FOLDER, or back to the data folder
  groups                                     list the groups of RB_SERVER_DATA: identifier and name (for RB_OWNER_RECOVERY)
  hash-code                                  read a code from standard input and print its SHA-256 (RB_CREATOR_CODE,
                                             RB_OWNER_RECOVERY; docs/CLOUDFLARE_SETUP.md)
`;

const FLAGS: Record<string, string[]> = {
  'backup-key': [], 'server-key': [], 'move-files': [], groups: [], 'hash-code': [], backup: ['--key', '--hosted', '--token'], 'fill-hosted': ['--token', '--from'], 'verify-backup': ['--key'],
  restore: ['--key', '--into', '--ledger', '--without-ledger', '--owner', '--server-key', '--new-server-key'],
};
const BARE = ['--without-ledger', '--new-server-key'];
/** Commands that take nothing but their name. */
const ALONE = ['groups', 'hash-code'];
/** A code too short to be guessed only slowly is refused (ADR 0052 §3). */
const CODE_MIN = 16;

/** All of standard input, as text. */
async function readInput(): Promise<string> {
  const parts: Buffer[] = [];
  for await (const c of process.stdin) parts.push(c as Buffer);
  return Buffer.concat(parts).toString('utf8');
}

/** Runs one command and returns what to say. */
export async function adminCommand(args: readonly string[], env: Record<string, string | undefined>, net?: Network, input: () => Promise<string> = readInput): Promise<string> {
  const [command = '', ...rest] = args;
  const wrong = (why = '') => new BackupError(`${why}${why ? '\n\n' : ''}${USAGE}`);
  const known = Object.hasOwn(FLAGS, command) ? FLAGS[command]! : null;
  if (!known) throw wrong();
  const flags = new Map<string, string[]>();
  const plain: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) {
      plain.push(a);
      continue;
    }
    if (!known.includes(a)) throw wrong(`${command} does not take ${a}.`);
    const v = BARE.includes(a) ? '' : rest[++i];
    if (v === undefined || v.startsWith('--')) throw wrong(`${a} needs a value.`);
    flags.set(a, [...(flags.get(a) ?? []), v]);
  }
  if (ALONE.includes(command)) {
    if (plain.length || flags.size) throw wrong(`${command} takes nothing more.`);
    return alone(command, env, input);
  }
  if (plain.length !== 1) throw wrong();
  const target = plain[0]!;
  const one = (f: string) => {
    const v = flags.get(f);
    if (v?.length !== 1) throw wrong(`Give ${f} once.`);
    return v[0]!;
  };
  const log = (line: string) => { process.stderr.write(`${line}\n`); };
  const told = (e: unknown): never => { throw e instanceof FileStoreError || e instanceof BlobStoreError || e instanceof HostedError ? new BackupError(e.message) : e; };
  switch (command) {
    case 'move-files': {
      if (!env.RB_SERVER_DATA) throw new BackupError('Set RB_SERVER_DATA to the folder that holds the server’s database and files.');
      if (target !== 'to-sharepoint' && target !== 'to-shared-folder' && target !== 'to-folder') throw wrong('Say to-sharepoint, to-shared-folder or to-folder.');
      const r = await moveFiles(env.RB_SERVER_DATA, target === 'to-folder' ? 'folder' : target === 'to-shared-folder' ? 'shared-folder' : 'sharepoint', env, log, net).catch(told);
      const gone = r.missing.length ? `${r.missing.length} parts of files were missing or damaged already and were not copied; the server asks for such a file again.\n` : '';
      return `${r.moved} parts of files were copied and read back. The server uses them there from its next start${target === 'to-folder' ? `; take the ${env.RB_SHAREPOINT_DRIVE?.trim() ? 'RB_SHAREPOINT_' : 'RB_FILES_'} settings away before it` : ''}. What was copied is still at the first place too.\n${gone}`;
    }
    case 'server-key':
      if (fs.existsSync(target)) throw new BackupError('There is a file with this name already. A server keeps the key it started with.');
      await loadOrCreateKeyFile(path.resolve(target));
      return `A signing key is in ${target}. Store it as the secret RB_SERVER_KEY of the hosted server, and keep a copy in a safe place: with another key, members must add the group again.\n`;
    case 'backup-key':
      createBackupKey(target);
      return `A backup key is in ${target}. Keep a copy of it in a safe place that is not where the backups are: without it no backup can be opened.\n`;
    case 'fill-hosted': {
      const from = one('--from');
      if (!fs.existsSync(path.join(from, DATA.database))) throw new BackupError('There is no group server’s database in this folder.');
      const r = await new HostedServer(target, readText(one('--token'), 'The operator’s token cannot be read.').trim()).fill(from, new FileBlobs(path.join(from, DATA.files))).catch(told);
      return `The hosted server holds it now: ${r.records} records and ${r.files} parts of files, counted there.\n${r.missing ? `${r.missing} parts of files were missing here already.\n` : ''}Give it the signing key of this folder (${DATA.key}) as the secret RB_SERVER_KEY, then take RB_CLOSED away. Do not start a server on this folder any more.\n`;
    }
    case 'backup': {
      if (flags.has('--hosted') || flags.has('--token')) {
        const server = new HostedServer(one('--hosted'), readText(one('--token'), 'The operator’s token cannot be read.').trim());
        return withCopy(server, async (data, text) => {
          const ledger = path.join(data, DATA.ledger);
          const r = await backup({ data, out: target, key: one('--key'), ledger, blobs: server.blobs });
          if (text !== null && !r.ledgerBehind) keepLedger(target, text);
          const behind = r.ledgerBehind ? 'WARNING: the access ledger of the hosted server is missing, or does not know the latest changes of access. Run this again.\n' : `Its access ledger is in ${path.join(target, DATA.ledger)}; it names members and their emails.\n`;
          return `Backed up to ${r.file} and read back: ${counted(r.about)}.\n${missing(r.about)}${behind}The server’s signing key is not in it: keep your copy of it.\n`;
        }).catch(told);
      }
      if (!env.RB_SERVER_DATA) throw new BackupError('Set RB_SERVER_DATA to the folder that holds the server’s database and files.');
      const ledger = env.RB_SERVER_LEDGER ?? path.join(env.RB_SERVER_DATA, DATA.ledger);
      const blobs = await openFileStore(env.RB_SERVER_DATA, env, log, net, true).catch(told);
      const r = await backup({ data: env.RB_SERVER_DATA, out: target, key: one('--key'), ledger, blobs });
      const behind = r.ledgerBehind ? `WARNING: the access ledger ${ledger} is missing, or does not know the latest changes of access. A restore of this backup would refuse it. Look at what the server logs about its ledger.\n` : '';
      return `Backed up to ${r.file} and read back: ${counted(r.about)}.\n${missing(r.about)}${behind}The server’s signing key is not in it: keep a copy of ${DATA.key} apart.\n`;
    }
    case 'verify-backup': {
      const a = await verifyBackup({ file: target, key: one('--key') });
      return `The backup of ${a.at} is whole: ${counted(a)}.\n${missing(a)}`;
    }
    default: {
      const without = flags.has('--without-ledger');
      if (without === flags.has('--ledger') || without !== flags.has('--owner')) throw wrong('Give either --ledger, or --without-ledger with --owner.');
      if (flags.has('--server-key') === flags.has('--new-server-key')) throw wrong('Give either --server-key or --new-server-key.');
      const into = one('--into');
      const r = await restore({
        file: target, key: one('--key'), into,
        ...(without ? { owners: flags.get('--owner')! } : { ledger: one('--ledger') }),
        ...(flags.has('--server-key') ? { serverKey: one('--server-key') } : { newServerKey: true as const }),
      });
      return `${[
        `Restored the backup of ${r.about.at} into ${into}: ${counted(r.about)}.`,
        missing(r.about).trim(),
        r.accessAt
          ? `Who may do what is as the ledger had it at ${r.accessAt}. It must be the ledger of the server that ran last: an earlier copy of it brings back what was taken away after that moment. A file that was shared with one more project after the backup has to be shared with it again.`
          : 'Without the ledger, what was taken away after the backup is back: files that were withdrawn, removed words, deleted papers, and the roles and audiences of that time. Look through them before you approve anyone.',
        r.toConfirm ? `${r.toConfirm} members wait for an owner’s approval.` : '',
        'Everyone signs in again, and open invitations are no longer valid.',
        !flags.has('--new-server-key') ? ''
          : r.keyAccounts === 0 ? 'The server has a new signing key: computers that knew the old one do not trust it, and members add the group again.'
            // ADR 0052 §3: a member's key belongs to the server's key, so a new one ends every key account (R4-3-08).
            : `The server has a new signing key. ${r.keyAccounts} account${r.keyAccounts === 1 ? '' : 's'} joined with a computer's own key, which belongs to the old server key: none of them, owners included, can sign in again. Before you start it, set RB_OWNER_RECOVERY as CLOUDFLARE_SETUP.md says ("When no owner can sign in any more"; on a computer of the group, in server.env, as SELF_HOSTING.md adds), so that one person becomes owner again; then invite everyone again. With the old server-key.json, restore with --server-key instead, and nobody needs to.`,
        'Stop the old server for good before you start this one, with RB_SERVER_DATA set to the new folder.',
        `The new access ledger is ${path.join(into, DATA.ledger)}. If RB_SERVER_LEDGER is set, move it to that place first, over the old one.`,
      ].filter(Boolean).join('\n')}\n`;
    }
  }
}

/** The newest ledger beside the backups: a restore takes it with any of them. */
function keepLedger(out: string, text: string): void {
  const file = path.join(out, DATA.ledger);
  const half = `${file}.half-${randomUUID()}`;
  writeDurably(half, Buffer.from(text), 0o600);
  fs.renameSync(half, file);
}

const counted = (a: BackupAbout) => `${a.workspaces} groups, ${a.records} records, ${a.files} files`;
const missing = (a: BackupAbout) => (a.missing.length ? `${a.missing.length} parts of files were missing or damaged on the server and are not in the backup; whoever has such a file can share it again.\n` : '');

/** `groups` and `hash-code`: what the operator needs for an owner's recovery (ADR 0052 §3). */
async function alone(command: string, env: Record<string, string | undefined>, input: () => Promise<string>): Promise<string> {
  if (command === 'hash-code') {
    // One line; a trailing line break, as a terminal or a file gives it, is not part of the code.
    const code = (await input()).replace(/\r?\n$/, '');
    if (/[\r\n]/.test(code)) throw new BackupError('Give the code alone, on one line.');
    if (code.length < CODE_MIN || code.trim() !== code) throw new BackupError(`A code has at least ${CODE_MIN} characters, with no space at its start or end. Make one with a password manager.`);
    return `${createHash('sha256').update(code, 'utf8').digest('hex')}\n`;
  }
  const data = env.RB_SERVER_DATA;
  if (!data) throw new BackupError('Set RB_SERVER_DATA to the server’s data folder. For a hosted server, the operator’s list names the groups.');
  const file = path.join(data, DATA.database);
  if (!fs.existsSync(file)) throw new BackupError('There is no group server’s database in this data folder. Check RB_SERVER_DATA.');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare('SELECT id, name, created_at FROM workspace ORDER BY created_at, id').all() as Array<{ id: string; name: string; created_at: string }>;
    if (!rows.length) return 'This server has no group yet.\n';
    return `${rows.map((r) => `${r.id}  ${r.created_at.slice(0, 10)}  ${r.name}`).join('\n')}\n`;
  } finally {
    db.close();
  }
}
