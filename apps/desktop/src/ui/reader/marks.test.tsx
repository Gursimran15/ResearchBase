import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Annotation } from '@researchbase/domain/types';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from '../dialogs/testHarness';
import { besideText, inkOn } from './marking';
import { markSaid } from './ReaderView';
import fs from 'node:fs';
import path from 'node:path';
import { fillContrast, KINDS } from '@researchbase/domain/library/marks';
import { ReaderView } from './ReaderView';
import { resetHistories } from './history';

// Marking a paper (U-13, U-25, D-110): the toolbar above it, the keys, the card of a mark and the right mouse button.
let core: SimulatedCore;
beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  core = new SimulatedCore({ persist: false });
  resetHistories();
});
afterEach(() => { vi.useRealTimers(); window.getSelection()?.removeAllRanges(); });

const open = () => renderLib(<ReaderView tabKey="t1" workId="w-lattice" />, core);
const mine = () => core.getSnapshot().annotations.filter((a) => a.workId === 'w-lattice' && a.authorId === core.getSnapshot().me.id);
const bar = () => within(screen.getByRole('toolbar', { name: 'Marking tools' }));
const card = () => within(screen.getByRole('dialog', { name: 'This mark' }));
const key = async (k: string, o: object = {}) => { await act(async () => { fireEvent.keyDown(document.body, { key: k, ...o }); }); };
const click = async (e: HTMLElement) => { await act(async () => { fireEvent.click(e); }); };

/** Selects the first words of a paragraph that has no mark yet, with the mouse. Returns the words. */
async function select(nth = 0, detail = 1): Promise<string> {
  const pieces = [...document.querySelectorAll<HTMLElement>('[id^="piece-"]')].filter((p) => !p.querySelector('mark') && (p.textContent ?? '').length > 60);
  const p = pieces[nth]!;
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && (node.textContent ?? '').trim().length < 30) node = walker.nextNode();
  const text = node!.textContent!;
  const start = text.search(/\S/);
  const range = document.createRange();
  range.setStart(node!, start);
  range.setEnd(node!, start + 25);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () => { fireEvent.mouseUp(p, { detail }); await new Promise((r) => setTimeout(r, 10)); });
  return text.slice(start, start + 25).trim();
}
const added = async (n: number): Promise<Annotation> => { await waitFor(() => expect(mine()).toHaveLength(n)); return mine().at(-1)!; };
const quoteOf = (a: Annotation) => ('quote' in a.anchor ? a.anchor.quote : null);

