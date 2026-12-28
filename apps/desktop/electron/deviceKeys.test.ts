import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { commitmentOf, keySignInText, serverProofText } from '@researchbase/domain/keyAccounts';
import { boundNonce as coreBoundNonce } from '@researchbase/core/service/signIn';
import { boundNonce, DeviceKeyError, DeviceKeys, PROOF_TTL_MS } from './deviceKeys';
import { SecretVault, type Protector } from './secretVault';

/**
 * This computer's keys for group servers (ADR 0052 §1, ADR52R-02, 04, 06, ADR52S-02): signing only after the server's
 * proof for the address, a file of its own with a previous copy, values bound once, keys kept until forgotten.
 */
const ORIGIN = 'https://group.example.org';
let dir: string;
let clock = 1_000_000;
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
const keys = (p = protector()) => new DeviceKeys(dir, p, (t) => logged.push(t), () => clock);

/** A group server's own key, as `keys.ts` makes it, to give proofs. */
const server = (() => {
  const pair = crypto.generateKeyPairSync('ed25519');
  const publicKey = (pair.publicKey.export({ format: 'jwk' }) as { x: string }).x;
  return { publicKey, prove: (at: string, value: string) => crypto.sign(null, Buffer.from(serverProofText(at, value)), pair.privateKey).toString('base64url') };
})();
const verify = (publicKey: string, text: string, sig: string) =>
  crypto.verify(null, Buffer.from(text), crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' }), Buffer.from(sig, 'base64url'));

async function signIn(k: DeviceKeys, o: { at?: string; create?: boolean; proveAt?: string } = {}) {
  const at = o.at ?? ORIGIN;
  const value = k.proofValue(at, server.publicKey);
  return k.sign({ origin: at, serverKey: server.publicKey, proof: server.prove(o.proveAt ?? at, value), challenge: 'c'.repeat(60), create: o.create ?? true });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-device-keys-'));
  logged.length = 0;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('this computer’s keys for group servers (ADR 0052 §1)', () => {
  it('signs the labelled, address-bound form, after the proof, as the server checks it', async () => {
    const k = keys();
    const s = await signIn(k);
    expect(s).not.toBeNull();
    expect(boundNonce('c'.repeat(60), ORIGIN)).toBe(coreBoundNonce('c'.repeat(60), ORIGIN));
    expect(verify(s!.publicKey, keySignInText(boundNonce('c'.repeat(60), ORIGIN)), s!.signature)).toBe(true);
    // The same key next time.
    expect((await signIn(k))!.publicKey).toBe(s!.publicKey);
    expect(k.publicKey(server.publicKey)).toBe(s!.publicKey);
  });

  it('signs nothing without a proof for this address, with a stale or reused value, or by another key (ADR52R-04)', async () => {
    const k = keys();
    // A relaying server's proof names the real server's address, not the one connected to.
    await expect(signIn(k, { at: 'https://relay.example.org', proveAt: ORIGIN })).rejects.toMatchObject({ code: 'no-proof' });
    // A proof by another key.
    const other = crypto.generateKeyPairSync('ed25519');
    const v = k.proofValue(ORIGIN, server.publicKey);
    const forged = crypto.sign(null, Buffer.from(serverProofText(ORIGIN, v)), other.privateKey).toString('base64url');
    await expect(k.sign({ origin: ORIGIN, serverKey: server.publicKey, proof: forged, challenge: 'c', create: true })).rejects.toMatchObject({ code: 'no-proof' });
    // Stale.
    const v2 = k.proofValue(ORIGIN, server.publicKey);
    clock += PROOF_TTL_MS + 1;
    await expect(k.sign({ origin: ORIGIN, serverKey: server.publicKey, proof: server.prove(ORIGIN, v2), challenge: 'c', create: true })).rejects.toMatchObject({ code: 'no-proof' });
    // The refusals made no key.
    expect(fs.existsSync(path.join(dir, 'device-keys.bin'))).toBe(false);
    // One proof, one signature.
    const v3 = k.proofValue(ORIGIN, server.publicKey);
    const proof = server.prove(ORIGIN, v3);
    await k.sign({ origin: ORIGIN, serverKey: server.publicKey, proof, challenge: 'c', create: true });
    await expect(k.sign({ origin: ORIGIN, serverKey: server.publicKey, proof, challenge: 'c', create: true })).rejects.toMatchObject({ code: 'no-proof' });
  });

  it('without a key and not asked to make one, signs nothing; addresses that are not origins are refused', async () => {
    const k = keys();
    expect(await signIn(k, { create: false })).toBeNull();
    expect(fs.existsSync(path.join(dir, 'device-keys.bin'))).toBe(false);
    expect(() => k.proofValue('https://group.example.org/path', server.publicKey)).toThrow(DeviceKeyError);
    expect(() => k.proofValue('http://group.example.org', server.publicKey)).toThrow(DeviceKeyError);
    expect(() => k.proofValue('http://127.0.0.1:8787', server.publicKey)).not.toThrow();
  });

  it('without the operating system’s protection makes and keeps nothing', async () => {
    const off = { value: false };
    const k = keys(protector(off));
    expect(k.available()).toBe(false);
    await expect(signIn(k)).rejects.toMatchObject({ code: 'no-protection' });
    await expect(k.commit(server.publicKey)).rejects.toMatchObject({ code: 'no-protection' });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('no plain private key on disk', async () => {
    const k = keys();
    await signIn(k);
    const raw = fs.readFileSync(path.join(dir, 'device-keys.bin'), 'utf8');
    expect(raw.startsWith('k1:')).toBe(true);
    expect(raw).not.toMatch(/privateKey/);
  });

  it('values: committed, bound once to one membership, never to another (ADR52S-02)', async () => {
    const k = keys();
    const commitment = await k.commit(server.publicKey);
    const W = 'w'.repeat(22);
    const M = 'm'.repeat(22);
    expect(k.value(server.publicKey, W, M)).toBeNull();
    k.bind(server.publicKey, commitment, W, M);
    k.bind(server.publicKey, commitment, W, M);
    expect(() => k.bind(server.publicKey, commitment, W, 'n'.repeat(22))).toThrow(/another membership/);
    const value = k.value(server.publicKey, W, M)!;
    const sha = async (d: Uint8Array) => new Uint8Array(crypto.createHash('sha256').update(d).digest());
    expect(await commitmentOf(sha, value)).toBe(commitment);
    // Another commitment is another value.
    const again = await k.commit(server.publicKey);
    expect(again).not.toBe(commitment);
    // A retried join with the same tag gets its unbound value back; once bound, a new one.
    const tag = 'a'.repeat(64);
    const t1 = await k.commit(server.publicKey, tag);
    expect(await k.commit(server.publicKey, tag)).toBe(t1);
    k.bind(server.publicKey, t1, W, 'p'.repeat(22));
    expect(await k.commit(server.publicKey, tag)).not.toBe(t1);
    await expect(k.commit(server.publicKey, 'not a tag')).rejects.toMatchObject({ code: 'invalid' });
  });

  it('a damaged key file is read from its previous copy; with both gone, it says so (ADR52R-06)', async () => {
    const k = keys();
    const first = await signIn(k);
    await k.commit(server.publicKey); // a second write, so the previous copy holds the key
    fs.writeFileSync(path.join(dir, 'device-keys.bin'), 'k1:truncat');
    expect(k.publicKey(server.publicKey)).toBe(first!.publicKey);
    expect(logged.some((l) => /previous copy/.test(l))).toBe(true);
    fs.writeFileSync(path.join(dir, 'device-keys.bin.prev'), 'garbage');
    expect(() => k.publicKey(server.publicKey)).toThrow(/cannot be read/);
    // Another account's protection: the same.
    fs.rmSync(path.join(dir, 'device-keys.bin.prev'));
    fs.writeFileSync(path.join(dir, 'device-keys.bin'), 'k2:other');
    expect(() => keys().publicKey(server.publicKey)).toThrow(DeviceKeyError);
  });

  it('a write is read back before it replaces the file; the session file never touches it', async () => {
    const k = keys();
    const s = await signIn(k);
    const before = fs.readFileSync(path.join(dir, 'device-keys.bin'));
    k.setSession(server.publicKey, 's'.repeat(22));
    expect(k.lastSession(server.publicKey)).toBe('s'.repeat(22));
    expect(fs.readFileSync(path.join(dir, 'device-keys.bin'))).toEqual(before);
    // An encryption that cannot be read back leaves the earlier file in place.
    const broken: Protector = { ...protector(), encrypt: () => Buffer.from('not readable') };
    await expect(new DeviceKeys(dir, broken, () => {}, () => clock).commit(server.publicKey)).rejects.toThrow(/read back/);
    expect(keys().publicKey(server.publicKey)).toBe(s!.publicKey);
  });

  it('the vault of rc.2, in the same folder, leaves the key files as they are (ADR 0052 row 8, review R4-W5S2-07)', async () => {
    // Since rc.2 (8197cca) the vault class changed only in the names of what it keeps, so this class is rc.2's for this.
    const k = keys();
    const s = await signIn(k);
    k.forget('f'.repeat(43));
    await k.commit(server.publicKey);
    const files = ['device-keys.bin', 'device-keys.bin.prev', 'device-sessions.json'].filter((f) => fs.existsSync(path.join(dir, f)));
    expect(files).toContain('device-keys.bin.prev');
    const before = files.map((f) => fs.readFileSync(path.join(dir, f)));
    const vault = new SecretVault(path.join(dir, 'secrets.json'), protector(), () => {});
    vault.prepare();
    for (let i = 0; i < 20; i++) vault.set('server-session:https://group.example.org', `session ${i}`);
    expect(vault.get('server-session:https://group.example.org')).toBe('session 19');
    vault.delete('server-session:https://group.example.org');
    expect(files.map((f) => fs.readFileSync(path.join(dir, f)))).toEqual(before);
    expect(fs.readdirSync(dir).sort()).toEqual([...files, 'secrets.json'].sort());
    expect(keys().publicKey(server.publicKey)).toBe(s!.publicKey);
  });

  it('keys kept here while the system’s protection is not available: “no protection”, not unreadable; never set aside (review R4-W5S2b-01)', async () => {
    const on = { value: true };
    const k = keys(protector(on));
    const s = await signIn(k);
    await k.commit(server.publicKey);
    const names = fs.readdirSync(dir).sort();
    const before = names.map((f) => fs.readFileSync(path.join(dir, f)));
    // The keyring locked, or the system's protection declined: as safeStorage does then, decrypting fails too.
    on.value = false;
    const locked = keys({ ...protector(on), decrypt: () => { throw new Error('no protection'); } });
    expect(() => locked.readable()).toThrow(expect.objectContaining({ code: 'no-protection' }));
    expect(() => locked.startAgain()).toThrow(expect.objectContaining({ code: 'no-protection' }));
    expect(fs.readdirSync(dir).sort()).toEqual(names);
    expect(names.map((f) => fs.readFileSync(path.join(dir, f)))).toEqual(before);
    // With the protection back, the same key signs in.
    on.value = true;
    expect((await signIn(keys(protector(on)), { create: false }))!.publicKey).toBe(s!.publicKey);
    // Without protection and without a key file, there is nothing to read: empty, as before.
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir);
    on.value = false;
    expect(keys(protector(on)).readable()).toBe(true);
  });

  it('unreadable here: nothing is overwritten until the person chooses to start again; then the files are set aside, not deleted (review R4-W5S2-01)', async () => {
    const k = keys();
    await signIn(k);
    await k.commit(server.publicKey);
    expect(k.readable()).toBe(true);
    // A key that works is never set aside this way.
    expect(() => k.startAgain()).toThrow(DeviceKeyError);
    // Both copies made under another account of this computer.
    fs.writeFileSync(path.join(dir, 'device-keys.bin'), 'k2:other');
    fs.writeFileSync(path.join(dir, 'device-keys.bin.prev'), 'k2:older');
    k.setSession(server.publicKey, 's'.repeat(22));
    expect(k.readable()).toBe(false);
    await expect(k.commit(server.publicKey)).rejects.toMatchObject({ code: 'unreadable' });
    await expect(signIn(k)).rejects.toMatchObject({ code: 'unreadable' });
    expect(fs.readFileSync(path.join(dir, 'device-keys.bin'), 'utf8')).toBe('k2:other');
    k.startAgain();
    const aside = fs.readdirSync(dir).filter((f) => /\.unreadable-/.test(f)).sort();
    expect(aside).toHaveLength(3);
    expect(aside.map((f) => f.replace(/\.unreadable-.*/, '')).sort()).toEqual(['device-keys.bin', 'device-keys.bin.prev', 'device-sessions.json']);
    expect(fs.readFileSync(path.join(dir, aside.find((f) => f.startsWith('device-keys.bin.unreadable-'))!), 'utf8')).toBe('k2:other');
    expect(k.readable()).toBe(true);
    expect(k.lastSession(server.publicKey)).toBeNull();
    // A new key after that, for a new join.
    const fresh = await signIn(k);
    expect(fresh!.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(logged.some((l) => /set aside/.test(l))).toBe(true);
  });

  it('a file held for a moment by another program is read and written after a short wait, not taken for damaged (review R4-W5S2-08)', async () => {
    const k = keys();
    const first = await signIn(k);
    const real = fs.readFileSync;
    let held = 2;
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, o?: unknown) => {
      if (String(file).endsWith('device-keys.bin') && held-- > 0) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return (real as (f: fs.PathOrFileDescriptor, o?: unknown) => Buffer | string)(file, o);
    }) as typeof fs.readFileSync);
    try {
      expect(k.publicKey(server.publicKey)).toBe(first!.publicKey);
      expect(held).toBeLessThan(0);
      expect(logged.some((l) => /previous copy/.test(l))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('kept until forgotten; forgetting removes the key and its last session', async () => {
    const k = keys();
    await signIn(k);
    k.setSession(server.publicKey, 's'.repeat(22));
    k.forget(server.publicKey);
    expect(k.publicKey(server.publicKey)).toBeNull();
    expect(k.lastSession(server.publicKey)).toBeNull();
    // A new key after that.
    expect(await signIn(k, { create: false })).toBeNull();
  });

  it('a forgotten key is gone from the previous copy too, so a damaged file cannot bring it back (review R4-W5S2-08)', async () => {
    const k = keys();
    await signIn(k);
    await k.commit(server.publicKey);
    k.forget(server.publicKey);
    fs.writeFileSync(path.join(dir, 'device-keys.bin'), 'k1:truncat');
    expect(k.publicKey(server.publicKey)).toBeNull();
  });
});
