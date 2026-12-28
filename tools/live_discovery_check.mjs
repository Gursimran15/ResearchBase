// Discover against the real public services, on purpose (Run 4 W3; docs/RUN4_REMEDIATION_PLAN.md, W3). Not part of any test run.
// It sends the words "citation graph visualization" to OpenAlex, Crossref, arXiv and Semantic Scholar, and the arXiv identifier
// of one well-known public paper to Crossref and Semantic Scholar. No key is sent unless RB_LIVE_OPENALEX_KEY or RB_LIVE_S2_KEY
// is set for this run; keys are never printed. Prints the report as JSON. Usage: node tools/live_discovery_check.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const core = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'core');
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-live-')), 'report.json');
const r = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['vitest', 'run', '-c', 'vitest.live.config.ts'], { cwd: core, encoding: 'utf8', shell: process.platform === 'win32', env: { ...process.env, RB_LIVE_OUT: out } });
if (!fs.existsSync(out)) { process.stderr.write(`${r.stdout ?? ''}\n${r.stderr ?? ''}\nThe live check wrote no report.\n`); process.exit(1); }
console.log(fs.readFileSync(out, 'utf8'));
fs.rmSync(path.dirname(out), { recursive: true, force: true });
process.exit(r.status ?? 1);
