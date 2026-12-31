import { generateKeyPairSync, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FolderError, nodeFolderFs, type FolderFailure, type FolderFs } from './folderFs';
import { MARKER, pathOf, placeOf, type Place } from './layout';
import { applyScan, emptyMemory, PLACE_MAX, scan, type ScanMemory, type ScanOptions } from './scan';
import { deriveKeys, nameOf, seal, sealObject, type ObjectKind } from './seal';
import { ALL_FAULTS, StandIn } from './testing/standIn';
import { publicOf } from './identity';
import { sealWrap } from './wrap';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tempDir = (tag: string) => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `rb-scan-${tag}-`)));
  dirs.push(d);
  return d;
};

const keys = deriveKeys(randomBytes(32));
const KIND: Record<Exclude<Place, 'keys'>, ObjectKind> = { charter: 'statement', requests: 'request', ops: 'pack', files: 'file' };
let n = 0;
/** A sealed object of the group, as it would be written to `place`. */
const sealed = (place: keyof typeof KIND = 'charter') => sealObject(keys, KIND[place], { group: 'g' }, { n: n++ });
const at = (place: Place, bytes: Uint8Array) => pathOf(place, nameOf(bytes));

const MIN = 60_000;
const HOUR = 60 * MIN;

/** A folder whose reads can fail for named paths a number of times, and which counts its reads. */
function faulty(base: FolderFs) {
  const fails = new Map<string, { failure: FolderFailure; times: number }>();
  const reads: string[] = [];
  const fsys: FolderFs = {
    list: (rel) => base.list(rel),
    read: async (rel) => {
      reads.push(rel);
      const f = fails.get(rel);
      if (f && f.times > 0) {
        f.times--;
        throw new FolderError(f.failure, rel, f.failure === 'locked' ? 'EBUSY' : 'ERROR_CLOUD_FILE_NOT_IN_SYNC');
      }
      return base.read(rel);
    },
    write: (rel, bytes, o) => base.write(rel, bytes, o),
    remove: (rel) => base.remove(rel),
  };
  return { fsys, reads, fail: (rel: string, failure: FolderFailure, times = 1) => fails.set(rel, { failure, times }) };
}

function setup() {
  const folderRoot = tempDir('folder');
  const cacheRoot = tempDir('cache');
  const raw = nodeFolderFs(folderRoot);
  const f = faulty(raw);
  const cache = nodeFolderFs(cacheRoot);
  const put = (rel: string, bytes: Uint8Array) => {
    const p = path.join(folderRoot, ...rel.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, bytes);
  };
  const exists = (rel: string) => fs.existsSync(path.join(folderRoot, ...rel.split('/')));
  const bytesAt = (rel: string) => new Uint8Array(fs.readFileSync(path.join(folderRoot, ...rel.split('/'))));
  return { folderRoot, folder: f.fsys, reads: f.reads, fail: f.fail, cache, put, exists, bytesAt };
}

const opts = (now: number, extra: Partial<ScanOptions> = {}): ScanOptions => ({ now, random: () => 0, ...extra });

