import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { isPublic } from '@researchbase/domain/ai/privacy';
import type { ServingState, ShareResult } from '@researchbase/domain/client';
import type { PublicationStatus, Work } from '@researchbase/domain/types';
import { renderLib } from './testHarness';
import { SHARE_CONSENT, ShareWithAiDialog } from './ShareWithAiDialog';
import { SimulatedCore } from '../../demo/simulatedCore';

// ADR 0057: the dialog on papers, a project and a folder. A stand-in for the desktop's core; nothing is served.
const serving = (o: Partial<ServingState> = {}): ServingState => ({ available: true, refused: null, on: false, listening: false, connections: 0, refusedConnections: 0, papers: 3, servable: 0, modeRefuses: null, grants: 0, projects: 0, lastRequest: null, grantsFile: null, grantsProblem: null, ...o });
const fake = (r: ShareResult = { made: 1, refused: [], aiTurnedOn: false }, s = serving()) => ({
  shareWithAi: vi.fn(async () => r),
  servingState: vi.fn(async () => s),
  setServing: vi.fn(async () => serving({ on: true, listening: true })),
});

/**
 * Seven papers of the demonstration with the statuses the review asked for (R5-3-02), and two said to be a preprint and
 * published that nobody confirmed, as an import leaves them (D-146).
 */
async function fivePapers(lib: SimulatedCore) {
  const ids = lib.getSnapshot().works.map((w) => w.work.id).slice(0, 7);
  const statuses: PublicationStatus[] = ['unknown', 'unknown', 'unpublished', 'under-review', 'published', 'preprint', 'published'];
  for (const [i, id] of ids.entries()) await lib.updateWork(id, { status: statuses[i]! });
  // The simulated core confirms a status a person sets; an import's guess is unconfirmed: its confirmation is taken
  // away where the simulated core keeps the paper (the personal library or the demonstration's group).
  const inner = lib as unknown as { dev: { personal: { works: Work[] } }; group?: { works: Work[] } };
  const stored = [...inner.dev.personal.works, ...(inner.group?.works ?? [])];
  for (const id of ids.slice(5)) delete stored.find((w) => w.id === id)!.statusConfirmed;
  await lib.updateWork(ids[0]!, {});
  const works = lib.getSnapshot().works.map((w) => w.work);
  return ids.map((id) => works.find((w) => w.id === id)!);
}

