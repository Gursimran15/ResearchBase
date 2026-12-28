import { useSyncExternalStore } from 'react';
import type { CoreClient, MarkPatch, NewMark } from '@researchbase/domain/client';
import { markStamp, newMark, patchedMark, restoringPatch } from '@researchbase/domain/library/marks';
import type { Annotation, Id } from '@researchbase/domain/types';

/**
 * Undo and redo of marks, one history per paper (REQ-RDR-13, Run 5 M2, review R5-1-09).
 *
 * A step is a list of core calls on mark ids, each with the stamp (`markStamp`) the mark must still have. The core
 * compares that stamp inside the change, so a mark changed in the meantime in another place is never overwritten:
 * the step is refused and dropped. Only one's own private marks enter the history. The history of a paper is kept while
 * its tab is open, through changes of tab, and forgotten when its tab closes (`forgetHistories`).
 */
export type MarkCall =
  | { op: 'delete'; id: Id; expect: string; takenBack?: boolean }
  | { op: 'restore'; id: Id; expect: string }
  | { op: 'update'; id: Id; patch: MarkPatch; expect: string };

export interface MarkStep {
  /** Said after *Undo:* or *Redo:*, as “highlight on page 3”. */
  label: string;
  undo: MarkCall[];
  redo: MarkCall[];
  /** A change of one mark: quick changes of the same fields of it are one step (a colour dragged in its picker). */
  change?: { key: string; at: number; from: Annotation; to: Annotation };
}

export interface History {
  done: readonly MarkStep[];
  undone: readonly MarkStep[];
}

export const EMPTY: History = { done: [], undone: [] };
/** Steps kept per paper; the oldest go first. */
export const MOST_STEPS = 200;
/** The core's words for a stale step (`MARK_CHANGED` in the core), recognised here without importing the core. */
const CHANGED = /was changed since, in another place/;
/**
 * The core's words for a mark that is not there any more (`Unknown annotation…`, `This mark is not there any more…`): it
 * can never be undone or redone, so it leaves the history as a stale mark does (review R5-2-04).
 */
const GONE = /Unknown annotation\b|This mark is not there any more/;
export const STEP_CHANGED = 'This mark was changed since, in another place, so nothing was undone or redone. Change it by hand if you still want to.';
/** A step whose marks are all gone: deleted since, in another place or by the group (reviews R5-2b-06, R5-2c-03). */
export const STEP_GONE = 'What this step changed is not there any more: it was deleted since, in another place. Nothing was undone or redone.';
/** A step whose marks were all changed or deleted since, some one way and some the other. */
export const STEP_STALE = 'What this step changed was changed or deleted since, in another place, so nothing was undone or redone. Change it by hand if you still want to.';

// ------------------------------------------------------------------ steps, as pure data

/** A mark just made: undone, it is removed and not kept among the deleted marks; redone, it comes back. */
export function addedStep(a: Annotation, label: string): MarkStep {
  const s = markStamp(a);
  return { label, undo: [{ op: 'delete', id: a.id, expect: s, takenBack: true }], redo: [{ op: 'restore', id: a.id, expect: s }] };
}

/** Marks made at once, as the parts of a selection across pages (ADR 0060 §4): one step. */
export function addedSteps(marks: readonly Annotation[], label: string): MarkStep {
  const steps = marks.map((a) => addedStep(a, label));
  return { label, undo: steps.flatMap((s) => s.undo), redo: steps.flatMap((s) => s.redo) };
}

/** The mark that `addAnnotation` made of `input`, as far as its stamp goes: known before the core answers again. */
export function madeFrom(input: NewMark, id: Id, authorId: Id): Annotation {
  return newMark(input, null, { id, authorId, createdAt: '', audience: { kind: 'private' } });
}

/** Marks removed at once, by one delete or one stroke of the eraser. */
export function removedStep(marks: readonly Annotation[], label: string): MarkStep {
  return {
    label,
    undo: marks.map((a) => ({ op: 'restore' as const, id: a.id, expect: markStamp(a) })),
    redo: marks.map((a) => ({ op: 'delete' as const, id: a.id, expect: markStamp(a) })),
  };
}

