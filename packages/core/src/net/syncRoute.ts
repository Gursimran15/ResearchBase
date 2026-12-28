import { GatewayDeniedError, GatewayFailedError, GatewayRedirectError, type Gateway, type GatewayResponse, type RouteSpec } from './gateway';

/** A page is at most 500 records of 256 KB; more than this is not an answer to take. */
const PAGE_ANSWER = 160 * 1024 * 1024;
/** For questions about the server, the account and the session, whose answers are short (review M23-08). */
export const SMALL_ANSWER = 2 * 1024 * 1024;

/**
 * The way to a group's server (V02_PLAN increment 9): the gateway's `sync` route, open to one origin and its `/v1/`
 * paths only. The address is the one the person gave when joining; it must be https, or this computer itself.
 */
export function syncRoute(origin: string, maxResponseBytes = PAGE_ANSWER): RouteSpec {
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    throw new Error('This is not a server address.');
  }
  if (u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw new Error('A server address has no path, name or password.');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && plainHttpHere(u.hostname))) throw new Error('A group server is reached over https.');
  return {
    destinations: [`${u.origin}/v1/`],
    methods: ['GET', 'POST'],
    timeoutMs: 60_000,
    maxResponseBytes,
    maxRedirects: 0,
    loopback: plainHttpHere(u.hostname),
    headers: ['authorization', 'content-type', 'accept', 'x-researchbase-member'],
  };
}

/**
 * Where plain http may be used: names that never ask DNS, as for the AI route (review M53-B-11, M32-07). Narrower than
 * `isLoopbackHost`, which also counts `*.localhost` and 0.0.0.0 as this computer, to refuse them where it must not be
 * reached (M22-06).
 */
export function plainHttpHere(hostname: string): boolean {
  return /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(hostname);
}

/**
 * This computer under one of its names (a URL's `hostname`, which is normalized): an address in 127.0.0.0/8, the
 * unspecified address, which systems also take for it, and both written as IPv6.
 */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(hostname) || hostname === '0.0.0.0' || /^\[::(1|ffff:0:0|ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4})?\]$/.test(hostname);
}

export type SyncReply =
  | { kind: 'answer'; status: number; contentType: string; json: unknown; retryAfterMs: number | null }
  | { kind: 'unreachable'; reason: string }
  | { kind: 'not-allowed'; reason: string };

export interface SyncTransport {
  send(method: 'GET' | 'POST', path: string, body?: unknown): Promise<SyncReply>;
}

/** Requests to one server through the gateway, with the access token; a token refused once is renewed once. */
export function gatewayTransport(o: {
  gateway: Gateway;
  origin: string;
  /**
   * The member this computer knows itself as: after a removal and a new invitation the account is another member, and
   * the removal of the old one is what this computer must be told (review M16-01).
   */
  memberId: string;
  /** The access token; `refused` is the one the server just refused, to be renewed. Null: not signed in. */
  token: (refused: string | null) => Promise<string | null>;
  /** The projects whose content may travel: each must permit the route. */
  contexts: () => string[];
}): SyncTransport {
  const base = new URL(o.origin).origin;
  return {
    async send(method, path, body) {
      try {
        let res!: GatewayResponse;
        let refused: string | null = null;
        for (let i = 0; i < 2; i++) {
          const token = await o.token(refused);
          if (!token) return { kind: 'answer', status: 401, contentType: '', json: null, retryAfterMs: null };
          res = await o.gateway.request({
            route: 'sync', url: `${base}${path}`, method, contexts: o.contexts(),
            headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'x-researchbase-member': o.memberId, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
            ...(body === undefined ? {} : { body: new TextEncoder().encode(JSON.stringify(body)) }),
          });
          if (res.status !== 401) break;
          refused = token;
        }
        const after = Number(res.headers['retry-after'] ?? NaN);
        return { kind: 'answer', status: res.status, contentType: res.contentType, json: parse(res), retryAfterMs: Number.isFinite(after) && after >= 0 ? after * 1000 : null };
      } catch (e) {
        if (e instanceof GatewayRedirectError) return { kind: 'unreachable', reason: 'The network answered instead of the group server. If it has a sign-in page, sign in there first.' };
        if (e instanceof GatewayDeniedError) return { kind: 'not-allowed', reason: e.message };
        if (e instanceof GatewayFailedError) return { kind: 'unreachable', reason: e.message };
        throw e;
      }
    },
  };
}

/** The body as JSON, or null: a proxy's or sign-in portal's page is not an answer of the server. */
function parse(res: GatewayResponse): unknown {
  if (!/^application\/json\b/i.test(res.contentType)) return null;
  try {
    return JSON.parse(new TextDecoder().decode(res.body)) as unknown;
  } catch {
    return null;
  }
}
