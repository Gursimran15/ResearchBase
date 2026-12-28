import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReaderContext, RelatedPaper } from '@researchbase/domain/library/related';
import { RemoteCore } from '../../../remote/remoteCore';
import { NavProvider } from '../../nav';
import { ReaderProvider, type ReaderCtxValue } from '../context';
import { Pass1Guide } from './Pass1Guide';
import { KnownBefore, RelatedInLibrary, useReaderContext } from './RelatedInLibrary';

const paper = (o: Partial<RelatedPaper> = {}): RelatedPaper => ({ workId: 'w-old', title: 'Old caches', year: 2019, why: ['cited', 'words'], words: ['cache', 'edge'], items: [{ kind: 'nugget', text: 'Admission decides', quote: 'admission matters', page: 3 }], more: 2, known: [], ...o });
let calls: { answer: (c: ReaderContext) => void; of: [string, string | null] }[];
let core: RemoteCore;
const updatePass1 = vi.fn(async () => undefined);

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  updatePass1.mockClear();
  // Only what the panel calls; `isRemote` asks for the class.
  core = Object.assign(Object.create(RemoteCore.prototype) as RemoteCore, {
    readerContext: (w: string, v: string | null) => new Promise<ReaderContext>((answer) => calls.push({ answer, of: [w, v] })),
    updatePass1,
    paperLinks: async () => ({ edges: [], listed: [] }),
  });
});
afterEach(() => vi.useRealTimers());

const value = (id = 'w-new', nuggets: unknown[] = NONE, neighbours: string[] = []) =>
  ({ core, wv: { work: { id } }, versionId: 'v-1', reader: { pass1: { neighbours } }, snap: { works: NONE, annotations: NONE, nuggets } }) as unknown as ReaderCtxValue;
const NONE: never[] = [];
function Panel() {
  const c = useReaderContext();
  return c ? <><RelatedInLibrary context={c} /><KnownBefore context={c} bgId="bg-lru" /></> : <p>none yet</p>;
}
const ui = (v: ReaderCtxValue) => <NavProvider persist={false}><ReaderProvider value={v}><Panel /></ReaderProvider></NavProvider>;
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const answer = (i: number, c: ReaderContext) => act(async () => calls[i]!.answer(c));

describe('what the reader has in their library for the open paper (READ-PRIN-02)', () => {
  it('names each paper, why it is there and what was written about it', async () => {
    render(ui(value()));
    await pass(0);
    expect(calls.map((c) => c.of)).toEqual([['w-new', 'v-1']]);
    await answer(0, { papers: [paper(), paper({ workId: 'w-2', title: 'Second', why: ['tag', 'project'], items: [], more: 0 })], known: [{ bgId: 'bg-lru', workId: 'w-old', title: 'Old caches' }] });
    const text = screen.getByRole('list', { name: 'Related papers you know' }).textContent;
    for (const t of ['named in this paper · both about: cache, edge', 'What you wrote about it (3)', 'Collected, p. 3: Admission decides', '“admission matters”', '2 more in the paper’s notes', 'same tag · same project']) expect(text).toContain(t);
    expect(screen.getAllByText(/What you wrote about it/)).toHaveLength(1);
    expect(screen.getByText('You marked this as known for “Old caches”.')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep Old caches as a neighbour' }));
    expect(updatePass1).toHaveBeenCalledExactlyOnceWith('w-new', { neighbours: ['w-old'] });
  });

  it('is in the first pass also with AI turned off, and nothing there offers a model (REQ-RDR-08, review M34-05)', async () => {
    const c = { text: '', checked: false };
    const off = value();
    const pass1 = { background: {}, fiveCs: { category: c, context: c, correctness: c, contributions: c, clarity: c }, considered: { credentials: '', audience: '', overt: '', covert: '' }, decision: 'undecided', plan: [], neighbours: [] };
    const v = { ...off, aiOn: false, aiOffReason: 'AI is off.', canAsk: () => false, reader: { mode: 'pass1', pieces: {}, pass1 }, snap: { ...off.snap, aiFragments: NONE, edges: NONE, projects: NONE, me: { id: 'm-me' } }, wv: { ...off.wv, projectIds: NONE }, aiCtx: { aiEnabled: false, mode: 'pass1', pieces: {}, showAiHighlights: false } } as unknown as ReaderCtxValue;
    render(<NavProvider persist={false}><ReaderProvider value={v}><Pass1Guide /></ReaderProvider></NavProvider>);
    await pass(0);
    await answer(0, { papers: [paper()], known: [] });
    expect(screen.getByRole('list', { name: 'Related papers you know' }).textContent).toContain('Old caches');
    expect(screen.queryByRole('button', { name: /Propose|Draft|Suggest/ })).toBeNull();
  });

  it('a kept neighbour is let go with the same box', async () => {
    render(ui(value('w-new', NONE, ['w-other', 'w-old'])));
    await pass(0);
    await answer(0, { papers: [paper()], known: [] });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep Old caches as a neighbour' }));
    expect(updatePass1).toHaveBeenCalledExactlyOnceWith('w-new', { neighbours: ['w-other'] });
    expect(screen.queryByText(/You marked this as known/)).toBeNull();
  });

  it('asks again once when the reader wrote something, and keeps what is shown until then', async () => {
    const { rerender } = render(ui(value()));
    await pass(0);
    await answer(0, { papers: [], known: [] });
    expect(screen.getByText(/^Nothing you have read or written about so far is close to this paper/)).toBeTruthy();
    for (const n of [[1], [1, 2], [1, 2, 3]]) { rerender(ui(value('w-new', n))); await pass(100); }
    expect(calls).toHaveLength(1);
    await pass(400);
    expect(calls).toHaveLength(2);
    expect(screen.getByText(/^Nothing you have read/)).toBeTruthy();
    await answer(1, { papers: [paper()], known: [] });
    expect(screen.getByText('Old caches')).toBeTruthy();
  });

  it('an answer about the paper that was open before is not shown for the next', async () => {
    const { rerender } = render(ui(value('w-a')));
    await pass(0);
    rerender(ui(value('w-b')));
    await pass(0);
    expect(screen.getByText('none yet')).toBeTruthy();
    await answer(1, { papers: [paper({ title: 'For b' })], known: [] });
    // Later than the other's, and for a paper that is not open any more.
    await answer(0, { papers: [paper()], known: [] });
    expect(screen.getByText('For b')).toBeTruthy();
    rerender(ui(value('w-c')));
    expect(screen.getByText('none yet')).toBeTruthy();
  });
});