describe('the toolbar above the paper (U-13)', () => {
  it('says every tool in words, also before anything is selected, and can be hidden and shown', async () => {
    open();
    for (const name of ['Select', 'Highlight', 'Underline', 'Note', /^Region tool/, 'Eraser', /^Undo:/, /^Redo:/, 'Previous mark', 'Next mark']) expect(bar().getByRole('button', { name })).toBeTruthy();
    expect([...document.querySelectorAll('.mark-toolbar .sel-btn')].map((b) => b.textContent)).toEqual(['Select', 'Highlight', 'Underline', 'Note', 'Region', 'Eraser', 'Undo', 'Redo', 'Previous', 'Next'].map((t) => expect.stringContaining(t)));
    await click(bar().getByRole('button', { name: 'Hide the marking tools' }));
    expect(screen.queryByRole('toolbar', { name: 'Marking tools' })).toBeNull();
    await click(screen.getByRole('button', { name: 'Marking tools' }));
    expect(bar()).toBeTruthy();
  });

  it('a tool stays in hand: what is selected next is marked at once, again and again, until Escape', async () => {
    open();
    const before = mine().length;
    fireEvent.change(bar().getByLabelText('Kind of new marks'), { target: { value: 'evidence' } });
    await click(bar().getByRole('button', { name: 'Highlight' }));
    expect(bar().getByRole('button', { name: 'Highlight' })).toHaveAttribute('aria-pressed', 'true');
    const first = await select();
    expect(quoteOf(await added(before + 1))).toContain(first);
    await select(1);
    expect(await added(before + 2)).toMatchObject({ category: 'evidence', audience: { kind: 'private' } });
    await key('Escape');
    expect(bar().getByRole('button', { name: 'Select' })).toHaveAttribute('aria-pressed', 'true');
    await select(2);
    expect(mine()).toHaveLength(before + 2);
    expect(screen.getByRole('toolbar', { name: 'Selection actions' })).toBeTruthy();
  });

  it('a double click waits for a third before it marks', async () => {
    open();
    const before = mine().length;
    await click(bar().getByRole('button', { name: 'Underline' }));
    await select(0, 2);
    expect(mine()).toHaveLength(before);
    expect(await added(before + 1)).toMatchObject({ underline: true });
  });

  it('every tool by its key: with a selection at once, without one in hand', async () => {
    open();
    const before = mine().length;
    await select();
    await key('u');
    // New marks are plain highlights until the reader chooses a kind (Run 4 W6).
    expect(await added(before + 1)).toMatchObject({ underline: true, category: 'highlight' });
    await select();
    await key('3');
    const third = await added(before + 2);
    expect(third.underline).toBeFalsy();
    for (const [k, name] of [['h', 'Highlight'], ['u', 'Underline'], ['n', 'Note'], ['r', /^Region tool/]] as const) {
      await key(k);
      expect(bar().getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
      await key('Escape');
    }
  });

  it('the note tool opens the field for the note at the selection', async () => {
    open();
    await key('n');
    await select();
    const field = screen.getByRole('textbox', { name: /note/i });
    const before = mine().length;
    fireEvent.change(field, { target: { value: 'Compare with sand.' } });
    await act(async () => { fireEvent.submit(field.closest('form') ?? field); if (!field.closest('form')) fireEvent.keyDown(field, { key: 'Enter' }); });
    expect(await added(before + 1)).toMatchObject({ category: 'note', body: 'Compare with sand.' });
  });

  it('without room beside the page the field for a note opens in a bar above the paper, not over it (Run 4 W6)', async () => {
    open();
    await select();
    await click(bar().getByRole('button', { name: 'Note' }));
    // jsdom lays nothing out, so there is no room beside anything here.
    const field = screen.getByRole('textbox', { name: 'Note on the selection' });
    expect(field.closest('.note-dock')).toBeTruthy();
    expect(field.closest('.selection-toolbar')).toHaveClass('is-docked');
    expect(document.querySelector('.note-dock')!.nextElementSibling).toHaveClass('reader-docs');
  });

  it('steps through the marks of one kind, and says where one is', async () => {
    open();
    await click(bar().getByRole('button', { name: 'Highlight' }));
    const before = mine().length;
    await select(); await added(before + 1);
    await select(1); await added(before + 2);
    await key('Escape');
    // The two just made are plain highlights, the kind of new marks (Run 4 W6).
    fireEvent.change(bar().getByLabelText('Which marks to go through'), { target: { value: 'highlight' } });
    const total = core.getSnapshot().annotations.filter((a) => a.workId === 'w-lattice' && a.category === 'highlight' && !a.own).length;
    expect(total).toBeGreaterThan(1);
    await key('.');
    const at = () => Number(/(\d+) of (\d+)/.exec(document.querySelector('.mark-toolbar')!.textContent!)![1]);
    const one = at();
    await key('.');
    expect(at()).toBe((one % total) + 1);
    await key(',');
    expect(at()).toBe(one);
  });
});

describe('each tool button means one thing (Run 4 W6, REQ-RDR-11)', () => {
  const pressed = (name: string) => bar().getByRole('button', { name }).getAttribute('aria-pressed');
  const banner = () => screen.getByTestId('tool-banner');

  it('with words selected it marks them and leaves the tool as it was; without, it turns on and says so; again, off', async () => {
    open();
    const before = mine().length;
    await select();
    await click(bar().getByRole('button', { name: 'Highlight' }));
    expect(await added(before + 1)).toMatchObject({ category: 'highlight' });
    expect(pressed('Highlight')).toBe('false');
    expect(pressed('Select')).toBe('true');
    expect(banner()).not.toBeVisible();
    expect(screen.getByText(/^Highlighted\. Only you see it\.$/)).toBeTruthy();
    // Nothing selected: the highlighter is on, in words and in the cursor's place.
    await click(bar().getByRole('button', { name: 'Highlight' }));
    expect(pressed('Highlight')).toBe('true');
    expect(banner()).toBeVisible();
    expect(banner()).toHaveTextContent('Highlighter on — Select words to highlight them. Esc, or Highlight again, to stop.');
    expect(document.querySelector('.doc-scroll')).toHaveClass('is-marking', 'with-highlight');
    // On, with words selected: marked, and still on.
    await select(1);
    expect(await added(before + 2)).toMatchObject({ category: 'highlight' });
    expect(pressed('Highlight')).toBe('true');
    // Visibly on, a click puts it down.
    await click(bar().getByRole('button', { name: 'Highlight' }));
    expect(pressed('Select')).toBe('true');
    expect(banner()).not.toBeVisible();
    expect(document.querySelector('.doc-scroll')).not.toHaveClass('is-marking');
  });

  it('names the action and the kind; underline and note say theirs', async () => {
    open();
    fireEvent.change(bar().getByLabelText('Kind of new marks'), { target: { value: 'claim' } });
    const before = mine().length;
    await select();
    await click(bar().getByRole('button', { name: 'Underline' }));
    expect(await added(before + 1)).toMatchObject({ category: 'claim', underline: true });
    expect(screen.getByText('Underlined (Claim). Only you see it.')).toBeTruthy();
    await click(bar().getByRole('button', { name: 'Underline' }));
    expect(banner()).toHaveTextContent('Underline on — Select words to underline them as Claim.');
    expect(document.querySelector('.doc-scroll')).toHaveClass('with-underline');
    await key('Escape');
    expect(banner()).not.toBeVisible();
    expect(markSaid({ category: 'evidence' }, false, false)).toBe('Highlighted (Evidence).');
    expect(markSaid({ category: 'highlight' }, false, true)).toBe('Underlined.');
    expect(markSaid({ category: 'note' }, true, false)).toBe('Note saved.');
    expect(markSaid({ category: 'note', own: { id: 'k1', name: 'Method', colour: '#336699', sign: 'M' } }, false, false)).toBe('Highlighted (Method).');
  });

  it('after one mark back to Select, when the reader asks for that; the choice is kept', async () => {
    open();
    const before = mine().length;
    await click(bar().getByRole('button', { name: 'Highlight' }));
    await click(screen.getByRole('checkbox', { name: 'Back to Select after each mark' }));
    await select();
    expect(await added(before + 1)).toMatchObject({ category: 'highlight' });
    await waitFor(() => expect(pressed('Select')).toBe('true'));
    expect(banner()).not.toBeVisible();
    expect(localStorage.getItem('researchbase.reader.oneMark')).toBe('1');
    await select(1);
    expect(mine()).toHaveLength(before + 1);
  });

  it('every tool is a button with its state for a screen reader, and the banner is a status', async () => {
    open();
    for (const name of ['Select', 'Highlight', 'Underline', 'Note']) expect(bar().getByRole('button', { name })).toHaveAttribute('aria-pressed');
    await key('n');
    expect(banner()).toHaveAttribute('role', 'status');
    expect(banner()).toHaveTextContent('Note on — Select words to write a note on them.');
  });
});

describe('the field for a note stands beside the passage (Run 4 W6)', () => {
  const view = { width: 1440, height: 900, from: 60 };
  const at = { left: 300, right: 700, top: 400, bottom: 420 };
  const size = { width: 230, height: 80 };
  it('right of the page where there is room, else left of it, else over the panel beside the paper', () => {
    expect(besideText(at, size, { left: 250, right: 900, top: 0, bottom: 900 }, null, view)).toEqual({ left: 908, top: 396 });
    expect(besideText(at, size, { left: 400, right: 1300, top: 0, bottom: 900 }, null, view)).toEqual({ left: 162, top: 396 });
    // At 250 % the page is wider than the window: neither side has room, the panel has.
    expect(besideText(at, size, { left: 70, right: 2500, top: 0, bottom: 900 }, { left: 1110, right: 1440, top: 0, bottom: 900 }, view)).toEqual({ left: 1118, top: 396 });
  });
  it('nowhere beside it when the page fills the window and no panel is open: the caller puts it under the passage', () => {
    expect(besideText(at, size, { left: 70, right: 1430, top: 0, bottom: 900 }, null, view)).toBeNull();
    expect(besideText(at, size, { left: 70, right: 1430, top: 0, bottom: 900 }, { left: 1300, right: 1440, top: 0, bottom: 900 }, view)).toBeNull();
  });
  it('kept inside the window from top to bottom', () => {
    expect(besideText({ ...at, top: 880, bottom: 895 }, size, { left: 250, right: 900, top: 0, bottom: 900 }, null, view)!.top).toBe(812);
    expect(besideText({ ...at, top: 2, bottom: 12 }, size, { left: 250, right: 900, top: 0, bottom: 900 }, null, view)!.top).toBe(8);
  });
});

describe('the colours of marks (Run 4 W6)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const block = (selector: string) => css.slice(css.indexOf(`${selector} {`), css.indexOf('}', css.indexOf(`${selector} {`)));
  const fills = (b: string) => Object.fromEntries([...b.matchAll(/--hl-(\w+): rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/g)].map((m) => [m[1], { hex: `#${[m[2], m[3], m[4]].map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`, alpha: Number(m[5]) }]));
  const hue = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (!d) return { h: 0, s: 0 };
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: (h * 60 + 360) % 360, s: d / max };
  };
  for (const [theme, selector, page] of [['light', ':root', '#ffffff'], ['dark', ":root[data-theme='dark']", '#1f2226']] as const) {
    it(`in the ${theme} theme every kind has a fill that stands out from the page by 1.3:1 and is not a selection's blue`, () => {
      const f = fills(block(selector));
      expect(Object.keys(f).sort()).toEqual([...KINDS].sort());
      for (const k of KINDS) {
        expect(fillContrast(f[k]!.hex, f[k]!.alpha, page), `${theme} ${k}`).toBeGreaterThanOrEqual(1.3);
        const { h, s } = hue(f[k]!.hex);
        // A selection is blue, hue 200° to 245°: a coloured kind keeps 40° away from it; grey has no hue to confuse.
        const away = h >= 200 && h <= 245 ? 0 : Math.min(...[200, 245].map((e) => Math.min(Math.abs(h - e), 360 - Math.abs(h - e))));
        if (s > 0.2) expect(away, `${theme} ${k} hue ${Math.round(h)}`).toBeGreaterThanOrEqual(40);
      }
    });
  }
  it('the banner of a tool in hand is gone when no tool is: its own display does not override `hidden`', () => {
    expect(fs.readFileSync(path.join(__dirname, 'reader.css'), 'utf8')).toContain('.tool-banner[hidden] { display: none; }');
  });
  it('a plain highlight is drawn without a line under it, on text and on a PDF page', () => {
    expect(block('mark.hl-highlight')).not.toContain('box-shadow');
    const pdf = fs.readFileSync(path.join(__dirname, 'pdf', 'pdf.css'), 'utf8');
    expect(pdf).toMatch(/\.pdf-mark\.hl-highlight \{ background: var\(--hl-highlight\); \}/);
    expect(pdf).not.toMatch(/kind-find \{ background: rgba\(255, 200/);
  });
});

