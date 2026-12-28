import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PreparedServers, ServerFolderError, folderProblem, isServerOrigin, renameSoon } from './serverFolder';

// The administrator's wizard (ADR 0052 §4, §5): the folders it writes, those it refuses, and the creator's code it
// keeps. The server's own code loads what it writes in packages/server (serverFolder.test.ts there).

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const cloudflareFiles = path.resolve(here, '..', '..', '..', 'server', 'cloudflare');

let root: string;
let files: string;
let dataDir: string;
let place: string;
let vault: Map<string, string>;
let chosen: Array<string | null>;
let asked: string[];

function preps(o: { files?: string | null; home?: string } = {}): PreparedServers {
  return new PreparedServers(
    { get: async (k) => vault.get(k) ?? null, set: async (k, v) => { vault.set(k, v); } },
    { files: o.files === undefined ? files : o.files, dataDir, appVersion: '1.0.0-test', home: o.home ?? os.homedir(), chooseFolder: async (purpose) => { asked.push(purpose); return chosen.shift() ?? null; } },
  );
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-prep-'));
  files = path.join(root, 'installation', 'server');
  fs.mkdirSync(path.join(files, 'cloudflare'), { recursive: true });
  fs.writeFileSync(path.join(files, 'worker.mjs'), 'export default {}; // worker v1\n');
  fs.writeFileSync(path.join(files, 'server.mjs'), '// server v1\n');
  fs.writeFileSync(path.join(files, 'THIRD_PARTY_NOTICES.txt'), 'notices\n');
  for (const f of ['deploy.mjs', 'package.json', 'package-lock.json', 'README.txt']) fs.copyFileSync(path.join(cloudflareFiles, f), path.join(files, 'cloudflare', f));
  dataDir = path.join(root, 'library');
  fs.mkdirSync(dataDir);
  place = path.join(root, 'servers');
  fs.mkdirSync(place);
  vault = new Map();
  chosen = [];
  asked = [];
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const listed = (dir: string) => fs.readdirSync(dir).sort();

describe('a folder for Cloudflare', () => {
  it('holds the server, the constant script, the settings, the keys and only the hash of the creator’s code', async () => {
    chosen = [place];
    const s = await preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 });
    expect(asked).toEqual(['server']);
    const dir = path.join(place, 'reading-group');
    expect(s).toMatchObject({ kind: 'cloudflare', name: 'reading-group', folder: dir, creatorCode: true });
    expect(listed(place)).toEqual(['reading-group']);
    expect(listed(dir)).toEqual(['.gitignore', 'README.txt', 'creator-code.sha256', 'deploy.mjs', 'operator.token', 'package-lock.json', 'package.json', 'server', 'server-key.json', 'settings.json']);
    expect(listed(path.join(dir, 'server'))).toEqual(['THIRD_PARTY_NOTICES.txt', 'VERSION.txt', 'worker.mjs']);
    expect(fs.readFileSync(path.join(dir, 'server', 'VERSION.txt'), 'utf8')).toContain('ResearchBase 1.0.0-test');
    const settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    // The version of wrangler is the package.json's alone, which an upgrade replaces (R4-3-05).
    const wrangler = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).dependencies.wrangler;
    expect(settings).toEqual({ format: 'researchbase-cloudflare/1', name: 'reading-group', storageQuotaBytes: 9_000_000_000, compatibilityDate: '2026-12-01', signIn: 'key' });
    expect(wrangler).toMatch(/^\d+\.\d+\.\d+$/);
    const jwk = JSON.parse(fs.readFileSync(path.join(dir, 'server-key.json'), 'utf8'));
    expect(jwk).toMatchObject({ kty: 'OKP', crv: 'Ed25519' });
    expect(jwk.d).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(fs.readFileSync(path.join(dir, 'operator.token'), 'utf8').trim()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The code itself is in the vault only; the folder holds its SHA-256.
    const kept = JSON.parse(vault.get('server-preps')!) as Array<{ code: string }>;
    expect(kept).toHaveLength(1);
    expect(kept[0]!.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(fs.readFileSync(path.join(dir, 'creator-code.sha256'), 'utf8').trim()).toBe(createHash('sha256').update(kept[0]!.code).digest('hex'));
    for (const f of fs.readdirSync(dir).filter((f) => f !== 'server')) expect(fs.readFileSync(path.join(dir, f), 'utf8')).not.toContain(kept[0]!.code);
    // Nothing the person sees carries the code.
    expect(JSON.stringify(await preps().list())).not.toContain(kept[0]!.code);
    if (process.platform !== 'win32') for (const f of ['server-key.json', 'operator.token']) expect(fs.statSync(path.join(dir, f)).mode & 0o077).toBe(0);
  });

  it('two prepared servers have different keys, tokens and codes', async () => {
    chosen = [place, place];
    await preps().prepare({ kind: 'cloudflare', name: 'first-group', storageGb: 9 });
    await preps().prepare({ kind: 'cloudflare', name: 'second-group', storageGb: 9 });
    const read = (n: string, f: string) => fs.readFileSync(path.join(place, n, f), 'utf8');
    for (const f of ['server-key.json', 'operator.token', 'creator-code.sha256']) expect(read('first-group', f)).not.toBe(read('second-group', f));
    expect((await preps().list()).map((s) => s.name)).toEqual(['first-group', 'second-group']);
  });

  it('a dialog that was closed writes nothing and keeps nothing', async () => {
    chosen = [null];
    expect(await preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 })).toBeNull();
    expect(listed(place)).toEqual([]);
    expect(vault.size).toBe(0);
  });

  it('a failure while writing leaves no folder, no part of one and no code', async () => {
    // A file that cannot be copied, half-way through the folder.
    fs.rmSync(path.join(files, 'cloudflare', 'README.txt'));
    fs.mkdirSync(path.join(files, 'cloudflare', 'README.txt'));
    chosen = [place];
    await expect(preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 })).rejects.toThrow(/could not be written.*Choose a folder you may write to/);
    expect(listed(place)).toEqual([]);
    expect(vault.size).toBe(0);
  });

  it('an installation without the server’s files is told before any dialog', async () => {
    fs.rmSync(path.join(files, 'worker.mjs'));
    chosen = [place];
    await expect(preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 })).rejects.toThrow(/Install ResearchBase again/);
    await expect(preps({ files: null }).prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 })).rejects.toThrow(/Install ResearchBase again/);
    expect(asked).toEqual([]);
  });
});

