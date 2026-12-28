import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { B64URL_32, B64URL_64, commitmentOf, keySignInText, serverProofText } from '@researchbase/domain/keyAccounts';
import type { Protector } from './secretVault';

/**
 * This computer's own keys for group servers that sign in without a provider (ADR 0052 §1). One Ed25519 key for each
 * pinned server key, made here and never sent: the main process signs one labelled form, for a server that has just
 * proved its key for the address the desktop connects to. No RPC method reaches this class; the core asks the main
 * process through its own channel (`hostRequests.ts`).
 *
 * - **A file of its own** (ADR52R-06): `device-keys.bin`, encrypted as a whole with the operating system's protection,
 *   and its previous copy `device-keys.bin.prev`. A new file is read back before it takes the place of the old one, so a
 *   write cut short leaves the previous copy whole. Older builds never open it.
 * - **The values of the check codes** are kept beside the key, not with a group's copy (ADR52S-02): each is made for one
 *   membership and never committed again.
 * - **The last session** at each server lives in a plain file of its own (`device-sessions.json`), written at every
 *   sign-in, so the key file is written only when a key or a value changes (ADR52S-06). It is no secret: the server
 *   knows it, and it opens nothing.
 * - **Kept when a group's copy is removed** (ADR52R-02); deleted only by `forget`, which the core calls on the person's
 *   explicit choice, as the last group of that server is removed (review R4-W5S2-03).
 * - **When it cannot be read here** (another account of this computer, a copied folder, both copies damaged), the person
 *   may choose to start again: `startAgain` renames the files, so nothing is deleted, and the next join makes a new key
 *   (review R4-W5S2-01). Without that choice nothing is overwritten.
 */
export interface KeyEntry {
  /** PKCS #8, base64url. */
  privateKey: string;
  publicKey: string;
  /** Check values by their commitment: the membership once the server named it. */
  values: Record<string, { value: string; tag?: string; workspaceId?: string; memberId?: string }>;
}
interface KeyFile { v: 1; keys: Record<string, KeyEntry> }

/** How long a value given for a server's proof stays usable. */
export const PROOF_TTL_MS = 2 * 60_000;
const NONCE_LABEL = 'researchbase-sign-in/1';
const ID = /^[A-Za-z0-9_-]{22}$/;
const MOST_VALUES = 200;

export class DeviceKeyError extends Error {
  constructor(readonly code: 'no-protection' | 'unreadable' | 'no-proof' | 'invalid' | 'no-key', message: string) {
    super(message);
  }
}

const sha256 = async (d: Uint8Array) => new Uint8Array(crypto.createHash('sha256').update(d).digest());
const b64url = (b: Uint8Array | Buffer) => Buffer.from(b).toString('base64url');

/** An origin as the desktop connects to it: https, or http on this computer only. */
function origin(text: string): string {
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    throw new DeviceKeyError('invalid', 'not an address');
  }
  const here = u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if ((u.protocol !== 'https:' && !here) || u.origin !== text) throw new DeviceKeyError('invalid', 'not an address');
  return text;
}
function serverKey(text: string): string {
  if (!B64URL_32.test(text)) throw new DeviceKeyError('invalid', 'not a server key');
  return text;
}

/** The nonce a sign-in at `origin` binds to its challenge, as the server computes it (`sessions.ts` `boundNonce`). */
export function boundNonce(challenge: string, at: string): string {
  return b64url(crypto.createHash('sha256').update(`${NONCE_LABEL}\n${at}\n${challenge}`).digest());
}

export class DeviceKeys {
  private readonly proofs = new Map<string, { value: string; until: number }>();
  private toldUnreadable = false;

