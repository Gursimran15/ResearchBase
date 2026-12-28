import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Capability } from '../capabilities';
import type { GroupLibraryView, GroupPaper } from '@researchbase/domain/groupLibrary';
import type { SharedOverview } from '@researchbase/domain/groupShared';
import type { GroupView } from '@researchbase/domain/groups';
import type { RemoteCore } from '../../remote/remoteCore';
import { CoreProvider } from '../core';
import { NavProvider, useNav, type Area } from '../nav';
import { defaultReader } from '../reader/context';
import { renderTab } from '../screens/registry';
import { CommandPalette } from '../shell/CommandPalette';
import { Onboarding } from '../shell/Onboarding';
import { remoteFake } from './testCore';

const at = new Date().toISOString();
const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const group = (over: Partial<GroupView> = {}): GroupView => ({ workspaceId: 'ws_1', name: 'Synthetic lab', origin: 'https://lab.example.org', state: 'open', waiting: 0, held: 0, conflicts: 0, leftOut: 0, last: null, lastDone: null, ...over });
const paper: GroupPaper = { id: 'w1', title: 'Synthetic paper', authors: [], year: 2024, venue: '', citationKey: 'k', entryType: 'article', status: 'published', places: [{ projectId: 'p1', folderId: null }], unsent: false };
const library = (over: Partial<GroupLibraryView> = {}): GroupLibraryView => ({
  workspaceId: 'ws_1', memberId: 'm2', folders: [], trash: [], papers: [paper],
  directory: { projects: [{ id: 'p1', name: 'Shared', visibility: 'group', ownerId: 'm1', role: 'researcher' }, { id: 'p2', name: 'For two', visibility: 'selected', ownerId: 'm1', role: 'viewer' }], people: [{ id: 'm1', name: 'Ada Test', role: 'owner' }, { id: 'm2', name: 'Ben Test', role: 'researcher' }] }, ...over,
});
const word = { projectId: 'p1', workId: 'w1', authorId: 'm1', createdAt: at };
const said: SharedOverview = {
  words: [
    { ...word, id: 'c1', kind: 'comment', words: 'Yes, by lemma 2.', on: 'n1' },
    { ...word, id: 'd1', kind: 'discussion', words: 'What next?', workId: null, projectId: 'p2' },
    { ...word, id: 'g1', kind: 'page', words: 'About a deleted paper', workId: 'w9', authorId: 'm9', lost: true },
  ],
  sessions: [
    { id: 's0', projectId: 'p1', workId: 'w1', date: day(-30), presenterId: 'm1', archived: true, questions: [] },
    { id: 's1', projectId: 'p1', workId: 'w9', date: day(-1), presenterId: null, archived: false, questions: [] },
    { id: 's2', projectId: 'p2', workId: 'w1', date: day(0), presenterId: 'm2', archived: false, questions: ['Why n > 1?'] },
    { id: 's4', projectId: 'p1', workId: 'w1', date: day(5), presenterId: 'm1', archived: true, questions: [] },
    { id: 's3', projectId: 'p1', workId: 'w1', date: day(9), presenterId: 'm1', archived: false, questions: [] },
  ],
};
const can = (...on: Capability[]) => Object.fromEntries(['library', ...on].map((c) => [c, true])) as never;
const core = (groups: GroupView[], over: Record<string, unknown> = {}) =>
  remoteFake({ capabilities: can('groupWorkspaces', 'sync'), groups: { groups, schedule: { frequency: 'manual', minutes: 15 } } }, {
    groupLibrary: vi.fn(async () => library()), groupOverview: vi.fn(async () => said), groupShared: vi.fn(async () => []), groupExchange: vi.fn(async () => undefined), completeOnboarding: vi.fn(async () => undefined), ...over,
  });
let nav: ReturnType<typeof useNav>;
const Active = () => { nav = useNav(); return <>{renderTab(nav.active)}</>; };
const show = (c: RemoteCore, area?: Area, more?: React.ReactNode) => {
  render(<CoreProvider core={c} demo={false}><NavProvider persist={false}><Start area={area} />{more}</NavProvider></CoreProvider>);
};
const Start = ({ area }: { area?: Area }) => {
  const n = useNav();
  nav = n;
  return n.active.target.kind === 'area' && n.active.target.area === 'home' ? (area ? <button type="button" onClick={() => n.goArea(area)}>go</button> : null) : <Active />;
};
const go = (c: RemoteCore, area: Area) => { show(c, area); fireEvent.click(screen.getByRole('button', { name: 'go' })); };
const rows = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map((r) => r.textContent);

