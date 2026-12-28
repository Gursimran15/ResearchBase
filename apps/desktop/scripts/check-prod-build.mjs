// Verifies that a production build (`npm run build`) contains neither the
// simulated core nor synthetic data (REQ-GEN-11: never present simulated
// functionality as working). Run after `npm run build`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../dist/', import.meta.url));
// The simulated core and its data, and demonstration wording that is compiled out with __RB_DEMO__ (review M1-02).
// Screens of features the core does not provide yet still carry demonstration wording in the bundle; they are not
// reachable in the application (capability-gated; the Electron visible-text test checks what a user can see), and
// are listed in KNOWN_ISSUES until each feature is real.
const forbidden = [
  'SimulatedCore', 'Synthetic Systems Lab', 'Simulated AI (prototype', 'Lattice: Learning Admission', 'ws-personal-ada', '10.5555/',
  'Go online (simulated)', 'Go offline (simulated)', 'Simulated AI', 'Reset the demonstration', 'Provider (simulated)', 'synthetic data is built separately',
  'persona switching exists only', 'This is not the demonstration', 'no simulated switch',
];
const files = [];
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(js|html|css)$/.test(f)) files.push(p);
  }
};
walk(dir);
let bad = 0;
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  for (const s of forbidden) {
    if (text.includes(s)) {
      console.error(`FOUND "${s}" in ${f}`);
      bad++;
    }
  }
}
if (files.length === 0) {
  console.error('No build output found. Run `npm run build` first.');
  process.exit(2);
}
console.log(`${files.length} files checked, ${bad} forbidden strings found.`);
process.exit(bad ? 1 : 0);
