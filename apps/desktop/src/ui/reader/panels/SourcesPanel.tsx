import { useState } from 'react';
import { Download, FileText, HardDrive, Share2 } from 'lucide-react';
import { SectionTitle } from '../../components/bits';
import type { ReadingStatus } from '@researchbase/domain/types';
import { ReadingHistory } from '../../components/ReadingHistory';
import { RESIDENCY_LABEL, ResidencyIcon, STATUS_LABEL, memberName, projectName, shortDate } from '../../format';
import { isOtherFile, SaveCopy } from '../../components/SaveCopy';
import { AddPdf } from '../../dialogs/AddPdf';
import { ShareFileDialog } from '../../dialogs/ShareFileDialog';
import { PaperDetails } from '../../dialogs/PaperDetails';
import { isRemote } from '../../../remote/remoteCore';
import { useReader } from '../context';

/** A group's paper: the files belong to the group, and nothing is added or shared from here. */
function GroupSources({ onOpenVersion }: { onOpenVersion: (versionId: string) => void }) {
  const r = useReader();
  const { name } = r.wv.group!;
  return (
    <div className="guide">
      <section className="panel-section" aria-labelledby="src-files">
        <SectionTitle id="src-files">Files read here</SectionTitle>
        <ul className="version-list">
          {r.wv.versions.map(({ version: v, fileAvailable }) => (
            <li key={v.id} className={v.id === r.versionId ? 'is-current' : ''}>
              <div className="row">
                <FileText size={14} aria-hidden />
                <span className="grow strong small">{v.label || v.fileName}</span>
                {v.id === r.versionId && <span className="pill pill-accent">Open</span>}
              </div>
              <div className="small muted">{v.fileName} · {v.pages} pages · {v.sizeMb.toFixed(1)} MB</div>
              {!fileAvailable && <div className="small muted">Cannot be opened now</div>}
              {v.id !== r.versionId && fileAvailable && <button type="button" className="btn btn-sm" onClick={() => onOpenVersion(v.id)}>Open this version</button>}
            </li>
          ))}
        </ul>
        <p className="small">These files are in the copy of “{name}” on this computer and are removed when your access ends. Then only what you wrote yourself is kept, in your library.</p>
        <p className="small muted">To share a note, choose the paper in the Library under “{name}” and open Notes and discussion.</p>
      </section>
      <section className="panel-section">
        <label className="field">Reading status
          <select className="select" value={r.reader.status} onChange={(e) => void r.core.setReadingStatus([r.wv.work.id], e.target.value as ReadingStatus)}>
            {(Object.keys(STATUS_LABEL) as ReadingStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s].label}</option>)}
          </select>
        </label>
        <ReadingHistory history={r.reader.history} />
      </section>
    </div>
  );
}

