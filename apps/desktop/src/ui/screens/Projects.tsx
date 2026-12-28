import { useEffect, useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { FolderPlus, Globe2, Lock, UserCheck } from 'lucide-react';
import type { CoreSnapshot } from '@researchbase/domain/client';
import type { Id, Project, Role, Visibility } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { Dialog } from '../components/Dialog';
import { Empty, Field, Pill } from '../components/bits';
import { RESIDENCY_LABEL, ROLE_LABEL } from '../format';
import { modeLabel } from '../shell/StatusBar';

export const VISIBILITY_LABEL: Record<Visibility, string> = { private: 'Private', selected: 'Selected members', group: 'Whole group' };

export function VisibilityPill({ v }: { v: Visibility }) {
  const icon = v === 'private' ? <Lock size={11} aria-hidden /> : v === 'selected' ? <UserCheck size={11} aria-hidden /> : <Globe2 size={11} aria-hidden />;
  return (
    <Pill tone={v === 'group' ? 'accent' : v === 'selected' ? 'warn' : 'neutral'} icon={icon} title={`Visibility: ${VISIBILITY_LABEL[v]}`}>
      {VISIBILITY_LABEL[v]}
    </Pill>
  );
}

export function isPersonalProject(snap: CoreSnapshot, p: Project): boolean {
  return snap.workspaces.find((w) => w.id === p.workspaceId)?.kind === 'personal';
}

/** Effective role in a project: owner of personal projects; otherwise override or workspace role. */
export function effectiveRole(snap: CoreSnapshot, p: Project): Role {
  if (isPersonalProject(snap, p)) return 'owner';
  if (p.ownerId === snap.me.id) return 'owner';
  return p.roleOverrides[snap.me.id] ?? snap.me.role;
}

/** Whether this identity may change project settings; the server re-checks every change. */
export function canManageProject(snap: CoreSnapshot, p: Project): boolean {
  if (isPersonalProject(snap, p)) return true;
  const r = effectiveRole(snap, p);
  return p.ownerId === snap.me.id || r === 'owner' || r === 'admin';
}

export function projectWorks(snap: CoreSnapshot, projectId: Id) {
  return snap.works.filter((w) => w.projectIds.includes(projectId));
}

export function residencySummary(snap: CoreSnapshot, projectId: Id): string {
  const ws = projectWorks(snap, projectId);
  if (ws.length === 0) return '–';
  const counts = new Map<string, number>();
  for (const w of ws) counts.set(w.sync.residency, (counts.get(w.sync.residency) ?? 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (top.length === 1) return RESIDENCY_LABEL[top[0]![0] as keyof typeof RESIDENCY_LABEL];
  return top.map(([k, n]) => `${n} ${RESIDENCY_LABEL[k as keyof typeof RESIDENCY_LABEL].toLowerCase()}`).join(', ');
}

export function ProjectsScreen({ params }: { params?: Record<string, string> } = {}) {
  const snap = useSnap();
  const nav = useNav();
  const [creating, setCreating] = useState(params?.new === '1');
  useEffect(() => { if (params?.new === '1') setCreating(true); }, [params]);
  const groups = snap.workspaces.map((ws) => ({ ws, projects: snap.projects.filter((p) => p.workspaceId === ws.id) }));

  return (
    <div className="page">
      <header className="page-header">
        <h1>Projects</h1>
        <span className="subtitle">{snap.projects.length} projects you can see. Each has its own papers, graph, wiki, ideas, discussions and bibliography.</span>
        <span className="spacer" />
        <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
          <FolderPlus size={14} aria-hidden /> New project
        </button>
      </header>
      <div className="page-body">
        {groups.map(({ ws, projects }) => (
          <section key={ws.id} style={{ marginBottom: 22 }} aria-labelledby={`ws-${ws.id}`}>
            <div className="section-title">
              <h3 id={`ws-${ws.id}`}>{ws.kind === 'personal' ? 'Personal · only on this computer' : `${ws.name} · shared workspace`}</h3>
            </div>
            {projects.length === 0 ? (
              <Empty title={ws.kind === 'personal' ? 'No personal projects yet' : 'No projects shared with you'} actions={ws.kind === 'personal' ? <button type="button" className="btn" onClick={() => setCreating(true)}>New project</button> : <button type="button" className="btn" onClick={() => nav.goArea('sync')}>Groups on this computer</button>}>
                {ws.kind === 'personal' ? 'A project holds papers in folders, with its own graph and bibliography. It stays on this computer.' : 'Projects appear here when a member shares one with you.'}
              </Empty>
            ) : (
              <div className="table-wrap block">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th>Visibility</th>
                      <th>Your role</th>
                      <th>Papers</th>
                      <th>Read</th>
                      <th>Open problems</th>
                      <th>Ideas</th>
                      <th>AI policy</th>
                      <th>On this computer</th>
                    </tr>
                  </thead>
                  <tbody>
                    {projects.map((p) => {
                      const ws2 = projectWorks(snap, p.id);
                      const read = ws2.filter((w) => w.reader?.status === 'read').length;
                      return (
                        <tr
                          key={p.id}
                          tabIndex={0}
                          onClick={() => nav.open({ kind: 'project', projectId: p.id })}
                          onKeyDown={(e) => e.key === 'Enter' && nav.open({ kind: 'project', projectId: p.id })}
                          style={{ cursor: 'pointer' }}
                        >
                          <td className="title-cell">
                            <span className="row">
                              <span aria-hidden style={{ width: 8, height: 8, borderRadius: 2, background: p.color, flex: 'none' }} />
                              <strong>{p.name}</strong>
                            </span>
                            <span className="muted small truncate" style={{ display: 'block', maxWidth: 460 }}>
                              {p.description}
                            </span>
                          </td>
                          <td>
                            <VisibilityPill v={p.visibility} />
                          </td>
                          <td>{ROLE_LABEL[effectiveRole(snap, p)]}</td>
                          <td>{ws2.length}</td>
                          <td>{read}</td>
                          <td>{snap.problems.filter((x) => x.projectId === p.id && x.status === 'open').length}</td>
                          <td>{snap.ideas.filter((x) => x.projectId === p.id).length}</td>
                          <td>{modeLabel(p.aiPolicy)}</td>
                          <td className="muted">{ws.kind === 'personal' ? 'All, personal' : residencySummary(snap, p.id)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ))}
      </div>
      {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const canGroup = snap.workspaces.some((w) => w.kind === 'group') && snap.me.role !== 'viewer';
  const [workspaceId, setWorkspaceId] = useState(snap.workspaces[0]!.id);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('group');
  const personal = snap.workspaces.find((w) => w.id === workspaceId)?.kind === 'personal';
  const submit = async () => {
    const id = await core.createProject({ workspaceId, name, description, visibility: personal ? 'private' : visibility });
    onClose();
    nav.open({ kind: 'project', projectId: id });
  };
  return (
    <Dialog
      title="New project"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <WhyNot when={!name.trim()} id="why-projects-168">{'Give the project a name first.'}</WhyNot>
          <button type="button" className="btn btn-primary" aria-describedby={(!name.trim()) ? 'why-projects-168' : undefined} disabled={!name.trim()} onClick={() => void submit()}>
            Create project
          </button>
        </>
      }
    >
      <Field label="Workspace" htmlFor="np-ws" hint={personal ? 'Personal projects stay on this computer and are always private.' : 'The project is stored on the group server and synchronized to members who can see it.'}>
        <select id="np-ws" className="select" value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)}>
          {snap.workspaces.map((w) => (
            <option key={w.id} value={w.id} disabled={w.kind === 'group' && !canGroup}>
              {w.kind === 'personal' ? 'Personal' : w.name}
              {w.kind === 'group' && !canGroup ? ' (viewers cannot create projects)' : ''}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Name" htmlFor="np-name">
        <input id="np-name" className="input" value={name} onChange={(e) => setName(e.target.value)} data-autofocus onKeyDown={(e) => e.key === 'Enter' && name.trim() && void submit()} />
      </Field>
      <Field label="Description" htmlFor="np-desc">
        <textarea id="np-desc" className="textarea" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      {!personal && (
        <fieldset className="field" style={{ border: 0, padding: 0 }}>
          <legend className="small" style={{ fontWeight: 600, color: 'var(--text-2)', marginBottom: 4 }}>
            Who can see it
          </legend>
          {(['private', 'selected', 'group'] as Visibility[]).map((v) => (
            <label key={v} className="check" style={{ display: 'flex', marginBottom: 4 }}>
              <input type="radio" name="np-vis" checked={visibility === v} onChange={() => setVisibility(v)} />
              <span>
                <strong>{VISIBILITY_LABEL[v]}</strong>{' '}
                <span className="muted small">
                  {v === 'private' ? 'Only you, stored on the group server.' : v === 'selected' ? 'You and members you choose in project settings.' : 'Every member of the workspace.'}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </Dialog>
  );
}
