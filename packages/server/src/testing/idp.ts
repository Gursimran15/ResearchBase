import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import Provider from 'oidc-provider';
import { listenOnLoopback } from '../../../core/src/net/loopback';

/**
 * A real OpenID provider on this computer for tests (docs/V02_PLAN.md): oidc-provider, a certified implementation,
 * with synthetic identities and its development sign-in form. Tests and the two-client runs drive the actual
 * authorization-code flow with PKCE against it; nothing about sign-in is simulated in the product path.
 */
export const DESKTOP_CLIENT_ID = 'researchbase-desktop';

/** Synthetic identities (no real people). */
export const TEST_IDENTITIES = {
  ada: { email: 'ada@example.org', name: 'Ada Test' },
  ben: { email: 'ben@example.org', name: 'Ben Test' },
  cyd: { email: 'cyd@example.org', name: 'Cyd Test' },
} as const;
export type TestIdentity = keyof typeof TEST_IDENTITIES;

export interface TestIdp {
  issuer: string;
  /** Runs the code flow with PKCE as `who`, as a browser would; returns the token response's ID token. */
  signIn(who: TestIdentity | string, opts?: { nonce?: string; clientId?: string }): Promise<{ idToken: string; nonce: string }>;
  /** Opens an authorization request as `who`'s browser would; returns the address the provider sends the browser back to. */
  browse(url: string, who: TestIdentity | string): Promise<string>;
  close(): Promise<void>;
}

const b64url = (b: Buffer) => b.toString('base64url');

export async function startTestIdp(opts: { clients?: string[] } = {}): Promise<TestIdp> {
  const server = http.createServer();
  await listenOnLoopback(server);
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const accounts: Record<string, { email: string; name: string }> = { ...TEST_IDENTITIES };
  const provider = new Provider(issuer, {
    clients: (opts.clients ?? [DESKTOP_CLIENT_ID]).map((client_id) => ({
      client_id,
      application_type: 'native',
      token_endpoint_auth_method: 'none',
      redirect_uris: ['http://127.0.0.1/callback'],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      // Every ID token says when the person was authenticated, as max_age=0 makes a provider do (review M15-03).
      require_auth_time: true,
    })),
    claims: { openid: ['sub'], email: ['email', 'email_verified'], profile: ['name'] },
    findAccount: async (_ctx: unknown, id: string) =>
      accounts[id]
        ? { accountId: id, claims: async () => ({ sub: id, email: accounts[id]!.email, email_verified: true, name: accounts[id]!.name }) }
        : undefined,
    pkce: { required: () => true },
    // Scope claims in the ID token itself, as the server reads them from there (many providers do this by default).
    conformIdTokenClaims: false,
    cookies: { keys: [b64url(randomBytes(32))] },
    features: { devInteractions: { enabled: true } },
  });
  server.on('request', provider.callback());

  async function signIn(who: string, o: { nonce?: string; clientId?: string } = {}) {
    const nonce = o.nonce ?? b64url(randomBytes(16));
    const verifier = b64url(randomBytes(32));
    const redirect = 'http://127.0.0.1:53682/callback';
    const auth = new URL('/auth', issuer);
    const clientId = o.clientId ?? DESKTOP_CLIENT_ID;
    auth.search = new URLSearchParams({
      client_id: clientId, response_type: 'code', scope: 'openid email profile', redirect_uri: redirect,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', nonce, state: b64url(randomBytes(8)),
    }).toString();
    const back = new URL(await browse(auth.toString(), who));
    const code = back.searchParams.get('code');
    if (!code) throw new Error(`Sign-in refused: ${back.searchParams.get('error') ?? 'no code'}`);
    const token = await fetch(new URL('/token', issuer), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier, client_id: clientId }),
    });
    const json = (await token.json()) as { id_token?: string; error?: string };
    if (!json.id_token) throw new Error(`Token request failed: ${json.error ?? token.status}`);
    return { idToken: json.id_token, nonce };
  }

  async function browse(start: string, who: string): Promise<string> {
    const redirect = new URL(start).searchParams.get('redirect_uri')!;
    const jar = new Map<string, string>();
    const keep = (res: Response) => {
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(';');
        const i = pair!.indexOf('=');
        jar.set(pair!.slice(0, i), pair!.slice(i + 1));
      }
    };
    const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let url = start;
    let body: URLSearchParams | null = null;
    for (let i = 0; i < 12; i++) {
      const res = await fetch(url, { method: body ? 'POST' : 'GET', body, headers: { cookie: cookie(), ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, redirect: 'manual' });
      keep(res);
      body = null;
      const location = res.headers.get('location');
      if (location?.startsWith(`${redirect}?`)) return location;
      if (location) {
        url = new URL(location, issuer).toString();
        continue;
      }
      // An interaction page: answer the prompt it shows, as the person would.
      const html = await res.text();
      const prompt = /name="prompt" value="(\w+)"/.exec(html)?.[1];
      if (!prompt) throw new Error(`Unexpected page from the identity provider (${res.status}).`);
      body = new URLSearchParams(prompt === 'login' ? { prompt, login: who, password: 'unused' } : { prompt });
      url = new URL(/action="([^"]+)"/.exec(html)![1]!, issuer).toString();
    }
    throw new Error('Too many steps in the sign-in flow.');
  }

  return {
    issuer,
    signIn,
    browse,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
