import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { LibraryGraphScreen } from '../screens/LibraryGraph';
import { ProjectView } from '../screens/ProjectView';
import { setOnlyThese } from './keptGraphs';
import { navProbe, renderWithCore } from './testUtils';

// Run 4 W8: a graph of exactly the chosen papers, with links by author, venue and words, made on this computer. Synthetic papers.
const base = new SimulatedCore({ persist: false });
const work = (id: string, o: object = {}) => ({ ...base.getSnapshot().works[0]!, reader: null, projectIds: [], collectionIds: [],
  work: { ...base.getSnapshot().works[0]!.work, id, title: `Paper ${id}`, abstract: '', doi: undefined, arxivId: undefined, year: 2020, citationCount: null, topics: [], tags: [], venue: '', authors: [], ...o } });

function library(works: ReturnType<typeof work>[]) {
  const core = new SimulatedCore({ persist: false });
  const snap = { ...core.getSnapshot(), works, projects: [], collections: [] } as ReturnType<typeof core.getSnapshot>;
  vi.spyOn(core, 'getSnapshot').mockReturnValue(snap);
  // A chosen paper cites one that was not chosen: that one is not drawn.
  const asked = vi.spyOn(core, 'paperLinks').mockImplementation(async (ids) => ({ edges: [{ id: 'cites:a:other', from: 'a', to: 'other', kind: 'cites', source: 'its own reference list', evidence: 'reference-matched' }], listed: [...ids] }));
  return { core, asked };
}
const four = () => [
  work('a', { authors: [{ given: 'Ada', family: 'Ruiz' }], title: 'Moss on walls' }),
  work('b', { authors: [{ given: 'A.', family: 'Ruiz' }, { given: 'Ben', family: 'Lee' }], title: 'Sieves for primes' }),
  work('c', { authors: [{ given: 'Cleo', family: 'Ma' }], title: 'Edge caching' }),
  work('d', { authors: [{ given: 'Dan', family: 'Ng' }], title: 'Tidal energy' }),
  work('other', { authors: [{ given: 'Ada', family: 'Ruiz' }], title: 'Not chosen' }),
];

