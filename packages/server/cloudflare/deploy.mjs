// ResearchBase: puts a prepared group server at Cloudflare (ADR 0052 §4). The same script for everyone: it reads its
// values from settings.json and the files beside it, checks them, and runs Cloudflare's own program, wrangler, at the
// exact version named in package-lock.json. Run it in this folder with:  node deploy.mjs
//
// It never starts a shell. Secrets go through standard input, never as arguments, and nothing is written to a
// transcript. A second run creates nothing twice and changes no key: what exists is kept in deploy-state.json.
//
// For the steps of docs/CLOUDFLARE_SETUP.md only, one run may also be:
//   node deploy.mjs --closed                        the server answers nobody (RB_CLOSED), for a backup or going back
//   node deploy.mjs --restored-to 2027-01-31T08:00:00Z   after the database went back to that time (RB_RESTORED_TO)
//   node deploy.mjs --store-secrets                 stores this folder's three secrets again, as when the server got others
//   node deploy.mjs --adopt                         in a new folder of the same name, when the folder that put the
//                                                   server there is lost: keeps the server's key, gives it this token
// The next run without them takes them away again.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const FORMAT = 'researchbase-cloudflare/1';
const NAME = /^[a-z][a-z0-9-]{2,40}$/;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const RESTORED_TO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** The address Cloudflare gives a worker: its name, then the account's subdomain. */
const ORIGIN = (name) => new RegExp(`https://${name}\\.[a-z0-9-]{1,63}\\.workers\\.dev`, 'i');

export class Stop extends Error {}

/** Node.js 22.13 or later, as the guide says: older ones lack what wrangler and the script use (review R4-3-11). */
export function nodeProblem(version = process.versions.node) {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 13) ? null : `This is Node.js ${version}. The script needs Node.js 22.13 or later: install the current one from nodejs.org with its default choices, open a new terminal, and run it again.`;
}

/** Text without the terminal's colour codes. */
export function plain(text) {
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

/**
 * What to do about a file of the folder that is missing or changed. Before the server is at Cloudflare, preparing the
 * folder again is right. Once it is there, a new folder would bring a new key and shut every member out (review R4-3-01):
 * the file must be put back as it was.
 */
function remedy(deployed) {
  return deployed
    ? 'This server is already at Cloudflare: put back the copy of the folder you kept (CLOUDFLARE_SETUP.md, "The folder or its key is lost"). Do not prepare a new folder for it: a new folder has a new key, and every member would be shut out.'
    : 'Prepare the folder again in ResearchBase rather than changing the file.';
}

/** deploy-state.json: what this folder already did at Cloudflare. A file changed by hand is refused, never guessed at. */
export function readState(dir) {
  const file = path.join(dir, 'deploy-state.json');
  if (!fs.existsSync(file)) return {};
  let st;
  try { st = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { st = null; }
  const ok = st && typeof st === 'object' && !Array.isArray(st)
    && (st.databaseId === undefined || (typeof st.databaseId === 'string' && /^[0-9a-f-]{36}$/i.test(st.databaseId)))
    && (st.bucket === undefined || typeof st.bucket === 'string')
    && (st.origin === undefined || (typeof st.origin === 'string' && /^https:\/\/[a-z0-9.-]+$/i.test(st.origin)))
    && (st.secrets === undefined || typeof st.secrets === 'boolean')
    && (st.sending === undefined || typeof st.sending === 'boolean')
    && (st.adopting === undefined || st.adopting === true)
    && (st.adopted === undefined || st.adopted === true);
  if (!ok) throw new Stop('deploy-state.json is not as this script wrote it. Put back the copy you kept, or ask for help: deleting it would make the script take an existing server for a new one.');
  return st;
}

/** The exact version of wrangler, from the package.json beside this script, which an upgrade replaces with it. */
export function wantedWrangler(dir) {
  let v;
  try { v = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))?.dependencies?.wrangler; } catch { v = null; }
  if (typeof v !== 'string' || !VERSION.test(v)) throw new Stop('package.json does not name one exact version of wrangler. Upgrade the folder in ResearchBase (Upgrade a server I prepared) rather than changing the file.');
  return v;
}

