import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from '../dialogs/testHarness';
import { DETAILS_DELAY_MS, LibraryScreen, SECOND_CLICK, duplicateGroups } from './Library';
import { useNav } from '../nav';
import { triageOf } from '../discover/triageStore';
import { SharedScreen } from './Shared';
import { HomeScreen } from './Home';

beforeEach(() => localStorage.clear());

function rowsOf() {
  const table = screen.getByRole('grid', { name: 'Papers' });
  return within(table).getAllByRole('row').slice(1);
}

describe('LibraryScreen', () => {
  it('search narrows the rows and clearing restores them', () => {
    renderLib(<LibraryScreen params={{}} />);
    const before = rowsOf().length;
    expect(before).toBeGreaterThan(5);
    const search = screen.getByRole('searchbox', { name: 'Search library' });
    fireEvent.change(search, { target: { value: 'lattice' } });
    const after = rowsOf();
    expect(after.length).toBeGreaterThan(0);
    expect(after.length).toBeLessThan(before);
    for (const r of after) expect(r.textContent!.toLowerCase()).toMatch(/lattice/);
    fireEvent.change(search, { target: { value: 'zzzz-no-such-paper' } });
    expect(screen.getByText('No papers match')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: '' } });
    expect(rowsOf().length).toBe(before);
  });

  it('saves a search as a collection that shows the papers matching it now, applies it again and deletes it (REQ-WS-05)', async () => {
    const { core } = renderLib(<LibraryScreen params={{}} />);
    const search = screen.getByRole('searchbox', { name: 'Search library' });
    // No words and no filters: nothing to save.
    expect(screen.queryByRole('button', { name: 'Save search' })).toBeNull();
    fireEvent.change(search, { target: { value: 'lattice' } });
    const matching = rowsOf().map((r) => r.textContent);
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    const dialog = screen.getByRole('dialog', { name: 'Save search' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Lattice papers' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
    expect(core.getSnapshot().savedSearches.map((s) => [s.name, s.filter.text])).toEqual([['Lattice papers', 'lattice']]);
    const tree = screen.getByRole('navigation', { name: 'Collections' });
    expect(within(tree).getByRole('button', { name: 'Lattice papers' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('heading', { level: 1, name: 'Lattice papers' })).toBeInTheDocument();
    // Leaving it and coming back shows the same papers, through the same words.
    fireEvent.change(search, { target: { value: '' } });
    expect(within(tree).getByRole('button', { name: 'Lattice papers' })).not.toHaveAttribute('aria-current');
    fireEvent.click(within(tree).getByRole('button', { name: 'Lattice papers' }));
    expect(search).toHaveValue('lattice');
    expect(rowsOf().map((r) => r.textContent)).toEqual(matching);
    // Deleting it removes no paper.
    const papers = core.getSnapshot().works.length;
    fireEvent.click(within(tree).getByRole('button', { name: 'Delete saved search Lattice papers' }));
    // Asked first (review M14-09).
    const confirm = screen.getByRole('dialog', { name: 'Delete Lattice papers?' });
    expect(confirm.textContent).toMatch(/No paper is removed/);
    await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: 'Delete saved search' })); });
    expect(core.getSnapshot().savedSearches).toEqual([]);
    expect(core.getSnapshot().works).toHaveLength(papers);
    expect(within(tree).queryByRole('button', { name: 'Lattice papers' })).toBeNull();
  });

  it('a saved search follows the library: a paper changed to match appears in it (REQ-WS-05)', async () => {
    const { core } = renderLib(<LibraryScreen params={{}} />);
    const w = core.getSnapshot().works.find((x) => !x.work.title.toLowerCase().includes('lattice') && x.reader?.status !== 'later')!;
    const id = await core.saveSearch({ name: 'For later', filter: { text: '', yearFrom: null, yearTo: null, venue: '', author: '', tagId: '', status: 'later', file: '', importedFrom: '', projectId: '' } });
    const tree = screen.getByRole('navigation', { name: 'Collections' });
    fireEvent.click(within(tree).getByRole('button', { name: 'For later' }));
    // No paper is for later yet: the list is empty.
    const shown = () => (screen.queryByRole('grid', { name: 'Papers' }) ? rowsOf() : []);
    const before = shown().length;
    expect(shown().some((r) => r.textContent!.includes(w.work.title))).toBe(false);
    await act(async () => { await core.setReadingStatus([w.work.id], 'later'); });
    expect(shown().length).toBe(before + 1);
    expect(rowsOf().some((r) => r.textContent!.includes(w.work.title))).toBe(true);
    expect(id).toBeTruthy();
  });

  it('explains a year it cannot save, and says when a saved search names a deleted tag (review M14-09)', async () => {
    const { core } = renderLib(<LibraryScreen params={{}} />);
    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    fireEvent.change(screen.getByLabelText('Year from'), { target: { value: '987654' } });
    // At most four digits are kept.
    expect(screen.getByLabelText('Year from')).toHaveValue('9876');
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    const dialog = screen.getByRole('dialog', { name: 'Save search' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Far future' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
    expect(within(dialog).getByRole('alert').textContent).not.toMatch(/saveSearch\[0\]|expected an integer/);
    expect(core.getSnapshot().savedSearches).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    // A saved search whose tag no longer exists (the demonstration cannot delete tags; the state is the same).
    await act(async () => { await core.saveSearch({ name: 'Tagged', filter: { text: '', yearFrom: null, yearTo: null, venue: '', author: '', tagId: 'tag-deleted-since', status: '', file: '', importedFrom: '', projectId: '' } }); });
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Collections' })).getByRole('button', { name: 'Tagged' }));
    expect(screen.getByRole('status').textContent).toBe('It names a tag that was deleted, so no paper matches it.');
  });

  it('"/" focuses the search box', () => {
    renderLib(<LibraryScreen params={{}} />);
    fireEvent.keyDown(document.body, { key: '/' });
    expect(screen.getByRole('searchbox', { name: 'Search library' })).toHaveFocus();
  });

  it('selecting two rows shows the selection bar; Escape clears it', () => {
    renderLib(<LibraryScreen params={{}} />);
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).toBeNull();
    const rows = rowsOf();
    fireEvent.click(rows[0]!);
    fireEvent.click(rows[1]!, { ctrlKey: true });
    const bar = screen.getByRole('toolbar', { name: 'Selection actions' });
    expect(within(bar).getByText('2 selected')).toBeInTheDocument();
    fireEvent.keyDown(rows[1]!, { key: 'Escape' });
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).toBeNull();
  });

  it('the links of a selection are shown from the papers of this computer (REQ-GRF-02)', async () => {
    const core = new SimulatedCore({ persist: false });
    const ask = vi.spyOn(core, 'discover');
    let nav!: ReturnType<typeof useNav>;
    function Probe() { nav = useNav(); return null; }
    renderLib(<><LibraryScreen params={{}} /><Probe /></>, core);
    const rows = rowsOf();
    fireEvent.click(rows[0]!);
    fireEvent.click(rows[1]!, { ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Show links' }));
    const { target } = nav.active;
    expect(target).toMatchObject({ kind: 'area', area: 'discover', params: { scope: 'local' } });
    expect(target.kind === 'area' && target.params?.seed?.split(',')).toHaveLength(2);
    expect(ask).not.toHaveBeenCalled();
  });

  it('Graph of these papers, from the selection bar and from the right-click menu, draws exactly them (Run 4 W8)', async () => {
    const core = new SimulatedCore({ persist: false });
    const ask = vi.spyOn(core, 'discover');
    let nav!: ReturnType<typeof useNav>;
    function Probe() { nav = useNav(); return null; }
    renderLib(<><LibraryScreen params={{}} /><Probe /></>, core);
    const rows = rowsOf();
    fireEvent.click(rows[0]!);
    fireEvent.click(rows[2]!, { ctrlKey: true });
    const chosen = [rows[0]!, rows[2]!].map((r) => r.getAttribute('data-id'));
    fireEvent.click(screen.getByRole('button', { name: 'Graph of these papers' }));
    expect(nav.active.target).toEqual({ kind: 'area', area: 'graph', params: { papers: expect.any(String) } });
    const papers = (t: typeof nav.active.target) => (t.kind === 'area' ? t.params?.papers?.split(',').sort() : []);
    expect(papers(nav.active.target)).toEqual([...chosen].sort());
    // A right-click on a row that is not selected chooses it alone.
    const one = rowsOf()[1]!;
    fireEvent.contextMenu(one, { clientX: 100, clientY: 100 });
    const menu = await screen.findByRole('menu', { name: /Actions for the selected paper/ });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Graph of these papers' }));
    await waitFor(() => expect(papers(nav.active.target)).toEqual([one.getAttribute('data-id')]));
    expect(ask).not.toHaveBeenCalled();
  });

  it('a selection can be triaged (READ-TRI-01)', () => {
    const core = new SimulatedCore({ persist: false });
    let nav!: ReturnType<typeof useNav>;
    function Probe() { nav = useNav(); return null; }
    renderLib(<><LibraryScreen params={{}} /><Probe /></>, core);
    const rows = rowsOf();
    fireEvent.click(rows[0]!);
    fireEvent.click(rows[1]!, { ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Triage' }));
    expect(nav.active.target).toMatchObject({ kind: 'area', area: 'discover', params: { scope: 'triage' } });
    expect(triageOf(core).get()).toMatchObject({ of: 'chosen', chosen: [expect.any(String), expect.any(String)] });
  });

  it('shift-click selects a range and arrow keys move the selection', () => {
    renderLib(<LibraryScreen params={{}} />);
    const rows = rowsOf();
    fireEvent.click(rows[0]!);
    fireEvent.click(rows[3]!, { shiftKey: true });
    expect(screen.getByText('4 selected')).toBeInTheDocument();
    fireEvent.click(rows[0]!);
    fireEvent.keyDown(rows[0]!, { key: 'ArrowDown' });
    expect(rowsOf()[1]).toHaveAttribute('aria-selected', 'true');
    expect(rowsOf()[0]).toHaveAttribute('aria-selected', 'false');
  });

  it('export of a selection contains both keys and keys do not depend on order', () => {
    const { unmount } = renderLib(<LibraryScreen params={{}} />);
    const rows = rowsOf();
    fireEvent.click(rows[0]!);
    fireEvent.click(rows[1]!, { ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: /Export BibTeX/ }));
    const text1 = screen.getByTestId('export-preview').textContent!;
    const keys1 = [...text1.matchAll(/@\w+\{([^,]+),/g)].map((m) => m[1]).sort();
    expect(keys1).toHaveLength(2);
    unmount();

    renderLib(<LibraryScreen params={{}} />);
    const rows2 = rowsOf();
    fireEvent.click(rows2[1]!);
    fireEvent.click(rows2[0]!, { ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: /Export BibTeX/ }));
    const text2 = screen.getByTestId('export-preview').textContent!;
    const keys2 = [...text2.matchAll(/@\w+\{([^,]+),/g)].map((m) => m[1]).sort();
    expect(keys2).toEqual(keys1);
  });

  it('opens the dialog named in params', () => {
    renderLib(<LibraryScreen params={{ dialog: 'zotero' }} />);
    expect(screen.getByRole('dialog', { name: 'Import from Zotero' })).toBeInTheDocument();
  });

  it('filters by project and file availability, and Clear restores all rows', () => {
    const core = new SimulatedCore({ persist: false });
    renderLib(<LibraryScreen params={{}} />, core);
    const snap = core.getSnapshot();
    const before = rowsOf().length;
    fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
    const group = screen.getByRole('group', { name: 'Filters' });
    fireEvent.change(within(group).getByRole('combobox', { name: 'Project' }), { target: { value: 'p-routing' } });
    const inRouting = snap.works.filter((w) => w.projectIds.includes('p-routing'));
    expect(inRouting.length).toBeGreaterThan(0);
    expect(rowsOf()).toHaveLength(inRouting.length);
    fireEvent.change(within(group).getByRole('combobox', { name: 'File' }), { target: { value: 'none' } });
    const linkOnly = inRouting.filter((w) => !w.versions.some((v) => v.fileAvailable)).length;
    if (linkOnly === 0) expect(screen.getByText('No papers match')).toBeInTheDocument();
    else expect(rowsOf()).toHaveLength(linkOnly);
    expect(screen.getByRole('button', { name: /Filters \(2\)/ })).toBeInTheDocument();
    fireEvent.click(within(group).getByRole('button', { name: 'Clear' }));
    expect(rowsOf().length).toBe(before);
  });

  it('moves a personal paper to Trash and restores it', async () => {
    const core = new SimulatedCore({ persist: false });
    const personalId = core.getSnapshot().works.find((w) => w.work.workspaceId.startsWith('ws-personal'))!.work.id;
    renderLib(<LibraryScreen params={{}} />, core);
    await act(() => core.trashWorks([personalId]));
    expect(core.getSnapshot().works.some((w) => w.work.id === personalId)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /^Trash/ }));
    const trash = screen.getByRole('table', { name: 'Trash' });
    fireEvent.click(within(trash).getAllByRole('button', { name: /Restore/ })[0]!);
    await act(async () => {});
    expect(core.getSnapshot().works.some((w) => w.work.id === personalId)).toBe(true);
  });
});

