import { useEffect, useMemo, useState, type DragEvent, type KeyboardEvent } from 'react';
import { WhyNot } from '../components/WhyNot';
import { asWords } from '@researchbase/domain/ai/answer';
import { csvCell } from '@researchbase/domain/biblio/interchange';
import { ArrowLeft, ArrowRight, Copy, FileDown, Grid3x3, Kanban, Lightbulb, Plus, Table2 } from 'lucide-react';
import type { CoreSnapshot } from '@researchbase/domain/client';
import { emptyFields, IDEA_FIELDS } from '@researchbase/domain/ideas/idea';
import type { Idea, IdeaStatus } from '@researchbase/domain/types';
import { saveTextFile } from '../dialogs/common';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { Dialog } from '../components/Dialog';
import { Avatar, Empty, Field, Pill, Segmented } from '../components/bits';
import { memberInitials, memberName, projectName, relTime, plural } from '../format';
import { Tables } from './Tables';
import '../graph/graph.css';

export const IDEA_STATUSES: { value: IdeaStatus; label: string; hint: string }[] = [
  { value: 'proposed', label: 'Proposed', hint: 'Written down, not yet examined' },
  { value: 'exploring', label: 'Exploring', hint: 'Reading and checking novelty' },
  { value: 'active', label: 'Active', hint: 'Being worked on' },
  { value: 'paused', label: 'Paused', hint: 'Waiting on something' },
  { value: 'done', label: 'Done', hint: 'Published, merged or dropped with reasons' },
];

function statusLabel(s: IdeaStatus) {
  return IDEA_STATUSES.find((x) => x.value === s)!.label;
}

