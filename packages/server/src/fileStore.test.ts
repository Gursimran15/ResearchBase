import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeGraph, said } from '@researchbase/adapters-microsoft/testing';
import { BlobStoreError } from './blobs';
import { adminCommand, createBackupKey } from './node/admin';
import { digest, FileBlobs } from './node/fileBlobs';
import { moveFiles, openFileStore } from './node/fileStore';
import { SealedBlobs } from './node/sealedBlobs';
import { SqliteDb } from './node/sqliteDb';
import { migrate } from './schema';

// Where a server keeps its files, and moving them (REQ-MS-02, TC-MS-02, REQ-HOST-03), with a stand-in for Graph.
let dir: string;
let data: string;
let fake: FakeGraph;
let env: Record<string, string>;
let said1: string[];
const net = () => ({ send: fake.service, links: fake.link, sleep: async () => undefined });
const log = (l: string) => { said1.push(l); };
const open = (e: Record<string, string | undefined> = env) => openFileStore(data, e, log, net());
const at = (...p: string[]) => path.join(dir, ...p);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-store-'));
  data = at('data');
  fs.mkdirSync(data);
  fake = new FakeGraph();
  said1 = [];
  createBackupKey(at('files.key'));
  fs.writeFileSync(at('secret'), 'the-secret\n');
  env = {
    RB_SHAREPOINT_DRIVE: fake.drive, RB_SHAREPOINT_TENANT: '99999999-2222-3333-4444-555555555555', RB_SHAREPOINT_CLIENT_ID: '11111111-2222-3333-4444-555555555555',
    RB_SHAREPOINT_SECRET_FILE: at('secret'), RB_SHAREPOINT_KEY_FILE: at('files.key'),
  };
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

/** A database that names objects of one file and of one upload under way, as `files.ts` records them. */
const parts = [Buffer.from('first part'), Buffer.from('second part'), Buffer.from('of an upload')];
const keys = [`u/aa11/0/${digest(parts[0]!)}`, `u/aa11/1/${digest(parts[1]!)}`, `u/bb22/0/${digest(parts[2]!)}`];
async function database(): Promise<void> {
  const db = new SqliteDb(path.join(data, 'server.sqlite'));
  await migrate(db, () => new Date().toISOString());
  await db.run('PRAGMA foreign_keys = OFF');
  const row = async (table: string, known: Record<string, unknown>) => {
    const cols = await db.all<{ name: string; notnull: number; dflt_value: unknown; type: string }>(`PRAGMA table_info(${table})`);
    const used = cols.filter((c) => c.name in known || (c.notnull && c.dflt_value === null));
    await db.run(`PRAGMA ignore_check_constraints = ON`);
    await db.run(`INSERT INTO ${table} (${used.map((c) => c.name).join(', ')}) VALUES (${used.map(() => '?').join(', ')})`, used.map((c) => (known[c.name] ?? (c.type === 'INTEGER' ? 1 : 'x')) as string));
  };
  await row('file_object', { upload_id: 'aa11', part_digests: JSON.stringify(parts.slice(0, 2).map(digest)) });
  await row('file_upload', { id: 'bb22', part_digests: JSON.stringify([digest(parts[2]!)]) });
  db.close();
}
const fill = async () => { const b = new FileBlobs(path.join(data, 'files')); for (const [i, k] of keys.entries()) await b.put(k, parts[i]!, { sha256: digest(parts[i]!) }); return b; };

