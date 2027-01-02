#!/usr/bin/env node
// Signs a release for the updater (ADR 0064 §9.1 to §9.3, D-236): the manifest of the files GitHub's run produced, as
// `publish.py record` wrote them down, and its Ed25519 signature. Node's own crypto; no dependency.
//
//   node tools/public/sign_release.mjs keygen --out FILE
//       makes a new signing key in FILE (never over an existing file) and prints only its public half and fingerprint,
//       to be put in packages/core/src/update/updateKeys.ts. The owner runs this; nobody else sees the key.
//   node tools/public/sign_release.mjs public
//       prints the public half and the fingerprint of the key whose path RB_RELEASE_SIGNING_KEY gives.
//   node tools/public/sign_release.mjs sign --record FILE --out DIR
//       writes ResearchBase-<version>-release.json and its .sig into DIR, signed with the key whose path
//       RB_RELEASE_SIGNING_KEY gives. Prints only the key's fingerprint and the signature's SHA-256.
//   node tools/public/sign_release.mjs verify --manifest FILE --signature FILE --keys FILE
//       checks the signature under the keys of an updateKeys.ts; prints the id of the key that signed, or refuses.
//
// The key's path is read from the environment only, never from an argument, and neither the key nor its path is
// printed or written anywhere.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

class Refused extends Error {}

/** The 32 bytes of an Ed25519 public key, in base64, and a short fingerprint of them. */
function describe(publicKey) {
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { publicKey: raw.toString('base64'), fingerprint: `sha256:${createHash('sha256').update(raw).digest('hex').slice(0, 16)}` };
}

function signingKey() {
  const at = process.env.RB_RELEASE_SIGNING_KEY;
  if (!at) throw new Refused('RB_RELEASE_SIGNING_KEY does not name the signing key’s file.');
  let key;
  try {
    key = createPrivateKey(fs.readFileSync(at));
  } catch {
    throw new Refused('The file RB_RELEASE_SIGNING_KEY names is not a private key that can be read.');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Refused('The signing key is not an Ed25519 key.');
  return key;
}

/** The release's files as `publish.py record` wrote them: the version, and each file's SHA-256, size and name. */
export function readRecord(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const head = /^# The release v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?), as GitHub shows it$/.exec(lines[0] ?? '');
  if (!head) throw new Refused('This is not a release record of publish.py.');
  const at = lines.indexOf('files (SHA-256, bytes, name):');
  if (at < 0) throw new Refused('The record lists no files.');
  const files = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.trim()) continue;
    const m = /^([0-9a-f]{64}) {2}(\d+) {2}(\S.*)$/.exec(line);
    if (!m) throw new Refused(`A line of the record cannot be read: ${line.slice(0, 60)}`);
    files.push({ name: m[3], sha256: m[1], size: Number(m[2]) });
  }
  return { version: head[1], files };
}

/**
 * Files a release carries beside its packages, which the application never installs: covered by SHA256SUMS.txt only,
 * not by the update manifest (ADR 0064 §9.1, review R7-3-01). publish.py names the same two.
 */
export const BESIDE_PACKAGES = ['server.mjs', 'server-THIRD_PARTY_NOTICES.txt'];

/**
 * The manifest of a record: every package of the version (`ResearchBase-<version>-…`), and nothing else. The sums, the
 * videos, the manifest itself and the files beside the packages are left out by name; any other file is a refusal.
 */
export function manifestOf(record) {
  const own = `ResearchBase-${record.version}-release.json`;
  const files = record.files
    .filter((f) => f.name !== 'SHA256SUMS.txt' && !/^tutorial-.*\.mp4$/.test(f.name) && f.name !== own && f.name !== `${own}.sig` && !BESIDE_PACKAGES.includes(f.name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (!files.length) throw new Refused('The record has no package to sign.');
  for (const f of files) {
    if (!f.name.startsWith(`ResearchBase-${record.version}-`)) throw new Refused(`${f.name} is not a file of ${record.version}; nothing was signed.`);
  }
  const name = own;
  const bytes = Buffer.from(`${JSON.stringify({ tag: `v${record.version}`, version: record.version, files }, null, 2)}\n`);
  return { name, bytes };
}

/** The text with its comments taken out, where they are outside quoted strings (a key's base64 may hold `//`). */
function withoutComments(text) {
  let out = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === '`') {
      quote = c;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 1;
      out += ' ';
    } else out += c;
  }
  return out;
}

