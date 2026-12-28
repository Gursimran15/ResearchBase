import * as oauth from 'oauth4webapi';
import { GatewayDeniedError, GatewayFailedError, GatewayRedirectError, type Gateway, type Route, type RouteSpec } from '@researchbase/core/net/gateway';
import { CallbackEnded, listenForCallback } from '@researchbase/core/net/loopback';
import { PlaceError, type Registration } from '@researchbase/core/service/backupPlace';

/**
 * Signing in to a Microsoft account from the desktop (REQ-MS-01, REQ-MS-04): authorization code with PKCE in the person's
 * own browser, as a public client without a secret. The application identifier is the owner's; ResearchBase brings none.
 * The only permission asked for reaches the application's own folder in OneDrive.
 */
export const LOGIN = 'https://login.microsoftonline.com/';
export const SCOPE = 'openid profile offline_access Files.ReadWrite.AppFolder';
/** The address to register, without a port: Microsoft ignores the port of `localhost`, and only of that name. */
export const RETURN_ADDRESS = 'http://localhost/callback';
const BROWSER_MS = 9 * 60_000;
/** A token is renewed this long before it ends. */
const EARLY_MS = 2 * 60_000;

export type MicrosoftFailure = 'not-set-up' | 'cancelled' | 'timeout' | 'approval' | 'signed-out' | 'unreachable' | 'not-allowed' | 'refused';
export class MicrosoftSignInError extends PlaceError {
  constructor(code: MicrosoftFailure, message: string) {
    super(code, message);
  }
}

export const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * What is wrong with a registration, in words for the person, or null. Its tenant says who may sign in: anyone
 * (`common`), work and school accounts (`organizations`), personal ones (`consumers`), or one organisation's.
 */
export function registrationProblem(r: Registration): string | null {
  if (!r.clientId) return 'No application is registered for this. The setup guide says how the owner of this installation does it.';
  if (!GUID.test(r.clientId)) return 'This is not an application identifier. It looks like 00000000-0000-0000-0000-000000000000.';
  if (!['common', 'organizations', 'consumers'].includes(r.tenant) && !GUID.test(r.tenant)) return 'This is not an organisation’s identifier.';
  return null;
}

export type GatewayWith = (routes: Partial<Record<Route, RouteSpec>>) => Gateway;
export interface SignInOptions {
  registration: Registration;
  gateway: GatewayWith;
  openBrowser: (url: string, signal?: AbortSignal) => Promise<boolean>;
  now?: () => number;
}
export interface Tokens { accessToken: string; expiresAt: number; refreshToken: string | null; account: string | null }

const cancelled = () => new MicrosoftSignInError('cancelled', 'The sign-in was cancelled.');
const approval = () => new MicrosoftSignInError('approval', 'An administrator of this account’s organisation has to permit ResearchBase first. Ask one, then sign in again.');
const refused = () => new MicrosoftSignInError('refused', 'Microsoft did not complete the sign-in. Try again.');
export const ended = () => new MicrosoftSignInError('signed-out', 'The sign-in at Microsoft has ended. Sign in again.');

function server({ registration: r }: SignInOptions): { as: oauth.AuthorizationServer; client: oauth.Client } {
  const problem = registrationProblem(r);
  if (problem) throw new MicrosoftSignInError('not-set-up', problem);
  const base = `${LOGIN}${r.tenant}`;
  return { as: { issuer: `${base}/v2.0`, authorization_endpoint: `${base}/oauth2/v2.0/authorize`, token_endpoint: `${base}/oauth2/v2.0/token` }, client: { client_id: r.clientId } };
}

/**
 * The same service as the issuer it names in a token: that of the account's organisation, also where accounts of several
 * may sign in. Only the organisation is taken from the token; the library then checks the whole name against it.
 */