/** Files, versions, sharing state and where the paper lives (REQ-SHR, P1-13). */
export function SourcesPanel({ onOpenVersion, onKept }: { onOpenVersion: (versionId: string) => void; onKept?: (workId: string) => void }) {
  const r = useReader();
  const [share, setShare] = useState<string | null>(null);
  if (r.wv.group) return <GroupSources onOpenVersion={onOpenVersion} />;
  const transfers = r.snap.sync.transfers.filter((t) => r.wv.versions.some((v) => v.version.id === t.versionId));
  return (
    <div className="guide">
      <section className="panel-section" aria-labelledby="src-files">
        <SectionTitle id="src-files">Files and versions</SectionTitle>
        <ul className="version-list">
          {r.wv.versions.map(({ version: v, fileAvailable, grant, downloaded, localOnly }) => {
            const t = transfers.find((x) => x.versionId === v.id);
            return (
              <li key={v.id} className={v.id === r.versionId ? 'is-current' : ''}>
                <div className="row">
                  <FileText size={14} aria-hidden />
                  <span className="grow strong small">{v.label}</span>
                  {v.id === r.versionId && <span className="pill pill-accent">Open</span>}
                </div>
                <div className="small muted">
                  {v.kind === 'supplement' ? 'Further file · ' : ''}{v.fileName || 'file name not shared'} · {isOtherFile(v) && !v.pages ? '' : `${v.pages} pages · `}{v.sizeMb.toFixed(1)} MB · added {shortDate(v.addedAt)}
                </div>
                {v.got && <div className="small muted" style={{ overflowWrap: 'anywhere' }}>From <a href={v.got.url} rel="noreferrer">{v.got.url}</a>, under the licence {v.got.licence} as {v.got.by} says{v.got.version && `; ${v.got.version} version`}</div>}
                <div className="small">
                  {localOnly ? (
                    <span>
                      <HardDrive size={12} aria-hidden /> On this computer, not shared. This is the only copy; share it to make it available to your group.
                    </span>
                  ) : downloaded ? (
                    <span>
                      <HardDrive size={12} aria-hidden /> Stored on this computer
                    </span>
                  ) : fileAvailable ? (
                    <span className="muted">Available from the group server, not stored here</span>
                  ) : (
                    <span className="muted">No file you can open</span>
                  )}
                </div>
                {grant && (
                  <div className="small">
                    {grant.state === 'shared'
                      ? `File shared with ${projectName(r.snap, grant.projectId)} · ${grant.licence || grant.rightsBasis} · approved by ${memberName(r.snap, grant.approvedBy)}`
                      : grant.state === 'link-only'
                        ? `Link only in ${projectName(r.snap, grant.projectId)}: members see the record and fetch the file from the publisher themselves.`
                        : 'File sharing withdrawn.'}
                  </div>
                )}
                {t && (
                  <div className="small">
                    {t.state === 'running' ? `${t.direction === 'upload' ? 'Uploading' : 'Downloading'}… ${Math.round((t.doneMb / Math.max(0.01, t.totalMb)) * 100)}%` : t.state === 'failed' ? `${t.direction === 'upload' ? 'Upload' : 'Download'} interrupted at ${t.doneMb.toFixed(1)} MB: ${t.error ?? ''}` : t.state === 'paused' ? 'Paused (offline)' : t.direction === 'upload' ? (t.published ? 'Uploaded, verified and shared' : 'Uploaded and verified; shared at the next synchronization') : 'Done'}
                    <div className="progress" aria-hidden>
                      <span style={{ width: `${(t.doneMb / Math.max(0.01, t.totalMb)) * 100}%` }} />
                    </div>
                  </div>
                )}
                <div className="row-wrap" style={{ marginTop: 4 }}>
                  {isOtherFile(v) && <SaveCopy version={v} />}
                  {v.id !== r.versionId && fileAvailable && !(isOtherFile(v) && isRemote(r.core)) && (
                    <button type="button" className="btn btn-sm" onClick={() => onOpenVersion(v.id)}>
                      {v.kind === 'supplement' ? 'Open this file' : 'Open this version'}
                    </button>
                  )}
                  {!downloaded && fileAvailable && (!t || t.state === 'done') && (
                    <button type="button" className="btn btn-sm" onClick={() => void r.core.downloadVersion(v.id)} disabled={!r.snap.sync.online} title={r.snap.sync.online ? 'Keep a copy on this computer' : 'Offline: the download will be possible when you reconnect'}>
                      <Download size={13} aria-hidden /> Keep on this computer
                    </button>
                  )}
                  {t?.state === 'failed' && (
                    <button type="button" className="btn btn-sm" onClick={() => void r.core.retryTransfer(t.id)}>
                      {t.direction === 'upload' ? 'Resume upload' : 'Resume download'}
                    </button>
                  )}
                  {downloaded && !localOnly && r.wv.sync.residency !== 'offline' && (
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => void r.core.evictVersion(v.id)} title="Frees space; the file stays on the group server">
                      Free up space
                    </button>
                  )}
                  {v.kind === 'pdf' && r.wv.projectIds.some((pid) => r.core.can('grant-file', { kind: 'project', id: pid })) && (
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShare(v.id)}>
                      <Share2 size={13} aria-hidden /> Share file…
                    </button>
                  )}
                </div>
              </li>
            );
          })}
          {r.wv.versions.length === 0 && <li className="small muted">No file. This is a metadata-only record.</li>}
        </ul>
        <AddPdf workId={r.wv.work.id} onMerged={onKept} />
      </section>
      <section className="panel-section" aria-labelledby="src-where">
        <SectionTitle id="src-where">On this computer</SectionTitle>
        <div className="row small">
          <ResidencyIcon r={r.wv.sync.residency} />
          <strong>{RESIDENCY_LABEL[r.wv.sync.residency]}</strong>
        </div>
        <p className="small muted">{r.wv.sync.because}</p>
        {r.wv.sync.cappedByPolicy && <p className="small">A project policy limits how much of this paper is kept on devices.</p>}
      </section>
      <section className="panel-section" aria-labelledby="src-details">
        <SectionTitle id="src-details">Details</SectionTitle>
        <PaperDetails workId={r.wv.work.id} compact />
      </section>
      {share && <ShareFileDialog workId={r.wv.work.id} versionId={share} onClose={() => setShare(null)} />}
    </div>
  );
}