describe('the card of a mark (U-25)', () => {
  /** A fresh mark, and its card opened with the keyboard. */
  const carded = async () => {
    open();
    const before = mine().length;
    await select();
    await key('h');
    const a = await added(before + 1);
    await key('e');
    return () => core.getSnapshot().annotations.find((x) => x.id === a.id);
  };

  it('changes kind, colour, drawing and note in place', async () => {
    const now = await carded();
    await click(card().getByRole('radio', { name: 'Evidence' }));
    expect(now()).toMatchObject({ category: 'evidence' });
    await click(card().getByRole('button', { name: 'Colour blue' }));
    expect(now()).toMatchObject({ colour: '#2ea8e5' });
    await click(card().getByRole('button', { name: 'Colour of its kind' }));
    expect(now()!.colour).toBeUndefined();
    await click(card().getByRole('button', { name: 'Underline' }));
    expect(now()).toMatchObject({ underline: true });
    const note = card().getByRole('textbox', { name: 'Note' });
    fireEvent.change(note, { target: { value: 'Of sand.' } });
    // Closed by Escape without leaving the field: the words are kept all the same.
    await key('Escape');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'This mark' })).toBeNull());
    await waitFor(() => expect(now()).toMatchObject({ body: 'Of sand.' }));
  });

  it('deletes, and brings back with the button or Ctrl+Z', async () => {
    const now = await carded();
    for (const back of [() => click(bar().getByRole('button', { name: /^Undo: deleting the/ })), () => key('z', { ctrlKey: true })]) {
      if (!screen.queryByRole('dialog', { name: 'This mark' })) { await key('.'); for (let i = 0; i < 20 && !screen.queryByRole('dialog', { name: 'This mark' }); i++) await key('e'); }
      const id = now()!.id;
      const shown = card();
      // The present mark may be another one after the steps: what is deleted is what comes back.
      const all = mine().map((a) => a.id).sort();
      await click(shown.getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(mine()).toHaveLength(all.length - 1));
      expect(screen.getByText(/^Deleted: the .* on page \d+\. Undo \(Ctrl\+Z\) brings it back\.$/)).toBeTruthy();
      await back();
      await waitFor(() => expect(mine().map((a) => a.id).sort()).toEqual(all));
      expect(now()!.id).toBe(id);
    }
  });

  it('an own kind is named everywhere, and stays with its mark when it is taken from the list', async () => {
    await core.updateSettings({ markKinds: [{ id: 'k-def', name: 'Definition', colour: '#123456', sign: 'D' }] });
    open();
    const before = mine().length;
    await select();
    expect(within(screen.getByRole('toolbar', { name: 'Selection actions' })).getByRole('button', { name: 'Highlight as Definition' })).toBeTruthy();
    await click(screen.getByRole('button', { name: 'Highlight as Definition' }));
    const a = await added(before + 1);
    expect(a.own).toMatchObject({ name: 'Definition' });
    await act(async () => { await core.updateSettings({ markKinds: [] }); });
    await click(screen.getByRole('tab', { name: /^Notes/ }));
    expect(screen.getAllByText('Definition').length).toBeGreaterThan(0);
    await key('e');
    expect(card().getByRole('radio', { name: 'Definition' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('the right mouse button (U-13)', () => {
  const menu = (name: string) => within(screen.getByRole('menu', { name }));

  it('on a selection: every kind, underline, note, nugget, copy', async () => {
    open();
    const before = mine().length;
    await select();
    fireEvent.contextMenu(document.querySelector('.doc-scroll [id^="piece-"]')!, { clientX: 200, clientY: 200 });
    for (const name of ['Claim', /Underline/, /Add a note/, 'Keep as a nugget', 'Copy with citation']) expect(menu('On the selection').getByRole('menuitem', { name })).toBeTruthy();
    await click(menu('On the selection').getByRole('menuitem', { name: 'Research question' }));
    expect(await added(before + 1)).toMatchObject({ category: 'question' });
  });

  it('on a mark: change, copy, show, delete; on bare text nothing of ours', async () => {
    open();
    const before = mine().length;
    await select();
    await key('h');
    const a = await added(before + 1);
    const el = await waitFor(() => { const e = [...document.querySelectorAll<HTMLElement>('[data-mark-ids]')].find((x) => x.dataset.markIds!.split(' ').includes(a.id)); if (!e) throw new Error('not drawn'); return e; });
    fireEvent.contextMenu(el, { clientX: 210, clientY: 210 });
    for (const name of [/Colour, note and more/, 'Evidence', /Underline instead/, 'Copy with citation', 'Show in Notes', 'Delete']) expect(menu('On the mark').getByRole('menuitem', { name })).toBeTruthy();
    await click(menu('On the mark').getByRole('menuitem', { name: 'Evidence' }));
    expect(core.getSnapshot().annotations.find((x) => x.id === a.id)).toMatchObject({ category: 'evidence' });
    const bare = [...document.querySelectorAll<HTMLElement>('[id^="piece-"]')].find((p) => !p.querySelector('mark'))!;
    expect(fireEvent.contextMenu(bare, { clientX: 5, clientY: 5 })).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

it('a sign is black or white, whichever is read more easily', () => {
  expect(['#ffffff', '#f2c744', '#000000', '#123456'].map(inkOn)).toEqual(['#000', '#000', '#fff', '#fff']);
});

describe('undo and redo of marks, and the eraser (Run 5 M2, REQ-RDR-12, REQ-RDR-13)', () => {
  const drawn = (id: string) => [...document.querySelectorAll<HTMLElement>('[data-mark-ids]')].find((x) => x.dataset.markIds!.split(' ').includes(id));
  const highlightOne = async (nth = 0) => { const before = mine().length; await select(nth); await click(within(screen.getByRole('toolbar', { name: 'Selection actions' })).getAllByRole('button', { name: /^Highlight/ })[0]!); return added(before + 1); };

  it('names the next step on its button, undoes and redoes with the buttons and every key, and says nothing is left', async () => {
    open();
    expect(bar().getByRole('button', { name: 'Undo: nothing to undo in this paper' })).toBeDisabled();
    expect(bar().getByRole('button', { name: 'Redo: nothing to redo in this paper' })).toBeDisabled();
    const a = await highlightOne();
    const n = mine().length;
    await click(bar().getByRole('button', { name: `Undo: highlight on page ${a.anchor.page}` }));
    await waitFor(() => expect(mine()).toHaveLength(n - 1));
    expect(screen.getByText(`Undone: highlight on page ${a.anchor.page}.`)).toBeTruthy();
    await click(bar().getByRole('button', { name: `Redo: highlight on page ${a.anchor.page}` }));
    await waitFor(() => expect(mine().map((m) => m.id)).toContain(a.id));
    for (const [undo, redo] of [[{ ctrlKey: true }, { key: 'y', ctrlKey: true }], [{ metaKey: true }, { key: 'z', metaKey: true, shiftKey: true }], [{ ctrlKey: true }, { key: 'Z', ctrlKey: true, shiftKey: true }]] as const) {
      await key('z', undo);
      await waitFor(() => expect(mine()).toHaveLength(n - 1));
      await key(redo.key, redo);
      await waitFor(() => expect(mine()).toHaveLength(n));
    }
    await key('z', { ctrlKey: true });
    await waitFor(() => expect(mine()).toHaveLength(n - 1));
    await key('z', { ctrlKey: true });
    expect(await screen.findByText('Nothing to undo in this paper.')).toBeTruthy();
  });

  it('a change of kind is one step, and Ctrl+Z in a field is the field’s own undo', async () => {
    open();
    const a = await highlightOne();
    await act(async () => { fireEvent.contextMenu(drawn(a.id)!, { clientX: 10, clientY: 10 }); });
    await click(screen.getByRole('menuitem', { name: /Claim/ }));
    await waitFor(() => expect(mine().find((m) => m.id === a.id)).toMatchObject({ category: 'claim' }));
    expect(bar().getByRole('button', { name: /^Undo: changing the kind of the highlight on page/ })).toBeTruthy();
    // In a field the key is left to it: nothing of the paper changes.
    await click(screen.getByRole('button', { name: /Find in paper/ }));
    const field = screen.getByRole('textbox', { name: 'Find in paper' });
    await act(async () => { fireEvent.keyDown(field, { key: 'z', ctrlKey: true }); });
    expect(mine().find((m) => m.id === a.id)).toMatchObject({ category: 'claim' });
    await act(async () => { fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true }); });
    await waitFor(() => expect(mine().find((m) => m.id === a.id)).toMatchObject({ category: 'highlight' }));
  });

  it('the eraser: X takes it, a pointer names the mark, a click erases it, Ctrl+Z brings it back, Escape puts it down', async () => {
    open();
    const a = await highlightOne();
    const b = await highlightOne(1);
    await key('x');
    expect(bar().getByRole('button', { name: 'Eraser' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('tool-banner')).toHaveTextContent('Eraser on');
    await act(async () => { fireEvent.pointerMove(drawn(a.id)!, { clientX: 5, clientY: 5 }); });
    expect(screen.getByText(`Click to erase the highlight on page ${a.anchor.page}.`)).toBeTruthy();
    // A stroke across two marks is one step.
    await act(async () => { fireEvent.pointerDown(drawn(a.id)!, { button: 0, clientX: 5, clientY: 5 }); });
    await act(async () => { fireEvent.pointerMove(drawn(b.id)!, { clientX: 6, clientY: 60 }); });
    await act(async () => { fireEvent.pointerUp(drawn(b.id)!, { button: 0 }); });
    await waitFor(() => expect(mine().map((m) => m.id)).not.toContain(b.id));
    expect(mine().map((m) => m.id)).not.toContain(a.id);
    expect(screen.getByText(/^Erased: 2 marks\./)).toBeTruthy();
    // The card does not open under the eraser.
    expect(screen.queryByRole('dialog', { name: 'This mark' })).toBeNull();
    await key('z', { ctrlKey: true });
    await waitFor(() => expect(mine().map((m) => m.id)).toEqual(expect.arrayContaining([a.id, b.id])));
    await key('Escape');
    expect(bar().getByRole('button', { name: 'Select' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('the eraser leaves marks of others, and says so', async () => {
    open();
    // A question by another member of the group, in the demonstration's paper.
    const theirs = await waitFor(() => { const el = drawn('an-shared-1'); if (!el) throw new Error('not drawn'); return el; });
    await key('x');
    await act(async () => { fireEvent.pointerMove(theirs, { clientX: 5, clientY: 5 }); });
    expect(screen.getByText(/’s mark: only they can remove it\.$/)).toBeTruthy();
    await act(async () => { fireEvent.pointerDown(theirs, { button: 0 }); });
    await act(async () => { fireEvent.pointerUp(theirs, { button: 0 }); });
    expect(await screen.findByText('One mark of another member stays: only they can remove it.')).toBeTruthy();
    expect(core.getSnapshot().annotations.map((m) => m.id)).toContain('an-shared-1');
  });

  it('Delete removes the present mark; the last tool that makes marks is in hand again, the eraser is not', async () => {
    const first = open();
    const a = await highlightOne();
    await key('Delete');
    await waitFor(() => expect(mine().map((m) => m.id)).not.toContain(a.id));
    await click(bar().getByRole('button', { name: 'Underline' }));
    first.unmount();
    const second = open();
    expect(bar().getByRole('button', { name: 'Underline' })).toHaveAttribute('aria-pressed', 'true');
    await key('x');
    second.unmount();
    open();
    expect(bar().getByRole('button', { name: 'Select' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('a deleted mark is listed among the paper’s deleted marks and brought back from there; one taken back by Undo is not listed (A-5)', async () => {
    open();
    // One deleted with Delete, the present mark right after it is made; another made and taken back by Undo.
    const kept = await highlightOne();
    await key('Delete');
    await waitFor(() => expect(mine().map((m) => m.id)).not.toContain(kept.id));
    const taken = await highlightOne(1);
    await key('z', { ctrlKey: true });
    await waitFor(() => expect(mine().map((m) => m.id)).not.toContain(taken.id));
    await click(screen.getByRole('tab', { name: /^Notes/ }));
    await click(screen.getByText('Deleted marks', { selector: 'summary' }));
    const list = await screen.findByRole('list', { name: 'Deleted marks' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    // Each button is named by its mark (review R5-2-09).
    await click(within(list).getByRole('button', { name: `Bring back “${quoteOf(kept)!.slice(0, 80)}”, page ${kept.anchor.page}` }));
    await waitFor(() => expect(mine().map((m) => m.id)).toContain(kept.id));
    expect(await screen.findByText(`Brought back: the highlight on page ${kept.anchor.page}. Undo (Ctrl+Z) deletes it again.`)).toBeTruthy();
    expect(await screen.findByText('No deleted marks in this paper.')).toBeTruthy();
    // Bringing back is a step of the history (review R5-2-05): undone, the mark is deleted again; redone, it is back.
    await key('z', { ctrlKey: true });
    await waitFor(() => expect(mine().map((m) => m.id)).not.toContain(kept.id));
    // The list, still open, shows it again at once (review R5-2-09).
    expect(within(await screen.findByRole('list', { name: 'Deleted marks' })).getAllByRole('listitem')).toHaveLength(1);
    await key('y', { ctrlKey: true });
    await waitFor(() => expect(mine().map((m) => m.id)).toContain(kept.id));
  });

  it('bringing back one’s own mark that was shared is no step of the history, and says nothing of Undo (review R5-2b-02)', async () => {
    open();
    const shared = await highlightOne();
    await key('Delete');
    await waitFor(() => expect(mine().map((m) => m.id)).not.toContain(shared.id));
    // The core lists one's own deleted marks whatever their audience: this one was shared with a project.
    const removed = (core as unknown as { removedMarks: Map<string, Annotation> }).removedMarks;
    removed.set(shared.id, { ...removed.get(shared.id)!, audience: { kind: 'project', projectId: 'p-cache' } });
    resetHistories();
    await click(screen.getByRole('tab', { name: /^Notes/ }));
    await click(screen.getByText('Deleted marks', { selector: 'summary' }));
    const list = await screen.findByRole('list', { name: 'Deleted marks' });
    await click(within(list).getByRole('button', { name: /^Bring back/ }));
    expect(await screen.findByText(`Brought back: the highlight on page ${shared.anchor.page}.`)).toBeTruthy();
    await waitFor(() => expect(mine().map((m) => m.id)).toContain(shared.id));
    await key('z', { ctrlKey: true });
    expect(await screen.findByText('Nothing to undo in this paper.')).toBeTruthy();
    expect(mine().map((m) => m.id)).toContain(shared.id);
  });
});
