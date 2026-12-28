import type { ZoteroCollectionData, ZoteroItemData } from '@researchbase/domain/biblio/zotero';
import { GatewayFailedError, type Gateway } from '../net/gateway';

/**
 * Read-only adapter for the Zotero desktop application's local API (ZOTERO.md; review P1-7): loopback only, through
 * the gateway's `zotero-loopback` route, in bounded pages, with every answer checked before use. It never writes to
 * Zotero and never opens Zotero's database file. Zotero must be running with "Allow other applications on this
 * computer to communicate with Zotero" enabled.
 */

export interface ZoteroLibrary {
  /** `users/0` for the personal library in the local API, `groups/<id>` for a group library. */
  path: string;
  name: string;
  kind: 'personal' | 'group';
}

const CHANGED_WHILE_READ = 'The Zotero library changed while ResearchBase read it, so nothing was planned. Try again.';

export class ZoteroUnavailableError extends Error {
  readonly code = 'unavailable';
}

/** A read that failed part-way: what was read is kept for this session, and *Try again* goes on from the page that failed. */
export class ZoteroReadError extends ZoteroUnavailableError {
  constructor(message: string, readonly resumable: boolean) { super(message); }
}
/** The library's version changed between two pages: entries may have moved between them. */
class ChangedWhileRead extends ZoteroUnavailableError {}

/** What a read has done so far, for the progress line (Run 4 W2.3). */
export interface ZoteroReadProgress {
  phase: 'checking' | 'collections' | 'entries' | 'children';
  /** Entries read so far, and how many there are where Zotero said so. */
  read: number;
  total: number | null;
  /** The entries the request under way asks for, in words: "entries 3,001 to 3,100". */
  asking: string;
  /** A retry under way: its number and time limit. */
  retry?: { attempt: number; seconds: number };
}

/** One request of a read, timed (Run 4 W2.0, the measurement). Counts and times only: no titles, nothing sent anywhere. */
export interface ZoteroTiming { what: string; ms: number; status: number | 'timeout' | 'failed' | 'stopped'; entries: number }

/** The tries of a page: a longer limit and a smaller page each time (Run 4 W2.4). */
export interface Attempt { ms: number; page: number }
export const ATTEMPTS: readonly Attempt[] = [{ ms: 15_000, page: 100 }, { ms: 30_000, page: 50 }, { ms: 60_000, page: 25 }];
/** The wait before a further try, after a failed one. */
const BACKOFF_MS = [0, 1_000, 3_000];
/** A read kept for *Try again* this long. */
const KEPT_MS = 30 * 60 * 1000;

export interface ZoteroCheck {
  /** `closed`: nothing answers on Zotero's port; `api-off`: Zotero runs, its local API is off; `busy`: Zotero did not answer in time. */
  state: 'ok' | 'slow' | 'closed' | 'absent' | 'api-off' | 'unauthorized' | 'busy' | 'not-zotero';
  /** What to tell the person, with the next step. */
  message: string;
  /** Entries of My Library (items, notes, files and annotations), where Zotero said. */
  entries: number | null;
  /** How long the check's requests took. */
  ms: number;
}

interface PartRead { items: unknown[]; version: number | null; total: number; zotero: boolean; at: number }
/** A list of a collection read that was read to its end, kept for *Try again* (review R4-1-01). */
interface DoneList { items: unknown[]; version: number | null; zotero: boolean; at: number }

/** A library larger than this is refused rather than read without end (bounded pages, review P1-7). */
const MAX_OBJECTS = 100_000;
const KEY = /^[A-Z0-9]{8}$/;
const n = (x: number) => x.toLocaleString('en');

export interface ZoteroApiOptions {
  attempts?: readonly Attempt[];
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Whether Zotero is installed on this computer, where the host can tell (it looks only whether its program is there). */
  installed?: () => boolean | null;
  /** The check's limits in milliseconds: the ping, the one entry, and when an answer counts as slow. */
  checkMs?: { ping: number; entry: number; slow: number };
}

