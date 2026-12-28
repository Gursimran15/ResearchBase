import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkCode, codeHash, commitmentOf, fingerprint, memberNameProblem, sameCheckCode, B64URL_32 } from '@researchbase/domain/keyAccounts';

const node = async (d: Uint8Array) => new Uint8Array(createHash('sha256').update(d).digest());
const web = async (d: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', d));
const KEY = 'A'.repeat(42) + 'E';
const VALUE = 'v'.repeat(43);
const input = { origin: 'https://group.example.org', workspaceId: 'w'.repeat(22), memberId: 'm'.repeat(22), publicKey: KEY, value: VALUE };

describe('key accounts: what the desktop and the server compute alike (ADR 0052)', () => {
  it('pinned vectors, the same with Node and WebCrypto', async () => {
    for (const d of [node, web]) {
      expect(await checkCode(d, input)).toBe(VECTOR.check);
      expect(await fingerprint(d, KEY)).toBe(VECTOR.fingerprint);
      expect(await commitmentOf(d, VALUE)).toBe(VECTOR.commitment);
      expect(await codeHash(d, VALUE)).toBe(VECTOR.codeHash);
    }
  });

  it('the check code is four groups of four digits and changes with every input', async () => {
    const base = await checkCode(node, input);
    expect(base).toMatch(/^\d{4}-\d{4}-\d{4}-\d{4}$/);
    for (const k of Object.keys(input) as (keyof typeof input)[]) expect(await checkCode(node, { ...input, [k]: input[k] + 'x' }), k).not.toBe(base);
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
    expect(B64URL_32.test(KEY)).toBe(true);
  });
});

// Computed once by a separate script with Node's own hash, not by this module.
const VECTOR = { check: '0716-5489-6656-3231', fingerprint: '7EkW3Sj8TBDXjih8pdnMUe4a5zy_3gjGs3Mky_qsi8U', commitment: '7w_YNF9DSfIdPf_pRjSq646_kPr-2-o9NAl16JGghdM', codeHash: 'ef0fd8345f4349f21d3dffe94634aaeb8ebf90fafedbea3d340975e891a085d3' };
