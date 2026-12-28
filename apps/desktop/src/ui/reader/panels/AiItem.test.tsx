import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AiResult } from '@researchbase/domain/client';
import type { AiFragment, Grounding } from '@researchbase/domain/types';
import { ReaderProvider, type ReaderCtxValue } from '../context';
import { SimulatedCore } from '../../../demo/simulatedCore';
import { renderLib } from '../../dialogs/testHarness';
import { AiItem, GenerateSaid } from './AiItem';
import { AskPanel } from './AskPanel';
import { remoteFake } from '../../groups/testCore';
import { StandardGuide } from './OtherGuides';

const fragment = (o: Partial<AiFragment>) => ({ id: 'f', workId: 'w', kind: 'answer', grounding: 'background', text: 'Caches are old.', checked: false, model: 'm', pieceIds: [], ...o }) as AiFragment;
function reader(o: { showAiHighlights?: boolean; answer?: AiResult } = {}) {
  const setShowAiHighlights = vi.fn(async (_id: string, _on: boolean) => undefined);
  const r = {
    core: { setShowAiHighlights, setFragmentChecked: vi.fn() }, wv: { work: { id: 'w' } }, snap: { aiFragments: [] }, reader: { mode: 'standard', pieces: {}, showAiHighlights: o.showAiHighlights ?? false },
    aiOn: true, units: [], send: async () => o.answer ?? { ok: true, fragmentIds: ['f'] },
  } as unknown as ReaderCtxValue;
  return { r, setShowAiHighlights };
}

describe('what is said of an answer (REQ-AI-05, review M32-02)', () => {
  it.each<[Grounding, RegExp]>([
    ['paper', /Whether they support the statement is for you to check/], ['background', /nobody checked it/], ['interpretation', /own reasoning/], ['unverified', /does not stand in the text that was sent/],
  ])('the label %s says what it means', (grounding, means) => {
    const { container } = render(<ReaderProvider value={reader().r}><AiItem f={fragment({ grounding })} /></ReaderProvider>);
    expect(container.querySelector('.grounding')!.getAttribute('title')).toMatch(means);
  });

  it('names the source of something from elsewhere, as the model’s word, and of nothing else', () => {
    const { rerender } = render(<ReaderProvider value={reader().r}><AiItem f={fragment({ meta: { source: 'A textbook' } })} /></ReaderProvider>);
    expect(screen.getByText('Source, as the model names it: A textbook')).toBeTruthy();
    rerender(<ReaderProvider value={reader().r}><AiItem f={fragment({ grounding: 'unverified', meta: { source: 'A textbook' } })} /></ReaderProvider>);
    expect(screen.queryByText(/A textbook/)).toBeNull();
  });

  it('the Ask panel says that quoted words are no proof', () => {
    render(<ReaderProvider value={reader().r}><AskPanel /></ReaderProvider>);
    expect(screen.getByText(/whether they support the answer is for you to check/)).toBeTruthy();
  });
});

describe('a conversation about a paper (REQ-AI-07)', () => {
  const said = (id: string, question: string, turn: string, thread: string) => fragment({ id, text: `Answer ${id}`, grounding: 'interpretation', meta: { question, turn, thread } });
  it('shows what follows on an answer below it, and asks further there', async () => {
    const send = vi.fn(async () => ({ ok: true, fragmentIds: ['f9'] }) as AiResult);
    const base = reader().r;
    const aiFragments = [said('f1', 'Why?', 't1', 't1'), said('f2', 'Other?', 't2', 't2'), said('f3', 'And then?', 't3', 't1')];
    const r = { ...base, core: remoteFake({}, {}), units: [{ id: 'u1' }], versionId: 'v', snap: { aiFragments, me: { id: 'me' } }, aiCtx: { aiEnabled: true, mode: 'standard', pieces: {}, showAiHighlights: true }, send } as unknown as ReaderCtxValue;
    render(<ReaderProvider value={{ ...r, snap: { ...r.snap, aiFragments: aiFragments.map((f) => ({ ...f, readerId: 'me' })) } } as ReaderCtxValue}><AskPanel /></ReaderProvider>);
    const why = screen.getByRole('region', { name: 'Conversation: Why?' });
    expect(why.textContent).toMatch(/Why\?.*Answer f1.*And then\?.*Answer f3/);
    expect(why.textContent).not.toContain('Answer f2');
    fireEvent.change(within(why).getByLabelText('Follow-up question'), { target: { value: ' And last? ' } });
    fireEvent.click(within(why).getByRole('button', { name: 'Ask further' }));
    await act(async () => undefined);
    expect(send).toHaveBeenCalledExactlyOnceWith({ kind: 'ask', pieceIds: ['u1'], question: 'And last?', after: 'f3' });
    expect(within(why).getByLabelText('Follow-up question')).toHaveProperty('value', '');
  });

  it('says what was read off a picture', () => {
    const { rerender } = render(<ReaderProvider value={reader().r}><AiItem f={fragment({ meta: { seen: true } })} /></ReaderProvider>);
    expect(screen.getByText(/Read off the picture\. Nothing in the text confirms it/)).toBeTruthy();
    rerender(<ReaderProvider value={reader().r}><AiItem f={fragment({})} /></ReaderProvider>);
    expect(screen.queryByText(/Read off the picture/)).toBeNull();
  });
});

describe('highlights asked for are shown (review M32-08)', () => {
  const propose = async (o: Parameters<typeof reader>[0]) => {
    const { r, setShowAiHighlights } = reader(o);
    render(<ReaderProvider value={r}><StandardGuide /></ReaderProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Propose highlights' }));
    await act(async () => undefined);
    return setShowAiHighlights.mock.calls;
  };
  it('when they were hidden', async () => expect(await propose({})).toEqual([['w', true]]));
  it('but nothing changes when they are shown already', async () => expect(await propose({ showAiHighlights: true })).toEqual([]));
  it('or when none came', async () => expect(await propose({ answer: { ok: false, reason: '' } })).toEqual([]));
});

describe('a request that only the paper’s unconfirmed status forbids (U-24)', () => {
  const g = { error: 'A cloud model is not allowed by the state of this paper: nobody has confirmed that it is public. Nothing was sent.', note: null, last: 'ask' };
  const shown = (work: object, status: boolean) => {
    const core = new SimulatedCore({ persist: false });
    const paper = { ...core.getSnapshot().works.find((w) => !w.group)!.work, aiPolicy: undefined, statusConfirmed: undefined, status: 'unknown', ...work };
    const r = { ...reader().r, core, wv: { work: paper } } as unknown as ReaderCtxValue;
    return renderLib(<ReaderProvider value={r}><GenerateSaid g={{ ...g, status }} /></ReaderProvider>, core);
  };
  it('offers to say what the paper is, beside the reason', () => {
    shown({}, true);
    expect(screen.getByRole('status')).toHaveTextContent('nobody has confirmed that it is public');
    fireEvent.click(screen.getByRole('button', { name: 'Set the status…' }));
    expect(screen.getByRole('dialog', { name: /Publication status of 1 paper/ })).toBeVisible();
  });
  it('says to ask again once it is set', () => {
    shown({ status: 'published', statusConfirmed: { status: 'published', at: '2026-12-20T08:00:00.000Z' } }, true);
    expect(screen.getByRole('status')).toHaveTextContent('Ask again.');
    expect(screen.queryByRole('button', { name: 'Set the status…' })).toBeNull();
  });
  it('gives only the reason where another rule is against it too', () => {
    shown({}, false);
    expect(screen.getByRole('status')).toHaveTextContent('nobody has confirmed');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
