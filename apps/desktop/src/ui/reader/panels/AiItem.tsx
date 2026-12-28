import { useState, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { awaitsStatus } from '@researchbase/domain/ai/privacy';
import type { AiFragment } from '@researchbase/domain/types';
import { AiHeader } from '../../components/bits';
import { StatusDialog } from '../../dialogs/StatusDialog';
import { pieceLocation, pieceName, useReader } from '../context';
import { isRemote, type RemoteCore } from '../../../remote/remoteCore';

/** What the labels of answers mean, in words everyone can reach: a `title` does not (review M33-05). Once in each guide. */
export function LabelsMean() {
  return <p className="small muted">“From the paper” means that the quoted words stand there; whether they support the answer is for you to check. “Background”, “Interpretation” and “Unverified” do not come from the paper.</p>;
}

/** One AI fragment: label, grounding, checked state and a one-step route to its source. */
export function AiItem({ f, children, hideText }: { f: AiFragment; children?: ReactNode; hideText?: boolean }) {
  const r = useReader();
  return (
    <div className="ai-block" data-fragment={f.id}>
      <AiHeader f={f} onToggleChecked={() => void r.core.setFragmentChecked(f.id, !f.checked)} />
      {!hideText && <div className="ai-text">{f.text}</div>}
      {f.quote && <QuoteButton pieceId={f.quote.pieceId} text={f.quote.text} verified={f.quote.verified} at={f.versionId && f.versionId !== r.versionId ? null : f.quote.at} />}
      {f.meta?.regionPage !== undefined && <MarkedPart f={f} />}
      {f.meta?.seen === true && <div className="small muted">Read off the picture. Nothing in the text confirms it: compare it with the page.</div>}
      {f.grounding === 'background' && f.meta?.source && <div className="small muted">Source, as the model names it: {String(f.meta.source)}</div>}
      {children}
      {isRemote(r.core) && <RemoveAnswer core={r.core} id={f.id} />}
    </div>
  );
}

/** An answer to a question with a picture: no model has to say so, and one step leads to the part that was marked (review M35-03). */
function MarkedPart({ f }: { f: AiFragment }) {
  const r = useReader();
  const page = Number(f.meta?.regionPage);
  const [x, y, w, h] = String(f.meta?.region ?? '').split(' ').map(Number);
  const there = f.versionId === r.versionId && !!r.pdf;
  return (
    <div className="small muted">
      Asked with a picture of a part of page {page}.{' '}
      {h !== undefined && <button type="button" className="link-btn" disabled={!there} title={there ? undefined : 'In another version of this paper'} onClick={() => r.showPart({ page, rect: { x: x!, y: y!, w: w!, h } })}>Show this part</button>}
    </div>
  );
}

/** Removes one answer from this computer. */
function RemoveAnswer({ core, id }: { core: RemoteCore; id: string }) {
  return (
    <div className="row">
      <span className="spacer" />
      <button type="button" className="link-btn small" title="Deletes it from this computer. A model service may have kept it." onClick={() => void core.removeFragments([id]).catch(() => undefined)}>Remove</button>
    </div>
  );
}

/** Saves a question and its answer as the reader's own note, once for what is shown (READ-PTWO-07). */
export function SaveNote({ save }: { save: () => Promise<void> }) {
  const [state, setState] = useState<'' | 'saving' | 'saved' | 'failed'>('');
  return (
    <div className="row small">
      <button type="button" className="btn btn-sm" disabled={state === 'saving' || state === 'saved'} onClick={() => { setState('saving'); save().then(() => setState('saved'), () => setState('failed')); }}>Save as my note</button>
      <span role="status">{state === 'saved' ? 'Saved in Notes, private.' : state === 'failed' ? 'The note could not be saved.' : ''}</span>
    </div>
  );
}

/** What came of a request: why it failed, or what to know about its answer. */
export function GenerateSaid({ g, kept, of }: { g: { error: string | null; note: string | null; last: string | null; status?: boolean }; kept?: boolean; of?: string }) {
  const { wv: { work } } = useReader();
  const [asking, setAsking] = useState(false);
  if ((!g.error && !g.note) || (of && of !== g.last)) return null;
  if (g.error && g.status) {
    return (
      <div className="callout small callout-warn" role="status">
        {awaitsStatus(work) ? <>{g.error} If it is public, say so and ask again.{' '}<button type="button" className="link-btn" onClick={() => setAsking(true)}>Set the status…</button></> : 'The status of this paper is set. Ask again.'}
        {asking && <StatusDialog works={[work]} onClose={() => setAsking(false)} />}
      </div>
    );
  }
  return <div className={`callout small ${g.error ? 'callout-warn' : 'callout-info'}`} role="status">{g.error ?? g.note}{g.error && kept ? ' Your draft is kept; nothing is retried automatically.' : ''}</div>;
}

/** `at`: its place in the open PDF version; null when it is in another version. */
export function QuoteButton({ pieceId, text, verified, at }: { pieceId: string; text: string; verified: boolean; at?: { page: number; start: number; end: number } | null | undefined }) {
  const r = useReader();
  // On a PDF the quotation is in a section and on a page of its own.
  const unit = at ? r.units.find((u) => u.id === r.unitsAt({ pieceId, ...at })[0]) : undefined;
  return (
    <button
      type="button"
      className={`quote ${verified ? '' : 'is-unverified'}`}
      disabled={verified && at === null}
      onClick={() => verified && (at ? r.showPlace(at) : r.jumpTo(pieceId, text))}
      title={!verified ? 'Quotation not found in the text' : at === null ? 'In another version of this paper' : 'Go to this passage'}
      aria-label={verified ? `Go to passage: ${text.slice(0, 80)}` : `Unverified quotation: ${text.slice(0, 80)}`}
    >
      “{text}”
      <span className="loc">
        {verified ? (
          at === null ? 'in another version' : at && unit ? (unit.kind === 'page' ? pieceName(unit) : `${pieceName(unit)}, p. ${at.page}`) : pieceLocation(r.doc, pieceId)
        ) : (
          <>
            <AlertTriangle size={11} aria-hidden /> Quotation not found in the text
          </>
        )}
      </span>
    </button>
  );
}

/** Explains why something is withheld (Pass 2 rule). */
export function Locked({ children }: { children: ReactNode }) {
  return (
    <div className="locked-note" role="note">
      <span aria-hidden>🔒</span>
      <div>{children}</div>
    </div>
  );
}

export function GenerateButton({ label, onClick, busy, disabled, reason }: { label: string; onClick: () => void; busy?: boolean; disabled?: boolean; reason?: string }) {
  return (
    <button type="button" className="btn btn-sm btn-ai" onClick={onClick} disabled={busy || disabled} title={disabled ? reason : __RB_DEMO__ ? 'Simulated AI: no model and no network' : 'AI'}>
      {busy ? 'Working…' : label}
    </button>
  );
}
