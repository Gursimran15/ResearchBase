import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { IdentifierLookupView, ReferenceDecision } from '@researchbase/domain/client';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from './testHarness';
import { IdentifierLookup } from './IdentifierDialog';

/** The application's dialog (REQ-LIB-02), with the core's two calls replaced by a recording fake. */
function setup(lookup: (input: string, works: string[]) => Promise<IdentifierLookupView>, apply: (planId: string, d: ReferenceDecision[], dest: unknown) => Promise<unknown> = async () => ({ imported: 1, merged: 0, skipped: 0 })) {
  const sim = new SimulatedCore({ persist: false });
  const works = sim.getSnapshot().works.map((w) => w.work.id);
  const fake = { lookupIdentifier: vi.fn((input: string) => lookup(input, works)), applyReferences: vi.fn(apply) };
  const onClose = vi.fn();
  renderLib(<IdentifierLookup core={fake as never} onClose={onClose} />, sim);
  return { fake, onClose, works, sim };
}

const found = (over: Partial<IdentifierLookupView> = {}): IdentifierLookupView => ({
  planId: 'plan-1', identifier: { kind: 'doi', value: '10.1234/abc' }, service: 'Crossref',
  record: { title: 'Spectral Methods', authors: ['Ana Ruiz'], year: 2020, venue: 'J. Synth.', entryType: 'article', status: 'published', doi: '10.1234/abc', arxiv: null, abstract: '' },
  warnings: [], kind: 'new', matches: [], ...over,
});
const type = (v: string) => fireEvent.change(screen.getByLabelText('DOI, arXiv ID or address'), { target: { value: v } });

describe('IdentifierLookup (REQ-LIB-02)', () => {
  it('says exactly what is sent and where before sending, and sends nothing for text that is not an identifier', async () => {
    const { fake } = setup(async () => found());
    type('spectral methods');
    expect(screen.getByText(/Enter a DOI/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Look up' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByLabelText('DOI, arXiv ID or address'), { key: 'Enter' });
    type('https://doi.org/10.1234/abc');
    expect(screen.getByRole('note').textContent).toBe('Look up sends only 10.1234/abc to Crossref (api.crossref.org) and, only if Crossref does not know it, doi.org, nothing else from your library.');
    type('arXiv:2301.01234v2');
    expect(screen.getByRole('note').textContent).toMatch(/sends only 2301\.01234 to arXiv \(export\.arxiv\.org\)/);
    expect(fake.lookupIdentifier).not.toHaveBeenCalled();
  });

  it('adds a new paper to the chosen place', async () => {
    const { fake, onClose, sim } = setup(async () => found({ warnings: ['Crossref describes this as “dataset”; it was added as a miscellaneous entry.'] }));
    type('10.1234/abc');
    fireEvent.click(screen.getByRole('button', { name: 'Look up' }));
    await screen.findByRole('region', { name: 'Found' });
    expect(fake.lookupIdentifier).toHaveBeenCalledWith('10.1234/abc');
    expect(screen.getByText('Spectral Methods')).toBeTruthy();
    expect(screen.getByText(/J\. Synth\. · 2020 · DOI 10\.1234\/abc/)).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Notes on the details' }).textContent).toMatch(/dataset/);
    const project = sim.getSnapshot().projects.find((p) => p.workspaceId === sim.getSnapshot().workspaces.find((x) => x.kind === 'personal')!.id)!;
    fireEvent.change(screen.getByLabelText('Add to'), { target: { value: `${project.id}|` } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to library' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(fake.applyReferences).toHaveBeenCalledWith('plan-1', [{ index: 0, action: 'import' }], { projectId: project.id, collectionId: null });
  });

  it('skips a possible duplicate unless the user merges it or adds it anyway (REQ-LIB-04)', async () => {
    const { fake, works } = setup(async (_i, w) => found({ kind: 'candidate', matches: [{ workId: w[0]!, reason: 'doi', title: 'Already here' }] }));
    type('10.1234/abc');
    fireEvent.click(screen.getByRole('button', { name: 'Look up' }));
    await screen.findByText(/This may already be in your library/);
    expect((screen.getByRole('radio', { name: /Don’t add it/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('button', { name: 'Add to library' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /Merge into “Already here” \(same DOI\)/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(fake.applyReferences).toHaveBeenCalledWith('plan-1', [{ index: 0, action: 'merge', mergeInto: works[0] }], { projectId: null, collectionId: null }));
  });

  it('shows why a lookup failed and keeps the dialog open; changing the text clears the result', async () => {
    const { fake, onClose } = setup(async () => { throw new Error('Crossref has no record of 10.1234/abc.'); });
    type('10.1234/abc');
    fireEvent.click(screen.getByRole('button', { name: 'Look up' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Crossref has no record of 10.1234/abc.');
    expect(onClose).not.toHaveBeenCalled();
    type('10.1234/abd');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fake.applyReferences).not.toHaveBeenCalled();
  });

  it('sends nothing when looking up online is turned off in Settings', async () => {
    const { fake, sim } = setup(async () => found());
    await act(() => sim.updateSettings({ identifierLookup: false }));
    type('10.1234/abc');
    expect(screen.getByRole('note').textContent).toMatch(/turned off in Settings/);
    expect((screen.getByRole('button', { name: 'Look up' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByLabelText('DOI, arXiv ID or address'), { key: 'Enter' });
    expect(fake.lookupIdentifier).not.toHaveBeenCalled();
  });

  it('says that a merge replaces details guessed from a PDF, and what a merge does (review M9-01)', async () => {
    const sim = new SimulatedCore({ persist: false });
    const first = sim.getSnapshot().works[0]!.work.id;
    const snap0 = sim.getSnapshot.bind(sim);
    // The same view for the same snapshot, as a store must give.
    let base: ReturnType<typeof snap0> | null = null;
    let view: ReturnType<typeof snap0> | null = null;
    sim.getSnapshot = () => {
      const s = snap0();
      if (s !== base || !view) { base = s; view = { ...s, works: s.works.map((w) => (w.work.id === first ? { ...w, work: { ...w.work, metadataReview: 'pdf' as const } } : w)) }; }
      return view;
    };
    const fake = { lookupIdentifier: vi.fn(async () => found({ kind: 'candidate', matches: [{ workId: first, reason: 'title-author-year', title: 'Guessed title' }] })), applyReferences: vi.fn() };
    renderLib(<IdentifierLookup core={fake as never} onClose={() => {}} />, sim);
    type('10.1234/abc');
    fireEvent.click(screen.getByRole('button', { name: 'Look up' }));
    expect(await screen.findByText(/guessed from its PDF or file name and are not checked: a merge replaces them/)).toBeTruthy();
    expect(screen.getByText(/Merging fills only the details the paper in your library lacks/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Found: Spectral Methods. It may already be in your library.');
  });

  it('keeps the identifier fixed while it is looked up (review M9-06)', async () => {
    let resolve: (v: IdentifierLookupView) => void = () => {};
    setup(() => new Promise((r) => { resolve = r; }));
    type('10.1234/abc');
    fireEvent.click(screen.getByRole('button', { name: 'Look up' }));
    expect(screen.getByLabelText('DOI, arXiv ID or address')).toHaveAttribute('readonly');
    await act(async () => resolve(found()));
    expect(screen.getByLabelText('DOI, arXiv ID or address')).not.toHaveAttribute('readonly');
  });
});
