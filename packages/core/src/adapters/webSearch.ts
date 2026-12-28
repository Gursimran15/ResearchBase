import type { WebSearchSettings } from '@researchbase/domain/client';
import { bravePages, braveUrl, searxPages, searxUrl, type WebStep } from '@researchbase/domain/discovery/web';
import { serverAddress } from '../net/aiRoute';
import type { GatewayResponse, GatewayRequest, RouteSpec } from '../net/gateway';
import { asked, json, SearchError } from './scholarly';
import type { Turns } from './turns';

const BRAVE = 'https://api.search.brave.com/res/v1/web/search';
export const BRAVE_PAGES = 10;

export interface WebSearch {
  name: string;
  host: string;
  /** Whose key it is kept as; null where none is needed. */
  keyName: string;
  needsKey: boolean;
  route: RouteSpec;
  ask(words: string, page: number, key: string | null, o: { send: (r: GatewayRequest) => Promise<GatewayResponse>; turns: Turns; signal: AbortSignal }): Promise<WebStep>;
}

const route = (destination: string, loopback: boolean): RouteSpec => ({ destinations: [destination], exact: false, methods: ['GET'], timeoutMs: 30_000, maxResponseBytes: 4 * 1024 * 1024, maxRedirects: 0, loopback, headers: ['accept', 'x-subscription-token', 'authorization'] });

/** The service for web search that the reader set up (REQ-GRF-14): each is a few lines, so another can take its place. */
export function webSearch(s: WebSearchSettings): WebSearch | null {
  if (s.kind === 'none') return null;
  const brave = s.kind === 'brave';
  const at = brave ? { base: BRAVE, host: 'api.search.brave.com', origin: 'https://api.search.brave.com', loopback: false } : serverAddress(s.address, 'search server', 'https://search.example.org');
  const name = brave ? 'Brave Search' : at.host;
  return {
    name, host: at.host, keyName: `web-search-key:${at.origin}`, needsKey: brave, route: route(brave ? BRAVE : `${at.base}/search`, at.loopback),
    async ask(words, page, key, o) {
      if (brave && page > BRAVE_PAGES) return { pages: [], more: false };
      let r: GatewayResponse;
      try {
        r = await asked({
          name, turns: o.turns, key: `web:${at.origin}`, spacing: 1_000, signal: o.signal,
          send: () => o.send({ route: 'web-search', url: brave ? braveUrl(words, page) : searxUrl(at.base, words, page), contexts: ['reader'], signal: o.signal, headers: { accept: 'application/json', ...(key ? (brave ? { 'x-subscription-token': key } : { authorization: `Bearer ${key}` }) : {}) } }),
        });
      } catch (e) {
        if (!(e instanceof SearchError) || e.reason !== 'refused') throw e;
        throw brave ? new SearchError('Brave Search refused the key or the question. Check the key in Settings.', 'key') : new SearchError(`${name} refused. A SearXNG server gives answers to programs only where JSON is switched on in its settings: switch it on there, or choose another search service.`, 'refused');
      }
      const step = (brave ? bravePages : searxPages)(json(name, r));
      if (!step) throw new SearchError(`${name} answered in a form ResearchBase cannot read. Try again later.`, 'bad-answer');
      return { ...step, more: step.more && !(brave && page >= BRAVE_PAGES) };
    },
  };
}
