import { createApp, type ServerEnv } from './app';
import { forgetAttempts, sharedRateLimiter } from './attempts';
import { files, type FileOptions } from './files';
import { records, type AtOnce } from './records';
import type { BlobStore } from './blobs';
import type { RecordDb } from './db';
import type { ServerKeys } from './keys';
import { AccessLedger, type LedgerStore } from './ledger';
import { migrate, SCHEMA_VERSION } from './schema';
import type { Context } from 'hono';
import type { IdentityVerifier } from './identity';
import { IDENTITY_RULE, memoryRateLimiter, REDEEM_RULE, REFRESH_FAILURE_RULE, SIGN_IN_RULE, type RateLimiter, type RateRule } from './rateLimit';
import { identityRoutes } from './routes/identity';
import { fileRoutes } from './routes/files';
import { recordRoutes } from './routes/records';
import { workspaceRoutes } from './routes/workspaces';
import type { WorkspaceCreators } from './workspaces';
import { publicOrigin } from './sessions';
import { SERVER_ERROR_MESSAGE } from './messages';
import type { SignInWays } from './settings';
import type { KeyCodes } from './keySignIn';

export interface ServerOptions {
  db: RecordDb;
  blobs: BlobStore;
  keys: ServerKeys;
  now?: () => string;
  log?: (line: string) => void;
  /** The trusted OpenID providers (D-41); without them, sign-in answers that it is not set up. */
  identity?: IdentityVerifier;
  /**
   * This server's public origin, as desktops connect to it, which their sign-in is bound to (review M14-01).
   * Required with `identity`.
   */
  origin?: string;
  /** Limits sign-in attempts; by default counted in memory, for one process. A hosted server passes shared ones. */
  limiter?: RateLimiter;
  refreshFailures?: RateLimiter;
  identityLimiter?: RateLimiter;
  /** Limits invitation redemptions per client address. */
  redeemLimiter?: RateLimiter;
  /**
   * Who may create workspaces (review M16-07). Not given: nobody, so a server's operator decides it explicitly;
   * `node/main.ts` reads it from RB_WORKSPACE_CREATORS.
   */
  workspaceCreators?: WorkspaceCreators;
  /**
   * The key a client's sign-in attempts are counted under (`clientKeyOf` of its address). The adapter knows the
   * address; without one, every client shares one allowance, which fails closed.
   */
  clientKey?: (c: Context) => string;
  /** Bytes the server's file store may hold for all its workspaces together; `node/main.ts` reads RB_STORAGE_QUOTA_BYTES. Default `DEFAULT_STORAGE_QUOTA` (9 GB). */
  storageQuotaBytes?: number;
  /** The size of the parts files are sent in, and the largest file taken (`files.ts` `FileOptions`). */
  partSize?: number;
  largestFile?: number;
  /**
   * Counts attempts in the record database instead of in memory, for a server that runs in many places at once and whose
   * requests share nothing (ADR 0038). The limiters given above go before it.
   */
  sharedLimits?: boolean;
  /** How many records one request takes or gives, where that is limited further. */
  recordsAtOnce?: AtOnce;
  /** Where the access state is kept a second time, outside the record database (ADR 0022). Without it, a restore cannot know who lost access since its backup. */
  ledger?: LedgerStore;
  /** How people sign in (ADR 0052 §6, RB_SIGN_IN). Not given: with the provider, where one is. */
  signIn?: SignInWays;
  /** The hash of the creator's code (RB_CREATOR_CODE) and a one-time owner recovery (RB_OWNER_RECOVERY), ADR 0052 §3. */
  creatorCodeHash?: string;
  ownerRecovery?: { hash: string; workspaceId: string };
}

/**
 * 9 GB for all the server's workspaces together: below the 10 GB the planned file store gives free (HOSTING), with a
 * margin for what is not counted (revisions of records, the database), so the default never runs into charges.
 */
export const DEFAULT_STORAGE_QUOTA = 9_000_000_000;

/**
 * Migrates and builds the application. The signing key comes from the platform: a key file on a local or
 * self-hosted server (`node/keyFile.ts`), a secret binding on a hosted one; never from the record database (M11-07).
 */
