import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CoreSnapshot } from '@researchbase/domain/client';
import type { GroupFilesView, GroupTransfer } from '@researchbase/domain/groupFiles';
import type { GroupLibraryView, GroupPaper, GroupProject } from '@researchbase/domain/groupLibrary';
import type { GroupView } from '@researchbase/domain/groups';
import { SimulatedCore } from '../../demo/simulatedCore';
import { saveBytes } from '../dialogs/common';
import { renderLib } from '../dialogs/testHarness';
import { useNav } from '../nav';
import { GroupFilesDialog, type GroupFilesCore } from './GroupFilesDialog';

vi.mock('../dialogs/common', async (original) => ({ ...(await original<typeof import('../dialogs/common')>()), saveBytes: vi.fn() }));

const group: GroupView = { workspaceId: 'ws_1', name: 'Synthetic lab', origin: 'https://lab.example.org', state: 'open', waiting: 0, held: 0, conflicts: 0, leftOut: 0, last: null, lastDone: null };
const project = (over: Partial<GroupProject> = {}): GroupProject => ({ id: 'p1', name: 'Shared', visibility: 'group', ownerId: 'm1', role: 'researcher', filePolicy: 'any-audience', ...over });
const paper = (over: Partial<GroupPaper> = {}): GroupPaper => ({ id: 'w1', title: 'Synthetic paper', authors: [], year: 2024, venue: '', citationKey: 'k', entryType: 'article', status: 'published', places: [{ projectId: 'p1', folderId: null }], unsent: false, ...over });
const library = (...projects: GroupProject[]): GroupLibraryView => ({ workspaceId: 'ws_1', memberId: 'm2', directory: { projects, people: [{ id: 'm1', name: 'Ada Test', role: 'owner' }] }, folders: [], papers: [paper()], trash: [] });
const files = (over: Partial<GroupFilesView> = {}): GroupFilesView => ({
  versions: [
    { id: 'v1', workId: 'w1', sha256: 'a'.repeat(64), size: 2_500_000, parts: 1, partSize: 8_388_608, kind: 'pdf', label: 'Preprint', fileName: 'one.pdf', here: true, grants: [{ id: 'g1', projectId: 'p1', approvedBy: 'm1', approvedAt: '2026-01-01', canWithdraw: true }] },
    { id: 'v2', workId: 'w1', sha256: 'b'.repeat(64), size: 900, parts: 1, partSize: 8_388_608, kind: 'supplement', label: '', fileName: 'two.zip', here: false, grants: [{ id: 'g2', projectId: 'p1', approvedBy: 'mx', approvedAt: '2026-01-01', canWithdraw: false }] },
  ],
  usage: { usedBytes: 2_500_900, reservedBytes: 0, quotaBytes: 10_000_000_000, warning: false }, asked: true, ...over,
});
const fake = (over: Partial<Record<keyof GroupFilesCore, unknown>> = {}) => ({
  groupVersions: vi.fn(async () => files()), groupShareVersion: vi.fn(async () => ({ shared: true, versionId: 'v3' })),
  groupRead: vi.fn(async () => 'gp_1'), groupSaveVersion: vi.fn(async () => ({ bytes: new Uint8Array([1, 2]), fileName: 'one.pdf' })), groupWithdrawGrant: vi.fn(async () => undefined), groupCancelTransfer: vi.fn(async () => undefined), ...over,
}) as unknown as GroupFilesCore;

