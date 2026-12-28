import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { App } from '../App';
import { renderLib } from '../dialogs/testHarness';
import { ReaderView } from '../reader/ReaderView';
import { ShortcutSheet } from './ShortcutSheet';
import { commandKey, GLOBAL_SHORTCUTS, LIST_KEYS, READER_SHORTCUTS, shortcutOf, WINDOW_KEYS, windowKeys } from './shortcuts';
import { keys } from '../platformKeys';
import { LibraryScreen } from '../screens/Library';

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
});

const press = (key: string, over: KeyboardEventInit = {}, on: Element = document.body) => fireEvent.keyDown(on, { key, ...over });
async function select(id: string) {
  const p = document.getElementById(`piece-${id}`)!.querySelector('p')!;
  const range = document.createRange();
  range.selectNodeContents(p.firstChild!.nodeType === 3 ? p.firstChild! : p);
  getSelection()!.removeAllRanges();
  getSelection()!.addRange(range);
  fireEvent.mouseUp(p);
  return screen.findByRole('toolbar', { name: 'Selection actions' });
}
const own = (core: SimulatedCore) => core.getSnapshot().annotations.filter((a) => a.authorId === core.getSnapshot().me.id);

describe('keyboard shortcuts (U-17)', () => {
  it('the key of commands: Control or the Windows key on Windows and Linux; on a Mac Command only, so Control+K stays the text field’s (review R4-4-10)', () => {
    const k = (over: Partial<KeyboardEvent>) => ({ ctrlKey: false, metaKey: false, altKey: false, ...over });
    for (const sys of ['windows', 'linux'] as const) {
      expect(commandKey(sys)(k({ ctrlKey: true }))).toBe(true);
      expect(commandKey(sys)(k({ ctrlKey: true, altKey: true }))).toBe(false);
    }
    expect(commandKey('mac')(k({ metaKey: true }))).toBe(true);
    expect(commandKey('mac')(k({ ctrlKey: true }))).toBe(false);
    expect(commandKey('mac')(k({ ctrlKey: true, metaKey: true }))).toBe(false);
    expect(commandKey('mac')(k({ metaKey: true, altKey: true }))).toBe(false);
  });

  it('the sheet lists exactly the keys that are handled', () => {
    renderLib(<ShortcutSheet onClose={() => undefined} />);
    const listed = [...screen.getByRole('dialog').querySelectorAll('dt')].map((d) => d.textContent);
    expect(listed).toEqual([...GLOBAL_SHORTCUTS, ...READER_SHORTCUTS, ...LIST_KEYS, ...WINDOW_KEYS].map((s) => s.keys));
    // No two of one place mean the same press.
    for (const list of [GLOBAL_SHORTCUTS, READER_SHORTCUTS]) expect(new Set(list.map((s) => s.keys)).size).toBe(list.length);
    expect(shortcutOf(READER_SHORTCUTS, new KeyboardEvent('keydown', { key: 'h', ctrlKey: true }))).toBeNull();
  });

  it('names the system\'s own keys as each system has them (ADR 0056 §7)', () => {
    const at = (system: 'windows' | 'mac' | 'linux', what: string) => windowKeys(system).find((r) => r.what === what)!.keys;
    expect(at('windows', 'Undo and redo in the field you are writing in')).toBe('Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z');
    expect(at('linux', 'Undo and redo in the field you are writing in')).toBe('Ctrl+Z / Ctrl+Shift+Z');
    expect(keys(at('mac', 'Undo and redo in the field you are writing in'), true)).toBe('⌘Z / ⇧⌘Z');
    expect(at('linux', 'Full screen')).toBe('F11');
    expect(keys(at('mac', 'Full screen'), true)).toBe('⌃⌘F');
    expect(keys(at('mac', 'Close the window'), true)).toBe('⇧⌘W');
  });

  it('Ctrl+O opens the import of PDFs, not while writing and not over a dialog', async () => {
    renderLib(<App />, new SimulatedCore({ persist: false }));
    const input = document.createElement('input');
    document.body.append(input);
    press('o', { ctrlKey: true }, input);
    expect(screen.queryByRole('dialog', { name: 'Import PDFs' })).toBeNull();
    input.remove();
    press('o', { ctrlKey: true });
    expect(await screen.findByRole('dialog', { name: 'Import PDFs' })).toBeInTheDocument();
    press('o', { ctrlKey: true });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('H, 1 to 4 and N work on the selection; without one the tool is in hand (D-110)', async () => {
    const { core } = renderLib(<ReaderView tabKey="k1" workId="w-lattice" />, new SimulatedCore({ persist: false }));
    const before = own(core).length;
    press('h');
    expect(within(screen.getByRole('toolbar', { name: 'Marking tools' })).getByRole('button', { name: 'Highlight' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('tool-banner')).toHaveTextContent(/Highlighter on — Select words to highlight them/);
    press('h');
    await select('lat-s1');
    press('3');
    await waitFor(() => expect(own(core)).toHaveLength(before + 1));
    expect(own(core).at(-1)!.category).toBe('evidence');
    // H uses the last category.
    await select('lat-s1');
    press('h');
    await waitFor(() => expect(own(core)).toHaveLength(before + 2));
    expect(own(core).at(-1)!.category).toBe('evidence');
    await select('lat-s1');
    press('n');
    // The field opens beside the passage or, without room there (as here, with nothing laid out), above the paper.
    const field = await screen.findByRole('textbox', { name: 'Note on the selection' });
    // A letter typed there is a letter.
    press('h', {}, field);
    press('1', {}, field);
    expect(own(core)).toHaveLength(before + 2);
    fireEvent.change(field, { target: { value: 'My note' } });
    await act(async () => { fireEvent.submit(field.closest('form')!); });
    expect(own(core).at(-1)).toMatchObject({ category: 'note', body: 'My note' });
  });

  it('R switches the region tool, Ctrl+\\ both side panels, which come back as they were', () => {
    renderLib(<ReaderView tabKey="k2" workId="w-lattice" />, new SimulatedCore({ persist: false }));
    const region = screen.getByRole('button', { name: /^Region tool/ });
    press('r');
    expect(region).toHaveAttribute('aria-pressed', 'true');
    press('r');
    expect(region).toHaveAttribute('aria-pressed', 'false');
    const panels = () => [screen.queryByRole('navigation', { name: 'Paper outline' }), screen.queryByRole('tablist', { name: 'Reader panels' })].map(Boolean);
    expect(panels()).toEqual([true, true]);
    press('\\', { ctrlKey: true });
    expect(panels()).toEqual([false, false]);
    press('\\', { ctrlKey: true });
    expect(panels()).toEqual([true, true]);
  });

  it('copying with a citation gives a paper without a key one, and stores it (U-34)', async () => {
    const core = new SimulatedCore({ persist: false });
    const w = (core as unknown as { dev: { personal: { works: { id: string; citationKey: string }[] } } }).dev.personal.works.find((x) => x.id === 'w-lattice')
      ?? core.getSnapshot().works.find((x) => x.work.id === 'w-lattice')!.work;
    w.citationKey = '';
    (core as unknown as { changed(): void }).changed();
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => { copied = t; } } });
    renderLib(<ReaderView tabKey="k3" workId="w-lattice" />, core);
    const bar = await select('lat-s1');
    await act(async () => { fireEvent.click(within(bar).getByRole('button', { name: 'Copy with citation' })); });
    await waitFor(() => expect(copied).toMatch(/ \([a-z][\w-]+, p\. \d+\)$/));
  });

  it('the sheet is searched by words and by keys (Run 4 W7)', () => {
    renderLib(<ShortcutSheet onClose={() => undefined} />);
    const search = screen.getByRole('searchbox', { name: 'Search the shortcuts' });
    fireEvent.change(search, { target: { value: 'trash' } });
    expect([...screen.getByRole('dialog').querySelectorAll('dt')].map((d) => d.textContent)).toEqual(['Delete', 'Ctrl+Z']);
    fireEvent.change(search, { target: { value: 'print' } });
    expect([...screen.getByRole('dialog').querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['Print the open paper or wiki page']);
    fireEvent.change(search, { target: { value: 'nothing like this' } });
    expect(screen.getByRole('status').textContent).toMatch(/No shortcut matches/);
  });

  it('Ctrl+S says that everything is saved as you go; Ctrl+P outside a paper or page says where printing is (Run 4 W7)', async () => {
    renderLib(<App />, new SimulatedCore({ persist: false }));
    press('s', { ctrlKey: true });
    expect((await screen.findByTestId('hint')).textContent).toMatch(/Everything is saved as you go/);
    press('p', { ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId('hint').textContent).toMatch(/Open a paper or a wiki page to print it/));
  });

  it('Ctrl+Shift+T opens the tab closed last again (Run 4 W7)', async () => {
    renderLib(<App />, new SimulatedCore({ persist: false }));
    press('2', { ctrlKey: true });
    await screen.findByRole('tab', { name: /Library/ });
    press('w', { ctrlKey: true });
    await waitFor(() => expect(screen.queryByRole('tab', { name: /Library/ })).toBeNull());
    press('t', { ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole('tab', { name: /Library/ })).toHaveAttribute('aria-selected', 'true');
    press('t', { ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(screen.getByTestId('hint').textContent).toMatch(/No closed tab to open again/));
  });

  it('the zoom keys zoom the reader’s pages, not the window, while a paper is open (Run 4 W7)', async () => {
    renderLib(<ReaderView tabKey="kz" workId="w-lattice" />, new SimulatedCore({ persist: false }));
    await screen.findByRole('toolbar', { name: /Reader/i }).catch(() => undefined);
    const asked = (dir: 1 | -1 | 0) => { const e = new CustomEvent('rb:zoom', { cancelable: true, detail: { dir } }); window.dispatchEvent(e); return e.defaultPrevented; };
    await waitFor(() => expect(asked(1)).toBe(true));
    await waitFor(() => expect(localStorage.getItem('researchbase.reader.zoom')).toBe('16'));
    asked(0);
    await waitFor(() => expect(localStorage.getItem('researchbase.reader.zoom')).toBe('15'));
  });

  it('in the Library, Delete moves the selected paper to Trash and Ctrl+Z brings it back; a right-click and Shift+F10 open its actions (Run 4 W7)', async () => {
    const core = new SimulatedCore({ persist: false });
    renderLib(<LibraryScreen params={{}} />, core);
    // A paper of one's own: a group's papers are not deleted from the group.
    const mine = new Set((core as unknown as { dev: { personal: { works: { id: string }[] } } }).dev.personal.works.map((w) => w.id));
    const row = (await screen.findAllByRole('row')).find((r) => mine.has(r.getAttribute('data-id') ?? ''))!;
    const id = row.getAttribute('data-id')!;
    fireEvent.click(row);
    row.focus();
    fireEvent.keyDown(row, { key: 'Delete' });
    await waitFor(() => expect(core.trashedWorks().map((w) => w.id)).toContain(id));
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    await waitFor(() => expect(core.trashedWorks().map((w) => w.id)).not.toContain(id));
    // Nothing more to undo: the window's own undo is not left to take back earlier typing.
    const e = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    const again = await waitFor(() => (screen.getAllByRole('row')).find((r) => r.getAttribute('data-id') === id)!);
    fireEvent.contextMenu(again, { clientX: 100, clientY: 100 });
    const menu = await screen.findByRole('menu', { name: /Actions for the selected paper/ });
    expect(within(menu).getByRole('menuitem', { name: /Move to Trash/ })).toBeInTheDocument();
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: /Actions for/ })).toBeNull());
    again.focus();
    fireEvent.keyDown(again, { key: 'F10', shiftKey: true });
    expect(await screen.findByRole('menu', { name: /Actions for the selected paper/ })).toBeInTheDocument();
  });
});
