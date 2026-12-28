import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ZoteroReport } from '@researchbase/domain/biblio/zoteroReport';
import type { DetectedMetadata } from '@researchbase/domain/pdfmeta';
import type { Work } from '@researchbase/domain/types';
import { SimulatedCore } from '../../demo/simulatedCore';
import { PaperDetails } from './PaperDetails';
import { renderLib } from './testHarness';
import { WorkDetailsDialog } from './WorkDetailsDialog';
import { ZoteroReportView } from './ZoteroReport';

// Review R4-1-07 and R4-1-09: what the window shows of a template's values, of where details came from, and of papers
// that Zotero gave with less than their PDF.
type Inner = { personal: { works: Work[] } };
const none: DetectedMetadata = { title: null, titleSource: null, authors: [], authorsSource: null, doi: null, arxivId: null, year: null, venue: null, volume: null, number: null, pages: null, entryType: null, status: null, unsure: {} } as unknown as DetectedMetadata;

describe('what the window says of details read and imported (review R4-1)', () => {
  it('names a value of the PDF that a template printed, and why it was left out', async () => {
    const core = new SimulatedCore({ persist: false });
    const w = (core as unknown as { dev: Inner }).dev.personal.works[0]!;
    vi.spyOn(core, 'readDetails').mockResolvedValue({ ...none, placeholders: [{ field: 'venue', value: 'Conference acronym ’XX', reason: 'the acmart template’s sample conference (“Conference acronym ’XX”)' }] });
    renderLib(<WorkDetailsDialog work={core.getSnapshot().works.find((x) => x.work.id === w.id)!.work} onClose={() => undefined} />, core);
    const list = await screen.findByRole('list', { name: 'Left out of the PDF\'s details' });
    expect(list).toHaveTextContent('Left out, the journal or conference “Conference acronym ’XX”: the acmart template’s sample conference');
  });

  it('shows where each detail came from, folded, and nothing where nothing is recorded', async () => {
    const core = new SimulatedCore({ persist: false });
    const works = (core as unknown as { dev: Inner }).dev.personal.works;
    Object.assign(works[0]!, { fieldSources: { title: 'zotero', authors: 'pdf', doi: 'crossref' } });
    delete (works[1] as { fieldSources?: unknown }).fieldSources;
    (core as unknown as { changed(): void }).changed();
    const { unmount } = renderLib(<PaperDetails workId={works[0]!.id} />, core);
    const table = await screen.findByRole('table', { name: 'Where these details came from' });
    expect(within(table).getByRole('rowheader', { name: 'Title' }).nextSibling).toHaveTextContent('Zotero');
    expect(within(table).getByRole('rowheader', { name: 'Authors' }).nextSibling).toHaveTextContent(/PDF/);
    expect(within(table).getByRole('rowheader', { name: 'DOI' }).nextSibling).toHaveTextContent('Crossref');
    unmount();
  });

  it('offers to compare papers that Zotero gave with empty fields with their PDFs, and changes nothing by itself', async () => {
    const core = new SimulatedCore({ persist: false });
    const withPdf = core.getSnapshot().works.find((w) => w.versions.length > 0 && w.work.workspaceId === core.getSnapshot().works[0]!.work.workspaceId)!;
    const inner = (core as unknown as { dev: Inner }).dev.personal.works.find((w) => w.id === withPdf.work.id);
    if (!inner) throw new Error('the demonstration needs a personal paper with a PDF');
    Object.assign(inner, { authors: [], venue: '' });
    (core as unknown as { changed(): void }).changed();
    const report: ZoteroReport = {
      id: 'zr-1', library: { id: 'users/0', name: 'My Library' }, startedAt: '2026-12-20T10:00:00.000Z', finishedAt: '2026-12-20T10:01:00.000Z', state: 'done', entries: 1, lines: 1, missing: 0,
      asked: { library: 'users/0', collectionKeys: null }, sums: { paper: { new: 1 }, file: {}, note: {}, mark: {}, unreadable: {} }, notes: [],
      rows: [{ key: 'ITEMAAAA', parent: null, kind: 'paper', title: inner.title, result: 'new', reason: '', workId: inner.id }],
    } as unknown as ZoteroReport;
    const before = JSON.stringify(inner);
    renderLib(<ZoteroReportView report={report} onClose={() => undefined} />, core);
    const note = await screen.findByTestId('zotero-sparse');
    expect(note).toHaveTextContent('1 paper came from Zotero with empty authors, year, venue or identifier');
    await act(async () => { fireEvent.click(within(note).getByRole('button', { name: 'Compare with the PDFs…' })); });
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
    expect(JSON.stringify((core as unknown as { dev: Inner }).dev.personal.works.find((w) => w.id === inner.id))).toBe(before);
  });
});