/** A deleted mark brought back from the paper's deleted marks: undone, it is deleted again (review R5-2-05). */
export function restoredStep(a: Annotation, label: string): MarkStep {
  const s = markStamp(a);
  return { label, undo: [{ op: 'delete', id: a.id, expect: s }], redo: [{ op: 'restore', id: a.id, expect: s }] };
}

/** A change of one mark: its kind, colour, line, part or note. `at`: when, in milliseconds. */
export function changedStep(before: Annotation, patch: MarkPatch, label: string, at = Date.now()): MarkStep {
  return between(before, patchedMark(before, patch), label, `${before.id}:${Object.keys(patch).sort().join(',')}`, at);
}

/** From one state of a mark to another, and back; each side is the whole of what a patch can set. */
function between(from: Annotation, to: Annotation, label: string, key: string, at: number): MarkStep {
  return {
    label,
    undo: [{ op: 'update', id: from.id, patch: restoringPatch(from), expect: markStamp(to) }],
    redo: [{ op: 'update', id: from.id, patch: restoringPatch(to), expect: markStamp(from) }],
    change: { key, at, from, to },
  };
}
/** Changes of the same fields of a mark closer than this are one step. */
export const MERGE_MS = 1500;

export const marksOf = (step: MarkStep): Set<Id> => new Set([...step.undo, ...step.redo].map((c) => c.id));

export function pushed(h: History, step: MarkStep): History {
  const last = h.done.at(-1)?.change;
  const now = step.change;
  if (last && now && last.key === now.key && now.at - last.at < MERGE_MS && markStamp(last.to) === markStamp(now.from)) {
    return { done: [...h.done.slice(0, -1), between(last.from, now.to, step.label, now.key, now.at)], undone: [] };
  }
  return { done: [...h.done, step].slice(-MOST_STEPS), undone: [] };
}

/** The steps that touch none of `ids`. */
export function without(steps: readonly MarkStep[], ids: ReadonlySet<Id>): MarkStep[] {
  return steps.filter((s) => ![...marksOf(s)].some((id) => ids.has(id)));
}

/** A step kept only for some of its marks. */
function onlyFor(step: MarkStep, ids: ReadonlySet<Id>): MarkStep {
  // Moved to the other side, a change is no longer one to merge into.
  return { label: step.label, undo: step.undo.filter((c) => ids.has(c.id)), redo: step.redo.filter((c) => ids.has(c.id)) };
}

/**
 * The history after one undo (`dir` -1) or redo (1) of `step` whose calls succeeded for `ok` and were refused as stale
 * for `stale`. A refused mark leaves the history entirely, with the steps on either side that touch it: what they would
 * do was decided on a mark that is no longer as they knew it. The marks in `untried` (a run stopped by another failure)
 * stay where the step was, as a step of their own (review R5-2-04). `step` is found by identity, wherever it now is.
 */
export function afterRun(h: History, dir: -1 | 1, step: MarkStep, ok: ReadonlySet<Id>, stale: ReadonlySet<Id>, untried: ReadonlySet<Id> = new Set()): History {
  const from = dir < 0 ? h.done : h.undone;
  const to = dir < 0 ? h.undone : h.done;
  const at = from.indexOf(step);
  if (at < 0) return h;
  const left = untried.size ? [onlyFor(step, untried)] : [];
  const rest = without([...from.slice(0, at), ...left, ...from.slice(at + 1)], stale);
  const moved = ok.size ? [...without(to, stale), onlyFor(step, ok)] : without(to, stale);
  return dir < 0 ? { done: rest, undone: moved } : { done: moved, undone: rest };
}

// ------------------------------------------------------------------ the histories of this window