export class ZoteroLocalApi {
  /** Reads that failed part-way, by their address, for *Try again* in this session. */
  private readonly partial = new Map<string, PartRead>();
  /** Lists of a read of chosen collections that were read to their end, by their address (review R4-1-01). */
  private readonly done = new Map<string, DoneList>();
  private readonly attempts: readonly Attempt[];
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  /** Set for one read: progress, stop and timings. */
  private run: { signal?: AbortSignal; progress?: (p: ZoteroReadProgress) => void; timings?: ZoteroTiming[]; fresh?: boolean; read: number; total: number | null; phase: ZoteroReadProgress['phase'] } | null = null;

  constructor(private readonly gateway: Gateway, private readonly base = 'http://localhost:23119/api/', private readonly contexts: string[] = [], private readonly opts: ZoteroApiOptions = {}) {
    this.attempts = opts.attempts ?? ATTEMPTS;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
  }

  /** Runs one read with progress, a way to stop it, and optionally the timing of every request. */
  /** `fresh`: nothing kept is used, every list is asked (the measurement, which times each request; review R4-1b-03). */
  async reading<T>(o: { signal?: AbortSignal; progress?: (p: ZoteroReadProgress) => void; timings?: ZoteroTiming[]; fresh?: boolean }, fn: () => Promise<T>): Promise<T> {
    const before = this.run;
    this.run = { ...o, read: 0, total: null, phase: 'collections' };
    try { return await fn(); } finally { this.run = before; }
  }

  private tell(asking: string, retry?: ZoteroReadProgress['retry']): void {
    const r = this.run;
    r?.progress?.({ phase: r.phase, read: r.read, total: r.total, asking, ...(retry ? { retry } : {}) });
  }

  private async get(path: string, ms = this.attempts[0]!.ms, what = path): Promise<{ json: unknown; headers: Record<string, string> }> {
    const signal = this.run?.signal;
    if (signal?.aborted) throw new ZoteroReadError('You stopped reading Zotero. What was read is kept: Try again goes on from there.', true);
    const t0 = this.now();
    const timed = (status: ZoteroTiming['status'], entries = 0) => this.run?.timings?.push({ what, ms: Math.round(this.now() - t0), status, entries });
    let r;
    try {
      r = await this.gateway.request({ route: 'zotero-loopback', url: new URL(path, this.base).href, headers: { 'zotero-api-version': '3', accept: 'application/json' }, contexts: this.contexts, idleMs: ms, ...(signal ? { signal } : {}) });
    } catch (e) {
      if (signal?.aborted) { timed('stopped'); throw new ZoteroReadError('You stopped reading Zotero. What was read is kept: Try again goes on from there.', true); }
      if (e instanceof GatewayFailedError && e.outcome === 'timeout') { timed('timeout'); throw e; }
      if (e instanceof GatewayFailedError && e.outcome === 'failed') {
        timed('failed');
        throw new ZoteroUnavailableError('Zotero is not reachable. Start Zotero and allow other applications on this computer to communicate with it (Zotero settings, Advanced).');
      }
      throw e;
    }
    if (r.status === 404 || r.status === 403) { timed(r.status); throw new ZoteroUnavailableError('Zotero answered, but its local API is not enabled. Turn on "Allow other applications on this computer to communicate with Zotero" in Zotero’s settings.'); }
    if (r.status !== 200) { timed(r.status); throw new ZoteroUnavailableError(`Zotero answered with status ${r.status}. Restart Zotero and try again.`); }
    try {
      const json = JSON.parse(new TextDecoder().decode(r.body)) as unknown;
      timed(200, Array.isArray(json) ? json.length : 1);
      return { json, headers: r.headers };
    } catch {
      timed(200);
      throw new ZoteroUnavailableError('Zotero’s answer was not valid JSON. Restart Zotero and try again.');
    }
  }

