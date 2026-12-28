import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase, type Db } from '../db/sqlite';
import { migrate, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { tempDir } from '../testing';
import { FileIntegrityError, FileStore } from './files';

let t: ReturnType<typeof tempDir>;
let db: Db;
let store: FileStore;
beforeEach(async () => {
  t = tempDir(); db = openDatabase(path.join(t.dir, 'w.db')); await migrate(db, WORKSPACE_MIGRATIONS);
  store = new FileStore(db, path.join(t.dir, 'files'));
});
afterEach(() => { db.close(); t.cleanup(); });

const bytes = new TextEncoder().encode('%PDF-1.7 synthetic test document');
const sha = createHash('sha256').update(bytes).digest('hex');

describe('FileStore', () => {
  it('lists the files that are registered and on disk, and leaves out missing, stray and partial ones', () => {
    expect(store.present()).toEqual(new Set());
    const a = store.add(bytes, { mediaType: 'application/pdf' });
    const b = store.add(new TextEncoder().encode('second file'), { mediaType: 'application/pdf' });
    fs.rmSync(store.pathOf(b.hash));
    const stray = 'ab'.repeat(32);
    fs.mkdirSync(path.dirname(store.pathOf(stray)), { recursive: true });
    fs.writeFileSync(store.pathOf(stray), 'not registered');
    fs.writeFileSync(`${store.pathOf(a.hash)}.123456.tmp`, 'partial');
    expect(store.present()).toEqual(new Set([a.hash]));
  });

  it('stores bytes under their SHA-256 and reads them back', () => {
    const r = store.add(bytes, { mediaType: 'application/pdf', originalName: 'a.pdf' });
    expect(r).toEqual({ hash: sha, size: bytes.byteLength, created: true });
    expect(store.pathOf(sha)).toBe(path.join(t.dir, 'files', sha.slice(0, 2), sha));
    expect(Buffer.from(store.read(sha)).equals(Buffer.from(bytes))).toBe(true);
    expect(store.info(sha)).toEqual({ hash: sha, size: bytes.byteLength, mediaType: 'application/pdf', originalName: 'a.pdf' });
  });

  it('stores identical bytes once', () => {
    store.add(bytes, { mediaType: 'application/pdf' });
    expect(store.add(bytes, { mediaType: 'application/pdf' }).created).toBe(false);
    expect(fs.readdirSync(path.join(t.dir, 'files', sha.slice(0, 2)))).toEqual([sha]);
  });

  it('detects a corrupted file instead of returning wrong bytes', () => {
    store.add(bytes, { mediaType: 'application/pdf' });
    fs.writeFileSync(store.pathOf(sha), 'tampered');
    expect(() => store.read(sha)).toThrow(FileIntegrityError);
  });

  it('rejects anything but a hash as a file name (no path traversal)', () => {
    expect(() => store.pathOf('../../etc/passwd')).toThrow('invalid file hash');
    expect(() => store.pathOf(sha.toUpperCase())).toThrow('invalid file hash');
  });

  it('evicts the bytes but keeps the record, and can store them again', () => {
    store.add(bytes, { mediaType: 'application/pdf' });
    expect(store.evict(sha)).toBe(true);
    expect(store.has(sha)).toBe(false);
    expect(store.info(sha)).not.toBeNull();
    expect(store.add(bytes, { mediaType: 'application/pdf' }).created).toBe(true);
    expect(store.evict('0'.repeat(64))).toBe(false);
  });
});

describe('FileStore off the event loop (review M2-02)', () => {
  const big = () => { const b = new Uint8Array(64 * 1024 * 1024); for (let i = 0; i < b.length; i += 4096) b[i] = (i / 4096) & 0xff; return b; };

  it('stores an upload asynchronously, answers other work meanwhile, and stores identical bytes once', async () => {
    const data = big();
    const u = store.begin();
    for (let i = 0; i < data.length; i += 4 * 1024 * 1024) u.append(data.subarray(i, i + 4 * 1024 * 1024));
    let ticks = 0;
    let on = true;
    const spin = () => { if (on) { ticks++; setImmediate(spin); } };
    setImmediate(spin);
    const r = await store.finishAsync(u, { mediaType: 'application/pdf' });
    on = false;
    // 64 MB hashed in 8 MB parts: the loop turned between them.
    expect(ticks).toBeGreaterThanOrEqual(8);
    expect(r).toEqual({ hash: createHash('sha256').update(data).digest('hex'), size: data.length, created: true });
    expect(fs.readdirSync(path.join(t.dir, 'files', 'incoming'))).toEqual([]);
    const again = store.begin();
    again.append(data);
    expect((await store.finishAsync(again, { mediaType: 'application/pdf' })).created).toBe(false);
    expect(fs.readdirSync(path.join(t.dir, 'files', 'incoming'))).toEqual([]);
    expect(Buffer.from(await store.readAsync(r.hash)).equals(Buffer.from(data))).toBe(true);
  });

  it('keeps a file to discard while another upload of the same bytes is being stored (review M4-07)', async () => {
    const data = big();
    const first = store.begin();
    first.append(data);
    const { hash } = await store.finishAsync(first, { mediaType: 'application/pdf' });
    const second = store.begin();
    second.append(data);
    // The second upload is held after sealing (its hash known), before it checks for the stored file.
    const inner = store as unknown as { storeSealed: (...a: unknown[]) => Promise<{ created: boolean }> };
    const storeSealed = inner.storeSealed.bind(store);
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const atGate = new Promise<void>((r) => { reached = r; });
    inner.storeSealed = async (...a: unknown[]) => { reached(); await gate; return storeSealed(...a); };
    const storing = store.finishAsync(second, { mediaType: 'application/pdf' });
    await atGate;
    // A refused import of the first upload tries to discard the file meanwhile: it is kept.
    expect(store.discard(hash)).toBe(false);
    expect(store.info(hash)).not.toBeNull();
    release();
    expect((await storing).created).toBe(false);
    expect(Buffer.from(await store.readAsync(hash)).equals(Buffer.from(data))).toBe(true);
    // With no other upload, the file is removed.
    expect(store.discard(hash)).toBe(true);
    expect(store.info(hash)).toBeNull();
  });

  it('refuses an upload whose file changed after it was written, and leaves nothing behind', async () => {
    const u = store.begin();
    u.append(bytes);
    fs.appendFileSync(u.tmp, 'more');
    await expect(store.finishAsync(u, { mediaType: 'application/pdf' })).rejects.toThrow(FileIntegrityError);
    expect(fs.readdirSync(path.join(t.dir, 'files', 'incoming'))).toEqual([]);
    expect(store.info(sha)).toBeNull();
  });

  it('detects a damaged, shortened or lengthened stored file when reading or copying it', async () => {
    store.add(bytes, { mediaType: 'application/pdf' });
    const out = path.join(t.dir, 'copy');
    expect(await store.copyOut(sha, out)).toEqual({ sha256: sha, size: bytes.byteLength });
    for (const bad of ['tampered with same length!!!!!!!!', 'short', `${Buffer.from(bytes).toString()} and more`]) {
      fs.writeFileSync(store.pathOf(sha), bad);
      await expect(store.readAsync(sha)).rejects.toThrow(FileIntegrityError);
      await expect(store.copyOut(sha, out)).rejects.toThrow(FileIntegrityError);
    }
  });
});
