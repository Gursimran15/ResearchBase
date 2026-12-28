import { act, fireEvent, screen, within, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { exportBib } from '@researchbase/domain/biblio/bibtex';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from '../dialogs/testHarness';
import { ProjectView } from './ProjectView';
import { projectWorks } from './Projects';

describe('a project’s bibliography (REQ-EXP-03, TC-EXP-01)', () => {
  it('exports every paper of the project with its stable key, and no paper outside it', () => {
    const core = new SimulatedCore({ persist: false });
    const snap = core.getSnapshot();
    const project = snap.projects.find((p) => projectWorks(snap, p.id).length >= 2)!;
    const inside = projectWorks(snap, project.id);
    // Outside the project, with a title no paper inside has (the demonstration library holds duplicates).
    const outside = snap.works.find((w) => !inside.some((x) => x.work.id === w.work.id || x.work.title === w.work.title))!;
    expect(outside).toBeDefined();
    renderLib(<ProjectView tabKey="t" projectId={project.id} section="bibliography" />, core);

    // The table lists the project's papers with the keys an export of them gives.
    const keys = exportBib(inside.map((w) => w.work)).keys;
    for (const w of inside) expect(screen.getAllByText(keys[w.work.id]!).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: `Export whole project (${inside.length})` }));
    const dialog = screen.getByRole('dialog', { name: `Export the bibliography of ${project.name}` });
    const preview = within(dialog).getByTestId('export-preview').textContent!;
    for (const w of inside) expect(preview).toContain(`{${keys[w.work.id]},`);
    expect(preview).not.toContain(outside.work.title);
  });
});

