import { useCallback, useEffect, useRef, useState } from 'react';
import { Lock, Trash2, Users } from 'lucide-react';
import type { Annotation, AnnotationAudience } from '@researchbase/domain/types';
import type { Place } from '@researchbase/domain/pdftext';
import { isOfKind, PART_NAME, type KindFilter } from '@researchbase/domain/library/marks';
import { Avatar, Segmented } from '../../components/bits';
import { allKinds, AREA_SAID, KindMark, kindValue, nameOfKind } from '../marking';
import { memberInitials, memberName, relTime } from '../../format';
import { pieceLocation, useReader } from '../context';

type Whose = 'all' | 'mine' | 'group';

/** Your notes and the notes group members chose to share (private by default). */
export function NotesPanel({ focusId, filter: ofKind = 'all', onFilter }: { focusId: string | null; filter?: KindFilter; onFilter?: (f: KindFilter) => void }) {
  const r = useReader();
  const [filter, setFilter] = useState<Whose>('all');
  const all = r.snap.annotations.filter((a) => a.workId === r.wv.work.id);
  const list = all
    .filter((a) => (filter === 'mine' ? a.authorId === r.snap.me.id : filter === 'group' ? a.audience.kind === 'project' : true))
    .filter((a) => isOfKind(a, ofKind))
    .sort((a, b) => noteOrder(r, a) - noteOrder(r, b));
  const others = new Set(all.filter((a) => a.authorId !== r.snap.me.id).map((a) => a.authorId));
  return (
    <div className="guide">
      <section className="panel-section">
        <Segmented<Whose>
          label="Which notes"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `All (${all.length})` },
            { value: 'mine', label: 'Mine' },
            { value: 'group', label: 'Shared' },
          ]}
        />
        {onFilter && all.length > 0 && (
          <label className="row small" style={{ marginTop: 6 }}>Kind
            <select className="select select-sm" value={ofKind} onChange={(e) => onFilter(e.target.value as KindFilter)}>
              <option value="all">All kinds</option>
              {allKinds(r.kinds).map((k) => <option key={kindValue(k)} value={kindValue(k)}>{nameOfKind(k)}</option>)}
            </select>
          </label>
        )}
        {others.size > 0 && (
          <p className="small muted" style={{ marginTop: 6 }}>
            Shared by {[...others].map((id) => memberName(r.snap, id)).join(', ')}. Notes are private unless their author shares them with a project.
          </p>
        )}
      </section>
      {list.length === 0 && <p className="panel-section small muted">{all.length ? 'No notes here with this choice.' : 'No notes yet. Select text in the paper, or take a tool above it: Highlight, Underline, Note, or Region for a figure.'}</p>}
      {list.map((a) => (
        <NoteCard key={a.id} a={a} focused={a.id === focusId} />
      ))}
      <DeletedMarks />
    </div>
  );
}

/**
 * The paper's deleted marks, one's own, latest first (REQ-RDR-12, ADR 0059): a mark deleted or erased can be brought
 * back here after its undo is gone. A mark one made and then took back by *Undo* is not listed.
 */
