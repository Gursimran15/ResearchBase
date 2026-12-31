import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { onlyThese, setOnlyThese } from '../graph/keptGraphs';
import { WhyNot } from '../components/WhyNot';
import { ChevronDown, ChevronRight, FileDown, Folder, FolderPlus, Lightbulb, Lock, MessageSquare, MoreHorizontal, NotebookText, Plus, Share2 } from 'lucide-react';
import { namesOf } from '@researchbase/domain/biblio/fields';
import type { CoreSnapshot, WorkView } from '@researchbase/domain/client';
import { exportBib } from '@researchbase/domain/biblio/bibtex';
import type { AiPrivacyMode, Collection, FileSharingPolicy, Id, Project, Role, Visibility } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { Avatar, Empty, Field, Pill, SectionTitle } from '../components/bits';
import { Dialog } from '../components/Dialog';
import { MenuButton } from '../components/Menu';
import { folderAndBelow } from '@researchbase/domain/library/folders';
import { authorsShort, memberInitials, memberName, plural, relTime, RESIDENCY_LABEL, ResidencyIcon, ROLE_LABEL, STATUS_LABEL, yearLabel } from '../format';
import { ExportDialog } from '../dialogs/ExportDialog';
import { ShareWithAiDialog } from '../dialogs/ShareWithAiDialog';
import { isRemote } from '../../remote/remoteCore';
import { libraryKeys } from '../dialogs/common';
import { GraphPanel } from '../graph/GraphPanel';
import { projectAiChip } from '../shell/StatusBar';
import { canManageProject, effectiveRole, isPersonalProject, projectWorks, residencySummary, VISIBILITY_LABEL, VisibilityPill } from './Projects';
import { generatedPageId } from '../wiki/GeneratedPage';

const SECTIONS = [
  ['overview', 'Overview'],
  ['papers', 'Papers'],
  ['graph', 'Graph'],
  ['wiki', 'Wiki and notes'],
  ['ideas', 'Ideas'],
  ['discussions', 'Discussions'],
  ['bibliography', 'Bibliography'],
  ['activity', 'Activity'],
  ['settings', 'Settings'],
] as const;
type Section = (typeof SECTIONS)[number][0];

export function ProjectView({ tabKey, projectId, section }: { tabKey: string; projectId: Id; section?: string }) {
  const snap = useSnap();
  const nav = useNav();
  const project = snap.projects.find((p) => p.id === projectId);
  if (!project) {
    return (
      <div className="page">
        <Empty title="Project not available" actions={<button type="button" className="btn" onClick={() => nav.goArea('projects')}>See your projects</button>}>This project does not exist or is not shared with you. If your access ended, its content was locked on this computer.</Empty>
      </div>
    );
  }
  // 'graph:<folder>': the graph of one folder, as a graph of chosen papers was kept (Run 4 W8).
  const [part, folderOf] = (section ?? '').split(':');
  const current: Section = (SECTIONS.some((s) => s[0] === part) ? part : 'overview') as Section;
  const go = (s: Section) => nav.update(tabKey, { kind: 'project', projectId, section: s });
  const personal = isPersonalProject(snap, project);
  const works = projectWorks(snap, projectId);
  const counts: Partial<Record<Section, number>> = {
    papers: works.length,
    wiki: projectPages(snap, project).length,
    ideas: snap.ideas.filter((i) => i.projectId === projectId).length,
    discussions: snap.discussions.filter((d) => d.projectId === projectId).length,
  };

  return (
    <div className="page">
      <header className="page-header">
        <span aria-hidden style={{ width: 12, height: 12, borderRadius: 3, background: project.color }} />
        <h1>{project.name}</h1>
        <VisibilityPill v={project.visibility} />
        <Pill tone={personal ? 'neutral' : 'accent'} icon={personal ? <Lock size={11} aria-hidden /> : <Share2 size={11} aria-hidden />}>
          {personal ? 'Personal · this computer' : `Shared: ${snap.workspaces.find((w) => w.id === project.workspaceId)?.name}`}
        </Pill>
        {(() => {
          const chip = projectAiChip(snap.settings, project.aiPolicy);
          return <Pill tone={chip.off ? 'warn' : 'ai'} title={chip.title}>{chip.label}</Pill>;
        })()}
        {project.onlineOnly && <Pill tone="warn">Online-only</Pill>}
        {!personal && (
          <span className="muted small" title="What this computer keeps for this project">
            {residencySummary(snap, projectId)}
          </span>
        )}
        <span className="spacer" />
        {personal && <ShareProjectButton project={project} />}
        <span className="muted small">Your role: {ROLE_LABEL[effectiveRole(snap, project)]}</span>
      </header>
      <div className="subtabs" role="tablist" aria-label="Project sections">
        {SECTIONS.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={current === id} className={`subtab ${current === id ? 'is-active' : ''}`} onClick={() => go(id)}>
            {label}
            {counts[id] !== undefined && <span className="count">{counts[id]}</span>}
          </button>
        ))}
      </div>
      {current === 'graph' ? (
        <div className="page-body is-flush">
          <GraphSection key={folderOf ?? ''} project={project} folder={folderOf} />
        </div>
      ) : current === 'papers' ? (
        <div className="page-body is-flush">
          <PapersSection project={project} />
        </div>
      ) : (
        <div className="page-body">
          {current === 'overview' && <Overview project={project} go={go} />}
          {current === 'wiki' && <WikiSection project={project} />}
          {current === 'ideas' && <IdeasSection project={project} />}
          {current === 'discussions' && <Discussions project={project} />}
          {current === 'bibliography' && <Bibliography project={project} />}
          {current === 'activity' && <Activity project={project} />}
          {current === 'settings' && <SettingsSection project={project} />}
        </div>
      )}
    </div>
  );
}

