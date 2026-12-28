import type { CoreClient, MarkPatch, NewMark } from '@researchbase/domain/client';
import { markStamp, patchedMark } from '@researchbase/domain/library/marks';
import type { Annotation, Id } from '@researchbase/domain/types';
import { addedStep, addedSteps, addMarksIn, changedStep, forgetHistories, historyOf, madeFrom, MERGE_MS, MOST_STEPS, recordStep, removedStep, resetHistories, step, STEP_CHANGED, STEP_GONE, STEP_STALE } from './history';

// The history of marks per paper (REQ-RDR-13, Run 5 M2): pure steps against a core that keeps marks as the real one
// does, comparing the stamp inside each call.
const STALE = 'This mark was changed since, in another place, so nothing was done to it. Change it by hand if you still want to.';
class Marks {
  live = new Map<Id, Annotation>();
  gone = new Map<Id, Annotation>();
  calls: string[] = [];
  private n = 0;
  add(input: NewMark): Annotation {
    const a = madeFrom(input, `m${++this.n}`, 'me');
    this.live.set(a.id, a);
    return a;
  }
  /** A change made in another place: another tab, window or pane. */
  elsewhere(id: Id, patch: MarkPatch): void { this.live.set(id, patchedMark(this.live.get(id)!, patch)); }
  core(): CoreClient {
    const check = (a: Annotation | undefined, expect?: string) => {
      if (!a) throw new Error('This mark is not there any more. Make it again.');
      if (expect !== undefined && markStamp(a) !== expect) throw new Error(STALE);
      return a;
    };
    return {
      updateAnnotation: async (id: Id, patch: MarkPatch, expect?: string) => { this.calls.push(`update ${id}`); this.live.set(id, patchedMark(check(this.live.get(id), expect), patch)); },
      deleteAnnotation: async (id: Id, o: { expect?: string; takenBack?: boolean } = {}) => { this.calls.push(`delete ${id}${o.takenBack ? ' taken back' : ''}`); const a = check(this.live.get(id), o.expect); this.live.delete(id); this.gone.set(id, a); },
      restoreAnnotation: async (id: Id, expect?: string) => {
        this.calls.push(`restore ${id}`);
        if (this.live.has(id)) throw new Error(STALE);
        const a = check(this.gone.get(id), expect);
        this.gone.delete(id);
        this.live.set(id, a);
      },
    } as unknown as CoreClient;
  }
}
const text = { versionId: 'v', pieceId: 'p', quote: 'q', prefix: '', suffix: '', start: 0, end: 1, page: 3 };
const input = (workId: Id, o: Partial<NewMark> = {}): NewMark => ({ workId, anchor: text, category: 'highlight', body: '', audience: { kind: 'private' }, ...o });

let m: Marks;
let core: CoreClient;
beforeEach(() => { resetHistories(); m = new Marks(); core = m.core(); });

/** As the reader does: make the mark, then record the step. */
const make = (workId: Id, o: Partial<NewMark> = {}) => { const a = m.add(input(workId, o)); recordStep(workId, addedStep(a, `highlight on page ${a.anchor.page}`)); return a.id; };
const change = async (id: Id, patch: MarkPatch) => { const before = m.live.get(id)!; await core.updateAnnotation(id, patch); recordStep(before.workId, changedStep(before, patch, 'colour of a highlight')); };
const remove = async (workId: Id, ids: Id[]) => { const was = ids.map((id) => m.live.get(id)!); for (const id of ids) await core.deleteAnnotation(id); recordStep(workId, removedStep(was, ids.length === 1 ? 'delete a highlight' : `erase ${ids.length} marks`)); };

