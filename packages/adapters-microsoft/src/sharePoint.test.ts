import { createHash, constants, verify } from 'node:crypto';
import { Gateway } from '@researchbase/core/net/gateway';
import { appRegistrationProblem, AppSession, type AppCredential } from './appSignIn';
import { sharePoint } from './sharePoint';
import { FakeGraph, said, selfSigned, someBytes } from './testing';

// A SharePoint library as a place for a server's files, and the application's own sign-in (TC-MS-03), with a stand-in made
// from the documentation. No service was asked.
const CLIENT = '11111111-2222-3333-4444-555555555555';
const TENANT = '99999999-2222-3333-4444-555555555555';
const SECRET = 'the-secret-of-the-application';
let fake: FakeGraph;
beforeEach(() => { fake = new FakeGraph(); });

const gateway = () => (routes: ConstructorParameters<typeof Gateway>[0]['routes']) => new Gateway({
  routes, fetch: fake.service, policy: () => null, personalPolicy: () => ({ routes: new Set(['storage', 'identity'] as const) }), offline: () => false, log: (e) => fake.logged.push(JSON.stringify(e)),
});
const place = (drive = fake.drive) => sharePoint({ registration: { tenant: TENANT, clientId: CLIENT }, credential: () => ({ secret: SECRET }), drive, gateway: gateway(), links: fake.options().links, sleep: async (ms) => { fake.waited.push(ms); } });
const code = (c: string) => expect.objectContaining({ code: c });

