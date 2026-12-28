import { useEffect, useRef, useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { Copy, Trash2, X } from 'lucide-react';
import { KIND_COLOURS, ownKindOf, PART_NAME, PARTS } from '@researchbase/domain/library/marks';
import type { MarkPatch } from '@researchbase/domain/client';
import type { AiFragment, Annotation, MarkPart } from '@researchbase/domain/types';
import { memberName } from '../format';
import { useReader } from './context';
import { KindMark, KindPicker, kindValue, markOfProposal, useBeside } from './marking';

export interface CardPlace { left: number; right: number; top: number; bottom: number }
const SWATCHES: readonly [string, string][] = [['#f2c744', 'yellow'], ['#5fb236', 'green'], ['#2ea8e5', 'blue'], ['#a28ae5', 'purple'], ['#e56eee', 'magenta'], ['#f19837', 'orange'], ['#ff6666', 'red'], ['#aaaaaa', 'grey']];

/** Opens where a mark was clicked: its kind, colour, note, copy, visibility and removal (U-25). A proposal of a model can be kept or set aside. */
export function MarkCard({ id, at, focus, onClose, onCopy }: { id: string; at: CardPlace; focus: boolean; onClose: () => void; onCopy: (quote: string, page: number) => void }) {
  const r = useReader();
  const ref = useRef<HTMLDivElement>(null);
  const a = r.snap.annotations.find((x) => x.id === id);
  const f = a ? undefined : r.snap.aiFragments.find((x) => x.id === id);
  const style = useBeside(ref, at, 'below', `${id}${a?.underline ?? ''}`);
  const close = () => {
    if (ref.current?.contains(document.activeElement)) document.querySelector<HTMLElement>('.doc-scroll')?.focus({ preventScroll: true });
    onClose();
  };
  const closing = useRef(close);
  closing.current = close;
  useEffect(() => {
    if (focus) ref.current?.querySelector<HTMLElement>('button, textarea, select')?.focus();
  }, [id, focus]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      closing.current();
    };
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) closing.current(); };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey, true); document.removeEventListener('mousedown', onDown); };
  }, []);
  useEffect(() => { if (!a && !f) closing.current(); }, [a, f]);
  if (!a && !f) return null;
  return (
    <div ref={ref} className="mark-card" role="dialog" aria-label={a ? 'This mark' : 'A proposal of a model'} style={style}>
      {a ? <Own a={a} onClose={close} onCopy={onCopy} /> : <Proposed f={f!} onClose={close} />}
    </div>
  );
}

