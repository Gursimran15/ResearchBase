import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FolderError, type FolderFs, nodeFolderFs } from '../folderFs';
import { MARKER } from '../layout';

/**
 * The stand-in synchronizer (RUN6_MASTER_PLAN M3): it keeps several real folders in step, as a provider's application
 * would, with the faults providers show. It is a simulation: what passes here is not verified with Google Drive,
 * OneDrive, SharePoint or a network share (ADR 0062 §15).
 *
 * Faults on disk, seen by anything reading the folder: delays and reordering, a delivery repeated, a file first visible
 * truncated, conflict copies under each provider's style of name, deletions, a name delivered in another case, the
 * provider's own stray files, a device offline. Faults at the port, seen only through `fsFor(device)`: placeholders
 * whose first reads fail, locked files, a full disk.
 *
 * A name in another case models a disk that ignores case, where it is the same file. On a disk that keeps case, the
 * group's marker and its sealed files (`files/`), which the application reads by their exact names, are delivered under
 * their own names (R6-7c-01: there no provider is known to change case, and the application would not find them); the
 * draw is made all the same, so that a seed gives the same run. Two names differing only in case with different
 * contents, on a disk that keeps case, are not modelled: each would send its own version for ever ("did not settle").
 * The group's files are named by their content, so such names hold the same bytes (R6-7b-01, R6-7c-05).
 */

export type ConflictStyle = 'onedrive' | 'drive' | 'dropbox';

export interface Faults {
  /** Ticks before an upload or a download is done, drawn uniformly from [min, max]. */
  delay: readonly [number, number];
  /** Chance that a download is delivered a second time later (the same bytes). */
  duplicate: number;
  /** Chance that a download is first visible truncated, for one tick. */
  partial: number;
  /** Chance that a download is a placeholder whose next one or two reads through `fsFor` fail. */
  placeholder: number;
  /** Chance that a new file arrives under its name in another case. */
  caseVariant: number;
  /** Chance per tick and device that the provider leaves a stray file of its own. */
  strays: number;
}

export const NO_FAULTS: Faults = { delay: [0, 0], duplicate: 0, partial: 0, placeholder: 0, caseVariant: 0, strays: 0 };
export const ALL_FAULTS: Faults = { delay: [0, 3], duplicate: 0.2, partial: 0.2, placeholder: 0.2, caseVariant: 0.1, strays: 0.1 };

/** The names a provider's application leaves; the stand-in never uploads them. */
export const PROVIDER_STRAYS = ['desktop.ini', '.tmp.drivedownload', '~$draft.tmp', '.~lock.file#', 'Thumbs.db'];

interface CloudEntry { bytes: Uint8Array; ver: number; deleted: boolean }
interface Known { ver: number; hash: string | null; local: string }
type Up = { kind: 'put'; path: string; local: string; bytes: Uint8Array; hash: string; base: number | null; due: number } | { kind: 'del'; path: string; base: number; due: number };
/** A download; `again` delivers bytes once more: `finish` the rest of a truncated file, `repeat` a repeated delivery. */
type Down = { path: string; due: number; again?: { kind: 'finish' | 'repeat'; local: string; bytes: Uint8Array } };