describe('what the wizard refuses', () => {
  it('names and limits outside the pattern, before any dialog', async () => {
    for (const name of ['ab', 'Reading', '1group', 'a&b', 'a b', 'a"b', 'reading_group', `a${'b'.repeat(41)}`, '-group']) {
      await expect(preps().prepare({ kind: 'cloudflare', name, storageGb: 9 }), name).rejects.toThrow(/3 to 41 lower-case letters/);
    }
    for (const gb of [0, -1, 1.5, 10_001]) await expect(preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: gb })).rejects.toThrow(/whole number of gigabytes/);
    await expect(preps().prepare({ kind: 'self-hosted', name: 'reading-group', storageGb: 9 })).rejects.toThrow(/address members will use/);
    for (const origin of ['http://rb.example.org', 'https://rb.example.org/path', 'https://user@rb.example.org', 'https://localhost', 'rb.example.org']) {
      await expect(preps().prepare({ kind: 'self-hosted', name: 'reading-group', storageGb: 9, origin }), origin).rejects.toThrow(/address members will use/);
    }
    expect(asked).toEqual([]);
  });

  it('a synchronised folder, the library’s folder, a Git working copy and a folder that holds a server', async () => {
    const cases: Array<[string, RegExp]> = [];
    for (const sync of ['OneDrive', 'OneDrive - Example', 'Dropbox', 'Google Drive', 'iCloudDrive', 'Box']) {
      const d = path.join(root, sync, 'servers');
      fs.mkdirSync(d, { recursive: true });
      cases.push([d, /synchronised with a cloud service/]);
    }
    const inside = path.join(dataDir, 'sub');
    fs.mkdirSync(inside);
    cases.push([dataDir, /folder of your library/], [inside, /folder of your library, or a folder in it/], [root, /ResearchBase’s own folder, which holds your library/]);
    const repo = path.join(root, 'repo', 'deep');
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(path.join(root, 'repo', '.git'));
    cases.push([repo, /Git working copy/]);
    const held = path.join(root, 'held');
    fs.mkdirSync(held);
    fs.writeFileSync(path.join(held, 'server-key.json'), '{}');
    cases.push([held, /already holds a server.*Upgrade a server I prepared/]);
    for (const [d, why] of cases) {
      chosen = [d];
      await expect(preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 }), d).rejects.toThrow(why);
    }
    expect(vault.size).toBe(0);
    expect(fs.existsSync(path.join(held, 'reading-group'))).toBe(false);
  });

  it('a home folder kept in Git as a whole is not a working copy to refuse; the folder ignores itself', async () => {
    fs.mkdirSync(path.join(root, '.git'));
    chosen = [place];
    await preps({ home: root }).prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 });
    expect(fs.readFileSync(path.join(place, 'reading-group', '.gitignore'), 'utf8')).toMatch(/\n\*\n$/);
    // The same .git under another home is a working copy.
    chosen = [place];
    await expect(preps({ home: path.join(root, 'elsewhere') }).prepare({ kind: 'cloudflare', name: 'second-group', storageGb: 9 })).rejects.toThrow(/Git working copy/);
  });

  it('a folder of that name there already', async () => {
    fs.mkdirSync(path.join(place, 'reading-group'));
    fs.writeFileSync(path.join(place, 'reading-group', 'mine.txt'), 'the person’s own');
    chosen = [place];
    await expect(preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 })).rejects.toThrow(/already a folder named reading-group/);
    expect(listed(path.join(place, 'reading-group'))).toEqual(['mine.txt']);
  });

  it('a name this computer already prepared for Cloudflare, in any place: refused before the dialog (review R4-3-01)', async () => {
    const other = path.join(root, 'elsewhere');
    fs.mkdirSync(other);
    chosen = [place];
    await preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 });
    chosen = [other];
    await expect(preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 })).rejects.toThrow(/already prepared a server named reading-group for Cloudflare, in .*shuts its members out\. .*or choose Forget reading-group above\.$/);
    expect(asked).toEqual(['server']);
    expect(listed(other)).toEqual([]);
    // Once the group was created and the code forgotten, still refused: the server is at Cloudflare under that name.
    const [first] = await preps().list();
    await preps().used(first!.id, 'https://reading-group.example.workers.dev');
    await expect(preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 })).rejects.toThrow(/already prepared/);
    // Its folder deleted, the group made: a new folder of that name may be prepared, to adopt the server with
    // (review R4-3b-01); deploy.mjs's question at Cloudflare still stops one that would replace its key.
    const kept = path.join(root, 'kept-aside');
    fs.renameSync(first!.folder, kept);
    const adopting = path.join(root, 'adopting');
    fs.mkdirSync(adopting);
    chosen = [adopting];
    const again = await preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 });
    expect(again).not.toBeNull();
    expect(again!.folder).toBe(path.join(adopting, 'reading-group'));
    // While the new folder is there, a third is refused again.
    chosen = [other];
    await expect(preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 })).rejects.toThrow(/already prepared a server named reading-group for Cloudflare, in .*adopting/);
    await preps().forget(again!.id);
    fs.renameSync(kept, first!.folder);
    // A server for a group's own computer of that name is another thing, and so is a forgotten one.
    chosen = [other];
    expect(await preps().prepare({ kind: 'self-hosted', name: 'reading-group', storageGb: 9, origin: 'https://rb.example.org' })).not.toBeNull();
    await preps().forget(first!.id);
    chosen = [path.join(root, 'third')];
    fs.mkdirSync(chosen[0]!);
    expect(await preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 })).not.toBeNull();
  });
});

