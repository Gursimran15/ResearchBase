import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CloudCopy, CopyState } from '@researchbase/domain/client';
import { keyIdOf, readSealed, sealedKeyId, SealedFileError, SealedWriter, type SealedKind } from '../store/sealedFile';
import { RefusedError } from './errors';
import { BackupError, readManifest } from './restore';
import { PlaceError } from './backupPlace';
import type { CopyStore } from './folderPlace';
import type { BackupKeys } from './backupKeys';

/**
 * Encrypted copies of one person's backups in a place outside this computer (REQ-MS-01). A copy is one file, made from a
 * finished backup and never from the open database, and encrypted before the place gets a byte of it. It is a copy and
 * nothing more: nothing is ever taken from there but a backup the person asks for, which then is restored like any other.
 */
const KIND: SealedKind = { magic: 'RBPB1\n', label: 'researchbase-personal-backup', foreign: 'This is not a copy of a ResearchBase library. Choose a copy that ResearchBase made.' };
/** The library's mark, so that two libraries of one account never clear away each other's copies; then when it was made. */
const NAME = /^researchbase-([0-9a-f]{8})-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.rbb$/;
const INSIDE = /^(manifest\.json|workspace\.db|app\.db|files\/[0-9a-f]{64})$/;
interface Entry { path: string; size: number }

export interface CopyOptions<S extends CopyState> {
  dataDir: string;
  /** A folder of its own in the data folder, holding only what is being made or fetched now. */
  temp: string;
  libraryId: string;
  place: CopyStore;
  /** As it stands after "in" and "with". */
  where: string;
  keys: BackupKeys;
  read: () => S;
  write: (patch: Partial<S>) => void;
  /** Why nothing can go there now, or null. */
  missing: () => string | null;
  /** The place knows this person no longer. */
  signedOut?: () => void;
  /** A new backup on this computer; its name. */
  backup: () => Promise<string>;
  changed: () => void;
  notify: (tone: 'success' | 'warning', text: string) => void;
  log: (e: unknown) => void;
  now: () => string;
}

const breathe = () => new Promise<void>((ok) => { setImmediate(ok); });
const mark = (libraryId: string) => createHash('sha256').update(libraryId).digest('hex').slice(0, 8);

export class SealedCopies<S extends CopyState> {
  private readonly dir: string;
  private readonly mine: string;
  private running: AbortController | null = null;
  busy: CopyState['busy'] = null;

  constructor(protected readonly o: CopyOptions<S>) {
    this.dir = path.join(o.dataDir, o.temp);
    this.mine = mark(o.libraryId);
  }

