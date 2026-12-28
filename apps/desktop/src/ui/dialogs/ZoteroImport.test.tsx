import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ZoteroReport } from '@researchbase/domain/biblio/zoteroReport';
import type { ZoteroLibraryView, ZoteroPlanRow, ZoteroPlanView } from '@researchbase/domain/biblio/zoteroView';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from './testHarness';
import { measureText, readLine, WARNINGS_SHOWN, ZoteroImport, type ZoteroCalls } from './ZoteroImport';

// The application's Zotero dialog with the core's calls replaced by a recording fake (D-55).
const LIBS: ZoteroLibraryView[] = [
  { id: 'users/0', name: 'My Library', kind: 'personal', warnings: [], collections: [{ key: 'COLLAAAA', name: 'Thesis', children: [{ key: 'COLLBBBB', name: 'Methods', children: [] }] }, { key: 'COLLCCCC', name: 'Other', children: [] }] },
  { id: 'groups/77', name: 'Synthetic group', kind: 'group', warnings: [], collections: [] },
];
const row = (itemKey: string, over: Partial<ZoteroPlanRow>): ZoteroPlanRow => ({ itemKey, kind: 'new', title: `Item ${itemKey}`, authors: 'Ruiz', year: 2021, citationKey: '', keyNote: null, matches: [], workId: null, changes: [], kept: [], notes: 0, attachments: 0, pdfs: 0, annotations: 0, ...over });
const view = (rows: ZoteroPlanRow[], warnings: string[] = []): ZoteroPlanView => ({
  planId: 'zp-1', library: { id: 'users/0', name: 'My Library', kind: 'personal' }, rows, warnings,
  counts: { new: rows.filter((r) => r.kind === 'new').length, update: rows.filter((r) => r.kind === 'update').length, unchanged: rows.filter((r) => r.kind === 'unchanged').length, candidate: rows.filter((r) => r.kind === 'candidate').length, removed: rows.filter((r) => r.kind === 'removed-at-source').length, inTrash: rows.filter((r) => r.kind === 'in-trash').length, notes: 1, attachments: 0, standaloneNotes: 0, keyConflicts: 0, skippedMalformed: 0, pdfs: 0, annotations: 0, erased: rows.filter((r) => r.kind === 'erased').length, bare: rows.filter((r) => r.bare).length },
  entries: rows.length, folders: { stored: null, linked: [] }, files: {}, others: [], before: null,
});
const REPORT: ZoteroReport = {
  id: 'zr-1', library: { id: 'users/0', name: 'My Library' }, startedAt: '2026-12-20T10:00:00.000Z', finishedAt: '2026-12-20T10:01:00.000Z', state: 'done', entries: 3, lines: 3, missing: 1, asked: { library: 'users/0', collectionKeys: null }, notes: [],
  sums: { paper: { new: 1, waiting: 1 }, file: { failed: 1 }, note: {}, mark: {}, unreadable: {} },
  rows: [
    { key: 'ITEMAAAA', parent: null, kind: 'paper', title: 'Sieves of Sand', result: 'new', reason: '', folders: ['Thesis / Methods'] },
    { key: 'FILEAAAA', parent: 'ITEMAAAA', kind: 'file', title: 'a.pdf', result: 'failed', file: 'not-here', reason: 'The file is not on this computer.' },
    { key: 'ITEMBBBB', parent: null, kind: 'paper', title: 'Sieves of Glass', result: 'waiting', reason: 'It may be a paper you have: the DOI is the same.' },
  ],
};

