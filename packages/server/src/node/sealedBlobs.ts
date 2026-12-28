import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { PlaceError, type ObjectPlace } from '@researchbase/core/service/backupPlace';
import { BlobCorruptError, BlobExistsError, BlobKeyError, BlobStoreError, checkBlobKey, type BlobStore } from '../blobs';
import { digest } from './fileBlobs';

/**
 * A group server's files in a place that others administer (REQ-MS-02, ADR 0037). The server stays the authority: the
 * place gets every object encrypted, under a name that is encrypted too, and learns how many there are, how large and
 * when they came. Its recycle bin, versions and search hold nothing that can be read without the server's key.
 *
 * - **Objects.** AES-256-GCM with a random nonce; the object's key is authenticated with it, so that one put in the place
 *   of another is refused.
 * - **Names.** The first two parts of a key are a folder, so that the parts of one upload are listed together. The rest is
 *   encrypted with a nonce made from itself (as SIV does): the same key always has the same name, and a name that the
 *   server did not write is none of its.
 * - **Behaviour** as `FileBlobs`: nothing is replaced, a retried write succeeds, a damaged object is refused, and repaired
 *   by the same bytes. A repair removes the damaged object first: between the two it is absent, which the server treats alike.
 */
const MAGIC = Buffer.from('RBSO1\n', 'latin1');
const [NONCE, TAG, IV] = [12, 16, 16];
const ENDING = '.rbo';
/** Says which server's files these are; its name already tells whether the key is the right one. */
const MARK = 'researchbase-store';

/**
 * How a name is written: hex for SharePoint (as since ADR 0037), or base32 for a synchronized folder, whose paths count
 * against the 260 characters of Windows (ADR 0058 §7, review R5-4a-10). Both are lowercase letters and digits only.
 */
