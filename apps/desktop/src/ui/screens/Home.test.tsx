import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { CoreProvider } from '../core';
import { renderLib } from '../dialogs/testHarness';
import { NavProvider } from '../nav';
import { HomeScreen } from './Home';

it('a group’s paper being read is offered to go on with, under the name of its group (ADR 0023)', () => {
  const core = new SimulatedCore({ persist: false });
  const s = core.getSnapshot();
  const w = s.works.find((x) => x.reader)!;
  const updatedAt = new Date().toISOString();
  const groupPapers = [{ ...w, work: { ...w.work, id: 'gp_1', title: 'Read in the group' }, reader: { ...w.reader!, workId: 'gp_1', status: 'reading' as const, updatedAt }, group: { workspaceId: 'ws_1', workId: 'w1', name: 'Synthetic lab', usable: true } }];
  const shown = { ...s, groupPapers };
  vi.spyOn(core, 'getSnapshot').mockReturnValue(shown);
  renderLib(<HomeScreen />, core);
  expect(screen.getAllByRole('button', { name: /Read in the group/ }).length).toBeGreaterThan(0);
  expect(screen.getByText(/^Synthetic lab · /)).toBeInTheDocument();
});

it('going on with a paper names the page and what is clear, and claims no total it does not know', () => {
  const core = new SimulatedCore({ persist: false });
  const s = core.getSnapshot();
  const w = s.works.find((x) => x.reader)!;
  const reading = (id: string, title: string, lastPiece: string, pieces: object) =>
    ({ ...w, work: { ...w.work, id, title }, reader: { ...w.reader!, workId: id, status: 'reading' as const, updatedAt: new Date().toISOString(), lastPiece, pieces } });
  const shown = { ...s, works: [reading('w_1', 'With pages', 'page-7', { a: 'clear', b: 'clear', c: 'read' }), reading('w_2', 'With a name of its own', 'sec-x', { a: 'read' })] };
  vi.spyOn(core, 'getSnapshot').mockReturnValue(shown as never);
  renderLib(<HomeScreen />, core);
  expect(screen.getByText(/ · 2 pieces clear · stopped on page 7 · /)).toBeInTheDocument();
  expect(screen.queryByText(/page-7|sec-x|pieces? clear.* of | 0 pieces/)).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
});

describe('the example (REQ-REL-03)', () => {
  const real = (example: object | null, works: 'none' | 'some' = 'none') => {
    const core = new SimulatedCore({ persist: false });
    const s = core.getSnapshot();
    const shown = { ...s, works: works === 'none' ? [] : s.works, settings: { ...s.settings, example } };
    vi.spyOn(core, 'getSnapshot').mockReturnValue(shown as never);
    return { core, projectId: s.projects[0]!.id };
  };

  it('is offered where there is no paper yet, and not twice while it is being added', async () => {
    const { core } = real(null);
    let done = () => undefined as void;
    const add = vi.spyOn(core, 'addExample').mockImplementation(() => new Promise<void>((ok) => { done = ok; }));
    render(<CoreProvider core={core} demo={false}><NavProvider persist={false}><HomeScreen /></NavProvider></CoreProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Look at an example' }));
    expect(screen.getByRole('button', { name: 'Adding the example…' })).toBeDisabled();
    done();
    expect(await screen.findByRole('button', { name: 'Look at an example' })).toBeEnabled();
    expect(add).toHaveBeenCalledOnce();
  });

  it('is not offered in the demonstration, which is one', () => {
    const { core } = real(null);
    renderLib(<HomeScreen />, core);
    expect(screen.getByRole('button', { name: /Import PDFs/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Look at an example' })).toBeNull();
  });

  it('is named as invented while it is there, and goes after a question that says what becomes of everything', async () => {
    const { core, projectId } = real({ projectId: 'x', workIds: [], pages: [], ideas: {}, problems: {}, tables: {} }, 'some');
    const s = core.getSnapshot();
    (s.settings.example as { projectId: string }).projectId = projectId;
    const remove = vi.spyOn(core, 'removeExample').mockResolvedValue();
    render(<CoreProvider core={core} demo={false}><NavProvider persist={false}><HomeScreen /></NavProvider></CoreProvider>);
    expect(screen.getByText(/its papers, authors and numbers do not exist/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open the example project' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove the example' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Remove the example?' }));
    expect(dialog.getByText(/go to Trash with your notes on them/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove the example' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove the example' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(remove).toHaveBeenCalledOnce();
  });
});
