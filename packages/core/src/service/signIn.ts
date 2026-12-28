import { createHash } from 'node:crypto';
import * as oauth from 'oauth4webapi';
import { GatewayDeniedError, GatewayFailedError, GatewayRedirectError, type Gateway, type Route, type RouteSpec } from '../net/gateway';
import { CallbackEnded, listenForCallback } from '../net/loopback';
import { isLoopbackHost, plainHttpHere, SMALL_ANSWER, syncRoute } from '../net/syncRoute';

/**
 * Signing in to a group server from the desktop (D-41, ADR 0012): the authorization-code flow with PKCE in the system
 * browser, with the maintained library `oauth4webapi`, every request through the gateway.
 *
 * The server says which provider it trusts. The provider's page opens in the person's own browser, so ResearchBase
 * never sees a password. The nonce binds the sign-in to the origin this computer connects to: it is computed here
 * and never taken from a server, so a server cannot use the sign-in at another one (review M14-01).
 */

export interface SignInProvider {
  issuer: string;
  clientId: string;
}

/** What the server issued: opaque tokens and who this computer is to it. */
export interface ServerTokens {
  accessToken: string;
  refreshToken: string;
  accountId: string;
  deviceId: string;
}

export type SignInFailure = 'not-allowed' | 'unreachable' | 'cancelled' | 'timeout' | 'provider' | 'refused' | 'not-understood';

/** Why a sign-in did not happen, in words for the person. */
export class SignInError extends Error {
  constructor(readonly code: SignInFailure, message: string) {
    super(message);
  }
}

/** A gateway open to these routes only; offline mode and the log are the caller's. It carries no project's content. */
export type GatewayFor = (routes: Partial<Record<Route, RouteSpec>>) => Gateway;

/** How long the person has at the provider's page; the server's challenge lasts as long. */
const BROWSER_MS = 9 * 60 * 1000;
/** With `fresh`, how long ago the provider may have authenticated the person: the server's own limit. */
const FRESH_S = 10 * 60;

/** Must equal the server's `boundNonce` (packages/server/src/sessions.ts); the sign-in test runs both. */
export function boundNonce(challenge: string, origin: string): string {
  return createHash('sha256').update(`researchbase-sign-in/1\n${origin}\n${challenge}`).digest('base64url');
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const notUnderstood = () => new SignInError('not-understood', 'The server’s answer was not understood. Try again; if it stays, tell whoever runs the server.');

/** Asks the server without a session. */
export async function ask(gateway: GatewayFor, origin: string, method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<{ status: number; json: Record<string, unknown> }> {
  const base = new URL(origin).origin;
  const res = await send(() => gateway({ sync: syncRoute(origin, SMALL_ANSWER) }).request({
    route: 'sync', url: `${base}${path}`, method, contexts: [],
    headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: new TextEncoder().encode(JSON.stringify(body)) }), ...(signal ? { signal } : {}),
  }), 'The group server could not be reached. Check the network and that the server runs, then try again.', signal);
  let json: unknown = null;
  try {
    if (/^application\/json\b/i.test(res.contentType)) json = JSON.parse(new TextDecoder().decode(res.body));
  } catch { /* not an answer of the server */ }
  if (!isObject(json)) throw res.status >= 500 ? new SignInError('unreachable', 'The group server is not available now. Try again later.') : notUnderstood();
  return { status: res.status, json };
}

const cancelled = () => new SignInError('cancelled', 'The sign-in was cancelled.');

async function send<T>(f: () => Promise<T>, unreachable: string, signal?: AbortSignal): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (signal?.aborted) throw cancelled();
    if (e instanceof GatewayRedirectError) throw new SignInError('unreachable', unreachable);
    if (e instanceof GatewayDeniedError) throw new SignInError('not-allowed', e.message);
    if (e instanceof GatewayFailedError) throw new SignInError('unreachable', unreachable);
    throw e;
  }
}

/** The server's refusal in its own words, as plain text of bounded length. */
export function refusal(r: { status: number; json: Record<string, unknown> }): SignInError {
  const said = typeof r.json.message === 'string' ? r.json.message.slice(0, 300) : 'The server refused the sign-in. Try again; if it stays, ask whoever runs the server.';
  return new SignInError(r.status >= 500 || r.status === 429 ? 'unreachable' : 'refused', said);
}

/** What a check of a server's address found (step 9 of the Run 3 plan): it answers, and whether people can sign in there. */
export interface ServerCheck {
  origin: string;
  signIn: boolean;
}

/**
 * Asks a server whether it is a ResearchBase group server, and whether it has a sign-in, as the person sets one up.
 * Each fault is said with what to do about it: an address, a certificate, a server that is not running.
 */
