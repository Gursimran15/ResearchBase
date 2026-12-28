import { useEffect, useMemo, useRef, useState } from 'react';
import { paperMarks, type GroupLibraryView, type GroupPaper, type GroupProject } from '@researchbase/domain/groupLibrary';
import { SHARED_IDEA_PAPERS, SHARED_PAGE_MAX, SHARED_TEXT_MAX, SHARED_TITLE_MAX, sharedIdea, sharedQuote, type SharedComment, type SharedIdea, type SharedItem, type SharedPatch } from '@researchbase/domain/groupShared';
import { IDEA_FIELDS } from '@researchbase/domain/ideas/idea';
import type { SharedKind } from '@researchbase/domain/policy/shared';
import type { Annotation, HighlightCategory, Id, IdeaStatus } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { useSnap } from '../core';
import { CATEGORY_LABEL } from '../format';
import { IDEA_STATUSES } from '../screens/Ideas';

/** What a form holds, as the person types it. */
export interface Draft {
  projectId: Id;
  workId: Id;
  title: string;
  text: string;
  category: HighlightCategory;
  quote: string;
  page: string;
  settled: boolean;
  handout: boolean;
  date: string;
  presenterId: Id;
  handoutPageId: Id;
  archived: boolean;
  questions: string;
  /** For an idea: a new value on every change, so a change is seen by comparing values (D-148). */
  idea: SharedIdea;
}
/** What a form writes: a kind the group keeps, or an idea, which it keeps as a page (D-148, ADR 0061). */
export type FormKind = SharedKind | 'idea';
export type Writing = { kind: FormKind; start: Draft; draft: Draft } & ({ editing: SharedItem | SharedComment } | { on: Id } | { fresh: true });
/** The idea a form starts from when it writes something else, or a new idea. */
export const NO_IDEA: SharedIdea = Object.freeze({ status: 'proposed', fields: {}, workIds: [] }) as SharedIdea;
/** Whether a shared item is an idea. */
export const isIdea = (i: SharedItem | SharedComment): i is Extract<SharedItem, { kind: 'page' }> & { idea: SharedIdea } => 'kind' in i && i.kind === 'page' && !!i.idea;

export const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

/** A draft's field as the group keeps it. */
export function fieldOf(d: Draft, f: keyof SharedPatch): unknown {
  if (f === 'questions') return lines(d.questions);
  if (f === 'presenterId' || f === 'handoutPageId') return d[f] || null;
  // Written as the group keeps it: parts a later version added are dropped here (review R5-6k-01).
  if (f === 'idea') return sharedIdea(d.idea);
  return d[f];
}

const CATEGORIES: readonly HighlightCategory[] = ['question', 'claim', 'evidence', 'assumption', 'note'];
const START: Record<FormKind, { heading: string; action: string; change: string }> = {
  'shared-annotation': { heading: 'Share a note', action: 'Share the note', change: 'Change the note' },
  discussion: { heading: 'Start a discussion', action: 'Start the discussion', change: 'Change the discussion' },
  page: { heading: 'Write a page', action: 'Save the page', change: 'Change the page' },
  idea: { heading: 'Share an idea', action: 'Share the idea', change: 'Change the idea' },
  session: { heading: 'Plan a reading session', action: 'Plan the session', change: 'Change the reading session' },
  comment: { heading: 'Write a comment', action: 'Add the comment', change: 'Change the comment' },
};
const TEXT: Record<Exclude<FormKind, 'session' | 'idea'>, string> = { 'shared-annotation': 'Note', discussion: 'First comment', page: 'Text (Markdown)', comment: 'Comment' };

function complete(kind: FormKind, d: Draft, fresh: boolean): boolean {
  switch (kind) {
    case 'comment': return d.text.trim() !== '';
    case 'shared-annotation': return !fresh || (d.text + d.quote).trim() !== '';
    case 'session': return d.date !== '' && (!fresh || d.workId !== '');
    default: return d.title.trim() !== '';
  }
}