/** As the list of papers: quoted, and no cell that a spreadsheet would run. */
export function ideasCsv(snap: CoreSnapshot, ideas: Idea[]): string {
  const head = ['Title', 'Status', 'Project', 'Owner', 'Linked papers', 'Novelty verified', 'Updated', ...IDEA_FIELDS.map((f) => f.label)];
  const rows = ideas.map((i) => [i.title, statusLabel(i.status), i.projectId ? projectName(snap, i.projectId) : 'Personal', memberName(snap, i.ownerId), String(i.linkedWorkIds.length), i.noveltyVerified ? 'yes' : 'no (provisional)', i.updatedAt.slice(0, 10), ...IDEA_FIELDS.map((f) => i.fields[f.field])]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** Markdown table; what stands in a cell are words, and no markup or link. */
export function ideasMarkdown(snap: CoreSnapshot, ideas: Idea[]): string {
  const c = (s: string) => s.split(/\r?\n/).map((l) => asWords(l).replace(/\|/g, '\\|')).join('<br>');
  const lines = ['| Title | Status | Project | Owner | Problem | Novelty |', '|---|---|---|---|---|---|'];
  for (const i of ideas) lines.push(`| ${c(i.title)} | ${statusLabel(i.status)} | ${c(i.projectId ? projectName(snap, i.projectId) : 'Personal')} | ${c(memberName(snap, i.ownerId))} | ${c(i.fields.problem)} | ${i.noveltyVerified ? 'verified' : 'provisional'} |`);
  return lines.join('\n') + '\n';
}

export function IdeasScreen({ params }: { params?: Record<string, string> }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const [view, setView] = useState<'board' | 'table' | 'problems' | 'compare'>(params?.view === 'problems' ? 'problems' : params?.view === 'compare' ? 'compare' : 'board');
  const [project, setProject] = useState<string>(params?.project ?? 'all');
  const [creating, setCreating] = useState(params?.new === '1');
  useEffect(() => {
    if (params?.new === '1') setCreating(true);
  }, [params?.new]);
  const ideas = useMemo(() => snap.ideas.filter((i) => project === 'all' || (project === 'personal' ? !i.projectId || !snap.projects.some((p) => p.id === i.projectId && snap.workspaces.find((w) => w.id === p.workspaceId)?.kind === 'group') : i.projectId === project)), [snap.ideas, snap.projects, snap.workspaces, project]);
  const problems = snap.problems.filter((p) => project === 'all' || p.projectId === project || (project === 'personal' && !p.projectId));

  return (
    <div className="page">
      <header className="page-header">
        <h1>Research ideas</h1>
        <Segmented
          label="View"
          value={view}
          onChange={setView}
          options={[
            { value: 'board', label: <><Kanban size={13} aria-hidden /> Board</> },
            { value: 'table', label: <><Table2 size={13} aria-hidden /> Table</> },
            { value: 'problems', label: <><Lightbulb size={13} aria-hidden /> Open problems ({problems.filter((p) => p.status === 'open').length})</> },
            { value: 'compare', label: <><Grid3x3 size={13} aria-hidden /> Compare papers</> },
          ]}
        />
        <select className="select" value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project filter">
          <option value="all">All projects</option>
          <option value="personal">Personal</option>
          {snap.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <span className="spacer" />
        <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
          <Plus size={14} aria-hidden /> New idea
        </button>
      </header>
      {/* The board scrolls sideways in narrow windows; focusable and named, so arrow keys scroll it even when no card
          is there to take focus (axe scrollable-region-focusable, found by tests/electron/ux.spec.ts). */}
      <div
        className={`page-body ${view === 'board' ? 'is-flush' : ''}`}
        {...(view === 'board' ? { tabIndex: 0, role: 'region', 'aria-label': 'Idea board' } : {})}
      >
        {(view === 'board' || view === 'table') && ideas.length === 0 ? (
          <Empty title="No ideas here" icon={<Lightbulb size={22} />} actions={<button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>New idea</button>}>An idea holds a problem, the gap in what is known, an approach and its risks, with the papers it rests on. Open problems you note while reading can become ideas.</Empty>
        ) : (
          <>
            {view === 'board' && <Board ideas={ideas} />}
            {view === 'table' && <IdeaTable ideas={ideas} />}
          </>
        )}
        {view === 'problems' && (
          <div className="content-narrow">
            {problems.length === 0 ? (
              <Empty title="No open problems" icon={<Lightbulb size={22} />} actions={<button type="button" className="btn" onClick={() => nav.goArea('help', { topic: 'passes' })}>How they come from reading</button>}>
                Open problems come from gaps you note in Pass 3 or add by hand. Each can become a research idea with its source paper attached.
              </Empty>
            ) : (
              <div className="stack">
                {problems.map((p) => (
                  <section key={p.id} className="block" aria-label={p.title}>
                    <div className="block-header">
                      <h3>{p.title}</h3>
                      <Pill tone={p.status === 'open' ? 'accent' : 'muted'}>{p.status === 'open' ? 'Open' : p.status === 'promoted' ? 'Became an idea' : 'Dropped'}</Pill>
                      <span className="spacer" />
                      {p.status === 'open' && (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={async () => {
                            const id = await core.promoteProblem(p.id);
                            if (id) nav.open({ kind: 'idea', ideaId: id });
                          }}
                        >
                          Make idea
                        </button>
                      )}
                      {p.status === 'promoted' && (() => {
                        const idea = snap.ideas.find((i) => i.fromProblemId === p.id);
                        return idea ? (
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => nav.open({ kind: 'idea', ideaId: idea.id })}>
                            Open idea
                          </button>
                        ) : null;
                      })()}
                    </div>
                    <div className="block-body small">
                      <p style={{ margin: 0 }}>{p.whyItMatters}</p>
                      <p className="muted" style={{ margin: '6px 0 0' }}>
                        {p.workId && (
                          <>
                            From{' '}
                            <button type="button" className="wikilink" onClick={() => nav.openPaper(p.workId!)}>
                              {snap.works.find((w) => w.work.id === p.workId)?.work.title ?? 'a paper'}
                            </button>{' '}
                            ·{' '}
                          </>
                        )}
                        {p.projectId ? projectName(snap, p.projectId) : 'Personal'} · noted by {memberName(snap, p.ownerId)}
                      </p>
                    </div>
                  </section>
                ))}
              </div>
            )}
          </div>
        )}
        {view === 'compare' && <Tables project={project} />}
      </div>
      {creating && <NewIdeaDialog defaultProject={project !== 'all' && project !== 'personal' ? project : (params?.project ?? '')} onClose={() => setCreating(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------- board

function Board({ ideas }: { ideas: Idea[] }) {
  const core = useCore();
  const [over, setOver] = useState<IdeaStatus | null>(null);
  const [announce, setAnnounce] = useState('');
  const move = (idea: Idea, to: IdeaStatus) => {
    if (idea.status === to) return;
    void core.setIdeaStatus(idea.id, to);
    setAnnounce(`Moved “${idea.title}” to ${statusLabel(to)}.`);
  };
  const onDrop = (e: DragEvent, to: IdeaStatus) => {
    e.preventDefault();
    setOver(null);
    const id = e.dataTransfer.getData('text/x-idea');
    const idea = ideas.find((i) => i.id === id);
    if (idea) move(idea, to);
  };
  return (
    <>
      <div className="board" aria-label="Ideas by status">
        {IDEA_STATUSES.map((col) => {
          const items = ideas.filter((i) => i.status === col.value);
          return (
            <section
              key={col.value}
              className={`board-col ${over === col.value ? 'is-drop' : ''}`}
              aria-label={`${col.label}: ${plural(items.length, 'idea')}`}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(col.value);
              }}
              onDragLeave={() => setOver((o) => (o === col.value ? null : o))}
              onDrop={(e) => onDrop(e, col.value)}
              data-status={col.value}
            >
              <header title={col.hint}>
                <strong>{col.label}</strong> <span className="muted small">{items.length}</span>
              </header>
              {items.length === 0 && <p className="muted small" style={{ padding: '4px 8px' }}>{col.hint}.</p>}
              {items.map((i) => (
                <IdeaCard key={i.id} idea={i} move={move} />
              ))}
            </section>
          );
        })}
      </div>
      <div className="sr-only" aria-live="polite">
        {announce}
      </div>
    </>
  );
}

function IdeaCard({ idea, move }: { idea: Idea; move: (i: Idea, to: IdeaStatus) => void }) {
  const snap = useSnap();
  const nav = useNav();
  const idx = IDEA_STATUSES.findIndex((s) => s.value === idea.status);
  const prev = IDEA_STATUSES[idx - 1];
  const next = IDEA_STATUSES[idx + 1];
  const onKey = (e: KeyboardEvent) => {
    if (e.altKey && e.key === 'ArrowLeft' && prev) {
      e.preventDefault();
      move(idea, prev.value);
    } else if (e.altKey && e.key === 'ArrowRight' && next) {
      e.preventDefault();
      move(idea, next.value);
    } else if (e.key === 'Enter' && e.target === e.currentTarget) nav.open({ kind: 'idea', ideaId: idea.id });
  };
  return (
    <article
      className="idea-card"
      draggable
      tabIndex={0}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/x-idea', idea.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onKeyDown={onKey}
      onDoubleClick={() => nav.open({ kind: 'idea', ideaId: idea.id })}
      aria-label={`${idea.title}. ${statusLabel(idea.status)}. Alt+Left or Alt+Right moves it; Enter opens it.`}
      data-idea-id={idea.id}
    >
      <button type="button" className="idea-title wikilink" onClick={() => nav.open({ kind: 'idea', ideaId: idea.id })}>
        {idea.title}
      </button>
      <p className="muted small" style={{ margin: '4px 0' }}>
        {idea.fields.problem.slice(0, 120)}
        {idea.fields.problem.length > 120 ? '…' : ''}
      </p>
      <div className="row-wrap" style={{ gap: 4 }}>
        <Pill tone="muted">{idea.projectId ? projectName(snap, idea.projectId) : 'Personal'}</Pill>
        {idea.noveltyVerified ? <Pill tone="ok">Novelty checked</Pill> : <Pill tone="warn">Novelty provisional</Pill>}
        {idea.linkedWorkIds.length > 0 && <Pill tone="neutral">{plural(idea.linkedWorkIds.length, 'paper')}</Pill>}
      </div>
      <div className="row" style={{ marginTop: 6 }}>
        <Avatar initials={memberInitials(snap, idea.ownerId)} title={memberName(snap, idea.ownerId)} size={18} />
        <span className="muted small grow">{relTime(idea.updatedAt)}</span>
        <button type="button" className="icon-btn" disabled={!prev} onClick={() => prev && move(idea, prev.value)} aria-label={prev ? `Move to ${prev.label}` : 'Already first'} title={prev ? `Move to ${prev.label} (Alt+←)` : undefined}>
          <ArrowLeft size={13} />
        </button>
        <button type="button" className="icon-btn" disabled={!next} onClick={() => next && move(idea, next.value)} aria-label={next ? `Move to ${next.label}` : 'Already last'} title={next ? `Move to ${next.label} (Alt+→)` : undefined}>
          <ArrowRight size={13} />
        </button>
      </div>
    </article>
  );
}

// ---------------------------------------------------------------- table

function IdeaTable({ ideas }: { ideas: Idea[] }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const [sort, setSort] = useState<'updated' | 'title' | 'status'>('updated');
  const [copied, setCopied] = useState(false);
  const sorted = [...ideas].sort((a, b) => (sort === 'title' ? a.title.localeCompare(b.title) : sort === 'status' ? IDEA_STATUSES.findIndex((s) => s.value === a.status) - IDEA_STATUSES.findIndex((s) => s.value === b.status) : b.updatedAt.localeCompare(a.updatedAt)));
  return (
    <div className="stack">
      <div className="row-wrap">
        <label className="row small">
          Sort
          <select className="select" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort ideas">
            <option value="updated">Recently updated</option>
            <option value="title">Title</option>
            <option value="status">Status</option>
          </select>
        </label>
        <span className="spacer" />
        <button type="button" className="btn btn-sm" onClick={() => saveTextFile('research-ideas.csv', ideasCsv(snap, sorted), 'text/csv')}>
          <FileDown size={13} aria-hidden /> Export CSV
        </button>
        <button type="button" className="btn btn-sm" onClick={() => saveTextFile('research-ideas.md', ideasMarkdown(snap, sorted), 'text/markdown')}>
          <FileDown size={13} aria-hidden /> Export Markdown
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(ideasMarkdown(snap, sorted));
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } catch {
              setCopied(false);
            }
          }}
        >
          <Copy size={13} aria-hidden /> {copied ? 'Copied' : 'Copy as Markdown'}
        </button>
      </div>
      <div className="table-wrap block">
        <table className="table">
          <thead>
            <tr>
              <th>Idea</th>
              <th>Status</th>
              <th>Project</th>
              <th>Owner</th>
              <th>Papers</th>
              <th>Novelty</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((i) => (
              <tr key={i.id} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && nav.open({ kind: 'idea', ideaId: i.id })}>
                <td className="title-cell">
                  <button type="button" className="wikilink" onClick={() => nav.open({ kind: 'idea', ideaId: i.id })}>
                    {i.title}
                  </button>
                </td>
                <td>
                  <select className="select" value={i.status} aria-label={`Status of ${i.title}`} onChange={(e) => void core.setIdeaStatus(i.id, e.target.value as IdeaStatus)}>
                    {IDEA_STATUSES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </td>
                <td>{i.projectId ? projectName(snap, i.projectId) : 'Personal'}</td>
                <td>{memberName(snap, i.ownerId)}</td>
                <td>{i.linkedWorkIds.length}</td>
                <td>{i.noveltyVerified ? <Pill tone="ok">Checked</Pill> : <Pill tone="warn">Provisional</Pill>}</td>
                <td className="muted">{relTime(i.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- new idea

function NewIdeaDialog({ defaultProject, onClose }: { defaultProject: string; onClose: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const [title, setTitle] = useState('');
  const [problem, setProblem] = useState('');
  const [projectId, setProjectId] = useState(defaultProject);
  const submit = async () => {
    const id = await core.saveIdea({ title, projectId: projectId || null, fields: { ...emptyFields(), problem } });
    onClose();
    nav.open({ kind: 'idea', ideaId: id });
  };
  const target = snap.projects.find((p) => p.id === projectId);
  const shared = target && snap.workspaces.find((w) => w.id === target.workspaceId)?.kind === 'group';
  return (
    <Dialog
      title="New research idea"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <WhyNot when={!title.trim()} id="why-ideas-384">{'Give the idea a title first.'}</WhyNot>
          <button type="button" className="btn btn-primary" aria-describedby={(!title.trim()) ? 'why-ideas-384' : undefined} disabled={!title.trim()} onClick={() => void submit()}>
            Create and open
          </button>
        </>
      }
    >
      <Field label="Title" htmlFor="ni-title">
        <input id="ni-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} data-autofocus />
      </Field>
      <Field label="Problem" htmlFor="ni-problem" hint="One or two sentences. You fill in the rest of the template on the idea’s page.">
        <textarea id="ni-problem" className="textarea" rows={3} value={problem} onChange={(e) => setProblem(e.target.value)} />
      </Field>
      <Field label="Project" htmlFor="ni-project" hint={shared ? 'Visible to everyone who can see this project.' : 'Personal: stays on this computer.'}>
        <select id="ni-project" className="select" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">Personal (no project)</option>
          {snap.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </Field>
    </Dialog>
  );
}
