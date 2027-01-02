/**
 * The one outbound gateway of the core (ARCHITECTURE, SECURITY "Privacy gateway", review P1-4). Every network
 * request of the application goes through `Gateway.request`: the renderer has no network, main does no data work,
 * and the extractor has none. A request names a route and the contexts (projects) its content comes from:
 *
 * - The route fixes the permitted destinations (scheme, host, port, path prefix), the methods, a time limit and a
 *   response size limit. There is no generic URL route.
 * - Every context must permit the route; an unknown project policy denies. A request is decided before any byte is
 *   sent, so a denied request sends zero bytes.
 * - Redirects are followed by hand and each target is checked again like the first.
 * - In offline mode only loopback routes run.
 * - The log records the route, host, method, status, byte counts and outcome, never paths, queries, headers, bodies
 *   or credentials, because those can hold titles, queries or keys.
 */

export type Route = 'zotero-loopback' | 'identifier-lookup' | 'discovery' | 'open-copy' | 'web-search' | 'ai' | 'sync' | 'identity' | 'storage' | 'storage-link' | 'updates';

export interface RouteSpec {
  /** Destinations as URL prefixes; a request URL must start with one of them after normalization. */
  destinations: string[];
  /** The destinations are whole addresses, not prefixes. */
  exact?: boolean;
  methods: ('GET' | 'POST' | 'PUT' | 'DELETE')[];
  timeoutMs: number;
  maxResponseBytes: number;
  maxRedirects: number;
  /** Loopback routes run in offline mode (the user's own computer). */
  loopback: boolean;
  /** Request headers the route may set; anything else is refused. */
  headers: string[];
}

/**
 * The fixed routes this version uses. `discovery` (the services that are switched on, `scholarly.ts`), `web-search` (the one the
 * reader set up, `webSearch.ts`), `open-copy` (the host of one PDF, `openCopy.ts`), `ai` (one model server, `aiRoute.ts`), `sync` (one group
 * server, `syncRoute.ts`) and `identity` (one address of its sign-in provider, `signIn.ts`) are made for the server used.
 * `storage` (an optional place for copies of files) and `storage-link` (one whole address that such a place names) are made by
 * an adapter outside the core (`packages/adapters-microsoft`).
 */
export const ROUTES: Partial<Record<Route, RouteSpec>> = {
  'zotero-loopback': {
    // The connector's ping answers while the local API may be off: it tells a closed Zotero from one whose API is off (Run 4 W2).
    destinations: ['http://localhost:23119/api/', 'http://localhost:23119/connector/ping'],
    methods: ['GET'],
    // The ceiling of one request to Zotero; each request is limited by its silence, 15, 30 or 60 s by its try (Run 4 W2.4).
    timeoutMs: 180_000,
    maxResponseBytes: 64 * 1024 * 1024,
    maxRedirects: 0,
    loopback: true,
    headers: ['zotero-api-version', 'accept'],
  },
  'identifier-lookup': {
    // doi.org's handle service is asked only after Crossref does not know a DOI, to tell an unregistered one from a wrong one (Run 4 W1.7).
    destinations: ['https://api.crossref.org/works/', 'https://export.arxiv.org/api/query', 'https://doi.org/api/handles/'],
    methods: ['GET'],
    timeoutMs: 20_000,
    maxResponseBytes: 4 * 1024 * 1024,
    maxRedirects: 3,
    loopback: false,
    // A generic name for the application, with no person or installation in it (review M9-02).
    headers: ['accept', 'user-agent'],
  },
};

/** What a project allows to leave the device (stored with the project; AI_DESIGN privacy modes extend it). */
export interface NetPolicy {
  routes: ReadonlySet<Route>;
}

