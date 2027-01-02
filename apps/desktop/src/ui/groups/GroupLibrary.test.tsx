import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { GroupLibraryView, GroupPaper } from '@researchbase/domain/groupLibrary';
import type { GroupsView, GroupView } from '@researchbase/domain/groups';
import type { Role } from '@researchbase/domain/types';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from '../dialogs/testHarness';
import { folderRows, GroupPapers, GroupTree, paperCounts, papersIn, useGroupLibraries, type GroupLibraryCore, type GroupScope } from './GroupLibrary';
import { canShare, ShareWithGroupDialog } from './GroupLibraryDialogs';

const group = (over: Partial<GroupView> = {}): GroupView => ({ workspaceId: 'ws_1', name: 'Synthetic lab', origin: 'https://lab.example.org', state: 'open', waiting: 0, held: 0, conflicts: 0, leftOut: 0, last: null, lastDone: null, ...over });
const project = (id: string, name: string, role: Role, visibility: 'group' | 'selected' | 'private' = 'group') => ({ id, name, visibility, ownerId: 'm1', role });
const paper = (id: string, title: string, places: [string, string | null][], over: Partial<GroupPaper> = {}): GroupPaper => ({
  id, title, authors: [{ given: 'Ada', family: 'Example' }], year: 2024, venue: 'J', citationKey: `key-${id}`, entryType: 'article', status: 'published', places: places.map(([projectId, folderId]) => ({ projectId, folderId })), unsent: false, ...over,
});
const view = (over: Partial<GroupLibraryView> = {}): GroupLibraryView => ({
  workspaceId: 'ws_1', memberId: 'm2',
  directory: { projects: [project('p1', 'Shared', 'researcher'), project('p2', 'Other', 'contributor', 'selected'), project('pv', 'Read only', 'viewer')], people: [] },
  folders: [{ id: 'f1', projectId: 'p1', parentId: null, name: 'Reading' }, { id: 'f2', projectId: 'p1', parentId: 'f1', name: 'Later' }],
  papers: [paper('a', 'Alpha', [['p1', 'f2']]), paper('b', 'Beta', [['p1', null], ['p2', null]], { unsent: true }), paper('c', 'Gamma', [['pv', null]])],
  trash: [{ id: 't', title: 'Thrown away', canRestore: true }, { id: 'u', title: 'Not mine', canRestore: false }], ...over,
});
const fake = (over: Partial<Record<keyof GroupLibraryCore, unknown>> = {}) => ({
  groupLibrary: vi.fn(async () => view()), groupLinks: vi.fn(async () => ({ edges: [], listed: [], mine: [] })), groupAddPapers: vi.fn(async () => ({ added: 1, placed: 0, already: 0 })), groupVersions: vi.fn(async () => ({ versions: [], usage: null, asked: true })), groupCopyToLibrary: vi.fn(async () => ({ added: 1, already: 1 })), groupChange: vi.fn(async () => undefined), ...over,
}) as unknown as GroupLibraryCore;
const at = (projectId: string | null, folderId: string | null = null, trash = false): GroupScope => ({ workspaceId: 'ws_1', projectId, folderId, ...(trash ? { trash } : {}) });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const titles = () => within(screen.getByRole('table', { name: 'The group’s papers' })).getAllByRole('row').slice(1).map((r) => r.querySelector('.title-cell')!.textContent!.trim());
const choose = (title: string) => fireEvent.click(screen.getByRole('checkbox', { name: `Select ${title}` }));
const menu = async (name: string) => {
  fireEvent.click(button('Folder'));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
};

function show(scope: GroupScope, core = fake(), v = view()) {
  const reload = vi.fn(async () => undefined);
  const scopes: GroupScope[] = [];
  function Here() {
    const [s, setS] = useState(scope);
    const [on] = useState(() => (x: GroupScope) => { scopes.push(x); setS(x); });
    return <GroupPapers core={core} group={group()} view={v} scope={s} onScope={on} reload={reload} />;
  }
  renderLib(<Here />);
  return { core, reload, scopes };
}

