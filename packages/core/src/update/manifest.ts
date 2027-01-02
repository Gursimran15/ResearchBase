import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { compareVersions, formatVersion, parseVersion, releaseFileName, type UpdateTarget } from '@researchbase/domain/update/version';
import type { UpdateKey } from './updateKeys';

/**
 * A release's signed manifest (ADR 0064 §9.1, R7-1-08): the tag, the version, and for each file its name, SHA-256 and
 * size, in `ResearchBase-<version>-release.json`, with the Ed25519 signature of its exact bytes, in base64, in
 * `…-release.json.sig`. The updater takes the version and each file's digest and size from here only, never from what
 * the release page says.
 */
export interface ManifestFile {
  name: string;
  sha256: string;
  size: number;
}

export interface ReleaseManifest {
  tag: string;
  version: string;
  files: ManifestFile[];
}

/** The largest manifest, signature and release file the updater accepts. */
export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_SIGNATURE_BYTES = 1024;
export const MAX_FILE_BYTES = 1024 * 1024 * 1024;

const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

/** A key object for an Ed25519 public key's 32 bytes in base64, or null where it is not one. */
export function publicKeyOf(base64: string): KeyObject | null {
  const raw = Buffer.from(base64, 'base64');
  if (raw.length !== 32 || raw.toString('base64') !== base64) return null;
  try {
    return createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

/** The manifest, read strictly: exactly its three fields, each file named for the version, no name twice. */
export function parseManifest(bytes: Uint8Array): ReleaseManifest | { problem: string } {
  if (bytes.byteLength > MAX_MANIFEST_BYTES) return { problem: 'the release’s manifest is too large' };
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return { problem: 'the release’s manifest cannot be read' };
  }
  const bad = (what: string) => ({ problem: `the release’s manifest is not valid: ${what}` });
  if (!data || typeof data !== 'object' || Array.isArray(data)) return bad('not an object');
  const m = data as Record<string, unknown>;
  if (Object.keys(m).sort().join() !== 'files,tag,version') return bad('unexpected fields');
  if (typeof m.version !== 'string') return bad('no version');
  const v = parseVersion(m.version);
  if (!v || m.version.startsWith('v') || formatVersion(v) !== m.version) return bad('the version');
  if (m.tag !== `v${m.version}`) return bad('the tag does not name the version');
  if (!Array.isArray(m.files) || m.files.length < 1 || m.files.length > 64) return bad('the files');
  const names = new Set<string>();
  const files: ManifestFile[] = [];
  for (const f of m.files as unknown[]) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return bad('a file');
    const x = f as Record<string, unknown>;
    if (Object.keys(x).sort().join() !== 'name,sha256,size') return bad('a file’s fields');
    if (typeof x.name !== 'string' || !x.name.startsWith(`ResearchBase-${m.version}-`) || !/^[A-Za-z0-9._-]+$/.test(x.name) || names.has(x.name)) return bad('a file’s name');
    if (typeof x.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(x.sha256)) return bad('a file’s digest');
    if (typeof x.size !== 'number' || !Number.isSafeInteger(x.size) || x.size < 1 || x.size > MAX_FILE_BYTES) return bad('a file’s size');
    names.add(x.name);
    files.push({ name: x.name, sha256: x.sha256, size: x.size });
  }
  return { tag: m.tag, version: m.version, files };
}

export type Verified = { ok: true; manifest: ReleaseManifest; keyId: string } | { ok: false; why: string };

/**
 * The manifest, if its signature verifies under one of the keys and it reads strictly. The signature is checked on the
 * exact bytes before anything in them is believed.
 */
export function verifyManifest(bytes: Uint8Array, signature: Uint8Array, keys: readonly UpdateKey[]): Verified {
  if (keys.length === 0) return { ok: false, why: 'This version of ResearchBase carries no key to check updates with, so it installs none. Download the next version from its release page.' };
  if (signature.byteLength > MAX_SIGNATURE_BYTES) return { ok: false, why: 'The release’s signature is not valid.' };
  const sig = Buffer.from(new TextDecoder().decode(signature).trim(), 'base64');
  if (sig.length !== 64) return { ok: false, why: 'The release’s signature is not valid.' };
  const by = keys.find((k) => {
    const key = publicKeyOf(k.publicKey);
    return key !== null && verify(null, bytes, key, sig);
  });
  if (!by) return { ok: false, why: 'The release is not signed with a key this version of ResearchBase accepts. Nothing was installed.' };
  const manifest = parseManifest(bytes);
  if ('problem' in manifest) return { ok: false, why: `The release was signed, but ${manifest.problem}. Nothing was installed.` };
  return { ok: true, manifest, keyId: by.id };
}

/**
 * What the signed manifest must say of the release offered (§9.1): the same version and tag as offered, above the
 * running version, and a file for this installation under its exact name.
 */
export function checkOffered(manifest: ReleaseManifest, offered: { tag: string; version: string }, running: string, target: UpdateTarget): { ok: true; file: ManifestFile } | { ok: false; why: string } {
  if (manifest.version !== offered.version || manifest.tag !== offered.tag) {
    return { ok: false, why: `The release ${offered.tag} carries a manifest signed for ${manifest.tag}. It was refused, and nothing was installed.` };
  }
  const v = parseVersion(manifest.version);
  const now = parseVersion(running);
  if (!v || !now || compareVersions(v, now) <= 0) return { ok: false, why: `The signed version ${manifest.version} is not newer than this one, ${running}. Nothing was installed.` };
  const name = releaseFileName(manifest.version, target);
  const file = manifest.files.find((f) => f.name === name);
  if (!file) return { ok: false, why: `The release ${manifest.version} has no signed file for this kind of installation (${name}).` };
  return { ok: true, file };
}

/** Whether downloaded bytes are the signed file: its size first, then its SHA-256. */
export function checkFile(bytes: Uint8Array, file: ManifestFile): { ok: true } | { ok: false; why: string } {
  if (bytes.byteLength !== file.size) return { ok: false, why: `The download is ${bytes.byteLength} bytes, not the signed ${file.size}. It was deleted, and nothing was installed.` };
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== file.sha256) return { ok: false, why: 'The download’s SHA-256 differs from the signed one. It was deleted, and nothing was installed.' };
  return { ok: true };
}
