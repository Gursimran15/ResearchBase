import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { startTrial, TRIAL_CLIENT_ID, type Trial } from './trial';

// The group server to try on one computer (step 9 of the Run 3 plan, D-114): its sign-in, driven over HTTP by a client that keeps cookies; the window test signs in with Microsoft Edge (review M53-B-01).

const b64url = (b: Buffer) => b.toString('base64url');
// Ports that fetch refuses to reach (the Fetch standard's "bad port" list). Where the system hands out ports from 1024
// up, a free port can be one of them, and the test then failed with "bad port" (2026-12-28).
const BAD_PORTS = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
const onePort = () => new Promise<number>((ok) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => ok(port)); });
});
const freePort = async (): Promise<number> => {
  for (;;) { const port = await onePort(); if (!BAD_PORTS.has(port)) return port; }
};

let dirs: string[] = [];
let trials: Trial[] = [];
afterEach(async () => {
  for (const t of trials) await t.stop();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
  [dirs, trials] = [[], []];
});
const start = async (env: NodeJS.ProcessEnv = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-trial-'));
  dirs.push(dir);
  const t = await startTrial(dir, { RB_SERVER_PORT: String(await freePort()), RB_TRIAL_SIGN_IN_PORT: String(await freePort()), ...env });
  trials.push(t);
  return t;
};

/** A client in place of a browser at the sign-in, which applies no page rules: follows redirects, keeps cookies, answers the code page with the codes given in turn. */
async function browse(t: Trial, codes: string[], jar = new Map<string, string>()): Promise<{ back: URL | null; pages: string[] }> {
  const verifier = b64url(randomBytes(32));
  const auth = new URL('/auth', t.issuer);
  auth.search = new URLSearchParams({
    client_id: TRIAL_CLIENT_ID, response_type: 'code', scope: 'openid email profile', redirect_uri: 'http://127.0.0.1:53682/callback',
    code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', nonce: 'n', state: 's',
  }).toString();
  const pages: string[] = [];
  let url = auth.toString();
  let body: URLSearchParams | null = null;
  for (let i = 0; i < 30; i++) {
    const res = await fetch(url, { method: body ? 'POST' : 'GET', body, redirect: 'manual', headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
    for (const c of res.headers.getSetCookie()) { const [pair] = c.split(';'); const k = pair!.indexOf('='); jar.set(pair!.slice(0, k), pair!.slice(k + 1)); }
    body = null;
    const location = res.headers.get('location');
    if (location?.startsWith('http://127.0.0.1:53682/callback')) return { back: new URL(location), pages };
    if (location) { url = new URL(location, t.issuer).toString(); continue; }
    const html = await res.text();
    pages.push(html);
    const action = /action="([^"]+)"/.exec(html)?.[1];
    const code = codes.shift();
    if (!action || code === undefined) return { back: null, pages };
    url = new URL(action, t.issuer).toString();
    body = new URLSearchParams({ code });
  }
  throw new Error('too many steps');
}

