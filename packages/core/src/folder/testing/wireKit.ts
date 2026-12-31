import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { deviceIdOf, newRecoveryCode, publicOf, recoveryKey, signWith, type PublicKeys } from '../identity';

/** Test helpers: devices with real keys, and the signed forms of `wire.ts` built as a client would build them. */
export interface Dev { sign: KeyObject; box: KeyObject; keys: PublicKeys; id: string }
export const device = (): Dev => {
  const sign = generateKeyPairSync('ed25519');
  const box = generateKeyPairSync('x25519');
  const keys = { sign: publicOf(sign.publicKey), box: publicOf(box.publicKey) };
  return { sign: sign.privateKey, box: box.privateKey, keys, id: deviceIdOf(keys) };
};
export const signed = (key: KeyObject, form: 'statement' | 'pack' | 'request', o: Record<string, unknown>) => ({ ...o, sig: signWith(key, form, o) });
export const requestFor = (group: string) => (d: Dev, extra: Record<string, unknown> = {}) => signed(d.sign, 'request', { group, name: 'Laptop', keys: d.keys, ...extra });
export const statementFor = (group: string) => (d: Dev, body: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  signed(d.sign, 'statement', { v: 1, group, signer: d.id, keys: d.keys, prev: null, under: null, body, ...extra });
export const packFor = (d: Dev, fields: { scope: string; epoch: string; prev: string | null; seq: number; under: string; ops: unknown[] }) =>
  signed(d.sign, 'pack', { v: 1, device: d.id, keys: d.keys, ...fields });
export function recovery() {
  const code = newRecoveryCode();
  const key = recoveryKey(code)!;
  return { code, key, pub: publicOf(key) };
}
