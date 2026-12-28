import { render, screen, within } from '@testing-library/react';
import { ReaderProvider, type ReaderCtxValue } from './context';
import { SelectionToolbar } from './SelectionToolbar';
import type { DocSelection } from './useSelection';

// What the toolbar says of AI, beside its button, for selections that hold words and for those that do not (ADR 0060).
const reader = (o: { aiOn: boolean; mode?: string }) => ({
  aiOn: o.aiOn, aiOffReason: o.aiOn ? null : 'AI is off in Settings.', aiCtx: {}, canAsk: () => true, unitsAt: () => [],
  kinds: [], css: '', reader: { mode: o.mode ?? 'read' }, snap: { me: { id: 'me' } },
}) as unknown as ReaderCtxValue;
const words: DocSelection = { pieceId: 'p', blockId: 'b', start: 0, end: 5, quote: 'Alpha', page: 1, rect: { left: 10, top: 100, bottom: 112, right: 60 } };
const byArea: DocSelection = { ...words, start: 0, end: 0, quote: '', area: { rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }] } };
const across: DocSelection = { ...words, more: [{ ...words, page: 2 }] };
const show = (sel: DocSelection, r: ReaderCtxValue) => {
  const noop = () => undefined;
  return render(<ReaderProvider value={r}><SelectionToolbar sel={sel} busy={false} onHighlight={noop} onUnderline={noop} onNugget={noop} onAi={noop} onCopy={noop} onClose={noop} /></ReaderProvider>);
};
const bar = () => within(screen.getByRole('toolbar', { name: 'Selection actions' }));

describe('the reason beside the AI button', () => {
  it('a selection without words says so in words, with AI on, and never “AI off” (review R5-2b-03)', () => {
    for (const sel of [byArea, across]) {
      const { unmount } = show(sel, reader({ aiOn: true }));
      expect(bar().getByText('No words for AI')).toBeTruthy();
      expect(bar().queryByText('AI off')).toBeNull();
      expect(bar().getByRole('button', { name: /^AI unavailable: AI reads words/ })).toBeDisabled();
      unmount();
    }
    // In the second pass too: the section is not what is missing.
    show(byArea, reader({ aiOn: true, mode: 'pass2' }));
    expect(bar().getByText('No words for AI')).toBeTruthy();
  });

  it('a selection of words with AI off says “AI off”', () => {
    show(words, reader({ aiOn: false }));
    expect(bar().getByText('AI off')).toBeTruthy();
    expect(bar().getByRole('button', { name: 'AI unavailable: AI is off in Settings.' })).toBeDisabled();
  });
});
