import { createRemoteJWKSet, decodeJwt, jwtVerify } from 'jose';

/**
 * Verifying the ID token a desktop obtained from the group's OpenID provider (D-41, docs/V02_PLAN.md). The desktop
 * runs the authorization-code flow with PKCE in the system browser; the server trusts only configured issuers and
 * checks the issuer, audience, signature, age and nonce of the token with `jose`. No custom protocol.
 */
export interface TrustedIssuer {
  /** Exactly as the provider states it in its discovery document and tokens. */
  issuer: string;
  /** The desktop application's client identifier at that provider. */
  clientId: string;
}

export interface VerifiedIdentity {
  issuer: string;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  nonce: string;
  /** Seconds since the epoch. */
  expiresAt: number;
  /**
   * When the provider last authenticated the person (`auth_time`, seconds since the epoch), or null when the token
   * does not say. A single sign-on answers with the time of the earlier authentication (review M15-03).
   */
  authTime: number | null;
}

/** A sign-in that could not be verified. `reason` is for the audit log only; the client gets a generic message. */
export class IdentityError extends Error {
  constructor(readonly reason: string) {
    super('Sign-in could not be verified.');
  }
}

/**
 * The provider could not be asked (its discovery or keys unreachable, too slow or too large): not a bad token, so the
 * client is told to try again later rather than to sign in again (review M14-03).
 */
export class ProviderUnavailableError extends IdentityError {}

export interface IdentityVerifier {
  readonly issuers: readonly TrustedIssuer[];
  verify(idToken: string, nowMs: number): Promise<VerifiedIdentity>;
}

/** The most an ID token may be old when presented, and the clock difference tolerated. */
export const ID_TOKEN_MAX_AGE_S = 15 * 60;
export const CLOCK_TOLERANCE_S = 60;
const ALGORITHMS = ['RS256', 'PS256', 'ES256', 'EdDSA'];

/** The longest the provider's discovery document may take and be; how long it is believed before it is read again. */
export const DISCOVERY_TIMEOUT_MS = 10_000;
export const DISCOVERY_MAX_BYTES = 64 * 1024;
export const DISCOVERY_TTL_MS = 60 * 60 * 1000;
/** The longest a request for the provider's keys may take. */
export const JWKS_TIMEOUT_MS = 5_000;

function loopback(url: URL): boolean {
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]');
}

/**
 * Why an issuer cannot be trusted as configured, or null. Discovery is fetched from the issuer, so a plain-HTTP issuer
 * would let anyone on the path name their own keys (review M14-03): HTTPS only, except a provider on this computer.
 */
export function issuerProblem(issuer: string): string | null {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    return 'The sign-in provider’s issuer is not a URL.';
  }
  if (url.protocol !== 'https:' && !loopback(url)) return 'The sign-in provider’s issuer must use https: (or http: on this computer only).';
  if (url.search || url.hash || url.username || url.password) return 'The sign-in provider’s issuer must not carry a query, a fragment or credentials.';
  return null;
}

/** The discovery document, read within its time and size limits. */
async function discover(issuer: string, timeoutMs: number): Promise<{ issuer?: unknown; jwks_uri?: unknown }> {
  let res: Response;
  try {
    // Not followed: an answer that sends elsewhere is refused below. Workers knows no `redirect: 'error'`.
    res = await fetch(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new ProviderUnavailableError(`provider-unreachable:${(e as Error).name === 'TimeoutError' ? 'timeout' : 'network'}`);
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new ProviderUnavailableError(`provider-unreachable:discovery-${res.status}`);
  }
  if (Number(res.headers.get('content-length') ?? 0) > DISCOVERY_MAX_BYTES) {
    await res.body?.cancel();
    throw new ProviderUnavailableError('provider-unreachable:discovery-too-large');
  }
  const reader = res.body?.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const r = await reader!.read();
      if (r.done) break;
      size += r.value.byteLength;
      if (size > DISCOVERY_MAX_BYTES) {
        await reader!.cancel();
        throw new ProviderUnavailableError('provider-unreachable:discovery-too-large');
      }
      parts.push(r.value);
    }
  } catch (e) {
    if (e instanceof IdentityError) throw e;
    throw new ProviderUnavailableError('provider-unreachable:timeout');
  }
  try {
    // TextDecoder, not Buffer: this file runs on hosted runtimes without Node's globals (review M15-04).
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const text = parts.map((p) => decoder.decode(p, { stream: true })).join('') + decoder.decode();
    return JSON.parse(text) as { issuer?: unknown; jwks_uri?: unknown };
  } catch {
    throw new ProviderUnavailableError('provider-unreachable:discovery-not-json');
  }
}