it('the owner’s ten steps: papers A and B each undo and redo only their own marks', async () => {
  // 1-2: a mark in A, a mark in B.
  const a1 = make('A');
  const b1 = make('B');
  // 3: another mark in A, and its colour changed.
  const a2 = make('A');
  await change(a2, { colour: '#00aa00' });
  // 4: undo in B takes back B's mark only.
  expect(await step(core, 'B', -1)).toBe('Undone: highlight on page 3.');
  expect([...m.live.keys()].sort()).toEqual([a1, a2]);
  // 5-6: undo twice in A: the colour, then the second mark; B is untouched.
  expect(await step(core, 'A', -1)).toBe('Undone: colour of a highlight.');
  expect(m.live.get(a2)).not.toHaveProperty('colour');
  expect(await step(core, 'A', -1)).toBe('Undone: highlight on page 3.');
  expect([...m.live.keys()]).toEqual([a1]);
  // 7: redo in A brings the second mark back, as it was before its colour changed.
  expect(await step(core, 'A', 1)).toBe('Redone: highlight on page 3.');
  expect(m.live.get(a2)).not.toHaveProperty('colour');
  // 8: redo in B brings B's mark back.
  expect(await step(core, 'B', 1)).toBe('Redone: highlight on page 3.');
  expect(m.live.has(b1)).toBe(true);
  // 9: a new step in A clears A's redo, not B's history.
  make('A');
  expect(historyOf('A').undone).toEqual([]);
  expect(historyOf('B').done).toHaveLength(1);
  // 10: B's undo still does only B.
  expect(await step(core, 'B', -1)).toBe('Undone: highlight on page 3.');
  expect(m.live.has(b1)).toBe(false);
  expect(m.live.has(a1) && m.live.has(a2)).toBe(true);
});

it('undoing a creation takes the mark back without keeping it among the deleted marks; a redo brings it back', async () => {
  const id = make('A');
  await step(core, 'A', -1);
  expect(m.calls).toEqual([`delete ${id} taken back`]);
  await step(core, 'A', 1);
  expect(m.live.has(id)).toBe(true);
  expect(await step(core, 'A', 1)).toBeNull();
});

it('a step on a mark changed since in another place is refused, leaves the mark as it is and leaves the history', async () => {
  const id = make('A');
  await change(id, { colour: '#123456' });
  m.elsewhere(id, { body: 'written in another window' });
  expect(await step(core, 'A', -1)).toBe(STEP_CHANGED);
  expect(m.live.get(id)).toMatchObject({ colour: '#123456', body: 'written in another window' });
  // The steps before it on that mark go too: they were decided on a mark that is not as they knew it.
  expect(historyOf('A')).toEqual({ done: [], undone: [] });
  expect(await step(core, 'A', -1)).toBeNull();
});

it('a redo is refused in the same way, and the steps of other marks stay', async () => {
  const keep = make('A');
  const id = make('A');
  await step(core, 'A', -1);
  // Brought back in another place meanwhile (from the deleted marks there).
  await core.restoreAnnotation(id);
  expect(await step(core, 'A', 1)).toBe(STEP_CHANGED);
  expect(historyOf('A').done).toHaveLength(1);
  expect(await step(core, 'A', -1)).toBe('Undone: highlight on page 3.');
  expect(m.live.has(keep)).toBe(false);
});

it('a step of several marks says which were deleted, or changed or deleted, since in another place (review R5-2c-03)', async () => {
  const three = () => { const ms = [0, 1, 2].map(() => m.add(input('A'))); recordStep('A', addedSteps(ms, '3 marks')); return ms.map((a) => a.id); };
  // One gone: the others are undone.
  let ids = three();
  m.live.delete(ids[1]!);
  expect(await step(core, 'A', -1)).toBe('Undone: 3 marks, except one mark that was deleted since in another place.');
  // One changed and one gone: both named together.
  resetHistories();
  ids = three();
  m.elsewhere(ids[0]!, { colour: '#abcdef' });
  m.live.delete(ids[2]!);
  expect(await step(core, 'A', -1)).toBe('Undone: 3 marks, except 2 marks that were changed or deleted since in another place.');
  // Nothing went through: one gone and the others changed.
  resetHistories();
  ids = three();
  m.elsewhere(ids[0]!, { colour: '#abcdef' });
  m.elsewhere(ids[1]!, { colour: '#abcdef' });
  m.live.delete(ids[2]!);
  expect(await step(core, 'A', -1)).toBe(STEP_STALE);
  // Every one gone.
  resetHistories();
  ids = three();
  for (const id of ids) m.live.delete(id);
  expect(await step(core, 'A', -1)).toBe(STEP_GONE);
});

it('one stroke of the eraser is one step; a mark changed since stays as it is, the others come back', async () => {
  const ids = [make('A'), make('A'), make('A')];
  await remove('A', ids);
  expect(m.live.size).toBe(0);
  expect(await step(core, 'A', -1)).toBe('Undone: erase 3 marks.');
  expect(m.live.size).toBe(3);
  await step(core, 'A', 1);
  expect(m.live.size).toBe(0);
  // One brought back and changed elsewhere.
  await core.restoreAnnotation(ids[1]!);
  m.elsewhere(ids[1]!, { colour: '#abcdef' });
  expect(await step(core, 'A', -1)).toBe('Undone: erase 3 marks, except one mark that was changed since in another place.');
  expect(m.live.get(ids[1]!)).toMatchObject({ colour: '#abcdef' });
  // The redo now holds only the two marks that came back.
  expect(historyOf('A').undone.at(-1)!.redo.map((c) => c.id)).toEqual([ids[0], ids[2]]);
});

