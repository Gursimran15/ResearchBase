import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { BLOCK, base32, commitment, deriveKeys, fileName, headerOf, nameOf, open, openObject, pad, seal, sealObject, unpad, wellFormed } from './seal';

const key = (n: number) => new Uint8Array(32).fill(n);
const statement = { kind: 'leave', group: 'g1', signer: 'd1', prev: null, body: { tips: { statements: 's9' } }, claimed: '2026-12-29T00:00:00Z' };

describe('sealing a folder group\u2019s objects (ADR 0062 §1, §5.1, §9)', () => {
  it('opens what it seals, and seals one object under one key to the same bytes every time', () => {
    const k = deriveKeys(key(1));
    const a = sealObject(k, 'statement', { group: 'g1' }, statement);
    const b = sealObject(k, 'statement', { group: 'g1' }, { ...statement });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    expect(openObject(k, a)).toEqual({ kind: 'statement', header: { group: 'g1' }, object: statement });
    // The same object under another key is other bytes; it does not open with the first.
    const c = sealObject(deriveKeys(key(2)), 'statement', { group: 'g1' }, statement);
    expect(Buffer.from(a).equals(Buffer.from(c))).toBe(false);
    expect(open(k, c)).toBeNull();
  });

  it('pads to whole blocks, so sizes say little: packs 4 KB, statements and requests 1 KB', () => {
    const k = deriveKeys(key(3));
    for (const kind of ['statement', 'pack', 'request'] as const) {
      for (const n of [0, 1, BLOCK[kind] - 1, BLOCK[kind], 3 * BLOCK[kind] + 5]) {
        const sealed = seal(k, kind, { scope: 's' }, new Uint8Array(n));
        const h = headerOf(sealed)!;
        expect((sealed.length - h.aadLength - 12 - 16) % BLOCK[kind], `${kind} ${n}`).toBe(0);
        expect(open(k, sealed)!.plaintext.length).toBe(n);
      }
    }
  });

  it('the padding is exactly one: no more than a block, the marker, then zeros', () => {
    expect(unpad(pad(new Uint8Array([1, 2]), 8), 8)).toEqual(new Uint8Array([1, 2]));
    expect(pad(new Uint8Array(8), 8).length).toBe(16);
    const twoBlocks = new Uint8Array(16);
    twoBlocks[0] = 0x80;
    expect(unpad(twoBlocks, 8)).toBeNull();
    expect(unpad(new Uint8Array(8), 8)).toBeNull();
    expect(unpad(new Uint8Array([1, 0x80, 0, 0, 0, 0, 0, 1]), 8)).toBeNull();
    expect(unpad(new Uint8Array([1, 0x80, 0]), 8)).toBeNull();
  });

  it('a changed byte anywhere, the header included, makes a stray', () => {
    const k = deriveKeys(key(4));
    const sealed = seal(k, 'pack', { epoch: 'e1', scope: 'group' }, new TextEncoder().encode('ops'));
    for (let i = 0; i < sealed.length; i += 7) {
      const bad = new Uint8Array(sealed);
      bad[i] = bad[i]! ^ 1;
      expect(open(k, bad), `byte ${i}`).toBeNull();
    }
    expect(open(k, sealed.subarray(0, sealed.length - 1))).toBeNull();
  });

  it('a seal under a nonce not derived from its content is a stray, though it decrypts', () => {
    const k = deriveKeys(key(5));
    const good = seal(k, 'statement', { group: 'g' }, new TextEncoder().encode('{}'));
    const h = headerOf(good)!;
    const aad = good.subarray(0, h.aadLength);
    const padded = pad(new TextEncoder().encode('{}'), BLOCK.statement);
    const nonce = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', k.seal, nonce);
    c.setAAD(aad);
    const forged = Buffer.concat([aad, nonce, c.update(padded), c.final(), c.getAuthTag()]);
    expect(open(k, forged)).toBeNull();
  });

  it('opens an object only in its canonical spelling', () => {
    const k = deriveKeys(key(6));
    const spaced = seal(k, 'statement', { group: 'g' }, new TextEncoder().encode('{"b":1, "a":2}'));
    expect(open(k, spaced)).not.toBeNull();
    expect(openObject(k, spaced)).toBeNull();
    const unordered = seal(k, 'statement', { group: 'g' }, new TextEncoder().encode('{"b":1,"a":2}'));
    expect(openObject(k, unordered)).toBeNull();
    const notUtf8 = seal(k, 'statement', { group: 'g' }, new Uint8Array([0xff, 0xfe]));
    expect(openObject(k, notUtf8)).toBeNull();
    expect(openObject(k, seal(k, 'statement', { group: 'g' }, new TextEncoder().encode('{"a":2,"b":1}')))?.object).toEqual({ a: 2, b: 1 });
  });

  it('reads a pack\u2019s plain header without the key, so a replica can say which epoch it lacks', () => {
    const sealed = sealObject(deriveKeys(key(7)), 'pack', { epoch: 'e2', scope: 'p1' }, { ops: [] });
    expect(headerOf(sealed)).toMatchObject({ kind: 'pack', header: { epoch: 'e2', scope: 'p1' } });
    expect(headerOf(new TextEncoder().encode('not a sealed file at all'))).toBeNull();
  });

  it('names a file by the SHA-256 of its sealed bytes in lowercase base32; a PDF by a keyed hash, never its digest', () => {
    const sealed = sealObject(deriveKeys(key(8)), 'statement', { group: 'g' }, statement);
    const name = nameOf(sealed);
    expect(name).toMatch(/^[a-z2-7]{52}$/);
    expect(name).toBe(base32(createHash('sha256').update(sealed).digest()));
    const digest = createHash('sha256').update('a pdf').digest();
    const n1 = fileName(deriveKeys(key(8)), digest);
    expect(n1).toMatch(/^[a-z2-7]{52}$/);
    expect(n1).not.toBe(base32(digest));
    expect(fileName(deriveKeys(key(9)), digest)).not.toBe(n1);
  });

  it('base32 matches RFC 4648\u2019s test vectors (lowercase, unpadded)', () => {
    const v = (s: string) => base32(new TextEncoder().encode(s));
    expect([v(''), v('f'), v('fo'), v('foo'), v('foob'), v('fooba'), v('foobar')]).toEqual(['', 'my', 'mzxq', 'mzxw6', 'mzxw6yq', 'mzxw6ytb', 'mzxw6ytboi']);
  });

  it('derives three different keys and a commitment from a 32-byte key, and refuses another length', () => {
    const k = deriveKeys(key(10));
    expect(new Set([k.seal, k.name, k.nonce].map((b) => b.toString('hex'))).size).toBe(3);
    expect(commitment(key(10))).toBe(createHash('sha256').update('rb-folder-epoch/1').update(key(10)).digest('hex'));
    expect(() => deriveKeys(new Uint8Array(16))).toThrow();
  });
});

