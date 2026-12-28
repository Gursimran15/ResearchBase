import { useState } from 'react';
import type { Id } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { Dialog } from '../components/Dialog';
import { WhyNot } from '../components/WhyNot';
import { personalWsId } from './common';
import { setOnlyThese } from '../graph/keptGraphs';

/**
 * Keeps a graph of chosen papers as a folder of a project (Run 4 W8): the folder holds exactly these papers, and the
 * project's Graph tab draws them again, with the links as they are then. Only projects on this computer are offered:
 * a group project would copy the papers into the group.
 */
export function KeepGraphDialog({ workIds, onClose }: { workIds: Id[]; onClose: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const personal = personalWsId(snap);
  const projects = snap.projects.filter((p) => p.workspaceId === personal);
  const [projectId, setProjectId] = useState<Id | ''>(projects[0]?.id ?? '');
  const [newName, setNewName] = useState('Graphs');
  const [name, setName] = useState(`Graph of ${workIds.length} papers`);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // What a try that failed half-way had already made, so that the next uses it and makes no second (review R4-2-11).
  const [made, setMade] = useState<{ project?: Id; folder?: Id; folderIn?: Id }>({});
  const why = !name.trim() ? 'Name the folder first.' : !projectId && !newName.trim() ? 'Name the new project first.' : '';
  const keep = async () => {
    setBusy(true);
    setProblem('');
    const now = { ...made };
    try {
      const into = projectId || (now.project ??= await core.createProject({ workspaceId: personal!, name: newName.trim(), description: '', visibility: 'private' }));
      // A folder made in another project is not used for this one (review R4-2b-02).
      const folder = now.folder && now.folderIn === into ? now.folder : (now.folderIn = into, now.folder = await core.createCollection(into, null, name.trim()));
      setOnlyThese(folder, true);
      await core.addToProject(workIds, into, folder);
      onClose();
      nav.open({ kind: 'project', projectId: into, section: `graph:${folder}` });
    } catch (e) {
      setMade(now);
      const already = [now.project && 'the project', now.folder && 'the folder'].filter(Boolean).join(' and ');
      setProblem(`${e instanceof Error ? e.message : String(e)} ${already ? `${already[0]!.toUpperCase()}${already.slice(1)} ${now.project && now.folder ? 'were' : 'was'} made already; Keep again uses ${now.project && now.folder ? 'them' : 'it'}.` : 'Nothing was changed; try again.'}`);
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={`Keep the graph of ${workIds.length} papers`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <WhyNot when={!!why} id="why-keep-graph">{why}</WhyNot>
          <button type="button" className="btn btn-primary" disabled={!!why || busy} aria-describedby={why ? 'why-keep-graph' : undefined} onClick={() => void keep()}>
            {busy ? 'Keeping…' : 'Keep as a folder'}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="keep-project">Project</label>
        <select id="keep-project" className="select" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          <option value="">A new project…</option>
        </select>
      </div>
      {!projectId && (
        <div className="field">
          <label htmlFor="keep-new">Name of the new project</label>
          <input id="keep-new" className="input" value={newName} onChange={(e) => setNewName(e.target.value)} />
        </div>
      )}
      <div className="field">
        <label htmlFor="keep-name">Folder</label>
        <input id="keep-name" className="input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      </div>
      <p className="small muted">The folder holds exactly these papers. The project’s Graph tab draws them again, with what is known then. The papers stay where they are in your library.</p>
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
    </Dialog>
  );
}