describe('scan: what is taken in (ADR 0062 §9)', () => {
  it('takes in each file under the name its bytes give, and does not read it again', async () => {
    const s = setup();
    const a = sealed('charter');
    const b = sealed('ops');
    const c = sealed('requests');
    for (const [place, bytes] of [['charter', a], ['ops', b], ['requests', c]] as const) s.put(at(place, bytes), bytes);
    const first = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(first.added.map((x) => x.name).sort()).toEqual([nameOf(a), nameOf(b), nameOf(c)].sort());
    expect(first.complete).toBe(true);
    expect(await s.cache.read(at('ops', b))).toEqual(b);
    s.reads.length = 0;
    const second = await scan(s.folder, s.cache, first.memory, opts(1000));
    expect(second.added).toEqual([]);
    expect(s.reads, 'nothing the cache holds is read again').toEqual([]);
  });

  it('reads a conflict copy or a renamed file by content, publishes it under its name and removes the copy', async () => {
    const s = setup();
    const a = sealed('charter');
    const b = sealed('ops');
    const right = at('ops', b);
    const copies = [`charter/${nameOf(a)} (1).rbc`, `charter/${nameOf(a)}-LAPTOP.rbc`, right.replace('.rbpack', ' (conflicted copy 2026-12-29).rbpack'), 'charter/renamed.rbc'];
    s.put(copies[0]!, a);
    s.put(copies[1]!, a);
    s.put(copies[2]!, b);
    s.put(copies[3]!, a);
    const r = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(r.added.map((x) => `${x.place}/${x.name}`).sort()).toEqual([`charter/${nameOf(a)}`, `ops/${nameOf(b)}`].sort());
    expect(r.copies.map((c) => c.rel).sort()).toEqual([...copies].sort());
    const done = await applyScan(s.folder, s.cache, r);
    expect(done.failed).toEqual([]);
    expect(done.removed.sort()).toEqual([...copies].sort());
    expect(s.exists(at('charter', a)) && s.exists(right)).toBe(true);
    for (const c of copies) expect(s.exists(c), c).toBe(false);
    const again = await scan(s.folder, s.cache, r.memory, opts(1000));
    expect(again.copies).toEqual([]);
    expect(again.republish).toEqual([]);
  });

  it('a file delivered under its name in another case is renamed to its name, never removed nor counted missing (R6-4-08)', async () => {
    const s = setup();
    const a = sealed('charter');
    const b = sealed('ops');
    const right = at('ops', b);
    const upper = `${right.slice(0, right.lastIndexOf('/') + 1)}${right.slice(right.lastIndexOf('/') + 1).toUpperCase()}`;
    s.put(at('charter', a), a);
    s.put(upper, b);
    // The cache already holds both, as on the computer that wrote them: half of what it holds is in another case.
    await s.cache.write(at('charter', a), a);
    await s.cache.write(right, b);
    const r = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    const insensitive = s.exists(right);
    // The right path is not listed either way: the scan cannot tell a disk that ignores case from one that keeps it, so
    // the copy is removed first and the right path written from the cache, on both (found running where case is kept).
    expect(r.copies).toEqual([{ rel: upper, place: 'ops', name: nameOf(b), caseOnly: true }]);
    if (insensitive) {
      // One file under two spellings: present, so neither missing nor a reason to stop publishing.
      expect(r.massMissing).toBe(false);
      expect(Object.keys(r.memory.missing)).toEqual([]);
    }
    const done = await applyScan(s.folder, s.cache, r);
    expect(done.failed).toEqual([]);
    expect(s.bytesAt(right)).toEqual(b);
    expect(fs.readdirSync(path.join(s.folderRoot, ...right.split('/').slice(0, -1)))).toEqual([right.split('/').at(-1)]);
    const again = await scan(s.folder, s.cache, r.memory, opts(1000));
    expect([again.copies, again.republish, Object.keys(again.memory.missing)]).toEqual([[], [], []]);
  });

  it('a wrap delivered under its name in another case, before this computer wants it, is taken in once it does (R6-4-01)', async () => {
    const s = setup();
    const wrap = sealWrap(publicOf(generateKeyPairSync('x25519').publicKey), { device: 'd'.repeat(64), group: 'g-test', scope: 'group' }, { charter: 'a'.repeat(43), epochs: {} });
    const right = at('keys', wrap);
    const upper = `${right.slice(0, right.lastIndexOf('/') + 1)}${right.slice(right.lastIndexOf('/') + 1).toUpperCase()}`;
    s.put(upper, wrap);
    let wanted = false;
    // Not wanted yet (what announces it has not arrived): left for the next look, not set aside as a stray.
    const first = await scan(s.folder, s.cache, emptyMemory(), opts(0, { want: () => wanted }));
    expect([first.added, first.copies, Object.keys(first.memory.strays)]).toEqual([[], [], []]);
    wanted = true;
    const r = await scan(s.folder, s.cache, first.memory, opts(1000, { want: () => wanted }));
    expect(r.added).toEqual([{ place: 'keys', name: nameOf(wrap) }]);
    expect(Buffer.from(await s.cache.read(right)).equals(Buffer.from(wrap))).toBe(true);
    expect(r.copies.map((c) => c.rel)).toEqual([upper]);
    const done = await applyScan(s.folder, s.cache, r);
    expect(done.failed).toEqual([]);
    expect(Buffer.from(s.bytesAt(right)).equals(Buffer.from(wrap))).toBe(true);
    expect(fs.readdirSync(path.join(s.folderRoot, 'keys'))).toEqual([right.split('/').at(-1)]);
  });

  it('a file whose spread folder is named in another case is left where it is: present, taken in once, never moved (R6-4b-09)', async () => {
    const s = setup();
    let b = sealed('ops');
    // A folder name with a letter, so that its upper case differs.
    while (nameOf(b).slice(0, 2) === nameOf(b).slice(0, 2).toUpperCase()) b = sealed('ops');
    const right = at('ops', b);
    const [top, dir, file] = right.split('/');
    const upper = `${top}/${dir!.toUpperCase()}/${file}`;
    s.put(upper, b);
    const r = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(r.added).toEqual([{ place: 'ops', name: nameOf(b) }]);
    expect([r.copies, r.republish, r.massMissing, Object.keys(r.memory.missing), Object.keys(r.memory.strays)]).toEqual([[], [], false, [], []]);
    const done = await applyScan(s.folder, s.cache, r);
    expect([done.written, done.removed, done.failed]).toEqual([[], [], []]);
    expect(Buffer.from(s.bytesAt(upper)).equals(Buffer.from(b))).toBe(true);
    s.reads.length = 0;
    const again = await scan(s.folder, s.cache, r.memory, opts(60 * MIN));
    expect([again.copies, again.republish, Object.keys(again.memory.missing)]).toEqual([[], [], []]);
    expect(s.reads, 'not read again while unchanged').toEqual([]);
  });

  it('a place\u2019s folder named in another case is read, and its files left where they are (R6-4c-06)', async () => {
    const s = setup();
    const a = sealed('charter');
    const b = sealed('ops');
    const [, dir, file] = at('ops', b).split('/');
    s.put(`Charter/${at('charter', a).split('/').at(-1)}`, a);
    s.put(`OPS/${dir}/${file}`, b);
    const r = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(r.added.map((x) => x.place).sort()).toEqual(['charter', 'ops']);
    expect([r.copies, r.republish, r.waiting, Object.keys(r.memory.strays)]).toEqual([[], [], [], []]);
  });

  it('wrong or oversized bytes under a held name whose folder is in another case are replaced, as under the right name (R6-4d-03, R6-4e-01, R6-4e-02)', async () => {
    const s = setup();
    const a = sealed('charter');
    const file = at('charter', a).split('/').at(-1)!;
    const upper = `Charter/${file}`;
    s.put(upper, a);
    // Where case is ignored, the right path is this very file; where it is kept, it is another path, not there yet.
    const insensitive = s.exists(`charter/${file}`);
    const first = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(first.added).toEqual([{ place: 'charter', name: nameOf(a) }]);
    // Wrong bytes: present meanwhile, at every look of the day's wait, never published again or copied (R6-4e-01).
    s.put(upper, new Uint8Array([1, 2, 3]));
    const wrong = await scan(s.folder, s.cache, first.memory, opts(MIN));
    expect([wrong.replace, wrong.republish, wrong.copies, wrong.massMissing]).toEqual([[], [], [], false]);
    expect(wrong.memory.wrong[upper]).toBeDefined();
    const later = await scan(s.folder, s.cache, wrong.memory, opts(32 * MIN));
    expect([later.replace, later.republish, later.copies, later.massMissing, Object.keys(later.memory.missing)]).toEqual([[], [], [], false, []]);
    // Oversized bytes: replaced at once, whatever wait was set.
    s.put(upper, new Uint8Array(PLACE_MAX.charter + 1));
    const big = await scan(s.folder, s.cache, later.memory, opts(33 * MIN));
    expect([big.complete, big.replace, big.republish]).toEqual([true, [{ place: 'charter', name: nameOf(a) }], []]);
    const done = await applyScan(s.folder, s.cache, big);
    expect([done.failed, done.removed]).toEqual([[], []]);
    if (!insensitive) {
      // Where case is kept (R6-4e-02): the right path is written beside it, and the other file is neither written nor
      // removed; the group's file is there under its right name from then on.
      expect(done.written).toEqual([`charter/${file}`]);
      expect(Buffer.from(s.bytesAt(`charter/${file}`)).equals(Buffer.from(a))).toBe(true);
      expect(s.bytesAt(upper).length).toBe(PLACE_MAX.charter + 1);
      const after = await scan(s.folder, s.cache, big.memory, opts(34 * MIN));
      expect([after.republish, after.copies, after.massMissing, Object.keys(after.memory.missing)]).toEqual([[], [], false, []]);
      return;
    }
    expect(Buffer.from(s.bytesAt(upper)).equals(Buffer.from(a))).toBe(true);
    const after = await scan(s.folder, s.cache, big.memory, opts(34 * MIN));
    expect([after.replace, after.republish, Object.keys(after.memory.wrong), Object.keys(after.memory.strays)]).toEqual([[], [], [], []]);
    // Small wrong bytes again: replaced after a day, and present until then.
    s.put(upper, new Uint8Array([4, 5, 6]));
    const again = await scan(s.folder, s.cache, after.memory, opts(35 * MIN));
    expect(again.replace).toEqual([]);
    const day = await scan(s.folder, s.cache, again.memory, opts(35 * MIN + 24 * 60 * MIN));
    expect([day.replace, day.massMissing, day.republish]).toEqual([[{ place: 'charter', name: nameOf(a) }], false, []]);
  });


  it('a file larger than any of its place is not read, not waited for, and kept aside (R6-4b-02)', async () => {
    const s = setup();
    const a = sealed('charter');
    s.put(at('charter', a), a);
    const big = at('ops', sealed('ops'));
    s.put(big, new Uint8Array(PLACE_MAX.ops + 1));
    const r = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(s.reads).not.toContain(big);
    expect([r.complete, r.waiting]).toEqual([true, []]);
    expect(r.memory.strays[big]).toMatchObject({ why: 'larger than any file of the group' });
    expect(r.added).toEqual([{ place: 'charter', name: nameOf(a) }]);
  });

  it('a file larger than any of its place, under a right name this computer holds, is replaced at once, unread (R6-4c-03)', async () => {
    const s = setup();
    const b = sealed('ops');
    const right = at('ops', b);
    s.put(right, b);
    const first = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(first.added).toEqual([{ place: 'ops', name: nameOf(b) }]);
    // Someone writes more than any pack can hold under its name.
    s.put(right, new Uint8Array(PLACE_MAX.ops + 1));
    s.reads.length = 0;
    const r = await scan(s.folder, s.cache, first.memory, opts(MIN));
    expect(s.reads).not.toContain(right);
    expect([r.complete, r.waiting, r.replace]).toEqual([true, [], [{ place: 'ops', name: nameOf(b) }]]);
    expect(r.memory.strays[right]).toBeUndefined();
    // Written over without being read, by the folder's own write either (R6-4d-01).
    const fileReads = vi.spyOn(fs.promises, 'readFile');
    let calls: unknown[][] = [];
    const done = await applyScan(s.folder, s.cache, r).finally(() => { calls = [...fileReads.mock.calls]; fileReads.mockRestore(); });
    expect(calls.length, 'the folder was written to').toBeGreaterThan(0);
    // The cache's copy is read, as the right bytes; the folder's file is not.
    expect(calls.filter(([p]) => String(p).includes(path.basename(s.folderRoot)) && String(p).endsWith(right.split('/').at(-1)!))).toEqual([]);
    expect([done.written, done.failed]).toEqual([[right], []]);
    expect(Buffer.from(s.bytesAt(right)).equals(Buffer.from(b))).toBe(true);
    const after = await scan(s.folder, s.cache, r.memory, opts(2 * MIN));
    expect([after.replace, Object.keys(after.memory.wrong), Object.keys(after.memory.strays)]).toEqual([[], [], []]);
  });

  it('leaves temporary files and the providers’ own files alone, and reads a foreign file once until it changes', async () => {
    const s = setup();
    for (const rel of ['desktop.ini', 'charter/Thumbs.db', 'ops/ab/~rb-123.tmp', '.tmp.drivedownload', 'charter/~$note.docx']) s.put(rel, new Uint8Array([1, 2, 3]));
    s.put('charter/notes.rbc', new TextEncoder().encode('{"not": "sealed"}'));
    s.put('charter/readme.txt', new TextEncoder().encode('hello'));
    const r = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(r.added).toEqual([]);
    expect(r.copies).toEqual([]);
    expect(Object.keys(r.memory.strays).sort()).toEqual(['charter/notes.rbc', 'charter/readme.txt']);
    expect(s.reads, 'only the one that looks like a file of the group is read').toEqual(['charter/notes.rbc']);
    s.reads.length = 0;
    const again = await scan(s.folder, s.cache, r.memory, opts(1000));
    expect(s.reads).toEqual([]);
    // It changes: it is read again, and now holds a file of the group.
    const a = sealed('charter');
    s.put('charter/notes.rbc', a);
    const later = await scan(s.folder, s.cache, again.memory, opts(2000));
    expect(s.reads).toEqual(['charter/notes.rbc']);
    expect(later.added.map((x) => x.name)).toEqual([nameOf(a)]);
    expect(later.copies.map((c) => c.rel)).toEqual(['charter/notes.rbc']);
  });

  it('does not take in a PDF unless it is wanted (§12), but always a copy it already holds is left alone', async () => {
    const s = setup();
    // A paper's file as the folder holds it: sealed whole (§8.3), not the PDF's own bytes.
    const pdf = sealed('files');
    s.put(at('files', pdf), pdf);
    const r = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(r.added).toEqual([]);
    expect(s.reads).toEqual([]);
    const wanted = await scan(s.folder, s.cache, r.memory, opts(1000, { want: () => true }));
    expect(wanted.added).toEqual([{ place: 'files', name: nameOf(pdf) }]);
  });
});

