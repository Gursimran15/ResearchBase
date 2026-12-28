import { asWords } from './answer';
import { ownReading, ownWords, restsOn, wordsOfModel } from './own';
import type { AiFragment, ReaderState } from '../types';

const f = (text: string, quote?: string) => ({ text, ...(quote ? { quote } : {}) });
const QUOTE = 'We assume a steady load on every machine.';

describe('what of a reader’s text is their own (D-46, review M33-02)', () => {
  it('a saved answer keeps the reader’s question, answer and remark, not the model’s lines or the passages', () => {
    const body = ['Q: What is kept?', 'A: The last, I think.', 'A (m, not checked by me): It is.', `   “${QUOTE}” (§2 Method, p. 2)`, 'A (m, checked by me): The load! [x](y) is\nsteady, always and everywhere.', 'In the paper: “Short.” (Page 1)', 'My own remark.'].join('\n');
    expect(ownWords(body, [f('It is.', QUOTE), f('The load![x](y) is\nsteady, always and everywhere.'), f('?', 'Short.')])).toBe('Q: What is kept?\nA: The last, I think.\nMy own remark.');
  });
  it('a question the model asked goes, the answer to it stays', () => {
    expect(ownWords('Q: Why?\nA: Because.', [f('Why?')])).toBe('A: Because.');
  });
  it('short words of a model are not cut out of the reader’s sentences', () => {
    expect(ownWords('It is. And so I say: It is.', [f('It is.')])).toBe('It is. And so I say: It is.');
    expect(ownWords('A (m, checked by me): It is. But not for me.', [f('It is.')])).toBe('A (m, checked by me): It is. But not for me.');
    expect(ownWords('It is.', [f('It is.')])).toBe('');
  });
  it('long ones are, wherever the reader put them', () => {
    expect(ownWords(`I copied: ${QUOTE}\nMine.`, [f('x', QUOTE)])).toBe('I copied: \nMine.');
    expect(ownWords('The model claims this is new. I doubt it.', [f('The model claims this is new.')])).toBe('I doubt it.');
  });
  it('a text without any of it stays to the letter', () => {
    const own = ' Two  spaces\n\n\n\nand “” marks ';
    expect([ownWords(own, []), ownWords(own, [f('Something else entirely, and long')])]).toEqual([own, own]);
  });
  it('of an answer the reader changed, both wordings count', () => {
    expect(wordsOfModel({ text: 'New', quote: { text: 'q' }, meta: { original: 'Old' } } as unknown as AiFragment)).toEqual([{ text: 'New', quote: 'q' }, { text: 'Old' }]);
    expect(wordsOfModel({ text: 'New' } as AiFragment)).toEqual([{ text: 'New' }]);
  });
  it('a text rests on what an answer was made with while its words stand there, also as they were taken over', () => {
    const w = (text: string, ...about: string[]) => ({ text, about });
    const long = 'The model says ![x](y) of this paper.';
    expect(restsOn(`Before. ${asWords(long)} After.`, [w(long, 'a', 'b'), w('Something else, and long enough', 'c'), w(long, 'b', 'd'), { text: 'Before.' }])).toEqual(['a', 'b', 'd']);
    expect(restsOn('Short', [w('Short', 'a')])).toEqual(['a']);
    expect(restsOn('So short', [w('short', 'a')])).toEqual([]);
    expect([restsOn(' ', [w(' ', 'a')]), restsOn('Mine.\r\nAnd mine.', [w('', 'a'), w('Not there at all, as it seems', 'b')])]).toEqual([[], []]);
    expect(restsOn(`Two\r\nlines of ${long}`, [w(`Two\nlines of ${long}`, 'a')])).toEqual(['a']);
  });
  it('drafts taken over in a reading state go, also as points of the plan', () => {
    const r = { pass1: { fiveCs: { category: { text: 'A tool', checked: true }, context: { text: 'My view', checked: true } }, considered: { overt: 'A tool' }, plan: ['Read §2', 'Mine'] }, pass3: { rebuild: 'A tool' } } as unknown as ReaderState;
    expect(ownReading(r, [f('A tool'), f('Read §2')])).toEqual({ pass1: { fiveCs: { category: { text: '', checked: true }, context: { text: 'My view', checked: true } }, considered: { overt: '' }, plan: ['', 'Mine'] }, pass3: { rebuild: '' } });
    expect(ownReading({ status: 'read' } as unknown as ReaderState, [])).toEqual({ status: 'read' });
  });
});
