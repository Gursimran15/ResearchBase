import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

declare global {
  interface ImportMeta {
    glob(patterns: string | string[], options: { query: '?raw'; import: 'default'; eager: true }): Record<string, string>;
  }
}

/**
 * The broken variants stay in the tests (ADR 0062 §15, R6-2-10): `judgeVariant` and the variant entry
 * (`testing/variants.ts`) are named by no source file of the product, only by the model's own `charter.ts`, its
 * `testing/` folder and test files.
 */
// Every package's sources and build scripts, and each app's sources, main process, tutorials, scripts and tests
// (R6-2b-07: .mjs and .mts files, the tutorials and the scripts too). Dependencies and build output are not read.
// Vite takes only literal patterns here.
const found = import.meta.glob(
  [
    '../../../*/src/**/*.{ts,tsx,mts,cts,js,mjs,cjs}',
    '../../../*/*.{ts,tsx,mts,cts,js,mjs,cjs}',
    '../../../*/cloudflare/**/*.{ts,tsx,mts,cts,js,mjs,cjs}',
    '../../../../apps/*/{src,electron,tutorials,scripts,tests}/**/*.{ts,tsx,mts,cts,js,mjs,cjs}',
    '../../../../apps/*/*.{ts,tsx,mts,cts,js,mjs,cjs}',
  ],
  { query: '?raw', import: 'default', eager: true },
);
/** Keys are relative to this file; as paths from the repository's root they read `/packages/...` and `/apps/...`. */
const fromRoot = (n: string): string => {
  const parts = ['packages', 'domain', 'src', 'folder'];
  for (const seg of n.split('/')) if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg);
  return `/${parts.join('/')}`;
};
const sources: Record<string, string> = Object.fromEntries(Object.entries(found).map(([n, text]) => [fromRoot(n), text]));

describe('the variants are a test device, not a product parameter', () => {
  it('the sources were read', () => {
    const names = Object.keys(sources);
    expect(names.some((n) => n.endsWith('/folder/charter.ts'))).toBe(true);
    expect(names.some((n) => n.includes('/apps/desktop/'))).toBe(true);
    expect(names.some((n) => n.includes('/packages/core/'))).toBe(true);
    expect(names.some((n) => n.includes('/apps/desktop/tutorials/'))).toBe(true);
    expect(names.some((n) => n.includes('/apps/desktop/scripts/') && n.endsWith('.mjs'))).toBe(true);
    expect(names.some((n) => n.includes('/node_modules/') || n.includes('/dist'))).toBe(false);
  });

  it('no file outside the tests names judgeVariant or the variant entry', () => {
    const allowed = (n: string) => n.endsWith('/domain/src/folder/charter.ts') || n.includes('/domain/src/folder/testing/') || /\.test\.tsx?$/.test(n) || n.endsWith('/domain/src/folder/variants.test.ts');
    const offenders = Object.entries(sources).filter(([n, text]) => !allowed(n) && /\bjudgeVariant\b|testing\/variants/.test(text)).map(([n]) => n);
    expect(offenders).toEqual([]);
  });
});

describe('a property that fails is reported as failed (R6-2-12: the un-awaited fc.assert fault)', () => {
  it('an awaited fc.assert of a false property rejects', async () => {
    await expect(fc.assert(fc.property(fc.nat(), (n) => n < 0), { seed: 1, numRuns: 5 })).rejects.toThrow();
  });

  it('every fc.assert and fc.sample in the model’s tests is awaited', () => {
    const tests = Object.entries(sources).filter(([n]) => n.includes('/domain/src/folder/') && n.endsWith('.test.ts'));
    expect(tests.length).toBeGreaterThanOrEqual(4);
    const bare = tests.flatMap(([n, text]) => text.split('\n').map((line, i) => [n, i + 1, line] as const)).filter(([, , line]) => /fc\.(assert|sample)\(/.test(line) && !/await\s+(expect\()?\(?fc\.(assert|sample)\(/.test(line) && !line.includes('/fc\\.'));
    expect(bare.map(([n, i]) => `${n}:${i}`)).toEqual([]);
  });
});