function DeletedMarks() {
  const r = useReader();
  const workId = r.wv.work.id;
  const [gone, setGone] = useState<Annotation[] | null>(null);
  const [said, setSaid] = useState('');
  const load = useCallback(() => { r.core.deletedMarks(workId).then(setGone, (e: unknown) => setSaid(e instanceof Error ? e.message : String(e))); }, [r.core, workId]);
  // Read again while it is open, whenever the paper's marks change: a mark deleted or brought back in another place, or
  // by Undo, appears or leaves here at once (review R5-2-09).
  const [open, setOpen] = useState(false);
  const marks = r.snap.annotations;
  useEffect(() => { if (open) load(); }, [open, marks, load]);
  const back = async (a: Annotation) => {
    try {
      // A step of the paper's history like any other: Undo deletes it again (review R5-2-05).
      setSaid(await r.bringBack(a));
    } catch (e) {
      setSaid(e instanceof Error ? e.message : String(e));
    }
    load();
  };
  return (
    <details className="panel-section" onToggle={(e) => setOpen(e.currentTarget.open)}>
      {/* Read when it is opened: a click or Enter on the summary, before the details open. */}
      <summary className="small" onClick={(e) => { if (!(e.currentTarget.parentElement as HTMLDetailsElement).open) load(); }}>Deleted marks</summary>
      {said && <p className="small" role="status">{said}</p>}
      {gone === null ? <p className="small muted">Opening…</p> : gone.length === 0 ? <p className="small muted">No deleted marks in this paper.</p> : (
        <ul className="stack" aria-label="Deleted marks" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {gone.map((a) => {
            const what = 'quote' in a.anchor && a.anchor.quote ? `“${a.anchor.quote.slice(0, 80)}”` : 'area' in a.anchor && a.anchor.area ? 'A mark by area' : 'A region';
            return (
              <li key={a.id} className="row small" style={{ justifyContent: 'space-between', gap: 8 }}>
                <span>{what}{a.body ? ` — ${a.body.slice(0, 80)}` : ''} <span className="muted">· page {a.anchor.page}</span></span>
                {/* A name of its own for each, read out of a list of many (review R5-2-09). */}
                <button type="button" className="btn btn-sm" aria-label={`Bring back ${what}, page ${a.anchor.page}`} onClick={() => void back(a)}>Bring back</button>
              </li>
            );
          })}
        </ul>
      )}
    </details>
  );
}

/** Marks in the order of the paper. */
export function noteOrder(r: ReturnType<typeof useReader>, a: Annotation): number {
  const i = r.doc?.pieces.findIndex((p) => p.id === a.anchor.pieceId) ?? 0;
  return i * 100000 + ('start' in a.anchor ? a.anchor.start : 0);
}

