import { GatewayDeniedError, GatewayFailedError, GatewayRedirectError, type Gateway, type GatewayResponse, type Route, type RouteSpec } from '@researchbase/core/net/gateway';
import { PlaceError } from '@researchbase/core/service/backupPlace';

/**
 * Microsoft Graph as far as files need it (REQ-MS-04), from its documentation of 2026-12. Nothing here was tried against
 * the service: that needs a registration only the owner can make.
 *
 * The access token goes to graph.microsoft.com and nowhere else. An upload session and a download name a full address at
 * another host that carries its own permission: it is used as a whole, without the token, through the second gateway, which
 * reaches public https addresses only. Such an address is never logged and never part of a message.
 */
export const GRAPH = 'https://graph.microsoft.com/v1.0/';
/** A part of an upload: a multiple of 320 KiB, as Graph requires, and below its 60 MiB. */
const UNIT = 320 * 1024;
export const PART = 32 * UNIT;
const ANSWER = 4 * 2 ** 20;
const TRIES = 5;
const LONGEST_WAIT_MS = 5 * 60_000;

export type GraphFailure = 'signed-out' | 'not-allowed' | 'missing' | 'exists' | 'full' | 'busy' | 'unreachable' | 'not-understood' | 'cancelled';
export class GraphError extends PlaceError {
  constructor(code: GraphFailure, message: string) {
    super(code, message);
  }
}

export interface DriveItem { id: string; name: string; size: number }
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
type Json = Record<string, unknown>;
type GatewayWith = (routes: Partial<Record<Route, RouteSpec>>) => Gateway;

export interface GraphOptions {
  gateway: GatewayWith;
  /** The same with the connection that goes to public addresses only, for the addresses Graph names. */
  links: GatewayWith;
  /** A token; with the one that was refused, a new one. Null when the person has to sign in again. */
  token: (refused: string | null) => Promise<string | null>;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /**
   * The longest pause between two tries (default five minutes). When the service asks for a longer one, nothing more is
   * asked of it until that time has passed: what comes meanwhile is refused at once.
   */
  longestWaitMs?: number;
  now?: () => number;
}

/** Waits, or less long when `signal` ends it: whoever waits looks at the signal next. */
export const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((ok) => {
  if (signal?.aborted) return ok();
  const end = () => { clearTimeout(t); signal?.removeEventListener('abort', end); ok(); };
  const t = setTimeout(end, ms);
  signal?.addEventListener('abort', end, { once: true });
});

const GRAPH_ROUTE: RouteSpec = {
  // No redirect is followed: the token would go along.
  destinations: [GRAPH], methods: ['GET', 'POST', 'DELETE'], timeoutMs: 60_000, maxResponseBytes: ANSWER, maxRedirects: 0, loopback: false, headers: ['authorization', 'accept', 'content-type'],
};
const linkRoute = (url: string): RouteSpec => ({ destinations: [url], exact: true, methods: ['GET', 'PUT', 'DELETE'], timeoutMs: 10 * 60_000, maxResponseBytes: PART + 64 * 1024, maxRedirects: 0, loopback: false, headers: ['content-range', 'range'] });

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const notUnderstood = () => new GraphError('not-understood', 'Microsoft’s answer was not understood. Try again later.');
const cancelled = () => new GraphError('cancelled', 'Stopped.');
const missing = () => new GraphError('missing', 'This file is not at Microsoft any more. Open the list again.');

function json(r: GatewayResponse): Json {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(r.body));
    if (isObject(v)) return v;
  } catch { /* told below */ }
  throw notUnderstood();
}
function item(v: unknown): DriveItem {
  if (!isObject(v) || typeof v.id !== 'string' || !v.id || typeof v.name !== 'string' || !Number.isSafeInteger(v.size) || (v.size as number) < 0) throw notUnderstood();
  return { id: v.id, name: v.name, size: v.size as number };
}
/** An address Graph names, only over https and with nobody's name in it. */
function link(v: unknown): string {
  const u = typeof v === 'string' && URL.canParse(v) ? new URL(v) : null;
  if (u?.protocol !== 'https:' || u.username || u.password) throw notUnderstood();
  return u.href;
}

