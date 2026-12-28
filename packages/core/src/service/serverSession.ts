import { GatewayFailedError } from '../net/gateway';
import { SMALL_ANSWER, syncRoute } from '../net/syncRoute';
import type { GatewayFor, ServerTokens } from './signIn';

/**
 * Where secrets are kept: the operating system's protection through the desktop's main process (D-50), or memory for
 * the session when there is none. Values never reach a database, a log or the interface.
 */
export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * This computer's session with one group server (ADR 0012). The access token lives in memory only; the refresh token
 * is replaced at each use, and the new one is kept before anything is done with it: presenting a used one ends the
 * session.
 *
 * A device the account removed is told so when it refreshes. Its last token then no longer opens anything, but the
 * server answers it with the signed statement, the only thing this computer acts on (ADR 0011). So `token` gives that
 * token once more instead of reporting a mere sign-out, which would leave the shared content in place.
 */
export class ServerSession {
  private readonly origin: string;
  private readonly key: string;
  private access: string | null = null;
  private removedToken: string | null = null;
  private renewing: Promise<string | null> | null = null;
  /** Counts sign-ins and sign-outs: a renewal that ends after one of them changes nothing. */
  private generation = 0;
  /** A renewed refresh token the secret store did not take: kept for as long as ResearchBase runs. */
  private unsaved: string | null = null;
  private storing: Promise<unknown> = Promise.resolve();
  /** The server ended this session because its key signed in on another computer (ADR 0052 §1). */
  endedElsewhere = false;
  /** Whether the server ended the session of a renewal that a sign-out overtook. */
  private overtaken: boolean | null = null;

  constructor(private readonly o: { origin: string; gateway: GatewayFor; secrets: SecretStore }) {
    this.origin = new URL(o.origin).origin;
    this.key = `server-session:${this.origin}`;
  }

  /** Takes the tokens of a new sign-in. */
  async adopt(t: ServerTokens): Promise<void> {
    const generation = ++this.generation;
    this.endedElsewhere = false;
    this.access = null;
    this.removedToken = null;
    this.unsaved = null;
    try {
      await this.stored((s) => s.set(this.key, t.refreshToken));
    } catch (e) {
      // Not kept: nobody would end this session later, so it ends now, and the sign-in failed (review M23-08).
      await this.end(t.accessToken);
      throw e;
    }
    if (generation === this.generation) this.access = t.accessToken;
    // Signed out or in anew while it was being stored: this session is nobody's, and nothing else here ends it.
    else await this.end(t.accessToken);
  }

  /**
   * A token to send, or null when signed out. `refused` is the token the server just refused: the session is renewed
   * unless another request already did. Throws `GatewayFailedError` when the server cannot be asked now, which is not
   * a sign-out.
   */
  async token(refused: string | null = null): Promise<string | null> {
    if (this.removedToken) return refused === this.removedToken ? null : this.removedToken;
    if (this.access && this.access !== refused) return this.access;
    this.renewing ??= this.renew().finally(() => { this.renewing = null; });
    return this.renewing;
  }

  /** Whether a sign-in is kept here; the server may have ended it since. */
  async kept(): Promise<boolean> {
    return this.unsaved !== null || (await this.stored((s) => s.get(this.key))) !== null;
  }

  /**
   * The removal of this computer was acted on: the sign-in, kept until then to be told of it, has no further use
   * (review M23-01). `proven`: a signed statement said so; otherwise only a session known to be removed is forgotten.
   */
  async forgetRemoved(proven: boolean): Promise<void> {
    if (!proven && !this.removedToken) return;
    this.generation++;
    this.access = null;
    this.removedToken = null;
    this.unsaved = null;
    await this.stored((s) => s.delete(this.key));
  }

