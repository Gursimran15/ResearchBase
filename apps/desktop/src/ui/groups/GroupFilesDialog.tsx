import { useCallback, useEffect, useMemo, useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { internalOnly, type GroupFilesView, type GroupFileVersion, type GroupShareResult, type ShareFileInput } from '@researchbase/domain/groupFiles';
import { mayShareFiles, paperMarks, type GroupLibraryView, type GroupPaper, type GroupProject } from '@researchbase/domain/groupLibrary';
import type { GroupView } from '@researchbase/domain/groups';
import { INTERNAL_READING_CONFIRMATION, outcomeFor } from './SharePdfsDialog';
import type { Id, RightsBasis } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { useSnap } from '../core';
import { useNav } from '../nav';
import { Dialog } from '../components/Dialog';
import { Pill } from '../components/bits';
import { saveBytes } from '../dialogs/common';
import { Confirm } from './GroupLibraryDialogs';
import { keepText } from './GroupKeepDialog';

export type GroupFilesCore = Pick<RemoteCore, 'groupVersions' | 'groupShareVersion' | 'groupSaveVersion' | 'groupRead' | 'groupWithdrawGrant' | 'groupCancelTransfer'>;

const BASES: { value: RightsBasis; label: string }[] = [
  { value: 'unknown', label: 'I don’t know' },
  { value: 'open-licence', label: 'An open licence (CC BY, CC0, public domain)' },
  { value: 'own-work', label: 'It is the group’s own work' },
  { value: 'author-permission', label: 'The authors gave permission' },
  { value: 'institutional-licence', label: 'My institution subscribes to it' },
  { value: 'publisher-restricted', label: 'The publisher restricts sharing' },
];
const said = (e: unknown) => (e instanceof Error && e.message ? e.message : 'That did not work.');
const size = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} kB` : bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(2)} GB`);

/**
 * The files of one of a group's papers (REQ-SHR-01 to 03): which there are, saving and withdrawing them, and sharing one
 * of the person's own. Whether a file may be shared is the server's to decide; the same rules are shown here beforehand.
 */
