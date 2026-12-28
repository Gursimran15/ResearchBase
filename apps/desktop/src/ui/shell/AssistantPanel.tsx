import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { AiPlaceView, AiResult } from '@researchbase/domain/client';
import type { Id } from '@researchbase/domain/types';
import { isRemote } from '../../remote/remoteCore';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { openablePaper } from '../format';
import { useAiSender, useSender } from '../reader/SendDialog';
import { useOpenVersion } from '../reader/openVersion';
import { pickVersion } from '../reader/pdf/usePdfPaper';
import { AiProvider } from '../screens/AiProvider';
import { WhyNot } from '../components/WhyNot';

/** One question and what came of it, kept while the panel is open and never sent again (ADR 0051 §7). */
interface Turn { id: number; question: string; about: string | null; answer?: string; kept?: readonly Id[]; problem?: string; notice?: string }

/**
 * The assistant beside every area (Run 4 W4.4, REQ-AI-13): it uses the model set up in Settings through the same
 * preparation, preview and rules as the reader. It asks about the open paper, or a question with no paper; the window
 * passes ids and the words typed only, and the core assembles every text.
 */
/** The questions and answers of this run of the window (review R4-M7b-02). */
let keptTurns: Turn[] = [];
/** For tests: a window that starts again. */
export const forgetTurns = () => { keptTurns = []; };

