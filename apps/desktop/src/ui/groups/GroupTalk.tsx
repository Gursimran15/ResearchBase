import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarPlus, FileText, Lightbulb, MessageSquare, Pencil, Undo2 } from 'lucide-react';
import { mayEdit, type GroupLibraryView, type GroupProject } from '@researchbase/domain/groupLibrary';
import type { GroupView } from '@researchbase/domain/groups';
import { CHANGEABLE, sameIdea, type SharedChange, type SharedComment, type SharedIdea, type SharedItem, type SharedPatch, type SharedScope } from '@researchbase/domain/groupShared';
import { IDEA_FIELDS } from '@researchbase/domain/ideas/idea';
import type { Id } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { useSnap } from '../core';
import { CategoryMark, Pill } from '../components/bits';
import { Dialog } from '../components/Dialog';
import { CATEGORY_LABEL, relTime, shortDate } from '../format';
import { Markdown } from '../wiki/Markdown';
import { Confirm } from './GroupLibraryDialogs';
import { fieldOf, isIdea, lines, NO_IDEA, TalkForm, type Draft, type FormKind, type Writing } from './GroupTalkForm';
import { IDEA_STATUSES } from '../screens/Ideas';

export type GroupTalkCore = Pick<RemoteCore, 'groupShared' | 'groupSharedChange' | 'ownAnnotations' | 'groupBorrow' | 'groupGiveBack'>;
/** `item`: what it was opened for. */
export type TalkAbout = { paper: { id: Id; title: string } } | { project: GroupProject; item?: Id };

const NAME: Record<FormKind, string> = { 'shared-annotation': 'note', discussion: 'discussion', page: 'page', comment: 'comment', session: 'reading session', idea: 'idea' };
const said = (e: unknown) => (e instanceof Error && e.message ? e.message : 'That did not work.');
const list = { listStyle: 'none', margin: 0, padding: 0 } as const;

/**
 * What a project's members say to each other: about one paper (`paper`), or the pages, ideas, discussions and reading
 * sessions of one project (`project`). What is written here goes to the members of that project, never anywhere else; notes of the
 * personal library stay there, and one of them is copied only as the person sees it in the form (REQ-SHR-06).
 */
