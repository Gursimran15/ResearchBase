import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CoreSnapshot } from '@researchbase/domain/client';
import { SimulatedCore } from '../../demo/simulatedCore';
import { buildInitialState } from '../../demo/seed';
import { renderLib } from '../dialogs/testHarness';
import { LibraryScreen, treeCounts } from './Library';

/** The demonstration library plus 1,000 synthetic papers, enough for the windowed table (review M2-03). */
function largeCore(n = 1000) {
  const s = buildInitialState();
  const d = s.devices[s.active]!;
  const base = d.personal.works[0]!;
  for (let i = 0; i < n; i++) {
    const id = `w-large-${String(i).padStart(4, '0')}`;
    d.personal.works.push({ ...base, id, title: `Large library paper ${String(i).padStart(4, '0')}`, citationKey: `large${i}`, keyAliases: [], tags: [], doi: undefined });
  }
  return new SimulatedCore({ state: s });
}

const grid = () => screen.getByRole('grid', { name: 'Papers' });
const renderedRows = () => within(grid()).getAllByRole('row').filter((r) => r.hasAttribute('data-id'));

describe('Library with a windowed table (review M2-03)', () => {
  it('renders a window of rows, and exactly one rendered row is the tab stop', () => {
    renderLib(<LibraryScreen params={{}} />, largeCore());
    const rows = renderedRows();
    expect(rows.length).toBeLessThan(200);
    expect(rows.filter((r) => r.tabIndex === 0)).toHaveLength(1);
    // The grid announces all rows, not only the rendered ones.
    expect(Number(grid().getAttribute('aria-rowcount'))).toBeGreaterThan(1000);
  });

  it('keeps the focused row rendered and focused when the table scrolls away, and ArrowDown continues from it', () => {
    renderLib(<LibraryScreen params={{}} />, largeCore());
    const first = renderedRows()[0]!;
    act(() => first.focus());
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    const second = document.activeElement as HTMLElement;
    expect(second.dataset.id).toBe(renderedRows()[1]!.dataset.id);
    // Scroll far away, as with the mouse wheel.
    const wrap = grid().closest('.table-wrap') as HTMLElement;
    Object.defineProperty(wrap, 'clientHeight', { value: 600, configurable: true });
    wrap.scrollTop = 20_000;
    fireEvent.scroll(wrap);
    expect(document.activeElement).toBe(second);
    expect(renderedRows().map((r) => r.dataset.id)).toContain(second.dataset.id);
    fireEvent.keyDown(second, { key: 'ArrowDown' });
    const third = document.activeElement as HTMLElement;
    expect(third.getAttribute('aria-rowindex')).toBe(String(Number(second.getAttribute('aria-rowindex')) + 1));
  });

  it('moves by page and to the ends with PageDown, PageUp, End and Home', () => {
    renderLib(<LibraryScreen params={{}} />, largeCore());
    const first = renderedRows()[0]!;
    act(() => first.focus());
    const total = Number(grid().getAttribute('aria-rowcount')) - 1;
    const index = () => Number((document.activeElement as HTMLElement).getAttribute('aria-rowindex'));
    fireEvent.keyDown(first, { key: 'End' });
    expect(index()).toBe(total + 1);
    fireEvent.keyDown(document.activeElement!, { key: 'PageUp' });
    expect(index()).toBeLessThan(total + 1);
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(index()).toBe(2);
    fireEvent.keyDown(document.activeElement!, { key: 'PageDown' });
    expect(index()).toBeGreaterThan(2);
  });

  it('Tab from the search box reaches a row; Enter on a header sorts instead of opening a paper', () => {
    renderLib(<LibraryScreen params={{}} />, largeCore());
    const stops = [...document.querySelectorAll<HTMLElement>('tr[data-id]')].filter((r) => r.tabIndex === 0);
    expect(stops).toHaveLength(1);
    const header = within(grid()).getAllByRole('columnheader').map((h) => h.querySelector('button')).find(Boolean)!;
    const before = renderedRows()[0]!.dataset.id;
    act(() => renderedRows()[0]!.focus());
    act(() => header.focus());
    // The table's handler leaves Enter and Space on a header alone (review M3-04): not prevented, so the browser
    // clicks the button; the handler before the fix opened the focused paper and prevented the key.
    expect(fireEvent.keyDown(header, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(header, { key: ' ' })).toBe(true);
    expect(document.activeElement).toBe(header);
    expect(renderedRows()[0]!.dataset.id).toBe(before);
    expect(renderedRows().filter((r) => r.getAttribute('aria-selected') === 'true')).toHaveLength(0);
    // That click sorts.
    const th = header.closest('th')!;
    const sortBefore = th.getAttribute('aria-sort');
    fireEvent.click(header);
    expect(th.getAttribute('aria-sort')).not.toBe(sortBefore);
  });

  it('keeps exactly one tab stop after a scroll, on the first rendered row or on the focused row (review M3-04)', () => {
    renderLib(<LibraryScreen params={{}} />, largeCore());
    const wrap = grid().closest('.table-wrap') as HTMLElement;
    Object.defineProperty(wrap, 'clientHeight', { value: 600, configurable: true });
    const stops = () => renderedRows().filter((r) => r.tabIndex === 0);
    // No row focused yet: the first rendered row of the new window.
    wrap.scrollTop = 20_000;
    fireEvent.scroll(wrap);
    expect(stops()).toHaveLength(1);
    expect(Number(stops()[0]!.getAttribute('aria-rowindex'))).toBeGreaterThan(100);
    // A row focused, then scrolled away from: the tab stop stays on it.
    const focused = stops()[0]!;
    act(() => focused.focus());
    fireEvent.keyDown(focused, { key: 'ArrowDown' });
    const id = (document.activeElement as HTMLElement).dataset.id;
    wrap.scrollTop = 0;
    fireEvent.scroll(wrap);
    expect(stops().map((r) => r.dataset.id)).toEqual([id]);
  });

  it('selects the range from the anchor with Shift and End, PageUp or Home (review M3-06)', () => {
    renderLib(<LibraryScreen params={{}} />, largeCore());
    const first = renderedRows()[0]!;
    fireEvent.click(first);
    act(() => first.focus());
    const total = Number(grid().getAttribute('aria-rowcount')) - 1;
    const selectedCount = () => Number(/(\d[\d,]*) selected/.exec(document.body.textContent ?? '')?.[1]?.replace(/,/g, '') ?? 0);
    fireEvent.keyDown(first, { key: 'End', shiftKey: true });
    expect(selectedCount()).toBe(total);
    fireEvent.keyDown(document.activeElement!, { key: 'PageUp', shiftKey: true });
    const afterPageUp = selectedCount();
    expect(afterPageUp).toBeLessThan(total);
    expect(afterPageUp).toBeGreaterThan(1);
    fireEvent.keyDown(document.activeElement!, { key: 'Home', shiftKey: true });
    expect(selectedCount()).toBe(1);
  });
});

describe('Library full-text search on a large library (review M3-02)', () => {
  /** Every large paper is a hit; snippets are recorded per request. */
  class SearchCore extends SimulatedCore {
    asked: string[][] = [];
    /** While set, snippet answers wait for it. */
    hold: Promise<void> | null = null;
    private view: CoreSnapshot | null = null;
    private base: CoreSnapshot | null = null;
    override getSnapshot(): CoreSnapshot {
      const s = super.getSnapshot();
      if (s !== this.base || !this.view) { this.base = s; this.view = { ...s, capabilities: { ...(s.capabilities ?? {}), search: true } as CoreSnapshot['capabilities'] }; }
      return this.view;
    }
    override async searchText(): Promise<string[]> {
      return this.getSnapshot().works.map((w) => w.work.id).filter((id) => id.startsWith('w-large-'));
    }
    override async searchSnippets(_q: string, ids: readonly string[]): Promise<{ workId: string; snippet: string }[]> {
      this.asked.push([...ids]);
      if (this.hold) await this.hold;
      return ids.map((id) => ({ workId: id, snippet: `in the body: \uE000glimmer\uE001 ${id}` }));
    }
  }

  it('asks for the snippets of the rendered rows only, once, and again after a scroll for the new rows', async () => {
    const s = buildInitialState();
    const d = s.devices[s.active]!;
    const base = d.personal.works[0]!;
    for (let i = 0; i < 1000; i++) d.personal.works.push({ ...base, id: `w-large-${String(i).padStart(4, '0')}`, title: `Large library paper ${String(i).padStart(4, '0')}`, citationKey: `large${i}`, keyAliases: [], tags: [], doi: undefined });
    const core = new SearchCore({ state: s });
    renderLib(<LibraryScreen params={{}} />, core);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search library' }), { target: { value: 'glimmer' } });
    await waitFor(() => expect(core.asked).toHaveLength(1), { timeout: 5000 });
    const rendered = renderedRows().map((r) => r.dataset.id!);
    expect(rendered.length).toBeLessThan(200);
    expect(new Set(core.asked[0])).toEqual(new Set(rendered));
    await waitFor(() => expect(within(grid()).getAllByText('glimmer').length).toBe(rendered.length));
    // Scrolled: only the rows not asked for before.
    const wrap = grid().closest('.table-wrap') as HTMLElement;
    Object.defineProperty(wrap, 'clientHeight', { value: 600, configurable: true });
    wrap.scrollTop = 20_000;
    fireEvent.scroll(wrap);
    await waitFor(() => expect(core.asked).toHaveLength(2), { timeout: 5000 });
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(core.asked).toHaveLength(2);
    expect(core.asked[1]!.some((id) => core.asked[0]!.includes(id))).toBe(false);
    expect(core.asked[1]!.length).toBeLessThanOrEqual(60);
    expect(renderedRows().every((r) => within(r).queryByText('glimmer'))).toBe(true);
  });

  /** The demonstration library plus n papers that are all hits. */
  function searchCore(n: number) {
    const s = buildInitialState();
    const d = s.devices[s.active]!;
    const base = d.personal.works[0]!;
    for (let i = 0; i < n; i++) d.personal.works.push({ ...base, id: `w-large-${String(i).padStart(4, '0')}`, title: `Large library paper ${String(i).padStart(4, '0')}`, citationKey: `large${i}`, keyAliases: [], tags: [], doi: undefined });
    return new SearchCore({ state: s });
  }

  it('asks only for the rows in view when 200 hits render without windowing (review M4-01)', async () => {
    const core = searchCore(200);
    renderLib(<LibraryScreen params={{}} />, core);
    const wrap = grid().closest('.table-wrap') as HTMLElement;
    Object.defineProperty(wrap, 'clientHeight', { value: 600, configurable: true });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search library' }), { target: { value: 'glimmer' } });
    await waitFor(() => expect(core.asked).toHaveLength(1), { timeout: 5000 });
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    const rows = renderedRows().map((r) => r.dataset.id!);
    // Not windowed: every row is in the document, but only those in view (600 px of 33 px rows, plus 20) are asked for.
    expect(rows.filter((id) => id.startsWith('w-large-'))).toHaveLength(200);
    expect(core.asked).toHaveLength(1);
    const inView = new Set(rows.slice(0, Math.ceil(600 / 33) + 20));
    expect(core.asked[0]!.length).toBeGreaterThan(0);
    expect(core.asked[0]!.length).toBeLessThanOrEqual(inView.size);
    expect(core.asked[0]!.every((id) => inView.has(id))).toBe(true);
  });

  it('finds the rows in view from their positions when rows differ in height, also at the end of 200 hits (review M5-08)', async () => {
    const core = searchCore(200);
    renderLib(<LibraryScreen params={{}} />, core);
    // A laid-out table: rows of 33 and 90 px alternate (wrapped titles), so the average is far from the first row's.
    const heightOf = (k: number) => (k % 2 ? 90 : 33);
    const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 800, width: 800, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const orig = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('table-wrap')) return rect(0, 600);
      const wrap = this.closest<HTMLElement>('.table-wrap');
      if (wrap && this.matches('tbody tr[data-id]')) {
        const k = [...wrap.querySelectorAll('tbody tr[data-id]')].indexOf(this);
        let top = 0;
        for (let j = 0; j < k; j++) top += heightOf(j);
        return rect(top - wrap.scrollTop, heightOf(k));
      }
      return orig.call(this);
    });
    try {
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search library' }), { target: { value: 'glimmer' } });
      await waitFor(() => expect(core.asked.length).toBeGreaterThan(0), { timeout: 5000 });
      const wrap = grid().closest('.table-wrap') as HTMLElement;
      Object.defineProperty(wrap, 'clientHeight', { value: 600, configurable: true });
      const rows = renderedRows().map((r) => r.dataset.id!);
      expect(rows).toHaveLength(200);
      let total = 0;
      for (let k = 0; k < rows.length; k++) total += heightOf(k);
      wrap.scrollTop = total - 600;
      fireEvent.scroll(wrap);
      // The last row is in view at the end and is asked for; estimated from 33 px rows, no row there would be.
      await waitFor(() => expect(core.asked.flat()).toContain(rows.at(-1)), { timeout: 4000 });
      expect(core.asked.at(-1)!.every((id) => rows.indexOf(id) >= rows.length - 30)).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('keeps the snippets on screen when the library changes under the same query, and refreshes them (review M4-06)', async () => {
    const core = searchCore(50);
    renderLib(<LibraryScreen params={{}} />, core);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search library' }), { target: { value: 'glimmer' } });
    await waitFor(() => expect(within(grid()).getAllByText('glimmer').length).toBeGreaterThan(0), { timeout: 5000 });
    const shown = within(grid()).getAllByText('glimmer').length;
    const before = core.asked.length;
    let release!: () => void;
    core.hold = new Promise<void>((r) => { release = r; });
    await act(async () => { await core.setReadingStatus(['w-large-0001'], 'read'); });
    // The new result has arrived and its snippets are asked for, but not yet answered: the old ones stay on screen.
    await waitFor(() => expect(core.asked.length).toBe(before + 1), { timeout: 5000 });
    expect(within(grid()).getAllByText('glimmer')).toHaveLength(shown);
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 50)); });
    expect(within(grid()).getAllByText('glimmer')).toHaveLength(shown);
  });
});

describe('treeCounts (review M2-04)', () => {
  it('counts papers per project and per folder, including subfolders, each paper once', () => {
    const w = (id: string, projectIds: string[], collectionIds: string[]) => ({ work: { id }, projectIds, collectionIds }) as never;
    const c = (id: string, projectId: string, parentId: string | null) => ({ id, projectId, parentId, name: id, restrictedTo: null });
    const counts = treeCounts({
      works: [w('a', ['p'], ['c1']), w('b', ['p'], ['c2', 'c1']), w('c', ['p', 'q'], []), w('d', ['q'], ['c3'])],
      collections: [c('c1', 'p', null), c('c2', 'p', 'c1'), c('c3', 'q', null), c('loop1', 'p', 'loop2'), c('loop2', 'p', 'loop1')],
    });
    expect(Object.fromEntries(counts.projects)).toEqual({ p: 3, q: 2 });
    expect(Object.fromEntries(counts.folders)).toEqual({ c1: 2, c2: 1, c3: 1 });
  });
});