describe('where the files are', () => {
  it('in the data folder unless a library is set up', async () => {
    expect(await open({})).toBeInstanceOf(FileBlobs);
    expect(fake.asked).toEqual([]);
    const b = await open();
    expect(b).toBeInstanceOf(SealedBlobs);
    await b.put(keys[0]!, parts[0]!, { sha256: digest(parts[0]!) });
    expect(Buffer.from((await (await open()).get(keys[0]!))!)).toEqual(parts[0]);
    expect(fs.readdirSync(path.join(data, 'files'))).toEqual([]);
    expect(fake.signedIn!.get('client_secret')).toBe('the-secret');
    expect([...said1, fs.readFileSync(path.join(data, 'file-store.json'), 'utf8')].join()).not.toMatch(/the-secret|token-1/);
  });

  it('a start that does not fit what the server did before is refused', async () => {
    await open();
    // Without the settings every file would seem to be lost.
    await expect(open({})).rejects.toThrow('RB_SHAREPOINT_DRIVE and the settings beside it are not set');
    await expect(open({ ...env, RB_SHAREPOINT_DRIVE: 'b!other' })).rejects.toThrow('in another SharePoint library');
    createBackupKey(at('other.key'));
    await expect(open({ ...env, RB_SHAREPOINT_KEY_FILE: at('other.key') })).rejects.toThrow('did not write with this key file');
    fs.writeFileSync(path.join(data, 'file-store.json'), 'damaged');
    await expect(open()).rejects.toThrow('cannot be read');
    fs.rmSync(path.join(data, 'file-store.json'));
    await database();
    await expect(open()).rejects.toThrow('move-files to-sharepoint');
  });

  it('what is missing or wrong in the settings is said, each', async () => {
    for (const k of Object.keys(env)) await expect(open({ ...env, [k]: ' ' }), k).rejects.toThrow(k === 'RB_SHAREPOINT_SECRET_FILE' ? 'Set either RB_SHAREPOINT_SECRET_FILE' : `${k} is not set`);
    await expect(open({ ...env, RB_SHAREPOINT_CERTIFICATE_FILE: at('x') })).rejects.toThrow('Set either');
    await expect(open({ ...env, RB_SHAREPOINT_SECRET_FILE: at('none') })).rejects.toThrow('The file RB_SHAREPOINT_SECRET_FILE cannot be read.');
    await expect(open({ ...env, RB_SHAREPOINT_KEY_FILE: at('secret') })).rejects.toThrow('holds no key');
    await expect(open({ ...env, RB_SHAREPOINT_TENANT: 'common' })).rejects.toThrow('signs in to one organisation');
    await expect(open({ ...env, RB_SHAREPOINT_DRIVE: '../x' })).rejects.toThrow('not the identifier of a library');
    expect(fake.asked).toEqual([]);
    fake.tokenAnswer = () => Response.json({ error: 'invalid_client' }, { status: 401 });
    await expect(open()).rejects.toThrow('Microsoft does not accept this application');
    expect(fs.existsSync(path.join(data, 'file-store.json'))).toBe(false);
    expect(said1).toEqual(['file store: POST login.microsoftonline.com sent 401']);
  });
});