  /**
   * Whether Zotero can be read now, and if not, why and what to do (Run 4 W2.1): the connector's ping, then one entry of My
   * Library for the number of entries. Nothing is imported; a short limit, so that a busy Zotero is told from a closed one.
   */
  async check(signal?: AbortSignal): Promise<ZoteroCheck> {
    const t0 = this.now();
    const ms = () => Math.round(this.now() - t0);
    const done = (state: ZoteroCheck['state'], message: string, entries: number | null = null): ZoteroCheck => ({ state, message, entries, ms: ms() });
    const limit = this.opts.checkMs ?? { ping: 5_000, entry: 15_000, slow: 3_000 };
    const secs = (x: number) => `${Math.round(x / 1000)} seconds`;
    try {
      const r = await this.gateway.request({ route: 'zotero-loopback', url: new URL('../connector/ping', this.base).href, contexts: this.contexts, timeoutMs: limit.ping, ...(signal ? { signal } : {}) });
      if (r.status !== 200) return done('not-zotero', `Something other than Zotero answers on Zotero’s port (status ${r.status}). Close that program, start Zotero, then check again.`);
    } catch (e) {
      if (e instanceof GatewayFailedError && e.outcome === 'timeout') return done('busy', `Zotero is running but did not answer within ${secs(limit.ping)}. It may be busy syncing or indexing: wait until its sync icon stops, then check again.`);
      if (e instanceof GatewayFailedError) {
        const installed = this.opts.installed?.() ?? null;
        return installed === false
          ? done('absent', 'Zotero was not found where it is usually installed on this computer, and nothing answers on its port. If it is not installed, install Zotero 7 from zotero.org, add your papers, then check again; or import a BibTeX or RIS file instead. If it is installed elsewhere, start it, then check again.')
          : done('closed', 'Zotero is not running. Start Zotero, then check again.');
      }
      throw e;
    }
    try {
      const { headers } = await this.get('users/0/items?format=json&limit=1', limit.entry, 'one entry of My Library');
      const total = Number(headers['total-results']);
      const entries = Number.isFinite(total) ? total : null;
      if (!(headers['x-zotero-version'] || headers['zotero-api-version'])) return done('not-zotero', 'The program that answers on Zotero’s port does not say it is Zotero. Files it names are not read.', entries);
      const took = ms();
      if (took > limit.slow) return done('slow', `Zotero answers, but slowly (${(took / 1000).toFixed(1)} s for one entry). It may be busy syncing or indexing; a large import will take long. Waiting until Zotero is idle helps.`, entries);
      return done('ok', `Zotero is running and its local API is on${entries !== null ? `: ${n(entries)} ${entries === 1 ? 'entry' : 'entries'} in My Library (papers, notes, files and annotations together)` : ''}.`, entries);
    } catch (e) {
      if (e instanceof GatewayFailedError && e.outcome === 'timeout') return done('busy', `Zotero is running but did not answer within ${secs(limit.entry)}. It may be busy syncing or indexing: wait until its sync icon stops, then check again.`);
      if (e instanceof ZoteroUnavailableError && /not enabled/.test(e.message)) return done('api-off', 'Zotero is running, but its local API is off. In Zotero’s settings (Edit, then Settings, then Advanced), tick “Allow other applications on this computer to communicate with Zotero”, then check again. The setting is in Zotero 7 and later; Zotero 6 has no local API, so update it first.');
      if (e instanceof ZoteroUnavailableError && /status 401/.test(e.message)) return done('unauthorized', 'Zotero refused the request (status 401). Restart Zotero; if it persists, turn its local API off and on again in Zotero’s settings.');
      if (e instanceof ZoteroUnavailableError) return done('closed', e.message);
      throw e;
    }
  }

