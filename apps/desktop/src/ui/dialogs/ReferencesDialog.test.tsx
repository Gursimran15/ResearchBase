import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CoreSnapshot, ReferenceDecision, ReferencePlanItem, ReferencePlanView } from '@researchbase/domain/client';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from './testHarness';
import { ReferencesImport } from './ReferencesDialog';

/** Review M5-09: the dialog itself, with the core's two calls replaced by a recording fake. */
/** The simulated library, with the first paper's details marked as read from its PDF and not checked. */
class UncheckedCore extends SimulatedCore {
  private base: CoreSnapshot | null = null;
  private view: CoreSnapshot | null = null;
  override getSnapshot(): CoreSnapshot {
    const s = super.getSnapshot();
    if (s !== this.base || !this.view) {
      this.base = s;
      this.view = { ...s, works: s.works.map((w, k) => (k === 0 ? { ...w, work: { ...w.work, metadataReview: 'pdf' as const } } : w)) };
    }
    return this.view;
  }
}

function setup(plan: (works: string[]) => ReferencePlanView, apply: (planId: string, d: ReferenceDecision[], dest: unknown) => Promise<unknown> = async () => ({ imported: 0, merged: 0, skipped: 0 })) {
  const sim = new UncheckedCore({ persist: false });
  const works = sim.getSnapshot().works.map((w) => w.work.id);
  const fake = {
    planReferences: vi.fn(async (_name: string, _data: ArrayBuffer) => plan(works)),
    applyReferences: vi.fn(apply),
  };
  const onClose = vi.fn();
  renderLib(<ReferencesImport core={fake as never} onClose={onClose} />, sim);
  return { fake, onClose, works, sim };
}

const item = (index: number, over: Partial<ReferencePlanItem>): ReferencePlanItem => ({ index, kind: 'new', title: `Record ${index}`, authors: 'Ruiz', year: 2020, citationKey: `k${index}`, matches: [], keyCollision: [], ...over });
const view = (items: ReferencePlanItem[], over: Partial<ReferencePlanView> = {}): ReferencePlanView => ({
  planId: 'plan-1', fileName: 'refs.bib', format: 'bibtex', formatLabel: 'BibTeX or BibLaTeX',
  counts: { new: items.filter((i) => i.kind === 'new').length, candidate: items.filter((i) => i.kind === 'candidate').length, repeated: items.filter((i) => i.kind === 'repeated').length, keyConflicts: 0 },
  errors: [], warnings: [], items, errorCount: (over.errors ?? []).length, ...over,
});
const choose = (file: File) => fireEvent.change(screen.getByTestId('references-input'), { target: { files: [file] } });
const bib = () => new File(['@article{a, title={A}}'], 'refs.bib');

