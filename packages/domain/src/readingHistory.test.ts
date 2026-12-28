import { HISTORY_MAX, withHistory } from './readingHistory';
import type { ReaderState } from './types';

const base = { readerId: 'r', workId: 'w', status: 'unread', mode: 'standard', lastPiece: null, pieces: {}, pass1: { plan: [] }, pass3: { rebuild: '' }, showAiHighlights: false, updatedAt: '' } as unknown as ReaderState;
const day = (at: string) => at.slice(0, 10);
const then = (r: ReaderState, at: string, o: Partial<ReaderState>) => withHistory(r, { ...r, ...o }, at, day);

describe('the history of reading a paper (REQ-RDR-09)', () => {
  it('follows from what changed: a status, a mode, and once a day that reading went on', () => {
    let r = then(base, '2026-12-01T09:00Z', { status: 'later' });
    r = then(r, '2026-12-02T09:00Z', { mode: 'pass1', status: 'reading' });
    r = then(r, '2026-12-02T10:00Z', { lastPiece: 'a' });
    r = then(r, '2026-12-02T11:00Z', { pieces: { a: 'read' } });
    r = then(r, '2026-12-03T09:00Z', { pass1: { plan: ['x'] } as never });
    r = then(r, '2026-12-04T09:00Z', { pass3: { rebuild: 'x' } as never });
    r = then(r, '2026-12-04T09:30Z', { status: 'read' });
    expect(r.history).toEqual([
      { at: '2026-12-01T09:00Z', did: 'status', to: 'later' },
      { at: '2026-12-02T09:00Z', did: 'mode', to: 'pass1' }, { at: '2026-12-02T09:00Z', did: 'status', to: 'reading' },
      { at: '2026-12-02T10:00Z', did: 'read' }, { at: '2026-12-03T09:00Z', did: 'read' }, { at: '2026-12-04T09:00Z', did: 'read' },
      { at: '2026-12-04T09:30Z', did: 'status', to: 'read' },
    ]);
  });

  it('a part marked again without moving counts as reading too', () => {
    const r = then(base, '2026-12-01T09:00Z', { lastPiece: 'a', pieces: { a: 'read' } });
    expect(then(r, '2026-12-02T09:00Z', { pieces: { a: 'clear' } as never }).history!.map((e) => day(e.at))).toEqual(['2026-12-01', '2026-12-02']);
  });

  it('nothing is written where nothing of it changed, and what is handed in stays as it is', () => {
    expect(then(base, '2026-12-01T09:00Z', { showAiHighlights: true })).not.toHaveProperty('history');
    expect(then(base, '2026-12-01T09:00Z', { status: 'unread', pieces: {} })).not.toHaveProperty('history');
    const r = then(base, '2026-12-01T09:00Z', { status: 'read' });
    then(r, '2026-12-02T09:00Z', { status: 'later' });
    expect(r.history).toHaveLength(1);
  });

  it('stays bounded: the oldest days go, the states stay', () => {
    let r = then(base, '2000-01-01T09:00Z', { status: 'reading' });
    for (let i = 0; i < HISTORY_MAX + 20; i++) r = then(r, new Date(Date.UTC(2001, 0, 1 + i)).toISOString(), { lastPiece: `p${i}` });
    expect(r.history).toHaveLength(HISTORY_MAX);
    expect(r.history!.slice(0, 2)).toEqual([{ at: '2000-01-01T09:00Z', did: 'status', to: 'reading' }, { at: '2001-01-22T00:00:00.000Z', did: 'read' }]);
    // Where there are no days left to give up, the oldest state goes.
    let s = base;
    for (let i = 0; i < HISTORY_MAX + 5; i++) s = then(s, `t${i}`, { status: i % 2 ? 'read' : 'reading' });
    expect(s.history).toHaveLength(HISTORY_MAX);
    expect(s.history![0]).toEqual({ at: 't5', did: 'status', to: 'read' });
  });
});
