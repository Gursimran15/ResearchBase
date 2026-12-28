import { act, fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PaperNote, PaperSource } from '@researchbase/domain/biblio/zoteroView';
import { renderLib } from './testHarness';
import { PaperNotes } from './PaperDetails';

const note = (id: string, body: string): PaperNote => ({ id, workId: 'w1', body, origin: { kind: 'zotero', library: 'users/0', itemKey: 'NOTEAAAA' }, authorId: 'me', createdAt: '2026-12-18T09:00:00.000Z' });

describe('PaperNotes (D-55)', () => {
  it('shows notes as text, never as markup, and shortens long ones until asked', async () => {
    const long = 'x'.repeat(2500);
    const core = { paperNotes: vi.fn(async () => [note('n1', '<img src=x onerror="window.pwned=1"> & <b>bold</b>'), note('n2', long)]), paperSources: vi.fn(async () => [] as PaperSource[]) };
    renderLib(<PaperNotes core={core} workId="w1" rev={1} />);
    expect(await screen.findByText('<img src=x onerror="window.pwned=1"> & <b>bold</b>')).toBeTruthy();
    expect(document.querySelector('section[aria-label="Notes"] img, section[aria-label="Notes"] b')).toBeNull();
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
    expect(screen.getAllByText(/From Zotero/)).toHaveLength(2);
    expect(screen.getByText(`${'x'.repeat(2000)}…`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.getByText(long)).toBeTruthy();
  });

  it('shows nothing for a paper without notes, and asks again when the library changes', async () => {
    const core = { paperNotes: vi.fn(async () => [] as PaperNote[]), paperSources: vi.fn(async () => [] as PaperSource[]) };
    const { rerender } = renderLib(<PaperNotes core={core} workId="w1" rev={1} />);
    await act(async () => {});
    expect(screen.queryByRole('region', { name: 'Notes' })).toBeNull();
    core.paperNotes.mockResolvedValueOnce([note('n1', 'Now there is one')]);
    rerender(<PaperNotes core={core} workId="w1" rev={2} />);
    expect(await screen.findByText('Now there is one')).toBeTruthy();
    expect(core.paperNotes).toHaveBeenCalledTimes(2);
  });

  it('says when Zotero no longer has the paper’s item, with or without notes (M10-08)', async () => {
    const core = { paperNotes: vi.fn(async () => [] as PaperNote[]), paperSources: vi.fn(async (): Promise<PaperSource[]> => [{ kind: 'zotero', library: 'personal', removedAtSource: '2026-12-18T09:00:00.000Z' }]) };
    renderLib(<PaperNotes core={core} workId="w1" rev={1} />);
    expect(await screen.findByText(/Removed in Zotero \(your library\) on .*It stays here with its notes/)).toBeTruthy();
    expect(screen.queryByText('Notes')).toBeNull();
  });
});
