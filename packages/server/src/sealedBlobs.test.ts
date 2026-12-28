import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PlaceError, type ObjectPlace } from '@researchbase/core/service/backupPlace';
import { BlobCorruptError, BlobExistsError, BlobKeyError, BlobStoreError, type BlobStore } from './blobs';
import { digest, FileBlobs } from './node/fileBlobs';
import { FolderObjectPlace } from './node/folderPlace';
import { SealedBlobs } from './node/sealedBlobs';

/** A place that others run, in memory; `fails` is what it answers instead. */
class Place implements ObjectPlace {
  readonly all = new Map<string, Uint8Array>();
  readonly listed: (string | null)[] = [];
  fails: ((what: string) => string | null) | null = null;
  private at = (folder: string | null, name: string) => `${folder ?? ''}/${name}`;
  private may(what: string) { const code = this.fails?.(what); if (code) throw new PlaceError(code, 'What the place says.'); }
  async list(folder: string | null) {
    this.may('list');
    this.listed.push(folder);
    const names = [...this.all.keys()].map((k) => k.split('/') as [string, string]);
    return { files: names.filter(([f]) => f === (folder ?? '')).map(([, n]) => n), folders: folder === null ? [...new Set(names.map(([f]) => f).filter(Boolean))] : [] };
  }
  async get(folder: string | null, name: string) { this.may('get'); return this.all.get(this.at(folder, name)) ?? null; }
  async put(folder: string | null, name: string, bytes: Uint8Array) {
    this.may('put');
    if (this.all.has(this.at(folder, name))) throw new PlaceError('exists', 'There already.');
    this.all.set(this.at(folder, name), bytes);
  }
  async remove(folder: string | null, name: string) { this.may('remove'); this.all.delete(this.at(folder, name)); }
}

let dir: string;
let place: Place;
const KEY = new Uint8Array(32).fill(7);
const sealed = (key = KEY) => new SealedBlobs(place, key);
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-sealed-')); place = new Place(); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const bytes = (...n: number[]) => new Uint8Array(n);
const named = (b: Uint8Array, at = 'u/up1/0') => `${at}/${digest(b)}`;

/** A synchronized folder of the group (ADR 0058 §7): made first, as its provider's application would have. */
const shared = () => { const at = path.join(dir, 'shared'); fs.mkdirSync(at, { recursive: true }); return new SealedBlobs(new FolderObjectPlace(at), KEY, 'base32'); };
describe.each<[string, () => BlobStore]>([['a folder', () => new FileBlobs(path.join(dir, 'files'))], ['a place of others', () => sealed()], ['a shared folder', shared]])('every file store behaves alike: %s', (_name, make) => {
  it('stores, reads, lists by whole segments and deletes', async () => {
    const b = make();
    for (const [k, v] of [['v/abc', 1], ['v/abd', 2], ['vx/abc', 3], ['u/one/0/aa', 4], ['u/one/1/bb', 5], ['u/onex/0/aa', 6], ['w/a/b', 7], ['single', 8]] as const) expect(await b.put(k, bytes(v, v))).toEqual({ size: 2 });
    expect(await b.get('u/one/1/bb')).toEqual(bytes(5, 5));
    expect(await b.list('v')).toEqual(['v/abc', 'v/abd']);
    expect(await b.list('u/one')).toEqual(['u/one/0/aa', 'u/one/1/bb']);
    expect(await b.list('u/one/1')).toEqual(['u/one/1/bb']);
    expect(await b.list('u')).toEqual(['u/one/0/aa', 'u/one/1/bb', 'u/onex/0/aa']);
    for (const none of ['v/ab', 'v/abc', 'u/none', 'nothing', 'w/a/b']) expect(await b.list(none), none).toEqual([]);
    expect(await b.list('')).toEqual(['single', 'u/one/0/aa', 'u/one/1/bb', 'u/onex/0/aa', 'v/abc', 'v/abd', 'vx/abc', 'w/a/b']);
    await b.delete('u/one/1/bb');
    await b.delete('u/one/1/bb');
    expect([await b.get('u/one/1/bb'), await b.list('u/one')]).toEqual([null, ['u/one/0/aa']]);
  });

  it('never replaces an object, accepts the same write again, and takes a digest only with its own key', async () => {
    const b = make();
    const [one, two] = [bytes(1, 2, 3), bytes(9)];
    const key = named(one);
    expect(await b.put(key, one, { sha256: digest(one) })).toEqual({ size: 3 });
    expect(await b.put(key, one, { sha256: digest(one) })).toEqual({ size: 3 });
    await expect(b.put(key, one)).rejects.toBeInstanceOf(BlobExistsError);
    await expect(b.put(key, two, { sha256: digest(one) })).rejects.toBeInstanceOf(BlobCorruptError);
    await expect(b.put(key, two, { sha256: digest(two) })).rejects.toBeInstanceOf(BlobKeyError);
    await expect(b.put(named(two), one, { sha256: digest(two) })).rejects.toBeInstanceOf(BlobCorruptError);
    expect([await b.get(key, { sha256: digest(one) }), await b.get(named(two))]).toEqual([one, null]);
    await b.put('v/wrong', one);
    await expect(b.get('v/wrong', { sha256: digest(two) })).rejects.toBeInstanceOf(BlobCorruptError);
    for (const bad of ['../x', 'V/x', '', 'a/b/c/d/e', 'v//x', '.x']) {
      await expect(b.put(bad, one), bad).rejects.toBeInstanceOf(BlobKeyError);
      await expect(b.get(bad), bad).rejects.toBeInstanceOf(BlobKeyError);
    }
  });

  it('keeps an object of no bytes', async () => {
    const b = make();
    await b.put('v/empty', bytes());
    expect(await b.get('v/empty')).toEqual(bytes());
  });
});

