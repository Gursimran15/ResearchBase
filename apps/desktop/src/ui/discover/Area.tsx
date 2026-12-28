import type { ReactNode } from 'react';
import { Map as MapIcon } from 'lucide-react';
import type { SurveyView } from '@researchbase/domain/client';
import type { Id } from '@researchbase/domain/types';
import { Empty } from '../components/bits';
import { plural } from '../format';

/** An area from a few of its papers (READ-TRI-04): what they cite together, then who and where recurs, each with its count. */
export function Area({ survey, seeds, paper, recent, onPick }: { onPick: () => void; survey: SurveyView; seeds: number; paper: (id: Id, title: string) => ReactNode; recent?: { busy: boolean; ask: (what: 'author' | 'venue', id: string) => void } }) {
  if (seeds < 2) return <Empty title="Start from two papers or more" icon={<MapIcon size={22} />} actions={<button type="button" className="btn btn-primary" onClick={onPick}>Choose papers</button>}>What several papers cite together shows the core of an area. A recent survey and a well-cited original are a good start.</Empty>;
  const list = (label: string, hint: string, what: 'author' | 'venue', of: SurveyView['authors']) => (
    <section aria-label={label} style={{ padding: '0 12px 12px' }}>
      <h3 className="small">{label}</h3>
      {of.length === 0 ? <p className="muted small">{hint}</p> : (
        <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0, gap: 4 }}>
          {of.map((x) => (
            <li key={x.id} className="row small">
              <span className="grow">{x.name} <span className="muted">on {plural(x.papers, 'paper')}</span></span>
              {recent && <button type="button" className="btn btn-sm" disabled={recent.busy} aria-label={`Recent work: ${x.name}`} onClick={() => recent.ask(what, x.id)}>Recent work</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
  return (
    <>
      <section aria-label="Cited together" style={{ padding: '0 12px 12px' }}>
        <h3 className="small">Cited together</h3>
        {survey.shared.length === 0 && <p className="muted small">{survey.waiting ? 'Not looked up yet.' : 'No paper is known that two of these cite.'}</p>}
        <ol className="stack" style={{ listStyle: 'none', padding: 0, margin: 0, gap: 4 }}>
          {survey.shared.map((x) => <li key={x.id} className="row small"><span className="grow">{paper(x.id, x.title)}</span><span className="muted">by {x.by} of {seeds}</span></li>)}
        </ol>
        {survey.waiting > 0 && <p className="muted small">{plural(survey.waiting, 'more paper')} cited together {survey.waiting === 1 ? 'is' : 'are'} not looked up yet. “More” beside “What they cite” asks for them.</p>}
      </section>
      {list('People who recur', 'Nobody is known to be on two of these papers.', 'author', survey.authors)}
      {list('Places that recur', 'No place is known where two of these papers appeared.', 'venue', survey.venues)}
      <p className="muted small" style={{ padding: '0 12px 12px' }}>Counted among the papers you began with and those they cite together. To recur is a sign of where to look, not of quality.{!recent && ' People are told apart by family name and first letter only: two of them can stand here as one.'}</p>
    </>
  );
}
