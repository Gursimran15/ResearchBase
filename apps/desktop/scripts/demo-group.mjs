// A group on one computer, to look at (npm run demo:group -w @researchbase/desktop): the real group server, a sign-in
// service with three invented people, and the application twice, each with a library of its own. Nothing here is
// simulated but the people. Everything lies in a temporary folder, which is removed at the end; your library is not
// opened. Only the sign-in page, which belongs to the tests' sign-in service, asks Google for a font in your browser.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';

const app = path.resolve(import.meta.dirname, '..');
const server = path.resolve(app, '..', '..', 'packages', 'server');
const main = path.join(app, 'dist-electron', 'main.cjs');
const program = path.join(server, 'dist', 'server.mjs');
for (const [file, command] of [[main, 'npm run build:electron -w @researchbase/desktop'], [path.join(app, 'dist', 'index.html'), 'npm run build -w @researchbase/desktop'], [program, 'npm run build -w @researchbase/server']]) {
  if (!fs.existsSync(file)) throw new Error(`Build it first: ${command}`);
}

// Before anything is started: it throws where Electron is not installed.
const electron = createRequire(import.meta.url)('electron');

// The sign-in service of the tests is TypeScript: one module is made of it, where its packages are found. It is removed
// as soon as it is loaded, so that it is never taken for a part of the server (tools/notices.mjs).
const built = path.join(server, 'demo-sign-in.mjs');
const bundle = await rolldown({ input: path.join(server, 'src', 'testing', 'idp.ts'), platform: 'node', external: [/^node:/, 'oidc-provider'], logLevel: 'warn' });
let signIn;
try {
  await bundle.write({ file: built, format: 'esm' });
  signIn = await import(pathToFileURL(built).href);
} finally { fs.rmSync(built, { force: true }); }
const { startTestIdp, DESKTOP_CLIENT_ID } = signIn;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-demo-group-'));
const started = [];
let idp = null;
let ending = false;
async function end(code) {
  if (ending) return;
  ending = true;
  await Promise.all(started.map((p) => new Promise((ok) => { if (p.exitCode !== null || p.signalCode !== null || !p.pid) return ok(); p.once('exit', ok); p.kill(); })));
  await idp?.close().catch(() => undefined);
  // Windows lets go of files a moment after a program ended.
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch { console.error(`This folder could not be removed: ${root}`); code ||= 1; }
  process.exit(code);
}
// Ctrl+C, a closed console window, and whatever goes wrong below.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, () => void end(0));
for (const wrong of ['uncaughtException', 'unhandledRejection']) process.on(wrong, (e) => { console.error(e); void end(1); });

idp = await startTestIdp();
const port = await new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => ok(p)); }); });
const origin = `http://127.0.0.1:${port}`;
const run = (file, args, env) => {
  const own = { ...process.env, ...env };
  delete own.ELECTRON_RUN_AS_NODE;
  const p = spawn(file, args, { env: own, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(p);
  return p;
};

const s = run(process.execPath, [program], {
  RB_SERVER_DATA: path.join(root, 'server'), RB_SERVER_PORT: String(port), RB_SERVER_PUBLIC_ORIGIN: origin,
  RB_SERVER_OIDC_ISSUER: idp.issuer, RB_SERVER_OIDC_CLIENT_ID: DESKTOP_CLIENT_ID, RB_WORKSPACE_CREATORS: 'ada@example.org',
});
await new Promise((ok, no) => {
  let said = '';
  for (const o of [s.stdout, s.stderr]) o.on('data', (d) => { said += d; if (said.includes('listening')) ok(); });
  s.once('exit', () => no(new Error(`The server did not start.\n${said}`)));
});

const people = ['ada', 'ben'].map((who) => run(electron, [main], { RB_DATA_DIR: path.join(root, who) }));
console.log(`
Two windows open: the first is Ada's computer, the second Ben's. Nothing here reaches your own library.
All of it runs on this computer; only the sign-in page asks Google for a font.

  1. In both: continue locally. In the first: Sync and storage > Create a group on a server.
     Address: ${origin}     Name: any
     Your browser opens. Sign in as  ada  with any password.
  2. In the first: Members and projects > Invitations. Make one for  ben@example.org  and copy it.
     Make a project that the whole group sees.
  3. In the second: Join with an invitation. Paste it, and sign in as  ben.
  4. In the first: import a paper, share it with the project, then "Exchange now" in both.
     Write a note for the group in the second, and exchange again.
  5. In the first: remove Ben from the group. In the second: exchange, and see what stays.

Close both windows, or press Ctrl+C here, to end it and remove everything.
`);
let left = people.length;
for (const p of people) p.once('exit', () => { if (--left === 0) void end(0); });