export function GroupFilesDialog({ core, group, view, paper, onClose }: { core: GroupFilesCore; group: GroupView; view: GroupLibraryView; paper: GroupPaper; onClose: () => void }) {
  const transfers = (useSnap().groups?.transfers ?? []).filter((t) => t.workspaceId === group.workspaceId && t.workId === paper.id);
  const [files, setFiles] = useState<GroupFilesView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState<{ grantId: Id; project: string; fileName: string } | null>(null);
  const ws = group.workspaceId;
  const nav = useNav();
  const load = useCallback(async () => {
    try {
      setFiles(await core.groupVersions(ws, paper.id, true));
    } catch (e) {
      setProblem(said(e));
      // Without the server: what it last listed, of which the files kept here still open.
      setFiles(await core.groupVersions(ws, paper.id, false).catch(() => null));
    }
  }, [core, ws, paper.id]);
  useEffect(() => { void load(); }, [load]);

  const run = async (f: () => Promise<string>, again: boolean) => {
    setBusy(true);
    setProblem(null);
    setNote('');
    try {
      setNote(await f());
    } catch (e) {
      setProblem(said(e));
    }
    // Also after a failure: a file given up at the last moment may have been shared.
    if (again) await load();
    setBusy(false);
  };
  const save = (v: GroupFileVersion) =>
    void run(async () => {
      const f = await core.groupSaveVersion(ws, paper.id, v.id);
      saveBytes(f.fileName, [f.bytes], v.kind === 'pdf' ? 'application/pdf' : 'application/octet-stream');
      return '';
    }, true);

  const read = (v: GroupFileVersion) =>
    void run(async () => {
      const id = await core.groupRead(ws, paper.id, v.id);
      onClose();
      nav.openPaper(id);
      return '';
    }, false);

  const projects = view.directory?.projects ?? [];
  const people = new Map((view.directory?.people ?? []).map((p) => [p.id, p.name]));
  const named = (id: Id) => projects.find((p) => p.id === id)?.name ?? 'a project';
  const { keep } = paper;
  /** Under “metadata only” a file comes only when it is asked for by name. */
  const asks = keep?.residency === 'metadata';
  const into = projects.filter((p) => mayShareFiles(p.role) && paper.places.some((x) => x.projectId === p.id));
  // A group in a shared folder (ADR 0062 §8.3) has no server: the same steps, told as they are there.
  const inFolder = group.folder !== undefined;
  return (
    <Dialog title={`Files of “${paper.title || 'Untitled paper'}”`} size="lg" onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>Close</button>}>
      <div className="stack-lg">
        <p className="small" role="status">{note || (files || problem ? '' : inFolder ? 'Looking in the group folder…' : 'Asking the group’s server…')}</p>
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
        {transfers.map((t) => (
          <div key={t.id} className="row-wrap small">
            <span>{t.direction === 'up' ? `Sending ${t.fileName}` : 'Getting the file'}{t.of > 1 ? `: ${t.done} of ${t.of} parts` : '…'}</span>
            <button type="button" className="btn btn-sm" onClick={() => void core.groupCancelTransfer(t.id)}>Cancel {t.direction === 'up' ? 'sending' : 'getting it'}</button>
          </div>
        ))}
        {files && (
          <section aria-labelledby="gf-files">
            <h3 id="gf-files">Files shared in the group</h3>
            {!files.asked && <p className="small muted">{inFolder ? 'As last listed here. Files not on this computer can be read once the group folder can be read again.' : 'As the server last listed them. Files not on this computer can be read once the group server is reached again.'}</p>}
            {files.versions.length > 0 && <p className="small muted">{keep && `On this computer: ${keepText(keep)} `}{keep && (asks || keep.residency === 'online-only') ? 'A file you open is not kept here afterwards. ' : ''}{inFolder ? 'Files are encrypted in the group folder; nobody records who opens them.' : 'The group’s server records who fetches a file.'}</p>}
            {files.versions.length === 0 && <p className="muted">There is no file you can open.</p>}
            <ul className="stack" aria-label="Files" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {files.versions.map((v) => (
                <li key={v.id} aria-label={v.fileName} className="stack">
                  <div className="row-wrap">
                    <strong>{v.fileName}</strong>
                    <span className="small muted">{[v.label, v.kind === 'supplement' ? 'supplement' : '', size(v.size)].filter(Boolean).join(' · ')}</span>
                    {v.here && <Pill tone="ok">Kept on this computer</Pill>}
                    {v.kind === 'pdf' && <button type="button" className="btn btn-sm btn-primary" aria-label={`${asks && !v.here ? 'Download and read' : 'Read'} ${v.fileName}`} title={!busy && !files.asked && !v.here ? (inFolder ? 'The group folder cannot be read now, and this file is not on this computer.' : 'The group server cannot be reached now, and this file is not on this computer.') : undefined} disabled={busy || (!files.asked && !v.here)} onClick={() => read(v)}>{asks && !v.here ? 'Download and read' : 'Read'}</button>}
                    {internalOnly(v)
                      ? <span className="small muted">For internal reading in the project only: it is read in ResearchBase, not saved or printed outside it.</span>
                      : <button type="button" className="btn btn-sm" disabled={busy || (!files.asked && !v.here)} onClick={() => save(v)}>Save a copy…</button>}
                  </div>
                  {v.grants.map((g) => (
                    <div key={g.id} className="row-wrap small">
                      <span>In {named(g.projectId)}, shared by {people.get(g.approvedBy) ?? 'someone who left the group'}{g.reading === 'internal' ? ', for internal reading' : ''}</span>
                      {g.canWithdraw && files.asked && <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setSure({ grantId: g.id, project: named(g.projectId), fileName: v.fileName })}>Withdraw from {named(g.projectId)}…</button>}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
            {files.usage && (
              <p className={`small ${files.usage.warning ? '' : 'muted'}`}>
                {files.usage.quotaBytes === 0 ? `The group’s files take ${size(files.usage.usedBytes)} in the shared folder, counted against your storage provider’s space.` : <>The group uses {size(files.usage.usedBytes)} of the server’s {size(files.usage.quotaBytes)}{files.usage.reservedBytes > 0 ? `; ${size(files.usage.reservedBytes)} are kept free for files being sent` : ''}.</>}
                {files.usage.warning && ' The server’s storage is at least 70 % full: tell the person who runs it.'}
              </p>
            )}
          </section>
        )}
        {into.length > 0 && paper.unsent && <p className="small">To share a file, exchange with the group first: this paper has changes {inFolder ? 'not yet written to the group folder' : 'the server does not have yet'}.</p>}
        {into.length > 0 && !paper.unsent && (
          <ShareForm
            paper={paper} projects={into} busy={busy} inFolder={inFolder}
            onShare={(versionId, o) => void run(async () => {
              const r: GroupShareResult = await core.groupShareVersion(ws, versionId, o);
              if (!r.shared) throw new Error(r.explanation);
              return 'The file is shared.';
            }, true)}
          />
        )}
      </div>
      {sure && (
        <Confirm title={`Withdraw ${sure.fileName} from ${sure.project}?`} action="Withdraw the file" busy={busy} problem={null} onClose={() => setSure(null)} onYes={() => { const { grantId } = sure; setSure(null); void run(async () => { await core.groupWithdrawGrant(ws, grantId); return 'The file was withdrawn.'; }, true); }}>
          {inFolder
            ? 'Members of the project can no longer open it from the group folder. Copies they saved, and the encrypted copy members already received, cannot be taken back. Your own file is not touched.'
            : 'Members of the project can no longer get it from the server. Copies they saved cannot be taken back. Your own file is not touched.'}
        </Confirm>
      )}
    </Dialog>
  );
}

function ShareForm({ paper, projects, busy, onShare, inFolder = false }: { paper: GroupPaper; projects: readonly GroupProject[]; busy: boolean; onShare: (versionId: Id, o: ShareFileInput) => void; inFolder?: boolean }) {
  const snap = useSnap();
  /** The person's own files that are on this computer, those of the same paper first. */
  const own = useMemo(() => {
    const marks = new Set(paperMarks(paper));
    const title = paper.title.trim().toLowerCase();
    return snap.works
      .flatMap((w) => {
        const same = paperMarks(w.work).some((m) => marks.has(m)) || (title !== '' && w.work.title.trim().toLowerCase() === title);
        return w.versions.filter((v) => v.fileAvailable && v.version.fileHash).map((v) => ({ v: v.version, title: w.work.title, same }));
      })
      .sort((a, b) => Number(b.same) - Number(a.same) || a.title.localeCompare(b.title));
  }, [snap.works, paper]);
  const [words, setWords] = useState('');
  const [chosen, setChosen] = useState<Id>(own[0]?.same ? own[0].v.id : '');
  const [projectId, setProject] = useState<Id>(projects[0]!.id);
  const [label, setLabel] = useState('');
  const [basis, setBasis] = useState<RightsBasis>('unknown');
  const [licence, setLicence] = useState('');
  const [approved, setApproved] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [internal, setInternal] = useState(false);
  const [publicChecked, setPublicChecked] = useState(false);
  const project = projects.find((p) => p.id === projectId) ?? projects[0]!;
  const file = own.find((x) => x.v.id === chosen);
  const unpublished = paper.status === 'unpublished';
  const o = { basis, licence };
  const decision = outcomeFor(project, paper, { ...o, approved, confirmed, internal, publicChecked });
  // Would the file go for internal reading (D-235)? Then its own confirmation is asked for too, and, where nobody
  // confirmed the paper's status, that it is public; work under review needs the institution's approval (R7-1-05).
  const wouldInternal = outcomeFor(project, paper, { ...o, approved: true, confirmed: true, internal: true, publicChecked: true });
  const needsInternal = wouldInternal.share === 'file' && wouldInternal.reading === 'internal';
  const asksPublic = needsInternal && outcomeFor(project, paper, { ...o, approved, confirmed: true, internal: true, publicChecked: false }).share === 'needs-confirmation';
  const approvalAsked = unpublished || (paper.status === 'under-review' && needsInternal);
  const rights = { basis, licence: licence.trim(), unpublished, institutionApproved: approvalAsked && approved };
  const asks = decision.share === 'needs-confirmation' || (decision.share === 'file' && confirmed);
  const search = words.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = own.filter((x) => x.v.id === chosen || search.every((w) => `${x.title} ${x.v.fileName}`.toLowerCase().includes(w))).slice(0, 200);
  return (
    <section aria-labelledby="gf-share">
      <h3 id="gf-share">Share one of your files</h3>
      {own.length === 0 ? <p className="muted">There is no file in your own library. Import the PDF there first.</p> : (
        <div className="stack">
          {own.length > 12 && <label className="field">Find a file<input className="input" type="search" value={words} onChange={(e) => setWords(e.target.value)} /></label>}
          <label className="field">File
            <select className="select" value={chosen} onChange={(e) => { setChosen(e.target.value); setConfirmed(false); }}>
              <option value="">Choose a file of your library</option>
              {shown.map((x) => <option key={x.v.id} value={x.v.id}>{x.title || 'Untitled paper'}: {x.v.fileName}</option>)}
            </select>
          </label>
          {file && !file.same && <div className="callout callout-warn small">This file belongs to another paper in your library. Check that it is the right one.</div>}
          <label className="field">Project
            <select className="select" value={project.id} onChange={(e) => { setProject(e.target.value); setConfirmed(false); setInternal(false); }}>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="field">Version, if it helps (for example “Preprint”)<input className="input" maxLength={200} value={label} onChange={(e) => setLabel(e.target.value)} /></label>
          <label className="field">Why may it be passed on?
            <select className="select" value={basis} onChange={(e) => { setBasis(e.target.value as RightsBasis); setConfirmed(false); setInternal(false); }}>
              {BASES.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}
            </select>
          </label>
          {(basis === 'open-licence' || basis === 'author-permission') && (
            <label className="field">{basis === 'open-licence' ? 'Licence, for example CC BY 4.0' : 'Where the permission is recorded'}
              <input className="input" maxLength={200} value={licence} onChange={(e) => { setLicence(e.target.value); setConfirmed(false); }} />
            </label>
          )}
          {approvalAsked && <label className="check"><input type="checkbox" checked={approved} onChange={(e) => { setApproved(e.target.checked); setConfirmed(false); }} /> <span>This work is {unpublished ? 'unpublished' : 'under review'}. My institution approved storing it {inFolder ? 'in the group’s shared folder at our storage provider' : 'on the group’s server'}.</span></label>}
          <div className={`callout small ${decision.share === 'file' ? 'callout-ok' : 'callout-info'}`} role="status">{decision.explanation}</div>
          {asks && <label className="check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> <span>I confirm that passing this file on to the members of {project.name} is permitted.</span></label>}
          {asks && needsInternal && <label className="check"><input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> <span>{INTERNAL_READING_CONFIRMATION}</span></label>}
          {asks && asksPublic && <label className="check"><input type="checkbox" checked={publicChecked} onChange={(e) => setPublicChecked(e.target.checked)} /> <span>I checked that this paper is published, accepted or a preprint: nobody has confirmed its status in the group yet.</span></label>}
          <div className="row-wrap">
            <WhyNot when={!busy && (!file || decision.share !== 'file')} id="why-groupfilesdialog-218">{!file ? 'Choose a file to share first.' : 'This file may not be shared as it is: see why above.'}</WhyNot>
            <button type="button" className="btn btn-primary" aria-describedby={(!busy && (!file || decision.share !== 'file')) ? 'why-groupfilesdialog-218' : undefined} disabled={busy || !file || decision.share !== 'file'} onClick={() => onShare(chosen, { workId: paper.id, projectId: project.id, kind: file!.v.kind, label: label.trim(), rights, confirmed, ...(needsInternal && internal ? { internalReading: true, ...(asksPublic && publicChecked ? { publicChecked: true } : {}) } : {}) })}>Share the file</button>
            <span className="small muted">Your notes and highlights are never sent with it.</span>
          </div>
        </div>
      )}
    </section>
  );
}
