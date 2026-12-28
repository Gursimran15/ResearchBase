import fs from 'node:fs';
import path from 'node:path';

/**
 * Where the desktop keeps secrets (D-50, REQ-ACL-07): one small file in the data folder, each value encrypted with the
 * operating system's protection (Electron's `safeStorage`: DPAPI, Keychain or the Linux secret service). Without that
 * protection nothing is written: values last until ResearchBase closes. Nothing here logs a value or a key's content.
 */
export interface Protector {
  /** Whether the operating system protects the key now; a plain-text fallback counts as no protection. */
  available(): boolean;
  encrypt(text: string): Buffer;
  decrypt(data: Buffer): string;
}

/**
 * The session of a group's server or with Microsoft, the key of a model's or of a service for searching the internet, the
 * keys of the encrypted copies of the library, a person's key for OpenAlex or Semantic Scholar (Run 4 W3), and the
 * creator's codes of the group servers this computer prepared (ADR 0052 §4).
 */
const KEY = /^(?:(?:server-session|ai-key|web-search-key|cloud-session):https?:\/\/[\w.:[\]-]{1,300}|backup-key:personal-library|discovery-key:(?:openalex|semanticscholar)|server-preps)$/;
const VALUE_MAX = 8_192;
/** Errors on Windows while another program, such as a virus scanner, holds a file for a moment. */
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRY_MS = [10, 20, 40, 80, 160, 320];

export class SecretVault {
  private readonly memory = new Map<string, string>();

  constructor(private readonly file: string, private readonly protector: Protector, private readonly log: (text: string) => void, private readonly rename = fs.renameSync) {}

  /** Whether what is kept outlasts this run. */
  get lasting(): boolean {
    return this.protector.available();
  }

  /**
   * Has the operating system's key made now. Chromium makes it at the first use and writes it to disk only some ten
   * seconds later (docs/evidence/P1_SECRET_STORE.md): a sign-in kept just before a crash could not be read again. Called
   * when ResearchBase starts, long before anyone can have signed in.
   */
  prepare(): void {
    if (!this.lasting) return;
    try {
      this.protector.encrypt('prepare');
    } catch {
      this.log('the operating system’s protection for sign-ins and keys could not be prepared');
    }
  }

  get(key: string): string | null {
    check(key);
    const held = this.memory.get(key);
    if (held !== undefined) return held;
    const data = this.read()[key];
    if (data === undefined || !this.lasting) return null;
    try {
      return this.protector.decrypt(Buffer.from(data, 'base64'));
    } catch {
      // Written by another account of this computer, or the folder was copied here: the person signs in again.
      this.log('a kept sign-in or key could not be read on this computer');
      return null;
    }
  }

  /** Kept, on disk when that is safe, before this returns: a replaced token is used only after that. */
  set(key: string, value: string): void {
    check(key);
    if (typeof value !== 'string' || !value || value.length > VALUE_MAX) throw new Error('not a secret this keeps');
    if (!this.lasting) {
      this.memory.set(key, value);
      // One kept earlier, under a protection that is gone, must not come back later in place of this one.
      this.remove(key);
      return;
    }
    this.write({ ...this.read(), [key]: this.protector.encrypt(value).toString('base64') });
    this.memory.delete(key);
  }

  delete(key: string): void {
    check(key);
    this.memory.delete(key);
    this.remove(key);
  }

  private remove(key: string): void {
    const all = this.read();
    if (!Object.hasOwn(all, key)) return;
    delete all[key];
    this.write(all);
  }

  private read(): Record<string, string> {
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw e;
    }
    try {
      const v = JSON.parse(text) as { v?: unknown; items?: unknown };
      if (v?.v === 1 && typeof v.items === 'object' && v.items !== null) {
        return Object.fromEntries(Object.entries(v.items).filter((e): e is [string, string] => KEY.test(e[0]) && typeof e[1] === 'string'));
      }
    } catch { /* below */ }
    this.log('the file of kept sign-ins is damaged; it is replaced at the next sign-in');
    return {};
  }

  private write(items: Record<string, string>): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const next = `${this.file}.new`;
    const fd = fs.openSync(next, 'w', 0o600);
    try {
      fs.writeSync(fd, JSON.stringify({ v: 1, items }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // A sign-in that was just replaced must not get lost to a file held for a moment; `set` keeps its word before it returns.
    for (let i = 0; ; i++) {
      try {
        this.rename(next, this.file);
        return;
      } catch (e) {
        if (i === RETRY_MS.length || !TRANSIENT.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS[i]);
      }
    }
  }
}

function check(key: string): void {
  if (typeof key !== 'string' || !KEY.test(key)) throw new Error('not a secret this keeps');
}