  /** One page, tried again with a longer limit and a smaller page when Zotero is slow (Run 4 W2.4). */
  private async page(path: string, start: number, tries: number): Promise<{ json: unknown[]; headers: Record<string, string>; size: number }> {
    const sep = path.includes('?') ? '&' : '?';
    let last: unknown;
    for (let i = 0; i < Math.min(tries, this.attempts.length); i++) {
      const { ms, page } = this.attempts[i]!;
      if (i > 0) { this.tell(`entries ${n(start + 1)} to ${n(start + page)}`, { attempt: i + 1, seconds: Math.round(ms / 1000) }); await this.sleep(BACKOFF_MS[i] ?? 3_000); }
      else this.tell(`entries ${n(start + 1)} to ${n(start + page)}`);
      try {
        const { json, headers } = await this.get(`${path}${sep}format=json&limit=${page}&start=${start}`, ms, `${path.replace(/\?.*$/, '')}: entries ${start + 1} to ${start + page}${i ? ` (try ${i + 1}, ${Math.round(ms / 1000)} s)` : ''}`);
        if (!Array.isArray(json)) throw new ZoteroUnavailableError('Zotero’s answer was not a list. Restart Zotero and try again.');
        return { json, headers, size: page };
      } catch (e) {
        if (!(e instanceof GatewayFailedError && e.outcome === 'timeout')) throw e;
        last = e;
      }
    }
    const ms = this.attempts[Math.min(tries, this.attempts.length) - 1]!.ms;
    void last;
    throw new ZoteroReadError(`Zotero did not answer for ${Math.round(ms / 1000)} seconds while reading entries ${n(start + 1)} to ${n(start + this.attempts[0]!.page)}. Zotero may be busy syncing or indexing. Try again: what was read is kept.`, true);
  }

  /**
   * All pages of a list, bounded, tried again page by page. A read that fails part-way is kept, and the next read of the same
   * list goes on from there if the library did not change meanwhile (Run 4 W2.5).
   */
  /** What was kept longer than its time is let go, on every read, whether or not it is read again (review R4-1-04). */
  /**
   * The lists of a library being read now are not let go while the read runs, only at its start (review R4-2-09): a read
   * longer than the time kept would otherwise lose its first lists before a failure could keep them for Try again.
   */
  private evict(): void {
    const now = this.now();
    const busy = (k: string) => this.readingNow !== null && k.startsWith(`${this.readingNow}/`);
    for (const [k, v] of this.partial) if (now - v.at > KEPT_MS && !busy(k)) this.partial.delete(k);
    for (const [k, v] of this.done) if (now - v.at > KEPT_MS && !busy(k)) this.done.delete(k);
  }
  /** The library whose chosen collections are being read now. */
  private readingNow: string | null = null;

  /** The library's version and the list's size now, from one entry. */
  private async probe(path: string): Promise<{ version: number | null; total: number }> {
    const sep = path.includes('?') ? '&' : '?';
    const { headers } = await this.get(`${path}${sep}format=json&limit=1`, this.attempts[0]!.ms, `${path.replace(/\?.*$/, '')}: has it changed?`);
    const v = Number(headers['last-modified-version']);
    const t = Number(headers['total-results']);
    return { version: Number.isInteger(v) ? v : null, total: Number.isFinite(t) ? t : NaN };
  }

