import { AI_MODES, isAiMode } from '@researchbase/domain/ai/privacy';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { formatInvitation, isRole } from '@researchbase/domain/policy/membership';
import { REVOKED_CODE, statementText, type RevocationStatement } from '@researchbase/domain/sync/revocation';
import { first, type RecordDb } from '../db';
import type { ServerKeys } from '../keys';
import { bearer } from '../sessions';
import type { RateLimiter } from '../rateLimit';
import type { Auth } from '../sessions';
import { WorkspaceError, workspaces, type WorkspaceCreators } from '../workspaces';
import { projects } from '../projects';
import { NOT_FOUND_MESSAGE } from '../messages';
import type { KeyCodes } from '../keySignIn';

export interface WorkspaceRouteEnv {
  db: RecordDb;
  now: () => string;
  /** This server's public origin and key, written into each invitation's text for the desktop to pin. */
  origin: string;
  /** Read when an invitation is made, not at start. */
  publicKey: () => string;
  /** The signed-in session (`requireAuth`), which sets `auth`. */
  auth: MiddlewareHandler;
  /** A revoked device's kept token: its account and device (`Sessions.revokedDevice`). */
  revokedDevice: (token: string) => Promise<{ accountId: string; deviceId: string } | null>;
  /** Signs revocation statements (B-07). */
  keys: ServerKeys;
  /** Who may create workspaces (review M16-07). */
  creators: WorkspaceCreators;
  /** Limits redemption attempts per client, like sign-in (invitations are guessable only by brute force). */
  limiter: RateLimiter;
  clientKey: (c: Context) => string;
  /** Key accounts (ADR 0052): the codes the server was given; absent where keys do not sign in. */
  key?: KeyCodes;
}

