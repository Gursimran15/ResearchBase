import { ARXIV_PATTERN, DOI_PATTERN, formatAuthorLines, parseAuthorLines } from './authors';

describe('author lines', () => {
  it('reads Family, Given; Given Family; and {Corporate}', () => {
    expect(parseAuthorLines('Cruz, Ana de la\nGrace Hopper\n{Synthetic Working Group}\n\n  Plato ').authors).toEqual([
      { given: 'Ana de la', family: 'Cruz' },
      { given: 'Grace', family: 'Hopper' },
      { given: '', family: 'Synthetic Working Group', corporate: true },
      { given: '', family: 'Plato' },
    ]);
  });
  it('round-trips through formatting', () => {
    const a = [{ given: 'Ana de la', family: 'Cruz' }, { given: '', family: 'Example Lab', corporate: true }, { given: '', family: 'Plato' }, { given: '', family: 'van der Berg' }];
    expect(parseAuthorLines(formatAuthorLines(a)).authors).toEqual(a);
    expect(formatAuthorLines(a).split('\n').at(-1)).toBe('van der Berg,');
  });
  it('reports lines it cannot read', () => {
    expect(parseAuthorLines(', Given').errors).toEqual(['Line 1 has no family name before the comma.']);
    expect(parseAuthorLines('x'.repeat(301)).errors).toEqual(['Line 1 is too long.']);
  });
  it('identifier patterns', () => {
    expect(DOI_PATTERN.test('10.5555/abc.1')).toBe(true);
    expect(DOI_PATTERN.test('doi:10.5555/abc')).toBe(false);
    expect(ARXIV_PATTERN.test('2507.01234')).toBe(true);
    expect(ARXIV_PATTERN.test('math.GT/0309136')).toBe(true);
    expect(ARXIV_PATTERN.test('2507.1')).toBe(false);
  });
});
