import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CoreSnapshot, TriageView, WorkView } from '@researchbase/domain/client';
import { SimulatedCore } from '../../demo/simulatedCore';
import { navProbe, renderWithCore } from '../graph/testUtils';
import { remoteFake } from '../groups/testCore';
import { ReaderView } from '../reader/ReaderView';
import { DiscoverScreen } from '../screens/Discover';
import { triageOf } from './triageStore';

// Triage (READ-TRI-01 to 03). The order itself is tested in the core; here what the reader sees of it and can do with it.
const base = new SimulatedCore({ persist: false }).getSnapshot();
const some = base.works.find((w) => !w.group && !w.locked)!;
const work = (n: number, o: Partial<WorkView> = {}): WorkView => ({ ...some, work: { ...some.work, id: `w${n}`, title: `Paper ${n}` }, projectIds: [], collectionIds: [], reader: null, ...o });
const order = (ids: readonly string[], o: Partial<TriageView> = {}): TriageView => ({ ranked: ids.map((workId, i) => ({ workId, score: i ? 0 : 0.5, reasons: i ? ['nothing in common with what you have read or work on'] : ['cites “Lattice”, which you read'] })), cut: 2, far: [], below: [], asked: { far: 5, below: 5 }, against: { read: 3, projects: 1, problems: 0 }, ...o });
const show = async (snap: Partial<CoreSnapshot>, triage: (ids: string[]) => Promise<TriageView>) => {
  const core = remoteFake({ works: [1, 2, 3, 4].map((n) => work(n)), ...snap }, { triage: vi.fn(triage), setMode: vi.fn(async () => undefined), surveyLibrary: vi.fn(), paperLinks: vi.fn(async () => ({ edges: [], listed: [] })) });
  await act(async () => { renderWithCore(<DiscoverScreen params={{ scope: 'triage' }} />, core as never); });
  return core as unknown as Record<'triage' | 'setMode', ReturnType<typeof vi.fn>> & typeof core;
};
const titles = (name: string) => within(screen.getByRole('region', { name })).queryAllByRole('checkbox').map((c) => c.getAttribute('aria-label')!.replace('Select ', ''));

