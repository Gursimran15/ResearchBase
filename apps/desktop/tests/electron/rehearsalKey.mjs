// Makes the rehearsal's test key (ADR 0064 §9.6): an Ed25519 key for one run, its private half written to the file
// named (never over one), its public half printed, to be compiled into the rehearsal build as RB_REHEARSAL_KEY. It is
// not the owner's key: only a rehearsal build accepts it, and a rehearsal build is never published.
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';

const out = process.argv[2];
if (!out) throw new Error('Name the file for the private half.');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
fs.writeFileSync(out, privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 });
console.log(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'));