export async function openServer(opts: ServerOptions): Promise<{ app: ReturnType<typeof createApp>; env: ServerEnv; ledger: AccessLedger | null; tidy: () => Promise<void> }> {
  const now = opts.now ?? (() => new Date().toISOString());
  await migrate(opts.db, now);
  const ledger = opts.ledger ? await AccessLedger.open(opts.db, opts.ledger, { now, schema: SCHEMA_VERSION, log: opts.log ?? (() => undefined) }) : null;
  const env: ServerEnv = { db: opts.db, blobs: opts.blobs, keys: opts.keys, now, log: opts.log ?? (() => undefined), ...(opts.partSize ? { partSize: opts.partSize } : {}) };
  const fileOptions: FileOptions = {
    quotaBytes: opts.storageQuotaBytes ?? DEFAULT_STORAGE_QUOTA, ...(opts.partSize ? { partSize: opts.partSize } : {}), ...(opts.largestFile ? { largestFile: opts.largestFile } : {}),
  };
  const limit = (name: string, rule: RateRule) => (opts.sharedLimits ? sharedRateLimiter(opts.db, name, rule) : memoryRateLimiter(rule));
  const app = createApp(env);
  if (ledger) {
    // Who may do what is written a second time before the request that changed it is answered. Where that fails the
    // request does too, though what it changed stays: the next one writes it.
    app.use('/v1/*', async (c, next) => {
      await next();
      if (c.req.method === 'GET') return;
      try {
        await ledger.follow();
      } catch (e) {
        env.log(`the access ledger could not be written: ${e instanceof Error ? ((e as NodeJS.ErrnoException).code ?? e.name) : typeof e}`);
        c.res = c.json({ code: 'server-error', message: SERVER_ERROR_MESSAGE }, 500);
      }
    });
  }
  const ways = opts.signIn ?? { provider: !!opts.identity, key: false };
  if ((opts.identity || ways.key) && !opts.origin) throw new Error('Sign-in needs the server’s public address.');
  const key: KeyCodes | undefined = ways.key ? { ...(opts.creatorCodeHash ? { creatorCodeHash: opts.creatorCodeHash } : {}), ...(opts.ownerRecovery ? { ownerRecovery: opts.ownerRecovery } : {}) } : undefined;
  // As desktops write it (`URL.origin`), so invitations carry an origin `parseInvitation` accepts (review M16-10).
  const origin = opts.origin ? publicOrigin(opts.origin) : 'http://127.0.0.1';
  const signedIn = identityRoutes(app, {
    db: opts.db, now, ...(opts.identity && ways.provider ? { identity: opts.identity } : {}), ...(key ? { key } : {}),
    origin, keys: opts.keys,
    limiter: opts.limiter ?? limit('sign-in', SIGN_IN_RULE),
    refreshFailures: opts.refreshFailures ?? limit('refresh', REFRESH_FAILURE_RULE),
    identityLimiter: opts.identityLimiter ?? limit('account', IDENTITY_RULE),
    clientKey: opts.clientKey ?? (() => 'unknown'),
  });
  // Workspaces, members, invitations and projects (V02_PLAN increment 3), all for signed-in sessions.
  const gates = workspaceRoutes(app, {
    db: opts.db, now, origin, publicKey: () => opts.keys.publicKey, keys: opts.keys, auth: signedIn.auth, revokedDevice: signedIn.revokedDevice,
    limiter: opts.redeemLimiter ?? limit('redeem', REDEEM_RULE),
    creators: opts.workspaceCreators ?? { emails: [] },
    clientKey: opts.clientKey ?? (() => 'unknown'),
    ...(key ? { key } : {}),
  });
  // The exchange of records (increment 4), behind the same gates.
  recordRoutes(app, { db: opts.db, now, keys: opts.keys, ...(opts.recordsAtOnce ? { atOnce: opts.recordsAtOnce } : {}), ...gates });
  // Files shared with projects (increment 5).
  fileRoutes(app, { db: opts.db, blobs: opts.blobs, now, options: fileOptions, log: env.log, ...gates });
  /**
   * Removes what is kept only for a time: answers and earlier states of records, and uploads that were given up (B-55).
   * The platform calls it once a day: `node/main.ts` by a timer, a hosted server by its schedule. The access ledger is
   * written then too, whatever changed, so that an older database is noticed (review M45-02). What sign-ins leave
   * is removed as sign-ins happen. The record of who was given or lost access is kept.
   */
  const tidy = async () => {
    await ledger?.close();
    await records(opts.db, now).cleanup();
    const shared = files(opts.db, opts.blobs, now, fileOptions);
    await shared.cleanup();
    await shared.sweep();
    await forgetAttempts(opts.db, Date.parse(now()), Math.max(SIGN_IN_RULE.windowMs, REFRESH_FAILURE_RULE.windowMs, IDENTITY_RULE.windowMs, REDEEM_RULE.windowMs));
  };
  return { app, env, ledger, tidy };
}
