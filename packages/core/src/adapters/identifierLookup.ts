import { arxivAtomToRecord, crossrefToRecord, lookupUrl, lookupUrlOfMany, parseIdentifier, type Identifier, type LookupResult } from '@researchbase/domain/biblio/identifiers';
import { GatewayDeniedError, GatewayFailedError, type Gateway } from '../net/gateway';
import { REAL_TIME, Turns, type Pacing, pauseSaid } from './turns';

export { retryAfterMs } from './turns';

/**
 * Looks a DOI up at Crossref and an arXiv identifier at arXiv (REQ-LIB-02), through the gateway's
 * `identifier-lookup` route only: the identifier is the one thing sent, and the gateway's policy, offline mode, time
 * and size limits apply. Answers are parsed as untrusted text by the domain.
 */
export class LookupError extends Error {
  constructor(message: string, readonly reason: 'not-an-identifier' | 'not-found' | 'denied' | 'unreachable' | 'bad-answer') {
    super(message);
  }
}

export type LookupPacing = Pacing;

/**
 * Spacing between two requests to one service (review M9-02): arXiv asks for one request every three seconds on one
 * connection (its terms of use, docs/phase-0/TECHNOLOGY_DECISIONS.md); Crossref gets one a second, our choice (its limits are not checked live, K-62).
 */
export const LOOKUP_SPACING_MS = { doi: 1000, arxiv: 3000 } as const;
/** Sent with every lookup: the application's name only, never a person, address or installation. */
export const LOOKUP_USER_AGENT = 'ResearchBase-desktop (open-source research library)';

/** What a failed request means, in words (review M9-06). */
const FAILED: Record<string, string> = {
  failed: 'could not be reached (no connection, or the service did not answer)',
  timeout: 'did not answer within 20 seconds',
  'too-large': 'sent an answer larger than 4 MB, which is not read',
  'redirect-denied': 'redirected the request to an address this application does not send to',
};

export class IdentifierLookup {
  constructor(
    private readonly gateway: Gateway,
    private readonly contexts: string[] = [],
    pacing: LookupPacing = REAL_TIME,
    /** Shared with every other search: a service sees one application. */
    private readonly turns: Turns = new Turns(pacing),
  ) {}

  /** Whether a lookup may be sent now, without sending anything. */
  available(): { ok: true } | { ok: false; reason: string } {
    return this.gateway.check('identifier-lookup', this.contexts);
  }

  async lookup(input: string, signal?: AbortSignal): Promise<LookupResult & { identifier: Identifier }> {
    const id = parseIdentifier(input);
    if (!id) throw new LookupError('Enter a DOI (10.…), an arXiv identifier (2301.01234), or a doi.org or arxiv.org address.', 'not-an-identifier');
    const service = id.kind === 'doi' ? 'Crossref' : 'arXiv';
    const text = await this.put(id.kind, lookupUrl(id), id.value, signal);
    let result: LookupResult;
    if (id.kind === 'doi') {
      let json: unknown;
      try { json = JSON.parse(text); } catch { throw new LookupError('Crossref’s answer was not valid JSON. Try again later.', 'bad-answer'); }
      result = crossrefToRecord(json, id.value);
    } else {
      result = arxivAtomToRecord(text, id.value);
    }
    if (!result.record) throw new LookupError(result.problem ?? `${service} gave no usable record. Check the identifier, or fill in the details by hand.`, result.notFound ? 'not-found' : 'bad-answer');
    return { ...result, identifier: id };
  }

  /** What arXiv answers about several identifiers asked at once. */
  many(ids: readonly string[], signal?: AbortSignal): Promise<string> {
    return this.put('arxiv', lookupUrlOfMany(ids), ids.length === 1 ? ids[0]! : `${ids.length} identifiers`, signal);
  }

  /** What doi.org says of a DOI that Crossref does not know, in words with a next step. */
  private async unknownDoi(doi: string, signal?: AbortSignal): Promise<string> {
    const fallback = `Crossref has no record of ${doi}. Check the identifier, or enter the details yourself.`;
    let r;
    try {
      r = await this.turns.run('doi.org', LOOKUP_SPACING_MS.doi, () => this.gateway.request({ route: 'identifier-lookup', url: `https://doi.org/api/handles/${encodeURIComponent(doi).replace(/%2F/gi, '/')}`, ...(signal ? { signal } : {}), headers: { accept: 'application/json', 'user-agent': LOOKUP_USER_AGENT }, contexts: this.contexts }));
    } catch {
      return fallback;
    }
    return doiOrgSays(r.status, r.body, doi) ?? fallback;
  }

