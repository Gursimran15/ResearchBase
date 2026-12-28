import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { WorkPatch } from '@researchbase/domain/client';
import type { Id, Work } from '@researchbase/domain/types';
import { SimulatedCore } from '../../demo/simulatedCore';
import { withKeys } from './common';
import { ExportDialog } from './ExportDialog';
import { MergeDialog } from './MergeDialog';
import { PaperAiRule, PaperDetails } from './PaperDetails';
import { StatusDialog } from './StatusDialog';
import { renderLib } from './testHarness';
import { WorkDetailsDialog } from './WorkDetailsDialog';

const AT = '2026-12-20T08:00:00.000Z';
type Inner = { personal: { works: Work[] } };
/** The demonstration with the first papers of its personal library set as a test needs them. */
function library(...changes: Partial<Work>[]): { core: SimulatedCore; ids: Id[]; work: (id: Id) => Work } {
  const core = new SimulatedCore({ persist: false });
  const works = (core as unknown as { dev: Inner }).dev.personal.works;
  const ids = changes.map((c, i) => { const w = works[i]!; delete w.statusConfirmed; Object.assign(w, c); return w.id; });
  (core as unknown as { changed(): void }).changed();
  return { core, ids, work: (id) => core.getSnapshot().works.find((w) => w.work.id === id)!.work };
}
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };

describe('merging two records (U-01, U-36)', () => {
  it('shows every field of both with its source, never “null”, and sends only what was chosen', async () => {
    const { core, ids: [a, b] } = library(
      { title: 'A cache', year: null, venue: '', importedFrom: 'pdf', status: 'unknown', addedAt: '2026-01-01', metadataReview: 'file-name' },
      { title: 'A Cache That Learns', year: 2021, venue: 'Journal of Examples', importedFrom: 'bibtex', status: 'published', addedAt: '2026-01-02', metadataReview: undefined },
    );
    const merge = vi.spyOn(core, 'mergeDuplicates').mockResolvedValue();
    const onClose = vi.fn();
    renderLib(<MergeDialog a={a!} b={b!} onClose={onClose} />, core);
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).not.toMatch(/null|undefined/);
    const heads = within(dialog).getAllByRole('columnheader').map((h) => h.textContent);
    expect(heads[1]).toMatch(/^From BibTeX/);
    expect(heads[2]).toMatch(/^From a PDF/);
    expect(within(dialog).getByRole('radio', { name: /^Year: 2021/ })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /^Title: A Cache That Learns/ })).toBeChecked();
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Title: A cache,/ }));
    await click('Merge into one paper');
    // The record with checked details is kept, though the other was added first.
    expect(merge).toHaveBeenCalledWith(b, a, { title: 'other' });
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the stricter status, and warns before a person takes the other', async () => {
    const { core, ids: [a, b] } = library({ status: 'unpublished', statusConfirmed: { status: 'unpublished', at: AT } }, { status: 'published', statusConfirmed: { status: 'published', at: AT } });
    renderLib(<MergeDialog a={a!} b={b!} onClose={() => undefined} />, core);
    expect(screen.getByRole('radio', { name: /^Publication status: Unpublished/ })).toBeChecked();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /^Publication status: Published/ }));
    expect(screen.getByRole('alert')).toHaveTextContent(/it is not public.*cloud model/);
  });

  it('says why a merge was refused and stays open', async () => {
    const { core, ids: [a, b] } = library({}, {});
    vi.spyOn(core, 'mergeDuplicates').mockRejectedValue(new Error('Not now.'));
    const onClose = vi.fn();
    renderLib(<MergeDialog a={a!} b={b!} onClose={onClose} />, core);
    await click('Merge into one paper');
    expect(screen.getByRole('alert')).toHaveTextContent('Not now.');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('a status counts only once a person said it (U-24)', () => {
  it('saving other details does not confirm it; the box does, and so does another choice', async () => {
    const { core, ids: [a], work } = library({ status: 'published' });
    const update = vi.spyOn(core, 'updateWork').mockResolvedValue();
    const save = async (change?: () => void) => {
      const { unmount } = renderLib(<WorkDetailsDialog work={work(a!)} onClose={() => undefined} />, core);
      change?.();
      await click('Save details');
      unmount();
      return update.mock.lastCall![1];
    };
    expect(await save()).not.toHaveProperty('status');
    expect(await save(() => fireEvent.click(screen.getByRole('checkbox', { name: /^I checked the status/ })))).toMatchObject({ status: 'published' });
    expect(await save(() => fireEvent.change(screen.getByLabelText('Publication status'), { target: { value: 'preprint' } }))).toMatchObject({ status: 'preprint' });
  });

  it('a group’s paper gets the confirmation with what was seen, and nothing when nothing changed', async () => {
    const { core, ids: [a], work } = library({ status: 'published' });
    const sent: [WorkPatch, WorkPatch][] = [];
    const show = () => renderLib(<WorkDetailsDialog work={work(a!)} onClose={() => undefined} save={async (p, s) => { sent.push([p, s]); }} />, core);
    const first = show();
    await click('Save details');
    expect(sent).toEqual([]);
    first.unmount();
    show();
    fireEvent.click(screen.getByRole('checkbox', { name: /^I checked the status/ }));
    await click('Save details');
    expect(sent).toEqual([[{ status: 'published' }, { status: 'published' }]]);
  });

  it('the details say so, and confirm with one click', async () => {
    const { core, ids: [a], work } = library({ status: 'preprint' });
    renderLib(<PaperDetails workId={a!} />, core);
    expect(screen.getByText(/nobody has confirmed this yet/)).toBeInTheDocument();
    await click('Confirm status');
    expect(work(a!).statusConfirmed?.status).toBe('preprint');
    expect(screen.queryByText(/nobody has confirmed this yet/)).toBeNull();
  });

  it('the rule for AI names the reason', () => {
    render(<PaperAiRule core={{ setPaperAiRule: vi.fn() }} work={{ id: 'w', status: 'published' }} />);
    expect((screen.getByLabelText('AI for this paper') as HTMLSelectElement).options[0]!.textContent).toBe('Only a model on this computer: nobody has confirmed that it is public');
  });

  it('many at once: each as it is, and one status for all only with those named that are not public', async () => {
    const { core, ids, work } = library({ status: 'published' }, { status: 'unknown' }, { status: 'unpublished', title: 'A secret draft' });
    const set = vi.spyOn(core, 'setPublicationStatus').mockResolvedValue();
    renderLib(<StatusDialog works={ids.map(work)} onClose={() => undefined} />, core);
    expect(screen.getByText(/1 published, 1 unpublished; 1 without a status stay as they are/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    await click('Confirm 2 papers');
    expect(set).toHaveBeenLastCalledWith([ids[0], ids[2]], null);
  });

  it('chooses nothing for the person where no status waits for their word (M51-12)', async () => {
    const { core, ids, work } = library({ status: 'unknown', title: 'A new draft' });
    renderLib(<StatusDialog works={ids.map(work)} onClose={() => undefined} />, core);
    for (const r of screen.getAllByRole('radio')) expect(r).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Choose a status' })).toBeDisabled();
    expect(screen.getByText(/A new draft/)).toBeInTheDocument();
  });

  it('warns before papers that are not public are set to published', () => {
    const { core, ids, work } = library({ status: 'published' }, { status: 'unpublished', title: 'A secret draft' });
    renderLib(<StatusDialog works={ids.map(work)} onClose={() => undefined} />, core);
    fireEvent.click(screen.getByRole('radio', { name: 'All: Published' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/1 paper among these is marked as not public: “A secret draft”/);
  });
});

describe('a key that left for a document stays (U-31, U-37)', () => {
  it('copying an export stores the key it proposed, which no other paper has', async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
    const authors = [{ given: 'Ana', family: 'Ruiz' }];
    const { core, ids: [a], work } = library(
      { citationKey: '', keyAliases: [], title: 'Caches again', year: 2020, authors },
      { citationKey: 'Ruiz2020Caches', keyAliases: ['ruiz2020caches', 'ruiz2020cachesa'], title: 'Caches', year: 2020, authors },
    );
    renderLib(<ExportDialog workIds={[a!]} onClose={() => undefined} />, core);
    const shown = /@\w+\{([^,]+),/.exec(screen.getByTestId('export-preview').textContent!)![1]!;
    expect(['ruiz2020caches', 'ruiz2020cachesa']).not.toContain(shown.toLowerCase());
    expect(work(a!).citationKey).toBe('');
    await click('Copy');
    expect(work(a!).citationKey).toBe(shown);
  });

  it('a better key is offered once the authors are known, and the old one goes on working', async () => {
    const { core, ids: [a], work } = library({ citationKey: 'anon2020caches', keySource: 'researchbase', keyAliases: [], title: 'Caches', year: 2020, authors: [{ given: 'Ana', family: 'Ruiz' }] });
    renderLib(<PaperDetails workId={a!} />, core);
    await click('Use it');
    expect(work(a!).citationKey).toMatch(/^ruiz2020/i);
    expect(work(a!).keyAliases).toContain('anon2020caches');
  });
});

describe('withKeys: what is handed out has a key, and keeps it (U-34, U-37)', () => {
  it('stores one for papers without, none twice, and takes the one a paper got since it was read', async () => {
    const authors = [{ given: 'Ana', family: 'Ruiz' }];
    const { core, ids, work } = library({ citationKey: '', title: 'Caches', year: 2020, authors }, { citationKey: '', title: 'Caches', year: 2020, authors }, { citationKey: 'mine2019' });
    const stale = ids.map(work);
    const first = await withKeys(core, core.getSnapshot(), stale);
    const keys = first.map((w) => w.citationKey);
    expect(keys.every(Boolean)).toBe(true);
    expect(new Set(keys.map((k) => k.toLowerCase())).size).toBe(3);
    expect(keys[2]).toBe('mine2019');
    expect(ids.map((id) => work(id).citationKey)).toEqual(keys);
    const store = vi.spyOn(core, 'persistProposedKeys');
    expect((await withKeys(core, core.getSnapshot(), stale)).map((w) => w.citationKey)).toEqual(keys);
    expect(store).not.toHaveBeenCalled();
  });
});

describe('one paper for a record and its PDF (U-09, U-32)', () => {
  it('two records that share nothing can be merged, with a warning; two with one title need none', () => {
    const { core, ids: [a, b, c] } = library({ title: 'One thing', doi: '10.1234/a', arxiv: undefined }, { title: 'Another thing', doi: '10.1234/b', arxiv: undefined }, { title: 'One Thing!', doi: undefined, arxiv: undefined });
    const first = renderLib(<MergeDialog a={a!} b={b!} onClose={() => undefined} />, core);
    expect(screen.getByRole('note')).toHaveTextContent('Nothing in these records says that they are one paper');
    first.unmount();
    renderLib(<MergeDialog a={a!} b={c!} onClose={() => undefined} />, core);
    expect(screen.queryByText(/Nothing in these records/)).toBeNull();
  });
});
