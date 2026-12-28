import type { Annotation, ComparisonTable, Nugget, Work } from '../types';
import { cellOf, changeCell, changeTable, COLUMNS, fittingFor, mergeRows, splitRows, TABLE, tableCsv, tableMarkdown, tableProblem, tableTex, tidyCells, withoutNugget, type CellChange, type TableChange } from './table';

const nugget = (id: string, o: Partial<Nugget> = {}): Nugget => ({ id, workId: 'w1', kind: 'method', text: `Nugget ${id}`, quote: '', pieceId: 'p', ownerId: 'me', checked: true, ...o });
const work = (id: string, o: Partial<Work> = {}): Work => ({ id, workspaceId: 'ws', title: `Paper ${id}`, authors: [{ family: 'Doe', given: 'A' }], year: 2026, citationKey: `doe${id}`, type: 'article', status: 'published', tags: [], abstract: '', ...o }) as Work;
const table = (o: Partial<ComparisonTable> = {}): ComparisonTable => ({
  id: 't', title: 'Caches', projectId: null, ownerId: 'me', workIds: ['w1', 'w2'], columns: [{ id: 'c1', label: 'Mechanism' }, { id: 'c2', label: 'Results' }], cells: {}, createdAt: '', updatedAt: '', ...o,
});

describe('a table of papers side by side (REQ-IDEA-06)', () => {
  it('keeps only cells of its papers and columns, and none that is empty', () => {
    const cells = { w1: { c1: { text: ' Mine ', nuggetIds: ['n', 'n'] }, c2: { text: '  ', nuggetIds: [] }, gone: { text: 'x', nuggetIds: [] } }, w2: { c1: { text: '', nuggetIds: ['m'] } }, w9: { c1: { text: 'x', nuggetIds: [] } } };
    expect(tidyCells(table({ cells }))).toEqual({ w1: { c1: { text: ' Mine ', nuggetIds: ['n'] } }, w2: { c1: { text: '', nuggetIds: ['m'] } } });
    expect(cellOf(table(), 'w1', 'c1')).toEqual({ text: '', nuggetIds: [] });
  });

  it('says why it cannot be kept', () => {
    expect(tableProblem(table())).toBeNull();
    expect([table({ title: ' ' }), table({ columns: [] }), table({ columns: [{ id: 'a', label: ' ' }] }), table({ columns: [{ id: 'a', label: 'Data' }, { id: 'b', label: ' data' }] }), table({ workIds: ['w1', 'w1'] }), table({ workIds: Array.from({ length: 101 }, (_, i) => `w${i}`) })].map((t) => tableProblem(t))).toEqual([
      'Give the table a title.', 'Add a column to the table.', 'Give each column a name.', 'Two columns have the same name. Rename one.', 'A paper or a column is there twice. Remove one of them.', 'A table can have at most 100 papers. Remove one first.',
    ]);
  });

  it('changes only what a change names (review M38-03)', () => {
    const x = (text: string) => ({ text, nuggetIds: [] });
    const start = table({ cells: { w1: { c1: x('One'), c2: x('Two') }, w2: { c1: x('Three') } } });
    const after = (c: TableChange, t = start) => { const { workIds, columns, cells, title } = changeTable(t, c); return { title, workIds, columns: columns.map((k) => `${k.id} ${k.label}`), cells }; };
    const before = after({ do: 'title', title: 'Caches' });
    expect(after({ do: 'title', title: ' New ' })).toEqual({ ...before, title: 'New' });
    expect(after({ do: 'label', columnId: 'c2', label: ' Found ' })).toEqual({ ...before, columns: ['c1 Mechanism', 'c2 Found'] });
    expect(after({ do: 'papers', add: ['w3', 'w1'], remove: ['w2'] })).toEqual({ ...before, workIds: ['w1', 'w3'], cells: { w1: start.cells.w1 } });
    expect(after({ do: 'remove-column', columnId: 'c1' })).toEqual({ ...before, columns: ['c2 Results'], cells: { w1: { c2: x('Two') } } });
    expect(after({ do: 'move-column', columnId: 'c1', by: 1 }).columns).toEqual(['c2 Results', 'c1 Mechanism']);
    for (const c of [{ columnId: 'c1', by: -1 }, { columnId: 'c2', by: 1 }, { columnId: 'gone', by: 1 }] as const) expect(after({ do: 'move-column', ...c })).toEqual(before);
    expect(after({ do: 'add-column', columnId: 'c3' }).columns).toEqual(['c1 Mechanism', 'c2 Results', 'c3 Column 3']);
    const named = table({ columns: [{ id: 'c1', label: 'column 3' }, { id: 'c2', label: 'Results' }] });
    expect(after({ do: 'add-column', columnId: 'c3' }, named).columns.at(-1)).toBe('c3 Column 4');
  });

  it('a cell takes nuggets of its own paper, forgets those that are gone, and grows to a limit (review M38-01, M38-10)', () => {
    const nuggets = new Map([['a', nugget('a')], ['b', nugget('b')], ['of-w2', nugget('of-w2', { workId: 'w2' })]]);
    const start = table({ cells: { w1: { c1: { text: 'One', nuggetIds: ['gone', 'a'] } } } });
    const of = (c: CellChange, t = start, w = 'w1', col = 'c1') => { const r = changeCell(t, w, col, c, nuggets); return typeof r === 'string' ? r : cellOf(r, w, col); };
    expect(of({ text: 'Two' })).toEqual({ text: 'Two', nuggetIds: ['a'] });
    expect(of({ add: 'b' })).toEqual({ text: 'One', nuggetIds: ['a', 'b'] });
    expect(of({ remove: 'a' })).toEqual({ text: 'One', nuggetIds: [] });
    expect([of({ add: 'of-w2' }), of({ add: 'never' })]).toEqual(Array(2).fill('That nugget is of another paper. Choose one of this paper.'));
    expect([of({ text: 'x' }, start, 'w9'), of({ text: 'x' }, start, 'w1', 'c9')]).toEqual(Array(2).fill('This paper or column is not in the table any more. Open the table again.'));
    // After the undo of a merge a nugget is of another paper again (review M39, residue 1).
    expect(of({ text: 'Two' }, table({ cells: { w1: { c1: { text: 'One', nuggetIds: ['of-w2', 'a'] } } } }))).toEqual({ text: 'Two', nuggetIds: ['a'] });
    expect(of({ text: 'x'.repeat(TABLE.cell + 1) })).toBe('A cell can hold at most 5,000 characters. Shorten the text.');
    // Two that a merge put together are longer: they can be shortened, and not made longer.
    const long = table({ cells: { w1: { c1: { text: 'x'.repeat(8_000), nuggetIds: [] } } } });
    expect(of({ text: 'x'.repeat(7_000) }, long)).toMatchObject({ text: 'x'.repeat(7_000) });
    expect(of({ text: 'x'.repeat(8_001) }, long)).toBe('A cell can hold at most 5,000 characters. Shorten the text.');
    const many = new Map(Array.from({ length: 101 }, (_, i) => [`n${i}`, nugget(`n${i}`)]));
    const full = table({ cells: { w1: { c1: { text: '', nuggetIds: [...many.keys()].slice(0, 100) } } } });
    expect(changeCell(full, 'w1', 'c1', { add: 'n100' }, many)).toBe('A cell can hold at most 100 nuggets. Remove one first.');
  });

  it('loses a nugget that is deleted, and is the same table where it did not stand', () => {
    const t = table({ cells: { w1: { c1: { text: '', nuggetIds: ['a'] }, c2: { text: 'Two', nuggetIds: ['b', 'a'] } } } });
    expect(withoutNugget(t, 'a').cells).toEqual({ w1: { c2: { text: 'Two', nuggetIds: ['b'] } } });
    expect(withoutNugget(t, 'z')).toBe(t);
  });

  it('with more papers than fit, after a merge was taken back, may keep them and not grow (review M38-10)', () => {
    const of = (n: number) => table({ workIds: Array.from({ length: n }, (_, i) => `w${i}`) });
    expect([tableProblem(of(101), 101), tableProblem(of(101), 102), tableProblem(of(102), 101), tableProblem(of(101))].map((p) => p === null)).toEqual([true, true, false, false]);
  });

  it('offers what the reader recorded by the name of a column, each once', () => {
    const note = (category: Annotation['category'], body: string) => ({ category, body }) as Annotation;
    const c = (text: string) => ({ text, checked: true });
    const had = {
      nuggets: [nugget('a'), nugget('b', { kind: 'claim', text: 'It is faster' }), nugget('c', { kind: 'idea' })],
      annotations: [note('assumption', 'Steady load'), note('evidence', 'Two traces'), note('claim', 'It is faster'), note('claim', ' ')],
      fiveCs: { category: c('x'), context: c('Caching'), correctness: c('Looks valid'), contributions: c('A policy'), clarity: c('y') },
    };
    const of = (label: string) => fittingFor({ label }, had).map((f) => f.text);
    expect(COLUMNS.map(of)).toEqual([['Nugget a'], ['Steady load', 'Looks valid'], ['Two traces'], ['It is faster', 'A policy']]);
    expect(fittingFor({ label: 'Results' }, had)[0]).toEqual({ from: 'nugget', text: 'It is faster', nuggetId: 'b' });
    expect(of('Price')).toEqual(['Nugget a', 'It is faster', 'Nugget c']);
  });

  it('follows two papers that become one, and back', () => {
    const x = (text: string, ...nuggetIds: string[]) => ({ text, nuggetIds });
    const one = table({ workIds: ['w2', 'w3'], cells: { w2: { c1: x('Theirs', 'n') } } });
    const moved = mergeRows(one, 'w1', 'w2')!;
    expect(moved.table).toEqual({ ...one, workIds: ['w1', 'w3'], cells: { w1: { c1: x('Theirs', 'n') } } });
    const since = { ...moved.table, cells: { w1: { c1: x('Theirs', 'n'), c2: x('Since') } } };
    expect(splitRows(since, moved.was, 'w1', 'w2')).toEqual({ ...one, cells: { w2: { c1: x('Theirs', 'n'), c2: x('Since') } } });
    expect(mergeRows(one, 'w2', 'w9')).toBeNull();

    const both = table({ workIds: ['w1', 'w2', 'w3'], cells: { w1: { c1: x('Mine', 'm'), c2: x('Same') }, w2: { c1: x('Theirs', 'n'), c2: x('Same') }, w3: { c1: x('Third') } } });
    const put = mergeRows(both, 'w1', 'w2')!;
    expect(put.table).toEqual({ ...both, workIds: ['w1', 'w3'], cells: { w1: { c1: x('Mine\nTheirs', 'm', 'n'), c2: x('Same') }, w3: { c1: x('Third') } } });
    expect(splitRows(put.table, put.was, 'w1', 'w2')).toEqual(both);
    const changed = { ...put.table, cells: { ...put.table.cells, w1: { ...put.table.cells.w1, c1: x('Both, in my words') } } };
    expect(splitRows(changed, put.was, 'w1', 'w2').cells).toEqual({ ...both.cells, w1: { c1: x('Both, in my words'), c2: x('Same') } });
    // The row was taken out since: nothing comes back.
    expect(splitRows({ ...put.table, workIds: ['w3'], cells: {} }, put.was, 'w1', 'w2').workIds).toEqual(['w3']);
  });

  const parts = () => ({
    table: table({ cells: { w1: { c1: { text: 'Keeps | what\nwas used', nuggetIds: ['a', 'gone', 'of-w2'] }, c2: { text: '=1+1', nuggetIds: [] } } } }),
    works: [work('w1', { title: 'A [Cache] & more' }), work('w2', { title: '', year: null as never })],
    nuggets: new Map([['of-w2', nugget('of-w2', { workId: 'w2', text: 'Words of the other paper' })], ['a', nugget('a', { text: '50% ![x](http://evil.example/x.png)', at: { page: 3, start: 0, end: 1 } })]]),
  });

  it('is written as Markdown that stays one table and loads nothing', () => {
    const t = tableMarkdown(parts());
    expect(t.trim().split('\n')).toHaveLength(4);
    expect(t).toContain('Keeps \\| what was used<br>50%');
    expect(t).toContain('(p. 3)');
    expect(t).not.toContain('![x](');
    for (const l of t.trim().split('\n')) expect(l.replace(/\\\|/g, '').split('|')).toHaveLength(5);
    expect(t).toContain('| Untitled |');
    expect(t + tableCsv(parts())).not.toContain('Words of the other');
  });

  it('is written as CSV without a cell that a spreadsheet would run', () => {
    const t = tableCsv(parts());
    expect(t.startsWith('\uFEFF')).toBe(true);
    expect(t).toContain('doew1');
    expect(t).not.toMatch(/(^|,|")=1\+1/m);
  });

  it('is written for LaTeX with the keys of the exported bibliography, and with its signs escaped', () => {
    const t = tableTex(parts());
    expect(t).toMatch(/\\cite\{doew1\}/);
    expect(t).toContain('\\& more');
    expect(t).toContain('50\\%');
    expect(t.match(/\\\\$/gm)).toHaveLength(3);
    expect(t).toContain('\\begin{tabular}{@{}*{3}{>{\\raggedright\\arraybackslash}p{0.327\\textwidth}}@{}}');
  });
});
