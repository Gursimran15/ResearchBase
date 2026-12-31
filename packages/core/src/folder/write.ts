import { idOf, signedText, type Form, type PublicKeys } from './identity';
import { FolderError, type FolderFailure, type FolderFs } from './folderFs';
import { pathOf, type Place } from './layout';
import { deriveKeys, nameOf, sealObject } from './seal';

/**
 * What a device writes to a folder group (ADR 0062 §1, §9): its statements, packs and requests, signed by its key in the
 * main process (§8: the private key never reaches the core or the window) and sealed here, then kept in the replica's
 * own cache and written to the shared folder. A write the folder refuses now (offline, locked, full) is not lost: the
 * cache holds it, and `scan` publishes again what the folder lacks.
 */

/** Signs the exact text `signedText` gives; in the application, `FolderKeys.sign` over the host bridge. */
export type Signer = (text: Buffer) => Promise<string>;

export interface Author {
  group: string;
  device: string;
  keys: PublicKeys;
  sign: Signer;
}

const withSig = async (author: Author, form: Form, o: Record<string, unknown>) => {
  const sig = await author.sign(signedText(form, o));
  const signed = { ...o, sig };
  return { id: idOf(form, signed), object: signed };
};

/** A statement by the author (§1.2): `prev` its own last statement, `under` the statement granting the authority used. */
export const signStatement = (author: Author, f: { prev: string | null; under: string | null; body: Record<string, unknown> & { kind: string }; after?: readonly string[] }) =>
  withSig(author, 'statement', { v: 1, group: author.group, signer: author.device, keys: author.keys, prev: f.prev, under: f.under, body: f.body, ...(f.after ? { after: f.after } : {}) });

/** A pack of operations in one scope, sealed under one epoch (§1.3). */
export const signPack = (author: Author, f: { scope: string; epoch: string; prev: string | null; seq: number; under: string; ops: readonly unknown[]; heads?: readonly string[] }) =>
  withSig(author, 'pack', { v: 1, device: author.device, keys: author.keys, scope: f.scope, epoch: f.epoch, prev: f.prev, seq: f.seq, under: f.under, ops: f.ops, ...(f.heads ? { heads: f.heads } : {}) });

/** A new device's request (§7.3 step 4), carried inside an admitting statement once approved. */
export const signRequest = (author: Author, f: { name: string; invitation?: string; invite?: string }) =>
  withSig(author, 'request', { group: author.group, name: f.name, keys: author.keys, ...(f.invitation ? { invitation: f.invitation } : {}), ...(f.invite ? { invite: f.invite } : {}) });

/** Sealed bytes for each place: statements under the charter key, packs under their epoch's, requests under the invitation's. */
export const sealStatement = (charterKey: Uint8Array, o: unknown) => sealObject(deriveKeys(charterKey), 'statement', {}, o);
export const sealPack = (epochKey: Uint8Array, header: { scope: string; epoch: string }, o: unknown) => sealObject(deriveKeys(epochKey), 'pack', { epoch: header.epoch, scope: header.scope }, o);
export const sealRequest = (requestKey: Uint8Array, o: unknown) => sealObject(deriveKeys(requestKey), 'request', {}, o);

export interface Published {
  place: Place;
  name: string;
  /** Whether the shared folder took it now; if not, why. The cache holds it either way. */
  folder: 'written' | 'present' | FolderFailure;
}

/** Keeps sealed bytes in the cache under their own name, then writes them to the folder. Throws only if the cache refuses. */
export async function publish(cache: FolderFs, folder: FolderFs, place: Place, bytes: Uint8Array): Promise<Published> {
  const name = nameOf(bytes);
  const rel = pathOf(place, name);
  await cache.write(rel, bytes);
  try {
    return { place, name, folder: await folder.write(rel, bytes) };
  } catch (e) {
    return { place, name, folder: e instanceof FolderError ? e.failure : 'other' };
  }
}