  /** What a stop left half done goes. */
  start(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  /** Refuses while something is under way. */
  idle(): void {
    if (this.running) throw this.busyNow();
  }

  close(): void {
    this.running?.abort();
  }
  stop(): void {
    this.running?.abort();
  }

  // ----------------------------------------------------------------- the copies

  /** Copies a backup of this computer; without a name it makes one first. */
  async copy(name?: string): Promise<void> {
    const s = this.o.read();
    const missing = this.o.missing();
    if (missing) throw new RefusedError(missing);
    const [key] = await this.o.keys.all();
    if (!s.keyKept || !key) throw new RefusedError('Save the backup key first. Without it nobody could open the copies.');
    await this.job('copying', async (signal) => {
      const from = name ?? (await this.o.backup());
      const as = `researchbase-${this.mine}-${from.slice('backup-'.length)}.rbb`;
      if (!NAME.test(as)) throw new Error('a backup with another name than expected');
      const { place } = this.o;
      if (!(await place.list(signal)).some((f) => f.name === as)) {
        const file = await this.fresh(`${from}.rbb`);
        try {
          await this.seal(from, file, Buffer.from(key, 'base64url'), signal);
          const { size } = fs.statSync(file);
          await place.put(as, file, { signal, sent: (n) => this.part(n / size) });
        } finally {
          fs.rmSync(file, { force: true });
        }
      }
      this.say({ lastCopy: this.o.now() });
      await this.tidy(signal);
    });
    this.o.notify('success', `An encrypted copy of your library is in ${this.o.where}.`);
  }

  /** Only after a new copy is there whole, and only this library's. One that could not be removed is told, not fatal. */
  private async tidy(signal: AbortSignal): Promise<void> {
    try {
      const own = (await this.o.place.list(signal)).filter((f) => NAME.exec(f.name)?.[1] === this.mine).sort((a, b) => (a.name < b.name ? 1 : -1));
      for (const f of own.slice(this.o.read().keep)) await this.o.place.remove(f.id, signal);
    } catch (e) {
      if (!(e instanceof PlaceError)) throw e;
      this.o.notify('warning', `The copy is in ${this.o.where}, but older ones could not be cleared away. ${e.message}`);
    }
  }

  async list(): Promise<CloudCopy[]> {
    const found = await this.said(() => this.o.place.list(AbortSignal.timeout(5 * 60_000)));
    const out: CloudCopy[] = [];
    for (const f of found) {
      const m = NAME.exec(f.name);
      if (m) out.push({ id: f.id, createdAt: `${m[2]}T${m[3]}:${m[4]}:${m[5]}.${m[6]}Z`, bytes: f.size, otherLibrary: m[1] !== this.mine, here: fs.existsSync(path.join(this.o.dataDir, 'backups', this.local(m))) });
    }
    return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  async remove(id: string): Promise<void> {
    await this.known(id, AbortSignal.timeout(60_000));
    await this.said(() => this.o.place.remove(id, AbortSignal.timeout(60_000)));
  }

  /** Brings a copy back as an ordinary backup of this computer, whose name it returns. Nothing is restored by this. */
  async bring(id: string): Promise<string> {
    return this.job('fetching', async (signal) => {
      const { name, size, local } = await this.known(id, signal);
      const to = path.join(this.o.dataDir, 'backups', local);
      if (fs.existsSync(to)) throw new RefusedError('This backup is on this computer already. Restore it from the list of backups.');
      const file = await this.fresh(name);
      const open = path.join(this.dir, local);
      try {
        await this.o.place.get(id, file, { signal, got: (n) => this.part(n / size) });
        await this.unseal(file, open, local, signal);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        await fs.promises.rename(open, to);
      } finally {
        fs.rmSync(file, { force: true });
        fs.rmSync(open, { recursive: true, force: true });
      }
      return local;
    });
  }

  private local(m: RegExpExecArray): string {
    return `backup-${m[2]}T${m[3]}-${m[4]}-${m[5]}-${m[6]}Z`;
  }

  /** Only files this application wrote are fetched or removed, whatever identifier is named. */
  private async known(id: string, signal: AbortSignal): Promise<{ name: string; size: number; local: string }> {
    const f = (await this.said(() => this.o.place.list(signal))).find((x) => x.id === id);
    const m = f && NAME.exec(f.name);
    if (!m) throw new RefusedError('This copy is not there any more. Open the list again and choose another.');
    return { name: f.name, size: f.size, local: this.local(m) };
  }

  private async fresh(name: string): Promise<string> {
    await fs.promises.mkdir(this.dir, { recursive: true });
    const file = path.join(this.dir, name);
    await fs.promises.rm(file, { force: true });
    return file;
  }

  private async seal(name: string, out: string, key: Uint8Array, signal: AbortSignal): Promise<void> {
    const dir = path.join(this.o.dataDir, 'backups', name);
    const { entries } = readManifest(dir, name);
    const list: (Entry & { sha256?: string })[] = [{ path: 'manifest.json', size: fs.statSync(path.join(dir, 'manifest.json')).size }, ...entries];
    const w = new SealedWriter<Entry>(out, key, KIND);
    try {
      for (const e of list) {
        w.begin({ path: e.path, size: e.size });
        const is = createHash('sha256');
        for await (const p of fs.createReadStream(path.join(dir, e.path), { highWaterMark: 1024 * 1024 }) as AsyncIterable<Buffer>) {
          if (signal.aborted) throw new PlaceError('cancelled', 'Stopped.');
          is.update(p);
          w.piece(p);
        }
        w.end();
        if (e.sha256 && is.digest('hex') !== e.sha256) throw new BackupError('The backup on this computer is damaged, so it was not copied. Back up again.');
      }
      w.finish({ format: 'researchbase-personal-backup/1' }, false);
    } finally {
      w.abandon();
    }
  }

  private async unseal(file: string, into: string, name: string, signal: AbortSignal): Promise<void> {
    const of = keyIdOf(file, KIND);
    if (!of) throw new SealedFileError(KIND.foreign);
    const key = (await this.o.keys.all()).map((k) => Buffer.from(k, 'base64url')).find((k) => sealedKeyId(KIND, k).equals(of));
    if (!key) throw new RefusedError('This copy was made with a backup key that is not on this computer. Choose its key file first.');
    await fs.promises.rm(into, { recursive: true, force: true });
    await fs.promises.mkdir(path.join(into, 'files'), { recursive: true });
    const got = new Map<string, number>();
    await readSealed<Entry>(file, key, KIND, (e) => {
      // Whoever holds the key wrote this; still nothing is written but what a backup has.
      if (typeof e.path !== 'string' || !INSIDE.test(e.path) || !Number.isSafeInteger(e.size) || e.size < 0 || got.has(e.path)) throw new SealedFileError(KIND.foreign);
      got.set(e.path, e.size);
      const fd = fs.openSync(path.join(into, e.path), 'wx');
      return {
        piece: (p) => { for (let at = 0; at < p.byteLength;) at += fs.writeSync(fd, p, at); },
        end: () => fs.closeSync(fd),
        abandon: () => fs.closeSync(fd),
      };
    }, async () => {
      if (signal.aborted) throw new PlaceError('cancelled', 'Stopped.');
      await breathe();
    });
    if (!got.delete('manifest.json')) throw new SealedFileError(KIND.foreign);
    const { entries } = readManifest(into, name);
    if (entries.length !== got.size || entries.some((e) => got.get(e.path) !== e.size)) throw new BackupError('This copy is incomplete. Use another one.');
  }

  // ------------------------------------------------------------------- one at a time

  /** The part of the settings that every place has. */
  private say(patch: Partial<CopyState>): void {
    this.o.write(patch as Partial<S>);
  }

  private busyNow(): RefusedError {
    return new RefusedError(`Something else is under way with ${this.o.where}. Wait until it is done, or stop it.`);
  }

  private part(share: number): void {
    if (!this.busy) return;
    this.busy = { ...this.busy, part: Math.min(1, share) };
    this.o.changed();
  }

  protected async job<T>(what: NonNullable<CopyState['busy']>['what'], f: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.running) throw this.busyNow();
    const c = (this.running = new AbortController());
    this.busy = { what, part: null };
    this.o.changed();
    try {
      const r = await this.said(() => f(c.signal));
      this.say({ lastError: null });
      return r;
    } catch (e) {
      if (e instanceof RefusedError && !c.signal.aborted) this.say({ lastError: e.message });
      throw e;
    } finally {
      this.running = null;
      this.busy = null;
      this.o.changed();
    }
  }

  /** What a place or a file says in its own words becomes a refusal the interface shows. */
  private async said<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (e) {
      if (e instanceof PlaceError) {
        if (e.code === 'signed-out') this.o.signedOut?.();
        throw new RefusedError(e.message);
      }
      if (e instanceof SealedFileError || e instanceof BackupError) throw new RefusedError(e.message);
      if ((e as NodeJS.ErrnoException | null)?.code === 'ENOSPC') throw new RefusedError('There is not enough room on this computer. Free some space, then try again.');
      throw e;
    }
  }
}