describe('ReferencesImport (REQ-LIB-02, REQ-LIB-03, REQ-LIB-04)', () => {
  it('counts every entry it cannot read, although it lists the first 500 (review M7-11)', async () => {
    // As the core sends it: 500 named entries and one line for the rest (review M8-07).
    const errors = [
      ...Array.from({ length: 500 }, (_, i) => ({ entry: `“bad${i}”`, message: 'no comma after the key' })),
      { entry: '20 more', message: 'not shown' },
    ];
    setup(() => view([item(0, {})], { errors, errorCount: 520 }));
    choose(bib());
    await screen.findByRole('status');
    expect(screen.getByRole('status').textContent).toMatch(/520 could not be read/);
    const rows = within(screen.getByRole('list', { name: 'Entries that could not be read' })).getAllByRole('listitem');
    expect(rows).toHaveLength(501);
    expect(rows[500]!.textContent).toMatch(/20 more.*not shown/);
  });

  it('shows what the file holds, names the entries it cannot read, and sends only the decisions made', async () => {
    const { fake, onClose, works, sim } = setup((w) => view([
      item(0, {}),
      item(1, { kind: 'candidate', matches: [{ workId: w[0]!, reason: 'doi' }, { workId: w[1]!, reason: 'citation-key' }] }),
      item(2, { kind: 'candidate', matches: [{ workId: w[2]!, reason: 'title-author-year' }] }),
      item(3, { kind: 'repeated', repeatedOf: 0 }),
    ], { errors: [{ entry: '“broken” (line 7)', message: 'a brace is not closed before the next entry' }] }));
    choose(bib());
    await screen.findByRole('status');
    expect(fake.planReferences).toHaveBeenCalledWith('refs.bib', expect.any(ArrayBuffer));
    expect(screen.getByRole('status').textContent).toMatch(/1 new, 2 may already be in your library, 1 repeated in the file, 1 could not be read/);
    expect(within(screen.getByRole('list', { name: 'Entries that could not be read' })).getByText(/“broken” \(line 7\): a brace is not closed/)).toBeTruthy();
    // Candidates are skipped until decided; the reasons are named.
    expect(screen.getByText(/same citation key/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import 1' })).toBeTruthy();
    // Merge record 1 into its second match, and put everything in a project.
    const titleOf = (id: string) => sim.getSnapshot().works.find((x) => x.work.id === id)!.work.title;
    fireEvent.change(screen.getByRole('combobox', { name: 'Decision for Record 1' }), { target: { value: `merge:${works[1]}` } });
    expect(screen.getByRole('combobox', { name: 'Decision for Record 1' }).querySelector('option:checked')!.textContent).toContain(titleOf(works[1]!).slice(0, 40));
    const project = sim.getSnapshot().projects.find((p) => p.workspaceId === sim.getSnapshot().workspaces.find((x) => x.kind === 'personal')!.id)!;
    fireEvent.change(screen.getByLabelText('Add to'), { target: { value: `${project.id}|` } });
    fireEvent.click(screen.getByRole('button', { name: 'Import 2' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(fake.applyReferences).toHaveBeenCalledWith('plan-1', [{ index: 1, action: 'merge', mergeInto: works[1] }], { projectId: project.id, collectionId: null });
  });

  it('applies the choice for all to records without their own, also beyond the rows shown', async () => {
    const { fake, works } = setup((w) => view([
      ...Array.from({ length: 320 }, (_, k) => item(k, { kind: 'candidate', matches: [{ workId: w[k % 3]!, reason: 'doi' }] })),
      item(320, { kind: 'repeated', repeatedOf: 0 }),
      item(321, {}),
    ]));
    choose(bib());
    await screen.findByRole('status');
    expect(screen.getAllByRole('combobox', { name: /^Decision for/ })).toHaveLength(300);
    expect(screen.getByText('And 21 more, decided by the choice for all.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('For all without a choice of their own:'), { target: { value: 'merge' } });
    // Record 5 is imported as new by its own choice; the repeated record cannot merge and stays skipped.
    fireEvent.change(screen.getByRole('combobox', { name: 'Decision for Record 5' }), { target: { value: 'import' } });
    fireEvent.click(screen.getByRole('button', { name: 'Import 321' }));
    await waitFor(() => expect(fake.applyReferences).toHaveBeenCalled());
    const decisions = fake.applyReferences.mock.calls[0]![1];
    expect(decisions).toHaveLength(320);
    expect(decisions.find((d) => d.index === 5)).toEqual({ index: 5, action: 'import' });
    expect(decisions.find((d) => d.index === 319)).toEqual({ index: 319, action: 'merge', mergeInto: works[319 % 3] });
    expect(decisions.some((d) => d.index === 320 || d.index === 321)).toBe(false);
  });

  it('merges in bulk only by DOI or arXiv identifier, and says when a merge would replace unchecked details (review M6-04)', async () => {
    const { fake, works } = setup((w) => view([
      item(0, { kind: 'candidate', matches: [{ workId: w[1]!, reason: 'title-author-year' }, { workId: w[2]!, reason: 'arxiv' }] }),
      item(1, { kind: 'candidate', matches: [{ workId: w[1]!, reason: 'citation-key' }] }),
      item(2, { kind: 'candidate', matches: [{ workId: w[2]!, reason: 'title-author-year' }] }),
      item(3, { kind: 'candidate', matches: [{ workId: w[0]!, reason: 'doi' }] }),
    ]));
    choose(bib());
    await screen.findByRole('status');
    // Only the row whose match is unchecked says so.
    expect(screen.getAllByText(/are not checked: a merge replaces them/)).toHaveLength(1);
    // ...and it is the row of Record 3 (the one matched by DOI to the unchecked paper), not another (review M7-11).
    const rowOf = (name: string) => screen.getByRole('combobox', { name: `Decision for ${name}` }).closest('tr')!.textContent;
    expect(rowOf('Record 3')).toMatch(/not checked/);
    for (const other of ['Record 0', 'Record 1', 'Record 2']) expect(rowOf(other)).not.toMatch(/not checked/);
    fireEvent.change(screen.getByLabelText('For all without a choice of their own:'), { target: { value: 'merge' } });
    fireEvent.click(screen.getByRole('button', { name: 'Import 2' }));
    await waitFor(() => expect(fake.applyReferences).toHaveBeenCalled());
    // Record 0 merges by its arXiv match, not its first (a title match); a key or a title alone is skipped.
    expect(fake.applyReferences.mock.calls[0]![1]).toEqual([
      { index: 0, action: 'merge', mergeInto: works[2] },
      { index: 3, action: 'merge', mergeInto: works[0] },
    ]);
  });

  it('refuses a file over 50 MB without reading it, and keeps the dialog open with the reason when importing fails', async () => {
    const { fake, onClose } = setup(() => view([item(0, {})]), async () => { throw new Error('The paper to merge “A” into is no longer in the library; choose the file again.'); });
    const big = bib();
    Object.defineProperty(big, 'size', { value: 60 * 1024 * 1024 });
    choose(big);
    expect((await screen.findByRole('alert')).textContent).toBe('refs.bib is larger than 50 MB.');
    expect(fake.planReferences).not.toHaveBeenCalled();
    choose(bib());
    await screen.findByRole('status');
    fireEvent.click(screen.getByRole('button', { name: 'Import 1' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/no longer in the library/));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Import 1' })).toHaveProperty('disabled', false);
  });

  it('shows the reason when the core cannot read the file', async () => {
    const sim = new SimulatedCore({ persist: false });
    const fake = { planReferences: vi.fn(async () => { throw new Error('notes.txt is not a BibTeX, BibLaTeX, RIS, CSL-JSON, CSV or ResearchBase JSON file.'); }), applyReferences: vi.fn() };
    renderLib(<ReferencesImport core={fake as never} onClose={() => {}} />, sim);
    choose(new File(['just notes'], 'notes.txt'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/is not a BibTeX/);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
