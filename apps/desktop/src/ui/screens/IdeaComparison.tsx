import { useMemo, useState } from 'react';
import { asWords } from '@researchbase/domain/ai/answer';
import { digest } from '@researchbase/domain/ai/pass3';
import { ideaText } from '@researchbase/domain/ideas/novelty';
import type { Idea, IdeaPoint } from '@researchbase/domain/types';
import { isRemote } from '../../remote/remoteCore';
import { Pill } from '../components/bits';
import { useCore, useSnap } from '../core';
import { plural, relTime } from '../format';
import { useNav } from '../nav';
import { useSender } from '../reader/SendDialog';

const RELATION: Record<IdeaPoint['relation'], string> = { same: 'Says the same', close: 'Comes close', differs: 'Differs' };

/**
 * A model compares the idea with its linked papers (REQ-IDEA-04). It stands apart from the field, is provisional
 * whatever it says, and goes into the field only by the reader's click.
 */
export function IdeaComparison({ idea }: { idea: Idea }) {
  const core = useCore();
  const snap = useSnap();
  const nav = useNav();
  const remote = isRemote(core) ? core : null;
  const [told, setTold] = useState('');
  const [busy, setBusy] = useState(false);
  const prepare = useMemo(() => (remote ? () => remote.prepareIdeaAi(idea.id) : null), [remote, idea.id]);
  const { send, shown } = useSender<null>(remote, prepare, { always: 'elsewhere' });
  const c = snap.ideaComparisons.find((x) => x.ideaId === idea.id);
  if (!remote || (!c && (!snap.settings.aiEnabled || snap.settings.aiMode === 'disabled'))) return null;
  const ask = async () => {
    setBusy(true);
    setTold('');
    const r = await send(null);
    setTold(r.ok ? (r.notice ?? '') : r.reason);
    setBusy(false);
  };
  const doing = (p: Promise<void>) => void p.then(() => setTold(''), (e: unknown) => setTold(e instanceof Error ? e.message : 'This did not work.'));
  const changed = !!c && c.of !== digest(ideaText(idea));
  return (
    <section aria-label="Compared by a model" className="stack" style={{ gap: 6, marginTop: 8 }}>
      <div className="row-wrap small">
        <button type="button" className="btn btn-sm" disabled={busy || idea.linkedWorkIds.length === 0} onClick={() => void ask()}>
          {c ? 'Compare again with the linked papers' : 'Compare with the linked papers'}
        </button>
        {c && <button type="button" className="btn btn-sm btn-ghost" onClick={() => doing(remote.removeIdeaComparison(idea.id))}>Remove the comparison</button>}
      </div>
      {shown}
      {told && <p className="callout callout-warn small" role="alert">{told}</p>}
      {c && (
        <>
          <p className="small" style={{ margin: 0 }}>
            <Pill tone="warn">Provisional</Pill> By {c.model}, {relTime(c.at)}, from what you have of {plural(c.compared.length, 'linked paper')}. No other paper was looked at, so it does not say that the idea is new.
            {changed && ' The idea has changed since.'}
            {c.left > 0 && ` ${plural(c.left, 'point')} left out: only points with a quotation that is in what was given are shown, and at most twelve.`}
          </p>
          {c.points.length === 0 && <p className="muted small" style={{ margin: 0 }}>There is no point to show.</p>}
          <ul className="stack" style={{ margin: 0, paddingLeft: 18, gap: 6 }}>
            {c.points.map((p, i) => {
              const title = snap.works.find((w) => w.work.id === p.workId)?.work.title ?? 'A paper';
              const taken = idea.fields.novelty.split('\n').includes(asWords(p.text));
              return (
                <li key={`${c.id}-${i}`} className="small">
                  <strong>{RELATION[p.relation]}:</strong> {p.text}
                  <blockquote className="muted" style={{ margin: '4px 0' }}>{p.quote}</blockquote>
                  <button type="button" className="wikilink" onClick={() => nav.openPaper(p.workId)}>{title}</button>{' '}
                  <button type="button" className="btn btn-sm btn-ghost" disabled={taken} aria-label={`${taken ? 'In Novelty' : 'Add to Novelty'}: ${p.text}`} onClick={() => doing(remote.takeIdeaPoint(idea.id, p.text))}>{taken ? 'In Novelty' : 'Add to Novelty'}</button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
