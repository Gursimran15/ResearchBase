import { createPrivateKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import type { KeyPort } from '../group';
import { deviceIdOf, formOf, publicOf, signWith, type PublicKeys } from '../identity';
import { openWrap } from '../wrap';

/** A computer's keys as a test fixture keeps them: PKCS #8, DER in base64 (the rc.6 fixture, review R7-4-06). */
export interface KeptKey { device: string; group: string; sign: string; box: string; keys: PublicKeys }

/**
 * A stand-in for the main process's `FolderKeys` (apps/desktop/electron/folderKeys.ts) in core tests: the same rules
 * (a new key for each attempt, only its own forms signed, one request per key), with the keys in memory. `kept` are
 * keys an earlier run made, as the main process keeps them between starts; their requests were already made.
 */
export function memoryKeys(kept: readonly KeptKey[] = []): KeyPort & { refused: number } {
  const held = new Map<string, { group: string; sign: KeyObject; box: KeyObject; keys: PublicKeys; requested: boolean }>();
  const key = (b64: string) => createPrivateKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'pkcs8' });
  for (const k of kept) held.set(k.device, { group: k.group, sign: key(k.sign), box: key(k.box), keys: k.keys, requested: true });
  const port = {
    refused: 0,
    async make(group: string) {
      const sign = generateKeyPairSync('ed25519');
      const box = generateKeyPairSync('x25519');
      const keys = { sign: publicOf(sign.publicKey), box: publicOf(box.publicKey) };
      const device = deviceIdOf(keys);
      held.set(device, { group, sign: sign.privateKey, box: box.privateKey, keys, requested: false });
      return { device, keys };
    },
    async sign(device: string, text: Buffer) {
      const e = held.get(device);
      const f = formOf(text);
      const o = f?.object;
      const own = !!e && !!o && (o.keys as PublicKeys | undefined)?.sign === e.keys.sign && (o.keys as PublicKeys | undefined)?.box === e.keys.box && (o.group === undefined || o.group === e.group)
        && (f!.form === 'statement' ? o.signer === device : f!.form === 'pack' ? o.device === device : o.group === e.group);
      if (!own || (f!.form === 'request' && e!.requested)) {
        port.refused++;
        throw new Error('refused');
      }
      if (f!.form === 'request') e!.requested = true;
      return signWith(e!.sign, f!.form, o!);
    },
    async unwrap(device: string, wrap: Uint8Array) {
      const e = held.get(device);
      return e ? (openWrap(e.box, wrap)?.payload ?? null) : null;
    },
  };
  return port;
}
