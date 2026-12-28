import { useMemo, useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { BookOpen, CalendarPlus, FileText, MessageSquare } from 'lucide-react';
import type { Id, Project, ReadingSession } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { Dialog } from '../components/Dialog';
import { Avatar, Empty, Field, Pill, SectionTitle } from '../components/bits';
import { STATUS_LABEL, memberName, relTime, shortDate } from '../format';
import '../wiki/wiki.css';

/** Reading groups live in shared projects (REQ-IDEA-05, READ-PTHR-10). */
export function ReadingGroupScreen() {
  const nav = useNav();
  const snap = useSnap();
  const [schedule, setSchedule] = useState(false);
  const groupProjects = snap.projects.filter((p) => snap.workspaces.find((w) => w.id === p.workspaceId)?.kind === 'group');
  const upcoming = snap.sessions.filter((s) => s.state === 'upcoming').sort((a, b) => a.date.localeCompare(b.date));
  const assigned = upcoming.filter((s) => s.presenterId !== snap.me.id);

  if (groupProjects.length === 0) {
    return (
      <div className="page">
        <div className="page-header">
          <h1>Reading group</h1>
        </div>
        <Empty title="No reading group yet" icon={<BookOpen size={28} />} actions={<button type="button" className="btn" onClick={() => nav.goArea('help', { topic: 'group' })}>How sharing works</button>}>
          Reading groups live in shared projects. Join or create a research group, then schedule a session on a paper the project shares.
          {snap.sync.locked.message && <p className="muted">{snap.sync.locked.message}</p>}
        </Empty>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Reading group</h1>
          <div className="subtitle">Assigned papers, shared handouts and discussions. Members open the exact shared version of each paper.</div>
        </div>
        <span className="spacer" />
        <button type="button" className="btn btn-primary" onClick={() => setSchedule(true)}>
          <CalendarPlus size={14} aria-hidden /> Schedule session
        </button>
      </div>
      <div className="page-body">
        <div className="content-narrow stack-lg" style={{ maxWidth: 1100 }}>
          <section aria-labelledby="rg-assigned">
            <SectionTitle id="rg-assigned">Assigned reading for me</SectionTitle>
            {assigned.length === 0 ? (
              <p className="muted small">Nothing assigned to you.</p>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Paper</th>
                    <th>Project</th>
                    <th>Before</th>
                    <th>Your status</th>
                  </tr>
                </thead>
                <tbody>
                  {assigned.map((s) => {
                    const wv = snap.works.find((w) => w.work.id === s.workId);
                    const st = wv?.reader?.status ?? 'unread';
                    return (
                      <tr key={s.id}>
                        <td className="title-cell">{wv?.work.title ?? 'Unavailable paper'}</td>
                        <td>{snap.projects.find((p) => p.id === s.projectId)?.name}</td>
                        <td>{shortDate(s.date)}</td>
                        <td>
                          <Pill tone={st === 'read' ? 'ok' : st === 'unread' ? 'muted' : 'accent'}>{STATUS_LABEL[st].label}</Pill>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
          {groupProjects.map((p) => (
            <ProjectSessions key={p.id} project={p} />
          ))}
        </div>
      </div>
      {schedule && <ScheduleDialog projects={groupProjects} onClose={() => setSchedule(false)} />}
    </div>
  );
}

function ProjectSessions({ project }: { project: Project }) {
  const snap = useSnap();
  const sessions = snap.sessions.filter((s) => s.projectId === project.id);
  const upcoming = sessions.filter((s) => s.state === 'upcoming').sort((a, b) => a.date.localeCompare(b.date));
  const archive = sessions.filter((s) => s.state === 'archived').sort((a, b) => b.date.localeCompare(a.date));
  return (
    <section className="block" aria-label={`Reading group of ${project.name}`}>
      <div className="block-header">
        <span style={{ width: 10, height: 10, borderRadius: 2, background: project.color }} aria-hidden />
        <h3>{project.name}</h3>
        <span className="muted small">
          {upcoming.length} upcoming · {archive.length} archived
        </span>
      </div>
      <div className="block-body stack">
        {upcoming.length === 0 && <p className="muted small">No upcoming session.</p>}
        {upcoming.map((s) => (
          <SessionCard key={s.id} session={s} />
        ))}
        {archive.length > 0 && (
          <details>
            <summary className="small" style={{ cursor: 'pointer' }}>
              Archive ({archive.length})
            </summary>
            <table className="table" style={{ marginTop: 6 }}>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Paper</th>
                  <th>Presenter</th>
                  <th>Questions</th>
                </tr>
              </thead>
              <tbody>
                {archive.map((s) => (
                  <tr key={s.id}>
                    <td>{shortDate(s.date)}</td>
                    <td className="title-cell">{snap.works.find((w) => w.work.id === s.workId)?.work.title}</td>
                    <td>{memberName(snap, s.presenterId)}</td>
                    <td>{s.questions.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
      </div>
    </section>
  );
}

/** Deterministic fictional progress for other members, shown only if they chose to share progress. */
function fictionalProgress(memberId: Id, workId: Id): string {
  const h = [...(memberId + workId)].reduce((a, c) => a + c.charCodeAt(0), 0);
  return ['Unread', 'Pass 1 done', 'Pass 2: 3 of 8 sections clear', 'Read'][h % 4]!;
}

function SessionCard({ session }: { session: ReadingSession }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const [reply, setReply] = useState('');
  const wv = snap.works.find((w) => w.work.id === session.workId);
  const handout = session.handoutPageId ? snap.wikiPages.find((p) => p.id === session.handoutPageId) : undefined;
  const threads = snap.discussions.filter((d) => d.workId === session.workId && d.projectId === session.projectId);
  const progressShared = snap.sync.settings.contentClasses.progress;
  const activeMembers = useMemo(() => snap.members.filter((m) => m.status === 'active'), [snap.members]);
  const pdf = wv ? [...wv.versions].reverse().find((v) => v.version.kind === 'pdf') : undefined;

  return (
    <article className="block" style={{ background: 'var(--surface-2)' }} aria-label={`Session on ${wv?.work.title ?? 'paper'}`}>
      <div className="block-body stack">
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <FileText size={18} aria-hidden style={{ marginTop: 2 }} />
          <div className="grow">
            <strong>{wv?.work.title ?? 'Paper not available to you'}</strong>
            <div className="muted small">
              {shortDate(session.date)} · presented by {memberName(snap, session.presenterId)}
              {pdf && (
                <>
                  {' '}
                  · shared version {pdf.version.label} {pdf.fileAvailable ? '(file shared)' : '(source link only)'}
                </>
              )}
            </div>
          </div>
          <button type="button" className="btn btn-sm" disabled={!wv} onClick={() => wv && nav.openPaper(wv.work.id)}>
            Open paper
          </button>
          <button type="button" className="btn btn-sm" disabled={!handout} title={handout ? undefined : 'No handout has been shared yet'} onClick={() => handout && nav.open({ kind: 'wiki', pageId: handout.id })}>
            Start from the shared handout
          </button>
        </div>
        {session.questions.length > 0 && (
          <div>
            <div className="small muted">Discussion questions</div>
            <ol className="small" style={{ margin: '2px 0 0', paddingLeft: 20 }}>
              {session.questions.map((q, i) => (
                <li key={i}>{q}</li>
              ))}
            </ol>
          </div>
        )}
        <div>
          <div className="small muted">Members</div>
          {activeMembers.map((m) => (
            <div key={m.id} className="member-perspective">
              <Avatar initials={m.initials} title={m.name} size={20} />
              <span style={{ width: 160 }}>{memberName(snap, m.id)}</span>
              <span className="muted">
                {m.id === snap.me.id
                  ? `Your progress: ${STATUS_LABEL[wv?.reader?.status ?? 'unread'].label} (private)`
                  : progressShared
                    ? `${fictionalProgress(m.id, session.workId)} (simulated)`
                    : 'Progress not shared'}
              </span>
            </div>
          ))}
          <p className="small muted" style={{ marginTop: 4 }}>
            Reading progress is private by default and is never synchronized unless each member turns on “Reading progress” in Sync and storage.
          </p>
        </div>
        <div>
          <div className="small muted row">
            <MessageSquare size={12} aria-hidden /> Discussions on this paper ({threads.length})
          </div>
          {threads.map((t) => (
            <details key={t.id} className="small" style={{ marginTop: 4 }}>
              <summary style={{ cursor: 'pointer' }}>
                {t.title} · {t.messages.length} message{t.messages.length === 1 ? '' : 's'}
                {t.resolved ? ' · resolved' : ''}
              </summary>
              <div style={{ padding: '4px 0 0 14px' }}>
                {t.messages.map((m) => (
                  <p key={m.id} style={{ margin: '0 0 4px' }}>
                    <strong>{memberName(snap, m.authorId)}</strong> <span className="muted">{relTime(m.createdAt)}</span>: {m.body}
                  </p>
                ))}
                <div className="row">
                  <input className="input grow" placeholder="Reply" aria-label={`Reply to ${t.title}`} value={reply} onChange={(e) => setReply(e.target.value)} />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!reply.trim()}
                    onClick={() => {
                      void core.replyDiscussion(t.id, reply.trim());
                      setReply('');
                    }}
                  >
                    Reply
                  </button>
                </div>
              </div>
            </details>
          ))}
        </div>
      </div>
    </article>
  );
}

function ScheduleDialog({ projects, onClose }: { projects: Project[]; onClose: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const papers = snap.works.filter((w) => w.projectIds.includes(projectId));
  const [workId, setWorkId] = useState(papers[0]?.work.id ?? '');
  const [date, setDate] = useState(() => new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 16));
  const [presenter, setPresenter] = useState(snap.me.id);
  const [questions, setQuestions] = useState('');
  const valid = projectId && papers.some((p) => p.work.id === workId) && date;
  const submit = async () => {
    if (!valid) return;
    await core.scheduleSession({ projectId, workId, date: new Date(date).toISOString(), presenterId: presenter, handoutPageId: null, questions: questions.split('\n').map((q) => q.trim()).filter(Boolean) });
    onClose();
  };
  return (
    <Dialog
      title="Schedule a reading session"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <WhyNot when={!valid} id="why-readinggroup-276">{!projectId ? 'Choose a project first.' : !date ? 'Choose a date first.' : 'Choose a paper of the project first.'}</WhyNot>
          <button type="button" className="btn btn-primary" aria-describedby={(!valid) ? 'why-readinggroup-276' : undefined} disabled={!valid} onClick={() => void submit()}>
            Schedule
          </button>
        </>
      }
    >
      <Field label="Project" htmlFor="rs-proj">
        <select
          id="rs-proj"
          className="select"
          value={projectId}
          onChange={(e) => {
            setProjectId(e.target.value);
            setWorkId(snap.works.find((w) => w.projectIds.includes(e.target.value))?.work.id ?? '');
          }}
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Paper" htmlFor="rs-paper" hint="Members open the version shared with this project.">
        <select id="rs-paper" className="select" value={workId} onChange={(e) => setWorkId(e.target.value)}>
          {papers.map((w) => (
            <option key={w.work.id} value={w.work.id}>
              {w.work.title}
            </option>
          ))}
        </select>
      </Field>
      <div className="grid-2">
        <Field label="Date and time" htmlFor="rs-date">
          <input id="rs-date" type="datetime-local" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Presenter" htmlFor="rs-pres">
          <select id="rs-pres" className="select" value={presenter} onChange={(e) => setPresenter(e.target.value)}>
            {snap.members
              .filter((m) => m.status === 'active')
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {memberName(snap, m.id)}
                </option>
              ))}
          </select>
        </Field>
      </div>
      <Field label="Discussion questions" htmlFor="rs-q" hint="One per line.">
        <textarea id="rs-q" className="textarea" rows={4} value={questions} onChange={(e) => setQuestions(e.target.value)} />
      </Field>
    </Dialog>
  );
}
