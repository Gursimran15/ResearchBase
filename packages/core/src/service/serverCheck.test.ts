import { Gateway, failedBecause, type FetchLike } from '../net/gateway';
import { checkServer, signInProviders, type GatewayFor } from './signIn';

// Checking a group server's address while setting one up (step 9 of the Run 3 plan, D-114): each fault is said with
// what to do about it. The answers come from a stand-in; the server's own are in packages/server (trial.test.ts).

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const gatewayWith = (fetch: FetchLike): GatewayFor => (routes) => new Gateway({
  routes, fetch, policy: () => null, personalPolicy: () => ({ routes: new Set(['sync'] as const) }), offline: () => false, log: () => undefined, now: () => new Date().toISOString(),
});
const failing = (code: string, message = 'fetch failed') => async () => { throw Object.assign(new TypeError(message), { cause: Object.assign(new Error('x'), { code }) }); };
const check = (origin: string, fetch: FetchLike) => checkServer({ origin, gateway: gatewayWith(fetch) });

describe('checking the address of a group server (D-114)', () => {
  it('finds a server with a sign-in, and one without', async () => {
    const asked: string[] = [];
    const server = (signIn: boolean): FetchLike => async (url) => {
      asked.push(url);
      if (url.endsWith('/v1/health')) return json(200, { ok: true, api: 1, schema: 9 });
      return signIn ? json(200, { providers: [{ issuer: 'https://id.example.org', clientId: 'rb' }] }) : json(503, { code: 'sign-in-not-configured', message: 'This server has no sign-in provider set up.' });
    };
    expect(await check('https://rb.example.org', server(true))).toEqual({ origin: 'https://rb.example.org', signIn: true });
    expect(await check('https://rb.example.org', server(false))).toEqual({ origin: 'https://rb.example.org', signIn: false });
    // Only these two questions, nothing about anybody.
    expect(new Set(asked)).toEqual(new Set(['https://rb.example.org/v1/health', 'https://rb.example.org/v1/identity/providers']));
  });

  it('names the remedy for a certificate, a name, a refused connection and a server that is not running', async () => {
    await expect(check('https://rb.example.org', failing('ERR_TLS_CERT_ALTNAME_INVALID'))).rejects.toThrow(/certificate of rb\.example\.org is not accepted.*Caddy gets a valid one by itself/);
    await expect(check('https://rb.example.org', failing('DEPTH_ZERO_SELF_SIGNED_CERT'))).rejects.toThrow('A certificate made by hand is not accepted.');
    await expect(check('https://rb.example.org:8787', failing('ERR_SSL_WRONG_VERSION_NUMBER'))).rejects.toThrow(/answers, but not over https: this port does not speak it/);
    await expect(check('https://127.0.0.1:8787', failing('ERR_SSL_WRONG_VERSION_NUMBER'))).rejects.toThrow(/Give the address with http:\/\/ on the server’s own computer/);
    await expect(check('https://rb.example.org', failing('ENOTFOUND'))).rejects.toThrow('No computer is known by the name rb.example.org. Check the spelling');
    await expect(check('https://rb.example.org', failing('ECONNREFUSED'))).rejects.toThrow('rb.example.org refuses the connection. Check that the web server in front of the group server runs');
    await expect(check('http://127.0.0.1:8787', failing('ECONNREFUSED'))).rejects.toThrow('Nothing answers at http://127.0.0.1:8787. Start the server with the command shown');
    await expect(check('https://rb.example.org', failing('ECONNRESET'))).rejects.toThrow('rb.example.org could not be reached. Check the address');
  });

  it('tells a web server whose group server is down, and a program that is not a group server', async () => {
    await expect(check('https://rb.example.org', async () => new Response('Bad gateway', { status: 502 }))).rejects.toThrow('The web server at rb.example.org answers, but the group server behind it does not.');
    await expect(check('http://127.0.0.1:8787', async () => new Response('<html>hello</html>', { status: 200, headers: { 'content-type': 'text/html' } }))).rejects.toThrow('Something answers at http://127.0.0.1:8787, but not a ResearchBase group server.');
    await expect(check('http://127.0.0.1:8787', async () => json(200, { ok: true }))).rejects.toThrow('not a ResearchBase group server');
  });

  it('reads only the kind of a failure from the system, nothing of its text', () => {
    expect(failedBecause(Object.assign(new TypeError('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } }))).toBe('certificate');
    expect(failedBecause(new Error('net::ERR_CERT_AUTHORITY_INVALID'))).toBe('certificate');
    // https asked of a port that speaks http (review M53-B-09).
    expect(failedBecause(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ERR_SSL_WRONG_VERSION_NUMBER' } }))).toBe('not-https');
    expect(failedBecause(Object.assign(new TypeError('fetch failed'), { cause: { code: 'EPROTO', message: 'error:0A00010B:SSL routines::wrong version number' } }))).toBe('not-https');
    expect(failedBecause(Object.assign(new TypeError('fetch failed'), { cause: { code: 'EAI_AGAIN' } }))).toBe('unknown-name');
    expect(failedBecause(new TypeError('fetch failed'))).toBeUndefined();
    expect(failedBecause(null)).toBeUndefined();
  });

  it('a server at a name of this computer that asks DNS may not name a provider over plain http (review M55-03)', async () => {
    const naming = (issuer: string): FetchLike => async () => json(200, { providers: [{ issuer, clientId: 'rb' }] });
    for (const origin of ['https://x.localhost', 'https://0.0.0.0']) {
      await expect(signInProviders({ origin, gateway: gatewayWith(naming('http://127.0.0.1:9000')) }), origin).rejects.toMatchObject({ code: 'provider' });
    }
    expect(await signInProviders({ origin: 'http://127.0.0.1:8787', gateway: gatewayWith(naming('http://127.0.0.1:9000')) })).toEqual([{ issuer: 'http://127.0.0.1:9000', clientId: 'rb' }]);
  });
});
