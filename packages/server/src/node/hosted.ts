import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BlobCorruptError, BlobStoreError, type BlobStore } from '../blobs';
import type { SqlValue } from '../db';
import { COPIED, PAGE, TOKEN, type HostedState, type Row } from '../hosted/operator';
import { migrate, SCHEMA_VERSION } from '../schema';
import { digest } from './fileBlobs';
import { SqliteDb } from './sqliteDb';

/** Why a hosted server could not be asked, in words for its operator. */
export class HostedError extends Error {}
export type Ask = (url: string, init: RequestInit) => Promise<Response>;

/** The server's own word that an object is not there; its application answers 404 too, when it does not know the operator. */
const absent = async (r: Response) => ['missing', 'damaged'].includes(((await r.json().catch(() => null)) as { code?: string } | null)?.code ?? '');

const TRIES = 4;
const COPIES = 3;

/** The operator's side of `hosted/operator.ts`: a hosted server read for a backup, or filled from a data folder (ADR 0038). */
export class HostedServer {
  private readonly base: string;
  constructor(address: string, private readonly token: string, private readonly fetch: Ask = globalThis.fetch, private readonly wait = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); })) {
    const u = URL.canParse(address) ? new URL(address) : null;
    const here = u?.protocol === 'http:' && u.hostname === '127.0.0.1';
    if (!u || (u.protocol !== 'https:' && !here) || u.username || u.password) throw new HostedError('Give the address of the hosted server, beginning with https://.');
    if (!TOKEN.test(token)) throw new HostedError('This file holds no operator’s token. Make one with the command “backup-key”.');
    this.base = u.origin;
  }

  private async ask(method: string, at: string, body?: Uint8Array | string): Promise<Response> {
    for (let n = 1; ; n++) {
      let r: Response | null = null;
      try {
        // Not followed: the token would go along.
        r = await this.fetch(`${this.base}/operator/${at}`, { method, redirect: 'manual', headers: { authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(10 * 60_000), ...(body === undefined ? {} : { body: body as Uint8Array<ArrayBuffer> }) });
      } catch { /* told below */ }
      if (r && (r.status < 300 || r.status === 404 || r.status === 409)) return r;
      if (r && r.status < 500 && r.status !== 429) throw new HostedError(r.status === 401 ? 'The hosted server does not know this token.' : `The hosted server refused this (status ${r.status}).`);
      if (n >= TRIES) throw new HostedError(r ? `The hosted server has trouble (status ${r.status}). Its log says why.` : 'The hosted server cannot be reached.');
      await this.wait(1000 * 2 ** n);
    }
  }
  private async json<T>(method: string, at: string, body?: string): Promise<T> {
    const r = await this.ask(method, at, body);
    if (r.status === 404) throw new HostedError('This server has no operator’s access. Set its secret RB_OPERATOR_TOKEN.');
    const v = (await r.json().catch(() => null)) as (T & { message?: string }) | null;
    if (!r.ok || !v) throw new HostedError(v?.message ?? 'The answer of the hosted server was not understood.');
    return v;
  }

  async state(prepare = false): Promise<HostedState> {
    const s = await this.json<HostedState>(prepare ? 'POST' : 'GET', prepare ? 'prepare' : 'state');
    if (s.schema !== SCHEMA_VERSION) throw new HostedError(`The hosted server has another version (schema ${s.schema}) than this command (${SCHEMA_VERSION}). Use the same version for both.`);
    return s;
  }

  /** The files, read from there one by one. */
  readonly blobs: BlobStore = {
    get: async (key) => {
      const r = await this.ask('GET', `object?key=${encodeURIComponent(key)}`).catch((e: unknown) => { throw e instanceof HostedError ? new BlobStoreError('unavailable', e.message) : e; });
      if (r.status === 404) {
        if (await absent(r)) return null;
        throw new BlobStoreError('unavailable', 'The hosted server does not answer its operator any more.');
      }
      const bytes = new Uint8Array(await r.arrayBuffer().catch(() => { throw new BlobStoreError('unavailable', 'The hosted server broke off.'); }));
      // Checked there, and once more here, after the way.
      if (digest(bytes) !== key.split('/').pop()) throw new BlobStoreError('unavailable', 'A file did not arrive whole.');
      return bytes;
    },
    put: async (key, bytes) => {
      const r = await this.ask('PUT', `object?key=${encodeURIComponent(key)}`, bytes);
      if (!r.ok) throw new HostedError('The hosted server did not take a file.');
      return { size: bytes.byteLength };
    },
    delete: () => { throw new Error('not here'); },
    list: () => { throw new Error('not here'); },
  };

  /** Writes the database of the hosted server into a new file, as it is at one moment. */
  async database(file: string): Promise<void> {
    for (let n = 1; ; n++) {
      const before = await this.state();
      fs.rmSync(file, { force: true });
      const db = new SqliteDb(file);
      try {
        await migrate(db);
        await db.run('PRAGMA foreign_keys = OFF');
        const triggers = await db.all<{ name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'");
        await db.batch(triggers.map((t) => ({ sql: `DROP TRIGGER ${t.name}` })));
        for (const table of COPIED) await this.table(db, table);
        await db.batch(triggers.map((t) => ({ sql: t.sql })));
        const broken = await db.all('PRAGMA foreign_key_check');
        const counts = (await db.all<Record<string, number>>(`SELECT ${COPIED.map((t) => `(SELECT COUNT(*) FROM ${t}) AS ${t}`).join(', ')}`))[0]!;
        if (!broken.length && COPIED.every((t) => counts[t] === before.counts[t]) && (await this.state()).mark === before.mark) return;
      } finally {
        db.close();
      }
      if (n >= COPIES) throw new HostedError('The group kept changing while it was copied. Try again later, or close the server with RB_CLOSED first.');
    }
  }
  private async table(db: SqliteDb, table: string): Promise<void> {
    let limit = PAGE;
    for (let after: number | null = 0; after !== null;) {
      let p: { rows: Row[]; next: number | null };
      try {
        p = await this.json('GET', `rows?table=${table}&after=${after}&limit=${limit}`);
      } catch (e) {
        // A page of very long texts can be more than a small plan lets one request do.
        if (!(e instanceof HostedError) || limit === 1) throw e;
        limit = Math.max(1, Math.floor(limit / 4));
        continue;
      }
      await db.batch(p.rows.map((r) => ({ sql: `INSERT INTO ${table} (${Object.keys(r).map((c) => `"${c.replaceAll('"', '')}"`).join(', ')}) VALUES (${Object.keys(r).map(() => '?').join(', ')})`, params: Object.values(r) as SqlValue[] })));
      after = p.next;
    }
  }

  async ledger(): Promise<string | null> {
    const r = await this.ask('GET', 'ledger');
    if (r.status !== 404) return r.text();
    if (await absent(r)) return null;
    throw new HostedError('The hosted server does not answer its operator any more.');
  }

  /** Fills a new, closed hosted server from a data folder that a restore made. Run again after a break it goes on. */
  async fill(data: string, from: BlobStore): Promise<{ records: number; files: number; missing: number }> {
    const there = await this.state(true);
    const db = new SqliteDb(path.join(data, 'server.sqlite'));
    try {
      if (Number((await db.all<{ n: number }>('SELECT MAX(version) AS n FROM schema_migrations'))[0]?.n) !== SCHEMA_VERSION) throw new HostedError('The database is of another version. Start the server on this folder once, or restore the backup with this version.');
      const own = new Set((await db.all<{ id: string }>('SELECT id FROM workspace')).map((w) => w.id));
      if (!there.empty || there.workspaces.some((w) => !own.has(w))) throw new HostedError('This hosted server is in use already. Only a new one is filled.');
      // The ended sessions of removed computers are in every folder a restore made (review M45-01).
      if ((await db.all('SELECT 1 FROM session WHERE ended_at IS NULL LIMIT 1')).length) throw new HostedError('This folder is of a server in use. Back it up, restore the backup into a new folder, and fill the hosted server from that.');
      let [files, missing] = [0, 0];
      for (const f of await db.all<{ upload_id: string; part_digests: string }>('SELECT upload_id, part_digests FROM file_object')) {
        for (const [i, sha256] of (JSON.parse(f.part_digests) as string[]).entries()) {
          const key = `u/${f.upload_id}/${i}/${sha256}`;
          // Damaged is as good as missing. One that cannot be read now says nothing about the file (review M45-04).
          const bytes = await from.get(key, { sha256 }).catch((e: unknown) => {
            if (e instanceof BlobCorruptError) return null;
            throw new HostedError(`A file of this folder cannot be read (${(e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.message : typeof e)}). Run this again when it can.`);
          });
          if (bytes) { await this.blobs.put(key, bytes, { sha256 }); files++; } else missing++;
        }
      }
      for (const table of COPIED) {
        for (let after = 0; ;) {
          const rows = await db.all<Row & { _at: number }>(`SELECT rowid AS _at, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 50`, [after]);
          if (!rows.length) break;
          after = rows.at(-1)!._at;
          await this.json('POST', 'rows', JSON.stringify({ table, rows: rows.map(({ _at, ...r }) => r) }));
        }
      }
      const ledger = path.join(data, 'access-ledger.json');
      if (!fs.existsSync(ledger)) throw new HostedError('There is no access ledger in this folder.');
      const r = await this.ask('PUT', 'ledger', fs.readFileSync(ledger, 'utf8'));
      if (!r.ok) throw new HostedError('The hosted server did not take the access ledger.');
      const now = await this.state();
      const mine = (await db.all<Record<string, number>>(`SELECT ${COPIED.map((t) => `(SELECT COUNT(*) FROM ${t}) AS ${t}`).join(', ')}`))[0]!;
      const lacks = COPIED.filter((t) => mine[t] !== now.counts[t]);
      if (lacks.length) throw new HostedError(`Not everything arrived (${lacks.join(', ')}). Run this again.`);
      return { records: mine.sync_record!, files, missing };
    } finally {
      db.close();
    }
  }
}

const COPY = 'researchbase-hosted-';
const DAY = 24 * 60 * 60_000;
/** A folder with the hosted server's database and ledger for as long as `f` needs it. */
export async function withCopy<T>(server: HostedServer, f: (data: string, ledger: string | null) => Promise<T>): Promise<T> {
  // What a run that was killed left there: the group's records, unencrypted.
  for (const n of fs.readdirSync(os.tmpdir())) {
    const left = path.join(os.tmpdir(), n);
    if (n.startsWith(COPY) && Date.now() - (fs.statSync(left, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > DAY) fs.rmSync(left, { recursive: true, force: true, maxRetries: 5 });
  }
  const data = fs.mkdtempSync(path.join(os.tmpdir(), COPY));
  try {
    await server.database(path.join(data, 'server.sqlite'));
    const text = await server.ledger();
    if (text !== null) fs.writeFileSync(path.join(data, 'access-ledger.json'), text, { mode: 0o600 });
    return await f(data, text);
  } finally {
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 });
  }
}