  constructor(
    private readonly dir: string,
    private readonly protector: Protector,
    private readonly log: (text: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  get file(): string {
    return path.join(this.dir, 'device-keys.bin');
  }

  /** Whether keys can be kept: without the operating system's protection, joining this way is refused (ADR 0052 §1). */
  available(): boolean {
    return this.protector.available();
  }

  /** The public key for a server key, or null when this computer has none. Throws when the file cannot be read. */
  publicKey(forServer: string): string | null {
    return this.read().keys[serverKey(forServer)]?.publicKey ?? null;
  }

  /** A fresh random value for the server's proof at `at` (ADR52R-04). */
  proofValue(at: string, forServer: string): string {
    const value = b64url(crypto.randomBytes(32));
    this.proofs.set(`${origin(at)}\n${serverKey(forServer)}`, { value, until: this.now() + PROOF_TTL_MS });
    return value;
  }

  /**
   * Signs a sign-in at `at`, only after the server proved, with the pinned key, that it is that server at that address:
   * the proof's signature over the value given just before, and the origin this signature binds to. `create`: make a
   * key when there is none (a first join); otherwise there is nothing to sign with.
   */
  async sign(o: { origin: string; serverKey: string; proof: string; challenge: string; create: boolean }): Promise<{ publicKey: string; signature: string } | null> {
    const at = origin(o.origin);
    const pinned = serverKey(o.serverKey);
    if (!B64URL_64.test(o.proof) || typeof o.challenge !== 'string' || !o.challenge || o.challenge.length > 200) throw new DeviceKeyError('invalid', 'not a proof or a challenge');
    const slot = `${at}\n${pinned}`;
    const given = this.proofs.get(slot);
    // One proof, one signature.
    this.proofs.delete(slot);
    if (!given || given.until < this.now() || !verify(pinned, serverProofText(at, given.value), o.proof)) {
      this.log('a group server did not prove its key; nothing was signed');
      throw new DeviceKeyError('no-proof', 'The server did not prove that it is the one you joined. Nothing was sent.');
    }
    if (!this.available()) throw new DeviceKeyError('no-protection', 'no protection');
    const file = this.read();
    const entry = file.keys[pinned] ?? (o.create ? this.made(file, pinned) : null);
    if (!entry) return null;
    const key = crypto.createPrivateKey({ key: Buffer.from(entry.privateKey, 'base64url'), format: 'der', type: 'pkcs8' });
    const signature = b64url(crypto.sign(null, Buffer.from(keySignInText(boundNonce(o.challenge, at))), key));
    return { publicKey: entry.publicKey, signature };
  }

  /**
   * A new value for a membership about to be made; its commitment goes to the server, the value stays here. Makes the
   * key for a first join: nothing of it is sent until a server has proved itself (`sign`). `tag` names what the value is
   * for (a hash of an invitation's secret): a retry of the same join after a lost answer gets the same value back, as long
   * as it is bound to no membership, so the server's first commitment still matches. Once bound, never again.
   */
  async commit(forServer: string, tag?: string): Promise<string> {
    const pinned = serverKey(forServer);
    if (tag !== undefined && !/^[0-9a-f]{64}$/.test(tag)) throw new DeviceKeyError('invalid', 'not a tag');
    if (!this.available()) throw new DeviceKeyError('no-protection', 'no protection');
    let file = this.read();
    if (!file.keys[pinned]) {
      this.made(file, pinned);
      file = this.read();
    }
    const entry = file.keys[pinned]!;
    const again = tag ? Object.entries(entry.values).find(([, v]) => v.tag === tag && !v.memberId) : undefined;
    if (again) return again[0];
    const value = b64url(crypto.randomBytes(32));
    const commitment = await commitmentOf(sha256, value);
    const values = Object.entries(entry.values);
    // Values never bound to a membership are the oldest to go, past a bound.
    const unbound = values.filter(([, v]) => !v.memberId);
    const kept = values.length >= MOST_VALUES ? values.filter(([c]) => c !== unbound[0]?.[0]) : values;
    this.write({ ...file, keys: { ...file.keys, [pinned]: { ...entry, values: { ...Object.fromEntries(kept), [commitment]: { value, ...(tag ? { tag } : {}) } } } } });
    return commitment;
  }

  /** Makes and keeps a key for a server key. */
  private made(file: KeyFile, pinned: string): KeyEntry {
    const pair = crypto.generateKeyPairSync('ed25519');
    const entry: KeyEntry = {
      privateKey: b64url(pair.privateKey.export({ format: 'der', type: 'pkcs8' })),
      publicKey: (pair.publicKey.export({ format: 'jwk' }) as { x: string }).x,
      values: {},
    };
    this.write({ ...file, keys: { ...file.keys, [pinned]: entry } });
    return entry;
  }

  /** The membership the server named for a commitment: bound once, never to another. */
  bind(forServer: string, commitment: string, workspaceId: string, memberId: string): void {
    const pinned = serverKey(forServer);
    if (!B64URL_32.test(commitment) || !ID.test(workspaceId) || !ID.test(memberId)) throw new DeviceKeyError('invalid', 'not a membership');
    const file = this.read();
    const entry = file.keys[pinned];
    const v = entry?.values[commitment];
    if (!entry || !v) throw new DeviceKeyError('no-key', 'no such commitment');
    if (v.memberId) {
      if (v.workspaceId === workspaceId && v.memberId === memberId) return;
      throw new DeviceKeyError('invalid', 'this value belongs to another membership');
    }
    this.write({ ...file, keys: { ...file.keys, [pinned]: { ...entry, values: { ...entry.values, [commitment]: { ...v, workspaceId, memberId } } } } });
  }

  /** The value bound to a membership, to send once and to make the check code from; null when there is none. */
  value(forServer: string, workspaceId: string, memberId: string): string | null {
    const entry = this.read().keys[serverKey(forServer)];
    return Object.values(entry?.values ?? {}).find((v) => v.workspaceId === workspaceId && v.memberId === memberId)?.value ?? null;
  }

  /** Deletes the key for a server, on the person's explicit choice; its previous copy too, so a damaged file cannot bring it back. */
  forget(forServer: string): void {
    const pinned = serverKey(forServer);
    const file = this.read();
    if (file.keys[pinned]) {
      const keys = { ...file.keys };
      delete keys[pinned];
      this.write({ ...file, keys });
      retrying(() => fs.copyFileSync(this.file, `${this.file}.prev`));
    }
    this.setSession(pinned, null);
  }

  /**
   * Whether the file of keys can be read here: false when it exists and neither it nor its previous copy can. Without the
   * system's protection it is neither: that is thrown as `no-protection`, since the keys may be whole (review R4-W5S2b-01).
   */
  readable(): boolean {
    try {
      this.read();
      return true;
    } catch (e) {
      if (e instanceof DeviceKeyError && e.code === 'unreadable') return false;
      throw e;
    }
  }

  /**
   * Starts again with no keys, on the person's explicit choice, where the file of keys cannot be read here. The files
   * are renamed with the time, not deleted: where they were made they can still be read. Refused while they can be read,
   * and while the system's protection is not available (`no-protection`, from `read`), so a key that works is never set
   * aside this way.
   */
  startAgain(): void {
    if (this.readable()) throw new DeviceKeyError('invalid', 'the keys can be read here; nothing was set aside');
    const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, '-');
    for (const name of ['device-keys.bin', 'device-keys.bin.prev', 'device-sessions.json']) {
      const from = path.join(this.dir, name);
      if (fs.existsSync(from)) retrying(() => fs.renameSync(from, path.join(this.dir, `${name}.unreadable-${stamp}`)));
    }
    this.proofs.clear();
    this.log('this computer’s keys for group servers could not be read; on the person’s choice they were set aside and a new key will be made');
  }

  lastSession(forServer: string): string | null {
    const s = this.sessions()[serverKey(forServer)];
    return typeof s === 'string' && ID.test(s) ? s : null;
  }

  setSession(forServer: string, session: string | null): void {
    const pinned = serverKey(forServer);
    if (session !== null && !ID.test(session)) throw new DeviceKeyError('invalid', 'not a session');
    const all = this.sessions();
    if (session === null) delete all[pinned];
    else all[pinned] = session;
    writeAtomically(path.join(this.dir, 'device-sessions.json'), Buffer.from(JSON.stringify(all)));
  }

  private sessions(): Record<string, string> {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(this.dir, 'device-sessions.json'), 'utf8')) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  /** The key file, or its previous copy when it is damaged; empty when neither exists. Throws when neither can be read. */
  read(): KeyFile {
    // Without the system's protection nothing can be decrypted, however whole the file: said as that, never as a damaged
    // or foreign file, which would offer to set working keys aside (review R4-W5S2b-01).
    if (!this.available() && (fs.existsSync(this.file) || fs.existsSync(`${this.file}.prev`))) throw new DeviceKeyError('no-protection', 'no protection');
    const current = this.readOne(this.file);
    if (current !== 'damaged' && current !== 'missing') return current;
    const previous = this.readOne(`${this.file}.prev`);
    if (previous !== 'damaged' && previous !== 'missing') {
      if (current === 'damaged') this.log('the file of this computer’s keys was damaged; its previous copy was read');
      return previous;
    }
    if (current === 'missing' && previous === 'missing') return { v: 1, keys: {} };
    // Said once: the window asks whether the keys can be read at every change it shows (review R4-W5S2b-03).
    if (!this.toldUnreadable) this.log('the file of this computer’s keys cannot be read on this computer');
    this.toldUnreadable = true;
    throw new DeviceKeyError('unreadable', 'This computer’s keys for group servers cannot be read here.');
  }

