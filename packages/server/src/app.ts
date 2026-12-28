import { Hono } from 'hono';
import { routePath } from 'hono/route';
import { bodyLimit } from 'hono/body-limit';
import type { BlobStore } from './blobs';
import type { RecordDb } from './db';
import type { ServerKeys } from './keys';
import { PART_SIZE } from './files';
import { joinPage } from './joinPage';
import { SCHEMA_VERSION } from './schema';
import { NO_SUCH_ADDRESS_MESSAGE, SERVER_ERROR_MESSAGE, TOO_LARGE_MESSAGE } from './messages';

/** What the application runs on: replaceable adapters (docs/V02_PLAN.md). */
export interface ServerEnv {
  db: RecordDb;
  blobs: BlobStore;
  keys: ServerKeys;
  now: () => string;
  /** Operational log lines: what failed and where, never request content, tokens or personal data (M11-11). */
  log: (line: string) => void;
  /** The size of one part of an upload, sent alone (`files.ts`). */
  partSize?: number;
}

/** The largest request body outside file uploads, which have their own route and limit. */
export const JSON_BODY_LIMIT = 1024 * 1024;

export const UPLOAD_PART_PATH = /^\/v1\/workspaces\/[^/]+\/uploads\/[^/]+\/parts\/[^/]+$/;

export const API_VERSION = 1;

export function createApp(env: ServerEnv): Hono {
  const app = new Hono();

  app.use('*', async (c, next) => {
    await next();
    // Answers are per user and never cached; the client is not a browser, so no CORS is offered.
    c.header('cache-control', 'no-store');
    c.header('x-content-type-options', 'nosniff');
  });
  const tooLarge = (c: Parameters<Parameters<typeof bodyLimit>[0]['onError'] & {}>[0]) => c.json({ code: 'too-large', message: TOO_LARGE_MESSAGE }, 413);
  const jsonLimit = bodyLimit({ maxSize: JSON_BODY_LIMIT, onError: tooLarge });
  // A part of an upload is at most one part; every other request is JSON of at most 1 MB.
  const partLimit = bodyLimit({ maxSize: env.partSize ?? PART_SIZE, onError: tooLarge });
  app.use('/v1/*', (c, next) => (c.req.method === 'PUT' && UPLOAD_PART_PATH.test(c.req.path) ? partLimit(c, next) : jsonLimit(c, next)));

  app.get('/v1/health', (c) => c.json({ ok: true, api: API_VERSION, schema: SCHEMA_VERSION }));
  /** The key a client pins when it joins (B-07). */
  app.get('/v1/server-key', (c) => c.json({ alg: 'Ed25519', key: env.keys.publicKey }));
  /** Where an invitation link opens in a browser: a static page, outside the API (ADR 0052 §2). */
  joinPage(app);

  app.notFound((c) => c.json({ code: 'not-found', message: NO_SUCH_ADDRESS_MESSAGE }, 404));
  app.onError((err, c) => {
    // The error's kind and the route's pattern, not its message or the path, which may carry what was sent: an
    // invitation or a token in a path is never logged (review M12-12).
    env.log(`error ${c.req.method} ${routePath(c)}: ${err instanceof Error ? err.name : typeof err}`);
    return c.json({ code: 'server-error', message: SERVER_ERROR_MESSAGE }, 500);
  });
  return app;
}