async function issuing(as: oauth.AuthorizationServer, tenant: string, res: Response): Promise<oauth.AuthorizationServer> {
  let tid: unknown;
  try {
    const { id_token: t } = (await res.clone().json()) as { id_token?: unknown };
    if (typeof t !== 'string') return as;
    ({ tid } = JSON.parse(Buffer.from(t.split('.')[1] ?? '', 'base64url').toString('utf8')) as { tid?: unknown });
  } catch {
    return as;
  }
  const own = GUID.test(tenant);
  return typeof tid === 'string' && GUID.test(tid) && (!own || tid.toLowerCase() === tenant.toLowerCase()) ? { ...as, issuer: `${LOGIN}${tid}/v2.0` } : as;
}

/** The gateway as the library's `fetch`, open to the one address that gives tokens. */
export function tokenFetch(o: { gateway: GatewayWith }, as: oauth.AuthorizationServer, signal?: AbortSignal) {
  const g = o.gateway({
    identity: { destinations: [as.token_endpoint!], exact: true, methods: ['POST'], timeoutMs: 30_000, maxResponseBytes: 256 * 1024, maxRedirects: 0, loopback: false, headers: ['accept', 'content-type'] },
  });
  return async (url: string, init: { headers: Record<string, string>; body?: unknown }): Promise<Response> => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers)) if (['accept', 'content-type'].includes(k.toLowerCase())) headers[k.toLowerCase()] = v;
    try {
      const r = await g.request({ route: 'identity', url, method: 'POST', headers, contexts: [], body: new TextEncoder().encode(String(init.body)), ...(signal ? { signal } : {}) });
      if (r.status === 429 || r.status >= 500) throw new MicrosoftSignInError('unreachable', 'Microsoft is busy or has trouble. Try again later.');
      return new Response(new Uint8Array(r.body), { status: r.status, headers: { 'content-type': r.contentType } });
    } catch (e) {
      if (signal?.aborted) throw cancelled();
      if (e instanceof GatewayDeniedError && !(e instanceof GatewayRedirectError)) throw new MicrosoftSignInError('not-allowed', e.message);
      if (e instanceof GatewayFailedError || e instanceof GatewayRedirectError) throw new MicrosoftSignInError('unreachable', 'Microsoft could not be reached. Check the network, then try again.');
      throw e;
    }
  };
}

/** What the library found, in words for the person and without anything of the answer. */
function told(e: unknown, renewing: boolean): Error {
  if (e instanceof MicrosoftSignInError) return e;
  const code = e instanceof oauth.AuthorizationResponseError || e instanceof oauth.ResponseBodyError ? e.error : null;
  if (code === 'access_denied' && !renewing) return cancelled();
  if (code === 'consent_required' || code === 'unauthorized_client') return approval();
  if (renewing && (code === 'invalid_grant' || code === 'interaction_required' || code === 'login_required')) return ended();
  return refused();
}

function taken(t: oauth.TokenEndpointResponse, now: number): Tokens {
  const scopes = (t.scope ?? SCOPE).toLowerCase().split(' ');
  // Without the permission nothing would work later, and nobody would know why.
  if (!scopes.some((s) => s.endsWith('files.readwrite.appfolder'))) throw approval();
  const claims = t.id_token ? oauth.getValidatedIdTokenClaims(t) : undefined;
  const name = claims?.preferred_username ?? claims?.name;
  return {
    accessToken: t.access_token, expiresAt: now + (typeof t.expires_in === 'number' ? t.expires_in : 300) * 1000, refreshToken: t.refresh_token ?? null,
    account: typeof name === 'string' && name ? name.slice(0, 200) : null,
  };
}

