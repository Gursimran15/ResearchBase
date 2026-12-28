import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * A PDF in the core's hash-addressed file store, named by the core (never a path from the interface). The extractor
 * reads it from disk itself, so a large PDF is not copied through the core and the message port (review scenario 6:
 * a 400 MB import held the bytes in the core three times).
 */
export interface StoredFile {
  path: string;
  hash: string;
}

/** Reads a stored file and checks it against its hash; null if it is missing, unreadable or changed. */
export function readStoredFile(f: StoredFile): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/.test(f.hash) || !path.isAbsolute(f.path) || path.basename(f.path) !== f.hash) return null;
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(f.path);
  } catch {
    return null;
  }
  if (createHash('sha256').update(bytes).digest('hex') !== f.hash) return null;
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export const UNREADABLE = { ok: false, code: 'failed', message: 'The stored file could not be read, or it has changed since import.' } as const;
