import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { signatureHolds, signedText } from '@researchbase/core/folder/identity';
import { sealWrap } from '@researchbase/core/folder/wrap';
import { FolderKeyError, FolderKeys } from './folderKeys';
import type { Protector } from './secretVault';

/** This computer's keys for folder groups (ADR 0062 §8, contract 5): signs only its own labelled forms, one request per key. */
let dir: string;
const logged: string[] = [];
const protector = (on = { value: true }): Protector => ({
  available: () => on.value,
  encrypt: (t) => Buffer.from('k1:' + Buffer.from(t).toString('base64')),
  decrypt: (d) => {
    const s = d.toString();
    if (!s.startsWith('k1:')) throw new Error('not ours');
    return Buffer.from(s.slice(3), 'base64').toString();
  },
});
const keys = (p = protector()) => new FolderKeys(dir, p, (t) => logged.push(t));
const refused = (f: () => unknown, code: string) => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(FolderKeyError);
    expect((e as FolderKeyError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-folderkeys-'));
  logged.length = 0;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('FolderKeys', () => {
  it('makes a new key for every attempt, kept across instances, per group', () => {
    const k = keys();
    const a = k.make('g1');
    const b = k.make('g1');
    const c = k.make('g2');
    expect(a.device).not.toBe(b.device);
    expect(keys().devices('g1').sort()).toEqual([a.device, b.device].sort());
    expect(keys().devices('g2')).toEqual([c.device]);
    expect(keys().keysOf(a.device)).toEqual(a.keys);
    expect(fs.readFileSync(k.file).toString()).not.toContain(a.keys.sign);
  });

  it('signs a statement and a pack of its own device, as the core checks them', () => {
    const k = keys();
    const { device, keys: pub } = k.make('g1');
    const s: Record<string, unknown> = { v: 1, group: 'g1', signer: device, keys: pub, prev: null, under: null, body: { kind: 'leave', tips: {} } };
    s.sig = k.sign(device, signedText('statement', s));
    expect(signatureHolds('statement', s)).toBe(true);
    const p: Record<string, unknown> = { v: 1, device, keys: pub, scope: 'group', epoch: 'e', prev: null, seq: 1, under: 'u', ops: [] };
    p.sig = k.sign(device, signedText('pack', p));
    expect(signatureHolds('pack', p)).toBe(true);
  });

  it('refuses anything that is not exactly its own form', () => {
    const k = keys();
    const { device, keys: pub } = k.make('g1');
    const other = k.make('g1');
    const s = { v: 1, group: 'g1', signer: device, keys: pub, prev: null, under: null, body: { kind: 'leave', tips: {} } };
    refused(() => k.sign(device, Buffer.from('researchbase-sign-in/1\nsomething')), 'refused');
    refused(() => k.sign(device, Buffer.from(`rb-folder-statement/1\n${JSON.stringify({ v: 1, signer: device })} `)), 'refused');
    refused(() => k.sign(device, signedText('statement', { ...s, signer: other.device })), 'refused');
    refused(() => k.sign(device, signedText('statement', { ...s, keys: other.keys })), 'refused');
    refused(() => k.sign(device, signedText('statement', { ...s, group: 'g2' })), 'refused');
    refused(() => k.sign(device, signedText('pack', { v: 1, device: other.device, keys: pub, scope: 'group', epoch: 'e', prev: null, seq: 1, under: 'u', ops: [] })), 'refused');
    refused(() => k.sign('0'.repeat(64), signedText('statement', s)), 'no-key');
    refused(() => k.sign('not a device', signedText('statement', s)), 'invalid');
    expect(logged.some((l) => l.includes('nothing was signed'))).toBe(true);
  });

  it('signs one request per key (contract 5)', () => {
    const k = keys();
    const { device, keys: pub } = k.make('g1');
    const r = { group: 'g1', invitation: 'i', invite: 'v', name: 'Laptop', keys: pub };
    const sig = k.sign(device, signedText('request', r));
    expect(signatureHolds('request', { ...r, sig })).toBe(true);
    refused(() => keys().sign(device, signedText('request', { ...r, invitation: 'j' })), 'refused');
    refused(() => keys().sign(device, signedText('request', r)), 'refused');
  });

  it('opens only wraps addressed to a device it holds, for its group', () => {
    const k = keys();
    const a = k.make('g1');
    const b = k.make('g1');
    const payload = { charter: Buffer.alloc(32, 3).toString('base64url'), epochs: { e: Buffer.alloc(32, 4).toString('base64url') } };
    expect(k.unwrap(a.device, Buffer.from(sealWrap(a.keys.box, { group: 'g1', device: a.device, scope: 'group' }, payload)))).toEqual(payload);
    expect(k.unwrap(b.device, Buffer.from(sealWrap(a.keys.box, { group: 'g1', device: a.device, scope: 'group' }, payload)))).toBeNull();
    // Sealed to a's key but naming b, or another group: refused.
    expect(k.unwrap(a.device, Buffer.from(sealWrap(a.keys.box, { group: 'g1', device: b.device, scope: 'group' }, payload)))).toBeNull();
    expect(k.unwrap(a.device, Buffer.from(sealWrap(a.keys.box, { group: 'g2', device: a.device, scope: 'group' }, payload)))).toBeNull();
  });

  it('without the system\u2019s protection makes nothing and reads nothing; a damaged file falls back to its previous copy', () => {
    const on = { value: false };
    refused(() => keys(protector(on)).make('g1'), 'no-protection');
    on.value = true;
    const k = keys(protector(on));
    const a = k.make('g1');
    k.make('g2');
    fs.writeFileSync(k.file, 'garbage');
    expect(keys().devices('g1')).toEqual([a.device]);
    on.value = false;
    refused(() => keys(protector(on)).devices('g1'), 'no-protection');
  });

  it('forgets a group\u2019s keys on the person\u2019s choice, and only that group\u2019s', () => {
    const k = keys();
    const a = k.make('g1');
    const c = k.make('g2');
    k.forget('g1');
    expect(keys().devices('g1')).toEqual([]);
    expect(keys().devices('g2')).toEqual([c.device]);
    fs.writeFileSync(k.file, 'garbage');
    expect(keys().keysOf(a.device)).toBeNull();
  });
});
