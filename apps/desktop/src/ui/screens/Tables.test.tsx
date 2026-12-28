import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import * as common from '../dialogs/common';
import { navProbe, renderWithCore } from '../graph/testUtils';
import { Tables } from './Tables';

// Comparison tables in the window (REQ-IDEA-06). The fixtures of the demonstration are synthetic.
const click = (el: HTMLElement) => act(async () => { fireEvent.click(el); });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const WORK = 'w-lattice';
const OTHER = 'w-rov';

beforeEach(() => localStorage.clear());

/** A core with one paper that has exactly the nuggets a test names, and a table open. */
async function opened(workIds = [WORK], labels = ['Mechanism', 'Results']) {
  const core = new SimulatedCore({ persist: false });
  for (const n of core.getSnapshot().nuggets.filter((x) => x.workId === WORK)) await core.removeNugget(n.id);
  const id = await core.saveTable({ title: 'Caches', projectId: null, workIds, columns: labels.map((label, i) => ({ id: `c${i + 1}`, label })) });
  const r = renderWithCore(<Tables project="all" />, core);
  await click(button(/Caches/));
  const title = (w: string) => core.getSnapshot().works.find((x) => x.work.id === w)!.work.title;
  return { ...r, core, id, title, table: () => core.getSnapshot().tables.find((t) => t.id === id)! };
}

