import { GatewayDeniedError, GatewayFailedError, type Gateway, type RouteSpec } from '../net/gateway';
import { MAX_FILE_BYTES } from './manifest';

/**
 * Where releases come from (ADR 0064 §1 and §9.4, REQ-UPD-01): a `ReleaseSource` lists releases and fetches their
 * files. The default reads GitHub's release list anonymously through the gateway's `updates` route, whose only hosts
 * are the API and GitHub's download hosts; a redirect elsewhere is refused by the gateway. Nothing here is trusted:
 * the version, digests and sizes come from the signed manifest (`manifest.ts`).
 */
export interface ReleaseAsset {
  name: string;
  url: string;
}

export interface ListedRelease {
  tag: string;
  draft: boolean;
  /** The release notes as the page gives them, shown as text only. */
  notes: string;
  assets: ReleaseAsset[];
}

export type Listing =
  | { kind: 'releases'; releases: ListedRelease[]; etag?: string }
  /** Nothing changed since the listing with this ETag. */
  | { kind: 'unchanged' }
  /** The service asks to be asked later (403, 429), or could not be reached: the releases page is offered. */
  | { kind: 'later'; why: string };

export interface ReleaseSource {
  /** The page where a person can download by hand. */
  readonly page: string;
  list(etag?: string): Promise<Listing>;
  /**
   * A file's bytes, refused when longer than `maxBytes`. `totalMs`: a shorter limit for the whole read than the route's,
   * for a small file (review R7-3b-03).
   */
  read(asset: ReleaseAsset, maxBytes: number, totalMs?: number): Promise<Uint8Array>;
}

export interface GitHubPlace {
  /** `owner/name` of the repository. */
  repo: string;
  /** The API's origin; `https://api.github.com`, or a test server's. */
  api: string;
  /** The origin files are downloaded from; `https://github.com`, or a test server's. */
  web: string;
  /** Hosts a download may be redirected to. */
  downloadHosts: string[];
}

/**
 * The public repository, written only as its whole address: the package scan lets the owner's handle through only
 * inside it (tools/scan_package.py, review R5-6c-07), and a bare `owner/name` would stop every Linux package.
 */
export const PUBLIC_REPOSITORY = 'https://github.com/Gursimran15/ResearchBase';

/** The place this build updates from. A packaged build takes it from here only (§9.2). */
export const GITHUB: GitHubPlace = {
  repo: new URL(PUBLIC_REPOSITORY).pathname.slice(1),
  api: 'https://api.github.com',
  web: 'https://github.com',
  downloadHosts: ['https://objects.githubusercontent.com/', 'https://release-assets.githubusercontent.com/'],
};

/** The gateway's route for a place: its release list, its release files and their download hosts only. */
export function updatesRoute(place: GitHubPlace): RouteSpec {
  return {
    destinations: [`${place.api}/repos/${place.repo}/releases`, `${place.web}/${place.repo}/releases/download/`, ...place.downloadHosts],
    methods: ['GET'],
    // A whole download at a slow but steady pace must finish: two hours in all (150 MB at about 170 kbit/s), while a
    // download that stalls is stopped after a minute without bytes (`read`, idleMs; review R7-3-08).
    timeoutMs: 2 * 60 * 60_000,
    maxResponseBytes: MAX_FILE_BYTES,
    maxRedirects: 3,
    loopback: false,
    headers: ['accept', 'user-agent', 'if-none-match'],
  };
}

/** A read that brings no bytes for this long is stopped, whatever the route's total limit. */
export const READ_IDLE_MS = 60_000;
/** The whole read of a manifest or a signature, a few kilobytes. */
export const SMALL_READ_MS = 60_000;

/** A generic client name, with no person or installation in it. */
const USER_AGENT = 'ResearchBase-updater';

export class GitHubReleases implements ReleaseSource {
  readonly page: string;

  constructor(private readonly gateway: Gateway, private readonly place: GitHubPlace = GITHUB) {
    this.page = `${place.web}/${place.repo}/releases`;
  }

  async list(etag?: string): Promise<Listing> {
    let res;
    try {
      res = await this.gateway.request({
        route: 'updates', url: `${this.place.api}/repos/${this.place.repo}/releases?per_page=20`, contexts: [], maxBytes: 4 * 1024 * 1024, timeoutMs: 30_000,
        headers: { accept: 'application/vnd.github+json', 'user-agent': USER_AGENT, ...(etag ? { 'if-none-match': etag } : {}) },
      });
    } catch (e) {
      if (e instanceof GatewayDeniedError || e instanceof GatewayFailedError) return { kind: 'later', why: e.message };
      throw e;
    }
    if (res.status === 304) return { kind: 'unchanged' };
    if (res.status === 403 || res.status === 429) return { kind: 'later', why: 'GitHub asks to be asked again later. Try again in an hour, or look at the releases page.' };
    if (res.status !== 200) return { kind: 'later', why: `GitHub answered ${res.status}. Try again later, or look at the releases page.` };
    const releases = this.parse(res.body);
    if (!releases) return { kind: 'later', why: 'GitHub’s list of releases could not be read. Try again later, or look at the releases page.' };
    return { kind: 'releases', releases, ...(res.headers.etag ? { etag: res.headers.etag } : {}) };
  }

  /** The list, read strictly; a release or file that is not as expected is left out, never guessed at. */
  private parse(body: Uint8Array): ListedRelease[] | null {
    let data: unknown;
    try {
      data = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return null;
    }
    if (!Array.isArray(data)) return null;
    const prefix = `${this.place.web}/${this.place.repo}/releases/download/`;
    const out: ListedRelease[] = [];
    for (const r of data as unknown[]) {
      if (!r || typeof r !== 'object') continue;
      const x = r as Record<string, unknown>;
      if (typeof x.tag_name !== 'string' || typeof x.draft !== 'boolean' || !Array.isArray(x.assets)) continue;
      const assets: ReleaseAsset[] = [];
      for (const a of x.assets as unknown[]) {
        if (!a || typeof a !== 'object') continue;
        const y = a as Record<string, unknown>;
        if (typeof y.name !== 'string' || typeof y.browser_download_url !== 'string') continue;
        if (y.browser_download_url !== `${prefix}${encodeURIComponent(x.tag_name)}/${encodeURIComponent(y.name)}`) continue;
        assets.push({ name: y.name, url: y.browser_download_url });
      }
      out.push({ tag: x.tag_name, draft: x.draft, notes: typeof x.body === 'string' ? x.body.slice(0, 64 * 1024) : '', assets });
    }
    return out;
  }

  async read(asset: ReleaseAsset, maxBytes: number, totalMs?: number): Promise<Uint8Array> {
    const res = await this.gateway.request({ route: 'updates', url: asset.url, contexts: [], maxBytes, idleMs: READ_IDLE_MS, ...(totalMs ? { timeoutMs: totalMs } : {}), headers: { accept: 'application/octet-stream', 'user-agent': USER_AGENT } });
    if (res.status !== 200) throw new GatewayFailedError(`GitHub answered ${res.status} for ${asset.name}. Try again later.`, 'failed');
    return res.body;
  }
}