/** A personal library with two papers that have their file here, one of them this paper. */
function own(transfers: GroupTransfer[] = []) {
  const core = new SimulatedCore({ persist: false });
  const snap = core.getSnapshot();
  const [a, b] = snap.works;
  const version = (id: string, workId: string, fileName: string) => ({ version: { id, workId, label: '', fileHash: 'c'.repeat(64), pages: 1, sizeMb: 1, addedAt: '2026-01-01', kind: 'pdf' as const, fileName }, fileAvailable: true, grant: null, downloaded: true });
  const shown: CoreSnapshot = {
    ...snap, groups: { groups: [group], schedule: { frequency: 'automatic', minutes: 15 }, transfers },
    works: [
      { ...a!, work: { ...a!.work, id: 'x1', title: 'Another paper' }, versions: [version('o1', 'x1', 'another.pdf')] },
      { ...b!, work: { ...b!.work, id: 'x2', title: 'SYNTHETIC paper' }, versions: [version('o2', 'x2', 'mine.pdf')] },
    ],
  };
  vi.spyOn(core, 'getSnapshot').mockReturnValue(shown);
  return core;
}
const show = async (core = fake(), o: { view?: GroupLibraryView; paper?: GroupPaper; transfers?: GroupTransfer[] } = {}) => {
  renderLib(<GroupFilesDialog core={core} group={group} view={o.view ?? library(project())} paper={o.paper ?? paper()} onClose={() => undefined} />, own(o.transfers));
  await screen.findByRole('heading', { name: 'Files shared in the group' });
  return core;
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const field = (name: string | RegExp) => screen.getByRole('combobox', { name });

describe('the files of a group’s paper', () => {
  it('a group in a shared folder: no server named; its usage is told as the folder\u2019s, and a withdrawal as what it is there (D-183)', async () => {
    const core = fake({ groupVersions: vi.fn(async () => files({ usage: { usedBytes: 2_500_900, reservedBytes: 0, quotaBytes: 0, warning: false } })) });
    renderLib(<GroupFilesDialog core={core} group={{ ...group, origin: '', folder: 'D:\\Shared\\Lab' }} view={library(project())} paper={paper()} onClose={() => undefined} />, own());
    await screen.findByRole('heading', { name: 'Files shared in the group' });
    await screen.findByText(/take 2\.5 MB in the shared folder/);
    expect(screen.getByText(/nobody records who opens them/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Withdraw from Shared/ }));
    expect(screen.getByRole('dialog', { name: /Withdraw one\.pdf/ })).toHaveTextContent(/no longer open it from the group folder/);
    expect(document.body.textContent).not.toMatch(/server/i);
  });

  it('lists them with where and by whom they are shared, and saves one', async () => {
    const core = await show();
    const one = screen.getByRole('listitem', { name: 'one.pdf' });
    expect(one).toHaveTextContent('Preprint · 2.5 MB');
    expect(one).toHaveTextContent('In Shared, shared by Ada Test');
    expect(within(one).getByText('Kept on this computer')).toBeInTheDocument();
    const two = screen.getByRole('listitem', { name: 'two.zip' });
    expect(two).toHaveTextContent('shared by someone who left the group');
    expect(within(two).queryByRole('button', { name: /Withdraw/ })).toBeNull();
    expect(screen.getByText(/uses 2.5 MB of the server’s 10.00 GB/)).toBeInTheDocument();
    fireEvent.click(within(one).getByRole('button', { name: 'Save a copy…' }));
    await waitFor(() => expect(saveBytes).toHaveBeenCalledWith('one.pdf', [new Uint8Array([1, 2])], 'application/pdf'));
    expect(core.groupSaveVersion).toHaveBeenCalledWith('ws_1', 'w1', 'v1');
  });

  it('opens a PDF in the reader and closes; only a PDF, and only what can be fetched', async () => {
    const core = fake();
    const closed = vi.fn();
    const Tabs = () => <output aria-label="tabs">{useNav().tabs.map((t) => JSON.stringify(t)).join()}</output>;
    renderLib(<><GroupFilesDialog core={core} group={group} view={library(project())} paper={paper()} onClose={closed} /><Tabs /></>, own());
    fireEvent.click(await screen.findByRole('button', { name: 'Read one.pdf' }));
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect(core.groupRead).toHaveBeenCalledWith('ws_1', 'w1', 'v1');
    expect(screen.getByRole('status', { name: 'tabs' })).toHaveTextContent('"workId":"gp_1"');
    expect(screen.queryByRole('button', { name: 'Read two.zip' })).toBeNull();
  });

  it('a file that cannot be read here is said, and the dialog stays', async () => {
    const closed = vi.fn();
    renderLib(<GroupFilesDialog core={fake({ groupRead: vi.fn(async () => { throw new Error('This PDF is protected with a password.'); }) })} group={group} view={library(project())} paper={paper()} onClose={closed} />, own());
    fireEvent.click(await screen.findByRole('button', { name: 'Read one.pdf' }));
    expect(await screen.findByText(/protected with a password/)).toBeInTheDocument();
    expect(closed).not.toHaveBeenCalled();
  });

  it('without the server shows what is known, and saves only what is kept here', async () => {
    const groupVersions = vi.fn(async (_w: string, _p: string, ask: boolean) => {
      if (ask) throw new Error('The group server could not be reached.');
      return files({ usage: null, asked: false });
    });
    await show(fake({ groupVersions }));
    expect(screen.getByRole('alert')).toHaveTextContent('could not be reached');
    expect(within(screen.getByRole('listitem', { name: 'one.pdf' })).getByRole('button', { name: 'Save a copy…' })).toBeEnabled();
    expect(within(screen.getByRole('listitem', { name: 'two.zip' })).getByRole('button', { name: 'Save a copy…' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Withdraw/ })).toBeNull();
  });

  it('withdraws a file only after asking', async () => {
    const core = await show();
    fireEvent.click(button('Withdraw from Shared…'));
    const sure = screen.getByRole('dialog', { name: 'Withdraw one.pdf from Shared?' });
    expect(sure).toHaveTextContent('Copies they saved cannot be taken back');
    expect(core.groupWithdrawGrant).not.toHaveBeenCalled();
    fireEvent.click(within(sure).getByRole('button', { name: 'Withdraw the file' }));
    await waitFor(() => expect(core.groupWithdrawGrant).toHaveBeenCalledWith('ws_1', 'g1'));
    await waitFor(() => expect(core.groupVersions).toHaveBeenCalledTimes(2));
  });

  it('shares the person’s file of this paper once there is a reason and a confirmation', async () => {
    const core = await show();
    expect(field('File')).toHaveValue('o2');
    expect(button('Share the file')).toBeDisabled();
    expect(screen.getByText(/Rights are unknown/)).toBeInTheDocument();
    fireEvent.change(field('Why may it be passed on?'), { target: { value: 'own-work' } });
    expect(button('Share the file')).toBeDisabled();
    const confirm = () => screen.getByRole('checkbox', { name: /I confirm that passing this file on to the members of Shared/ });
    fireEvent.click(confirm());
    expect(button('Share the file')).toBeEnabled();
    // Another file, reason or project is another question.
    fireEvent.change(field('File'), { target: { value: 'o1' } });
    expect(screen.getByText(/belongs to another paper/)).toBeInTheDocument();
    expect(confirm()).not.toBeChecked();
    fireEvent.change(field('File'), { target: { value: 'o2' } });
    fireEvent.click(confirm());
    fireEvent.change(screen.getByRole('textbox', { name: /Version/ }), { target: { value: ' Preprint ' } });
    fireEvent.click(button('Share the file'));
    await waitFor(() => expect(core.groupShareVersion).toHaveBeenCalledWith('ws_1', 'o2', {
      workId: 'w1', projectId: 'p1', kind: 'pdf', label: 'Preprint', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true,
    }));
    expect(await screen.findByText('The file is shared.')).toBeInTheDocument();
  });

  it('says why a file cannot be shared, also when only the server knows', async () => {
    const core = fake({ groupShareVersion: vi.fn(async () => ({ shared: false, needsConfirmation: false, explanation: 'The project’s administrator has not allowed files.' })) });
    await show(core);
    fireEvent.change(field('Why may it be passed on?'), { target: { value: 'own-work' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm/ }));
    fireEvent.click(button('Share the file'));
    expect(await screen.findByRole('alert')).toHaveTextContent('has not allowed files');
    expect(screen.queryByText('The file is shared.')).toBeNull();
    // What the server has now is shown all the same.
    await waitFor(() => expect(core.groupVersions).toHaveBeenCalledTimes(2));
  });

  it('a project without files, unpublished work and a role that may not share are told apart', async () => {
    await show(fake(), { view: library(project({ filePolicy: 'none' }), project({ id: 'p2', name: 'Draft', filePolicy: 'any-audience' })), paper: paper({ status: 'unpublished', places: [{ projectId: 'p1', folderId: null }, { projectId: 'p2', folderId: null }] }) });
    fireEvent.change(field('Why may it be passed on?'), { target: { value: 'own-work' } });
    expect(screen.getByText(/needs your institution’s approval/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /My institution approved/ }));
    expect(screen.getByText(/administrator has not allowed files/)).toBeInTheDocument();
    expect(button('Share the file')).toBeDisabled();
    fireEvent.change(field('Project'), { target: { value: 'p2' } });
    expect(screen.getByRole('checkbox', { name: /I confirm/ })).toBeInTheDocument();
  });

  it('M25-09: says to exchange first where the server does not have the paper yet', async () => {
    await show(fake(), { paper: paper({ unsent: true }) });
    expect(screen.getByText(/exchange with the group first/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Share one of your files' })).toBeNull();
  });

  it('offers no sharing to a role that may not', async () => {
    await show(fake(), { view: library(project({ role: 'contributor' })) });
    expect(screen.queryByRole('heading', { name: 'Share one of your files' })).toBeNull();
  });

  it('shows how far a file is, and cancels it', async () => {
    const t: GroupTransfer = { id: 't1', workspaceId: 'ws_1', workId: 'w1', direction: 'up', fileName: 'mine.pdf', done: 2, of: 5 };
    const core = await show(fake(), { transfers: [t, { ...t, id: 't2', workId: 'other', fileName: 'other.pdf' }] });
    expect(screen.getByText('Sending mine.pdf: 2 of 5 parts')).toBeInTheDocument();
    expect(screen.queryByText(/Sending other\.pdf/)).toBeNull();
    fireEvent.click(button('Cancel sending'));
    expect(core.groupCancelTransfer).toHaveBeenCalledWith('t1');
  });
});

describe('what stays of a file', () => {
  it('says what this computer keeps and that fetching is recorded; under metadata only a file is fetched by name', async () => {
    const keep = { residency: 'metadata' as const, because: 'Set for this paper', words: false, own: 'metadata' as const };
    const away = files({ versions: files().versions.map((v) => ({ ...v, here: false })) });
    const core = await show(fake({ groupVersions: vi.fn(async () => away) }), { paper: paper({ keep }) });
    expect(screen.getByText('On this computer: Metadata only: set for this paper. A file you open is not kept here afterwards. The group’s server records who fetches a file.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download and read one.pdf' }));
    await waitFor(() => expect(core.groupRead).toHaveBeenCalledWith('ws_1', 'w1', 'v1'));
  });
  it('a file for internal reading: read in ResearchBase, not saved outside it; shared on both confirmations and the paper’s status (D-235, R7-1-04, R7-1-05)', async () => {
    const internal = files({ versions: [{ ...files().versions[0]!, grants: [{ ...files().versions[0]!.grants[0]!, reading: 'internal' as const }] }] });
    const core = fake({ groupVersions: vi.fn(async () => internal) });
    await show(core, { view: library(project({ internalReading: true })), paper: paper({ statusConfirmed: undefined }) });
    const one = await screen.findByRole('listitem', { name: 'one.pdf' });
    expect(within(one).queryByRole('button', { name: 'Save a copy…' })).not.toBeInTheDocument();
    expect(one).toHaveTextContent('For internal reading in the project only: it is read in ResearchBase, not saved or printed outside it.');
    expect(one).toHaveTextContent(', for internal reading');
    // Sharing one for internal reading: the ordinary confirmation, the members' authorization, and the paper's status.
    fireEvent.change(field('Why may it be passed on?'), { target: { value: 'institutional-licence' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm that passing this file on/ }));
    expect(button('Share the file')).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /authorized user under my institution’s licence/ }));
    expect(button('Share the file')).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /I checked that this paper is published, accepted or a preprint/ }));
    fireEvent.click(button('Share the file'));
    await waitFor(() => expect(core.groupShareVersion).toHaveBeenCalledWith('ws_1', 'o2', expect.objectContaining({
      rights: { basis: 'institutional-licence', licence: '', unpublished: false, institutionApproved: false }, confirmed: true, internalReading: true, publicChecked: true,
    })));
  });

  it('asks for the members’ authorization again when the project changes (R7-2-08)', async () => {
    const both = project({ internalReading: true });
    const other = project({ id: 'p2', name: 'Other', internalReading: true });
    await show(fake(), { view: library(both, other), paper: paper({ places: [{ projectId: 'p1', folderId: null }, { projectId: 'p2', folderId: null }] }) });
    fireEvent.change(field('Why may it be passed on?'), { target: { value: 'institutional-licence' } });
    const authorized = () => screen.getByRole('checkbox', { name: /authorized user under my institution’s licence/ }) as HTMLInputElement;
    fireEvent.click(authorized());
    expect(authorized().checked).toBe(true);
    fireEvent.change(field('Project'), { target: { value: 'p2' } });
    expect(authorized().checked).toBe(false);
  });

  it('asks no more than before where the project has no internal reading', async () => {
    await show(fake(), { paper: paper({ statusConfirmed: undefined }) });
    fireEvent.change(field('Why may it be passed on?'), { target: { value: 'institutional-licence' } });
    expect(screen.getByText(/does not permit passing the file on/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /authorized user/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /published, accepted or a preprint/ })).not.toBeInTheDocument();
  });
});
