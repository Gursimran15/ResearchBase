import { describe, expect, it } from 'vitest';
import { DEEPEST, depthOf, drawTex } from './katex';

// A page can come from somebody else: no formula may keep the window busy (review M38, scenario 7).
const draw = (tex: string) => { try { drawTex(tex, document.createElement('div'), true); return 'drawn'; } catch (e) { return (e as Error).message; } };
const DEEP = 'This formula has too many parts inside each other to be drawn.';

describe('a formula inside a formula inside a formula', () => {
  it('counts what stands inside each other, and not what is written as a sign', () => {
    expect([depthOf('x'), depthOf('{a}{b}'), depthOf('\\frac{a}{\\sqrt{b}}'), depthOf('\\{\\{\\{'), depthOf('\\left(\\left(x\\right)\\right)'), depthOf('\\leftarrow\\leftarrow'), depthOf('\\\\{a}')]).toEqual([0, 1, 2, 0, 2, 0, 1]);
  });

  it.each([
    ['roots', '\\sqrt{'.repeat(600) + 'x' + '}'.repeat(600)],
    ['fractions', '\\frac{'.repeat(480) + 'x' + '}{y}'.repeat(480)],
    ['braces', '{'.repeat(2_400) + 'x' + '}'.repeat(2_400)],
    ['brackets', '\\left('.repeat(300) + 'x' + '\\right)'.repeat(300)],
    ['tables', '\\begin{array}{c}'.repeat(150) + 'x' + '\\end{array}'.repeat(150)],
  ])('is not drawn with hundreds of %s', (_, tex) => { expect(draw(tex)).toBe(DEEP); });

  it('is drawn as deep as the limit, in a moment', () => {
    const at = Date.now();
    expect(draw('\\sqrt{'.repeat(DEEPEST) + 'x' + '}'.repeat(DEEPEST))).toBe('drawn');
    for (const s of ['\\sqrt'.repeat(900) + ' x', 'x' + "'".repeat(4_900), '\\hat'.repeat(1_200) + ' x', '\\text'.repeat(900) + ' x', '\\mathbf'.repeat(700) + ' x', '\\textstyle '.repeat(400) + 'x', '\\over'.repeat(900), '\\middle|'.repeat(600), '\\displaystyle'.repeat(380)]) draw(s);
    expect(Date.now() - at).toBeLessThan(5_000);
  });
});
