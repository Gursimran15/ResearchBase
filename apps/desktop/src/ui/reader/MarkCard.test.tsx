import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AiFragment } from '@researchbase/domain/types';
import { MarkCard } from './MarkCard';
import { ReaderProvider, type ReaderCtxValue } from './context';

// A proposal kept as one's own is a mark one makes: it goes through the paper's history, so Undo takes it back
// (review R5-2-05). The card asks the reader's addMarks, never the core's addAnnotation directly.
describe('a proposal of a model, kept as mine', () => {
  it('is made through the reader, which records the step', async () => {
    const f = { id: 'f-1', model: 'test-model', category: 'claim', text: 'A claim.', versionId: 'v-1', pieceIds: ['p-1'], quote: { pieceId: 'p-1', text: 'the claim', verified: true } } as unknown as AiFragment;
    const addMarks = vi.fn(async () => ['m-1']);
    const addAnnotation = vi.fn();
    const r = {
      snap: { annotations: [], aiFragments: [f] },
      wv: { work: { id: 'w-1' } },
      doc: { pieces: [{ id: 'p-1', page: 2 }] },
      pdf: null,
      versionId: 'v-1',
      addMarks,
      core: { addAnnotation, decideFragment: vi.fn() },
    } as unknown as ReaderCtxValue;
    const closed = vi.fn();
    render(<ReaderProvider value={r}><MarkCard id="f-1" at={{ left: 0, right: 0, top: 0, bottom: 0 }} focus={false} onClose={closed} onCopy={() => undefined} /></ReaderProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Keep as mine' }));
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect(addAnnotation).not.toHaveBeenCalled();
    expect(addMarks).toHaveBeenCalledWith([expect.objectContaining({ workId: 'w-1', category: 'claim', proposal: 'f-1', audience: { kind: 'private' }, anchor: expect.objectContaining({ quote: 'the claim', page: 2 }) })]);
  });
});