describe('a project’s folders (REQ-WS-01, TC-LIB-02)', () => {
  async function setUp() {
    const core = new SimulatedCore({ persist: false });
    const ws = core.getSnapshot().workspaces.find((w) => w.kind === 'personal')!.id;
    const projectId = await core.createProject({ workspaceId: ws, name: 'Folder test', description: '', visibility: 'private' });
    const a = await core.createCollection(projectId, null, 'Alpha');
    const b = await core.createCollection(projectId, a, 'Beta');
    const g = await core.createCollection(projectId, null, 'Gamma');
    await core.createCollection(projectId, g, 'Delta');
    const works = core.getSnapshot().works.filter((w) => w.work.workspaceId === ws).slice(0, 2).map((w) => w.work.id);
    await core.addToProject([works[0]!], projectId, b);
    await core.addToProject([works[1]!], projectId, a);
    return { core, projectId, a, b, works };
  }
  const folderButton = (name: string) => within(screen.getByRole('complementary', { name: 'Folders' })).getByRole('button', { name: new RegExp(`^${name}`) });
  const action = (folder: string, item: string) => {
    fireEvent.click(screen.getByRole('button', { name: `Actions for folder ${folder}` }));
    fireEvent.click(screen.getByRole('menuitem', { name: item }));
  };

  it('the graph shows the project, or a folder with the papers of those below it (REQ-GRF-01)', async () => {
    const { core, projectId, b, works } = await setUp();
    const { container } = renderLib(<ProjectView tabKey="t" projectId={projectId} section="graph" />, core);
    const scope = () => [...container.querySelectorAll('[data-node-kind="scope"]')].map((x) => x.getAttribute('data-node-id')).sort();
    const choose = (value: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Papers of' }), { target: { value } });
    await waitFor(() => expect(scope()).toEqual([...works].sort()));
    const alpha = within(screen.getByRole('combobox', { name: 'Papers of' })).getByRole<HTMLOptionElement>('option', { name: 'Alpha' }).value;
    choose(b);
    await waitFor(() => expect(scope()).toEqual([works[0]]));
    choose(alpha);
    await waitFor(() => expect(scope()).toEqual([...works].sort()));
    choose(core.getSnapshot().collections.find((c) => c.name === 'Delta')!.id);
    await waitFor(() => expect(scope()).toEqual([]));
  });

  it('another folder keeps the view, the layout and the focus, and lets go of what was chosen among the earlier papers', async () => {
    const { core, projectId, b, works } = await setUp();
    renderLib(<ProjectView tabKey="t" projectId={projectId} section="graph" />, core);
    const box = await screen.findByRole('combobox', { name: 'Papers of' });
    const node = () => document.querySelector(`[data-node-id="${works[0]}"]`);
    await waitFor(() => expect(node()).not.toBeNull());
    fireEvent.click(node()!);
    expect(screen.getByText('1 selected')).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Layout' }), { target: { value: 'timeline' } });
    fireEvent.change(screen.getByLabelText('From year'), { target: { value: '3000' } });
    expect(screen.getByText(/^0 of /)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'List' }));
    box.focus();
    fireEvent.change(box, { target: { value: b } });
    await waitFor(() => expect(screen.getByText(/^1 of 1 papers in Beta/)).toBeTruthy());
    expect(document.activeElement).toBe(box);
    expect(screen.getByRole('radio', { name: 'List' }).getAttribute('aria-checked') ?? String((screen.getByRole('radio', { name: 'List' }) as HTMLInputElement).checked)).toBe('true');
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Layout' }).value).toBe('timeline');
    expect(screen.queryByText('1 selected')).toBeNull();
  });

  it('renames, moves and deletes a folder; the papers stay in the project, in the folder above', async () => {
    const { core, projectId, a, b, works } = await setUp();
    renderLib(<ProjectView tabKey="t" projectId={projectId} section="papers" />, core);
    // No folder chosen: no folder actions.
    expect(screen.queryByRole('button', { name: /^Actions for folder/ })).toBeNull();
    fireEvent.click(folderButton('Beta'));
    action('Beta', 'Rename…');
    let dialog = screen.getByRole('dialog', { name: 'Rename Beta' });
    fireEvent.change(within(dialog).getByLabelText('Folder name'), { target: { value: 'Methods' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' })); });
    expect(core.getSnapshot().collections.find((c) => c.id === b)!.name).toBe('Methods');
    // Enter renames too (review M14-08).
    action('Methods', 'Rename…');
    dialog = screen.getByRole('dialog', { name: 'Rename Methods' });
    fireEvent.change(within(dialog).getByLabelText('Folder name'), { target: { value: 'Methods 2' } });
    await act(async () => { fireEvent.keyDown(within(dialog).getByLabelText('Folder name'), { key: 'Enter' }); });
    expect(core.getSnapshot().collections.find((c) => c.id === b)!.name).toBe('Methods 2');
    await act(async () => { await core.renameCollection(b, 'Methods'); });

    // Move: Alpha cannot go into itself or into Methods, which is inside it.
    fireEvent.click(folderButton('Alpha'));
    action('Alpha', 'Move…');
    dialog = screen.getByRole('dialog', { name: 'Move Alpha' });
    const options = within(within(dialog).getByLabelText('Move into')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toContain('Gamma');
    // Destinations by their path (review M14-08).
    expect(options).toContain('Gamma › Delta');
    expect(options).not.toContain('Alpha');
    expect(options).not.toContain('Methods');
    fireEvent.change(within(dialog).getByLabelText('Move into'), { target: { value: core.getSnapshot().collections.find((c) => c.name === 'Gamma')!.id } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Move' })); });
    expect(core.getSnapshot().collections.find((c) => c.id === a)!.parentId).toBe(core.getSnapshot().collections.find((c) => c.name === 'Gamma')!.id);

    // Delete Alpha: Methods goes with it; both papers stay in the project, in Gamma.
    fireEvent.click(folderButton('Alpha'));
    action('Alpha', 'Delete…');
    dialog = screen.getByRole('dialog', { name: 'Delete Alpha?' });
    expect(dialog.textContent).toMatch(/Alpha and the 1 folder inside it are deleted\. No paper is deleted: its 2 papers stay in the project, in Gamma\./);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Delete folder' })); });
    const s = core.getSnapshot();
    expect(s.collections.some((c) => c.id === a || c.id === b)).toBe(false);
    const gamma = s.collections.find((c) => c.name === 'Gamma')!.id;
    expect(s.memberships.filter((m) => m.projectId === projectId).map((m) => [m.workId, m.collectionId]).sort()).toEqual(works.map((w) => [w, gamma]).sort());
  });

  it('deletes a personal project and keeps its papers in the library', async () => {
    const { core, projectId, works } = await setUp();
    renderLib(<ProjectView tabKey="t" projectId={projectId} section="settings" />, core);
    const papers = core.getSnapshot().works.length;
    fireEvent.click(screen.getByRole('button', { name: 'Delete project…' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete Folder test?' });
    expect(dialog.textContent).toMatch(/No paper is deleted: all 2 papers stay in your library\./);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Delete project' })); });
    const s = core.getSnapshot();
    expect(s.projects.some((p) => p.id === projectId)).toBe(false);
    expect(s.collections.some((c) => c.projectId === projectId)).toBe(false);
    expect(s.works).toHaveLength(papers);
    for (const w of works) expect(s.works.find((x) => x.work.id === w)!.projectIds).not.toContain(projectId);
  });

  it('shows why a project could not be deleted, and keeps the dialog open (review M14-08)', async () => {
    const { core, projectId } = await setUp();
    core.deleteProject = () => Promise.reject(new Error('Refused for this test.'));
    renderLib(<ProjectView tabKey="t" projectId={projectId} section="settings" />, core);
    fireEvent.click(screen.getByRole('button', { name: 'Delete project…' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete Folder test?' });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Delete project' })); });
    expect(within(screen.getByRole('dialog', { name: 'Delete Folder test?' })).getByRole('alert').textContent).toBe('Refused for this test.');
    expect(core.getSnapshot().projects.some((p) => p.id === projectId)).toBe(true);
  });
});