const histories = new Map<Id, History>();
const running = new Set<Id>();
/** Steps recorded while an undo or redo of their paper runs: added when it ends, after its result (review R5-2-04). */
const waiting = new Map<Id, MarkStep[]>();
const listeners = new Set<() => void>();
const tell = () => { for (const l of listeners) l(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export const historyOf = (workId: Id): History => histories.get(workId) ?? EMPTY;

export function recordStep(workId: Id, step: MarkStep): void {
  if (!step.undo.length) return;
  if (running.has(workId)) { waiting.set(workId, [...(waiting.get(workId) ?? []), step]); return; }
  histories.set(workId, pushed(historyOf(workId), step));
  tell();
}

/**
 * Makes marks one after another and records those of one's own that were made as one step, named by `label`; a failure
 * after some were made leaves those, in the history, and is then thrown (ADR 0060 §4, review R5-2-06).
 */
export async function addMarksIn(core: CoreClient, inputs: readonly NewMark[], authorId: Id, label: (mine: readonly Annotation[]) => string): Promise<Id[]> {
  const made: Annotation[] = [];
  const mine: Annotation[] = [];
  let failed: unknown = null;
  for (const input of inputs) {
    try {
      const a = madeFrom(input, await core.addAnnotation(input), authorId);
      made.push(a);
      // By what was asked: `madeFrom` stamps every mark as private, and a mark shared with a project is not one's own step.
      if (input.audience.kind === 'private') mine.push(a);
    } catch (e) { failed = e; break; }
  }
  if (mine.length) recordStep(mine[0]!.workId, mine.length === 1 ? addedStep(mine[0]!, label(mine)) : addedSteps(mine, label(mine)));
  if (failed) throw failed;
  return made.map((a) => a.id);
}

/** Forgets the history of every paper whose tab is closed. */
export function forgetHistories(open: (workId: Id) => boolean): void {
  let changed = false;
  for (const id of [...histories.keys()]) if (!open(id)) { histories.delete(id); changed = true; }
  if (changed) tell();
}

async function call(core: CoreClient, c: MarkCall): Promise<void> {
  if (c.op === 'delete') await core.deleteAnnotation(c.id, { expect: c.expect, ...(c.takenBack ? { takenBack: true } : {}) });
  else if (c.op === 'restore') await core.restoreAnnotation(c.id, c.expect);
  else await core.updateAnnotation(c.id, c.patch, c.expect);
}

/**
 * Undoes (-1) or redoes (1) the last step of a paper. Says what happened, in a sentence for the status line; null when
 * there is nothing to do. One run at a time per paper: a key held down does not start a second over the first.
 */
export async function step(core: CoreClient, workId: Id, dir: -1 | 1): Promise<string | null> {
  const h = historyOf(workId);
  const s = (dir < 0 ? h.done : h.undone).at(-1);
  if (!s || running.has(workId)) return null;
  running.add(workId);
  const ok = new Set<Id>();
  const stale = new Set<Id>();
  const gone = new Set<Id>();
  const untried = new Set<Id>();
  let failed: string | null = null;
  const calls = dir < 0 ? s.undo : s.redo;
  try {
    for (const [i, c] of calls.entries()) {
      try {
        await call(core, c);
        ok.add(c.id);
      } catch (e) {
        const said = e instanceof Error ? e.message : String(e);
        if (CHANGED.test(said) || GONE.test(said)) { stale.add(c.id); if (GONE.test(said)) gone.add(c.id); }
        else { failed = said; for (const later of calls.slice(i)) untried.add(later.id); break; }
      }
    }
  } finally {
    running.delete(workId);
    // A failure of another kind (the paper gone to Trash, the core closed) leaves the marks not yet tried where the step
    // was; those that did go through move with it.
    histories.set(workId, afterRun(historyOf(workId), dir, s, ok, stale, untried));
    for (const later of waiting.get(workId) ?? []) histories.set(workId, pushed(historyOf(workId), later));
    waiting.delete(workId);
    tell();
  }
  if (failed) return failed;
  const word = dir < 0 ? 'Undone' : 'Redone';
  if (!stale.size) return `${word}: ${s.label}.`;
  const how = gone.size === stale.size ? 'deleted' : gone.size ? 'changed or deleted' : 'changed';
  if (!ok.size) return how === 'deleted' ? STEP_GONE : how === 'changed' ? STEP_CHANGED : STEP_STALE;
  return `${word}: ${s.label}, except ${stale.size === 1 ? 'one mark that was' : `${stale.size} marks that were`} ${how} since in another place.`;
}

export interface HistoryView {
  undo: string | null;
  redo: string | null;
}

/** The labels of the next undo and redo of a paper, kept up to date. */
export function useHistory(workId: Id): HistoryView {
  const h = useSyncExternalStore(subscribe, () => historyOf(workId));
  return { undo: h.done.at(-1)?.label ?? null, redo: h.undone.at(-1)?.label ?? null };
}

/** For tests: every history forgotten. */
export function resetHistories(): void {
  histories.clear();
  running.clear();
  waiting.clear();
  tell();
}
