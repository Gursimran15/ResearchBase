import type { BlobStore } from '../blobs';
import { BlobCorruptError, checkBlobKey } from '../blobs';
import type { RecordDb, SqlValue, Statement } from '../db';
import { LedgerError, parseLedger, type LedgerStore } from '../ledger';
import { migrate } from '../schema';

/**
 * What the operator of a hosted server asks of it with the commands `backup --hosted` and `fill-hosted` (ADR 0038,
 * REQ-HOST-03, REQ-HOST-07): all its rows, files and the access ledger, so that a backup lies outside Cloudflare and a
 * group can move there and back.
 *
 * - **Who.** Whoever has the operator's token, 32 random bytes kept as the secret RB_OPERATOR_TOKEN. Without that secret
 *   these addresses do not exist. The token reads everything on the server.
 * - **What never leaves:** sessions, tokens, sign-ins and uploads under way, counted attempts, the server's own secret,
 *   and what invitations are checked with. The access ledger holds the ended sign-ins of removed computers, as digests:
 *   they open nothing, and let such a computer be told that it was removed.
 * - **Writing** only while the server is closed (RB_CLOSED) and it holds no sign-in but those.
 */
export const COPIED = [
  'account', 'device', 'workspace', 'workspace_member', 'invitation', 'project', 'revocation', 'scope_reduction', 'server_restore',
  'sync_record', 'sync_revision', 'file_object', 'file_version', 'file_grant', 'audit',
  // Key accounts and the codes' use move with the group, so that its members sign in as before and a code once used stays used (ADR 0052, ADR52R-09).
  'account_key', 'code_use', 'member_check',
] as const;
export const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const PAGE = 200;
export type Row = Record<string, string | number | null>;
export interface HostedState { schema: number; counts: Record<string, number>; mark: string; workspaces: string[]; empty: boolean }

/** Why the sessions of a removed computer ended (`sessions.ts`). */
const REMOVED = 'device-revoked';

type Env = { db: RecordDb; blobs: BlobStore; ledger: LedgerStore; token: string | undefined; closed: boolean; log: (line: string) => void };

const said = (status: number, code: string, message: string) => Response.json({ code, message }, { status, headers: { 'cache-control': 'no-store' } });

/** Compares digests, in a time that tells nothing of the token. */
async function same(a: string, b: string): Promise<boolean> {
  const digest = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  return x.reduce((d, v, i) => d | (v ^ y[i]!), 0) === 0;
}

/** Whether anybody has signed in here; asked before each page that is written, so it reads next to nothing (review M46-A06). */
const USED = `SELECT 1 FROM session WHERE ended_reason IS NOT '${REMOVED}' LIMIT 1`;

/** The numbers that change with every change of what is copied. */
async function state(db: RecordDb): Promise<HostedState> {
  const [schema, counts, heads, rest, used] = await Promise.all([
    db.all<{ n: number }>('SELECT MAX(version) AS n FROM schema_migrations'),
    db.all<Record<string, number>>(`SELECT ${COPIED.map((t) => `(SELECT COUNT(*) FROM ${t}) AS ${t}`).join(', ')}`),
    db.all<{ id: string }>('SELECT id, name, sync_seq, policy_mark, revocation_epoch, storage_bytes FROM workspace ORDER BY id'),
    db.all(`SELECT (SELECT MAX(seq) FROM audit) AS a, (SELECT COUNT(withdrawn_at) FROM file_grant) AS g, (SELECT COUNT(damaged_at) FROM file_object) AS d,
      (SELECT MAX(created_at) FROM file_object) AS f, (SELECT COUNT(consumed_at) + COUNT(revoked_at) FROM invitation) AS i`),
    db.all(USED),
  ]);
  return { schema: schema[0]!.n, counts: counts[0]!, mark: JSON.stringify([counts, heads, rest]), workspaces: heads.map((h) => h.id), empty: used.length === 0 };
}

async function page(db: RecordDb, table: string, after: number, limit: number): Promise<{ rows: Row[]; next: number | null }> {
  const found = await db.all<Row & { _at: number }>(`SELECT rowid AS _at, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`, [after, limit]);
  const next = found.length === limit ? found[limit - 1]!._at : null;
  return { next, rows: found.map(({ _at, ...r }) => ('verifier' in r ? { ...r, verifier: `not kept ${r.id}` } : r) as Row) };
}

