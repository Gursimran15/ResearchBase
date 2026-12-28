import type { RouteSpec } from './gateway';

/** Models on a person's own computer can take minutes for a long text. */
const ANSWER_TIME_MS = 10 * 60_000;
/** Longer than any answer that is read (`readAnswer` takes 60 items of 4,000 characters). */
const ANSWER_SIZE = 1024 * 1024;

/** The names that stay on this computer wherever a name is looked up; others, as `x.localhost`, may not (review M32-07). */
const HERE = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

export interface AiAddress {
  /** The address without a slash at its end; the requests are made under it. */
  base: string;
  origin: string;
  host: string;
  loopback: boolean;
}

/**
 * The address of a model server as the person gave it. A server elsewhere is reached over https only: a paper and a
 * key would otherwise cross the network in the open.
 */
export const aiAddress = (endpoint: string): AiAddress => serverAddress(endpoint, 'model server', 'http://localhost:11434/v1');

/** The same for any server that a person sets up; `what` it is and an `example` are for the words they read. */
export function serverAddress(endpoint: string, what: string, example: string): AiAddress {
  let u: URL;
  try {
    u = new URL(endpoint.trim());
  } catch {
    throw new Error(`Enter the whole address of the ${what}, for example ${example}.`);
  }
  const loopback = HERE.test(u.hostname);
  if (u.username || u.password || u.search || u.hash) throw new Error('The address has no name, password, question mark or hash. A key is entered by itself.');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) throw new Error(`A ${what} that is not on this computer is reached over https.`);
  const path = u.pathname.replace(/\/+$/, '');
  // Anthropic's API lives under /v1, which people often leave out.
  return { base: `${u.origin}${path || (u.host === 'api.anthropic.com' ? '/v1' : '')}`, origin: u.origin, host: u.host, loopback };
}

/** The gateway's `ai` route: open to two whole addresses of one server, and to no redirect. */
export function aiRoute(a: AiAddress): RouteSpec {
  // Anthropic's own API (adapters/claudeMessages.ts) has other addresses, and a header of its own for its version.
  const claude = a.host === 'api.anthropic.com';
  return {
    destinations: claude ? [`${a.base}/messages`, `${a.base}/models?limit=1000`] : [`${a.base}/chat/completions`, `${a.base}/models`],
    exact: true,
    methods: ['GET', 'POST'],
    timeoutMs: ANSWER_TIME_MS,
    maxResponseBytes: ANSWER_SIZE,
    maxRedirects: 0,
    loopback: a.loopback,
    headers: claude ? ['authorization', 'content-type', 'accept', 'anthropic-version'] : ['authorization', 'content-type', 'accept'],
  };
}
