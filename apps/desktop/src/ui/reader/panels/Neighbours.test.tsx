import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiFragment, NuggetLink } from '@researchbase/domain/types';
import { RemoteCore } from '../../../remote/remoteCore';
import { NavProvider } from '../../nav';
import { ReaderProvider, type ReaderCtxValue } from '../context';
import { Neighbours } from './Neighbours';

// A paper beside the neighbours kept in Pass 1 (READ-PTWO-06, TC-RD-07). The core is a stand-in here: its rules are tested in the core.
const link = (o: Partial<NuggetLink> = {}): NuggetLink => ({ id: 'l1', workId: 'w1', nuggetId: null, here: { text: 'A steady load', at: { versionId: 'v1', page: 2, start: 0, end: 9 } }, target: { kind: 'work', id: 'w2' }, relation: 'contradicts', there: 'Rarely steady', thereAt: { versionId: 'v2', page: 7, start: 0, end: 9 }, text: '', remark: '', ownerId: 'me', createdAt: '', ...o });
const proposal = (o: Partial<AiFragment> = {}): AiFragment => ({ id: 'f1', workId: 'w1', readerId: 'me', kind: 'link', pieceIds: ['p1'], grounding: 'interpretation', text: 'They differ', quote: { pieceId: 'page-2', text: 'A steady load', verified: true, at: { page: 2, start: 0, end: 9 } }, versionId: 'v1', checked: false, createdInMode: 'pass2', model: 'model-a', createdAt: '', decision: null, meta: { targetKind: 'work', targetId: 'w2', targetName: 'Old caches', relation: 'extends', there: 'Rarely steady', therePage: 7 }, ...o });

interface Given { workId?: string; neighbours?: string[]; links?: NuggetLink[]; ai?: AiFragment[]; aiOn?: boolean; pieces?: Record<string, string> }
let core: Record<string, ReturnType<typeof vi.fn>>;
let send: ReturnType<typeof vi.fn>;
function view({ workId = 'w1', neighbours = ['w2', 'w3', 'gone', 'gp_1'], links = [], ai = [], aiOn = true, pieces = { p1: 'read' } }: Given = {}) {
  const work = (id: string, title: string, status?: string, more: object = {}) => ({ work: { id, title, authors: [], year: 2026 }, versions: [], reader: status ? { status } : null, ...more });
  const value = {
    core, send, wv: work(workId, 'A Synthetic Cache'), versionId: 'v1', units: [{ id: 'p1', kind: 'section', number: '1', title: 'One', page: 1 }], unitsAt: () => [], aiOn, canAsk: () => aiOn, showPlace: vi.fn(), jumpTo: vi.fn(), doc: null,
    reader: { mode: 'pass2', pieces, pass1: { neighbours } }, aiCtx: { aiEnabled: aiOn, mode: 'pass2', pieces, showAiHighlights: true },
    snap: { me: { id: 'me' }, works: [work(workId, 'A Synthetic Cache'), work('w2', 'Old caches', 'read'), work('w3', 'New caches'), work('w4', 'No neighbour'), work('gp_1', 'Of a group', undefined, { group: {} })], projects: [], nuggets: [], nuggetLinks: links, aiFragments: ai },
  } as unknown as ReaderCtxValue;
  return <NavProvider><ReaderProvider value={value}><Neighbours /></ReaderProvider></NavProvider>;
}
const of = (title: string) => within(screen.getByRole('group', { name: `Neighbour: ${title}` }));
const click = async (b: HTMLElement) => { await act(async () => { fireEvent.click(b); }); };

beforeEach(() => {
  core = Object.fromEntries(['compareWith', 'changeRelation', 'saveLink', 'removeLink', 'decideFragment', 'setFragmentChecked', 'removeFragments'].map((m) => [m, vi.fn(async () => 'id-1')]));
  Object.setPrototypeOf(core, RemoteCore.prototype);
  send = vi.fn(async () => ({ ok: true, fragmentIds: ['x'] }));
});