  private async all(path: string, tries = this.attempts.length, counted = true): Promise<{ items: unknown[]; version: number | null; zotero: boolean }> {
    this.evict();
    let kept = this.run?.fresh ? undefined : this.partial.get(path);
    if (kept) {
      // Goes on only where the library is as it was: the same version, and as many entries in the list (review R4-1-04).
      const now = await this.probe(path);
      if (!(now.version !== null && now.version === kept.version && (!Number.isFinite(kept.total) || now.total === kept.total))) { this.partial.delete(path); kept = undefined; }
    }
    const out: unknown[] = kept ? [...kept.items] : [];
    // Entries already read, by key or id: a page that repeats them means the paging was not honoured, and reading on
    // would plan missing items as removed at the source (review M10-06).
    const seen = new Set<string>();
    const keyOf = (x: unknown) => { const k = (x as { key?: unknown } | null)?.key ?? (x as { id?: unknown } | null)?.id; return typeof k === 'string' || typeof k === 'number' ? String(k) : null; };
    for (const x of out) { const k = keyOf(x); if (k) seen.add(k); }
    let version: number | null = kept?.version ?? null;
    // Whether every answer names Zotero as its program. Only then are files read that it names (ADR 0042).
    let zotero = kept?.zotero ?? true;
    let total = kept?.total ?? NaN;
    // The lists below a paper count as the paper they belong to, not as their entries (review R4-1-13).
    const r = counted ? this.run : null;
    const base = r?.read ?? 0;
    if (r) { r.read = base + out.length; if (kept && Number.isFinite(kept.total)) r.total = (r.total ?? 0) + kept.total; }
    for (let start = out.length; ;) {
      let got;
      try {
        got = await this.page(path, start, tries);
      } catch (e) {
        if (e instanceof ZoteroReadError && e.resumable && out.length) this.partial.set(path, { items: out, version, total, zotero, at: this.now() });
        // A failure that trying again would only repeat lets go of what was kept (review R4-1-04).
        else this.partial.delete(path);
        throw e;
      }
      const { json, headers, size } = got;
      for (const x of json) {
        const k = keyOf(x);
        if (k === null) continue;
        if (seen.has(k)) { this.partial.delete(path); throw new ZoteroUnavailableError('Zotero returned the same entries twice while ResearchBase read them page by page, so nothing was planned. Try again; if it persists, export a BibTeX or RIS file from Zotero and use Import references.'); }
        seen.add(k);
      }
      zotero &&= !!(headers['x-zotero-version'] || headers['zotero-api-version']);
      const v = Number(headers['last-modified-version']);
      // A library changed while it is read can shift entries between pages: an item missed that way would be planned
      // as removed at the source, so the read is started again instead (review M11-13, Run 4 W2.6).
      if (Number.isInteger(v)) {
        if (version !== null && v !== version) { this.partial.delete(path); throw new ChangedWhileRead(CHANGED_WHILE_READ); }
        version = v;
      }
      const t = Number(headers['total-results']);
      if (Number.isFinite(t)) {
        if (Number.isFinite(total) && t !== total) { this.partial.delete(path); throw new ChangedWhileRead(CHANGED_WHILE_READ); }
        if (!Number.isFinite(total) && r) r.total = (r.total ?? 0) + t;
        total = t;
      }
      out.push(...json);
      if (r) r.read = base + out.length;
      if (out.length > MAX_OBJECTS) throw new ZoteroUnavailableError(`This Zotero library holds more than ${n(MAX_OBJECTS)} entries (items, notes and attachments together), more than ResearchBase reads at once. Choose some collections instead of the whole library, or export a BibTeX or RIS file from Zotero and use Import references.`);
      start += json.length;
      if (json.length < size || (Number.isFinite(total) && out.length >= total)) break;
    }
    this.partial.delete(path);
    if (Number.isFinite(total) && out.length !== total) throw new ChangedWhileRead(CHANGED_WHILE_READ);
    return { items: out, version, zotero };
  }