export function GroupTalkDialog({ core, group, view, about, onClose }: { core: GroupTalkCore; group: GroupView; view: GroupLibraryView; about: TalkAbout; onClose: () => void }) {
  const snap = useSnap();
  const ws = group.workspaceId;
  const paper = 'paper' in about ? about.paper : null;
  const scopeId = 'paper' in about ? about.paper.id : about.project.id;
  const all = view.directory?.projects ?? [];
  const places = view.papers.find((p) => p.id === scopeId)?.places ?? [];
  const projects = all.filter((p) => (paper ? places.some((x) => x.projectId === p.id) : p.id === scopeId));
  // Who may write here at all; the server decides again.
  const writable = projects.filter((p) => mayEdit(p.role));
  const [items, setItems] = useState<SharedItem[] | null>(null);
  const [writing, setWriting] = useState<Writing | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState<{ do: 'remove' | 'let-go'; item: SharedItem | SharedComment; kind: FormKind } | { do: 'leave'; then: () => void } | null>(null);

  const ofPaper = paper !== null;
  const load = useCallback(async () => {
    const scope: SharedScope = ofPaper ? { workId: scopeId } : { projectId: scopeId };
    try {
      setItems(await core.groupShared(ws, scope));
    } catch (e) {
      setProblem(said(e));
    }
  }, [core, ws, ofPaper, scopeId]);
  /**
   * Words this computer does not keep are asked of the server while they are shown, and given back after (ADR 0024).
   * Under “metadata only” only when the person asks for them.
   */
  const keep = paper ? view.papers.find((p) => p.id === scopeId)?.keep : view.keeping?.projects[scopeId];
  const [away] = useState(() => (keep && !keep.words ? (keep.residency === 'metadata' ? 'asks' : 'comes') : null));
  const [round, setRound] = useState(away === 'comes' ? 1 : 0);
  const [fetched, setFetched] = useState<'asking' | 'here' | 'failed' | null>(round ? 'asking' : null);
  useEffect(() => {
    if (!round) return;
    const scope: SharedScope = ofPaper ? { workId: scopeId } : { projectId: scopeId };
    let shown = true;
    setFetched('asking');
    setProblem(null);
    core.groupBorrow(ws, scope).then(() => { if (shown) { setFetched('here'); void load(); } }, (e) => { if (shown) { setFetched('failed'); setProblem(said(e)); } });
    return () => {
      shown = false;
      void core.groupGiveBack(ws, scope).catch(() => undefined);
    };
  }, [core, ws, ofPaper, scopeId, round, load]);
  // Again whenever something in a group changed: an exchange may have brought something.
  useEffect(() => { void load(); }, [load, snap.groups]);

  const people = new Map((view.directory?.people ?? []).map((p) => [p.id, p.name]));
  const who = (id: Id) => (id === view.memberId ? 'You' : people.get(id) ?? 'Someone who left the group');
  const named = (id: Id) => projects.find((p) => p.id === id)?.name ?? ('project' in about && about.project.id === id ? about.project.name : 'a project');
  const titles = useMemo(() => new Map(view.papers.map((p) => [p.id, p.title || 'Untitled paper'])), [view.papers]);

  const run = async (c: SharedChange, done: string) => {
    setBusy(true);
    setProblem(null);
    setNote('');
    try {
      await core.groupSharedChange(ws, c);
      setNote(done);
      setWriting(null);
    } catch (e) {
      // What was written stays in the form.
      setProblem(said(e));
    }
    await load();
    setBusy(false);
  };
  const open = (kind: FormKind, into: { editing: SharedItem | SharedComment } | { on: Id } | { fresh: true }) => {
    const of = 'editing' in into ? (into.editing as Partial<Omit<Draft, 'page' | 'questions' | 'idea'>> & { page?: number | null; questions?: string[]; idea?: SharedIdea }) : {};
    const start: Draft = {
      projectId: of.projectId ?? writable[0]?.id ?? '', workId: paper?.id ?? '', title: of.title ?? '', text: of.text ?? '', category: of.category ?? 'question', quote: of.quote ?? '',
      page: of.page ? String(of.page) : '', settled: of.settled ?? false, handout: of.handout ?? false, date: of.date ?? '', presenterId: of.presenterId ?? '', handoutPageId: of.handoutPageId ?? '',
      archived: of.archived ?? false, questions: (of.questions ?? []).join('\n'), idea: of.idea ?? NO_IDEA,
    };
    setProblem(null);
    setNote('');
    opener.current = document.activeElement as HTMLElement | null;
    setWriting({ kind, start, draft: start, ...into });
  };
  const changed = writing !== null && (Object.keys(writing.draft) as (keyof Draft)[]).some((f) => writing.draft[f] !== writing.start[f]);
  /** Text not saved is given up only when the person says so. */
  const leave = (then: () => void) => (changed ? setSure({ do: 'leave', then }) : then());

  const save = () => {
    if (!writing) return;
    const { kind, start } = writing;
    // Papers that left the project since are left out, as the form says (D-148).
    const here = new Set(view.papers.filter((p) => p.places.some((x) => x.projectId === writing.draft.projectId)).map((p) => p.id));
    const d = kind === 'idea' ? { ...writing.draft, idea: { ...writing.draft.idea, workIds: writing.draft.idea.workIds.filter((w) => here.has(w)) } } : writing.draft;
    if ('editing' in writing) {
      // An idea saved as it was is no change (review R5-6j-08): compared as the group keeps it, not by object.
      const fields = CHANGEABLE[kind === 'idea' ? 'page' : kind].filter((f) => (f === 'idea' ? !sameIdea(d.idea, start.idea) : d[f as keyof Draft] !== start[f as keyof Draft]));
      if (!fields.length) return setWriting(null);
      const patch = Object.fromEntries(fields.map((f) => [f, fieldOf(d, f)])) as SharedPatch;
      // As the group keeps it, not as the form shows it.
      const seen = Object.fromEntries(fields.map((f) => [f, (writing.editing as unknown as Record<string, unknown>)[f]])) as SharedPatch;
      return void run({ do: 'edit', id: writing.editing.id, patch, seen }, 'Changed.');
    }
    if ('on' in writing) return void run({ do: 'comment', on: writing.on, text: d.text }, 'Comment added.');
    const { projectId } = d;
    const workId = d.workId || null;
    switch (kind) {
      case 'shared-annotation': return void run({ do: 'share-annotation', projectId, workId: workId!, category: d.category, text: d.text, quote: d.quote, page: d.page ? Number(d.page) : null }, 'Note shared.');
      case 'discussion': return void run({ do: 'start-discussion', projectId, workId, title: d.title, text: d.text }, 'Discussion started.');
      case 'page': return void run({ do: 'write-page', projectId, workId, title: d.title, text: d.text, handout: d.handout }, 'Page saved.');
      case 'idea': return void run({ do: 'write-idea', projectId, title: d.title, idea: d.idea }, 'Idea shared.');
      case 'session': return void run({ do: 'plan-session', projectId, workId: workId!, date: d.date, presenterId: d.presenterId || null, handoutPageId: d.handoutPageId || null, questions: lines(d.questions) }, 'Reading session planned.');
    }
  };

  const idle = !busy && writing === null;
  // Opened for one thing, it shows that one.
  const first = useRef('project' in about ? about.item : undefined);
  useEffect(() => {
    if (!first.current || !items?.some((i) => i.id === first.current)) return;
    const el = document.getElementById(`talk-${first.current}`);
    first.current = undefined;
    el?.focus();
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [items]);
  // The form takes the focus when it opens; once it is closed, the button it was opened with has it again (review M27-07).
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!idle) return;
    if (opener.current?.isConnected) opener.current.focus();
    opener.current = null;
  }, [idle]);
  const form = writing && (
    <TalkForm
      core={core} workspaceId={group.workspaceId} writing={writing} projects={writable} view={view} paper={paper} items={items ?? []} busy={busy}
      onDraft={(draft) => setWriting({ ...writing, draft })} onSave={save} onCancel={() => leave(() => { setWriting(null); setProblem(null); })}
    />
  );
  /** The form stands at what it is about; on its own at the top when that is gone, so nothing written is lost with it. */
  const formAt = writing && ('editing' in writing ? writing.editing.id : 'on' in writing ? writing.on : null);
  const shown = new Set((items ?? []).flatMap((i) => [i.id, ...i.comments.map((c) => c.id)]));
  const at = (id: Id) => (formAt === id ? form : null);

  const actions = (i: SharedItem | SharedComment, kind: FormKind) => (
    <div className="row-wrap">
      {i.may.comment && <button type="button" className="btn btn-sm" disabled={!idle} onClick={() => open('comment', { on: i.id })}>Comment</button>}
      {i.may.edit && <button type="button" className="btn btn-sm btn-ghost" disabled={!idle} onClick={() => open(kind, { editing: i })}>Edit</button>}
      {i.may.remove && <button type="button" className="btn btn-sm btn-ghost" disabled={!idle} onClick={() => setSure({ do: 'remove', item: i, kind })}>Remove…</button>}
      {i.may.restore && <button type="button" className="btn btn-sm" disabled={!idle} onClick={() => void run({ do: 'restore', id: i.id }, 'Brought back.')}><Undo2 size={12} aria-hidden /> Bring back</button>}
      {i.lost && <button type="button" className="btn btn-sm btn-ghost" disabled={!idle} onClick={() => setSure({ do: 'let-go', item: i, kind })}>Remove from this computer…</button>}
    </div>
  );
  const byline = (i: SharedItem | SharedComment) => (
    <span className="small muted">
      {who(i.authorId)} · <span title={i.createdAt}>{relTime(i.createdAt)}</span>
      {i.removedBy && ` · removed by ${i.removedBy === view.memberId ? 'you' : people.get(i.removedBy) ?? 'someone who left the group'}`}
    </span>
  );
  const unsent = (i: SharedItem | SharedComment) => i.lost ? <Pill tone="warn" title="The group’s server was restored from a backup that does not have it. Only its author can send it again.">Not on the server</Pill> : i.unsent && <Pill tone="warn" title="Changed here; the server does not have it yet">Not sent yet</Pill>;
  const card = (i: SharedItem) => (
    <li key={i.id}>
      <article id={`talk-${i.id}`} tabIndex={-1} className="stack" style={{ gap: 4, borderTop: '1px solid var(--border)', paddingTop: 8 }} aria-label={label(i)}>
        <div className="row-wrap">
          {i.kind === 'shared-annotation' ? <CategoryMark category={i.category} /> : <strong>{i.kind === 'session' ? `${shortDate(i.date)}: ${titles.get(i.workId) ?? 'a paper'}` : i.title}</strong>}
          {i.kind === 'page' && i.handout && <Pill tone="accent">Handout</Pill>}
          {isIdea(i) && <Pill tone="accent">Idea · {IDEA_STATUSES.find((x) => x.value === i.idea.status)?.label}</Pill>}
          {i.kind === 'discussion' && i.settled && <Pill tone="ok">Settled</Pill>}
          {i.kind === 'session' && i.archived && <Pill tone="muted">Over</Pill>}
          {projects.length > 1 && <Pill>{named(i.projectId)}</Pill>}
          {unsent(i)}
          {byline(i)}
        </div>
        {!paper && i.kind !== 'session' && i.workId && <div className="small muted">About “{titles.get(i.workId) ?? 'a paper'}”</div>}
        {i.kind === 'shared-annotation' && (i.quote ? <blockquote className="small" style={{ margin: 0 }}>“{i.quote}”{i.page !== null && ` (page ${i.page})`}</blockquote> : i.page !== null && <div className="small muted">Page {i.page}</div>)}
        {i.kind === 'shared-annotation' && i.text && <Words text={i.text} />}
        {isIdea(i) ? <IdeaFacts idea={i.idea} titles={titles} /> : i.kind === 'page' && (i.text ? <details><summary className="small">Read the page</summary><Markdown source={i.text} parts={false} /></details> : <span className="small muted">Nothing written yet.</span>)}
        {i.kind === 'session' && <SessionFacts i={i} who={who} pages={items ?? []} />}
        {actions(i, isIdea(i) ? 'idea' : i.kind)}
        {i.comments.length > 0 && (
          <ul className="stack" aria-label="Comments" style={{ ...list, marginLeft: 12, paddingLeft: 10, borderLeft: '2px solid var(--border)', gap: 6 }}>
            {i.comments.map((c) => (
              <li key={c.id} className="stack" style={{ gap: 2 }}>
                <div className="row-wrap">{byline(c)}{unsent(c)}</div>
                <Words text={c.text} />
                {actions(c, 'comment')}
                {at(c.id)}
              </li>
            ))}
          </ul>
        )}
        {at(i.id)}
      </article>
    </li>
  );
  const of = <K extends SharedItem['kind']>(kind: K) => (items ?? []).filter((i): i is Extract<SharedItem, { kind: K }> => i.kind === kind && !i.removedBy);
  const parts: [string, SharedItem[]][] = [
    ['Reading sessions', of('session').sort((a, b) => (a.date < b.date ? 1 : -1))],
    ['Discussions', of('discussion').sort((a, b) => Number(a.settled) - Number(b.settled))],
    ['Notes', of('shared-annotation')],
    ['Ideas', of('page').filter((i) => i.idea)],
    ['Pages', of('page').filter((i) => !i.idea)],
  ];
  const gone = (items ?? []).filter((i) => i.removedBy);
  return (
    <Dialog
      title={paper ? `The group on “${paper.title || 'Untitled paper'}”` : `Pages, ideas and reading group of ${named(scopeId)}`}
      size="lg"
      onClose={() => leave(onClose)}
      footer={<button type="button" className="btn" onClick={() => leave(onClose)}>Close</button>}
    >
      <div className="stack-lg">
        <p className="small" role="status">{note || (fetched === 'asking' ? 'Asking the group’s server for what was written…' : items || problem ? '' : 'Reading…')}</p>
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
        {away && fetched !== 'asking' && (
          <div className="row-wrap small">
            <span>{fetched === 'here' ? 'This computer does not keep what is written here: it goes when you close this.' : 'What the group wrote here is not kept on this computer.'}</span>
            {fetched !== 'here' && <button type="button" className="btn btn-sm" onClick={() => setRound(round + 1)}>{fetched === 'failed' ? 'Try again' : 'Show what was written'}</button>}
          </div>
        )}
        {projects.length === 0 && <div className="callout callout-warn small" role="alert">You no longer see this here.{changed && ' What you wrote cannot be saved here any more: copy what you want to keep before you close this.'}</div>}
        {writable.length > 0 && (
          <div className="row-wrap">
            <button type="button" className="btn btn-sm" disabled={!idle} onClick={() => open('discussion', { fresh: true })}><MessageSquare size={13} aria-hidden /> Start a discussion…</button>
            {paper && <button type="button" className="btn btn-sm" disabled={!idle} onClick={() => open('shared-annotation', { fresh: true })}><Pencil size={13} aria-hidden /> Share a note…</button>}
            <button type="button" className="btn btn-sm" disabled={!idle} onClick={() => open('page', { fresh: true })}><FileText size={13} aria-hidden /> Write a page…</button>
            {!paper && <button type="button" className="btn btn-sm" disabled={!idle} onClick={() => open('idea', { fresh: true })}><Lightbulb size={13} aria-hidden /> Share an idea…</button>}
            <button type="button" className="btn btn-sm" disabled={!idle} onClick={() => open('session', { fresh: true })}><CalendarPlus size={13} aria-hidden /> Plan a reading session…</button>
          </div>
        )}
        {writing && (formAt === null || !shown.has(formAt)) && form}
        {items && (!away || fetched === 'here') && projects.length > 0 && parts.every(([, l]) => !l.length) && !writing && <p className="muted">Nothing has been written here yet.</p>}
        {parts.filter(([, l]) => l.length > 0).map(([heading, l]) => (
          <section key={heading} aria-label={heading}>
            <h3>{heading}</h3>
            <ul className="stack" style={list}>{l.map(card)}</ul>
          </section>
        ))}
        {gone.length > 0 && (
          <details>
            <summary className="small">Removed ({gone.length})</summary>
            <ul className="stack" aria-label="Removed" style={list}>{gone.map(card)}</ul>
          </details>
        )}
      </div>
      {sure?.do === 'remove' && (
        <Confirm
          title={`Remove this ${NAME[sure.kind]}?`} action="Remove" busy={busy} problem={null} onClose={() => setSure(null)}
          onYes={() => { const { item } = sure; setSure(null); void run({ do: 'remove', id: item.id }, 'Removed.'); }}
        >
          {removal(sure.kind, sure.item.authorId === view.memberId)}
        </Confirm>
      )}
      {sure?.do === 'let-go' && (
        <Confirm
          title={`Remove this ${NAME[sure.kind]} from this computer?`} action="Remove from this computer" busy={busy} problem={null} onClose={() => setSure(null)}
          onYes={() => { const { item } = sure; setSure(null); void run({ do: 'let-go', id: item.id }, 'Removed from this computer.'); }}
        >
          The group’s server does not have it. It comes back only if its author sends it again.{'comments' in sure.item && sure.item.comments.length > 0 && ' The comments on it go too, yours included.'}
        </Confirm>
      )}
      {sure?.do === 'leave' && (
        <Confirm title="Discard what you wrote?" action="Discard" busy={false} problem={null} onClose={() => setSure(null)} onYes={() => { const { then } = sure; setSure(null); then(); }}>
          The text in the form was not saved.
        </Confirm>
      )}
    </Dialog>
  );
}