describe('wellFormed (a delivery cut short, R6-3 preparation)', () => {
  it('holds for what seal makes, of every kind, and fails for a file cut short or one byte longer, unless cut by whole blocks, which open refuses', () => {
    const k = deriveKeys(key(9));
    for (const kind of ['statement', 'pack', 'request'] as const) {
      for (const size of [0, 1, BLOCK[kind] - 1, BLOCK[kind], 3 * BLOCK[kind] + 5]) {
        const s = seal(k, kind, { group: 'g' }, new Uint8Array(size));
        expect(wellFormed(s), `${kind} ${size}`).toBe(true);
        for (let cut = 1; cut < s.length; cut += Math.max(1, Math.floor(s.length / 97))) {
          const c = s.subarray(0, s.length - cut);
          if (cut % BLOCK[kind] !== 0) expect(wellFormed(c), `${kind} ${size} cut ${cut}`).toBe(false);
          expect(open(k, c), `${kind} ${size} cut ${cut}`).toBeNull();
        }
        // Cut by exactly one block, the shape holds (the tag's bytes then read as the body's), and only open refuses it.
        if (s.length > BLOCK[kind] + 40) {
          const c = s.subarray(0, s.length - BLOCK[kind]);
          if (headerOf(c)) expect(open(k, c)).toBeNull();
        }
        expect(wellFormed(new Uint8Array([...s, 0]))).toBe(false);
      }
    }
    expect(wellFormed(new Uint8Array(0))).toBe(false);
  });
});
