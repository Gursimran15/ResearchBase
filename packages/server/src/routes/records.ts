import { statementText, type RevocationStatement } from '@researchbase/domain/sync/revocation';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { RecordDb } from '../db';
import type { ServerKeys } from '../keys';
import { parsePush, PUSH_MAX_BYTES, RECORD_ID, records, type AtOnce } from '../records';
import type { Auth } from '../sessions';
import { WorkspaceError } from '../workspaces';
import { NOT_FOUND_MESSAGE } from '../messages';

export interface RecordRouteEnv {
  db: RecordDb;
  now: () => string;
  /** Signs what the scope says was taken away. */
  keys: ServerKeys;
  /** The workspace routes' gates (`WorkspaceGates`): the session, then a revoked device or a removed member is answered with its statement (B-07). */
  signedIn: MiddlewareHandler;
  memberGate: MiddlewareHandler;
  atOnce?: AtOnce;
}

const ID = /^[A-Za-z0-9_-]{22}$/;
const CURSOR = /^[A-Za-z0-9_-]{1,200}$/;

/**
 * The exchange of records (docs/V02_PLAN.md increment 4, ADR 0014), with an access token:
 * - `POST /v1/workspaces/:ws/records` `{ ops: [...] }`: up to 200 operations or 1 MB; each answered in order, or the
 *   first of them where the server takes fewer at once. On a
 *   server restored from a backup also `restored`, the `floor` of that restore, once the computer has taken it in;
 * - `GET /v1/workspaces/:ws/records?cursor=…`: the records changed after the cursor that the caller may read now.
 *   With `scope`, the projects they may reach and, signed, those taken away after `applied`, the newest revocation
 *   epoch the device says it has applied (ADR 0011).
 * - `GET /v1/workspaces/:ws/said?work=…` or `?project=…`, and `&after=…`: what members said there, for a computer that
 *   keeps none of it (ADR 0024); `next`, where more follows; `restored` as above.
 * A workspace the caller is not an active member of is "not found".
 */
export function recordRoutes(app: Hono, env: RecordRouteEnv): void {
  const r = records(env.db, env.now, env.atOnce);
  const who = (c: Context) => c.get('auth' as never) as Auth;
  const notFound = (c: Context) => c.json({ code: 'not-found', message: NOT_FOUND_MESSAGE }, 404);
  const run = async (c: Context, f: () => Promise<Response>) => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof WorkspaceError) return c.json({ code: e.code, message: e.message }, e.status);
      throw e;
    }
  };

  app.post('/v1/workspaces/:ws/records', env.signedIn, env.memberGate, async (c) => {
    const ws = c.req.param('ws');
    if (!ID.test(ws)) return notFound(c);
    const declared = Number(c.req.header('content-length') ?? '0');
    if (declared > PUSH_MAX_BYTES) return c.json({ code: 'too-large', message: `Send at most ${PUSH_MAX_BYTES} bytes at a time.` }, 413);
    const text = await c.req.text();
    if (new TextEncoder().encode(text).length > PUSH_MAX_BYTES) return c.json({ code: 'too-large', message: `Send at most ${PUSH_MAX_BYTES} bytes at a time.` }, 413);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return c.json({ code: 'invalid', message: 'Send { ops: [...] }.' }, 400);
    }
    const ops = parsePush(raw);
    if (typeof ops === 'string') return c.json({ code: 'invalid', message: ops }, 400);
    return run(c, async () => {
      // A computer that has not yet taken in what the restored server holds would merge against states that are no
      // longer there, so nothing of it is taken before (ADR 0022).
      const restored = await r.restored(ws);
      if (restored && (raw as { restored?: unknown }).restored !== restored.floor) return c.json({ code: 'restored', message: 'The server was restored from a backup. Ask for what it holds first.' }, 409);
      return c.json(await r.push(who(c), ws, ops));
    });
  });

  app.get('/v1/workspaces/:ws/said', env.signedIn, env.memberGate, async (c) => {
    const ws = c.req.param('ws');
    if (!ID.test(ws)) return notFound(c);
    const { work, project, after = '0' } = c.req.query();
    const about = work !== undefined && project === undefined && RECORD_ID.test(work) ? { workId: work } : project !== undefined && work === undefined && ID.test(project) ? { projectId: project } : null;
    if (!about || !/^\d{1,16}$/.test(after)) return c.json({ code: 'invalid', message: 'Name one paper or one project.' }, 400);
    return run(c, async () => {
      const page = await r.said(who(c), ws, about, Number(after));
      const restored = await r.restored(ws);
      return c.json({ ...page, ...(restored ? { restored: restored.floor } : {}) });
    });
  });

  app.get('/v1/workspaces/:ws/records', env.signedIn, env.memberGate, async (c) => {
    const ws = c.req.param('ws');
    if (!ID.test(ws)) return notFound(c);
    const cursor = c.req.query('cursor') ?? null;
    if (cursor !== null && !CURSOR.test(cursor)) return c.json({ code: 'invalid-cursor', message: 'This position is not valid here. Start synchronizing again from the beginning.' }, 400);
    const told = c.req.query('applied');
    if (told !== undefined && !/^(-1|\d{1,15})$/.test(told)) return c.json({ code: 'invalid', message: 'Say the newest epoch applied as a number, -1 for none.' }, 400);
    return run(c, async () => {
      const a = who(c);
      const { scope, ...page } = await r.pull(a, ws, cursor, told === undefined ? null : Number(told));
      const statements = await Promise.all(scope.reductions.map(async (x) => {
        const statement: RevocationStatement = { v: 1, kind: 'scope-reduced', workspaceId: ws, memberId: scope.memberId, deviceId: a.deviceId, epoch: x.epoch, removedProjectIds: [x.projectId], issuedAt: x.issuedAt };
        return { statement, signature: await env.keys.sign(statementText(statement)) };
      }));
      const restored = await r.restored(ws);
      return c.json({ ...page, ...(restored ? { restored } : {}), scope: { epoch: scope.epoch, projects: scope.projects, statements } });
    });
  });
}
