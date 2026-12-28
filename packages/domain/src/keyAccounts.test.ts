import { fromB64url, memberNameProblem, sameCheckCode, toB64url, utf8, B64URL_32 } from './keyAccounts';

// The vectors of the hashes are in the server's `keyAccounts.test.ts` and the desktop's, which have a digest.
describe('key accounts: the pure parts (ADR 0052)', () => {
  it('base64url and UTF-8 without the platform', () => {
    for (const n of [0, 1, 2, 3, 31, 32, 33, 64]) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255);
      expect(Array.from(fromB64url(toB64url(bytes)))).toEqual(Array.from(bytes));
    }
    expect(toB64url(Uint8Array.from([251, 255]))).toBe('-_8');
    expect(Array.from(utf8('aé€😀'))).toEqual([0x61, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80]);
    expect(() => fromB64url('a+b')).toThrow();
  });

  it('a typed code matches with spaces or dashes, never with a digit wrong or missing', () => {
    expect(sameCheckCode('1234 5678 9012 3456', '1234-5678-9012-3456')).toBe(true);
    expect(sameCheckCode('1234567890123456', '1234-5678-9012-3456')).toBe(true);
    expect(sameCheckCode('1234-5678-9012-3457', '1234-5678-9012-3456')).toBe(false);
    expect(sameCheckCode('1234-5678-9012-345', '1234-5678-9012-3456')).toBe(false);
    expect(sameCheckCode('', '1234-5678-9012-3456')).toBe(false);
  });

  it('names: 1 to 60 characters, no control or direction characters', () => {
    expect(memberNameProblem('Ada')).toBeNull();
    expect(memberNameProblem('  ')).toMatch(/Write the name/);
    expect(memberNameProblem('x'.repeat(61))).toMatch(/longer than 60/);
    expect(memberNameProblem('Ada\u202Egnirts')).toMatch(/cannot be shown/);
    expect(memberNameProblem('Ada\u0007')).toMatch(/cannot be shown/);
    expect(memberNameProblem('Ada\u2066x')).toMatch(/cannot be shown/);
    // The joiners some scripts need in names are allowed (ADR52S-06).
    expect(memberNameProblem('\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645')).toBeNull();
    expect(memberNameProblem('\u0915\u094d\u200d\u0937')).toBeNull();
    expect(B64URL_32.test('A'.repeat(42) + 'E')).toBe(true);
  });
});