export async function checkServer(o: { origin: string; gateway: GatewayFor }): Promise<ServerCheck> {
  const at = new URL(o.origin);
  const host = at.host;
  const here = isLoopbackHost(at.hostname);
  let res: { status: number; contentType: string; body: Uint8Array };
  try {
    res = await o.gateway({ sync: syncRoute(o.origin, SMALL_ANSWER) }).request({ route: 'sync', url: `${at.origin}/v1/health`, method: 'GET', contexts: [], headers: { accept: 'application/json' } });
  } catch (e) {
    if (e instanceof GatewayDeniedError) throw new SignInError('not-allowed', e.message);
    if (!(e instanceof GatewayFailedError)) throw e;
    if (e.outcome === 'timeout') throw new SignInError('unreachable', `${host} did not answer in time. Check that the server runs, and that no firewall stops the connection.`);
    if (e.because === 'not-https' && plainHttpHere(at.hostname)) throw new SignInError('unreachable', `${host} answers, but not over https. Give the address with http:// on the server’s own computer.`);
    if (e.because === 'not-https') throw new SignInError('unreachable', `${host} answers, but not over https: this port does not speak it. Give the address that the web server in front of the group server serves (https:// and the name, without a port).`);
    if (e.because === 'certificate') throw new SignInError('unreachable', `The certificate of ${host} is not accepted: it is not for this name, has run out, or is not from a trusted authority. Caddy gets a valid one by itself when ${at.hostname} points to the server's computer and ports 80 and 443 are open. A certificate made by hand is not accepted. Check the name and the ports, or ask whoever runs the server.`);
    if (e.because === 'unknown-name') throw new SignInError('unreachable', `No computer is known by the name ${at.hostname}. Check the spelling, and that the name points to the server's computer.`);
    if (e.because === 'refused') throw new SignInError('unreachable', here
      ? `Nothing answers at ${at.origin}. Start the server with the command shown, keep its window open, and check that the port is the one it shows.`
      : `${host} refuses the connection. Check that the web server in front of the group server runs, and that port 443 is open.`);
    throw new SignInError('unreachable', `${host} could not be reached. Check the address and this computer's network.`);
  }
  let json: unknown = null;
  try {
    if (/^application\/json\b/i.test(res.contentType)) json = JSON.parse(new TextDecoder().decode(res.body));
  } catch { /* not a server's answer */ }
  if (res.status === 502 || res.status === 504) throw new SignInError('unreachable', `The web server at ${host} answers, but the group server behind it does not. Start the group server, and check that the web server passes requests to the port it listens on.`);
  if (res.status !== 200 || !isObject(json) || json.ok !== true || typeof json.api !== 'number') {
    throw new SignInError('not-understood', `Something answers at ${at.origin}, but not a ResearchBase group server. Check the address and its port.`);
  }
  // Without a sign-in provider the server says so in its own words (packages/server/src/routes/identity.ts).
  const r = await ask(o.gateway, o.origin, 'GET', '/v1/identity/providers');
  if (r.status !== 200 && r.json.code !== 'sign-in-not-configured') throw refusal(r);
  return { origin: at.origin, signIn: r.status === 200 };
}

/** The providers a server accepts, to show the person where they will sign in before the browser opens. */
export async function signInProviders(o: { origin: string; gateway: GatewayFor }): Promise<SignInProvider[]> {
  const r = await ask(o.gateway, o.origin, 'GET', '/v1/identity/providers');
  if (r.status !== 200) throw refusal(r);
  const list = r.json.providers;
  if (!Array.isArray(list) || !list.length || list.length > 20) throw notUnderstood();
  return list.map((p) => {
    if (!isObject(p) || typeof p.issuer !== 'string' || typeof p.clientId !== 'string' || !p.clientId || p.clientId.length > 300) throw notUnderstood();
    endpoint(p.issuer, o.origin, true);
    return { issuer: p.issuer, clientId: p.clientId };
  });
}

/**
 * An address of the provider: https, and never this computer, unless the group server itself runs here (local use and
 * tests). Otherwise a server could point this computer's requests at programs that listen on it. An issuer has no
 * query (OpenID Connect Discovery 1.0, section 3), so the address made from it is the one the gateway is opened to.
 */
function endpoint(value: unknown, origin: string, issuer = false): URL {
  let u: URL;
  try {
    u = new URL(String(value));
  } catch {
    throw notUnderstood();
  }
  // A server on this computer only at a name that never asks DNS (review M55-03); `here` stays the wide rule.
  const local = plainHttpHere(new URL(origin).hostname);
  const here = isLoopbackHost(u.hostname);
  // This computer under any of its names only for a server on it (M22-06); plain http only at a name that never asks DNS (M54-02).
  const plain = u.protocol === 'http:' && local && plainHttpHere(u.hostname);
  if (u.username || u.password || u.hash || (issuer && u.search) || (here && !local) || (u.protocol !== 'https:' && !plain)) {
    throw new SignInError('provider', 'The server named a sign-in page that is not safe to use. Tell whoever runs the server.');
  }
  return u;
}