  private async renew(): Promise<string | null> {
    const generation = this.generation;
    const refreshToken = this.unsaved ?? (await this.stored((s) => s.get(this.key)));
    if (!refreshToken) return null;
    const r = await this.post('/v1/session/refresh', { refreshToken }, null);
    const renewed = tokensOf(r);
    if (renewed && generation === this.generation) {
      const { accessToken, refreshToken: next } = renewed;
      this.unsaved = next;
      // Not stored (a full disk): the session goes on from memory, and the next renewal stores its own.
      const saved = await this.stored((s) => s.set(this.key, next)).then(() => true, () => false);
      if (generation === this.generation) {
        if (saved) this.unsaved = null;
        return (this.access = accessToken);
      }
    }
    // Signed out, or in anew, meanwhile (review M22-03): what was renewed is nobody's session and ends.
    if (generation !== this.generation) {
      if (renewed) this.overtaken = await this.end(renewed.accessToken);
      return this.access;
    }
    if (r.status === 401 && r.json?.code === 'device-revoked') {
      this.access = null;
      return (this.removedToken = refreshToken);
    }
    // Ended because this key signed in on another computer (ADR 0052 §1): signed out, told why, and not signed in again
    // by itself; the person reads it and chooses.
    if (r.status === 401 && r.json?.code === 'key-used-elsewhere') {
      this.access = null;
      this.unsaved = null;
      this.endedElsewhere = true;
      await this.stored((s) => s.delete(this.key));
      return null;
    }
    if (r.status === 401 && r.json?.code === 'session-ended') {
      this.access = null;
      this.unsaved = null;
      await this.stored((s) => s.delete(this.key));
      return null;
    }
    // Busy, failing, or a page that is not the server's: the session is kept for later.
    throw new GatewayFailedError('The group server did not renew the session. Sign in again.', 'failed');
  }

  /** Signs out here, whether or not the server can be told; true when it was. */
  async signOut(): Promise<boolean> {
    const { access, renewing, unsaved } = this;
    this.generation++;
    this.access = null;
    this.removedToken = null;
    this.unsaved = null;
    this.overtaken = null;
    const refreshToken = await this.stored(async (s) => {
      const kept = await s.get(this.key);
      await s.delete(this.key);
      return unsaved ?? kept;
    });
    // A renewal under way holds the only token that still ends the session, and does so itself.
    await renewing?.catch(() => undefined);
    if (this.overtaken !== null) return this.overtaken;
    if (access && (await this.end(access))) return true;
    if (!refreshToken) return false;
    // No access token, as after a restart, or one that has run out: one more renewal, to end the session with it.
    const renewed = await this.post('/v1/session/refresh', { refreshToken }, null).then(tokensOf, () => null);
    return renewed !== null && this.end(renewed.accessToken);
  }

  private async end(token: string): Promise<boolean> {
    try {
      return (await this.post('/v1/session/end', undefined, token)).status === 204;
    } catch {
      return false;
    }
  }

  /** One access to the secret store after the other, in the order asked: a removal is never overtaken by a write. */
  private stored<T>(f: (s: SecretStore) => Promise<T>): Promise<T> {
    const mine = this.storing.then(() => f(this.o.secrets));
    this.storing = mine.catch(() => undefined);
    return mine;
  }

  private async post(path: string, body: unknown, token: string | null): Promise<{ status: number; json: Record<string, unknown> | null }> {
    const res = await this.o.gateway({ sync: syncRoute(this.origin, SMALL_ANSWER) }).request({
      route: 'sync', url: `${this.origin}${path}`, method: 'POST', contexts: [],
      headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: new TextEncoder().encode(JSON.stringify(body)) }),
    });
    let json: unknown = null;
    try {
      if (/^application\/json\b/i.test(res.contentType)) json = JSON.parse(new TextDecoder().decode(res.body));
    } catch { /* not an answer of the server */ }
    return { status: res.status, json: typeof json === 'object' && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : null };
  }
}

/** The tokens of a renewal, or null when the answer holds none. */
function tokensOf(r: { status: number; json: Record<string, unknown> | null }): { accessToken: string; refreshToken: string } | null {
  const { accessToken, refreshToken } = r.json ?? {};
  return r.status === 200 && typeof accessToken === 'string' && accessToken && typeof refreshToken === 'string' && refreshToken ? { accessToken, refreshToken } : null;
}