describe('a folder for a computer of the group', () => {
  it('holds the server, server.env with the hash of the creator’s code, and no key', async () => {
    chosen = [place];
    await preps().prepare({ kind: 'self-hosted', name: 'reading-group', storageGb: 20, origin: 'https://RB.example.org' });
    const dir = path.join(place, 'reading-group');
    expect(listed(dir)).toEqual(['.gitignore', 'README.txt', 'server', 'server.env']);
    expect(listed(path.join(dir, 'server'))).toEqual(['THIRD_PARTY_NOTICES.txt', 'VERSION.txt', 'server.mjs']);
    const env = fs.readFileSync(path.join(dir, 'server.env'), 'utf8');
    const code = (JSON.parse(vault.get('server-preps')!) as Array<{ code: string }>)[0]!.code;
    expect(env).toContain('RB_SERVER_PUBLIC_ORIGIN=https://rb.example.org\n');
    expect(env).toContain('RB_SIGN_IN=key\n');
    expect(env).toContain(`RB_CREATOR_CODE=${createHash('sha256').update(code).digest('hex')}\n`);
    expect(env).toContain('RB_STORAGE_QUOTA_BYTES=20000000000\n');
    expect(env).not.toContain(code);
    expect(fs.readFileSync(path.join(dir, 'README.txt'), 'utf8')).toContain('node --env-file=server.env server/server.mjs');
  });
});