it('keeps at most a fixed number of steps, and forgets a paper whose tab is closed', async () => {
  for (let i = 0; i < MOST_STEPS + 5; i++) make('A');
  make('B');
  expect(historyOf('A').done).toHaveLength(MOST_STEPS);
  forgetHistories((id) => id === 'B');
  expect(historyOf('A').done).toHaveLength(0);
  expect(historyOf('B').done).toHaveLength(1);
});

it('a failure of another kind is said, and the history stays for a later try', async () => {
  make('A');
  const closed = { ...core, deleteAnnotation: async () => { throw new Error('That paper is in Trash. Restore it from Trash first.'); } } as unknown as CoreClient;
  expect(await step(closed, 'A', -1)).toBe('That paper is in Trash. Restore it from Trash first.');
  expect(historyOf('A').done).toHaveLength(1);
});

it('one run at a time per paper: a second press while the first runs does nothing', async () => {
  make('A');
  make('A');
  const [first, second] = await Promise.all([step(core, 'A', -1), step(core, 'A', -1)]);
  expect([first, second]).toEqual(['Undone: highlight on page 3.', null]);
  expect(m.live.size).toBe(1);
});

it('quick changes of the same fields of a mark are one step; another field, or a pause, makes a new one', async () => {
  const id = make('A');
  const at = (ms: number, patch: MarkPatch) => { const before = m.live.get(id)!; m.live.set(id, patchedMark(before, patch)); recordStep('A', changedStep(before, patch, 'colour of a highlight', ms)); };
  at(1000, { colour: '#100000' });
  at(1200, { colour: '#200000' });
  at(1400, { colour: '#300000' });
  expect(historyOf('A').done).toHaveLength(2);
  at(1500, { body: 'words' });
  at(1500 + MERGE_MS + 1, { body: 'more words' });
  expect(historyOf('A').done).toHaveLength(4);
  await step(core, 'A', -1);
  await step(core, 'A', -1);
  expect(m.live.get(id)).toMatchObject({ colour: '#300000', body: '' });
  // The three colours undo as one, back to the colour of its kind; redo gives the last.
  expect(await step(core, 'A', -1)).toBe('Undone: colour of a highlight.');
  expect(m.live.get(id)).not.toHaveProperty('colour');
  await step(core, 'A', 1);
  expect(m.live.get(id)).toMatchObject({ colour: '#300000' });
});

it('the marks of a selection across pages are one step: undone and redone together (ADR 0060 §4)', async () => {
  const parts = [m.add(input('A', { anchor: { ...text, page: 1 } })), m.add(input('A', { anchor: { ...text, page: 2 } }))];
  recordStep('A', addedSteps(parts, '2 marks on pages 1 to 2'));
  expect(historyOf('A').done).toHaveLength(1);
  expect(await step(core, 'A', -1)).toBe('Undone: 2 marks on pages 1 to 2.');
  expect(m.live.size).toBe(0);
  expect(await step(core, 'A', 1)).toBe('Redone: 2 marks on pages 1 to 2.');
  expect([...m.live.keys()].sort()).toEqual(parts.map((a) => a.id).sort());
});

