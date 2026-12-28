import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiFragment, Nugget, NuggetLink, OpenProblem } from '@researchbase/domain/types';
import { digest } from '@researchbase/domain/ai/pass3';
import { RemoteCore } from '../../../remote/remoteCore';
import { NavProvider } from '../../nav';
import { ReaderProvider, type ReaderCtxValue } from '../context';
import { Pass3Guide } from './Pass3Guide';

// Pass 3 in the window (READ-PTHR-01 to 09). The core is a stand-in here: its rules are tested in the core.
const nugget = (id: string, o: Partial<Nugget> = {}): Nugget => ({ id, workId: 'work-1', kind: 'claim', text: `Nugget ${id}`, quote: '', pieceId: 'p', ownerId: 'me', checked: true, ...o });
const fragment = (o: Partial<AiFragment>): AiFragment => ({ id: 'f1', workId: 'work-1', readerId: 'me', kind: 'nugget', pieceIds: ['p'], grounding: 'interpretation', text: 'Proposed', checked: false, createdInMode: 'pass3', model: 'model-a', createdAt: '2026-12-19', decision: null, versionId: 'v1', ...o });
const link = (o: Partial<NuggetLink> = {}): NuggetLink => ({ id: 'l1', workId: 'work-1', nuggetId: 'n1', target: { kind: 'project', id: 'pr1' }, relation: 'fits', there: 'bursty loads', text: '', remark: '', ownerId: 'me', createdAt: '', ...o });
const problem = (o: Partial<OpenProblem> = {}): OpenProblem => ({ id: 'o1', title: 'Bursts?', whyItMatters: 'They happen', nuggetId: 'n1', workId: 'work-1', projectId: null, ownerId: 'me', status: 'open', ...o });

interface Given { nuggets?: Nugget[]; links?: NuggetLink[]; problems?: OpenProblem[]; ai?: AiFragment[]; pass3?: object; aiOn?: boolean; pages?: object[]; workId?: string; group?: { workspaceId: string; workId: string } }
let core: Record<string, ReturnType<typeof vi.fn>>;
let send: ReturnType<typeof vi.fn>;
let hide: ReturnType<typeof vi.fn>;
function show(g: Given = {}) {
  const work = (id: string, title: string) => ({ work: { id, title, authors: [], year: 2026, workspaceId: 'ws', doi: '' }, versions: [], reader: null });
  const value = {
    core, send, wv: { ...work(g.workId ?? 'work-1', 'A Synthetic Cache'), ...(g.group ? { group: g.group } : {}) }, versionId: 'v1', units: [], unitsAt: () => [], currentUnit: null, aiOn: g.aiOn !== false, canAsk: () => g.aiOn !== false, hidePaper: true, setHidePaper: hide,
    reader: { mode: 'pass3', pass3: { rebuild: '', rebuildFinished: false, hintsUsed: 0, ...g.pass3 } }, aiCtx: { aiEnabled: true, mode: 'pass3', pieces: {}, showAiHighlights: true },
    snap: { me: { id: 'me' }, works: [work('work-1', 'A Synthetic Cache'), work('work-2', 'Old caches'), { ...work('gp_1', 'Of a group'), group: {} }], projects: [{ id: 'pr1', name: 'Thesis' }], nuggets: g.nuggets ?? [], nuggetLinks: g.links ?? [], problems: g.problems ?? [], aiFragments: g.ai ?? [], wikiPages: g.pages ?? [] },
    showPlace: vi.fn(), jumpTo: vi.fn(),
  } as unknown as ReaderCtxValue;
  return <NavProvider><ReaderProvider value={value}><Pass3Guide /></ReaderProvider></NavProvider>;
}
const section = (name: RegExp) => within(screen.getByRole('region', { name }));
const click = async (b: HTMLElement) => { await act(async () => { fireEvent.click(b); }); };

beforeEach(() => {
  localStorage.clear();
  const made = ['updatePass3', 'decideFragment', 'setFragmentChecked', 'saveNugget', 'updateNugget', 'removeNugget', 'saveLink', 'removeLink', 'saveProblem', 'removeProblem', 'saveWikiPage', 'changeWikiPage', 'groupSharedChange', 'groupLibrary', 'removeFragments'];
  core = Object.fromEntries(made.map((m) => [m, vi.fn(async () => 'id-1')]));
  Object.setPrototypeOf(core, RemoteCore.prototype);
  send = vi.fn(async () => ({ ok: true, fragmentIds: ['x'] }));
  hide = vi.fn();
});

