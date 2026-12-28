import fs from 'node:fs';
// Bundles the group server into dist/server.mjs (docs/V02_PLAN.md), run with `node dist/server.mjs`.
import { build } from 'rolldown';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
await build({
  input: path.join(here, 'src', 'node', 'main.ts'),
  platform: 'node',
  external: [/^node:/],
  logLevel: 'warn',
  output: { file: path.join(here, 'dist', 'server.mjs'), format: 'esm', sourcemap: true },
});
// The trial for one computer: the server and a sign-in with a code (src/node/trial.ts).
await build({
  input: path.join(here, 'src', 'node', 'trialMain.ts'),
  platform: 'node',
  external: [/^node:/],
  logLevel: 'warn',
  output: { file: path.join(here, 'dist', 'trial.mjs'), format: 'esm', sourcemap: true },
});
// The same server for Cloudflare Workers (docs/CLOUDFLARE_SETUP.md): one module without anything of Node.
await build({
  input: path.join(here, 'src', 'hosted', 'worker.ts'),
  platform: 'browser',
  resolve: { conditionNames: ['workerd', 'worker', 'import'] },
  logLevel: 'warn',
  output: { file: path.join(here, 'dist', 'worker.mjs'), format: 'esm', sourcemap: 'hidden', minify: true },
});
// What the administrator's wizard writes beside the server for Cloudflare (ADR 0052 §4): copied as they are.
fs.mkdirSync(path.join(here, 'dist', 'cloudflare'), { recursive: true });
for (const f of ['deploy.mjs', 'package.json', 'package-lock.json', 'README.txt']) fs.copyFileSync(path.join(here, 'cloudflare', f), path.join(here, 'dist', 'cloudflare', f));
console.log('built dist/server.mjs, dist/trial.mjs and dist/worker.mjs, and copied dist/cloudflare');