describe('Shared with me, on the groups joined', () => {
  it('lists the projects and what others wrote, and opens the place where it was written', async () => {
    const c = core([group()]);
    go(c, 'shared');
    await screen.findByRole('list', { name: 'Projects' });
    expect(rows('Projects')).toEqual([expect.stringMatching(/^Shared1 paper · seen by everyone in the group/), expect.stringMatching(/^For two0 papers · seen by selected members/)]);
    const list = rows('What others wrote last');
    expect(list[0]).toMatch(/Yes, by lemma 2\..*Ada Test commented .* on “Synthetic paper” · Shared/);
    expect(list[1]).toMatch(/What next\?.*Ada Test started a discussion .* · For two/);
    expect(list[2]).toMatch(/Someone who left the group wrote a page .* on “a paper that is no longer here”.*Not on the server/);
    // Where the paper is gone there is nothing to open.
    expect(screen.getAllByRole('button', { name: /^Open: / })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Open: Yes, by lemma 2.' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'The group on “Synthetic paper”' })).getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(c.groupShared).toHaveBeenCalledWith('ws_1', { workId: 'w1' });
    fireEvent.click(screen.getByRole('button', { name: 'Open: What next?' }));
    expect(await screen.findByRole('dialog', { name: 'Pages, ideas and reading group of For two' })).toBeInTheDocument();
  });

  it('leads to the project in the Library, each time', async () => {
    go(core([group()]), 'shared');
    fireEvent.click(await screen.findByRole('button', { name: 'Open in the Library: For two' }));
    expect(await screen.findByRole('heading', { name: 'For two' })).toBeInTheDocument();
    expect(nav.active.target).toMatchObject({ area: 'library', params: { group: 'ws_1', project: 'p2' } });
  });

  it('says why nothing of a group can be shown, and never that nothing is shared', async () => {
    go(core([
      group({ workspaceId: 'ws_1', name: 'Broken' }), group({ workspaceId: 'ws_2', name: 'New' }), group({ workspaceId: 'ws_3', name: 'Without' }), group({ workspaceId: 'ws_4', name: 'Waiting', state: 'pending' }),
    ], {
      groupLibrary: vi.fn(async (ws: string) => { if (ws === 'ws_1') throw new Error('disk'); return library(ws === 'ws_2' ? { directory: null } : { directory: { projects: [], people: [] } }); }),
    }), 'shared');
    await waitFor(() => expect(screen.getByRole('region', { name: 'Broken' })).toHaveTextContent('could not be read'));
    expect(screen.getByRole('region', { name: 'New' })).toHaveTextContent('Shown after the first exchange');
    expect(screen.getByRole('region', { name: 'Without' })).toHaveTextContent('You see no project of this group yet.');
    expect(screen.getByRole('region', { name: 'Waiting' })).toHaveTextContent('has to approve you first');
  });

  it('in no group it says so and leads to joining one', async () => {
    go(core([]), 'shared');
    expect(screen.getByText('You are in no group on this computer')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Join or create a group' }));
    expect(await screen.findByRole('heading', { name: 'Storage on this computer' })).toBeInTheDocument();
  });
});

describe('Reading group, on the groups joined', () => {
  it('shows today’s session among the next ones, the earlier ones apart, and opens the project', async () => {
    go(core([group()]), 'reading-group');
    await screen.findByRole('list', { name: 'Next sessions' });
    const next = screen.getByRole('list', { name: 'Next sessions' });
    expect([...next.children].map((r) => r.textContent)).toEqual([expect.stringMatching(/Synthetic paper.*For two · you present · 1 question.*Why n > 1\?/), expect.stringMatching(/Synthetic paper.*Shared · Ada Test presents/)]);
    const before = screen.getByRole('list', { name: 'Earlier sessions' });
    expect([...before.children].map((r) => r.textContent)).toEqual([expect.stringMatching(/Synthetic paper/), expect.stringMatching(/a paper that is no longer here.*not marked as over/), expect.stringMatching(/Ada Test presents(?!.*not marked)/)]);
    fireEvent.click(within(next).getAllByRole('button')[0]!);
    expect(await screen.findByRole('dialog', { name: 'Pages, ideas and reading group of For two' })).toBeInTheDocument();
  });

  it('a session can be planned where none is yet', async () => {
    go(core([group()], { groupOverview: vi.fn(async () => ({ words: [], sessions: [] })) }), 'reading-group');
    expect(await screen.findByText('None is planned.')).toBeInTheDocument();
    // Not where this member may only read.
    expect(screen.queryByRole('button', { name: 'For two…' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Shared…' }));
    expect(await screen.findByRole('dialog', { name: 'Pages, ideas and reading group of Shared' })).toHaveTextContent('Plan a reading session…');
  });
});

describe('what else waits for groups', () => {
  it('without groups in this installation the areas say so', () => {
    go(remoteFake({ capabilities: can() }), 'shared');
    expect(screen.getByRole('status')).toHaveTextContent('Not in this version of ResearchBase');
  });

  it.each([['Join a research group', 'join', /join/i], ['Create a group', 'create', /create/i]])('at the first start “%s” leads to its dialog', async (name, choice, title) => {
    const c = core([]);
    show(c, undefined, <First />);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }));
    expect(c.completeOnboarding).toHaveBeenCalledWith(choice);
    expect(await screen.findByRole('dialog', { name: title })).toBeInTheDocument();
  });

  it('“Synchronize now” exchanges with the groups, and is offered only to whoever has one', async () => {
    const c = core([group()]);
    show(c, undefined, <CommandPalette onClose={() => undefined} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'synchronize' } });
    fireEvent.click(screen.getByText('Synchronize now'));
    expect(c.groupExchange).toHaveBeenCalledTimes(1);
  });
  it('“Synchronize now” is not offered without a group', () => {
    show(core([]), undefined, <CommandPalette onClose={() => undefined} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'synchronize' } });
    expect(screen.queryByText('Synchronize now')).toBeNull();
  });

  it.each([['Members and permissions', 'Members and projects…'], ['Devices', 'sign this computer out']])('Settings point to the group for “%s”', async (name, words) => {
    go(core([group()]), 'settings');
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name }));
    expect(screen.getByRole('region', { name })).toHaveTextContent(words);
    fireEvent.click(screen.getByRole('button', { name: 'Go to Sync and storage' }));
    expect(await screen.findByRole('list', { name: 'Groups' })).toBeInTheDocument();
  });
});

