import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { FileSharingPolicy } from '@researchbase/domain/types';
import type { BlobStore } from '../blobs';
import { BlobCorruptError, BlobStoreError } from '../blobs';
import type { RecordDb } from '../db';
import { FileError, files, LISTED_MAX, shareProblem, type FileOptions, type ShareRequest } from '../files';
import { RECORD_ID } from '../records';
import type { Auth } from '../sessions';
import { WorkspaceError } from '../workspaces';
import { NOT_FOUND_MESSAGE, NO_ROOM_MESSAGE } from '../messages';

export interface FileRouteEnv {
  db: RecordDb;
  blobs: BlobStore;
  now: () => string;
  /** Bytes the file store may hold for all workspaces together (RB_STORAGE_QUOTA_BYTES). */
  options: FileOptions;
  /** The workspace routes' gates (`WorkspaceGates`). */
  signedIn: MiddlewareHandler;
  memberGate: MiddlewareHandler;
  log: (line: string) => void;
}

const ID = /^[A-Za-z0-9_-]{22}$/;
const UPLOAD = /^[0-9a-f]{32}$/;
const INDEX = /^(0|[1-9][0-9]{0,5})$/;
/** The client keeps a file for internal reading inside ResearchBase (D-235, R7-1-01); an older client does not say so. */
const reads = (c: { req: { query(k: string): string | undefined } }) => c.req.query('reading') === 'internal';

/**
 * Files shared with projects (docs/V02_PLAN.md increment 5, ADR 0015), for signed-in members:
 * - `POST /v1/workspaces/:ws/projects/:p/file-policy` `{ policy }`: the administrator's decision (D-46);
 * - `POST /v1/workspaces/:ws/files` `{ workId, versionId, projectId, sha256, size, kind, label, fileName, rights, confirmed }`:
 *   share a version with a project; answered `not-shared` with the reason, `published`, or `upload` with its parts;
 * - `PUT /v1/workspaces/:ws/uploads/:u/parts/:n`: one part, in order, as bytes;
 * - `DELETE /v1/workspaces/:ws/uploads/:u`: abandon one's own upload, giving its room back (review M19-04);
 * - `GET /v1/workspaces/:ws/works/:w/versions`: the versions the caller may open, with their grants and the usage;
 * - `POST /v1/workspaces/:ws/versions` `{ workIds }`: the same of up to 200 papers at once, which changes nothing;
 * - `GET /v1/workspaces/:ws/versions/:v/parts/:n`: one part, with the file's digest in `x-researchbase-sha256`;
 * - `POST /v1/workspaces/:ws/grants/:g/withdraw`.
 */
