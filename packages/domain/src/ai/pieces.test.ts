import { buildPageText, documentText, type PageTextMap } from '../pdftext';
import { pieceAt, pieceName, piecesOf, piecesOnPage, readingPieces, textOfPiece } from './pieces';

type L = [text: string, size?: number];
/** Pages of lines, each a size (10 unless given) and, as on paper, 12 points below the one above. */
export function mapOf(...pages: L[][]): PageTextMap {
  return {
    schema: 1, rule: 'rb-text-1', extractor: { library: 'pdfjs-dist', version: 'test' }, pageCount: pages.length,
    pages: pages.map((lines, i) => buildPageText(i + 1, [0, 0, 612, 792], 0, lines.map(([str, size = 10], k) => ({ str, dir: 'ltr', transform: [size, 0, 0, size, 72, 720 - 12 * k], width: 300, height: size, hasEOL: true })))),
  };
}
const body = (n: number, what = 'body'): L[] => Array.from({ length: n }, (_, i): L => [`The ${what} text goes on in line ${i + 1} of this part and says a little more`]);
const names = (m: PageTextMap) => readingPieces(m, 'v').map((p) => pieceName(p));

const paper = mapOf(
  [['A Synthetic Paper', 18], ['Ada Test', 12], ['Abstract', 12], ...body(3, 'abstract'), ['1 Introduction', 12], ...body(4, 'introduction'), ['Figure 1: How the parts', 9], ['fit together.', 9], ...body(2, 'introduction')],
  [['2 Method', 12], ['2.1 Data', 11], ...body(3, 'data'), ['2.1.1 Cleaning', 11], ...body(2, 'cleaning'), ['2.2 Model', 11], ...body(3, 'model')],
  [['3 Results', 12], ...body(3, 'results'), ['References', 12], ['1 Some Author. A title'], ['2 Another Author. A title']],
);

describe('the reading pieces of a PDF', () => {
  it('are its sections, figures and tables, in order', () => {
    expect(names(paper)).toEqual(['Title and beginning', 'Abstract', '§1 Introduction', 'Figure 1', '§2.1 Method: Data', '§2.2 Model', '§3 Results', 'References']);
    const [, , intro, figure, data] = readingPieces(paper, 'v');
    expect(textOfPiece(paper, figure!)).toBe('Figure 1: How the parts\nfit together.');
    expect(textOfPiece(paper, intro!)).not.toContain('fit together');
    expect(textOfPiece(paper, intro!)).toMatch(/^1 Introduction\n[^]*line 4[^]*line 2 /);
    expect(textOfPiece(paper, data!)).toContain('2.1.1 Cleaning');
    expect(data!.page).toBe(2);
  });

  it.each([
    ['a paper with sections', paper],
    ['one without', mapOf(body(5), body(4))],
    ['one that is empty', mapOf([])],
    ['headings on the last line', mapOf([['1 One', 12], ...body(1), ['2 Two', 12], ...body(1), ['3 Three', 12]])],
    ['captions that touch headings', mapOf([['1 One', 12], ['Table 1: Numbers', 9], ['2 Two', 12], ['Figure 1: A', 9], ['Figure 2: B', 9], ['3 Three', 12], ...body(1)])],
    ['a page that ends in a caption', mapOf([['1 One', 12], ['2 Two', 12], ['3 Three', 12], ['Figure 1: Ends here', 9]], body(2))],
  ])('divide the text: each character is in exactly one piece (%s)', (_, map) => {
    const pieces = readingPieces(map, 'v');
    const count = map.pages.map((p) => new Array<number>(p.text.length).fill(0));
    for (const p of pieces) for (const s of p.spans) for (let i = s.start; i < s.end; i++) count[s.page - 1]![i]!++;
    expect(count.flat().every((n) => n === 1)).toBe(true);
    expect(new Set(pieces.map((p) => p.id)).size).toBe(pieces.length);
    expect(documentText(map).length).toBe(count.flat().length + map.pages.length - 1);
  });

  it('of a page are all that have words on it, also one that began on the page before', () => {
    const m = mapOf([['1 One', 12], ...body(2), ['2 Two', 12], ...body(2)], [...body(2), ['Figure 1: Here', 9], ['3 Three', 12], ...body(2)]);
    const on = (page: number) => piecesOnPage(m, readingPieces(m, 'v'), page).map(pieceName);
    expect([on(1), on(2), on(3)]).toEqual([['§1 One', '§2 Two'], ['§2 Two', 'Figure 1', '§3 Three'], []]);
  });

  it('are pages where fewer than three headings are found', () => {
    expect(names(mapOf([['1 Introduction', 12], ...body(3)], [['2 Method', 12], ...body(3)]))).toEqual(['Page 1', 'Page 2']);
  });

  it('take a number only in its turn: no rows of a table, no items of a list, no references', () => {
    const m = mapOf([['1 Introduction', 12], ...body(2), ['3 Layers were used'], ['1 First do this'], ['2 Method', 12], ...body(2), ['2 Second Thing'], ['3 Results', 12], ...body(2)]);
    expect(names(m)).toEqual(['§1 Introduction', '§2 Method', '§3 Results']);
  });

  it('know headings set in the size of the text, also with Roman numbers', () => {
    expect(names(mapOf([['I. INTRODUCTION'], ...body(2), ['II. METHOD'], ...body(2), ['III. RESULTS'], ...body(2), ['IV. END'], ...body(1)]))).toEqual(['§I INTRODUCTION', '§II METHOD', '§III RESULTS', '§IV END']);
  });

  it('end a caption in the size of the text with its sentence', () => {
    const m = mapOf([['1 One', 12], ...body(1), ['Table 1: What was measured'], ['in three places.'], ...body(2, 'following'), ['2 Two', 12], ...body(1), ['3 Three', 12], ...body(1)]);
    expect(textOfPiece(m, readingPieces(m, 'v').find((p) => p.kind === 'figure')!)).toBe('Table 1: What was measured\nin three places.');
  });

  it('carry the version and the place in their identifier, so that a state never passes to another text', () => {
    const ids = readingPieces(paper, 'v').map((p) => p.id);
    expect(readingPieces(paper, 'v').map((p) => p.id)).toEqual(ids);
    expect(readingPieces(paper, 'w').some((p) => ids.includes(p.id))).toBe(false);
    const longer = mapOf([['A Synthetic Paper', 18], ['Ada Test', 12], ['Abstract', 12], ...body(4, 'abstract'), ['1 Introduction', 12], ...body(4), ['2 Method', 12], ...body(1), ['3 Results', 12], ...body(1)]);
    expect(readingPieces(longer, 'v').slice(1).some((p) => ids.includes(p.id))).toBe(false);
  });

  it('are found by a place in the text, and all those a passage touches', () => {
    const pieces = readingPieces(paper, 'v');
    const at = paper.pages[0]!.text.indexOf('fit together');
    expect(pieceAt(pieces, 1, at)!.number).toBe('Figure 1');
    expect(pieceAt(pieces, 1, 99_999)).toBeNull();
    expect(piecesOf(pieces, { page: 1, start: at - 40, end: at + 30 }).map((p) => p.number)).toEqual(['1', 'Figure 1']);
  });
});