describe('scan: what is not taken for a file of the group', () => {
  it('bytes under a right name that are no object of the place are a stray, not taken in or published again (R6-3-13)', async () => {
    const s = setup();
    const junk = new Uint8Array(randomBytes(400));
    s.put(at('ops', junk), junk);
    s.put(at('charter', junk), junk);
    // And in keys/ (R6-3b-10): junk is a stray; a wrap is taken in.
    s.put(at('keys', junk), junk);
    const wrap = sealWrap(publicOf(generateKeyPairSync('x25519').publicKey), { device: 'd'.repeat(64), group: 'g-test', scope: 'group' }, { charter: 'a'.repeat(43), epochs: {} });
    s.put(at('keys', wrap), wrap);
    const good = sealed('ops');
    s.put(at('ops', good), good);
    const r = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(r.added.sort((x, y) => (x.place < y.place ? -1 : 1))).toEqual([{ place: 'keys', name: nameOf(wrap) }, { place: 'ops', name: nameOf(good) }]);
    expect(Object.keys(r.memory.strays).sort()).toEqual([at('charter', junk), at('keys', junk), at('ops', junk)].sort());
    expect(Object.keys(r.memory.seen)).not.toContain(at('ops', junk));
  });

  it('an entry that cannot be looked at, as a placeholder still arriving, keeps the read incomplete (R6-3-12)', async () => {
    const s = setup();
    const good = sealed('ops');
    s.put(at('ops', good), good);
    const folder: FolderFs = { ...s.folder, list: async (rel) => [...(await s.folder.list(rel)), ...(rel.startsWith('ops/') && rel.length > 4 ? [{ name: 'arriving.rbpack', kind: 'other' as const, size: 0, mtimeMs: 0 }] : [])] };
    const r = await scan(folder, s.cache, emptyMemory(), opts(0));
    expect(r.added).toEqual([{ place: 'ops', name: nameOf(good) }]);
    expect(r.complete).toBe(false);
    expect(r.waiting.map((w) => w.failure)).toEqual(['placeholder']);
  });

  it('a file cut short, under its name or as a copy, is not taken in or published under the name its bytes give', async () => {
    const s = setup();
    const a = sealed('ops');
    const cut = a.subarray(0, a.length - 700);
    s.put(at('ops', a), cut);
    s.put('ops/copy (1).rbpack', a.subarray(0, a.length - 1));
    const r = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(r.added).toEqual([]);
    expect(r.copies).toEqual([]);
    expect(Object.keys(r.memory.strays).sort()).toEqual(['ops/copy (1).rbpack', at('ops', a)].sort());
    // The whole file arrives: it is read again (its size changed) and taken in.
    s.put(at('ops', a), a);
    const whole = await scan(s.folder, s.cache, r.memory, opts(1));
    expect(whole.added).toEqual([{ place: 'ops', name: nameOf(a) }]);
  });

  it('a sealed object of another kind than its place is not taken in', async () => {
    const s = setup();
    const pack = sealed('ops');
    s.put('charter/odd.rbc', pack);
    const r = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(r.added).toEqual([]);
    expect(Object.keys(r.memory.strays)).toEqual(['charter/odd.rbc']);
  });

  it('a copy of a wrap or a PDF is taken in only when the replica accepts it, and accept is asked of sealed objects too', async () => {
    const s = setup();
    // A wrap has its own shape (R6-3b-10): random bytes in keys/ would be a stray.
    const wrap = sealWrap(publicOf(generateKeyPairSync('x25519').publicKey), { device: 'd'.repeat(64), group: 'g-test', scope: 'group' }, { charter: 'a'.repeat(43), epochs: {} });
    // A paper's file is a sealed object of its own kind (D-183): a copy of it is read by content like the others.
    const pdf = seal(keys, 'file', { epoch: 'e1', scope: 'group' }, new Uint8Array(randomBytes(300)));
    const a = sealed('charter');
    s.put('keys/w (1).rbk', wrap);
    s.put('files/ab/p (1).rbf', pdf);
    s.put('charter/c (1).rbc', a);
    const none = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(none.added.map((x) => x.place)).toEqual(['charter']);
    const asked: Place[] = [];
    const s2 = setup();
    s2.put('keys/w (1).rbk', wrap);
    s2.put('files/ab/p (1).rbf', pdf);
    s2.put('charter/c (1).rbc', a);
    const some = await scan(s2.folder, s2.cache, emptyMemory(), opts(0, { accept: (place) => (asked.push(place), place !== 'charter') }));
    expect(some.added.map((x) => x.place).sort()).toEqual(['files', 'keys']);
    expect(asked.sort()).toEqual(['charter', 'files', 'keys']);
    // Bytes that are not a sealed file (a copy cut short, say) are never taken in, whatever the replica would accept.
    const s3 = setup();
    s3.put('files/ab/p (1).rbf', pdf.subarray(0, 200));
    s3.put('files/ab/q (1).rbf', new Uint8Array(randomBytes(300)));
    const cut = await scan(s3.folder, s3.cache, emptyMemory(), opts(0, { accept: () => true }));
    expect(cut.added).toEqual([]);
  });
});