describe('a group server to try on one computer (D-114)', () => {
  it('starts the server and a sign-in on this computer, which lets in only who has the code from its window', async () => {
    const t = await start();
    expect(t.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(t.code).toMatch(/^\d{4}-\d{4}$/);
    const health = await (await fetch(`${t.origin}/v1/health`)).json() as { ok: boolean };
    expect(health.ok).toBe(true);
    expect(await (await fetch(`${t.origin}/v1/identity/providers`)).json()).toEqual({ providers: [{ issuer: t.issuer, clientId: TRIAL_CLIENT_ID }] });

    const { back, pages } = await browse(t, ['0000-0000', t.code.replace('-', ' ')]);
    expect(pages[0]).toContain('Enter the sign-in code that the trial server shows in its window.');
    expect(pages[1]).toContain('That is not the code shown in the trial server’s window.');
    expect(back?.searchParams.get('code')).toBeTruthy();
    expect(back?.searchParams.get('error')).toBeNull();
  });

  it('ends a sign-in after five wrong codes, and the code changes with each start', async () => {
    const t = await start();
    const wrong = t.code === '1111-1111' ? '2222-2222' : '1111-1111';
    const { back } = await browse(t, [wrong, wrong, wrong, wrong, wrong]);
    expect(back?.searchParams.get('error')).toBe('access_denied');
    expect(back?.searchParams.get('code')).toBeNull();
  });

  it('refuses settings meant for a server that others reach', async () => {
    for (const name of ['RB_SERVER_PUBLIC_ORIGIN', 'RB_SERVER_PROXY', 'RB_SERVER_OIDC_ISSUER', 'RB_SERVER_OIDC_CLIENT_ID', 'RB_WORKSPACE_CREATORS']) {
      await expect(startTrial(os.tmpdir(), { [name]: 'x' })).rejects.toThrow(`${name} is set, but a trial is for this computer only`);
    }
    await expect(startTrial('')).rejects.toThrow('Name a folder for the trial group');
    await expect(startTrial(os.tmpdir(), { RB_SERVER_PORT: 'x' })).rejects.toThrow('RB_SERVER_PORT must be a port number');
  });

  it('uses no setting of a real server that is set in the same window (review M53-B-08)', async () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-trial-ledger-'));
    dirs.push(elsewhere);
    const ledger = path.join(elsewhere, 'ledger.jsonl');
    const t = await start({ RB_SERVER_LEDGER: ledger, RB_SHAREPOINT_DRIVE: 'drive', RB_SERVER_PUBLIC_ORIGIN: '' });
    const { back } = await browse(t, [t.code]);
    expect(back?.searchParams.get('code')).toBeTruthy();
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it('asks for the code at every sign-in, also in a browser that signed in before (review M53-B-04)', async () => {
    const t = await start();
    const jar = new Map<string, string>();
    expect((await browse(t, [t.code], jar)).back?.searchParams.get('code')).toBeTruthy();
    expect(jar.size).toBeGreaterThan(0);
    const again = await browse(t, [], jar);
    expect(again.back).toBeNull();
    expect(again.pages[0]).toContain('Enter the sign-in code that the trial server shows in its window.');
  });

  it('stops after twenty wrong codes in all, then refuses the right one too', async () => {
    const t = await start();
    const wrong = t.code === '1111-1111' ? '2222-2222' : '1111-1111';
    for (let i = 0; i < 4; i++) expect((await browse(t, Array(5).fill(wrong))).back?.searchParams.get('error')).toBe('access_denied');
    const { back, pages } = await browse(t, [t.code]);
    expect(back).toBeNull();
    expect(pages.at(-1)).toContain('Too many wrong codes');
  });

  it('answers only at its own address, and keeps its pages out of frames and caches (reviews M53-B-01, M53-B-04)', async () => {
    const t = await start();
    const port = new URL(t.issuer).port;
    const other = await new Promise<number>((ok) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/.well-known/openid-configuration', headers: { host: `rebound.example:${port}` } }, (res) => { res.resume(); ok(res.statusCode!); });
      req.end();
    });
    expect(other).toBe(421);
    const auth = new URL('/auth', t.issuer);
    auth.search = new URLSearchParams({ client_id: TRIAL_CLIENT_ID, response_type: 'code', scope: 'openid', redirect_uri: 'http://127.0.0.1:53682/callback', code_challenge: 'c'.repeat(43), code_challenge_method: 'S256' }).toString();
    let res = await fetch(auth, { redirect: 'manual' });
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    res = await fetch(new URL(res.headers.get('location')!, t.issuer), { headers: { cookie } });
    const policy = res.headers.get('content-security-policy')!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    // The way back after the code ends at ResearchBase on another port: a rule for forms would stop it in the browser.
    expect(policy).not.toContain('form-action');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const ended = await fetch(new URL('/auth?client_id=nobody', t.issuer));
    expect(ended.headers.get('cache-control')).toBe('no-store');
    expect(ended.headers.get('content-security-policy')).toBe(policy);
  });

  it('says which port is taken', async () => {
    const t = await start();
    const port = new URL(t.origin).port;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-trial-'));
    dirs.push(dir);
    await expect(startTrial(dir, { RB_SERVER_PORT: port, RB_TRIAL_SIGN_IN_PORT: String(await freePort()) })).rejects.toThrow(`Port ${port} is taken by another program`);
    await expect(startTrial(dir, { RB_SERVER_PORT: String(await freePort()), RB_TRIAL_SIGN_IN_PORT: new URL(t.issuer).port })).rejects.toThrow('is taken by another program');
  });
});
