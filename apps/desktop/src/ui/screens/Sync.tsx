import { useMemo, useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { AlertTriangle, Cloud, CloudOff, FlaskConical, HardDrive, Lock, RefreshCw, RotateCcw, Trash2, Upload, Download } from 'lucide-react';
import type { ContentClass, Id, Residency, SyncRule, SyncScope } from '@researchbase/domain/types';
import { describeScope } from '@researchbase/domain/sync/scope';
import { saveTextFile } from '../dialogs/common';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { Empty, Pill, SectionTitle, Segmented } from '../components/bits';
import { RESIDENCY_DESCRIPTION, RESIDENCY_LABEL, ResidencyIcon, memberName, relTime } from '../format';
import '../wiki/wiki.css';

const CLASSES: { cls: ContentClass; label: string; note?: string }[] = [
  { cls: 'metadata', label: 'Metadata' },
  { cls: 'pdfs', label: 'PDFs' },
  { cls: 'supplements', label: 'Supplements' },
  { cls: 'notes', label: 'Notes' },
  { cls: 'annotations', label: 'Shared annotations', note: 'Private annotations never leave this computer.' },
  { cls: 'wiki', label: 'Wiki pages' },
  { cls: 'ideas', label: 'Ideas and open problems' },
  { cls: 'ai', label: 'AI conversations', note: 'Private by default.' },
  { cls: 'progress', label: 'Reading progress', note: 'Private by default.' },
];

// Strongest first (D-47); the paper's own setting is "inherit" when it has no rule.
const RESIDENCIES: { value: Residency | 'excluded'; label: string }[] = [
  { value: 'offline', label: RESIDENCY_LABEL.offline },
  { value: 'on-demand', label: RESIDENCY_LABEL['on-demand'] },
  { value: 'online-only', label: RESIDENCY_LABEL['online-only'] },
  { value: 'metadata', label: RESIDENCY_LABEL.metadata },
  { value: 'excluded', label: 'Excluded' },
];

type ScopeKind = SyncScope['kind'];

export function SyncScreen() {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const group = snap.workspaces.find((w) => w.kind === 'group');
  const groupProjects = snap.projects.filter((p) => p.workspaceId === group?.id);
  const groupCollections = snap.collections.filter((c) => groupProjects.some((p) => p.id === c.projectId));
  const groupWorks = snap.works.filter((w) => w.work.workspaceId === group?.id);
  const locked = snap.sync.locked.workspaceIds.length > 0 || snap.sync.locked.projectIds.length > 0;

  const scopeLabel = (r: SyncRule) => {
    const s = r.scope;
    return describeScope(s, {
      project: s.kind === 'project' ? (snap.projects.find((p) => p.id === s.projectId)?.name ?? 'unavailable') : undefined,
      collection: s.kind === 'collection' ? (snap.collections.find((c) => c.id === s.collectionId)?.name ?? 'unavailable') : undefined,
      paper: s.kind === 'paper' ? (snap.works.find((w) => w.work.id === s.workId)?.work.title.slice(0, 50) ?? 'unavailable') : undefined,
      workspace: group?.name,
    });
  };

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Sync and storage</h1>
          <div className="subtitle">Who may read content is decided by the group; what this computer keeps is your choice. Personal workspace: this computer only, never synchronized.{group ? ` ${group.name}: group server (the one authority for this workspace).` : ''}</div>
        </div>
        <span className="spacer" />
        {__RB_DEMO__ && (
          <button type="button" className="btn" onClick={() => void core.setOnline(!snap.sync.online)}>
            {snap.sync.online ? <CloudOff size={14} aria-hidden /> : <Cloud size={14} aria-hidden />}
            {snap.sync.online ? 'Go offline (simulated)' : 'Go online (simulated)'}
          </button>
        )}
        <WhyNot when={locked && !group} id="why-sync-69">{'Your access to a shared project ended; see below.'}</WhyNot>
        <button type="button" className="btn btn-primary" onClick={() => void core.syncNow()} aria-describedby={(locked && !group) ? 'why-sync-69' : undefined} disabled={locked && !group}>
          <RefreshCw size={14} aria-hidden /> Synchronize now
        </button>
      </div>
      <div className="page-body">
        {locked && <AccessEnded />}

        <div className="sync-grid">
          <section className="block" aria-labelledby="sync-status">
            <div className="block-header">
              <h3 id="sync-status">Status</h3>
            </div>
            <div className="block-body">
              <dl className="dl">
                <dt>Network</dt>
                <dd>{snap.sync.online ? <Pill tone="ok" icon={<Cloud size={11} aria-hidden />}>Online</Pill> : <Pill tone="warn" icon={<CloudOff size={11} aria-hidden />}>Offline · everything local keeps working</Pill>}</dd>
                <dt>Group server</dt>
                <dd>{!group ? 'Not connected' : snap.sync.serverReachable ? 'Reachable (simulated)' : 'Unreachable · changes are queued'}</dd>
                <dt>Last successful sync</dt>
                <dd>{relTime(snap.sync.lastSuccess)}</dd>
                <dt>Schedule</dt>
                <dd>
                  <div className="row-wrap">
                    <Segmented
                      label="Synchronization schedule"
                      value={snap.sync.settings.frequency}
                      onChange={(f) => void core.setSyncFrequency(f)}
                      options={[
                        { value: 'automatic', label: 'Automatic' },
                        { value: 'scheduled', label: 'Every…' },
                        { value: 'manual', label: 'Manual' },
                      ]}
                    />
                    {snap.sync.settings.frequency === 'scheduled' && (
                      <select className="select" aria-label="Interval" value={snap.sync.settings.intervalMinutes} onChange={(e) => void core.setSyncFrequency('scheduled', Number(e.target.value))}>
                        {[5, 15, 30, 60].map((m) => (
                          <option key={m} value={m}>
                            {m} minutes
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </dd>
              </dl>
              <div className="hr" />
              <SectionTitle>Queued changes ({snap.sync.outbox.length})</SectionTitle>
              {snap.sync.outbox.length === 0 ? (
                <p className="muted small">Nothing waiting to be sent.</p>
              ) : (
                <ul className="small" style={{ margin: 0, paddingLeft: 18 }} aria-label="Queued changes">
                  {snap.sync.outbox.map((o) => (
                    <li key={o.opId}>
                      {o.summary} <span className="muted">· {relTime(o.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <section className="block" aria-labelledby="sync-storage">
            <div className="block-header">
              <h3 id="sync-storage">Storage</h3>
            </div>
            <div className="block-body stack">
              <div>
                <div className="row small">
                  <HardDrive size={13} aria-hidden /> This computer: {snap.sync.deviceFreeMb.toLocaleString()} MB free (simulated)
                </div>
              </div>
              <div>
                <div className="row small" style={{ marginBottom: 4 }}>
                  <Cloud size={13} aria-hidden /> Group server: {snap.sync.quota.usedMb.toLocaleString()} MB used
                  {snap.sync.quota.reservedMb > 0 && `, ${snap.sync.quota.reservedMb} MB reserved for uploads`} of {snap.sync.quota.limitMb.toLocaleString()} MB
                </div>
                <div className="quota-bar" role="img" aria-label={`Server storage ${Math.round((snap.sync.quota.usedMb / snap.sync.quota.limitMb) * 100)} percent used`}>
                  <span className="used" style={{ width: `${(snap.sync.quota.usedMb / snap.sync.quota.limitMb) * 100}%` }} />
                  <span className="reserved" style={{ width: `${(snap.sync.quota.reservedMb / snap.sync.quota.limitMb) * 100}%` }} />
                </div>
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                Space is reserved before an upload starts and released if it fails. When the limit is reached, uploads pause with a message; your files and changes stay on this computer and are sent when space is available. No paid service is enabled without the owner’s explicit action.
              </p>
            </div>
          </section>
        </div>

        <section className="block" aria-labelledby="sync-rules" style={{ marginBottom: 16 }}>
          <div className="block-header">
            <h3 id="sync-rules">What this computer keeps</h3>
          </div>
          <div className="block-body">
            {!group ? (
              <p className="muted small">No group workspace on this device. Your personal workspace is always stored here.</p>
            ) : (
              <>
                <table className="table" aria-label="Synchronization rules">
                  <thead>
                    <tr>
                      <th>Scope</th>
                      <th>Keep</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {snap.sync.settings.rules.map((r) => (
                      <tr key={r.id}>
                        <td>{scopeLabel(r)}</td>
                        <td>
                          {r.residency === 'excluded' ? (
                            <Pill tone="muted">Excluded</Pill>
                          ) : (
                            <span className="row">
                              <ResidencyIcon r={r.residency} /> {RESIDENCY_LABEL[r.residency]}
                            </span>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <button type="button" className="icon-btn" aria-label={`Remove rule ${scopeLabel(r)}`} onClick={() => void core.removeSyncRule(r.id)}>
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    ))}
                    {snap.sync.settings.rules.length === 0 && (
                      <tr>
                        <td colSpan={3} className="muted">
                          No rules: nothing from the group is kept on this computer.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                <RuleBuilder projects={groupProjects} collections={groupCollections} works={groupWorks.map((w) => ({ id: w.work.id, title: w.work.title }))} workspaceId={group.id} workspaceName={group.name} />
                <details className="small" style={{ marginTop: 8 }}>
                  <summary style={{ cursor: 'pointer' }}>How rules combine</summary>
                  <ol className="steps">
                    <li>Only papers you may read count. Access comes from the project; a rule never grants access.</li>
                    <li>On each project and folder path, the most specific rule wins: paper, then nearest folder, then project, workspace, all.</li>
                    <li>When a paper is in several projects, the strongest setting of any path applies.</li>
                    <li>A rule for one paper overrides the folder and project rules for that paper.</li>
                    <li>A project’s online-only policy always wins: such files open on demand and are never kept.</li>
                    <li>Narrowing a rule removes only clean cached files. Server copies and unsent work are never deleted.</li>
                  </ol>
                </details>
              </>
            )}
          </div>
        </section>

        {group && <EffectiveTable />}

        <section className="block" aria-labelledby="sync-classes" style={{ marginBottom: 16 }}>
          <div className="block-header">
            <h3 id="sync-classes">Content to synchronize</h3>
          </div>
          <div className="block-body">
            <div className="grid-3">
              {CLASSES.map((c) => (
                <label key={c.cls} className="check">
                  <input type="checkbox" checked={snap.sync.settings.contentClasses[c.cls]} onChange={(e) => void core.setContentClass(c.cls, e.target.checked)} />
                  <span>
                    {c.label}
                    {c.note && <span className="muted small"> · {c.note}</span>}
                  </span>
                </label>
              ))}
            </div>
          </div>
        </section>

        <Transfers />
        {/* A locked device holds no shared text, so no conflict is shown (R1-01). */}
        {!locked && <Conflicts />}
        <Deleted />

        <section className="block sim-box" aria-labelledby="sim-controls">
          <div className="block-header">
            <FlaskConical size={14} aria-hidden />
            <h3 id="sim-controls">Simulation controls</h3>
            <span className="muted small">Prototype only: stand in for other people and network failures.</span>
          </div>
          <div className="block-body stack">
            <div className="row-wrap">
              <button type="button" className="btn btn-sm" onClick={() => void core.simulateRemoteEdit()}>
                Simulate a remote edit by another member
              </button>
              <span className="small muted">Another member edits a shared wiki page on their device (the one you edited offline, if any).</span>
            </div>
            <div className="row-wrap">
              <button type="button" className="btn btn-sm" onClick={() => void core.simulateLostAck()}>
                Replay last operation (lost acknowledgement)
              </button>
              <span className="small muted">Resends the last accepted change with the same operation id; the server must not apply it twice.</span>
            </div>
            <div className="row-wrap">
              <button type="button" className="btn btn-sm" onClick={() => void core.simulateTransferInterruption()}>
                Simulate transfer interruption
              </button>
              <span className="small muted">Breaks the running upload or download part-way; Retry resumes.</span>
            </div>
            <div>
              <strong className="small">Try the offline conflict</strong>
              <ol className="steps">
                <li>Go offline (top of this page or the banner).</li>
                <li>
                  Edit the shared page{' '}
                  <button
                    type="button"
                    className="wikilink"
                    onClick={() => {
                      const p = snap.wikiPages.find((x) => x.title === 'Cache admission control');
                      if (p) nav.open({ kind: 'wiki', pageId: p.id });
                    }}
                  >
                    Cache admission control
                  </button>{' '}
                  and save.
                </li>
                <li>Simulate a remote edit by another member.</li>
                <li>Go online: the change is pushed and the server reports a conflict.</li>
                <li>Resolve it below. Nothing is merged or discarded without your choice.</li>
              </ol>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

function RuleBuilder({ projects, collections, works, workspaceId, workspaceName }: { projects: { id: Id; name: string }[]; collections: { id: Id; name: string; projectId: Id }[]; works: { id: Id; title: string }[]; workspaceId: Id; workspaceName: string }) {
  const core = useCore();
  const [kind, setKind] = useState<ScopeKind>('paper');
  const [target, setTarget] = useState('');
  const [desc, setDesc] = useState(true);
  const [residency, setResidency] = useState<Residency | 'excluded'>('offline');
  const options = kind === 'paper' ? works.map((w) => ({ id: w.id, label: w.title })) : kind === 'collection' ? collections.map((c) => ({ id: c.id, label: `${projects.find((p) => p.id === c.projectId)?.name ?? ''} › ${c.name}` })) : kind === 'project' ? projects.map((p) => ({ id: p.id, label: p.name })) : [];
  const chosen = target && options.some((o) => o.id === target) ? target : (options[0]?.id ?? '');
  const add = () => {
    let scope: SyncScope;
    if (kind === 'all') scope = { kind: 'all' };
    else if (kind === 'workspace') scope = { kind: 'workspace', workspaceId };
    else if (kind === 'project') scope = { kind: 'project', projectId: chosen };
    else if (kind === 'collection') scope = { kind: 'collection', collectionId: chosen, includeDescendants: desc };
    else scope = { kind: 'paper', workId: chosen };
    if (kind !== 'all' && kind !== 'workspace' && !chosen) return;
    void core.addSyncRule({ scope, residency });
  };
  return (
    <div className="row-wrap" style={{ marginTop: 10 }} role="group" aria-label="Add a rule">
      <strong className="small">Add rule</strong>
      <select className="select" aria-label="Rule scope" value={kind} onChange={(e) => setKind(e.target.value as ScopeKind)}>
        <option value="paper">One paper</option>
        <option value="collection">A folder</option>
        <option value="project">A project</option>
        <option value="workspace">Workspace {workspaceName}</option>
        <option value="all">All workspaces you can access</option>
      </select>
      {options.length > 0 && (
        <select className="select" style={{ maxWidth: 340 }} aria-label="Rule target" value={chosen} onChange={(e) => setTarget(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      {kind === 'collection' && (
        <label className="check small">
          <input type="checkbox" checked={desc} onChange={(e) => setDesc(e.target.checked)} /> include subfolders (new ones too)
        </label>
      )}
      <select className="select" aria-label="Keep on this computer" value={residency} onChange={(e) => setResidency(e.target.value as Residency | 'excluded')}>
        {RESIDENCIES.map((r) => (
          <option key={r.value} value={r.value}>
            {r.label}
          </option>
        ))}
      </select>
      <button type="button" className="btn btn-sm btn-primary" onClick={add}>
        Add rule
      </button>
      <span className="small muted" data-testid="residency-description">
        {residency === 'excluded' ? 'Nothing of this scope is kept here, unless another rule selects it' : RESIDENCY_DESCRIPTION[residency]}
      </span>
    </div>
  );
}

function EffectiveTable() {
  const snap = useSnap();
  const core = useCore();
  const [filter, setFilter] = useState('');
  const group = snap.workspaces.find((w) => w.kind === 'group');
  const rows = useMemo(
    () => snap.works.filter((w) => w.work.workspaceId === group?.id).filter((w) => !filter || w.work.title.toLowerCase().includes(filter.toLowerCase()) || w.sync.residency === filter),
    [snap.works, group?.id, filter],
  );
  return (
    <section className="block" aria-labelledby="sync-effective" style={{ marginBottom: 16 }}>
      <div className="block-header">
        <h3 id="sync-effective">Effective setting per paper</h3>
        <span className="spacer" />
        <input className="input input-search" placeholder="Filter papers" aria-label="Filter papers" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="table-wrap" style={{ maxHeight: 360 }}>
        <table className="table" aria-label="Effective synchronization">
          <thead>
            <tr>
              <th>Paper</th>
              <th>Kept as</th>
              <th>Because</th>
              <th>File here</th>
              <th>Size</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((w) => {
              const pdf = [...w.versions].reverse().find((v) => v.version.kind === 'pdf');
              return (
                <tr key={w.work.id}>
                  <td className="title-cell">{w.work.title}</td>
                  <td>
                    <span className="row">
                      <ResidencyIcon r={w.sync.residency} /> {RESIDENCY_LABEL[w.sync.residency]}
                    </span>
                  </td>
                  <td className="title-cell small" data-testid={`because-${w.work.id}`}>
                    {w.sync.because}
                    {w.sync.cappedByPolicy && (
                      <>
                        {' '}
                        <Pill tone="warn">online-only policy</Pill>
                      </>
                    )}
                  </td>
                  <td>{!pdf ? '—' : !pdf.fileAvailable ? <Pill tone="muted">not shared</Pill> : pdf.downloaded ? <Pill tone="ok">yes</Pill> : 'no'}</td>
                  <td>{pdf ? `${pdf.version.sizeMb} MB` : '—'}</td>
                  <td>
                    {pdf?.fileAvailable &&
                      (pdf.downloaded ? (
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => void core.evictVersion(pdf.version.id)}>
                          Remove local copy
                        </button>
                      ) : (
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => void core.downloadVersion(pdf.version.id)}>
                          Download
                        </button>
                      ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Transfers() {
  const snap = useSnap();
  const core = useCore();
  const list = [...snap.sync.transfers].reverse().slice(0, 12);
  return (
    <section className="block" aria-labelledby="sync-transfers" style={{ marginBottom: 16 }}>
      <div className="block-header">
        <h3 id="sync-transfers">Transfers</h3>
        <span className="muted small">A shared file is published only after the whole file has arrived and its SHA-256 matches.</span>
      </div>
      <div className="block-body">
        {list.length === 0 ? (
          <p className="muted small">No transfers. Sharing a file or keeping papers offline starts one.</p>
        ) : (
          list.map((t) => (
            <div key={t.id} className="stack" style={{ gap: 3, marginBottom: 10 }}>
              <div className="row small">
                {t.direction === 'upload' ? <Upload size={13} aria-hidden /> : <Download size={13} aria-hidden />}
                <span className="grow truncate">{t.label}</span>
                <span className="muted">
                  {t.doneMb.toFixed(1)} / {t.totalMb} MB
                </span>
                <Pill tone={t.state === 'done' ? 'ok' : t.state === 'failed' ? 'danger' : t.state === 'paused' ? 'warn' : 'accent'}>{t.state === 'done' ? (t.direction === 'upload' ? (t.published ? 'verified and published' : 'verified, not yet published') : 'stored') : t.state}</Pill>
                {(t.state === 'failed' || t.state === 'paused') && (
                  <button type="button" className="btn btn-sm" onClick={() => void core.retryTransfer(t.id)}>
                    <RotateCcw size={12} aria-hidden /> Retry
                  </button>
                )}
              </div>
              <div className="progress" role="progressbar" aria-label={t.label} aria-valuenow={Math.round((t.doneMb / t.totalMb) * 100)} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${(t.doneMb / t.totalMb) * 100}%` }} />
              </div>
              {t.error && <div className="small" style={{ color: 'var(--danger)' }}>{t.error}</div>}
            </div>
          ))
        )}
      </div>
    </section>
  );
}

function Conflicts() {
  const snap = useSnap();
  const core = useCore();
  return (
    <section className="block" aria-labelledby="sync-conflicts" style={{ marginBottom: 16 }}>
      <div className="block-header">
        <AlertTriangle size={14} aria-hidden style={{ color: snap.sync.conflicts.length ? 'var(--warn)' : undefined }} />
        <h3 id="sync-conflicts">Conflicts ({snap.sync.conflicts.length})</h3>
        <span className="muted small">Both versions are kept until you choose. Nothing is resolved automatically.</span>
      </div>
      <div className="block-body stack">
        {snap.sync.conflicts.length === 0 && <p className="muted small">No conflicts.</p>}
        {snap.sync.conflicts.map((c) => (
          <article key={c.id} className="stack" aria-label={`Conflict on ${c.title}`} data-testid="conflict">
            <div className="row">
              <strong>{c.title}</strong>
              <Pill tone="warn">{c.kind === 'concurrent-edit' ? 'Edited on two devices' : 'Edited after it was deleted'}</Pill>
              <span className="muted small">
                Other change by {memberName(snap, c.theirAuthorId)} · detected {relTime(c.detectedAt)}
              </span>
            </div>
            <div className="diff">
              <div>
                <div className="small muted">Your offline version</div>
                {/* Focusable: a long version scrolls in its box, and a keyboard must be able to scroll it. */}
                <pre tabIndex={0}>{c.mine}</pre>
              </div>
              <div>
                <div className="small muted">{c.kind === 'edit-after-delete' ? 'Server: deleted (last text shown)' : 'Version on the server'}</div>
                <pre tabIndex={0}>{c.theirs}</pre>
              </div>
            </div>
            {c.base && (
              <details className="small">
                <summary style={{ cursor: 'pointer' }}>Common starting version</summary>
                <pre className="code" tabIndex={0}>{c.base}</pre>
              </details>
            )}
            <div className="row">
              <button type="button" className="btn btn-sm" onClick={() => void core.resolveConflict(c.id, 'mine')}>
                Keep mine
              </button>
              <button type="button" className="btn btn-sm" onClick={() => void core.resolveConflict(c.id, 'theirs')}>
                Keep theirs
              </button>
              <button type="button" className="btn btn-sm btn-primary" title="Keeps the server text and appends your offline text as a marked conflict copy" onClick={() => void core.resolveConflict(c.id, 'both')}>
                Keep both
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function Deleted() {
  const snap = useSnap();
  const core = useCore();
  return (
    <section className="block" aria-labelledby="sync-deleted" style={{ marginBottom: 16 }}>
      <div className="block-header">
        <h3 id="sync-deleted">Deleted items ({snap.sync.deleted.length})</h3>
        <span className="muted small">Deleting a shared page hides it; its content stays recoverable.</span>
      </div>
      <div className="block-body">
        {snap.sync.deleted.length === 0 ? (
          <p className="muted small">Nothing deleted.</p>
        ) : (
          snap.sync.deleted.map((d) => (
            <div key={d.id} className="row small" style={{ marginBottom: 4 }}>
              <span className="grow">
                {d.title} <span className="muted">· deleted by {memberName(snap, d.deletedBy)}</span>
              </span>
              <button type="button" className="btn btn-sm" onClick={() => void core.restoreDeleted(d.id)}>
                Restore
              </button>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

function AccessEnded() {
  const nav = useNav();
  const snap = useSnap();
  const mine = snap.sync.quarantined.filter((o) => (o as { by?: Id }).by === snap.me.id || (o as { by?: Id }).by === undefined);
  const exportOwn = () => {
    const parts = mine.map((o) => {
      const p = o.payload as { body?: unknown };
      const body = typeof p?.body === 'string' ? p.body : '';
      return `# ${o.summary}\n${o.createdAt}\n\n${body}`.trim();
    });
    saveTextFile('my-unsent-contributions.txt', `Your own unsent contributions (plain text)\n\n${parts.join('\n\n---\n\n')}\n`);
  };
  return (
    <section className="callout callout-danger" style={{ marginBottom: 16, flexDirection: 'column' }} aria-labelledby="access-ended" data-testid="access-ended">
      <div className="row">
        <Lock size={16} aria-hidden />
        <h2 id="access-ended">Group access ended on this device</h2>
      </div>
      <p style={{ margin: 0 }}>{snap.sync.locked.message}</p>
      <div className="grid-2">
        <div>
          <strong className="small">Locked and removed from this computer</strong>
          <ul className="small" style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            <li>Shared papers, files and their offline copies</li>
            <li>Search index entries, thumbnails and graph cache for shared content</li>
            <li>AI drafts, reading state and private notes on shared papers</li>
            <li>Open tabs on shared items</li>
          </ul>
        </div>
        <div>
          <strong className="small">Kept</strong>
          <ul className="small" style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            <li>Your personal workspace, untouched</li>
            <li>Your own unsent text, quarantined: never sent, exportable below</li>
          </ul>
        </div>
      </div>
      <div>
        <strong className="small">Quarantined changes ({snap.sync.quarantined.length})</strong>
        {snap.sync.quarantined.length === 0 ? (
          <p className="small muted" style={{ margin: 0 }}>None.</p>
        ) : (
          <ul className="small" style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {snap.sync.quarantined.map((o) => (
              <li key={o.opId}>{o.summary}</li>
            ))}
          </ul>
        )}
        <button type="button" className="btn btn-sm" style={{ marginTop: 6 }} disabled={mine.length === 0} onClick={exportOwn}>
          Export my own text
        </button>
      </div>
      <p className="small" style={{ margin: 0 }}>
        Copies already exported or backed up elsewhere cannot be recalled. A timeout or an expired sign-in never causes this lock; only a confirmed removal does.
      </p>
      {snap.sync.locked.workspaceIds.length > 0 && snap.works.length === 0 && <Empty title="No shared content on this device" actions={<button type="button" className="btn" onClick={() => nav.goArea('help', { topic: 'group' })}>How sharing works</button>} />}
    </section>
  );
}
