import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CompletionAnswer, CompletionFound, CompletionPreview, CompletionView } from '@researchbase/domain/library/complete';
import type { Work } from '@researchbase/domain/types';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderWithCore } from '../graph/testUtils';
import { remoteFake } from '../groups/testCore';
import { CheckDetailsDialog } from './CheckDetailsDialog';
import { LookUpDialog } from './LookUpDialog';
import { StatusDialog } from './StatusDialog';

// Completing papers in the table of details (REQ-LIB-11, U-11). The core is a fake: what it sends is tested in completion.test.ts.
const base = new SimulatedCore({ persist: false }).getSnapshot();
const ada = { given: 'Ada', family: 'Example' };
const paper = (i: number, o: Partial<Work>) => ({ ...base.works[i]!, versions: [], work: { ...base.works[i]!.work, id: `p${i}`, authors: [ada], year: 2020, venue: '', entryType: 'misc' as const, abstract: '', doi: undefined, arxiv: undefined, url: undefined, volume: undefined, number: undefined, pages: undefined, publisher: undefined, series: undefined, editors: undefined, metadataReview: undefined, ...o } });
const works = [paper(0, { title: 'Sieves of sand', status: 'published', statusConfirmed: { status: 'published', at: 'x' } }), paper(1, { title: 'Sieves of glass', status: 'unknown', statusConfirmed: undefined })];
const PREVIEW: CompletionPreview = {
  id: 'c1', withheld: [{ workId: 'p9', title: 'A secret draft', why: 'it is not public' }],
  asks: [{ workId: 'p0', title: 'Sieves of sand', how: 'title', value: 'Sieves of sand', to: ['Crossref', 'OpenAlex'], ticked: true }, { workId: 'p1', title: 'Sieves of glass', how: 'title', value: 'Sieves of glass', to: ['Crossref', 'OpenAlex'], ticked: false }],
};
const answer = (o: Partial<CompletionAnswer> = {}): CompletionAnswer => ({ source: 'Crossref', sure: true, doubts: [], retracted: false, record: { entryType: 'article', title: 'Sieves of sand', authors: [ada], year: 2020, venue: 'Journal of Sieves', volume: '7', doi: '10.5555/w1', abstract: '', citationKey: '', status: 'published', tags: [] }, ...o });
const of = (workId: string, o: Partial<CompletionFound>): CompletionFound => ({ workId, how: 'title', state: 'found', message: '', answers: [answer()], ...o });
const nothing: CompletionView = { running: false, done: 0, total: 0, found: [] };

function show(lookUp: boolean, views: CompletionView[]) {
  const calls = {
    previewCompletion: vi.fn(async () => PREVIEW), startCompletion: vi.fn(async () => nothing), stopCompletion: vi.fn(async () => undefined), forgetCompletion: vi.fn(async () => undefined), saveDetails: vi.fn(async () => undefined),
    completion: vi.fn(async () => (views.length > 1 ? views.shift()! : views[0]!)), readDetails: vi.fn(async () => null),
  };
  renderWithCore(<CheckDetailsDialog workIds={['p0', 'p1']} {...(lookUp ? { lookUp } : {})} onClose={() => undefined} />, remoteFake({ works, capabilities: { ...base.capabilities, identifierLookup: true } } as never, calls) as never);
  return calls;
}
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };

