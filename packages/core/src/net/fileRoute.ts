import { GatewayDeniedError, GatewayFailedError, GatewayRedirectError, type Gateway, type RouteSpec } from './gateway';
import { syncRoute } from './syncRoute';

/** A part has at most 95 MB (groupFiles.ts); a little more, so a server's own message about it still fits. */
const PART_ANSWER = 96 * 1000 * 1000;

/** The way to the same server for files: parts as bytes, and time for one of 64 MB over a line of 300 kbit/s. */
export function fileRoute(origin: string): RouteSpec {
  return { ...syncRoute(origin, PART_ANSWER), methods: ['GET', 'POST', 'PUT', 'DELETE'], timeoutMs: 30 * 60_000 };
}

export interface FileReply {
  status: number;
  json: Record<string, unknown> | null;
  bytes: Uint8Array;
  retryAfterMs: number | null;
}

/** Why no usable answer came, in the same terms as the exchange of records. */
export class FileRouteError extends Error {
  constructor(readonly code: 'unreachable' | 'not-allowed' | 'signed-out', message: string) {
    super(message);
  }
}

export function fileTransport(o: { gateway: Gateway; origin: string; memberId: string; token: (refused: string | null) => Promise<string | null>; contexts: () => string[] }) {
  const base = new URL(o.origin).origin;
  return {
    async send(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: { json: unknown } | { bytes: Uint8Array }, signal?: AbortSignal): Promise<FileReply> {
      const type = !body ? null : 'json' in body ? 'application/json' : 'application/octet-stream';
      const bytes = !body ? undefined : 'json' in body ? new TextEncoder().encode(JSON.stringify(body.json)) : body.bytes;
      let refused: string | null = null;
      try {
        for (let i = 0; ; i++) {
          const token = await o.token(refused);
          if (!token) throw new FileRouteError('signed-out', 'Sign in to this group server first.');
          const res = await o.gateway.request({
            route: 'sync', url: `${base}${path}`, method, contexts: o.contexts(), ...(signal ? { signal } : {}), ...(bytes ? { body: bytes } : {}),
            headers: { authorization: `Bearer ${token}`, accept: 'application/json, application/octet-stream', 'x-researchbase-member': o.memberId, ...(type ? { 'content-type': type } : {}) },
          });
          if (res.status === 401 && i === 0) {
            refused = token;
            continue;
          }
          if (res.status === 401) throw new FileRouteError('signed-out', 'Sign in to this group server first.');
          const after = Number(res.headers['retry-after'] ?? NaN);
          return { status: res.status, json: readJson(res.contentType, res.body), bytes: res.body, retryAfterMs: Number.isFinite(after) && after >= 0 ? after * 1000 : null };
        }
      } catch (e) {
        if (e instanceof GatewayRedirectError) throw new FileRouteError('unreachable', 'The network answered instead of the group server. If it has a sign-in page, sign in there first.');
        if (e instanceof GatewayDeniedError) throw new FileRouteError('not-allowed', e.message);
        if (e instanceof GatewayFailedError) throw new FileRouteError('unreachable', e.message);
        throw e;
      }
    },
  };
}

function readJson(contentType: string, body: Uint8Array): Record<string, unknown> | null {
  if (!/^application\/json\b/i.test(contentType)) return null;
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(body));
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
