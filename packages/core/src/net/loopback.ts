import http from 'node:http';
import type { AddressInfo, Server } from 'node:net';

/**
 * Where the system browser brings a sign-in back to (RFC 8252, D-41): a listener on 127.0.0.1 only, on a port the
 * system picks, open for one sign-in. It sends nothing and serves one page. Anything that is not the answer to this
 * sign-in (another path, method, host name or `state`) gets a 404 and changes nothing, so no other page or program
 * on this computer can end or replace a sign-in by calling it.
 */
export interface CallbackListener {
  redirectUri: string;
  /** The address the browser came back to; rejects when the time is over or the sign-in is cancelled. */
  answer: Promise<URL>;
  close(): void;
}

/**
 * Ports browsers and `fetch` refuse to open (WHATWG Fetch, "port blocking"), of those a system may pick. Where the
 * system's range starts low, as some Windows computers have it at 1024, one of them does come up, and the browser
 * could not come back from the sign-in.
 */
const REFUSED = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
const ATTEMPTS = 50;

/** Listens on 127.0.0.1, on a port the system picks and a browser opens; returns the port. */
export async function listenOnLoopback(server: Server): Promise<number> {
  for (let i = 0; i < ATTEMPTS; i++) {
    await new Promise<void>((ok, fail) => {
      server.once('error', fail);
      server.listen(0, '127.0.0.1', ok);
    });
    const { port } = server.address() as AddressInfo;
    if (!REFUSED.has(port)) return port;
    await new Promise<void>((ok) => server.close(() => ok()));
  }
  throw new Error('no port a browser opens');
}

export class CallbackEnded extends Error {
  constructor(readonly why: 'timeout' | 'cancelled') {
    super(why);
  }
}

// It does not say that the sign-in worked: at this point nobody knows yet.
const PAGE = '<!doctype html><html lang="en"><meta charset="utf-8"><title>ResearchBase</title><body><p>You can close this window and return to ResearchBase.</p></body></html>';

/** `name`: how the browser is told to come back. It listens on 127.0.0.1 either way; some providers let the port vary only for `localhost`. */
export async function listenForCallback(o: { state: string; timeoutMs: number; signal?: AbortSignal; name?: 'localhost' }): Promise<CallbackListener> {
  let resolve!: (u: URL) => void;
  let reject!: (e: Error) => void;
  const answer = new Promise<URL>((res, rej) => { resolve = res; reject = rej; });
  // The caller may still be opening the browser when the time ends: not an unhandled rejection.
  answer.catch(() => {});
  let origin = '';
  const server = http.createServer((req, res) => {
    const url = req.headers.host === new URL(origin).host && req.url ? parse(req.url, origin) : null;
    if (req.method !== 'GET' || !url || url.pathname !== '/callback' || url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== o.state) {
      res.writeHead(404, { 'content-type': 'text/plain', connection: 'close' }).end('Not found.');
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'", connection: 'close',
    }).end(PAGE, () => { resolve(url); close(); });
  });
  origin = `http://${o.name ?? '127.0.0.1'}:${await listenOnLoopback(server)}`;
  const timer = setTimeout(() => { reject(new CallbackEnded('timeout')); close(); }, o.timeoutMs);
  const cancel = () => { reject(new CallbackEnded('cancelled')); close(); };
  function close(): void {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', cancel);
    server.close();
  }
  if (o.signal?.aborted) cancel();
  else o.signal?.addEventListener('abort', cancel, { once: true });
  return { redirectUri: `${origin}/callback`, answer, close };
}

function parse(target: string, origin: string): URL | null {
  // An origin-form target only: an absolute one could name another host.
  if (!target.startsWith('/') || target.startsWith('//')) return null;
  try {
    return new URL(target, origin);
  } catch {
    return null;
  }
}