  private readOne(file: string): KeyFile | 'missing' | 'damaged' {
    let data: Buffer;
    try {
      data = retrying(() => fs.readFileSync(file));
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'damaged';
    }
    try {
      const v = JSON.parse(this.protector.decrypt(data)) as Partial<KeyFile>;
      if (v.v === 1 && v.keys && typeof v.keys === 'object') return v as KeyFile;
    } catch { /* below */ }
    return 'damaged';
  }

  private write(file: KeyFile): void {
    if (!this.available()) throw new DeviceKeyError('no-protection', 'no protection');
    const data = this.protector.encrypt(JSON.stringify(file));
    const next = `${this.file}.new`;
    fs.mkdirSync(this.dir, { recursive: true });
    writeFile(next, data);
    // Read back before it takes the place of anything: a write cut short leaves the earlier files as they were.
    if (this.readOne(next) === 'damaged') throw new DeviceKeyError('unreadable', 'the new key file could not be read back');
    if (fs.existsSync(this.file) && this.readOne(this.file) !== 'damaged') retrying(() => fs.copyFileSync(this.file, `${this.file}.prev`));
    retrying(() => fs.renameSync(next, this.file));
  }
}

function verify(publicKey: string, text: string, signature: string): boolean {
  try {
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
    return crypto.verify(null, Buffer.from(text), key, Buffer.from(signature, 'base64url'));
  } catch {
    return false;
  }
}

function writeFile(file: string, data: Buffer): void {
  const fd = fs.openSync(file, 'w', 0o600);
  try {
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function writeAtomically(file: string, data: Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFile(`${file}.new`, data);
  retrying(() => fs.renameSync(`${file}.new`, file));
}

/**
 * Again a few times when Windows says a file is in use: a scanner may hold it for a moment after it was closed (as the
 * vault does, `secretVault.ts`). A file held that long is not taken for a damaged one (review R4-W5S2-08).
 */
export function retrying<T>(f: () => T, waits: readonly number[] = [50, 200, 800]): T {
  for (const wait of waits) {
    try {
      return f();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
  return f();
}
