import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { deviceIdOf, formOf, isPublicKeys, publicOf, signedText, type PublicKeys } from '@researchbase/core/folder/identity';
import { openWrap, type WrapPayload } from '@researchbase/core/folder/wrap';
import { retrying } from './deviceKeys';
import type { Protector } from './secretVault';

/**
 * This computer's device keys for groups kept in a shared folder (ADR 0062 §8): per group and device, an Ed25519 key to
 * sign and an X25519 key to receive wrapped keys, made here and never sent. The core never sees them: it asks main to
 * sign one of the three labelled forms (`rb-folder-statement/1`, `-pack/1`, `-request/1`) or to open a wrap, through the
 * two processes' own channel (`hostRequests.ts`).
 *
 * - **A file of its own**, `folder-keys.bin`, encrypted as a whole with the operating system's protection, with its
 *   previous copy; separate from `device-keys.bin` (servers' keys, ADR 0052). A new file is read back before it takes
 *   the place of the old one.
 * - **One key per attempt to join** (contract 5): `make` always makes a new key; a key that signed one request is never
 *   used for another request.
 * - **Signs only what it can read as its own form:** exactly a labelled canonical object (`formOf`), whose keys are this
 *   key's, and, for a statement or a pack, whose signer or device is this key's device. Anything else is refused.
 * - **Kept until the person removes the group's copy** (`forget`).
 */

interface Entry {
  group: string;
  /** PKCS #8, base64url. */
  sign: string;
  box: string;
  keys: PublicKeys;
  /** Whether this key has signed its one request (contract 5). */
  requested?: boolean;
}
interface KeyFile { v: 1; devices: Record<string, Entry> }

export class FolderKeyError extends Error {
  constructor(readonly code: 'no-protection' | 'unreadable' | 'invalid' | 'no-key' | 'refused', message: string) {
    super(message);
  }
}

const b64url = (b: Buffer) => b.toString('base64url');
const GROUP = /^[A-Za-z0-9_-]{1,64}$/;
const DEVICE = /^[0-9a-f]{64}$/;

export class FolderKeys {
  constructor(private readonly dir: string, private readonly protector: Protector, private readonly log: (text: string) => void) {}

  get file(): string {
    return path.join(this.dir, 'folder-keys.bin');
  }

  available(): boolean {
    return this.protector.available();
  }

  /** A new device key for `group`; returns its device id and public keys. */
  make(group: string): { device: string; keys: PublicKeys } {
    if (!GROUP.test(group)) throw new FolderKeyError('invalid', 'not a group id');
    if (!this.available()) throw new FolderKeyError('no-protection', 'no protection');
    const sign = crypto.generateKeyPairSync('ed25519');
    const box = crypto.generateKeyPairSync('x25519');
    const keys = { sign: publicOf(sign.publicKey), box: publicOf(box.publicKey) };
    const device = deviceIdOf(keys);
    const file = this.read();
    const der = (k: crypto.KeyObject) => b64url(k.export({ format: 'der', type: 'pkcs8' }));
    this.write({ ...file, devices: { ...file.devices, [device]: { group, sign: der(sign.privateKey), box: der(box.privateKey), keys } } });
    return { device, keys };
  }

  /** The device ids this computer holds for a group. */
  devices(group: string): string[] {
    return Object.entries(this.read().devices).filter(([, e]) => e.group === group).map(([d]) => d);
  }

  /** The public keys of a device held here, or null. */
  keysOf(device: string): PublicKeys | null {
    return this.read().devices[device]?.keys ?? null;
  }