describe('beside its neighbours', () => {
  it('names those kept in Pass 1 that are here, and says which were read', () => {
    render(view());
    expect(screen.getAllByRole('group', { name: /^Neighbour/ }).map((g) => g.getAttribute('aria-label'))).toEqual(['Neighbour: Old caches', 'Neighbour: New caches']);
    expect(of('Old caches').getByText('You have read it.')).toBeTruthy();
    expect(of('New caches').getByText('You have not read it.')).toBeTruthy();
  });

  it('says where neighbours are chosen while there are none', () => {
    render(view({ neighbours: [] }));
    expect(screen.getByText(/You kept no neighbour of this paper\. Choose a few in Pass 1/)).toBeTruthy();
  });

  it('asks a model about the one it stands with, once a part is marked as read, and not with AI off', async () => {
    const { rerender } = render(view());
    await click(of('New caches').getByRole('button', { name: 'Compare with “New caches”' }));
    expect(send).toHaveBeenCalledWith({ kind: 'neighbour', otherId: 'w3' });
    rerender(view({ pieces: {} }));
    expect(of('New caches').getByRole('button', { name: /Compare with “New caches”/ })).toHaveProperty('disabled', true);
    rerender(view({ aiOn: false }));
    expect(screen.queryByRole('button', { name: /Compare with/ })).toBeNull();
    expect(of('New caches').getByText('Compare them yourself')).toBeTruthy();
  });

  it('a proposal shows both passages and is kept only after it was checked', async () => {
    const { rerender } = render(view({ ai: [proposal()] }));
    const mine = of('Old caches');
    expect(mine.getByText('The other paper, p. 7:')).toBeTruthy();
    expect(mine.getByText('“Rarely steady”')).toBeTruthy();
    expect(mine.getByRole('button', { name: 'Go to passage: A steady load' })).toBeTruthy();
    expect(mine.getByRole('button', { name: 'Keep comparison' })).toHaveProperty('disabled', true);
    rerender(view({ ai: [proposal({ checked: true, meta: { ...proposal().meta, therePage: undefined as never } })] }));
    expect(of('Old caches').getByText('The other paper, from its abstract:')).toBeTruthy();
    await click(of('Old caches').getByRole('button', { name: 'Keep comparison' }));
    expect(core.decideFragment).toHaveBeenCalledWith('f1', 'accepted');
    // Set back to unread, it is away again.
    rerender(view({ ai: [proposal()], pieces: {} }));
    expect(screen.queryByText('They differ')).toBeNull();
  });

  it('what was kept can be related in another way and removed, and says where a passage was not found', async () => {
    const { rerender } = render(view({ links: [link()] }));
    const kept = () => within(screen.getByRole('group', { name: 'Link to “Old caches”' }));
    expect(kept().getByText(/“Rarely steady” \(p\. 7 of the other paper\)/)).toBeTruthy();
    expect([...kept().getByRole('combobox').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['agrees with', 'extends', 'contradicts']);
    fireEvent.change(kept().getByRole('combobox', { name: 'Relation to “Old caches”' }), { target: { value: 'extends' } });
    await waitFor(() => expect(core.changeRelation).toHaveBeenCalledWith('l1', 'extends'));
    core.removeLink!.mockRejectedValueOnce(new Error('Not now'));
    await click(kept().getByRole('button', { name: /^Remove the link/ }));
    expect(kept().getByRole('alert').textContent).toBe('Not now');
    const { thereAt: _t, ...typed } = link({ here: { text: 'Typed' }, there: 'Typed too' });
    rerender(view({ links: [typed] }));
    expect(kept().getByText(/“Typed too” \(not found in a text of the other paper\)/)).toBeTruthy();
    expect(kept().getByRole('button', { name: 'Unverified quotation: Typed' })).toBeTruthy();
    // What a model said about another relation says so (review M42-09).
    rerender(view({ links: [link({ text: 'They differ', relation: 'extends', saidOf: 'contradicts' })] }));
    expect(kept().getByText('(written for “contradicts”)')).toBeTruthy();
    // Of a paper that is no neighbour any more it stays, below the others; one of a nugget belongs to Pass 3.
    rerender(view({ links: [link({ target: { kind: 'work', id: 'w4' } }), link({ id: 'l2', nuggetId: 'n1' })] }));
    expect(screen.getAllByRole('group', { name: /^Link to/ }).map((g) => g.getAttribute('aria-label'))).toEqual(['Link to “No neighbour”']);
  });

  it('by hand needs both passages; what was typed stays through a change of tabs and a refusal', async () => {
    const { unmount } = render(view({ workId: 'w9' }));
    const form = () => within(of('Old caches').getByRole('form', { name: 'Compare with Old caches', hidden: true }));
    const box = (name: string) => form().getByRole('textbox', { name, hidden: true });
    const keep = () => form().getByRole('button', { name: 'Add comparison', hidden: true });
    fireEvent.change(form().getByRole('combobox', { hidden: true }), { target: { value: 'agrees' } });
    fireEvent.change(box('Passage of this paper'), { target: { value: 'Mine "x"' } });
    expect(keep()).toHaveProperty('disabled', true);
    fireEvent.change(box('Passage of the other paper'), { target: { value: 'Theirs' } });
    unmount();
    render(view({ workId: 'w9' }));
    expect([box('Passage of this paper'), box('Passage of the other paper')].map((b) => (b as HTMLTextAreaElement).value)).toEqual(['Mine "x"', 'Theirs']);
    core.compareWith!.mockRejectedValueOnce(new Error('This comparison is there already.'));
    await click(keep());
    expect(form().getByRole('alert', { hidden: true }).textContent).toBe('This comparison is there already.');
    expect((box('Passage of this paper') as HTMLTextAreaElement).value).toBe('Mine "x"');
    await click(keep());
    expect(core.compareWith).toHaveBeenLastCalledWith({ workId: 'w9', versionId: 'v1', otherId: 'w2', relation: 'agrees', here: 'Mine "x"', there: 'Theirs', remark: '' });
    expect((box('Passage of this paper') as HTMLTextAreaElement).value).toBe('');
  });
});
