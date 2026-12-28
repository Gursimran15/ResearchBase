import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PreparedServers } from '@researchbase/core/service/serverFolder';
import { keysFromJwk, type Ed25519Jwk } from './keys';
import { TOKEN } from './hosted/operator';
import { readSettings } from './settings';

// The administrator's wizard and its script (ADR 0052 §4): a folder the core prepares is accepted by the server's own
// code, and `deploy.mjs` runs Cloudflare's program in the right order, with secrets through standard input only, and
// creates nothing twice. Cloudflare's program is a stand-in here that records what it was asked: nothing reaches
// Cloudflare. That the real wrangler behaves so is checked against its source (RUN4 W5 step 3 notes), not live.

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, '..');

/** The stand-in for wrangler: keeps an account's state in FAKE_CF, and records each call with its input and environment. */
const FAKE = `
const fs = require('node:fs');
const file = process.env.FAKE_CF;
const st = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const save = () => fs.writeFileSync(file, JSON.stringify(st));
const call = { args, metrics: process.env.WRANGLER_SEND_METRICS ?? null, stdinTty: Boolean(process.stdin.isTTY) };
st.calls.push(call);
save();
const is = (...a) => a.every((x, i) => args[i] === x);
const fail = (what) => { if (st.fail === what || st.fail === what + ' silent') { const silent = st.fail !== what; st.fail = null; save(); if (!silent) console.error('X [ERROR] ' + what + ' went wrong'); process.exit(1); } };
const config = () => JSON.parse(fs.readFileSync('wrangler.jsonc', 'utf8').split('\\n').slice(1).join('\\n'));
(async () => {
  if (is('whoami')) { console.log(st.loggedIn ? 'You are logged in with an OAuth Token.' : 'You are not authenticated. Please run \`wrangler login\`.'); return; }
  if (is('login')) { st.loggedIn = true; save(); console.log('Successfully logged in.'); return; }
  if (!st.loggedIn) { console.error('Not logged in'); process.exit(1); }
  if (is('d1', 'list', '--json')) { console.log(JSON.stringify(st.dbs)); return; }
  if (is('d1', 'create')) {
    fail('d1 create');
    st.dbs.push({ uuid: '0b1c2d3e-0000-4000-8000-' + String(st.dbs.length).padStart(12, '0'), name: args[2] });
    save();
    fail('d1 create after');
    console.log('Successfully created DB');
    return;
  }
  if (is('secret', 'list')) {
    // As wrangler 4.173.1: the worker's secrets as JSON, or "not found" (API codes 10007, 10090) for none of that name.
    fail('secret list');
    const name = args[args.indexOf('--name') + 1];
    if (!st.deployed.some((c) => c.name === name)) { console.error('X [ERROR] Worker "' + name + '" not found.\\n\\nIf this is a new Worker, run wrangler deploy first to create it.'); process.exit(1); }
    console.log(JSON.stringify(Object.keys(st.secrets ?? {}).map((n) => ({ name: n, type: 'secret_text' })), null, '  '));
    return;
  }
  if (is('r2', 'bucket', 'list')) { fail('r2 list'); console.log('Listing buckets...\\n' + st.buckets.map((b) => '\\u001b[37mname:\\u001b[39m           \\u001b[90m' + b + '\\u001b[39m\\n\\u001b[37mcreation_date:\\u001b[39m  \\u001b[90m2026-12-21\\u001b[39m').join('\\n\\n')); return; }
  if (is('r2', 'bucket', 'create')) { fail('r2 create'); st.buckets.push(args[3]); save(); console.log('Created bucket'); return; }
  if (is('deploy')) {
    fail('deploy');
    st.deployed.push(config());
    save();
    console.log('Uploaded ' + config().name + '\\nDeployed ' + config().name + ' triggers\\n  https://' + config().name + '.example-account.workers.dev\\n  schedule: 17 3 * * *');
    return;
  }
  if (is('secret', 'bulk')) {
    let input = '';
    for await (const c of process.stdin) input += c;
    call.stdin = input;
    // As wrangler's: the secrets named are created or replaced, the others kept, and a null one deleted.
    st.secrets = { ...(st.secrets ?? {}), ...JSON.parse(input) };
    for (const [k, v] of Object.entries(st.secrets)) if (v === null) delete st.secrets[k];
    save();
    fail('secret bulk after');
    console.log('Finished processing secrets file');
    return;
  }
  console.error('unknown command ' + args.join(' '));
  process.exit(2);
})();
`;

let root: string;
let dir: string;
let fakeCf: string;
let code: string;
let health: http.Server;
let healthAnswer: { status: number; body: unknown };
let healthUrl: string;

function cf(): { calls: Array<{ args: string[]; metrics: string | null; stdin?: string }>; dbs: Array<{ uuid: string; name: string }>; buckets: string[]; deployed: Array<Record<string, unknown>>; secrets: Record<string, string> | null; fail: string | null; loggedIn: boolean } {
  return JSON.parse(fs.readFileSync(fakeCf, 'utf8'));
}