describe('moving the files', () => {
  const run = (to: string, e: Record<string, string | undefined> = env) => adminCommand(['move-files', to], { RB_SERVER_DATA: data, ...e }, net());

  it('to the library and back, each read back, the first place untouched', async () => {
    await database();
    const folder = await fill();
    expect(await run('to-sharepoint')).toContain('3 parts of files were copied and read back.');
    const b = await open();
    for (const [i, k] of keys.entries()) expect(Buffer.from((await b.get(k))!)).toEqual(parts[i]);
    expect((await folder.list('')).length).toBe(3);
    // Run again it brings what was shared meanwhile, and only that (review M44-13).
    await b.delete(keys[1]!);
    expect(await run('to-sharepoint')).toContain('1 parts of files were copied and read back.');
    expect(await run('to-sharepoint')).toContain('0 parts of files were copied');
    // Emptied, it is not taken for the place to bring them back from; but it can be filled again.
    const had = new Map(fake.files);
    fake.files.clear();
    await expect(run('to-folder')).rejects.toThrow('The library is empty');
    expect(await run('to-sharepoint')).toContain('3 parts of files were copied');
    expect(fake.files.size).toBe(had.size);
    fs.rmSync(path.join(data, 'files'), { recursive: true });
    expect(await run('to-folder')).toContain('take the RB_SHAREPOINT_ settings away');
    const back = await open({});
    for (const [i, k] of keys.entries()) expect(Buffer.from((await back.get(k))!)).toEqual(parts[i]);
    await expect(run('to-folder')).rejects.toThrow('in its data folder already');
  });

  it('a break changes nothing, and run again it goes on; what was lost before is named', async () => {
    await database();
    await fill();
    fs.writeFileSync(path.join(data, 'files', ...keys[1]!.split('/')), 'damaged');
    let left = 1;
    fake.before = (a) => (a.method === 'PUT' && left-- <= 0 ? said(507, 'quotaLimitReached') : null);
    await expect(run('to-sharepoint')).rejects.toThrow('There is no room left at Microsoft');
    expect(await open({})).toBeInstanceOf(FileBlobs);
    fake.before = () => null;
    expect(await run('to-sharepoint')).toMatch(/2 parts of files were copied(.|\n)*1 parts of files were missing or damaged already/);
    expect(await (await open()).get(keys[1]!)).toBeNull();
  });

  it('a copy that is not there afterwards, or not whole, is no copy', async () => {
    await database();
    await fill();
    for (const spoil of [(id: string) => fake.files.delete(id), (id: string) => fake.files.get(id)!.bytes.fill(0, 20)]) {
      fake.files.clear();
      fake.folders.clear();
      fake.before = (a) => {
        const put = [...fake.files.values()].find((f) => f.folder);
        if (put && a.method === 'GET') spoil(put.id);
        return null;
      };
      await expect(run('to-sharepoint')).rejects.toThrow('could not be read back. Nothing was changed');
      expect(fs.existsSync(path.join(data, 'file-store.json'))).toBe(false);
    }
  });

  it('says what it needs', async () => {
    await expect(run('to-sharepoint')).rejects.toThrow('no group server’s database');
    await database();
    await expect(run('to-sharepoint', {})).rejects.toThrow('Set RB_SHAREPOINT_DRIVE');
    await expect(run('elsewhere')).rejects.toThrow('Say to-sharepoint, to-shared-folder or to-folder.');
    await expect(adminCommand(['move-files', 'to-folder'], env, net())).rejects.toThrow('Set RB_SERVER_DATA');
    await moveFiles(data, 'sharepoint', env, log, net());
    await expect(run('to-folder', { ...env, RB_SHAREPOINT_DRIVE: 'b!other' })).rejects.toThrow('in another SharePoint library');
  });
});

it('a backup takes the files from the library, and fails rather than naming them all as missing (TC-MS-02)', async () => {
  await database();
  await fill();
  await moveFiles(data, 'sharepoint', env, log, net());
  fs.rmSync(path.join(data, 'files'), { recursive: true });
  createBackupKey(at('backup.key'));
  const run = () => adminCommand(['backup', at('backups'), '--key', at('backup.key')], { RB_SERVER_DATA: data, ...env }, net());
  expect(await run()).toMatch(/read back: .*1 file/);
  expect(await run()).not.toContain('missing or damaged');
  // The library answers when the command begins, and then no more.
  let first = true;
  fake.before = (a) => { if (!a.url.includes('download.example')) return null; if (first) { first = false; return null; } return said(503); };
  const n = fs.readdirSync(at('backups')).length;
  await expect(run()).rejects.toThrow('The server’s files cannot be read');
  expect(fs.readdirSync(at('backups'))).toHaveLength(n);
});