  /** A read started again once when the library changed under it; a second change is told (Run 4 W2.6). */
  private async steady<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) {
      if (!(e instanceof ChangedWhileRead)) throw e;
      try { return await fn(); } catch (again) {
        if (again instanceof ChangedWhileRead) throw new ZoteroReadError('Your Zotero library changed twice while ResearchBase read it, so nothing was planned. Zotero may be syncing: wait until its sync icon stops, then Try again.', false);
        throw again;
      }
    }
  }

  async libraries(): Promise<ZoteroLibrary[]> {
    const libs: ZoteroLibrary[] = [{ path: 'users/0', name: 'My Library', kind: 'personal' }];
    const { items } = await this.all('users/0/groups');
    for (const g of items) {
      const id = (g as { id?: unknown })?.id;
      const name = (g as { data?: { name?: unknown } })?.data?.name;
      if (typeof id === 'number' && Number.isInteger(id) && id > 0) libs.push({ path: `groups/${id}`, name: typeof name === 'string' ? name.slice(0, 300) : `Group ${id}`, kind: 'group' });
    }
    return libs;
  }

  async collections(lib: ZoteroLibrary): Promise<{ collections: ZoteroCollectionData[]; skipped: number }> {
    checkLibrary(lib);
    if (this.run) this.run.phase = 'collections';
    const { items } = await this.steady(() => this.all(`${lib.path}/collections`));
    const collections: ZoteroCollectionData[] = [];
    let skipped = 0;
    for (const x of items) {
      const d = (x as { data?: unknown })?.data as Record<string, unknown> | undefined;
      if (!d || typeof d.key !== 'string' || !KEY.test(d.key) || typeof d.name !== 'string' || !(d.parentCollection === false || (typeof d.parentCollection === 'string' && KEY.test(d.parentCollection)))) {
        skipped++;
        continue;
      }
      const count = (x as { meta?: { numItems?: unknown } }).meta?.numItems;
      collections.push({ key: d.key, name: d.name.slice(0, 500), parentCollection: d.parentCollection as string | false, ...(typeof d.version === 'number' ? { version: d.version } : {}), ...(typeof count === 'number' ? { count } : {}) });
    }
    return { collections, skipped };
  }

  /**
   * Items of a library, or of one collection (not its subcollections), with their child notes and attachments.
   * `since` asks only for what changed after a library version (linked collections, REQ-ZOT-06). `includeTrashed`
   * also lists items in Zotero's trash, marked `deleted`, so an item moved there counts as removed at the source.
   */
  async items(lib: ZoteroLibrary, opts: { collection?: string; since?: number; includeTrashed?: boolean } = {}): Promise<{ items: ZoteroItemData[]; skipped: number; /** Titles or keys of entries that could not be read. */ unreadable: string[]; version: number | null }> {
    checkLibrary(lib);
    if (opts.collection !== undefined && !KEY.test(opts.collection)) throw new Error('invalid collection key');
    const where = opts.collection ? `${lib.path}/collections/${opts.collection}/items` : `${lib.path}/items`;
    const query = [opts.since !== undefined ? `since=${Math.max(0, Math.floor(opts.since))}` : '', opts.includeTrashed ? 'includeTrashed=1' : ''].filter(Boolean).join('&');
    if (this.run) { this.run.phase = 'entries'; this.run.read = 0; this.run.total = null; }
    const { items, version, zotero } = await this.steady(() => { if (this.run) { this.run.read = 0; this.run.total = null; } return this.all(query ? `${where}?${query}` : where); });
    return cleaned(items, zotero, version);
  }

  /**
   * Only the chosen collections (Run 4 W2.2): their top-level items, then the notes and files of each, then the annotations of
   * each file. Nothing else of the library is read, so nothing outside them can be planned as removed: the caller plans no
   * removal from such a read (the guard of review M10-06 and M11-13 needs a whole read).
   */
  async collectionItems(lib: ZoteroLibrary, keys: readonly string[], concurrency = 4): Promise<{ items: ZoteroItemData[]; skipped: number; unreadable: string[]; version: number | null }> {
    checkLibrary(lib);
    for (const k of keys) if (!KEY.test(k)) throw new Error('invalid collection key');
    const mine = (path: string) => path.startsWith(`${lib.path}/`);
    // What was kept counts its time from when the read failed or was stopped, not from when each list was read: a slow read
    // longer than that time keeps what it read for Try again (review R4-1b-03).
    const keepFromNow = () => { const t = this.now(); for (const [k, v] of this.done) if (mine(k)) v.at = t; for (const [k, v] of this.partial) if (mine(k)) v.at = t; };
    return this.steady(async () => {
      // Let go what is too old at the start, then nothing of this library until the read ends.
      this.evict();
      this.readingNow = lib.path;
      try { return await this.readCollections(lib, keys, concurrency, mine); } catch (e) { keepFromNow(); throw e; } finally { this.readingNow = null; }
    });
  }

  private async readCollections(lib: ZoteroLibrary, keys: readonly string[], concurrency: number, mine: (path: string) => boolean): Promise<{ items: ZoteroItemData[]; skipped: number; unreadable: string[]; version: number | null }> {
    {
      if (this.run) { this.run.phase = 'entries'; this.run.read = 0; this.run.total = null; }
      this.evict();
      // Lists read to their end by an earlier try are used again while the library is at the same version: one entry of the
      // first collection says so. A changed library is read again from the start (review R4-1-01).
      const tops = keys.map((k) => `${lib.path}/collections/${k}/items/top`);
      const kept = [...this.done.entries()].filter(([k]) => mine(k));
      if (kept.length && !this.run?.fresh) {
        // Each kept list of a chosen collection's papers is asked for one entry: the library's version, and as many papers
        // as before (review R4-1b-03). Lists below the papers are guarded by the version alone.
        let now: number | null | undefined;
        let changed = false;
        for (const [k, v] of kept) {
          if (!tops.includes(k)) continue;
          const p = await this.probe(k);
          now ??= p.version;
          if (p.version === null || p.version !== v.version || p.total !== v.items.length) { changed = true; break; }
        }
        if (!changed && now === undefined) now = (await this.probe(tops[0]!)).version;
        for (const [k, v] of kept) if (changed || now === null || v.version !== now) this.done.delete(k);
      }
      const once = async (path: string, counted: boolean) => {
        const had = this.run?.fresh ? undefined : this.done.get(path);
        if (had) return had;
        const got = await this.all(path, this.attempts.length, counted);
        this.done.set(path, { ...got, at: this.now() });
        return got;
      };
      const raw = new Map<string, unknown>();
      let zotero = true;
      let version: number | null = null;
      const same = (v: number | null) => { if (v === null) return; if (version !== null && v !== version) { for (const k of [...this.done.keys()]) if (mine(k)) this.done.delete(k); throw new ChangedWhileRead(CHANGED_WHILE_READ); } version = v; };
      for (const k of keys) {
        const got = await once(`${lib.path}/collections/${k}/items/top`, true);
        zotero &&= got.zotero;
        same(got.version);
        for (const x of got.items) { const key = (x as { key?: unknown })?.key; if (typeof key === 'string' && !raw.has(key)) raw.set(key, x); }
      }
      // Below each paper its notes and files; below each file its annotations. An entry that says it has none, and a note or
      // an annotation, which cannot have any, is not asked (review R4-1-11).
      const hasChildren = (x: unknown) => {
        const t = (x as { data?: { itemType?: unknown } })?.data?.itemType;
        if (t === 'note' || t === 'annotation') return false;
        const c = (x as { meta?: { numChildren?: unknown } })?.meta?.numChildren;
        return !(typeof c === 'number' && c === 0);
      };
      let parents = [...raw.entries()].filter(([, x]) => hasChildren(x)).map(([k]) => k);
      const run = this.run;
      if (run) { run.phase = 'children'; run.read = 0; run.total = parents.length; }
      for (let depth = 0; depth < 2 && parents.length; depth++) {
        const next: string[] = [];
        let at = 0;
        // When one list fails, the others stop asking: the read has ended (review R4-1-02).
        let ended = false;
        const worker = async () => {
          while (!ended && at < parents.length) {
            const key = parents[at++]!;
            if (!KEY.test(key)) continue;
            let got;
            try {
              got = await once(`${lib.path}/items/${key}/children`, false);
              if (ended) return;
              same(got.version);
            } catch (e) { ended = true; throw e; }
            zotero &&= got.zotero;
            for (const x of got.items) {
              const d = (x as { data?: { key?: unknown; itemType?: unknown } })?.data;
              const ck = d?.key;
              if (typeof ck !== 'string' || raw.has(ck)) continue;
              raw.set(ck, x);
              if (d?.itemType === 'attachment' && hasChildren(x)) next.push(ck);
            }
            if (run) run.read++;
          }
        };
        const workers = Array.from({ length: Math.max(1, Math.min(concurrency, parents.length)) }, worker);
        const settled = await Promise.allSettled(workers);
        const failed = settled.find((x): x is PromiseRejectedResult => x.status === 'rejected');
        if (failed) throw failed.reason;
        parents = next;
        if (run && next.length) run.total = (run.total ?? 0) + next.length;
      }
      // Kept only for trying again after a read that did not finish: a read that did lets them go, so the next import reads
      // Zotero as it is then, whether or not its version said it changed.
      for (const k of [...this.done.keys()]) if (mine(k)) this.done.delete(k);
      return cleaned([...raw.values()], zotero, version);
    }
  }
}