export function oidcVerifier(issuers: readonly TrustedIssuer[], opts: { nowMs?: () => number; discoveryTimeoutMs?: number } = {}): IdentityVerifier {
  for (const t of issuers) {
    const problem = issuerProblem(t.issuer);
    if (problem) throw new Error(problem);
    if (!t.clientId.trim()) throw new Error('The desktop application’s client identifier at the sign-in provider is empty.');
  }
  const clock = opts.nowMs ?? Date.now;
  const keySets = new Map<string, { at: number; keys: ReturnType<typeof createRemoteJWKSet> }>();

  /**
   * Kept once it is read, never while it is being read: on a hosted server a request that is given up takes what it was
   * waiting for with it, and whoever shared the wait would wait for ever (ADR 0038).
   */
  async function keySet(issuer: string) {
    const found = keySets.get(issuer);
    // Read again after DISCOVERY_TTL_MS, so a provider that moves its keys is followed without a restart.
    if (found && clock() - found.at < DISCOVERY_TTL_MS) return found.keys;
    const at = clock();
    const doc = await discover(issuer, opts.discoveryTimeoutMs ?? DISCOVERY_TIMEOUT_MS);
    if (doc.issuer !== issuer || typeof doc.jwks_uri !== 'string') throw new IdentityError('discovery-mismatch');
    let jwks: URL;
    try {
      jwks = new URL(doc.jwks_uri);
    } catch {
      throw new IdentityError('discovery-mismatch');
    }
    // Keys only over TLS, except a provider on this computer (tests and local use).
    if (jwks.protocol !== 'https:' && !(loopback(jwks) && loopback(new URL(issuer)))) throw new IdentityError('jwks-insecure');
    const keys = createRemoteJWKSet(jwks, { timeoutDuration: JWKS_TIMEOUT_MS });
    keySets.set(issuer, { at, keys });
    return keys;
  }

  return {
    issuers,
    async verify(idToken, nowMs) {
      let iss: unknown;
      try {
        iss = decodeJwt(idToken).iss;
      } catch {
        throw new IdentityError('malformed');
      }
      const trusted = issuers.find((t) => t.issuer === iss);
      if (!trusted) throw new IdentityError('untrusted-issuer');
      let payload;
      try {
        ({ payload } = await jwtVerify(idToken, await keySet(trusted.issuer), {
          issuer: trusted.issuer,
          audience: trusted.clientId,
          algorithms: ALGORITHMS,
          maxTokenAge: ID_TOKEN_MAX_AGE_S,
          clockTolerance: CLOCK_TOLERANCE_S,
          requiredClaims: ['sub', 'iat', 'exp', 'nonce'],
          currentDate: new Date(nowMs),
        }));
      } catch (e) {
        if (e instanceof IdentityError) throw e;
        const code = (e as { code?: string }).code;
        // The keys could not be fetched: the provider, not the token (review M14-03). jose reports a timeout by its
        // code; a refused connection or a failed HTTP answer reaches here as a plain error or a generic JOSE error.
        if (code === 'ERR_JWKS_TIMEOUT') throw new ProviderUnavailableError('provider-unreachable:jwks-timeout');
        if (!code || code === 'ERR_JOSE_GENERIC') throw new ProviderUnavailableError('provider-unreachable:jwks');
        throw new IdentityError(`invalid:${code}`);
      }
      // The token must have been issued to this application: `azp`, when present, names it (OIDC Core 3.1.3.7), and
      // with several audiences it must be present (review M14-07).
      if (payload.azp !== undefined && payload.azp !== trusted.clientId) throw new IdentityError('azp');
      if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp === undefined) throw new IdentityError('azp');
      if (typeof payload.sub !== 'string' || !payload.sub || typeof payload.nonce !== 'string') throw new IdentityError('claims');
      const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
      return {
        issuer: trusted.issuer,
        subject: payload.sub,
        email: text(payload.email, 254)?.toLowerCase() ?? null,
        emailVerified: payload.email_verified === true,
        name: text(payload.name, 120),
        authTime: typeof payload.auth_time === 'number' && Number.isFinite(payload.auth_time) ? Math.floor(payload.auth_time) : null,
        nonce: payload.nonce,
        expiresAt: payload.exp!,
      };
    },
  };
}