/**
 * The keys an updateKeys.ts carries, read from its text without running it (reviews R7-3-06, R7-3b-02): comments are
 * taken out wherever they are outside quoted strings; the list must be declared once, at a line's start; each entry must
 * be `{ id, publicKey }` in either quote, with a unique id and a canonical base64 Ed25519 key of 32 bytes, as the
 * application reads it (manifest.ts, publicKeyOf). Anything else is refused rather than read in part. A core test
 * compares this with UPDATE_KEYS.
 */
export function keysIn(text) {
  const code = withoutComments(text);
  const declared = [...code.matchAll(/^export const UPDATE_KEYS: readonly UpdateKey\[\] = \[([\s\S]*?)\];/gm)];
  if (declared.length !== 1) throw new Refused(declared.length ? 'The keys file declares UPDATE_KEYS more than once.' : 'The keys file has no UPDATE_KEYS list.');
  const body = declared[0][1];
  const keys = [...body.matchAll(/\{\s*id:\s*(['"])([A-Za-z0-9_-]+)\1\s*,\s*publicKey:\s*(['"])([A-Za-z0-9+/]{43}=)\3\s*,?\s*\}/g)].map((m) => ({ id: m[2], publicKey: m[4] }));
  if (keys.length !== (body.match(/\{/g) ?? []).length) throw new Refused('The keys file lists a key in a form this tool does not read.');
  for (const k of keys) {
    const raw = Buffer.from(k.publicKey, 'base64');
    if (raw.length !== 32 || raw.toString('base64') !== k.publicKey) throw new Refused(`The key ${k.id} is not a canonical Ed25519 public key; the application would not accept it.`);
  }
  if (new Set(keys.map((k) => k.id)).size !== keys.length) throw new Refused('The keys file names two keys alike.');
  return keys;
}

export function verifySignature(manifest, signatureText, keys) {
  const signature = Buffer.from(signatureText.trim(), 'base64');
  if (signature.length !== 64) throw new Refused('The signature is not an Ed25519 signature in base64.');
  for (const k of keys) {
    const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(k.publicKey, 'base64')]), format: 'der', type: 'spki' });
    if (verify(null, manifest, key, signature)) return k.id;
  }
  throw new Refused(keys.length ? 'The signature is not made by any of the keys.' : 'The keys file carries no key.');
}

function option(args, name) {
  const at = args.indexOf(name);
  if (at < 0 || !args[at + 1]) throw new Refused(`${name} is missing.`);
  return args[at + 1];
}

function main(args) {
  const [command, ...rest] = args;
  if (command === 'keygen') {
    const out = option(rest, '--out');
    if (fs.existsSync(out)) throw new Refused('That file exists already; a key is never written over another.');
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    fs.writeFileSync(out, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' });
    const d = describe(publicKey);
    console.log(`made a signing key; public key ${d.publicKey}, fingerprint ${d.fingerprint}`);
    return;
  }
  if (command === 'public') {
    const d = describe(createPublicKey(signingKey()));
    console.log(`public key ${d.publicKey}, fingerprint ${d.fingerprint}`);
    return;
  }
  if (command === 'sign') {
    const key = signingKey();
    const m = manifestOf(readRecord(fs.readFileSync(option(rest, '--record'), 'utf8')));
    const out = option(rest, '--out');
    fs.mkdirSync(out, { recursive: true });
    const signature = sign(null, m.bytes, key).toString('base64');
    fs.writeFileSync(path.join(out, m.name), m.bytes);
    fs.writeFileSync(path.join(out, `${m.name}.sig`), signature);
    const files = (JSON.parse(m.bytes.toString()).files ?? []).length;
    console.log(`signed ${m.name} (${files} files) with the key ${describe(createPublicKey(key)).fingerprint}; signature SHA-256 ${createHash('sha256').update(signature).digest('hex')}`);
    return;
  }
  if (command === 'verify') {
    const id = verifySignature(fs.readFileSync(option(rest, '--manifest')), fs.readFileSync(option(rest, '--signature'), 'utf8'), keysIn(fs.readFileSync(option(rest, '--keys'), 'utf8')));
    console.log(`verified by the key ${id}`);
    return;
  }
  throw new Refused('Say keygen, public, sign or verify.');
}

if (path.basename(process.argv[1] ?? '') === 'sign_release.mjs') {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Refused ? `refused: ${e.message}` : `failed: ${e?.name ?? 'error'}`);
    process.exit(1);
  }
}