describe('an upgrade', () => {
  it('gives a prepared folder the new server and script, and keeps every key and setting byte for byte', async () => {
    chosen = [place];
    await preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 });
    const dir = path.join(place, 'reading-group');
    fs.writeFileSync(path.join(dir, 'deploy-state.json'), '{"databaseId":"x"}\n');
    const kept = ['server-key.json', 'operator.token', 'creator-code.sha256', 'settings.json', 'deploy-state.json'].map((f) => [f, fs.readFileSync(path.join(dir, f))] as const);
    fs.writeFileSync(path.join(files, 'worker.mjs'), 'export default {}; // worker v2\n');
    fs.appendFileSync(path.join(files, 'cloudflare', 'deploy.mjs'), '\n// v2\n');
    chosen = [dir];
    expect(await preps().upgrade()).toEqual({ folder: dir, kind: 'cloudflare', name: 'reading-group' });
    expect(asked.at(-1)).toBe('server-upgrade');
    expect(fs.readFileSync(path.join(dir, 'server', 'worker.mjs'), 'utf8')).toContain('v2');
    expect(fs.readFileSync(path.join(dir, 'deploy.mjs'), 'utf8')).toContain('// v2');
    for (const [f, bytes] of kept) expect(fs.readFileSync(path.join(dir, f)).equals(bytes), f).toBe(true);
    expect(listed(dir).filter((f) => f.startsWith('.'))).toEqual(['.gitignore']);
  });

  it('a self-hosted folder keeps server.env and gets the new server.mjs', async () => {
    chosen = [place];
    await preps().prepare({ kind: 'self-hosted', name: 'reading-group', storageGb: 9, origin: 'https://rb.example.org' });
    const dir = path.join(place, 'reading-group');
    const env = fs.readFileSync(path.join(dir, 'server.env'));
    fs.writeFileSync(path.join(files, 'server.mjs'), '// server v2\n');
    chosen = [dir];
    expect(await preps().upgrade()).toMatchObject({ kind: 'self-hosted' });
    expect(fs.readFileSync(path.join(dir, 'server', 'server.mjs'), 'utf8')).toBe('// server v2\n');
    expect(fs.readFileSync(path.join(dir, 'server.env')).equals(env)).toBe(true);
  });

  it('a file that cannot be written while upgrading is said in words, and the keys stay (review R4-3-11)', async () => {
    chosen = [place];
    const s = (await preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 }))!;
    const key = fs.readFileSync(path.join(s.folder, 'server-key.json'));
    // README.txt made a folder, so copying the new one over it fails as an open or read-only file would.
    fs.rmSync(path.join(s.folder, 'README.txt'));
    fs.mkdirSync(path.join(s.folder, 'README.txt'));
    chosen = [s.folder, s.folder];
    await expect(preps().upgrade()).rejects.toThrow(/^The folder could not be upgraded \(E[A-Z]+\): .*Its key, token and settings were not changed\.$/);
    await expect(preps().upgrade().catch((e: unknown) => e)).resolves.toBeInstanceOf(ServerFolderError);
    expect(fs.readFileSync(path.join(s.folder, 'server-key.json')).equals(key)).toBe(true);
  });

  it('refuses a folder that holds no prepared server, or settings it did not write', async () => {
    chosen = [place];
    await expect(preps().upgrade()).rejects.toThrow(/holds no server ResearchBase prepared/);
    const fake = path.join(root, 'fake');
    fs.mkdirSync(path.join(fake, 'server'), { recursive: true });
    fs.writeFileSync(path.join(fake, 'server-key.json'), '{}');
    fs.writeFileSync(path.join(fake, 'settings.json'), '{"format":"other"}');
    chosen = [fake];
    await expect(preps().upgrade()).rejects.toThrow(/not one ResearchBase wrote/);
    expect(fs.readFileSync(path.join(fake, 'server-key.json'), 'utf8')).toBe('{}');
    chosen = [null];
    expect(await preps().upgrade()).toBeNull();
  });
});