function NoteCard({ a, focused }: { a: Annotation; focused: boolean }) {
  const r = useReader();
  const mine = a.authorId === r.snap.me.id;
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(a.body);
  const [reply, setReply] = useState('');
  // What the last change of place did, announced in the card (review M18-04).
  const [placeNews, setPlaceNews] = useState('');
  const quoteRef = useRef<HTMLButtonElement>(null);
  const isRegion = 'rect' in a.anchor;
  const short = 'quote' in a.anchor ? shortQuote(a.anchor.quote) : '';
  // On a PDF the Notes tab says which notes are not where they were made: their marks alone say it only to the eye
  // (review M8-01).
  const rel = r.placements.get(a.id);
  const placement =
    isRegion && r.pdf && a.anchor.versionId !== r.versionId
      ? { kind: 'missing', text: 'area' in a.anchor && a.anchor.area ? 'Not shown here: a mark by area has no words to be found again by in this version. Mark the place again here if you need it.' : 'Not shown here: it is on a part of a page of another version.' }
      : !rel || (rel.status === 'exact' && !rel.confirmed)
      ? null
      : rel.status === 'exact'
        ? { kind: 'confirmed', text: 'Placed where you confirmed it in this version.' }
        : rel.status === 'moved'
        ? { kind: 'moved', text: `Found again in this version on page ${rel.page}, not confirmed.` }
        : rel.status === 'ambiguous'
          ? { kind: 'ambiguous', text: `Not placed: its passage occurs ${rel.count} times in this version.` }
          : { kind: 'missing', text: 'Not placed: its passage is not found in this version.' };
  const audienceLabel = a.audience.kind === 'private' ? 'Private' : `Shared with ${r.snap.projects.find((p) => p.id === (a.audience as { projectId: string }).projectId)?.name ?? 'a project'}`;
  const setAudience = (v: string) => {
    const aud: AnnotationAudience = v === 'private' ? { kind: 'private' } : { kind: 'project', projectId: v };
    void r.core.updateAnnotation(a.id, { audience: aud });
  };
  return (
    <article className={`note-card panel-section ${focused ? 'is-focused' : ''}`} data-annotation={a.id} aria-label={`Note by ${memberName(r.snap, a.authorId)}`}>
      <div className="row">
        <Avatar initials={memberInitials(r.snap, a.authorId)} title={memberName(r.snap, a.authorId)} size={20} />
        <span className="small strong">{mine ? 'You' : memberName(r.snap, a.authorId)}</span>
        <KindMark kind={a} kinds={r.kinds} />
        <span className="spacer" />
        <span className="small muted" title={a.createdAt}>
          {relTime(a.createdAt)}
        </span>
      </div>
      <button type="button" className="quote" ref={quoteRef} onClick={() => r.jumpTo(a.anchor.pieceId, 'quote' in a.anchor ? a.anchor.quote : undefined, a.id)}>
        {'quote' in a.anchor ? `“${a.anchor.quote}”` : 'area' in a.anchor && a.anchor.area ? AREA_SAID : a.part && a.part !== 'other' ? PART_NAME[a.part] : r.pdf ? 'Part of a page' : 'Region of a figure or table'}
        <span className="loc">
          {pieceLocation(r.doc, a.anchor.pieceId)}
          {isRegion ? ('area' in a.anchor && a.anchor.area ? ' · by area' : ' · region') : ''}
        </span>
      </button>
      {a.fromAi && <div className="small muted">Proposed by a model ({a.fromAi.model}), kept by you.</div>}
      {placement && (
        <div className="small muted note-placement" data-placement={placement.kind}>
          {placement.text}
        </div>
      )}
      {rel && rel.status === 'exact' && rel.confirmed && r.versionId && (
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          aria-label={`Choose another place for “${short}”`}
          onClick={() => {
            const versionId = r.versionId!;
            r.core.withdrawAnnotationPlace(a.id, versionId).then(
              () => {
                // This button goes away with the confirmation: focus stays in the card (review M19-13).
                setPlaceNews('Confirmation withdrawn: choose its place again.');
                quoteRef.current?.focus();
              },
              (e: unknown) => setPlaceNews(e instanceof Error ? e.message : 'The confirmation could not be withdrawn.'),
            );
          }}
        >
          Choose another place
        </button>
      )}
      {rel && (rel.status === 'moved' || rel.status === 'ambiguous') && (
        <ConfirmPlace
          a={a}
          rel={rel}
          short={short}
          onConfirmed={(page) => {
            // The controls pressed go away with the confirmation: focus stays in the card (review M18-04).
            setPlaceNews(`Place confirmed on page ${page}.`);
            quoteRef.current?.focus();
          }}
        />
      )}
      <div className="small muted" role="status">
        {placeNews}
      </div>
      {editing ? (
        <div className="stack">
          <textarea className="textarea" rows={3} aria-label="Note text" value={body} onChange={(e) => setBody(e.target.value)} />
          <div className="row">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                void r.changeMark(a, { body });
                setEditing(false);
              }}
            >
              Save
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        a.body && <div className="note-body">{a.body}</div>
      )}
      {a.replies.map((rp) => (
        <div key={rp.id} className="note-reply small">
          <strong>{memberName(r.snap, rp.authorId)}</strong> {rp.body}
        </div>
      ))}
      <div className="row-wrap small" style={{ marginTop: 4 }}>
        {mine ? (
          <>
            <label className="sr-only" htmlFor={`aud-${a.id}`}>
              Who can see this note
            </label>
            <span aria-hidden>{a.audience.kind === 'private' ? <Lock size={12} /> : <Users size={12} />}</span>
            <select id={`aud-${a.id}`} className="select select-sm" value={a.audience.kind === 'private' ? 'private' : a.audience.projectId} onChange={(e) => setAudience(e.target.value)}>
              <option value="private">Private</option>
              {r.groupProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  Share with {p.name}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditing(true)}>
              Edit
            </button>
            <button type="button" className="btn btn-sm btn-ghost" title="Kind, colour, underline" onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); r.openMark(a.id, { left: b.left, right: b.right, top: b.top, bottom: b.bottom }); }}>
              Change…
            </button>
            <button type="button" className="icon-btn" aria-label="Delete note" onClick={() => void r.removeMark(a.id)}>
              <Trash2 size={13} />
            </button>
          </>
        ) : (
          <span className="muted">{audienceLabel}</span>
        )}
      </div>
      {a.audience.kind === 'project' && (
        <form
          className="row"
          style={{ marginTop: 4 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (reply.trim()) void r.core.replyAnnotation(a.id, reply.trim());
            setReply('');
          }}
        >
          <input className="input input-sm grow" aria-label="Reply" placeholder="Reply…" value={reply} onChange={(e) => setReply(e.target.value)} />
        </form>
      )}
    </article>
  );
}

