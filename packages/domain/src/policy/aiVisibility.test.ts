import { aiRequestAllowed, aiVisible, canTransition, type AiContext } from './aiVisibility';

const frag = (pieceIds: string[], kind: 'highlight' | 'explanation' = 'highlight', readerId = 'r1') => ({ kind, pieceIds, readerId });
const ctx = (over: Partial<AiContext> = {}): AiContext => ({ aiEnabled: true, mode: 'pass2', pieces: {}, showAiHighlights: true, ...over });

describe('aiVisible (READ-MODE-01..05, review P1-8)', () => {
  it('AI disabled hides every generated fragment in every mode', () => {
    for (const mode of ['standard', 'pass1', 'pass2', 'pass3', 'critical'] as const) {
      expect(aiVisible(frag(['a']), ctx({ aiEnabled: false, mode, pieces: { a: 'clear' } }), 'r1').visible).toBe(false);
    }
  });

  it('Standard: highlights follow the show/hide setting; hiding keeps nothing visible but other AI stays', () => {
    expect(aiVisible(frag(['a']), ctx({ mode: 'standard', showAiHighlights: false }), 'r1').visible).toBe(false);
    expect(aiVisible(frag(['a']), ctx({ mode: 'standard', showAiHighlights: true }), 'r1').visible).toBe(true);
    expect(aiVisible(frag(['a'], 'explanation'), ctx({ mode: 'standard', showAiHighlights: false }), 'r1').visible).toBe(true);
  });

  it('Pass 1 and Pass 3 show AI content regardless of piece state', () => {
    expect(aiVisible(frag(['a']), ctx({ mode: 'pass1' }), 'r1').visible).toBe(true);
    expect(aiVisible(frag(['a']), ctx({ mode: 'pass3' }), 'r1').visible).toBe(true);
  });

  it('Pass 2 hides content on unread pieces, including Pass 1 highlights, and explains why', () => {
    const v = aiVisible(frag(['a']), ctx({ pieces: { a: 'unread' } }), 'r1');
    expect(v.visible).toBe(false);
    expect(v.visible === false && v.reason).toMatch(/Mark this section as read first/);
    expect(aiVisible(frag(['a']), ctx({ pieces: {} }), 'r1').visible).toBe(false);
  });

  it('Pass 2 shows content once every piece it depends on is marked read', () => {
    expect(aiVisible(frag(['a']), ctx({ pieces: { a: 'read' } }), 'r1').visible).toBe(true);
    expect(aiVisible(frag(['a', 'b']), ctx({ pieces: { a: 'clear', b: 'unread' } }), 'r1').visible).toBe(false);
    expect(aiVisible(frag(['a', 'b']), ctx({ pieces: { a: 'clear', b: 'questioned' } }), 'r1').visible).toBe(true);
  });

  it('Pass 2 withholds unmapped content (no piece provenance)', () => {
    expect(aiVisible(frag([]), ctx({ pieces: { a: 'clear' } }), 'r1').visible).toBe(false);
  });

  it('setting a piece back to unread hides its content again', () => {
    const c = ctx({ pieces: { a: 'clear' } });
    expect(aiVisible(frag(['a']), c, 'r1').visible).toBe(true);
    expect(aiVisible(frag(['a']), { ...c, pieces: { a: 'unread' } }, 'r1').visible).toBe(false);
  });

  it('never shows one reader’s generated content to another reader', () => {
    expect(aiVisible(frag(['a'], 'highlight', 'r2'), ctx({ mode: 'pass1' }), 'r1').visible).toBe(false);
  });

  it('requests use the same rule before anything is retrieved', () => {
    expect(aiRequestAllowed(['a'], ctx({ pieces: { a: 'unread' } }), 'r1').visible).toBe(false);
    expect(aiRequestAllowed(['a'], ctx({ pieces: { a: 'read' } }), 'r1').visible).toBe(true);
    expect(aiRequestAllowed(['a'], ctx({ aiEnabled: false, mode: 'pass1' }), 'r1').visible).toBe(false);
  });
});

describe('Pass 2 transitions (READ-PTWO-05)', () => {
  it('only the reader marks read and clear', () => {
    expect(canTransition('unread', 'read', 'reader')).toBe(true);
    expect(canTransition('unread', 'read', 'ai')).toBe(false);
    expect(canTransition('checked', 'clear', 'ai')).toBe(false);
    expect(canTransition('checked', 'clear', 'reader')).toBe(true);
  });
  it('AI may only advance one step after read and never from unread', () => {
    expect(canTransition('read', 'questioned', 'ai')).toBe(true);
    expect(canTransition('read', 'checked', 'ai')).toBe(false);
    expect(canTransition('unread', 'questioned', 'ai')).toBe(false);
  });
  it('only the reader resets a piece to unread', () => {
    expect(canTransition('clear', 'unread', 'reader')).toBe(true);
    expect(canTransition('clear', 'unread', 'ai')).toBe(false);
  });
});