/** Opens Microsoft's page in the browser and comes back with tokens, or says in plain words why not. */
export async function signInToMicrosoft(o: SignInOptions, signal?: AbortSignal, browserMs = BROWSER_MS): Promise<Tokens> {
  const { as, client } = server(o);
  const [state, nonce, verifier] = [oauth.generateRandomState(), oauth.generateRandomNonce(), oauth.generateRandomCodeVerifier()];
  const callback = await listenForCallback({ state, timeoutMs: browserMs, name: 'localhost', ...(signal ? { signal } : {}) });
  let back: URL;
  try {
    const page = new URL(as.authorization_endpoint!);
    for (const [k, v] of Object.entries({
      client_id: client.client_id, response_type: 'code', response_mode: 'query', scope: SCOPE, redirect_uri: callback.redirectUri, state, nonce, prompt: 'select_account',
      code_challenge: await oauth.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
    })) page.searchParams.set(k, v);
    if (!(await o.openBrowser(page.href, signal))) throw cancelled();
    back = await callback.answer;
  } catch (e) {
    if (e instanceof CallbackEnded) throw e.why === 'timeout' ? new MicrosoftSignInError('timeout', 'The sign-in was not finished in time. Sign in again and finish it in the browser.') : cancelled();
    throw e;
  } finally {
    callback.close();
  }
  try {
    const params = oauth.validateAuthResponse(as, client, back, state);
    const res = await oauth.authorizationCodeGrantRequest(as, client, oauth.None(), params, callback.redirectUri, verifier, { [oauth.customFetch]: tokenFetch(o, as, signal) });
    const t = taken(await oauth.processAuthorizationCodeResponse(await issuing(as, o.registration.tenant, res), client, res, { expectedNonce: nonce, requireIdToken: true }), (o.now ?? Date.now)());
    if (!t.refreshToken) throw refused();
    return t;
  } catch (e) {
    throw told(e, false);
  }
}

/** What is kept of a sign-in, in the operating system's protection. */
export interface Kept { refreshToken: string; account: string | null }
export interface KeptStore { get(): Promise<Kept | null>; set(v: Kept | null): Promise<void> }

/** Access tokens from what is kept, one renewal at a time. */
export class MicrosoftSession {
  private now: Tokens | null = null;
  private renewing: Promise<string | null> | null = null;

  constructor(private readonly options: () => SignInOptions, private readonly store: KeptStore) {}

  /**
   * What is kept changes one step after the other: a renewal that looks whether it still counts and then writes can not
   * have a sign-out between the two (review M44-09).
   */
  private turn: Promise<unknown> = Promise.resolve();
  private alone<T>(f: () => Promise<T>): Promise<T> {
    const mine = this.turn.then(f);
    this.turn = mine.catch(() => undefined);
    return mine;
  }

  signedIn(t: Tokens): Promise<void> {
    return this.alone(async () => {
      await this.store.set({ refreshToken: t.refreshToken!, account: t.account });
      this.now = t;
    });
  }

  /** Forgets the sign-in here. Microsoft's own page lists and removes what an account has permitted. */
  signOut(): Promise<void> {
    return this.alone(async () => {
      this.now = null;
      await this.store.set(null);
    });
  }

  /** A token that still lasts; with the one that was refused, a new one. Null when the person has to sign in again. */
  async token(refusedOne: string | null): Promise<string | null> {
    const t = this.now;
    if (t && t.accessToken !== refusedOne && t.expiresAt - EARLY_MS > (this.options().now ?? Date.now)()) return t.accessToken;
    this.renewing ??= this.renew().finally(() => { this.renewing = null; });
    return this.renewing;
  }

  private async renew(): Promise<string | null> {
    const kept = await this.store.get();
    if (!kept) return null;
    const o = this.options();
    const { as, client } = server(o);
    let t: Tokens;
    try {
      const res = await oauth.refreshTokenGrantRequest(as, client, oauth.None(), kept.refreshToken, { [oauth.customFetch]: tokenFetch(o, as), additionalParameters: { scope: SCOPE } });
      t = taken(await oauth.processRefreshTokenResponse(await issuing(as, o.registration.tenant, res), client, res), (o.now ?? Date.now)());
    } catch (e) {
      const why = told(e, true);
      if (why instanceof MicrosoftSignInError && why.code === 'signed-out') {
        this.now = null;
        return null;
      }
      throw why;
    }
    return this.alone(async () => {
      // Signed out, or in as somebody else, while this was asked: then this answer is nobody's.
      if ((await this.store.get())?.refreshToken !== kept.refreshToken) return null;
      // Kept before it is used: the old one is to be thrown away.
      if (t.refreshToken && t.refreshToken !== kept.refreshToken) await this.store.set({ refreshToken: t.refreshToken, account: t.account ?? kept.account });
      this.now = t;
      return t.accessToken;
    });
  }
}