interface Device {
  name: string;
  root: string;
  known: Map<string, Known>;
  ups: Up[];
  downs: Down[];
  offline: boolean;
  placeholders: Map<string, number>;
  locks: Map<string, number>;
  quota: number | null;
  /** Deliveries cut short, until the rest is delivered: the hash of their truncated bytes, by `flight(d, local)`. */
  inflight: Map<string, string>;
  strays: Set<string>;
  /** Whether the device's disk ignores case, found once when the stand-in starts. */
  ignoresCase: boolean;
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const lower = (rel: string) => rel.toLowerCase();
/**
 * The key of a delivery in progress: where the disk ignores case, its name in any case, since one through a name in
 * another case is written over the file under its own (R6-7); where case is kept, its exact name, since there that
 * name is a file of its own beside the other (R6-7b-01).
 */
const flight = (d: Device, local: string) => (d.ignoresCase ? lower(local) : local);
/** The files the application reads by their exact names: the group's marker and its sealed files (R6-7c-01). */
const byExactName = (rel: string) => rel === MARKER || rel.startsWith('files/');

/** Whether a folder's disk ignores case: a probe file written and looked for under another case, then removed. */
function ignoresCaseAt(root: string): boolean {
  const probe = path.join(root, `.rb-case-probe-${process.pid}`);
  fs.writeFileSync(probe, '');
  try {
    return fs.existsSync(path.join(root, `.RB-CASE-PROBE-${process.pid}`));
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

/** mulberry32: a small seeded generator, so a run is repeated by its seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function walk(root: string, rel = ''): string[] {
  const dir = rel ? path.join(root, ...rel.split('/')) : root;
  let names: string[];
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const n of names) {
    const r = rel ? `${rel}/${n}` : n;
    let st: fs.Stats;
    try {
      st = fs.statSync(path.join(dir, n));
    } catch {
      continue;
    }
    if (st.isDirectory()) out.push(...walk(root, r));
    else if (st.isFile()) out.push(r);
  }
  return out;
}

export function conflictName(rel: string, device: string, style: ConflictStyle, taken: (p: string) => boolean): string {
  const slash = rel.lastIndexOf('/');
  const dir = rel.slice(0, slash + 1);
  const file = rel.slice(slash + 1);
  const dot = file.lastIndexOf('.');
  const stem = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot) : '';
  for (let i = 1; ; i++) {
    const n = i === 1 ? '' : ` ${i}`;
    const name =
      style === 'onedrive' ? `${stem}-${device}${n}${ext}` : style === 'drive' ? `${stem} (${i})${ext}` : `${stem} (${device}'s conflicted copy${n})${ext}`;
    if (!taken(dir + name)) return dir + name;
  }
}

export class StandIn {
  readonly log: string[] = [];
  private readonly cloud = new Map<string, CloudEntry>();
  private readonly devices = new Map<string, Device>();
  private readonly random: () => number;
  private seq = 0;
  private now = 0;

  constructor(
    roots: Readonly<Record<string, string>>,
    private readonly opts: { seed: number; faults?: Faults; style?: ConflictStyle } = { seed: 1 },
  ) {
    this.random = rng(opts.seed);
    for (const [name, root] of Object.entries(roots)) {
      fs.mkdirSync(root, { recursive: true });
      this.devices.set(name, { name, root, known: new Map(), ups: [], downs: [], offline: false, placeholders: new Map(), locks: new Map(), quota: null, inflight: new Map(), strays: new Set(), ignoresCase: ignoresCaseAt(root) });
    }
  }

  get tick(): number {
    return this.now;
  }

  private get faults(): Faults {
    return this.opts.faults ?? NO_FAULTS;
  }

  private dev(name: string): Device {
    const d = this.devices.get(name);
    if (!d) throw new Error(`no device ${name}`);
    return d;
  }

  private chance(p: number): boolean {
    return p > 0 && this.random() < p;
  }

  private delay(): number {
    const [min, max] = this.faults.delay;
    return min + Math.floor(this.random() * (max - min + 1));
  }

  /** The cloud's files that are not deleted, by path: what every device converges to. */
  cloudFiles(): Map<string, Uint8Array> {
    const out = new Map<string, Uint8Array>();
    for (const [p, e] of this.cloud) if (!e.deleted) out.set(p, e.bytes);
    return out;
  }

  /** A device's files on disk, by path as written there, without the provider's strays. */
  filesOf(name: string): Map<string, Uint8Array> {
    const d = this.dev(name);
    const out = new Map<string, Uint8Array>();
    for (const rel of walk(d.root)) if (!d.strays.has(rel)) out.set(rel, new Uint8Array(fs.readFileSync(path.join(d.root, ...rel.split('/')))));
    return out;
  }

  /** The folder as a program on that device sees it, with the port's faults (placeholders, locks, a full disk). */
  fsFor(name: string): FolderFs {
    const d = this.dev(name);
    const base = nodeFolderFs(d.root);
    const locked = (rel: string) => {
      const until = d.locks.get(lower(rel));
      if (until !== undefined && until > this.now) throw new FolderError('locked', rel, 'EBUSY');
    };
    return {
      list: (rel) => base.list(rel),
      read: async (rel) => {
        locked(rel);
        const left = d.placeholders.get(lower(rel));
        if (left !== undefined) {
          if (left <= 1) d.placeholders.delete(lower(rel));
          else d.placeholders.set(lower(rel), left - 1);
          throw new FolderError('placeholder', rel, 'UNKNOWN');
        }
        return base.read(rel);
      },
      write: async (rel, bytes, o) => {
        locked(rel);
        if (d.quota !== null && this.used(d) + bytes.length > d.quota) throw new FolderError('full', rel, 'ENOSPC');
        return base.write(rel, bytes, o);
      },
      remove: async (rel) => {
        locked(rel);
        return base.remove(rel);
      },
    };
  }

  private used(d: Device): number {
    return walk(d.root).reduce((n, rel) => n + fs.statSync(path.join(d.root, ...rel.split('/'))).size, 0);
  }

  /** Another program holds that file on that device for the next `ticks` ticks. */
  lock(name: string, rel: string, ticks: number): void {
    this.dev(name).locks.set(lower(rel), this.now + ticks);
  }

  /** The device's disk holds at most `bytes` (null: no limit); the provider's downloads wait while it is full. */
  setQuota(name: string, bytes: number | null): void {
    this.dev(name).quota = bytes;
  }

  setOffline(name: string, offline: boolean): void {
    this.dev(name).offline = offline;
  }

  /** Someone deletes a file in the cloud folder (on the provider's website, say): every device loses it. */
  lose(rel: string): void {
    const e = this.cloud.get(rel);
    if (e && !e.deleted) {
      this.cloud.set(rel, { bytes: new Uint8Array(), ver: ++this.seq, deleted: true });
      this.log.push(`${this.now} cloud lose ${rel}`);
    }
  }

  /** One round: each device's changes are found and queued, due uploads and downloads are done in a shuffled order. */
  step(): number {
    this.now++;
    let work = 0;
    const names = [...this.devices.keys()];
    for (const n of names) work += this.scan(this.dev(n));
    for (const n of this.shuffle(names)) {
      const d = this.dev(n);
      if (d.offline) continue;
      const due = d.ups.filter((u) => u.due <= this.now);
      d.ups = d.ups.filter((u) => u.due > this.now);
      for (const u of this.shuffle(due)) {
        this.upload(d, u);
        work++;
      }
    }
    for (const n of this.shuffle(names)) {
      const d = this.dev(n);
      if (d.offline) continue;
      work += this.plan(d);
      const due = d.downs.filter((x) => x.due <= this.now);
      d.downs = d.downs.filter((x) => x.due > this.now);
      for (const x of this.shuffle(due)) {
        this.download(d, x);
        work++;
      }
      if (this.chance(this.faults.strays)) this.stray(d);
    }
    for (const d of this.devices.values()) {
      // An offline device's queue waits; it is no work the others can do.
      if (!d.offline && (d.ups.length || d.downs.length || d.inflight.size)) work++;
      for (const [rel, until] of d.locks) if (until <= this.now) d.locks.delete(rel);
    }
    return work;
  }

  /** Steps until nothing is left to do (two quiet rounds), or throws after `max` rounds. */
  settle(max = 500): number {
    let quiet = 0;
    for (let i = 0; i < max; i++) {
      quiet = this.step() === 0 ? quiet + 1 : 0;
      if (quiet >= 2) return this.now;
    }
    throw new Error(`the stand-in did not settle in ${max} rounds`);
  }

  private shuffle<T>(xs: readonly T[]): T[] {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [a[i], a[j]] = [a[j]!, a[i]!];
    }
    return a;
  }

  private pathOfLocal(d: Device, local: string): string {
    for (const [p, k] of d.known) if (k.local === local) return p;
    return local;
  }

  /** Finds the device's own changes on disk and queues them. */
  private scan(d: Device): number {
    let work = 0;
    const present = new Set<string>();
    for (const local of walk(d.root)) {
      if (d.strays.has(local)) continue;
      present.add(local);
      const p = this.pathOfLocal(d, local);
      const bytes = new Uint8Array(fs.readFileSync(path.join(d.root, ...local.split('/'))));
      const h = sha(bytes);
      // Still the provider's truncated delivery: not a change of the device's. Anything else written over it is.
      if (d.inflight.get(flight(d, local)) === h) continue;
      d.inflight.delete(flight(d, local));
      const k = d.known.get(p);
      if (k && k.hash === h) continue;
      if (d.ups.some((u) => u.kind === 'put' && u.path === p && u.hash === h)) continue;
      // The device changed the file again before its last change was sent: that one is replaced on the device itself.
      for (const u of d.ups) if (u.path === p && u.kind === 'put') this.log.push(`${this.now} ${d.name} replaced-unsent ${p} ${u.hash.slice(0, 12)}`);
      d.ups = d.ups.filter((u) => u.path !== p);
      d.ups.push({ kind: 'put', path: p, local, bytes, hash: h, base: k && k.hash !== null ? k.ver : null, due: this.now + this.delay() });
      work++;
    }
    // A delivery cut short whose file is gone (deleted by the provider before its rest came) and whose rest no longer
    // waits is over: it is no work left (found with R6-4-01's interleaved looks, where the stand-in never settled).
    const presentKeys = new Set([...present].map((l) => flight(d, l)));
    for (const key of [...d.inflight.keys()]) {
      if (!presentKeys.has(key) && !d.downs.some((x) => x.again?.kind === 'finish' && flight(d, x.again.local) === key)) d.inflight.delete(key);
    }
    for (const [p, k] of d.known) {
      if (k.hash === null || present.has(k.local) || d.inflight.has(flight(d, k.local))) continue;
      if (d.ups.some((u) => u.kind === 'del' && u.path === p)) continue;
      d.ups = d.ups.filter((u) => u.path !== p);
      d.ups.push({ kind: 'del', path: p, base: k.ver, due: this.now + this.delay() });
      work++;
    }
    return work;
  }

  private upload(d: Device, u: Up): void {
    const cur = this.cloud.get(u.path);
    const curVer = cur && !cur.deleted ? cur.ver : null;
    if (u.kind === 'del') {
      if (curVer === u.base) {
        const ver = ++this.seq;
        this.cloud.set(u.path, { bytes: new Uint8Array(), ver, deleted: true });
        d.known.set(u.path, { ver, hash: null, local: d.known.get(u.path)?.local ?? u.path });
        this.log.push(`${this.now} ${d.name} delete ${u.path}`);
      } else {
        // Changed elsewhere first: the deletion loses, and the device takes the file again.
        const k = d.known.get(u.path);
        if (k) d.known.set(u.path, { ...k, ver: -1, hash: null });
        this.log.push(`${this.now} ${d.name} delete-lost ${u.path}`);
      }
      return;
    }
    if (curVer === u.base) {
      const ver = ++this.seq;
      this.cloud.set(u.path, { bytes: u.bytes, ver, deleted: false });
      d.known.set(u.path, { ver, hash: u.hash, local: u.local });
      this.log.push(`${this.now} ${d.name} put ${u.path} ${u.hash.slice(0, 12)}`);
    } else if (cur && !cur.deleted && sha(cur.bytes) === u.hash) {
      d.known.set(u.path, { ver: cur.ver, hash: u.hash, local: u.local });
    } else {
      const copy = conflictName(u.path, d.name, this.opts.style ?? 'onedrive', (p) => this.cloud.has(p) && !this.cloud.get(p)!.deleted);
      this.cloud.set(copy, { bytes: u.bytes, ver: ++this.seq, deleted: false });
      // The device's file is now the cloud's version's to overwrite; its bytes come back under the copy's name.
      d.known.set(u.path, { ver: -1, hash: u.hash, local: u.local });
      this.log.push(`${this.now} ${d.name} conflict ${u.path} -> ${copy} ${u.hash.slice(0, 12)}`);
    }
  }

  /** Queues downloads of what the cloud holds that the device does not. */
  private plan(d: Device): number {
    let work = 0;
    for (const [p, e] of this.cloud) {
      const k = d.known.get(p);
      if (k && k.ver === e.ver) continue;
      if (!k && e.deleted) continue;
      if (d.downs.some((x) => x.path === p && !x.again) || d.ups.some((u) => u.path === p)) continue;
      d.downs.push({ path: p, due: this.now + this.delay() });
      work++;
    }
    return work;
  }

  private writeLocal(d: Device, local: string, bytes: Uint8Array): boolean {
    if (d.quota !== null && this.used(d) + bytes.length > d.quota) return false;
    const file = path.join(d.root, ...local.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return true;
  }

  private download(d: Device, x: Down): void {
    if (x.again) {
      const { kind, local, bytes } = x.again;
      if (kind === 'finish') {
        // The rest is delivered only over the truncated bytes; a program's write over them in between stays. The file is
        // found as the disk finds it: where case is ignored, the delivery went over the file under its own name (R6-7).
        const file = path.join(d.root, ...local.split('/'));
        const now = fs.existsSync(file) ? sha(new Uint8Array(fs.readFileSync(file))) : null;
        if (now !== null && d.inflight.get(flight(d, local)) === now) this.writeLocal(d, local, bytes);
        d.inflight.delete(flight(d, local));
        return;
      }
      // A repeated delivery writes the same bytes again, and only over that same version: a provider repeats, it does
      // not go back over a newer version or the device's own change.
      const file = path.join(d.root, ...local.split('/'));
      const k = d.known.get(x.path);
      if (k?.hash === sha(bytes) && exact(file) && sha(new Uint8Array(fs.readFileSync(file))) === k.hash) {
        this.writeLocal(d, local, bytes);
        this.log.push(`${this.now} ${d.name} got ${x.path} again`);
      }
      return;
    }
    const e = this.cloud.get(x.path);
    const k = d.known.get(x.path);
    if (!e || (k && k.ver === e.ver)) return;
    const local = k?.local ?? (this.chance(this.faults.caseVariant) && (d.ignoresCase || !byExactName(x.path)) ? variant(x.path) : x.path);
    const file = path.join(d.root, ...local.split('/'));
    // Only a file of exactly this name (R6-4-01): on a disk that ignores case, a path differing only in case is another
    // path of the cloud's (a variant), which a deletion of this one must not remove.
    const onDisk = exact(file) ? new Uint8Array(fs.readFileSync(file)) : null;
    // A change of the device's own not yet uploaded: left alone; its upload meets this version and makes a copy.
    if (onDisk && (!k || k.hash === null || sha(onDisk) !== k.hash)) {
      if (!e.deleted && sha(onDisk) === sha(e.bytes)) d.known.set(x.path, { ver: e.ver, hash: sha(e.bytes), local });
      return;
    }
    if (e.deleted) {
      if (onDisk) fs.rmSync(file, { force: true });
      d.known.set(x.path, { ver: e.ver, hash: null, local });
      this.log.push(`${this.now} ${d.name} got-delete ${x.path}`);
      return;
    }
    const partial = e.bytes.length > 1 && this.chance(this.faults.partial);
    const first = partial ? e.bytes.subarray(0, Math.floor(e.bytes.length / 2)) : e.bytes;
    if (!this.writeLocal(d, local, first)) {
      d.downs.push({ path: x.path, due: this.now + 1 });
      return;
    }
    if (partial) {
      d.inflight.set(flight(d, local), sha(first));
      d.downs.push({ path: x.path, due: this.now + 1, again: { kind: 'finish', local, bytes: e.bytes } });
    }
    if (this.chance(this.faults.placeholder)) d.placeholders.set(lower(local), 1 + Math.floor(this.random() * 2));
    if (this.chance(this.faults.duplicate)) d.downs.push({ path: x.path, due: this.now + 1 + this.delay(), again: { kind: 'repeat', local, bytes: e.bytes } });
    d.known.set(x.path, { ver: e.ver, hash: sha(e.bytes), local });
    this.log.push(`${this.now} ${d.name} got ${x.path}${local !== x.path ? ` as ${local}` : ''}${partial ? ' (partial)' : ''}`);
  }

  private stray(d: Device): void {
    const dirs = ['', ...new Set(walk(d.root).map((r) => r.slice(0, Math.max(0, r.lastIndexOf('/')))).filter(Boolean))];
    const dir = dirs[Math.floor(this.random() * dirs.length)]!;
    const name = PROVIDER_STRAYS[Math.floor(this.random() * PROVIDER_STRAYS.length)]!;
    const rel = dir ? `${dir}/${name}` : name;
    if (fs.existsSync(path.join(d.root, ...rel.split('/')))) return;
    this.writeLocal(d, rel, new TextEncoder().encode('provider'));
    d.strays.add(rel);
  }
}

/** Whether a file of exactly this name, in this case, is there (`existsSync` ignores case where the disk does). */
function exact(file: string): boolean {
  try {
    return fs.readdirSync(path.dirname(file)).includes(path.basename(file));
  } catch {
    return false;
  }
}

/** The name in another case: the file part upper-cased, so the folder part stays one folder on every system. */
function variant(rel: string): string {
  const slash = rel.lastIndexOf('/');
  return rel.slice(0, slash + 1) + rel.slice(slash + 1).toUpperCase();
}