/** The gateway as the library's `fetch`, open to exactly one address of the provider. */
function providerFetch(gateway: GatewayFor, address: URL, signal?: AbortSignal) {
  const g = gateway({
    identity: {
      destinations: [address.href], exact: true, methods: ['GET', 'POST'], timeoutMs: 20_000, maxResponseBytes: 256 * 1024, maxRedirects: 0,
      loopback: plainHttpHere(address.hostname), headers: ['accept', 'content-type'],
    },
  });
  return async (url: string, init: { method: string; headers: Record<string, string>; body?: unknown }): Promise<Response> => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers)) if (['accept', 'content-type'].includes(k.toLowerCase())) headers[k.toLowerCase()] = v;
    const res = await send(() => g.request({
      route: 'identity', url, method: init.method === 'POST' ? 'POST' : 'GET', headers, contexts: [],
      ...(init.body instanceof URLSearchParams ? { body: new TextEncoder().encode(init.body.toString()) } : {}), ...(signal ? { signal } : {}),
    }), 'The sign-in provider could not be reached. Check the network, then try again.', signal);
    return new Response(res.body.byteLength ? new Uint8Array(res.body) : null, { status: res.status, headers: { 'content-type': res.contentType } });
  };
}

export async function signIn(o: {
  origin: string;
  provider: SignInProvider;
  deviceName: string;
  gateway: GatewayFor;
  /** Opens the provider's page in the system browser; false when the person declined. */
  openBrowser: (url: string, signal?: AbortSignal) => Promise<boolean>;
  /** Asks the provider to authenticate the person again, as removing another device requires (review M15-03). */
  fresh?: boolean;
  signal?: AbortSignal;
  browserMs?: number;
}): Promise<ServerTokens> {
  const origin = new URL(o.origin).origin;
  const issuer = endpoint(o.provider.issuer, origin, true);
  const insecure = { [oauth.allowInsecureRequests]: issuer.protocol === 'http:' };
  const discovery = new URL(`${issuer.href.replace(/\/$/, '')}/.well-known/openid-configuration`);
  const provider = await fromProvider(async () =>
    oauth.processDiscoveryResponse(issuer, await oauth.discoveryRequest(issuer, { algorithm: 'oidc', [oauth.customFetch]: providerFetch(o.gateway, discovery, o.signal), ...insecure })));
  const authorize = endpoint(provider.authorization_endpoint, origin);
  const tokenAt = endpoint(provider.token_endpoint, origin);

  const c = await ask(o.gateway, origin, 'POST', '/v1/identity/challenge', undefined, o.signal);
  if (c.status !== 200) throw refusal(c);
  if (typeof c.json.challenge !== 'string' || !c.json.challenge) throw notUnderstood();
  const challenge = c.json.challenge;

  const client: oauth.Client = { client_id: o.provider.clientId };
  const nonce = boundNonce(challenge, origin);
  const state = oauth.generateRandomState();
  const verifier = oauth.generateRandomCodeVerifier();
  const callback = await listenForCallback({ state, timeoutMs: o.browserMs ?? BROWSER_MS, ...(o.signal ? { signal: o.signal } : {}) });
  let back: URL;
  try {
    for (const [k, v] of Object.entries({
      client_id: client.client_id, response_type: 'code', scope: 'openid email profile', redirect_uri: callback.redirectUri, state, nonce,
      code_challenge: await oauth.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256', ...(o.fresh ? { max_age: '0' } : {}),
    })) authorize.searchParams.set(k, v);
    if (!(await o.openBrowser(authorize.href, o.signal))) throw new CallbackEnded('cancelled');
    back = await callback.answer;
  } catch (e) {
    if (e instanceof CallbackEnded) throw new SignInError(e.why, e.why === 'timeout' ? 'The sign-in was not finished in time. Sign in again and finish it in the browser.' : 'The sign-in was cancelled.');
    throw e;
  } finally {
    callback.close();
  }

  const idToken = await fromProvider(async () => {
    const params = oauth.validateAuthResponse(provider, client, back, state);
    const res = await oauth.authorizationCodeGrantRequest(provider, client, oauth.None(), params, callback.redirectUri, verifier, { [oauth.customFetch]: providerFetch(o.gateway, tokenAt, o.signal), ...insecure });
    const t = await oauth.processAuthorizationCodeResponse(provider, client, res, { expectedNonce: nonce, requireIdToken: true, ...(o.fresh ? { maxAge: FRESH_S } : {}) });
    return t.id_token!;
  });

  // From here on the server may have made a session: it is taken, and the caller ends it when nobody wants it.
  if (o.signal?.aborted) throw cancelled();
  const s = await ask(o.gateway, origin, 'POST', '/v1/session', { idToken, challenge, deviceName: o.deviceName });
  if (s.status !== 201) throw refusal(s);
  const { accessToken, refreshToken, accountId, deviceId } = s.json;
  if (![accessToken, refreshToken].every((x) => typeof x === 'string' && x && x.length <= 4_000) || ![accountId, deviceId].every((x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(x))) throw notUnderstood();
  return { accessToken, refreshToken, accountId, deviceId } as ServerTokens;
}

/** Runs one step with the provider; what the library refuses is the provider's failure, told without its details. */
async function fromProvider<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof SignInError) throw e;
    // The person pressed "cancel" or refused consent on the provider's page.
    if (e instanceof oauth.AuthorizationResponseError && e.error === 'access_denied') throw cancelled();
    throw new SignInError('provider', 'The sign-in provider did not complete the sign-in. Try again.');
  }
}
