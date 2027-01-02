import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreSnapshot } from '@researchbase/domain/client';
import type { GroupLibraryView, GroupPaper, GroupProject } from '@researchbase/domain/groupLibrary';
import type { GroupView } from '@researchbase/domain/groups';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from '../dialogs/testHarness';
import { CoreProvider } from '../core';
import { NavProvider } from '../nav';
import { READING_ON } from './GroupAdminDialog';
import type { GroupLibraryCore } from './GroupLibrary';
import { ShareWithGroupDialog } from './GroupLibraryDialogs';
import { audienceOf, INTERNAL_READING_CONFIRMATION, PdfSharingDialog, READING_EXPLAINED, prefHolds, readPref, SharePdfsDialog, writePref, type PdfSharingCore, type SharePdfsCore } from './SharePdfsDialog';

// Sharing the PDFs of several papers at once, and a project's PDF sharing (D-235, ADR 0063 §5, TC-SHR-08).

const group: GroupView = { workspaceId: 'ws_1', name: 'Synthetic lab', origin: 'https://lab.example.org', state: 'open', waiting: 0, held: 0, conflicts: 0, leftOut: 0, last: null, lastDone: null };
const project = (over: Partial<GroupProject> = {}): GroupProject => ({ id: 'p1', name: 'Reading', visibility: 'group', ownerId: 'm1', role: 'researcher', filePolicy: 'any-audience', internalReading: true, ...over });
const confirmedAs = (status: GroupPaper['status']) => ({ status, statusConfirmed: { status, at: '2026-12-01T00:00:00.000Z' } });
const paper = (id: string, title: string, over: Partial<GroupPaper> = {}): GroupPaper => ({
  id, title, authors: [], year: 2024, venue: '', citationKey: id, entryType: 'article', places: [{ projectId: 'p1', folderId: null }], unsent: false, ...confirmedAs('published'), ...over,
});
const people = [{ id: 'm1' }, { id: 'm2' }];

/** A personal library with a PDF of each title given. */
function library(titles: string[]) {
  const core = new SimulatedCore({ persist: false });
  const snap = core.getSnapshot();
  const base = snap.works[0]!;
  const works = titles.map((title, i) => ({
    ...base, work: { ...base.work, id: `own${i}`, title, doi: undefined, arxivId: undefined },
    versions: [{ version: { id: `ver${i}`, workId: `own${i}`, label: '', fileHash: 'c'.repeat(64), pages: 1, sizeMb: 1, addedAt: '2026-01-01', kind: 'pdf' as const, fileName: `own${i}.pdf` }, fileAvailable: true, grant: null, downloaded: true }],
  }));
  vi.spyOn(core, 'getSnapshot').mockReturnValue({ ...snap, works } as CoreSnapshot);
  return core;
}
const fake = (share: unknown = vi.fn(async () => ({ shared: true as const, versionId: 'v' }))) => ({ groupShareVersion: share }) as unknown as SharePdfsCore & { groupShareVersion: ReturnType<typeof vi.fn> };
const check = (name: string | RegExp) => fireEvent.click(screen.getByRole('checkbox', { name }));
const row = (title: string) => within(screen.getByRole('listitem', { name: title }));

afterEach(() => localStorage.clear());

