import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GroupKeepDialog, spaceText } from './GroupKeepDialog';

// Run 4 W5.4: what a place holds and what it takes on this computer, beside the choice of what is kept. Synthetic.
describe('the space of a place', () => {
  it('says the papers, files and size as last listed, and how much of it is here', () => {
    expect(spaceText({ papers: 12, files: 8, bytes: 24_300_000, here: 5_100_000 })).toBe('In it: 12 papers with 8 files of 24.3 MB, as last listed; 5.1 MB of them are on this computer. Details, notes and marks take little space.');
    expect(spaceText({ papers: 1, files: 1, bytes: 400_000, here: 0 })).toBe('In it: 1 paper with 1 file of 400 kB, as last listed; 0 kB of them are on this computer. Details, notes and marks take little space.');
    expect(spaceText({ papers: 3, files: 0, bytes: 0, here: 0 })).toBe('In it: 3 papers, with no file listed. Details, notes and marks take little space.');
    expect(spaceText({ papers: 2_000, files: 1_500, bytes: 3_210_000_000, here: 1_000_000_000 })).toMatch(/of 3\.21 GB, as last listed; 1\.00 GB of them/);
  });

  it('stands in the dialog, which saves the choice for the place', async () => {
    const core = { groupKeep: vi.fn(async () => undefined) };
    const onDone = vi.fn();
    render(<GroupKeepDialog core={core} workspaceId="ws_1" scopes={[{ kind: 'project', projectId: 'p1' }]} about="the project “Synthetic”" now={null} space={{ papers: 2, files: 1, bytes: 2_000_000, here: 2_000_000 }} onClose={() => undefined} onDone={onDone} />);
    expect(screen.getByTestId('keep-space')).toHaveTextContent('In it: 2 papers with 1 file of 2.0 MB');
    fireEvent.click(screen.getByRole('radio', { name: /Details only\. Files and discussions are fetched only when you ask/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(core.groupKeep).toHaveBeenCalledWith('ws_1', { kind: 'project', projectId: 'p1' }, 'metadata'));
    expect(onDone).toHaveBeenCalled();
  });

  it('says nothing of space where none is known', () => {
    render(<GroupKeepDialog core={{ groupKeep: vi.fn() }} workspaceId="ws_1" scopes={[{ kind: 'project', projectId: 'p1' }]} about="the project" now={null} onClose={() => undefined} onDone={() => undefined} />);
    expect(screen.queryByTestId('keep-space')).toBeNull();
  });
});
