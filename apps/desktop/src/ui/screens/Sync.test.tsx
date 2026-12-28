import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { SyncScreen } from './Sync';
import { ReadingGroupScreen } from './ReadingGroup';
import { renderWithCore } from '../wiki/testUtils';

beforeEach(() => localStorage.clear());

describe('SyncScreen', () => {
  it('shows rules and explains each paper’s effective setting', () => {
    const { core } = renderWithCore(<SyncScreen />);
    const rules = screen.getByRole('table', { name: 'Synchronization rules' });
    expect(within(rules).getAllByRole('row').length).toBeGreaterThan(1);
    const effective = screen.getByRole('table', { name: 'Effective synchronization' });
    const groupWorks = core.getSnapshot().works.filter((w) => w.work.workspaceId === core.getSnapshot().workspaces.find((x) => x.kind === 'group')!.id);
    expect(within(effective).getAllByRole('row')).toHaveLength(groupWorks.length + 1);
    for (const w of groupWorks) expect(screen.getByTestId(`because-${w.work.id}`).textContent).not.toBe('');
  });

  it('adds and removes a per-paper rule', async () => {
    const { core } = renderWithCore(<SyncScreen />);
    const before = core.getSnapshot().sync.settings.rules.length;
    const builder = screen.getByRole('group', { name: 'Add a rule' });
    fireEvent.change(within(builder).getByLabelText('Keep on this computer'), { target: { value: 'excluded' } });
    fireEvent.click(within(builder).getByRole('button', { name: 'Add rule' }));
    await waitFor(() => expect(core.getSnapshot().sync.settings.rules.length).toBe(before + 1));
    const added = core.getSnapshot().sync.settings.rules.find((r) => r.scope.kind === 'paper' && r.residency === 'excluded')!;
    expect(added).toBeDefined();
    const workId = (added.scope as { workId: string }).workId;
    expect(core.getSnapshot().works.find((w) => w.work.id === workId)?.sync.residency).toBe('not-synced');
    const removeButtons = screen.getAllByRole('button', { name: /^Remove rule/ });
    fireEvent.click(removeButtons[removeButtons.length - 1]!);
    await waitFor(() => expect(core.getSnapshot().sync.settings.rules.length).toBe(before));
  });

  it('toggles a content class', async () => {
    const { core } = renderWithCore(<SyncScreen />);
    const box = screen.getByRole('checkbox', { name: /Reading progress/ });
    const was = core.getSnapshot().sync.settings.contentClasses.progress;
    fireEvent.click(box);
    await waitFor(() => expect(core.getSnapshot().sync.settings.contentClasses.progress).toBe(!was));
  });

  it('walks the offline conflict through to “keep both”', async () => {
    const { core } = renderWithCore(<SyncScreen />);
    fireEvent.click(screen.getByRole('button', { name: /Go offline/ }));
    await waitFor(() => expect(screen.getByText(/Offline · everything local keeps working/)).toBeInTheDocument());
    const page = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-admission')!;
    await act(() => core.saveWikiPage({ id: page.id, title: page.title, body: `${page.body}\nOffline line.`, tags: page.tags, parentId: page.parentId, audience: page.audience, workspaceId: page.workspaceId }));
    expect(within(screen.getByLabelText('Queued changes')).getByText(/Cache admission control/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Simulate a remote edit by another member' }));
    fireEvent.click(await screen.findByRole('button', { name: /Go online/ }));
    const conflict = await screen.findByTestId('conflict');
    expect(conflict).toHaveTextContent('Offline line.');
    expect(conflict).toHaveTextContent('added on another device');
    // Each version scrolls in its box, so each can be reached by keyboard (axe: scrollable-region-focusable).
    expect(conflict.querySelectorAll('pre').length).toBeGreaterThanOrEqual(2);
    for (const pre of conflict.querySelectorAll('pre')) expect(pre).toHaveAttribute('tabindex', '0');
    fireEvent.click(within(conflict).getByRole('button', { name: 'Keep both' }));
    await waitFor(() => expect(screen.queryByTestId('conflict')).toBeNull());
    await act(() => core.syncNow());
    // Keep both: the server version stays and the offline text is appended as a marked conflict copy.
    const body = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-admission')!.body;
    expect(body).toContain('added on another device');
    expect(body).toContain('Conflict copy kept from your offline edit');
    expect(body).toContain('Offline line.');
    expect(core.getSnapshot().sync.conflicts).toHaveLength(0);
  });

  it('replaying a lost acknowledgement does not apply a change twice', async () => {
    const { core } = renderWithCore(<SyncScreen />);
    const page = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-drift')!;
    await act(() => core.saveWikiPage({ id: page.id, title: page.title, body: `${page.body}\nOnce.`, tags: page.tags, parentId: page.parentId, audience: page.audience, workspaceId: page.workspaceId }));
    await act(() => core.syncNow());
    const body = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-drift')!.body;
    fireEvent.click(screen.getByRole('button', { name: /Replay last operation/ }));
    await act(() => core.syncNow());
    expect(core.getSnapshot().wikiPages.find((p) => p.id === 'wk-drift')!.body).toBe(body);
    expect(body.match(/Once\./g)).toHaveLength(1);
  });
});

describe('ReadingGroupScreen', () => {
  it('lists the upcoming session with handout and archive', () => {
    renderWithCore(<ReadingGroupScreen />);
    expect(screen.getAllByRole('button', { name: 'Start from the shared handout' }).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Archive \(/).length).toBeGreaterThan(0);
    // Other members' progress is not shown unless progress sharing is on.
    expect(screen.getAllByText('Progress not shared').length).toBeGreaterThan(0);
  });

  it('schedules a session', async () => {
    const { core } = renderWithCore(<ReadingGroupScreen />);
    const before = core.getSnapshot().sessions.length;
    fireEvent.click(screen.getByRole('button', { name: /Schedule session/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Schedule a reading session' });
    fireEvent.change(within(dialog).getByLabelText('Discussion questions'), { target: { value: 'Q1\n\nQ2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Schedule' }));
    await waitFor(() => expect(core.getSnapshot().sessions.length).toBe(before + 1));
    await act(() => core.syncNow());
    const added = core.getSnapshot().sessions.find((s) => s.questions.join('|') === 'Q1|Q2');
    expect(added).toBeDefined();
  });
});
