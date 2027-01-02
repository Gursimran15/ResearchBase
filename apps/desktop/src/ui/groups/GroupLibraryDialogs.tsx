import { useState, type ReactNode } from 'react';
import { mayEdit, mayShareFiles, type GroupLibraryView } from '@researchbase/domain/groupLibrary';
import type { GroupView } from '@researchbase/domain/groups';
import type { Id } from '@researchbase/domain/types';
import { Dialog } from '../components/Dialog';
import { plural } from '../format';
import { folderRows, type GroupLibraries, type GroupLibraryCore } from './GroupLibrary';
import { prefHolds, readPref, SharePdfsDialog } from './SharePdfsDialog';

interface Asked {
  title: string;
  action: string;
  problem: string | null;
  busy: boolean;
  onClose: () => void;
}

function Frame({ title, action, danger, ready, problem, onClose, onYes, children }: Omit<Asked, 'busy'> & { danger?: boolean; ready: boolean; onYes: () => void; children?: ReactNode }) {
  return (
    <Dialog
      title={title}
      size="sm"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={!ready} onClick={onYes}>{action}</button>
        </>
      }
    >
      <div className="stack">
        {children}
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
      </div>
    </Dialog>
  );
}

export function Confirm({ children, busy, ...o }: Asked & { onYes: () => void; children: ReactNode }) {
  return <Frame {...o} danger ready={!busy}><p>{children}</p></Frame>;
}

export function NameDialog({ start, busy, onName, ...o }: Asked & { start: string; onName: (name: string) => void }) {
  const [name, setName] = useState(start);
  const ready = name.trim().length > 0 && !busy;
  return (
    <Frame {...o} ready={ready} onYes={() => onName(name.trim())}>
      <form className="field" onSubmit={(e) => { e.preventDefault(); if (ready) onName(name.trim()); }}>
        <label htmlFor="group-folder-name">Name</label>
        <input id="group-folder-name" className="input" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
      </form>
    </Frame>
  );
}

const value = (projectId: Id, folderId: Id | null) => `${projectId}|${folderId ?? ''}`;
const readPlace = (v: string): { projectId: Id; folderId: Id | null } => {
  const [p, f] = v.split('|');
  return { projectId: p ?? '', folderId: f || null };
};
const editable = (view: GroupLibraryView) => (view.directory?.projects ?? []).filter((p) => mayEdit(p.role));
const firstPlace = (view: GroupLibraryView | undefined, start: Id | null): string => {
  const ps = view ? editable(view) : [];
  const p = ps.find((x) => x.id === start) ?? ps[0];
  return p ? value(p.id, null) : '';
};

/** A choice of a project or folder the person may change, in one group. */
function PlaceSelect({ id, view, only, without, chosen, onChange }: { id: string; view: GroupLibraryView; only?: Id | undefined; without?: ReadonlySet<Id> | undefined; chosen: string; onChange: (v: string) => void }) {
  return (
    <select id={id} className="select" value={chosen} onChange={(e) => onChange(e.target.value)}>
      {editable(view).filter((p) => !only || p.id === only).map((p) => [
        <option key={p.id} value={value(p.id, null)}>{p.name}</option>,
        ...folderRows(view.folders, p.id).filter(({ f }) => !without?.has(f.id)).map(({ f, depth }) => (
          <option key={f.id} value={value(p.id, f.id)}>{'\u00a0\u00a0'.repeat(depth + 1)}› {f.name}</option>
        )),
      ])}
    </select>
  );
}

export function PlaceDialog({ view, only, without, start, busy, onChoose, children, ...o }: Asked & {
  view: GroupLibraryView; only?: Id; without?: ReadonlySet<Id>; start: Id | null; onChoose: (projectId: Id, folderId: Id | null) => void; children?: ReactNode;
}) {
  const [at, setAt] = useState(() => firstPlace(view, start));
  const choose = () => {
    const p = readPlace(at);
    onChoose(p.projectId, p.folderId);
  };
  return (
    <Frame {...o} ready={!busy && at !== ''} onYes={choose}>
      <div className="field">
        <label htmlFor="group-place">Project or folder</label>
        <PlaceSelect id="group-place" view={view} only={only} without={without} chosen={at} onChange={setAt} />
      </div>
      {children}
    </Frame>
  );
}

/** Where a group's data go: its shared folder, or its server's host. A folder group has no origin (ADR 0062). */
export const groupPlace = (g: GroupView): string => (g.folder !== undefined ? g.folder : new URL(g.origin).host);

/** A group's name, with its server or folder when another group here has the same name. */
export const groupLabel = (g: GroupView, all: readonly GroupView[]): string =>
  all.some((x) => x.workspaceId !== g.workspaceId && x.name === g.name) ? `${g.name} (${groupPlace(g)})` : g.name;