describe('a group’s papers as a graph (REQ-GRF-09)', () => {
  const cite = (from: string, to: string) => ({ id: `cites:${from}:${to}`, from, to, kind: 'cites' as const, source: 'its own reference list', evidence: 'reference-matched' as const, by: 'doi' as const, page: 2 });
  const links = (over: object = {}) => ({ edges: [cite('b', 'a'), cite('b', 'c')], listed: ['b'], mine: [], ...over });
  const as = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
  const drawnAs = (id: string) => document.querySelector(`.graph-nodes [data-node-id="${id}"]`)?.getAttribute('data-node-kind') ?? null;

  it('shows the place’s papers with the group’s others they are linked to, and lists the same', async () => {
    const core = fake({ groupLinks: vi.fn(async () => links()) });
    show(at('p1'), core);
    as('Graph');
    await waitFor(() => expect(document.querySelectorAll('[data-edge-kind="cites"]')).toHaveLength(2));
    expect(core.groupLinks).toHaveBeenCalledWith('ws_1', false);
    expect(['a', 'b', 'c'].map(drawnAs)).toEqual(['scope', 'scope', 'library']);
    expect(document.querySelector('.graph-legend')!.textContent).toContain('Elsewhere in this group');
    expect(document.querySelector('.graph-legend')!.textContent).not.toContain('your library');
    expect(screen.getByText(/^What one of these papers cites is not known here\./)).toBeTruthy();
    expect([...(screen.getByRole('combobox', { name: 'Layout' }) as HTMLSelectElement).options].map((o) => o.text)).toEqual(['Network', 'Timeline', 'Around a paper', 'By first author', 'Line of research']);
    fireEvent.change(screen.getByRole('combobox', { name: 'Layout' }), { target: { value: 'lineage' } });
    expect(document.querySelector('.graph-marks')!.textContent).toContain('1 step back');
    // What is chosen in the drawing is chosen for the actions below; a neighbour is not of this place, and can be put in
    // the middle all the same (review M43-07).
    fireEvent.click(document.querySelector('[data-node-id="c"]')!);
    expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).toBeNull();
    expect([...document.querySelectorAll('.graph-node.is-selected')].map((n) => n.getAttribute('data-node-id'))).toEqual(['c']);
    expect(document.querySelector('.graph-marks')!.textContent).toBe('1 step onnot in its line (1)');
    fireEvent.click(document.querySelector('[data-node-id="a"]')!);
    expect(document.querySelectorAll('.graph-node.is-selected')).toHaveLength(1);
    expect(within(screen.getByRole('toolbar', { name: 'Selection actions' })).getByText('1 selected')).toBeTruthy();
    as('Graph as a list');
    const rows = within(screen.getByRole('table', { name: 'Papers in the graph' })).getAllByRole('row').slice(1).map((r) => r.textContent);
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r!.includes('Gamma'))).toContain('Elsewhere in this group');
    expect(rows.find((r) => r!.includes('Beta'))).toContain('read');
    fireEvent.doubleClick(within(screen.getByRole('table', { name: 'Papers in the graph' })).getByText('Beta'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Beta');
  });

  it('a search leaves out a paper also as a neighbour; similarity only when asked for; a refusal is shown', async () => {
    const ask = vi.fn(async (_w: string, _s: boolean): Promise<object> => links({ edges: [cite('b', 'a')] }));
    show(at('p1'), fake({ groupLinks: ask }));
    as('Graph');
    await waitFor(() => expect(document.querySelectorAll('[data-edge-kind="cites"]')).toHaveLength(1));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'beta' } });
    expect(['a', 'b'].map(drawnAs)).toEqual([null, 'scope']);
    ask.mockRejectedValueOnce(new Error('The group is not open.'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Computed similarity' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The group is not open.');
    expect(ask).toHaveBeenLastCalledWith('ws_1', true);
    expect(document.querySelectorAll('[data-edge-kind]')).toHaveLength(0);
  });

  it('asks again when an own paper has another identifier, not at every change (review M43-07)', async () => {
    const core = fake();
    const library = new SimulatedCore({ persist: false });
    // As from the real core, only what changed is another object.
    let snapshot = library.getSnapshot();
    let tell = () => undefined as void;
    library.getSnapshot = () => snapshot;
    library.subscribe = (f) => { tell = f; return () => undefined; };
    const edit = (over: object) => act(() => { snapshot = { ...snapshot, works: snapshot.works.map((w, i) => (i ? w : { ...w, work: { ...w.work, ...over } })) }; tell(); });
    renderLib(<GroupPapers core={core} group={group()} view={view()} scope={at('p1')} onScope={() => undefined} reload={async () => undefined} />, library);
    as('Graph');
    await waitFor(() => expect(core.groupLinks).toHaveBeenCalledTimes(1));
    edit({ venue: 'Elsewhere' });
    expect(core.groupLinks).toHaveBeenCalledTimes(1);
    edit({ doi: '10.1234/another' });
    expect(core.groupLinks).toHaveBeenCalledTimes(2);
  });

  it('marks how the person read their own copy', async () => {
    const own = new SimulatedCore({ persist: false }).getSnapshot().works.find((w) => w.reader?.status === 'read')!.work.id;
    show(at('p1'), fake({ groupLinks: vi.fn(async () => links({ mine: [{ paperId: 'a', workId: own }] })) }));
    as('Graph');
    await waitFor(() => expect(document.querySelector('[data-node-id="a"] .node-status')!.textContent).toBe('R'));
    expect(document.querySelector('[data-node-id="b"] .node-status')!.textContent).toBe('–');
  });
});