/** settings.json, checked with the same patterns as the application: changed by hand to hold anything else, it is refused. */
export function readSettings(dir, deployed = false) {
  let s;
  try {
    s = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  } catch {
    throw new Stop(`settings.json cannot be read. ${remedy(deployed)}`);
  }
  const bad = (what) => new Stop(`settings.json: ${what}. ${remedy(deployed)}`);
  if (!s || typeof s !== 'object' || s.format !== FORMAT) throw bad('this is not a folder ResearchBase prepared for Cloudflare');
  if (typeof s.name !== 'string' || !NAME.test(s.name)) throw bad('the name must be 3 to 41 lower-case letters, digits or dashes, starting with a letter');
  if (!Number.isSafeInteger(s.storageQuotaBytes) || s.storageQuotaBytes < 1 || s.storageQuotaBytes > 10_000_000_000_000) throw bad('the storage limit is not a whole number of bytes');
  if (typeof s.compatibilityDate !== 'string' || !DATE.test(s.compatibilityDate)) throw bad('the compatibility date is not of the form 2026-12-01');
  if (s.signIn !== 'key') throw bad('the sign-in is not "key"');
  return { name: s.name, storageQuotaBytes: s.storageQuotaBytes, compatibilityDate: s.compatibilityDate };
}

/** The server's own program, which every run deploys. */
export function checkServer(dir) {
  if (!fs.existsSync(path.join(dir, 'server', 'worker.mjs'))) throw new Stop('server/worker.mjs is missing. Upgrade the folder in ResearchBase (Upgrade a server I prepared): that puts the server back and keeps its key.');
}

/**
 * The three secrets, each of its form. Read only by the run that stores them: once they are at Cloudflare, the folder
 * may keep its copies elsewhere, and later runs (`--closed`, an upgrade) do without them (review R4-3-01).
 */
export function readSecrets(dir, deployed = false) {
  const text = (f) => {
    try {
      return fs.readFileSync(path.join(dir, f), 'utf8').trim();
    } catch {
      throw new Stop(`${f} is missing. ${remedy(deployed)}`);
    }
  };
  const key = text('server-key.json');
  let jwk;
  try { jwk = JSON.parse(key); } catch { jwk = null; }
  if (!jwk || jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.d !== 'string' || typeof jwk.x !== 'string') throw new Stop(`server-key.json is not the server’s key. ${remedy(deployed)}`);
  const token = text('operator.token');
  if (!TOKEN.test(token)) throw new Stop(`operator.token is not the operator’s token. ${remedy(deployed)}`);
  const creator = text('creator-code.sha256');
  if (!HEX64.test(creator)) throw new Stop(`creator-code.sha256 is not a hash of the creator’s code. ${remedy(deployed)}`);
  return { RB_SERVER_KEY: key, RB_OPERATOR_TOKEN: token, RB_CREATOR_CODE: creator };
}

/** `--closed` and `--restored-to <time>`, for one run; anything else is refused. */
export function readOptions(args) {
  const o = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--closed' && !o.closed) o.closed = true;
    else if (a === '--restored-to' && !o.restoredTo && RESTORED_TO.test(args[i + 1] ?? '')) o.restoredTo = args[++i];
    else if (a === '--restored-to') throw new Stop('--restored-to needs the time the database went back to, in UTC with its Z, such as 2027-01-31T08:00:00Z.');
    else if (a === '--store-secrets' && !o.storeSecrets) o.storeSecrets = true;
    else if (a === '--adopt' && !o.adopt) o.adopt = true;
    else throw new Stop(`node deploy.mjs takes nothing but --closed, --restored-to <time>, --store-secrets or --adopt, not ${a}. The guide says when.`);
  }
  if ([o.closed, o.restoredTo, o.storeSecrets, o.adopt].filter(Boolean).length > 1) throw new Stop('Give one of --closed, --restored-to, --store-secrets and --adopt at a time: the guide has them as separate steps.');
  return o;
}

