import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from '../dialogs/testHarness';
import { CommandPalette } from '../shell/CommandPalette';
import { Toasts } from '../shell/Toasts';
import { LibraryScreen } from './Library';

const click = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };
async function withTrash(n = 3) {
  const core = new SimulatedCore({ persist: false });
  const ids = core.getSnapshot().works.filter((w) => w.work.workspaceId.startsWith('ws-personal')).slice(0, n).map((w) => w.work.id);
  renderLib(<><LibraryScreen params={{}} /><Toasts /></>, core);
  await act(() => core.trashWorks(ids));
  return { core, ids, here: () => ids.filter((id) => core.getSnapshot().works.some((w) => w.work.id === id)) };
}
const openTrash = async () => click(screen.getAllByRole('button', { name: /^Trash/ })[0]!);

describe('Trash (U-14)', () => {
  it('restores several chosen papers, and all of them', async () => {
    const { here, ids } = await withTrash();
    await openTrash();
    const restore = () => within(screen.getByRole('toolbar', { name: 'Trash' })).getByRole('button', { name: /^Restore/ });
    expect(restore()).toBeDisabled();
    const boxes = within(screen.getByRole('table', { name: 'Trash' })).getAllByRole('checkbox');
    await click(boxes[0]!);
    await click(boxes[1]!);
    expect(restore()).toHaveTextContent('Restore 2 papers');
    await click(restore());
    expect(here()).toHaveLength(2);
    await click(screen.getByRole('checkbox', { name: 'Select all' }));
    await click(restore());
    expect(here()).toEqual(ids);
    expect(screen.getByText('Trash is empty')).toBeVisible();
  });

  it('asks before it deletes for good, says what goes, and Cancel comes first', async () => {
    const { core, here } = await withTrash();
    const erase = vi.spyOn(core, 'eraseWorks');
    vi.spyOn(core, 'previewErasure').mockResolvedValue({ papers: 3, notes: 1, nuggets: 2, problems: 1, files: 2, megabytes: 4.26, merged: 1, along: 1 });
    await openTrash();
    await click(screen.getByRole('button', { name: 'Empty Trash…' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete for good' });
    expect(dialog).toHaveTextContent('3 papers, 1 note and mark, 2 nuggets, 1 open problem and 2 files (4.3 MB) will be deleted. This cannot be undone.');
    expect(dialog).toHaveTextContent('One merge cannot be undone any more');
    expect(dialog).toHaveTextContent('Backups made before, and libraries that a restore replaced, still hold them.');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(erase).not.toHaveBeenCalled();
    await click(screen.getByRole('button', { name: 'Empty Trash…' }));
    await click(screen.getByRole('button', { name: 'Delete 3 papers for good' }));
    expect(erase).toHaveBeenCalledOnce();
    expect([core.trashedWorks(), here()]).toEqual([[], []]);
  });

  it('is found from the command palette, also by another word, and takes a period', async () => {
    const core = new SimulatedCore({ persist: false });
    const go = vi.fn();
    renderLib(<CommandPalette onClose={go} />, core);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'bin' } });
    await click(screen.getByRole('option', { name: /Go to Trash/ }));
    expect(go).toHaveBeenCalledOnce();
    cleanup();
    await act(() => core.trashWorks([core.getSnapshot().works.find((w) => w.work.workspaceId.startsWith('ws-personal'))!.work.id]));
    renderLib(<LibraryScreen params={{ scope: 'trash' }} />, core);
    expect(screen.getByRole('table', { name: 'Trash' })).toBeVisible();
    await act(async () => { fireEvent.change(screen.getByLabelText('Delete for good by itself'), { target: { value: '90' } }); });
    // It deletes without asking each time, so it is asked once, with what goes at the next start (M51-08).
    expect(core.getSnapshot().settings.trashDays ?? null).toBeNull();
    const asked = screen.getByRole('dialog', { name: 'Delete for good after 90 days' });
    expect(asked).toHaveTextContent('Nothing in Trash is that old now.');
    await click(within(asked).getByRole('button', { name: 'Delete after 90 days' }));
    expect(core.getSnapshot().settings.trashDays).toBe(90);
  });

  it('a refusal is shown, and nothing is gone', async () => {
    const { core } = await withTrash(1);
    vi.spyOn(core, 'eraseWorks').mockRejectedValue(new Error('These papers are not in Trash any more.'));
    await openTrash();
    await click(screen.getByRole('button', { name: 'Empty Trash…' }));
    await click(screen.getByRole('button', { name: 'Delete 1 paper for good' }));
    expect(screen.getByRole('alert')).toHaveTextContent('not in Trash any more');
    expect(core.trashedWorks()).toHaveLength(1);
  });

  it('Undo in the notice, and Ctrl+Z, take a removal back; in a text field Ctrl+Z is the field’s own', async () => {
    const { core, ids, here } = await withTrash(2);
    await click(screen.getByRole('button', { name: 'Undo' }));
    expect(here()).toEqual(ids);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    await act(() => core.trashWorks(ids));
    await act(async () => { fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Search library' }), { key: 'z', ctrlKey: true }); });
    expect(here()).toEqual([]);
    await act(async () => { fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true }); });
    expect(here()).toEqual(ids);
  });
});
