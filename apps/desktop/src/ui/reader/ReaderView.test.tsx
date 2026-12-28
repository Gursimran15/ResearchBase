import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from '../dialogs/testHarness';
import { ReaderView } from './ReaderView';
import { findAll, locateInPiece, renderMarked } from './highlight';
import { DOCUMENTS } from '../../demo/fixtures/papers';
import { render } from '@testing-library/react';
import type { AiPrivacyMode } from '@researchbase/domain/types';

// A 1440 px window, where guided reading shows the outline; layout tests set their own width.
const setWidth = (w: number) => Object.defineProperty(window, 'innerWidth', { configurable: true, value: w });
beforeEach(() => {
  localStorage.clear();
  setWidth(1440);
});

function openLattice(core = new SimulatedCore({ persist: false })) {
  return renderLib(<ReaderView tabKey="t1" workId="w-lattice" />, core);
}

function piece(id: string): HTMLElement {
  const el = document.getElementById(`piece-${id}`);
  if (!el) throw new Error(`piece ${id} not rendered`);
  return el;
}

const aiMarks = (id: string) => piece(id).querySelectorAll('mark.hl.is-ai').length;

/** Select text inside a paragraph and release the mouse, as a reader would. */
async function selectText(p: HTMLElement, needle: string) {
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const i = node.textContent!.indexOf(needle);
    if (i >= 0) {
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + needle.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      fireEvent.mouseUp(p);
      await act(async () => new Promise((r) => setTimeout(r, 5)));
      return;
    }
  }
  throw new Error(`text not found: ${needle}`);
}