describe('a library that does not answer (review M44-01, M44-04, M44-05)', () => {
  it('the server starts where the library is known, refuses its files alone, and has them when it answers again', async () => {
    fake.before = () => said(503);
    // Not yet known whether it is the right one: nothing is written down and the start fails.
    await expect(open()).rejects.toBeInstanceOf(BlobStoreError);
    expect(fs.existsSync(path.join(data, 'file-store.json'))).toBe(false);
    fake.before = () => null;
    await (await open()).put(keys[0]!, parts[0]!, { sha256: digest(parts[0]!) });
    for (const trouble of [() => said(503), () => said(429, 'x', { 'retry-after': '1' }), () => said(403)]) {
      fake.before = trouble;
      const b = await open();
      for (const ask of [() => b.get(keys[0]!), () => b.list(''), () => b.delete(keys[0]!), () => b.put(keys[1]!, parts[1]!)]) await expect(ask()).rejects.toMatchObject({ why: 'unavailable' });
      fake.before = () => null;
      expect(Buffer.from((await b.get(keys[0]!))!)).toEqual(parts[0]);
    }
    expect(said1.join()).toContain('The server starts without its files');
    expect(said1.at(-1)).toContain('the library answers again');
    // Asked whether it is the right one once, not before each file.
    const b = await (fake.before = () => said(503), open());
    fake.before = () => null;
    for (let i = 0; i < 3; i++) await b.get(keys[0]!);
    expect(said1.filter((l) => l.includes('the library answers again'))).toHaveLength(4);
  });

  it('a library that answers and is another’s is refused, at the start and later', async () => {
    const b = await open();
    await b.put(keys[0]!, parts[0]!, { sha256: digest(parts[0]!) });
    createBackupKey(at('other.key'));
    const other = { ...env, RB_SHAREPOINT_KEY_FILE: at('other.key') };
    await expect(open(other)).rejects.toThrow('did not write with this key file');
    fake.before = () => said(503);
    const later = await open(other);
    fake.before = () => null;
    await expect(later.get(keys[0]!)).rejects.toMatchObject({ why: 'unavailable', message: expect.stringContaining('did not write with this key file') });
    expect(fake.files.size).toBe(2);
  });

  it('an application that is refused, or whose secret cannot be read, loses no file', async () => {
    const b = await open();
    await b.put(keys[0]!, parts[0]!, { sha256: digest(parts[0]!) });
    fake.tokenAnswer = () => Response.json({ error: 'invalid_client' }, { status: 401 });
    await expect((await open()).get(keys[0]!)).rejects.toMatchObject({ why: 'unavailable' });
    // The server runs, and its secret's file is taken away before the next renewal.
    fake.tokenAnswer = () => Response.json({ token_type: 'Bearer', access_token: fake.token, expires_in: 1 });
    const running = await open();
    fs.renameSync(at('secret'), at('secret-2'));
    await expect(running.get(keys[0]!)).rejects.toMatchObject({ why: 'unavailable', message: expect.stringContaining('RB_SHAREPOINT_SECRET_FILE cannot be read') });
  });

  it('a backup fails when the library is gone or the secret cannot be read, rather than naming files as missing', async () => {
    await database();
    await fill();
    await moveFiles(data, 'sharepoint', env, log, net());
    createBackupKey(at('backup.key'));
    const run = () => adminCommand(['backup', at('backups'), '--key', at('backup.key')], { RB_SERVER_DATA: data, ...env }, net());
    // After the first object the whole library answers 404, as one that was deleted with its site.
    let first = true;
    fake.before = (a) => { if (a.url.includes('download.example')) { first = false; return null; } return first ? null : said(404, 'itemNotFound'); };
    expect(first).toBe(true);
    await expect(run()).rejects.toThrow('The server’s files cannot be read');
    // Silent from the beginning, the command ends and does not go on as a server would.
    fake.before = () => said(503);
    said1.length = 0;
    await expect(openFileStore(data, env, log, net(), true)).rejects.toBeInstanceOf(BlobStoreError);
    expect(said1.join()).not.toContain('The server starts without');
    expect(fs.existsSync(at('backups')) ? fs.readdirSync(at('backups')) : []).toEqual([]);
  });
});