const COPIES = 'What someone copied or backed up before cannot be taken back.';

/** What removing means for the others, which depends on whose words they are. */
function removal(kind: FormKind, own: boolean): string {
  if (kind === 'page' || kind === 'idea' || kind === 'session') return 'It is marked as removed for everyone in the project. It can still be read under “Removed”, and whoever may edit the project can bring it back.';
  const along = kind === 'comment' ? '' : ', with the comments on it,';
  return own
    ? `It is taken away${along} from the other members’ computers when they next exchange. The project’s owner and admins can still read it; only you can bring it back. ${COPIES}`
    : `It is taken away${along} from the other members’ computers when they next exchange. Its author can still read it; only the project’s owner and admins can bring it back. ${COPIES}`;
}

const Words = ({ text }: { text: string }) => <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text}</div>;

function label(i: SharedItem): string {
  if (i.kind === 'shared-annotation') return `${CATEGORY_LABEL[i.category]}: ${(i.text || i.quote).slice(0, 80)}`;
  return i.kind === 'session' ? `Reading session on ${i.date}` : `${isIdea(i) ? 'Idea' : i.kind === 'page' ? 'Page' : 'Discussion'}: ${i.title}`;
}

function SessionFacts({ i, who, pages }: { i: Extract<SharedItem, { kind: 'session' }>; who: (id: Id) => string; pages: readonly SharedItem[] }) {
  const handout = pages.find((p) => p.id === i.handoutPageId);
  const presents = i.presenterId && who(i.presenterId);
  return (
    <div className="stack small" style={{ gap: 2 }}>
      {presents && <div>{presents === 'You' ? 'You present.' : `${presents} presents.`}</div>}
      {i.handoutPageId && <div>Handout: {handout?.kind === 'page' && !handout.removedBy ? handout.title : 'a page that was removed'}</div>}
      {i.questions.length > 0 && <ul aria-label="Questions to discuss" style={{ margin: 0 }}>{i.questions.map((q, k) => <li key={k}>{q}</li>)}</ul>}
    </div>
  );
}

/** An idea's template as written, and the papers it builds on by title (D-148). */
function IdeaFacts({ idea, titles }: { idea: SharedIdea; titles: ReadonlyMap<Id, string> }) {
  const written = IDEA_FIELDS.filter(({ field }) => idea.fields[field]?.trim());
  return (
    <details>
      <summary className="small">Read the idea</summary>
      {written.length === 0 && <p className="small muted">Nothing written yet but its title.</p>}
      <dl className="stack small" style={{ gap: 4, margin: 0 }}>
        {written.map(({ field, label }) => (
          <div key={field}>
            <dt><strong>{label}</strong>{field === 'novelty' && <span className="muted"> · provisional until checked against a literature search</span>}</dt>
            <dd style={{ margin: 0 }}><Words text={idea.fields[field]!} /></dd>
          </div>
        ))}
      </dl>
      {idea.workIds.length > 0 && (
        <ul className="small" aria-label="Papers it builds on" style={{ margin: '4px 0 0' }}>
          {idea.workIds.map((id) => <li key={id}>{titles.get(id) ?? 'A paper you do not see here'}</li>)}
        </ul>
      )}
    </details>
  );
}
