import { useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { Dialog } from '../ui/components/Dialog';
import { useCore, useIsDemo, useSnap } from '../ui/core';
import { startTour } from './model';
import { TOURS } from './tours';

/** *Help › Tours* (ADR 0053 §3): every tour, its length, whether it was taken; *Start*, and forgetting what was kept. */
export function TourList({ onClose }: { onClose: () => void }) {
  const core = useCore();
  const snap = useSnap();
  const demo = useIsDemo();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const kept = snap.settings.tours ?? { done: [], declined: [] };
  // A tour that practises on papers needs some: one's own, or the example's.
  const noPapers = !demo && snap.works.length === 0;
  const start = (id: string) => { onClose(); startTour(id); };
  const addExample = async () => {
    setBusy(true);
    setProblem('');
    try {
      await core.addExample();
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : 'The example could not be added.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="Tours" onClose={onClose}>
      <p className="muted small">Each tour points at the real controls of one area. Do each step yourself, or choose <em>Show me</em>. Escape in the tour’s panel leaves it; F6 goes between the panel and the application.</p>
      {noPapers && (
        <p className="callout small">
          Some tours open a paper, and your library has none yet. The example adds four made-up papers to practise on; <em>Remove the example</em> in Settings takes them away again.{' '}
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void addExample()}>Add the example</button>
        </p>
      )}
      <ul className="tour-list">
        {TOURS.filter((t) => !demo || !t.appOnly).map((t) => (
          <li key={t.id} className="row-wrap">
            <span className="title">{t.title}</span>
            <span className="small muted">{t.minutes} min</span>
            {kept.done.includes(t.id) && <span className="small"><CheckCircle2 size={14} aria-hidden /> taken</span>}
            <span className="spacer" />
            <button type="button" className="btn btn-sm" aria-label={`Start the tour: ${t.title}`} disabled={noPapers && t.example} aria-describedby={noPapers && t.example ? `why-${t.id}` : undefined} onClick={() => start(t.id)}>Start</button>
            {noPapers && t.example && <span className="why-not small" id={`why-${t.id}`} role="note">Needs a paper: add the example first.</span>}
          </li>
        ))}
      </ul>
      {problem && <p className="callout small" role="alert">{problem}</p>}
      <div className="row-wrap">
        <span className="spacer" />
        <button type="button" className="btn btn-sm btn-ghost" disabled={kept.done.length + kept.declined.length === 0} aria-describedby={kept.done.length + kept.declined.length === 0 ? 'why-forget' : undefined} onClick={() => void core.updateSettings({ tours: { done: [], declined: [] } })}>Forget the tours taken and turned down</button>
        {kept.done.length + kept.declined.length === 0 && <span className="why-not small" id="why-forget" role="note">Nothing is kept yet.</span>}
      </div>
    </Dialog>
  );
}
