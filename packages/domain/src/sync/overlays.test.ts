import type { Annotation, ReaderState } from '../types';
import { keptAfterAccessEnds, mayQueue, overlayHome, type Overlay } from './overlays';

const ann = (over: Partial<Annotation> = {}): Annotation => ({
  id: 'a1', workId: 'w1', authorId: 'me',
  anchor: { versionId: 'v1', pieceId: 'p', quote: 'a quoted passage of the shared paper', prefix: 'before', suffix: 'after', start: 3, end: 40, page: 2 },
  category: 'note', body: 'My own thought.', audience: { kind: 'private' }, createdAt: '', replies: [], ...over,
});
const citation = { title: 'Shared paper', authors: [{ given: 'Ana', family: 'Ruiz' }], year: 2024, doi: '10.1234/x' };

describe('private overlays on shared documents (BACKLOG B-08)', () => {
  it('stores private annotations, private notes and all reading progress in the personal database, and never queues them', () => {
    expect(overlayHome({ type: 'annotation', audience: { kind: 'private' } })).toBe('personal');
    expect(overlayHome({ type: 'annotation', audience: { kind: 'project', projectId: 'p' } })).toBe('workspace');
    expect(overlayHome({ type: 'reader' })).toBe('personal');
    expect(overlayHome({ type: 'note', private: true })).toBe('personal');
    expect(mayQueue({ type: 'annotation', audience: { kind: 'private' } })).toBe(false);
    expect(mayQueue({ type: 'reader' })).toBe(false);
    expect(mayQueue({ type: 'annotation', audience: { kind: 'project', projectId: 'p' } })).toBe(true);
  });

  it('keeps only the member’s own text, with the citation, when the policy allows; never quotations or others’ text', () => {
    const overlays: Overlay[] = [
      { kind: 'annotation', workspaceId: 'ws', annotation: ann({ replies: [{ id: 'r1', authorId: 'me', body: 'And a reply of mine.', createdAt: '' }, { id: 'r2', authorId: 'other', body: 'Someone else.', createdAt: '' }] }) },
      { kind: 'annotation', workspaceId: 'ws', annotation: ann({ id: 'a2', authorId: 'other', body: 'Not mine.' }) },
      { kind: 'annotation', workspaceId: 'ws', annotation: ann({ id: 'a3', body: '   ' }) },
      { kind: 'note', workspaceId: 'ws', workId: 'w1', body: 'A note.', createdAt: '' },
      { kind: 'reader', workspaceId: 'ws', reader: { readerId: 'me', workId: 'w1' } as never },
    ];
    const kept = keptAfterAccessEnds(overlays, 'me', 'keep-text', citation, 'Lab');
    expect(kept).toEqual([
      { body: 'My own thought.\n\nAnd a reply of mine.', citation, from: 'Your annotation in Lab' },
      { body: 'A note.', citation, from: 'Your note in Lab' },
    ]);
    expect(JSON.stringify(kept)).not.toMatch(/quoted passage|before|after|Someone else|Not mine/);
    expect(keptAfterAccessEnds(overlays, 'me', 'discard', citation, 'Lab')).toEqual([]);
  });

  it('keeps the member’s own first-pass and third-pass writing, never piece states or positions (review M11-04)', () => {
    const reader = {
      readerId: 'me', workId: 'w1', status: 'reading', lastPiece: 'p7', mode: 'pass3', pieces: { p1: 'read', p7: 'questioned' },
      pass1: {
        background: { b1: 'lookup' },
        fiveCs: { category: { text: 'A measurement paper.', checked: true }, context: { text: '', checked: false }, correctness: { text: 'Assumes stationarity.', checked: false }, contributions: { text: '  ', checked: false }, clarity: { text: 'Clear.', checked: true } },
        considered: { credentials: '', audience: 'Systems people.', overt: '', covert: '' },
        decision: 'continue', plan: ['Check the second experiment', ' '], neighbours: ['w9'],
      },
      pass3: { rebuild: 'The method samples twice, then compares.', rebuildFinished: false, hintsUsed: 1 },
      showAiHighlights: false, updatedAt: '',
    } as ReaderState;
    const overlays: Overlay[] = [
      { kind: 'reader', workspaceId: 'ws', reader },
      { kind: 'reader', workspaceId: 'ws', reader: { ...reader, readerId: 'other', pass3: { ...reader.pass3, rebuild: 'Not mine.' } } },
    ];
    const kept = keptAfterAccessEnds(overlays, 'me', 'keep-text', citation, 'Lab');
    expect(kept).toEqual([
      {
        body: 'Category: A measurement paper.\n\nCorrectness: Assumes stationarity.\n\nClarity: Clear.\n\nAudience: Systems people.\n\nPlan:\n- Check the second experiment\n\nRebuilt from memory:\nThe method samples twice, then compares.',
        citation,
        from: 'Your reading notes in Lab',
      },
    ]);
    expect(JSON.stringify(kept)).not.toMatch(/p7|questioned|lookup|w9|Not mine/);
    expect(keptAfterAccessEnds(overlays, 'me', 'discard', citation, 'Lab')).toEqual([]);
    // Reading progress alone keeps nothing.
    const empty = { ...reader, pass1: { ...reader.pass1, fiveCs: Object.fromEntries(Object.keys(reader.pass1.fiveCs).map((k) => [k, { text: '', checked: false }])) as ReaderState['pass1']['fiveCs'], considered: { credentials: '', audience: '', overt: '', covert: '' }, plan: [] }, pass3: { ...reader.pass3, rebuild: '' } };
    expect(keptAfterAccessEnds([{ kind: 'reader', workspaceId: 'ws', reader: empty }], 'me', 'keep-text', citation, 'Lab')).toEqual([]);
  });
});
