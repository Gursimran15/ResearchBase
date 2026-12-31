import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import type { KeyPort } from '../group';
import { deviceIdOf, formOf, publicOf, signWith, type PublicKeys } from '../identity';
import { openWrap } from '../wrap';

/**
 * A stand-in for the main process's `FolderKeys` (apps/desktop/electron/folderKeys.ts) in core tests: the same rules
 * (a new key for each attempt, only its own forms signed, one request per key), with the keys in memory.
 */
export function memoryKeys(): KeyPort & { refused: number } {
  const held = new Map<string, { group: string; sign: KeyObject; box: KeyObject; keys: PublicKeys; requested: boolean }>();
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
