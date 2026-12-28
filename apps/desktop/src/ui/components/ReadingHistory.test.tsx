import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ReadingEvent } from '@researchbase/domain/types';
import { shortDate } from '../format';
import { ReadingHistory } from './ReadingHistory';

describe('the reading history of a paper (REQ-RDR-09)', () => {
  it('tells each day once, the latest first, in the order things happened', () => {
    const history: ReadingEvent[] = [
      { at: '2026-12-01T09:00:00', did: 'mode', to: 'pass1' }, { at: '2026-12-01T09:05:00', did: 'read' }, { at: '2026-12-01T10:00:00', did: 'status', to: 'skimmed' },
      { at: '2026-12-03T09:00:00', did: 'read' },
    ];
    render(<ReadingHistory history={history} />);
    expect([...screen.getByRole('list', { name: 'Reading history', hidden: true }).children].map((li) => li.textContent)).toEqual([
      `${shortDate('2026-12-03')}: Read on`, `${shortDate('2026-12-01')}: First pass, Read on, Marked: Pass 1 done`,
    ]);
  });
  it.each([[undefined], [[]]])('is not there when nothing was recorded', (history) => {
    expect(render(<ReadingHistory history={history} />).container.textContent).toBe('');
  });
});
