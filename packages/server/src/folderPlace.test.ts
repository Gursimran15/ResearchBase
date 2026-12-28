import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PlaceError } from '@researchbase/core/service/backupPlace';
import { BlobCorruptError, BlobStoreError } from './blobs';
import { digest } from './node/fileBlobs';
import { FolderObjectPlace, folderProblem, LONGEST_BELOW, LONGEST_PATH } from './node/folderPlace';
import { SealedBlobs } from './node/sealedBlobs';

// A group server's files in a folder a provider's application synchronizes (ADR 0058 §7, review R5-4a-10). Real
// providers are not tried here (acceptance E-7): what they put in a folder and how their placeholders fail are imitated.
let dir: string;
let root: string;
const KEY = new Uint8Array(32).fill(7);
const blobs = (at = root) => new SealedBlobs(new FolderObjectPlace(at), KEY, 'base32');
const one = Buffer.from('the first part of a paper');
const partKey = (index = 0, b: Uint8Array = one) => `u/${'ab'.repeat(16)}/${index}/${digest(b)}`;
/** Every file below the folder, as paths relative to it. */
const files = (at = root): string[] => fs.readdirSync(at, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(at, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-shared-'));
  root = path.join(dir, 'shared');
  fs.mkdirSync(root);
});
/** Replaces the writes of every file opened, with the real write at hand. */
type Write = (buffer: Uint8Array, offset: number, length: number) => Promise<{ bytesWritten: number; buffer: Uint8Array }>;
function writes(f: (real: Write, buffer: Uint8Array, offset: number, length: number) => unknown) {
  const open = fsp.open;
  vi.spyOn(fsp, 'open').mockImplementation((async (...a: Parameters<typeof fsp.open>) => {
    const h = await open(...a);
    const own = h.write.bind(h) as unknown as Write;
    const real: Write = (buffer, offset, length) => own(buffer, offset, length);
    return Object.assign(h, { write: async (buffer: Uint8Array, offset: number, length: number) => f(real, buffer, offset, length) });
  }) as typeof fsp.open);
}
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });

