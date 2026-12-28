import http from 'node:http';
import { createHash } from 'node:crypto';
import { Gateway } from '@researchbase/core/net/gateway';
import { MicrosoftSession, registrationProblem, SCOPE, signInToMicrosoft, type Kept, type SignInOptions, type Tokens } from './signIn';

// Signing in to a Microsoft account with a stand-in made from the documentation (TC-MS-03). No service was asked.
const CLIENT = '11111111-2222-3333-4444-555555555555';
const TENANT = '99999999-2222-3333-4444-555555555555';
const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const START = Date.parse('2026-12-19T10:00:00Z');

let asked: { url: string; form: URLSearchParams; headers: Record<string, string> }[];
let logged: string[];
let page: URL | null;
let claims: Record<string, unknown>;
let answer: (form: URLSearchParams) => Response | Promise<Response>;
let come: (page: URL) => Record<string, string>;
let challenge: string;

const idToken = (more: object = {}) => `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, tid: TENANT, aud: CLIENT, sub: 's', nonce: page?.searchParams.get('nonce'), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, preferred_username: 'ada@example.org', ...claims, ...more })}.${Buffer.from('signature').toString('base64url')}`;
const tokens = (more: object = {}) => Response.json({ token_type: 'Bearer', scope: 'Files.ReadWrite.AppFolder profile openid', expires_in: 3599, access_token: 'access-1', refresh_token: 'refresh-1', id_token: idToken(), ...more });
const no = (error: string, status = 400) => Response.json({ error, error_description: 'AADSTS00000: words of the service', error_codes: [0] }, { status });

const options = (more: Partial<SignInOptions> = {}): SignInOptions => ({
  registration: { clientId: CLIENT, tenant: 'common' },
  gateway: (routes) => new Gateway({
    routes, policy: () => null, personalPolicy: () => ({ routes: new Set(['identity'] as const) }), offline: () => false, log: (e) => logged.push(JSON.stringify(e)),
    fetch: async (url, init) => { const form = new URLSearchParams(new TextDecoder().decode(init.body)); asked.push({ url, form, headers: init.headers }); return answer(form); },
  }),
  // The browser, which comes back to the name the provider was given.
  openBrowser: async (url) => {
    page = new URL(url);
    challenge = page.searchParams.get('code_challenge')!;
    const back = new URL(page.searchParams.get('redirect_uri')!);
    for (const [k, v] of Object.entries({ state: page.searchParams.get('state')!, ...come(page) })) back.searchParams.set(k, v);
    setTimeout(() => http.get({ host: '127.0.0.1', port: back.port, path: back.pathname + back.search, headers: { host: back.host } }, (r) => r.resume()), 0);
    return true;
  },
  ...more,
});
beforeEach(() => { [asked, logged, page, claims, answer, come] = [[], [], null, {}, () => tokens(), () => ({ code: 'code-1' })]; });
const code = (c: string) => expect.objectContaining({ code: c });

