import { SERVICES, type Service } from '@researchbase/domain/discovery/found';
import { GatewayDeniedError, GatewayFailedError, type Gateway, type GatewayResponse, type RouteSpec } from '../net/gateway';
import { LOOKUP_SPACING_MS, LOOKUP_USER_AGENT } from './identifierLookup';
import { pauseSaid, retryAfterMs, type Turns } from './turns';

/** Why a service gave nothing, in words that hold nothing it wrote. `hint`: a key would help (Run 4 W3). */
export class SearchError extends Error {
  constructor(message: string, readonly reason: 'denied' | 'unreachable' | 'busy' | 'refused' | 'not-found' | 'bad-answer' | 'key' | 'stopped', readonly hint?: 'key') {
    super(message);
  }
}

/**
 * OpenAlex allows ten requests a second; Semantic Scholar's pool without a key is shared by everyone, and a key starts at one
 * a second (ADR 0048); the others as for an identifier.
 */
export const SPACING_MS: Record<Service, number> = { openalex: 150, crossref: LOOKUP_SPACING_MS.doi, arxiv: LOOKUP_SPACING_MS.arxiv, semanticscholar: 1_100 };
const DESTINATION: Record<Service, string> = { openalex: 'https://api.openalex.org/works', crossref: 'https://api.crossref.org/works', arxiv: 'https://export.arxiv.org/api/query', semanticscholar: 'https://api.semanticscholar.org/graph/v1/' };
/** How a service takes a key, where it takes one. OpenAlex documents `Authorization: Bearer` beside `api_key`: a header keeps the key out of every address. */
export const KEY_HEADER: Partial<Record<Service, string>> = { openalex: 'authorization', semanticscholar: 'x-api-key' };
export const KEYED = Object.keys(KEY_HEADER) as Service[];
/** Where a person's key for a scholarly service is kept among the secrets of this computer (the shell's vault knows these names). */
export const discoveryKeyName = (service: Service): string => `discovery-key:${service}`;

/** The gateway's route to the services the reader switched on, and to no other. */
export const discoveryRoute = (services: readonly Service[]): RouteSpec => ({
  destinations: services.map((s) => DESTINATION[s]), methods: ['GET'], timeoutMs: 30_000, maxResponseBytes: 16 * 1024 * 1024, maxRedirects: 2, loopback: false,
  headers: ['accept', 'user-agent', ...services.flatMap((s) => KEY_HEADER[s] ?? [])],
});

/** A pause as the person reads it, beside what a service said. */
const pauseWords = (ms: number, now: number) => (ms <= 120_000 ? `of ${Math.max(1, Math.ceil(ms / 1000))} s` : pauseSaid(ms, now));

/** One request of any search. A pause the service asks for is kept without asking it again. */
export async function asked(o: {
  name: string; turns: Turns; key: string; spacing: number; signal: AbortSignal; send: () => Promise<GatewayResponse>;
  /** Sees every answer before it is judged (OpenAlex's budget). */
  seen?: (r: GatewayResponse) => void;
  /** What to say of a pause, where the service says more than that it asks for one. */
  busy?: (r: GatewayResponse | null, ms: number) => SearchError | null;
  /** Whether a key was sent: a refusal is then the key's. */
  keyed?: boolean;
}): Promise<GatewayResponse> {
  const paused = () => {
    const ms = o.turns.paused(o.key);
    if (ms <= 0) return;
    throw o.busy?.(null, ms) ?? new SearchError(ms <= 120_000 ? `${o.name} asked for a pause. Try again in ${Math.ceil(ms / 1000)} s.` : `${o.name} asked for a pause ${pauseSaid(ms, o.turns.now())}. Try again then.`, 'busy');
  };
  const stopped = () => { if (o.signal.aborted) throw new SearchError('Stopped.', 'stopped'); };
  paused();
  let r: GatewayResponse;
  try {
    // What waited for its turn may have been stopped meanwhile, or the one before it sent away.
    r = await o.turns.run(o.key, o.spacing, () => { stopped(); paused(); return o.send(); });
  } catch (e) {
    stopped();
    if (e instanceof SearchError) throw e;
    if (e instanceof GatewayDeniedError) throw new SearchError(`${o.name}: ${e.message}`, 'denied');
    if (e instanceof GatewayFailedError) throw new SearchError(`${o.name} ${e.outcome === 'timeout' ? 'did not answer in time' : e.outcome === 'too-large' ? 'sent more than ResearchBase reads' : 'could not be reached'}. Try again later.`, 'unreachable');
    throw e;
  }
  o.seen?.(r);
  if (r.status === 200) return r;
  if (r.status === 429 || r.status === 503) {
    const ms = o.turns.pause(o.key, r.headers['retry-after'], 60_000);
    throw o.busy?.(r, ms) ?? new SearchError(`${o.name} has no more answers for now and asks for a pause ${pauseWords(ms, o.turns.now())}. Wait that long, then try again.`, 'busy');
  }
  if (r.status === 404) throw new SearchError(`${o.name} does not know this. Check what you entered, or search with other words.`, 'not-found');
  if ((r.status === 401 || r.status === 403) && o.keyed) throw new SearchError(`${o.name} refused your key (${r.status}). Check the key in Settings › Discovery services, or remove it to search without one.`, 'key', 'key');
  if (r.status === 401 || r.status === 403) throw new SearchError(`${o.name} refused the request (${r.status}). Try again later; if it stays, turn this service off in Settings › Discovery services.`, 'refused');
  if (r.status >= 500) throw new SearchError(`${o.name} failed (${r.status}). Try again later.`, 'unreachable');
  throw new SearchError(`${o.name} could not answer this question (${r.status}). Try again later, or ask with other words.`, 'refused');
}