/** Rows as they are, without what a change of them would set off. Sent twice they are there once. */
async function fill(db: RecordDb, table: string, rows: Row[]): Promise<void> {
  const columns = new Set((await db.all<{ name: string }>('SELECT name FROM pragma_table_info(?)', [table])).map((c) => c.name));
  const triggers = await db.all<{ name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'");
  const puts = rows.map((r): Statement => {
    const names = Object.keys(r);
    if (!names.length || names.some((n) => !columns.has(n))) throw new RangeError('a column this server does not have');
    return { sql: `INSERT OR IGNORE INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, params: Object.values(r) as SqlValue[] };
  });
  await db.batch([...triggers.map((t) => ({ sql: `DROP TRIGGER ${t.name}` })), ...puts, ...triggers.map((t) => ({ sql: t.sql }))]);
}

/** Answers what is asked below `/operator/`, and null for everything else, also where no operator is set up. */
export async function operate(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const m = /^\/operator\/(state|rows|object|ledger|prepare)$/.exec(url.pathname);
  if (!m || !env.token) return null;
  const given = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!TOKEN.test(env.token) || !given || !(await same(given, env.token))) return said(401, 'not-the-operator', 'This is for the operator of the server.');
  const { db, blobs, ledger } = env;
  const q = (n: string) => url.searchParams.get(n) ?? '';
  const what = `${request.method} ${m[1]}`;
  if (what !== 'GET state' && what !== 'GET rows' && what !== 'GET object' && what !== 'GET ledger') {
    if (!env.closed) return said(409, 'open', 'Close the server first, with RB_CLOSED.');
    if (what === 'POST prepare') {
      await migrate(db);
      return Response.json(await state(db));
    }
    if ((await db.all(USED)).length) return said(409, 'used', 'Somebody has signed in to this server already. Only a new one is filled.');
  }
  switch (what) {
    case 'GET state': return Response.json(await state(db), { headers: { 'cache-control': 'no-store' } });
    case 'GET rows': {
      const [table, after, limit] = [q('table'), Number(q('after') || 0), Number(q('limit') || PAGE)];
      if (!(COPIED as readonly string[]).includes(table) || !Number.isSafeInteger(after) || !Number.isInteger(limit) || limit < 1 || limit > PAGE) break;
      return Response.json(await page(db, table, after, limit), { headers: { 'cache-control': 'no-store' } });
    }
    case 'POST rows': {
      const { table, rows } = (await request.json()) as { table: string; rows: Row[] };
      if (!(COPIED as readonly string[]).includes(table) || !Array.isArray(rows) || rows.length > PAGE) break;
      try {
        await fill(db, table, rows);
      } catch (e) {
        if (e instanceof RangeError) break;
        throw e;
      }
      return Response.json({ taken: rows.length });
    }
    case 'GET object': case 'PUT object': {
      const [key, sha256] = [q('key'), q('key').split('/').pop()!];
      try {
        checkBlobKey(key);
      } catch { break; }
      try {
        if (request.method === 'PUT') {
          const size = Number(request.headers.get('content-length') ?? NaN);
          // Not held here whole: a part can be large, and a place has 128 MB.
          if (blobs.putStream && request.body && Number.isSafeInteger(size)) await blobs.putStream(key, request.body, { sha256, size });
          else await blobs.put(key, new Uint8Array(await request.arrayBuffer()), { sha256 });
          return Response.json({ taken: key });
        }
        const o = blobs.getStream ? (await blobs.getStream(key, { sha256 }))?.body : await blobs.get(key, { sha256 });
        return o ? new Response(o as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } }) : said(404, 'missing', 'This object is not here.');
      } catch (e) {
        if (e instanceof BlobCorruptError) return said(request.method === 'PUT' ? 422 : 404, 'damaged', 'This object is damaged.');
        throw e;
      }
    }
    case 'GET ledger': {
      const kept = await ledger.read();
      return kept === null ? said(404, 'missing', 'There is no access ledger yet.') : new Response(kept.text, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    }
    case 'PUT ledger': {
      const text = await request.text();
      try {
        const { session, token } = parseLedger(text).tables;
        // The removed computers of the group are told so here too (review M45-01).
        const ended = session.filter((s) => s.ended_reason === REMOVED) as Row[];
        const ids = new Set(ended.map((s) => s.id));
        await fill(db, 'session', ended);
        await fill(db, 'token', token.filter((t) => ids.has(t.session_id as string)) as Row[]);
        // Filled without being counted: the count goes on from the ledger's, or this database would look older than it.
        await db.run('UPDATE access_change SET n = MAX(n, ?)', [parseLedger(text).changes ?? 0]);
      } catch (e) {
        if (e instanceof LedgerError || e instanceof RangeError) break;
        throw e;
      }
      if ((await ledger.write(text, await ledger.read())) === false) return said(409, 'changed', 'The ledger changed meanwhile.');
      return Response.json({ taken: true });
    }
  }
  return said(400, 'invalid', 'This is not understood.');
}