describe('scan: wrong bytes under a right name', () => {
  it('waits a day and some hours before writing the right bytes over them, and takes in what they hold', async () => {
    const s = setup();
    const a = sealed('charter');
    const other = sealed('charter');
    s.put(at('charter', a), a);
    const first = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(first.added).toHaveLength(1);
    // Someone's write lands under a's name.
    s.put(at('charter', a), other);
    const random = () => 0.5; // 24 h + 3 h
    const seen = await scan(s.folder, s.cache, first.memory, { now: HOUR, random });
    expect(seen.replace).toEqual([]);
    expect(seen.added.map((x) => x.name), 'the content it holds is a file of the group too').toEqual([nameOf(other)]);
    expect(seen.memory.wrong[at('charter', a)]).toEqual({ since: HOUR, after: 27 * HOUR });
    const early = await scan(s.folder, s.cache, seen.memory, { now: HOUR + 27 * HOUR - 1, random });
    expect(early.replace).toEqual([]);
    const due = await scan(s.folder, s.cache, early.memory, { now: HOUR + 27 * HOUR, random });
    expect(due.replace).toEqual([{ place: 'charter', name: nameOf(a) }]);
    expect(due.republish.map((x) => x.name), 'other is published under its own name once it has been missing long enough').toContain(nameOf(other));
    await applyScan(s.folder, s.cache, due);
    expect(s.bytesAt(at('charter', a))).toEqual(a);
    expect(s.bytesAt(at('charter', other))).toEqual(other);
    const after = await scan(s.folder, s.cache, due.memory, { now: 29 * HOUR, random });
    expect(after.memory.wrong).toEqual({});
    expect(after.replace).toEqual([]);
  });

  it('forgets wrong bytes that were corrected by someone else', async () => {
    const s = setup();
    const a = sealed('charter');
    s.put(at('charter', a), a);
    const first = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    s.put(at('charter', a), new Uint8Array([9, 9, 9]));
    const seen = await scan(s.folder, s.cache, first.memory, opts(1));
    expect(Object.keys(seen.memory.wrong)).toEqual([at('charter', a)]);
    s.put(at('charter', a), a);
    const fixed = await scan(s.folder, s.cache, seen.memory, opts(2));
    expect(fixed.memory.wrong).toEqual({});
  });
});