function setCf(patch: Partial<ReturnType<typeof cf>>): void {
  fs.writeFileSync(fakeCf, JSON.stringify({ ...cf(), ...patch }));
}

/** Runs `node deploy.mjs` in the folder, as the administrator would. */
function deploy(...args: string[]): Promise<{ code: number | null; out: string }> {
  return deployWith({}, ...args);
}

function deployWith(env: NodeJS.ProcessEnv, ...args: string[]): Promise<{ code: number | null; out: string }> {
  // Windows' environment ignores case: a name given here replaces the inherited one whatever its case.
  const base: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(base)) if (Object.keys(env).some((n) => n.toLowerCase() === k.toLowerCase())) delete base[k];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['deploy.mjs', ...args], { cwd: dir, env: { ...base, FAKE_CF: fakeCf, RB_TEST_DEPLOY_HEALTH: healthUrl, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (c) => resolve({ code: c, out }));
  });
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-deploy-'));
  // An installation's server files: the built worker and the constant files, as packaging copies them.
  const files = path.join(root, 'installation');
  fs.mkdirSync(path.join(files, 'cloudflare'), { recursive: true });
  for (const f of ['worker.mjs', 'server.mjs', 'THIRD_PARTY_NOTICES.txt']) {
    const from = path.join(serverDir, 'dist', f);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(files, f));
    else fs.writeFileSync(path.join(files, f), '// not built\n');
  }
  for (const f of ['deploy.mjs', 'package.json', 'package-lock.json', 'README.txt']) fs.copyFileSync(path.join(serverDir, 'cloudflare', f), path.join(files, 'cloudflare', f));
  const place = path.join(root, 'servers');
  fs.mkdirSync(place);
  const vault = new Map<string, string>();
  const preps = new PreparedServers({ get: async (k) => vault.get(k) ?? null, set: async (k, v) => { vault.set(k, v); } }, { files, dataDir: path.join(root, 'library'), appVersion: 'test', home: os.homedir(), chooseFolder: async () => place });
  const s = (await preps.prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 }))!;
  code = (await preps.code(s.id)).code;
  dir = s.folder;
  // The pinned wrangler, as `npm ci` would have put it; the stand-in has its version.
  const wrangler = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).dependencies.wrangler as string;
  fs.mkdirSync(path.join(dir, 'node_modules', 'wrangler', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'wrangler', 'package.json'), JSON.stringify({ name: 'wrangler', version: wrangler }));
  fs.writeFileSync(path.join(dir, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), FAKE);
  fakeCf = path.join(root, 'fake-cf.json');
  fs.writeFileSync(fakeCf, JSON.stringify({ calls: [], dbs: [], buckets: [], deployed: [], secrets: null, fail: null, loggedIn: false }));
  healthAnswer = { status: 200, body: { ok: true } };
  health = http.createServer((req, res) => {
    res.writeHead(req.url === '/v1/health' ? healthAnswer.status : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(healthAnswer.body));
  });
  await new Promise<void>((r) => health.listen(0, '127.0.0.1', r));
  healthUrl = `http://127.0.0.1:${(health.address() as { port: number }).port}`;
});

afterEach(async () => {
  await new Promise((r) => health.close(r));
  fs.rmSync(root, { recursive: true, force: true });
});

const commands = () => cf().calls.map((c) => c.args.slice(0, c.args[0] === 'd1' || c.args[0] === 'secret' ? 2 : c.args[0] === 'r2' ? 3 : 1).join(' '));

describe('a folder the wizard prepared', () => {
  it('is what the server’s own code takes: its key, its token, and the hash of the creator’s code', async () => {
    const jwk = JSON.parse(fs.readFileSync(path.join(dir, 'server-key.json'), 'utf8')) as Ed25519Jwk;
    const keys = await keysFromJwk(jwk);
    expect(keys.publicKey).toBe(jwk.x);
    expect(TOKEN.test(fs.readFileSync(path.join(dir, 'operator.token'), 'utf8').trim())).toBe(true);
    const hash = fs.readFileSync(path.join(dir, 'creator-code.sha256'), 'utf8').trim();
    const lines: string[] = [];
    const s = readSettings({ RB_SIGN_IN: 'key', RB_CREATOR_CODE: hash, RB_SERVER_PUBLIC_ORIGIN: 'https://reading-group.example-account.workers.dev', RB_STORAGE_QUOTA_BYTES: '9000000000' }, (l) => lines.push(l));
    expect(s.creatorCodeHash).toBe(hash);
    expect(lines).toEqual([]);
  });
});