describe('a library as a place for objects', () => {
  it('keeps objects in folders and in none, lists, gives back and removes them', async () => {
    const p = place();
    const bytes = someBytes(11_000_000);
    await p.put('u.one', 'aa.rbo', bytes);
    await p.put('u.one', 'bb.rbo', someBytes(10));
    await p.put(null, 'cc.rbo', someBytes(20));
    expect(await p.list(null)).toEqual({ files: ['cc.rbo'], folders: ['u.one'] });
    expect(await p.list('u.one')).toEqual({ files: ['aa.rbo', 'bb.rbo'], folders: [] });
    expect(await p.list('u.two')).toEqual({ files: [], folders: [] });
    expect(Buffer.compare((await p.get('u.one', 'aa.rbo'))!, bytes)).toBe(0);
    expect(await p.get(null, 'cc.rbo')).toEqual(someBytes(20));
    expect([await p.get(null, 'aa.rbo'), await p.get('u.one', 'none'), await p.get('u.two', 'aa.rbo')]).toEqual([null, null, null]);
    await p.remove('u.one', 'aa.rbo');
    await p.remove('u.one', 'aa.rbo');
    expect(await p.list('u.one')).toEqual({ files: ['bb.rbo'], folders: [] });
    // A folder is made once, and everything asked of Graph is about this library.
    expect(fake.asked.filter((a) => a.method === 'POST' && a.url.endsWith('/root/children'))).toHaveLength(1);
    const paths = fake.asked.filter((a) => a.url.startsWith('https://graph')).map((a) => decodeURIComponent(new URL(a.url).pathname));
    expect(paths.every((x) => x.startsWith(`/v1.0/drives/${fake.drive}/`))).toBe(true);
  });

  it('an object is missing only where the library itself answers (review M44-05)', async () => {
    const p = place();
    await p.put('u.one', 'aa', someBytes(5));
    const other = place('b!deleted');
    for (const ask of [() => other.get('u.one', 'aa'), () => other.get(null, 'aa'), () => other.remove('u.one', 'aa'), () => other.list('u.one'), () => other.list(null)]) await expect(ask()).rejects.toEqual(code('not-allowed'));
    // Asked of the library once, not for each object.
    const root = () => fake.asked.filter((a) => a.url.endsWith('/root?$select=id')).length;
    const n = root();
    expect([await p.get('u.one', 'bb'), await p.get('u.one', 'cc'), root() - n]).toEqual([null, null, 1]);
  });

  it('a member does not wait longer than the limit for an operation (review M44-07)', async () => {
    const p = sharePoint({ registration: { tenant: TENANT, clientId: CLIENT }, credential: () => ({ secret: SECRET }), drive: fake.drive, gateway: gateway(), links: fake.options().links, sleep: async (ms) => { fake.waited.push(ms); }, limitMs: 300 });
    await p.put(null, 'aa', someBytes(5));
    fake.before = async (a) => { if (a.url.includes('download.example')) await new Promise((ok) => { setTimeout(ok, 2_000); }); return null; };
    const from = Date.now();
    await expect(p.get(null, 'aa')).rejects.toEqual(code('busy'));
    expect(Date.now() - from).toBeLessThan(1_800);
    fake.before = () => said(429, 'activityLimitReached', { 'retry-after': '60' });
    await expect(p.get(null, 'aa')).rejects.toEqual(code('busy'));
    expect(fake.waited).toEqual([]);
  });

  it('lists more than one page', async () => {
    fake.page = 2;
    for (const n of ['a1', 'a2', 'a3', 'a4', 'a5']) fake.put(n, someBytes(3));
    for (const n of ['f.a', 'f.b']) fake.folders.add(n);
    expect(await place().list(null)).toEqual({ files: ['a1', 'a2', 'a3', 'a4', 'a5'], folders: ['f.a', 'f.b'] });
  });

  it('replaces nothing, and makes a folder again that was taken away', async () => {
    const p = place();
    await p.put('u.one', 'aa', someBytes(10));
    await expect(p.put('u.one', 'aa', someBytes(11))).rejects.toEqual(code('exists'));
    expect(await p.get('u.one', 'aa')).toEqual(someBytes(10));
    // Another server process made it first.
    expect(await place().put('u.one', 'bb', someBytes(5)).then(() => p.get('u.one', 'bb'))).toEqual(someBytes(5));
    fake.folders.delete('u.one');
    await p.put('u.one', 'cc', someBytes(7));
    expect(await p.get('u.one', 'cc')).toEqual(someBytes(7));
    // Without a folder that comes back it is given up, not tried for ever.
    fake.folders.delete('u.one');
    fake.before = (a) => (a.url.endsWith('createUploadSession') ? said(404, 'itemNotFound') : null);
    await expect(p.put('u.one', 'dd', someBytes(7))).rejects.toEqual(code('missing'));
  });

  it('tells what is wrong with the library, and takes only its identifier', async () => {
    await expect(place('b!another').list(null)).rejects.toThrow('This library does not exist, or the application was not given access to it. Check the identifier, or ask an administrator for access.');
    fake.before = () => said(403, 'accessDenied');
    await expect(place().list(null)).rejects.toEqual(code('not-allowed'));
    for (const drive of ['', '../me', 'https://example.org/x', 'a b']) expect(() => place(drive), drive).toThrow('not the identifier of a library');
    for (const n of ['../x', 'A', '.x', 'x.', 'a/b', '', 'x'.repeat(251)]) await expect(place().get(null, n), n).rejects.toThrow('not a name');
    expect(fake.logged.join()).not.toMatch(/token-1|the-secret|tempauth/);
  });

  it('waits when it is asked to, and says when there is no room', async () => {
    let n = 0;
    fake.before = (a) => (a.url.endsWith('createUploadSession') && n++ < 2 ? said(429, 'activityLimitReached', { 'retry-after': '7' }) : null);
    await place().put(null, 'aa', someBytes(5));
    expect(fake.waited).toEqual([7_000, 7_000]);
    fake.before = (a) => (a.method === 'PUT' ? said(507, 'quotaLimitReached') : null);
    await expect(place().put(null, 'bb', someBytes(5))).rejects.toEqual(code('full'));
    expect(await place().list(null)).toEqual({ files: ['aa'], folders: [] });
  });

  it('refuses a file larger than any it was given before a byte of it is fetched', async () => {
    const f = fake.put('aa', someBytes(5));
    Object.defineProperty(f, 'bytes', { value: { byteLength: 65 * 2 ** 20 } });
    await expect(place().get(null, 'aa')).rejects.toEqual(code('not-understood'));
    expect(fake.asked.filter((a) => a.url.includes('download.example'))).toEqual([]);
  });
});