describe('scan: missing files', () => {
  const four = async () => {
    const s = setup();
    const files = [sealed('charter'), sealed('charter'), sealed('ops'), sealed('requests')];
    const places: (keyof typeof KIND)[] = ['charter', 'charter', 'ops', 'requests'];
    files.forEach((b, i) => s.put(at(places[i]!, b), b));
    const first = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(first.added).toHaveLength(4);
    return { s, files, places, memory: first.memory };
  };

  it('publishes a missing file again after 10 to 30 minutes, not before', async () => {
    const { s, files, memory } = await four();
    const gone = at('charter', files[0]!);
    fs.rmSync(path.join(s.folderRoot, ...gone.split('/')));
    const random = () => 0.5; // 20 minutes
    const seen = await scan(s.folder, s.cache, memory, { now: 0, random });
    expect(seen.republish).toEqual([]);
    expect(seen.massMissing).toBe(false);
    const early = await scan(s.folder, s.cache, seen.memory, { now: 20 * MIN - 1, random });
    expect(early.republish).toEqual([]);
    const due = await scan(s.folder, s.cache, early.memory, { now: 20 * MIN, random });
    expect(due.republish).toEqual([{ place: 'charter', name: nameOf(files[0]!) }]);
    await applyScan(s.folder, s.cache, due);
    expect(s.bytesAt(gone)).toEqual(files[0]);
    const after = await scan(s.folder, s.cache, due.memory, { now: 21 * MIN, random });
    expect(after.memory.missing).toEqual({});
  });

  it('forgets a missing file that comes back by itself', async () => {
    const { s, files, memory } = await four();
    const gone = at('ops', files[2]!);
    fs.rmSync(path.join(s.folderRoot, ...gone.split('/')));
    const seen = await scan(s.folder, s.cache, memory, opts(0));
    expect(Object.keys(seen.memory.missing)).toEqual([`ops/${nameOf(files[2]!)}`]);
    s.put(gone, files[2]!);
    const back = await scan(s.folder, s.cache, seen.memory, opts(HOUR));
    expect(back.memory.missing).toEqual({});
    expect(back.republish).toEqual([]);
  });

  it('publishes nothing when more than half are missing, until the person says so', async () => {
    const { s, files, places, memory } = await four();
    for (const i of [0, 1, 2]) fs.rmSync(path.join(s.folderRoot, ...at(places[i]!, files[i]!).split('/')));
    const r = await scan(s.folder, s.cache, memory, opts(0));
    expect(r.massMissing).toBe(true);
    const later = await scan(s.folder, s.cache, r.memory, opts(2 * HOUR));
    expect(later.massMissing).toBe(true);
    expect(later.republish).toEqual([]);
    // Exactly half is not more than half.
    s.put(at(places[0]!, files[0]!), files[0]!);
    const half = await scan(s.folder, s.cache, later.memory, opts(3 * HOUR));
    expect(half.massMissing).toBe(false);
    expect(half.republish).toHaveLength(2);
  });
});