describe('deploy.mjs', () => {
  it('signs in, creates the database and the bucket, deploys, stores the secrets through standard input, deploys with the address and checks it', async () => {
    const r = await deploy();
    expect(r.out).toContain('Done.');
    expect(r.code).toBe(0);
    expect(commands()).toEqual(['whoami', 'login', 'secret list', 'd1 list', 'd1 create', 'd1 list', 'r2 bucket list', 'r2 bucket create', 'deploy', 'secret bulk', 'deploy']);
    expect(cf().calls.find((c) => c.args[0] === 'secret' && c.args[1] === 'list')!.args).toEqual(['secret', 'list', '--name', 'reading-group', '--format', 'json']);
    const state = cf();
    expect(state.calls.every((c) => c.metrics === 'false')).toBe(true);
    expect(state.calls.find((c) => c.args[0] === 'd1' && c.args[1] === 'create')!.args).toEqual(['d1', 'create', 'reading-group']);
    expect(state.calls.find((c) => c.args[0] === 'r2' && c.args[2] === 'create')!.args).toEqual(['r2', 'bucket', 'create', 'reading-group-files']);
    // The secrets went through standard input only, never as an argument.
    const key = fs.readFileSync(path.join(dir, 'server-key.json'), 'utf8').trim();
    const token = fs.readFileSync(path.join(dir, 'operator.token'), 'utf8').trim();
    const hash = fs.readFileSync(path.join(dir, 'creator-code.sha256'), 'utf8').trim();
    expect(state.secrets).toEqual({ RB_SERVER_KEY: key, RB_OPERATOR_TOKEN: token, RB_CREATOR_CODE: hash });
    expect(state.calls.find((c) => c.args[0] === 'secret' && c.args[1] === 'bulk')!.args).toEqual(['secret', 'bulk']);
    const jwk = JSON.parse(key) as Ed25519Jwk;
    for (const c of state.calls) for (const a of c.args) for (const secret of [jwk.d, token, hash, code]) expect(a).not.toContain(secret);
    // The first deployment had no address yet; the second has the one Cloudflare gave, and the database's identifier.
    const origin = 'https://reading-group.example-account.workers.dev';
    expect((state.deployed[0]!.vars as Record<string, string>).RB_SERVER_PUBLIC_ORIGIN).toBeUndefined();
    expect(state.deployed[1]).toMatchObject({
      name: 'reading-group', main: 'server/worker.mjs', no_bundle: true,
      d1_databases: [{ binding: 'DB', database_name: 'reading-group', database_id: state.dbs[0]!.uuid }],
      r2_buckets: [{ binding: 'FILES', bucket_name: 'reading-group-files' }],
      vars: { RB_SIGN_IN: 'key', RB_STORAGE_QUOTA_BYTES: '9000000000', RB_SERVER_PUBLIC_ORIGIN: origin },
    });
    expect(r.out).toContain(`    ${origin}\n`);
    // No file of the folder holds the creator's code; wrangler.jsonc holds no secret.
    const config = fs.readFileSync(path.join(dir, 'wrangler.jsonc'), 'utf8');
    for (const secret of [jwk.d, token, hash]) expect(config).not.toContain(secret);
    for (const f of fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile())) expect(fs.readFileSync(path.join(dir, f), 'utf8'), f).not.toContain(code);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'deploy-state.json'), 'utf8'))).toEqual({ databaseId: state.dbs[0]!.uuid, bucket: 'reading-group-files', origin, secrets: true });
  });

  it('a second run creates nothing, stores no secret again and changes no key', async () => {
    expect((await deploy()).code).toBe(0);
    const key = fs.readFileSync(path.join(dir, 'server-key.json'));
    setCf({ calls: [] });
    const r = await deploy();
    expect(r.code).toBe(0);
    expect(commands()).toEqual(['whoami', 'deploy']);
    expect(cf().dbs).toHaveLength(1);
    expect(cf().buckets).toEqual(['reading-group-files']);
    expect(fs.readFileSync(path.join(dir, 'server-key.json')).equals(key)).toBe(true);
  });

  it('a step that fails stops with its words and keeps what was done; the next run goes on from there', async () => {
    setCf({ fail: 'r2 create' });
    const r = await deploy();
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Creating the bucket did not work \(exit code 1\)\. Read what it said above, correct it, and run node deploy\.mjs again/);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'deploy-state.json'), 'utf8'))).toEqual({ databaseId: cf().dbs[0]!.uuid });
    setCf({ calls: [] });
    expect((await deploy()).code).toBe(0);
    expect(commands()).toEqual(['whoami', 'secret list', 'r2 bucket list', 'r2 bucket create', 'deploy', 'secret bulk', 'deploy']);
    expect(cf().dbs).toHaveLength(1);
  });

  it('a database made by a step whose answer failed is found, not made twice', async () => {
    setCf({ fail: 'd1 create after' });
    expect((await deploy()).code).toBe(1);
    expect(cf().dbs).toHaveLength(1);
    setCf({ calls: [] });
    expect((await deploy()).code).toBe(0);
    expect(commands().filter((c) => c === 'd1 create')).toEqual([]);
    expect(cf().dbs).toHaveLength(1);
  });

  it('an existing bucket of that name is used, not made again', async () => {
    setCf({ buckets: ['reading-group-files'] });
    expect((await deploy()).code).toBe(0);
    expect(commands()).not.toContain('r2 bucket create');
  });

  it('refuses settings changed by hand, and files not of their form, before running anything', async () => {
    const settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    const cases: Array<[string, (d: string) => void, RegExp]> = [
      ['a name with &', (d) => fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify({ ...settings, name: 'a&calc' })), /the name must be 3 to 41/],
      ['a name with a space', (d) => fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify({ ...settings, name: 'reading group' })), /the name must be 3 to 41/],
      ['a name with a quote', (d) => fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify({ ...settings, name: 'a"b' })), /the name must be 3 to 41/],
      ['a limit as text', (d) => fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify({ ...settings, storageQuotaBytes: '9e9; rm' })), /storage limit/],
      ['another wrangler', (d) => fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ dependencies: { wrangler: '4.0.0 && calc' } })), /package\.json does not name one exact version of wrangler/],
      ['no wrangler', (d) => fs.writeFileSync(path.join(d, 'package.json'), '{}'), /package\.json does not name one exact version/],
      ['a state changed by hand', (d) => fs.writeFileSync(path.join(d, 'deploy-state.json'), '{"origin":"https://x.example; calc"}'), /deploy-state\.json is not as this script wrote it/],
      ['a state not of JSON', (d) => fs.writeFileSync(path.join(d, 'deploy-state.json'), '{ not json'), /deploy-state\.json is not as this script wrote it/],
      ['another sign-in', (d) => fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify({ ...settings, signIn: 'provider' })), /sign-in is not "key"/],
      ['not settings', (d) => fs.writeFileSync(path.join(d, 'settings.json'), '{ not json'), /settings\.json cannot be read/],
      ['a token not of its form', (d) => fs.writeFileSync(path.join(d, 'operator.token'), 'short\n'), /operator\.token is not the operator’s token/],
      ['a key not of its form', (d) => fs.writeFileSync(path.join(d, 'server-key.json'), '{"kty":"RSA"}'), /server-key\.json is not the server’s key/],
      ['no key', (d) => fs.rmSync(path.join(d, 'server-key.json')), /server-key\.json is missing/],
      ['a hash not of its form', (d) => fs.writeFileSync(path.join(d, 'creator-code.sha256'), 'the code itself'), /creator-code\.sha256 is not a hash/],
      ['no server', (d) => fs.rmSync(path.join(d, 'server', 'worker.mjs')), /server\/worker\.mjs is missing/],
    ];
    const saved = new Map(fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile()).map((f) => [f, fs.readFileSync(path.join(dir, f))]));
    const worker = fs.readFileSync(path.join(dir, 'server', 'worker.mjs'));
    for (const [what, change, why] of cases) {
      change(dir);
      const r = await deploy();
      expect(r.code, what).toBe(1);
      expect(r.out, what).toMatch(why);
      expect(cf().calls, what).toEqual([]);
      for (const [f, bytes] of saved) fs.writeFileSync(path.join(dir, f), bytes);
      fs.rmSync(path.join(dir, 'deploy-state.json'), { force: true });
      fs.writeFileSync(path.join(dir, 'server', 'worker.mjs'), worker);
    }
  });

  it('says what the server answered when it is not ready', async () => {
    // The worker's own words (hosted/worker.ts): the reason is in its log, not in the answer (review R4-3-03).
    healthAnswer = { status: 503, body: { code: 'not-ready', message: 'This group server cannot start. Ask whoever runs it to read the reason in its log.' } };
    const r = await deploy();
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/did not answer that it is ready \(not-ready: This group server cannot start\. Ask whoever runs it to read the reason in its log\.\)/);
    expect(r.out).not.toContain('Done.');
  });

  it('--closed and --restored-to apply to one run, as the guide’s steps need; the next run takes them away', async () => {
    expect((await deploy('--closed')).out).toMatch(/not put at Cloudflare yet\. Run node deploy\.mjs without options first/);
    expect(cf().calls).toEqual([]);
    expect((await deploy()).code).toBe(0);
    // Closed: deployed with RB_CLOSED and not asked whether it is ready, which it would not say.
    healthAnswer = { status: 503, body: { code: 'closed' } };
    setCf({ calls: [], deployed: [] });
    const closed = await deploy('--closed');
    expect(closed.code).toBe(0);
    expect(closed.out).toMatch(/is closed and answers nobody/);
    expect(commands()).toEqual(['whoami', 'deploy']);
    expect((cf().deployed[0]!.vars as Record<string, string>).RB_CLOSED).toBe('1');
    healthAnswer = { status: 200, body: { ok: true } };
    setCf({ deployed: [] });
    expect((await deploy('--restored-to', '2027-01-31T08:00:00Z')).code).toBe(0);
    expect(cf().deployed[0]!.vars).toMatchObject({ RB_RESTORED_TO: '2027-01-31T08:00:00Z' });
    expect((cf().deployed[0]!.vars as Record<string, string>).RB_CLOSED).toBeUndefined();
    setCf({ deployed: [] });
    expect((await deploy()).code).toBe(0);
    const vars = cf().deployed[0]!.vars as Record<string, string>;
    expect([vars.RB_CLOSED, vars.RB_RESTORED_TO]).toEqual([undefined, undefined]);
    // A time not in UTC, anything else, or both at once: refused before anything runs.
    setCf({ calls: [] });
    for (const args of [['--restored-to', '2027-01-31 08:00'], ['--restored-to'], ['--closed', '--restored-to', '2027-01-31T08:00:00Z'], ['--open'], ['--closed', '--closed']]) {
      const r = await deploy(...args);
      expect(r.code, args.join(' ')).toBe(1);
    }
    expect(cf().calls).toEqual([]);
  });

  it('a server of that name already at Cloudflare with its secrets is not taken over: nothing is made or sent (review R4-3-01)', async () => {
    const old = { RB_SERVER_KEY: '{"the":"old key"}', RB_OPERATOR_TOKEN: 'old-token', RB_CREATOR_CODE: 'old-hash' };
    const dbs = [{ uuid: '0b1c2d3e-0000-4000-8000-00000000aaaa', name: 'reading-group' }];
    setCf({ loggedIn: true, deployed: [{ name: 'reading-group' }], secrets: old, dbs, buckets: ['reading-group-files'] });
    const r = await deploy();
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/A server named "reading-group" already runs in this Cloudflare account, with its own key\. This folder would give it a new key, and every member of its group would be shut out, so nothing was changed\./);
    expect(r.out).toMatch(/run node deploy\.mjs in the folder that put it there/);
    expect(commands()).toEqual(['whoami', 'secret list']);
    expect(cf().secrets).toEqual(old);
    expect(cf().deployed).toEqual([{ name: 'reading-group' }]);
    expect(fs.existsSync(path.join(dir, 'deploy-state.json'))).toBe(false);
    // A second run says the same: it is never waved through.
    expect((await deploy()).out).toMatch(/already runs in this Cloudflare account/);
    expect(cf().secrets).toEqual(old);
    // A worker of that name without the server's secrets (this folder's own first deployment, say) is not refused.
    setCf({ calls: [], secrets: null });
    expect((await deploy()).code).toBe(0);
  });

  it('--store-secrets puts the folder’s own secrets back on a server that was given others, and only on one already there', async () => {
    expect((await deploy('--store-secrets')).out).toMatch(/not put at Cloudflare yet/);
    expect(cf().calls).toEqual([]);
    expect((await deploy()).code).toBe(0);
    const mine = cf().secrets;
    setCf({ calls: [], secrets: { RB_SERVER_KEY: '{"another":"key"}', RB_OPERATOR_TOKEN: 'another', RB_CREATOR_CODE: 'another' } });
    const r = await deploy('--store-secrets');
    expect(r.code, r.out).toBe(0);
    expect(commands()).toEqual(['whoami', 'secret bulk', 'deploy']);
    expect(cf().secrets).toEqual(mine);
    // It needs the three files, as the first run does; and it is a step of its own.
    fs.rmSync(path.join(dir, 'operator.token'));
    const gone = (await deploy('--store-secrets')).out;
    expect(gone).toMatch(/operator\.token is missing\. This server is already at Cloudflare: put back the copy of the folder you kept/);
    expect(gone).not.toMatch(/Prepare the folder again/);
    for (const args of [['--store-secrets', '--closed'], ['--store-secrets', '--store-secrets']]) expect((await deploy(...args)).out, args.join(' ')).toMatch(/Give one of --closed, --restored-to, --store-secrets and --adopt at a time|takes nothing but/);
  });

  it('--adopt: a new folder of the same name takes over a server whose folder is lost, keeping its key, and gives it its token', async () => {
    const old = { RB_SERVER_KEY: '{"the":"server’s own key"}', RB_OPERATOR_TOKEN: 'lost-token', RB_CREATOR_CODE: 'old-hash' };
    const db = { uuid: '0b1c2d3e-0000-4000-8000-00000000aaaa', name: 'reading-group' };
    const there = { loggedIn: true, deployed: [{ name: 'reading-group' }], secrets: old, dbs: [db], buckets: ['reading-group-files'] };
    // Nothing to adopt: no server, or one without its database. Nothing is made.
    expect((await deploy('--adopt')).out).toMatch(/There is no server named "reading-group" in this Cloudflare account, so there is nothing to adopt/);
    setCf({ ...there, dbs: [], calls: [] });
    expect((await deploy('--adopt')).out).toMatch(/database "reading-group" is not in this account, so nothing was adopted/);
    expect(commands()).not.toContain('d1 create');
    expect(cf().secrets).toEqual(old);
    // A worker of that name without a key of its own, or the server's storage missing: refused too (review R4-3b-05).
    fs.rmSync(path.join(dir, 'deploy-state.json'), { force: true });
    setCf({ ...there, secrets: { RB_OPERATOR_TOKEN: 'only-a-token' }, calls: [] });
    expect((await deploy('--adopt')).out).toMatch(/has no key of its own, so there is nothing to adopt/);
    expect(commands()).toEqual(['whoami', 'secret list']);
    fs.rmSync(path.join(dir, 'deploy-state.json'), { force: true });
    setCf({ ...there, buckets: [], calls: [] });
    expect((await deploy('--adopt')).out).toMatch(/storage "reading-group-files" is not in this account, so nothing was adopted/);
    expect(commands()).not.toContain('r2 create');
    expect(commands()).not.toContain('deploy');
    expect(cf().secrets).toEqual(old);
    // Stopped part-way (here at the first deployment): the next run goes on as an adoption, even without the option.
    fs.rmSync(path.join(dir, 'deploy-state.json'), { force: true });
    setCf({ ...there, calls: [], fail: 'deploy' });
    expect((await deploy('--adopt')).code).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'deploy-state.json'), 'utf8'))).toMatchObject({ adopting: true, databaseId: db.uuid, bucket: 'reading-group-files' });
    setCf({ calls: [] });
    const token = fs.readFileSync(path.join(dir, 'operator.token'), 'utf8').trim();
    const r = await deploy();
    expect(r.code, r.out).toBe(0);
    expect(commands()).toEqual(['whoami', 'secret list', 'deploy', 'secret bulk', 'deploy']);
    // Its last words: the group exists, so nothing is pasted in ResearchBase (review R4-3b-05).
    expect(r.out).toMatch(/Its group already exists, so there is nothing to paste in ResearchBase: you may choose Forget reading-group there\./);
    expect(r.out).not.toMatch(/Paste it in ResearchBase/);
    // The server keeps its key and its creator's code; only the operator's token is this folder's.
    expect(cf().secrets).toEqual({ ...old, RB_OPERATOR_TOKEN: token });
    expect(cf().calls.find((c) => c.args[1] === 'bulk')!.stdin).toBe(JSON.stringify({ RB_OPERATOR_TOKEN: token }));
    expect(cf().dbs).toEqual([db]);
    // This folder's own key and hash were never the server's: they are gone, so nobody takes them for it.
    expect(fs.existsSync(path.join(dir, 'server-key.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'creator-code.sha256'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'deploy-state.json'), 'utf8'))).toEqual({ databaseId: db.uuid, bucket: 'reading-group-files', origin: 'https://reading-group.example-account.workers.dev', secrets: true, adopted: true });
    // From then on, an ordinary folder of that server; --adopt again is refused.
    setCf({ calls: [] });
    expect((await deploy()).code).toBe(0);
    expect(commands()).toEqual(['whoami', 'deploy']);
    expect((await deploy('--adopt')).out).toMatch(/already put its own secrets at Cloudflare\. --adopt is for a new folder/);
    expect(cf().secrets).toEqual({ ...old, RB_OPERATOR_TOKEN: token });
    // Key files put back in it (a copy made before --adopt, say): --store-secrets is refused, as their key was never the
    // server's, and the next run takes them away again (review R4-3b-02).
    fs.writeFileSync(path.join(dir, 'server-key.json'), '{"a":"key never the server’s"}');
    fs.writeFileSync(path.join(dir, 'creator-code.sha256'), 'a'.repeat(64));
    setCf({ calls: [] });
    const refused = await deploy('--store-secrets');
    expect(refused.code).toBe(1);
    expect(refused.out).toMatch(/This folder adopted its server and never held its key, so it has no secrets of the server to store again; nothing was changed\./);
    expect(cf().calls).toEqual([]);
    expect(cf().secrets).toEqual({ ...old, RB_OPERATOR_TOKEN: token });
    expect((await deploy()).code).toBe(0);
    expect(commands()).toEqual(['whoami', 'deploy']);
    expect(fs.existsSync(path.join(dir, 'server-key.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'creator-code.sha256'))).toBe(false);
    expect(cf().secrets).toEqual({ ...old, RB_OPERATOR_TOKEN: token });
  });

  it('an adoption stopped at storing the token goes on as an adoption, and the server keeps its key (review R4-3b, scenario 5)', async () => {
    const old = { RB_SERVER_KEY: '{"the":"server’s own key"}', RB_OPERATOR_TOKEN: 'lost-token', RB_CREATOR_CODE: 'old-hash' };
    setCf({ loggedIn: true, deployed: [{ name: 'reading-group' }], secrets: old, dbs: [{ uuid: '0b1c2d3e-0000-4000-8000-00000000aaaa', name: 'reading-group' }], buckets: ['reading-group-files'], fail: 'secret bulk after' });
    expect((await deploy('--adopt')).code).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'deploy-state.json'), 'utf8'))).toMatchObject({ adopting: true });
    expect(fs.existsSync(path.join(dir, 'server-key.json'))).toBe(true);
    setCf({ calls: [] });
    const token = fs.readFileSync(path.join(dir, 'operator.token'), 'utf8').trim();
    const r = await deploy();
    expect(r.code, r.out).toBe(0);
    expect(commands()).toEqual(['whoami', 'secret list', 'secret bulk', 'deploy']);
    expect(cf().calls.find((c) => c.args[1] === 'bulk')!.stdin).toBe(JSON.stringify({ RB_OPERATOR_TOKEN: token }));
    expect(cf().secrets).toEqual({ ...old, RB_OPERATOR_TOKEN: token });
    expect(fs.existsSync(path.join(dir, 'server-key.json'))).toBe(false);
  });

  it('a lost answer to storing the secrets: the next run stores them again rather than taking its own server for another', async () => {
    setCf({ fail: 'secret bulk after' });
    expect((await deploy()).code).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'deploy-state.json'), 'utf8'))).toMatchObject({ sending: true });
    setCf({ calls: [] });
    const r = await deploy();
    expect(r.code).toBe(0);
    expect(commands()).toEqual(['whoami', 'secret bulk', 'deploy']);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'deploy-state.json'), 'utf8'))).not.toHaveProperty('sending');
  });

  it('asking whether the server exists, and a quiet listing, show Cloudflare’s words when they fail (review R4-3-04)', async () => {
    setCf({ fail: 'secret list' });
    const asked = await deploy();
    expect(asked.code).toBe(1);
    expect(asked.out).toMatch(/Asking Cloudflare whether a server named "reading-group" already exists did not work \(exit code 1\)\.\nCloudflare's program said:\n.*secret list went wrong/);
    expect(commands()).toEqual(['whoami', 'login', 'secret list']);
    setCf({ fail: 'r2 list' });
    const listed = await deploy();
    expect(listed.code).toBe(1);
    expect(listed.out).toMatch(/Listing your buckets did not work \(exit code 1\)\.\nCloudflare's program said:\n.*r2 list went wrong[\s\S]*Correct that, and run node deploy\.mjs again/);
    expect(listed.out).not.toContain('Read what it said above');
    // A quiet step that failed without a word says so, and its closing sentence once (review R4-3b-05).
    setCf({ fail: 'r2 list silent' });
    const silent = await deploy();
    expect(silent.code).toBe(1);
    expect(silent.out).toMatch(/Listing your buckets did not work \(exit code 1\)\. Cloudflare's program said nothing\. Check this computer's connection to the internet, and run node deploy\.mjs again: what was done is kept\./);
    expect(silent.out).not.toContain('Read what it said above');
    expect(silent.out.match(/what was done is kept/g)).toHaveLength(1);
  });

  it('once at Cloudflare, runs do without the key files, and a missing file is never answered with "prepare again" (review R4-3-01)', async () => {
    expect((await deploy()).code).toBe(0);
    // The administrator kept the key and the token apart from this computer, as the guide says.
    for (const f of ['server-key.json', 'operator.token', 'creator-code.sha256']) fs.rmSync(path.join(dir, f));
    setCf({ calls: [] });
    expect((await deploy('--closed')).code).toBe(0);
    expect((await deploy()).code).toBe(0);
    expect(commands()).toEqual(['whoami', 'deploy', 'whoami', 'deploy']);
    fs.writeFileSync(path.join(dir, 'settings.json'), '{ not json');
    const r = await deploy();
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/settings\.json cannot be read\. This server is already at Cloudflare: put back the copy of the folder you kept/);
    expect(r.out).not.toMatch(/Prepare the folder again/);
  });

  it('an upgrade that changes the pinned wrangler: installed again from the new lock file, with or without node_modules (review R4-3-05)', async () => {
    expect((await deploy()).code).toBe(0);
    // A stand-in for npm's own program: `npm ci` puts the version package.json names, and is recorded.
    const npm = path.join(root, 'npm', 'bin', 'npm-cli.js');
    fs.mkdirSync(path.dirname(npm), { recursive: true });
    const fakeWrangler = path.join(root, 'fake-wrangler.js');
    fs.writeFileSync(fakeWrangler, FAKE);
    fs.writeFileSync(npm, `const fs = require('node:fs');
fs.appendFileSync(process.env.FAKE_NPM_LOG, process.argv.slice(2).join(' ') + '\\n');
const want = JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies.wrangler;
fs.rmSync('node_modules', { recursive: true, force: true });
fs.mkdirSync('node_modules/wrangler/bin', { recursive: true });
fs.writeFileSync('node_modules/wrangler/package.json', JSON.stringify({ name: 'wrangler', version: want }));
fs.copyFileSync(process.env.FAKE_WRANGLER, 'node_modules/wrangler/bin/wrangler.js');
`);
    const npmLog = path.join(root, 'npm.log');
    const env = { npm_execpath: npm, FAKE_NPM_LOG: npmLog, FAKE_WRANGLER: fakeWrangler };
    // What an upgrade from a build with another pin does to the folder: package.json and its lock file are replaced.
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, dependencies: { wrangler: '4.199.0' } }));
    const kept = await deployWith(env);
    expect(kept.code, kept.out).toBe(0);
    expect(kept.out).toContain('Installing Cloudflare\'s program, wrangler 4.199.0');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', 'wrangler', 'package.json'), 'utf8')).version).toBe('4.199.0');
    fs.rmSync(path.join(dir, 'node_modules'), { recursive: true });
    const gone = await deployWith(env);
    expect(gone.code, gone.out).toBe(0);
    expect(fs.readFileSync(npmLog, 'utf8').trim().split('\n')).toEqual(['ci --no-audit --no-fund', 'ci --no-audit --no-fund']);
  });

  it('finds npm’s own program beside this Node, to run it without a shell', async () => {
    const mod = (await import(pathToFileURL(path.join(serverDir, 'cloudflare', 'deploy.mjs')).href)) as { findNpm: (execPath?: string, env?: NodeJS.ProcessEnv) => string; Stop: new (m: string) => Error };
    const npm = mod.findNpm(process.execPath, {});
    expect(npm).toMatch(/npm-cli\.js$/);
    expect(fs.existsSync(npm)).toBe(true);
    expect(() => mod.findNpm(path.join(root, 'no-node', 'node.exe'), {})).toThrow(/Install Node\.js from nodejs\.org/);
  });

  it('names a Node.js older than 22.13, which the guide asks for (review R4-3-11)', async () => {
    const mod = (await import(pathToFileURL(path.join(serverDir, 'cloudflare', 'deploy.mjs')).href)) as { nodeProblem: (v?: string) => string | null };
    expect(mod.nodeProblem()).toBeNull();
    for (const v of ['22.13.0', '22.20.1', '23.0.0', '26.15.0']) expect(mod.nodeProblem(v), v).toBeNull();
    for (const v of ['22.12.0', '20.18.0', '18.0.0']) expect(mod.nodeProblem(v), v).toMatch(new RegExp(`^This is Node\\.js ${v.replace(/\./g, '\\.')}\\. The script needs Node\\.js 22\\.13 or later`));
  });
});