describe('the application’s own sign-in', () => {
  const START = Date.parse('2026-12-19T10:00:00Z');
  const session = (credential: () => AppCredential, now = () => START) => new AppSession({ registration: { tenant: TENANT, clientId: CLIENT }, credential, gateway: gateway(), now });

  it('with a secret: one token for many requests, a new one before it ends or when it was refused, and the secret as it is then', async () => {
    let [secret, at, asked] = [SECRET, START, 0];
    fake.tokenAnswer = () => Response.json({ token_type: 'Bearer', access_token: `token-${++asked}`, expires_in: 3600 });
    const s = session(() => ({ secret }), () => at);
    expect(await Promise.all([s.token(null), s.token(null)])).toEqual(['token-1', 'token-1']);
    expect(Object.fromEntries(fake.signedIn!)).toEqual({ client_id: CLIENT, client_secret: SECRET, grant_type: 'client_credentials', scope: 'https://graph.microsoft.com/.default' });
    expect(await s.token('token-0')).toBe('token-1');
    secret = 'another';
    expect(await s.token('token-1')).toBe('token-2');
    expect(fake.signedIn!.get('client_secret')).toBe('another');
    at += 54 * 60_000;
    expect(await s.token(null)).toBe('token-2');
    at += 2 * 60_000;
    expect(await s.token(null)).toBe('token-3');
    expect(fake.logged.join()).not.toMatch(/token-\d|another|the-secret/);
  });

  it('with a certificate: an assertion as Microsoft documents it, signed by its key', async () => {
    const c = selfSigned();
    const s = session(() => ({ certificate: c.pem }));
    expect(await s.token(null)).toBe('token-1');
    expect(fake.signedIn!.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
    expect(fake.signedIn!.has('client_secret')).toBe(false);
    const [head, body, signature] = fake.signedIn!.get('client_assertion')!.split('.') as [string, string, string];
    const part = (x: string) => JSON.parse(Buffer.from(x, 'base64url').toString()) as Record<string, unknown>;
    expect(part(head)).toEqual({ alg: 'PS256', typ: 'JWT', 'x5t#S256': createHash('sha256').update(c.der).digest('base64url') });
    const p = part(body);
    expect(p).toMatchObject({ aud: `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`, iss: CLIENT, sub: CLIENT, jti: expect.any(String) });
    expect([(p.exp as number) - (p.nbf as number), p.iat]).toEqual([300, p.nbf]);
    expect(verify('sha256', Buffer.from(`${head}.${body}`), { key: c.publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(signature, 'base64url'))).toBe(true);
  });

  it('says what is wrong before anything is asked, and without words of the service afterwards', async () => {
    const [a, b] = [selfSigned(), selfSigned()];
    for (const certificate of ['', a.certificatePem, a.privatePem, a.privatePem + b.certificatePem]) await expect(session(() => ({ certificate })).token(null)).rejects.toThrow('Choose a certificate file that holds');
    await expect(session(() => ({ secret: '' })).token(null)).rejects.toEqual(code('not-set-up'));
    expect(fake.signedIn).toBeNull();
    expect(appRegistrationProblem({ tenant: 'common', clientId: CLIENT })).toContain('signs in to one organisation');
    expect(appRegistrationProblem({ tenant: TENANT, clientId: 'x' })).toContain('not an application identifier');
    expect(appRegistrationProblem({ tenant: TENANT, clientId: CLIENT })).toBeNull();
    expect(() => new AppSession({ registration: { tenant: 'common', clientId: CLIENT }, credential: () => ({ secret: SECRET }), gateway: gateway() })).toThrow('signs in to one organisation');

    for (const error of ['invalid_client', 'unauthorized_client']) {
      fake.tokenAnswer = () => Response.json({ error, error_description: 'AADSTS7000222: words of the service' }, { status: 401 });
      const e = await session(() => ({ secret: SECRET })).token(null).catch((x: Error) => x) as Error;
      expect(e).toEqual(code('refused'));
      expect(e.message).not.toContain('AADSTS');
    }
    fake.tokenAnswer = () => new Response('busy', { status: 503 });
    await expect(session(() => ({ secret: SECRET })).token(null)).rejects.toEqual(code('unreachable'));
    // A failure is not kept.
    const s = session(() => ({ secret: SECRET }));
    await expect(s.token(null)).rejects.toEqual(code('unreachable'));
    fake.tokenAnswer = () => Response.json({ token_type: 'Bearer', access_token: 'token-9', expires_in: 60 });
    expect(await s.token(null)).toBe('token-9');
  });
});
