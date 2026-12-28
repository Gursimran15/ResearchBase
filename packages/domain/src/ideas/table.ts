import { asWords } from '../ai/answer';
import { escapeTex, exportBib } from '../biblio/bibtex';
import { csvCell } from '../biblio/interchange';
import type { Annotation, ComparisonCell, ComparisonColumn, ComparisonTable, Id, Nugget, ReaderState, Work } from '../types';

/**
 * Tables that set papers side by side (REQ-IDEA-06): by mechanism, assumptions, evidence and results, as PRODUCT names
 * them, or by columns of the reader's own. Nothing in a cell is filled in without the reader.
 */
export const COLUMNS = ['Mechanism', 'Assumptions', 'Evidence', 'Results'] as const;
/** What makes a comparison a related-work matrix. */
export const DIFFERENCE = 'Difference from my work';
export const TABLE = { papers: 100, columns: 20, cell: 5_000, nuggets: 100, label: 100, title: 300 } as const;

/** One object for all empty cells: nothing has to be worked out again for them. */
const EMPTY: ComparisonCell = Object.freeze({ text: '', nuggetIds: Object.freeze([]) as unknown as Id[] });
export const cellOf = (t: Pick<ComparisonTable, 'cells'>, workId: Id, columnId: Id): ComparisonCell => t.cells[workId]?.[columnId] ?? EMPTY;

/** Only cells of papers and columns the table has, without empty ones. */
export function tidyCells(t: Pick<ComparisonTable, 'workIds' | 'columns' | 'cells'>): ComparisonTable['cells'] {
  const out: ComparisonTable['cells'] = {};
  for (const w of t.workIds) {
    const row = t.columns.flatMap((c) => { const x = cellOf(t, w, c.id); return x.text.trim() || x.nuggetIds.length ? [[c.id, { text: x.text, nuggetIds: [...new Set(x.nuggetIds)] }] as [Id, ComparisonCell]] : []; });
    if (row.length) out[w] = Object.fromEntries(row);
  }
  return out;
}

/** Why a table cannot be kept like this, or null. One that had too many papers already, after a merge was taken back, may keep them. */
export function tableProblem(t: Pick<ComparisonTable, 'title' | 'workIds' | 'columns' | 'cells'>, had = 0): string | null {
  if (!t.title.trim()) return 'Give the table a title.';
  if (!t.columns.length) return 'Add a column to the table.';
  if (t.columns.length > TABLE.columns) return `A table can have at most ${TABLE.columns} columns. Remove one first.`;
  if (t.workIds.length > Math.max(TABLE.papers, had)) return `A table can have at most ${TABLE.papers} papers. Remove one first.`;
  if (t.columns.some((c) => !c.label.trim())) return 'Give each column a name.';
  const names = t.columns.map((c) => c.label.trim().toLowerCase());
  if (new Set(names).size < names.length) return 'Two columns have the same name. Rename one.';
  if (new Set(t.columns.map((c) => c.id)).size < names.length || new Set(t.workIds).size < t.workIds.length) return 'A paper or a column is there twice. Remove one of them.';
  return null;
}

/** One change of a table. It names only what changes, so that an older picture of the rest never comes back with it. */
export type TableChange =
  | { do: 'title'; title: string }
  | { do: 'papers'; add: Id[]; remove: Id[] }
  | { do: 'label'; columnId: Id; label: string }
  | { do: 'add-column'; columnId: Id }
  | { do: 'remove-column'; columnId: Id }
  | { do: 'move-column'; columnId: Id; by: 1 | -1 };