describe('a sign-in', () => {
  it('goes through the browser with PKCE, asks for the application’s own folder only, and says who signed in', async () => {
    const t = await signInToMicrosoft(options({ now: () => START }));
    expect(t).toEqual({ accessToken: 'access-1', refreshToken: 'refresh-1', account: 'ada@example.org', expiresAt: START + 3_599_000 });
    expect(page!.origin + page!.pathname).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    expect(page!.searchParams.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+\/callback$/);
    expect(page!.searchParams.get('scope')).toBe(SCOPE);
    expect(asked.map((a) => a.url)).toEqual(['https://login.microsoftonline.com/common/oauth2/v2.0/token']);
    const f = asked[0]!.form;
    expect([f.get('client_id'), f.get('code'), f.get('redirect_uri')]).toEqual([CLIENT, 'code-1', page!.searchParams.get('redirect_uri')]);
    expect(createHash('sha256').update(f.get('code_verifier')!).digest('base64url')).toBe(challenge);
    expect(f.has('client_secret')).toBe(false);
    expect(logged.join()).not.toMatch(/code-1|access-1|refresh-1|ada@/);
  });

  it.each([
    ['of another application', { aud: 'other' }], ['from another place', { iss: 'https://login.example.net/x/v2.0' }], ['without an organisation', { tid: undefined }], ['for another sign-in', { nonce: 'other' }],
  ])('a token %s is refused', async (_n, c) => {
    claims = c;
    await expect(signInToMicrosoft(options())).rejects.toEqual(code('refused'));
  });

  it('where one organisation is named, a token of another is refused, also when it renews', async () => {
    const registration = { clientId: CLIENT, tenant: '88888888-2222-3333-4444-555555555555' };
    await expect(signInToMicrosoft(options({ registration }))).rejects.toEqual(code('refused'));
    expect(await signInToMicrosoft(options({ registration: { clientId: CLIENT, tenant: TENANT.toUpperCase() } }))).toMatchObject({ account: 'ada@example.org' });
  });

  it('says in plain words why it did not happen', async () => {
    come = () => ({ error: 'access_denied', error_description: 'words' });
    await expect(signInToMicrosoft(options())).rejects.toEqual(code('cancelled'));
    come = () => ({ error: 'consent_required' });
    await expect(signInToMicrosoft(options())).rejects.toEqual(code('approval'));
    come = () => ({ error: 'server_error' });
    await expect(signInToMicrosoft(options())).rejects.toEqual(code('refused'));
    expect(asked).toEqual([]);
    come = () => ({ code: 'c' });
    for (const [r, why] of [[() => no('consent_required'), 'approval'], [() => no('invalid_grant'), 'refused'], [() => no('temporarily_unavailable', 503), 'unreachable'], [() => no('slow_down', 429), 'unreachable'], [() => tokens({ scope: 'openid profile' }), 'approval'],
      [() => tokens({ refresh_token: undefined }), 'refused'], [() => tokens({ id_token: undefined }), 'refused'], [() => new Response('<html>'), 'refused'], [() => { throw new TypeError('no network'); }, 'unreachable'],
      [() => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.net/' } }), 'unreachable']] as const) {
      answer = r;
      const e = await signInToMicrosoft(options()).then(() => null, (x: Error) => x);
      expect(e, String(r)).toEqual(code(why));
      expect(e!.message).not.toMatch(/AADSTS|words of/);
    }
  });

  it('can be declined, stopped, or left until its time is over', async () => {
    await expect(signInToMicrosoft(options({ openBrowser: async () => false }))).rejects.toEqual(code('cancelled'));
    const stop = new AbortController();
    await expect(signInToMicrosoft(options({ openBrowser: async () => { setTimeout(() => stop.abort(), 5); return true; } }), stop.signal)).rejects.toEqual(code('cancelled'));
    await expect(signInToMicrosoft(options({ openBrowser: async () => true }), undefined, 20)).rejects.toEqual(code('timeout'));
  });

  it('without a registration nothing is opened and nothing is asked', async () => {
    const openBrowser = vi.fn(async () => true);
    for (const registration of [{ clientId: '', tenant: 'common' }, { clientId: 'x', tenant: 'common' }, { clientId: CLIENT, tenant: '../evil' }]) {
      await expect(signInToMicrosoft(options({ registration, openBrowser }))).rejects.toEqual(code('not-set-up'));
    }
    expect([openBrowser.mock.calls.length, asked.length]).toEqual([0, 0]);
    expect([{ clientId: CLIENT, tenant: TENANT }, { clientId: CLIENT, tenant: 'consumers' }].map(registrationProblem)).toEqual([null, null]);
  });
});

describe('what is kept of a sign-in', () => {
  let kept: Kept | null;
  let clock: number;
  const store = { get: async () => kept, set: async (v: Kept | null) => { kept = v; } };
  const session = () => new MicrosoftSession(() => options({ now: () => clock }), store);
  const first: Tokens = { accessToken: 'access-0', refreshToken: 'refresh-0', account: 'ada@example.org', expiresAt: START + 3_600_000 };
  beforeEach(() => { [kept, clock] = [null, START]; });

  it('a token is used while it lasts; then one renewal serves all who ask, and the new refresh token replaces the old', async () => {
    const s = session();
    expect(await s.token(null)).toBeNull();
    await s.signedIn(first);
    expect([await s.token(null), asked.length]).toEqual(['access-0', 0]);
    clock += 3_500_000;
    answer = () => tokens({ id_token: undefined });
    expect(await Promise.all([s.token(null), s.token(null), s.token(null)])).toEqual(['access-1', 'access-1', 'access-1']);
    expect(asked.map((a) => [a.form.get('grant_type'), a.form.get('refresh_token')])).toEqual([['refresh_token', 'refresh-0']]);
    expect(kept).toEqual({ refreshToken: 'refresh-1', account: 'ada@example.org' });
    // One that was refused is not given again.
    answer = () => tokens({ id_token: undefined, access_token: 'access-2', refresh_token: undefined });
    expect(await s.token('access-1')).toBe('access-2');
    expect(kept).toMatchObject({ refreshToken: 'refresh-1' });
    // After a restart it comes from what was kept.
    expect(await session().token(null)).toBe('access-2');
  });

  it('when it has ended the person signs in again; a service in trouble ends nothing', async () => {
    const s = session();
    await s.signedIn({ ...first, expiresAt: 0 });
    answer = () => no('temporarily_unavailable', 503);
    await expect(s.token(null)).rejects.toEqual(code('unreachable'));
    answer = () => no('invalid_grant');
    expect(await s.token(null)).toBeNull();
    expect(kept).toMatchObject({ account: 'ada@example.org' });
  });

  it('signed out while a renewal is asked, its answer is nobody’s', async () => {
    const s = session();
    await s.signedIn({ ...first, expiresAt: 0 });
    let go = () => {};
    answer = () => new Promise((ok) => { go = () => ok(tokens({ id_token: undefined })); });
    const t = s.token(null);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await s.signOut();
    go();
    expect([await t, kept, await s.token(null)]).toEqual([null, null, null]);
  });

  it('signed out between a renewal’s look at what is kept and its writing, nothing is kept (review M44-09)', async () => {
    let hold: Promise<void> | null = null;
    let looked = 0;
    const slow = { get: async () => { const v = kept; looked += 1; if (looked === 2) await hold; return v; }, set: store.set };
    const s = new MicrosoftSession(() => options({ now: () => clock }), slow);
    await s.signedIn({ ...first, expiresAt: 0 });
    let go = () => {};
    hold = new Promise((ok) => { go = ok; });
    answer = () => tokens({ id_token: undefined });
    const t = s.token(null);
    await vi.waitFor(() => expect(looked).toBe(2));
    const out = s.signOut();
    go();
    await Promise.all([t, out]);
    expect([kept, await s.token(null)]).toEqual([null, null]);
  });
});