export interface GatewayRequest {
  route: Route;
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  body?: Uint8Array;
  /** The projects whose content the request carries; an empty list is the personal library outside projects. */
  contexts: string[];
  signal?: AbortSignal;
  /** A shorter limit than the route's, for one request (a connection check; a first try of a page). Never longer. */
  timeoutMs?: number;
  /** A lower limit on the answer's size than the route's, for one request (a signed file's size, ADR 0064 §9.1). Never higher. */
  maxBytes?: number;
  /**
   * A limit on silence, not on the whole request: it starts again when the answer's headers come and with every part of
   * its body (Run 4 W2.4). The route's own limit stays the ceiling of the whole request.
   */
  idleMs?: number;
}

export interface GatewayResponse {
  status: number;
  contentType: string;
  body: Uint8Array;
  /** Response headers the route needs (lower-case names); others are dropped. */
  headers: Record<string, string>;
}

export interface GatewayLogEntry {
  at: string;
  route: Route;
  host: string;
  method: string;
  outcome: 'sent' | 'denied' | 'failed' | 'timeout' | 'too-large' | 'redirect-denied';
  status: number | null;
  bytesSent: number;
  bytesReceived: number;
  /** Why a request was denied, in words that contain no request data. */
  reason?: string;
  /** How long it took, in milliseconds (Run 4 W10). */
  ms?: number;
  /** The pause the service asked for (`Retry-After`), in seconds, where it asked. */
  pauseS?: number;
}

/** A `Retry-After` header in seconds: a number, or a date from now. Null where there is none or it cannot be read. */
export function retryAfterSeconds(v: string | null, now = Date.now()): number | null {
  if (!v) return null;
  if (/^\d{1,9}$/.test(v.trim())) return Number(v.trim());
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, Math.round((at - now) / 1000)) : null;
}

export class GatewayDeniedError extends Error {
  readonly code = 'denied';
}

/** The service sent us elsewhere, as a sign-in portal of a network does: not decided here, and a later try may go through. */
export class GatewayRedirectError extends GatewayDeniedError {}

/** Thrown by a gateway's fetch before anything is sent: the address stands for a place this connection does not go to. */
export class DestinationError extends Error {}

/** Why a connection failed, where the system said so: for a message that names the remedy (step 9 of the Run 3 plan). */
export type FailedBecause = 'not-https' | 'certificate' | 'refused' | 'unknown-name';

export class GatewayFailedError extends Error {
  constructor(message: string, readonly outcome: GatewayLogEntry['outcome'], readonly because?: FailedBecause) {
    super(message);
  }
}

/** The system's code for a failed connection (Node's fetch puts it on `cause`), read as one of a few kinds; nothing else of it is kept. */
export function failedBecause(e: unknown): FailedBecause | undefined {
  const codes: string[] = [];
  for (let x: unknown = e, i = 0; x && typeof x === 'object' && i < 4; x = (x as { cause?: unknown }).cause, i++) {
    const c = (x as { code?: unknown }).code;
    if (typeof c === 'string') codes.push(c);
    const m = (x as { message?: unknown }).message;
    if (typeof m === 'string' && /wrong version number|ERR_SSL_WRONG_VERSION|ERR_SSL_PROTOCOL_ERROR/i.test(m)) codes.push('NOT_HTTPS');
    else if (typeof m === 'string' && /ERR_CERT|ERR_SSL/.test(m)) codes.push('CERT');
  }
  // https asked of a port that does not speak it (review M53-B-09): no certificate is involved.
  if (codes.some((c) => c === 'NOT_HTTPS' || /WRONG_VERSION_NUMBER|ERR_SSL_PROTOCOL_ERROR/i.test(c))) return 'not-https';
  if (codes.some((c) => /CERT|SELF_SIGNED|ALTNAME|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|TLS|SSL/i.test(c))) return 'certificate';
  if (codes.includes('ECONNREFUSED')) return 'refused';
  if (codes.some((c) => c === 'ENOTFOUND' || c === 'EAI_AGAIN' || c === 'EAI_NONAME')) return 'unknown-name';
  return undefined;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: Uint8Array; redirect: 'manual'; signal: AbortSignal }) => Promise<Response>;