/** wrangler.jsonc, as this folder's settings and what exists make it, with a run's options. It holds no secret. */
export function wranglerConfig(s, state, run = {}) {
  const config = {
    name: s.name,
    main: 'server/worker.mjs',
    no_bundle: true,
    compatibility_date: s.compatibilityDate,
    d1_databases: [{ binding: 'DB', database_name: s.name, database_id: state.databaseId ?? 'not-created-yet' }],
    r2_buckets: [{ binding: 'FILES', bucket_name: `${s.name}-files` }],
    triggers: { crons: ['17 3 * * *'] },
    vars: {
      RB_SIGN_IN: 'key', RB_STORAGE_QUOTA_BYTES: String(s.storageQuotaBytes), ...(state.origin ? { RB_SERVER_PUBLIC_ORIGIN: state.origin } : {}),
      ...(run.closed ? { RB_CLOSED: '1' } : {}), ...(run.restoredTo ? { RB_RESTORED_TO: run.restoredTo } : {}),
    },
  };
  return `// Written by deploy.mjs from settings.json and deploy-state.json. Run node deploy.mjs again rather than changing it.\n${JSON.stringify(config, null, 2)}\n`;
}

/** npm's own program, run by this Node without a shell: `npm` itself is a .cmd file on Windows (ADR52S-05). */
export function findNpm(execPath = process.execPath, env = process.env) {
  const tries = [
    env.npm_execpath && /npm-cli\.js$/.test(env.npm_execpath) ? env.npm_execpath : null,
    path.join(path.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].filter(Boolean);
  const found = tries.find((f) => fs.existsSync(f));
  if (!found) throw new Stop('npm, which comes with Node.js, was not found beside this Node.js. Install Node.js from nodejs.org with its default choices, then run this again.');
  return found;
}

/**
 * Runs a program as this Node, with arguments as a list, never through a shell. `input` goes to its standard input;
 * otherwise the person answers it in this terminal. Its output is shown as it comes and kept only in memory.
 */
function run(args, o = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: o.cwd, shell: false, windowsHide: false,
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
      // `terminal`: the program has this terminal to itself and may ask questions. Otherwise its output is shown as it
      // comes and kept in memory to be read; wrangler then asks nothing (it asks only where both ends are a terminal).
      stdio: o.terminal ? 'inherit' : [o.input === undefined ? 'inherit' : 'pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let stdout = '';
    child.stdout?.on('data', (d) => { out += d; stdout += d; if (!o.quiet) process.stdout.write(d); });
    child.stderr?.on('data', (d) => { out += d; if (!o.quiet) process.stderr.write(d); });
    if (o.input !== undefined) child.stdin.end(o.input);
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out: plain(out), stdout: plain(stdout) }));
  });
}

/**
 * One step; a step that fails stops the script, with its words. A quiet step's output was kept, not shown: on failure
 * it is shown then (review R4-3-04). It holds no secret: they go to wrangler's standard input, which it does not print.
 */
async function step(args, words, o = {}) {
  const r = await run(args, o);
  if (r.code !== 0) {
    const kept = 'run node deploy.mjs again: what was done is kept.';
    const said = !o.quiet ? ` Read what it said above, correct it, and ${kept}`
      : r.out.trim() ? `\nCloudflare's program said:\n${r.out.trim()}\n\nCorrect that, and ${kept}`
        : ` Cloudflare's program said nothing. Check this computer's connection to the internet, and ${kept}`;
    throw new Stop(`${words} did not work (exit code ${r.code}).${said}`);
  }
  return o.stdout ? r.stdout : r.out;
}

function saveState(dir, state) {
  fs.writeFileSync(path.join(dir, 'deploy-state.json.new'), `${JSON.stringify(state, null, 2)}\n`);
  fs.renameSync(path.join(dir, 'deploy-state.json.new'), path.join(dir, 'deploy-state.json'));
}

