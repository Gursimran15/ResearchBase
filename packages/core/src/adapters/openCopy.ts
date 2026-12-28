import { GatewayDeniedError, GatewayFailedError, GatewayRedirectError, type Gateway, type RouteSpec } from '../net/gateway';

/** Larger ones are opened in the browser; the whole file is in memory until it is stored. */
const MOST_MB = 100;

/** One PDF at the address a service named: from its own host only, also after it sends on. */
export function openCopyRoute(url: string): RouteSpec {
  return { destinations: [`${new URL(url).origin}/`], methods: ['GET'], timeoutMs: 3 * 60_000, maxResponseBytes: MOST_MB * 2 ** 20, maxRedirects: 3, loopback: false, headers: ['accept', 'user-agent'] };
}

export class CopyError extends Error {}

/** https at its usual port, and nothing in the address that says who asks. */
export function plainHttps(url: string): URL | null {
  const u = URL.canParse(url) ? new URL(url) : null;
  return u?.protocol === 'https:' && !u.port && !u.username && !u.password ? u : null;
}

const BROWSER = 'Open the address in your browser instead.';

/** The file, or in plain words why there is none. What is not a PDF is not given on. */
export async function openCopy(gateway: Gateway, url: string, signal: AbortSignal): Promise<Uint8Array> {
  const { host } = new URL(url);
  let r;
  try {
    r = await gateway.request({ route: 'open-copy', url, contexts: ['reader'], signal, headers: { accept: 'application/pdf', 'user-agent': 'ResearchBase' } });
  } catch (e) {
    if (signal.aborted) throw new CopyError('Stopped. Nothing was kept.');
    if (e instanceof GatewayRedirectError) throw new CopyError(`${host} sends on to another place, which ResearchBase does not follow. ${BROWSER}`);
    if (e instanceof GatewayDeniedError) throw new CopyError(e.message);
    if (e instanceof GatewayFailedError) throw new CopyError(e.outcome === 'too-large' ? `The file is larger than ${MOST_MB} MB. ${BROWSER}` : e.outcome === 'timeout' ? `${host} did not send the file in time. ${BROWSER}` : `${host} could not be reached. Try again later.`);
    throw e;
  }
  if (r.status === 404 || r.status === 410) throw new CopyError(`${host} has no file at this address any more. Open the paper’s page in your browser instead.`);
  if (r.status === 429 || r.status >= 500) throw new CopyError(`${host} is busy or has trouble (status ${r.status}). Try again later.`);
  if (r.status !== 200) throw new CopyError(`${host} did not give the file (status ${r.status}). It may want you to sign in or to confirm something. ${BROWSER}`);
  if (Buffer.from(r.body.buffer, r.body.byteOffset, Math.min(1024, r.body.byteLength)).indexOf('%PDF-') < 0) throw new CopyError(`${host} sent a page instead of a PDF. Nothing was kept. ${BROWSER}`);
  return r.body;
}