  private async put(kind: Identifier['kind'], url: string, what: string, signal?: AbortSignal): Promise<string> {
    const service = kind === 'doi' ? 'Crossref' : 'arXiv';
    // A pause the service asked for is kept without sending; otherwise requests to one service go one after another.
    const turn = kind === 'doi' ? 'crossref' : 'arxiv';
    const paused = this.turns.paused(turn);
    if (paused > 0) throw new LookupError(`${service} asked for a pause before the next lookup. Try again in ${Math.ceil(paused / 1000)} s.`, 'unreachable');
    let r;
    try {
      r = await this.turns.run(turn, LOOKUP_SPACING_MS[kind], () => {
        // Stopped while it waited for its turn: nothing goes.
        if (signal?.aborted) throw new LookupError('Stopped.', 'unreachable');
        return this.gateway.request({ route: 'identifier-lookup', url, ...(signal ? { signal } : {}), headers: { accept: kind === 'doi' ? 'application/json' : 'application/atom+xml', 'user-agent': LOOKUP_USER_AGENT }, contexts: this.contexts });
      });
    } catch (e) {
      if (e instanceof GatewayDeniedError) throw new LookupError(e.message, 'denied');
      if (e instanceof GatewayFailedError) throw new LookupError(`${service} ${FAILED[e.outcome] ?? 'could not be reached'}. Try again later, or import the PDF and add its details yourself.`, 'unreachable');
      throw e;
    }
    if (r.status === 404) {
      // Crossref does not know every DOI: a new paper's is often registered weeks after it is printed, and others are
      // registered elsewhere (DataCite). doi.org's handle service says whether it is registered elsewhere; one it does not
      // know is either not registered yet or mistyped, which no service tells apart (Run 4 W1.7, review R4-1-06).
      if (kind === 'doi' && !what.includes(' ')) throw new LookupError(await this.unknownDoi(what, signal), 'not-found');
      throw new LookupError(`${service} has no record of ${what}. Check the identifier, or enter the details yourself.`, 'not-found');
    }
    // A 4xx other than 404 is a refusal of the question (arXiv answers 400 to an identifier it cannot parse): asking
    // again later would not help (review M6-08). 429 and 5xx are the service's own trouble.
    if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) throw new LookupError(`${service} could not look up ${what} (status ${r.status}). Check the identifier, or import the PDF and add its details yourself.`, 'not-found');
    if (r.status === 429 || r.status === 503) {
      // The service asks for a pause: kept, capped at a day, and said (review M9-02; Run 4 W3).
      const wait = this.turns.pause(turn, r.headers['retry-after'], LOOKUP_SPACING_MS[kind] * 10);
      throw new LookupError(wait <= 120_000 ? `${service} is busy and asked for a pause. Try again in ${Math.ceil(wait / 1000)} s.` : `${service} is busy and asked for a pause ${pauseSaid(wait, Date.now())}. Try again then.`, 'unreachable');
    }
    if (r.status !== 200) throw new LookupError(`${service} answered with status ${r.status}. Try again later.`, 'unreachable');
    return new TextDecoder().decode(r.body);
  }
}

/**
 * doi.org's handle answer (`responseCode` 1: registered; 100: no such handle) in words. Null where it says nothing clear.
 * Exported for tests.
 */
export function doiOrgSays(status: number, body: Uint8Array, doi: string): string | null {
  let code: unknown;
  try { code = (JSON.parse(new TextDecoder().decode(body)) as { responseCode?: unknown }).responseCode; } catch { return null; }
  // doi.org cannot tell a DOI not registered yet from a mistyped one: both are "no such handle" (review R4-1-06).
  if (code === 100) return `Neither Crossref nor doi.org knows ${doi}: it is either not registered yet (a new paper’s DOI is often registered weeks after it is printed) or not written correctly. Compare it with the paper; if it is right, look it up again later, or look the paper up by its title. Nothing you have is changed.`;
  if (code === 1 && status === 200) return `${doi} is registered, but not with Crossref (perhaps with DataCite or another agency), so its details cannot be fetched here. Nothing you have is changed; check the details by hand.`;
  return null;
}