function setup(calls: Partial<ZoteroCalls> = {}, sim = new SimulatedCore({ persist: false })) {
  const fake = {
    zoteroLibraries: vi.fn(async () => LIBS),
    planZotero: vi.fn(async () => view([row('ITEMAAAA', { keyNote: 'The key “k” is already used by another paper.' }), row('ITEMBBBB', { kind: 'candidate', matches: [{ workId: 'w1', reason: 'doi', sure: true, title: 'Old copy' }], suggest: 'w1' }), row('ITEMCCCC', { kind: 'update', changes: ['title'], kept: [{ field: 'venue', local: 'Mine', source: 'Theirs' }] })], ['The folders around “A” form a circle.'])),
    applyZotero: vi.fn(async () => ({ imported: 1, merged: 0, updated: 1, removed: 0, skipped: 1, notes: 0, folders: 2, files: 1, marks: 0, pages: 0, waiting: 0, reportId: 'zr-1' })),
    compareZotero: vi.fn<ZoteroCalls['compareZotero']>(async () => view([row('ITEMAAAA', {})])),
    zoteroProgress: vi.fn<ZoteroCalls['zoteroProgress']>(async () => null), stopZotero: vi.fn(async () => undefined), zoteroReports: vi.fn<ZoteroCalls['zoteroReports']>(async () => []), zoteroReport: vi.fn(async () => REPORT),
    ...calls,
  };
  const onClose = vi.fn();
  renderLib(<ZoteroImport core={fake} onClose={onClose} />, sim);
  return { fake, onClose, sim };
}