export function changeTable(t: ComparisonTable, c: TableChange): ComparisonTable {
  const next = (): Partial<ComparisonTable> => {
    switch (c.do) {
      case 'title': return { title: c.title.trim().slice(0, TABLE.title) };
      case 'papers': return { workIds: [...new Set([...t.workIds.filter((w) => !c.remove.includes(w)), ...c.add])] };
      case 'label': return { columns: t.columns.map((x) => (x.id === c.columnId ? { ...x, label: c.label.trim().slice(0, TABLE.label) } : x)) };
      case 'add-column': {
        const taken = new Set(t.columns.map((x) => x.label.trim().toLowerCase()));
        let n = t.columns.length + 1;
        while (taken.has(`column ${n}`)) n++;
        return { columns: [...t.columns, { id: c.columnId, label: `Column ${n}` }] };
      }
      case 'remove-column': return { columns: t.columns.filter((x) => x.id !== c.columnId) };
      case 'move-column': {
        const at = t.columns.findIndex((x) => x.id === c.columnId);
        const to = at + c.by;
        if (at < 0 || to < 0 || to >= t.columns.length) return {};
        const columns = [...t.columns];
        [columns[at], columns[to]] = [columns[to]!, columns[at]!];
        return { columns };
      }
    }
  };
  const table = { ...t, ...next() };
  return { ...table, cells: tidyCells(table) };
}

/** One change of a cell: its text, or a nugget that is put in or taken out. */
export type CellChange = { text?: string; add?: Id; remove?: Id };

/** The table with the cell changed, or why not. `nuggets` are those that exist, with the paper of each. */
export function changeCell(t: ComparisonTable, workId: Id, columnId: Id, c: CellChange, nuggets: ReadonlyMap<Id, Pick<Nugget, 'workId'>>): ComparisonTable | string {
  if (!t.workIds.includes(workId) || !t.columns.some((x) => x.id === columnId)) return 'This paper or column is not in the table any more. Open the table again.';
  const was = cellOf(t, workId, columnId);
  const text = c.text ?? was.text;
  // Two cells that a merge put together may be longer; they can be shortened, and not made longer still.
  if (text.length > Math.max(TABLE.cell, was.text.length)) return `A cell can hold at most ${TABLE.cell.toLocaleString('en')} characters. Shorten the text.`;
  if (c.add && nuggets.get(c.add)?.workId !== workId) return 'That nugget is of another paper. Choose one of this paper.';
  const nuggetIds = [...new Set([...was.nuggetIds, ...(c.add ? [c.add] : [])])].filter((n) => n !== c.remove && nuggets.get(n)?.workId === workId);
  if (nuggetIds.length > Math.max(TABLE.nuggets, was.nuggetIds.length)) return `A cell can hold at most ${TABLE.nuggets} nuggets. Remove one first.`;
  return { ...t, cells: tidyCells({ ...t, cells: { ...t.cells, [workId]: { ...t.cells[workId], [columnId]: { text, nuggetIds } } } }) };
}

/** A table without a nugget that was deleted; the same one where it did not stand. */
export function withoutNugget(t: ComparisonTable, id: Id): ComparisonTable {
  if (!Object.values(t.cells).some((row) => Object.values(row).some((x) => x.nuggetIds.includes(id)))) return t;
  const cells = Object.fromEntries(Object.entries(t.cells).map(([w, row]) => [w, Object.fromEntries(Object.entries(row).map(([c, x]) => [c, { ...x, nuggetIds: x.nuggetIds.filter((n) => n !== id) }]))]));
  return { ...t, cells: tidyCells({ ...t, cells }) };
}

/** Something the reader recorded about a paper that may belong in a cell. */
export interface Fitting {
  from: 'nugget' | 'highlight' | 'five-c';
  text: string;
  nuggetId?: Id;
}

const KINDS: { name: RegExp; nuggets: readonly Nugget['kind'][]; highlights: readonly Annotation['category'][]; fiveC?: 'contributions' | 'correctness' | 'context' }[] = [
  { name: /\b(mechanisms?|methods?|approach(es)?|designs?|techniques?|how)\b/i, nuggets: ['method'], highlights: [] },
  { name: /\b(assum\w*|limits?|limitations?|conditions?)\b/i, nuggets: [], highlights: ['assumption'], fiveC: 'correctness' },
  { name: /\b(evidence|evaluations?|data|datasets?|experiments?|baselines?)\b/i, nuggets: [], highlights: ['evidence'] },
  { name: /\b(results?|claims?|findings?|contributions?)\b/i, nuggets: ['claim'], highlights: ['claim'], fiveC: 'contributions' },
  { name: /\b(problems?|questions?|goals?)\b/i, nuggets: [], highlights: ['question'], fiveC: 'context' },
];