describe('scan: files that cannot be read now (contract 6)', () => {
  it('waits for a placeholder or a locked file, never takes it for damaged, and is complete only when none waits', async () => {
    const s = setup();
    const a = sealed('charter');
    const b = sealed('ops');
    s.put(at('charter', a), a);
    s.put(at('ops', b), b);
    s.fail(at('charter', a), 'placeholder', 2);
    s.fail(at('ops', b), 'locked', 1);
    const first = await scan(s.folder, s.cache, emptyMemory(), opts(0));
    expect(first.complete).toBe(false);
    expect(first.waiting.map((w) => w.failure).sort()).toEqual(['locked', 'placeholder']);
    expect(first.added).toEqual([]);
    expect(first.memory.strays).toEqual({});
    expect(first.memory.wrong).toEqual({});
    const second = await scan(s.folder, s.cache, first.memory, opts(1));
    expect(second.complete).toBe(false);
    expect(second.added.map((x) => x.name)).toEqual([nameOf(b)]);
    const third = await scan(s.folder, s.cache, second.memory, opts(2));
    expect(third.complete).toBe(true);
    expect(third.added.map((x) => x.name)).toEqual([nameOf(a)]);
  });

  it('counts a folder it cannot list as waiting', async () => {
    const s = setup();
    s.put(at('charter', sealed('charter')), sealed('charter'));
    const blocked: FolderFs = { ...s.folder, list: async (rel) => { if (rel === 'charter') throw new FolderError('locked', rel, 'EBUSY'); return s.folder.list(rel); } };
    const r = await scan(blocked, s.cache, emptyMemory(), opts(0));
    expect(r.complete).toBe(false);
    expect(r.waiting).toEqual([{ rel: 'charter', failure: 'locked' }]);
  });
});