export function TalkForm({ core, workspaceId, writing, projects, view, paper, items, busy, onDraft, onSave, onCancel }: {
  core: Pick<RemoteCore, 'ownAnnotations'>; workspaceId: Id; writing: Writing; projects: readonly GroupProject[]; view: GroupLibraryView; paper: { id: Id } | null; items: readonly SharedItem[]; busy: boolean; onDraft: (d: Draft) => void; onSave: () => void; onCancel: () => void;
}) {
  const { kind, draft: d } = writing;
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => { form.current?.querySelector<HTMLElement>('input, select, textarea')?.focus(); }, []);
  const fresh = 'fresh' in writing;
  const set = (p: Partial<Draft>) => onDraft({ ...d, ...p });
  const own = useOwnNotes(core, workspaceId, fresh && kind === 'shared-annotation' ? view.papers.find((p) => p.id === paper?.id) : undefined);
  const project = projects.find((p) => p.id === d.projectId);
  // An idea is not a handout (D-148).
  const pages = items.filter((i): i is Extract<SharedItem, { kind: 'page' }> => i.kind === 'page' && !i.idea && i.projectId === d.projectId && !i.removedBy);
  const papers = view.papers.filter((p) => p.places.some((x) => x.projectId === d.projectId)).sort((a, b) => a.title.localeCompare(b.title));
  const people = view.directory?.people ?? [];
  const ready = !busy && complete(kind, d, fresh) && (!fresh || project !== undefined);
  const words = 'editing' in writing ? { heading: START[kind].change, action: 'Save' } : START[kind];
  const seenBy = project && (project.visibility === 'group' ? 'Seen by everyone in the group.' : project.visibility === 'selected' ? `Seen by the members who see ${project.name}.` : `Only you see ${project.name} now; whoever is given it later sees this too.`);
  return (
    <form ref={form} className="callout stack" aria-label={words.heading} onSubmit={(e) => { e.preventDefault(); if (ready) onSave(); }}>
      <strong>{words.heading}</strong>
      {own.length > 0 && (
        <label className="field">Start from one of your own notes
          <select className="select" value="" onChange={(e) => { const n = own.find((x) => x.id === e.target.value); if (n) set({ category: n.category, text: n.text.slice(0, SHARED_TEXT_MAX), quote: sharedQuote(n.quote), page: n.page ? String(n.page) : '' }); }}>
            <option value="">Choose a note</option>
            {own.map((n) => <option key={n.id} value={n.id}>{(n.text || `“${n.quote}”`).replace(/\s+/g, ' ').slice(0, 90)}</option>)}
          </select>
          <span className="field-hint">Your note stays in your library as it is. Only what you see below is sent.</span>
        </label>
      )}
      {fresh && projects.length > 1 && (
        <label className="field">Project
          <select className="select" value={d.projectId} onChange={(e) => set({ projectId: e.target.value, handoutPageId: '', idea: { ...d.idea, workIds: [] } })}>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </label>
      )}
      {fresh && !paper && kind !== 'idea' && (
        <label className="field">{kind === 'session' ? 'Paper' : 'About a paper, if you like'}
          <select className="select" value={d.workId} onChange={(e) => set({ workId: e.target.value })}>
            <option value="">{kind === 'session' ? 'Choose a paper of the project' : 'No paper'}</option>
            {papers.map((p) => <option key={p.id} value={p.id}>{p.title || 'Untitled paper'}</option>)}
          </select>
        </label>
      )}
      {(kind === 'discussion' || kind === 'page' || kind === 'idea') && <label className="field">Title<input className="input" maxLength={SHARED_TITLE_MAX} value={d.title} onChange={(e) => set({ title: e.target.value })} /></label>}
      {kind === 'shared-annotation' && (
        <label className="field">Kind of note
          <select className="select" value={d.category} onChange={(e) => set({ category: e.target.value as HighlightCategory })}>{CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</select>
        </label>
      )}
      {kind === 'idea' && <IdeaFields idea={d.idea} papers={papers} onChange={(idea) => set({ idea })} />}
      {kind !== 'session' && kind !== 'idea' && (kind !== 'discussion' || fresh) && (
        <label className="field">{TEXT[kind]}
          <textarea className="textarea" rows={kind === 'page' ? 12 : 4} maxLength={kind === 'page' ? SHARED_PAGE_MAX : SHARED_TEXT_MAX} value={d.text} onChange={(e) => set({ text: e.target.value })} />
        </label>
      )}
      {kind === 'shared-annotation' && fresh && (
        <>
          <label className="field">Passage it is about
            <textarea className="textarea" rows={2} maxLength={5000} value={d.quote} onChange={(e) => set({ quote: e.target.value })} />
            <span className="field-hint">At most 300 characters of it are sent.</span>
          </label>
          <label className="field">Page in the paper<input className="input" type="number" min={1} max={100_000} step={1} style={{ width: 110 }} value={d.page} onChange={(e) => set({ page: e.target.value })} /></label>
        </>
      )}
      {kind === 'session' && (
        <>
          <label className="field">Date<input className="input" type="date" min="1900-01-01" max="9999-12-31" required style={{ width: 170 }} value={d.date} onChange={(e) => set({ date: e.target.value })} /></label>
          <label className="field">Who presents
            <select className="select" value={d.presenterId} onChange={(e) => set({ presenterId: e.target.value })}>
              <option value="">Not decided</option>
              {d.presenterId && !people.some((p) => p.id === d.presenterId) && <option value={d.presenterId}>Someone who left the group</option>}
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="field">Handout
            <select className="select" value={d.handoutPageId} onChange={(e) => set({ handoutPageId: e.target.value })}>
              <option value="">No page yet</option>
              {d.handoutPageId && !pages.some((p) => p.id === d.handoutPageId) && <option value={d.handoutPageId}>A page that was removed</option>}
              {pages.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </label>
          <label className="field">Questions to discuss, one on each line<textarea className="textarea" rows={3} maxLength={SHARED_TEXT_MAX} value={d.questions} onChange={(e) => set({ questions: e.target.value })} /></label>
        </>
      )}
      {kind === 'page' && fresh && <label className="check"><input type="checkbox" checked={d.handout} onChange={(e) => set({ handout: e.target.checked })} /> <span>It is a handout for readers of the paper</span></label>}
      {kind === 'discussion' && !fresh && <label className="check"><input type="checkbox" checked={d.settled} onChange={(e) => set({ settled: e.target.checked })} /> <span>Settled</span></label>}
      {kind === 'session' && !fresh && <label className="check"><input type="checkbox" checked={d.archived} onChange={(e) => set({ archived: e.target.checked })} /> <span>It is over</span></label>}
      <div className="row-wrap">
        <button type="submit" className="btn btn-sm btn-primary" disabled={!ready}>{words.action}</button>
        <button type="button" className="btn btn-sm" onClick={onCancel}>Cancel</button>
        {seenBy && <span className="small muted">{seenBy}</span>}
      </div>
    </form>
  );
}

interface OwnNote { id: Id; category: HighlightCategory; text: string; quote: string; page: number | null }

/** The person's own notes on the paper, made while reading it here or on the same one in their library, to start a shared one from. */
function useOwnNotes(core: Pick<RemoteCore, 'ownAnnotations'>, workspaceId: Id, paper: GroupPaper | undefined): OwnNote[] {
  const { works, groupPapers } = useSnap();
  const [notes, setNotes] = useState<Annotation[]>([]);
  const same = useMemo(() => {
    if (!paper) return '';
    const marks = new Set(paperMarks(paper));
    const title = paper.title.trim().toLowerCase();
    const read = (groupPapers ?? []).filter((w) => w.group!.workspaceId === workspaceId && w.group!.workId === paper.id);
    const mine = works.filter((w) => paperMarks(w.work).some((m) => marks.has(m)) || (title !== '' && w.work.title.trim().toLowerCase() === title));
    return [...read, ...mine].map((w) => w.work.id).slice(0, 50).join(' ');
  }, [works, groupPapers, workspaceId, paper]);
  useEffect(() => {
    let current = true;
    // Without them the note is written from scratch.
    if (same) core.ownAnnotations(same.split(' ')).then((a) => { if (current) setNotes(a); }, () => undefined);
    return () => { current = false; };
  }, [core, same]);
  return notes.map((a) => ({ id: a.id, category: a.category, text: a.body, quote: 'quote' in a.anchor ? a.anchor.quote : '', page: a.anchor.page || null }));
}

/** The template of an idea, its status and the papers of the project it builds on (D-148, REQ-IDEA-02). */
function IdeaFields({ idea, papers, onChange }: { idea: SharedIdea; papers: readonly GroupPaper[]; onChange: (idea: SharedIdea) => void }) {
  const chosen = new Set(idea.workIds);
  const gone = idea.workIds.filter((id) => !papers.some((p) => p.id === id));
  return (
    <>
      <label className="field">Status
        <select className="select" value={idea.status} onChange={(e) => onChange({ ...idea, status: e.target.value as IdeaStatus })}>
          {IDEA_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </label>
      {IDEA_FIELDS.map(({ field, label, hint }) => (
        <label key={field} className="field">{label}
          <textarea className="textarea" rows={2} maxLength={SHARED_TEXT_MAX} value={idea.fields[field] ?? ''} onChange={(e) => onChange({ ...idea, fields: { ...idea.fields, [field]: e.target.value } })} />
          <span className="field-hint">{field === 'novelty' ? 'Why this has not been done. Provisional until someone checked it against a literature search.' : hint}</span>
        </label>
      ))}
      <fieldset className="stack" style={{ gap: 2 }}>
        <legend className="small">Papers of the project it builds on</legend>
        {papers.length === 0 && <span className="small muted">The project has no papers yet.</span>}
        <div className="stack" style={{ gap: 2, maxHeight: 180, overflow: 'auto' }}>
          {papers.map((p) => (
            <label key={p.id} className="check small">
              <input type="checkbox" checked={chosen.has(p.id)} disabled={!chosen.has(p.id) && chosen.size >= SHARED_IDEA_PAPERS}
                onChange={(e) => onChange({ ...idea, workIds: e.target.checked ? [...idea.workIds, p.id] : idea.workIds.filter((x) => x !== p.id) })} />
              <span>{p.title || 'Untitled paper'}</span>
            </label>
          ))}
        </div>
        {gone.length > 0 && <span className="small muted">{gone.length === 1 ? 'One paper it builds on is no longer in the project; it is left out when you save.' : `${gone.length} papers it builds on are no longer in the project; they are left out when you save.`}</span>}
      </fieldset>
    </>
  );
}