describe('sharing the PDFs of several papers (TC-SHR-08)', () => {
  it('shows each paper’s fate, asks once for the batch and one by one where a status is not confirmed, and reports shared, skipped and failed', async () => {
    const papers = [
      paper('g1', 'Alpha'), paper('g2', 'Beta', { status: 'published', statusConfirmed: undefined }), paper('g3', 'Gamma'), paper('g4', 'Delta', { unsent: true }),
      paper('g5', 'Epsilon'), paper('g6', 'Zeta'),
    ];
    const share = vi.fn(async (_ws: string, versionId: string, _o: unknown) => {
      if (versionId === 'ver4') throw new Error('The group server did not answer. Try again later.');
      return { shared: true, versionId: 'v' };
    });
    const core = fake(share);
    renderLib(<SharePdfsDialog core={core} group={group} project={project()} people={people} papers={papers} onClose={() => undefined} />, library(['Alpha', 'Beta', 'Epsilon', 'Delta', 'Zeta']));
    const dialog = await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Why may these files be passed on?' }), { target: { value: 'institutional-licence' } });
    // Before anything is sent: which go for internal reading, which not and why.
    expect(row('Alpha').getByText('Shared for internal reading')).toBeInTheDocument();
    expect(row('Gamma').getByText(/no PDF of it in your library/)).toBeInTheDocument();
    expect(row('Delta').getByText(/not reached the group yet/)).toBeInTheDocument();
    expect(row('Beta').getByText(/nobody has confirmed its status/)).toBeInTheDocument();
    // A paper of the batch marked otherwise: a publisher's restriction stays a link.
    fireEvent.change(row('Epsilon').getByRole('combobox'), { target: { value: 'publisher-restricted' } });
    expect(row('Epsilon').getByText(/publisher does not allow/)).toBeInTheDocument();
    // Beta's status, checked by the person for this paper.
    fireEvent.click(row('Beta').getByRole('checkbox', { name: /published, accepted or a preprint/ }));
    expect(row('Beta').getByText('Shared for internal reading')).toBeInTheDocument();
    const go = screen.getByRole('button', { name: 'Share 3 PDFs' });
    expect(go).toBeDisabled();
    check(/passing these files on to the members of Reading is permitted/);
    expect(go).toBeDisabled();
    check(INTERNAL_READING_CONFIRMATION);
    fireEvent.click(go);
    const report = await screen.findByRole('dialog', { name: 'PDFs shared with Reading' });
    expect(report).toHaveTextContent('2 PDFs shared, 3 skipped, 1 failed.');
    expect(within(within(report).getByRole('region', { name: 'Shared for internal reading' })).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Alpha', 'Beta']);
    expect(within(report).getByRole('region', { name: 'Failed' })).toHaveTextContent('Zeta: The group server did not answer. Try again later.');
    expect(within(report).getByRole('region', { name: 'Skipped' })).toHaveTextContent(/Gamma: There is no PDF.*Delta: It has not reached.*Epsilon: The publisher/);
    // What was sent: one at a time, each with its basis and both confirmations; the status check only for Beta.
    expect(share.mock.calls.map((c) => [c[1], (c[2] as { rights: { basis: string } }).rights.basis, (c[2] as { internalReading?: boolean }).internalReading, (c[2] as { publicChecked?: boolean }).publicChecked])).toEqual([
      ['ver0', 'institutional-licence', true, undefined], ['ver1', 'institutional-licence', true, true], ['ver4', 'institutional-licence', true, undefined],
    ]);
    expect(readPref('ws_1', 'p1')).toBeNull();
  });

  it('work under review needs the institution’s approval for internal reading', async () => {
    const core = fake();
    renderLib(<SharePdfsDialog core={core} group={group} project={project()} people={people} papers={[paper('g1', 'Alpha', confirmedAs('under-review'))]} onClose={() => undefined} />, library(['Alpha']));
    await screen.findByRole('dialog');
    expect(row('Alpha').getByText(/under review or unpublished.*approval/)).toBeInTheDocument();
    check(/my institution approved storing them/);
    expect(row('Alpha').getByText('Shared for internal reading')).toBeInTheDocument();
    check(/passing these files on/);
    check(INTERNAL_READING_CONFIRMATION);
    fireEvent.click(screen.getByRole('button', { name: 'Share 1 PDF' }));
    await screen.findByRole('dialog', { name: 'PDFs shared with Reading' });
    expect(core.groupShareVersion.mock.calls[0]![2]).toMatchObject({ rights: { unpublished: false, institutionApproved: true }, internalReading: true });
  });

  it('remembers the preference for the project, shares under it without asking, and asks again once the audience changed (REQ-SHR-15, R7-1-06)', async () => {
    const core = fake();
    const first = renderLib(<SharePdfsDialog core={core} group={group} project={project()} people={people} papers={[paper('g1', 'Alpha')]} onClose={() => undefined} />, library(['Alpha']));
    await screen.findByRole('dialog');
    fireEvent.change(screen.getByRole('combobox', { name: 'Why may these files be passed on?' }), { target: { value: 'unknown' } });
    check(/passing these files on/);
    check(INTERNAL_READING_CONFIRMATION);
    check(/Remember my preference for this project/);
    fireEvent.click(screen.getByRole('button', { name: 'Share 1 PDF' }));
    expect(await screen.findByText(/preference for this project is remembered on this computer/)).toBeInTheDocument();
    expect(readPref('ws_1', 'p1')).toMatchObject({ basis: 'unknown', internalReading: true, words: INTERNAL_READING_CONFIRMATION, audience: audienceOf(project(), people) });
    first.unmount();
    // Papers added later: shared at once, no question.
    core.groupShareVersion.mockClear();
    const second = renderLib(<SharePdfsDialog core={core} group={group} project={project()} people={people} papers={[paper('g2', 'Beta')]} auto before="1 paper copied." onClose={() => undefined} />, library(['Beta']));
    const report = await screen.findByRole('dialog', { name: 'PDFs shared with Reading' });
    expect(report).toHaveTextContent('1 paper copied.');
    expect(core.groupShareVersion).toHaveBeenCalledTimes(1);
    expect(core.groupShareVersion.mock.calls[0]![2]).toMatchObject({ rights: { basis: 'unknown' }, internalReading: true });
    second.unmount();
    // A paper whose status nobody confirmed is not shared under the preference: it is reported, to be checked by hand.
    core.groupShareVersion.mockClear();
    const third = renderLib(<SharePdfsDialog core={core} group={group} project={project()} people={people} papers={[paper('g3', 'Gamma', { statusConfirmed: undefined })]} auto onClose={() => undefined} />, library(['Gamma']));
    expect(await screen.findByRole('region', { name: 'Skipped' })).toHaveTextContent(/Gamma: .*nobody has confirmed its status/);
    expect(core.groupShareVersion).not.toHaveBeenCalled();
    third.unmount();
    // Someone joined the group, the project was opened, or the option turned off: the preference does not hold.
    const pref = readPref('ws_1', 'p1')!;
    expect(prefHolds(project(), pref, people)).toBe(true);
    expect(prefHolds(project(), pref, [...people, { id: 'm3' }])).toBe(false);
    expect(prefHolds(project({ visibility: 'private' }), pref, people)).toBe(false);
    expect(prefHolds(project({ internalReading: undefined }), pref, people)).toBe(false);
    expect(prefHolds(project(), { ...pref, words: 'Older words.' }, people)).toBe(false);
    renderLib(<SharePdfsDialog core={core} group={group} project={project()} people={[...people, { id: 'm3' }]} papers={[paper('g4', 'Delta')]} auto onClose={() => undefined} />, library(['Delta']));
    await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    expect(screen.getByRole('checkbox', { name: INTERNAL_READING_CONFIRMATION })).not.toBeChecked();
    expect(core.groupShareVersion).not.toHaveBeenCalled();
  });
});

describe('which file each paper sends (R7-2-04)', () => {
  it('names the file, says when it was found by title only, and leaves a paper unticked where another file could be meant', async () => {
    const core = library(['Alpha', 'Beta', 'Beta', 'Gamma']);
    const snap = core.getSnapshot();
    // Gamma has two PDFs; the one added last is the one sent.
    const gamma = snap.works[3]!;
    const older = gamma.versions[0]!;
    const works = [...snap.works.slice(0, 3), { ...gamma, versions: [older, { ...older, version: { ...older.version, id: 'ver3b', fileName: 'gamma-published.pdf', addedAt: '2026-06-01' } }] }];
    vi.spyOn(core, 'getSnapshot').mockReturnValue({ ...snap, works } as CoreSnapshot);
    const share = vi.fn(async () => ({ shared: true, versionId: 'v' }));
    renderLib(<SharePdfsDialog core={fake(share)} group={group} project={project()} people={people} papers={[paper('g1', 'Alpha'), paper('g2', 'Beta'), paper('g3', 'Gamma')]} onClose={() => undefined} />, core);
    await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    expect(row('Alpha').getByTestId('own-file')).toHaveTextContent(/^own0\.pdf · found by its title only$/);
    expect(row('Beta').getByTestId('own-file')).toHaveTextContent('own1.pdf · found by its title only · another file could be meant: check it before sharing');
    expect(row('Gamma').getByTestId('own-file')).toHaveTextContent('gamma-published.pdf · found by its title only · another file could be meant');
    expect(row('Alpha').getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
    expect(row('Beta').getByRole('checkbox', { name: 'Beta' })).not.toBeChecked();
    expect(row('Gamma').getByRole('checkbox', { name: 'Gamma' })).not.toBeChecked();
    // Ticked by the person after checking: Gamma's latest PDF is sent.
    fireEvent.click(row('Gamma').getByRole('checkbox', { name: 'Gamma' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Why may these files be passed on?' }), { target: { value: 'own-work' } });
    check(/passing these files on to the members of Reading is permitted/);
    fireEvent.click(screen.getByRole('button', { name: 'Share 2 PDFs' }));
    await screen.findByRole('dialog', { name: 'PDFs shared with Reading' });
    expect(share.mock.calls.map((c) => (c as unknown[])[1])).toEqual(['ver0', 'ver3b']);
  });
});

describe('confirmations are about the papers ticked (R7-2-08)', () => {
  it('asks both again when a paper is ticked or unticked, or one paper’s basis changes', async () => {
    renderLib(<SharePdfsDialog core={fake()} group={group} project={project()} people={people} papers={[paper('g1', 'Alpha'), paper('g2', 'Beta')]} onClose={() => undefined} />, library(['Alpha', 'Beta']));
    await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Why may these files be passed on?' }), { target: { value: 'institutional-licence' } });
    const ordinary = () => screen.getByRole('checkbox', { name: /passing these files on to the members of Reading is permitted/ });
    const internal = () => screen.getByRole('checkbox', { name: INTERNAL_READING_CONFIRMATION });
    const both = () => { fireEvent.click(ordinary()); fireEvent.click(internal()); expect([ordinary(), internal()].map((c) => (c as HTMLInputElement).checked)).toEqual([true, true]); };
    both();
    fireEvent.click(row('Beta').getByRole('checkbox', { name: 'Beta' }));
    expect([ordinary(), internal()].map((c) => (c as HTMLInputElement).checked)).toEqual([false, false]);
    both();
    fireEvent.change(row('Alpha').getByRole('combobox'), { target: { value: 'unknown' } });
    expect([ordinary(), internal()].map((c) => (c as HTMLInputElement).checked)).toEqual([false, false]);
  });
});

describe('the report says how the group holds each file (R7-2-02)', () => {
  it('reports a file the group already held as an ordinary file as shared, though it was sent for internal reading', async () => {
    const share = vi.fn(async (_ws: string, versionId: string) => ({ shared: true, versionId: 'v', reading: versionId === 'ver0' ? 'ordinary' : 'internal' }));
    renderLib(<SharePdfsDialog core={fake(share)} group={group} project={project()} people={people} papers={[paper('g1', 'Alpha'), paper('g2', 'Beta')]} onClose={() => undefined} />, library(['Alpha', 'Beta']));
    const dialog = await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Why may these files be passed on?' }), { target: { value: 'institutional-licence' } });
    check(/passing these files on to the members of Reading is permitted/);
    check(INTERNAL_READING_CONFIRMATION);
    fireEvent.click(screen.getByRole('button', { name: 'Share 2 PDFs' }));
    const report = await screen.findByRole('dialog', { name: 'PDFs shared with Reading' });
    expect(within(within(report).getByRole('region', { name: 'Shared for internal reading' })).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Beta']);
    expect(within(within(report).getByRole('region', { name: 'Shared' })).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Alpha']);
  });
});

describe('papers just copied reach the group’s view after the dialog opened (TC-SHR-08, found in the Electron test)', () => {
  it('ticks them as they arrive, and shares under the preference only once all of them are there', async () => {
    const own = library(['Alpha', 'Beta']);
    writePref('ws_1', 'p1', { basis: 'unknown', licence: '', internalReading: true, words: INTERNAL_READING_CONFIRMATION, audience: audienceOf(project(), people), at: '2027-01-01T00:00:00.000Z' });
    const core = fake();
    const ui = (papers: GroupPaper[], auto: boolean) => <CoreProvider core={own} demo><NavProvider persist={false}><SharePdfsDialog core={core} group={group} project={project()} people={people} papers={papers} auto={auto} expected={2} onClose={() => undefined} /></NavProvider></CoreProvider>;
    // By hand: nothing yet, then both, ticked, with each one's question.
    const byHand = render(ui([], false));
    await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    byHand.rerender(ui([paper('g1', 'Alpha', { statusConfirmed: undefined }), paper('g2', 'Beta')], false));
    expect(row('Alpha').getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
    expect(row('Beta').getByRole('checkbox', { name: 'Beta' })).toBeChecked();
    expect(row('Alpha').getByRole('checkbox', { name: /published, accepted or a preprint/ })).not.toBeChecked();
    // The question alone, not words that read as if it were shared already.
    expect(row('Alpha').getByText(/^Not shared:/)).toHaveTextContent(/^Not shared: For internal reading in this project\. Confirm that this paper is published/);
    // What the person unticked stays unticked when the list is drawn again.
    fireEvent.click(row('Beta').getByRole('checkbox', { name: 'Beta' }));
    byHand.rerender(ui([paper('g1', 'Alpha', { statusConfirmed: undefined }), paper('g2', 'Beta')], false));
    expect(row('Beta').getByRole('checkbox', { name: 'Beta' })).not.toBeChecked();
    byHand.unmount();
    // Under the preference: one of two arrived, nothing is sent; both there, both are.
    const auto = render(ui([paper('g1', 'Alpha')], true));
    await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    expect(core.groupShareVersion).not.toHaveBeenCalled();
    auto.rerender(ui([paper('g1', 'Alpha'), paper('g2', 'Beta')], true));
    expect(await screen.findByRole('dialog', { name: 'PDFs shared with Reading' })).toHaveTextContent('2 PDFs shared, 0 skipped, 0 failed.');
    expect(core.groupShareVersion).toHaveBeenCalledTimes(2);
  });
});

describe('papers just copied are shared under the preference once they reached the group (found on GitHub’s Macs, run 53256465328)', () => {
  it('waits while a paper is not sent yet, shares when it is, and after the wait goes on and says which had not arrived', async () => {
    writePref('ws_1', 'p1', { basis: 'unknown', licence: '', internalReading: true, words: INTERNAL_READING_CONFIRMATION, audience: audienceOf(project(), people), at: '2027-01-01T00:00:00.000Z' });
    const own = library(['Alpha']);
    const core = fake();
    const ui = (unsent: boolean, wait = 60_000) => <CoreProvider core={own} demo><NavProvider persist={false}><SharePdfsDialog core={core} group={group} project={project()} people={people} papers={[paper('g1', 'Alpha', { unsent })]} auto expected={1} sendWaitMs={wait} onClose={() => undefined} /></NavProvider></CoreProvider>;
    const r = render(ui(true));
    const dialog = await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    expect(dialog).toHaveTextContent('Waiting for the papers to reach the group');
    await new Promise((f) => setTimeout(f, 50));
    expect(core.groupShareVersion).not.toHaveBeenCalled();
    r.rerender(ui(false));
    expect(await screen.findByRole('dialog', { name: 'PDFs shared with Reading' })).toHaveTextContent('1 PDF shared, 0 skipped, 0 failed.');
    expect(core.groupShareVersion).toHaveBeenCalledTimes(1);
    r.unmount();
    // Never sent (an offline group): after the wait the report says so, and nothing is sent.
    const offline = fake();
    render(<CoreProvider core={own} demo><NavProvider persist={false}><SharePdfsDialog core={offline} group={group} project={project()} people={people} papers={[paper('g1', 'Alpha', { unsent: true })]} auto expected={1} sendWaitMs={30} onClose={() => undefined} /></NavProvider></CoreProvider>);
    const report = await screen.findByRole('dialog', { name: 'PDFs shared with Reading' });
    expect(report).toHaveTextContent('0 PDFs shared, 1 skipped, 0 failed.');
    expect(report).toHaveTextContent(/Alpha: It has not reached the group yet/);
    expect(offline.groupShareVersion).not.toHaveBeenCalled();
  });

  const pref = () => writePref('ws_1', 'p1', { basis: 'unknown', licence: '', internalReading: true, words: INTERNAL_READING_CONFIRMATION, audience: audienceOf(project(), people), at: '2027-01-01T00:00:00.000Z' });
  const sleep = (ms: number) => act(() => new Promise<void>((f) => { setTimeout(f, ms); }));

  it('while it waits the form cannot be changed, each row says it is waiting, and what goes is what was remembered (R7-6c-01, R7-6c-04)', async () => {
    pref();
    const own = library(['Alpha']);
    const core = fake();
    const ui = (unsent: boolean) => <CoreProvider core={own} demo><NavProvider persist={false}><SharePdfsDialog core={core} group={group} project={project()} people={people} papers={[paper('g1', 'Alpha', { unsent })]} auto expected={1} onClose={() => undefined} /></NavProvider></CoreProvider>;
    const r = render(ui(true));
    const dialog = await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    expect(within(dialog).getByRole('combobox', { name: 'Why may these files be passed on?' })).toBeDisabled();
    expect(row('Alpha').getByRole('checkbox', { name: 'Alpha' })).toBeDisabled();
    expect(within(dialog).getByRole('checkbox', { name: /Remember my preference/ })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: /^Share/ })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(row('Alpha').getByText('Waiting for it to reach the group…')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('status').some((s) => /Waiting for the papers to reach the group/.test(s.textContent ?? ''))).toBe(true);
    r.rerender(ui(false));
    await screen.findByRole('dialog', { name: 'PDFs shared with Reading' });
    expect(core.groupShareVersion).toHaveBeenCalledTimes(1);
    expect(core.groupShareVersion.mock.calls[0]![2]).toMatchObject({ confirmed: true, internalReading: true, rights: { basis: 'unknown' } });
  });

  it('two papers, one sent and one not: nothing goes until both have arrived, then each once', async () => {
    pref();
    const own = library(['Alpha', 'Beta']);
    const core = fake();
    const ui = (unsent: boolean) => <CoreProvider core={own} demo><NavProvider persist={false}><SharePdfsDialog core={core} group={group} project={project()} people={people} papers={[paper('g1', 'Alpha'), paper('g2', 'Beta', { unsent })]} auto expected={2} onClose={() => undefined} /></NavProvider></CoreProvider>;
    const r = render(ui(true));
    await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    await sleep(50);
    r.rerender(ui(true));
    expect(core.groupShareVersion).not.toHaveBeenCalled();
    r.rerender(ui(false));
    expect(await screen.findByRole('dialog', { name: 'PDFs shared with Reading' })).toHaveTextContent('2 PDFs shared, 0 skipped, 0 failed.');
    r.rerender(ui(false));
    await sleep(50);
    expect(core.groupShareVersion).toHaveBeenCalledTimes(2);
    expect(new Set(core.groupShareVersion.mock.calls.map((c) => c[1]))).toEqual(new Set(['ver0', 'ver1']));
  });

  it('closed while it waits: nothing is sent, even when the paper arrives or the wait runs out', async () => {
    pref();
    const own = library(['Alpha']);
    const core = fake();
    const r = render(<CoreProvider core={own} demo><NavProvider persist={false}><SharePdfsDialog core={core} group={group} project={project()} people={people} papers={[paper('g1', 'Alpha', { unsent: true })]} auto expected={1} sendWaitMs={40} onClose={() => undefined} /></NavProvider></CoreProvider>);
    await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    r.unmount();
    await sleep(100);
    expect(core.groupShareVersion).not.toHaveBeenCalled();
  });

  it('the wait is not started again when the dialog is drawn again with the same papers', async () => {
    pref();
    const own = library(['Alpha']);
    const core = fake();
    const ui = () => <CoreProvider core={own} demo><NavProvider persist={false}><SharePdfsDialog core={core} group={group} project={project()} people={people} papers={[paper('g1', 'Alpha', { unsent: true })]} auto expected={1} sendWaitMs={120} onClose={() => undefined} /></NavProvider></CoreProvider>;
    const r = render(ui());
    await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    // Drawn again every 25 ms for 250 ms: a wait started again on each drawing would never run out in that time.
    for (let i = 0; i < 10; i += 1) { await sleep(25); r.rerender(ui()); }
    expect(screen.getByRole('dialog', { name: 'PDFs shared with Reading' })).toHaveTextContent('0 PDFs shared, 1 skipped, 0 failed.');
  });

  it('a paper that never appeared: after the wait the choice goes back to the person, with the form open again', async () => {
    pref();
    const own = library(['Alpha']);
    const core = fake();
    const ui = (papers: GroupPaper[]) => <CoreProvider core={own} demo><NavProvider persist={false}><SharePdfsDialog core={core} group={group} project={project()} people={people} papers={papers} auto expected={2} sendWaitMs={40} onClose={() => undefined} /></NavProvider></CoreProvider>;
    render(ui([paper('g1', 'Alpha')]));
    const dialog = await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    expect(await within(dialog).findByText(/Not every paper reached the group within a minute/)).toBeInTheDocument();
    expect(core.groupShareVersion).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('combobox', { name: 'Why may these files be passed on?' })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Share 1 PDF' }));
    expect(await screen.findByRole('dialog', { name: 'PDFs shared with Reading' })).toHaveTextContent('1 PDF shared, 0 skipped, 0 failed.');
    expect(core.groupShareVersion).toHaveBeenCalledTimes(1);
  });

  it('after the choice is given back, a paper that arrives late does not start the automatic share (R7-6d-01)', async () => {
    pref();
    const own = library(['Alpha', 'Beta']);
    const core = fake();
    const ui = (papers: GroupPaper[]) => <CoreProvider core={own} demo><NavProvider persist={false}><SharePdfsDialog core={core} group={group} project={project()} people={people} papers={papers} auto expected={2} sendWaitMs={40} onClose={() => undefined} /></NavProvider></CoreProvider>;
    const r = render(ui([paper('g1', 'Alpha')]));
    const dialog = await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    expect(await within(dialog).findByText(/Not every paper reached the group within a minute/)).toBeInTheDocument();
    const basis = within(dialog).getByRole('combobox', { name: 'Why may these files be passed on?' });
    fireEvent.change(basis, { target: { value: 'institutional-licence' } });
    r.rerender(ui([paper('g1', 'Alpha'), paper('g2', 'Beta')]));
    await sleep(120);
    expect(core.groupShareVersion).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Share PDFs with Reading' })).toBeInTheDocument();
    expect(basis).toBeEnabled();
    expect(basis).toHaveValue('institutional-licence');
    expect(within(dialog).getByText(/Not every paper reached the group within a minute/)).toBeInTheDocument();
  });

  it('where it arose: copied, then the share dialog opened on a view read before the copy was acknowledged (R7-6c-02)', async () => {
    pref();
    const own = library(['Alpha']);
    const directory = { projects: [project()], people: people.map((p) => ({ ...p, name: p.id })) };
    const view = (unsent: boolean) => ({ workspaceId: 'ws_1', memberId: 'm2', directory, folders: [], papers: [paper('g1', 'Alpha', { unsent })], trash: [] }) as unknown as GroupLibraryView;
    const libraries = (unsent: boolean) => ({ done: true, views: new Map([['ws_1', view(unsent)]]), reload: vi.fn(async () => undefined) });
    const core = { groupAddPapers: vi.fn(async () => ({ added: 1, placed: 0, already: 0, pairs: [['own0', 'g1']] })), groupExchange: vi.fn(async () => undefined), groupShareVersion: vi.fn(async () => ({ shared: true, versionId: 'v' })) } as unknown as GroupLibraryCore & { groupShareVersion: ReturnType<typeof vi.fn> };
    const ui = (unsent: boolean) => <CoreProvider core={own} demo><NavProvider persist={false}><ShareWithGroupDialog core={core} groups={[group]} libraries={libraries(unsent)} workIds={['own0']} onClose={() => undefined} /></NavProvider></CoreProvider>;
    const r = render(ui(true));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy to the group' }));
    const dialog = await screen.findByRole('dialog', { name: 'Share PDFs with Reading' });
    expect(dialog).toHaveTextContent('1 paper copied.');
    expect(dialog).toHaveTextContent('Waiting for the papers to reach the group');
    expect(core.groupShareVersion).not.toHaveBeenCalled();
    r.rerender(ui(false));
    expect(await screen.findByRole('dialog', { name: 'PDFs shared with Reading' })).toHaveTextContent('1 PDF shared, 0 skipped, 0 failed.');
    expect(core.groupShareVersion).toHaveBeenCalledTimes(1);
  });
});

describe('a project’s PDF sharing (ADR 0063 §2 and §5)', () => {
  const sharing = (over: Partial<Record<keyof PdfSharingCore, unknown>> = {}) => ({ groupAdminChange: vi.fn(async () => undefined), folderGroupSetInternalReading: vi.fn(async () => undefined), ...over }) as unknown as PdfSharingCore & Record<keyof PdfSharingCore, ReturnType<typeof vi.fn>>;

  it('an owner turns Internal Research Group Reading on after reading what it means, on a server and in a folder', async () => {
    for (const g of [group, { ...group, origin: '', folder: 'D:\\Shared\\Lab' }]) {
      const core = sharing();
      const onChanged = vi.fn(async () => undefined);
      const r = renderLib(<PdfSharingDialog core={core} group={g} project={project({ role: 'owner', internalReading: undefined })} people={people} papers={[]} onShare={() => undefined} onChanged={onChanged} onClose={() => undefined} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Turn it on…' }));
      expect(screen.getByText(/ResearchBase cannot read a licence/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Turn it on for Reading' }));
      await screen.findByText('Internal Research Group Reading is on.');
      if (g.folder) expect(core.folderGroupSetInternalReading).toHaveBeenCalledWith('ws_1', 'p1', true);
      else expect(core.groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'internal-reading', projectId: 'p1', on: true });
      expect(onChanged).toHaveBeenCalled();
      r.unmount();
    }
  });

  it('says so where the group’s server is older and does not offer it', async () => {
    renderLib(<PdfSharingDialog core={sharing()} group={group} project={project({ role: 'owner', internalReading: undefined, readingNotOffered: true })} people={people} papers={[]} onShare={() => undefined} onChanged={async () => undefined} onClose={() => undefined} />);
    expect(await screen.findByText(/does not offer it yet: its operator updates it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Turn it/ })).not.toBeInTheDocument();
  });

  it('a member sees the option but not the switch; forgets a remembered preference; is offered the papers without a PDF', async () => {
    writePref('ws_1', 'p1', { basis: 'unknown', licence: '', internalReading: true, words: INTERNAL_READING_CONFIRMATION, audience: audienceOf(project(), people), at: '2026-12-31T00:00:00.000Z' });
    const onShare = vi.fn();
    const without = paper('g1', 'Alpha');
    const shared = paper('g2', 'Beta', { keep: { files: { asked: true, listed: 1 } } } as Partial<GroupPaper>);
    renderLib(<PdfSharingDialog core={sharing()} group={group} project={project()} people={people} papers={[without, shared]} onShare={onShare} onChanged={async () => undefined} onClose={() => undefined} />);
    await screen.findByRole('dialog', { name: 'PDF sharing in Reading' });
    expect(screen.queryByRole('button', { name: /Turn it/ })).not.toBeInTheDocument();
    expect(screen.getByText('Its owner or an administrator decides this.')).toBeInTheDocument();
    expect(screen.getByText(/shared too, on the basis “I don’t know”, for internal reading/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Share their PDFs from my library…' }));
    expect(onShare).toHaveBeenCalledWith([without]);
    fireEvent.click(screen.getByRole('button', { name: 'Forget my preference' }));
    await waitFor(() => expect(readPref('ws_1', 'p1')).toBeNull());
  });
});

describe('what the option is said to allow (R7-2-03)', () => {
  it('says unpublished work goes only with the institution’s approval, a publisher’s restriction never, and that the files are not printed', () => {
    for (const text of [READING_ON, READING_EXPLAINED]) {
      expect(text).toContain('A publisher’s restriction is never shared this way; unpublished work and work under review only with the institution’s approval.');
      expect(text).not.toMatch(/unpublished work (are|is) never/);
    }
    expect(READING_ON).toContain('not saved, printed, exported or passed on');
  });
});
