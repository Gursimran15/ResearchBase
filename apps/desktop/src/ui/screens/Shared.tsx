import { useMemo } from 'react';
import { BookOpen, Download, FileText, HardDrive, Info, Lock, MessageSquare, ShieldAlert } from 'lucide-react';
import { namesOf } from '@researchbase/domain/biblio/fields';
import type { CoreSnapshot, WorkView } from '@researchbase/domain/client';
import type { Id, Project, Residency } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { Avatar, Empty, Pill, SectionTitle } from '../components/bits';
import { CATEGORY_LABEL, RESIDENCY_LABEL, ResidencyIcon, authorsShort, memberInitials, memberName, plural, relTime, yearLabel } from '../format';
import { collectionTree, personalWsId } from '../dialogs/common';
import '../dialogs/dialogs.css';

/**
 * Shared with me: group content as this member and device see it, grouped by
 * project and folder, with who shared each item, whether its file is shared,
 * and where it lives on this computer (REQ-SHR-01..08, REQ-SYN-*).
 */
export function SharedScreen() {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const personal = personalWsId(snap);
  const locked = snap.sync.locked.workspaceIds.length > 0;
  const projects = snap.projects.filter((p) => p.workspaceId !== personal);

  const annotations = useMemo(
    () => snap.annotations.filter((a) => a.audience.kind === 'project' && a.authorId !== snap.me.id).sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1)).slice(0, 8),
    [snap.annotations, snap.me.id],
  );
  const wiki = useMemo(
    () => snap.wikiPages.filter((p) => p.workspaceId !== personal && p.updatedBy !== snap.me.id).sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : -1)).slice(0, 8),
    [snap.wikiPages, snap.me.id, personal],
  );

  if (locked) return <LockedView snap={snap} />;

  const projectRule = (projectId: Id) => snap.sync.settings.rules.find((r) => r.scope.kind === 'project' && r.scope.projectId === projectId);
  const setProjectResidency = async (p: Project, residency: Residency) => {
    const existing = projectRule(p.id);
    if (existing) await core.removeSyncRule(existing.id);
    await core.addSyncRule({ scope: { kind: 'project', projectId: p.id }, residency });
  };

  return (
    <div className="page">
      <div className="page-header">
        <h1>Shared with me</h1>
        <span className="muted small">
          {plural(projects.length, 'shared project')} · {plural(snap.works.filter((w) => w.work.workspaceId !== personal).length, 'paper')}
        </span>
      </div>
      <div className="page-body" style={{ maxWidth: 1240 }}>
        <div className="callout callout-info small" style={{ marginBottom: 16 }}>
          <Info size={14} aria-hidden />
          <span>
            You see only projects and folders you have access to. A shared paper has its bibliographic details for everyone in the project; its <strong>file</strong> is shared only when a member recorded that it may be. Files open on demand or are kept on this computer, depending on your sync choices; nothing is stored here until you open or keep it. Your own highlights and notes stay private unless you share them.
          </span>
        </div>

        {projects.length === 0 && (
          <Empty title="Nothing shared with you yet" icon={<Lock size={26} />} actions={<button type="button" className="btn" onClick={() => nav.goArea('help', { topic: 'group' })}>How sharing works</button>}>
            When a group member adds you to a project, its papers and pages appear here.
          </Empty>
        )}

        {projects.map((p) => {
          const works = snap.works.filter((w) => w.projectIds.includes(p.id));
          const tree = collectionTree(snap, p.id);
          const inFolder = new Set(works.filter((w) => w.collectionIds.some((c) => tree.some((t) => t.c.id === c))).map((w) => w.work.id));
          const loose = works.filter((w) => !inFolder.has(w.work.id));
          const rule = projectRule(p.id);
          const mode = rule?.residency === 'offline' || rule?.residency === 'metadata' || rule?.residency === 'online-only' ? rule.residency : 'default';
          return (
            <section key={p.id} className="block shared-project" aria-labelledby={`sp-${p.id}`}>
              <SectionTitle
                id={`sp-${p.id}`}
                actions={
                  <div className="row-wrap">
                    <label htmlFor={`sync-${p.id}`} className="small muted">
                      On this computer
                    </label>
                    <select
                      id={`sync-${p.id}`}
                      className="select"
                      style={{ height: 26 }}
                      value={mode}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === 'default') {
                          if (rule) void core.removeSyncRule(rule.id);
                        } else void setProjectResidency(p, v as Residency);
                      }}
                    >
                      <option value="default">Default (files on demand)</option>
                      <option value="offline" disabled={p.onlineOnly}>
                        Always available offline{p.onlineOnly ? ' (not allowed: online only)' : ''}
                      </option>
                      <option value="online-only">Online only (documents not kept)</option>
                      <option value="metadata">Metadata only, no files</option>
                    </select>
                    <button type="button" className="btn btn-sm" onClick={() => nav.open({ kind: 'project', projectId: p.id })}>
                      Open project
                    </button>
                  </div>
                }
              >
                <span className="row">
                  <span className="avatar" style={{ width: 10, height: 10, background: p.color }} aria-hidden />
                  {p.name}
                  <Pill tone="muted">{p.visibility === 'group' ? 'Whole group' : p.visibility === 'selected' ? 'Selected members' : 'Private'}</Pill>
                  {p.onlineOnly && <Pill tone="warn" title="The project owner does not allow offline copies">Online only</Pill>}
                  {p.aiPolicy === 'disabled' && <Pill tone="muted">AI off</Pill>}
                </span>
              </SectionTitle>
              <p className="small muted" style={{ margin: '0 0 6px' }}>
                Owner {memberName(snap, p.ownerId)} · {plural(works.length, 'paper')}
              </p>
              {works.length === 0 ? (
                <p className="muted small">No papers in this project yet.</p>
              ) : (
                <table className="table" aria-label={`Papers in ${p.name}`}>
                  <thead>
                    <tr>
                      <th>Paper</th>
                      <th>Shared by</th>
                      <th>File</th>
                      <th>On this computer</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {tree.map(({ c, depth }) => {
                      const ws = works.filter((w) => w.collectionIds.includes(c.id));
                      if (ws.length === 0) return null;
                      return [
                        <tr key={`h-${c.id}`}>
                          <td colSpan={5} className="shared-folder" style={{ paddingLeft: 8 + depth * 14 }}>
                            {c.restrictedTo ? <Lock size={11} aria-label="Restricted folder" /> : null} {c.name}
                            {c.restrictedTo ? <span className="muted"> · visible to {c.restrictedTo.map((m) => memberName(snap, m)).join(', ')}</span> : null}
                          </td>
                        </tr>,
                        ...ws.map((w) => <SharedRow key={`${c.id}-${w.work.id}`} snap={snap} w={w} p={p} />),
                      ];
                    })}
                    {loose.length > 0 && tree.length > 0 && (
                      <tr>
                        <td colSpan={5} className="shared-folder">
                          Not in a folder
                        </td>
                      </tr>
                    )}
                    {loose.map((w) => (
                      <SharedRow key={`loose-${w.work.id}`} snap={snap} w={w} p={p} />
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          );
        })}

        <div className="grid-2">
          <section className="block" aria-labelledby="sh-ann">
            <SectionTitle id="sh-ann">Shared highlights and comments from others</SectionTitle>
            {annotations.length === 0 ? (
              <p className="muted small">None yet.</p>
            ) : (
              annotations.map((a) => (
                <div key={a.id} className="home-row">
                  <Avatar initials={memberInitials(snap, a.authorId)} title={memberName(snap, a.authorId)} />
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="small">
                      <strong>{memberName(snap, a.authorId)}</strong> · {CATEGORY_LABEL[a.category]} · {relTime(a.createdAt)}
                    </div>
                    <div className="truncate">{a.body || ('quote' in a.anchor ? `“${a.anchor.quote}”` : 'Figure region')}</div>
                    <div className="small muted truncate">{snap.works.find((w) => w.work.id === a.workId)?.work.title}</div>
                  </div>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => nav.openPaper(a.workId, 'pieceId' in a.anchor ? a.anchor.pieceId : undefined)}>
                    <MessageSquare size={12} aria-hidden /> Open
                  </button>
                </div>
              ))
            )}
          </section>
          <section className="block" aria-labelledby="sh-wiki">
            <SectionTitle id="sh-wiki">Wiki pages updated by others</SectionTitle>
            {wiki.length === 0 ? (
              <p className="muted small">None yet.</p>
            ) : (
              wiki.map((pg) => (
                <div key={pg.id} className="home-row">
                  <FileText size={14} aria-hidden />
                  <div className="grow" style={{ minWidth: 0 }}>
                    <button type="button" className="linklike title" onClick={() => nav.open({ kind: 'wiki', pageId: pg.id })}>
                      {pg.title}
                    </button>
                    <div className="small muted">
                      {memberName(snap, pg.updatedBy)} · {relTime(pg.updatedAt)}
                    </div>
                  </div>
                </div>
              ))
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function SharedRow({ snap, w, p }: { snap: CoreSnapshot; w: WorkView; p: Project }) {
  const core = useCore();
  const nav = useNav();
  const file = w.versions.find((v) => v.fileAvailable);
  const downloaded = w.versions.some((v) => v.downloaded);
  const paperRule = snap.sync.settings.rules.find((r) => r.scope.kind === 'paper' && r.scope.workId === w.work.id);
  const keptOffline = paperRule?.residency === 'offline';
  return (
    <tr>
      <td className="title-cell" style={{ maxWidth: 420 }}>
        <span style={{ fontWeight: 500 }}>{w.work.title}</span>
        <div className="small muted">
          {authorsShort(namesOf(w.work))} · {yearLabel(w.work.year)}
        </div>
      </td>
      <td className="small">
        {memberName(snap, w.work.addedBy)}
        <div className="muted">{relTime(w.work.addedAt)}</div>
      </td>
      <td className="small">
        {file ? (
          <Pill tone="ok" title={file.grant ? `${file.grant.licence}` : undefined}>
            File shared
          </Pill>
        ) : (
          <Pill tone="muted" title="No member recorded that the file may be shared. Use your own access via the source link.">
            Link only
          </Pill>
        )}
      </td>
      <td className="small" title={w.sync.because}>
        <span className="row" style={{ gap: 4 }}>
          {downloaded ? <HardDrive size={13} aria-hidden /> : <ResidencyIcon r={w.sync.residency} />}
          {downloaded ? 'Downloaded' : RESIDENCY_LABEL[w.sync.residency]}
        </span>
        <div className="muted truncate" style={{ maxWidth: 220 }}>
          {w.sync.because}
        </div>
      </td>
      <td>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-sm" onClick={() => nav.openPaper(w.work.id, w.reader?.lastPiece ?? undefined)} aria-label={`Open ${w.work.title}`}>
            <BookOpen size={12} aria-hidden /> Open
          </button>
          {file && !p.onlineOnly && (
            <button
              type="button"
              className="btn btn-sm"
              aria-pressed={keptOffline}
              aria-label={`${keptOffline ? 'Kept offline' : 'Keep offline'}: ${w.work.title}`}
              onClick={() => {
                if (keptOffline && paperRule) void core.removeSyncRule(paperRule.id);
                else void core.addSyncRule({ scope: { kind: 'paper', workId: w.work.id }, residency: 'offline' });
              }}
            >
              <Download size={12} aria-hidden /> {keptOffline ? 'Kept offline' : 'Keep offline'}
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}

function LockedView({ snap }: { snap: CoreSnapshot }) {
  const nav = useNav();
  const personal = personalWsId(snap);
  const kept = snap.works.filter((w) => w.work.workspaceId === personal).length;
  return (
    <div className="page">
      <div className="page-header">
        <h1>Shared with me</h1>
      </div>
      <div className="page-body" style={{ maxWidth: 820 }}>
        <div className="callout callout-danger" role="alert">
          <ShieldAlert size={18} aria-hidden />
          <div>
            <strong>Group workspace locked on this device</strong>
            <p style={{ margin: '4px 0 0' }}>{snap.sync.locked.message ?? 'Your access to the group workspace ended.'}</p>
          </div>
        </div>
        <div className="grid-2" style={{ marginTop: 16 }}>
          <section className="block">
            <SectionTitle>Removed from this computer</SectionTitle>
            <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
              <li>Shared papers, folders and their downloaded files</li>
              <li>Shared wiki pages, discussions and others’ highlights</li>
              <li>Your reading progress, AI results and private notes on group papers</li>
              <li>Search entries and previews derived from group content</li>
            </ul>
          </section>
          <section className="block">
            <SectionTitle>Kept</SectionTitle>
            <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
              <li>Your personal workspace: {plural(kept, 'paper')}, with notes and files</li>
              <li>Your settings and backups of your personal workspace</li>
            </ul>
            <button type="button" className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => nav.goArea('library')}>
              Open personal library
            </button>
          </section>
        </div>
        <section className="block" style={{ marginTop: 16 }}>
          <SectionTitle>Unsent changes</SectionTitle>
          <p className="small">
            {snap.sync.quarantined.length === 0
              ? 'There were no unsent changes to group content.'
              : `${plural(snap.sync.quarantined.length, 'unsent change')} to group content ${snap.sync.quarantined.length === 1 ? 'was' : 'were'} set aside and will not be sent. ${snap.sync.quarantined.length === 1 ? 'It is' : 'They are'} kept, encrypted, only so an administrator can help if your access is restored by mistake.`}
          </p>
          <p className="small muted">
            Copies of files you downloaded earlier and moved elsewhere are outside ResearchBase and cannot be removed by it. If you think this is a mistake, contact a group administrator.
          </p>
        </section>
      </div>
    </div>
  );
}