describe('files in a place that others administer', () => {
  it('shows it neither what is in an object nor whose it is, and says what it shows', async () => {
    const words = Buffer.from('The words of a paper nobody else has.');
    const key = named(words);
    await sealed().put(key, words, { sha256: digest(words) });
    const [[name, there]] = [...place.all] as [[string, Uint8Array]];
    expect(name).toMatch(/^u\.up1\/(?:[0-9a-f]{2})+\.rbo$/);
    for (const x of [digest(words), digest(there)]) expect(name).not.toContain(x.slice(0, 16));
    expect(Buffer.from(there).includes('words of a paper')).toBe(false);
    expect(there.byteLength).toBe(words.byteLength + 34);
    // The same bytes in another upload are not recognisable as the same.
    await sealed().put(named(words, 'u/up2/0'), words, { sha256: digest(words) });
    const [, [name2, there2]] = [...place.all] as [unknown, [string, Uint8Array]];
    expect(name2.split('/')[1]).not.toBe(name.split('/')[1]);
    expect(Buffer.compare(there, there2)).not.toBe(0);
  });

  it('refuses an object that was changed, cut short or put in the place of another, and repairs it with the same bytes', async () => {
    const b = sealed();
    const [one, two] = [bytes(1, 2, 3), bytes(4, 5, 6)];
    for (const x of [one, two]) await b.put(named(x), x, { sha256: digest(x) });
    const [a, z] = [...place.all.keys()] as [string, string];
    const good = place.all.get(a)!;
    const flipped = (i: number) => { const c = good.slice(); c[i]! ^= 1; return c; };
    for (const bad of [place.all.get(z)!, good.slice(0, -1), bytes(), flipped(0), flipped(8), flipped(20), flipped(good.length - 1)]) {
      place.all.set(a, bad);
      await expect(b.get(named(one))).rejects.toBeInstanceOf(BlobCorruptError);
    }
    expect(await b.put(named(one), one, { sha256: digest(one) })).toEqual({ size: 3 });
    expect(await b.get(named(one), { sha256: digest(one) })).toEqual(one);
    expect(place.all.size).toBe(2);
  });

  it('looks only where what is asked for can be: each folder is a question to somebody else’s computer', async () => {
    const b = sealed();
    for (const k of ['u/one/0/aa', 'u/two/0/aa', 'v/three/0/aa']) await b.put(k, bytes(1));
    place.listed.length = 0;
    await b.list('u/one');
    expect(place.listed).toEqual(['u.one']);
    place.listed.length = 0;
    await b.list('v');
    expect(place.listed).toEqual([null, 'v.three']);
  });

  it('what is not this server’s is not listed', async () => {
    const b = sealed();
    await b.put('u/up1/0/aa', bytes(1));
    const [k] = [...place.all.keys()];
    for (const n of ['u.up1/notes.docx', `u.up2/${k!.split('/')[1]}`, `u.up1/00${k!.split('/')[1]!.slice(2)}`, 'Forms/x.rbo', '/readme.txt']) place.all.set(n, bytes(1));
    expect(await b.list('')).toEqual(['u/up1/0/aa']);
  });

  it('in base32, only the form it writes is listed: not one with spare bits set, nor one with a letter more (R5-4b-16)', async () => {
    const b = new SealedBlobs(place, KEY, 'base32');
    await b.put('u/up1/0/aa', bytes(1));
    const [k] = [...place.all.keys()].filter((n) => n.startsWith('u.'));
    const [folder, name] = k!.split('/') as [string, string];
    const body = name.slice(0, -'.rbo'.length);
    const ABC = 'abcdefghijklmnopqrstuvwxyz234567';
    // The last letter carries the spare bits: the same bytes with one of them set.
    const spare = body.slice(0, -1) + ABC[ABC.indexOf(body.at(-1)!) ^ 1];
    for (const n of [`${spare}.rbo`, `${body}a.rbo`, `${body.toUpperCase()}.rbo`]) place.all.set(`${folder}/${n}`, bytes(1));
    expect(await b.list('')).toEqual(['u/up1/0/aa']);
  });

  it('a place that fails says nothing about an object (TC-MS-02)', async () => {
    const b = sealed();
    const one = bytes(1);
    await b.put(named(one), one, { sha256: digest(one) });
    for (const [code, why] of [['full', 'full'], ['unreachable', 'unavailable'], ['not-allowed', 'unavailable'], ['refused', 'unavailable'], ['busy', 'unavailable']]) {
      place.fails = () => code!;
      for (const f of [() => b.get(named(one)), () => b.list('u/up1'), () => b.delete(named(one)), () => b.put('v/new', one)]) {
        const e = await f().catch((x: unknown) => x);
        expect(e).toBeInstanceOf(BlobStoreError);
        expect(e).toMatchObject({ why });
      }
    }
    // Damaged, and the place fails while it is repaired: the error is told, not that it was stored.
    place.fails = null;
    place.all.set([...place.all.keys()][0]!, bytes(0));
    place.fails = (what) => (what === 'remove' ? 'unreachable' : null);
    await expect(b.put(named(one), one, { sha256: digest(one) })).rejects.toBeInstanceOf(BlobStoreError);
    place.fails = null;
    await b.put(named(one), one, { sha256: digest(one) });
    expect(await b.get(named(one))).toEqual(one);
  });

  it('knows its own place: an empty one is taken, another’s or another key’s is refused', async () => {
    expect(await sealed().check(false)).toContain('The library is empty, but the database names files.');
    expect(place.all.size).toBe(0);
    expect(await sealed().check(true)).toBeNull();
    expect(await sealed().check(false)).toBeNull();
    expect(await sealed().list('')).toEqual([]);
    expect(await sealed(new Uint8Array(32).fill(8)).check(true)).toContain('did not write with this key file');
    // Without the mark a name that this key made says whose it is, and the mark is written again (review M44-02).
    const one = bytes(40);
    await sealed().put(named(one), one, { sha256: digest(one) });
    const mark = [...place.all.keys()].find((k) => k.startsWith('/'))!;
    place.all.delete(mark);
    expect(await sealed(new Uint8Array(32).fill(8)).check(true)).toContain('did not write with this key file');
    expect(place.all.has(mark)).toBe(false);
    expect(await sealed().check(false)).toBeNull();
    expect(place.all.has(mark)).toBe(true);
    // A mark whose bytes were changed is written again too: its name is this key's, and it says nothing of a file (review M45-10).
    place.all.set(mark, bytes(40));
    expect(await sealed(new Uint8Array(32).fill(8)).check(true)).toContain('did not write with this key file');
    expect(await sealed().check(false)).toBeNull();
    expect(Buffer.from((await sealed().get('researchbase-store'))!).toString()).toContain('ResearchBase');
    expect(await sealed().get(named(one))).toEqual(one);
    // Folders that emptied are nobody's.
    place.all.clear();
    const list = place.list.bind(place);
    place.list = async (f: string | null) => (f === null ? { files: [], folders: ['u.old'] } : { files: [], folders: [] });
    expect(await sealed(new Uint8Array(32).fill(8)).check(true)).toBeNull();
    place.list = list;
    place.all.clear();
    place.all.set('/report.docx', bytes(1));
    expect(await sealed().check(true)).toContain('did not write with this key file');
    expect(() => sealed(new Uint8Array(16))).toThrow('32 bytes');
  });
});
