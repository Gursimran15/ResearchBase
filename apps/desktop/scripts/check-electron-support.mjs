// TC-PKG-03 "Electron major within the supported window" and ADR 0008's patch rule, against the public npm registry
// (a read-only query). Electron supports the latest three stable majors. A release also needs the pinned patch to have
// been public for seven days, unless a recorded security reason says otherwise (RB_ELECTRON_SECURITY_REASON).
//   node scripts/check-electron-support.mjs            development: reports, fails only outside the window
//   node scripts/check-electron-support.mjs --release  release: also fails on a patch younger than seven days
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pinned = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).devDependencies.electron.replace(/^[~^=]/, '');
const release = process.argv.includes('--release');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const times = JSON.parse(execFileSync(npm, ['view', 'electron', 'time', '--json'], { encoding: 'utf8', shell: process.platform === 'win32' }));
const stable = Object.keys(times).filter((v) => /^\d+\.\d+\.\d+$/.test(v));
const majors = [...new Set(stable.map((v) => Number(v.split('.')[0])))].sort((a, b) => b - a);
const supported = majors.slice(0, 3);
const major = Number(pinned.split('.')[0]);
const published = times[pinned] ? new Date(times[pinned]) : null;
const days = published ? (Date.now() - published.getTime()) / 86_400_000 : NaN;
const newest = stable.filter((v) => Number(v.split('.')[0]) === major).sort((a, b) => (times[a] < times[b] ? 1 : -1))[0];

console.log(`Electron ${pinned}: published ${published?.toISOString() ?? 'unknown'} (${days.toFixed(1)} days); supported majors ${supported.join(', ')}; newest ${major}.x is ${newest}`);
let failed = false;
if (!published) { console.error('The pinned version is not in the registry.'); failed = true; }
if (!supported.includes(major)) { console.error(`Electron ${major} is outside the supported window.`); failed = true; }
if (days < 7) {
  const reason = process.env.RB_ELECTRON_SECURITY_REASON;
  const text = `The pinned patch has been public for under seven days (ADR 0008)${reason ? `; security reason given: ${reason}` : ''}.`;
  if (release && !reason) { console.error(text); failed = true; } else console.log(text);
}
process.exit(failed ? 1 : 0);
