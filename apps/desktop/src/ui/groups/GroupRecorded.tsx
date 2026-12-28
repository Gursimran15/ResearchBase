import { useState } from 'react';
import { auditText, type AuditEntry } from '@researchbase/domain/groupAudit';
import type { Id } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';

export type GroupRecordedCore = Pick<RemoteCore, 'groupAudit'>;

/**
 * What the group's server recorded (REQ-ACL-08): asked for only when the person wants to see it. Administrators may see
 * the whole group's; everyone else that of a project they see. The server decides what it tells.
 */
export function GroupRecorded({ core, workspaceId, memberId, whole, projects }: { core: GroupRecordedCore; workspaceId: Id; memberId: Id; whole: boolean; projects: readonly { id: Id; name: string }[] }) {
  const [of, setOf] = useState<Id>(whole ? '' : projects[0]?.id ?? '');
  const [said, setSaid] = useState<{ of: Id; entries: AuditEntry[]; next: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ask = async (older: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await core.groupAudit(workspaceId, of || null, older ? said!.next : null);
      setSaid({ of, entries: older ? [...said!.entries, ...r.entries] : r.entries, next: r.next });
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : 'That did not work.');
    }
    setBusy(false);
  };
  if (!whole && !projects.length) return null;
  const shown = said?.of === of ? said : null;
  return (
    <section aria-labelledby="ga-recorded">
      <h3 id="ga-recorded">What the server recorded</h3>
      <p className="small muted">Who joined and left, changed roles or what a project allows, and which files were shared, withdrawn and fetched. That a member fetched a file is recorded once a day; only that member and those who decide about the project’s files are told.</p>
      <div className="row-wrap">
        <select className="select" aria-label="Record of" value={of} disabled={busy} onChange={(e) => setOf(e.target.value)}>
          {whole && <option value="">The whole group</option>}
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void ask(false)}>{shown ? 'Ask again' : 'Show the record'}</button>
      </div>
      {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
      <p className="small" aria-live="polite">{busy ? 'Asking the group’s server…' : shown && !shown.entries.length ? (shown.next === null ? 'Nothing is recorded that you may see.' : 'Nothing that you may see in the newest part of the record. Older parts follow.') : ''}</p>
      {shown && shown.entries.length > 0 && (
        <ul aria-label="Recorded" className="small stack" style={{ listStyle: 'none', margin: 0, padding: 0, gap: 4 }}>
          {shown.entries.map((e) => <li key={e.seq}><time className="muted" dateTime={e.at}>{new Date(e.at).toLocaleString()}</time> {auditText(e, memberId)}</li>)}
        </ul>
      )}
      {shown && shown.next !== null && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void ask(true)}>Show older</button>}
    </section>
  );
}
