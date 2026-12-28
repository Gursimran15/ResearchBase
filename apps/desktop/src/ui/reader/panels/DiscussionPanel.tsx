import { useState } from 'react';
import { WhyNot } from '../../components/WhyNot';
import { MessageSquare } from 'lucide-react';
import { Avatar } from '../../components/bits';
import { memberInitials, memberName, relTime } from '../../format';
import { useReader } from '../context';

/** Group discussions about this paper, in the projects this reader can see. */
export function DiscussionPanel() {
  const r = useReader();
  const threads = r.snap.discussions.filter((d) => d.workId === r.wv.work.id);
  const [open, setOpen] = useState<string | null>(threads[0]?.id ?? null);
  const [reply, setReply] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newBody, setNewBody] = useState('');
  const [projectId, setProjectId] = useState(r.groupProjects.find((p) => r.wv.projectIds.includes(p.id))?.id ?? r.groupProjects[0]?.id ?? '');
  const sessions = r.snap.sessions.filter((s) => s.workId === r.wv.work.id);
  if (r.groupProjects.length === 0) {
    return (
      <div className="guide">
        <p className="panel-section small muted">Discussions happen in group projects. {r.wv.group ? `For those on this paper, choose it in the Library under “${r.wv.group.name}” and open Notes and discussion.` : 'This paper is only in your personal library.'}</p>
      </div>
    );
  }
  return (
    <div className="guide">
      {sessions.map((s) => (
        <section key={s.id} className="panel-section callout">
          <div className="small strong">Reading group · {new Date(s.date).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</div>
          <div className="small">Presenter: {memberName(r.snap, s.presenterId)}</div>
          {s.questions.length > 0 && (
            <ul className="small">
              {s.questions.map((q) => (
                <li key={q}>{q}</li>
              ))}
            </ul>
          )}
        </section>
      ))}
      {threads.length === 0 && <p className="panel-section small muted">No discussion about this paper yet.</p>}
      {threads.map((t) => (
        <section key={t.id} className="panel-section">
          <button type="button" className="thread-head" aria-expanded={open === t.id} onClick={() => setOpen(open === t.id ? null : t.id)}>
            <MessageSquare size={13} aria-hidden />
            <span className="grow">{t.title}</span>
            <span className="small muted">{t.messages.length}</span>
          </button>
          {open === t.id && (
            <div className="stack">
              {t.messages.map((m) => (
                <div key={m.id} className="msg">
                  <Avatar initials={memberInitials(r.snap, m.authorId)} title={memberName(r.snap, m.authorId)} size={20} />
                  <div>
                    <div className="small">
                      <strong>{memberName(r.snap, m.authorId)}</strong> <span className="muted">{relTime(m.createdAt)}</span>
                    </div>
                    <div className="small pre-wrap">{m.body}</div>
                  </div>
                </div>
              ))}
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (reply.trim()) void r.core.replyDiscussion(t.id, reply.trim());
                  setReply('');
                }}
              >
                <input className="input input-sm grow" aria-label={`Reply to ${t.title}`} placeholder="Reply… (queued if offline)" value={reply} onChange={(e) => setReply(e.target.value)} />
                <button type="submit" className="btn btn-sm" disabled={!reply.trim()}>
                  Send
                </button>
              </form>
            </div>
          )}
        </section>
      ))}
      <section className="panel-section">
        <details>
          <summary className="small strong">Start a discussion</summary>
          <form
            className="stack"
            style={{ marginTop: 6 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!newTitle.trim() || !projectId) return;
              void r.core.postDiscussion({ projectId, workId: r.wv.work.id, title: newTitle.trim(), body: newBody.trim() }).then((id) => setOpen(id));
              setNewTitle('');
              setNewBody('');
            }}
          >
            <select className="select select-sm" aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              {r.groupProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <input className="input input-sm" aria-label="Title" placeholder="Title" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
            <textarea className="textarea" rows={3} aria-label="Message" placeholder="Message" value={newBody} onChange={(e) => setNewBody(e.target.value)} />
            <WhyNot when={!newTitle.trim()} id="why-discussionpanel-100">{'Give the discussion a title first.'}</WhyNot>
            <button type="submit" className="btn btn-sm btn-primary" style={{ alignSelf: 'flex-start' }} aria-describedby={(!newTitle.trim()) ? 'why-discussionpanel-100' : undefined} disabled={!newTitle.trim()}>
              Post
            </button>
          </form>
        </details>
      </section>
    </div>
  );
}
