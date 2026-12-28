import { useEffect, useMemo, useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { ArrowLeft, ArrowRight, FileDown, Plus, Table2, Trash2, X } from 'lucide-react';
import { cellOf, COLUMNS, DIFFERENCE, fittingFor, TABLE, tableCsv, tableMarkdown, tableTex, type Fitting, type TableChange, type TableFormat } from '@researchbase/domain/ideas/table';
import type { Annotation, ComparisonColumn, ComparisonTable, Id } from '@researchbase/domain/types';
import { Dialog } from '../components/Dialog';
import { Empty, Field, Pill } from '../components/bits';
import { useCore, useSnap } from '../core';
import { saveTextFile, withKeys } from '../dialogs/common';
import { plural, projectName, relTime } from '../format';
import { useNav } from '../nav';
import { DraftLine, DraftProblem, useDraft } from '../reader/useDraft';

const newId = () => crypto.randomUUID();
const FILE: Record<TableFormat, { label: string; ending: string; mime: string; text: typeof tableMarkdown }> = {
  markdown: { label: 'Markdown', ending: 'md', mime: 'text/markdown', text: tableMarkdown },
  csv: { label: 'CSV', ending: 'csv', mime: 'text/csv', text: tableCsv },
  tex: { label: 'LaTeX', ending: 'tex', mime: 'application/x-tex', text: tableTex },
};
const FROM: Record<Fitting['from'], string> = { nugget: 'your nugget', highlight: 'your highlight', 'five-c': 'your first pass' };

/** Tables that set papers side by side (REQ-IDEA-06). They are kept; nothing in a cell comes without the reader. */
export function Tables({ project }: { project: string }) {
  const snap = useSnap();
  const [open, setOpen] = useState<Id | null>(null);
  const [creating, setCreating] = useState(false);
  const tables = snap.tables.filter((t) => project === 'all' || (project === 'personal' ? !t.projectId : t.projectId === project)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const table = snap.tables.find((t) => t.id === open);
  if (table) return <TableView key={table.id} table={table} onBack={() => setOpen(null)} />;
  return (
    <div className="stack">
      <div className="row-wrap">
        <p className="muted small grow" style={{ margin: 0 }}>
          A table holds your words and nuggets. Beside an empty cell you see what you recorded that may fit; nothing is filled in by itself.
        </p>
        <button type="button" className="btn btn-sm" onClick={() => setCreating(true)}>
          <Plus size={13} aria-hidden /> New table
        </button>
      </div>
      {tables.length === 0 ? (
        <Empty title="No comparison yet" icon={<Table2 size={22} />} actions={<button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>Make the first table</button>}>Put papers side by side, by their mechanism, assumptions, evidence and results, or by columns of your own.</Empty>
      ) : (
        <div className="list" role="list" aria-label="Tables">
          {tables.map((t) => (
            <div key={t.id} role="listitem">
              <button type="button" className="list-item" style={{ width: '100%' }} onClick={() => setOpen(t.id)}>
                <Table2 size={13} aria-hidden />
                <span className="truncate grow">{t.title}</span>
                <span className="muted small">
                  {plural(t.workIds.length, 'paper')} · {t.projectId ? projectName(snap, t.projectId) : 'Personal'} · {relTime(t.updatedAt)}
                </span>
              </button>
            </div>
          ))}
        </div>
      )}
      {creating && <NewTable project={snap.projects.some((p) => p.id === project) ? project : ''} onClose={() => setCreating(false)} onMade={(id) => { setCreating(false); setOpen(id); }} />}
    </div>
  );
}

/** Papers of the reader's own library: a paper of a group is not in it. */
function usePapers() {
  const snap = useSnap();
  return useMemo(() => snap.works.filter((w) => !w.locked), [snap.works]);
}

function PaperPicker({ chosen, onChange, project }: { chosen: readonly Id[]; onChange: (ids: Id[]) => void; project?: string }) {
  const papers = usePapers();
  const [q, setQ] = useState('');
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const pool = papers.filter((w) => (!project || w.projectIds.includes(project) || chosen.includes(w.work.id)) && words.every((x) => w.work.title.toLowerCase().includes(x)));
  return (
    <>
      <Field label="Papers" htmlFor="tb-papers" hint={`${chosen.length} chosen, at most ${TABLE.papers}.${pool.length > 200 ? ` The first 200 of ${pool.length} are shown: search for others.` : ''}`}>
        <input id="tb-papers" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by title" />
      </Field>
      <div className="picker-list" style={{ maxHeight: 260, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
        {pool.slice(0, 200).map((w) => (
          <label key={w.work.id} className="check" style={{ display: 'flex', padding: '4px 8px' }}>
            <input
              type="checkbox"
              checked={chosen.includes(w.work.id)}
              disabled={!chosen.includes(w.work.id) && chosen.length >= TABLE.papers}
              onChange={() => onChange(chosen.includes(w.work.id) ? chosen.filter((x) => x !== w.work.id) : [...chosen, w.work.id])}
            />
            <span className="truncate">{w.work.title}</span>
          </label>
        ))}
        {pool.length === 0 && <p className="muted small" style={{ padding: '4px 8px', margin: 0 }}>No paper found.</p>}
      </div>
    </>
  );
}

function NewTable({ project, onClose, onMade }: { project: string; onClose: () => void; onMade: (id: Id) => void }) {
  const core = useCore();
  const snap = useSnap();
  const own = snap.projects.filter((p) => snap.workspaces.find((w) => w.id === p.workspaceId)?.kind !== 'group');
  const [title, setTitle] = useState('');
  const [matrix, setMatrix] = useState(false);
  const [projectId, setProject] = useState(own.some((p) => p.id === project) ? project : '');
  const [chosen, setChosen] = useState<Id[]>([]);
  const [problem, setProblem] = useState('');
  const make = async () => {
    try {
      const columns = [...COLUMNS, ...(matrix ? [DIFFERENCE] : [])].map((label) => ({ id: newId(), label }));
      onMade(await core.saveTable({ title: title.trim(), projectId: projectId || null, workIds: chosen, columns }));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The table could not be made.');
    }
  };
  return (
    <Dialog
      title="New table"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <WhyNot when={!title.trim()} id="why-tables-119">{'Give the table a title first.'}</WhyNot>
          <button type="button" className="btn btn-primary" aria-describedby={(!title.trim()) ? 'why-tables-119' : undefined} disabled={!title.trim()} onClick={() => void make()}>Create and open</button>
        </>
      }
    >
      <Field label="Title" htmlFor="tb-title">
        <input id="tb-title" className="input" maxLength={TABLE.title} value={title} onChange={(e) => setTitle(e.target.value)} data-autofocus />
      </Field>
      <label className="check" style={{ display: 'flex', marginBottom: 10 }}>
        <input type="checkbox" checked={matrix} onChange={(e) => setMatrix(e.target.checked)} />
        <span>For related work: with a column “{DIFFERENCE}”</span>
      </label>
      <Field label="Project" htmlFor="tb-project" hint="The table stays in your own library.">
        <select id="tb-project" className="select" value={projectId} onChange={(e) => setProject(e.target.value)}>
          <option value="">None</option>
          {own.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      <PaperPicker chosen={chosen} onChange={setChosen} {...(projectId ? { project: projectId } : {})} />
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
    </Dialog>
  );
}

function TableView({ table, onBack }: { table: ComparisonTable; onBack: () => void }) {
  const core = useCore();
  const snap = useSnap();
  const nav = useNav();
  const [choosing, setChoosing] = useState<{ had: readonly Id[]; now: Id[] } | null>(null);
  const [removing, setRemoving] = useState<{ column: ComparisonColumn } | { paper: { id: Id; title: string } } | 'table' | null>(null);
  const [problem, setProblem] = useState('');
  const works = useMemo(() => new Map(snap.works.map((w) => [w.work.id, w])), [snap.works]);
  const nuggets = useMemo(() => new Map(snap.nuggets.map((n) => [n.id, n])), [snap.nuggets]);
  const rows = table.workIds.flatMap((id) => works.get(id) ?? []);
  const { columns } = table;

  /** Only what changes is named: what was typed a moment ago is never sent back as it stood before (review M38-03). */
  const change = (c: TableChange) => core.changeTable(table.id, c);
  const tell = (did: Promise<unknown>) => did.then(() => setProblem(''), (e: unknown) => setProblem(e instanceof Error ? e.message : 'This could not be saved.'));
  const recorded = useRecorded(table.workIds);
  const filled = (is: (workId: Id, columnId: Id) => boolean) => Object.entries(table.cells).some(([w, row]) => Object.keys(row).some((c) => is(w, c)));
  const removeColumn = (c: ComparisonColumn) => void tell(change({ do: 'remove-column', columnId: c.id }));
  const removePaper = (id: Id) => void tell(change({ do: 'papers', add: [], remove: [id] }));
  const exportAs = async (f: TableFormat) => {
    const name = table.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'table';
    saveTextFile(`${name}.${FILE[f].ending}`, FILE[f].text({ table, works: await withKeys(core, snap, rows.map((w) => w.work)), nuggets }), FILE[f].mime);
  };

  return (
    <div className="stack">
      <div className="row-wrap">
        <button type="button" className="btn btn-sm btn-ghost" onClick={onBack}>
          <ArrowLeft size={13} aria-hidden /> All tables
        </button>
        <div className="grow" style={{ minWidth: 220 }}>
          <DraftLine saved={table.title} save={(title) => change({ do: 'title', title })} aria-label="Title of the table" maxLength={TABLE.title} />
        </div>
        <Pill tone="neutral">{table.projectId ? projectName(snap, table.projectId) : 'Personal'}</Pill>
        <button type="button" className="btn btn-sm" onClick={() => setChoosing({ had: table.workIds, now: [...table.workIds] })}>Choose papers</button>
        <button type="button" className="btn btn-sm" disabled={columns.length >= TABLE.columns} onClick={() => void tell(change({ do: 'add-column', columnId: newId() }))}>
          <Plus size={13} aria-hidden /> Add column
        </button>
        {(Object.keys(FILE) as TableFormat[]).map((f) => (
          <button key={f} type="button" className="btn btn-sm" onClick={() => void tell(exportAs(f))} aria-label={`Export ${FILE[f].label}`}>
            <FileDown size={13} aria-hidden /> {FILE[f].label}
          </button>
        ))}
        <button type="button" className="icon-btn" aria-label="Delete table" title="Delete table" onClick={() => setRemoving('table')}>
          <Trash2 size={13} />
        </button>
      </div>
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
      {rows.length === 0 ? (
        <Empty title="No papers in this table" actions={<button type="button" className="btn btn-primary" onClick={() => setChoosing({ had: table.workIds, now: [...table.workIds] })}>Choose papers</button>}>Choose the papers you want to compare.</Empty>
      ) : (
        <div className="table-wrap block" role="region" aria-label="Comparison" tabIndex={0}>
          <table className="table comparison-table" aria-label={table.title}>
            <thead>
              <tr>
                <th scope="col">Paper</th>
                {columns.map((c, i) => (
                  <th key={c.id} scope="col" aria-label={c.label}>
                    <DraftLine saved={c.label} save={(label) => change({ do: 'label', columnId: c.id, label })} aria-label={`Name of column ${c.label}`} maxLength={TABLE.label} />
                    <div className="row" style={{ gap: 2 }}>
                      <button type="button" className="icon-btn" disabled={i === 0} aria-label={`Move ${c.label} left`} onClick={() => void tell(change({ do: 'move-column', columnId: c.id, by: -1 }))}><ArrowLeft size={12} /></button>
                      <button type="button" className="icon-btn" disabled={i === columns.length - 1} aria-label={`Move ${c.label} right`} onClick={() => void tell(change({ do: 'move-column', columnId: c.id, by: 1 }))}><ArrowRight size={12} /></button>
                      <button
                        type="button" className="icon-btn" disabled={columns.length === 1} aria-label={`Remove ${c.label}`}
                        onClick={() => (filled((_w, id) => id === c.id) ? setRemoving({ column: c }) : removeColumn(c))}
                      ><X size={12} /></button>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ work }) => (
                <tr key={work.id}>
                  <th scope="row" style={{ fontWeight: 400, textAlign: 'left', verticalAlign: 'top' }}>
                    <button type="button" className="wikilink" onClick={() => nav.openPaper(work.id)}>{work.title}</button>
                    <div className="muted small">{[work.year, work.venue].filter(Boolean).join(' · ')}</div>
                    <button
                      type="button" className="icon-btn" aria-label={`Take out ${work.title}`} title="Take out of the table"
                      onClick={() => (filled((w) => w === work.id) ? setRemoving({ paper: { id: work.id, title: work.title } }) : removePaper(work.id))}
                    ><X size={12} /></button>
                  </th>
                  {columns.map((c) => <Cell key={c.id} table={table} workId={work.id} title={work.title} column={c} had={recorded.get(work.id) ?? NOTHING} />)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {choosing && (
        <Dialog
          title="Papers of this table"
          onClose={() => setChoosing(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setChoosing(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={() => { void tell(change({ do: 'papers', add: choosing.now.filter((x) => !choosing.had.includes(x)), remove: choosing.had.filter((x) => !choosing.now.includes(x)) })); setChoosing(null); }}>Use these papers</button>
            </>
          }
        >
          <PaperPicker chosen={choosing.now} onChange={(now) => setChoosing({ ...choosing, now })} />
          {table.workIds.some((id) => !choosing.now.includes(id) && table.cells[id]) && <p className="callout callout-warn small" role="alert">What you wrote about a paper you take out is removed with it.</p>}
        </Dialog>
      )}
      {removing && (
        <Dialog
          title={removing === 'table' ? `Delete “${table.title}”?` : 'column' in removing ? `Remove the column “${removing.column.label}”?` : `Take out “${removing.paper.title}”?`}
          size="sm"
          onClose={() => setRemoving(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setRemoving(null)}>Cancel</button>
              <button
                type="button" className="btn btn-danger"
                onClick={() => {
                  if (removing === 'table') void tell(core.deleteTable(table.id));
                  else if ('column' in removing) removeColumn(removing.column);
                  else removePaper(removing.paper.id);
                  setRemoving(null);
                }}
              >{removing === 'table' ? 'Delete' : 'Remove'}</button>
            </>
          }
        >
          <p style={{ margin: 0 }}>{removing === 'table' ? 'The table and what is written in it are erased and cannot be had back.' : 'What is written in its cells is removed too.'} Your papers and nuggets stay.</p>
        </Dialog>
      )}
    </div>
  );
}

type Recorded = Parameters<typeof fittingFor>[1];
const NOTHING: Recorded = { nuggets: [], annotations: [] };
/** What the reader recorded about the papers of a table. The remarks are asked for: the projection has those of open papers only. */
function useRecorded(workIds: readonly Id[]): ReadonlyMap<Id, Recorded> {
  const core = useCore();
  const snap = useSnap();
  const [remarks, setRemarks] = useState<readonly Annotation[]>([]);
  const key = workIds.join(' ');
  useEffect(() => {
    let live = true;
    core.remarks(key ? key.split(' ') : []).then((r) => { if (live) setRemarks(r); }, () => undefined);
    return () => { live = false; };
  }, [core, key, snap.annotations]);
  return useMemo(() => {
    const works = new Map(snap.works.map((w) => [w.work.id, w]));
    const byWork = <X extends { workId: Id }>(xs: readonly X[]) => { const m = new Map<Id, X[]>(); for (const x of xs) m.set(x.workId, [...(m.get(x.workId) ?? []), x]); return m; };
    const wanted = new Set(key.split(' '));
    const [nuggets, annotations] = [byWork(snap.nuggets.filter((n) => wanted.has(n.workId))), byWork(remarks)];
    return new Map([...wanted].map((id) => [id, { nuggets: nuggets.get(id) ?? [], annotations: annotations.get(id) ?? [], fiveCs: works.get(id)?.reader?.pass1.fiveCs }]));
  }, [key, remarks, snap.nuggets, snap.works]);
}

function Cell({ table, workId, title, column, had }: { table: ComparisonTable; workId: Id; title: string; column: ComparisonColumn; had: Recorded }) {
  const core = useCore();
  const snap = useSnap();
  const nav = useNav();
  const [problem, setProblem] = useState('');
  const [more, setMore] = useState(false);
  const cell = cellOf(table, workId, column.id);
  const draft = useDraft(cell.text, (text) => core.saveTableCell(table.id, workId, column.id, { text }));
  const inCell = cell.nuggetIds.flatMap((id) => had.nuggets.find((n) => n.id === id) ?? snap.nuggets.find((n) => n.id === id && n.workId === workId) ?? []);
  const empty = !draft.text.trim() && inCell.length === 0;
  const fitting = useMemo(() => {
    if (!empty && !more) return [];
    return fittingFor(column, had).filter((f) => !(f.nuggetId && cell.nuggetIds.includes(f.nuggetId)) && !draft.text.includes(f.text));
  }, [empty, more, had, column, cell, draft.text]);
  const put = (patch: Parameters<typeof core.saveTableCell>[3]) =>
    core.saveTableCell(table.id, workId, column.id, patch).then(() => setProblem(''), (e: unknown) => setProblem(e instanceof Error ? e.message : 'This could not be saved.'));
  const take = (f: Fitting) => {
    if (f.nuggetId) return void put({ add: f.nuggetId });
    // Through the field's own draft: what was typed just before is still in it.
    draft.set([draft.text.trim(), f.text].filter(Boolean).join('\n'));
    void draft.flush();
  };
  const name = `${column.label} of ${title}`;
  return (
    <td style={{ verticalAlign: 'top', minWidth: 200 }}>
      {inCell.map((n) => (
        <div key={n.id} className="row small" style={{ alignItems: 'flex-start' }}>
          <span className="grow">
            {n.text}{' '}
            {n.at && (
              <button type="button" className="wikilink" aria-label={`Page ${n.at.page} of ${title}`} onClick={() => nav.openPaper(workId, undefined, { page: n.at!.page, ...(n.versionId ? { versionId: n.versionId } : {}) })}>
                Page {n.at.page}
              </button>
            )}
          </span>
          <button type="button" className="icon-btn" aria-label={`Take “${n.text}” out of the cell`} onClick={() => void put({ remove: n.id })}><X size={12} /></button>
        </div>
      ))}
      <textarea className="textarea" aria-label={name} rows={2} maxLength={Math.max(TABLE.cell, cell.text.length)} value={draft.text} onChange={(e) => draft.set(e.target.value)} onBlur={() => void draft.flush()} />
      <DraftProblem why={draft.problem} />
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
      {fitting.slice(0, more ? undefined : 3).map((f) => (
        <div key={f.nuggetId ?? f.text} className="row small muted" style={{ alignItems: 'flex-start' }}>
          <span className="grow">{f.text} <em>({FROM[f.from]})</em></span>
          <button type="button" className="btn btn-sm btn-ghost" aria-label={`Use “${f.text}” for ${name}`} onClick={() => take(f)}>Use</button>
        </div>
      ))}
      {(more || !empty || fitting.length > 3) && (
        <button type="button" className="btn btn-sm btn-ghost" aria-expanded={more} aria-label={`${more ? 'Show less' : 'What you recorded'}: ${name}`} onClick={() => setMore(!more)}>
          {more ? 'Show less' : 'What you recorded'}
        </button>
      )}
      {more && fitting.length === 0 && <p className="muted small" style={{ margin: 0 }}>Nothing more recorded that fits this column.</p>}
    </td>
  );
}