/** What the reader recorded about one paper, by the name of a column; a column of another name offers nuggets only. */
export function fittingFor(column: Pick<ComparisonColumn, 'label'>, had: { nuggets: readonly Nugget[]; annotations: readonly Annotation[]; fiveCs?: ReaderState['pass1']['fiveCs'] }): Fitting[] {
  const k = KINDS.find((x) => x.name.test(column.label));
  const out: Fitting[] = had.nuggets.filter((n) => !k || k.nuggets.includes(n.kind)).map((n) => ({ from: 'nugget', text: n.text, nuggetId: n.id }));
  if (k) {
    for (const a of had.annotations) if (k.highlights.includes(a.category) && a.body.trim()) out.push({ from: 'highlight', text: a.body.trim() });
    const five = k.fiveC && had.fiveCs?.[k.fiveC]?.text.trim();
    if (five) out.push({ from: 'five-c', text: five });
  }
  const seen = new Set<string>();
  return out.filter((f) => !seen.has(f.text) && !!seen.add(f.text));
}

export type TableFormat = 'markdown' | 'csv' | 'tex';
type TableWork = Pick<Work, 'id' | 'title' | 'year' | 'citationKey'>;
interface Parts { table: ComparisonTable; works: readonly Work[]; nuggets: ReadonlyMap<Id, Nugget> }

/** The words of a cell: the reader's, then those of its nuggets, each with the page it is from. */
const said = (c: ComparisonCell, workId: Id, nuggets: Parts['nuggets']): string[] =>
  [c.text.trim(), ...c.nuggetIds.flatMap((id) => { const n = nuggets.get(id); return n?.workId === workId ? [`${n.text.trim()}${n.at ? ` (p. ${n.at.page})` : ''}`] : []; })].filter(Boolean);
const rowsOf = ({ table, works }: Parts): Work[] => table.workIds.flatMap((id) => works.find((w) => w.id === id) ?? []);
const named = (w: TableWork) => `${w.title.replace(/\s+/g, ' ').trim() || 'Untitled'}${w.year ? ` (${w.year})` : ''}`;
const one = (s: string) => s.replace(/\s+/g, ' ').trim();

export function tableMarkdown(p: Parts): string {
  const cell = (s: string) => asWords(one(s)).replace(/\|/g, '\\|');
  const line = (xs: string[]) => `| ${xs.join(' | ')} |`;
  return `${[
    line(['Paper', ...p.table.columns.map((c) => cell(c.label))]), line(['---', ...p.table.columns.map(() => '---')]),
    ...rowsOf(p).map((w) => line([cell(named(w)), ...p.table.columns.map((c) => said(cellOf(p.table, w.id, c.id), w.id, p.nuggets).map(cell).join('<br>'))])),
  ].join('\n')}\n`;
}