const preview = async () => {
  fireEvent.click(within(await screen.findByRole('list', { name: 'Zotero collections' })).getByRole('checkbox', { name: /Other/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  await screen.findByRole('status');
};

describe('ZoteroImport: the connection check, the read and its measurement (Run 4 W2)', () => {
  it('says whether Zotero can be read before anything is chosen, with a way to check again', async () => {
    const zoteroCheck = vi.fn(async () => ({ state: 'api-off' as const, message: 'Zotero is running, but its local API is off. In Zotero’s settings (Edit, then Settings, then Advanced), tick “Allow other applications on this computer to communicate with Zotero”, then check again.', entries: null, ms: 12 }));
    setup({ zoteroCheck });
    expect((await screen.findByTestId('zotero-check')).textContent).toMatch(/local API is off/);
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(zoteroCheck).toHaveBeenCalledTimes(2));
  });

  it('shows the read’s progress while previewing, and stops it on request', async () => {
    let finish: (v: ZoteroPlanView) => void = () => {};
    const stopZoteroRead = vi.fn(async () => undefined);
    setup({
      planZotero: vi.fn(() => new Promise<ZoteroPlanView>((ok) => { finish = ok; })),
      zoteroReadProgress: vi.fn(async () => ({ phase: 'entries' as const, read: 1200, total: 12345, asking: 'entries 1,201 to 1,300', stopping: false })),
      stopZoteroRead,
    });
    fireEvent.click(within(await screen.findByRole('list', { name: 'Zotero collections' })).getByRole('checkbox', { name: /Other/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect((await screen.findByTestId('zotero-reading')).textContent).toMatch(/Reading Zotero: 1,200 of 12,345 entries/);
    fireEvent.click(within(screen.getByTestId('zotero-reading')).getByRole('button', { name: 'Stop' }));
    expect(stopZoteroRead).toHaveBeenCalled();
    finish(view([row('ITEMAAAA', {})]));
    await waitFor(() => expect(screen.queryByTestId('zotero-reading')).toBeNull());
  });

  it('closing the window during a read stops the read (review R4-1-14, R4-1b-06)', async () => {
    const stopZoteroRead = vi.fn(async () => undefined);
    setup({ planZotero: vi.fn(() => new Promise<ZoteroPlanView>(() => {})), zoteroReadProgress: vi.fn(async () => ({ phase: 'entries' as const, read: 10, total: 100, asking: 'entries 1 to 100', stopping: false })), stopZoteroRead });
    fireEvent.click(within(await screen.findByRole('list', { name: 'Zotero collections' })).getByRole('checkbox', { name: /Other/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByTestId('zotero-reading');
    expect(stopZoteroRead).not.toHaveBeenCalled();
    cleanup();
    expect(stopZoteroRead).toHaveBeenCalledTimes(1);
  });

  it('closing it without a read stops nothing', async () => {
    const stopZoteroRead = vi.fn(async () => undefined);
    setup({ stopZoteroRead });
    await screen.findByRole('list', { name: 'Zotero collections' });
    cleanup();
    expect(stopZoteroRead).not.toHaveBeenCalled();
  });

  it('a value of one’s own that Zotero no longer has is said to be kept, and that Zotero has none now (review R4-1b-06)', async () => {
    setup({ planZotero: vi.fn(async () => view([row('ITEMCCCC', { kind: 'update', changes: ['title'], kept: [{ field: 'venue', local: 'Mine', source: null }] })])) });
    await preview();
    expect(await screen.findByText(/“Mine” is kept; Zotero has none now\./)).toBeInTheDocument();
  });

  it('words a retry, and writes a measurement as counts and times only', () => {
    expect(readLine({ phase: 'entries', read: 3000, total: 12345, asking: 'entries 3,001 to 3,100', retry: { attempt: 2, seconds: 30 }, stopping: false })).toBe('Reading Zotero: 3,000 of 12,345 entries. Zotero is slow: trying entries 3,001 to 3,100 again (try 2, waiting up to 30 s).');
    const text = measureText({ timings: [{ what: 'users/0/items: entries 1 to 100', ms: 812, status: 200, entries: 100 }], entries: 100, ms: 900, slowest: 812, failed: null });
    expect(text).toBe('Zotero read: 100 entries, 1 requests, 0.9 s, slowest 0.8 s\nusers/0/items: entries 1 to 100\t200\t100\t812 ms');
  });
});

describe('ZoteroImport (REQ-ZOT-01 to REQ-ZOT-07)', () => {
  it('lists papers imported earlier and now in Trash, restores only those chosen (M10-01)', async () => {
    const { fake } = setup({ planZotero: vi.fn(async () => view([row('ITEMAAAA', { kind: 'in-trash', workId: 'w9', title: 'Binned paper', changes: ['title'] }), row('ITEMBBBB', { kind: 'in-trash', workId: 'w8', title: 'Left in Trash' })])) });
    await preview();
    expect(screen.getByRole('status').textContent).toMatch(/2 imported earlier and now in Trash/);
    expect(screen.getByRole('button', { name: 'Bring what is missing' })).toBeDisabled();
    const restore = screen.getByRole('checkbox', { name: /Restore “Binned paper” from Trash and update title/ });
    expect(restore).not.toBeChecked();
    fireEvent.click(restore);
    fireEvent.click(screen.getByRole('button', { name: 'Import 1' }));
    await waitFor(() => expect(fake.applyZotero).toHaveBeenCalledWith('zp-1', [{ itemKey: 'ITEMAAAA', action: 'restore' }], expect.anything()));
  });

  it('draws at most WARNINGS_SHOWN notes on the import and counts the rest (review M11-13)', async () => {
    const many = Array.from({ length: WARNINGS_SHOWN + 25 }, (_, i) => `Warning ${i}`);
    setup({ planZotero: vi.fn(async () => view([row('ITEMAAAA', {})], many)) });
    await preview();
    expect(screen.getByText(`Notes on the import (${WARNINGS_SHOWN + 25})`)).toBeInTheDocument();
    expect(screen.getByText(`Warning ${WARNINGS_SHOWN - 1}`)).toBeInTheDocument();
    expect(screen.queryByText(`Warning ${WARNINGS_SHOWN}`)).toBeNull();
    expect(screen.getByText('…and 25 more.')).toBeInTheDocument();
  });

  it('says when a merge replaces unchecked details, as the other dialogs do (D-52, M10-02)', async () => {
    const sim = new SimulatedCore({ persist: false });
    const first = sim.getSnapshot().works[0]!.work.id;
    const snap0 = sim.getSnapshot.bind(sim);
    let base: ReturnType<typeof snap0> | null = null;
    let patched: ReturnType<typeof snap0> | null = null;
    sim.getSnapshot = () => {
      const s = snap0();
      if (s !== base || !patched) { base = s; patched = { ...s, works: s.works.map((w) => (w.work.id === first ? { ...w, work: { ...w.work, metadataReview: 'pdf' as const } } : w)) }; }
      return patched;
    };
    setup({ planZotero: vi.fn(async () => view([row('ITEMBBBB', { kind: 'candidate', matches: [{ workId: first, reason: 'title-author-year', sure: true, title: 'Guessed' }, { workId: 'checked', reason: 'doi', sure: true, title: 'Checked' }] })])) }, sim);
    await preview();
    const why = screen.getByText(/May be “Guessed”/);
    expect(why.textContent).toMatch(/not checked: a merge replaces them/);
    expect(screen.getByText(/May be “Checked”/).textContent).not.toMatch(/replaces/);
    expect(screen.getByText(/Zotero’s details replace them/)).toBeInTheDocument();
  });


  it('shows the tree, where a collection brings its subcollections, and asks the core for that selection', async () => {
    const { fake } = setup();
    const tree = await screen.findByRole('list', { name: 'Zotero collections' });
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
    fireEvent.click(within(tree).getByRole('checkbox', { name: /Thesis/ }));
    const methods = within(tree).getByRole('checkbox', { name: /Methods/ });
    expect(methods).toBeChecked();
    expect(methods).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(fake.planZotero).toHaveBeenCalledWith({ library: 'users/0', collectionKeys: ['COLLAAAA'] }));
  });

  it('previews: candidates skipped unless chosen, kept corrections named, what is not imported said; then sends the decisions', async () => {
    const { fake, onClose } = setup();
    fireEvent.click(within(await screen.findByRole('list', { name: 'Zotero collections' })).getByRole('checkbox', { name: /Other/ }));
    // The choices of what to bring along are made with the collections, before the preview.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tags' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('status');
    expect(screen.getByRole('status').textContent).toMatch(/1 new, 1 changed in Zotero, 1 may already be in your library/);
    expect(screen.getByText(/Your venue “Mine” is kept; Zotero has “Theirs”/)).toBeInTheDocument();
    expect(screen.getByText(/form a circle/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing|What you do not decide waits/)).toBeInTheDocument();
    expect(screen.getByText(/already used by another paper/)).toBeInTheDocument();
    // New and changed count; the candidate does not until chosen.
    expect(screen.getByRole('button', { name: 'Import 2' })).toBeEnabled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Decision for Item ITEMBBBB' }), { target: { value: 'merge:w1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Import 3' }));
    await waitFor(() => expect(fake.applyZotero).toHaveBeenCalledWith('zp-1', [{ itemKey: 'ITEMBBBB', action: 'merge', mergeInto: 'w1' }], { tags: false, ownTags: true, notes: true, marks: true, supplements: true, files: { stored: false, linked: [] }, destination: { projectId: null, collectionId: null, newProject: 'Zotero' } }));
    // The report stays until it is closed, and opens with what needs a look.
    const report = await screen.findByTestId('zotero-report');
    expect(report.textContent).toMatch(/3 entries in Zotero, each with one line here · 2 to look at/);
    expect(within(report).getByRole('table', { name: 'Entries of Zotero' }).querySelectorAll('tbody tr')).toHaveLength(2);
    fireEvent.click(within(report).getByRole('radio', { name: 'Everything (3)' }));
    expect(within(report).getByRole('table', { name: 'Entries of Zotero' }).querySelectorAll('tbody tr')).toHaveLength(3);
    fireEvent.change(within(report).getByRole('searchbox'), { target: { value: 'methods' } });
    expect(within(report).getByRole('table', { name: 'Entries of Zotero' }).textContent).toMatch(/Sieves of Sand/);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Import the same again…' }));
    await waitFor(() => expect(fake.planZotero).toHaveBeenLastCalledWith({ library: 'users/0', collectionKeys: null }));
  });

  it('says when Zotero is not reachable, and tries again', async () => {
    const fail = vi.fn().mockRejectedValueOnce(new Error('Zotero is not reachable. Start Zotero and allow other applications on this computer to communicate with it.')).mockResolvedValue(LIBS);
    setup({ zoteroLibraries: fail });
    expect(await screen.findByRole('alert')).toHaveTextContent(/Zotero is not reachable/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('list', { name: 'Zotero collections' })).toBeInTheDocument();
    expect(fail).toHaveBeenCalledTimes(2);
  });

  it('switches library and imports a whole library', async () => {
    const { fake } = setup();
    await screen.findByRole('list', { name: 'Zotero collections' });
    fireEvent.change(screen.getByLabelText('Library'), { target: { value: 'groups/77' } });
    expect(screen.getByText(/This library has no collections/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'The whole library' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(fake.planZotero).toHaveBeenCalledWith({ library: 'groups/77', collectionKeys: null }));
  });

  it('shows every folder before a file is read; only those allowed go to the core, and linked ones are not chosen beforehand', async () => {
    const withFolders = { ...view([row('ITEMAAAA', { pdfs: 1 })]), folders: { stored: { path: 'C:/Z/storage', files: 7 }, linked: [{ path: 'D:/Papers', files: 2 }, { path: 'D:/Other', files: 1 }] }, files: { here: 10, 'not-here': 3 } };
    const { fake } = setup({ planZotero: vi.fn(async () => withFolders), compareZotero: vi.fn(async () => withFolders) });
    fireEvent.click(within(await screen.findByRole('list', { name: 'Zotero collections' })).getByRole('checkbox', { name: /Other/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const folders = await screen.findByRole('list', { name: 'Folders to read' });
    expect(within(folders).getAllByRole('checkbox').map((c) => (c as HTMLInputElement).checked)).toEqual([true, false, false]);
    expect(fake.compareZotero).not.toHaveBeenCalled();
    fireEvent.click(within(folders).getByRole('checkbox', { name: /D:\/Papers/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Allow and go on' }));
    await waitFor(() => expect(fake.compareZotero).toHaveBeenCalledWith('zp-1', { stored: true, linked: ['D:/Papers'] }));
    expect(await screen.findByText(/10 on this computer, 3 not on this computer/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import 1' }));
    await waitFor(() => expect(fake.applyZotero).toHaveBeenCalledWith('zp-1', [], expect.objectContaining({ files: { stored: true, linked: ['D:/Papers'] } })));
  });

  it('joins those that match surely in one step, and leaves the others to the person (U-06)', async () => {
    const m = (workId: string, sure = true) => ({ workId, reason: 'same-file' as const, sure, title: workId });
    const { fake } = setup({ planZotero: vi.fn(async () => view([row('ITEMAAAA', { kind: 'candidate', matches: [m('w1')], suggest: 'w1' }), row('ITEMBBBB', { kind: 'candidate', matches: [m('w2')], suggest: 'w2' }), row('ITEMCCCC', { kind: 'candidate', matches: [m('w3'), m('w4')] })])) });
    await preview();
    expect(screen.getByRole('button', { name: 'Bring what is missing' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Merge the 2 that match surely' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import 2' }));
    await waitFor(() => expect(fake.applyZotero).toHaveBeenCalledWith('zp-1', [{ itemKey: 'ITEMAAAA', action: 'merge', mergeInto: 'w1' }, { itemKey: 'ITEMBBBB', action: 'merge', mergeInto: 'w2' }], expect.anything()));
  });

  it('shows an import that runs already, can stop it, and shows its report when it ends', async () => {
    let at: { done: number; total: number; files: number; title: string; stopping: boolean } | null = { done: 5, total: 60, files: 4, title: 'Sieves of Sand', stopping: false };
    const { fake } = setup({ zoteroProgress: vi.fn(async () => at), zoteroReports: vi.fn(async () => [REPORT]) });
    expect(await screen.findByText('5 of 60 entries, 4 files copied')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(fake.stopZotero).toHaveBeenCalled();
    at = null;
    expect(await screen.findByTestId('zotero-report', {}, { timeout: 3000 })).toBeInTheDocument();
  });
});