describe('looking papers up', () => {
  it('shows every title before it is sent; one that nobody called public is not ticked, and what stays here is named', async () => {
    const calls = show(true, [nothing]);
    const titles = await screen.findByRole('list', { name: 'Titles to send' });
    expect(within(titles).getAllByRole('checkbox').map((c) => (c as HTMLInputElement).checked)).toEqual([true, false]);
    expect(screen.getByText(/A title can give away unpublished work/)).toBeInTheDocument();
    expect(screen.getByText(/to Crossref \(api.crossref.org\) and, where that finds nothing sure, to OpenAlex/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Not sent' })).toHaveTextContent('A secret draft (it is not public)');
    expect(calls.startCompletion).not.toHaveBeenCalled();
    await click('Look up 1 paper');
    expect(calls.startCompletion).toHaveBeenCalledExactlyOnceWith('c1', ['p0']);
    // Back in the table.
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  it('fills in what surely matches in one step, shows what would replace what, and saves only then', async () => {
    const calls = show(false, [{ running: true, done: 0, total: 1, found: [] }, { running: false, done: 1, total: 1, found: [of('p0', {})] }]);
    expect(await screen.findByText(/Looking up: 0 of 1/)).toBeInTheDocument();
    const said = await screen.findByRole('group', { name: 'Crossref about Sieves of sand' }, { timeout: 3000 });
    expect(said).toHaveTextContent('journal or conference: Journal of Sieves');
    await click('Fill in what is missing or unchecked');
    expect(screen.getByLabelText('Journal or conference of Sieves of sand')).toHaveValue('Journal of Sieves');
    expect(screen.getByText(/Also to save: volume 7 · DOI 10.5555\/w1/)).toBeInTheDocument();
    expect(calls.saveDetails).not.toHaveBeenCalled();
    await click('Save 1 paper');
    expect(calls.saveDetails).toHaveBeenCalledWith([{ workId: 'p0', patch: expect.objectContaining({ venue: 'Journal of Sieves', volume: '7', doi: '10.5555/w1', entryType: 'article', title: 'Sieves of sand' }) }]);
    await waitFor(() => expect(calls.forgetCompletion).toHaveBeenCalledWith(['p0']));
  });

  it('a candidate says what speaks against it and is never filled in with the others; an unknown identifier leads on to the title', async () => {
    const other = answer({ sure: false, doubts: ['The year is 2017 there and 2020 here. It may be another version.'], record: { ...answer().record, year: 2017 } });
    const calls = show(false, [{ running: false, done: 2, total: 2, found: [of('p0', { answers: [other] }), of('p1', { how: 'doi', state: 'nothing', message: 'Crossref has no record of 10.5555/x.', answers: [] })] }]);
    const said = await screen.findByRole('group', { name: 'Crossref about Sieves of sand' });
    expect(said).toHaveTextContent('It may be another version.');
    expect(said).toHaveTextContent('year: 2017 (here: 2020)');
    expect(screen.queryByRole('button', { name: /Fill in what is missing/ })).toBeNull();
    await click('Use the year from Crossref: 2017');
    expect(screen.getByLabelText('Year of Sieves of sand')).toHaveValue('2017');
    await click('This is not Sieves of sand');
    expect(calls.forgetCompletion).toHaveBeenCalledWith(['p0']);
    await click('Look it up by title…');
    expect(calls.previewCompletion).toHaveBeenCalledWith(['p1'], true);
  });
});

describe('where a DOI is sent (review R4-1-05, R4-1b-06)', () => {
  it('names Crossref with its address, and doi.org for a DOI that Crossref does not know', async () => {
    const preview: CompletionPreview = { id: 'c2', withheld: [], asks: [{ workId: 'p0', title: 'Sieves of sand', how: 'doi', value: '10.5555/w1', to: ['Crossref', 'doi.org'], ticked: true }] };
    const online = { previewCompletion: vi.fn(async () => preview), startCompletion: vi.fn(async () => nothing) };
    renderWithCore(<LookUpDialog core={online as never} workIds={['p0']} titles={false} onStart={() => undefined} onClose={() => undefined} />, remoteFake({ works, capabilities: { ...base.capabilities, identifierLookup: true } } as never, online) as never);
    expect(await screen.findByText(/Only the identifier is sent, to Crossref \(api\.crossref\.org\); a DOI that Crossref does not know goes on to doi\.org, which says only whether it is registered\./)).toBeInTheDocument();
    expect(screen.queryByText(/doi\.org \(doi\.org\)/)).toBeNull();
  });
});

describe('the question which papers are unpublished', () => {
  it('ticks none beforehand, and sets only those that are ticked', async () => {
    const calls = { setPublicationStatus: vi.fn(async () => undefined) };
    renderWithCore(<StatusDialog unpublished works={works.map((w) => w.work)} onClose={() => undefined} />, remoteFake({ works } as never, calls) as never);
    expect(screen.getByRole('button', { name: 'Tick the papers' })).toBeDisabled();
    fireEvent.click(within(screen.getByRole('list', { name: 'Which papers' })).getByRole('checkbox', { name: /Sieves of glass/ }));
    await click(/^Set 1 paper to/);
    expect(calls.setPublicationStatus).toHaveBeenCalledWith(['p1'], 'unpublished');
  });
});