describe('the history while a step runs, and after a step that fails (review R5-2-04)', () => {
  it('a mark made while an undo runs is a step of its own after it, and the undone step is the one moved', async () => {
    const a1 = make('A');
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const slow = { ...core, deleteAnnotation: async (id: Id, o: object) => { await held; return core.deleteAnnotation(id, o); } } as CoreClient;
    const running = step(slow, 'A', -1);
    const a2 = make('A');
    release();
    expect(await running).toBe('Undone: highlight on page 3.');
    expect(m.live.has(a1)).toBe(false);
    expect(m.live.has(a2)).toBe(true);
    // The undone step is a1's, now to be redone; a2's is the last step done; a new step after the undo cleared the redo.
    expect(historyOf('A').done.flatMap((s) => s.undo.map((c) => c.id))).toEqual([a2]);
    expect(historyOf('A').undone).toEqual([]);
    expect(await step(core, 'A', -1)).toBe('Undone: highlight on page 3.');
    expect(m.live.has(a2)).toBe(false);
  });

  it('a mark that is not there any more does not block the history: its step leaves, the older one is reached', async () => {
    const a1 = make('A');
    const a2 = make('A');
    m.live.delete(a2); // gone, and not in the deleted marks either
    // Said as gone, not as changed (review R5-2b-06).
    expect(await step(core, 'A', -1)).toBe(STEP_GONE);
    expect(historyOf('A').done).toHaveLength(1);
    expect(await step(core, 'A', -1)).toBe('Undone: highlight on page 3.');
    expect(m.live.has(a1)).toBe(false);
  });

  it('the core\'s other words for a mark gone (“Unknown annotation…”, relayed with a prefix) are read so too', async () => {
    make('A');
    const a2 = make('A');
    const gone = { ...core, deleteAnnotation: async (id: Id, o: object) => { if (id === a2) throw new Error('Refused: Unknown annotation. It may have been deleted. Open the list again.'); return core.deleteAnnotation(id, o); } } as CoreClient;
    expect(await step(gone, 'A', -1)).toBe(STEP_GONE);
    expect(historyOf('A').done).toHaveLength(1);
  });

  it('after another failure, the marks not yet tried stay to be undone; those that went through move', async () => {
    const [x, y] = [make('A'), make('A')];
    await remove('A', [x, y]);
    let calls = 0;
    const failing = { ...core, restoreAnnotation: async (id: Id, e?: string) => { if (++calls === 2) throw new Error('The paper is in the Trash.'); return core.restoreAnnotation(id, e); } } as CoreClient;
    expect(await step(failing, 'A', -1)).toBe('The paper is in the Trash.');
    expect(m.live.has(x)).toBe(true);
    expect(m.live.has(y)).toBe(false);
    // y is still to be brought back by the next undo; x's part can be redone.
    expect(historyOf('A').done.at(-1)!.undo.map((c) => c.id)).toEqual([y]);
    expect(historyOf('A').undone.at(-1)!.redo.map((c) => c.id)).toEqual([x]);
    expect(await step(core, 'A', -1)).toBe('Undone: erase 2 marks.');
    expect(m.live.has(y)).toBe(true);
  });
});

describe('several marks made at once (ADR 0060 §4, review R5-2-06)', () => {
  const label = (mine: readonly Annotation[]) => `${mine.length} marks`;
  const making = (failAt: number) => {
    let n = 0;
    return { ...core, addAnnotation: async (i: NewMark) => { if (++n === failAt) throw new Error('The paper is in the Trash.'); return m.add(i).id; } } as CoreClient;
  };

  it('all made: one step, which one undo takes back whole', async () => {
    const ids = await addMarksIn(making(0), [input('A'), input('A', { anchor: { ...text, page: 4 } })], 'me', label);
    expect(historyOf('A').done).toHaveLength(1);
    expect(await step(core, 'A', -1)).toBe('Undone: 2 marks.');
    expect(ids.every((id) => !m.live.has(id))).toBe(true);
  });

  it('a failure after the first: the first is kept and in the history, and the failure is said', async () => {
    await expect(addMarksIn(making(2), [input('A'), input('A', { anchor: { ...text, page: 4 } }), input('A', { anchor: { ...text, page: 5 } })], 'me', label)).rejects.toThrow('The paper is in the Trash.');
    expect(m.live.size).toBe(1);
    const [only] = [...m.live.keys()];
    expect(historyOf('A').done.flatMap((s) => s.undo.map((c) => c.id))).toEqual([only]);
    expect(await step(core, 'A', -1)).toBe('Undone: 1 marks.');
    expect(m.live.size).toBe(0);
  });

  it('a failure at the first: nothing made, nothing in the history', async () => {
    await expect(addMarksIn(making(1), [input('A'), input('A')], 'me', label)).rejects.toThrow('The paper is in the Trash.');
    expect(historyOf('A').done).toHaveLength(0);
  });

  it('marks shared with a project are made, and are not in one\'s own history', async () => {
    await addMarksIn(making(0), [input('A', { audience: { kind: 'project', projectId: 'p' } })], 'me', label);
    expect(m.live.size).toBe(1);
    expect(historyOf('A').done).toHaveLength(0);
  });
});