describe('reader layout (walkthrough W-I01, W-I02)', () => {
  const outline = () => screen.queryByRole('navigation', { name: 'Paper outline' });
  const guidePanel = () => screen.queryByRole('tablist', { name: 'Reader panels' });

  it('guided reading shows the outline and the side panel at 1440 px; below 1280 px the outline starts hidden', () => {
    const { unmount } = openLattice();
    expect(outline()).not.toBeNull();
    expect(guidePanel()).not.toBeNull();
    unmount();
    localStorage.clear();
    setWidth(1024);
    openLattice();
    expect(outline()).toBeNull();
    expect(guidePanel()).not.toBeNull();
  });

  it('standard reading hides the outline and keeps a narrow side panel; each layout keeps the person’s choice', async () => {
    openLattice();
    fireEvent.change(screen.getByRole('combobox', { name: 'Reading mode' }), { target: { value: 'standard' } });
    await waitFor(() => expect(outline()).toBeNull());
    expect(guidePanel()).not.toBeNull();
    const right = screen.getByRole('separator', { name: /Resize reading guide/ });
    expect(Number(right.getAttribute('aria-valuenow'))).toBe(259); // 18 % of 1440 px, between 190 and 300
    // Opening the outline in standard reading is remembered for standard reading only.
    fireEvent.doubleClick(screen.getByRole('separator', { name: /Resize outline/ }));
    expect(outline()).not.toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Reading mode' }), { target: { value: 'pass1' } });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Reading mode' })).toHaveValue('pass1'));
    expect(outline()).not.toBeNull();
    fireEvent.doubleClick(screen.getByRole('separator', { name: /Resize outline/ }));
    expect(outline()).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Reading mode' }), { target: { value: 'standard' } });
    await waitFor(() => expect(outline()).not.toBeNull());
  });

  it('focus mode hides both panels and gives them back', () => {
    openLattice();
    const focus = screen.getByRole('button', { name: 'Focus mode: the paper alone' });
    fireEvent.click(focus);
    expect(focus).toHaveAttribute('aria-pressed', 'true');
    expect(outline()).toBeNull();
    expect(guidePanel()).toBeNull();
    expect(document.querySelector('.reader.is-focus')).not.toBeNull();
    fireEvent.click(focus);
    expect(outline()).not.toBeNull();
    expect(guidePanel()).not.toBeNull();
  });

  const panelKeys = () => Object.keys(localStorage).filter((k) => k.startsWith('researchbase.panel.')).sort();
  const right = () => screen.getByRole('separator', { name: /Resize reading guide/ });

  it('stores nothing until the person changes a panel, and follows the window while nothing is chosen (review M12-06)', async () => {
    // The width is followed once per frame (review M13-09): each resize waits for the next frame.
    const resizeTo = async (w: number) => {
      await act(async () => {
        setWidth(w);
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('resize'));
        await new Promise<void>((r) => requestAnimationFrame(() => r()));
      });
    };
    setWidth(1920);
    openLattice();
    expect(panelKeys()).toEqual([]);
    expect(outline()).not.toBeNull();
    expect(right()).toHaveAttribute('aria-valuenow', '346');
    await resizeTo(1024);
    expect(outline()).toBeNull();
    expect(right()).toHaveAttribute('aria-valuenow', '280');
    expect(panelKeys()).toEqual([]);
    // A size the person chose is kept, within what the window allows: at most 34 % of it.
    await resizeTo(1920);
    for (let i = 0; i < 12; i++) fireEvent.keyDown(right(), { key: 'ArrowLeft', shiftKey: true });
    expect(right()).toHaveAttribute('aria-valuenow', '620');
    expect(panelKeys()).toEqual(['researchbase.panel.reader-right-guided']);
    await resizeTo(1024);
    expect(right()).toHaveAttribute('aria-valuenow', '348');
  });

  it('in focus mode, a clicked highlight leaves focus mode and shows its note (review M12-07)', async () => {
    openLattice();
    fireEvent.click(screen.getByRole('button', { name: 'Focus mode: the paper alone' }));
    expect(guidePanel()).toBeNull();
    fireEvent.click(piece('lat-s4').querySelector('mark.hl[data-mark-ids~="an-private-1"]')!);
    await waitFor(() => expect(guidePanel()).not.toBeNull());
    expect(screen.getByRole('button', { name: 'Focus mode: the paper alone' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(guidePanel()!).getByRole('tab', { name: /Notes/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('a clicked highlight opens a side panel the person collapsed (review M12-07)', async () => {
    openLattice();
    fireEvent.doubleClick(right());
    expect(guidePanel()).toBeNull();
    fireEvent.click(piece('lat-s4').querySelector('mark.hl[data-mark-ids~="an-private-1"]')!);
    await waitFor(() => expect(guidePanel()).not.toBeNull());
  });

  it('in focus mode the panel handles are inert, and Escape leaves focus mode (review M12-07)', () => {
    openLattice();
    fireEvent.click(screen.getByRole('button', { name: 'Focus mode: the paper alone' }));
    const before = { ...localStorage };
    for (const s of screen.getAllByRole('separator')) {
      expect(s).toHaveAttribute('tabindex', '-1');
      fireEvent.keyDown(s, { key: 'Enter' });
      fireEvent.keyDown(s, { key: 'ArrowLeft' });
      fireEvent.doubleClick(s);
    }
    expect({ ...localStorage }).toEqual(before);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Focus mode: the paper alone' })).toHaveAttribute('aria-pressed', 'false');
    expect(outline()).not.toBeNull();
    expect(guidePanel()).not.toBeNull();
  });

  it('Escape with the selection toolbar open closes the toolbar and stays in focus mode (review M13-09)', async () => {
    openLattice();
    fireEvent.click(screen.getByRole('button', { name: 'Focus mode: the paper alone' }));
    const para = piece('lat-s1').querySelector('p')!;
    await selectText(para, para.textContent!.slice(10, 60).trim());
    await screen.findByRole('toolbar', { name: 'Selection actions' });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Focus mode: the paper alone' })).toHaveAttribute('aria-pressed', 'true');
    // A second Escape, with nothing open, leaves focus mode.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Focus mode: the paper alone' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('forgets the focus mode of a tab that is no longer open (review M13-09)', () => {
    const first = renderLib(<ReaderView tabKey="closed-tab" workId="w-lattice" />, new SimulatedCore({ persist: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Focus mode: the paper alone' }));
    first.unmount();
    const other = renderLib(<ReaderView tabKey="other-tab" workId="w-lattice" />, new SimulatedCore({ persist: false }));
    other.unmount();
    renderLib(<ReaderView tabKey="closed-tab" workId="w-lattice" />, new SimulatedCore({ persist: false }));
    expect(screen.getByRole('button', { name: 'Focus mode: the paper alone' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps focus mode for its tab when the reader is opened again (review M12-13)', () => {
    const { unmount } = renderLib(<ReaderView tabKey="focus-tab" workId="w-lattice" />, new SimulatedCore({ persist: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Focus mode: the paper alone' }));
    unmount();
    renderLib(<ReaderView tabKey="focus-tab" workId="w-lattice" />, new SimulatedCore({ persist: false }));
    expect(screen.getByRole('button', { name: 'Focus mode: the paper alone' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('ReaderView', () => {
  it('renders the seeded paper in Pass 2 with outline, pages, figures, equations and the Pass 2 guide', () => {
    openLattice();
    expect(screen.getByRole('heading', { level: 1, name: /Lattice/ })).toBeInTheDocument();
    const outline = screen.getByRole('navigation', { name: 'Paper outline' });
    expect(within(outline).getByRole('button', { name: /Design/ })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Reading mode' })).toHaveValue('pass2');
    // Figures render as labelled SVG, equations as MathML.
    expect(document.querySelectorAll('.doc-figure svg[role="img"]').length).toBeGreaterThanOrEqual(3);
    expect(document.querySelectorAll('.doc-eq math').length).toBeGreaterThanOrEqual(1);
    expect(document.querySelector('table.doc-table')).not.toBeNull();
    // The guide opens on the last piece (Background, marked read).
    expect(screen.getByText('Question ladder')).toBeInTheDocument();
  });

  it('Pass 2 withholds AI highlights on unread pieces and reveals them once marked read', async () => {
    const { core } = openLattice();
    expect(aiMarks('lat-s1')).toBeGreaterThan(0); // clear
    expect(aiMarks('lat-s3')).toBe(0); // unread: Pass 1 highlights are withheld too
    // The reader's own private note stays visible on an unread piece.
    expect(piece('lat-s4').querySelector('mark.hl[data-mark-ids~="an-private-1"]')).not.toBeNull();
    expect(aiMarks('lat-s4')).toBe(0);

    // Jump to Design and read the locked explanation.
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Paper outline' })).getByRole('button', { name: /Design/ }));
    await waitFor(() => expect(screen.getByText(/Mark this section as read first\./)).toBeInTheDocument());
    expect(screen.queryByText('Question ladder')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Mark .* as read/ }));
    await waitFor(() => expect(aiMarks('lat-s3')).toBeGreaterThan(0));
    expect(core.getSnapshot().works.find((w) => w.work.id === 'w-lattice')!.reader!.pieces['lat-s3']).toBe('read');
    expect(screen.getByText('Question ladder')).toBeInTheDocument();

    // Setting it back hides AI content again; nothing is deleted.
    const before = core.getSnapshot().aiFragments.length;
    fireEvent.click(screen.getByRole('button', { name: /Set back to unread/ }));
    await waitFor(() => expect(aiMarks('lat-s3')).toBe(0));
    expect(core.getSnapshot().aiFragments.length).toBe(before);
  });

  it('the contextual AI menu is disabled on an unread Pass 2 piece and states why', async () => {
    openLattice();
    const para = piece('lat-s3').querySelector('p')!;
    await selectText(para, para.textContent!.slice(0, 40));
    const toolbar = await screen.findByRole('toolbar', { name: 'Selection actions' });
    const ai = within(toolbar).getByRole('button', { name: /AI unavailable/ });
    expect(ai).toBeDisabled();
    expect(within(toolbar).getByText('Mark this section as read first')).toBeInTheDocument();
  });

  it('selecting text and choosing a category saves a private highlight with the exact quote', async () => {
    const { core } = openLattice();
    const para = piece('lat-s1').querySelector('p')!;
    const quote = para.textContent!.slice(10, 60).trim();
    await selectText(para, quote);
    const toolbar = await screen.findByRole('toolbar', { name: 'Selection actions' });
    const before = core.getSnapshot().annotations.length;
    fireEvent.click(within(toolbar).getByRole('button', { name: 'Highlight as Claim' }));
    await waitFor(() => expect(core.getSnapshot().annotations.length).toBe(before + 1));
    const a = core.getSnapshot().annotations.find((x) => 'quote' in x.anchor && x.anchor.quote === quote && x.authorId === 'm-ada')!;
    expect(a.category).toBe('claim');
    expect(a.audience).toEqual({ kind: 'private' });
    expect('quote' in a.anchor && a.anchor.quote).toBe(quote);
    expect(a.anchor.pieceId).toBe('lat-s1');
    expect(await screen.findByText('Highlighted (Claim). Only you see it.')).toBeInTheDocument();
  });

  it('contextual AI on a read piece produces a labelled explanation in the Ask tab', async () => {
    openLattice();
    const para = piece('lat-s1').querySelector('p')!;
    await selectText(para, para.textContent!.slice(0, 50));
    const toolbar = await screen.findByRole('toolbar', { name: 'Selection actions' });
    fireEvent.click(within(toolbar).getByRole('button', { name: 'AI about this passage' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Explain this' }));
    await waitFor(() => expect(screen.getByLabelText('About your selections')).toBeInTheDocument());
    expect(within(screen.getByLabelText('About your selections')).getAllByText(/Simulated AI/).length).toBeGreaterThan(0);
  });

  it('switching modes changes the guide; turning AI off leaves a manual workflow', async () => {
    const { core } = openLattice();
    fireEvent.change(screen.getByRole('combobox', { name: 'Reading mode' }), { target: { value: 'pass1' } });
    await waitFor(() => expect(screen.getByText('1 · Background')).toBeInTheDocument());
    expect(screen.getByText('Pass 1 note')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Reading mode' }), { target: { value: 'pass3' } });
    await waitFor(() => expect(screen.getByText('1 · Rebuild it yourself')).toBeInTheDocument());
    fireEvent.click(screen.getByLabelText('Hide the paper while I write'));
    expect(screen.getByText(/The paper is hidden while you rebuild/)).toBeInTheDocument();

    await act(async () => core.updateSettings({ aiEnabled: false }));
    expect(screen.getByText('AI off')).toBeInTheDocument();
    expect(document.querySelectorAll('mark.hl.is-ai').length).toBe(0);
    expect(screen.queryByRole('button', { name: /I am stuck/ })).not.toBeInTheDocument();
  });

  it('Standard mode hides AI highlights when the reader turns them off', async () => {
    openLattice();
    fireEvent.change(screen.getByRole('combobox', { name: 'Reading mode' }), { target: { value: 'standard' } });
    await waitFor(() => expect(aiMarks('lat-s3')).toBeGreaterThan(0)); // Standard has no gates
    fireEvent.click(screen.getByLabelText('Show AI highlights on the page'));
    await waitFor(() => expect(document.querySelectorAll('mark.hl.is-ai').length).toBe(0));
  });

  it('find highlights matches and reports a count', async () => {
    openLattice();
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    const input = await screen.findByRole('textbox', { name: 'Find in paper' });
    fireEvent.change(input, { target: { value: 'admission' } });
    const marks = document.querySelectorAll('mark.find-hit');
    expect(marks.length).toBeGreaterThan(2);
    expect(screen.getByText(`1 of ${marks.length}`)).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'zzqqxx' } });
    expect(screen.getByText('No matches')).toBeInTheDocument();
  });

  it('the region tool saves a note anchored to a figure with a normalized rectangle (keyboard path)', async () => {
    const { core } = openLattice();
    fireEvent.click(screen.getByRole('button', { name: /Region tool/ }));
    const overlays = screen.getAllByRole('button', { name: /Select a region of/ });
    expect(overlays.length).toBeGreaterThan(2);
    fireEvent.keyDown(overlays[0]!, { key: 'Enter' });
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Note'), { target: { value: 'Check the trainer arrow' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(core.getSnapshot().annotations.some((a) => a.body === 'Check the trainer arrow')).toBe(true));
    const a = core.getSnapshot().annotations.find((x) => x.body === 'Check the trainer arrow')!;
    expect('rect' in a.anchor && a.anchor.rect).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(await screen.findByText('Check the trainer arrow')).toBeInTheDocument(); // Notes tab opened
  });

  it('shows a clear error, not a blank page, when the file is not on this computer and the device is offline', async () => {
    const core = new SimulatedCore({ persist: false });
    await core.setOnline(false);
    const work = core.getSnapshot().works.find((w) => w.work.hasBody && w.work.id !== 'w-lattice' && !w.versions.some((v) => v.downloaded) && w.versions.some((v) => v.fileAvailable));
    if (!work) throw new Error('fixture needs a paper that is not downloaded');
    renderLib(<ReaderView tabKey="t2" workId={work.work.id} />, core);
    expect(screen.getByRole('alert')).toHaveTextContent(/offline|not stored|not shared/i);
    expect(screen.getByRole('button', { name: 'Show files and sharing' })).toBeInTheDocument();
  });

  it('shows "not found" for a paper the reader cannot see', () => {
    renderLib(<ReaderView tabKey="t3" workId="w-does-not-exist" />);
    expect(screen.getByText('Not found or not shared with you')).toBeInTheDocument();
  });
});

describe('highlight placement', () => {
  const doc = DOCUMENTS.find((d) => d.workId === 'w-lattice')!;
  const s1 = doc.pieces.find((p) => p.id === 'lat-s1')!;

  it('places a quote by search when offsets are stale and returns null when it cannot', () => {
    const first = s1.blocks[0]!;
    const text = first.kind === 'p' ? first.text : '';
    const quote = text.slice(20, 70);
    expect(locateInPiece(s1, quote, { start: 9999, end: 10049 })).toMatchObject({ blockId: first.id, start: 20, end: 70 });
    expect(locateInPiece(s1, 'this sentence is not in the paper at all')).toBeNull();
    expect(locateInPiece(s1, '')).toBeNull();
  });

  it('renders overlapping marks as adjacent segments with the human mark on top', () => {
    const { container } = render(
      <p>
        {renderMarked('abcdefghij', [
          { id: 'a', start: 0, end: 6, category: 'claim', kind: 'ai', title: 'ai' },
          { id: 'h', start: 3, end: 9, category: 'question', kind: 'human', title: 'me' },
        ])}
      </p>,
    );
    const marks = [...container.querySelectorAll('mark')];
    expect(marks.map((m) => m.textContent)).toEqual(['abc', 'def', 'ghi']);
    expect(marks[1]!.className).toContain('hl-question');
    expect(container.textContent).toBe('abcdefghij');
  });

  it('find is case-insensitive and ignores one-character queries', () => {
    expect(findAll('Cache cache CACHE', 'cache')).toHaveLength(3);
    expect(findAll('aaa', 'a')).toHaveLength(0);
    // Review M7-03: a phrase broken across lines of a PDF page is found; special characters are literal.
    expect(findAll('spectral\npartitioning of graphs', 'Spectral partitioning')).toEqual([{ start: 0, end: 21 }]);
    expect(findAll('a (b) c [d]* e', '(b) c [d]*')).toEqual([{ start: 2, end: 12 }]);
    expect(findAll('İstanbul istanbul', 'istanbul')).toEqual([{ start: 9, end: 17 }]);
    expect(findAll('x'.repeat(100_000), 'x y')).toEqual([]);
    // Review M8-05: a word hyphenated at a line end, or with a soft hyphen, is found; a compound hyphen at a line end
    // matches the query's hyphen; an ordinary hyphen inside a line is not dropped.
    expect(findAll('graph parti-\ntioning here', 'partitioning')).toEqual([{ start: 6, end: 20 }]);
    expect(findAll('graph parti\u00adtioning', 'partitioning')).toEqual([{ start: 6, end: 19 }]);
    expect(findAll('multi-\nscale model', 'multi-scale')).toEqual([{ start: 0, end: 12 }]);
    expect(findAll('parti-tioning', 'partitioning')).toEqual([]);
    expect(findAll('re-\nentry', 're-entry')).toEqual([{ start: 0, end: 9 }]);
    // Many hyphens and line breaks stay fast: the optional pieces cannot be matched two ways.
    const t0 = performance.now();
    expect(findAll('a-\n'.repeat(20_000), `${'a'.repeat(150)}b`)).toEqual([]);
    expect(findAll('-\n'.repeat(20_000), '-'.repeat(100) + 'b')).toEqual([]);
    // Words ending in a hyphen, before white space with line breaks (review M9-03).
    expect(findAll('-\n\n'.repeat(5000), '- '.repeat(60) + 'b')).toEqual([]);
    expect(findAll('a -\n b', 'a - b')).toEqual([{ start: 0, end: 6 }]);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('a group’s paper (ADR 0023)', () => {
  const shared = (ai?: { mode: AiPrivacyMode; because: string }) => {
    const core = new SimulatedCore({ persist: false });
    const real = core.getSnapshot.bind(core);
    let from: ReturnType<typeof real> | null = null;
    let to: ReturnType<typeof real>;
    vi.spyOn(core, 'getSnapshot').mockImplementation(() => {
      const s = real();
      if (s !== from) {
        const w = s.works.find((x) => x.work.id === 'w-lattice')!;
        from = s;
        to = { ...s, works: s.works.filter((x) => x !== w), groupPapers: [{ ...w, projectIds: [], group: { workspaceId: 'ws_1', workId: 'w1', name: 'Synthetic lab', usable: true, ...(ai ? { ai } : {}) } }] };
      }
      return to;
    });
    return core;
  };

  it('is read by a model only as the group allows, and the reader says whose rule it is (ADR 0026)', () => {
    const because = 'the project “Shared” of the group “Synthetic lab”';
    const off = openLattice(shared({ mode: 'disabled', because }));
    expect(screen.getByText(/^AI is turned off by the project “Shared” of the group “Synthetic lab”\./)).toBeInTheDocument();
    expect(screen.getByText('AI off')).toBeInTheDocument();
    off.unmount();
    // Nothing was said: nothing may read it.
    const unsaid = openLattice(shared());
    expect(screen.getByText(/^AI is turned off by the group\./)).toBeInTheDocument();
    unsaid.unmount();
    const label = (mode: AiPrivacyMode) => { const c = shared({ mode, because }); void c.updateSettings({ aiMode: 'cloud-allowed' }); const v = openLattice(c); const t = document.querySelector('[title*="Effective privacy rule"]')!.getAttribute('title'); v.unmount(); return t; };
    expect([label('local-only'), label('cloud-allowed')]).toEqual([expect.stringMatching(/local only/i), expect.stringMatching(/cloud allowed/i)]);
  });

  it('says where it is shared and that notes are private; nothing is added, exported or shared from here', async () => {
    const core = shared();
    const status = vi.spyOn(core, 'setReadingStatus');
    openLattice(core);
    expect(screen.getByText(/^Shared in Synthetic lab · your highlights, notes and progress are private and stay on this computer/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export citation' })).toBeNull();
    // Where its file is kept is the group's matter, and follows no setting of the library.
    expect(screen.queryByText(/Always available offline|Available offline|Online only/i)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Files' }));
    expect(screen.getByText(/are removed when your access ends\. Then only what you wrote yourself is kept, in your library\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add a new version/ })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Reading status' }), { target: { value: 'read' } });
    expect(status).toHaveBeenCalledWith(['w-lattice'], 'read');
    fireEvent.click(screen.getByRole('tab', { name: /^Discussion/ }));
    expect(screen.getByText(/under “Synthetic lab” and open Notes and discussion/)).toBeInTheDocument();
  });
});