export interface GatewayOptions {
  routes?: Partial<Record<Route, RouteSpec>>;
  fetch?: FetchLike;
  /** The network policy of a project, or null when it is unknown (which denies). */
  policy: (projectId: string) => NetPolicy | null;
  /** The policy for content outside any project (the personal library). */
  personalPolicy: () => NetPolicy;
  offline: () => boolean;
  log: (e: GatewayLogEntry) => void;
  now?: () => string;
}

/** Response headers kept for callers (paging of the Zotero API, and whether Zotero answers, ADR 0042; OpenAlex's budget, Run 4 W3). */
const KEEP_HEADERS = ['etag', 'total-results', 'last-modified-version', 'link', 'content-type', 'retry-after', 'x-zotero-version', 'zotero-api-version', 'x-ratelimit-limit-usd', 'x-ratelimit-remaining-usd', 'x-ratelimit-reset'];

export class Gateway {
  private readonly routes: Partial<Record<Route, RouteSpec>>;
  private readonly fetchImpl: FetchLike;

  constructor(private readonly opts: GatewayOptions) {
    this.routes = opts.routes ?? ROUTES;
    this.fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init as RequestInit));
  }

  /** Whether a request would be allowed now, without sending anything (for showing a button as available). */
  check(route: Route, contexts: string[]): { ok: true } | { ok: false; reason: string } {
    const spec = this.routes[route];
    if (!spec) return { ok: false, reason: 'This kind of connection is not available in this version, so nothing needs doing.' };
    if (this.opts.offline() && !spec.loopback) return { ok: false, reason: 'ResearchBase is set to work offline. Go online, then try again.' };
    const policies = contexts.length ? contexts.map((p) => this.opts.policy(p)) : [this.opts.personalPolicy()];
    if (policies.some((p) => p === null)) return { ok: false, reason: 'A project’s network policy is unknown, so nothing is sent. Check the project’s settings, then try again.' };
    if (policies.some((p) => !p!.routes.has(route))) return { ok: false, reason: 'A project involved does not allow this connection. Allow it in Settings or in the project’s settings, or leave the paper out of the project.' };
    return { ok: true };
  }

  async request(req: GatewayRequest): Promise<GatewayResponse> {
    const spec = this.routes[req.route];
    const method = req.method ?? 'GET';
    const t0 = Date.now();
    const entry = (host: string, e: Partial<GatewayLogEntry> & Pick<GatewayLogEntry, 'outcome'>): GatewayLogEntry => ({
      at: (this.opts.now ?? (() => new Date().toISOString()))(), route: req.route, host, method, status: null, bytesSent: 0, bytesReceived: 0, ...e, ms: Date.now() - t0,
    });
    const deny = (host: string, reason: string, outcome: GatewayLogEntry['outcome'] = 'denied'): never => {
      this.opts.log(entry(host, { outcome, reason }));
      throw new GatewayDeniedError(reason);
    };
    let url = parseUrl(req.url);
    if (!spec || !url) return deny(url?.host ?? '', !spec ? 'This kind of connection is not available in this version.' : 'not a valid address');
    const allowed = this.check(req.route, req.contexts);
    if (!allowed.ok) return deny(url.host, allowed.reason);
    if (!spec.methods.includes(method)) return deny(url.host, 'method not allowed on this route');
    if (!destinationAllowed(spec, url)) return deny(url.host, 'destination not allowed on this route');
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers ?? {})) {
      if (!spec.headers.includes(k.toLowerCase())) return deny(url.host, `header ${k.toLowerCase()} not allowed on this route`);
      if (/[\r\n]/.test(v)) return deny(url.host, 'header value not allowed');
      headers[k.toLowerCase()] = v;
    }
    const timeout = AbortSignal.timeout(Math.max(1, Math.min(req.timeoutMs ?? spec.timeoutMs, spec.timeoutMs)));
    const idle = new AbortController();
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const stir = () => {
      if (req.idleMs === undefined) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => idle.abort(), Math.max(1, req.idleMs));
    };
    stir();
    const signal = AbortSignal.any([...(req.signal ? [req.signal] : []), timeout, idle.signal]);
    const late = () => timeout.aborted || idle.signal.aborted;
    try {
    for (let hop = 0; ; hop++) {
      let res: Response;
      try {
        res = await this.fetchImpl(url.href, { method, headers, ...(req.body ? { body: req.body } : {}), redirect: 'manual', signal });
      } catch (e) {
        if (e instanceof DestinationError) return deny(url.host, e.message);
        const timedOut = late();
        this.opts.log(entry(url.host, { outcome: timedOut ? 'timeout' : 'failed', bytesSent: req.body?.byteLength ?? 0 }));
        throw new GatewayFailedError(timedOut ? 'The service did not answer in time. Try again later.' : req.signal?.aborted ? 'Cancelled.' : 'The service could not be reached. Check the network, then try again.', timedOut ? 'timeout' : 'failed', timedOut ? undefined : failedBecause(e));
      }
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        await res.body?.cancel().catch(() => {});
        const next = parseUrl(res.headers.get('location')!, url);
        // Each target is checked like the first; the body is never re-sent to a new place.
        if (hop >= spec.maxRedirects || !next || !destinationAllowed(spec, next) || (req.body && method !== 'GET')) {
          this.opts.log(entry(url.host, { outcome: 'redirect-denied', status: res.status, bytesSent: req.body?.byteLength ?? 0, reason: 'redirect to a destination this route does not allow' }));
          throw new GatewayRedirectError('The service redirected to a place ResearchBase does not send to. Try again later.');
        }
        this.opts.log(entry(url.host, { outcome: 'sent', status: res.status, bytesSent: req.body?.byteLength ?? 0 }));
        url = next;
        continue;
      }
      let body: Uint8Array;
      stir();
      try {
        body = await readLimited(res, Math.max(0, Math.min(req.maxBytes ?? spec.maxResponseBytes, spec.maxResponseBytes)), stir);
      } catch (e) {
        const tooLarge = e instanceof TooLarge;
        this.opts.log(entry(url.host, { outcome: tooLarge ? 'too-large' : late() ? 'timeout' : 'failed', status: res.status, bytesSent: req.body?.byteLength ?? 0 }));
        if (!tooLarge && late()) throw new GatewayFailedError('The service did not answer in time. Try again later.', 'timeout');
        throw new GatewayFailedError(tooLarge ? 'The answer was larger than ResearchBase accepts. Ask for less at a time.' : 'The answer could not be read. Try again later.', tooLarge ? 'too-large' : 'failed');
      }
      const pause = res.status === 429 || res.status === 503 ? retryAfterSeconds(res.headers.get('retry-after')) : null;
      this.opts.log(entry(url.host, { outcome: 'sent', status: res.status, bytesSent: req.body?.byteLength ?? 0, bytesReceived: body.byteLength, ...(pause !== null ? { pauseS: pause } : {}) }));
      const kept: Record<string, string> = {};
      for (const h of KEEP_HEADERS) {
        const v = res.headers.get(h);
        if (v !== null) kept[h] = v;
      }
      return { status: res.status, contentType: res.headers.get('content-type') ?? '', body, headers: kept };
    }
    } finally {
      clearTimeout(idleTimer);
    }
  }
}

function parseUrl(s: string, base?: URL): URL | null {
  try {
    const u = base ? new URL(s, base) : new URL(s);
    if (u.username || u.password) return null;
    return u;
  } catch {
    return null;
  }
}

/** Prefix match on the normalized URL: scheme, host, port and path; `..` segments are resolved by URL first. */
function destinationAllowed(spec: RouteSpec, url: URL): boolean {
  return spec.destinations.some((d) => {
    const p = new URL(d);
    if (spec.exact) return url.href === p.href;
    return url.protocol === p.protocol && url.hostname === p.hostname && url.port === p.port && url.pathname.startsWith(p.pathname);
  });
}

class TooLarge extends Error {}

async function readLimited(res: Response, max: number, progress: () => void = () => {}): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (declared > max) {
    await res.body?.cancel().catch(() => {});
    throw new TooLarge();
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    progress();
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => {});
      throw new TooLarge();
    }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}
