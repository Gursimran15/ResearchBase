import { useMemo, useState } from 'react';
import { namesOf } from '@researchbase/domain/biblio/fields';
import { pageOfPiece } from '@researchbase/domain/pdftext';
import { BookOpen, FileUp, FlaskConical, FolderOpen, HelpCircle, Inbox, Library as LibIcon, Play, Share2, Users } from 'lucide-react';
import { useIsDemo, useSnap } from '../core';
import { useNav } from '../nav';
import { AddExample, RemoveExample } from '../components/Example';
import { Avatar, Empty, Pill, SectionTitle } from '../components/bits';
import { PIECE_LABEL, STATUS_LABEL, authorsShort, memberInitials, memberName, openablePaper, plural, projectName, relTime, yearLabel } from '../format';
import { ImportDialog } from '../dialogs/ImportDialog';
import { ZoteroDialog } from '../dialogs/ZoteroDialog';
import { IdentifierDialog } from '../dialogs/IdentifierDialog';
import { FirstSteps } from '../shell/FirstSteps';
import { personalWsId } from '../dialogs/common';
import '../dialogs/dialogs.css';

export function HomeScreen() {
  const snap = useSnap();
  const demo = useIsDemo();
  const nav = useNav();
  const [dialog, setDialog] = useState<null | 'import' | 'zotero' | 'identifier'>(null);
  const personal = personalWsId(snap);
  const first = snap.me.name.split(' ')[0];

  const continueReading = useMemo(
    () =>
      [...snap.works, ...(snap.groupPapers ?? [])]
        .filter((w) => w.reader && (w.reader.status === 'reading' || (w.reader.mode !== 'standard' && w.reader.status !== 'read')))
        .sort((a, b) => (b.reader!.updatedAt > a.reader!.updatedAt ? 1 : -1))
        .slice(0, 5),
    [snap.works, snap.groupPapers],
  );
  const queue = useMemo(() => snap.works.filter((w) => w.reader?.status === 'later' || (!w.reader && w.work.workspaceId === personal)).slice(0, 6), [snap.works, personal]);
  // The core gives events newest first, the events of one change in the order they were made (review M20-11).
  const activity = snap.activity.slice(0, 8);
  /** What a row's button opens, if its target is still there (a paper in Trash, or a removed page, is not offered). */
  const opens = (t: NonNullable<(typeof activity)[number]['target']>): string | null => {
    if (t.kind === 'work') return openablePaper(snap, t.id) ? 'paper' : null;
    if (t.kind === 'wiki') return snap.wikiPages.some((w) => w.id === t.id) ? 'page' : null;
    if (t.kind === 'idea') return snap.ideas.some((i) => i.id === t.id) ? 'idea' : null;
    if (t.kind === 'project') return snap.projects.some((x) => x.id === t.id) ? 'project' : null;
    return null;
  };
  const problems = snap.problems.filter((p) => p.status === 'open').slice(0, 5);
  const upcoming = snap.sessions.filter((s) => s.state === 'upcoming').sort((a, b) => (a.date > b.date ? 1 : -1))[0];
  const ownWorks = snap.works.filter((w) => w.work.workspaceId === personal);
  const groupProjects = snap.projects.filter((p) => p.workspaceId !== personal);
  const isEmpty = ownWorks.length === 0;
  const { example } = snap.settings;

  const dialogs = (
    <>
      {dialog === 'import' && <ImportDialog mode="files" onClose={() => setDialog(null)} />}
      {dialog === 'zotero' && <ZoteroDialog onClose={() => setDialog(null)} />}
      {dialog === 'identifier' && <IdentifierDialog onClose={() => setDialog(null)} />}
    </>
  );

  return (
    <div className="page">
      <div className="page-header">
        <h1>Good to see you, {first}</h1>
        <span className="muted small">
          {plural(snap.works.length, 'paper')} available · {snap.sync.online ? (snap.sync.lastSuccess ? `synchronized ${relTime(snap.sync.lastSuccess)}` : 'not yet synchronized') : 'offline: working from this computer'}
        </span>
      </div>
      <div className="page-body">
        {isEmpty && (
          <section className="block" aria-labelledby="start-h" style={{ marginBottom: 18, maxWidth: 1280 }}>
            <SectionTitle id="start-h">Start your personal library</SectionTitle>
            <p className="muted">Your personal library is empty. Papers you add stay on this computer until you put them in a shared project.</p>
            <div className="row-wrap" style={{ marginTop: 8 }}>
              <button type="button" className="btn btn-primary" onClick={() => setDialog('import')}>
                <FileUp size={14} aria-hidden /> Import PDFs
              </button>
              <button type="button" className="btn" onClick={() => setDialog('zotero')}>
                <FolderOpen size={14} aria-hidden /> Import from Zotero
              </button>
              <button type="button" className="btn" onClick={() => setDialog('identifier')}>
                <LibIcon size={14} aria-hidden /> Add by DOI or arXiv ID
              </button>
              {!demo && <AddExample />}
            </div>
            {groupProjects.length > 0 && (
              <div className="callout callout-info small" style={{ marginTop: 12 }}>
                <Users size={14} aria-hidden />
                <span>
                  You are a member of {plural(groupProjects.length, 'shared project')} ({groupProjects.map((p) => p.name).join(', ')}).{' '}
                  <button type="button" className="linklike" style={{ color: 'var(--accent)' }} onClick={() => nav.goArea('shared')}>
                    See what has been shared with you
                  </button>
                  .
                </span>
              </div>
            )}
          </section>
        )}
        <FirstSteps onImport={() => setDialog('import')} />
        {example && (
          <div className="callout callout-info small" style={{ marginBottom: 18 }}>
            <FlaskConical size={14} aria-hidden />
            <span style={{ flex: 1 }}>
              The example is invented: its papers, authors and numbers do not exist.{' '}
              {snap.projects.some((p) => p.id === example.projectId) && (
                <button type="button" className="linklike" style={{ color: 'var(--accent)' }} onClick={() => nav.open({ kind: 'project', projectId: example.projectId! })}>
                  Open the example project
                </button>
              )}
            </span>
            <RemoveExample />
          </div>
        )}
        <div className="home-grid">
          <div className="stack-lg">
            <section className="block" aria-labelledby="cont-h">
              <SectionTitle id="cont-h">Continue reading</SectionTitle>
              {continueReading.length === 0 ? (
                <Empty title="Nothing in progress" icon={<BookOpen size={24} />} actions={<button type="button" className="btn" onClick={() => nav.goArea('library')}>Open the Library</button>}>
                  Open a paper from the Library to start. Your place is remembered on this computer.
                </Empty>
              ) : (
                continueReading.map((w) => {
                  const r = w.reader!;
                  // Only the pieces someone worked on are known here, not how many the paper has: no total, no bar.
                  const clear = Object.values(r.pieces).filter((p) => p === 'clear').length;
                  const page = r.lastPiece ? pageOfPiece(r.lastPiece) : null;
                  return (
                    <div key={w.work.id} className="home-row">
                      <div className="grow" style={{ minWidth: 0 }}>
                        <button type="button" className="linklike title truncate" style={{ display: 'block', maxWidth: '100%' }} onClick={() => nav.openPaper(w.work.id, r.lastPiece ?? undefined)}>
                          {w.work.title}
                        </button>
                        <div className="small muted">
                          {w.group ? `${w.group.name} · ` : ''}{authorsShort(namesOf(w.work))} · {r.mode === 'standard' ? STATUS_LABEL[r.status].label : `${r.mode.replace('pass', 'Pass ')}`}
                          {clear > 0 && ` · ${plural(clear, 'piece')} clear`}
                          {page !== null && ` · stopped on page ${page}`} · {relTime(r.updatedAt)}
                        </div>
                      </div>
                      <button type="button" className="btn btn-sm btn-primary" onClick={() => nav.openPaper(w.work.id, r.lastPiece ?? undefined)} aria-label={`Resume ${w.work.title}`}>
                        <Play size={12} aria-hidden /> Resume
                      </button>
                    </div>
                  );
                })
              )}
            </section>

            <section className="block" aria-labelledby="act-h">
              <SectionTitle id="act-h">Recent activity</SectionTitle>
              {activity.length === 0 ? (
                <p className="muted small">What you do in your library and its projects appears here.</p>
              ) : (
                activity.map((a) => (
                  <div key={a.id} className="home-row">
                    <Avatar initials={memberInitials(snap, a.actorId)} title={memberName(snap, a.actorId)} />
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div>
                        <strong>{memberName(snap, a.actorId)}</strong> {a.text}
                      </div>
                      <div className="small muted">
                        {a.projectId ? projectName(snap, a.projectId) : 'Workspace'} · {relTime(a.at)}
                      </div>
                    </div>
                    {a.target && opens(a.target) && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => {
                          const t = a.target!;
                          if (t.kind === 'work') nav.openPaper(t.id);
                          else if (t.kind === 'wiki') nav.open({ kind: 'wiki', pageId: t.id });
                          else if (t.kind === 'idea') nav.open({ kind: 'idea', ideaId: t.id });
                          else nav.open({ kind: 'project', projectId: t.id });
                        }}
                      >
                        Open {opens(a.target)}
                      </button>
                    )}
                  </div>
                ))
              )}
            </section>
          </div>

          <div className="stack-lg">
            <section className="block" aria-labelledby="proj-h">
              <SectionTitle id="proj-h" actions={<button type="button" className="btn btn-sm btn-ghost" onClick={() => nav.goArea('projects')}>All projects</button>}>
                Projects
              </SectionTitle>
              {snap.projects.length === 0 && <p className="muted small">No projects yet. <button type="button" className="link-btn" onClick={() => nav.goArea('projects', { new: '1' })}>Make one</button></p>}
              {snap.projects.slice(0, 6).map((p) => {
                const n = snap.works.filter((w) => w.projectIds.includes(p.id)).length;
                const shared = p.workspaceId !== personal;
                return (
                  <div key={p.id} className="home-row">
                    <span className="avatar" style={{ width: 10, height: 10, background: p.color }} aria-hidden />
                    <div className="grow" style={{ minWidth: 0 }}>
                      <button type="button" className="linklike title" onClick={() => nav.open({ kind: 'project', projectId: p.id })}>
                        {p.name}
                      </button>
                      <div className="small muted">
                        {plural(n, 'paper')} · {shared ? (p.visibility === 'group' ? 'whole group' : p.visibility === 'selected' ? 'selected members' : 'private to owner') : 'personal'}
                        {p.aiPolicy === 'disabled' ? ' · AI off' : ''}
                        {p.onlineOnly ? ' · online only' : ''}
                      </div>
                    </div>
                    {shared ? <Share2 size={13} aria-label="Shared" /> : null}
                  </div>
                );
              })}
            </section>

            {upcoming && (
              <section className="block" aria-labelledby="rg-h">
                <SectionTitle id="rg-h">Next reading group</SectionTitle>
                <div className="home-row">
                  <div className="grow">
                    <div className="title">{snap.works.find((w) => w.work.id === upcoming.workId)?.work.title ?? 'Paper'}</div>
                    <div className="small muted">
                      {new Date(upcoming.date).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })} · presented by {memberName(snap, upcoming.presenterId)} · {plural(upcoming.questions.length, 'question')}
                    </div>
                  </div>
                  <button type="button" className="btn btn-sm" onClick={() => nav.goArea('reading-group')}>
                    Prepare
                  </button>
                </div>
              </section>
            )}

            <section className="block" aria-labelledby="queue-h">
              <SectionTitle id="queue-h">Reading queue</SectionTitle>
              {queue.length === 0 ? (
                <p className="muted small">
                  <Inbox size={13} aria-hidden /> Mark papers “Read later” to queue them here.
                </p>
              ) : (
                queue.map((w) => (
                  <div key={w.work.id} className="home-row">
                    <div className="grow" style={{ minWidth: 0 }}>
                      <button type="button" className="linklike truncate" style={{ display: 'block', maxWidth: '100%' }} onClick={() => nav.openPaper(w.work.id)}>
                        {w.work.title}
                      </button>
                      <div className="small muted">
                        {authorsShort(namesOf(w.work))} · {yearLabel(w.work.year)}
                      </div>
                    </div>
                    <Pill tone="muted">{STATUS_LABEL[w.reader?.status ?? 'unread'].label}</Pill>
                  </div>
                ))
              )}
            </section>

            <section className="block" aria-labelledby="prob-h">
              <SectionTitle id="prob-h" actions={<button type="button" className="btn btn-sm btn-ghost" onClick={() => nav.goArea('ideas')}>Research Ideas</button>}>
                Open problems
              </SectionTitle>
              {problems.length === 0 ? (
                <p className="muted small">
                  <HelpCircle size={13} aria-hidden /> Open problems you record while reading appear here.
                </p>
              ) : (
                problems.map((p) => (
                  <div key={p.id} className="home-row">
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="title">{p.title}</div>
                      <div className="small muted truncate">{p.whyItMatters}</div>
                    </div>
                    {p.workId && (
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => nav.openPaper(p.workId!)}>
                        Source
                      </button>
                    )}
                  </div>
                ))
              )}
            </section>
            <p className="small muted">Pieces are marked {Object.values(PIECE_LABEL).slice(0, 3).join(', ').toLowerCase()} as you read.{demo ? ' Everything above is synthetic demonstration data.' : ''}</p>
          </div>
        </div>
      </div>
      {dialogs}
    </div>
  );
}
