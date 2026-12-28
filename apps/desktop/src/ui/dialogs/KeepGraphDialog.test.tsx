import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderWithCore } from '../graph/testUtils';
import { KeepGraphDialog } from './KeepGraphDialog';

// Run 4 W8: keeping a graph of chosen papers as a folder. Demonstration data.
describe('Keep the graph as a folder', () => {
  it('after a try that failed half-way, Keep again in the same project uses the folder made (review R4-2b-02)', async () => {
    const core = new SimulatedCore({ persist: false });
    const personal = core.getSnapshot().workspaces.find((w) => w.kind === 'personal')!.id;
    await core.createProject({ workspaceId: personal, name: 'A second project', description: '', visibility: 'private' });
    const snap = core.getSnapshot();
    const [p1, p2] = snap.projects.filter((p) => p.workspaceId === personal);
    expect(p2).toBeTruthy();
    const ids = snap.works.filter((w) => !w.group).slice(0, 2).map((w) => w.work.id);
    const made = vi.spyOn(core, 'createCollection');
    const add = vi.spyOn(core, 'addToProject').mockRejectedValueOnce(new Error('The disk is full.'));
    renderWithCore(<KeepGraphDialog workIds={ids} onClose={() => {}} />, core);
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: p1!.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Keep as a folder' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/The folder was made already; Keep again uses it/);
    // Again in the same project: the folder made is used, none is made twice.
    fireEvent.click(screen.getByRole('button', { name: 'Keep as a folder' }));
    await waitFor(() => expect(add).toHaveBeenCalledTimes(2));
    expect(made).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[1]![2]).toBe(add.mock.calls[0]![2]);
  });

  it('after a failure, a folder made in one project is not sent with another (review R4-2b-02)', async () => {
    const core = new SimulatedCore({ persist: false });
    const personal = core.getSnapshot().workspaces.find((w) => w.kind === 'personal')!.id;
    await core.createProject({ workspaceId: personal, name: 'A second project', description: '', visibility: 'private' });
    const snap = core.getSnapshot();
    const [p1, p2] = snap.projects.filter((p) => p.workspaceId === personal);
    const ids = snap.works.filter((w) => !w.group).slice(0, 2).map((w) => w.work.id);
    const made = vi.spyOn(core, 'createCollection');
    const add = vi.spyOn(core, 'addToProject').mockRejectedValueOnce(new Error('The disk is full.'));
    renderWithCore(<KeepGraphDialog workIds={ids} onClose={() => {}} />, core);
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: p1!.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Keep as a folder' }));
    await screen.findByRole('alert');
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: p2!.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Keep as a folder' }));
    await waitFor(() => expect(add).toHaveBeenCalledTimes(2));
    expect(made).toHaveBeenCalledTimes(2);
    expect(made.mock.calls[1]![0]).toBe(p2!.id);
    expect(add.mock.calls[1]![1]).toBe(p2!.id);
    expect(add.mock.calls[1]![2]).not.toBe(add.mock.calls[0]![2]);
  });
});