  /**
   * Signs `text`, the signed text of a form (`signedText`), with the device's key. Refused unless it is exactly a
   * labelled canonical object carrying this key's public keys; a statement must name this device as its signer, a pack
   * as its device; a request is signed once per key.
   */
  sign(device: string, text: Buffer): string {
    if (!DEVICE.test(device)) throw new FolderKeyError('invalid', 'not a device id');
    const file = this.read();
    const entry = file.devices[device];
    if (!entry) throw new FolderKeyError('no-key', 'no such device here');
    const f = formOf(text);
    if (!f) throw new FolderKeyError('refused', 'not a form this computer signs');
    const o = f.object;
    const own = isPublicKeys(o.keys) && o.keys.sign === entry.keys.sign && o.keys.box === entry.keys.box;
    const names = f.form === 'statement' ? o.signer === device : f.form === 'pack' ? o.device === device : o.group === entry.group;
    if (!own || !names || o.group !== undefined && o.group !== entry.group) {
      this.log('a folder group asked to sign a form that is not this device\u2019s; nothing was signed');
      throw new FolderKeyError('refused', 'not this device\u2019s form');
    }
    if (f.form === 'request') {
      if (entry.requested) throw new FolderKeyError('refused', 'this key has already signed its request');
      this.write({ ...file, devices: { ...file.devices, [device]: { ...entry, requested: true } } });
    }
    const key = crypto.createPrivateKey({ key: Buffer.from(entry.sign, 'base64url'), format: 'der', type: 'pkcs8' });
    // Signed exactly as the core checks it: the same text `signedText` gives.
    if (!signedText(f.form, o).equals(text)) throw new FolderKeyError('refused', 'not a form this computer signs');
    return b64url(crypto.sign(null, text, key));
  }

  /** Opens a wrap addressed to a device held here: the charter key and the epoch keys it gives, or null. */
  unwrap(device: string, wrap: Buffer): WrapPayload | null {
    const entry = this.read().devices[device];
    if (!entry) throw new FolderKeyError('no-key', 'no such device here');
    const box = crypto.createPrivateKey({ key: Buffer.from(entry.box, 'base64url'), format: 'der', type: 'pkcs8' });
    const opened = openWrap(box, wrap);
    if (!opened || opened.header.device !== device || opened.header.group !== entry.group) return null;
    return opened.payload;
  }

  /** Deletes a group's keys, on the person's explicit choice (its copy removed); the previous copy too. */
  forget(group: string): void {
    const file = this.read();
    const devices = Object.fromEntries(Object.entries(file.devices).filter(([, e]) => e.group !== group));
    if (Object.keys(devices).length === Object.keys(file.devices).length) return;
    this.write({ ...file, devices });
    retrying(() => fs.copyFileSync(this.file, `${this.file}.prev`));
  }

  /** The key file, or its previous copy when it is damaged; empty when neither exists. */
  read(): KeyFile {
    if (!this.available() && (fs.existsSync(this.file) || fs.existsSync(`${this.file}.prev`))) throw new FolderKeyError('no-protection', 'no protection');
    const current = this.readOne(this.file);
    if (current !== 'damaged' && current !== 'missing') return current;
    const previous = this.readOne(`${this.file}.prev`);
    if (previous !== 'damaged' && previous !== 'missing') {
      if (current === 'damaged') this.log('the file of this computer\u2019s folder group keys was damaged; its previous copy was read');
      return previous;
    }
    if (current === 'missing' && previous === 'missing') return { v: 1, devices: {} };
    throw new FolderKeyError('unreadable', 'This computer\u2019s keys for folder groups cannot be read here.');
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
      if (v.v === 1 && v.devices && typeof v.devices === 'object') return v as KeyFile;
    } catch { /* below */ }
    return 'damaged';
  }

  private write(file: KeyFile): void {
    if (!this.available()) throw new FolderKeyError('no-protection', 'no protection');
    const data = this.protector.encrypt(JSON.stringify(file));
    const next = `${this.file}.new`;
    fs.mkdirSync(this.dir, { recursive: true });
    const fd = fs.openSync(next, 'w', 0o600);
    try {
      fs.writeSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (this.readOne(next) === 'damaged') throw new FolderKeyError('unreadable', 'the new key file could not be read back');
    if (fs.existsSync(this.file) && this.readOne(this.file) !== 'damaged') retrying(() => fs.copyFileSync(this.file, `${this.file}.prev`));
    retrying(() => fs.renameSync(next, this.file));
  }
}