export function tableCsv(p: Parts): string {
  const rows = [['Citation key', 'Paper', 'Year', ...p.table.columns.map((c) => c.label)], ...rowsOf(p).map((w) => [w.citationKey, one(w.title), w.year ? String(w.year) : '', ...p.table.columns.map((c) => said(cellOf(p.table, w.id, c.id), w.id, p.nuggets).join('\n'))])];
  // As the list of papers: a byte-order mark, and no cell that a spreadsheet would run.
  return `\uFEFF${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/** A table for `booktabs`, with `\cite` and the keys of the exported bibliography. */
export function tableTex(p: Parts): string {
  const works = rowsOf(p);
  const t = (s: string) => escapeTex(one(s), 'biblatex');
  const keys = exportBib([...works], 'biblatex').keys;
  const width = (0.98 / (p.table.columns.length + 1)).toFixed(3);
  const line = (xs: string[]) => `  ${xs.join(' & ')} \\\\`;
  return `${[
    '% Needs \\usepackage{booktabs} and \\usepackage{array}.',
    '\\begin{table*}', '  \\centering\\small', `  \\caption{${t(p.table.title)}}`,
    `  \\begin{tabular}{@{}*{${p.table.columns.length + 1}}{>{\\raggedright\\arraybackslash}p{${width}\\textwidth}}@{}}`, '  \\toprule',
    line(['Paper', ...p.table.columns.map((c) => t(c.label))]), '  \\midrule',
    ...works.map((w) => line([`${t(w.title)}~\\cite{${keys[w.id]}}`, ...p.table.columns.map((c) => said(cellOf(p.table, w.id, c.id), w.id, p.nuggets).map(t).join('; '))])),
    '  \\bottomrule', '  \\end{tabular}', '\\end{table*}',
  ].join('\n')}\n`;
}

type Row = Record<Id, ComparisonCell>;
/** What a merge of two papers did to a table, to take it back. `keep` is the kept paper's row where both were there. */
export interface MergedRow { id: Id; at: number; row: Row; keep?: Row }

/** Two papers become one: the row goes to the kept paper, and where both are in the table, their cells are put together. */
/** A table without the rows of papers that are deleted for good. */
export function withoutRows(t: ComparisonTable, gone: ReadonlySet<Id>): ComparisonTable {
  return { ...t, workIds: t.workIds.filter((id) => !gone.has(id)), cells: Object.fromEntries(Object.entries(t.cells).filter(([id]) => !gone.has(id))) };
}

export function mergeRows(t: ComparisonTable, keepId: Id, mergeId: Id): { table: ComparisonTable; was: MergedRow } | null {
  const at = t.workIds.indexOf(mergeId);
  if (at < 0) return null;
  const both = t.workIds.includes(keepId);
  const row = t.cells[mergeId] ?? {};
  const keep = t.cells[keepId] ?? {};
  const joined = both ? joinRows(t, keep, row) : row;
  const { [mergeId]: _gone, ...cells } = t.cells;
  return {
    table: { ...t, workIds: both ? t.workIds.filter((w) => w !== mergeId) : t.workIds.map((w) => (w === mergeId ? keepId : w)), cells: tidyCells({ ...t, workIds: [keepId, ...t.workIds], cells: { ...cells, [keepId]: joined } }) },
    was: { id: t.id, at, row, ...(both ? { keep } : {}) },
  };
}
const joinRows = (t: ComparisonTable, a: Row, b: Row): Row => Object.fromEntries(t.columns.map((c) => {
  const [x, y] = [a[c.id] ?? { text: '', nuggetIds: [] }, b[c.id] ?? { text: '', nuggetIds: [] }];
  return [c.id, { text: [...new Set([x.text.trim(), y.text.trim()])].filter(Boolean).join('\n'), nuggetIds: [...new Set([...x.nuggetIds, ...y.nuggetIds])] }];
}));

/** Takes a merge back. What was written into the row since stays with the kept paper where both had a row. */
export function splitRows(t: ComparisonTable, was: MergedRow, keepId: Id, mergeId: Id): ComparisonTable {
  if (!t.workIds.includes(keepId) || t.workIds.includes(mergeId)) return t;
  if (!was.keep) {
    const { [keepId]: row = {}, ...cells } = t.cells;
    return { ...t, workIds: t.workIds.map((w) => (w === keepId ? mergeId : w)), cells: { ...cells, [mergeId]: row } };
  }
  const now = t.cells[keepId] ?? {};
  const joined = joinRows(t, was.keep, was.row);
  // A cell nobody touched is the kept paper's again; one that was changed keeps the change.
  const back = Object.fromEntries(t.columns.map((c) => [c.id, JSON.stringify(now[c.id] ?? { text: '', nuggetIds: [] }) === JSON.stringify(joined[c.id]) ? was.keep![c.id] ?? { text: '', nuggetIds: [] } : now[c.id] ?? { text: '', nuggetIds: [] }]));
  const workIds = [...t.workIds.slice(0, was.at), mergeId, ...t.workIds.slice(was.at)];
  return { ...t, workIds, cells: tidyCells({ ...t, workIds, cells: { ...t.cells, [keepId]: back, [mergeId]: was.row } }) };
}