describe('Graph of these papers (Run 4 W8)', () => {
  it('four papers without identifiers, two sharing an author: four nodes, one author link, two alone; nothing else is drawn', async () => {
    const { core, asked } = library(four());
    const { container } = renderWithCore(<LibraryGraphScreen params={{ papers: 'a,b,c,d' }} />, core);
    expect(screen.getByRole('heading', { name: 'Graph of these papers' })).toBeInTheDocument();
    const nodes = () => [...container.querySelectorAll('[data-node-id]')].map((x) => x.getAttribute('data-node-id')).sort();
    await waitFor(() => expect(asked).toHaveBeenCalled());
    expect(nodes()).toEqual(['a', 'b', 'c', 'd']);
    const edges = [...container.querySelectorAll('[data-edge-kind]')].map((e) => e.getAttribute('data-edge-kind'));
    expect(edges).toEqual(['author']);
    // Every kind of link is on at first, and none of them is a citation.
    for (const name of ['Citations', 'Same author', 'Same venue', 'Computed similarity']) expect(screen.getByRole('checkbox', { name })).toBeChecked();
    // The list says it to a keyboard and a screen reader.
    fireEvent.click(screen.getByRole('radio', { name: 'List' }));
    expect(within(screen.getByRole('table', { name: 'Papers in the graph' })).getAllByRole('row')).toHaveLength(5);
    expect(screen.getByRole('table', { name: 'Links in the graph' })).toHaveTextContent('Same author: both by A. Ruiz (not a citation)');
  });

  it('links by venue and by words, without any reference list, and each kind can be turned off', async () => {
    const { core } = library([
      work('a', { venue: 'Journal of Synthetic Tests', title: 'Adaptive caching at the network edge', abstract: 'Cache eviction for edge servers with popularity prediction.' }),
      work('b', { venue: 'Journal of synthetic tests', title: 'Edge caching with learned eviction', abstract: 'Learned popularity prediction drives cache eviction at edge servers.' }),
      work('c', { title: 'Tidal energy' }),
    ]);
    const { container } = renderWithCore(<LibraryGraphScreen params={{ papers: 'a,b,c' }} />, core);
    const kinds = () => [...container.querySelectorAll('[data-edge-kind]')].map((e) => e.getAttribute('data-edge-kind')).sort();
    await waitFor(() => expect(kinds()).toEqual(['similar', 'venue']));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Same venue' }));
    expect(kinds()).toEqual(['similar']);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Computed similarity' }));
    expect(kinds()).toEqual([]);
    expect(container.querySelectorAll('[data-node-id]')).toHaveLength(3);
  });

  it('the whole library still shows author links but leaves venue and words for the asking', async () => {
    const { core } = library(four());
    renderWithCore(<LibraryGraphScreen />, core);
    expect(screen.getByRole('heading', { name: 'Graph' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Same author' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Same venue' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Computed similarity' })).not.toBeChecked();
  });

  it('a chosen paper that was deleted since is said, not drawn; none left offers the Library', async () => {
    const { core } = library(four());
    const { container, unmount } = renderWithCore(<LibraryGraphScreen params={{ papers: 'a,gone' }} />, core);
    expect(screen.getByText(/One of the chosen papers is no longer in your library/)).toHaveAttribute('role', 'status');
    await waitFor(() => expect([...container.querySelectorAll('[data-node-id]')].map((x) => x.getAttribute('data-node-id'))).toEqual(['a']));
    unmount();
    renderWithCore(<LibraryGraphScreen params={{ papers: 'gone' }} />, core);
    fireEvent.click(screen.getByRole('button', { name: 'Choose papers in the Library' }));
    expect(navProbe.active!.target).toMatchObject({ kind: 'area', area: 'library' });
  });

  it('Keep in a project makes a folder of exactly these papers and opens its graph', async () => {
    const core = new SimulatedCore({ persist: false });
    const ids = core.getSnapshot().works.slice(0, 3).map((w) => w.work.id);
    renderWithCore(<LibraryGraphScreen params={{ papers: ids.join(',') }} />, core);
    fireEvent.click(screen.getByRole('button', { name: /Keep in a project/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Project'), { target: { value: '' } });
    fireEvent.change(within(dialog).getByLabelText('Name of the new project'), { target: { value: '' } });
    expect(within(dialog).getByRole('button', { name: 'Keep as a folder' })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Name of the new project'), { target: { value: 'Kept graphs' } });
    fireEvent.change(within(dialog).getByLabelText('Folder'), { target: { value: 'Three papers' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep as a folder' }));
    await waitFor(() => expect(navProbe.active!.target.kind).toBe('project'));
    const snap = core.getSnapshot();
    const project = snap.projects.find((p) => p.name === 'Kept graphs')!;
    const folder = snap.collections.find((c) => c.projectId === project.id && c.name === 'Three papers')!;
    expect(navProbe.active!.target).toEqual({ kind: 'project', projectId: project.id, section: `graph:${folder.id}` });
    expect(snap.works.filter((w) => w.collectionIds.includes(folder.id)).map((w) => w.work.id).sort()).toEqual([...ids].sort());
  });

  it('a kept graph opens again with its papers alone, and every kind of link on; the switch brings the neighbours back (review R4-2-02)', async () => {
    const core = new SimulatedCore({ persist: false });
    const project = { ...base.getSnapshot().projects[0]!, id: 'p', name: 'Kept graphs' };
    const folder = { id: 'f', projectId: 'p', parentId: null, name: 'Graph of 2 papers', restrictedTo: null };
    const inFolder = (w: ReturnType<typeof work>) => ({ ...w, projectIds: ['p'], collectionIds: ['f'] });
    const works = [inFolder(work('a', { venue: 'Journal of Synthetic Tests' })), inFolder(work('b', { venue: 'Journal of synthetic tests' })), work('other', { title: 'Cites a, not kept' })];
    vi.spyOn(core, 'getSnapshot').mockReturnValue({ ...core.getSnapshot(), works, projects: [project], collections: [folder] } as ReturnType<typeof core.getSnapshot>);
    vi.spyOn(core, 'paperLinks').mockImplementation(async (ids) => ({ edges: [{ id: 'cites:other:a', from: 'other', to: 'a', kind: 'cites', source: 'its own reference list', evidence: 'reference-matched' }], listed: [...ids] }));
    setOnlyThese('f', true);
    const { container, unmount } = renderWithCore(<ProjectView tabKey="t" projectId="p" section="graph:f" />, core);
    const nodes = () => [...container.querySelectorAll('[data-node-id]')].map((x) => x.getAttribute('data-node-id')).sort();
    await waitFor(() => expect(nodes()).toEqual(['a', 'b']));
    expect(screen.getByRole('checkbox', { name: 'Only these papers' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Same venue' })).toBeChecked();
    expect([...container.querySelectorAll('[data-edge-kind]')].map((e) => e.getAttribute('data-edge-kind'))).toEqual(['venue']);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only these papers' }));
    await waitFor(() => expect(nodes()).toEqual(['a', 'b', 'other']));
    unmount();
    setOnlyThese('f', false);
  });
});