describe('triage', () => {
  it('says what was compared, gives each paper its reason, and names what the order would hide', async () => {
    await show({}, async (ids) => order(ids, { far: ['w4'], asked: { far: 5, below: 0 } }));
    expect(titles('Read first')).toEqual(['Paper 1', 'Paper 2']);
    expect(titles('Further down')).toEqual(['Paper 3', 'Paper 4']);
    expect(titles('Outside your interests')).toEqual(['Paper 4']);
    expect(screen.getByRole('region', { name: 'Drawn from further down' }).textContent).toContain('Switched off in Settings › Appearance.');
    expect(document.querySelector('.result-item')!.textContent).toContain('Cites “Lattice”, which you read.');
    expect(document.body.textContent).toContain('3 papers you read or kept something of, 1 project and 0 open problems. Nothing was sent.');
  });

  it('an order that rests on nothing says so, and a failure is not "nothing"', async () => {
    const core = await show({}, async (ids) => order(ids, { against: { read: 0, projects: 0, problems: 0 } }));
    expect(document.body.textContent).toContain('their order says nothing');
    core.triage.mockRejectedValue(new Error('The database is closed.'));
    await act(async () => { triageOf(core).set({ of: 'chosen', chosen: ['w2'] }); });
    expect(screen.getByRole('alert').textContent).toBe('The papers could not be ordered: The database is closed.');
  });

  it('takes papers not met yet, of the library, a project, a folder with those below it, or a selection', async () => {
    const p = base.projects[0]!;
    const cols = [{ ...base.collections[0]!, id: 'c1', projectId: p.id, parentId: null, name: 'Programme' }, { ...base.collections[0]!, id: 'c2', projectId: p.id, parentId: 'c1', name: 'Day one' }];
    const reader = base.works.find((w) => w.reader)!.reader!;
    const undecided = { ...reader, pass1: { ...reader.pass1, decision: 'undecided' as const } };
    const works = [work(1, { projectIds: [p.id], collectionIds: ['c2'] }), work(2, { projectIds: [p.id] }), work(3, { reader: { ...undecided, status: 'read' } }), work(4, { reader: { ...undecided, status: 'unread', pass1: { ...reader.pass1, decision: 'skip' } } }), work(5, { reader: { ...undecided, status: 'later' } }), work(6, { group: { workspaceId: 'g', workId: 'x', name: 'G', usable: true } })];
    const core = await show({ works, collections: cols, projects: [p] }, async (ids) => order(ids));
    expect(core.triage.mock.lastCall).toEqual([['w1', 'w2', 'w5']]);
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: /Only papers I have not read/ })); });
    expect(core.triage.mock.lastCall).toEqual([['w1', 'w2', 'w3', 'w4', 'w5']]);
    expect(screen.getByText('First pass done')).toBeTruthy();
    const choose = (value: string) => act(async () => { fireEvent.change(screen.getByLabelText('Papers of'), { target: { value } }); });
    await choose(`project:${p.id}`);
    expect(core.triage.mock.lastCall).toEqual([['w1', 'w2']]);
    await choose('folder:c1');
    expect(core.triage.mock.lastCall).toEqual([['w1']]);
    await act(async () => { triageOf(core).set({ of: 'chosen', chosen: ['w2', 'w6', 'gone'] }); });
    expect(core.triage.mock.lastCall).toEqual([['w2']]);
  });

  it('starts the first pass on the first of them, or on those that are ticked, in their order (READ-TRI-02)', async () => {
    const core = await show({}, async (ids) => order(ids));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'First pass on the top 2' })); });
    expect(core.setMode).toHaveBeenLastCalledWith('w1', 'pass1');
    expect(navProbe.active!.target).toMatchObject({ kind: 'paper', workId: 'w1' });
    expect(triageOf(core).get().queue).toEqual(['w1', 'w2']);
    for (const n of [4, 2]) fireEvent.click(within(screen.getByRole('region', { name: n > 2 ? 'Further down' : 'Read first' })).getByLabelText(`Select Paper ${n}`));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'First pass on the 2 selected' })); });
    expect(triageOf(core).get().queue).toEqual(['w2', 'w4']);
  });

  it('a round that cannot start says why, and begins nothing (review M41-10)', async () => {
    const core = await show({}, async (ids) => order(ids));
    core.setMode.mockRejectedValueOnce(new Error('The database is busy.'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'First pass on the top 2' })); });
    expect(screen.getByRole('alert').textContent).toBe('The database is busy.');
    expect(triageOf(core).get().queue).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'First pass on the top 2' })); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.textContent).toContain('The fit goes from 0 to 1 by fixed rules');
  });

  it('in the first pass the next paper of the round follows, until all are decided (READ-TRI-02)', async () => {
    const core = new SimulatedCore({ persist: false });
    const ids = core.getSnapshot().works.filter((w) => !w.group && !w.locked && w.work.id !== 'w-lattice').slice(0, 2).map((w) => w.work.id);
    for (const id of ['w-lattice', ...ids]) await core.updatePass1(id, { decision: 'undecided' });
    await core.setMode('w-lattice', 'pass1');
    triageOf(core).set({ queue: ['w-lattice', ...ids] });
    renderWithCore(<ReaderView tabKey="t1" workId="w-lattice" />, core);
    const round = () => screen.getByRole('group', { name: 'Your triage' });
    expect(round().textContent).toContain('0 of 3 decided');
    await act(async () => { fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Your decision' })).getByRole('radio', { name: 'Skip' })); });
    await waitFor(() => expect(round().textContent).toContain('1 of 3 decided'));
    await act(async () => { await core.updatePass1(ids[0]!, { decision: 'stop' }); });
    const title = core.getSnapshot().works.find((w) => w.work.id === ids[1])!.work.title;
    await act(async () => { fireEvent.click(within(round()).getByRole('button', { name: `Next: ${title}` })); });
    expect(navProbe.active!.target).toMatchObject({ kind: 'paper', workId: ids[1] });
    expect(core.getSnapshot().works.find((w) => w.work.id === ids[1])!.reader!.mode).toBe('pass1');
    await act(async () => { await core.updatePass1(ids[1]!, { decision: 'continue' }); });
    expect(within(round()).queryByRole('button', { name: /^Next/ })).toBeNull();
    await act(async () => { fireEvent.click(within(round()).getByRole('button', { name: 'Back to the list' })); });
    expect(screen.queryByRole('group', { name: 'Your triage' })).toBeNull();
    expect(navProbe.active!.target).toMatchObject({ kind: 'area', area: 'discover', params: { scope: 'triage' } });
  });
});

describe('the area from one’s own library (READ-TRI-04)', () => {
  it('is asked of this computer only when it is shown', async () => {
    const core = remoteFake({ works: [1, 2, 3].map((n) => work(n)) }, { surveyLibrary: vi.fn(async () => ({ shared: [{ id: 'w3', title: 'Paper 3', by: 2 }], waiting: 0, authors: [], venues: [] })), paperLinks: vi.fn(async () => ({ edges: [], listed: [] })) });
    await act(async () => { renderWithCore(<DiscoverScreen params={{ scope: 'local', seed: 'w1,w2' }} />, core as never); });
    const ask = (core as unknown as { surveyLibrary: ReturnType<typeof vi.fn> }).surveyLibrary;
    expect(ask.mock.calls.flat(2)).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Area/ })); });
    expect(ask).toHaveBeenLastCalledWith(['w1', 'w2']);
    expect(screen.getByRole('region', { name: 'Cited together' }).textContent).toContain('Paper 3by 2 of 2');
    expect(screen.queryByRole('button', { name: /Recent work/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Paper 3' }));
    expect(navProbe.active!.target).toMatchObject({ kind: 'paper', workId: 'w3' });
  });
});
