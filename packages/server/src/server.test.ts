import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'rolldown';
import { statementText, type RevocationStatement } from '@researchbase/domain/sync/revocation';
import { BlobCorruptError, BlobExistsError, BlobKeyError } from './blobs';
import { openServer } from './bootstrap';
import { generateKeys, keysFromJwk, verify, type ServerKeys } from './keys';
import { migrate, SCHEMA_VERSION, schemaVersion } from './schema';
import { JSON_BODY_LIMIT } from './app';
import { digest, FileBlobs } from './node/fileBlobs';
import { loadOrCreateKeyFile, STALE_KEY_TMP_MS } from './node/keyFile';
import { SqliteDb } from './node/sqliteDb';
import { SERVER_ERROR_MESSAGE } from './messages';

let testKeys: ServerKeys;
beforeAll(async () => { testKeys = (await generateKeys()).keys; });

let dir: string;
const open: SqliteDb[] = [];
const db = (name = 'server.sqlite') => {
  const d = new SqliteDb(path.join(dir, name));
  open.push(d);
  return d;
};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-server-'));
});
afterEach(() => {
  for (const d of open.splice(0)) d.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('what is kept only for a time (B-55)', () => {
  it('goes when the platform asks, once a day; the record of who lost access stays', async () => {
    const d = db();
    let at = '2026-01-01T00:00:00.000Z';
    const { tidy } = await openServer({ db: d, blobs: new FileBlobs(path.join(dir, 'files')), keys: testKeys, now: () => at });
    await d.run("INSERT INTO workspace (id, name, created_at) VALUES ('ws_tidy', 'W', ?)", [at]);
    await d.run("INSERT INTO sync_op (op_id, workspace_id, member_id, payload, answer, at) VALUES ('op_tidy', 'ws_tidy', 'mem_tidy', '', '{}', ?)", [at]);
    // An upload that was given up: closed long before the answers are forgotten.
    await d.run("INSERT INTO file_upload (id, workspace_id, member_id, work_id, version_id, project_id, sha256, size, kind, label, file_name, rights, parts, digest_state, created_at, expires_at) VALUES ('up_tidy', 'ws_tidy', 'mem_tidy', 'w', 'v', 'p', '', 1, 'pdf', '', '', '{}', 1, '', ?, '2026-01-02T00:00:00.000Z')", [at]);
    await d.run("INSERT INTO audit (at, workspace_id, actor, action, target, outcome) VALUES (?, 'ws_tidy', 'mem_tidy', 'remove-member', 'mem_gone', 'ok')", [at]);
    const left = async (t: string) => (await d.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`))[0]!.n;
    at = '2026-03-31T00:00:00.000Z';
    await tidy();
    expect([await left('sync_op'), await left('file_upload')]).toEqual([1, 0]);
    at = '2026-04-03T00:00:00.000Z';
    await tidy();
    expect([await left('sync_op'), await left('audit')]).toEqual([0, 1]);
  });
});

describe('record database', () => {
  it('migrates a new database once, and refuses one newer than the server', async () => {
    const d = db();
    expect(await schemaVersion(d)).toBe(0);
    expect(await migrate(d)).toBe(SCHEMA_VERSION);
    expect(await migrate(d)).toBe(SCHEMA_VERSION);
    expect((await d.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version')).map((r) => r.version)).toEqual(Array.from({ length: SCHEMA_VERSION }, (_, i) => i + 1));
    await d.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [SCHEMA_VERSION + 1, 't']);
    await expect(migrate(d)).rejects.toThrow(/schema/);
  });

  it('migrates once when two servers open one new database together (review M11-10)', async () => {
    const a = db();
    const b = db();
    const results = await Promise.all([migrate(a), migrate(b)]);
    expect(results).toEqual([SCHEMA_VERSION, SCHEMA_VERSION]);
    expect(await a.all('SELECT version FROM schema_migrations')).toHaveLength(SCHEMA_VERSION);
    expect(await a.all("SELECT name FROM sqlite_master WHERE name = 'workspace'")).toHaveLength(1);
  });

  it('migrates once when four server processes open one new database file together (review M12-10)', async () => {
    const file = path.join(dir, 'shared.sqlite');
    const entry = path.join(dir, 'migrate-entry.ts');
    const src = (f: string) => JSON.stringify(pathToFileURL(path.resolve(__dirname, f)).href);
    fs.writeFileSync(entry, `import { SqliteDb } from ${src('node/sqliteDb.ts')};\nimport { migrate } from ${src('schema.ts')};\nconst v = await migrate(new SqliteDb(process.argv[2]!));\nprocess.stdout.write(String(v));\n`);
    const bundle = path.join(dir, 'migrate.mjs');
    await build({ input: entry, platform: 'node', external: [/^node:/], logLevel: 'silent', output: { file: bundle, format: 'esm' } });
    const run = () => new Promise<string>((resolve, reject) => {
      execFile(process.execPath, ['--no-warnings', bundle, file], (err, out, errOut) => (err ? reject(new Error(errOut || err.message)) : resolve(out)));
    });
    expect(await Promise.all([run(), run(), run(), run()])).toEqual(Array(4).fill(String(SCHEMA_VERSION)));
    const d = new SqliteDb(file);
    try {
      expect((await d.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version')).map((r) => r.version)).toEqual(Array.from({ length: SCHEMA_VERSION }, (_, i) => i + 1));
    } finally {
      d.close();
    }
  }, 60_000);

  it('leaves the previous schema intact when a migration fails part of the way (review M11-10)', async () => {
    const d = db();
    const good = [[{ sql: 'CREATE TABLE one (x INTEGER)' }]];
    expect(await migrate(d, () => 't', good)).toBe(1);
    const failing = [...good, [{ sql: 'CREATE TABLE two (x INTEGER)' }, { sql: 'INSERT INTO missing VALUES (1)' }]];
    await expect(migrate(d, () => 't', failing)).rejects.toThrow();
    expect(await schemaVersion(d)).toBe(1);
    expect(await d.all("SELECT name FROM sqlite_master WHERE name = 'two'")).toEqual([]);
  });

  it('carries a database from before the ledger forward, and holds no signing key (review M11-07)', async () => {
    const d = db();
    // Schema 1 as the first increment wrote it.
    await d.run('CREATE TABLE schema_version (version INTEGER NOT NULL)');
    await d.run('INSERT INTO schema_version (version) VALUES (1)');
    await d.run("CREATE TABLE workspace (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL, revocation_epoch INTEGER NOT NULL DEFAULT 0)");
    await d.run('CREATE TABLE audit (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, workspace_id TEXT, actor TEXT, action TEXT NOT NULL, target TEXT, outcome TEXT NOT NULL)');
    await d.run('CREATE TABLE server_key (id INTEGER PRIMARY KEY CHECK (id = 1), private_jwk TEXT NOT NULL, created_at TEXT NOT NULL)');
    expect(await migrate(d)).toBe(SCHEMA_VERSION);
    expect(await d.all("SELECT name FROM sqlite_master WHERE name = 'server_key'")).toEqual([]);
  });

  it('applies a batch all or nothing', async () => {
    const d = db();
    await migrate(d);
    await expect(
      d.batch([
        { sql: 'INSERT INTO workspace (id, name, created_at) VALUES (?, ?, ?)', params: ['ws1', 'One', 't'] },
        { sql: 'INSERT INTO workspace (id, name, created_at) VALUES (?, ?, ?)', params: ['ws1', 'Duplicate', 't'] },
      ]),
    ).rejects.toThrow();
    expect(await d.all('SELECT id FROM workspace')).toEqual([]);
    expect(await d.batch([{ sql: 'INSERT INTO workspace (id, name, created_at) VALUES (?, ?, ?)', params: ['ws1', 'One', 't'] }, { sql: 'UPDATE workspace SET name = ? WHERE id = ?', params: ['Renamed', 'nope'] }])).toEqual([{ changes: 1 }, { changes: 0 }]);
  });
});

describe('file store', () => {
  it('stores and reads objects, never replaces one, and lists by prefix', async () => {
    const b = new FileBlobs(path.join(dir, 'files'));
    await b.put('v/abc', new Uint8Array([1, 2, 3]));
    await b.put('v/abd', new Uint8Array([4]));
    await b.put('staged/x1', new Uint8Array([5]));
    expect(await b.get('v/abc')).toEqual(new Uint8Array([1, 2, 3]));
    await expect(b.put('v/abc', new Uint8Array([9]))).rejects.toBeInstanceOf(BlobExistsError);
    expect(await b.get('v/abc')).toEqual(new Uint8Array([1, 2, 3]));
    expect(await b.list('v')).toEqual(['v/abc', 'v/abd']);
    await b.delete('v/abc');
    expect(await b.get('v/abc')).toBeNull();
    expect(fs.readdirSync(path.join(dir, 'files')).filter((n) => n.startsWith('.tmp-'))).toEqual([]);
  });

  it('lists by whole path segments, as an R2 adapter must (review M11-05)', async () => {
    const b = new FileBlobs(path.join(dir, 'files'));
    await b.put('v/abc', new Uint8Array([1]));
    await b.put('vx/abc', new Uint8Array([2]));
    expect(await b.list('v')).toEqual(['v/abc']);
    expect(await b.list('v/ab')).toEqual([]);
    expect(await b.list('v/abc')).toEqual([]);
  });

  it('repairs a damaged object given its digest, accepts a retried write, and refuses damage on read (review M11-06)', async () => {
    const root = path.join(dir, 'files');
    const b = new FileBlobs(root);
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const sha256 = digest(bytes);
    const key = `v/${sha256}`;
    // As if power was lost after the link: the object is cut short.
    fs.mkdirSync(path.join(root, 'v'), { recursive: true });
    fs.writeFileSync(path.join(root, 'v', sha256), new Uint8Array([1, 2]));
    await expect(b.get(key, { sha256 })).rejects.toBeInstanceOf(BlobCorruptError);
    await expect(b.put(key, bytes)).rejects.toBeInstanceOf(BlobExistsError);
    expect(await b.put(key, bytes, { sha256 })).toEqual({ size: 4 });
    expect(await b.get(key, { sha256 })).toEqual(bytes);
    // The same write again is a retry, not an error; different bytes under the digest are refused.
    expect(await b.put(key, bytes, { sha256 })).toEqual({ size: 4 });
    await expect(b.put(key, new Uint8Array([9]), { sha256 })).rejects.toBeInstanceOf(BlobCorruptError);
    expect(await b.get(key)).toEqual(bytes);
    expect(fs.readdirSync(root).filter((n) => n.startsWith('.tmp-'))).toEqual([]);
  });

  it('accepts a digest only with the key it addresses, so a healthy object is never replaced (review M12-05)', async () => {
    const b = new FileBlobs(path.join(dir, 'files'));
    const b1 = new Uint8Array([1, 1, 1]);
    const b2 = new Uint8Array([2, 2, 2]);
    await b.put('v/abc', b1);
    // Different bytes with their own digest, on a key that is not that digest: refused, the object unchanged.
    await expect(b.put('v/abc', b2, { sha256: digest(b2) })).rejects.toBeInstanceOf(BlobKeyError);
    await b.put(`v/${digest(b1)}`, b1, { sha256: digest(b1) });
    await expect(b.put(`v/${digest(b1)}`, b2, { sha256: digest(b2) })).rejects.toBeInstanceOf(BlobKeyError);
    await expect(b.put(`v/${digest(b1)}`, b1, { sha256: 'not-a-digest' })).rejects.toBeInstanceOf(BlobKeyError);
    expect(await b.get('v/abc')).toEqual(b1);
    expect(await b.get(`v/${digest(b1)}`, { sha256: digest(b1) })).toEqual(b1);
  });

  it('refuses bytes that do not match their digest on a new key, and writes nothing (review M13-01)', async () => {
    const root = path.join(dir, 'files');
    const b = new FileBlobs(root);
    const b1 = new Uint8Array([1, 2, 3]);
    const key = `v/${digest(b1)}`;
    await expect(b.put(key, new Uint8Array([1, 2]), { sha256: digest(b1) })).rejects.toBeInstanceOf(BlobCorruptError);
    expect(await b.get(key)).toBeNull();
    expect(await b.list('v')).toEqual([]);
    expect(fs.readdirSync(root).filter((n) => n.startsWith('.tmp-'))).toEqual([]);
    // The right bytes are then stored.
    expect(await b.put(key, b1, { sha256: digest(b1) })).toEqual({ size: 3 });
  });

  it('removes temporary files left by a crash, spares a running server’s, and leaves none when a write fails (reviews M11-06, M12-11)', async () => {
    const root = path.join(dir, 'files');
    fs.mkdirSync(root, { recursive: true });
    const old = path.join(root, '.tmp-left-by-a-crash');
    fs.writeFileSync(old, 'partial');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(old, twoHoursAgo, twoHoursAgo);
    fs.writeFileSync(path.join(root, '.tmp-another-server-writing'), 'in flight');
    const b = new FileBlobs(root);
    expect(fs.readdirSync(root).filter((n) => n.startsWith('.tmp-'))).toEqual(['.tmp-another-server-writing']);
    fs.rmSync(path.join(root, '.tmp-another-server-writing'));
    // A key whose folder is a file: the link fails after the temporary file was written.
    fs.writeFileSync(path.join(root, 'blocked'), 'a file, not a folder');
    await expect(b.put('blocked/x', new Uint8Array([1]))).rejects.toThrow();
    expect(fs.readdirSync(root).filter((n) => n.startsWith('.tmp-'))).toEqual([]);
  });

  it('refuses writes to a key already stored (checked before writing)', async () => {
    const b = new FileBlobs(path.join(dir, 'files'));
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => b.put('v/race', new Uint8Array([i]))));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected').every((r) => (r as PromiseRejectedResult).reason instanceof BlobExistsError)).toBe(true);
  });

  it('a key that appears between the write and the link keeps the first object: the link fails with EEXIST (review M12-10)', async () => {
    const root = path.join(dir, 'files');
    const first = new Uint8Array([7, 7]);
    const sha = digest(first);
    let reached = 0;
    // Another writer stores the object while this one is between its temporary file and the link.
    const b = new FileBlobs(root, { beforeLink: (target) => { reached++; fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, first); } });
    await expect(b.put('v/race', new Uint8Array([9]))).rejects.toBeInstanceOf(BlobExistsError);
    expect(fs.readFileSync(path.join(root, 'v', 'race'))).toEqual(Buffer.from(first));
    // With a digest, the same bytes appearing meanwhile are a retry and succeed.
    expect(await b.put(`v/${sha}`, first, { sha256: sha })).toEqual({ size: 2 });
    expect(reached).toBe(2);
    expect(fs.readdirSync(root).filter((n) => n.startsWith('.tmp-'))).toEqual([]);
  });

  it('refuses any key that could leave its folder', async () => {
    const b = new FileBlobs(path.join(dir, 'files'));
    for (const key of ['../x', 'v/../../x', '/etc/passwd', 'C:\\x', 'v\\x', '', 'V/upper', '.hidden', 'a/b/c/d/e', 'x'.repeat(65), 'v/', 'v//x']) {
      await expect(b.put(key, new Uint8Array([1])), key).rejects.toBeInstanceOf(BlobKeyError);
      await expect(b.get(key), key).rejects.toBeInstanceOf(BlobKeyError);
    }
    expect(fs.existsSync(path.join(dir, 'x'))).toBe(false);
  });
});

describe('signing key (B-07)', () => {
  const statement: RevocationStatement = { v: 1, kind: 'device-revoked', workspaceId: 'ws', memberId: 'm', deviceId: 'd', epoch: 3, removedProjectIds: [], issuedAt: '2026-12-18T10:00:00Z' };

  it('signs revocation statements that verify only with its own key and only unchanged', async () => {
    const { keys } = await generateKeys();
    const other = (await generateKeys()).keys;
    const sig = await keys.sign(statementText(statement));
    expect(await verify(keys.publicKey, statementText(statement), sig)).toBe(true);
    expect(await verify(keys.publicKey, statementText({ ...statement, epoch: 4 }), sig)).toBe(false);
    expect(await verify(other.publicKey, statementText(statement), sig)).toBe(false);
    expect(await verify(keys.publicKey, statementText(statement), 'not base64!')).toBe(false);
    expect(await verify('short', statementText(statement), sig)).toBe(false);
  });

  it('is created once in its own file and kept across restarts, outside the record database (review M11-07)', async () => {
    const file = path.join(dir, 'data', 'server-key.json');
    const [a, b] = await Promise.all([loadOrCreateKeyFile(file), loadOrCreateKeyFile(file)]);
    expect(b.publicKey).toBe(a.publicKey);
    expect((await loadOrCreateKeyFile(file)).publicKey).toBe(a.publicKey);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(file)).filter((n) => n.startsWith('.tmp-'))).toEqual([]);
    // A file others may read is refused where the system has modes (review M12-11).
    if (process.platform !== 'win32') {
      fs.chmodSync(file, 0o644);
      await expect(loadOrCreateKeyFile(file)).rejects.toThrow(/others may read it/);
      fs.chmodSync(file, 0o600);
    }
    fs.writeFileSync(file, '{not json');
    await expect(loadOrCreateKeyFile(file)).rejects.toThrow(/could not be read/);
    // An empty file (as a crash during an older, unflushed write could leave) is refused, not overwritten.
    fs.writeFileSync(file, '');
    await expect(loadOrCreateKeyFile(file)).rejects.toThrow(/could not be read/);
  });

  it('removes a temporary key file a crash left, and keeps one a server starting now is writing (review M13-08)', async () => {
    const folder = path.join(dir, 'data');
    fs.mkdirSync(folder, { recursive: true });
    const old = path.join(folder, '.tmp-key-crashed');
    const fresh = path.join(folder, '.tmp-key-starting');
    fs.writeFileSync(old, 'a private key');
    fs.writeFileSync(fresh, 'another');
    const now = Date.now();
    fs.utimesSync(old, new Date(now - STALE_KEY_TMP_MS - 60_000), new Date(now - STALE_KEY_TMP_MS - 60_000));
    await loadOrCreateKeyFile(path.join(folder, 'server-key.json'), now);
    expect(fs.readdirSync(folder).sort()).toEqual(['.tmp-key-starting', 'server-key.json']);
  });

  it('two server processes starting at once on one new folder both start, with the same key (review M12-10, M12-11)', async () => {
    const file = path.join(dir, 'data2', 'server-key.json');
    // The key file module as the server bundle carries it, started in separate Node processes.
    const bundle = path.join(dir, 'keyfile.mjs');
    await build({ input: path.resolve(__dirname, 'node', 'keyFile.ts'), platform: 'node', external: [/^node:/], logLevel: 'silent', output: { file: bundle, format: 'esm' } });
    const script = `import(${JSON.stringify(pathToFileURL(bundle).href)}).then(async (m) => { const k = await m.loadOrCreateKeyFile(process.argv[1]); process.stdout.write(k.publicKey); })`;
    const run = () => new Promise<string>((resolve, reject) => {
      execFile(process.execPath, ['--input-type=module', '-e', script, file], (err, out, errOut) => (err ? reject(new Error(errOut || err.message)) : resolve(out)));
    });
    const keys = await Promise.all([run(), run(), run(), run()]);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(/^[A-Za-z0-9_-]{43}$/);
  }, 60_000);

  it('refuses a key whose public part does not belong to its private part (review M11-07)', async () => {
    const one = await generateKeys();
    const two = await generateKeys();
    // Node's WebCrypto already refuses it on import; the probe in keysFromJwk covers a platform that does not.
    await expect(keysFromJwk({ ...one.privateJwk, x: two.privateJwk.x })).rejects.toThrow(/does not match|Invalid keyData/);
    expect((await keysFromJwk(one.privateJwk)).publicKey).toBe(one.keys.publicKey);
  });
});

describe('application', () => {
  it('answers health and its public key, uncached, and a JSON 404 elsewhere', async () => {
    const { app, env } = await openServer({ db: db(), blobs: new FileBlobs(path.join(dir, 'files')), keys: testKeys });
    const health = await app.request('/v1/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, api: 1, schema: SCHEMA_VERSION });
    expect(health.headers.get('cache-control')).toBe('no-store');
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('access-control-allow-origin')).toBeNull();
    expect(await (await app.request('/v1/server-key')).json()).toEqual({ alg: 'Ed25519', key: env.keys.publicKey });
    const missing = await app.request('/v1/nothing');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 'not-found' });
  });

  it('answers a failing route with a generic 500 and its headers, and logs the error’s kind only (review M11-11)', async () => {
    const lines: string[] = [];
    const broken: ServerKeys = { get publicKey(): string { throw new TypeError('secret detail in the message'); }, sign: testKeys.sign };
    const { app } = await openServer({ db: db(), blobs: new FileBlobs(path.join(dir, 'files')), keys: broken, log: (l) => lines.push(l) });
    const res = await app.request('/v1/server-key');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ code: 'server-error', message: SERVER_ERROR_MESSAGE });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(lines).toEqual(['error GET /v1/server-key: TypeError']);
    // A route with a parameter logs its pattern, never the value sent (review M12-12).
    const { app: withParam } = await openServer({ db: db(), blobs: new FileBlobs(path.join(dir, 'files2')), keys: testKeys, log: (l) => lines.push(l) });
    withParam.get('/v1/invitations/:token', () => { throw new RangeError('x'); });
    expect((await withParam.request('/v1/invitations/SECRET-INVITATION')).status).toBe(500);
    expect(lines[1]).toBe('error GET /v1/invitations/:token: RangeError');
    expect(lines.join('\n')).not.toContain('SECRET');
  });

  it('refuses request bodies over the limit before any route reads them', async () => {
    const { app } = await openServer({ db: db(), blobs: new FileBlobs(path.join(dir, 'files')), keys: testKeys });
    const res = await app.request('/v1/health', { method: 'POST', body: 'x'.repeat(JSON_BODY_LIMIT + 1), headers: { 'content-type': 'application/json' } });
    expect(res.status).toBe(413);
    expect(res.headers.get('cache-control')).toBe('no-store');
    // Under the limit, the same request reaches routing (no POST route there yet).
    expect((await app.request('/v1/health', { method: 'POST', body: 'x'.repeat(10), headers: { 'content-type': 'application/json' } })).status).toBe(404);
  });
});