describe('a server’s files in a shared folder', () => {
  it('writes sealed objects under short lowercase names, and nothing else stays behind', async () => {
    const b = blobs();
    expect(await b.check(true)).toBeNull();
    await b.put(partKey(), one, { sha256: digest(one) });
    const written = files();
    expect(written).toHaveLength(2);
    for (const f of written) expect(f).toMatch(/^(?:u\.[0-9a-f]{32}\/)?[a-z2-7]+\.rbo$/);
    expect(written.join(' ')).not.toContain(digest(one).slice(0, 16));
    expect(fs.readFileSync(path.join(root, written.find((f) => f.startsWith('u.'))!)).includes('first part')).toBe(false);
    expect(await b.get(partKey(), { sha256: digest(one) })).toEqual(new Uint8Array(one));
  });

  it('the longest name it writes is the length the set-up allows for', async () => {
    const b = blobs();
    await b.put(partKey(999_999), one, { sha256: digest(one) });
    const longest = Math.max(...files().map((f) => f.length));
    expect(longest).toBe(LONGEST_BELOW);
    const fits = path.join(path.parse(dir).root, 'x'.repeat(LONGEST_PATH - 1 - LONGEST_BELOW - path.parse(dir).root.length));
    const data = path.join(dir, 'data');
    expect(folderProblem(fits, data, path.join(dir, 'files.key'), false)).toBeNull();
    expect(folderProblem(`${fits}y`, data, path.join(dir, 'files.key'), false)).toMatch(/too long a path .* at most 79 characters/);
  });

  it('takes a folder that holds only what providers and systems put there, and lists none of it', async () => {
    for (const f of ['desktop.ini', '.DS_Store', 'Thumbs.db', 'x (1).rbo', 'abc-DESKTOP-PC.rbo', '~$note.docx', '.tmp.drivedownload', 'Icon\r'.replace('\r', '')]) fs.writeFileSync(path.join(root, f), 'x');
    fs.mkdirSync(path.join(root, '.dropbox.cache'));
    const b = blobs();
    expect(await b.check(true)).toBeNull();
    await b.put(partKey(), one, { sha256: digest(one) });
    expect(await b.list('')).toEqual([partKey()]);
  });

  it('refuses a folder that holds the group’s other files', async () => {
    fs.writeFileSync(path.join(root, 'minutes.txt'), 'the minutes of the last meeting');
    expect(await blobs().check(true)).toBe('The shared folder holds something that this server did not write with this key file. Use the key file of these files, or an empty shared folder.');
  });

  it('a conflict copy a provider makes of one of its objects is not read as the object', async () => {
    const b = blobs();
    await b.put(partKey(), one, { sha256: digest(one) });
    const [folder] = fs.readdirSync(root).filter((f) => f.startsWith('u.'));
    const [name] = fs.readdirSync(path.join(root, folder!));
    for (const copy of [name!.replace('.rbo', ' (1).rbo'), name!.replace('.rbo', '-LAPTOP.rbo')]) fs.copyFileSync(path.join(root, folder!, name!), path.join(root, folder!, copy));
    expect(await b.list('u')).toEqual([partKey()]);
  });

  it('a file under its own name with other bytes (an upload cut short) is refused, and repaired by the same bytes', async () => {
    const b = blobs();
    await b.put(partKey(), one, { sha256: digest(one) });
    const at = path.join(root, files().find((f) => f.startsWith('u.'))!);
    fs.writeFileSync(at, '');
    await expect(b.get(partKey(), { sha256: digest(one) })).rejects.toBeInstanceOf(BlobCorruptError);
    await b.put(partKey(), one, { sha256: digest(one) });
    expect(await b.get(partKey(), { sha256: digest(one) })).toEqual(new Uint8Array(one));
  });

  it('a folder that is away is said as unavailable, never as files missing, and is not made again', async () => {
    const b = blobs();
    await b.put(partKey(), one, { sha256: digest(one) });
    fs.renameSync(root, `${root}-away`);
    for (const f of [() => b.get(partKey()), () => b.list('u'), () => b.put('v/new', one), () => b.delete(partKey()), () => b.check(false)]) {
      const e = await f().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(BlobStoreError);
      expect(e).toMatchObject({ why: 'unavailable' });
      expect((e as Error).message).toContain('cannot be used now');
    }
    expect(fs.existsSync(root)).toBe(false);
    fs.renameSync(`${root}-away`, root);
    expect(await b.get(partKey(), { sha256: digest(one) })).toEqual(new Uint8Array(one));
  });

  it('a file the provider cannot fetch, or that is in use, is unavailable, not missing or damaged', async () => {
    const b = blobs();
    await b.put(partKey(), one, { sha256: digest(one) });
    const read = fsp.readFile;
    for (const errno of ['UNKNOWN', 'EIO', 'EBUSY', 'EACCES', 'ETIMEDOUT']) {
      vi.spyOn(fsp, 'readFile').mockImplementation((async (p: string, o?: unknown) => {
        if (String(p).endsWith('.rbo')) throw Object.assign(new Error('the cloud operation was not completed'), { code: errno });
        return read(p, o as never);
      }) as typeof fsp.readFile);
      await expect(b.get(partKey())).rejects.toMatchObject({ why: 'unavailable' });
      // A retried write does not take the object for damaged and remove it.
      await expect(b.put(partKey(), one, { sha256: digest(one) })).rejects.toMatchObject({ why: 'unavailable' });
      vi.restoreAllMocks();
    }
    expect(await b.get(partKey(), { sha256: digest(one) })).toEqual(new Uint8Array(one));
  });

  it('never writes over a name, and a full disk is said as full', async () => {
    const place = new FolderObjectPlace(root);
    await place.put(null, 'abc.rbo', new Uint8Array([1]));
    await expect(place.put(null, 'abc.rbo', new Uint8Array([2]))).rejects.toMatchObject({ code: 'exists' });
    expect(fs.readFileSync(path.join(root, 'abc.rbo'))).toEqual(Buffer.from([1]));
    writes(() => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); });
    await expect(place.put(null, 'def.rbo', new Uint8Array([3]))).rejects.toMatchObject({ code: 'full' });
    vi.restoreAllMocks();
    expect(fs.readdirSync(root)).toEqual(['abc.rbo']);
    // A folder below that cannot be made for want of space is full too, not away (R5-4b-16).
    vi.spyOn(fsp, 'mkdir').mockRejectedValue(Object.assign(new Error('no space'), { code: 'ENOSPC' }));
    await expect(place.put('u.x', 'def.rbo', new Uint8Array([3]))).rejects.toMatchObject({ code: 'full' });
    for (const bad of ['../x', 'A.rbo', '.hidden', 'a/b']) await expect(place.put(null, bad, new Uint8Array([1]))).rejects.toBeInstanceOf(PlaceError);
  });

  it('a write that takes fewer bytes than given is written on until all are; one that takes none stores nothing (R5-4b-11)', async () => {
    const place = new FolderObjectPlace(root);
    const big = new Uint8Array(100_000).map((_, i) => i % 251);
    let calls = 0;
    writes((real, buffer, offset, length) => { calls++; return real(buffer, offset, Math.max(1, Math.floor(length / 2))); });
    await place.put(null, 'big.rbo', big);
    expect(calls).toBeGreaterThan(10);
    vi.restoreAllMocks();
    expect(new Uint8Array(fs.readFileSync(path.join(root, 'big.rbo')))).toEqual(big);
    writes(async () => ({ bytesWritten: 0, buffer: new Uint8Array() }));
    await expect(place.put(null, 'none.rbo', big)).rejects.toMatchObject({ code: 'away' });
    vi.restoreAllMocks();
    expect(fs.readdirSync(root).sort()).toEqual(['big.rbo']);
  });

  it('where the file system has no links, the object is renamed into place, never over a name (R5-4b-12)', async () => {
    const place = new FolderObjectPlace(root);
    for (const errno of ['EPERM', 'ENOSYS']) {
      vi.spyOn(fsp, 'link').mockRejectedValue(Object.assign(new Error('no links here'), { code: errno }));
      await place.put(null, `n${errno.toLowerCase()}.rbo`, new Uint8Array([4, 5]));
      expect(fs.readFileSync(path.join(root, `n${errno.toLowerCase()}.rbo`))).toEqual(Buffer.from([4, 5]));
      // A name that exists by now (written meanwhile by another): refused, its bytes kept, and no temporary file left.
      const was = fsp.access;
      let first = true;
      vi.spyOn(fsp, 'access').mockImplementation((async (p: string, m?: number) => {
        if (first && String(p).endsWith('late.rbo')) { first = false; throw Object.assign(new Error('not yet'), { code: 'ENOENT' }); }
        return was(p, m);
      }) as typeof fsp.access);
      fs.writeFileSync(path.join(root, 'late.rbo'), 'theirs');
      await expect(place.put(null, 'late.rbo', new Uint8Array([6]))).rejects.toMatchObject({ code: 'exists' });
      expect(fs.readFileSync(path.join(root, 'late.rbo'), 'utf8')).toBe('theirs');
      fs.rmSync(path.join(root, 'late.rbo'));
      vi.restoreAllMocks();
    }
    vi.spyOn(fsp, 'link').mockRejectedValue(Object.assign(new Error('taken'), { code: 'EEXIST' }));
    await expect(place.put(null, 'new.rbo', new Uint8Array([7]))).rejects.toMatchObject({ code: 'exists' });
    vi.restoreAllMocks();
    expect(fs.readdirSync(root).sort()).toEqual(['nenosys.rbo', 'neperm.rbo']);
  });

  it('a temporary file that cannot be removed afterwards does not fail a write that was stored (R5-4b-16)', async () => {
    const place = new FolderObjectPlace(root);
    vi.spyOn(fsp, 'rm').mockRejectedValue(Object.assign(new Error('in use'), { code: 'EBUSY' }));
    await place.put(null, 'kept.rbo', new Uint8Array([8]));
    vi.restoreAllMocks();
    expect(fs.readFileSync(path.join(root, 'kept.rbo'))).toEqual(Buffer.from([8]));
  });

  it('a folder emptied while the server runs (a share not mounted, a provider still fetching) is unavailable, not files missing (R5-4b-13)', async () => {
    const b = blobs();
    expect(await b.check(true)).toBeNull();
    await b.put(partKey(), one, { sha256: digest(one) });
    fs.renameSync(root, `${root}-elsewhere`);
    fs.mkdirSync(root);
    await expect(b.get(partKey(), { sha256: digest(one) })).rejects.toMatchObject({ why: 'unavailable' });
    fs.rmSync(root, { recursive: true });
    fs.renameSync(`${root}-elsewhere`, root);
    expect(await b.get(partKey(), { sha256: digest(one) })).toEqual(new Uint8Array(one));
    // In a folder that is in use, an object that is not there is missing, as before.
    await expect(b.get(partKey(1), { sha256: digest(one) })).resolves.toBeNull();
  });

  it('removes its own temporary files once they are a day old, and only those', async () => {
    let now = Date.now();
    const place = new FolderObjectPlace(root, () => now);
    for (const f of ['.rb-part-0011223344556677', '.rb-part-8899aabbccddeeff', '.tmp.drivedownload']) fs.writeFileSync(path.join(root, f), 'x');
    expect((await place.list(null)).files).toEqual([]);
    expect(fs.readdirSync(root).sort()).toHaveLength(3);
    now += 25 * 60 * 60 * 1000;
    await place.list(null);
    expect(fs.readdirSync(root)).toEqual(['.tmp.drivedownload']);
  });

  it('is set up only apart from the data folder and the key, by a whole path, in a folder that is there', () => {
    const data = path.join(dir, 'data');
    const key = path.join(dir, 'files.key');
    expect(folderProblem(root, data, key)).toBeNull();
    expect(folderProblem('shared', data, key)).toMatch(/whole path/);
    expect(folderProblem(path.join(data, 'files'), data, key)).toMatch(/apart from the server’s data folder/);
    expect(folderProblem(dir, data, key)).toMatch(/apart from the server’s data folder/);
    expect(folderProblem(root, data, path.join(root, 'files.key'))).toMatch(/key file must not be in RB_FILES_FOLDER/);
    expect(folderProblem(path.join(dir, 'not-there'), data, key)).toMatch(/cannot be reached/);
    // Once in use, a folder that is away is the place's to say: the server then starts and asks again.
    expect(folderProblem(path.join(dir, 'not-there'), data, key, false)).toBeNull();
    fs.writeFileSync(path.join(dir, 'a-file'), 'x');
    expect(folderProblem(path.join(dir, 'a-file'), data, key)).toMatch(/not a folder/);
  });
});