describe('duplicateGroups', () => {
  it('groups by DOI and by normalized title, ignoring singletons', () => {
    const mk = (id: string, title: string, doi: string | null) => ({ work: { id, title, doi } }) as never;
    const g = duplicateGroups([mk('a', 'Hit Ratios!', null), mk('b', 'hit ratios', null), mk('c', 'Other', '10.1/x'), mk('d', 'Different', '10.1/X'), mk('e', 'Alone', null)]);
    expect(g.map((x) => [...x].sort())).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('does not group papers because both lack a title (review M5-10)', () => {
    const mk = (id: string, title: string, doi: string | null) => ({ work: { id, title, doi } }) as never;
    expect(duplicateGroups([mk('a', '', null), mk('b', '', null), mk('c', '  ', null), mk('d', '!!', null)])).toEqual([]);
  });
});

describe('SharedScreen', () => {
  it("lists Ben's group project but not the selected-members proposal", async () => {
    const core = new SimulatedCore({ persist: false });
    await core.switchPersona('m-ben');
    renderLib(<SharedScreen />, core);
    expect(screen.getAllByText('Adaptive Edge Caching').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Proposal: cache-aware routing \(2027\)/)).toBeNull();
  });

  it('Keep offline adds a paper sync rule', async () => {
    const core = new SimulatedCore({ persist: false });
    renderLib(<SharedScreen />, core);
    const btn = screen.getAllByRole('button', { name: /^Keep offline: / })[0]!;
    const before = core.getSnapshot().sync.settings.rules.length;
    fireEvent.click(btn);
    await act(async () => {});
    const rules = core.getSnapshot().sync.settings.rules;
    expect(rules.length).toBe(before + 1);
    expect(rules.some((r) => r.scope.kind === 'paper' && r.residency === 'offline')).toBe(true);
  });
});

describe('HomeScreen', () => {
  it('shows import actions and a pointer to shared projects for an empty library', async () => {
    const core = new SimulatedCore({ persist: false });
    await core.switchPersona('m-ben');
    renderLib(<HomeScreen />, core);
    expect(screen.getByText('Start your personal library')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Import from Zotero/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /See what has been shared with you/ })).toBeInTheDocument();
  });

  it('offers Resume for papers in progress', () => {
    renderLib(<HomeScreen />);
    expect(screen.getAllByRole('button', { name: /^Resume / }).length).toBeGreaterThan(0);
  });
});