function Own({ a, onClose, onCopy }: { a: Annotation; onClose: () => void; onCopy: (quote: string, page: number) => void }) {
  const r = useReader();
  const mine = a.authorId === r.snap.me.id;
  const kinds = r.kinds;
  const [body, setBody] = useState(a.body);
  const [said, setSaid] = useState('');
  const words = 'quote' in a.anchor ? a.anchor.quote : null;
  // From the mark as it is now, not as this card was last drawn: a change in between would make the step's stamp stale
  // and its undo refused (review R5-2-09).
  const change = (patch: MarkPatch, done = '') => r.changeMark(r.core.getSnapshot().annotations.find((x) => x.id === a.id) ?? a, patch).then(() => setSaid(done), (e: unknown) => setSaid(e instanceof Error ? e.message : 'This could not be saved.'));
  const save = () => { if (body !== a.body) void change({ body }, 'Note saved.'); };
  // What was written is kept also where the card is closed without a word about it.
  const last = useRef(save);
  last.current = save;
  const gone = useRef(false);
  useEffect(() => () => { if (!gone.current) last.current(); }, []);
  const colour = a.colour ?? ownKindOf(a, kinds)?.colour ?? (r.snap.settings.highlightColors ?? KIND_COLOURS)[a.category];
  return (
    <>
      <div className="row">
        <KindMark kind={a} kinds={kinds} />
        <span className="small muted">{mine ? (a.audience.kind === 'private' ? 'Yours, private' : 'Yours, shared') : `By ${memberName(r.snap, a.authorId)}`} · page {a.anchor.page}</span>
        <span className="spacer" />
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><X size={14} /></button>
      </div>
      {a.fromAi && <p className="small muted">Proposed by a model ({a.fromAi.model}) and kept by you.</p>}
      {a.from && <p className="small muted">From Zotero.</p>}
      {mine ? (
        <>
          <KindPicker label="Kind" value={kindValue(a)} kinds={a.own && !kinds.some((k) => k.id === a.own!.id) ? [...kinds, a.own] : kinds} onPick={(k) => void change(k.own ? { own: k.own } : { category: k.category })} />
          {'rect' in a.anchor && !a.anchor.area && (
            <label className="row small">What it is
              <select className="select select-sm" value={a.part ?? ''} onChange={(e) => void change({ part: (e.target.value || null) as MarkPart | null })}>
                <option value="">Not said</option>
                {PARTS.map((p) => <option key={p} value={p}>{PART_NAME[p]}</option>)}
              </select>
            </label>
          )}
          <div className="row-wrap" role="group" aria-label="Colour">
            <button type="button" className={`btn btn-sm ${a.colour ? '' : 'is-on'}`} aria-pressed={!a.colour} onClick={() => void change({ colour: null })}>Colour of its kind</button>
            {SWATCHES.map(([c, name]) => <button key={c} type="button" className={`swatch ${a.colour === c ? 'is-on' : ''}`} aria-pressed={a.colour === c} aria-label={`Colour ${name}`} title={name} style={{ background: c }} onClick={() => void change({ colour: c })} />)}
            <input type="color" aria-label="Another colour" title="Another colour" value={colour} onChange={(e) => void change({ colour: e.target.value })} />
          </div>
          {words !== null && (
            <div className="row" role="group" aria-label="How it is drawn">
              <button type="button" className={`btn btn-sm ${a.underline ? '' : 'is-on'}`} aria-pressed={!a.underline} onClick={() => void change({ underline: false })}>Highlight</button>
              <button type="button" className={`btn btn-sm ${a.underline ? 'is-on' : ''}`} aria-pressed={!!a.underline} onClick={() => void change({ underline: true })}>Underline</button>
            </div>
          )}
          <textarea className="textarea" rows={3} aria-label="Note" placeholder="Note (private unless you share it)" value={body} onChange={(e) => setBody(e.target.value)} onBlur={save} />
          {r.groupProjects.length > 0 && (
            <select className="select select-sm" aria-label="Who can see it" value={a.audience.kind === 'private' ? 'private' : a.audience.projectId} onChange={(e) => void change({ audience: e.target.value === 'private' ? { kind: 'private' } : { kind: 'project', projectId: e.target.value } })}>
              <option value="private">Only me (private)</option>
              {r.groupProjects.map((p) => <option key={p.id} value={p.id}>Members of {p.name}</option>)}
            </select>
          )}
        </>
      ) : a.body && <div className="note-body">{a.body}</div>}
      <div className="row-wrap">
        {words !== null && <button type="button" className="btn btn-sm" onClick={() => onCopy(words, a.anchor.page)}><Copy size={13} aria-hidden /> Copy</button>}
        {r.wv.group && <button type="button" className="btn btn-sm" title="A private mark is shared with the group in Discussion" onClick={() => { r.setRightTab('discussion'); onClose(); }}>Share…</button>}
        <span className="spacer" />
        {mine && <button type="button" className="btn btn-sm btn-danger-text" onClick={() => { gone.current = true; void r.removeMark(a.id); onClose(); }}><Trash2 size={13} aria-hidden /> Delete</button>}
      </div>
      <div className="small" role="status">{said}</div>
    </>
  );
}

function Proposed({ f, onClose }: { f: AiFragment; onClose: () => void }) {
  const r = useReader();
  const [said, setSaid] = useState('');
  const mark = markOfProposal(r, f);
  const run = (p: Promise<unknown>) => void p.then(onClose, (e: unknown) => setSaid(e instanceof Error ? e.message : 'This could not be saved.'));
  return (
    <>
      <div className="row">
        {f.category && <KindMark kind={{ category: f.category }} />}
        <span className="small muted">Proposed by a model ({f.model})</span>
        <span className="spacer" />
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><X size={14} /></button>
      </div>
      <p className="small">It is not yours until you keep it.</p>
      <div className="row">
        <WhyNot when={!mark} id="why-markcard-132">{'This suggestion has no place in the text to keep it at.'}</WhyNot>
        <button type="button" className="btn btn-sm btn-primary" aria-describedby={(!mark) ? 'why-markcard-132' : undefined} disabled={!mark} onClick={() => mark && run(r.addMarks([mark]))}>Keep as mine</button>
        <button type="button" className="btn btn-sm" onClick={() => run(r.core.decideFragment(f.id, 'rejected'))}>Set aside</button>
      </div>
      <div className="small" role="status">{said}</div>
    </>
  );
}
