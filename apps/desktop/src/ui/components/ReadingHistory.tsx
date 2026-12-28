import type { ReadingEvent, ReadingMode } from '@researchbase/domain/types';
import { shortDate, STATUS_LABEL } from '../format';

const MODE: Record<ReadingMode, string> = { standard: 'Standard reading', pass1: 'First pass', pass2: 'Second pass', pass3: 'Third pass', critical: 'Critical reading' };
const said = (e: ReadingEvent) => (e.did === 'status' ? `Marked: ${STATUS_LABEL[e.to].label}` : e.did === 'mode' ? MODE[e.to] : 'Read on');

/** When the reader read a paper, the latest first (REQ-RDR-09). Only theirs; it never goes to a group. */
export function ReadingHistory({ history }: { history: readonly ReadingEvent[] | undefined }) {
  if (!history?.length) return null;
  const days = new Map<string, string[]>();
  for (const e of [...history].reverse()) {
    const d = shortDate(e.at);
    const what = days.get(d);
    if (what) what.unshift(said(e));
    else days.set(d, [said(e)]);
  }
  return (
    <details>
      <summary className="small">Reading history</summary>
      <ul className="small" aria-label="Reading history" style={{ margin: 0, paddingLeft: 16 }}>
        {[...days].map(([d, what]) => <li key={d}>{d}: {what.join(', ')}</li>)}
      </ul>
    </details>
  );
}
