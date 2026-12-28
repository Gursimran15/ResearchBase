import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DetectedMetadata } from '@researchbase/domain/pdfmeta';
import type { Id, Work } from '@researchbase/domain/types';
import { SimulatedCore } from '../../demo/simulatedCore';
import { CheckDetailsDialog } from './CheckDetailsDialog';
import { PaperDetails } from './PaperDetails';
import { TagDialog } from './TagDialog';
import { renderLib } from './testHarness';
import { WorkDetailsDialog } from './WorkDetailsDialog';

type Inner = { personal: { works: Work[] } };
/** The demonstration, with the first papers of its personal library set as a test needs them. */
function library(...changes: Partial<Work>[]) {
  const core = new SimulatedCore({ persist: false });
  const works = (core as unknown as { dev: Inner }).dev.personal.works;
  const ids = changes.map((c, i) => Object.assign(works[i]!, c).id);
  (core as unknown as { changed(): void }).changed();
  return { core, ids, work: (id: Id) => core.getSnapshot().works.find((w) => w.work.id === id)!.work };
}
const found = (o: Partial<DetectedMetadata>): DetectedMetadata => ({ title: null, titleSource: null, authors: [], authorsSource: null, doi: null, arxivId: null, year: null, venue: null, volume: null, number: null, pages: null, entryType: null, status: null, unsure: {}, ...o });
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('checking the details of many papers in one table', () => {
  it('saves only ticked papers; a corrected one is ticked by itself; the rest stay unchecked', async () => {
    const { core, ids: [a, b, c], work } = library({ title: 'One', year: null, metadataReview: 'pdf' }, { title: 'Two', metadataReview: 'pdf' }, { title: 'Three', metadataReview: 'file-name' });
    const onClose = vi.fn();
    renderLib(<CheckDetailsDialog workIds={[a!, b!, c!]} onClose={onClose} />, core);
    expect(screen.getByRole('button', { name: 'Tick the papers to save' })).toBeDisabled();
    type('Year of One', '2020');
    type('Authors of One', 'Example, Ada\nSample, Ben');
    type('Journal or conference of One', 'Journal of Sieves');
    fireEvent.change(screen.getByLabelText('Type of One'), { target: { value: 'book' } });
    fireEvent.click(screen.getByLabelText('Save Two'));
    await click('Save 2 papers');
    expect(work(a!)).toMatchObject({ year: 2020, venue: 'Journal of Sieves', entryType: 'book', authors: [{ given: 'Ada', family: 'Example' }, { given: 'Ben', family: 'Sample' }] });
    expect([a, b, c].map((id) => work(id!).metadataReview)).toEqual([undefined, undefined, 'file-name']);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Title of One')).toBeNull();
    fireEvent.click(screen.getByLabelText('Tick all papers on this page'));
    await click('Save 1 paper');
    expect(onClose).toHaveBeenCalled();
  });

  it('does not save what cannot be right, and says what is wrong', async () => {
    const { core, ids } = library({ title: 'One', metadataReview: 'pdf' });
    renderLib(<CheckDetailsDialog workIds={ids} onClose={() => undefined} />, core);
    type('Year of One', '20x4');
    expect(screen.getByRole('button', { name: 'Save 1 paper' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/whole number/);
  });

  it('offers what the PDF gives: unsure values by name, and for a checked paper only what it lacks', async () => {
    const { core, ids: [a, b], work } = library(
      { title: 'scan 0042', authors: [], year: null, venue: '', doi: undefined, metadataReview: 'file-name' },
      { title: 'My title', authors: [{ given: 'Ada', family: 'Example' }], year: null, venue: 'Mine', doi: undefined, metadataReview: undefined },
    );
    vi.spyOn(core, 'readDetails').mockImplementation(async (id) => (id === a ? found({ unsure: { title: 'Sieves of Sand', authors: [{ given: 'Ada', family: 'Example' }] } }) : found({ title: 'Their Title', year: 2021, venue: 'Theirs', doi: '10.1234/x' })));
    renderLib(<CheckDetailsDialog workIds={[a!, b!]} onClose={() => undefined} />, core);
    const rows = screen.getAllByRole('row').slice(1);
    await waitFor(() => expect(within(rows[0]!).getByText('Sieves of Sand')).toBeInTheDocument());
    expect(rows[0]).toHaveTextContent('Perhaps the title:');
    await waitFor(() => expect(within(rows[1]!).getByText('2021')).toBeInTheDocument());
    expect(rows[1]).not.toHaveTextContent(/Their Title|Theirs/);
    await click('Use the title from the PDF: Sieves of Sand');
    await click('Use the authors from the PDF: Ada Example');
    await click('Use the DOI from the PDF: 10.1234/x');
    expect(screen.queryByText('Sieves of Sand', { selector: 'li' })).toBeNull();
    await click('Save 2 papers');
    expect(work(a!)).toMatchObject({ title: 'Sieves of Sand', authors: [{ given: 'Ada', family: 'Example' }] });
    expect(work(b!)).toMatchObject({ title: 'My title', venue: 'Mine', doi: '10.1234/x', year: null });
  });

  it('shows twenty at a time and says what is ticked elsewhere', async () => {
    const core = new SimulatedCore({ persist: false });
    const ids = core.getSnapshot().works.map((w) => w.work.id).slice(0, 23);
    expect(ids).toHaveLength(23);
    renderLib(<CheckDetailsDialog workIds={ids} onClose={() => undefined} />, core);
    expect(screen.getAllByRole('row')).toHaveLength(21);
    fireEvent.click(screen.getByLabelText('Tick all papers on this page'));
    await click('Next');
    expect(screen.getAllByRole('row')).toHaveLength(4);
    expect(screen.getByText(/20 ticked papers on other pages are not saved yet/)).toBeInTheDocument();
  });

  it('reads the PDFs again and says what that changed', async () => {
    const { core, ids } = library({ title: 'One', metadataReview: 'pdf' }, { title: 'Two' }, { title: 'Three' });
    vi.spyOn(core, 'readDetailsAgain').mockResolvedValue({ changed: [ids[0]!], same: 0, noText: 1, checked: 1 });
    renderLib(<CheckDetailsDialog workIds={ids} onClose={() => undefined} />, core);
    await click('Read the PDFs again');
    expect(screen.getByText(/1 paper changed\. 1 paper left as checked.*1 paper without a PDF/)).toBeInTheDocument();
  });
});

describe('the details of one paper', () => {
  it('takes a value of the PDF into the form, which saves nothing before the person does', async () => {
    const { core, ids: [a], work } = library({ title: 'One', authors: [], year: null, venue: '', entryType: 'misc', volume: undefined });
    vi.spyOn(core, 'readDetails').mockResolvedValue(found({ year: 2021, venue: 'Journal of Sieves', volume: '7', entryType: 'article' }));
    renderLib(<WorkDetailsDialog work={work(a!)} onClose={() => undefined} />, core);
    await waitFor(() => expect(screen.getByText('Journal of Sieves')).toBeInTheDocument());
    for (const n of ['Use the year from the PDF: 2021', 'Use the journal or conference from the PDF: Journal of Sieves', 'Use the volume from the PDF: 7', 'Use the type from the PDF: Journal article']) await click(n);
    expect(screen.queryByRole('list', { name: 'From the PDF' })).toBeNull();
    expect(work(a!).year).toBeNull();
    await click('Save details');
    expect(work(a!)).toMatchObject({ year: 2021, venue: 'Journal of Sieves', volume: '7', entryType: 'article' });
  });

  it('removes a tag from the paper, and asks before it takes a PDF off', async () => {
    const { core, ids: [a], work } = library({ title: 'One' });
    await core.setTags([a!], ['sand']);
    const off = vi.spyOn(core, 'takeOffPdf').mockResolvedValue('new');
    renderLib(<PaperDetails workId={a!} />, core);
    await click('Remove the tag sand');
    expect(work(a!).tags.map((t) => core.getSnapshot().tags.find((x) => x.id === t)!.name)).not.toContain('sand');
    fireEvent.click(screen.getAllByRole('button', { name: 'Not this paper’s PDF?' })[0]!);
    expect(off).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent('Nothing is deleted');
    await click('Take it off');
    expect(off).toHaveBeenCalledTimes(1);
  });
});

describe('tags of the whole library', () => {
  it('are renamed, joined, and deleted after a question', async () => {
    const { core, ids } = library({}, {});
    await core.setTags(ids, ['sand']);
    await core.setTags([ids[0]!], ['glass']);
    const names = () => core.getSnapshot().tags.map((t) => t.name);
    renderLib(<TagDialog workIds={[]} onClose={() => undefined} />, core);
    const row = (name: string) => within(screen.getByLabelText(`Name of the tag ${name}`).closest('li')!);
    fireEvent.change(screen.getByLabelText('Name of the tag sand'), { target: { value: 'Glass' } });
    expect(row('sand').getByRole('button', { name: 'Join with “glass”' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Name of the tag sand'), { target: { value: 'quartz' } });
    await act(async () => { fireEvent.click(row('sand').getByRole('button', { name: 'Rename' })); });
    expect(names()).toContain('quartz');
    await click('Delete the tag quartz');
    expect(names()).toContain('quartz');
    await click('Delete the tag');
    expect(names()).not.toContain('quartz');
  });
});