/** Only entries that can be read; the others are named. Files only from an answer that says it is Zotero's. */
function cleaned(items: readonly unknown[], zotero: boolean, version: number | null): { items: ZoteroItemData[]; skipped: number; unreadable: string[]; version: number | null } {
  const out: ZoteroItemData[] = [];
  const unreadable: string[] = [];
  for (const x of items) {
    const d = cleanItem((x as { data?: unknown })?.data, (x as { links?: unknown })?.links);
    if (!d) { const { key, data } = (x ?? {}) as { key?: unknown; data?: { title?: unknown } }; unreadable.push([data?.title, key].map((v) => (typeof v === 'string' ? v.slice(0, 200) : '')).filter(Boolean).join(' · ')); continue; }
    if (!zotero) delete d.file;
    out.push(d);
  }
  return { items: out, skipped: unreadable.length, unreadable, version };
}

function checkLibrary(lib: ZoteroLibrary): void {
  if (!/^(users\/0|groups\/[1-9]\d{0,12})$/.test(lib.path)) throw new Error('invalid library');
}

const STRING_FIELDS = ['itemType', 'title', 'date', 'publicationTitle', 'proceedingsTitle', 'conferenceName', 'bookTitle', 'university', 'institution', 'repository', 'volume', 'issue', 'reportNumber', 'seriesNumber', 'publisher', 'series', 'seriesTitle', 'thesisType', 'pages', 'DOI', 'url', 'abstractNote', 'extra', 'citationKey', 'parentItem', 'note', 'contentType', 'linkMode', 'filename', 'path', 'annotationType', 'annotationText', 'annotationComment', 'annotationColor', 'annotationPosition', 'annotationAuthorName'] as const;
const LIMITS: Partial<Record<(typeof STRING_FIELDS)[number], number>> = { abstractNote: 50_000, note: 1_000_000, extra: 20_000, annotationText: 20_000, annotationComment: 20_000, annotationPosition: 200_000, path: 4000 };