/** The project's *Share with AI applications…* (ADR 0057): one's own projects, in the desktop application. */
function ShareProjectButton({ project }: { project: Project }) {
  const core = useCore();
  const [open, setOpen] = useState(false);
  if (!isRemote(core)) return null;
  return (
    <>
      <button type="button" className="btn btn-sm" onClick={() => setOpen(true)}>Share with AI applications…</button>
      {open && <ShareWithAiDialog core={core} target="project" ids={[project.id]} name={project.name} onClose={() => setOpen(false)} />}
    </>
  );
}

function projectPages(snap: CoreSnapshot, p: Project) {
  return snap.wikiPages.filter((w) => (w.audience.kind === 'project' ? w.audience.projectId === p.id : isPersonalProject(snap, p) && w.workspaceId === p.workspaceId));
}

function Blk({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="block">
      <div className="block-header">
        <h3>{title}</h3>
        <span className="spacer" />
        {actions}
      </div>
      <div className="block-body">{children}</div>
    </section>
  );
}

function OneLine({ children }: { children: ReactNode }) {
  return <p className="muted small" style={{ margin: 0 }}>{children}</p>;
}

// ---------------------------------------------------------------- overview

function Overview({ project, go }: { project: Project; go: (s: Section) => void }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const editable = canManageProject(snap, project);
  const works = projectWorks(snap, project.id);
  const read = works.filter((w) => w.reader?.status === 'read').length;
  const inPass2 = works.filter((w) => w.reader?.mode === 'pass2').length;
  const key = [...works].sort((a, b) => (b.reader ? 1 : 0) - (a.reader ? 1 : 0) || (b.work.citationCount ?? -1) - (a.work.citationCount ?? -1)).slice(0, 5);
  const problems = snap.problems.filter((p) => p.projectId === project.id && p.status === 'open');
  const sessions = snap.sessions.filter((s) => s.projectId === project.id && s.state === 'upcoming');
  const activity = snap.activity.filter((a) => a.projectId === project.id).slice(0, 6);
  return (
    <div className="grid-2">
      <div className="stack-lg">
        <Blk title="Goal and description" actions={<button type="button" className="btn btn-sm btn-ghost" onClick={() => nav.open({ kind: 'wiki', pageId: generatedPageId({ kind: 'project', id: project.id }) })}>Project page</button>}>
          <Field label="Goal" htmlFor="pv-goal">
            <textarea key={`g-${project.goal}`} id="pv-goal" className="textarea" rows={2} defaultValue={project.goal} readOnly={!editable} onBlur={(e) => editable && e.target.value !== project.goal && void core.updateProject(project.id, { goal: e.target.value })} />
          </Field>
          <Field label="Description" htmlFor="pv-desc" hint={editable ? 'Saved when you leave the field.' : 'Only the project owner and admins can edit this.'}>
            <textarea key={`d-${project.description}`} id="pv-desc" className="textarea" rows={3} defaultValue={project.description} readOnly={!editable} onBlur={(e) => editable && e.target.value !== project.description && void core.updateProject(project.id, { description: e.target.value })} />
          </Field>
        </Blk>
        <Blk title="Key papers" actions={<button type="button" className="btn btn-sm btn-ghost" onClick={() => go('papers')}>All papers</button>}>
          {key.length === 0 ? (
            <OneLine>Papers you add to this project appear here, with your reading progress.</OneLine>
          ) : (
            <div className="list">
              {key.map((w) => (
                <button key={w.work.id} type="button" className="list-item" onClick={() => nav.openPaper(w.work.id)}>
                  <span className="piece-badge" title={STATUS_LABEL[w.reader?.status ?? 'unread'].label}>
                    {STATUS_LABEL[w.reader?.status ?? 'unread'].short}
                  </span>
                  <span className="grow truncate">{w.work.title}</span>
                  <span className="muted small">{authorsShort(namesOf(w.work))} · {yearLabel(w.work.year)}</span>
                </button>
              ))}
            </div>
          )}
        </Blk>
        <Blk title="Recent activity" actions={<button type="button" className="btn btn-sm btn-ghost" onClick={() => go('activity')}>All activity</button>}>
          {activity.length === 0 ? <OneLine>Changes by members of this project appear here.</OneLine> : <ActivityList items={activity} />}
        </Blk>
      </div>
      <div className="stack-lg">
        <Blk title="Progress">
          <dl className="dl">
            <dt>Papers</dt>
            <dd>{works.length}</dd>
            <dt>Read by you</dt>
            <dd>{read}</dd>
            <dt>In Pass 2</dt>
            <dd>{inPass2}</dd>
            <dt>Files on this computer</dt>
            <dd>{works.filter((w) => w.versions.some((v) => v.downloaded)).length}</dd>
          </dl>
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={works.length} aria-valuenow={read} style={{ marginTop: 8 }} aria-label={`${read} of ${works.length} read`}>
            <span style={{ width: `${works.length ? (read / works.length) * 100 : 0}%` }} />
          </div>
        </Blk>
        <Blk title={`Open problems (${problems.length})`} actions={<button type="button" className="btn btn-sm btn-ghost" onClick={() => go('ideas')}>Ideas</button>}>
          {problems.length === 0 ? (
            <OneLine>Open problems come from Pass 3 of a paper or are added by hand; each can become a research idea.</OneLine>
          ) : (
            <div className="stack">
              {problems.map((p) => (
                <div key={p.id}>
                  <strong>{p.title}</strong>
                  <div className="muted small">{p.whyItMatters}</div>
                </div>
              ))}
            </div>
          )}
        </Blk>
        <Blk title="Assigned reading">
          {sessions.length === 0 ? (
            <OneLine>Reading-group sessions for this project appear here.</OneLine>
          ) : (
            sessions.map((s) => (
              <button key={s.id} type="button" className="list-item" onClick={() => nav.openPaper(s.workId)}>
                <Avatar initials={memberInitials(snap, s.presenterId)} title={memberName(snap, s.presenterId)} />
                <span className="grow truncate">{snap.works.find((w) => w.work.id === s.workId)?.work.title}</span>
                <span className="muted small">{new Date(s.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
              </button>
            ))
          )}
        </Blk>
      </div>
    </div>
  );
}

function ActivityList({ items }: { items: CoreSnapshot['activity'] }) {
  const snap = useSnap();
  return (
    <div className="stack" style={{ gap: 6 }}>
      {items.map((a) => (
        <div key={a.id} className="row" style={{ alignItems: 'flex-start' }}>
          <Avatar initials={memberInitials(snap, a.actorId)} title={memberName(snap, a.actorId)} />
          <div className="grow">
            <span>
              <strong>{memberName(snap, a.actorId)}</strong> {a.text}
            </span>
            <div className="muted small">{relTime(a.at)}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- papers

function collectionTree(cols: Collection[], parent: Id | null): Collection[] {
  return cols.filter((c) => c.parentId === parent).sort((a, b) => a.name.localeCompare(b.name));
}

function descendants(cols: Collection[], id: Id): Set<Id> {
  const out = new Set<Id>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of cols) if (c.parentId && out.has(c.parentId) && !out.has(c.id)) {
      out.add(c.id);
      grew = true;
    }
  }
  return out;
}

function fileState(snap: CoreSnapshot, w: WorkView): { label: string; tone: 'ok' | 'warn' | 'muted' | 'neutral' } {
  if (snap.workspaces.find((x) => x.id === w.work.workspaceId)?.kind === 'personal') return w.versions.length ? { label: 'On this computer', tone: 'neutral' } : { label: 'No file', tone: 'muted' };
  const pdf = [...w.versions].reverse().find((v) => v.version.kind === 'pdf' && v.fileAvailable) ?? [...w.versions].reverse().find((v) => v.version.kind === 'pdf');
  if (!pdf) return { label: 'No file', tone: 'muted' };
  if (pdf.fileAvailable) return { label: 'Shared file', tone: 'ok' };
  if (pdf.grant?.state === 'link-only') return { label: 'Source link only', tone: 'warn' };
  return { label: 'Not shared', tone: 'muted' };
}

/** The papers of the project, or of one folder with those below it, as a graph (REQ-GRF-01, REQ-GRF-02). */
function GraphSection({ project, folder: first = '' }: { project: Project; folder?: Id }) {
  const snap = useSnap();
  const cols = useMemo(() => snap.collections.filter((c) => c.projectId === project.id), [snap.collections, project.id]);
  const [folder, setFolder] = useState<Id>(first);
  const here = cols.find((c) => c.id === folder) ?? null;
  const ids = useMemo(() => {
    const under = here && descendants(cols, here.id);
    return projectWorks(snap, project.id).filter((w) => !under || w.collectionIds.some((c) => under.has(c))).map((w) => w.work.id);
  }, [snap.works, cols, here, project.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const options = (parent: Id | null, depth: number): ReactNode[] =>
    collectionTree(cols, parent).flatMap((c) => [<option key={c.id} value={c.id}>{`${'\u00a0\u00a0'.repeat(depth)}${c.name}`}</option>, ...options(c.id, depth + 1)]);
  // A folder kept from a graph of chosen papers shows them alone, as kept (review R4-2-02); the switch says so and changes it.
  const [only, setOnly] = useState(() => (here ? onlyThese(here.id) : false));
  useEffect(() => setOnly(here ? onlyThese(here.id) : false), [here?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const few = !!here && only;
  return (
    <GraphPanel workIds={ids} chosen={few} scope={here?.id ?? ''} scopeLabel={here?.name ?? project.name} toolbarExtra={cols.length > 0 && (
      <>
        <select className="select" style={{ width: 'auto' }} aria-label="Papers of" value={here?.id ?? ''} onChange={(e) => setFolder(e.target.value)}>
          <option value="">Whole project</option>
          {options(null, 0)}
        </select>
        {here && (
          <label className="check small" title="Show only the papers of this folder, and no paper of the library they cite or are cited by">
            <input type="checkbox" checked={only} onChange={(e) => { setOnlyThese(here.id, e.target.checked); setOnly(e.target.checked); }} /> Only these papers
          </label>
        )}
      </>
    )} />
  );
}

function PapersSection({ project }: { project: Project }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const cols = snap.collections.filter((c) => c.projectId === project.id);
  const [folder, setFolder] = useState<Id | null>(null);
  const [open, setOpen] = useState<Set<Id>>(new Set(cols.map((c) => c.id)));
  const [newFolder, setNewFolder] = useState<null | { parent: Id | null }>(null);
  const [folderAction, setFolderAction] = useState<null | { kind: 'rename' | 'move' | 'delete'; id: Id }>(null);
  const [shareFolder, setShareFolder] = useState<null | { id: Id; name: string }>(null);
  const selectedFolder = folder ? cols.find((c) => c.id === folder) ?? null : null;
  const [name, setName] = useState('');
  const [q, setQ] = useState('');
  const all = projectWorks(snap, project.id);
  const inFolder = folder ? descendants(cols, folder) : null;
  const works = all
    .filter((w) => !inFolder || w.collectionIds.some((c) => inFolder.has(c)))
    .filter((w) => !q || `${w.work.title} ${w.work.authors.map((a) => a.family).join(' ')} ${w.work.citationKey}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (b.work.year ?? -1) - (a.work.year ?? -1));
  const canAdd = snap.me.role !== 'viewer' || isPersonalProject(snap, project);

  const count = (id: Id) => {
    const d = descendants(cols, id);
    return all.filter((w) => w.collectionIds.some((c) => d.has(c))).length;
  };

  const renderTree = (parent: Id | null, depth: number): ReactNode =>
    collectionTree(cols, parent).map((c) => {
      const kids = collectionTree(cols, c.id);
      const expanded = open.has(c.id);
      const audience = c.restrictedTo?.map((m) => memberName(snap, m)).join(', ');
      return (
        <div key={c.id}>
          <div className="row" style={{ paddingLeft: depth * 14, gap: 0 }}>
            {kids.length ? (
              <button
                type="button"
                className="icon-btn"
                style={{ width: 20, height: 20 }}
                aria-label={expanded ? `Collapse ${c.name}` : `Expand ${c.name}`}
                aria-expanded={expanded}
                onClick={() => {
                  const n = new Set(open);
                  if (expanded) n.delete(c.id);
                  else n.add(c.id);
                  setOpen(n);
                }}
              >
                {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
            ) : (
              <span style={{ width: 20 }} />
            )}
            <button type="button" className={`tree-item ${folder === c.id ? 'is-active' : ''}`} onClick={() => setFolder(c.id)} title={audience ? `Restricted to ${audience}` : undefined}>
              {c.restrictedTo ? <Lock size={13} aria-label="Restricted folder" /> : <Folder size={13} aria-hidden />}
              <span className="truncate">{c.name}</span>
              <span className="tree-count">{count(c.id)}</span>
            </button>
          </div>
          {c.restrictedTo && expanded && (
            <div className="muted small" style={{ paddingLeft: depth * 14 + 46 }}>
              Only {audience}
            </div>
          )}
          {expanded && renderTree(c.id, depth + 1)}
        </div>
      );
    });

  return (
    <div className="split">
      <aside className="side-panel side-left project-folders" aria-label="Folders">
        <div className="panel-header">
          Folders
          <span className="spacer" />
          {canAdd && (
            <button type="button" className="icon-btn" aria-label="New folder" title={folder ? 'New subfolder in the selected folder' : 'New folder'} onClick={() => setNewFolder({ parent: folder })}>
              <FolderPlus size={14} />
            </button>
          )}
          {canAdd && selectedFolder && (
            <MenuButton
              label={`Actions for folder ${selectedFolder.name}`}
              className="icon-btn"
              items={[
                { label: 'Rename…', onSelect: () => setFolderAction({ kind: 'rename', id: selectedFolder.id }) },
                ...(isRemote(core) && isPersonalProject(snap, project) ? [{ label: 'Share with AI applications…', onSelect: () => setShareFolder({ id: selectedFolder.id, name: selectedFolder.name }) }] : []),
                { label: 'Move…', onSelect: () => setFolderAction({ kind: 'move', id: selectedFolder.id }) },
                { label: 'Delete…', danger: true, onSelect: () => setFolderAction({ kind: 'delete', id: selectedFolder.id }) },
              ]}
            >
              <MoreHorizontal size={14} aria-hidden />
            </MenuButton>
          )}
        </div>
        <div style={{ padding: 6 }}>
          <button type="button" className={`tree-item ${folder === null ? 'is-active' : ''}`} onClick={() => setFolder(null)}>
            <Folder size={13} aria-hidden /> All papers <span className="tree-count">{all.length}</span>
          </button>
          {renderTree(null, 0)}
        </div>
      </aside>
      <div className="splitter" aria-hidden />
      <div className="split-main project-papers">
        <div className="graph-toolbar">
          <input className="input input-search" placeholder="Filter papers in this folder" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter papers" style={{ width: 280 }} />
          <span className="muted small">{plural(works.length, 'paper')}</span>
          <span className="spacer" />
          <button type="button" className="btn btn-sm" onClick={() => nav.goArea('library', { project: project.id })}>
            <Plus size={13} aria-hidden /> Add papers from Library
          </button>
        </div>
        <div className="table-wrap" style={{ flex: 1 }}>
          {works.length === 0 ? (
            <Empty title="No papers here" actions={<><button type="button" className="btn btn-primary" onClick={() => nav.goArea('library', { project: project.id })}>Open the Library</button><button type="button" className="btn" onClick={() => nav.goArea('library', { dialog: 'import' })}>Import PDFs</button></>}>In the Library, tick papers and choose “Add to…”. A paper can be in several projects and folders.</Empty>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Authors</th>
                  <th>Year</th>
                  <th>Status</th>
                  <th>File</th>
                  <th>On this computer</th>
                  <th>Key</th>
                </tr>
              </thead>
              <tbody>
                {works.map((w) => {
                  const f = fileState(snap, w);
                  const st = STATUS_LABEL[w.reader?.status ?? 'unread'];
                  return (
                    <tr key={w.work.id} tabIndex={0} onDoubleClick={() => nav.openPaper(w.work.id)} onKeyDown={(e) => e.key === 'Enter' && nav.openPaper(w.work.id)}>
                      <td className="title-cell">
                        <button type="button" className="wikilink" onClick={() => nav.openPaper(w.work.id)}>
                          {w.work.title}
                        </button>
                      </td>
                      <td>{authorsShort(namesOf(w.work))}</td>
                      <td>{yearLabel(w.work.year)}</td>
                      <td title={st.label}>
                        <span className="piece-badge">{st.short}</span> <span className="small">{st.label}</span>
                      </td>
                      <td>
                        <Pill tone={f.tone}>{f.label}</Pill>
                      </td>
                      <td title={w.sync.because}>
                        <span className="row" style={{ gap: 4 }}>
                          <ResidencyIcon r={w.sync.residency} /> {RESIDENCY_LABEL[w.sync.residency]}
                        </span>
                      </td>
                      <td className="mono">{w.work.citationKey || <span className="muted">none</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
      {shareFolder && isRemote(core) && <ShareWithAiDialog core={core} target="folder" ids={[shareFolder.id]} name={shareFolder.name} onClose={() => setShareFolder(null)} />}
      {folderAction && cols.some((c) => c.id === folderAction.id) && (
        <FolderActionDialog
          action={folderAction}
          cols={cols}
          papersIn={(id) => count(id)}
          onDone={(deleted) => { if (deleted) setFolder(null); setFolderAction(null); }}
          onClose={() => setFolderAction(null)}
        />
      )}
      {newFolder && (
        <Dialog
          title={newFolder.parent ? `New subfolder in ${cols.find((c) => c.id === newFolder.parent)?.name}` : 'New folder'}
          size="sm"
          onClose={() => setNewFolder(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setNewFolder(null)}>
                Cancel
              </button>
              <WhyNot when={!name.trim()} id="why-projectview-473">{'Type a name first.'}</WhyNot>
              <button
                type="button"
                className="btn btn-primary"
                aria-describedby={(!name.trim()) ? 'why-projectview-473' : undefined} disabled={!name.trim()}
                onClick={() => {
                  void core.createCollection(project.id, newFolder.parent, name);
                  setName('');
                  setNewFolder(null);
                }}
              >
                Create
              </button>
            </>
          }
        >
          <Field label="Folder name" htmlFor="nf-name" hint={newFolder.parent && cols.find((c) => c.id === newFolder.parent)?.restrictedTo ? 'Restrictions of the parent folder apply to this folder too.' : undefined}>
            <input id="nf-name" className="input" value={name} onChange={(e) => setName(e.target.value)} data-autofocus />
          </Field>
        </Dialog>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- wiki, ideas, discussions

function WikiSection({ project }: { project: Project }) {
  const snap = useSnap();
  const nav = useNav();
  const pages = projectPages(snap, project).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <div className="content-narrow">
      <SectionTitle
        actions={
          <button type="button" className="btn btn-sm" onClick={() => nav.goArea('wiki', { new: '1', project: project.id })}>
            <Plus size={13} aria-hidden /> New page
          </button>
        }
      >
        Pages shared with this project
      </SectionTitle>
      {pages.length === 0 ? (
        <OneLine>Small linked pages for concepts, methods and meeting notes. Pages here are visible to everyone who can see the project.</OneLine>
      ) : (
        <div className="list block">
          {pages.map((p) => (
            <button key={p.id} type="button" className="list-item" onClick={() => nav.open({ kind: 'wiki', pageId: p.id })}>
              <NotebookText size={14} aria-hidden />
              <span className="grow truncate">{p.title}</span>
              {p.tags.map((t) => (
                <Pill key={t} tone="muted">
                  {t}
                </Pill>
              ))}
              <span className="muted small">
                {memberName(snap, p.updatedBy)} · {relTime(p.updatedAt)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function IdeasSection({ project }: { project: Project }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const ideas = snap.ideas.filter((i) => i.projectId === project.id);
  const problems = snap.problems.filter((p) => p.projectId === project.id);
  return (
    <div className="grid-2">
      <Blk
        title={`Ideas (${ideas.length})`}
        actions={
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => nav.goArea('ideas')}>
            Board
          </button>
        }
      >
        {ideas.length === 0 ? (
          <OneLine>Research ideas for this project, each with linked papers and a status.</OneLine>
        ) : (
          <div className="list">
            {ideas.map((i) => (
              <button key={i.id} type="button" className="list-item" onClick={() => nav.open({ kind: 'idea', ideaId: i.id })}>
                <Lightbulb size={14} aria-hidden />
                <span className="grow truncate">{i.title}</span>
                <Pill tone={i.status === 'active' ? 'ok' : 'neutral'}>{i.status}</Pill>
                {!i.noveltyVerified && <Pill tone="warn">novelty provisional</Pill>}
              </button>
            ))}
          </div>
        )}
      </Blk>
      <Blk title={`Open problems (${problems.filter((p) => p.status === 'open').length})`}>
        {problems.length === 0 ? (
          <OneLine>Open problems come from gaps found in Pass 3 or are added by hand.</OneLine>
        ) : (
          <div className="stack">
            {problems.map((p) => (
              <div key={p.id} className="row" style={{ alignItems: 'flex-start' }}>
                <div className="grow">
                  <strong>{p.title}</strong>
                  <div className="muted small">{p.whyItMatters}</div>
                </div>
                {p.status === 'open' ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={async () => {
                      const id = await core.promoteProblem(p.id);
                      if (id) nav.open({ kind: 'idea', ideaId: id });
                    }}
                  >
                    Make idea
                  </button>
                ) : (
                  <Pill tone="muted">{p.status}</Pill>
                )}
              </div>
            ))}
          </div>
        )}
      </Blk>
    </div>
  );
}

function Discussions({ project }: { project: Project }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const list = snap.discussions.filter((d) => d.projectId === project.id);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [workId, setWorkId] = useState('');
  const [replies, setReplies] = useState<Record<Id, string>>({});
  const works = projectWorks(snap, project.id);
  const personal = isPersonalProject(snap, project);
  if (personal) return <OneLine>Discussions are for shared projects. This project is personal and stays on this computer.</OneLine>;
  return (
    <div className="content-narrow stack-lg">
      {list.length === 0 && <OneLine>Threads about the project or a paper. Visible to everyone who can see this project.</OneLine>}
      {list.map((d) => (
        <section key={d.id} className="block" aria-label={d.title}>
          <div className="block-header">
            <MessageSquare size={14} aria-hidden />
            <h3>{d.title}</h3>
            {d.resolved && <Pill tone="ok">Resolved</Pill>}
            <span className="spacer" />
            {d.workId && (
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => nav.openPaper(d.workId!)}>
                {snap.works.find((w) => w.work.id === d.workId)?.work.title.split(':')[0] ?? 'Paper'}
              </button>
            )}
          </div>
          <div className="block-body stack">
            {d.messages.map((m) => (
              <div key={m.id} className="row" style={{ alignItems: 'flex-start' }}>
                <Avatar initials={memberInitials(snap, m.authorId)} title={memberName(snap, m.authorId)} />
                <div className="grow">
                  <div className="small">
                    <strong>{memberName(snap, m.authorId)}</strong> <span className="muted">{relTime(m.createdAt)}</span>
                  </div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{m.body}</div>
                </div>
              </div>
            ))}
            <div className="row">
              <input
                className="input grow"
                placeholder="Reply…"
                aria-label={`Reply to ${d.title}`}
                value={replies[d.id] ?? ''}
                onChange={(e) => setReplies({ ...replies, [d.id]: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && replies[d.id]?.trim()) {
                    void core.replyDiscussion(d.id, replies[d.id]!);
                    setReplies({ ...replies, [d.id]: '' });
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={!replies[d.id]?.trim()}
                onClick={() => {
                  void core.replyDiscussion(d.id, replies[d.id]!);
                  setReplies({ ...replies, [d.id]: '' });
                }}
              >
                Reply
              </button>
            </div>
          </div>
        </section>
      ))}
      <section className="block" aria-label="New discussion">
        <div className="block-header">
          <h3>New discussion</h3>
        </div>
        <div className="block-body">
          <Field label="Title" htmlFor="nd-title">
            <input id="nd-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="About a paper (optional)" htmlFor="nd-work">
            <select id="nd-work" className="select" value={workId} onChange={(e) => setWorkId(e.target.value)}>
              <option value="">The whole project</option>
              {works.map((w) => (
                <option key={w.work.id} value={w.work.id}>
                  {w.work.title}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Message" htmlFor="nd-body" hint={snap.sync.online ? 'Sent to the group server now.' : 'You are offline: queued and sent when you reconnect.'}>
            <textarea id="nd-body" className="textarea" rows={3} value={body} onChange={(e) => setBody(e.target.value)} />
          </Field>
          <WhyNot when={!title.trim() || !body.trim()} id="why-projectview-693">{!title.trim() ? 'Give it a title first.' : 'Write something first.'}</WhyNot>
          <button
            type="button"
            className="btn btn-primary"
            aria-describedby={(!title.trim() || !body.trim()) ? 'why-projectview-693' : undefined} disabled={!title.trim() || !body.trim()}
            onClick={() => {
              void core.postDiscussion({ projectId: project.id, workId: workId || null, title, body });
              setTitle('');
              setBody('');
              setWorkId('');
            }}
          >
            Start discussion
          </button>
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- bibliography and activity

function Bibliography({ project }: { project: Project }) {
  const snap = useSnap();
  const [dialect, setDialect] = useState<'bibtex' | 'biblatex'>('bibtex');
  const [exporting, setExporting] = useState(false);
  const works = projectWorks(snap, project.id);
  const core = useCore();
  const result = useMemo(() => exportBib(works.map((w) => w.work), dialect, libraryKeys(core, snap)), [works, dialect, core, snap]);
  const byWork = new Map<Id, string[]>();
  for (const w of result.warnings) byWork.set(w.workId, [...(byWork.get(w.workId) ?? []), w.message]);
  return (
    <div className="content-narrow stack-lg">
      <div className="row-wrap">
        <label className="row" htmlFor="bib-dialect">
          Format
          <select id="bib-dialect" className="select" value={dialect} onChange={(e) => setDialect(e.target.value as 'bibtex' | 'biblatex')}>
            <option value="bibtex">BibTeX (classic, ASCII accents)</option>
            <option value="biblatex">BibLaTeX / Biber (UTF-8, pubstate)</option>
          </select>
        </label>
        <span className="spacer" />
        <WhyNot when={works.length === 0} id="why-projectview-730">{'The project has no papers yet.'}</WhyNot>
        <button type="button" className="btn btn-primary" aria-describedby={(works.length === 0) ? 'why-projectview-730' : undefined} disabled={works.length === 0} onClick={() => setExporting(true)}>
          <FileDown size={14} aria-hidden /> Export whole project ({works.length})
        </button>
      </div>
      <div className="callout callout-info small">
        Citation keys are stable: exporting a subset, or the same papers in another order, uses the same keys. Collisions and missing fields are reported, never silently changed.
      </div>
      {works.length === 0 ? (
        <OneLine>The project’s bibliography is built from its papers. Add papers to export BibTeX or TeX.</OneLine>
      ) : (
        <div className="table-wrap block">
          <table className="table">
            <thead>
              <tr>
                <th>Key</th>
                <th>Source of key</th>
                <th>Paper</th>
                <th>Status</th>
                <th>Warnings ({result.warnings.length})</th>
              </tr>
            </thead>
            <tbody>
              {works.map((w) => (
                <tr key={w.work.id}>
                  <td className="mono">{result.keys[w.work.id]}</td>
                  <td className="muted">{w.work.keySource}</td>
                  <td className="title-cell">{w.work.title}</td>
                  <td>{w.work.status}</td>
                  <td className="title-cell small" style={{ color: byWork.get(w.work.id) ? 'var(--warn)' : undefined }}>
                    {byWork.get(w.work.id)?.join(' ') ?? '–'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {exporting && <ExportDialog workIds={works.map((w) => w.work.id)} onClose={() => setExporting(false)} title={`Export the bibliography of ${project.name}`} />}
    </div>
  );
}

function Activity({ project }: { project: Project }) {
  const snap = useSnap();
  const items = snap.activity.filter((a) => a.projectId === project.id);
  return <div className="content-narrow">{items.length === 0 ? <OneLine>Changes by members of this project appear here.</OneLine> : <ActivityList items={items} />}</div>;
}

// ---------------------------------------------------------------- settings

const AI_POLICIES: { value: AiPrivacyMode; label: string; hint: string }[] = [
  { value: 'disabled', label: 'Disabled', hint: 'No AI request about any paper in this project, and no stored AI content shown.' },
  { value: 'local-only', label: 'Local only', hint: 'Only a model running on the member’s own computer.' },
  { value: 'lab-only', label: 'Lab only', hint: 'Only the group’s own approved endpoint.' },
  { value: 'cloud-confirm', label: 'Cloud with confirmation', hint: 'A cloud model, after the member sees and confirms the exact payload.' },
  { value: 'cloud-allowed', label: 'Cloud allowed', hint: 'A cloud model without confirmation each time.' },
];

function whoCanSee(snap: CoreSnapshot, p: Project, visibility: Visibility, selectedIds: Id[]): { can: Id[]; cannot: Id[] } {
  const active = snap.members.filter((m) => m.status === 'active');
  const can = active.filter((m) => m.id === p.ownerId || visibility === 'group' || (visibility === 'selected' && selectedIds.includes(m.id))).map((m) => m.id);
  return { can, cannot: active.map((m) => m.id).filter((id) => !can.includes(id)) };
}

function SettingsSection({ project }: { project: Project }) {
  const snap = useSnap();
  const core = useCore();
  const personal = isPersonalProject(snap, project);
  const manage = canManageProject(snap, project);
  const reason = manage ? null : `Only the project owner (${memberName(snap, project.ownerId)}) and workspace admins can change these settings. Your role: ${ROLE_LABEL[effectiveRole(snap, project)]}.`;
  const { can, cannot } = whoCanSee(snap, project, project.visibility, project.selectedMemberIds);
  const toggleSelected = (id: Id) => {
    const next = project.selectedMemberIds.includes(id) ? project.selectedMemberIds.filter((x) => x !== id) : [...project.selectedMemberIds, id];
    void core.updateProject(project.id, { selectedMemberIds: next });
  };

  return (
    <div className="content-narrow stack-lg">
      {reason && <div className="callout">{reason}</div>}
      <Blk title="Visibility">
        {personal ? (
          <OneLine>Personal projects are private and stay on this computer. To share papers, add them to a project in a shared workspace; they are copied as new records, without your private notes.</OneLine>
        ) : (
          <>
            <fieldset disabled={!manage} style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="sr-only">Who can see this project</legend>
              {(['private', 'selected', 'group'] as Visibility[]).map((v) => (
                <label key={v} className="check" style={{ display: 'flex', marginBottom: 4 }}>
                  <input type="radio" name={`vis-${project.id}`} checked={project.visibility === v} onChange={() => void core.updateProject(project.id, { visibility: v })} />
                  <strong>{VISIBILITY_LABEL[v]}</strong>
                </label>
              ))}
            </fieldset>
            {project.visibility === 'selected' && (
              <div style={{ marginTop: 8 }}>
                <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>
                  Selected members
                </div>
                {snap.members
                  .filter((m) => m.status === 'active' && m.id !== project.ownerId)
                  .map((m) => (
                    <label key={m.id} className="check" style={{ display: 'flex', marginBottom: 3 }}>
                      <input type="checkbox" disabled={!manage} checked={project.selectedMemberIds.includes(m.id)} onChange={() => toggleSelected(m.id)} />
                      {m.name} <span className="muted small">({ROLE_LABEL[m.role]})</span>
                    </label>
                  ))}
              </div>
            )}
            <div className="grid-2" style={{ marginTop: 12 }}>
              <div>
                <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>
                  Can see this project ({can.length})
                </div>
                <div className="row-wrap">
                  {can.map((id) => (
                    <Pill key={id} tone="ok">
                      {memberName(snap, id)}
                    </Pill>
                  ))}
                </div>
              </div>
              <div>
                <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>
                  Cannot see it ({cannot.length})
                </div>
                <div className="row-wrap">
                  {cannot.length === 0 ? (
                    <span className="muted small">Everyone in the workspace.</span>
                  ) : (
                    cannot.map((id) => (
                      <Pill key={id} tone="muted">
                        {memberName(snap, id)}
                      </Pill>
                    ))
                  )}
                </div>
                {cannot.length > 0 && <p className="muted small" style={{ marginTop: 4 }}>They see no title, count or activity of this project. Workspace admins manage membership but do not read private projects.</p>}
              </div>
            </div>
          </>
        )}
      </Blk>
      {!personal && (
        <Blk title="Roles in this project">
          <p className="muted small">A project role replaces the workspace role for actions inside this project only. It never grants workspace administration.</p>
          <table className="table">
            <thead>
              <tr>
                <th>Member</th>
                <th>Workspace role</th>
                <th>Project role</th>
              </tr>
            </thead>
            <tbody>
              {snap.members
                .filter((m) => m.status === 'active' && can.includes(m.id))
                .map((m) => (
                  <tr key={m.id}>
                    <td>{m.name}</td>
                    <td>{ROLE_LABEL[m.role]}</td>
                    <td>
                      {m.id === project.ownerId ? (
                        'Owner'
                      ) : (
                        <select
                          className="select"
                          aria-label={`Project role for ${m.name}`}
                          disabled={!manage}
                          value={project.roleOverrides[m.id] ?? ''}
                          onChange={(e) => void core.setProjectOverride(project.id, m.id, (e.target.value || null) as Role | null)}
                        >
                          <option value="">Same as workspace ({ROLE_LABEL[m.role]})</option>
                          {(['admin', 'researcher', 'contributor', 'viewer'] as Role[]).map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABEL[r]}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </Blk>
      )}
      <Blk title="AI and privacy">
        <Field label="AI policy for this project" htmlFor="pv-ai" hint="The strictest applicable rule wins: if any project containing a paper forbids AI, no AI request is made about that paper, whatever a member’s own setting is.">
          <select id="pv-ai" className="select" disabled={!manage} value={project.aiPolicy} onChange={(e) => void core.updateProject(project.id, { aiPolicy: e.target.value as AiPrivacyMode })}>
            {AI_POLICIES.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </Field>
        <p className="small">{AI_POLICIES.find((a) => a.value === project.aiPolicy)?.hint}</p>
        <label className="check">
          <input type="checkbox" disabled={!manage} checked={project.searches !== 'off'} onChange={(e) => void core.updateProject(project.id, { searches: e.target.checked ? 'on' : 'off' })} /> Papers of this project may be looked up outside
        </label>
        <p className="field-hint">Off: Discover sends the identifier of none of its papers, also where another project holds the paper too.</p>
      </Blk>
      {!personal && (
        <Blk title="Sharing files">
          <Field label="Who may receive files shared in this project" htmlFor="pv-files" hint="A file is shared only when this allows it, its rights allow it, and the member sharing it confirms. Institutional subscription access never counts as a right to pass a file on.">
            <select id="pv-files" className="select" disabled={!manage} value={project.fileSharing ?? 'none'} onChange={(e) => void core.updateProject(project.id, { fileSharing: e.target.value as FileSharingPolicy })}>
              <option value="none">No files: members share details and source links</option>
              <option value="selected-members">Files only while the project is limited to selected members</option>
              <option value="any-audience">Files for the project’s audience</option>
            </select>
          </Field>
        </Blk>
      )}
      {!personal && (
        <Blk title="Offline copies">
          <label className="check" style={{ display: 'flex', alignItems: 'flex-start' }}>
            <input type="checkbox" disabled={!manage} checked={project.onlineOnly} onChange={(e) => void core.updateProject(project.id, { onlineOnly: e.target.checked })} style={{ marginTop: 3 }} />
            <span>
              <strong>Online-only</strong>
              <span className="muted small" style={{ display: 'block' }}>
                Members open files with a connection and keep no copy afterwards. Members’ own settings for this project are limited to online only.
              </span>
            </span>
          </label>
          <div className="callout callout-warn small" style={{ marginTop: 10 }}>
            Revoking access cannot erase copies a member already downloaded, exported or backed up. A device that stays offline keeps them until it next contacts the server, when shared content is locked. Online-only reduces what exists to be recalled.
          </div>
        </Blk>
      )}
      {personal && <DeleteProjectBlock project={project} />}
    </div>
  );
}

/** Deleting a personal project: its folders go, its papers stay in the library (REQ-WS-01, TC-LIB-02). */
function DeleteProjectBlock({ project }: { project: Project }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const papers = projectWorks(snap, project.id).length;
  const remove = () =>
    core.deleteProject(project.id).then(
      () => {
        setAsking(false);
        // The project's other tabs close with it, rather than say it is not shared with you (review M14-08).
        for (const tab of nav.tabs) if (tab.target.kind === 'project' && tab.target.projectId === project.id && tab.key !== nav.active.key) nav.close(tab.key);
        nav.goArea('projects');
      },
      (e: Error) => setError(e.message),
    );
  return (
    <Blk title="Delete project">
      <p className="small">Deletes the project and its folders. Its {plural(papers, 'paper')} stay in your library; ideas and open problems linked to it are kept without the link.</p>
      <button type="button" className="btn btn-danger" onClick={() => setAsking(true)}>Delete project…</button>
      {asking && (
        <Dialog
          title={`Delete ${project.name}?`}
          size="sm"
          onClose={() => { setAsking(false); setError(null); }}
          footer={
            <>
              <button type="button" className="btn" onClick={() => { setAsking(false); setError(null); }}>Cancel</button>
              <button type="button" className="btn btn-danger" onClick={() => void remove()}>
                Delete project
              </button>
            </>
          }
        >
          <p>The project and its folders are deleted. No paper is deleted: all {plural(papers, 'paper')} stay in your library.</p>
          {error && <p className="small" role="alert">{error}</p>}
        </Dialog>
      )}
    </Blk>
  );
}

/** Rename, move or delete a folder of a project (REQ-WS-01, TC-LIB-02). */
function FolderActionDialog({ action, cols, papersIn, onDone, onClose }: { action: { kind: 'rename' | 'move' | 'delete'; id: Id }; cols: Collection[]; papersIn: (id: Id) => number; onDone: (deleted: boolean) => void; onClose: () => void }) {
  const core = useCore();
  const folder = cols.find((c) => c.id === action.id)!;
  const [name, setName] = useState(folder.name);
  const below = folderAndBelow(cols, folder.id);
  // A folder moves to the top of the project or into any folder not inside it.
  const destinations = cols.filter((c) => !below.has(c.id));
  // Each destination by its path, so two folders of one name can be told apart (review M14-08).
  const pathOf = (id: Id): string => {
    const names: string[] = [];
    const seen = new Set<Id>();
    for (let c = cols.find((x) => x.id === id); c && !seen.has(c.id); c = c.parentId ? cols.find((x) => x.id === c!.parentId) : undefined) {
      seen.add(c.id);
      names.unshift(c.name);
    }
    return names.join(' › ');
  };
  const [dest, setDest] = useState<string>(folder.parentId ?? '');
  const [error, setError] = useState<string | null>(null);
  const run = (p: Promise<void>, deleted = false) => p.then(() => onDone(deleted), (e: Error) => setError(e.message));
  const sub = below.size - 1;
  const parentName = folder.parentId ? cols.find((c) => c.id === folder.parentId)?.name ?? 'the folder above' : 'the project itself';
  const title = action.kind === 'rename' ? `Rename ${folder.name}` : action.kind === 'move' ? `Move ${folder.name}` : `Delete ${folder.name}?`;
  const confirm =
    action.kind === 'rename' ? (
      <><WhyNot when={!name.trim()} id="why-projectview-1034">{'Type a name first.'}</WhyNot>
      <button type="button" className="btn btn-primary" aria-describedby={(!name.trim()) ? 'why-projectview-1034' : undefined} disabled={!name.trim()} onClick={() => run(core.renameCollection(folder.id, name))}>Rename</button></>
    ) : action.kind === 'move' ? (
      <button type="button" className="btn btn-primary" onClick={() => run(core.moveCollection(folder.id, dest || null))}>Move</button>
    ) : (
      <button type="button" className="btn btn-danger" onClick={() => run(core.deleteCollection(folder.id), true)}>Delete folder</button>
    );
  return (
    <Dialog title={title} size="sm" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button>{confirm}</>}>
      {action.kind === 'rename' && (
        <Field label="Folder name" htmlFor="fa-name">
          <input
            id="fa-name"
            className="input"
            value={name}
            maxLength={200}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) { e.preventDefault(); void run(core.renameCollection(folder.id, name)); } }}
            data-autofocus
          />
        </Field>
      )}
      {action.kind === 'move' && (
        <Field label="Move into" htmlFor="fa-dest" hint="A folder cannot move into itself or into a folder inside it.">
          <select id="fa-dest" className="select" value={dest} onChange={(e) => setDest(e.target.value)}>
            <option value="">The top of the project</option>
            {destinations.map((c) => (
              <option key={c.id} value={c.id}>{pathOf(c.id)}</option>
            ))}
          </select>
        </Field>
      )}
      {action.kind === 'delete' && (
        <p>
          {sub ? `${folder.name} and the ${plural(sub, 'folder')} inside it are deleted. ` : `${folder.name} is deleted. `}
          No paper is deleted: its {plural(papersIn(folder.id), 'paper')} stay in the project, in {parentName}.
        </p>
      )}
      {error && <p className="small" role="alert">{error}</p>}
    </Dialog>
  );
}