describe('the creator’s code', () => {
  it('is given for the first group, then forgotten; the address is kept', async () => {
    chosen = [place];
    const s = (await preps().prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 }))!;
    const { code } = await preps().code(s.id);
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await preps().used(s.id, 'https://reading-group.example.workers.dev');
    expect(vault.get('server-preps')).not.toContain(code);
    expect(await preps().list()).toEqual([expect.objectContaining({ id: s.id, origin: 'https://reading-group.example.workers.dev', creatorCode: false })]);
    await expect(preps().code(s.id)).rejects.toThrow(/already used, and this computer forgot it/);
    await expect(preps().code('no-such')).rejects.toThrow(ServerFolderError);
    await preps().forget(s.id);
    expect(await preps().list()).toEqual([]);
    expect(fs.existsSync(path.join(place, 'reading-group', 'server-key.json'))).toBe(true);
  });

  it('the key to pin is read from the folder the wizard wrote, never asked of the server (ADR 0052 §1; R4-W5S2’s note for R4-3)', async () => {
    chosen = [place];
    const s = (await preps().prepare({ kind: 'cloudflare', name: 'pinned-group', storageGb: 9 }))!;
    const file = path.join(place, 'pinned-group', 'server-key.json');
    expect(await preps().pinnedKey(s.id)).toBe((JSON.parse(fs.readFileSync(file, 'utf8')) as { x: string }).x);
    // A folder moved away or changed by hand: refused, never taken from the address instead.
    fs.writeFileSync(file, '{"x":"not a key"}');
    await expect(preps().pinnedKey(s.id)).rejects.toThrow(/is not one ResearchBase wrote/);
    fs.rmSync(file);
    await expect(preps().pinnedKey(s.id)).rejects.toThrow(/no longer in .*Put the folder back/);
    // A server for a group's own computer makes its key at its first start: pinned once it ran here, else none.
    chosen = [place];
    const own = (await preps().prepare({ kind: 'self-hosted', name: 'own-group', storageGb: 9, origin: 'https://rb.example.org' }))!;
    expect(await preps().pinnedKey(own.id)).toBeNull();
    fs.mkdirSync(path.join(place, 'own-group', 'data'));
    fs.writeFileSync(path.join(place, 'own-group', 'data', 'server-key.json'), JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'k'.repeat(43), d: 'd'.repeat(43) }));
    expect(await preps().pinnedKey(own.id)).toBe('k'.repeat(43));
    await expect(preps().pinnedKey('no-such')).rejects.toThrow(ServerFolderError);
  });

  it('at most twenty are kept, as the vault holds 8 KiB; a forgotten one makes room', async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, kind: 'cloudflare', name: `group-${String(i).padStart(2, '0')}-name-of-forty-one-letters-x`.slice(0, 41), folder: path.join(place, `a-long-folder-name-for-group-${i}`, 'x'.repeat(60)), at: '2026-12-21T10:00:00.000Z', code: 'c'.repeat(43) }));
    vault.set('server-preps', JSON.stringify(many));
    expect(vault.get('server-preps')!.length).toBeLessThan(8_192);
    chosen = [place];
    await expect(preps().prepare({ kind: 'cloudflare', name: 'one-more', storageGb: 9 })).rejects.toThrow(/keeps 20 prepared servers at most\. Forget one/);
    expect(asked).toEqual([]);
    await preps().forget('p0');
    expect(await preps().prepare({ kind: 'cloudflare', name: 'one-more', storageGb: 9 })).not.toBeNull();
  });

  it('a damaged record in the vault reads as none', async () => {
    vault.set('server-preps', '{ damaged');
    expect(await preps().list()).toEqual([]);
  });
});

