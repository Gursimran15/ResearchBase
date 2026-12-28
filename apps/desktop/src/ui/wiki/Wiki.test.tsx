import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { WikiScreen } from '../screens/Wiki';
import { renderWithCore } from './testUtils';

beforeEach(() => localStorage.clear());

describe('WikiScreen', () => {
  it('lists pages and filters by search', () => {
    renderWithCore(<WikiScreen tabKey="area:wiki" />);
    const table = screen.getByRole('table');
    expect(within(table).getByText('Cache admission control')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search pages'), { target: { value: 'sketch' } });
    expect(within(screen.getByRole('table')).getByText('Count-min sketch')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).queryByText('Workload drift')).toBeNull();
    fireEvent.change(screen.getByLabelText('Search pages'), { target: { value: 'zzzz-no-match' } });
    expect(screen.getByText('No page matches')).toBeInTheDocument();
  });

  it('shows backlinks and unlinked mentions for a page', () => {
    renderWithCore(<WikiScreen tabKey="wiki:wk-onehit" pageId="wk-onehit" />);
    expect(screen.getByLabelText('Page title')).toHaveValue('One-hit wonders');
    expect(screen.getByText(/Backlinks \(\d+\)/)).toBeInTheDocument();
    const back = screen.getByText(/Backlinks/).closest('.panel-section')!;
    expect(within(back as HTMLElement).getByText('Cache admission control')).toBeInTheDocument();
  });

  it('saves an edit to a shared page with Ctrl+S and reports the sync state', async () => {
    const { core } = renderWithCore(<WikiScreen tabKey="wiki:wk-drift" pageId="wk-drift" />);
    await act(() => core.setOnline(false));
    const editor = screen.getByLabelText('Markdown source');
    fireEvent.change(editor, { target: { value: '# Workload drift\n\nRewritten offline.' } });
    expect(screen.getByTestId('save-state')).toHaveTextContent('Unsaved changes');
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId('save-state')).toHaveTextContent('Queued to send (offline)'));
    expect(core.getSnapshot().sync.outbox.some((o) => o.recordId === 'wk-drift')).toBe(true);
    expect(core.getSnapshot().wikiPages.find((p) => p.id === 'wk-drift')?.body).toContain('Rewritten offline.');
  });

  it('suggests page titles after [[ and inserts the chosen link', async () => {
    renderWithCore(<WikiScreen tabKey="wiki:wk-drift" pageId="wk-drift" />);
    const editor = screen.getByLabelText('Markdown source') as HTMLTextAreaElement;
    const value = 'See [[Count';
    editor.focus();
    fireEvent.change(editor, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
    const list = await screen.findByRole('listbox', { name: 'Link to a page or paper' });
    fireEvent.click(within(list).getByRole('option', { name: 'Count-min sketch Page' }));
    expect(editor.value).toBe('See [[Count-min sketch]]');
  });

  it('offers to create a page when a missing link is followed', async () => {
    renderWithCore(<WikiScreen tabKey="wiki:wk-drift" pageId="wk-drift" />);
    const editor = screen.getByLabelText('Markdown source');
    fireEvent.change(editor, { target: { value: 'Link to [[Flash crowds]].' } });
    const link = screen.getByRole('button', { name: 'Flash crowds' });
    expect(link).toHaveClass('is-missing');
    fireEvent.click(link);
    const dialog = await screen.findByRole('dialog', { name: 'New wiki page' });
    expect(within(dialog).getByLabelText('Title')).toHaveValue('Flash crowds');
    // A missing link inside a shared page proposes the same project.
    expect((within(dialog).getByLabelText('Who can see it') as HTMLSelectElement).value).toBe('p-cache');
  });

  it('refuses to create a page whose title already exists', async () => {
    renderWithCore(<WikiScreen tabKey="area:wiki" params={{ new: '1' }} />);
    const dialog = await screen.findByRole('dialog', { name: 'New wiki page' });
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'one-hit wonders' } });
    // A title stands once for the people who see the page. One's own page can be called like a shared one.
    expect(within(dialog).getByRole('button', { name: 'Create page' })).toBeEnabled();
    fireEvent.change(within(dialog).getByLabelText('Who can see it'), { target: { value: 'p-cache' } });
    expect(within(dialog).getByRole('button', { name: 'Create page' })).toBeDisabled();
    expect(within(dialog).getByText('A page with this title already exists. Choose another title.')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'C# [1]' } });
    expect(within(dialog).getByRole('button', { name: 'Create page' })).toBeDisabled();
    expect(within(dialog).getByText(/A title cannot hold/)).toBeInTheDocument();
  });

  it('deleting a shared page keeps it recoverable', async () => {
    const { core } = renderWithCore(<WikiScreen tabKey="wiki:wk-bhr" pageId="wk-bhr" />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete page' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('restore it');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(core.getSnapshot().wikiPages.some((p) => p.id === 'wk-bhr')).toBe(false));
    await act(() => core.syncNow());
    expect(core.getSnapshot().sync.deleted.some((d) => d.id === 'wk-bhr')).toBe(true);
    await act(() => core.restoreDeleted('wk-bhr'));
    await act(() => core.syncNow());
    expect(core.getSnapshot().wikiPages.some((p) => p.id === 'wk-bhr')).toBe(true);
  });

  describe('a page of one’s own', () => {
    async function own(...titles: [string, string][]) {
      const core = new SimulatedCore();
      const ws = core.getSnapshot().workspaces.find((w) => w.kind === 'personal')!.id;
      const ids: string[] = [];
      for (const [title, body] of titles) ids.push(await core.saveWikiPage({ title, body, tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: ws }));
      return { core, ids, page: (id: string) => core.getSnapshot().wikiPages.find((p) => p.id === id)! };
    }

    it('is put under another, shown there in the tree, and never under itself (REQ-WIKI-02)', async () => {
      const { core, ids: [a, b], page } = await own(['Zz top', ''], ['Aa below', '']);
      const { unmount } = renderWithCore(<WikiScreen tabKey="w" pageId={b!} />, core);
      const under = screen.getByLabelText('Under') as HTMLSelectElement;
      expect([...under.options].map((o) => o.text)).not.toContain('Aa below');
      // A page of a project is seen by other people.
      expect([...under.options].map((o) => o.text)).not.toContain('One-hit wonders');
      fireEvent.change(under, { target: { value: a } });
      await waitFor(() => expect(page(b!).parentId).toBe(a));
      const items = () => within(screen.getByRole('navigation', { name: 'Page tree' })).getAllByRole('button').map((x) => x.textContent);
      await waitFor(() => expect(items().indexOf('Aa below')).toBe(items().indexOf('Zz top') + 1));
      fireEvent.change(screen.getByLabelText('Search pages'), { target: { value: 'aa bel' } });
      expect(items()).toEqual(expect.arrayContaining(['Zz top', 'Aa below']));
      unmount();
      renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      expect([...(screen.getByLabelText('Under') as HTMLSelectElement).options].map((o) => o.text)).not.toContain('Aa below');
    });

    it('is renamed with what was just typed, and keeps its title with the reason when a new one cannot be had', async () => {
      const { core, ids: [a, b], page } = await own(['First', 'One'], ['Second', 'See [[First]].']);
      renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      const title = screen.getByLabelText('Page title');
      fireEvent.change(title, { target: { value: 'second' } });
      fireEvent.blur(title);
      expect(screen.getByRole('alert')).toHaveTextContent('“second” was not taken. A page with this title already exists.');
      expect(title).toHaveValue('First');
      fireEvent.change(screen.getByLabelText('Markdown source'), { target: { value: 'Two, [[First]]' } });
      fireEvent.change(title, { target: { value: 'Third' } });
      fireEvent.blur(title);
      await waitFor(() => expect([page(a!).title, page(a!).body, page(b!).body]).toEqual(['Third', 'Two, [[Third]]', 'See [[Third]].']));
      expect(screen.queryByRole('alert')).toBeNull();
      await waitFor(() => expect(screen.getByLabelText('Markdown source')).toHaveValue('Two, [[Third]]'));
    });

    it('shows an embedded page one level deep, and links a mention where it stands as words', async () => {
      const { core, ids: [a, b, c], page } = await own(['Outer', '![[Inner]]\n\n![[Outer]]'], ['Inner', 'Inside text\n\n![[Outer]]'], ['Plain', '`Inner` and an inner one']);
      const { unmount } = renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      const inner = screen.getByRole('region', { name: 'Page Inner' });
      expect(inner).toHaveTextContent('Inside text');
      expect(screen.getAllByRole('region', { name: /^Page / })).toHaveLength(1);
      expect(within(inner).getByRole('button', { name: /Outer/ })).toHaveClass('embed-card');
      unmount();
      renderWithCore(<WikiScreen tabKey="w" pageId={b!} />, core);
      fireEvent.click(screen.getByRole('button', { name: 'Link in “Plain”' }));
      await waitFor(() => expect(page(c!).body).toBe('`Inner` and an [[Inner|inner]] one'));
    });

    it('offers the titles a link from here leads to: on a shared page none of one’s own', async () => {
      const { core, ids: [a] } = await own(['Mine', ''], ['One-hit of my own', '']);
      const offered = async (pageId: string) => {
        const { unmount } = renderWithCore(<WikiScreen tabKey="w" pageId={pageId} />, core);
        fireEvent.change(screen.getByLabelText('Markdown source'), { target: { value: '[[one-hit' } });
        const titles = within(await screen.findByRole('listbox', { name: 'Link to a page or paper' })).getAllByRole('option').map((o) => o.querySelector('span')!.textContent);
        unmount();
        return titles.sort();
      };
      expect(await offered(a!)).toEqual(['One-hit of my own', 'One-hit wonders']);
      expect(await offered('wk-bhr')).toEqual(['One-hit wonders']);
    });

    const typed = (value: string) => fireEvent.change(screen.getByLabelText('Markdown source'), { target: { value } });
    const state = () => screen.getByTestId('save-state').textContent;

    it('is saved after a pause, and when the editor goes away (review M37-01)', async () => {
      const { core, ids: [a], page } = await own(['Mine', 'old']);
      const { unmount } = renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      typed('after a pause');
      expect(page(a!).body).toBe('old');
      await waitFor(() => expect(page(a!).body).toBe('after a pause'), { timeout: 3_000 });
      await waitFor(() => expect(state()).toMatch(/^Saved locally/));
      typed('and gone');
      unmount();
      expect(page(a!).body).toBe('and gone');
    });

    it('what is typed while a save is on its way counts as unsaved, and is saved (review M37-01)', async () => {
      const { core, ids: [a], page } = await own(['Mine', 'old']);
      const { unmount } = renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      const real = core.saveWikiPage.bind(core);
      let go = () => undefined as void;
      vi.spyOn(core, 'saveWikiPage').mockImplementationOnce(async (x) => { const id = await real(x); await new Promise<void>((r) => { go = r; }); return id; });
      typed('one');
      fireEvent.keyDown(screen.getByLabelText('Markdown source'), { key: 's', ctrlKey: true });
      typed('one two');
      await act(async () => { go(); });
      expect(state()).toMatch(/^Unsaved changes/);
      expect(screen.getByLabelText('Markdown source')).toHaveValue('one two');
      unmount();
      expect(page(a!).body).toBe('one two');
    });

    it('counts as unsaved until the save is answered', async () => {
      const { core, ids: [a, b], page } = await own(['Mine', 'old'], ['Other', '']);
      renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      const real = core.saveWikiPage.bind(core);
      let go = () => undefined as void;
      vi.spyOn(core, 'saveWikiPage').mockImplementationOnce(async (x) => { await new Promise<void>((r) => { go = r; }); return real(x); });
      typed('one');
      fireEvent.keyDown(screen.getByLabelText('Markdown source'), { key: 's', ctrlKey: true });
      // Also when something else changes meanwhile.
      await act(async () => { await core.saveWikiPage({ ...page(b!), body: 'x' }); });
      expect(state()).toMatch(/^Unsaved changes/);
      await act(async () => { go(); });
      expect(state()).toMatch(/^Saved locally/);
    });

    it('is not renamed when the text before it could not be saved', async () => {
      const { core, ids: [a], page } = await own(['Mine', 'old']);
      renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      vi.spyOn(core, 'saveWikiPage').mockRejectedValueOnce(new Error('The disk is full.'));
      typed('new');
      const title = screen.getByLabelText('Page title');
      fireEvent.change(title, { target: { value: 'Other' } });
      await act(async () => { fireEvent.blur(title); });
      expect(page(a!).title).toBe('Mine');
      expect(title).toHaveValue('Mine');
      expect(screen.getByRole('alert')).toHaveTextContent('The disk is full. What you wrote is kept in this editor.');
    });

    it('text that could not be saved is there again when the page is opened, and can be saved over a change from elsewhere (reviews M37-01, M37-06)', async () => {
      const { core, ids: [a], page } = await own(['Mine', 'old']);
      const { unmount } = renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      typed('mine');
      await act(async () => { await core.saveWikiPage({ ...page(a!), body: 'old, and a figure' }); });
      unmount();
      await act(async () => undefined);
      expect(page(a!).body).toBe('old, and a figure');
      const second = renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      expect(screen.getByLabelText('Markdown source')).toHaveValue('mine');
      await act(async () => { fireEvent.blur(screen.getByLabelText('Markdown source')); });
      expect(screen.getByRole('alert')).toHaveTextContent('The page was changed in another place while this was written.');
      const saves = vi.spyOn(core, 'saveWikiPage');
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Save what I wrote/ })); });
      expect(page(a!).body).toBe('mine');
      // A version of its own, however short ago the other text came.
      expect(saves.mock.lastCall![0]).toMatchObject({ was: 'old, and a figure', goesOn: false });
      expect(page(a!).history.at(-1)!.body).toBe('old, and a figure');
      expect(screen.queryByRole('alert')).toBeNull();
      typed('mine, and more');
      await act(async () => { fireEvent.blur(screen.getByLabelText('Markdown source')); });
      expect(saves.mock.lastCall![0]).toMatchObject({ was: 'mine', goesOn: true });
      // What was saved in the end is not kept as unsaved.
      second.unmount();
      await act(async () => { await core.saveWikiPage({ ...page(a!), body: 'later, from elsewhere' }); });
      renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      expect(screen.getByLabelText('Markdown source')).toHaveValue('later, from elsewhere');
    });

    it('an earlier version comes back, and tags change, without losing what was just typed', async () => {
      const { core, ids: [a], page } = await own(['Mine', 'first']);
      await core.saveWikiPage({ ...page(a!), body: 'second' });
      renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      typed('third');
      fireEvent.change(screen.getByLabelText('Add tag'), { target: { value: 'new' } });
      await act(async () => { fireEvent.keyDown(screen.getByLabelText('Add tag'), { key: 'Enter' }); });
      expect(page(a!)).toMatchObject({ body: 'third', tags: ['new'] });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove tag new' })); });
      expect(page(a!).tags).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'View version 1' }));
      const old = await screen.findByRole('dialog', { name: 'Mine: Version 1' });
      await act(async () => { fireEvent.click(within(old).getByRole('button', { name: 'Restore as a new edit' })); });
      await waitFor(() => expect(screen.getByLabelText('Markdown source')).toHaveValue('first'));
      expect(page(a!).body).toBe('first');
    });

    it('a deleted page can be had back with what was typed last, or removed for good after a question (review M37-10)', async () => {
      const { core, ids: [a, b], page } = await own(['Mine', 'old'], ['Other', '']);
      const { unmount } = renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      typed('last words');
      fireEvent.click(screen.getByRole('button', { name: 'Delete page' }));
      await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' })); });
      unmount();
      await core.deleteWikiPage(b!);
      renderWithCore(<WikiScreen tabKey="w" />, core);
      fireEvent.click(screen.getByText('Deleted pages (2)'));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restore “Mine”' })); });
      expect(page(a!).body).toBe('last words');
      fireEvent.click(screen.getByRole('button', { name: 'Remove for good: “Other”' }));
      expect(core.getSnapshot().deletedPages).toHaveLength(1);
      await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove for good' })); });
      expect(core.getSnapshot().deletedPages).toEqual([]);
      expect(screen.queryByText(/^Deleted pages/)).toBeNull();
    });

    it('is not deleted when what was typed last could not be saved, and that is said (review M38-12)', async () => {
      const { core, ids: [a], page } = await own(['Mine', 'old']);
      renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      vi.spyOn(core, 'saveWikiPage').mockRejectedValue(new Error('The disk is full.'));
      typed('last words');
      fireEvent.click(screen.getByRole('button', { name: 'Delete page' }));
      await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' })); });
      expect(page(a!).body).toBe('old');
      expect(screen.getAllByRole('alert').map((x) => x.textContent).join(' ')).toContain('The page was not deleted: what you typed last could not be saved.');
      expect(screen.getByLabelText('Markdown source')).toHaveValue('last words');
    });

    it('that links to itself keeps what is typed while it is renamed, with the new title in it (review M38-12)', async () => {
      const { core, ids: [a], page } = await own(['Mine', 'See [[Mine]]']);
      const { unmount } = renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      const real = core.renameWikiPage.bind(core);
      let go = () => undefined as void;
      vi.spyOn(core, 'renameWikiPage').mockImplementationOnce(async (...x) => { await real(...x); await new Promise<void>((r) => { go = r; }); });
      const title = screen.getByLabelText('Page title');
      fireEvent.change(title, { target: { value: 'Other' } });
      await act(async () => { fireEvent.blur(title); });
      typed('See [[Mine]], and more');
      await act(async () => { go(); });
      expect(screen.getByLabelText('Markdown source')).toHaveValue('See [[Other]], and more');
      unmount();
      await act(async () => undefined);
      expect(page(a!)).toMatchObject({ title: 'Other', body: 'See [[Other]], and more' });
    });

    it('says to a screen reader that it is saved where that was asked for, and not at every pause (review M38-12)', async () => {
      const { core, ids: [a] } = await own(['Mine', 'old']);
      renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      expect(screen.getByTestId('save-state').closest('[aria-live], [role="status"]')).toBeNull();
      typed('new');
      await act(async () => { fireEvent.keyDown(screen.getByLabelText('Markdown source'), { key: 's', ctrlKey: true }); });
      expect(screen.getAllByRole('status').map((x) => x.textContent)).toContain('Saved.');
    });

    it('finds first the page that is called so, then titles that hold it, then texts', async () => {
      const { core } = await own(['Newest', 'about zeta'], ['On zeta', ''], ['Zeta', '']);
      renderWithCore(<WikiScreen tabKey="w" />, core);
      fireEvent.change(screen.getByLabelText('Search pages'), { target: { value: 'zeta' } });
      expect(within(screen.getByRole('table')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Zeta', 'On zeta', 'Newest']);
    });

    it('shows the first of many pages, more when asked, and the open one always (review M37-02)', async () => {
      const { core, ids } = await own(...Array.from({ length: 230 }, (_, i): [string, string] => [`Many ${String(i).padStart(3, '0')}`, '']));
      const { unmount } = renderWithCore(<WikiScreen tabKey="w" />, core);
      const rows = () => within(screen.getByRole('table')).getAllByRole('button', { name: /^Many / }).length;
      const before = rows();
      expect(before).toBeLessThanOrEqual(200);
      fireEvent.click(within(screen.getByTestId('wiki-screen')).getAllByRole('button', { name: /^Show more/ }).at(-1)!);
      expect(rows()).toBe(230);
      unmount();
      renderWithCore(<WikiScreen tabKey="w" pageId={ids[229]!} />, core);
      const tree = within(screen.getByRole('navigation', { name: 'Page tree' }));
      expect(tree.getByRole('button', { name: 'Many 229' })).toHaveAttribute('aria-current', 'page');
      expect(tree.queryByRole('button', { name: 'Many 228' })).toBeNull();
      fireEvent.click(tree.getByRole('button', { name: /^Show more/ }));
      expect(tree.getByRole('button', { name: 'Many 228' })).toBeInTheDocument();
    });

    it('tells a screen reader which title is chosen after [[, and Tab leads on (review M37-09)', async () => {
      const { core, ids: [a] } = await own(['Mine', ''], ['Lattice one', ''], ['Lattice two', '']);
      renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      const editor = screen.getByLabelText('Markdown source');
      expect(editor).not.toHaveAttribute('aria-activedescendant');
      typed('[[lattice');
      const list = await screen.findByRole('listbox', { name: 'Link to a page or paper' });
      const chosen = () => document.getElementById(editor.getAttribute('aria-activedescendant')!)!.querySelector('span')!.textContent;
      expect(editor).toHaveAttribute('aria-controls', list.id);
      expect(chosen()).toBe('Lattice one');
      fireEvent.keyDown(editor, { key: 'ArrowDown' });
      expect(chosen()).toBe('Lattice two');
      // Papers of one's own library whose words fit are offered too, after the pages.
      const n = within(list).getAllByRole('option').length;
      expect(n).toBeGreaterThanOrEqual(2);
      expect(screen.getByText(`${n} places to link: arrow keys choose, Enter takes it.`)).toBeInTheDocument();
      expect(fireEvent.keyDown(editor, { key: 'Tab' })).toBe(true);
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(editor).toHaveValue('[[lattice');
    });

    it('keeps what was written when it cannot be saved', async () => {
      const { core, ids: [a] } = await own(['Mine', 'old']);
      renderWithCore(<WikiScreen tabKey="w" pageId={a!} />, core);
      vi.spyOn(core, 'saveWikiPage').mockRejectedValueOnce(new Error('The disk is full.'));
      fireEvent.change(screen.getByLabelText('Markdown source'), { target: { value: 'new' } });
      fireEvent.keyDown(screen.getByLabelText('Markdown source'), { key: 's', ctrlKey: true });
      expect(await screen.findByRole('alert')).toHaveTextContent('The disk is full.');
      expect(screen.getByLabelText('Markdown source')).toHaveValue('new');
      expect(screen.getByTestId('save-state')).toHaveTextContent('Unsaved changes');
      fireEvent.keyDown(screen.getByLabelText('Markdown source'), { key: 's', ctrlKey: true });
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });
  });

  it('shows an explanation for a page that is not available', () => {
    renderWithCore(<WikiScreen tabKey="wiki:none" pageId="wk-missing" />);
    expect(screen.getByText('This page is not available')).toBeInTheDocument();
  });
});