export function AssistantPanel({ onClose }: { onClose: () => void }) {
  const core = useCore();
  const remote = isRemote(core) ? core : null;
  const snap = useSnap();
  const nav = useNav();
  const [tab, setTab] = useState<'ask' | 'connection'>('ask');
  const [question, setQuestion] = useState('');
  // Kept in the window while ResearchBase runs, so that closing the panel loses no answer (review R4-M7b-02).
  const [turns, setTurns] = useState<Turn[]>(() => keptTurns);
  useEffect(() => { keptTurns = turns; }, [turns]);
  const [busy, setBusy] = useState(false);
  const [withPaper, setWithPaper] = useState(true);
  const box = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);
  const before = useRef<HTMLElement | null>(null);
  const t = nav.active.target;
  const paper = t.kind === 'paper' ? openablePaper(snap, t.workId) : undefined;
  // The version on screen in the reader, else the one the reader opens by itself (review R4-M7-04).
  const onScreen = useOpenVersion(paper?.work.id);
  const picked = paper ? pickVersion(paper, null) : null;
  const version = onScreen ?? (picked && 'versionId' in picked ? picked.versionId : null);
  const about = paper && withPaper ? paper : undefined;
  // The paper's own path, as in the reader: its rules, its preview, its Pass 2 scope.
  const onPaper = useAiSender(remote, about?.work.id ?? '', about ? version : null);
  const prepareFree = useMemo(() => (remote ? (q: string) => remote.prepareAiQuestion(q) : null), [remote]);
  const free = useSender<string>(remote, prepareFree);
  const s = snap.settings;
  const provider = s.aiProvider;
  // Where a request goes, as the core decides it from the address and the model, not as declared (review R4-M7-02).
  const [place, setPlace] = useState<AiPlaceView | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setPlace(undefined);
    if (remote) void remote.aiPlace().then((p) => { if (live) setPlace(p); }, () => { if (live) setPlace(null); });
    return () => { live = false; };
  }, [remote, provider.kind, provider.endpoint, provider.model, s.aiEnabled]);
  const ready = s.aiEnabled && provider.kind !== 'none';

  useEffect(() => {
    before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // The first control in every state, also without a model (review R4-M7-05).
    (box.current ?? panel.current?.querySelector<HTMLElement>('[role="tabpanel"] button, [role="tabpanel"] a') ?? panel.current?.querySelector<HTMLElement>('[role="tab"]'))?.focus();
    return () => { before.current?.focus?.(); };
  }, []);
  // Escape closes it with the focus in it, or on nothing; elsewhere Escape is the view's own, such as the reader's find
  // box or tool (reviews R4-M7-05, R4-M7b-02). A dialog open takes Escape first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const at = document.activeElement;
      const mine = !at || at === document.body || !!panel.current?.contains(at);
      if (e.key !== 'Escape' || !mine || e.defaultPrevented || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // A new paper opened: it is offered again as what the question is about.
  useEffect(() => { setWithPaper(true); }, [paper?.work.id]);

  const ask = async () => {
    const q = question.trim();
    if (!q || busy) return;
    const id = Date.now();
    setBusy(true);
    setTurns((all) => [...all, { id, question: q, about: about?.work.title ?? null }]);
    let r: AiResult;
    try {
      r = about ? (version ? await onPaper.send({ kind: 'ask', pieceIds: [], question: q }) : { ok: false, reason: 'The text of this paper has not been read yet. Wait a moment, or ask without the paper.' }) : await free.send(q);
    } finally {
      setBusy(false);
    }
    // An answer about a paper is kept with it and read from what the core shows; one about no paper is only given here.
    setTurns((all) => all.map((x) => (x.id !== id ? x : r.ok ? { ...x, ...(r.said !== undefined ? { answer: r.said } : { kept: r.fragmentIds }), ...(r.notice ? { notice: r.notice } : {}) } : { ...x, problem: r.reason || 'Not sent.' })));
    // Kept when it was not sent, so that it can be sent after all (review R4-M7-14).
    if (r.ok) setQuestion('');
    box.current?.focus();
  };

  return (
    <aside className="assistant" aria-label="Assistant" ref={panel}>
      <header className="assistant-head">
        <h2 className="assistant-title">Assistant</h2>
        <button type="button" className="btn btn-ghost btn-sm" aria-label="Close the assistant" onClick={onClose}><X size={14} aria-hidden /></button>
      </header>
      <div role="tablist" aria-label="Assistant" className="row gap">
        <button type="button" role="tab" aria-selected={tab === 'ask'} aria-controls="assistant-tab" className={`btn btn-sm ${tab === 'ask' ? 'is-active' : ''}`} onClick={() => setTab('ask')}>Ask</button>
        <button type="button" role="tab" aria-selected={tab === 'connection'} aria-controls="assistant-tab" className={`btn btn-sm ${tab === 'connection' ? 'is-active' : ''}`} onClick={() => setTab('connection')}>Connection</button>
      </div>
      {tab === 'connection' ? (
        <div role="tabpanel" id="assistant-tab" aria-label="Connection" className="stack">
          {remote ? <AiProvider core={remote} /> : <p className="small muted">In this demonstration no model is used. The desktop application checks the model set up in Settings here.</p>}
        </div>
      ) : !remote || !ready ? (
        <div role="tabpanel" id="assistant-tab" aria-label="Ask" className="stack small">
          <p>{!remote ? 'In this demonstration no model is used, so the assistant cannot answer.' : !s.aiEnabled ? 'AI is turned off.' : 'No model is set up.'} Set one up in Settings › AI and privacy: a model on this computer keeps your text here and costs nothing.</p>
          {remote && <button type="button" className="btn btn-sm" onClick={() => nav.goArea('settings', { section: 'ai' })}>Open AI and privacy</button>}
          <p className="muted">With a Claude plan, use Claude Desktop instead: in Settings › AI and privacy, ResearchBase can let it read the papers your rules allow.</p>
        </div>
      ) : (
        <div role="tabpanel" id="assistant-tab" aria-label="Ask" className="stack">
          <ol className="assistant-turns" aria-label="Questions and answers" aria-live="polite">
            {turns.map((x) => (
              <li key={x.id} className="stack">
                <p className="small"><strong>You{x.about ? `, about “${x.about}”` : ''}:</strong> {x.question}</p>
                {x.answer !== undefined && <p className="small assistant-answer">{x.answer}</p>}
                {x.kept && <p className="small assistant-answer">{textOf(snap, x.kept) ?? 'The answer is kept with the paper: open it and look under Ask.'}</p>}
                {x.notice && <p className="small muted">{x.notice}</p>}
                {x.problem && <p className="small callout callout-warn" role="alert">{x.problem}</p>}
              </li>
            ))}
          </ol>
          {onPaper.shown}
          {free.shown}
          {about && (
            <p className="small">
              <span className="chip">About: {about.work.title}
                <button type="button" className="btn btn-ghost btn-sm" aria-label={`Ask without “${about.work.title}”`} onClick={() => setWithPaper(false)}><X size={12} aria-hidden /></button>
              </span>
            </p>
          )}
          {paper && !about && <p className="small"><button type="button" className="btn btn-sm" onClick={() => setWithPaper(true)}>Ask about “{paper.work.title}”</button></p>}
          <label className="small" htmlFor="assistant-question">{about ? 'Your question about this paper' : 'Your question (no paper goes with it)'}</label>
          <textarea id="assistant-question" ref={box} className="input" rows={3} value={question} maxLength={2000} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void ask(); } }} />
          <p className="small muted" data-testid="assistant-where">{whereText(place, !!about)}</p>
          <div className="row gap">
            <WhyNot when={!busy && !question.trim()} id="why-assistant-ask">Write a question first.</WhyNot>
            <button type="button" className="btn btn-primary btn-sm" aria-describedby={!busy && !question.trim() ? 'why-assistant-ask' : undefined} disabled={busy || !question.trim()} onClick={() => void ask()}>{busy ? 'Asking…' : 'Ask (Ctrl+Enter)'}</button>
          </div>
        </div>
      )}
    </aside>
  );
}

/** The line under the question, from the place the core decides (review R4-M7-02). */
export function whereText(place: AiPlaceView | null | undefined, aboutPaper: boolean): string {
  if (place === undefined) return 'Finding out where it would go…';
  if (place === null) return 'Where it would go cannot be told: the model in Settings › AI and privacy has no usable address or name. Nothing is sent.';
  const rules = `under your rules${aboutPaper ? ' and the paper’s' : ''}`;
  const to = place.place === 'local' ? `this computer, ${place.model}` : place.place === 'lab' ? `your institution’s server ${place.host}, ${place.model}` : `a cloud service at ${place.host}, ${place.model}`;
  const leaves = place.place === 'cloud' ? ' It leaves this computer, and if the service charges for use, it costs money.' : '';
  return `It goes to ${to}, ${rules}.${leaves} Before it is sent you see exactly what goes, unless you chose not to for that place.`;
}
/** The text of an answer the core kept for the paper, where it may be shown. */
function textOf(snap: ReturnType<typeof useSnap>, ids: readonly Id[]): string | undefined {
  const found = snap.aiFragments.filter((f) => ids.includes(f.id) && f.kind === 'answer').map((f) => f.text);
  return found.length ? found.join('\n\n') : undefined;
}
