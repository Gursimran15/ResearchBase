import { useCallback, useEffect, useState } from 'react';
import { proposalsOf, theSure, type CompletionAnswer, type CompletionFound, type CompletionView } from '@researchbase/domain/library/complete';
import type { ReadProposal } from '@researchbase/domain/library/readDetails';
import type { Author, Id, Work } from '@researchbase/domain/types';
import { isRemote } from '../../remote/remoteCore';
import { useCore } from '../core';
import { authorsFull } from '../format';
import { FIELD_NAME, shownValue } from './pdfSays';

/** What the services said about papers, asked for while a lookup runs. `again` begins to ask once one was started. */
export function useCompletion(): { view: CompletionView | null; again: () => void; forget: (ids: Id[]) => void; stop: () => void } {
  const core = useCore();
  const remote = isRemote(core) ? core : null;
  const [view, setView] = useState<CompletionView | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!remote) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const look = async () => {
      const v = await remote.completion().catch(() => null);
      if (!live) return;
      if (v) setView(v);
      if (v?.running) timer = setTimeout(() => void look(), 700);
    };
    void look();
    return () => { live = false; clearTimeout(timer); };
  }, [remote, round]);
  const again = useCallback(() => setRound((n) => n + 1), []);
  return {
    view, again,
    forget: (ids) => { if (remote) void remote.forgetCompletion(ids).then(again, () => undefined); },
    stop: () => { if (remote) void remote.stopCompletion().then(again, () => undefined); },
  };
}

/** All that an answer gives and may be filled in at once: empty fields, and details nobody has checked. */
export const sureOf = (w: Work, f: CompletionFound | undefined): ReadProposal[] => {
  const a = f && theSure(f.answers);
  return a ? proposalsOf(w, a).filter((p) => p.sure) : [];
};

const had = (w: Work, p: ReadProposal): string => {
  const v = w[p.field];
  return v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) ? 'nothing' : p.field === 'authors' || p.field === 'editors' ? authorsFull(v as Author[]) : shownValue({ ...p, value: v as string });
};

/** What the services say about one paper: each value with the one it would replace. `w` is the paper as the form has it now. */
export function ServicesSay({ w, found, onUse, onForget, onByTitle }: { w: Work; found: CompletionFound | undefined; onUse: (ps: ReadProposal[]) => void; onForget: () => void; onByTitle: () => void }) {
  if (!found) return null;
  if (found.state !== 'found') {
    return (
      <p className="small muted" style={{ margin: '4px 0 0' }}>
        {found.message} {found.state === 'nothing' && found.how !== 'title' && <button type="button" className="link-btn" onClick={onByTitle}>Look it up by title…</button>}
      </p>
    );
  }
  const sure = theSure(found.answers);
  const shown = sure ? [sure] : found.answers;
  return <>{shown.map((a, i) => <Answer key={i} w={w} a={a} name={w.title || 'this paper'} onUse={onUse} onForget={onForget} />)}</>;
}

function Answer({ w, a, name, onUse, onForget }: { w: Work; a: CompletionAnswer; name: string; onUse: (ps: ReadProposal[]) => void; onForget: () => void }) {
  const offers = proposalsOf(w, a);
  const r = a.record;
  const called = [a.sure ? '' : r.title, r.venue, r.year, r.doi ?? (r.arxiv && `arXiv ${r.arxiv}`)].filter(Boolean).join(' · ');
  return (
    <div className="pdf-says small" role="group" aria-label={`${a.source} about ${name}`}>
      <div><strong>{a.source}</strong> <span className="muted">{called}</span></div>
      {a.retracted && <div style={{ color: 'var(--warn)' }}>This paper was retracted.</div>}
      {a.doubts.map((d) => <div key={d} style={{ color: 'var(--warn)' }}>{d}</div>)}
      {a.version && <div style={{ color: 'var(--warn)' }}>{a.version}</div>}
      {!offers.length && <div className="muted">Nothing more to take over.</div>}
      {offers.length > 0 && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {offers.map((p) => (
            <li key={p.field}>
              <span className="muted">{FIELD_NAME[p.field]}:</span> {shownValue(p)} {!p.fills && <span className="muted">(here: {had(w, p)})</span>}{' '}
              <button type="button" className="link-btn" aria-label={`Use the ${FIELD_NAME[p.field]} from ${a.source}: ${shownValue(p)}`} onClick={() => onUse([p])}>Use</button>
            </li>
          ))}
        </ul>
      )}
      <span className="row" style={{ gap: 10 }}>
        {offers.length > 1 && <button type="button" className="link-btn" aria-label={`Use all ${offers.length} values of ${a.source} for ${name}`} onClick={() => onUse(offers)}>Use all {offers.length}</button>}
        {!a.sure && <button type="button" className="link-btn" aria-label={`This is not ${name}`} onClick={onForget}>Not this paper</button>}
      </span>
    </div>
  );
}