export type NameForm = 'hex' | 'base32';
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function toB32(b: Buffer): string {
  let out = '';
  let [bits, value] = [0, 0];
  for (const x of b) {
    value = (value << 8) | x;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  return bits ? out + B32[(value << (5 - bits)) & 31] : out;
}
function fromB32(s: string): Buffer | null {
  const out: number[] = [];
  let [bits, value] = [0, 0];
  for (const c of s) {
    const v = B32.indexOf(c);
    if (v < 0) return null;
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
    value &= (1 << bits) - 1;
  }
  // Only the form toB32 writes: the bits left over are zero.
  return value === 0 && bits < 5 ? Buffer.from(out) : null;
}
const FORMS: Record<NameForm, { write: (b: Buffer) => string; read: (s: string) => Buffer | null; shape: RegExp }> = {
  hex: { write: (b) => b.toString('hex'), read: (s) => Buffer.from(s, 'hex'), shape: /^(?:[0-9a-f]{2}){17,}$/ },
  base32: { write: toB32, read: fromB32, shape: /^[a-z2-7]{28,}$/ },
};

const derived = (key: Uint8Array, what: string) => Buffer.from(hkdfSync('sha256', key, new Uint8Array(), `researchbase-server-files/1 ${what}`, 32));

export class SealedBlobs implements BlobStore {
  private readonly keys: { data: Buffer; name: Buffer; iv: Buffer };
  private readonly form: (typeof FORMS)[NameForm];
  /** What the place is called in what the server says: a SharePoint library, or a synchronized folder. */
  /** What the place is called in messages. */
  readonly word: string;

  constructor(private readonly place: ObjectPlace, key: Uint8Array, names: NameForm = 'hex') {
    if (key.byteLength !== 32) throw new Error('a key of 32 bytes');
    this.form = FORMS[names];
    this.word = names === 'base32' ? 'shared folder' : 'library';
    this.keys = { data: derived(key, 'data'), name: derived(key, 'name'), iv: derived(key, 'name iv') };
  }

  private ivOf = (folder: string | null, rest: string) => createHmac('sha256', this.keys.iv).update(`${folder ?? ''}\n${rest}`).digest().subarray(0, IV);

  private where(key: string): [string | null, string] {
    const parts = checkBlobKey(key).split('/');
    const folder = parts.length > 2 ? `${parts[0]}.${parts[1]}` : null;
    const rest = (folder === null ? parts : parts.slice(2)).join('/');
    const iv = this.ivOf(folder, rest);
    const c = createCipheriv('aes-256-ctr', this.keys.name, iv);
    return [folder, this.form.write(Buffer.concat([iv, c.update(rest, 'utf8'), c.final()])) + ENDING];
  }

  /** The key of a name this server wrote, or null. */
  private keyOf(folder: string | null, name: string): string | null {
    const body = name.endsWith(ENDING) ? name.slice(0, -ENDING.length) : '';
    const b = this.form.shape.test(body) ? this.form.read(body) : null;
    if (!b || b.byteLength <= IV) return null;
    const iv = b.subarray(0, IV);
    const d = createDecipheriv('aes-256-ctr', this.keys.name, iv);
    const rest = Buffer.concat([d.update(b.subarray(IV)), d.final()]).toString('latin1');
    return timingSafeEqual(iv, this.ivOf(folder, rest)) ? (folder === null ? rest : `${folder.replace('.', '/')}/${rest}`) : null;
  }

  private seal(key: string, bytes: Uint8Array): Uint8Array {
    const nonce = randomBytes(NONCE);
    const c = createCipheriv('aes-256-gcm', this.keys.data, nonce).setAAD(Buffer.concat([MAGIC, Buffer.from(key)]));
    return new Uint8Array(Buffer.concat([MAGIC, nonce, c.update(bytes), c.final(), c.getAuthTag()]));
  }

  private open(key: string, sealed: Uint8Array): Uint8Array {
    const b = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
    try {
      if (b.byteLength < MAGIC.byteLength + NONCE + TAG || !b.subarray(0, MAGIC.byteLength).equals(MAGIC)) throw new Error('another form');
      const at = MAGIC.byteLength + NONCE;
      const d = createDecipheriv('aes-256-gcm', this.keys.data, b.subarray(MAGIC.byteLength, at)).setAAD(Buffer.concat([MAGIC, Buffer.from(key)])).setAuthTag(b.subarray(-TAG));
      return new Uint8Array(Buffer.concat([d.update(b.subarray(at, -TAG)), d.final()]));
    } catch {
      throw new BlobCorruptError('The stored object is damaged.');
    }
  }

  /** What the place refuses says nothing about an object: it is told apart from one that is missing or damaged. */
  private async ask<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (e) {
      if (e instanceof PlaceError && e.code !== 'exists') throw new BlobStoreError(e.code === 'full' ? 'full' : 'unavailable', e.message);
      throw e;
    }
  }

  async put(key: string, bytes: Uint8Array, opts: { sha256?: string } = {}): Promise<{ size: number }> {
    const [folder, name] = this.where(key);
    if (opts.sha256 !== undefined && (!/^[0-9a-f]{64}$/.test(opts.sha256) || key.split('/').pop() !== opts.sha256)) {
      throw new BlobKeyError('A digest is accepted only with a content-addressed key: its last segment must be the digest.');
    }
    if (opts.sha256 !== undefined && digest(bytes) !== opts.sha256) throw new BlobCorruptError('The bytes sent do not match their digest.');
    const send = async () => {
      try {
        await this.ask(() => this.place.put(folder, name, this.seal(key, bytes)));
        return true;
      } catch (e) {
        if (e instanceof PlaceError) return false;
        throw e;
      }
    };
    if (!(await send())) {
      if (!opts.sha256) throw new BlobExistsError('The object exists.');
      const there = await this.get(key, { sha256: opts.sha256 }).catch((e: unknown) => { if (e instanceof BlobCorruptError) return null; throw e; });
      if (!there) {
        await this.ask(() => this.place.remove(folder, name));
        if (!(await send())) throw new BlobStoreError('unavailable', 'Somebody else is writing this object.');
      }
    }
    return { size: bytes.byteLength };
  }

  async get(key: string, opts: { sha256?: string } = {}): Promise<Uint8Array | null> {
    const [folder, name] = this.where(key);
    const sealed = await this.ask(() => this.place.get(folder, name));
    if (!sealed) return null;
    const bytes = this.open(key, sealed);
    if (opts.sha256 && digest(bytes) !== opts.sha256) throw new BlobCorruptError('The stored object is damaged.');
    return bytes;
  }

  async delete(key: string): Promise<void> {
    const [folder, name] = this.where(key);
    await this.ask(() => this.place.remove(folder, name));
  }

  async list(prefix: string): Promise<string[]> {
    const parts = prefix ? checkBlobKey(prefix).split('/') : [];
    const known = (folder: string | null, names: string[]) => names.flatMap((n) => this.keyOf(folder, n) ?? []);
    const out: string[] = [];
    let folders: string[];
    if (parts.length > 1) folders = [`${parts[0]}.${parts[1]}`];
    else {
      const top = await this.ask(() => this.place.list(null));
      out.push(...known(null, top.files).filter((k) => k !== MARK));
      folders = top.folders.filter((f) => /^[a-z0-9_-]+\.[a-z0-9_-]+$/.test(f));
    }
    for (const f of folders) if (!parts.length || f.startsWith(`${parts[0]}.`)) out.push(...known(f, (await this.ask(() => this.place.list(f))).files));
    return out.filter((k) => !prefix || k.startsWith(`${prefix}/`)).sort();
  }

  /**
   * Whether this place is this server's, asked before it is used: with another key file every object would seem to be
   * missing. An empty place is taken when `mayBeNew`. Null when all is well, or what is wrong.
   */
  async check(mayBeNew: boolean): Promise<string | null> {
    const mark = async () => { await this.put(MARK, Buffer.from('The files of a ResearchBase group server.\n')); return null; };
    try {
      if (await this.get(MARK)) return null;
    } catch (e) {
      if (!(e instanceof BlobCorruptError)) throw e;
      // Its name comes from this key, so the library is this server's. It says nothing of any file (review M45-10).
      await this.delete(MARK);
      return mark();
    }
    const top = await this.ask(() => this.place.list(null));
    let others = top.files.length > 0;
    for (const f of top.folders) {
      const { files } = await this.ask(() => this.place.list(f));
      // The mark was removed, but a name that opens with this key was written with it: the library is this server's (review M44-02).
      if (files.some((n) => this.keyOf(f, n) !== null)) return mark();
      others ||= files.length > 0;
    }
    // Folders whose objects were removed stay behind and say nothing.
    if (others) return `The ${this.word} holds something that this server did not write with this key file. Use the key file of these files, or an empty ${this.word}.`;
    if (!mayBeNew) return `The ${this.word} is empty, but the database names files. Copy them there with the command “move-files”.`;
    return mark();
  }
}