export function fileRoutes(app: Hono, env: FileRouteEnv): void {
  const f = files(env.db, env.blobs, env.now, env.options);
  const who = (c: Context) => c.get('auth' as never) as Auth;
  const notFound = (c: Context) => c.json({ code: 'not-found', message: NOT_FOUND_MESSAGE }, 404);
  const bad = (c: Context, message: string) => c.json({ code: 'invalid', message }, 400);
  const run = async (c: Context, fn: () => Promise<Response>) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof FileError) return c.json({ code: e.code, message: e.message, ...e.extra }, e.status);
      if (e instanceof WorkspaceError) return c.json({ code: e.code, message: e.message }, e.status);
      if (e instanceof BlobCorruptError) {
        env.log('file part damaged in the store');
        return c.json({ code: 'damaged', message: 'This part of the file is damaged on the server, and its administrator has been told. Try again later, or ask whoever shared the file to share it again.' }, 503);
      }
      if (e instanceof BlobStoreError) {
        // Nothing is said of the file, which is neither lost nor damaged: it is asked for again later.
        env.log(`the file store: ${e.message}`);
        return e.why === 'full'
          ? c.json({ code: 'over-quota', message: NO_ROOM_MESSAGE }, 507)
          : c.json({ code: 'store-unavailable', message: 'The server cannot reach its files at the moment. Try again later.' }, 503);
      }
      throw e;
    }
  };
  const json = async (c: Context): Promise<unknown> => {
    try {
      return await c.req.json();
    } catch {
      return undefined;
    }
  };
  const gates = [env.signedIn, env.memberGate] as const;

  app.post('/v1/workspaces/:ws/projects/:p/file-policy', ...gates, async (c) => {
    const [ws, p] = [c.req.param('ws'), c.req.param('p')];
    if (!ID.test(ws) || !ID.test(p)) return notFound(c);
    const body = (await json(c)) as { policy?: unknown } | undefined;
    if (typeof body?.policy !== 'string') return bad(c, 'Send { policy }.');
    return run(c, async () => {
      await f.setPolicy(who(c), ws, p, body.policy as FileSharingPolicy);
      return c.body(null, 204);
    });
  });

  app.post('/v1/workspaces/:ws/files', ...gates, async (c) => {
    const ws = c.req.param('ws');
    if (!ID.test(ws)) return notFound(c);
    const body = await json(c);
    const problem = shareProblem(body);
    if (problem) return bad(c, problem);
    return run(c, async () => c.json(await f.share(who(c), ws, body as ShareRequest)));
  });

  app.put('/v1/workspaces/:ws/uploads/:u/parts/:n', ...gates, async (c) => {
    const [ws, u, n] = [c.req.param('ws'), c.req.param('u'), c.req.param('n')];
    if (!ID.test(ws) || !UPLOAD.test(u)) return notFound(c);
    if (!INDEX.test(n)) return bad(c, 'Name the part by its number.');
    // Passed on as it comes in, where its length is known; `files.part` says when it is held whole. The frame
    // (`app.ts`) has refused one that is too long.
    const size = /^[0-9]{1,15}$/.test(c.req.header('content-length') ?? '') ? Number(c.req.header('content-length')) : null;
    const stream = c.req.raw.body as ReadableStream<Uint8Array> | null;
    if (size === null || !stream) return run(c, async () => c.json(await f.part(who(c), ws, u, Number(n), new Uint8Array(await c.req.arrayBuffer()))));
    try {
      return await run(c, async () => c.json(await f.part(who(c), ws, u, Number(n), { size, stream })));
    } finally {
      // Refused before it was read: taken in all the same, or the sender sees a broken connection and no answer.
      if (!stream.locked) await stream.pipeTo(new WritableStream()).catch(() => undefined);
    }
  });

  app.delete('/v1/workspaces/:ws/uploads/:u', ...gates, async (c) => {
    const [ws, u] = [c.req.param('ws'), c.req.param('u')];
    if (!ID.test(ws) || !UPLOAD.test(u)) return notFound(c);
    return run(c, async () => {
      await f.cancel(who(c), ws, u);
      return c.body(null, 204);
    });
  });

  app.get('/v1/workspaces/:ws/works/:w/versions', ...gates, async (c) => {
    const [ws, w] = [c.req.param('ws'), c.req.param('w')];
    if (!ID.test(ws) || !RECORD_ID.test(w)) return notFound(c);
    return run(c, async () => c.json(await f.versions(who(c), ws, w, reads(c))));
  });

  app.post('/v1/workspaces/:ws/versions', ...gates, async (c) => {
    const ws = c.req.param('ws');
    if (!ID.test(ws)) return notFound(c);
    const asked = ((await json(c)) as { workIds?: unknown } | undefined)?.workIds;
    if (!Array.isArray(asked) || asked.length > LISTED_MAX || !asked.every((w) => typeof w === 'string' && RECORD_ID.test(w))) return bad(c, `Send { workIds }, at most ${LISTED_MAX}.`);
    return run(c, async () => c.json(await f.listed(who(c), ws, [...new Set(asked as string[])], reads(c))));
  });

  app.get('/v1/workspaces/:ws/versions/:v/parts/:n', ...gates, async (c) => {
    const [ws, v, n] = [c.req.param('ws'), c.req.param('v'), c.req.param('n')];
    if (!ID.test(ws) || !RECORD_ID.test(v)) return notFound(c);
    if (!INDEX.test(n)) return bad(c, 'Name the part by its number.');
    return run(c, async () => {
      const part = await f.download(who(c), ws, v, Number(n), reads(c));
      return c.body(part.bytes as unknown as ArrayBuffer, 200, {
        'content-type': 'application/octet-stream',
        'content-length': String(part.bytesLength),
        'x-researchbase-sha256': part.sha256,
        'x-researchbase-parts': String(part.parts),
        'x-researchbase-size': String(part.size),
      });
    });
  });

  app.post('/v1/workspaces/:ws/grants/:g/withdraw', ...gates, async (c) => {
    const [ws, g] = [c.req.param('ws'), c.req.param('g')];
    if (!ID.test(ws) || !ID.test(g)) return notFound(c);
    return run(c, async () => {
      await f.withdraw(who(c), ws, g);
      return c.body(null, 204);
    });
  });
}
