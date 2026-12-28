// Looking something up across the internet and in Google Scholar (REQ-GRF-13, REQ-GRF-14). A page that is found is a link with a
// title and a few words, never a paper. Scholar is opened in the reader's own browser and read by no program (D-86).
import { parseIdentifier, str, text, type Identifier } from '../biblio/identifiers';
import { plainWords } from './found';

export interface WebPage {
  title: string;
  url: string;
  host: string;
  words: string;
  /** The identifier of a paper in its address: it may lead to a paper, once a scholarly source was asked. */
  identifier?: Identifier;
}

/** Places to search that open in the reader's own browser. */
export const IN_BROWSER = [
  { id: 'scholar', name: 'Google Scholar', url: (w: string) => `https://scholar.google.com/scholar?q=${encodeURIComponent(plainWords(w))}` },
  { id: 'duckduckgo', name: 'DuckDuckGo', url: (w: string) => `https://duckduckgo.com/?q=${encodeURIComponent(plainWords(w))}` },
  { id: 'google', name: 'Google', url: (w: string) => `https://www.google.com/search?q=${encodeURIComponent(plainWords(w))}` },
  { id: 'bing', name: 'Bing', url: (w: string) => `https://www.bing.com/search?q=${encodeURIComponent(plainWords(w))}` },
] as const;

/** Windows opens no longer address; with other scripts than the Latin one few words are enough to pass it. */
export const LONGEST_ADDRESS = 2_000;

/** Brave takes at most 75 words. */
const BRAVE_WORDS = 75;
export const braveUrl = (words: string, page: number) =>
  `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(plainWords(words).split(' ').slice(0, BRAVE_WORDS).join(' '))}&count=20&offset=${page - 1}&result_filter=web&text_decorations=false`;
export const searxUrl = (base: string, words: string, page: number) => `${base}/search?q=${encodeURIComponent(plainWords(words))}&format=json&pageno=${page}`;

/** A web address: its host, without a name or password before it, and its path. */
const ADDRESS = /^https?:\/\/([^\s/?#@\\"<>]+)(\/[^\s?#"<>]*)?(?:[?#][^\s"<>]*)?$/i;

/** The identifier of a paper in an address: of doi.org or arXiv, or a DOI in the path of a publisher's. */
export function identifierIn(url: string): Identifier | null {
  const own = parseIdentifier(url);
  if (own) return own;
  let path: string;
  try { path = decodeURIComponent(ADDRESS.exec(url)?.[2] ?? ''); } catch { return null; }
  const m = /\/(10\.\d{4,9}\/[^\s?#]+)$/.exec(path);
  return m ? parseIdentifier(m[1]!.replace(/(?:\.pdf|\/(?:pdf|full|abstract|epdf|html|meta))?\/?$/i, '')) : null;
}

function page(v: unknown, words: 'description' | 'content'): WebPage[] {
  const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const url = str(r.url);
  const host = url.length > 1_900 ? undefined : ADDRESS.exec(url)?.[1];
  if (!host) return [];
  const identifier = identifierIn(url);
  return [{ title: text(str(r.title), 300) || host, url, host, words: text(str(r[words]), 600), ...(identifier ? { identifier } : {}) }];
}
const once = (pages: WebPage[]) => [...new Map(pages.map((p) => [p.url, p])).values()];

export interface WebStep { pages: WebPage[]; more: boolean }

export function bravePages(v: unknown): WebStep | null {
  const o = v as { web?: { results?: unknown }; query?: { more_results_available?: unknown } } | null;
  if (!o || typeof o !== 'object' || (!o.query && !o.web)) return null;
  const all = Array.isArray(o.web?.results) ? o.web.results : [];
  return { pages: once(all.slice(0, 100).flatMap((x) => page(x, 'description'))), more: o.query?.more_results_available === true };
}

export function searxPages(v: unknown): WebStep | null {
  const all = (v as { results?: unknown } | null)?.results;
  return Array.isArray(all) ? { pages: once(all.slice(0, 100).flatMap((x) => page(x, 'content'))), more: all.length > 0 } : null;
}
