import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import fs from 'node:fs';

/**
 * One encrypted file that holds several others (ADR 0022): a header, then frames, each sealed with AES-256-GCM under a key
 * made for this file alone (HKDF from the backup key and a random salt). A frame's nonce is its position and the header is
 * authenticated with each, so a frame changed, left out, moved or taken from another file is refused; the last frame says
 * that it is the last, so a file cut short is refused too. Used for the backups of a group's server and for the copies of
 * a personal library that go to another place.
 */
export interface SealedKind {
  /** Six characters at the beginning. */
  magic: string;
  /** Separates the keys of one kind from those of another, also where both were made from the same bytes. */
  label: string;
  foreign: string;
}
const KEY_ID = 8;
const SALT = 32;
const TAG = 16;
/** The most one frame carries. */
const PIECE = 1024 * 1024;
const ENTRY = 1;
const DATA = 2;
const END = 3;

export class SealedFileError extends Error {}
const DAMAGED = 'The backup is damaged or incomplete. Use another one.';

const magicOf = (kind: SealedKind) => Buffer.from(kind.magic, 'latin1');
export const sealedKeyId = (kind: SealedKind, key: Uint8Array): Buffer => createHash('sha256').update(`${kind.label} key id`).update(key).digest().subarray(0, KEY_ID);
const fileKey = (kind: SealedKind, key: Uint8Array, salt: Uint8Array) => Buffer.from(hkdfSync('sha256', key, salt, `${kind.label}/1`, 32));
const nonce = (n: number) => {
  const b = Buffer.alloc(12);
  b.writeBigUInt64BE(BigInt(n), 4);
  return b;
};

/** A new file that must not exist yet. `finish` flushes it to disk; `abandon` closes it unfinished. */
export class SealedWriter<E extends { size: number }> {
  private fd: number | null;
  private readonly key: Buffer;
  private readonly header: Buffer;
  private count = 0;
  private left = 0;

  constructor(file: string, key: Uint8Array, kind: SealedKind) {
    const salt = randomBytes(SALT);
    this.header = Buffer.concat([magicOf(kind), sealedKeyId(kind, key), salt]);
    this.key = fileKey(kind, key, salt);
    this.fd = fs.openSync(file, 'wx', 0o600);
    this.write(this.header);
  }

  entry(e: E, pieces: Iterable<Uint8Array>): void {
    this.begin(e);
    for (const p of pieces) this.piece(p);
    this.end();
  }

  /** An entry in steps, for a caller that has other things to do between its pieces. */
  begin(e: E): void {
    this.frame(ENTRY, Buffer.from(JSON.stringify(e)));
    this.left = e.size;
  }
  piece(p: Uint8Array): void {
    if ((this.left -= p.byteLength) < 0) this.end();
    for (let at = 0; at < p.byteLength; at += PIECE) this.frame(DATA, p.subarray(at, at + PIECE));
  }
  end(): void {
    if (this.left !== 0) throw new SealedFileError('A file changed while it was copied. Try again.');
  }

  /** `flush`: not for a file that only lives until it was sent. */
  finish(about: object, flush = true): void {
    this.frame(END, Buffer.from(JSON.stringify(about)));
    if (flush) fs.fsyncSync(this.fd!);
    this.abandon();
  }

  abandon(): void {
    if (this.fd !== null) fs.closeSync(this.fd);
    this.fd = null;
  }

  private frame(type: number, plain: Uint8Array): void {
    const c = createCipheriv('aes-256-gcm', this.key, nonce(this.count++));
    c.setAAD(this.header);
    const sealed = Buffer.concat([c.update(Buffer.from([type])), c.update(plain), c.final(), c.getAuthTag()]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(sealed.byteLength);
    this.write(length);
    this.write(sealed);
  }

  private write(b: Uint8Array): void {
    for (let at = 0; at < b.byteLength;) at += fs.writeSync(this.fd!, b, at, b.byteLength - at);
  }
}

/** What is done with an entry: each piece as it comes, then `end`; `abandon` instead when the file is refused. */
export interface EntrySink { piece(p: Uint8Array): void; end(): void | Promise<void>; abandon?(): void }

/** Which key a file was sealed with, or null when it is none of this kind. Nothing of it is checked yet. */
export function keyIdOf(file: string, kind: SealedKind): Buffer | null {
  const fd = fs.openSync(file, 'r');
  try {
    const magic = magicOf(kind);
    const b = Buffer.alloc(magic.length + KEY_ID);
    return fs.readSync(fd, b, 0, b.length, 0) === b.length && b.subarray(0, magic.length).equals(magic) ? b.subarray(magic.length) : null;
  } finally {
    fs.closeSync(fd);
  }
}

/** Reads a whole file, every byte of it checked, and returns what its last frame says. */
export async function readSealed<E extends { size: number }>(file: string, key: Uint8Array, kind: SealedKind, open: (e: E) => EntrySink, pause?: () => Promise<void>): Promise<unknown> {
  const fd = fs.openSync(file, 'r');
  const magic = magicOf(kind);
  const HEADER = magic.length + KEY_ID + SALT;
  let now: { sink: EntrySink; left: number } | null = null;
  try {
    const take = (n: number): Buffer => {
      const b = Buffer.alloc(n);
      let at = 0;
      while (at < n) {
        const got = fs.readSync(fd, b, at, n - at, null);
        if (!got) throw new SealedFileError(DAMAGED);
        at += got;
      }
      return b;
    };
    const total = fs.fstatSync(fd).size;
    if (total < HEADER) throw new SealedFileError(kind.foreign);
    const header = take(HEADER);
    if (!header.subarray(0, magic.length).equals(magic)) throw new SealedFileError(kind.foreign);
    if (!header.subarray(magic.length, magic.length + KEY_ID).equals(sealedKeyId(kind, key))) throw new SealedFileError('This backup was made with another backup key. Choose the key file that was saved with it.');
    const k = fileKey(kind, key, header.subarray(magic.length + KEY_ID));
    let read = HEADER;
    for (let n = 0; ; n++) {
      await pause?.();
      const size = take(4).readUInt32BE();
      if (size < TAG + 1 || size > PIECE * 8 + TAG) throw new SealedFileError(DAMAGED);
      const sealed = take(size);
      read += 4 + size;
      const d = createDecipheriv('aes-256-gcm', k, nonce(n));
      d.setAAD(header);
      d.setAuthTag(sealed.subarray(size - TAG));
      let plain: Buffer;
      try {
        plain = Buffer.concat([d.update(sealed.subarray(0, size - TAG)), d.final()]);
      } catch {
        throw new SealedFileError(DAMAGED);
      }
      const type = plain[0];
      const body = plain.subarray(1);
      if (type === DATA) {
        if (!now || body.byteLength > now.left) throw new SealedFileError(DAMAGED);
        now.sink.piece(body);
        now.left -= body.byteLength;
        continue;
      }
      if (now) {
        if (now.left) throw new SealedFileError(DAMAGED);
        await now.sink.end();
        now = null;
      }
      if (type === END) {
        if (read !== total) throw new SealedFileError(DAMAGED);
        return JSON.parse(body.toString('utf8'));
      }
      const e = JSON.parse(body.toString('utf8')) as E;
      now = { sink: open(e), left: e.size };
    }
  } finally {
    now?.sink.abandon?.();
    fs.closeSync(fd);
  }
}
