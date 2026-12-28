import { asMarkdown, MOST_MARKS, paperPage, projectPage, type PaperPageData } from './generated';
import { parseLinks } from './links';
import { plainLine } from './generated';
import type { Annotation } from '../types';

// Run 4 W9: the page of a paper or project, made from the library. Synthetic data.
const mark = (id: string, o: Partial<Annotation> & { page?: number; quote?: string } = {}): Annotation => {
  const { page = 1, quote = `words ${id}`, ...rest } = o;
  return { id, workId: 'w1', authorId: 'me', category: 'highlight', body: '', audience: { kind: 'private' }, createdAt: '2026-12-21T00:00:00Z', replies: [],
    anchor: { versionId: 'v1', pieceId: `page-${page}`, quote, prefix: '', suffix: '', start: 0, end: quote.length }, ...rest } as Annotation;
};
const data = (o: Partial<PaperPageData> = {}): PaperPageData => ({
  work: { id: 'w1', title: 'Moss on Walls', authors: [{ given: 'Ada', family: 'Ruiz' }], year: 2020, venue: 'Journal of Synthetic Botany', doi: '10.1234/moss', citationKey: 'ruiz2020moss', entryType: 'article', abstract: '' },
  reader: { status: 'reading', lastPiece: 'page-3' },
  marks: [], ownKinds: [], nuggets: [], cites: [], citedBy: [], library: [], mentions: [], projects: [], own: null,
  ...o,
});
const section = (p: ReturnType<typeof paperPage>, id: string) => p.sections.find((s) => s.id === id)!.markdown;

describe('the page of a paper', () => {
  it('the same data gives the same page, byte for byte', () => {
    const d = data({ marks: [mark('b', { page: 2 }), mark('a', { page: 1, category: 'claim', body: 'Strong.' })] });
    expect(asMarkdown(paperPage(d))).toBe(asMarkdown(paperPage(JSON.parse(JSON.stringify(d)) as PaperPageData)));
    expect(asMarkdown(paperPage({ ...d, marks: [...d.marks].reverse() }))).toBe(asMarkdown(paperPage(d)));
  });

  it('says details, citation and reading state, and leads to the place last read', () => {
    const p = paperPage(data());
    expect(p.title).toBe('Moss on Walls');
    expect(section(p, 'details')).toContain('- Authors: Ada Ruiz');
    expect(section(p, 'details')).toContain('`\\cite{ruiz2020moss}`');
    expect(section(p, 'details')).toContain('DOI: `10.1234/moss`');
    expect(section(p, 'reading')).toBe('Reading. Last read at [[paper:w1#p3|page 3]].');
  });

  it('groups marks by kind, in page order, each linking to its page, with what was written on it; removed marks are left out', () => {
    const p = paperPage(data({ marks: [
      mark('h2', { page: 4, quote: 'later words' }), mark('h1', { page: 2, quote: 'earlier words' }),
      mark('c', { page: 3, category: 'claim', quote: 'it holds', body: 'Check this.' }),
      mark('gone', { page: 1, removedBy: 'me' }),
      { ...mark('fig', { page: 5 }), anchor: { versionId: 'v1', pieceId: 'page-5', figureId: 'f1', page: 5, rect: { x: 0, y: 0, w: 1, h: 1 } }, part: 'figure' } as Annotation,
      { ...mark('part', { page: 6 }), anchor: { versionId: 'v1', pieceId: 'page-6', figureId: 'f1', page: 6, rect: { x: 0, y: 0, w: 1, h: 1 } } } as Annotation,
      { ...mark('area', { page: 7 }), anchor: { versionId: 'v1', pieceId: 'page-7', figureId: 'f1', page: 7, rect: { x: 0, y: 0, w: 1, h: 0.1 }, area: true, rects: [{ x: 0, y: 0, w: 1, h: 0.1 }] } } as Annotation,
    ] }));
    const m = section(p, 'marks');
    expect(m).toContain('### Highlight (5)');
    expect(m.indexOf('earlier words')).toBeLessThan(m.indexOf('later words'));
    expect(m).toContain('- Figure [[paper:w1#p5|p. 5]]');
    expect(m).toContain('- A part of the page [[paper:w1#p6|p. 6]]');
    // A mark by area is called so, as in the reader (review R5-2-07).
    expect(m).toContain('- Marked by area (its text could not be matched) [[paper:w1#p7|p. 7]]');
    expect(m).toContain('### Claim (1)\n\n- “it holds” [[paper:w1#p3|p. 3]]: Check this.');
    expect(m).not.toContain('words gone');
    expect(m.indexOf('### Highlight')).toBeLessThan(m.indexOf('### Claim'));
    expect(paperPage(data()).sections.find((s) => s.id === 'marks')!.markdown).toMatch(/^No marks yet/);
  });

  it('a mark of one’s own kind stands under its name; too many are counted, not listed', () => {
    const own = { id: 'k1', name: 'Method step', colour: '#123456', sign: 'M' };
    const many = Array.from({ length: MOST_MARKS + 5 }, (_, i) => mark(`m${String(i).padStart(3, '0')}`, { page: 1 + i }));
    const p = paperPage(data({ ownKinds: [own], marks: [...many, mark('o', { category: 'note', own })] }));
    expect(section(p, 'marks')).toContain('### Method step (1)');
    expect(section(p, 'marks')).toContain(`### Highlight (${MOST_MARKS + 5})`);
    expect(section(p, 'marks')).toContain('- And 5 more: open the paper to see them.');
  });

  it('what a reader wrote cannot make a link, a heading or a formula, and a title with brackets keeps its link whole', () => {
    const p = paperPage(data({
      work: { ...data().work, title: 'On [[Things]] | and $x$' },
      marks: [mark('x', { quote: '# not a heading [[Evil]] `code` $y$' , body: '> no quote' })],
      cites: [{ id: 'w2', title: 'A ]] tricky | title' }],
    }));
    const md = asMarkdown(p);
    const links = parseLinks(md).map((l) => l.target);
    expect(links).not.toContain('Evil');
    expect(links).not.toContain('Things');
    expect(links).toContain('paper:w2');
    expect(md).toContain('[[paper:w2|A tricky title]]');
    expect(section(p, 'marks')).toContain('\\# not a heading \\[\\[Evil\\]\\] \\`code\\` \\$y\\$');
  });

  it('names related papers: what it cites, what cites it, and papers by the same authors; and the pages that link to it', () => {
    const p = paperPage(data({
      cites: [{ id: 'w2', title: 'Old Walls' }], citedBy: [{ id: 'w3', title: 'Newer Walls' }],
      library: [{ id: 'w1', title: 'Moss on Walls', authors: [{ given: 'Ada', family: 'Ruiz' }] }, { id: 'w4', title: 'Lichens', authors: [{ given: 'A.', family: 'Ruiz' }] }, { id: 'w5', title: 'Tides', authors: [{ given: 'Ben', family: 'Lee' }] }],
      mentions: [{ id: 'pg', title: 'Bryophytes' }],
      nuggets: [{ id: 'n1', kind: 'claim', text: 'Moss grows north.', pieceId: 'page-2' }],
    }));
    expect(section(p, 'related')).toContain('### It cites\n\n- [[paper:w2|Old Walls]]');
    expect(section(p, 'related')).toContain('### Cited by\n\n- [[paper:w3|Newer Walls]]');
    expect(section(p, 'related')).toContain('### By the same authors\n\n- [[paper:w4|Lichens]]: both by A. Ruiz');
    expect(section(p, 'related')).not.toContain('Tides');
    expect(section(p, 'mentions')).toBe('- [[Bryophytes]]');
    expect(section(p, 'notes')).toBe('### Claims\n\n- Moss grows north. [[paper:w1#p2|p. 2]]');
  });
});

