import { pieceText } from './document';
import { pdfPaperDocument, pageBlockId } from './pdfdocument';
import { buildPageText, PAGE_TEXT_SCHEMA, TEXT_RULE, type PageTextMap } from './pdftext';

const item = (str: string, hasEOL = true) => ({ str, dir: 'ltr', transform: [10, 0, 0, 10, 72, 700], width: str.length * 5, height: 10, hasEOL });
const map: PageTextMap = {
  schema: PAGE_TEXT_SCHEMA, rule: TEXT_RULE, extractor: { library: 'pdfjs-dist', version: 'test' }, pageCount: 3,
  pages: [buildPageText(1, [0, 0, 612, 792], 0, [item('Spectral methods'), item('for graphs')]), buildPageText(3, [0, 0, 612, 792], 90, [item('Third page', false)])],
};

describe('pdfPaperDocument', () => {
  it('gives one piece per page with text, whose one block is exactly the page text', () => {
    const doc = pdfPaperDocument('w', 'v', map);
    expect(doc.pieces.map((p) => [p.id, p.page, p.title, p.blocks[0]!.id])).toEqual([['page-1', 1, 'Page 1', pageBlockId(1)], ['page-3', 3, 'Page 3', pageBlockId(3)]]);
    expect(pieceText(doc.pieces[0]!)).toBe(map.pages[0]!.text);
    expect(map.pages[0]!.text).toBe('Spectral methods\nfor graphs\n');
    expect(doc).toMatchObject({ workId: 'w', versionId: 'v' });
  });

  it('gives an empty document for a map without text', () => {
    expect(pdfPaperDocument('w', 'v', { ...map, pages: [] }).pieces).toEqual([]);
  });
});
