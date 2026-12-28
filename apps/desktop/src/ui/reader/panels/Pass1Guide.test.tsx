import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiFragment } from '@researchbase/domain/types';
import { SimulatedCore } from '../../../demo/simulatedCore';
import { renderLib } from '../../dialogs/testHarness';
import { defaultReader, neighboursWith, withNeighboursNow } from '../context';
import { ReaderView } from '../ReaderView';

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
});

async function firstPass() {
  const core = new SimulatedCore({ persist: false });
  await core.setMode('w-lattice', 'pass1');
  renderLib(<ReaderView tabKey="t1" workId="w-lattice" />, core);
  const pass1 = () => core.getSnapshot().works.find((w) => w.work.id === 'w-lattice')!.reader!.pass1;
  const write = async (name: RegExp, text: string) => {
    const field = screen.getByRole('textbox', { name });
    await act(async () => {
      fireEvent.change(field, { target: { value: text } });
      fireEvent.blur(field);
    });
  };
  return { pass1, write };
}

describe('the first pass', () => {
  it('a draft of the model is taken over as words: no picture and no tag (review M32-06)', async () => {
    const core = new SimulatedCore({ persist: false });
    await core.setMode('w-lattice', 'pass1');
    const real = core.getSnapshot.bind(core);
    const draft = (id: string, o: Partial<AiFragment>) => ({ id, workId: 'w-lattice', readerId: real().me.id, versionId: null, pieceIds: [], model: 'm', checked: false, createdAt: '2026-12-19T10:00:00Z', grounding: 'unverified', ...o }) as AiFragment;
    const drafts = [draft('f-1', { kind: 'five-c', text: 'New ![p](https://x.example/p)', meta: { c: 'category' } }), draft('f-2', { kind: 'plan', text: 'Look up <img src="y">', meta: { order: 0 } })];
    let from: ReturnType<typeof real> | null = null;
    let to: ReturnType<typeof real>;
    vi.spyOn(core, 'getSnapshot').mockImplementation(() => { const s = real(); if (s !== from) { from = s; to = { ...s, aiFragments: drafts }; } return to; });
    renderLib(<ReaderView tabKey="t1" workId="w-lattice" />, core);
    const pass1 = () => core.getSnapshot().works.find((w) => w.work.id === 'w-lattice')!.reader!.pass1;
    fireEvent.click(screen.getByRole('button', { name: 'Use this draft' }));
    await waitFor(() => expect(pass1().fiveCs.category.text).toBe('New ! [p](https://x.example/p)'));
    // Taken over, they are offered no more.
    expect(screen.queryByRole('button', { name: 'Use this draft' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add drafted items' }));
    await waitFor(() => expect(pass1().plan).toContain('Look up < img src="y">'));
    expect(screen.queryByRole('button', { name: 'Add drafted items' })).toBeNull();
  });

  it('saves only what was written, so that two fields cannot undo each other (review M37-13)', async () => {
    const core = new SimulatedCore({ persist: false });
    await core.setMode('w-lattice', 'pass1');
    const saves = vi.spyOn(core, 'updatePass1');
    renderLib(<ReaderView tabKey="t1" workId="w-lattice" />, core);
    const field = screen.getByRole('textbox', { name: /Overt message/ });
    await act(async () => { fireEvent.change(field, { target: { value: 'mine' } }); fireEvent.blur(field); });
    expect(saves.mock.lastCall).toEqual(['w-lattice', { considered: { overt: 'mine' } }]);
  });

  it('a neighbour that was merged into another paper is that paper, and one that is gone is named and can be let go (review M42-01)', async () => {
    const core = new SimulatedCore({ persist: false });
    await core.setMode('w-lattice', 'pass1');
    const other = core.getSnapshot().works.find((w) => w.work.id !== 'w-lattice')!.work;
    await core.updatePass1('w-lattice', { neighbours: ['w-was', other.id, 'w-self', 'w-gone'] });
    const real = core.getSnapshot.bind(core);
    const mergedPapers = [{ from: 'w-was', to: other.id }, { from: 'w-self', to: 'w-lattice' }];
    let from: ReturnType<typeof real> | null = null;
    let to: ReturnType<typeof real>;
    vi.spyOn(core, 'getSnapshot').mockImplementation(() => { const s = real(); if (s !== from) { from = s; to = { ...s, mergedPapers }; } return to; });
    const { container } = renderLib(<ReaderView tabKey="t1" workId="w-lattice" />, core);
    expect(screen.getByText(/Keep only a few neighbours: 2 kept\./)).toBeTruthy();
    expect(screen.getByText(/One of them is no longer in your library/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/w-was|w-gone|w-self/);
    expect(container.textContent).toContain(`${other.citationKey}, a paper no longer in your library`);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Keep it no longer' })); });
    // What is let go is gone; the others keep the identifier they were kept under, so that undoing a merge gives them back.
    const stored = () => real().works.find((w) => w.work.id === 'w-lattice')!.reader!.pass1.neighbours;
    expect(stored()).toEqual(['w-was', other.id, 'w-self']);
    expect(screen.queryByText(/no longer in your library/)).toBeNull();
  });

  it('adding one or leaving one out changes nothing about the others (review M43-06)', () => {
    const merged = [{ from: 'b', to: 'c' }];
    expect(neighboursWith(['b', 'd'], merged, { add: 'e' })).toEqual(['b', 'd', 'e']);
    expect(neighboursWith(['b', 'c', 'd'], merged, { drop: ['c'] })).toEqual(['d']);
    expect(neighboursWith(['b', 'd'], merged, { drop: ['d', 'x'] })).toEqual(['b']);
  });

  it('a neighbour that was merged stays kept under its own identifier while others are ticked (review M43-06)', async () => {
    const core = new SimulatedCore({ persist: false });
    await core.setMode('w-lattice', 'pass1');
    const stored = () => core.getSnapshot().works.find((w) => w.work.id === 'w-lattice')!.reader!.pass1.neighbours;
    renderLib(<ReaderView tabKey="t1" workId="w-lattice" />, core);
    const name = (await screen.findAllByRole('checkbox', { name: /as a neighbour$/ }))[0]!.getAttribute('aria-label')!;
    const tick = () => act(async () => { fireEvent.click(screen.getAllByRole('checkbox', { name })[0]!); });
    const real = core.getSnapshot.bind(core);
    await act(async () => { await core.updatePass1('w-lattice', { neighbours: ['w-was'] }); });
    const before = real();
    let [from, to] = [null as null | typeof before, before];
    vi.spyOn(core, 'getSnapshot').mockImplementation(() => { const s = real(); if (s !== from) { from = s; to = { ...s, mergedPapers: [{ from: 'w-was', to: 'w-now' }] }; } return to; });
    await tick();
    expect(stored()).toHaveLength(2);
    expect(stored()[0]).toBe('w-was');
    await tick();
    expect(stored()).toEqual(['w-was']);
  });

  it('without a merge of one of them the neighbours are as they were kept, also after a merge is undone', () => {
    const r = { ...defaultReader('me', 'a'), pass1: { ...defaultReader('me', 'a').pass1, neighbours: ['b', 'c'] } };
    expect(withNeighboursNow(r, [{ from: 'x', to: 'b' }])).toBe(r);
    expect(withNeighboursNow(r, [{ from: 'b', to: 'c' }]).pass1.neighbours).toEqual(['c']);
    expect(withNeighboursNow(r, []).pass1.neighbours).toEqual(['b', 'c']);
  });

  // One for each, so that a prompt that is missing is named (TC-RD-09).
  it.each([
    ['credentials', /Authors’ credentials/],
    ['audience', /Implicit audience/],
    ['overt', /Overt message/],
    ['covert', /Covert message/],
  ] as const)('asks the reader to consider the %s and keeps what was written (READ-PONE-07)', async (key, name) => {
    const { pass1, write } = await firstPass();
    await write(name, `my thought on ${key}`);
    await waitFor(() => expect(pass1().considered[key]).toBe(`my thought on ${key}`));
  });

  it.each(['category', 'context', 'correctness', 'contributions', 'clarity'] as const)('lets the reader write the %s themselves (READ-PONE-06)', async (key) => {
    const { pass1, write } = await firstPass();
    await write(new RegExp(`^${key}`, 'i'), `my ${key}`);
    await waitFor(() => expect(pass1().fiveCs[key].text).toBe(`my ${key}`));
  });

  it('is there for a paper without a PDF, on its title and abstract and without a model (READ-TRI-02)', async () => {
    const core = new SimulatedCore({ persist: false });
    const real = core.getSnapshot.bind(core);
    let from: ReturnType<typeof real> | null = null;
    let to: ReturnType<typeof real>;
    vi.spyOn(core, 'getSnapshot').mockImplementation(() => { const s = real(); if (s !== from) { from = s; to = { ...s, aiFragments: [], works: s.works.map((w) => (w.work.id === 'w-lattice' ? { ...w, versions: [], work: { ...w.work, abstract: 'We cache what matters.' } } : w)) }; } return to; });
    await core.setMode('w-lattice', 'pass1');
    renderLib(<ReaderView tabKey="t1" workId="w-lattice" />, core);
    expect(screen.getByRole('region', { name: 'Title and abstract' }).textContent).toContain('this first pass rests on its title and abstract. A model is not offered: there is no text for it to read.We cache what matters.');
    expect(screen.getByRole('radiogroup', { name: 'Your decision' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Draft|Propose|List background|Redraft|Refresh)/ })).toBeNull();
    // Nothing speaks of a model or a text that is not there (review M41-09).
    const shown = document.body.textContent!;
    expect(shown).toContain('Highlights are made in the text of a PDF.');
    expect(shown).toContain('Write down the concepts you need to look up in your notes.');
    for (const not of ['Not listed yet.', 'Each proposal quotes the paper']) expect(shown).not.toContain(not);
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /^Continue/ })); });
    await waitFor(() => expect(document.body.textContent).toContain('Pass 2 reads the text: import the PDF of this paper first.'));
    expect(screen.queryByRole('button', { name: 'Start Pass 2 now' })).toBeNull();
    await act(async () => { await core.setMode('w-lattice', 'pass2'); });
    expect(screen.getByText('The reading guide needs the paper text.')).toBeTruthy();
  });
});
