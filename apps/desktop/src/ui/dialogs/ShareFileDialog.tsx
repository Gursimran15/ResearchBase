import { useMemo, useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { Ban, CheckCircle2, FileUp, Link2, Users } from 'lucide-react';
import { decideFileSharing } from '@researchbase/domain/sharing/rights';
import type { Id, RightsBasis } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { Dialog } from '../components/Dialog';
import { Pill } from '../components/bits';
import { memberName, projectName } from '../format';
import { personalWsId } from './common';
import './dialogs.css';

const BASES: { value: RightsBasis; label: string; hint: string; licence: string }[] = [
  { value: 'open-licence', label: 'Open licence', hint: 'CC BY, CC BY-SA, CC0 or public domain (arXiv’s own licence is not enough)', licence: 'CC BY 4.0' },
  { value: 'own-work', label: 'Our own work', hint: 'Written by members of the group', licence: 'Own work' },
  { value: 'author-permission', label: 'Authors’ permission', hint: 'Record where the permission is kept', licence: 'Author permission' },
  { value: 'institutional-licence', label: 'Institutional licence', hint: 'Covered for members by the institution', licence: 'Institutional licence' },
  { value: 'publisher-restricted', label: 'Publisher restricts sharing', hint: 'Members use their own access', licence: 'Publisher copyright' },
  { value: 'unknown', label: 'I don’t know', hint: 'Shares metadata and the source link only', licence: '' },
];

/** Rights-aware sharing of one file version with a group project (P0-2). */
export function ShareFileDialog({ workId, versionId, projectId, onClose }: { workId: Id; versionId?: Id; projectId?: Id; onClose: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const wv = snap.works.find((w) => w.work.id === workId);
  const personal = personalWsId(snap);
  const groupProjects = snap.projects.filter((p) => p.workspaceId !== personal);
  // Only projects holding the paper where this member may share files; the server re-checks.
  const containing = groupProjects.filter((p) => wv?.projectIds.includes(p.id) && core.can('grant-file', { kind: 'project', id: p.id }));
  const isPersonalWork = wv?.work.workspaceId === personal;

  const versions = wv?.versions ?? [];
  const [vId, setVId] = useState<Id>(versionId ?? [...versions].reverse().find((v) => v.version.kind === 'pdf')?.version.id ?? versions[0]?.version.id ?? '');
  const [pId, setPId] = useState<Id>(projectId ?? containing[0]?.id ?? '');
  const [basis, setBasis] = useState<RightsBasis>('unknown');
  const [licence, setLicence] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // D-46: the uploader confirms that passing the file on is permitted; asked again for each file, project and basis.
  const [confirmed, setConfirmed] = useState(false);
  const [result, setResult] = useState<{ outcome: 'file' | 'link-only' | 'blocked' | 'needs-confirmation'; explanation: string } | null>(null);

  const project = snap.projects.find((p) => p.id === pId);
  const version = versions.find((v) => v.version.id === vId)?.version;
  const decision = useMemo(
    () =>
      decideFileSharing({
        basis,
        licence,
        audience: project?.visibility === 'group' ? 'group' : 'selected',
        unpublished: wv?.work.status === 'unpublished',
        institutionApprovedExternalStore: false,
        projectPolicy: project?.fileSharing,
        uploaderConfirmed: confirmed,
      }),
    [basis, licence, project?.visibility, project?.fileSharing, wv?.work.status, confirmed],
  );
  // Everything but the confirmation allows the file: the question is shown, and stays shown once answered.
  const asksConfirmation = decision.share === 'needs-confirmation' || (decision.share === 'file' && confirmed);

  const audience = useMemo(() => {
    if (!project) return [];
    const active = snap.members.filter((m) => m.status === 'active');
    if (project.visibility === 'group') return active;
    if (project.visibility === 'selected') return active.filter((m) => project.selectedMemberIds.includes(m.id) || m.id === project.ownerId);
    return active.filter((m) => m.id === project.ownerId);
  }, [project, snap.members]);

  const existing = useMemo(() => {
    return (wv?.versions ?? []).filter((v) => v.grant).map((v) => ({ v: v.version, g: v.grant! }));
  }, [wv]);

  if (!wv) {
    return (
      <Dialog title="Share file" onClose={onClose} size="sm">
        <p>This paper is not available to you.</p>
      </Dialog>
    );
  }

  const q = snap.sync.quota;
  const after = q.usedMb + q.reservedMb + (version?.sizeMb ?? 0);
  const overQuota = after > q.limitMb;

  if (result) {
    return (
      <Dialog
        title="Sharing result"
        onClose={onClose}
        footer={
          <>
            {result.outcome === 'file' && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  nav.goArea('sync');
                  onClose();
                }}
              >
                Show transfer in Sync
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={onClose}>
              Done
            </button>
          </>
        }
      >
        <div className={`callout ${result.outcome === 'file' ? 'callout-ok' : result.outcome === 'link-only' ? 'callout-info' : 'callout-warn'}`} role="status">
          {result.outcome === 'file' ? <FileUp size={16} aria-hidden /> : result.outcome === 'link-only' ? <Link2 size={16} aria-hidden /> : <Ban size={16} aria-hidden />}
          <div>
            <strong>{result.outcome === 'file' ? 'Upload started' : result.outcome === 'link-only' ? 'Shared as a source link' : 'Not shared'}</strong>
            <p style={{ margin: '4px 0 0' }}>{result.explanation}</p>
            {result.outcome === 'file' && (
              <p className="small" style={{ margin: '6px 0 0' }}>
                The upload continues in the background (simulated). The file becomes visible to members only after the whole file is received and its SHA-256 is verified. If the connection drops, parts already sent are kept and Retry resumes.
              </p>
            )}
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={`Share a file: ${wv.work.title.split(':')[0]}`}
      onClose={onClose}
      wide
      footer={
        <>
          <span className="muted small grow">Nothing leaves this computer until you share. Personal annotations and notes are never included.</span>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <WhyNot when={!busy && (!pId || !vId || decision.share === 'blocked' || decision.share === 'needs-confirmation')} id="why-sharefiledialog-142">{!pId ? 'Choose a project first.' : !vId ? 'Choose a file first.' : decision.share === 'blocked' ? 'This file may not be shared: see why above.' : 'Confirm above that you may share it first.'}</WhyNot>
          <button
            type="button"
            className="btn btn-primary"
            aria-describedby={(!busy && (!pId || !vId || decision.share === 'blocked' || decision.share === 'needs-confirmation')) ? 'why-sharefiledialog-142' : undefined} disabled={busy || !pId || !vId || decision.share === 'blocked' || decision.share === 'needs-confirmation'}
            onClick={async () => {
              setBusy(true);
              setResult(await core.shareFile({ versionId: vId, projectId: pId, basis, licence: licence || BASES.find((b) => b.value === basis)!.licence, note, confirmed: decision.share === 'file' && confirmed }));
              setBusy(false);
            }}
          >
            {decision.share === 'file' ? 'Share file' : decision.share === 'needs-confirmation' ? 'Confirm to share the file' : decision.share === 'link-only' ? 'Share source link only' : 'Cannot share'}
          </button>
        </>
      }
    >
      <div className="stack-lg">
        {isPersonalWork && (
          <div className="callout callout-info small">
            This paper is in your personal workspace. Add it to a group project first (it is copied as a new shared record, without your private notes); then share its file.
          </div>
        )}
        <div className="grid-2">
          <div className="field">
            <label htmlFor="share-version">File</label>
            <select id="share-version" className="select" value={vId} onChange={(e) => { setVId(e.target.value); setConfirmed(false); }}>
              {versions.map((v) => (
                <option key={v.version.id} value={v.version.id}>
                  {v.version.kind === 'supplement' ? 'Supplement' : 'PDF'} · {v.version.label} · {v.version.fileName || 'file name not shared'} ({v.version.sizeMb} MB)
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="share-project">Share with project</label>
            <select id="share-project" className="select" value={pId} onChange={(e) => { setPId(e.target.value); setConfirmed(false); }}>
              {containing.length === 0 && <option value="">No group project contains this paper</option>}
              {containing.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.visibility === 'group' ? 'whole group' : p.visibility === 'selected' ? 'selected members' : 'private'})
                </option>
              ))}
            </select>
          </div>
        </div>

        <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 4 }}>Why may this file be shared?</legend>
          <div className="rights-options" role="radiogroup" aria-label="Rights basis">
            {BASES.map((b) => (
              <label key={b.value}>
                <input
                  type="radio"
                  name="rights"
                  value={b.value}
                  checked={basis === b.value}
                  onChange={() => {
                    setBasis(b.value);
                    setLicence(b.licence);
                    setConfirmed(false);
                  }}
                />
                <span>
                  {b.label}
                  <span className="muted small" style={{ display: 'block' }}>
                    {b.hint}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid-2">
          <div className="field">
            <label htmlFor="share-licence">Licence or permission record</label>
            <input id="share-licence" className="input" value={licence} onChange={(e) => setLicence(e.target.value)} placeholder="e.g. CC BY 4.0" />
          </div>
          <div className="field">
            <label htmlFor="share-note">Note for members (optional)</label>
            <input id="share-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. camera-ready version" />
          </div>
        </div>

        <div className={`callout decision ${decision.share === 'file' ? 'callout-ok' : decision.share === 'link-only' || decision.share === 'needs-confirmation' ? 'callout-info' : 'callout-warn'}`} role="status" aria-live="polite" data-testid="share-decision">
          {decision.share === 'file' ? <CheckCircle2 size={16} aria-hidden /> : decision.share === 'link-only' || decision.share === 'needs-confirmation' ? <Link2 size={16} aria-hidden /> : <Ban size={16} aria-hidden />}
          <div>
            <strong>{decision.share === 'file' ? 'The file will be uploaded and shared' : decision.share === 'needs-confirmation' ? 'The file can be shared once you confirm' : decision.share === 'link-only' ? 'Only metadata and the source link will be shared' : 'Sharing is blocked'}</strong>
            <div>{decision.explanation}</div>
          </div>
        </div>
        {asksConfirmation && (
          <label className="check">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            <span>I confirm that passing this file on to the members of {project?.name ?? 'this project'} is permitted.</span>
          </label>
        )}

        <div className="grid-2">
          <div>
            <div className="row small" style={{ fontWeight: 600, marginBottom: 4 }}>
              <Users size={14} aria-hidden /> Visible to {audience.length} member{audience.length === 1 ? '' : 's'} of {project?.name ?? '—'}
            </div>
            <div className="row-wrap">
              {audience.map((m) => (
                <Pill key={m.id}>{memberName(snap, m.id)}</Pill>
              ))}
            </div>
            <p className="muted small" style={{ marginTop: 6 }}>
              Members can open it on demand or keep an offline copy, depending on their own sync settings. Narrower folder restrictions still apply.
            </p>
          </div>
          <div>
            <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>
              Group storage
            </div>
            <div className="progress" aria-hidden>
              <span style={{ width: `${Math.min(100, (after / q.limitMb) * 100)}%` }} />
            </div>
            <p className="small" style={{ marginTop: 4 }}>
              {(q.usedMb / 1024).toFixed(2)} GB used of {(q.limitMb / 1024).toFixed(0)} GB{q.reservedMb ? `, ${q.reservedMb} MB reserved for uploads in progress` : ''}. This file adds {decision.share === 'file' ? `${version?.sizeMb ?? 0} MB` : 'nothing'}.
            </p>
            {overQuota && decision.share === 'file' && <p className="small" style={{ color: 'var(--danger)' }}>Not enough space on the group server: the upload will wait and your file stays on this computer.</p>}
          </div>
        </div>

        {existing.length > 0 && (
          <div>
            <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>
              Current sharing of this paper
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Project</th>
                  <th>State</th>
                  <th>Basis</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {existing.map(({ v, g }) => (
                  <tr key={g.id}>
                    <td>
                      {v.kind === 'supplement' ? 'Supplement' : 'PDF'} {v.label}
                    </td>
                    <td>{projectName(snap, g.projectId)}</td>
                    <td>
                      <Pill tone={g.state === 'shared' ? 'ok' : g.state === 'link-only' ? 'accent' : 'muted'}>{g.state === 'shared' ? 'File shared' : g.state === 'link-only' ? 'Link only' : 'Withdrawn'}</Pill>
                    </td>
                    <td className="truncate">{g.licence}</td>
                    <td>
                      {g.state === 'shared' && (
                        <button type="button" className="btn btn-sm" onClick={() => void core.withdrawGrant(g.id)}>
                          Withdraw
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small" style={{ marginTop: 4 }}>
              Withdrawing stops further downloads. Copies members already downloaded cannot be recalled from their computers.
            </p>
          </div>
        )}
      </div>
    </Dialog>
  );
}