export function json(name: string, r: GatewayResponse): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(r.body));
  } catch {
    throw new SearchError(`${name} answered in a form ResearchBase cannot read. Try again later.`, 'bad-answer');
  }
}

/** What OpenAlex said of its budget in its last answer, in US dollars as it counts (Run 4 W3). */
export interface Budget { left: number; of: number; /** When it is full again, as this computer counts time; null where not said. */ resets: number | null; key: boolean; at: number }

const usd = (v: string | undefined): number | null => (v !== undefined && /^\d{1,6}(\.\d{1,8})?$/.test(v.trim()) ? Number(v) : null);
/** `X-RateLimit-Reset` as seconds from now, as a time in seconds since 1970, or as a date. */
export function resetAt(v: string | undefined, now: number): number | null {
  if (!v) return null;
  const t = v.trim();
  if (/^\d{1,6}$/.test(t)) return now + Number(t) * 1000;
  if (/^\d{9,11}$/.test(t)) return Number(t) * 1000;
  return retryAfterMs(t, now) === null ? null : now + retryAfterMs(t, now)!;
}

export interface ScholarlyOptions {
  /** The key the person gave this service, where it takes one. */
  key?: () => Promise<string | null>;
  /** An e-mail address for Crossref's polite pool; empty: none. */
  mailto?: () => string;
}

/** The scholarly services, each asked through the gateway and in its own turn (REQ-GRF-11). */
export class Scholarly {
  private seenBudget: Budget | null = null;

  constructor(private readonly gateway: Gateway, private readonly turns: Turns, private readonly opts: ScholarlyOptions = {}) {}

  /** OpenAlex's budget as its last answer gave it; null before one did. */
  budget(): Budget | null { return this.seenBudget && { ...this.seenBudget }; }

  /** A key was added, changed or removed: the budget and any pause were the old key's. */
  keyChanged(service: Service): void {
    this.seenBudget = null;
    this.turns.resume(service);
  }

  async ask(service: Service, url: string, signal: AbortSignal): Promise<unknown> {
    const { name } = SERVICES[service];
    const key = KEY_HEADER[service] ? ((await this.opts.key?.().catch(() => null)) ?? null) : null;
    const mail = service === 'crossref' ? (this.opts.mailto?.() ?? '') : '';
    const address = mail ? `${url}${url.includes('?') ? '&' : '?'}mailto=${encodeURIComponent(mail)}` : url;
    const headers: Record<string, string> = { accept: service === 'arxiv' ? 'application/atom+xml' : 'application/json', 'user-agent': LOOKUP_USER_AGENT };
    if (key) headers[KEY_HEADER[service]!] = service === 'openalex' ? `Bearer ${key}` : key;
    const r = await asked({
      name, turns: this.turns, key: service, spacing: SPACING_MS[service], signal, keyed: !!key,
      send: () => this.gateway.request({ route: 'discovery', url: address, contexts: ['reader'], signal, headers }),
      ...(service === 'openalex' ? { seen: (x: GatewayResponse) => this.see(x, !!key), busy: (x: GatewayResponse | null, ms: number) => this.spent(x, ms, !!key) } : {}),
      ...(service === 'semanticscholar' && !key ? { busy: (_x: GatewayResponse | null, ms: number) => new SearchError(`Semantic Scholar's pool for everyone without a key is busy; it asks for a pause ${pauseWords(ms, this.turns.now())}. Wait that long, or add a key of your own in Settings › Discovery services.`, 'busy', 'key') } : {}),
    });
    return service === 'arxiv' ? new TextDecoder().decode(r.body) : json(name, r);
  }

  private see(r: GatewayResponse, key: boolean): void {
    const [left, of] = [usd(r.headers['x-ratelimit-remaining-usd']), usd(r.headers['x-ratelimit-limit-usd'])];
    const now = this.turns.now();
    if (left !== null) this.seenBudget = { left, of: of ?? this.seenBudget?.of ?? left, resets: resetAt(r.headers['x-ratelimit-reset'], now), key, at: now };
  }

  /** OpenAlex's budget for the day is spent: said with when it is full again, and what a key would do. */
  private spent(r: GatewayResponse | null, ms: number, key: boolean): SearchError | null {
    const b = this.seenBudget;
    if (r ? usd(r.headers['x-ratelimit-remaining-usd']) !== 0 : !b || b.left > 0) return null;
    const until = pauseSaid(ms, this.turns.now());
    return key
      ? new SearchError(`OpenAlex: your key's budget for today is used up ${until}. Wait until then; the other services go on.`, 'busy')
      : new SearchError(`OpenAlex: the free budget for this network is used up ${until}. A free OpenAlex key gives you a budget of your own: add it in Settings › Discovery services.`, 'busy', 'key');
  }
}