describe('Share with AI applications… (ADR 0057)', () => {
  it('on papers: details always, abstract and text ticked, notes not; an unconfirmed paper is shared only when confirmed; sharing turned on after something was shared', async () => {
    const lib = new SimulatedCore({ persist: false });
    const [unconfirmed] = await fivePapers(lib) as [ReturnType<SimulatedCore['getSnapshot']>['works'][number]['work']];
    const core = fake({ made: 0, refused: [{ id: unconfirmed.id, title: unconfirmed.title, why: 'Its status is not confirmed public, and sharing it was not confirmed.' }], aiTurnedOn: false });
    renderLib(<ShareWithAiDialog core={core} target="paper" ids={[unconfirmed.id]} onClose={() => {}} />, lib);
    expect(screen.getByRole('checkbox', { name: /^Details/ })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: /^Details/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /^Abstract/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /^Your own notes/ })).not.toBeChecked();
    expect(screen.getByText(SHARE_CONSENT)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: `Share “${unconfirmed.title}”, whose status is not known` })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: /whose status is not confirmed/ })).toBeNull();
    await screen.findByRole('checkbox', { name: /Also turn on sharing/ });
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(core.shareWithAi).toHaveBeenCalledWith({ target: 'paper', ids: [unconfirmed.id], parts: ['details', 'abstract', 'text'], until: 'revoked', confirm: [] }));
    // Nothing was shared: sharing is not turned on for nothing.
    expect(core.setServing).not.toHaveBeenCalled();
    expect(await screen.findByRole('list', { name: 'Papers that stay unreadable' })).toHaveTextContent(/not confirmed/);
    expect(screen.getByRole('status')).toHaveTextContent('Nothing was shared, and nothing was changed.');
  });

  it('seven papers: an unpublished paper, one under review and each of unknown status only by its own tick; unconfirmed public statuses by one (review R5-3-02, D-146)', async () => {
    const lib = new SimulatedCore({ persist: false });
    const [u1, u2, unpublished, review, published, preprint, guessed] = await fivePapers(lib);
    expect([isPublic(preprint!), isPublic(guessed!), preprint!.status, guessed!.status]).toEqual([false, false, 'preprint', 'published']);
    const core = fake();
    renderLib(<ShareWithAiDialog core={core} target="paper" ids={[u1, u2, unpublished, review, published, preprint, guessed].map((w) => w!.id)} onClose={() => {}} />, lib);
    // Only the unconfirmed public statuses are listed together, under one tick.
    const list = screen.getByRole('list', { name: 'Papers of unconfirmed status' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([`${preprint!.title} (preprint, not confirmed)`, `${guessed!.title} (published, not confirmed)`]);
    expect(screen.queryByRole('checkbox', { name: /^Share these \d+ papers, whose status is not known/ })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /^Share these 2 papers, whose status is not confirmed/ }));
    // Each paper of unknown status has its own tick: ticking one confirms that one alone.
    const unknownTicks = screen.getAllByRole('checkbox', { name: /, whose status is not known$/ });
    expect(unknownTicks).toHaveLength(2);
    fireEvent.click(screen.getByRole('checkbox', { name: `Share “${u2!.title}”, whose status is not known` }));
    expect(screen.getByRole('checkbox', { name: `Share “${u1!.title}”, whose status is not known` })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: `Share “${unpublished!.title}”, which is unpublished` })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: `Share “${review!.title}”, which is under review` }));
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(core.shareWithAi).toHaveBeenCalledWith(expect.objectContaining({ confirm: [
      { id: preprint!.id, status: 'preprint' }, { id: guessed!.id, status: 'published' }, { id: u2!.id, status: 'unknown' }, { id: review!.id, status: 'under-review' },
    ] })));
    // The published, confirmed paper needs no confirmation.
    expect(isPublic(published!)).toBe(true);
  });

  it('notes and this session only are passed on as chosen', async () => {
    const lib = new SimulatedCore({ persist: false });
    const [w] = await fivePapers(lib);
    const core = fake();
    renderLib(<ShareWithAiDialog core={core} target="paper" ids={[w!.id]} onClose={() => {}} />, lib);
    fireEvent.click(screen.getByRole('checkbox', { name: `Share “${w!.title}”, whose status is not known` }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Your own notes/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Abstract/ }));
    fireEvent.click(screen.getByRole('radio', { name: /Only until sharing stops/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(core.shareWithAi).toHaveBeenCalledWith({ target: 'paper', ids: [w!.id], parts: ['details', 'text', 'notes'], until: 'session', confirm: [{ id: w!.id, status: 'unknown' }] }));
    expect(await screen.findByRole('status')).toHaveTextContent(/Until sharing stops or ResearchBase quits/);
  });

  it('on a project: names it, says that unconfirmed papers and stricter rules stay, and does not offer to confirm', async () => {
    const core = fake({ made: 1, refused: [], aiTurnedOn: false }, serving({ on: true, listening: true }));
    renderLib(<ShareWithAiDialog core={core} target="project" ids={['p1']} name="Mosses" onClose={() => {}} />);
    expect(screen.getByText(/the project “Mosses” and its papers, now and later/)).toBeInTheDocument();
    expect(screen.getByText(/rule that keeps it on this computer is never overridden/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /whose status is not (known|confirmed)/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(core.shareWithAi).toHaveBeenCalledWith(expect.objectContaining({ target: 'project', ids: ['p1'], confirm: [] })));
    expect(core.setServing).not.toHaveBeenCalled();
  });

  for (const stored of ['cloud-allowed', 'local-only', 'disabled'] as const) {
    it(`with AI off and “${stored}” kept from before, it offers AI with “Local only” and asks the core for exactly that (review R5-3-01)`, async () => {
      const lib = new SimulatedCore({ persist: false });
      await lib.updateSettings({ aiEnabled: false, aiMode: stored });
      const core = fake({ made: 1, refused: [], aiTurnedOn: true });
      renderLib(<ShareWithAiDialog core={core} target="folder" ids={['c1']} name="Reading" onClose={() => {}} />, lib);
      const box = screen.getByRole('checkbox', { name: /^Turn on AI features, with “Local only”, once something is shared/ });
      expect(box).toBeChecked();
      expect(screen.queryByText(/Cloud/)).toBeNull();
      // The mode it replaces is named (review R5-3b-06).
      if (stored === 'cloud-allowed') expect(box.closest('label')).toHaveTextContent('instead of “cloud allowed”, kept from before');
      else expect(box.closest('label')).not.toHaveTextContent('instead of');
      fireEvent.click(screen.getByRole('button', { name: 'Share' }));
      await waitFor(() => expect(core.shareWithAi).toHaveBeenCalledWith(expect.objectContaining({ turnAiOn: true })));
      expect(await screen.findByRole('status')).toHaveTextContent('AI features are on now, with “Local only”.');
    });
  }

  it('with AI off, the person may decline turning it on', async () => {
    const lib = new SimulatedCore({ persist: false });
    await lib.updateSettings({ aiEnabled: false });
    const core = fake();
    renderLib(<ShareWithAiDialog core={core} target="folder" ids={['c1']} name="Reading" onClose={() => {}} />, lib);
    fireEvent.click(screen.getByRole('checkbox', { name: /^Turn on AI features/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(core.shareWithAi).toHaveBeenCalled());
    expect((core.shareWithAi.mock.calls as unknown as object[][])[0]![0]).not.toHaveProperty('turnAiOn');
  });

  it('a refusal of the core is shown, and nothing is said to be shared', async () => {
    const core = fake();
    core.shareWithAi.mockRejectedValueOnce(new Error('This project is not there any more. Choose it again.'));
    renderLib(<ShareWithAiDialog core={core} target="project" ids={['gone']} name="Gone" onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('not there any more');
    expect(screen.queryByText(/^Shared:/)).toBeNull();
  });
});