function refusal(status: number): GraphError {
  if (status === 401) return new GraphError('signed-out', 'The sign-in at Microsoft has ended. Sign in again.');
  if (status === 403) return new GraphError('not-allowed', 'Microsoft does not allow this. The account or its organisation may have to permit it first: ask an administrator.');
  if (status === 404 || status === 410) return missing();
  if (status === 409) return new GraphError('exists', 'A file with this name is there already. Rename it, or remove the one at Microsoft.');
  if (status === 507) return new GraphError('full', 'There is no room left at Microsoft for this file. Free some space there, then try again.');
  if (passing(status)) return new GraphError('busy', 'Microsoft is busy or has trouble. Try again later.');
  return new GraphError('not-understood', `Microsoft refused this (status ${status}). Try again later; if it stays, sign in again.`);
}
const passing = (status: number) => status === 429 || [500, 502, 503, 504].includes(status);

/** Percent-encoded as one part of a path, so that a name can never lead elsewhere. */
export const part = (name: string): string => encodeURIComponent(name);

export class Graph {
  constructor(private readonly o: GraphOptions) {}

  /** The time the service asks for, or a pause that grows; null when that is longer than anyone would wait. */
  private pause(n: number, after?: string): number | null {
    const asked = after === undefined ? NaN : Number(after) * 1000;
    const ms = Number.isFinite(asked) && asked >= 0 ? asked : 1000 * 2 ** n;
    if (ms <= (this.o.longestWaitMs ?? LONGEST_WAIT_MS)) return ms;
    if (Number.isFinite(asked)) this.quietUntil = Math.max(this.quietUntil, this.clock() + ms);
    return null;
  }

  /** The service asked for quiet until then (review M44-07). */
  private quietUntil = 0;
  private clock(): number {
    return (this.o.now ?? Date.now)();
  }
  private quiet(): void {
    if (this.clock() < this.quietUntil) throw refusal(429);
  }

  private async once(f: () => Promise<GatewayResponse>, signal?: AbortSignal): Promise<GatewayResponse> {
    try {
      return await f();
    } catch (e) {
      if (signal?.aborted) throw cancelled();
      if (e instanceof GatewayRedirectError) throw new GraphError('unreachable', 'The network answered instead of Microsoft. If it has a sign-in page, sign in there first.');
      if (e instanceof GatewayDeniedError) throw new GraphError('not-allowed', e.message);
      if (e instanceof GatewayFailedError) throw e.outcome === 'too-large' ? notUnderstood() : new GraphError('unreachable', 'Microsoft could not be reached. Check the network, then try again.');
      throw e;
    }
  }