async function jsonBody(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const v: unknown = await c.req.json();
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Identifiers in paths are the server's own (`newId`: 16 random bytes, base64url); anything else is not found. */
const ID = /^[A-Za-z0-9_-]{22}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

/**
 * Workspaces, members and invitations (docs/V02_PLAN.md increment 3), all with an access token:
 * - `POST /v1/workspaces` `{ name }`, `GET /v1/workspaces`;
 * - `GET /v1/workspaces/:ws/members`; `POST /v1/workspaces/:ws/members/:m/approve`, `.../role` `{ role }`, `.../remove`;
 * - `POST /v1/workspaces/:ws/invitations` `{ role, days, email? }`, `GET` the same, `POST .../:inv/revoke`;
 * - `POST /v1/invitations/redeem` `{ secret }`, and for a key account `commitment` and `name` (ADR 0052);
 * - `POST /v1/workspaces/:ws/projects` `{ name, visibility }`, `GET` the same, `POST .../:p/access`
 *   `{ version, visibility, selectedMemberIds, roleOverrides }`, `POST .../:p/online-only` `{ onlineOnly }`, `POST .../:p/ai-rule` `{ rule }`, `POST .../:p/internal-reading` `{ on }` (D-235);
 * - `GET /v1/workspaces/:ws/audit?project=&before=`: what was recorded, as far as the caller may know it (ADR 0024).
 * A workspace the caller is not an active member of is "not found", whatever exists.
 */
/** The gates the record routes share: the session with a revoked device's statement, then a removed member's. */
export interface WorkspaceGates {
  signedIn: MiddlewareHandler;
  memberGate: MiddlewareHandler;
}

export function workspaceRoutes(app: Hono, env: WorkspaceRouteEnv): WorkspaceGates {
  const w = workspaces(env.db, env.now, env.creators, env.key ? { origin: env.origin, codes: env.key } : undefined);
  const pr = projects(env.db, env.now);
  const who = (c: Context) => c.get('auth' as never) as Auth;
  const bad = (c: Context, message: string) => c.json({ code: 'invalid', message }, 400);
  const notFound = (c: Context) => c.json({ code: 'not-found', message: NOT_FOUND_MESSAGE }, 404);
  /** Runs a command; a WorkspaceError becomes its answer, anything else goes to the application's error handler. */
  const run = async (c: Context, f: () => Promise<Response>) => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof WorkspaceError) return c.json({ code: e.code, message: e.message }, e.status);
      throw e;
    }
  };
  /** The signed statement of a recorded revocation, as the domain's `verifiedStatement` checks it (B-07, ADR 0011). */
  type RevocationRow = { member_id: string; device_id: string | null; kind: 'membership-removed' | 'device-revoked'; epoch: number; issued_at: string };
  const revoked = async (c: Context, workspaceId: string, row: RevocationRow, deviceId: string) => {
    const statement: RevocationStatement = {
      v: 1, kind: row.kind, workspaceId, memberId: row.member_id, deviceId: row.device_id ?? deviceId,
      epoch: row.epoch, removedProjectIds: [], issuedAt: row.issued_at,
    };
    // Recorded once a day for each member or computer (TC-ACL-04); a record that cannot be written changes no answer.
    const at = env.now();
    const outcome = row.kind === 'device-revoked' ? `refused:device:${statement.deviceId}` : 'refused:membership';
    await env.db.run(
      `INSERT INTO audit (at, workspace_id, actor, action, target, outcome) SELECT ?, ?, NULL, 'refused-after-end', ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM audit WHERE workspace_id = ? AND action = 'refused-after-end' AND target = ? AND outcome = ? AND at > ?)`,
      [at, workspaceId, row.member_id, outcome, workspaceId, row.member_id, outcome, new Date(Date.parse(at) - 86_400_000).toISOString()],
    ).catch(() => undefined);
    return c.json({ code: REVOKED_CODE, statement, signature: await env.keys.sign(statementText(statement)) }, 403);
  };
  /**
   * The revocation a caller is answered with in a workspace, if any (B-07; review M16-01).
   *
   * A device may name the member it knows itself as (`x-researchbase-member`): an account removed and invited again
   * is a new member, and its devices that knew the old one are answered with the old one's removal, which is the only
   * statement they believe. Without the header:
   * - a revoked device gets its own revocation in the workspace; if none was recorded (its account had already been
   *   removed, so no workspace counted it), the latest removal of its account there;
   * - a live device of an account with no live membership there gets the latest removal of its account.
   * Only rows of the caller's own account are ever served.
   */
  const statementFor = async (ws: string, accountId: string, deviceId: string, deviceRevoked: boolean, asMember: string | null): Promise<RevocationRow | null> => {
    const removalOf = (memberId: string) =>
      first<RevocationRow>(
        env.db,
        `SELECT r.member_id, r.device_id, r.kind, r.epoch, r.issued_at FROM revocation r JOIN workspace_member m ON m.id = r.member_id
          WHERE r.workspace_id = ? AND r.member_id = ? AND m.account_id = ? AND m.status = 'removed' AND r.kind = 'membership-removed' ORDER BY r.seq DESC LIMIT 1`,
        [ws, memberId, accountId],
      );
    const deviceRow = (memberId: string | null) =>
      first<RevocationRow>(
        env.db,
        `SELECT member_id, device_id, kind, epoch, issued_at FROM revocation
          WHERE workspace_id = ? AND device_id = ? AND kind = 'device-revoked'${memberId ? ' AND member_id = ?' : ''} ORDER BY seq DESC LIMIT 1`,
        memberId ? [ws, deviceId, memberId] : [ws, deviceId],
      );
    const latestRemoval = () =>
      first<RevocationRow>(
        env.db,
        `SELECT r.member_id, r.device_id, r.kind, r.epoch, r.issued_at FROM revocation r JOIN workspace_member m ON m.id = r.member_id
          WHERE r.workspace_id = ? AND m.account_id = ? AND m.status = 'removed' AND r.kind = 'membership-removed' ORDER BY r.seq DESC LIMIT 1`,
        [ws, accountId],
      );
    if (asMember) {
      if (deviceRevoked) {
        const own = (await deviceRow(asMember)) ?? (await removalOf(asMember));
        // A revoked device that names a member of whom nothing is recorded (another account's, or one it is not
        // known as) is still answered with its own revocation, never a bare 401 (review M17-05).
        return own ?? (await deviceRow(null)) ?? latestRemoval();
      }
      return removalOf(asMember);
    }
    if (deviceRevoked) return (await deviceRow(null)) ?? latestRemoval();
    const live = await first(env.db, "SELECT 1 AS x FROM workspace_member WHERE workspace_id = ? AND account_id = ? AND status != 'removed'", [ws, accountId]);
    return live ? null : latestRemoval();
  };
  const asMember = (c: Context) => {
    const m = c.req.header('x-researchbase-member');
    return m && ID.test(m) ? m : null;
  };
  /**
   * The session check; only when it refuses is the token looked up as a revoked device's kept token, which is then
   * answered with its revocation. A live device costs one lookup, not two (review M17-05).
   */
  const signedIn: MiddlewareHandler = async (c, next) => {
    let passed = false;
    const refused = await env.auth(c, async () => {
      passed = true;
      await next();
    });
    if (passed) return;
    const token = bearer(c);
    const ws = c.req.param('ws') ?? '';
    const device = token && ID.test(ws) ? await env.revokedDevice(token) : null;
    if (device) {
      const row = await statementFor(ws, device.accountId, device.deviceId, true, asMember(c));
      if (row) return revoked(c, ws, row, device.deviceId);
    }
    return refused ?? c.res;
  };
  /** After it: a live device of an account removed from the workspace is answered with that removal. */
  const memberGate: MiddlewareHandler = async (c, next) => {
    const ws = c.req.param('ws') ?? '';
    const a = who(c);
    if (ID.test(ws)) {
      const row = await statementFor(ws, a.accountId, a.deviceId, false, asMember(c));
      if (row) return revoked(c, ws, row, a.deviceId);
    }
    await next();
  };
  const ids = (c: Context, ...names: string[]) => {
    const out = names.map((n) => c.req.param(n) ?? '');
    return out.every((x) => ID.test(x)) ? out : null;
  };

  app.post('/v1/workspaces', env.auth, async (c) => {
    const body = await jsonBody(c);
    if (typeof body?.name !== 'string') return bad(c, 'Send a name.');
    const commitment = typeof body.commitment === 'string' ? body.commitment : undefined;
    return run(c, async () => c.json(await w.create(who(c), body.name as string, commitment), 201));
  });
  app.get('/v1/workspaces', env.auth, async (c) => c.json({ workspaces: await w.mine(who(c)) }));

  app.get('/v1/workspaces/:ws/members', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws');
    if (!p) return notFound(c);
    return run(c, async () => c.json({ members: await w.members(who(c), p[0]!) }));
  });
  app.post('/v1/workspaces/:ws/members/:m/approve', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws', 'm');
    if (!p) return notFound(c);
    return run(c, async () => {
      const body = c.req.header('content-type')?.includes('json') ? await jsonBody(c) : null;
      const typed = typeof body?.checkCode === 'string' && body.checkCode.length <= 40 ? body.checkCode : undefined;
      await w.approve(who(c), p[0]!, p[1]!, typed);
      return c.body(null, 204);
    });
  });
  // A joining computer's own membership, pending or active: not behind the member gate, which only active members pass.
  app.post('/v1/workspaces/:ws/members/:m/reveal', env.auth, async (c) => {
    const p = ids(c, 'ws', 'm');
    if (!p) return notFound(c);
    const body = await jsonBody(c);
    if (typeof body?.value !== 'string') return bad(c, 'Send the value.');
    return run(c, async () => {
      await w.reveal(who(c), p[0]!, p[1]!, body.value as string);
      return c.body(null, 204);
    });
  });
  app.post('/v1/workspaces/:ws/members/:m/role', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws', 'm');
    if (!p) return notFound(c);
    const body = await jsonBody(c);
    if (!isRole(body?.role)) return bad(c, 'Choose a role: owner, admin, researcher, contributor or viewer.');
    return run(c, async () => {
      await w.setRole(who(c), p[0]!, p[1]!, body.role as never);
      return c.body(null, 204);
    });
  });
  app.post('/v1/workspaces/:ws/members/:m/remove', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws', 'm');
    if (!p) return notFound(c);
    return run(c, async () => c.json(await w.remove(who(c), p[0]!, p[1]!)));
  });

  app.post('/v1/workspaces/:ws/invitations', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws');
    if (!p) return notFound(c);
    const body = await jsonBody(c);
    if (!body || !isRole(body.role)) return bad(c, 'Choose a role: owner, admin, researcher, contributor or viewer.');
    if (typeof body.days !== 'number') return bad(c, 'Say for how many days the invitation is valid (1 to 7).');
    if (body.email !== undefined && body.email !== null && typeof body.email !== 'string') return bad(c, 'The email must be text.');
    return run(c, async () => {
      const made = await w.invite(who(c), p[0]!, { role: body.role as never, days: body.days as number, email: (body.email as string | null | undefined) ?? null });
      // The secret is in the answer once; the server keeps only its verifier.
      return c.json({ ...made, invitation: formatInvitation({ origin: env.origin, serverKey: env.publicKey(), secret: made.secret }) }, 201);
    });
  });
  app.get('/v1/workspaces/:ws/invitations', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws');
    if (!p) return notFound(c);
    return run(c, async () => c.json({ invitations: await w.invitations(who(c), p[0]!) }));
  });
  app.post('/v1/workspaces/:ws/invitations/:inv/revoke', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws', 'inv');
    if (!p) return notFound(c);
    return run(c, async () => {
      await w.revokeInvitation(who(c), p[0]!, p[1]!);
      return c.body(null, 204);
    });
  });

  app.post('/v1/workspaces/:ws/projects', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws');
    if (!p) return notFound(c);
    const body = await jsonBody(c);
    if (typeof body?.name !== 'string' || typeof body.visibility !== 'string') return bad(c, 'Send a name and who sees the project.');
    return run(c, async () => c.json(await pr.create(who(c), p[0]!, { name: body.name as string, visibility: body.visibility as never }), 201));
  });
  app.get('/v1/workspaces/:ws/projects', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws');
    if (!p) return notFound(c);
    return run(c, async () => c.json({ projects: await pr.list(who(c), p[0]!) }));
  });
  app.post('/v1/workspaces/:ws/projects/:p/access', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws', 'p');
    if (!p) return notFound(c);
    const body = await jsonBody(c);
    const selected = body?.selectedMemberIds;
    const overrides = body?.roleOverrides;
    if (
      !body || !Number.isSafeInteger(body.version) || typeof body.visibility !== 'string' ||
      !Array.isArray(selected) || !selected.every((x) => typeof x === 'string') ||
      !overrides || typeof overrides !== 'object' || Array.isArray(overrides)
    ) return bad(c, 'Send the version you saw, the visibility, the selected members and the project roles.');
    return run(c, async () =>
      c.json(await pr.setAccess(who(c), p[0]!, p[1]!, body.version as number, {
        ...(typeof body.ownerId === 'string' ? { ownerId: body.ownerId } : {}),
        visibility: body.visibility as never, selectedMemberIds: selected as string[], roleOverrides: overrides as never,
      })),
    );
  });

  app.post('/v1/workspaces/:ws/projects/:p/online-only', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws', 'p');
    if (!p) return notFound(c);
    const body = await jsonBody(c);
    if (typeof body?.onlineOnly !== 'boolean') return bad(c, 'Send { onlineOnly }.');
    return run(c, async () => {
      await pr.setOnlineOnly(who(c), p[0]!, p[1]!, body.onlineOnly as boolean);
      return c.body(null, 204);
    });
  });
  app.post('/v1/workspaces/:ws/projects/:p/internal-reading', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws', 'p');
    if (!p) return notFound(c);
    const body = await jsonBody(c);
    if (typeof body?.on !== 'boolean') return bad(c, 'Send { on }.');
    return run(c, async () => {
      await pr.setInternalReading(who(c), p[0]!, p[1]!, body.on as boolean);
      return c.body(null, 204);
    });
  });
  app.post('/v1/workspaces/:ws/projects/:p/ai-rule', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws', 'p');
    if (!p) return notFound(c);
    const body = await jsonBody(c);
    const rule = body?.rule;
    if (!isAiMode(rule)) return bad(c, `Send { rule }: ${AI_MODES.join(', ')}.`);
    return run(c, async () => {
      await pr.setAiRule(who(c), p[0]!, p[1]!, rule);
      return c.body(null, 204);
    });
  });
  app.get('/v1/workspaces/:ws/audit', signedIn, memberGate, async (c) => {
    const p = ids(c, 'ws');
    const project = c.req.query('project');
    const before = c.req.query('before');
    if (!p || (project !== undefined && !ID.test(project))) return notFound(c);
    if (before !== undefined && !/^[1-9][0-9]{0,15}$/.test(before)) return bad(c, 'Name the entry to go on from by its number.');
    return run(c, async () => c.json(await pr.audit(who(c), p[0]!, { projectId: project ?? null, before: before === undefined ? null : Number(before) })));
  });

  app.post('/v1/invitations/redeem', env.auth, async (c) => {
    if (!(await env.limiter.take(env.clientKey(c), Date.parse(env.now())))) {
      return c.json({ code: 'busy', message: 'Too many attempts from this address. Try again in a few minutes.' }, 429, { 'retry-after': '600' });
    }
    const body = await jsonBody(c);
    // Not a secret of the right form: answered as an unknown one, after counting the attempt.
    if (typeof body?.secret !== 'string' || !SECRET.test(body.secret)) return c.json({ code: 'not-found', message: 'This invitation is not valid. Ask for a new one.' }, 404);
    const commitment = typeof body.commitment === 'string' ? body.commitment : undefined;
    const name = typeof body.name === 'string' ? body.name : undefined;
    return run(c, async () => c.json(await w.redeem(who(c), body.secret as string, commitment, name)));
  });
  return { signedIn, memberGate };
}
