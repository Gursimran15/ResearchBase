import type { D1Database, R2Bucket } from './platform';
import { openServer } from '../bootstrap';
import { keysFromJwk, type Ed25519Jwk } from '../keys';
import { parseLedger, reconcileRestored } from '../ledger';
import { clientKeyOf } from '../rateLimit';
import { migrate, SCHEMA_VERSION } from '../schema';
import { readSettings, wholeNumber, type SettingValues } from '../settings';
import { D1Db } from './d1Db';
import { R2Blobs } from './r2Blobs';
import { operate } from './operator';
import { R2Ledger } from './r2Ledger';
import { AT_ONCE, HOSTED_FILE_LIMIT, HOSTED_FILE_MAX } from './limits';

/**
 * The group server on Cloudflare Workers with D1 and R2 (ADR 0038, docs/CLOUDFLARE_SETUP.md): the same application as on
 * a group's own machine. Nothing here runs unless its owner deploys it.
 *
 * Settings by name, as for `node/main.ts`: RB_SERVER_PUBLIC_ORIGIN, RB_SERVER_OIDC_ISSUER, RB_SERVER_OIDC_CLIENT_ID,
 * RB_WORKSPACE_CREATORS, RB_STORAGE_QUOTA_BYTES; and RB_SERVER_KEY, a secret, the signing key as `server-key` writes it;
 * RB_LARGEST_FILE_BYTES (default 64 MiB); RB_CLOSED, while the server is to answer nobody; RB_RESTORED_TO, the time the
 * database was taken back to; RB_OPERATOR_TOKEN, a secret, for backups and moving (`operator.ts`).
 */
export type HostedEnv = SettingValues & { DB: D1Database; FILES: R2Bucket };

const log = (line: string) => console.error(line);

async function open(env: HostedEnv) {
  const db = new D1Db(env.DB);
  const ledger = new R2Ledger(env.FILES);
  const settings = readSettings(env, log);
  if (!env.RB_SERVER_KEY) throw new Error('RB_SERVER_KEY is not set: make a key with the “server-key” command and store it as a secret.');
  let jwk: Ed25519Jwk;
  try {
    jwk = JSON.parse(env.RB_SERVER_KEY) as Ed25519Jwk;
  } catch {
    throw new Error('RB_SERVER_KEY is not a signing key.');
  }
  const keys = await keysFromJwk(jwk);
  const partSize = wholeNumber(env, 'RB_LARGEST_FILE_BYTES') ?? HOSTED_FILE_MAX;
  if (partSize < 1 || partSize > HOSTED_FILE_LIMIT) throw new Error(`RB_LARGEST_FILE_BYTES: at most ${HOSTED_FILE_LIMIT}`);
  if (env.RB_RESTORED_TO) await afterRestore(db, ledger, env.RB_RESTORED_TO);
  return openServer({
    db, blobs: new R2Blobs(env.FILES), ledger, keys, log, ...settings, partSize, largestFile: partSize, sharedLimits: true, recordsAtOnce: AT_ONCE,
    clientKey: (c) => clientKeyOf(c.req.header('cf-connecting-ip')),
  });
}

/**
 * The database was taken back to an earlier time (D1 Time Travel). What was given and taken away since comes from the
 * access ledger, as in a restore on a group's own machine (ADR 0022), and the change numbers rise above all that any
 * computer has seen, also when only records went back (review M45-02).
 *
 * Done once for each time named: the row it leaves goes back with the database, and a second place that begins it at the
 * same moment fails whole (review M45-03).
 */
async function afterRestore(db: D1Db, store: R2Ledger, to: string): Promise<void> {
  if (!(Date.parse(to) <= Date.now())) throw new Error('RB_RESTORED_TO: the time the database was taken back to, such as 2027-01-31T08:00:00Z');
  const backupAt = new Date(to).toISOString();
  await migrate(db);
  const done = async () => (await db.all('SELECT 1 FROM server_restore WHERE backup_at = ? LIMIT 1', [backupAt])).length > 0;
  if (await done()) return;
  // Repaired after the moment named now, so it cannot be of that moment: another name for the same return. A second repair
  // would let what computers sent since then go without asking them (review M46-A01).
  const [other] = await db.all<{ backup_at: string }>('SELECT backup_at FROM server_restore WHERE at > ? ORDER BY at DESC LIMIT 1', [backupAt]);
  if (other) throw new Error(`RB_RESTORED_TO: this database was repaired already, with the time ${other.backup_at}. Set that time again, or remove the setting. If the database was taken back once more, name the time it was taken back to now.`);
  const kept = await store.read();
  if (kept === null) throw new Error('RB_RESTORED_TO is set, and there is no access ledger to take access from.');
  const ledger = parseLedger(kept.text);
  // Without a group there is nothing to repair, and nothing that could remember that it was done.
  if (!ledger.tables.workspace.length) return;
  try {
    await reconcileRestored(db, { ledger }, { now: new Date().toISOString(), backupAt, schema: SCHEMA_VERSION, once: `taken-back:${backupAt}` });
  } catch (e) {
    if (await done()) return;
    throw e;
  }
  log('the database was taken back; access is as the ledger had it, and everyone signs in again');
}

/** Any value closes it, for a server meant to be closed must not stay open by a slip; only nothing and 0 leave it open. */
const closed = (env: HostedEnv) => !['', '0'].includes(env.RB_CLOSED?.trim() ?? '');

const unavailable = (code: string, message: string) => Response.json({ code, message }, { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '60' } });

/**
 * Kept between the requests of one place once it is open. Several requests may each open it at first: none waits for
 * another's work, which ends when that request is given up.
 */
let opened: Awaited<ReturnType<typeof open>> | null = null;

export default {
  async fetch(request: Request, env: HostedEnv): Promise<Response> {
    const asked = await operate(request, { db: new D1Db(env.DB), blobs: new R2Blobs(env.FILES), ledger: new R2Ledger(env.FILES), token: env.RB_OPERATOR_TOKEN?.trim(), closed: closed(env), log }).catch((e: unknown) => {
      log(`the operator’s request failed: ${e instanceof Error ? e.name : typeof e}`);
      return unavailable('failed', 'This did not work. Try again; if it stays, ask whoever runs the server, whose log says more.');
    });
    if (asked) return asked;
    if (closed(env)) return unavailable('closed', 'This group server is closed for a short time by its operator. Your changes stay on this computer and are sent later: nothing needs to be done.');
    try {
      // Taken back while this place ran: it stays shut. Opened again it would have forgotten what only it knows, the
      // changes that the ledger has not seen yet. Naming the time is a deployment, and that begins in a new place
      // (reviews M45-08, M46-A03).
      if (opened?.ledger?.older) throw new Error('The database is older than this place has seen it. If it was taken back in time, set RB_RESTORED_TO to that time.');
      opened ??= await open(env);
    } catch (e) {
      log(`the server cannot start: ${e instanceof Error ? e.message : typeof e}`);
      return unavailable('not-ready', 'This group server cannot start. Ask whoever runs it to read the reason in its log.');
    }
    return opened.app.fetch(request);
  },
  /** Once a day, by the schedule in `wrangler.jsonc`. */
  async scheduled(_event: unknown, env: HostedEnv): Promise<void> {
    if (closed(env)) return;
    await (opened ??= await open(env)).tidy();
  },
};