/** Only known fields of the expected types, with lengths bounded; anything else is dropped. */
export function cleanItem(raw: unknown, links?: unknown): ZoteroItemData | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.key !== 'string' || !KEY.test(d.key) || typeof d.itemType !== 'string') return null;
  const out: ZoteroItemData = { key: d.key, itemType: d.itemType.slice(0, 50) };
  if (typeof d.version === 'number' && Number.isInteger(d.version)) out.version = d.version;
  for (const f of STRING_FIELDS) {
    const v = d[f];
    if (typeof v === 'string' && f !== 'itemType') (out as unknown as Record<string, string>)[f] = v.slice(0, LIMITS[f] ?? 2000);
  }
  if (Array.isArray(d.creators)) {
    out.creators = d.creators.filter((c): c is Record<string, unknown> => !!c && typeof c === 'object' && typeof (c as Record<string, unknown>).creatorType === 'string').slice(0, 2000)
      .map((c) => ({
        creatorType: String(c.creatorType).slice(0, 50),
        ...(typeof c.firstName === 'string' ? { firstName: c.firstName.slice(0, 300) } : {}),
        ...(typeof c.lastName === 'string' ? { lastName: c.lastName.slice(0, 300) } : {}),
        ...(typeof c.name === 'string' ? { name: c.name.slice(0, 500) } : {}),
      }));
  }
  if (Array.isArray(d.tags)) out.tags = d.tags.filter((t): t is { tag: string; type?: unknown } => !!t && typeof (t as { tag?: unknown }).tag === 'string').slice(0, 1000).map((t) => ({ tag: t.tag.slice(0, 200), ...(t.type === 1 ? { type: 1 } : {}) }));
  if (Array.isArray(d.collections)) out.collections = d.collections.filter((c): c is string => typeof c === 'string' && KEY.test(c));
  if (d.deleted === true || d.deleted === 1) out.deleted = true;
  const { enclosure, attachment } = (links && typeof links === 'object' ? links : {}) as { enclosure?: { href?: unknown; length?: unknown }; attachment?: { href?: unknown } };
  if (enclosure && typeof enclosure === 'object') out.file = { url: typeof enclosure.href === 'string' && enclosure.href.length <= 8000 ? enclosure.href : null, size: typeof enclosure.length === 'number' && enclosure.length >= 0 ? enclosure.length : null };
  const best = typeof attachment?.href === 'string' ? /\/items\/([A-Z0-9]{8})$/.exec(attachment.href)?.[1] : undefined;
  if (best) out.best = best;
  return out;
}
