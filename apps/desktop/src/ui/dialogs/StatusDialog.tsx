import { useState } from 'react';
import { isConfirmed } from '@researchbase/domain/ai/privacy';
import type { PublicationStatus, Work } from '@researchbase/domain/types';
import { Dialog } from '../components/Dialog';
import { plural } from '../format';
import { useCore } from '../core';
import { STATUS_OPTIONS } from './WorkDetailsDialog';

/** A person says of several papers what they are: each as it stands now, or one status for all (U-24). */
export function StatusDialog({ works, unpublished, onClose }: { works: Work[]; /** Asks which of them are unpublished: none is ticked at first. */ unpublished?: boolean; onClose: () => void }) {
  const core = useCore();
  // Those chosen when it opened: what is confirmed is what was listed.
  const [listed] = useState(works);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(unpublished ? [] : works.map((w) => w.id)));
  const papers = listed.filter((w) => ticked.has(w.id));
  const open = papers.filter((w) => w.status !== 'unknown' && !isConfirmed(w));
  const unknown = papers.filter((w) => w.status === 'unknown').length;
  const [choice, setChoice] = useState<PublicationStatus | 'each' | null>(unpublished ? 'unpublished' : open.length ? 'each' : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!choice) return;
    setBusy(true);
    setError(null);
    try {
      await core.setPublicationStatus((choice === 'each' ? open : papers).map((w) => w.id), choice === 'each' ? null : choice);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The status could not be saved.');
      setBusy(false);
    }
  };
  const label = (s: PublicationStatus) => STATUS_OPTIONS.find((x) => x.value === s)!.label;
  // A status that would be overwritten although it keeps the paper here is named, so that nobody opens one unseen.
  const opened = choice === 'published' || choice === 'accepted' || choice === 'preprint' ? papers.filter((w) => w.status === 'unpublished' || w.status === 'under-review') : [];
  return (
    <Dialog
      title={unpublished ? 'Are some of these unpublished?' : `Publication status of ${plural(listed.length, 'paper')}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" data-why="label" disabled={busy || !choice || !papers.length || (choice === 'each' && !open.length)} onClick={() => void save()}>{!papers.length ? 'Tick the papers' : choice === null ? 'Choose a status' : choice === 'each' ? `Confirm ${plural(open.length, 'paper')}` : `Set ${plural(papers.length, 'paper')} to ${label(choice)}`}</button>
        </>
      }
    >
      <p className="small">A status from Zotero, a file or a lookup is shown, but counts only once you confirm it. Until then the text of a paper goes only to a model on this computer.</p>
      {listed.length > 0 && (
        <details className="small" open={unpublished || listed.length <= 3}>
          <summary>Which papers</summary>
          <ul aria-label="Which papers" style={{ maxHeight: 200, overflow: 'auto', listStyle: 'none', padding: 0 }}>{listed.map((w) => <li key={w.id}><label className="check"><input type="checkbox" checked={ticked.has(w.id)} onChange={(e) => setTicked((t) => { const n = new Set(t); if (e.target.checked) n.add(w.id); else n.delete(w.id); return n; })} /> <span>{w.title || 'Untitled'} <span className="muted">({w.status === 'unknown' ? 'no status' : `${label(w.status).toLowerCase()}${isConfirmed(w) ? ', confirmed' : ''}`})</span></span></label></li>)}</ul>
        </details>
      )}
      <div className="stack" role="radiogroup" aria-label="Publication status">
        {open.length > 0 && (
          <label className="check">
            <input type="radio" name="status-choice" checked={choice === 'each'} onChange={() => setChoice('each')} />
            <span>
              Each is what it says now
              <span className="small muted"> ({STATUS_OPTIONS.map((s) => [s.label, open.filter((w) => w.status === s.value).length] as const).filter(([, n]) => n).map(([l, n]) => `${n} ${l.toLowerCase()}`).join(', ')}{unknown ? `; ${unknown} without a status stay as they are` : ''})</span>
            </span>
          </label>
        )}
        {STATUS_OPTIONS.map((s) => (
          <label key={s.value} className="check">
            <input type="radio" name="status-choice" checked={choice === s.value} onChange={() => setChoice(s.value)} /> <span>All: {s.label}</span>
          </label>
        ))}
      </div>
      {opened.length > 0 && (
        <div className="callout callout-warn small" role="alert">
          {plural(opened.length, 'paper')} among these {opened.length === 1 ? 'is' : 'are'} marked as not public: {opened.slice(0, 5).map((w) => `“${(w.title || 'Untitled').slice(0, 60)}”`).join(', ')}{opened.length > 5 ? ' and others' : ''}. After this, their text may go to a cloud model where your settings allow it.
        </div>
      )}
      {error && <p className="callout callout-warn small" role="alert">{error}</p>}
    </Dialog>
  );
}