describe('the page of a project', () => {
  it('lists its papers by reading state with their marks, ideas, open problems and the pages about its papers', () => {
    const p = projectPage({
      project: { id: 'p1', name: 'Walls', description: 'What grows on walls.', goal: 'A survey.' },
      papers: [{ id: 'a', title: 'B paper', status: 'read', marks: 2 }, { id: 'b', title: 'A paper', status: 'reading', marks: 0 }, { id: 'c', title: 'C paper', status: 'read', marks: 1 }],
      ideas: [{ id: 'i', title: 'Count moss', status: 'exploring' }],
      problems: [{ id: 'o1', title: 'No data in winter', status: 'open' }, { id: 'o2', title: 'Dropped one', status: 'dropped' }],
      pages: [{ id: 'pg', title: 'Bryophytes' }],
      own: null,
    });
    const md = asMarkdown(p);
    expect(md).toContain('**Goal:** A survey.');
    expect(md.indexOf('### Reading (1)')).toBeLessThan(md.indexOf('### Read (2)'));
    expect(md).toContain('### Read (2)\n\n- [[paper:a|B paper]], 2 marks\n- [[paper:c|C paper]], 1 mark');
    expect(md).toContain('- Count moss (exploring)');
    expect(md).toContain('- No data in winter');
    expect(md).not.toContain('Dropped one');
    expect(md).toContain('- [[Bryophytes]]');
  });
});

describe('a line kept as text (review R4-2b-01)', () => {
  it('escapes the dot or bracket after a leading number, not the number', () => {
    expect(plainLine('3.2 Results')).toBe('3\\.2 Results');
    expect(plainLine('1) first')).toBe('1\\) first');
    expect(plainLine('10.1145/123 is a DOI')).toBe('10\\.1145/123 is a DOI');
    expect(plainLine('# heading')).toBe('\\# heading');
    expect(plainLine('2024 was a year')).toBe('2024 was a year');
  });
});
