import { sentenceAround } from './sentence';

/** Keyboard selection by sentence from a find match (B-42). */
const around = (text: string, word: string) => {
  const i = text.indexOf(word);
  const r = sentenceAround(text, i, i + word.length);
  return text.slice(r.start, r.end);
};

describe('the sentence around a passage', () => {
  it('extends to the sentence ends, leaving out the space around it', () => {
    const text = 'First one here. The second sentence holds the match! A third?  And a fourth';
    expect(around(text, 'holds')).toBe('The second sentence holds the match!');
    expect(around(text, 'First')).toBe('First one here.');
    expect(around(text, 'third')).toBe('A third?');
    expect(around(text, 'fourth')).toBe('And a fourth');
  });

  it('does not end a sentence at an abbreviation, an initial or a decimal number', () => {
    const text = 'Results (e.g. in Fig. 3) by J. Smith et al. show 2.5 times more. Next.';
    expect(around(text, 'times')).toBe('Results (e.g. in Fig. 3) by J. Smith et al. show 2.5 times more.');
  });

  it('keeps closing quotation marks and brackets, stops at a blank line, and spans sentences a passage crosses', () => {
    expect(around('He said “stop.” Then left.', 'stop')).toBe('He said “stop.”');
    expect(around('A heading\n\nBody text starts here. More.', 'Body')).toBe('Body text starts here.');
    expect(around('A heading\n\nBody text.', 'heading')).toBe('A heading');
    const text = 'One. Two words. Three.';
    expect(sentenceAround(text, text.indexOf('One'), text.indexOf('Two') + 3)).toEqual({ start: 0, end: text.indexOf('Three') - 1 });
  });

  it('ends a sentence at "et al." or "etc." before a capital letter, and never at "E.g." (review M18-05)', () => {
    expect(around('As shown by Smith et al. The next one.', 'shown')).toBe('As shown by Smith et al.');
    expect(around('Smith et al. found it. Next.', 'found')).toBe('Smith et al. found it.');
    expect(around('Apples, pears, etc. Then rest.', 'pears')).toBe('Apples, pears, etc.');
    expect(around('E.g. This holds. Next.', 'holds')).toBe('E.g. This holds.');
  });

  it('a passage ending in closing marks ends its own sentence (review M18-05)', () => {
    const text = 'He said “stop.” Then left.';
    const i = text.indexOf('stop');
    expect(sentenceAround(text, i, text.indexOf('”') + 1)).toEqual({ start: 0, end: text.indexOf('”') + 1 });
  });

  it('known limits (K-60): a single capital is taken for an initial, and a heading on a PDF page joins the next sentence', () => {
    expect(around('Take vitamin C. Then rest.', 'Take')).toBe('Take vitamin C. Then rest.');
    expect(around('3 Results\nWe find more. Next.', 'find')).toBe('3 Results\nWe find more.');
  });

  it('is safe at the edges', () => {
    expect(sentenceAround('', 0, 0)).toEqual({ start: 0, end: 0 });
    expect(sentenceAround('No end', 99, 120)).toEqual({ start: 0, end: 6 });
  });
});
