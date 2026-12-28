import { SectionTitle } from '../../components/bits';
import { CategoryMark } from '../../components/bits';
import type { HighlightCategory } from '@researchbase/domain/types';
import { useReader, useVisibleFragments } from '../context';
import { useGenerate } from '../useGenerate';
import { AiItem, GenerateButton, GenerateSaid, LabelsMean } from './AiItem';

const CATS: HighlightCategory[] = ['question', 'claim', 'evidence', 'assumption'];

/** Standard mode: no gates; AI highlights can be shown or hidden. */
export function StandardGuide() {
  const r = useReader();
  const g = useGenerate();
  const hl = useVisibleFragments((f) => f.kind === 'highlight' && f.decision !== 'rejected');
  // Asked for, they are wanted on the page (review M32-08).
  const propose = async () => {
    const res = await g.run({ kind: 'standard-highlights' });
    if (res.ok && !r.reader.showAiHighlights) await r.core.setShowAiHighlights(r.wv.work.id, true);
  };
  return (
    <div className="guide">
      <section className="panel-section">
        <p className="small muted">Standard reading has no gates. Switch to the three-pass method from the mode menu to read with structure.</p>
        <label className="check small">
          <input type="checkbox" checked={r.reader.showAiHighlights} disabled={!r.aiOn} onChange={(e) => void r.core.setShowAiHighlights(r.wv.work.id, e.target.checked)} />
          Show AI highlights on the page
        </label>
        {r.aiOn && <LabelsMean />}
        <div className="row-wrap small" style={{ marginTop: 6 }} aria-label="Highlight legend">
          {CATS.map((c) => (
            <CategoryMark key={c} category={c} />
          ))}
        </div>
      </section>
      {r.aiOn && (
        <section className="panel-section" aria-labelledby="std-hl">
          <SectionTitle id="std-hl" actions={<GenerateButton label={hl.length ? 'Refresh' : 'Propose highlights'} busy={!!g.busy} onClick={() => void propose()} />}>
            Highlights
          </SectionTitle>
          <GenerateSaid g={g} />
          {!r.reader.showAiHighlights && <p className="small muted">AI highlights are hidden.</p>}
          {hl.map((f) => (
            <AiItem key={f.id} f={f} hideText>
              {f.category && <CategoryMark category={f.category} />}
            </AiItem>
          ))}
        </section>
      )}
    </div>
  );
}

/** Critical review: strengths, weaknesses and reviewer questions, each tied to a passage. */
export function CriticalGuide() {
  const r = useReader();
  const g = useGenerate();
  const items = useVisibleFragments((f) => f.kind === 'review');
  const sides = [
    ['strength', 'Strengths'],
    ['weakness', 'Weaknesses'],
    ['question', 'Questions for the authors'],
  ] as const;
  return (
    <div className="guide">
      <section className="panel-section">
        <p className="small muted">For reviewing a submission or a draft. Every point must cite a passage; points that cannot are marked unverified.</p>
        {r.aiOn && <LabelsMean />}
        {r.aiOn ? (
          <GenerateButton label={items.length ? 'Regenerate review points' : 'Draft review points'} busy={!!g.busy} onClick={() => void g.run({ kind: 'critical' })} />
        ) : (
          <p className="small muted">AI is off. Use notes with the Claim, Evidence and Assumption categories to build your review.</p>
        )}
        <GenerateSaid g={g} />
      </section>
      {sides.map(([side, label]) => {
        const list = items.filter((f) => f.meta?.side === side);
        if (!list.length) return null;
        return (
          <section key={side} className="panel-section" aria-label={label}>
            <SectionTitle>{label}</SectionTitle>
            {list.map((f) => (
              <AiItem key={f.id} f={f} />
            ))}
          </section>
        );
      })}
    </div>
  );
}
