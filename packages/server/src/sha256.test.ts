import { createHash, randomBytes } from 'node:crypto';
import { Sha256 } from './sha256';

const node = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('SHA-256 in parts', () => {
  it('gives the standard answers (FIPS 180-4 examples)', () => {
    expect(new Sha256().hex()).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(new Sha256().update(new TextEncoder().encode('abc')).hex()).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(new Sha256().update(new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).hex()).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  it('agrees with Node for every length around the block and padding boundaries', () => {
    for (let n = 0; n <= 200; n++) {
      const b = randomBytes(n);
      expect(new Sha256().update(b).hex(), `length ${n}`).toBe(node(b));
    }
  });

  it('gives the same digest however the bytes are split, and across a saved state', () => {
    const b = randomBytes(5_000);
    for (const cuts of [[1, 63, 64, 65, 1000], [0, 0, 4_999], [127, 128, 129], [4_999]]) {
      let h = new Sha256();
      let at = 0;
      for (const [i, cut] of cuts.entries()) {
        h.update(b.subarray(at, cut));
        at = cut;
        // Resumed from its saved state halfway, as the server does between parts.
        if (i === 1) h = new Sha256(JSON.parse(JSON.stringify(h.save())));
      }
      h.update(b.subarray(at));
      expect(h.hex()).toBe(node(b));
    }
  });

  it('writes the length of a file over 512 MB with its high word (review M19-12)', () => {
    // A state after 600 MiB, as the server resumes it at the last part: the padding must carry the length in bits,
    // 64 bits big-endian, whose high word is no longer zero.
    const length = 600 * 1024 * 1024;
    const h = new Sha256({ h: [1, 2, 3, 4, 5, 6, 7, 8], tail: '', length });
    const seen: Uint8Array[] = [];
    const update = h.update.bind(h);
    h.update = (b: Uint8Array) => { seen.push(Uint8Array.from(b)); return update(b); };
    h.hex();
    const pad = seen.at(-1)!;
    expect(pad.length).toBe(64);
    expect(pad[0]).toBe(0x80);
    expect(Buffer.from(pad.subarray(56)).readBigUInt64BE()).toBe(BigInt(length) * 8n);
    expect(Buffer.from(pad.subarray(56, 60)).readUInt32BE()).toBe(1);
  });

  it('refuses a state it did not make', () => {
    expect(() => new Sha256({ h: [1, 2, 3], tail: '', length: 0 })).toThrow();
    expect(() => new Sha256({ h: [0, 0, 0, 0, 0, 0, 0, 0], tail: 'zz', length: 1 })).toThrow();
    expect(() => new Sha256({ h: [0, 0, 0, 0, 0, 0, 0, 0], tail: 'ab', length: 2 })).toThrow();
  });
});