/** The first start, gone once something was chosen, as in the shell. */
const First = () => (useNav().active.target.kind === 'area' && nav.tabs.length === 1 && (nav.active.target as { area?: string }).area === 'home' ? <Onboarding /> : null);

describe('papers of groups read here, and words not kept (review M29-05, ADR 0024)', () => {
  const read = (id: string, title: string, usable: boolean) => ({ ...remoteFake({}).getSnapshot().works[0]!, work: { ...remoteFake({}).getSnapshot().works[0]!.work, id, title }, reader: { ...defaultReader('me', id), status: 'read', updatedAt: at }, group: { workspaceId: 'ws_1', workId: 'w', name: 'Synthetic lab', usable } });
  const withRead = (groups: GroupView[], over: Record<string, unknown> = {}) => {
    const c = core(groups, over);
    const snap = { ...c.getSnapshot(), groupPapers: [read('gp1', 'Read and withdrawn', false), read('gp2', 'Still there', true)] };
    return Object.assign(c, { getSnapshot: () => snap });
  };

  it('a paper set to “read” whose file was withdrawn is found again, also without the group, and opens', async () => {
    go(withRead([]), 'shared');
    expect(await screen.findByText('You are in no group on this computer')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Papers of groups you read here' });
    expect(within(list).getAllByRole('listitem').map((l) => l.textContent)).toEqual([
      expect.stringMatching(/Read and withdrawn.*Synthetic lab.*its file cannot be opened now; your notes can/), expect.not.stringMatching(/cannot be opened/)]);
    fireEvent.click(within(list).getByRole('button', { name: 'Open Read and withdrawn' }));
    expect(nav.active.target).toMatchObject({ kind: 'paper', workId: 'gp1' });
  });

  it('keeps only one’s own words when asked, after saying what is lost', async () => {
    const groupLetPaperGo = vi.fn().mockRejectedValueOnce(new Error('It did not work.')).mockResolvedValue(true);
    go(withRead([group()], { groupLetPaperGo }), 'shared');
    fireEvent.click(await screen.findByRole('button', { name: 'Keep only my words: Still there' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Quotations, highlighted places and reading progress are deleted, and cannot be brought back.');
    fireEvent.click(screen.getByRole('button', { name: 'Keep only my words' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('It did not work.');
    fireEvent.click(screen.getByRole('button', { name: 'Keep only my words' }));
    expect(await screen.findByText('Your words are notes on the paper in your library now.')).toBeInTheDocument();
    expect(groupLetPaperGo).toHaveBeenLastCalledWith('gp2');
  });

  it('the command palette finds them', async () => {
    show(withRead([group()]), undefined, <CommandPalette onClose={() => undefined} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'withdrawn' } });
    expect(screen.getByRole('option', { name: /Read and withdrawn.*Paper of Synthetic lab, read here/ })).toBeInTheDocument();
  });

  it('M30-05: the reading group says so too, does not claim that nothing is planned, and leads to every project', async () => {
    const part = { words: [], sessions: [], partial: true as const };
    go(core([group()], { groupOverview: vi.fn(async () => part) }), 'reading-group');
    expect(await screen.findByText(/sessions may be missing here/)).toBeInTheDocument();
    expect(screen.queryByText('None is planned.')).toBeNull();
    expect(screen.getByText('Pages, ideas and reading group of:')).toBeInTheDocument();
    // Also to one this member only reads.
    expect(screen.getByRole('button', { name: 'For two…' })).toBeInTheDocument();
  });

  it('says when some of what was written is not on this computer', async () => {
    go(core([group()], { groupOverview: vi.fn(async () => ({ words: [], sessions: [], partial: true })) }), 'shared');
    expect(await screen.findByText(/Some of what the group wrote is not kept on this computer/)).toBeInTheDocument();
  });
});
