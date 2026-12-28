import type { Id } from '../types';

/**
 * Server-side apply rule for record changes (review P0-3), as a pure function
 * over plain data. The prototype's simulated server uses it; the group server
 * will implement the same contract in a transaction.
 *
 *  - Every operation has an immutable id. Replaying it returns the stored
 *    result and has no second effect.
 *  - A change states the server version it was based on. The server accepts
 *    it only if that is still current (compare-and-set); otherwise both
 *    revisions are kept and a conflict is reported. Clocks never decide.
 *  - Deletes hide content; they never destroy it. An edit based on a version
 *    older than a delete does not resurrect the record: it becomes a conflict
 *    to resolve explicitly.
 *  - Authorization is checked at apply time, not at queue time.
 */

export interface ServerRecord {
  id: Id;
  version: number;
  body: string;
  deleted: boolean;
  updatedBy: Id;
  /** Previous bodies, newest last; deleted content stays recoverable. */
  history: { version: number; body: string; by: Id; deleted: boolean }[];
}

export interface ServerState {
  seq: number;
  records: Record<Id, ServerRecord>;
  /** opId -> outcome, bound to identity and payload hash. */
  applied: Record<Id, { by: Id; payloadKey: string; result: ApplyResult }>;
}

export type ChangeOp =
  | { opId: Id; by: Id; recordId: Id; baseVersion: number; kind: 'edit'; body: string }
  | { opId: Id; by: Id; recordId: Id; baseVersion: number; kind: 'delete' }
  | { opId: Id; by: Id; recordId: Id; baseVersion: 0; kind: 'create'; body: string };

export type ApplyResult =
  | { status: 'accepted'; version: number; seq: number }
  | { status: 'conflict'; currentVersion: number; currentBody: string; currentDeleted: boolean; currentBy: Id }
  | { status: 'rejected'; reason: 'unauthorized' | 'replayed-with-different-payload' | 'missing-base' };

function payloadKey(op: ChangeOp): string {
  return JSON.stringify([op.kind, op.recordId, op.baseVersion, 'body' in op ? op.body : null]);
}

export function emptyServer(): ServerState {
  return { seq: 0, records: {}, applied: {} };
}

export function applyOp(state: ServerState, op: ChangeOp, authorized: boolean): { state: ServerState; result: ApplyResult } {
  const prior = state.applied[op.opId];
  if (prior) {
    // Idempotent replay is bound to the same identity and payload.
    if (prior.by !== op.by || prior.payloadKey !== payloadKey(op)) {
      return { state, result: { status: 'rejected', reason: 'replayed-with-different-payload' } };
    }
    return { state, result: prior.result };
  }
  if (!authorized) {
    // A rejected op is not recorded as applied: after a regrant it is a new decision.
    return { state, result: { status: 'rejected', reason: 'unauthorized' } };
  }

  const current = state.records[op.recordId];
  let result: ApplyResult;
  let records = state.records;
  let seq = state.seq;

  if (op.kind === 'create') {
    if (current) {
      result = { status: 'conflict', currentVersion: current.version, currentBody: current.body, currentDeleted: current.deleted, currentBy: current.updatedBy };
    } else {
      seq += 1;
      records = { ...records, [op.recordId]: { id: op.recordId, version: 1, body: op.body, deleted: false, updatedBy: op.by, history: [] } };
      result = { status: 'accepted', version: 1, seq };
    }
  } else if (!current) {
    result = { status: 'rejected', reason: 'missing-base' };
  } else if (current.version !== op.baseVersion) {
    result = { status: 'conflict', currentVersion: current.version, currentBody: current.body, currentDeleted: current.deleted, currentBy: current.updatedBy };
  } else {
    seq += 1;
    const version = current.version + 1;
    const history = [...current.history, { version: current.version, body: current.body, by: current.updatedBy, deleted: current.deleted }];
    const next: ServerRecord =
      op.kind === 'edit'
        ? { ...current, version, body: op.body, deleted: false, updatedBy: op.by, history }
        : { ...current, version, deleted: true, updatedBy: op.by, history };
    records = { ...records, [op.recordId]: next };
    result = { status: 'accepted', version, seq };
  }

  const applied = result.status === 'rejected' ? state.applied : { ...state.applied, [op.opId]: { by: op.by, payloadKey: payloadKey(op), result } };
  return { state: { seq, records, applied }, result };
}

/**
 * Restoring a deleted record is an explicit, authorized edit of the deleted
 * version. Returns the op to queue.
 */
export function restoreOp(opId: Id, by: Id, rec: ServerRecord): ChangeOp {
  const lastLive = [...rec.history].reverse().find((h) => !h.deleted);
  return { opId, by, recordId: rec.id, baseVersion: rec.version, kind: 'edit', body: lastLive?.body ?? rec.body };
}