describe('a folder for a computer of the group', () => {
  it('starts the built server as its README says, with sign-in by key and the creator’s code’s hash', async () => {
    const built = path.join(serverDir, 'dist', 'server.mjs');
    if (!fs.existsSync(built)) throw new Error('build the server first: npm run build -w @researchbase/server');
    const files = path.join(root, 'installation-self');
    fs.mkdirSync(files);
    for (const f of ['server.mjs', 'THIRD_PARTY_NOTICES.txt']) fs.copyFileSync(path.join(serverDir, 'dist', f), path.join(files, f));
    const place = path.join(root, 'self');
    fs.mkdirSync(place);
    const vault = new Map<string, string>();
    const preps = new PreparedServers({ get: async (k) => vault.get(k) ?? null, set: async (k, v) => { vault.set(k, v); } }, { files, dataDir: path.join(root, 'library'), appVersion: 'test', home: os.homedir(), chooseFolder: async () => place });
    const s = (await preps.prepare({ kind: 'self-hosted', name: 'reading-group', storageGb: 9, origin: 'https://rb.example.org' }))!;
    const port = await new Promise<number>((ok) => { const l = net.createServer().listen(0, '127.0.0.1', () => { const p = (l.address() as net.AddressInfo).port; l.close(() => ok(p)); }); });
    // The environment's port wins over the file's, as Node gives it; everything else comes from server.env.
    const env: NodeJS.ProcessEnv = { ...process.env, RB_SERVER_PORT: String(port) };
    for (const k of Object.keys(env)) if (k.startsWith('RB_') && k !== 'RB_SERVER_PORT') delete env[k];
    let log = '';
    const child: ChildProcess = spawn(process.execPath, ['--env-file=server.env', path.join('server', 'server.mjs')], { cwd: s.folder, env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const o of [child.stdout, child.stderr]) o!.on('data', (d: Buffer) => { log += String(d); });
    try {
      await expect.poll(() => log, { timeout: 20_000 }).toContain('listening');
      const health = await (await fetch(`http://127.0.0.1:${port}/v1/health`)).json() as { ok?: boolean };
      expect(health.ok).toBe(true);
      const ways = await (await fetch(`http://127.0.0.1:${port}/v1/identity/ways`)).json() as { signIn?: string[] };
      expect(ways.signIn).toEqual(['key']);
      // Its data, and the key it made itself, are in the folder's data folder.
      expect(fs.existsSync(path.join(s.folder, 'data', 'server-key.json'))).toBe(true);
      expect(log).not.toMatch(/no computer may create groups/);
    } finally {
      const gone = new Promise((r) => child.once('exit', r));
      if (child.exitCode === null && child.kill()) await gone;
    }
  }, 30_000);
});
