import { useState } from 'react';
import { BadgeCheck, Compass, Link2, Plus, Trash2, TriangleAlert, X } from 'lucide-react';
import { IDEA_FIELDS, IDEA_PAPERS } from '@researchbase/domain/ideas/idea';
import type { Id, IdeaStatus } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { Dialog } from '../components/Dialog';
import { Avatar, Empty, Field, Pill } from '../components/bits';
import { memberInitials, memberName, projectName, relTime } from '../format';
import { DraftArea, DraftLine } from '../reader/useDraft';
import { IdeaComparison } from './IdeaComparison';
import { IDEA_STATUSES } from './Ideas';
import { effectiveRole } from './Projects';

export function IdeaView({ ideaId }: { ideaId: Id }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const [linking, setLinking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const idea = snap.ideas.find((i) => i.id === ideaId);
  if (!idea) {
    return (
      <div className="page">
        <Empty title="Idea not available" actions={<button type="button" className="btn" onClick={() => nav.goArea('ideas')}>See your ideas</button>}>This idea was deleted, or it belongs to a project you can no longer see.</Empty>
      </div>
    );
  }
  const project = idea.projectId ? snap.projects.find((p) => p.id === idea.projectId) : undefined;
  const role = project ? effectiveRole(snap, project) : 'owner';
  const readOnly = role === 'viewer';
  const shared = !!project && snap.workspaces.find((w) => w.id === project.workspaceId)?.kind === 'group';
  const problem = idea.fromProblemId ? snap.problems.find((p) => p.id === idea.fromProblemId) : undefined;
  const linked = idea.linkedWorkIds.map((id) => snap.works.find((w) => w.work.id === id)).filter((w): w is NonNullable<typeof w> => !!w);
  const pending = snap.sync.outbox.some((o) => o.recordId === idea.id);
  // One that was deleted is not shown.
  const nuggets = (idea.nuggetIds ?? []).flatMap((id) => snap.nuggets.find((n) => n.id === id) ?? []);
  const offered = snap.nuggets.filter((n) => idea.linkedWorkIds.includes(n.workId) && !(idea.nuggetIds ?? []).includes(n.id));

  return (
    <div className="page">
      <header className="page-header">
        <DraftLine
          key={`t-${idea.id}`}
          style={{ fontSize: 18, fontWeight: 650, flex: 1, minWidth: 240, border: '1px solid transparent', background: 'transparent' }}
          saved={idea.title}
          save={(title) => core.saveIdea({ id: idea.id, title })}
          aria-label="Idea title"
          readOnly={readOnly}
        />
        <select className="select" value={idea.status} disabled={readOnly} aria-label="Status" onChange={(e) => void core.setIdeaStatus(idea.id, e.target.value as IdeaStatus)}>
          {IDEA_STATUSES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <Pill tone={shared ? 'accent' : 'neutral'}>{project ? projectName(snap, project.id) : 'Personal'}</Pill>
        <span className="muted small" aria-live="polite">
          {pending ? (snap.sync.online ? 'Sending…' : 'Saved here; sends when online') : `Updated ${relTime(idea.updatedAt)}`}
        </span>
        {!readOnly && !shared && (
          <button type="button" className="icon-btn" aria-label="Delete idea" title="Delete idea" onClick={() => setDeleting(true)}>
            <Trash2 size={13} />
          </button>
        )}
      </header>
      <div className="page-body">
        <div className="grid-2" style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(260px, 1fr)', alignItems: 'start' }}>
          <div className="stack-lg">
            {readOnly && <div className="callout">You are a viewer in this project: you can read this idea but not change it.</div>}
            {IDEA_FIELDS.map((f) => (
              <section key={f.field} className="block">
                <div className="block-header">
                  <h3>
                    <label htmlFor={`idea-${f.field}`}>{f.label}</label>
                  </h3>
                  {f.field === 'novelty' &&
                    (idea.noveltyVerified ? (
                      <Pill tone="ok" icon={<BadgeCheck size={11} aria-hidden />}>
                        Checked against a literature search
                      </Pill>
                    ) : (
                      <Pill tone="warn" icon={<TriangleAlert size={11} aria-hidden />}>
                        Provisional
                      </Pill>
                    ))}
                </div>
                <div className="block-body">
                  <DraftArea
                    key={`${idea.id}-${f.field}`}
                    id={`idea-${f.field}`}
                    rows={f.field === 'problem' || f.field === 'gap' || f.field === 'evaluation' ? 4 : 3}
                    saved={idea.fields[f.field] ?? ''}
                    save={(text) => core.setIdeaField(idea.id, f.field, text)}
                    placeholder={f.hint}
                    readOnly={readOnly}
                  />
                  {f.field === 'novelty' && (
                    <div className="row-wrap small" style={{ marginTop: 6 }}>
                      <span className="muted grow">
                        {idea.noveltyVerified
                          ? `Marked as checked by you${idea.noveltyCheckedAt ? ` ${relTime(idea.noveltyCheckedAt)}` : ''}. Changing the title, the problem, the literature, the gap, the hypothesis or this text makes it provisional again.`
                          : 'Not yet compared with a search beyond your library. A claim of novelty is only as good as the search behind it.'}
                      </span>
                      <button type="button" className="btn btn-sm" onClick={() => nav.goArea('discover', { seed: idea.linkedWorkIds.join(',') })} disabled={linked.length === 0} title={linked.length ? 'Search around the linked papers' : 'Link papers first'}>
                        <Compass size={13} aria-hidden /> Search related work
                      </button>
                      {!readOnly && (
                        <button type="button" className="btn btn-sm" onClick={() => void core.saveIdea({ id: idea.id, noveltyVerified: !idea.noveltyVerified })}>
                          {idea.noveltyVerified ? 'Mark provisional' : 'Mark as checked'}
                        </button>
                      )}
                    </div>
                  )}
                  {f.field === 'novelty' && !shared && <IdeaComparison idea={idea} />}
                </div>
              </section>
            ))}
          </div>
          <aside className="stack-lg" aria-label="About this idea">
            <section className="block">
              <div className="block-header">
                <h3>Linked papers ({linked.length})</h3>
                <span className="spacer" />
                {!readOnly && (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setLinking(true)}>
                    <Plus size={13} aria-hidden /> Link
                  </button>
                )}
              </div>
              <div className="block-body">
                {linked.length === 0 ? (
                  <p className="muted small" style={{ margin: 0 }}>
                    Link the papers this idea builds on or argues against.
                  </p>
                ) : (
                  <div className="list">
                    {linked.map((w) => (
                      <div key={w.work.id} className="row">
                        <button type="button" className="list-item grow" onClick={() => nav.openPaper(w.work.id)}>
                          <Link2 size={13} aria-hidden />
                          <span className="truncate">{w.work.title}</span>
                        </button>
                        {!readOnly && (
                          <button type="button" className="icon-btn" aria-label={`Unlink ${w.work.title}`} onClick={() => void core.linkIdea(idea.id, { papers: { remove: [w.work.id] } })}>
                            <X size={13} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
            {!shared && (
              <section className="block" aria-label="Nuggets">
                <div className="block-header">
                  <h3>Nuggets ({nuggets.length})</h3>
                  <span className="spacer" />
                  {offered.length > 0 && <button type="button" className="btn btn-sm btn-ghost" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>{choosing ? 'Close' : 'Choose'}</button>}
                </div>
                <div className="block-body stack" style={{ gap: 8 }}>
                  {nuggets.length === 0 && !choosing && <p className="muted small" style={{ margin: 0 }}>{offered.length ? 'Choose what you collected from the linked papers.' : 'What you collect from the linked papers in Pass 3 can stand here.'}</p>}
                  {nuggets.map((n) => (
                    <div key={n.id} className="row small" style={{ alignItems: 'flex-start' }}>
                      <div className="grow">
                        {n.text}
                        {n.quote.trim() && <blockquote className="muted" style={{ margin: '4px 0' }}>{n.quote}</blockquote>}
                        <button type="button" className="wikilink" onClick={() => nav.openPaper(n.workId, undefined, ...(n.at ? [{ page: n.at.page, ...(n.versionId ? { versionId: n.versionId } : {}) }] : []))}>
                          {snap.works.find((w) => w.work.id === n.workId)?.work.title ?? 'Source paper'}{n.at ? `, page ${n.at.page}` : ''}
                        </button>
                      </div>
                      <button type="button" className="icon-btn" aria-label={`Take away “${n.text}”`} onClick={() => void core.linkIdea(idea.id, { nuggets: { remove: [n.id] } })}><X size={13} /></button>
                    </div>
                  ))}
                  {choosing && offered.map((n) => (
                    <div key={n.id} className="row small" style={{ alignItems: 'flex-start' }}>
                      <span className="grow muted">{n.text}</span>
                      <button type="button" className="btn btn-sm" aria-label={`Add “${n.text}”`} onClick={() => void core.linkIdea(idea.id, { nuggets: { add: [n.id] } })}>Add</button>
                    </div>
                  ))}
                </div>
              </section>
            )}
            <section className="block">
              <div className="block-header">
                <h3>People</h3>
              </div>
              <div className="block-body stack" style={{ gap: 6 }}>
                <div className="row">
                  <Avatar initials={memberInitials(snap, idea.ownerId)} />
                  {memberName(snap, idea.ownerId)} <span className="muted small">owner</span>
                </div>
                {idea.contributors.map((c) => (
                  <div key={c} className="row">
                    <Avatar initials={memberInitials(snap, c)} />
                    {memberName(snap, c)} <span className="muted small">contributor</span>
                  </div>
                ))}
                {shared && !readOnly && !idea.contributors.includes(snap.me.id) && idea.ownerId !== snap.me.id && (
                  <button type="button" className="btn btn-sm" onClick={() => void core.saveIdea({ id: idea.id, contributors: [...idea.contributors, snap.me.id] })}>
                    Join as contributor
                  </button>
                )}
              </div>
            </section>
            {problem && (
              <section className="block">
                <div className="block-header">
                  <h3>Started from an open problem</h3>
                </div>
                <div className="block-body small">
                  <strong>{problem.title}</strong>
                  <p className="muted" style={{ margin: '4px 0 0' }}>
                    {problem.whyItMatters}
                  </p>
                  {problem.workId && (
                    <button type="button" className="wikilink" onClick={() => nav.openPaper(problem.workId!)}>
                      {snap.works.find((w) => w.work.id === problem.workId)?.work.title ?? 'Source paper'}
                    </button>
                  )}
                </div>
              </section>
            )}
            <section className="block">
              <div className="block-header">
                <h3>Where it lives</h3>
              </div>
              <div className="block-body small">
                {shared ? `Stored on the group server with ${projectName(snap, project!.id)}; visible to everyone who can see that project. Edits save when you leave a field and sync when online.` : 'Personal: stored only on this computer. It is never synchronized.'}
              </div>
            </section>
          </aside>
        </div>
      </div>
      {deleting && (
        <Dialog
          title={`Delete “${idea.title}”?`}
          size="sm"
          onClose={() => setDeleting(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setDeleting(false)}>Cancel</button>
              <button type="button" className="btn btn-danger" onClick={() => { const tab = nav.active.key; void core.deleteIdea(idea.id).then(() => nav.close(tab)); }}>Delete</button>
            </>
          }
        >
          <p style={{ margin: 0 }}>The idea is erased and cannot be had back. The linked papers and nuggets stay.{problem?.status === 'promoted' && !snap.ideas.some((i) => i.id !== idea.id && i.fromProblemId === problem.id) ? ' The open problem it came from is open again.' : ''}</p>
        </Dialog>
      )}
      {linking && (
        <LinkPapers
          current={idea.linkedWorkIds}
          projectId={idea.projectId}
          onClose={() => setLinking(false)}
          onSave={(papers) => {
            void core.linkIdea(idea.id, { papers });
            setLinking(false);
          }}
        />
      )}
    </div>
  );
}

function LinkPapers({ current, projectId, onClose, onSave }: { current: Id[]; projectId: Id | null; onClose: () => void; onSave: (papers: { add: Id[]; remove: Id[] }) => void }) {
  const snap = useSnap();
  const [q, setQ] = useState('');
  // What was linked when this was opened: only the difference is sent.
  const [had] = useState(current);
  const [sel, setSel] = useState<Id[]>(current);
  const pool = snap.works.filter((w) => !w.locked && (!projectId || w.projectIds.includes(projectId)) && (!q || w.work.title.toLowerCase().includes(q.toLowerCase())));
  return (
    <Dialog
      title="Link papers"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onSave({ add: sel.filter((x) => !had.includes(x)), remove: had.filter((x) => !sel.includes(x)) })}>
            Save links
          </button>
        </>
      }
    >
      <Field label="Filter" htmlFor="lp-q" hint={`${projectId ? 'Papers in this idea’s project.' : 'Papers in your library.'} ${sel.length} chosen, at most ${IDEA_PAPERS}.${pool.length > 200 ? ` The first 200 of ${pool.length} are shown: search for others.` : ''}`}>
        <input id="lp-q" className="input" value={q} onChange={(e) => setQ(e.target.value)} data-autofocus />
      </Field>
      <div className="picker-list" style={{ maxHeight: 300, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
        {pool.slice(0, 200).map((w) => (
          <label key={w.work.id} className="check" style={{ display: 'flex', padding: '4px 8px' }}>
            <input type="checkbox" checked={sel.includes(w.work.id)} disabled={!sel.includes(w.work.id) && sel.length >= IDEA_PAPERS} onChange={() => setSel(sel.includes(w.work.id) ? sel.filter((x) => x !== w.work.id) : [...sel, w.work.id])} />
            <span className="truncate">{w.work.title}</span>
          </label>
        ))}
      </div>
    </Dialog>
  );
}