describe('comparison tables', () => {
  it('are made with the four columns, and with one more for related work', async () => {
    const { core } = renderWithCore(<Tables project="all" />);
    expect(screen.getByText('No comparison yet')).toBeInTheDocument();
    await click(button('New table'));
    const dialog = within(screen.getByRole('dialog', { name: 'New table' }));
    expect(dialog.getByRole('button', { name: 'Create and open' })).toBeDisabled();
    fireEvent.change(dialog.getByLabelText('Title'), { target: { value: 'Related work' } });
    await click(dialog.getByRole('checkbox', { name: /For related work/ }));
    // The demonstration has this paper twice: the reader's copy and the group's.
    const papers = core.getSnapshot().works.filter((w) => !w.locked).map((w) => w.work.id);
    await click(dialog.getAllByRole('checkbox')[1 + papers.indexOf(WORK)]!);
    await click(dialog.getByRole('button', { name: 'Create and open' }));
    const [t] = core.getSnapshot().tables;
    expect([t!.workIds, t!.columns.map((c) => c.label), t!.cells]).toEqual([[WORK], ['Mechanism', 'Assumptions', 'Evidence', 'Results', 'Difference from my work'], {}]);
    expect(screen.getByRole('table', { name: 'Related work' })).toBeInTheDocument();
  });

  it('offer what was recorded, and take it only with a click', async () => {
    const { core, title, table } = await opened();
    let id = '';
    await act(async () => {
      id = await core.saveNugget({ workId: WORK, kind: 'claim', text: 'It is faster', quote: '', pieceId: '', checked: true, at: { page: 4, start: 0, end: 2 }, versionId: 'v-x' });
      await core.saveNugget({ workId: WORK, kind: 'method', text: 'A second store', quote: '', pieceId: '', checked: true });
    });
    const results = `Results of ${title(WORK)}`;
    expect(table().cells).toEqual({});
    // Each is offered in the column it fits, not in the other.
    expect(screen.queryByRole('button', { name: `Use “A second store” for ${results}` })).toBeNull();
    expect(button(`Use “A second store” for Mechanism of ${title(WORK)}`)).toBeInTheDocument();
    await click(button(`Use “It is faster” for ${results}`));
    expect(table().cells).toEqual({ [WORK]: { c2: { text: '', nuggetIds: [id] } } });
    expect(screen.queryByRole('button', { name: `Use “It is faster” for ${results}` })).toBeNull();
    // Also when the rest of what was recorded is asked for.
    await click(button(`What you recorded: ${results}`));
    expect(screen.queryByRole('button', { name: `Use “It is faster” for ${results}` })).toBeNull();
    await click(button(`Page 4 of ${title(WORK)}`));
    expect(navProbe.active!.target).toMatchObject({ kind: 'paper', workId: WORK, at: { page: 4, versionId: 'v-x' } });
    await click(button('Take “It is faster” out of the cell'));
    expect(table().cells).toEqual({});
    await act(async () => { await core.removeNugget(id); });
    expect(screen.queryByText(/It is faster/)).toBeNull();
  });

  it('keep what was typed just before something is taken', async () => {
    const { core, title, table } = await opened([WORK], ['Contributions']);
    await act(async () => { await core.updatePass1(WORK, { fiveCs: { ...core.getSnapshot().works.find((w) => w.work.id === WORK)!.reader!.pass1.fiveCs, contributions: { text: 'From my first pass' } } } as never); });
    const name = `Contributions of ${title(WORK)}`;
    const field = screen.getByRole('textbox', { name });
    const use = button(`Use “From my first pass” for ${name}`);
    await act(async () => {
      fireEvent.change(field, { target: { value: 'Typed' } });
      fireEvent.click(button(`What you recorded: ${name}`));
    });
    void use;
    await act(async () => {
      const again = button(`Use “From my first pass” for ${name}`);
      fireEvent.blur(field);
      fireEvent.click(again);
    });
    await waitFor(() => expect(table().cells[WORK]!.c1!.text).toBe('Typed\nFrom my first pass'));
    expect(field).toHaveValue('Typed\nFrom my first pass');
  });

  it('offer remarks on a paper that is not open (review M38-02)', async () => {
    const core = new SimulatedCore({ persist: false });
    const snap = core.getSnapshot();
    const id = await core.saveTable({ title: 'Caches', projectId: null, workIds: [WORK], columns: [{ id: 'c1', label: 'Evidence' }] });
    const remark = core.getSnapshot().annotations[0]!;
    // As in the application: the projection has remarks of open papers only.
    const real = core.getSnapshot.bind(core);
    const none: never[] = [];
    let last = { of: snap, is: { ...snap, annotations: none } as typeof snap };
    vi.spyOn(core, 'getSnapshot').mockImplementation(() => { const now = real(); if (last.of !== now) last = { of: now, is: { ...now, annotations: none } }; return last.is; });
    const asked = vi.spyOn(core, 'remarks').mockResolvedValue([{ ...remark, workId: WORK, category: 'evidence', body: 'Two of three traces' }, { ...remark, workId: OTHER, category: 'evidence', body: 'Of another paper' }]);
    renderWithCore(<Tables project="all" />, core);
    await click(button(/Caches/));
    const title = snap.works.find((x) => x.work.id === WORK)!.work.title;
    const use = await screen.findByRole('button', { name: `Use “Two of three traces” for Evidence of ${title}` });
    expect(screen.queryByRole('button', { name: /Of another paper/ })).toBeNull();
    await click(use);
    expect(real().tables.find((t) => t.id === id)!.cells[WORK]!.c1!.text).toBe('Two of three traces');
    expect(asked).toHaveBeenCalledExactlyOnceWith([WORK]);
  });

  it('send only what changes, so that an older picture brings nothing back (review M38-03)', async () => {
    const { core, id, table } = await opened();
    const sent = vi.spyOn(core, 'changeTable');
    const type = (name: string, value: string) => act(async () => { const f = screen.getByRole('textbox', { name }); fireEvent.change(f, { target: { value } }); fireEvent.blur(f); });
    await type('Title of the table', 'New title');
    await type('Name of column Results', 'Found');
    await click(button('Move Mechanism right'));
    expect(sent.mock.calls).toEqual([[id, { do: 'title', title: 'New title' }], [id, { do: 'label', columnId: 'c2', label: 'Found' }], [id, { do: 'move-column', columnId: 'c1', by: 1 }]]);
    expect(table()).toMatchObject({ title: 'New title', columns: [{ label: 'Found' }, { label: 'Mechanism' }] });
    // A paper that was put in elsewhere while this choice was open stays.
    await click(button('Choose papers'));
    await act(async () => { await core.changeTable(id, { do: 'papers', add: [OTHER], remove: [] }); });
    const dialog = within(screen.getByRole('dialog', { name: /papers/i }));
    await click(dialog.getAllByRole('checkbox').find((x) => (x as HTMLInputElement).checked)!);
    await click(dialog.getByRole('button', { name: /^(Save|Use|Compare)/ }));
    expect(table().workIds).toEqual([OTHER]);
  });

  it('can be changed after a nugget in a cell was deleted (review M38-01)', async () => {
    const { core, id, title, table } = await opened();
    await act(async () => {
      const n = await core.saveNugget({ workId: WORK, kind: 'claim', text: 'Wrong', quote: '', pieceId: '', checked: true });
      await core.saveTableCell(id, WORK, 'c1', { add: n });
      await core.removeNugget(n);
    });
    expect(table().cells).toEqual({});
    await act(async () => { const f = screen.getByRole('textbox', { name: `Mechanism of ${title(WORK)}` }); fireEvent.change(f, { target: { value: 'Typed' } }); fireEvent.blur(f); });
    expect(table().cells[WORK]!.c1!.text).toBe('Typed');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ask before something written is removed, and not otherwise', async () => {
    const { core, id, title, table } = await opened([WORK, OTHER]);
    await act(async () => { await core.saveTableCell(id, WORK, 'c1', { text: 'Mine' }); });
    await click(button('Remove Results'));
    expect(table().columns.map((c) => c.label)).toEqual(['Mechanism']);
    expect(button('Remove Mechanism')).toBeDisabled();
    await click(button('Add column'));
    await click(button('Remove Mechanism'));
    expect(table().columns).toHaveLength(2);
    await click(within(screen.getByRole('dialog', { name: /Remove the column “Mechanism”/ })).getByRole('button', { name: 'Cancel' }));
    expect(table().cells[WORK]!.c1!.text).toBe('Mine');
    await click(button(`Take out ${title(OTHER)}`));
    expect(table().workIds).toEqual([WORK]);
    await click(button(`Take out ${title(WORK)}`));
    expect(table().workIds).toEqual([WORK]);
    await click(within(screen.getByRole('dialog', { name: /^Take out/ })).getByRole('button', { name: 'Remove' }));
    expect([table().workIds, table().cells]).toEqual([[], {}]);
    await click(button('Delete table'));
    await click(within(screen.getByRole('dialog', { name: 'Delete “Caches”?' })).getByRole('button', { name: 'Delete' }));
    expect(core.getSnapshot().tables).toEqual([]);
    expect(screen.getByText('No comparison yet')).toBeInTheDocument();
  });

  it('say a refusal and keep the typing', async () => {
    const { table } = await opened();
    const name = screen.getByRole('textbox', { name: 'Name of column Results' });
    await act(async () => { fireEvent.change(name, { target: { value: 'mechanism' } }); fireEvent.blur(name); });
    expect(screen.getByRole('alert')).toHaveTextContent('Two columns have the same name. Rename one.');
    expect(name).toHaveValue('mechanism');
    expect(table().columns[1]!.label).toBe('Results');
    await click(button('Move Mechanism right'));
    expect(table().columns.map((c) => c.id)).toEqual(['c2', 'c1']);
  });

  it('are saved in three formats under a name made from the title', async () => {
    const save = vi.spyOn(common, 'saveTextFile').mockImplementation(() => {});
    const { core, id } = await opened();
    await act(async () => { await core.saveTableCell(id, WORK, 'c1', { text: 'Mine' }); });
    for (const f of ['Markdown', 'CSV', 'LaTeX']) await click(button(`Export ${f}`));
    expect(save.mock.calls.map((c) => c[0])).toEqual(['Caches.md', 'Caches.csv', 'Caches.tex']);
    for (const [, text] of save.mock.calls) expect(text).toContain('Mine');
    save.mockRestore();
  });
});