  /** One request to Graph, with a new token once and patience where it is asked for. `path` is below `GRAPH`, or a next page. */
  async ask(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<GatewayResponse> {
    const url = path.startsWith('https:') ? path : GRAPH + path;
    let token = await this.o.token(null);
    let renewed = false;
    for (let n = 0; ; n++) {
      if (signal?.aborted) throw cancelled();
      this.quiet();
      if (!token) throw refusal(401);
      const r = await this.once(() => this.o.gateway({ storage: GRAPH_ROUTE }).request({
        route: 'storage', url, method, contexts: [], ...(signal ? { signal } : {}), ...(body === undefined ? {} : { body: new TextEncoder().encode(JSON.stringify(body)) }),
        headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      }), signal);
      if (r.status >= 200 && r.status < 300) return r;
      if (r.status === 401 && !renewed) {
        renewed = true;
        token = await this.o.token(token);
        continue;
      }
      const wait = passing(r.status) && n < TRIES ? this.pause(n, r.headers['retry-after']) : null;
      if (wait === null) throw refusal(r.status);
      await this.o.sleep(wait, signal);
    }
  }

  async item(path: string, signal?: AbortSignal): Promise<DriveItem> {
    return item(json(await this.ask('GET', path, undefined, signal)));
  }

  /** Every file in a folder. */
  async children(folder: string, signal?: AbortSignal): Promise<DriveItem[]> {
    return (await this.entries(folder, signal)).files;
  }

  /** The files and the names of the folders in a folder, page by page. `folder` is an item, or a path from one (`…root:/Name`). */
  async entries(folder: string, signal?: AbortSignal): Promise<{ files: DriveItem[]; folders: string[] }> {
    const out = { files: [] as DriveItem[], folders: [] as string[] };
    let next: string | null = `${folder}${folder.includes(':/') ? ':' : ''}/children?$select=id,name,size,file,folder`;
    for (let pages = 0; next; pages++) {
      if (pages > 1000) throw notUnderstood();
      const r = json(await this.ask('GET', next, undefined, signal));
      if (!Array.isArray(r.value)) throw notUnderstood();
      for (const v of r.value) {
        if (isObject(v) && isObject(v.file)) out.files.push(item(v));
        else if (isObject(v) && isObject(v.folder) && typeof v.name === 'string') out.folders.push(v.name);
      }
      const more = r['@odata.nextLink'];
      next = more === undefined ? null : link(more);
    }
    return out;
  }

  /** True when it was there. Microsoft moves it to its recycle bin. */
  async remove(path: string, signal?: AbortSignal): Promise<boolean> {
    try {
      await this.ask('DELETE', path, undefined, signal);
      return true;
    } catch (e) {
      if (e instanceof GraphError && e.code === 'missing') return false;
      throw e;
    }
  }

  private toLink(url: string, method: Method, headers: Record<string, string>, body?: Uint8Array, signal?: AbortSignal): Promise<GatewayResponse> {
    return this.once(() => this.o.links({ 'storage-link': linkRoute(url) }).request({ route: 'storage-link', url, method, headers, contexts: [], ...(body ? { body } : {}), ...(signal ? { signal } : {}) }), signal);
  }

  /**
   * A new file at a path such as `…:/Folder/name`, in parts. A name that is taken is refused (`exists`), never replaced. After a break the session
   * says which part comes next; a session that is gone is begun again once.
   */
  async upload(path: string, name: string, size: number, read: (at: number, n: number) => Promise<Uint8Array>, o: { signal?: AbortSignal; sent?: (bytes: number) => void } = {}): Promise<DriveItem> {
    if (!Number.isSafeInteger(size) || size < 1) throw new Error('nothing to upload');
    for (let again = false; ; again = true) {
      const s = json(await this.ask('POST', `${path}:/createUploadSession`, { item: { '@microsoft.graph.conflictBehavior': 'fail', name } }, o.signal));
      const url = link(s.uploadUrl);
      let done: DriveItem | null;
      try {
        done = await this.parts(url, size, read, o);
      } catch (e) {
        // Best effort: what was sent so far would lie there until the session ends by itself.
        await this.toLink(url, 'DELETE', {}).catch(() => undefined);
        throw e;
      }
      // A session ends with its last part. When only the answer to that was lost, the file is there (review M44-10).
      done ??= await this.item(`${path}?$select=id,name,size`, o.signal).catch((e: unknown) => { if (e instanceof GraphError && e.code === 'missing') return null; throw e; });
      if (done) {
        if (done.size === size) return done;
        // Not what was sent: it is not left there to be taken for a copy.
        await this.remove(path, o.signal);
        throw notUnderstood();
      }
      if (again) throw new GraphError('unreachable', 'Microsoft lost the upload twice. Try again later.');
    }
  }

  /** The finished file, or null when the session is gone. */
  private async parts(url: string, size: number, read: (at: number, n: number) => Promise<Uint8Array>, o: { signal?: AbortSignal; sent?: (bytes: number) => void }): Promise<DriveItem | null> {
    let at = 0;
    let furthest = -1;
    let stuck = 0;
    let most = PART;
    for (;;) {
      if (o.signal?.aborted) throw cancelled();
      // As many tries as a request has, counted anew whenever something arrived.
      if (at > furthest) { furthest = at; stuck = 0; } else if (++stuck > TRIES) throw refusal(503);
      const n = Math.min(most, size - at);
      const bytes = await read(at, n);
      if (bytes.byteLength !== n) throw new Error('the file changed while it was sent');
      let r: GatewayResponse | null = null;
      try {
        r = await this.toLink(url, 'PUT', { 'content-range': `bytes ${at}-${at + bytes.byteLength - 1}/${size}` }, bytes, o.signal);
      } catch (e) {
        if (!(e instanceof GraphError) || e.code !== 'unreachable' || stuck >= TRIES) throw e;
        // Over a slow line a whole part may never arrive in its time: the next try is with a smaller one.
        most = Math.max(UNIT, Math.floor(most / 2 / UNIT) * UNIT);
      }
      if (r?.status === 200 || r?.status === 201) return item(json(r));
      if (r?.status === 404) return null;
      if (r?.status === 202) {
        at = expected(json(r), size);
        o.sent?.(at);
        continue;
      }
      if (r && r.status !== 416 && !passing(r.status)) throw refusal(r.status);
      const wait = r?.status === 416 ? 0 : this.pause(stuck, r?.headers['retry-after']);
      if (wait === null) throw refusal(503);
      if (wait) await this.o.sleep(wait, o.signal);
      // What arrived is known only there.
      const now = await this.toLink(url, 'GET', {}, undefined, o.signal).catch((e: unknown) => { if (e instanceof GraphError && e.code === 'unreachable') return null; throw e; });
      if (now?.status === 404) return null;
      if (now?.status === 200) at = expected(json(now), size);
    }
  }

  /** A file piece by piece, as many bytes as Graph says it has. */
  async download(path: string, take: (piece: Uint8Array) => void | Promise<void>, o: { signal?: AbortSignal; most?: number } = {}): Promise<number> {
    const where = async () => {
      const v = json(await this.ask('GET', `${path}?$select=id,name,size,@microsoft.graph.downloadUrl`, undefined, o.signal));
      return { size: item(v).size, url: link(v['@microsoft.graph.downloadUrl']) };
    };
    const { size, url } = await where();
    if (o.most !== undefined && size > o.most) throw new GraphError('not-understood', 'This file is larger than any that was put there. Ask whoever put it there to put it there again.');
    let from = url;
    let tries = 0;
    for (let at = 0; at < size;) {
      if (o.signal?.aborted) throw cancelled();
      const n = Math.min(PART, size - at);
      let r: GatewayResponse | null = null;
      try {
        r = await this.toLink(from, 'GET', { range: `bytes=${at}-${at + n - 1}` }, undefined, o.signal);
      } catch (e) {
        if (!(e instanceof GraphError) || e.code !== 'unreachable' || tries >= TRIES) throw e;
      }
      // Answered whole (200) it is right only where the whole file was asked for.
      if (r && (r.status === 206 || (r.status === 200 && n === size)) && r.body.byteLength === n) {
        await take(r.body);
        at += n;
        tries = 0;
        continue;
      }
      if (r && (r.status === 200 || r.status === 206)) throw notUnderstood();
      // Graph has just named this file, so a host that does not know it says nothing about the file (review M44-05).
      if (++tries > TRIES) throw refusal(r && r.status !== 404 && r.status !== 410 ? r.status : 503);
      const wait = !r || passing(r.status) ? this.pause(tries, r?.headers['retry-after']) : 0;
      if (wait === null) throw refusal(503);
      if (wait) await this.o.sleep(wait, o.signal);
      // The address lasts only a while.
      const now = await where();
      if (now.size !== size) throw notUnderstood();
      from = now.url;
    }
    return size;
  }
}

/** Where the next part begins, of `nextExpectedRanges` such as `["12345-"]`. */
function expected(v: Json, size: number): number {
  const first = Array.isArray(v.nextExpectedRanges) ? /^(\d{1,15})-/.exec(String(v.nextExpectedRanges[0])) : null;
  const at = first ? Number(first[1]) : NaN;
  if (!(at >= 0 && at < size)) throw notUnderstood();
  return at;
}