describe('what a group says about a project', () => {
  it('M27-07: the dialog and what is being written in it stay when the project goes, and it asks before it closes', async () => {
    const core = fake({ groupShared: vi.fn(async () => []), groupSharedChange: vi.fn(async () => 'new_1'), ownAnnotations: vi.fn(async () => []) });
    const without = view({ directory: { projects: view().directory!.projects.filter((p) => p.id !== 'p1'), people: [] } });
    let lose = () => undefined as void;
    function Here() {
      const [v, setV] = useState(view());
      lose = () => setV(without);
      return <GroupPapers core={core} group={group()} view={v} scope={at('p1')} onScope={() => undefined} reload={async () => undefined} />;
    }
    renderLib(<Here />);
    fireEvent.click(button(/Pages, ideas and reading group/));
    fireEvent.click(await screen.findByRole('button', { name: 'Write a page…' }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'A long draft' } });
    act(() => lose());
    const dialog = screen.getByRole('dialog', { name: 'Pages, ideas and reading group of Shared' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('You no longer see this here. What you wrote cannot be saved here any more: copy what you want to keep before you close this.');
    expect(screen.getByLabelText('Title')).toHaveValue('A long draft');
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(screen.getByRole('dialog', { name: 'Discard what you wrote?' })).toBeInTheDocument();
    fireEvent.click(button('Discard'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the tree of the groups', () => {
  it('M24-06, M24-07: tells two groups of one name apart, and counts a paper once in a folder and those above it', () => {
    const v = view({ papers: [paper('a', 'Alpha', [['p1', 'f2']]), paper('b', 'Beta', [['p1', 'f1'], ['p2', null]]), paper('c', 'Gamma', [['pv', null]])] });
    expect([...paperCounts(v)].sort()).toEqual([['f1', 2], ['f2', 1], ['p1', 2], ['p2', 1], ['pv', 1]]);
    for (const [p, f] of [['p1', null], ['p1', 'f1'], ['p1', 'f2'], ['p2', null]] as const) expect(paperCounts(v).get(f ?? p)).toBe(papersIn(v, at(p, f)).length);
    // Folders in a circle, which two people may have made at once, are counted once and do not hang it.
    expect(paperCounts(view({ folders: [{ id: 'f1', projectId: 'p1', parentId: 'f2', name: 'A' }, { id: 'f2', projectId: 'p1', parentId: 'f1', name: 'B' }] })).get('f1')).toBe(1);
    const two = [group(), group({ workspaceId: 'ws_2', origin: 'https://other.example.org' }), group({ workspaceId: 'ws_3', name: 'Alone' })];
    renderLib(<GroupTree groups={two} views={new Map(two.map((g) => [g.workspaceId, v]))} scope={null} onScope={() => undefined} />);
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label')).filter((x) => x?.startsWith('Group '))).toEqual(['Group Synthetic lab (lab.example.org)', 'Group Synthetic lab (other.example.org)', 'Group Alone']);
  });
});

describe('a group’s papers', () => {
  it('shows those of the group, a project, a folder with those below it, and what a search leaves', () => {
    expect(papersIn(view(), at(null)).map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(papersIn(view(), at('p1', 'f1')).map((p) => p.id)).toEqual(['a']);
    show(at('p1'));
    expect(titles()).toEqual(['Alpha', 'Beta Not sent yet']);
    expect(screen.getByText(/Seen by everyone in the group · you: Researcher/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'example KEY-b' } });
    expect(titles()).toEqual(['Beta Not sent yet']);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing' } });
    expect(screen.getByText('No papers match')).toBeInTheDocument();
  });

  it('shows the files of one paper chosen', async () => {
    const { core } = show(at('p1'));
    choose('Alpha');
    fireEvent.click(button('Files…'));
    expect(await screen.findByRole('dialog', { name: 'Files of “Alpha”' })).toBeInTheDocument();
    await waitFor(() => expect(core.groupVersions).toHaveBeenCalledWith('ws_1', 'a', true));
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
    choose('Beta');
    expect(screen.queryByRole('button', { name: 'Files…' })).toBeNull();
  });

  it('opens the sharing of several PDFs from a selection and from the project’s PDF sharing (TC-SHR-08, R7-2-06)', async () => {
    show(at('p1'));
    choose('Alpha');
    choose('Beta');
    fireEvent.click(button('Share their PDFs…'));
    const batch = await screen.findByRole('dialog', { name: 'Share PDFs with Shared' });
    expect(within(within(batch).getByRole('list', { name: 'Papers' })).getAllByRole('listitem').map((l) => l.getAttribute('aria-label'))).toEqual(['Alpha', 'Beta']);
    fireEvent.click(within(batch).getAllByRole('button', { name: 'Cancel' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Share PDFs with Shared' })).toBeNull());
    // From *PDF sharing…*: the project's papers without a file in the group.
    fireEvent.click(button('PDF sharing…'));
    const sharing = await screen.findByRole('dialog', { name: 'PDF sharing in Shared' });
    fireEvent.click(within(sharing).getByRole('button', { name: 'Share their PDFs from my library…' }));
    const again = await screen.findByRole('dialog', { name: 'Share PDFs with Shared' });
    expect(within(within(again).getByRole('list', { name: 'Papers' })).getAllByRole('listitem').map((l) => l.getAttribute('aria-label'))).toEqual(['Alpha', 'Beta']);
  });

  it('offers only what the role allows', () => {
    show(at(null));
    choose('Gamma');
    expect(button('Copy to my library')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Edit details' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete for everyone/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Folder' })).toBeNull();
    choose('Gamma');
    choose('Alpha');
    expect(button('Edit details')).toBeInTheDocument();
    expect(button(/Delete for everyone/)).toBeInTheDocument();
    // With one that may only be read among them, deleting is not offered.
    choose('Gamma');
    expect(screen.queryByRole('button', { name: /Delete for everyone/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit details' })).toBeNull();
  });

  it('a viewer of everything can copy to the own library and nothing else', () => {
    const v = view({ directory: { projects: [project('p1', 'Shared', 'viewer')], people: [] } });
    show(at('p1'), fake(), v);
    choose('Alpha');
    expect(within(screen.getByRole('toolbar')).getAllByRole('button').map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual([' Copy to my library', ' Notes and discussion…', ' Files…', 'Clear selection']);
  });

  it('copies to the personal library and says how many were there already', async () => {
    const { core } = show(at('p1'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    fireEvent.click(button('Copy to my library'));
    expect(await screen.findByText('1 paper copied to your library; 1 already there.')).toBeInTheDocument();
    expect(core.groupCopyToLibrary).toHaveBeenCalledWith('ws_1', ['a', 'b']);
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('asks before deleting for everyone, and shows a refusal in the dialog with nothing lost', async () => {
    const { core, reload } = show(at('p1'), fake({ groupChange: vi.fn(async () => { throw new Error('The server’s words.'); }) }));
    choose('Alpha');
    fireEvent.click(button(/Delete for everyone/));
    expect(core.groupChange).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Delete 1 paper for everyone?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete for everyone' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The server’s words.');
    expect(core.groupChange).toHaveBeenCalledWith('ws_1', { do: 'trash', workId: 'a' });
    await waitFor(() => expect(reload).toHaveBeenCalled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Select Alpha' })).toBeChecked();
  });

  it('takes a paper out of this project only when it has another', async () => {
    const { core } = show(at('p1'));
    choose('Alpha');
    expect(screen.queryByRole('button', { name: 'Take out of this project' })).toBeNull();
    choose('Alpha');
    choose('Beta');
    fireEvent.click(button('Take out of this project'));
    await waitFor(() => expect(core.groupChange).toHaveBeenCalledWith('ws_1', { do: 'take-out', workId: 'b', projectId: 'p1' }));
  });

  it('files papers in a folder the person may change; projects only read are not offered', async () => {
    const { core } = show(at('p2'));
    choose('Beta');
    fireEvent.click(button('File in…'));
    const select = screen.getByLabelText<HTMLSelectElement>('Project or folder');
    expect([...select.options].map((o) => o.textContent!.trim())).toEqual(['Shared', '› Reading', '› Later', 'Other']);
    expect(select.value).toBe('p2|');
    fireEvent.change(select, { target: { value: 'p1|f2' } });
    fireEvent.click(button('File here'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(core.groupChange).toHaveBeenCalledWith('ws_1', { do: 'file', workIds: ['b'], projectId: 'p1', folderId: 'f2' });
  });

  it('edits details through the group, not the personal library', async () => {
    const { core } = show(at('p1'));
    choose('Alpha');
    fireEvent.click(button('Edit details'));
    expect(screen.getByText(/sent to everyone who can see this paper/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Alpha, corrected' } });
    fireEvent.click(button('Save details'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Only what was changed, with what was shown: the other details may be newer by now (review M24-01).
    expect(core.groupChange).toHaveBeenCalledWith('ws_1', { do: 'edit', workId: 'a', patch: { title: 'Alpha, corrected' }, seen: { title: 'Alpha' } });
  });

  it('sends nothing when nothing was changed, and keeps the form when someone else was faster', async () => {
    const core = fake({ groupChange: vi.fn().mockRejectedValue(new Error('Someone else changed this paper while you did (DOI).')) });
    const { reload } = show(at('p1'), core);
    choose('Alpha');
    fireEvent.click(button('Edit details'));
    fireEvent.click(button('Save details'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(core.groupChange).not.toHaveBeenCalled();
    fireEvent.click(button('Edit details'));
    fireEvent.change(screen.getByLabelText('DOI'), { target: { value: 'https://doi.org/10.1234/z' } });
    fireEvent.change(screen.getByLabelText(/^Authors/), { target: { value: 'Example, Ada\nExample, Ben' } });
    fireEvent.click(button('Save details'));
    expect(await screen.findByText(/Someone else changed this paper/)).toBeInTheDocument();
    expect(core.groupChange).toHaveBeenCalledWith('ws_1', { do: 'edit', workId: 'a', patch: { doi: '10.1234/z', authors: [{ given: 'Ada', family: 'Example' }, { given: 'Ben', family: 'Example' }] }, seen: { doi: '', authors: [{ given: 'Ada', family: 'Example' }] } });
    expect(screen.getByLabelText('DOI')).toHaveValue('https://doi.org/10.1234/z');
    expect(reload).toHaveBeenCalled();
  });

  it('makes, renames, moves and deletes folders', async () => {
    const { core, scopes } = show(at('p1', 'f1'));
    const changed = (c: object) => waitFor(() => expect(core.groupChange).toHaveBeenLastCalledWith('ws_1', c));
    await menu('New folder in this one…');
    expect(button('Create')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' New ' } });
    fireEvent.click(button('Create'));
    await changed({ do: 'create-folder', projectId: 'p1', parentId: 'f1', name: 'New' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await menu('Rename this folder…');
    expect(screen.getByLabelText('Name')).toHaveValue('Reading');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Read' } });
    fireEvent.click(button('Rename'));
    await changed({ do: 'rename-folder', folderId: 'f1', name: 'Read', seen: 'Reading' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await menu('Move this folder…');
    // Neither itself, nor what is in it, nor another project.
    expect([...screen.getByLabelText<HTMLSelectElement>('Project or folder').options].map((o) => o.textContent)).toEqual(['Shared']);
    fireEvent.click(button('Move here'));
    await changed({ do: 'move-folder', folderId: 'f1', parentId: null });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await menu('Delete this folder…');
    fireEvent.click(button('Delete folder'));
    await changed({ do: 'delete-folder', folderId: 'f1' });
    await waitFor(() => expect(scopes.at(-1)).toEqual(at('p1')));
  });

  it('goes up when the folder or project shown is gone', async () => {
    const { scopes } = show(at('p1', 'gone'));
    await waitFor(() => expect(scopes).toEqual([at('p1')]));
    expect(titles()).toHaveLength(2);
    const other = show(at('gone', null));
    await waitFor(() => expect(other.scopes).toEqual([at(null)]));
  });

  it('restores from the group’s Trash where allowed', async () => {
    const { core } = show(at(null, null, true));
    expect(screen.getByText('Not mine')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /for everyone/ })).toHaveLength(1);
    fireEvent.click(button('Restore Thrown away for everyone'));
    expect(await screen.findByText('Restored for everyone.')).toBeInTheDocument();
    expect(core.groupChange).toHaveBeenCalledWith('ws_1', { do: 'restore', workId: 't' });
  });

  it('shows many papers in parts', () => {
    show(at('p1'), fake(), view({ papers: Array.from({ length: 650 }, (_, i) => paper(`n${i}`, `Paper ${String(i).padStart(3, '0')}`, [['p1', null]])) }));
    expect(titles()).toHaveLength(300);
    fireEvent.click(button('Show more (350 left)'));
    fireEvent.click(button('Show more (50 left)'));
    expect(titles()).toHaveLength(650);
  });
});

describe('the groups in the Library’s tree', () => {
  it('lists projects and folders with their papers, and says when nothing is known yet', () => {
    const onScope = vi.fn();
    const views = new Map([['ws_1', view()], ['ws_2', view({ workspaceId: 'ws_2', directory: null, papers: [], folders: [], trash: [] })]]);
    render(<GroupTree groups={[group(), group({ workspaceId: 'ws_2', name: 'New lab' }), group({ workspaceId: 'ws_3', name: 'Locked lab', state: 'locked' })]} views={views} scope={at('p1')} onScope={onScope} />);
    const lab = within(screen.getByRole('group', { name: 'Group Synthetic lab' }));
    expect(lab.getAllByRole('button').map((b) => b.textContent)).toEqual(['All of the group’s papers3', 'Shared2', 'Reading1', 'Later1', 'Other1', 'Read only1', 'Trash of the group2']);
    expect(lab.getByRole('button', { name: /^Shared/ })).toHaveAttribute('aria-current', 'true');
    expect(within(screen.getByRole('group', { name: 'Group New lab' })).getByText(/after the first exchange/)).toBeInTheDocument();
    expect(screen.queryByText(/Locked lab/)).toBeNull();
    fireEvent.click(lab.getByRole('button', { name: /^Later/ }));
    expect(onScope).toHaveBeenCalledWith(at('p1', 'f2'));
  });

  it('shows every folder once, also those in a circle or whose parent is gone', () => {
    const f = (id: string, parentId: string | null) => ({ id, projectId: 'p1', parentId, name: id });
    expect(folderRows([f('a', 'b'), f('b', 'a'), f('c', 'gone'), f('d', 'c')], 'p1').map((x) => [x.f.id, x.depth])).toEqual([['c', 0], ['d', 1], ['a', 0], ['b', 1]]);
  });
});

describe('reading the groups’ libraries', () => {
  const groups = (...g: GroupView[]): GroupsView => ({ groups: g, schedule: { frequency: 'manual', minutes: 15 } });

  it('asks for open groups only, again after a change, and drops an answer that was overtaken', async () => {
    const answers: ((v: GroupLibraryView) => void)[] = [];
    const core = fake({ groupLibrary: vi.fn(() => new Promise((r) => { answers.push(r); })) });
    const first = groups(group(), group({ workspaceId: 'ws_3', state: 'locked' }));
    const { result, rerender } = renderHook(({ g }) => useGroupLibraries(core, g), { initialProps: { g: first } });
    expect(core.groupLibrary).toHaveBeenCalledTimes(1);
    // A change while the answer is on its way: asked again after it, not beside it (review M29-08).
    rerender({ g: groups(group({ waiting: 1 })) });
    expect(core.groupLibrary).toHaveBeenCalledTimes(1);
    // After one's own change it is asked at once, and the earlier answer, which may be older, is dropped.
    act(() => { void result.current.reload(); });
    expect(core.groupLibrary).toHaveBeenCalledTimes(2);
    await act(async () => { answers[1]!(view({ papers: [] })); });
    await act(async () => { answers[0]!(view()); });
    expect(result.current.views.get('ws_1')!.papers).toEqual([]);
    await waitFor(() => expect(core.groupLibrary).toHaveBeenCalledTimes(3));
  });

  it('one group that cannot be read does not hide another; without a core there are none', async () => {
    const core = fake({ groupLibrary: vi.fn(async (ws: string) => { if (ws === 'ws_1') throw new Error('locked'); return view({ workspaceId: ws }); }) });
    const g = groups(group(), group({ workspaceId: 'ws_2' }));
    const { result } = renderHook(() => useGroupLibraries(core, g));
    await waitFor(() => expect([...result.current.views.keys()]).toEqual(['ws_2']));
    const none = renderHook(() => useGroupLibraries(null, undefined));
    expect(none.result.current.views.size).toBe(0);
  });
});

describe('sharing papers with a group', () => {
  const libraries = (...vs: GroupLibraryView[]) => ({ done: true, views: new Map(vs.map((v) => [v.workspaceId, v])), reload: vi.fn(async () => undefined) });

  it('says what goes where and who sees it, and then what happened', async () => {
    const core = fake({ groupAddPapers: vi.fn(async () => ({ added: 2, placed: 1, already: 1 })) });
    const onClose = vi.fn();
    const l = libraries(view());
    render(<ShareWithGroupDialog core={core} groups={[group()]} libraries={l} workIds={['w1', 'w2', 'w3', 'w4']} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Share 4 papers with a group' })).toHaveTextContent(/copied to lab\.example\.org and seen by everyone in the group\. Your files, notes, highlights, tags and reading progress stay/);
    fireEvent.change(screen.getByLabelText('Project or folder in Synthetic lab'), { target: { value: 'p2|' } });
    expect(screen.getByRole('dialog')).toHaveTextContent('seen by the members chosen for this project');
    expect(core.groupAddPapers).not.toHaveBeenCalled();
    fireEvent.click(button('Copy to the group'));
    expect(await screen.findByText('2 papers copied; 1 paper the group had already, now also in this project; 1 paper in this project already.')).toBeInTheDocument();
    expect(core.groupAddPapers).toHaveBeenCalledWith('ws_1', ['w1', 'w2', 'w3', 'w4'], 'p2', null);
    expect(l.reload).toHaveBeenCalled();
  });

  it('chooses among several groups, shows a refusal and lets the person try again', async () => {
    const core = fake({ groupAddPapers: vi.fn(async () => { throw new Error('Add at most 1000 papers at a time.'); }) });
    const second = view({ workspaceId: 'ws_2', directory: { projects: [project('q1', 'Second project', 'owner', 'private')], people: [] }, folders: [] });
    render(<ShareWithGroupDialog core={core} groups={[group(), group({ workspaceId: 'ws_2', name: 'Second lab', origin: 'https://two.example.org' })]} libraries={libraries(view(), second)} workIds={['w1']} onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'ws_2' } });
    expect(screen.getByRole('dialog')).toHaveTextContent('copied to two.example.org and seen by the project’s owner');
    fireEvent.click(button('Copy to the group'));
    expect(await screen.findByRole('alert')).toHaveTextContent('at most 1000');
    expect(core.groupAddPapers).toHaveBeenCalledWith('ws_2', ['w1'], 'q1', null);
    expect(button('Copy to the group')).toBeEnabled();
  });

  it('a group in a shared folder, which has no server: the dialog says where the details go, and names the folder beside a group of the same name (M4)', async () => {
    const core = fake({ groupAddPapers: vi.fn(async () => ({ added: 1, placed: 0, already: 0 })) });
    const folderGroup = group({ workspaceId: 'ws_2', origin: '', folder: 'C:\\Shared\\Lab' });
    const second = view({ workspaceId: 'ws_2' });
    render(<ShareWithGroupDialog core={core} groups={[group(), folderGroup]} libraries={libraries(view(), second)} workIds={['w1']} onClose={() => undefined} />);
    expect(screen.getByRole('option', { name: 'Synthetic lab (C:\\Shared\\Lab)' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'ws_2' } });
    expect(screen.getByRole('dialog')).toHaveTextContent('copied to the group’s shared folder, encrypted, and seen by');
    fireEvent.click(button('Copy to the group'));
    expect(await screen.findByText('1 paper copied.')).toBeInTheDocument();
    expect(core.groupAddPapers).toHaveBeenCalledWith('ws_2', ['w1'], 'p1', null);
  });

  it('is offered only where papers may be added', () => {
    expect(canShare(new Map())).toBe(false);
    expect(canShare(new Map([['ws_1', view({ directory: null })]]))).toBe(false);
    expect(canShare(new Map([['ws_1', view({ directory: { projects: [project('pv', 'R', 'viewer')], people: [] } })]]))).toBe(false);
    expect(canShare(new Map([['ws_1', view()]]))).toBe(true);
  });
});

describe('what this computer keeps', () => {
  const k = (residency: 'on-demand' | 'offline' | 'metadata' | 'not-synced', own: 'on-demand' | 'offline' | 'metadata' | 'excluded' | null = null, because = 'Set for this group') => ({ residency, because, words: residency !== 'metadata', own });
  const kept = (over: Partial<NonNullable<GroupLibraryView['keeping']>> = {}) => view({
    papers: [paper('a', 'Alpha', [['p1', 'f2']], { keep: k('on-demand') }), paper('b', 'Beta', [['p1', null]], { keep: k('metadata', 'metadata', 'Set for this paper') })],
    keeping: { group: k('on-demand'), projects: { p1: k('on-demand'), p2: k('offline', 'offline'), pv: k('on-demand') }, folders: { f1: { ...k('offline', 'offline', 'the folder “Reading”'), below: false }, f2: { ...k('on-demand'), below: true } }, excluded: [], ...over },
  });
  const set = () => fake({ groupKeep: vi.fn(async () => undefined) });
  const save = async () => { fireEvent.click(button('Save')); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); };

  it('a project’s setting is shown with its reason, changed, and given back to what is above', async () => {
    const { core, reload } = show(at('p1'), set(), kept());
    fireEvent.click(button('Keep here: On demand…'));
    const dialog = screen.getByRole('dialog', { name: 'Keep on this computer: the project “Shared”' });
    expect(dialog).toHaveTextContent('Now On demand: set for this group.');
    expect(within(dialog).getByRole('radio', { name: /^As set above it/ })).toBeChecked();
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Always available offline/ }));
    await save();
    expect(core.groupKeep).toHaveBeenCalledWith('ws_1', { kind: 'project', projectId: 'p1' }, 'offline');
    expect(reload).toHaveBeenCalled();
    fireEvent.click(button('Keep here: On demand…'));
    fireEvent.click(screen.getByRole('radio', { name: /^As set above it/ }));
    await save();
    expect(core.groupKeep).toHaveBeenLastCalledWith('ws_1', { kind: 'project', projectId: 'p1' }, null);
  });

  it('a folder’s setting holds for the folders in it only when that is wanted; a refusal stays in the dialog', async () => {
    const core = fake({ groupKeep: vi.fn().mockRejectedValueOnce(new Error('The disk is full.')).mockResolvedValue(undefined) });
    show(at('p1', 'f1'), core, kept());
    fireEvent.click(button('Keep here: Always available offline…'));
    expect(screen.getByRole('checkbox', { name: /Also for the folders in it/ })).not.toBeChecked();
    fireEvent.click(button('Save'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The disk is full.');
    expect(core.groupKeep).toHaveBeenLastCalledWith('ws_1', { kind: 'collection', collectionId: 'f1', includeDescendants: false }, 'offline');
    fireEvent.click(screen.getByRole('checkbox', { name: /Also for the folders in it/ }));
    await save();
    expect(core.groupKeep).toHaveBeenLastCalledWith('ws_1', { kind: 'collection', collectionId: 'f1', includeDescendants: true }, 'offline');
  });

  it('papers: each gets the setting; one that differs is marked in the list', async () => {
    const { core } = show(at(null), set(), kept());
    expect(titles()).toEqual(['Alpha', 'Beta  Metadata only']);
    choose('Alpha');
    choose('Beta');
    fireEvent.click(button('Keep on this computer…'));
    fireEvent.click(screen.getByRole('radio', { name: /^Excluded/ }));
    await save();
    expect((core.groupKeep as unknown as ReturnType<typeof vi.fn>).mock.calls).toEqual([['ws_1', { kind: 'paper', workId: 'a' }, 'excluded'], ['ws_1', { kind: 'paper', workId: 'b' }, 'excluded']]);
    expect(screen.getByText('Excluded on this computer.')).toBeInTheDocument();
  });

  it('says how many papers are excluded where one is, and includes again those excluded by themselves', async () => {
    const excluded = [{ id: 'x', places: [{ projectId: 'p1', folderId: 'f2' }], own: true }, { id: 'y', places: [{ projectId: 'p1', folderId: null }], own: false }, { id: 'z', places: [{ projectId: 'p2', folderId: null }], own: false }];
    const { core } = show(at('p1'), set(), kept({ excluded }));
    expect(screen.getByText('2 papers are excluded on this computer and not listed. Some are excluded with the project, folder or group: choose another setting there.')).toBeInTheDocument();
    fireEvent.click(button('Include one paper again'));
    await waitFor(() => expect(core.groupKeep).toHaveBeenCalledWith('ws_1', { kind: 'paper', workId: 'x' }, null));
    expect(core.groupKeep).toHaveBeenCalledTimes(1);
  });

  it('counts for a folder what is below it, and tells an emptied place from an empty one', () => {
    const excluded = [{ id: 'x', places: [{ projectId: 'p1', folderId: 'f2' }], own: false }, { id: 'y', places: [{ projectId: 'p1', folderId: null }], own: false }];
    show(at('p1', 'f1'), set(), { ...kept({ excluded }), papers: [] });
    expect(screen.getByText('1 paper is excluded on this computer and not listed. It is excluded with the project, folder or group: choose another setting there.')).toBeInTheDocument();
    expect(screen.getByText('No papers are kept here')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Include/ })).toBeNull();
  });
});

describe('reading the groups again while records arrive (review M29-08)', () => {
  it('asks one question at a time, pauses after a slow answer, and ends with the last state', async () => {
    let running = 0;
    let most = 0;
    let state = 0;
    const from = performance.now();
    const read = vi.fn(async () => { running++; most = Math.max(most, running); const seen = state; await new Promise((r) => setTimeout(r, 40)); running--; return { seen } as unknown as GroupLibraryView; });
    const groupsAt = () => ({ groups: [group()], schedule: { frequency: 'manual', minutes: 15 } }) as GroupsView;
    const core = { groupLibrary: read } as unknown as GroupLibraryCore;
    const { result, rerender, unmount } = renderHook(({ g }) => useGroupLibraries(core, g), { initialProps: { g: groupsAt() } });
    for (let i = 1; i <= 50; i++) {
      state = i;
      rerender({ g: groupsAt() });
      await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    }
    await waitFor(() => expect(result.current.views.get('ws_1')).toEqual({ seen: 50 }));
    expect(most).toBe(1);
    // An answer takes 40 ms and the pause after it three times as long: so many questions fit into the time that went by,
    // on a busy computer too, and not 50.
    expect(read.mock.calls.length).toBeLessThanOrEqual(1 + Math.ceil((performance.now() - from) / 150));
    const n = read.mock.calls.length;
    rerender({ g: groupsAt() });
    unmount();
    await new Promise((r) => setTimeout(r, 250));
    expect(read.mock.calls.length).toBeLessThanOrEqual(n + 1);
  });
});
