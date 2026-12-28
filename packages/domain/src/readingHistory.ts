import type { IsoDate, ReaderState, ReadingEvent } from './types';

/** So that a paper read every day for years stays small; of the rest the oldest days go first, never a status or mode. */
export const HISTORY_MAX = 400;

/**
 * The reader's history after a change (REQ-RDR-09). It follows from what changed, so nothing has to be reported: a new
 * status, a new mode, and once a day that the reader went on reading. `day` gives the calendar day where the reader is.
 */
export function withHistory(before: ReaderState, after: ReaderState, at: IsoDate, day: (at: IsoDate) => string): ReaderState {
  const history: ReadingEvent[] = [...(before.history ?? [])];
  const went = before.lastPiece !== after.lastPiece || before.pieces !== after.pieces && JSON.stringify(before.pieces) !== JSON.stringify(after.pieces)
    || JSON.stringify(before.pass1) !== JSON.stringify(after.pass1) || JSON.stringify(before.pass3) !== JSON.stringify(after.pass3);
  if (went && !history.some((e) => e.did === 'read' && day(e.at) === day(at))) history.push({ at, did: 'read' });
  if (before.mode !== after.mode) history.push({ at, did: 'mode', to: after.mode });
  if (before.status !== after.status) history.push({ at, did: 'status', to: after.status });
  while (history.length > HISTORY_MAX) {
    const old = history.findIndex((e) => e.did === 'read');
    history.splice(Math.max(0, old), 1);
  }
  return history.length ? { ...after, history } : after;
}