describe('Pass 3', () => {
  it('a hint is about what stands in the box now, and the comparison opens after the rebuild', async () => {
    render(show({ pass3: { hintsUsed: 2 } }));
    const box = screen.getByRole('textbox', { name: /Rebuild it yourself/ });
    fireEvent.change(box, { target: { value: 'The cache learns from the past' } });
    await click(screen.getByRole('button', { name: /one hint/ }));
    expect(core.updatePass3!.mock.calls[0]).toEqual(['work-1', { rebuild: 'The cache learns from the past' }]);
    expect(core.updatePass3!.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]!);
    expect(send).toHaveBeenCalledExactlyOnceWith({ kind: 'rebuild-hint' });
    expect(screen.getByText('2 hints used')).toBeTruthy();
    expect(section(/Compare/).queryByRole('textbox')).toBeNull();
    expect(section(/Compare/).queryByRole('button')).toBeNull();
    await click(screen.getByRole('button', { name: 'I have finished my rebuild' }));
    expect(core.updatePass3).toHaveBeenLastCalledWith('work-1', { rebuild: 'The cache learns from the past', rebuildFinished: true });
    expect(hide).toHaveBeenCalledWith(false);
  });

  it('everything can be done by hand without AI (REQ-GEN-04)', async () => {
    render(show({ aiOn: false, nuggets: [nugget('n1')], pass3: { rebuild: 'Mine', rebuildFinished: true } }));
    for (const name of [/one hint/, /Compare with/, /Propose/, /Suggest/, /Find open/, /wording/]) expect(screen.queryByRole('button', { name })).toBeNull();
    const left = screen.getByRole('textbox', { name: 'You left out' });
    fireEvent.change(left, { target: { value: 'The load' } });
    fireEvent.blur(left);
    expect(core.updatePass3).toHaveBeenCalledWith('work-1', { own: { leftOut: 'The load' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Kind of the new nugget' }), { target: { value: 'idea' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'New nugget' }), { target: { value: 'Try bursts' } });
    await click(section(/Nuggets/).getByRole('button', { name: 'Add' }));
    expect(core.saveNugget).toHaveBeenCalledWith(expect.objectContaining({ workId: 'work-1', kind: 'idea', text: 'Try bursts' }));
    expect(screen.getByRole('textbox', { name: 'New nugget' })).toHaveProperty('value', '');

    const links = section(/Links/);
    const add = links.getByRole('button', { name: 'Add link', hidden: true });
    expect(add).toHaveProperty('disabled', true);
    const target = links.getByRole('combobox', { name: 'Project or paper', hidden: true });
    // The paper itself and papers of groups are not offered.
    expect([...target.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Choose a project or paper', 'Thesis', 'Old caches']);
    const relations = () => [...links.getByRole('combobox', { name: 'Relation', hidden: true }).querySelectorAll('option')].slice(1).map((o) => o.textContent);
    fireEvent.change(target, { target: { value: 'project:pr1' } });
    expect(relations()).toEqual(['fits into', 'changes']);
    fireEvent.change(target, { target: { value: 'work:work-2' } });
    expect(relations()).toEqual(['agrees with', 'extends', 'contradicts']);
    fireEvent.change(links.getByRole('combobox', { name: 'Relation', hidden: true }), { target: { value: 'contradicts' } });
    await click(add);
    expect(core.saveLink).toHaveBeenCalledWith({ nuggetId: 'n1', target: { kind: 'work', id: 'work-2' }, relation: 'contradicts', there: '', remark: '' });

    const problems = section(/Open problems/);
    fireEvent.change(problems.getByRole('textbox', { name: 'Open problem', hidden: true }), { target: { value: 'Bursts?' } });
    expect(problems.getByRole('button', { name: 'Save', hidden: true })).toHaveProperty('disabled', true);
    fireEvent.change(problems.getByRole('textbox', { name: 'Why it matters', hidden: true }), { target: { value: 'They happen' } });
    await click(problems.getByRole('button', { name: 'Save', hidden: true }));
    expect(core.saveProblem).toHaveBeenCalledWith({ title: 'Bursts?', whyItMatters: 'They happen', workId: 'work-1', nuggetId: null });
  });

  it('keeps apart what is the reader’s, what is proposed and what was discarded', async () => {
    render(show({ nuggets: [nugget('n1', { model: 'model-a', fragmentId: 'f0' }), nugget('n2')], links: [link()], ai: [fragment({ id: 'f0', decision: 'accepted', text: 'Taken' }), fragment({ id: 'f1' }), fragment({ id: 'f2', text: 'Refused', decision: 'rejected' })] }));
    const n = section(/Nuggets/);
    expect(n.queryByText('Taken')).toBeNull();
    expect(n.getAllByText('in a model’s words')).toHaveLength(1);
    expect(n.getByText('1 discarded nugget, not proposed again')).toBeTruthy();
    expect(n.getAllByText('Refused', { selector: '.ai-text' }).map((x) => !!x.closest('details'))).toEqual([true]);
    const proposed = n.getByText('Proposed', { selector: '.ai-text' }).closest('[data-fragment]') as HTMLElement;
    await click(within(proposed).getByRole('button', { name: 'Keep' }));
    expect(core.decideFragment).toHaveBeenLastCalledWith('f1', 'accepted');
    await click(within(proposed).getByRole('button', { name: 'Discard' }));
    expect(core.decideFragment).toHaveBeenLastCalledWith('f1', 'rejected');
    // What goes with it is said on the button.
    expect(n.getByRole('button', { name: 'Remove “Nugget n1”' }).textContent).toBe('Remove with 1 link');
    expect(n.getByRole('button', { name: 'Remove “Nugget n2”' }).textContent).toBe('Remove');
    await click(n.getByRole('button', { name: 'Edit “Nugget n1”' }));
    fireEvent.change(n.getByRole('textbox', { name: 'Text of the nugget' }), { target: { value: 'My words' } });
    await click(n.getByRole('button', { name: 'Save' }));
    expect(core.updateNugget).toHaveBeenCalledWith('n1', { text: 'My words' });
    expect(n.queryByRole('textbox', { name: 'Text of the nugget' })).toBeNull();
  });

  it('a proposed link shows both sides and can be taken only after it was checked; a refusal of the core is said', async () => {
    const f = fragment({ kind: 'link', text: 'They differ', meta: { nuggetId: 'n1', targetKind: 'project', targetId: 'pr1', targetName: 'Thesis', relation: 'changes', there: 'bursty loads' } });
    const given = { nuggets: [nugget('n1', { quote: 'A steady load.' })] };
    const { rerender } = render(show({ ...given, ai: [f] }));
    const links = () => section(/Links/);
    expect(links().getByText('“bursty loads”')).toBeTruthy();
    expect(links().getByRole('button', { name: /passage: A steady load\./ })).toBeTruthy();
    expect(links().getByRole('button', { name: 'Accept link' })).toHaveProperty('disabled', true);
    expect(links().getByText(/Read both passages/)).toBeTruthy();
    rerender(show({ ...given, ai: [{ ...f, checked: true }] }));
    core.decideFragment!.mockRejectedValueOnce(new Error('The nugget of this link is not there any more.'));
    await click(links().getByRole('button', { name: 'Accept link' }));
    expect((await links().findByRole('alert')).textContent).toBe('The nugget of this link is not there any more.');
  });

  it('says when a comparison was made for an earlier rebuild, and not for this one', () => {
    const at = (rebuild: string) => show({ pass3: { rebuild, rebuildFinished: true }, ai: [fragment({ kind: 'rebuild-compare', text: 'The load', meta: { list: 'left-out', of: '4-0' } })] });
    const { rerender } = render(at('Mine'));
    expect(screen.getByText(/made for an earlier version/)).toBeTruthy();
    expect(screen.getByText('The load')).toBeTruthy();
    const now = (meta: object) => show({ pass3: { rebuild: ' Mine ', rebuildFinished: true }, ai: [fragment({ kind: 'rebuild-compare', text: 'The load', meta: { list: 'left-out', of: digest('Mine'), ...meta } })] });
    rerender(now({}));
    expect(screen.getByText('The load')).toBeTruthy();
    expect(screen.queryByText(/made for an earlier version|only its beginning was compared/)).toBeNull();
    rerender(now({ cut: true }));
    expect(screen.getByText(/only its beginning was compared/)).toBeTruthy();
  });

  it('what is typed is saved without leaving the box, for the paper it was typed for, and each field of the comparison alone (review M36-10)', async () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(show({ pass3: { rebuildFinished: true, rebuild: 'Mine' } }));
      const field = (name: string) => screen.getByRole('textbox', { name });
      fireEvent.change(field('You left out'), { target: { value: 'The load' } });
      fireEvent.change(field('Not challenged'), { target: { value: 'The traces' } });
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(core.updatePass3!.mock.calls).toEqual([['work-1', { own: { leftOut: 'The load' } }], ['work-1', { own: { notChallenged: 'The traces' } }]]);
      rerender(show());
      core.updatePass3!.mockClear();
      fireEvent.change(screen.getByRole('textbox', { name: /Rebuild it yourself/ }), { target: { value: 'Of the first' } });
      await act(async () => { rerender(show({ workId: 'work-2' })); });
      expect(core.updatePass3!.mock.calls).toEqual([['work-1', { rebuild: 'Of the first' }]]);
      expect(screen.getByRole('textbox', { name: /Rebuild it yourself/ })).toHaveProperty('value', '');
    } finally {
      vi.useRealTimers();
    }
  });

  it('wordings that were taken are listed, can be taken back, and one for other words is not used (review M36-09)', async () => {
    const word = (id: string, o: Partial<AiFragment> = {}, meta: object = {}) => fragment({ id, kind: 'handout', text: `Wording ${id}`, decision: 'accepted', meta: { forId: 'n1', part: 'point', of: digest('Nugget n1'), ...meta }, ...o });
    render(show({ nuggets: [nugget('n1'), nugget('n2')], problems: [problem()], ai: [word('a'), word('b', {}, { forId: 'n2', of: digest('As it was') }), word('c', { decision: null }, { forId: 'o1', part: 'question', of: digest('As it was') }), word('d', { decision: null }, { forId: 'gone' })] }));
    const h = section(/Handout/);
    expect(h.getByText('1 proposed wording will be used')).toBeTruthy();
    const of = (t: string) => within(h.getByText(t, { selector: '.ai-text' }).closest('[data-fragment]') as HTMLElement);
    expect(of('Wording a').queryByText(/not used/)).toBeNull();
    expect(of('Wording b').getByText('You changed what it was for since, so it is not used.')).toBeTruthy();
    expect(of('Wording c').getByRole('button', { name: 'Use it' })).toHaveProperty('disabled', true);
    expect(of('Wording d').getByText('What it was for is no longer here.')).toBeTruthy();
    await click(of('Wording a').getByRole('button', { name: 'Do not use it' }));
    expect(core.decideFragment).toHaveBeenCalledExactlyOnceWith('a', 'rejected');
  });

  it('a handout made again can take the place of the page it was, and of no other', async () => {
    const page = (id: string, title: string, audience: object) => ({ id, title, body: 'Old', tags: ['mine'], parentId: 'up', audience, workspaceId: 'ws', history: [] });
    render(show({ nuggets: [nugget('n1')], pages: [page('shared-1', 'Handout: A Synthetic Cache', { kind: 'project', projectId: 'x' }), page('page-1', 'handout: A Synthetic Cache', { kind: 'private' })] }));
    await click(screen.getByRole('button', { name: 'Put the handout together…' }));
    const d = within(screen.getByRole('dialog', { name: 'Handout' }));
    expect(d.getByRole('button', { name: 'Save in my wiki' })).toHaveProperty('disabled', true);
    expect(d.getByText('A page with this title already exists. Choose another title.')).toBeTruthy();
    const box = d.getByRole('checkbox', { name: /Replace what the page “handout: A Synthetic Cache” says/ });
    fireEvent.click(box);
    fireEvent.change(d.getByRole('textbox', { name: 'Title' }), { target: { value: 'Another' } });
    expect(d.queryByRole('checkbox')).toBeNull();
    await click(d.getByRole('button', { name: 'Save in my wiki' }));
    expect(core.saveWikiPage).toHaveBeenLastCalledWith(expect.not.objectContaining({ id: 'page-1' }));
    await click(screen.getByRole('button', { name: 'Put the handout together…' }));
    const again = within(screen.getByRole('dialog', { name: 'Handout' }));
    fireEvent.click(again.getByRole('checkbox'));
    fireEvent.change(again.getByRole('textbox', { name: 'Text' }), { target: { value: 'New' } });
    await click(again.getByRole('button', { name: 'Replace the page' }));
    // Only the text and its tag are said: where the page stands and what it is called may have changed meanwhile.
    expect(core.changeWikiPage).toHaveBeenCalledExactlyOnceWith('page-1', { body: 'New', addTag: 'handout' });
    expect(core.saveWikiPage).toHaveBeenCalledTimes(1);
  });

  it('a problem that became an idea cannot be removed here', () => {
    render(show({ nuggets: [nugget('n1')], problems: [problem(), problem({ id: 'o2', title: 'Taken', status: 'promoted' })] }));
    const p = section(/Open problems/);
    expect(p.getByRole('button', { name: 'Remove “Bursts?”' })).toBeTruthy();
    expect(p.queryByRole('button', { name: 'Remove “Taken”' })).toBeNull();
    expect(p.getByText('Research idea')).toBeTruthy();
  });

  it('the handout is shown, changed and saved as a page of one’s own; a failure keeps the text', async () => {
    render(show({ nuggets: [nugget('n1')], problems: [problem()] }));
    await click(screen.getByRole('button', { name: 'Put the handout together…' }));
    const d = within(screen.getByRole('dialog', { name: 'Handout' }));
    const text = d.getByRole('textbox', { name: 'Text' }) as HTMLTextAreaElement;
    expect(text.value).toContain('**Question to discuss:** Bursts?');
    fireEvent.change(text, { target: { value: 'My page' } });
    core.saveWikiPage!.mockRejectedValueOnce(new Error('The disk is full.'));
    await click(d.getByRole('button', { name: 'Save in my wiki' }));
    expect(d.getByRole('alert').textContent).toBe('The disk is full.');
    expect(text.value).toBe('My page');
    await click(d.getByRole('button', { name: 'Save in my wiki' }));
    expect(core.saveWikiPage).toHaveBeenLastCalledWith({ title: 'Handout: A Synthetic Cache', body: 'My page', tags: ['handout'], parentId: null, audience: { kind: 'private' }, workspaceId: 'ws' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('of a group’s paper it goes to a project the reader may write in, and not into their own wiki', async () => {
    const places = [{ projectId: 'a' }, { projectId: 'b' }, { projectId: 'c' }];
    const projects = [{ id: 'a', name: 'Only read', role: 'viewer' }, { id: 'b', name: 'Second', role: 'researcher' }, { id: 'c', name: 'Third', role: 'researcher' }, { id: 'd', name: 'Without it', role: 'owner' }];
    core.groupLibrary!.mockResolvedValue({ papers: [{ id: 'gw', places }], directory: { projects } });
    render(show({ nuggets: [nugget('n1')], group: { workspaceId: 'g1', workId: 'gw' } }));
    await click(screen.getByRole('button', { name: 'Put the handout together…' }));
    const d = within(screen.getByRole('dialog', { name: 'Handout' }));
    const choice = await d.findByRole('combobox', { name: 'Project' });
    expect([...choice.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Second', 'Third']);
    fireEvent.change(choice, { target: { value: 'c' } });
    const body = (d.getByRole('textbox', { name: 'Text' }) as HTMLTextAreaElement).value;
    expect(body).not.toContain('paper:');
    await click(d.getByRole('button', { name: 'Share with the project' }));
    expect(core.groupSharedChange).toHaveBeenCalledExactlyOnceWith('g1', { do: 'write-page', projectId: 'c', workId: 'gw', title: 'Handout: A Synthetic Cache', text: body, handout: true });
    expect(core.saveWikiPage).not.toHaveBeenCalled();
  });
});

describe('an answer to a question with a picture (review M35-03)', () => {
  it('names its page whatever the model says, and leads back to the marked part in its own version', async () => {
    const { AiItem } = await import('./AiItem');
    const showPart = vi.fn();
    const item = (versionId: string, seen = false) => (
      <ReaderProvider value={{ core: core as unknown as RemoteCore, versionId: 'v1', pdf: {}, showPart, units: [], unitsAt: () => [] } as unknown as ReaderCtxValue}>
        <AiItem f={fragment({ kind: 'explanation', versionId, meta: { regionPage: 3, region: '0.1 0.2 0.5 0.3', ...(seen ? { seen } : {}) } })} />
      </ReaderProvider>
    );
    const { rerender } = render(item('v1'));
    expect(screen.getByText(/Asked with a picture of a part of page 3\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show this part' }));
    expect(showPart).toHaveBeenCalledExactlyOnceWith({ page: 3, rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.3 } });
    rerender(item('v2', true));
    expect(screen.getByRole('button', { name: 'Show this part' })).toHaveProperty('disabled', true);
    expect(screen.getByText(/Read off the picture/)).toBeTruthy();
  });
});