/**
 * Confirming where a note made on another version is in this one (B-43, K-61): the passage found again, or one of
 * the places of a passage found several times. The note keeps its original anchor; the place confirmed is kept beside
 * it for this version.
 */
function ConfirmPlace({ a, rel, short, onConfirmed }: { a: Annotation; rel: { status: 'moved'; page: number; start: number; end: number } | { status: 'ambiguous'; count: number; places: Place[] }; short: string; onConfirmed: (page: number) => void }) {
  const r = useReader();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const versionId = r.versionId;
  if (!versionId || !r.pdf) return null;
  const confirm = (place: Place) => {
    setProblem(null);
    r.core.confirmAnnotationPlace(a.id, { versionId, page: place.page, start: place.start, end: place.end }).then(
      () => onConfirmed(place.page),
      (e: unknown) => setProblem(e instanceof Error ? e.message : 'The place could not be confirmed.'),
    );
  };
  const excerpt = (p: Place) => {
    const text = r.pdf?.map.pages[p.page - 1]?.text ?? '';
    const before = text.slice(Math.max(0, p.start - 30), p.start).replace(/\s+/g, ' ');
    const after = text.slice(p.end, p.end + 30).replace(/\s+/g, ' ');
    return `…${before}[${text.slice(p.start, p.end).replace(/\s+/g, ' ')}]${after}…`;
  };
  return (
    <div className="confirm-place">
      {rel.status === 'moved' ? (
        <div className="row">
          <button type="button" className="btn btn-sm btn-ghost" aria-label={`Show where “${short}” is found`} onClick={() => r.showPlace(rel)}>
            Show
          </button>
          <button type="button" className="btn btn-sm" aria-label={`Confirm the place of “${short}”`} onClick={() => confirm(rel)}>
            Confirm place
          </button>
        </div>
      ) : (
        <>
          <button type="button" className="btn btn-sm" aria-expanded={open} aria-label={`Choose the place of “${short}”`} onClick={() => setOpen((o) => !o)}>
            Choose its place
          </button>
          {open && (
            <ol className="confirm-place-list" aria-label="Places of this passage in this version">
              {rel.places.map((p, i) => (
                <li key={`${p.page}:${p.start}`}>
                  <span className="small">
                    Page {p.page}: <span className="muted">{excerpt(p)}</span>
                  </span>
                  <span className="row">
                    <button type="button" className="btn btn-sm btn-ghost" aria-label={`Show place ${i + 1} of ${rel.places.length}, page ${p.page}`} onClick={() => r.showPlace(p)}>
                      Show
                    </button>
                    <button type="button" className="btn btn-sm" aria-label={`Confirm place ${i + 1} of ${rel.places.length}, page ${p.page}`} onClick={() => confirm(p)}>
                      This one
                    </button>
                  </span>
                </li>
              ))}
              {rel.count > rel.places.length && <li className="small muted">And {rel.count - rel.places.length} more not listed. Select the passage and make a new note instead.</li>}
            </ol>
          )}
        </>
      )}
      {problem && (
        <div className="small" role="alert">
          {problem}
        </div>
      )}
    </div>
  );
}

/** A note's first words, to tell its controls apart from other notes' (review M18-04). */
function shortQuote(quote: string): string {
  const words = quote.replace(/\s+/g, ' ').trim().split(' ');
  return words.length > 6 ? `${words.slice(0, 6).join(' ')}…` : words.join(' ');
}