describe('LibraryScreen refinements (walkthrough W-I03, W-I04)', () => {
  it('reserves no details panel until a paper is selected', () => {
    vi.useFakeTimers();
    renderLib(<LibraryScreen params={{}} />);
    expect(screen.queryByText('No paper selected')).toBeNull();
    expect(screen.queryByLabelText('Paper details')).toBeNull();
    fireEvent.click(rowsOf()[0]!);
    // Not at once: a double-click's second click must still land on the row (it opens the paper).
    expect(screen.queryByLabelText('Paper details')).toBeNull();
    act(() => { vi.advanceTimersByTime(DETAILS_DELAY_MS); });
    expect(screen.getAllByLabelText('Paper details').length).toBeGreaterThan(0);
    // Once shown, it follows the selection at once.
    fireEvent.click(rowsOf()[1]!);
    expect(screen.getAllByLabelText('Paper details').length).toBeGreaterThan(0);
    vi.useRealTimers();
  });

  it('opens the paper when a slow double-click’s second click lands on the panel that appeared under it (M10-09)', () => {
    vi.useFakeTimers();
    let active = '';
    const Probe = () => { active = JSON.stringify(useNav().active); return null; };
    renderLib(<><LibraryScreen params={{}} /><Probe /></>);
    const row = rowsOf()[0]!;
    const id = row.getAttribute('data-id')!;
    fireEvent.click(row, { clientX: 500, clientY: 120 });
    act(() => { vi.advanceTimersByTime(DETAILS_DELAY_MS + 100); });
    const panel = screen.getAllByLabelText('Paper details')[0]!;
    // Elsewhere on the panel, or too late: an ordinary click.
    fireEvent.click(panel, { clientX: 520, clientY: 120 });
    expect(active).not.toMatch(id);
    fireEvent.click(row, { clientX: 500, clientY: 120 });
    act(() => { vi.advanceTimersByTime(SECOND_CLICK.ms + 1); });
    fireEvent.click(panel, { clientX: 500, clientY: 120 });
    expect(active).not.toMatch(id);
    // At the same spot, soon enough: the row's double-click.
    fireEvent.click(row, { clientX: 500, clientY: 120 });
    act(() => { vi.advanceTimersByTime(700); });
    fireEvent.click(screen.getAllByLabelText('Paper details')[0]!, { clientX: 501, clientY: 121 });
    expect(active).toMatch(id);
    vi.useRealTimers();
  });

  it('says which copy a paper is when another workspace holds one with the same title', () => {
    renderLib(<LibraryScreen params={{}} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search library' }), { target: { value: 'lattice' } });
    const labels = rowsOf().map((r) => within(r).queryByText(/personal copy|copy in /)?.textContent ?? null);
    expect(labels).toContain('personal copy');
    expect(labels.some((l) => l?.startsWith('copy in '))).toBe(true);
    // A title held once has no such label.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search library' }), { target: { value: '' } });
    expect(rowsOf().filter((r) => within(r).queryByText(/personal copy|copy in /)).length).toBeLessThan(rowsOf().length);
  });
});

describe('LibraryScreen per person (walkthrough W-I07)', () => {
  it('starts with an empty search when the person changes', async () => {
    const core = new SimulatedCore({ persist: false });
    renderLib(<LibraryScreen params={{}} />, core);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search library' }), { target: { value: 'lattice' } });
    const other = core.getSnapshot().members.find((m) => m.id !== core.getSnapshot().me.id)!;
    await act(async () => { await core.switchPersona(other.id); });
    expect(screen.getByRole('searchbox', { name: 'Search library' })).toHaveValue('');
  });
});

describe('taking papers out of a project or folder (U-15)', () => {
  it('both are offered in a folder, only the project in a project, none in all papers, and nothing is deleted', async () => {
    const core = new SimulatedCore({ persist: false });
    const s = core.getSnapshot();
    const personal = s.workspaces.find((w) => w.kind === 'personal')!.id;
    const id = s.works.find((w) => w.work.workspaceId === personal)!.work.id;
    const p = await core.createProject({ workspaceId: personal, name: 'Zebra plan', description: '', visibility: 'private' });
    const f = await core.createCollection(p, null, 'Chapter one');
    await core.addToProject([id], p, f);
    const papers = core.getSnapshot().works.length;
    renderLib(<LibraryScreen params={{}} />, core);
    const tree = within(screen.getByRole('navigation', { name: 'Collections' }));
    const pick = () => fireEvent.click(within(rowsOf()[0]!).getByRole('checkbox'));
    pick();
    expect(screen.queryByRole('button', { name: /^Remove from this/ })).toBeNull();
    fireEvent.click(tree.getByRole('button', { name: /^Chapter one/ }));
    pick();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove from this folder' })); });
    expect(core.getSnapshot().works.find((w) => w.work.id === id)).toMatchObject({ projectIds: expect.arrayContaining([p]) });
    expect(screen.getByText('No papers match')).toBeInTheDocument();
    fireEvent.click(tree.getByRole('button', { name: /^Zebra plan/ }));
    pick();
    expect(screen.queryByRole('button', { name: 'Remove from this folder' })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove from this project' })); });
    expect(core.getSnapshot().works.find((w) => w.work.id === id)!.projectIds).not.toContain(p);
    expect(core.getSnapshot().works).toHaveLength(papers);
  });
});
