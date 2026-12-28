import http from 'node:http';
import { generateKeyPairSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import Provider from 'oidc-provider';
import { startServer } from './start';

/**
 * A group server to try on one computer (step 9 of the Run 3 plan, D-114): the server, and beside it a sign-in that
 * knows one person, who proves to be at this computer with a code the server prints in its own window. Everything
 * listens on 127.0.0.1 only, so other computers cannot reach it; for several computers the real server and a real
 * sign-in provider are needed (docs/SELF_HOSTING.md).
 *
 *   node trial.mjs <folder>
 *
 * The sign-in is oidc-provider, a certified OpenID provider, with its interaction replaced by the code page; the
 * desktop signs in to it exactly as to any provider. Everyone who uses this computer can reach both, which is why the
 * code is needed, and why this is for trying only.
 */

export const TRIAL_CLIENT_ID = 'researchbase-desktop';
export const TRIAL_PERSON = { email: 'trial@researchbase.invalid', name: 'Trial person' } as const;
/** Wrong codes allowed in one sign-in, and while the trial server runs. */
const TRIES_EACH = 5;
const TRIES_ALL = 20;
/**
 * The pages' rule: nothing loaded, no frames. No `form-action`: the browser applies it to every step of the way back
 * after the code, and the last step goes to ResearchBase on another port of this computer (review M53-B-01).
 */
const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width">
<style>body{font:16px system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#222}input,button{font:inherit;padding:.4rem .6rem}input{letter-spacing:.1em}p.warn{color:#a40}</style>
</head><body><h1>${title}</h1>${body}</body></html>`;

/** Reads a small form body; nothing larger than a code is expected. */
function formOf(req: http.IncomingMessage): Promise<URLSearchParams> {
  return new Promise((ok, fail) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (d: string) => {
      text += d;
      if (text.length > 1000) { req.destroy(); fail(new Error('too large')); }
    });
    req.on('end', () => ok(new URLSearchParams(text)));
    req.on('error', fail);
  });
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a.replace(/\D/g, ''));
  const y = Buffer.from(b.replace(/\D/g, ''));
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Where the sign-in keeps what it needs between the steps of one sign-in: in memory, as a trial needs nothing after a
 * restart (the desktop keeps its own session with the server). oidc-provider's own adapter does the same, with a warning.
 */
class Memory {
  private static readonly all = new Map<string, { value: Record<string, unknown>; until: number }>();
  constructor(private readonly kind: string) {}
  private key(id: string) { return `${this.kind}:${id}`; }
  async upsert(id: string, value: Record<string, unknown>, expiresIn: number) {
    Memory.all.set(this.key(id), { value, until: Date.now() + expiresIn * 1000 });
  }
  async find(id: string) {
    const e = Memory.all.get(this.key(id));
    if (!e || e.until < Date.now()) { Memory.all.delete(this.key(id)); return undefined; }
    return e.value;
  }
  async findByUid(uid: string) {
    for (const [k, e] of Memory.all) if (k.startsWith(`${this.kind}:`) && e.value.uid === uid) return this.find(k.slice(this.kind.length + 1));
    return undefined;
  }
  async findByUserCode() { return undefined; }
  async consume(id: string) { const e = Memory.all.get(this.key(id)); if (e) e.value.consumed = Math.floor(Date.now() / 1000); }
  async destroy(id: string) { Memory.all.delete(this.key(id)); }
  async revokeByGrantId(grantId: string) { for (const [k, e] of Memory.all) if (e.value.grantId === grantId) Memory.all.delete(k); }
}

export interface Trial {
  /** The address desktops use. */
  origin: string;
  issuer: string;
  code: string;
  stop: () => Promise<void>;
}

/** Starts both on this computer. `env` may set RB_SERVER_PORT (8787) and RB_TRIAL_SIGN_IN_PORT (one above it). */
export async function startTrial(folder: string, env: NodeJS.ProcessEnv = process.env): Promise<Trial> {
  if (!folder) throw new Error('Name a folder for the trial group, such as: node trial.mjs "C:\\ResearchBase trial"');
  for (const name of ['RB_SERVER_PUBLIC_ORIGIN', 'RB_SERVER_PROXY', 'RB_SERVER_OIDC_ISSUER', 'RB_SERVER_OIDC_CLIENT_ID', 'RB_WORKSPACE_CREATORS']) {
    if (env[name]) throw new Error(`${name} is set, but a trial is for this computer only. Remove it, or start the server itself (server.mjs).`);
  }
  const port = Number(env.RB_SERVER_PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('RB_SERVER_PORT must be a port number from 1 to 65535.');
  const signInPort = Number(env.RB_TRIAL_SIGN_IN_PORT || port + 1);
  if (!Number.isInteger(signInPort) || signInPort < 1 || signInPort > 65535 || signInPort === port) throw new Error('RB_TRIAL_SIGN_IN_PORT must be a port number from 1 to 65535, other than the server\'s.');
  // The same address at each start: the server knows the person by the provider's address and their identifier there.
  const issuer = `http://127.0.0.1:${signInPort}`;
  const code = `${randomInt(0, 10_000).toString().padStart(4, '0')}-${randomInt(0, 10_000).toString().padStart(4, '0')}`;
  let wrongAll = 0;

  const provider = new Provider(issuer, {
    clients: [{
      client_id: TRIAL_CLIENT_ID, application_type: 'native', token_endpoint_auth_method: 'none',
      redirect_uris: ['http://127.0.0.1/callback'], grant_types: ['authorization_code'], response_types: ['code'], require_auth_time: true,
      // The code at every sign-in, not once per browser: a session kept in the browser would let in, without the code,
      // a sign-in started by someone else on this computer (review M53-B-04).
      default_max_age: 0,
    }],
    claims: { openid: ['sub'], email: ['email', 'email_verified'], profile: ['name'] },
    findAccount: async (_ctx: unknown, id: string) => (id === 'trial'
      ? { accountId: id, claims: async () => ({ sub: id, email: TRIAL_PERSON.email, email_verified: true, name: TRIAL_PERSON.name }) }
      : undefined),
    pkce: { required: () => true },
    conformIdTokenClaims: false,
    cookies: { keys: [randomBytes(32).toString('base64url')] },
    // Its own signing key for each start: a token is checked once, at sign-in, and never kept.
    jwks: { keys: [{ ...generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' }), use: 'sig', alg: 'RS256' }] },
    features: { devInteractions: { enabled: false } },
    interactions: { url: (_ctx: unknown, interaction: { uid: string }) => `/interaction/${interaction.uid}` },
    adapter: Memory,
    renderError: async (ctx: { type: string; body: string; set: (name: string, value: string) => void }) => {
      ctx.set('cache-control', 'no-store');
      ctx.set('content-security-policy', PAGE_POLICY);
      ctx.type = 'html';
      ctx.body = page('Sign-in ended', '<p>This sign-in did not work or is over. Start it again in ResearchBase.</p>');
    },
  } as never);

  const tries = new Map<string, number>();
  const signIn = http.createServer((req, res) => {
    // Only this address: a web page that renamed itself to 127.0.0.1 (DNS rebinding) cannot use up the tries.
    if (req.headers.host !== `127.0.0.1:${signInPort}`) return void res.writeHead(421, { 'content-type': 'text/plain; charset=utf-8' }).end('Open the sign-in at its own address.');
    const m = /^\/interaction\/([\w-]+)$/.exec(req.url ?? '');
    if (!m) return void provider.callback()(req, res);
    void (async () => {
      const details = await provider.interactionDetails(req, res);
      if (details.uid !== m[1]) throw new Error('another sign-in');
      // After the code, the only application, ResearchBase on this computer, gets what it asked for: nothing more to agree to.
      if (details.prompt.name === 'consent' && details.session?.accountId === 'trial') {
        const grant = new provider.Grant({ accountId: 'trial', clientId: TRIAL_CLIENT_ID });
        grant.addOIDCScope('openid email profile');
        return void await provider.interactionFinished(req, res, { consent: { grantId: await grant.save() } }, { mergeWithLastSubmission: true });
      }
      if (details.prompt.name !== 'login') throw new Error('not a sign-in');
      const form = (wrong: string) => page('Sign in to the trial group', `
<p>Enter the sign-in code that the trial server shows in its window.</p>
${wrong ? `<p class="warn" role="alert">${wrong}</p>` : ''}
<form method="post" action="/interaction/${details.uid}" autocomplete="off">
<label for="code">Sign-in code</label><br><input id="code" name="code" inputmode="numeric" autofocus required pattern="[0-9 -]{8,12}">
<button type="submit">Sign in</button></form>
<p><small>This trial server and its sign-in run on this computer only. Anyone who uses this computer could reach them, so keep the code to yourself.</small></p>`);
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      res.setHeader('content-security-policy', PAGE_POLICY);
      if (req.method === 'GET') return void res.end(form(''));
      if (req.method !== 'POST') return void res.writeHead(405).end();
      const given = (await formOf(req)).get('code') ?? '';
      if (wrongAll >= TRIES_ALL) return void res.end(page('Sign-in stopped', '<p>Too many wrong codes. Stop the trial server and start it again for a new code.</p>'));
      if (!same(given, code)) {
        wrongAll++;
        const n = (tries.get(details.uid) ?? 0) + 1;
        tries.set(details.uid, n);
        if (n >= TRIES_EACH) {
          tries.delete(details.uid);
          return void await provider.interactionFinished(req, res, { error: 'access_denied', error_description: 'Too many wrong codes.' }, { mergeWithLastSubmission: false });
        }
        return void res.end(form('That is not the code shown in the trial server’s window.'));
      }
      tries.delete(details.uid);
      await provider.interactionFinished(req, res, { login: { accountId: 'trial' } }, { mergeWithLastSubmission: false });
    })().catch(() => {
      if (!res.headersSent) res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(page('Sign-in ended', '<p>This sign-in is over. Start it again in ResearchBase.</p>'));
    });
  });
  await new Promise<void>((ok, fail) => {
    signIn.once('error', (e: NodeJS.ErrnoException) => fail(e.code === 'EADDRINUSE' ? new Error(`Port ${signInPort} is taken by another program. Stop it, or set RB_TRIAL_SIGN_IN_PORT to another port.`) : e));
    signIn.listen(signInPort, '127.0.0.1', ok);
  });
  try {
    // Only what a trial needs: a ledger, SharePoint or a quota of a real server set in this window have no effect.
    const server = await startServer({
      ...(env.PATH ? { PATH: env.PATH } : {}), ...(env.SystemRoot ? { SystemRoot: env.SystemRoot } : {}), RB_SERVER_DATA: folder, RB_SERVER_PORT: String(port),
      RB_SERVER_OIDC_ISSUER: issuer, RB_SERVER_OIDC_CLIENT_ID: TRIAL_CLIENT_ID, RB_WORKSPACE_CREATORS: TRIAL_PERSON.email,
    });
    return {
      origin: server.listening, issuer, code,
      stop: async () => { signIn.closeAllConnections(); signIn.close(); await server.stop(false); },
    };
  } catch (e) {
    signIn.close();
    throw e;
  }
}