/** Whether any group here has a project this person may add papers to. */
export const canShare = (views: GroupLibraries['views']): boolean => [...views.values()].some((v) => editable(v).length > 0);

/** Copies papers of the personal library into a group's project, and says exactly what goes along and who sees it. */
export function ShareWithGroupDialog({ core, groups, libraries, workIds, onClose }: { core: GroupLibraryCore; groups: readonly GroupView[]; libraries: GroupLibraries; workIds: readonly Id[]; onClose: () => void }) {
  const open = groups.filter((g) => { const v = libraries.views.get(g.workspaceId); return v !== undefined && editable(v).length > 0; });
  const [ws, setWs] = useState(open[0]?.workspaceId ?? '');
  const [at, setAt] = useState(() => firstPlace(libraries.views.get(ws), null));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const group = open.find((g) => g.workspaceId === ws);
  const view = libraries.views.get(ws);
  const to = readPlace(at);
  const project = view?.directory?.projects.find((p) => p.id === to.projectId);
  const seenBy = project?.visibility;
  // Their PDFs too (D-235, ADR 0063 §5): by default when a preference remembered for the project still holds, and then
  // shared under it without asking again; otherwise the person chooses in the next dialog.
  const pref = group && project ? readPref(group.workspaceId, project.id) : null;
  const people = view?.directory?.people ?? [];
  const remembered = !!(pref && project && prefHolds(project, pref, people));
  const mayFiles = !!project && mayShareFiles(project.role);
  const [pdfs, setPdfs] = useState<boolean | null>(null);
  const withPdfs = mayFiles && (pdfs ?? remembered);
  const [then, setThen] = useState<{ groupIds: Id[]; personal: Map<Id, Id>; auto: boolean } | null>(null);
  const share = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const n = await core.groupAddPapers(ws, [...workIds], to.projectId, to.folderId);
      const parts = [n.added && `${plural(n.added, 'paper')} copied`, n.placed && `${plural(n.placed, 'paper')} the group had already, now also in this project`, n.already && `${plural(n.already, 'paper')} in this project already`];
      setDone(`${parts.filter(Boolean).join('; ')}.`);
      if (withPdfs) {
        // The papers must reach the group before their files can be shared there.
        await core.groupExchange().catch(() => undefined);
        setThen({ groupIds: n.pairs.map(([, theirs]) => theirs), personal: new Map(n.pairs.map(([mine, theirs]) => [theirs, mine])), auto: remembered });
      }
      await libraries.reload();
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };
  if (done && then && group && project) {
    const papers = (libraries.views.get(ws)?.papers ?? []).filter((p) => then.groupIds.includes(p.id));
    return <SharePdfsDialog core={core} group={group} project={project} people={people} papers={papers} personal={then.personal} auto={then.auto} expected={then.groupIds.length} before={done} onClose={onClose} />;
  }
  if (done) {
    return (
      <Dialog title="Shared with the group" size="sm" onClose={onClose} footer={<button type="button" className="btn btn-primary" onClick={onClose}>Close</button>}>
        <p role="status">{done}</p>
      </Dialog>
    );
  }
  return (
    <Frame title={`Share ${plural(workIds.length, 'paper')} with a group`} action={busy ? 'Copying…' : 'Copy to the group'} ready={!busy && at !== ''} problem={problem} onClose={onClose} onYes={() => void share()}>
      {open.length > 1 && (
        <div className="field">
          <label htmlFor="share-group">Group</label>
          <select id="share-group" className="select" value={ws} onChange={(e) => { setWs(e.target.value); setAt(firstPlace(libraries.views.get(e.target.value), null)); }}>
            {open.map((g) => <option key={g.workspaceId} value={g.workspaceId}>{groupLabel(g, open)}</option>)}
          </select>
        </div>
      )}
      {view && (
        <div className="field">
          <label htmlFor="share-place">Project or folder{open.length === 1 && group ? ` in ${group.name}` : ''}</label>
          <PlaceSelect id="share-place" view={view} chosen={at} onChange={setAt} />
        </div>
      )}
      <div className="callout callout-info small">
        The bibliographic details, with the abstract and citation key, are copied to {group?.folder !== undefined ? 'the group’s shared folder, encrypted,' : group ? new URL(group.origin).host : 'the group’s server'} and seen by{' '}
        {seenBy === 'group' ? 'everyone in the group' : seenBy === 'selected' ? 'the members chosen for this project' : 'the project’s owner'}. Your files, notes, highlights, tags and reading progress stay on this computer{withPdfs ? ', except the PDFs you share next' : ''}.
      </div>
      {mayFiles && project && (
        <label className="check">
          <input type="checkbox" checked={withPdfs} onChange={(e) => setPdfs(e.target.checked)} />
          <span>{remembered ? `Share their PDFs too, as you chose for ${project.name} (your remembered preference)` : 'Then share their PDFs…'}</span>
        </label>
      )}
    </Frame>
  );
}