describe('isServerOrigin and folderProblem', () => {
  it('takes an https origin only', () => {
    expect(isServerOrigin('https://reading-group.abc.workers.dev')).toBe(true);
    expect(isServerOrigin(' https://rb.example.org/ ')).toBe(true);
    // A server on this computer, at the paste only, as for a trial; never another plain http address.
    expect(isServerOrigin('http://127.0.0.1:8787', true)).toBe(true);
    expect(isServerOrigin('http://127.0.0.1:8787')).toBe(false);
    expect(isServerOrigin('http://rb.example.org', true)).toBe(false);
    expect(isServerOrigin('http://127.0.0.1:8787/x', true)).toBe(false);
    for (const t of ['http://rb.example.org', 'https://rb.example.org/x', 'https://rb.example.org?x', 'https://rb.example.org#x', 'https://a:b@rb.example.org', 'not an address']) expect(isServerOrigin(t), t).toBe(false);
  });

  it('a folder beside the library, not in it, is accepted', () => {
    const home = os.homedir();
    expect(folderProblem(place, { dataDir, home })).toBeNull();
    // A folder further up than ResearchBase's own, such as the home folder, is the person's to choose (R4-3-11).
    const deep = path.join(root, 'apps', 'ResearchBase', 'data');
    fs.mkdirSync(deep, { recursive: true });
    expect(folderProblem(path.join(root, 'apps'), { dataDir: deep, home })).toBeNull();
    expect(folderProblem(path.join(root, 'apps', 'ResearchBase'), { dataDir: deep, home })).toMatch(/ResearchBase’s own folder/);
    fs.mkdirSync(`${dataDir}-other`);
    expect(folderProblem(`${dataDir}-other`, { dataDir, home })).toBeNull();
  });
});

describe('renameSoon', () => {
  const failing = (codes: string[]) => {
    const calls: string[] = [];
    return { calls, rename: (a: string) => { calls.push(a); const code = codes.shift(); if (code) throw Object.assign(new Error(code), { code }); } };
  };

  it('waits while another program holds a file, as a virus scanner does on Windows, then renames', async () => {
    const f = failing(['EPERM', 'EBUSY', 'EACCES']);
    await renameSoon('a', 'b', f.rename);
    expect(f.calls).toHaveLength(4);
  });

  it('gives up after a few seconds, and at once on any other error', async () => {
    const held = failing(Array(20).fill('EPERM'));
    await expect(renameSoon('a', 'b', held.rename)).rejects.toThrow('EPERM');
    expect(held.calls).toHaveLength(8);
    const gone = failing(['ENOENT']);
    await expect(renameSoon('a', 'b', gone.rename)).rejects.toThrow('ENOENT');
    expect(gone.calls).toHaveLength(1);
  }, 10_000);
});