/** Reads `/v1/health` until it answers, or says what it answered. */
async function healthy(origin, fetchImpl = fetch, tries = 10, waitMs = 3000) {
  let last = '';
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetchImpl(`${origin}/v1/health`);
      const body = await r.json().catch(() => null);
      if (r.ok && body?.ok === true) return true;
      last = body?.code ? `${body.code}${body.message ? `: ${body.message}` : ''}` : `HTTP ${r.status}`;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, waitMs));
  }
  throw new Stop(`The server at ${origin} did not answer that it is ready (${last}). Wait a minute and run node deploy.mjs again; if it stays, the guide says what each answer means.`);
}

export async function deploy(dir, o = {}) {
  const say = o.say ?? ((t) => console.log(t));
  const old = nodeProblem();
  if (old) throw new Stop(old);
  const state = readState(dir);
  const s = readSettings(dir, Boolean(state.secrets));
  checkServer(dir);
  const want = wantedWrangler(dir);
  if ((o.run?.closed || o.run?.restoredTo || o.run?.storeSecrets) && !state.secrets) throw new Stop('This server was not put at Cloudflare yet. Run node deploy.mjs without options first.');
  if (o.run?.adopt && (state.secrets || state.sending)) throw new Stop('This folder already put its own secrets at Cloudflare. --adopt is for a new folder, prepared because the one that put the server there is lost.');
  // An adopted folder never held its server's key: storing "its" secrets would replace the server's key and creator's
  // code, and shut every member out (review R4-3b-02).
  if (o.run?.storeSecrets && state.adopted) throw new Stop('This folder adopted its server and never held its key, so it has no secrets of the server to store again; nothing was changed. --store-secrets is for the folder that first put the server there.');
  if (state.adopted) for (const f of ['server-key.json', 'creator-code.sha256']) fs.rmSync(path.join(dir, f), { force: true });
  // An adoption that stopped part-way goes on as one: it never becomes a first run, which would send this folder's key.
  const adopt = Boolean(o.run?.adopt) || state.adopting === true;
  // `--store-secrets` puts this folder's secrets back, where the server was given others (CLOUDFLARE_SETUP.md, "The
  // folder or its key is lost"): it needs the three files, as the first run does.
  const secrets = state.secrets && !o.run?.storeSecrets ? null : readSecrets(dir, Boolean(state.secrets));

  // Cloudflare's program, at the version the lock file names: installed once, from the lock file only.
  const wranglerDir = path.join(dir, 'node_modules', 'wrangler');
  const installed = () => { try { return JSON.parse(fs.readFileSync(path.join(wranglerDir, 'package.json'), 'utf8')).version; } catch { return null; } };
  if (installed() !== want) {
    say(`1. Installing Cloudflare's program, wrangler ${want}, in this folder …`);
    await step([findNpm(), 'ci', '--no-audit', '--no-fund'], 'Installing wrangler', { cwd: dir, terminal: true });
    if (installed() !== want) throw new Stop(`node_modules holds wrangler ${installed() ?? 'nothing'}, not ${want}. Delete the node_modules folder and run node deploy.mjs again.`);
  }
  const wrangler = (...args) => [path.join(wranglerDir, 'bin', 'wrangler.js'), ...args];

  say('2. Signing in to your Cloudflare account. Your browser opens Cloudflare’s own page; ResearchBase never sees it.');
  const who = await run(wrangler('whoami'), { cwd: dir, quiet: true });
  if (who.code !== 0 || /not authenticated|not logged in/i.test(who.out)) await step(wrangler('login'), 'Signing in to Cloudflare', { cwd: dir, terminal: true });

  // A server of this name may already run in this account, put there by another folder (review R4-3-01). Storing this
  // folder's secrets would give it a new key and shut every member out, so before anything is made or sent, the
  // server's secrets are listed. A folder that sent its own before (`sending`) and lost the answer goes on.
  if (!state.secrets && !state.sending) {
    const r = await run(wrangler('secret', 'list', '--name', s.name, '--format', 'json'), { cwd: dir, quiet: true });
    if (r.code === 0) {
      let names;
      try { names = JSON.parse(r.stdout.slice(r.stdout.indexOf('['))).map((x) => x?.name); } catch { throw new Stop('Cloudflare’s list of the server’s secrets could not be read. Run node deploy.mjs again.'); }
      if (adopt && !names.includes('RB_SERVER_KEY')) throw new Stop(`The server named "${s.name}" in this Cloudflare account has no key of its own, so there is nothing to adopt. Run node deploy.mjs without --adopt.`);
      if (!adopt && names.some((n) => n in secrets)) {
        throw new Stop(`A server named "${s.name}" already runs in this Cloudflare account, with its own key. This folder would give it a new key, and every member of its group would be shut out, so nothing was changed.\n`
          + `- If it is your group's server, run node deploy.mjs in the folder that put it there, or put back the copy of that folder you kept.\n`
          + `- If it is another server, prepare a new folder in ResearchBase with another name.\n`
          + `- If it is your group's server and its folder is lost with every copy, CLOUDFLARE_SETUP.md says how to adopt it ("The folder or its key is lost").`);
      }
    } else if (adopt && /Worker "[^"]*" not found/.test(r.out)) {
      throw new Stop(`There is no server named "${s.name}" in this Cloudflare account, so there is nothing to adopt. Check that you signed in to the right account and gave the same name.`);
    } else if (!/Worker "[^"]*" not found/.test(r.out)) {
      throw new Stop(`Asking Cloudflare whether a server named "${s.name}" already exists did not work (exit code ${r.code}).\nCloudflare's program said:\n${r.out.trim()}\n\nCorrect that, and run node deploy.mjs again.`);
    }
  }

  if (adopt && !state.adopting && !state.secrets) {
    state.adopting = true;
    saveState(dir, state);
  }

  fs.writeFileSync(path.join(dir, 'wrangler.jsonc'), wranglerConfig(s, state));
  if (!state.databaseId) {
    say(`3. The database "${s.name}" …`);
    const find = async () => {
      const list = await step(wrangler('d1', 'list', '--json'), 'Listing your databases', { cwd: dir, quiet: true, stdout: true });
      let rows;
      try { rows = JSON.parse(list.slice(list.indexOf('['))); } catch { throw new Stop('Cloudflare’s list of databases could not be read. Run node deploy.mjs again.'); }
      return rows.find((d) => d.name === s.name)?.uuid ?? null;
    };
    let id = await find();
    if (!id && adopt) throw new Stop(`The server's database "${s.name}" is not in this account, so nothing was adopted. Check that you signed in to the right account.`);
    if (!id) {
      await step(wrangler('d1', 'create', s.name), 'Creating the database', { cwd: dir });
      id = await find();
    }
    if (!id) throw new Stop('The database was not found after it was created. Run node deploy.mjs again.');
    state.databaseId = id;
    saveState(dir, state);
    fs.writeFileSync(path.join(dir, 'wrangler.jsonc'), wranglerConfig(s, state));
  }
  if (!state.bucket) {
    const bucket = `${s.name}-files`;
    say(`4. The storage for files, "${bucket}". If Cloudflare says R2 is not switched on, switch it on in its dashboard and run this again.`);
    const list = await step(wrangler('r2', 'bucket', 'list'), 'Listing your buckets', { cwd: dir, quiet: true });
    const there = new RegExp(`(^|\\s)name:\\s*${bucket}\\s*$`, 'm').test(list);
    if (!there && adopt) throw new Stop(`The server's storage "${bucket}" is not in this account, so nothing was adopted. Check that you signed in to the right account.`);
    if (!there) await step(wrangler('r2', 'bucket', 'create', bucket), 'Creating the bucket', { cwd: dir });
    state.bucket = bucket;
    saveState(dir, state);
  }
  if (!state.origin) {
    say(adopt
      ? '5. A first deployment, to learn the server’s address. From now until step 8, the group’s server answers that it is not ready: if this stops, correct what it says and run node deploy.mjs --adopt again soon.'
      : '5. A first deployment, to learn the server’s address.');
    const out = await step(wrangler('deploy'), 'The first deployment (if Cloudflare asks for a workers.dev name, choose one in its dashboard under Workers, then run this again)', { cwd: dir });
    const origin = ORIGIN(s.name).exec(out)?.[0]?.toLowerCase();
    if (!origin) throw new Stop('Cloudflare did not say the server’s address. Open your Cloudflare dashboard, Workers, and check that the server is there; then run node deploy.mjs again.');
    state.origin = origin;
    saveState(dir, state);
    fs.writeFileSync(path.join(dir, 'wrangler.jsonc'), wranglerConfig(s, state));
  }
  if (!state.secrets && adopt) {
    // The server keeps its key, which every member's computer knows, and its creator's code. Only the operator's
    // token is this folder's, so that backups work again. This folder's own key and hash were never used: they go, so
    // that nobody takes them for the server's.
    say('6. Keeping the server’s own key, and giving it this folder’s operator’s token …');
    await step(wrangler('secret', 'bulk'), 'Storing the operator’s token', { cwd: dir, input: JSON.stringify({ RB_OPERATOR_TOKEN: secrets.RB_OPERATOR_TOKEN }), quiet: true });
    state.secrets = true;
    state.adopted = true;
    delete state.adopting;
    saveState(dir, state);
    for (const f of ['server-key.json', 'creator-code.sha256']) fs.rmSync(path.join(dir, f), { force: true });
  }
  if (!state.secrets) {
    say('6. The server’s key, the operator’s token and the hash of the creator’s code, as secrets of the server …');
    state.sending = true;
    saveState(dir, state);
    await step(wrangler('secret', 'bulk'), 'Storing the secrets', { cwd: dir, input: JSON.stringify(secrets), quiet: true });
    state.secrets = true;
    delete state.sending;
    saveState(dir, state);
  }
  if (o.run?.storeSecrets) {
    say('6. Storing this folder’s key, the operator’s token and the hash of the creator’s code again, as secrets of the server …');
    await step(wrangler('secret', 'bulk'), 'Storing the secrets', { cwd: dir, input: JSON.stringify(secrets), quiet: true });
  }
  const once = o.run ?? {};
  fs.writeFileSync(path.join(dir, 'wrangler.jsonc'), wranglerConfig(s, state, once));
  say(`7. Deploying the server with its address, ${state.origin}${once.closed ? ', closed: it answers nobody' : once.restoredTo ? `, told that its database went back to ${once.restoredTo}` : ''} …`);
  await step(wrangler('deploy'), 'The deployment', { cwd: dir });
  if (once.closed) {
    say(`\nThe server at ${state.origin} is closed and answers nobody. Go on with the guide; run node deploy.mjs without --closed to open it again.`);
    return state.origin;
  }
  say('8. Asking the server whether it is ready …');
  await healthy(o.healthBase ?? state.origin, o.fetch, o.tries, o.waitMs);
  if (state.adopted) {
    say(`\nDone. This folder now looks after the server at:\n\n    ${state.origin}\n\nIts group already exists, so there is nothing to paste in ResearchBase: you may choose Forget ${s.name} there. The server kept its own key, so this folder holds none.\nKeep a copy of this whole folder, with operator.token and deploy-state.json, in a safe place apart from this computer; the README says why.`);
    return state.origin;
  }
  say(`\nDone. The server's address is:\n\n    ${state.origin}\n\nPaste it in ResearchBase, in the window that prepared this folder.\nKeep a copy of this whole folder, with server-key.json and operator.token, in a safe place apart from this computer; the README says why.`);
  return state.origin;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  Promise.resolve().then(() => readOptions(process.argv.slice(2))).then((run) => deploy(dir, { run, ...(process.env.RB_TEST_DEPLOY_HEALTH ? { healthBase: process.env.RB_TEST_DEPLOY_HEALTH, waitMs: 50 } : {}) })).catch((e) => {
    console.error(`\n${e instanceof Stop ? e.message : `Something unexpected happened: ${e instanceof Error ? e.message : String(e)}`}`);
    process.exitCode = 1;
  });
}
