import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deviceIdOf, formOf, idOf, newRecoveryCode, normalizeRecoveryCode, publicOf, recoveryKey, signatureHolds, signedText, signWith } from './identity';

const device = () => {
  const sign = generateKeyPairSync('ed25519');
  const box = generateKeyPairSync('x25519');
  return { sign, box, keys: { sign: publicOf(sign.publicKey), box: publicOf(box.publicKey) } };
};

describe('identity of a folder group (ADR 0062 §1)', () => {
  it('a device id depends on both public keys, and a signature holds only for its own text', () => {
    const a = device();
    const b = device();
    expect(deviceIdOf(a.keys)).toMatch(/^[0-9a-f]{64}$/);
    expect(deviceIdOf({ sign: a.keys.sign, box: b.keys.box })).not.toBe(deviceIdOf(a.keys));
    const o: Record<string, unknown> = { v: 1, group: 'g', keys: a.keys, body: { kind: 'leave' } };
    o.sig = signWith(a.sign.privateKey, 'statement', o);
    expect(signatureHolds('statement', o)).toBe(true);
    // The same object under another form, a changed field, another key, junk: none holds.
    expect(signatureHolds('pack', o)).toBe(false);
    expect(signatureHolds('statement', { ...o, group: 'h' })).toBe(false);
    expect(signatureHolds('statement', { ...o, keys: b.keys })).toBe(false);
    for (const junk of [null, 1, 'x', [], {}, { ...o, sig: 'short' }, { ...o, keys: null }]) expect(signatureHolds('statement', junk)).toBe(false);
  });

  it('an id is the hash of the signed text: the order of keys in the object changes nothing, the signature is not part of it', () => {
    const a = device();
    const o = { v: 1, group: 'g', keys: a.keys, body: { kind: 'leave', tips: {} } };
    const reordered = { body: { tips: {}, kind: 'leave' }, keys: a.keys, group: 'g', v: 1 };
    expect(idOf('statement', o)).toBe(idOf('statement', reordered));
    expect(idOf('statement', { ...o, sig: 'anything' })).toBe(idOf('statement', o));
    expect(idOf('pack', o)).not.toBe(idOf('statement', o));
  });

  it('formOf reads exactly a labelled canonical form and nothing else (what main will sign)', () => {
    const o = { a: 1, b: 'x' };
    const text = signedText('request', o);
    expect(formOf(text)).toEqual({ form: 'request', object: o });
    expect(formOf(Buffer.from('rb-folder-other/1\n{"a":1}'))).toBeNull();
    expect(formOf(Buffer.from('rb-folder-request/1\n{"b":"x","a":1}'))).toBeNull();
    expect(formOf(Buffer.from('rb-folder-request/1\n{"a":1,"sig":"s"}'))).toBeNull();
    expect(formOf(Buffer.from('rb-folder-request/1\n[1]'))).toBeNull();
    expect(formOf(Buffer.from('rb-folder-request/1 {"a":1}'))).toBeNull();
    expect(formOf(Buffer.from('rb-folder-request/1\nnot json'))).toBeNull();
  });

  it('a recovery code has 26 base32 characters, reads back typed loosely, and gives one key', () => {
    const code = newRecoveryCode();
    expect(code).toMatch(/^[a-z2-7]{5}(-[a-z2-7]{1,5}){5}$/);
    const loose = ` ${code.toUpperCase().replace(/-/g, ' ')} `;
    expect(normalizeRecoveryCode(loose)).toBe(code.replace(/-/g, ''));
    expect(publicOf(recoveryKey(loose)!)).toBe(publicOf(recoveryKey(code)!));
    expect(publicOf(recoveryKey(newRecoveryCode())!)).not.toBe(publicOf(recoveryKey(code)!));
    for (const bad of ['', 'abc', code.replace(/-/g, '') + 'a', code.replace(/-/g, '').slice(1) + '1']) expect(recoveryKey(bad)).toBeNull();
  });
});