describe('the server’s files in a folder the group synchronizes (ADR 0058 §7, the hybrid)', () => {
  let shared: Record<string, string>;
  const run = (to: string, e: Record<string, string | undefined>) => adminCommand(['move-files', to], { RB_SERVER_DATA: data, ...e }, net());
  const noteSays = () => JSON.parse(fs.readFileSync(path.join(data, 'file-store.json'), 'utf8')) as unknown;
  beforeEach(() => {
    fs.mkdirSync(at('shared'));
    shared = { RB_FILES_FOLDER: at('shared'), RB_FILES_KEY_FILE: at('files.key') };
  });

  it('a new server keeps its files there, sealed; the note says where, and a start that does not fit it is refused', async () => {
    const b = await open(shared);
    expect(b).toBeInstanceOf(SealedBlobs);
    await b.put(keys[0]!, parts[0]!, { sha256: digest(parts[0]!) });
    expect(Buffer.from((await (await open(shared)).get(keys[0]!))!)).toEqual(parts[0]);
    expect(noteSays()).toEqual({ sharedFolder: path.resolve(at('shared')) });
    expect(fs.readdirSync(at('shared'), { recursive: true }).join(' ')).not.toContain(digest(parts[0]!).slice(0, 12));
    await expect(open({})).rejects.toThrow(/in the shared folder .*RB_FILES_FOLDER and RB_FILES_KEY_FILE are not set/);
    fs.mkdirSync(at('other'));
    await expect(open({ ...shared, RB_FILES_FOLDER: at('other') })).rejects.toThrow('RB_FILES_FOLDER names another folder');
    await expect(open(env)).rejects.toThrow(/in the shared folder .*but the environment names the SharePoint library/);
    await expect(open({ ...env, ...shared })).rejects.toThrow('not both');
  });

  it('refuses a folder inside the data folder, a key inside the folder, half the settings, and a folder that is not there at first', async () => {
    fs.mkdirSync(path.join(data, 'files'));
    await expect(open({ ...shared, RB_FILES_FOLDER: path.join(data, 'files') })).rejects.toThrow('apart from the server’s data folder');
    createBackupKey(at('shared', 'files.key'));
    await expect(open({ ...shared, RB_FILES_KEY_FILE: at('shared', 'files.key') })).rejects.toThrow('must not be in RB_FILES_FOLDER');
    await expect(open({ RB_FILES_FOLDER: at('shared') })).rejects.toThrow('RB_FILES_KEY_FILE is not set');
    await expect(open({ RB_FILES_KEY_FILE: at('files.key') })).rejects.toThrow('RB_FILES_FOLDER is not set');
    await expect(open({ ...shared, RB_FILES_FOLDER: at('missing') })).rejects.toThrow('cannot be reached');
    expect(fs.existsSync(at('missing'))).toBe(false);
    expect(fs.existsSync(path.join(data, 'file-store.json'))).toBe(false);
  });

  it('a folder that is away at a later start: the server starts, refuses its files alone, and has them when it is back', async () => {
    const b = await open(shared);
    await b.put(keys[0]!, parts[0]!, { sha256: digest(parts[0]!) });
    fs.renameSync(at('shared'), at('shared-away'));
    const later = await open(shared);
    expect(said1.join()).toContain('The server starts without its files');
    await expect(later.get(keys[0]!)).rejects.toMatchObject({ why: 'unavailable' });
    expect(fs.existsSync(at('shared'))).toBe(false);
    fs.renameSync(at('shared-away'), at('shared'));
    expect(Buffer.from((await later.get(keys[0]!))!)).toEqual(parts[0]);
    // Said as a shared folder, not as a library (R5-4b-15).
    expect(said1.at(-1)).toBe('the file store: the shared folder answers again');
  });

  it('the folder in the note is the same folder written otherwise: with other case on Windows, and with a trailing separator (R5-4b-16)', async () => {
    await open(shared);
    const other = process.platform === 'win32' ? at('shared').toUpperCase() : at('shared');
    await expect(open({ ...shared, RB_FILES_FOLDER: `${other}${path.sep}` })).resolves.toBeDefined();
  });

  it('move-files to-folder without settings names the settings of the place the note names (R5-4b-15)', async () => {
    await database();
    await fill();
    expect(await run('to-shared-folder', shared)).toContain('3 parts of files were copied and read back.');
    await expect(run('to-folder', {})).rejects.toThrow('Set RB_FILES_FOLDER and RB_FILES_KEY_FILE.');
  });

  it('files move there and back with move-files, each read back; the other command is named', async () => {
    await database();
    await fill();
    await expect(run('to-sharepoint', shared)).rejects.toThrow('use “move-files to-shared-folder”');
    await expect(open(shared)).rejects.toThrow('Copy them to the shared folder first, with “move-files to-shared-folder”');
    expect(await run('to-shared-folder', shared)).toContain('3 parts of files were copied and read back.');
    const b = await open(shared);
    for (const [i, k] of keys.entries()) expect(Buffer.from((await b.get(k))!)).toEqual(parts[i]);
    fs.rmSync(path.join(data, 'files'), { recursive: true });
    expect(await run('to-folder', shared)).toContain('take the RB_FILES_ settings away');
    expect(fs.existsSync(path.join(data, 'file-store.json'))).toBe(false);
    const back = await open({});
    for (const [i, k] of keys.entries()) expect(Buffer.from((await back.get(k))!)).toEqual(parts[i]);
  });
});