describe('scan: the folder away (§9)', () => {
  it('is away without the founding statement and the marker, and not with either', async () => {
    const s = setup();
    const found = sealed('charter');
    expect((await scan(s.folder, s.cache, emptyMemory(), opts(0, { founding: nameOf(found) }))).away).toBe(true);
    s.put(MARKER, new TextEncoder().encode('{"group":"g"}'));
    const withMarker = await scan(s.folder, s.cache, emptyMemory(), opts(0, { founding: nameOf(found) }));
    expect(withMarker.away).toBe(false);
    expect(new TextDecoder().decode(withMarker.marker!)).toBe('{"group":"g"}');
    fs.rmSync(path.join(s.folderRoot, MARKER));
    s.put(at('charter', found), found);
    expect((await scan(s.folder, s.cache, emptyMemory(), opts(0, { founding: nameOf(found) }))).away).toBe(false);
    // The founding statement's name is what counts, not any statement.
    expect((await scan(s.folder, s.cache, emptyMemory(), opts(0, { founding: nameOf(sealed('charter')) }))).away).toBe(true);
  });
});

describe('scan with the stand-in synchronizer and all its faults (a simulation, not a provider)', () => {
  // Found by the first run: a delivery seen cut short has a header that parses, and was taken in and published as a new
  // file. Each style of conflict name, with partial deliveries, placeholders, locks, repeats and strays.
  it.each([['onedrive', 7], ['drive', 11], ['dropbox', 13]] as const)('two devices that write, scan and publish converge on every file, with no stray and no copy left (%s)', async (style, seed) => {
    const base = tempDir('standin');
    const roots = { a: path.join(base, 'a'), b: path.join(base, 'b') };
    const sync = new StandIn(roots, { seed, faults: ALL_FAULTS, style });
    const caches = { a: nodeFolderFs(path.join(base, 'cache-a')), b: nodeFolderFs(path.join(base, 'cache-b')) };
    const memory: Record<'a' | 'b', ScanMemory> = { a: emptyMemory(), b: emptyMemory() };
    const written: Record<string, Uint8Array> = {};
    let now = 0;
    const round = async (dev: 'a' | 'b') => {
      const r = await scan(sync.fsFor(dev), caches[dev], memory[dev], { now, random: () => 0 });
      memory[dev] = r.memory;
      await applyScan(sync.fsFor(dev), caches[dev], r);
      return r;
    };
    for (let i = 0; i < 30; i++) {
      const dev = i % 2 ? 'b' : 'a';
      const place = (['charter', 'ops', 'requests'] as const)[i % 3]!;
      const bytes = sealed(place);
      const rel = at(place, bytes);
      written[rel] = bytes;
      // Each device writes its own files through its port, then publishes them from its cache as a replica would.
      await caches[dev].write(rel, bytes);
      await sync.fsFor(dev).write(rel, bytes).catch(() => undefined);
      sync.step();
      now += 5 * MIN;
      await round('a');
      await round('b');
    }
    let done = { a: false, b: false };
    for (let i = 0; i < 60 && !(done.a && done.b); i++) {
      sync.settle();
      now += 31 * MIN;
      const [ra, rb] = [await round('a'), await round('b')];
      sync.settle();
      done = { a: ra.complete && ra.republish.length === 0 && ra.copies.length === 0, b: rb.complete && rb.republish.length === 0 && rb.copies.length === 0 };
    }
    expect(done).toEqual({ a: true, b: true });
    sync.settle();
    for (const dev of ['a', 'b'] as const) {
      const ours = [...sync.filesOf(dev)].filter(([rel]) => placeOf(rel));
      expect(Object.fromEntries(ours), `${dev}: the folder holds every file under its name`).toEqual(written);
      for (const [rel, bytes] of Object.entries(written)) expect(await caches[dev].read(rel), `${dev} cache: ${rel}`).toEqual(bytes);
      const left = [...sync.filesOf(dev).keys()].filter((rel) => !placeOf(rel) && rel !== MARKER);
      expect(left, `${dev}: no copy is left`).toEqual([]);
    }
  });
});
