import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GroupsView, GroupView } from '@researchbase/domain/groups';
import { GroupsPanel, groupStatus, type GroupsCore } from './GroupsPanel';
import { PROVIDERS } from './FolderGroupDialogs';

const view = (...groups: GroupView[]): GroupsView => ({ groups, schedule: { frequency: 'automatic', minutes: 15 } });
const folderGroup = (over: Partial<GroupView> = {}): GroupView => ({
  workspaceId: 'folder-g-1', name: 'Reading group', origin: '', folder: 'C:\\Users\\someone\\My Drive\\Reading group', state: 'open',
  waiting: 0, held: 0, conflicts: 0, leftOut: 0, last: null, lastDone: null, ...over,
});
const fake = (over: Partial<Record<keyof GroupsCore, unknown>> = {}) => ({
  groupKeysUnreadable: vi.fn(async () => null), groupExchange: vi.fn(async () => undefined), groupSetSchedule: vi.fn(async () => undefined), groupRemove: vi.fn(async () => undefined),
  groupIssues: vi.fn(async () => ({ held: [], conflicts: [] })), groupDecide: vi.fn(async () => undefined), groupKeepDefaults: vi.fn(async () => undefined),
  folderGroupCreate: vi.fn(async () => ({ workspaceId: 'folder-g-1', recoveryCode: 'abcde-fghij-klmno-pqrst-uvwxy' })),
  folderGroupJoin: vi.fn(async () => ({ workspaceId: 'folder-g-1', checkCode: 'abcd-efgh-ijkl' })),
  folderGroupRecover: vi.fn(async () => ({ workspaceId: 'folder-g-1', lost: 1 })),
  folderGroupCutLost: vi.fn(async () => undefined),
  folderGroupLostComputers: vi.fn(async () => ({ lost: ['d-old'], waiting: ['group'], unreachable: [{ scope: 'scope-1', packs: 4 }], computers: [{ device: 'd-old', name: 'Old laptop' }] })),
  folderGroupInvite: vi.fn(async () => 'rbg1.code'),
  folderGroupInviteDevice: vi.fn(async () => 'rbg1.device'),
  folderGroupRequests: vi.fn(async () => [{ id: 'req-1', name: 'Grace', role: 'member', admitted: false }]),
  folderGroupApprove: vi.fn(async () => undefined),
  folderGroupPeople: vi.fn(async () => [
    { key: 'p-ada', name: 'Ada', role: 'owner', removed: false, computers: 1, you: true },
    { key: 'p-grace', name: 'Grace', role: 'member', removed: false, computers: 2, you: false },
  ]),
  folderGroupRemovePerson: vi.fn(async () => undefined),
  folderGroupRemoveComputer: vi.fn(async () => undefined),
  folderGroupSetRole: vi.fn(async () => undefined),
  folderGroupSetAdmin: vi.fn(async () => undefined),
  folderGroupCreateProject: vi.fn(async () => 'project-1'),
  folderGroupRestrictProject: vi.fn(async () => 'scope-1'),
  folderGroupRestricted: vi.fn(async () => [
    { id: 'scope-1', name: 'Quiet results', members: ['p-ada'], mine: true },
    { id: 'scope-2', name: null, members: ['p-grace', 'p-lin'], mine: false },
  ]),
  folderGroupProjectMember: vi.fn(async () => undefined),
  ...over,
}) as unknown as GroupsCore;
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('groups in a shared folder, in the window (D-182)', () => {
  it('creating: the provider\u2019s steps, the names, the folder chosen by the system\u2019s dialog, the recovery code kept before an invitation', async () => {
    const core = fake();
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Create a group in a shared folder'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Google Drive for desktop/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByLabelText('OneDrive'));
    expect(within(dialog).getByText(/In File Explorer open OneDrive/)).toBeInTheDocument();
    expect(button('Choose the folder and create')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Name of the group'), { target: { value: ' Reading group ' } });
    fireEvent.change(screen.getByLabelText('Your name, as the others will see it'), { target: { value: 'Ada' } });
    fireEvent.click(button('Choose the folder and create'));
    await screen.findByText('Your group is ready');
    expect(core.folderGroupCreate).toHaveBeenCalledWith('Reading group', 'Ada');
    expect(screen.getByLabelText('Recovery code')).toHaveTextContent('abcde-fghij-klmno-pqrst-uvwxy');
    // The invitation waits until the person says the recovery code is kept.
    expect(screen.queryByRole('button', { name: 'Make an invitation' })).toBeNull();
    fireEvent.click(screen.getByLabelText(/I have kept the recovery code/));
    fireEvent.click(screen.getByLabelText(/Reader: reads only/));
    fireEvent.click(button('Make an invitation'));
    await waitFor(() => expect(screen.getByLabelText('Invitation code')).toHaveValue('rbg1.code'));
    expect(core.folderGroupInvite).toHaveBeenCalledWith('folder-g-1', 'reader');
  });

  it('creating: closing the system\u2019s dialog changes nothing; a refusal is shown', async () => {
    const core = fake({ folderGroupCreate: vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('This folder is not empty. Create a new, empty folder for the group in your synchronized storage, and choose it.')) });
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Create a group in a shared folder'));
    fireEvent.change(screen.getByLabelText('Name of the group'), { target: { value: 'G' } });
    fireEvent.change(screen.getByLabelText('Your name, as the others will see it'), { target: { value: 'Ada' } });
    fireEvent.click(button('Choose the folder and create'));
    await waitFor(() => expect(button('Choose the folder and create')).toBeEnabled());
    expect(screen.queryByText('Your group is ready')).toBeNull();
    fireEvent.click(button('Choose the folder and create'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not empty/);
  });

  it('joining: the code and the name, then the check code to read out and what happens next', async () => {
    const core = fake();
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Join a group in a shared folder'));
    fireEvent.click(screen.getByLabelText('SharePoint'));
    expect(screen.getByText(/choose “Sync” or “Add shortcut to My files”/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Invitation code'), { target: { value: ' rbg1.code ' } });
    fireEvent.change(screen.getByLabelText('Your name, as the others will see it'), { target: { value: 'Grace' } });
    fireEvent.click(button('Choose the folder and ask to join'));
    expect(await screen.findByLabelText('Check code')).toHaveTextContent('abcd-efgh-ijkl');
    expect(core.folderGroupJoin).toHaveBeenCalledWith('rbg1.code', 'Grace');
    expect(screen.getByText(/Wait for the approval/)).toBeInTheDocument();
  });

  it('a folder group\u2019s card: its folder, its state, and its own actions; approving with the check code; removing a person', async () => {
    const core = fake();
    render(<GroupsPanel core={core} view={view(folderGroup({ folderStatus: { at: '2026-12-29T00:00:00Z', complete: false, waiting: 2, massMissing: false, away: false, unreadable: 0, message: '2 files are still arriving from the provider. Wait; ResearchBase takes them in by itself.' } }))} />);
    const card = screen.getByRole('listitem', { name: 'Reading group' });
    expect(within(card).getByText(/My Drive/)).toBeInTheDocument();
    expect(within(card).getByRole('status')).toHaveTextContent(/still arriving/);
    // No server's actions on a folder group.
    expect(within(card).queryByRole('button', { name: /Sign out/ })).toBeNull();
    expect(within(card).queryByRole('button', { name: /Members and projects/ })).toBeNull();

    fireEvent.click(within(card).getByRole('button', { name: 'Requests to join…' }));
    await screen.findByText(/Grace/);
    fireEvent.change(screen.getByLabelText('Check code they read to you'), { target: { value: 'abcd-efgh-ijkl' } });
    fireEvent.click(button('Approve'));
    await screen.findByText(/Grace was approved/);
    expect(core.folderGroupApprove).toHaveBeenCalledWith('folder-g-1', 'req-1', 'abcd-efgh-ijkl');
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

    fireEvent.click(within(card).getByRole('button', { name: 'People…' }));
    await screen.findByText(/Grace/);
    expect(screen.getAllByRole('button', { name: 'Remove…' })).toHaveLength(1);
    // The owner changes a member's role; the owner's own is not offered.
    expect(screen.getAllByRole('button', { name: /Make a (reader|member)/ })).toHaveLength(1);
    fireEvent.click(button('Make a reader'));
    await screen.findByText(/Grace is now a reader/);
    expect(core.folderGroupSetRole).toHaveBeenCalledWith('folder-g-1', 'p-grace', 'reader', false, false);
    fireEvent.click(button('Remove…'));
    fireEvent.click(button('Remove Grace'));
    await screen.findByText(/Grace was removed/);
    expect(core.folderGroupRemovePerson).toHaveBeenCalledWith('folder-g-1', 'p-grace', false, false);
  });

  it('another of my computers (§7.4): a code for it, and its request shown as mine, approved with the check code it shows', async () => {
    const core = fake({ folderGroupRequests: vi.fn(async () => [{ id: 'req-2', name: 'Ada laptop', role: 'device', admitted: false }]) });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    const card = screen.getByRole('listitem', { name: 'Reading group' });
    fireEvent.click(within(card).getByRole('button', { name: 'Add another of my computers…' }));
    fireEvent.click(button('Make a code for my other computer'));
    await waitFor(() => expect(screen.getByLabelText('Invitation code')).toHaveValue('rbg1.device'));
    expect(core.folderGroupInviteDevice).toHaveBeenCalledWith('folder-g-1');
    expect(screen.getByRole('dialog')).toHaveTextContent(/joins as you/);
    fireEvent.click(button('Done'));
    fireEvent.click(within(card).getByRole('button', { name: 'Requests to join…' }));
    await screen.findByText(/Another computer of yours/);
    fireEvent.change(screen.getByLabelText('Check code your other computer shows'), { target: { value: 'abcd-efgh-ijkl' } });
    fireEvent.click(button('Approve'));
    await waitFor(() => expect(core.folderGroupApprove).toHaveBeenCalledWith('folder-g-1', 'req-2', 'abcd-efgh-ijkl'));
  });

  it('restricted projects (§6.2): an owner chooses who sees a new project, then adds and takes people off; others only see', async () => {
    const core = fake();
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    const card = screen.getByRole('listitem', { name: 'Reading group' });
    fireEvent.click(within(card).getByRole('button', { name: 'New project…' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name of the project'), { target: { value: ' Quiet results ' } });
    fireEvent.click(await within(dialog).findByLabelText(/Only you and the people you choose/));
    expect(within(dialog).getByText(/readable by them alone.*An owner or an administrator can add themself to it later, as every member sees/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByLabelText(/Grace \(member\)/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create the project' }));
    await waitFor(() => expect(core.folderGroupRestrictProject).toHaveBeenCalledWith('folder-g-1', 'Quiet results', ['p-grace']));
    expect(core.folderGroupCreateProject).not.toHaveBeenCalled();

    fireEvent.click(within(card).getByRole('button', { name: 'Restricted projects…' }));
    dialog = await screen.findByRole('dialog');
    const quiet = await within(dialog).findByRole('listitem', { name: 'Quiet results' });
    // One the owner is not in shows no name.
    expect(within(dialog).getByText('A restricted project you are not in (2)')).toBeInTheDocument();
    expect(within(quiet).getByLabelText(/Ada \(you\)/)).toBeDisabled();
    fireEvent.click(within(quiet).getByLabelText('Grace'));
    await waitFor(() => expect(core.folderGroupProjectMember).toHaveBeenCalledWith('folder-g-1', 'scope-1', 'p-grace', true, false, false));
    expect(await within(dialog).findByText(/Grace was added/)).toBeInTheDocument();
    // The owner adds herself to a project she is not in (R6-4h-01): the way to keep changes there always exists.
    const other = within(dialog).getByRole('listitem', { name: 'Restricted project 2' });
    expect(within(other).getByLabelText(/Ada \(you\)/)).toBeEnabled();
    // Asked first, with what it does (R6-4i-06); cancelling adds nothing.
    fireEvent.click(within(other).getByLabelText(/Ada \(you\)/));
    const ask = within(dialog).getByRole('group', { name: 'Add yourself to this project' });
    expect(ask).toHaveTextContent(/Every member sees that you were added, and you cannot take yourself off here afterwards/);
    // It names the project, and is announced (R6-6-11).
    expect(within(ask).getByRole('alert')).toHaveTextContent(/^Add yourself to the restricted project you are not in \(2\)\?/);
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(core.folderGroupProjectMember).not.toHaveBeenCalledWith('folder-g-1', 'scope-2', 'p-ada', true, false, false);
    fireEvent.click(within(other).getByLabelText(/Ada \(you\)/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add me to this project' }));
    await waitFor(() => expect(core.folderGroupProjectMember).toHaveBeenCalledWith('folder-g-1', 'scope-2', 'p-ada', true, false, false));
    expect(await within(dialog).findByText(/You were added, as every member sees\. This computer is given the project’s key by a member’s computer/)).toBeInTheDocument();
  });

  it('each provider\u2019s steps say to keep the group\u2019s folder on this computer, when making it and when accepting it (R6-6-10, R6-6b-06)', () => {
    expect(PROVIDERS.drive.make).toMatch(/Offline access › Available offline/);
    expect(PROVIDERS.drive.accept).toMatch(/Offline access › Available offline/);
    for (const p of [PROVIDERS.onedrive, PROVIDERS.sharepoint]) {
      expect(p.make).toMatch(/Always keep on this device/);
      expect(p.accept).toMatch(/Always keep on this device/);
    }
  });

  it('the question before adding oneself names the project as the list does: by its name, or by its number (R6-6b-02)', async () => {
    const core = fake({ folderGroupRestricted: vi.fn(async () => [
      { id: 'scope-2', name: null, members: ['p-grace'], mine: false },
      { id: 'scope-3', name: null, members: ['p-grace'], mine: false },
      { id: 'scope-4', name: 'Shared drafts', members: ['p-grace'], mine: false },
    ]) });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'Restricted projects…' }));
    const dialog = await screen.findByRole('dialog');
    const ask = (item: string, said: RegExp) => {
      fireEvent.click(within(within(dialog).getByRole('listitem', { name: item })).getByLabelText(/Ada \(you\)/));
      const q = within(dialog).getByRole('group', { name: 'Add yourself to this project' });
      expect(within(q).getByRole('alert')).toHaveTextContent(said);
      fireEvent.click(within(q).getByRole('button', { name: 'Cancel' }));
    };
    await within(dialog).findByText('A restricted project you are not in (2)');
    ask('Restricted project 2', /^Add yourself to the restricted project you are not in \(2\)\?/);
    ask('Shared drafts', /^Add yourself to \u201cShared drafts\u201d\?/);
    expect(core.folderGroupProjectMember).not.toHaveBeenCalled();
  });

  it('restricted projects: a member sees them and who is in them, and changes nothing; a new project is everyone\u2019s', async () => {
    const core = fake({ folderGroupPeople: vi.fn(async () => [
      { key: 'p-ada', name: 'Ada', role: 'owner', removed: false, computers: 1, you: false },
      { key: 'p-grace', name: 'Grace', role: 'member', removed: false, computers: 1, you: true },
    ]) });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    const card = screen.getByRole('listitem', { name: 'Reading group' });
    fireEvent.click(within(card).getByRole('button', { name: 'Restricted projects…' }));
    const dialog = await screen.findByRole('dialog');
    const quiet = await within(dialog).findByRole('listitem', { name: 'Quiet results' });
    expect(within(quiet).getByLabelText('Ada')).toBeChecked();
    for (const box of within(dialog).getAllByRole('checkbox')) expect(box).toBeDisabled();
    expect(within(quiet).getByLabelText('Ada').closest('label')).toHaveAttribute('title', expect.stringMatching(/Only an owner/));
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(within(card).getByRole('button', { name: 'New project…' }));
    const make = await screen.findByRole('dialog');
    await waitFor(() => expect(core.folderGroupPeople).toHaveBeenCalledTimes(2));
    expect(within(make).queryByText('Who sees it')).toBeNull();
    expect(within(make).getByText(/Every member of the group sees it/)).toBeInTheDocument();
  });

  it('recovering with the recovery code (§8.6): only when every computer is lost; then the lost ones are cut with the same code, refused until the keys arrived', async () => {
    const core = fake({ folderGroupCutLost: vi.fn().mockRejectedValueOnce(new Error('Not yet: this computer does not hold all the keys your lost computers held.')).mockResolvedValueOnce(undefined) });
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Recover my group with its recovery code…'));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Recovery code'), { target: { value: ' abcde-fghij-klmno-pqrst-uvwxy-z ' } });
    fireEvent.change(within(dialog).getByLabelText('A name for this computer'), { target: { value: 'New laptop' } });
    expect(button('Choose the folder and recover')).toBeDisabled();
    fireEvent.click(within(dialog).getByLabelText(/Every other computer of mine in this group is lost/));
    fireEvent.click(button('Choose the folder and recover'));
    await screen.findByText('This computer is now the owner’s');
    expect(core.folderGroupRecover).toHaveBeenCalledWith('abcde-fghij-klmno-pqrst-uvwxy-z', 'New laptop');
    fireEvent.click(button('Cut the lost computers'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Not yet/);
    fireEvent.click(button('Cut the lost computers'));
    expect(await screen.findByText(/Your lost computers were cut/)).toBeInTheDocument();
    expect(core.folderGroupCutLost).toHaveBeenLastCalledWith('folder-g-1', 'abcde-fghij-klmno-pqrst-uvwxy-z', false, undefined, false);
  });

  it('a person whose changes this computer cannot all read yet (R6-3-08): a role change and a removal ask first, then go on now', async () => {
    const core = fake({ folderGroupPeople: vi.fn(async () => [
      { key: 'p-ada', name: 'Ada', role: 'owner', removed: false, computers: 1, you: true },
      { key: 'p-grace', name: 'Grace', role: 'member', removed: false, computers: 1, you: false, unread: 3 },
    ]) });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'People…' }));
    await screen.findByText(/Grace/);
    fireEvent.click(button('Make a reader'));
    expect(core.folderGroupSetRole).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent(/cannot read 3 changes yet/);
    fireEvent.click(button('Make Grace a reader now'));
    await screen.findByText(/Grace is now a reader/);
    expect(core.folderGroupSetRole).toHaveBeenCalledWith('folder-g-1', 'p-grace', 'reader', true, false);
    fireEvent.click(button('Remove…'));
    fireEvent.click(button('Remove Grace now'));
    await screen.findByText(/Grace was removed/);
    expect(core.folderGroupRemovePerson).toHaveBeenCalledWith('folder-g-1', 'p-grace', true, false);
  });

  it('taking someone off a project, refused while their changes cannot all be read here, can be done now', async () => {
    const core = fake({ folderGroupRestricted: vi.fn(async () => [{ id: 'scope-1', name: 'Quiet results', members: ['p-ada', 'p-grace'], mine: true }]),
      folderGroupProjectMember: vi.fn().mockRejectedValueOnce(Object.assign(new Error('Not yet: this computer cannot read some changes that may be theirs, under keys another computer of the group still holds.'), { reason: 'not-read-yet' })).mockResolvedValueOnce(undefined) });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'Restricted projects…' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(await within(dialog).findByRole('listitem', { name: 'Quiet results' })).getByLabelText('Grace'));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Not yet/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take Grace off now' }));
    expect(await within(dialog).findByText(/Grace was taken off/)).toBeInTheDocument();
    expect(core.folderGroupProjectMember).toHaveBeenLastCalledWith('folder-g-1', 'scope-1', 'p-grace', false, true, false);
  });

  it('taking someone off a project this computer is not in, refused for their changes there, says that waiting does not help and how to keep them (R6-4h-05)', async () => {
    const core = fake({ folderGroupRestricted: vi.fn(async () => [{ id: 'scope-2', name: null, members: ['p-grace'], mine: false }]),
      folderGroupProjectMember: vi.fn().mockRejectedValueOnce(Object.assign(new Error('One change that may be theirs is in a restricted project this computer is not in.'), { reason: 'not-in-project' })).mockResolvedValueOnce(undefined) });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'Restricted projects…' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(await within(dialog).findByRole('listitem', { name: 'Restricted project 1' })).getByLabelText('Grace'));
    await within(dialog).findByRole('alert');
    expect(dialog).toHaveTextContent(/this computer cannot read: it is not in the project, so waiting does not help\. To keep it, add yourself to the project above/);
    expect(dialog).not.toHaveTextContent(/has not read yet/);
    // The box to add oneself is there.
    expect(within(dialog).getByLabelText(/Ada \(you\)/)).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take Grace off now' }));
    expect(await within(dialog).findByText(/Grace was taken off/)).toBeInTheDocument();
    expect(core.folderGroupProjectMember).toHaveBeenLastCalledWith('folder-g-1', 'scope-2', 'p-grace', false, true, false);
  });

  it('a request whose invitation was already used is said, with what to do, and offers no approval (R6-3b-15)', async () => {
    const core = fake({ folderGroupRequests: vi.fn(async () => [{ id: 'req-1', name: 'Grace', role: 'member', admitted: false }, { id: 'req-3', name: 'Mallory', role: 'member', admitted: false, spent: true }]) });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'Requests to join…' }));
    const dialog = await screen.findByRole('dialog');
    const open = await within(dialog).findByRole('list', { name: 'Requests to join' });
    expect(within(open).getAllByRole('listitem')).toHaveLength(1);
    expect(open).toHaveTextContent('Grace');
    expect(within(dialog).getByRole('list', { name: 'Requests with a used invitation' })).toHaveTextContent(/Mallory asked with an invitation that was already used.*make a new invitation/);
    expect(within(dialog).getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
  });

  it('only a refusal whose code says so offers taking someone off now, whatever its words (R6-3b-15)', async () => {
    const core = fake({ folderGroupRestricted: vi.fn(async () => [{ id: 'scope-1', name: 'Quiet results', members: ['p-ada', 'p-grace'], mine: true }]),
      folderGroupProjectMember: vi.fn().mockRejectedValueOnce(new Error('Not yet: this computer cannot read some changes that may be theirs.')) });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'Restricted projects…' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(await within(dialog).findByRole('listitem', { name: 'Quiet results' })).getByLabelText('Grace'));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Not yet/);
    expect(within(dialog).queryByRole('button', { name: 'Take Grace off now' })).toBeNull();
  });

  it('cutting the lost computers from the group\u2019s own entry (R6-3-06): what waits, what never comes, and cutting now', async () => {
    const core = fake();
    render(<GroupsPanel core={core} view={view(folderGroup({ lostComputers: 1 }))} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'Cut my lost computers…' }));
    const dialog = await screen.findByRole('dialog', { name: /Cut lost computers of yours/ });
    expect(await within(dialog).findByText(/Waiting for keys/)).toBeInTheDocument();
    // The computer recorded as lost at recovery is chosen already, by its name.
    expect(within(dialog).getByLabelText('Old laptop')).toBeChecked();
    expect(dialog).toHaveTextContent(/4 changes this computer cannot open/);
    fireEvent.change(within(dialog).getByLabelText('Recovery code'), { target: { value: ' abcde-fghij ' } });
    expect(within(dialog).getByRole('button', { name: 'Cut it' })).toBeDisabled();
    fireEvent.click(within(dialog).getByLabelText(/Cut now anyway/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cut them now' }));
    expect(await screen.findByText(/The computer was cut/)).toBeInTheDocument();
    expect(core.folderGroupCutLost).toHaveBeenCalledWith('folder-g-1', 'abcde-fghij', true, ['d-old'], false);
  });

  it('a cut refused for keys its plan did not show as waiting loads the plan again and offers its choice (R6-4d-05)', async () => {
    const plan = (waiting: string[]) => ({ lost: ['d-old'], waiting, unreachable: [], computers: [{ device: 'd-old', name: 'Old laptop' }] });
    const core = fake({
      folderGroupLostComputers: vi.fn().mockResolvedValueOnce(plan([])).mockResolvedValue(plan(['group'])),
      folderGroupCutLost: vi.fn().mockRejectedValueOnce(Object.assign(new Error('Not yet: another computer of the group still holds keys your lost computers held.'), { reason: 'keys-to-come' })).mockResolvedValueOnce(undefined),
    });
    render(<GroupsPanel core={core} view={view(folderGroup({ lostComputers: 1 }))} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'Cut my lost computers…' }));
    const dialog = await screen.findByRole('dialog', { name: /Cut lost computers of yours/ });
    await within(dialog).findByText(/holds every key they held/);
    fireEvent.change(within(dialog).getByLabelText('Recovery code'), { target: { value: 'abcde-fghij' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cut it' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/still holds keys/);
    expect(await within(dialog).findByText(/Waiting for keys/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cut it' })).toBeDisabled();
    fireEvent.click(within(dialog).getByLabelText(/without those keys/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cut them now' }));
    expect(await screen.findByText(/The computer was cut/)).toBeInTheDocument();
    expect(core.folderGroupCutLost).toHaveBeenLastCalledWith('folder-g-1', 'abcde-fghij', true, ['d-old'], false);
  });

  it('an owner with another computer chooses, by name, which one was lost (R6-3b-08); nothing is chosen by itself', async () => {
    const plan = (lost: string[]) => ({ lost, waiting: [], unreachable: [], computers: [{ device: 'd-desk', name: 'Desk' }, { device: 'd-old', name: 'Old laptop' }] });
    const core = fake({ folderGroupLostComputers: vi.fn(async (_w: string, devices?: string[]) => (devices ? plan(devices) : null)) });
    render(<GroupsPanel core={core} view={view(folderGroup({ ownComputers: 2 }))} />);
    expect(within(screen.getByRole('listitem', { name: 'Reading group' })).queryByRole('button', { name: 'Cut my lost computers…' })).toBeNull();
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'Cut a lost computer of mine…' }));
    const dialog = await screen.findByRole('dialog', { name: /Cut lost computers of yours/ });
    expect(await within(dialog).findByLabelText('Old laptop')).not.toBeChecked();
    expect(within(dialog).getByLabelText('Desk')).not.toBeChecked();
    fireEvent.change(within(dialog).getByLabelText('Recovery code'), { target: { value: 'abcde-fghij' } });
    expect(within(dialog).getByRole('button', { name: 'Cut them' })).toBeDisabled();
    fireEvent.click(within(dialog).getByLabelText('Old laptop'));
    expect(core.folderGroupLostComputers).toHaveBeenLastCalledWith('folder-g-1', ['d-old']);
    await within(dialog).findByText(/holds every key they held/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cut it' }));
    expect(await screen.findByText(/The computer was cut/)).toBeInTheDocument();
    expect(core.folderGroupCutLost).toHaveBeenCalledWith('folder-g-1', 'abcde-fghij', false, ['d-old'], false);
  });

  it('administrators (K-110): the owner makes a member an administrator and ends it, after confirming each', async () => {
    const core = fake({ folderGroupPeople: vi.fn(async () => [
      { key: 'p-ada', name: 'Ada', role: 'owner', removed: false, computers: 1, you: true, protected: true },
      { key: 'p-grace', name: 'Grace', role: 'member', removed: false, computers: 2, you: false },
      { key: 'p-lin', name: 'Lin', role: 'admin', removed: false, computers: 1, you: false, protected: true },
    ]) });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'People…' }));
    await screen.findByText(/Grace/);
    // Only for the member; the administrator's own button ends it.
    expect(screen.getAllByRole('button', { name: 'Make an administrator…' })).toHaveLength(1);
    fireEvent.click(button('Make an administrator…'));
    expect(screen.getByText(/Make Grace an administrator\? Their computers can then invite and approve people/)).toBeInTheDocument();
    expect(core.folderGroupSetAdmin).not.toHaveBeenCalled();
    fireEvent.click(button('Make Grace an administrator'));
    await screen.findByText(/Grace is now an administrator/);
    expect(core.folderGroupSetAdmin).toHaveBeenCalledWith('folder-g-1', 'p-grace', true, false);
    fireEvent.click(button('End administration…'));
    fireEvent.click(button('End Lin\u2019s administration'));
    await screen.findByText(/Lin is no longer an administrator/);
    expect(core.folderGroupSetAdmin).toHaveBeenCalledWith('folder-g-1', 'p-lin', false, false);
  });

  it('administrators (K-110): an administrator changes and removes members, but not the owner, another administrator or a former one, and makes no administrators', async () => {
    const core = fake({ folderGroupPeople: vi.fn(async () => [
      { key: 'p-ada', name: 'Ada', role: 'owner', removed: false, computers: 1, you: false, protected: true },
      { key: 'p-lin', name: 'Lin', role: 'admin', removed: false, computers: 1, you: true, protected: true },
      { key: 'p-grace', name: 'Grace', role: 'member', removed: false, computers: 2, you: false },
      { key: 'p-kim', name: 'Kim', role: 'member', removed: false, computers: 1, you: false, protected: true },
    ]) });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'People…' }));
    await screen.findByText(/Grace/);
    const row = (name: string) => within(screen.getByText(name).closest('li')!);
    // Grace, a member not protected: both actions. Kim, a former administrator, and Ada: none.
    expect(row('Grace').getByRole('button', { name: 'Make a reader' })).toBeInTheDocument();
    expect(row('Grace').getByRole('button', { name: 'Remove…' })).toBeInTheDocument();
    expect(row('Kim').queryAllByRole('button')).toHaveLength(0);
    expect(row('Ada').queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /administrator/ })).toBeNull();
    fireEvent.click(row('Grace').getByRole('button', { name: 'Remove…' }));
    fireEvent.click(button('Remove Grace'));
    await screen.findByText(/Grace was removed/);
    expect(core.folderGroupRemovePerson).toHaveBeenCalledWith('folder-g-1', 'p-grace', false, false);
  });

  it('a flow refused because this computer has not read the whole folder (R6-4b-01) is asked again with what going on does, then done now', async () => {
    const notRead = () => Object.assign(new Error('2 of the group\u2019s files have not arrived on this computer yet, and this change could set aside for everyone what they hold.'), { reason: 'not-whole' });
    const once = () => vi.fn().mockRejectedValueOnce(notRead()).mockResolvedValue(undefined);
    const core = fake({
      folderGroupPeople: vi.fn(async () => [
        { key: 'p-ada', name: 'Ada', role: 'owner', removed: false, computers: 1, you: true, protected: true },
        { key: 'p-grace', name: 'Grace', role: 'member', removed: false, computers: 1, you: false },
        { key: 'p-lin', name: 'Lin', role: 'admin', removed: false, computers: 1, you: false, protected: true },
      ]),
      folderGroupSetRole: once(), folderGroupRemovePerson: once(), folderGroupSetAdmin: once(),
    });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'People…' }));
    await screen.findByText(/Grace/);
    const goOn = /If you go on now anyway, this is done on what it has read so far/;
    // A role change, refused: the refusal's words, what going on does, and the choice to go on now.
    fireEvent.click(button('Make a reader'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/have not arrived on this computer yet/);
    expect(screen.getByRole('dialog')).toHaveTextContent(goOn);
    fireEvent.click(button('Make Grace a reader now'));
    await screen.findByText(/Grace is now a reader/);
    expect(core.folderGroupSetRole).toHaveBeenLastCalledWith('folder-g-1', 'p-grace', 'reader', false, true);
    // A removal (Grace's, the first).
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove…' })[0]!);
    fireEvent.click(button('Remove Grace'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/have not arrived/);
    expect(screen.getByRole('dialog')).toHaveTextContent(goOn);
    fireEvent.click(button('Remove Grace now'));
    await screen.findByText(/Grace was removed/);
    expect(core.folderGroupRemovePerson).toHaveBeenLastCalledWith('folder-g-1', 'p-grace', false, true);
    // Ending an administration (making one is the same call, `setAdmin` with true).
    fireEvent.click(button('End administration…'));
    fireEvent.click(button('End Lin\u2019s administration'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/have not arrived/);
    fireEvent.click(button('End Lin\u2019s administration now'));
    await screen.findByText(/Lin is no longer an administrator/);
    expect(core.folderGroupSetAdmin).toHaveBeenLastCalledWith('folder-g-1', 'p-lin', false, true);
  });

  it('cutting lost computers refused because this computer has not read the whole folder (R6-4b-01): from the group\u2019s entry and after a recovery, cut now', async () => {
    const notRead = () => Object.assign(new Error('Most of the group\u2019s files are gone from the shared folder on this computer, so what was written lately cannot be read.'), { reason: 'not-whole' });
    const core = fake({
      folderGroupLostComputers: vi.fn(async () => ({ lost: ['d-old'], waiting: [], unreachable: [], computers: [{ device: 'd-old', name: 'Old laptop' }] })),
      folderGroupCutLost: vi.fn().mockRejectedValueOnce(notRead()).mockResolvedValueOnce(undefined).mockRejectedValueOnce(notRead()).mockResolvedValueOnce(undefined),
    });
    const { unmount } = render(<GroupsPanel core={core} view={view(folderGroup({ lostComputers: 1 }))} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'Cut my lost computers…' }));
    const dialog = await screen.findByRole('dialog', { name: /Cut lost computers of yours/ });
    await within(dialog).findByText(/holds every key they held/);
    fireEvent.change(within(dialog).getByLabelText('Recovery code'), { target: { value: 'abcde-fghij' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cut it' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Most of the group/);
    expect(dialog).toHaveTextContent(/If you go on now anyway/);
    expect(within(dialog).getByRole('button', { name: 'Cut it' })).toBeDisabled();
    fireEvent.click(within(dialog).getByLabelText(/Cut now anyway/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cut them now' }));
    expect(await screen.findByText(/The computer was cut/)).toBeInTheDocument();
    expect(core.folderGroupCutLost).toHaveBeenLastCalledWith('folder-g-1', 'abcde-fghij', false, ['d-old'], true);
    unmount();
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Recover my group with its recovery code…'));
    const recover = screen.getByRole('dialog');
    fireEvent.change(within(recover).getByLabelText('Recovery code'), { target: { value: 'abcde-fghij' } });
    fireEvent.change(within(recover).getByLabelText('A name for this computer'), { target: { value: 'New laptop' } });
    fireEvent.click(within(recover).getByLabelText(/Every other computer of mine in this group is lost/));
    fireEvent.click(button('Choose the folder and recover'));
    await screen.findByText('This computer is now the owner’s');
    fireEvent.click(button('Cut the lost computers'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Most of the group/);
    expect(screen.getByRole('dialog')).toHaveTextContent(/If you go on now anyway/);
    fireEvent.click(button('Cut them now anyway'));
    expect(await screen.findByText(/Your lost computers were cut/)).toBeInTheDocument();
    expect(core.folderGroupCutLost).toHaveBeenLastCalledWith('folder-g-1', 'abcde-fghij', false, undefined, true);
  });

  it('going past the read is never going past the keys, nor the other way (R6-4c-02): People, the cut, and after a recovery', async () => {
    const notWhole = () => Object.assign(new Error('2 of the group\u2019s files have not arrived on this computer yet.'), { reason: 'not-whole' });
    const keysToCome = () => Object.assign(new Error('Not yet: another computer of the group still holds keys your lost computers held.'), { reason: 'keys-to-come' });
    const core = fake({
      folderGroupPeople: vi.fn(async () => [
        { key: 'p-ada', name: 'Ada', role: 'owner', removed: false, computers: 1, you: true, protected: true },
        { key: 'p-grace', name: 'Grace', role: 'member', removed: false, computers: 1, you: false, unread: 2 },
      ]),
      folderGroupRemovePerson: vi.fn().mockRejectedValueOnce(notWhole()).mockResolvedValue(undefined),
      folderGroupLostComputers: vi.fn(async () => ({ lost: ['d-old'], waiting: ['group'], unreachable: [], computers: [{ device: 'd-old', name: 'Old laptop' }] })),
      folderGroupCutLost: vi.fn().mockRejectedValueOnce(notWhole()).mockResolvedValueOnce(undefined).mockRejectedValueOnce(notWhole()).mockRejectedValueOnce(keysToCome()),
    });
    const first = render(<GroupsPanel core={core} view={view(folderGroup({ lostComputers: 1 }))} />);
    // People: the keys' wait is shown and chosen first; the read's refusal still comes, and is chosen on its own.
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'People…' }));
    await screen.findByText(/Grace/);
    fireEvent.click(button('Remove…'));
    expect(screen.getByRole('dialog')).toHaveTextContent(/cannot read 2 changes yet/);
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/If you go on now anyway/);
    fireEvent.click(button('Remove Grace now'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/have not arrived/);
    expect(core.folderGroupRemovePerson).toHaveBeenLastCalledWith('folder-g-1', 'p-grace', true, false);
    expect(screen.getByRole('dialog')).toHaveTextContent(/If you go on now anyway/);
    fireEvent.click(button('Remove Grace now'));
    await screen.findByText(/Grace was removed/);
    expect(core.folderGroupRemovePerson).toHaveBeenLastCalledWith('folder-g-1', 'p-grace', true, true);
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' }).at(-1)!);
    // The cut: keys wait and the read is not whole; each box goes past its own, and the cut needs both.
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'Cut my lost computers…' }));
    const dialog = await screen.findByRole('dialog', { name: /Cut lost computers of yours/ });
    await within(dialog).findByText(/Waiting for keys/);
    fireEvent.change(within(dialog).getByLabelText('Recovery code'), { target: { value: 'abcde-fghij' } });
    fireEvent.click(within(dialog).getByLabelText(/without those keys/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cut them now' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/have not arrived/);
    expect(core.folderGroupCutLost).toHaveBeenLastCalledWith('folder-g-1', 'abcde-fghij', true, ['d-old'], false);
    expect(within(dialog).getByRole('button', { name: 'Cut them now' })).toBeDisabled();
    fireEvent.click(within(dialog).getByLabelText(/on what this computer has read/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cut them now' }));
    expect(await screen.findByText(/The computer was cut/)).toBeInTheDocument();
    expect(core.folderGroupCutLost).toHaveBeenLastCalledWith('folder-g-1', 'abcde-fghij', true, ['d-old'], true);
    first.unmount();
    // After a recovery: going past the read never goes past the keys; refused for the keys, no button cuts, and the
    // window points to the one that shows what waits.
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Recover my group with its recovery code…'));
    const recover = screen.getByRole('dialog');
    fireEvent.change(within(recover).getByLabelText('Recovery code'), { target: { value: 'abcde-fghij' } });
    fireEvent.change(within(recover).getByLabelText('A name for this computer'), { target: { value: 'New laptop' } });
    fireEvent.click(within(recover).getByLabelText(/Every other computer of mine in this group is lost/));
    fireEvent.click(button('Choose the folder and recover'));
    await screen.findByText('This computer is now the owner’s');
    fireEvent.click(button('Cut the lost computers'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/have not arrived/);
    fireEvent.click(button('Cut them now anyway'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/still holds keys/);
    expect(core.folderGroupCutLost).toHaveBeenLastCalledWith('folder-g-1', 'abcde-fghij', false, undefined, true);
    expect(screen.queryByRole('button', { name: /^Cut/ })).toBeNull();
    expect(screen.getByRole('dialog')).toHaveTextContent(/choose Cut my lost computers… on the group/);
  });

  it('removing a folder group\u2019s copy says what is lost and how to come back; for a copy that could not be opened, that its changes cannot be counted (R6-4b-05)', async () => {
    for (const [state, words] of [['open', /with 2 changes that were not written to the folder yet, 1 change that waits for your decision, 1 conflict of yours not decided yet\./],
      ['unavailable', /any change of yours that was not written to the folder yet or waits for your decision: this copy could not be opened/]] as const) {
      // What waits for a decision is counted too (R6-4c-04).
      const { unmount } = render(<GroupsPanel core={fake()} view={view(folderGroup({ state, ...(state === 'open' ? { waiting: 2, held: 1, conflicts: 1 } : {}) }))} />);
      fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: /^Remove/ }));
      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveTextContent(words);
      expect(dialog).toHaveTextContent(/if you are the group’s owner, add this computer from another of yours, or, if this was your only one, recover the group with its recovery code/);
      unmount();
    }
  });

  it('the mode\u2019s limits are said before it is chosen, and exactly at a removal and at the end of administration (R6-4-12, R6-4-07)', async () => {
    const limits = [/does not take away their access to the folder/, /can still read the group’s names, roles and number of computers, but not what is written once their removal has reached the others’ computers/, /Removed words stay/, /recovery code cannot be changed: whoever learns it controls/, /Each computer enforces the group’s rules for itself/, /an owner or an administrator can add themself to any restricted project, as every member sees/, /uses a group server/];
    for (const opening of ['Create a group in a shared folder', 'Join a group in a shared folder']) {
      const { unmount } = render(<GroupsPanel core={fake()} view={view()} />);
      fireEvent.click(button(opening));
      const dialog = within(screen.getByRole('dialog'));
      for (const words of limits) expect(dialog.getByText(words)).toBeInTheDocument();
      expect(dialog.getByText(/can delete its files/)).toBeInTheDocument();
      unmount();
    }
    const core = fake({ folderGroupPeople: vi.fn(async () => [
      { key: 'p-ada', name: 'Ada', role: 'owner', removed: false, computers: 1, you: true, protected: true },
      { key: 'p-grace', name: 'Grace', role: 'member', removed: false, computers: 1, you: false },
      { key: 'p-lin', name: 'Lin', role: 'admin', removed: false, computers: 1, you: false, protected: true, unread: 2 },
    ]) });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'People…' }));
    await screen.findByText(/Grace/);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove…' })[0]!);
    const removal = screen.getByRole('dialog');
    expect(removal).toHaveTextContent(/sealed under keys they do not hold/);
    expect(removal).toHaveTextContent(/never what is written once the removal has reached the others\. Stop sharing the folder with them in your storage provider too/);
    expect(removal).not.toHaveTextContent(/nothing written after|never what is written after\./);
    expect(removal).not.toHaveTextContent(/stop receiving what is written from now on/);
    fireEvent.click(button('End administration…'));
    const ending = screen.getByRole('dialog');
    expect(ending).toHaveTextContent(/What this computer has received of what they did as an administrator stands/);
    expect(ending).toHaveTextContent(/has not reached this computer yet is set aside for everyone and cannot be brought back/);
    // Lin's changes this computer cannot read yet are said here too.
    expect(ending).toHaveTextContent(/cannot read 2 changes yet/);
  });

  it('says what a folder group waits for, in its own words', () => {
    expect(groupStatus(folderGroup({ state: 'pending' }))).toMatch(/read your check code/);
  });

  it('one of a member\u2019s computers is cut on its own (§14.3, D-15): offered only when they have several, confirmed, and asked again for what this computer has not read', async () => {
    const notWhole = () => Object.assign(new Error('2 of the group\u2019s files have not arrived on this computer yet.'), { reason: 'not-whole' });
    const core = fake({
      folderGroupPeople: vi.fn(async () => [
        { key: 'p-ada', name: 'Ada', role: 'owner', removed: false, computers: 1, you: true, protected: true, devices: [{ id: 'd-ada', name: 'Ada', here: true }] },
        { key: 'p-grace', name: 'Grace', role: 'member', removed: false, computers: 2, you: false, unread: 0, devices: [{ id: 'd-grace', name: 'Grace laptop', here: false, unread: 0 }, { id: 'd-desk', name: 'Grace desk', here: false, unread: 3 }] },
        { key: 'p-lin', name: 'Lin', role: 'reader', removed: false, computers: 1, you: false, unread: 0, devices: [{ id: 'd-lin', name: 'Lin', here: false, unread: 0 }] },
      ]),
      folderGroupRemoveComputer: vi.fn().mockRejectedValueOnce(notWhole()).mockResolvedValue(undefined),
    });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'People…' }));
    await screen.findByText(/Lin/);
    // Grace has two computers, each offered; Lin's only one and the owner's own are not.
    expect(screen.getAllByRole('button', { name: /^Cut / }).map((b) => b.textContent)).toEqual(['Cut Grace laptop…', 'Cut Grace desk…']);
    fireEvent.click(button('Cut Grace desk…'));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/Cut Grace desk, one of Grace’s computers\? Use this for a computer that is lost or stolen/);
    expect(dialog).toHaveTextContent(/Grace stays in the group with their other computers/);
    // The lost computer still receives the folder through Grace's storage account until it is signed out (R6-4f-04).
    expect(dialog).toHaveTextContent(/Ask them to sign that computer out of their storage provider’s account too/);
    // What this computer cannot read yet of that computer, not of Grace's other one, is shown and chosen.
    expect(dialog).toHaveTextContent(/cannot read 3 changes yet that may be that computer’s/);
    fireEvent.click(button('Cut Grace desk now'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/have not arrived/);
    expect(core.folderGroupRemoveComputer).toHaveBeenLastCalledWith('folder-g-1', 'd-desk', true, false);
    expect(screen.getByRole('dialog')).toHaveTextContent(/If you go on now anyway/);
    fireEvent.click(button('Cut Grace desk now'));
    expect(await screen.findByText(/Grace desk was cut/)).toHaveTextContent(/Ask them to sign Grace desk out of their storage provider’s account too/);
    expect(core.folderGroupRemoveComputer).toHaveBeenLastCalledWith('folder-g-1', 'd-desk', true, true);
    expect(core.folderGroupRemovePerson).not.toHaveBeenCalled();
    // The other computer, with nothing unread, is cut at the first confirmation, past nothing.
    fireEvent.click(button('Cut Grace laptop…'));
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/cannot read/);
    fireEvent.click(button('Cut Grace laptop'));
    await screen.findByText(/Grace laptop was cut/);
    expect(core.folderGroupRemoveComputer).toHaveBeenLastCalledWith('folder-g-1', 'd-grace', false, false);
  });

  it('what may be a computer’s in a restricted project this computer is not in (R6-4f-01): said apart, that waiting does not help, and who can keep it', async () => {
    const core = fake({
      folderGroupPeople: vi.fn(async () => [
        { key: 'p-ada', name: 'Ada', role: 'owner', removed: false, computers: 1, you: true, protected: true, devices: [{ id: 'd-ada', name: 'Ada', here: true }] },
        { key: 'p-grace', name: 'Grace', role: 'member', removed: false, computers: 2, you: false, unread: 0, outside: 2, devices: [{ id: 'd-grace', name: 'Grace laptop', here: false, unread: 0 }, { id: 'd-desk', name: 'Grace desk', here: false, unread: 0, outside: 2 }] },
      ]),
    });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'People…' }));
    await screen.findByText(/Grace laptop/);
    fireEvent.click(button('Cut Grace desk…'));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/2 changes that may be that computer’s are in a restricted project this computer is not in\. Its keys come only to the project’s members, so waiting does not help/);
    // Grace is not protected: both ways of keeping them are said (R6-4g-01).
    expect(dialog).toHaveTextContent(/add yourself in Restricted projects to the restricted projects they are in and you are not \(or have an owner or an administrator add you\); once this computer has exchanged with the group, do this again\. Or ask an owner or an administrator who is in those projects to do this instead/);
    // Not told to wait for an exchange that will never bring them.
    expect(dialog).not.toHaveTextContent(/try again after that exchange/);
    fireEvent.click(button('Cut Grace desk now'));
    await screen.findByText(/Grace desk was cut/);
    expect(core.folderGroupRemoveComputer).toHaveBeenLastCalledWith('folder-g-1', 'd-desk', true, false);
    // A role change for someone with such changes asks first too.
    fireEvent.click(button('Make a reader'));
    expect(screen.getByRole('dialog')).toHaveTextContent(/2 changes that may be theirs are in a restricted project/);
    expect(core.folderGroupSetRole).not.toHaveBeenCalled();
  });

  it('changes in a restricted project this computer is not in, for a protected person, after a refusal the window did not foresee, beside keys that can come (R6-4g-01, R6-4g-05)', async () => {
    const inProject = () => Object.assign(new Error('Some changes that may be theirs are in a restricted project this computer is not in.'), { reason: 'not-in-project' });
    const core = fake({
      folderGroupPeople: vi.fn(async () => [
        { key: 'p-ada', name: 'Ada', role: 'owner', removed: false, computers: 1, you: true, protected: true, devices: [{ id: 'd-ada', name: 'Ada', here: true }] },
        // Ben, an administrator: protected, so the owner alone acts on him; his laptop's counts were loaded before his desk wrote.
        { key: 'p-ben', name: 'Ben', role: 'admin', removed: false, computers: 2, you: false, protected: true, unread: 0, devices: [{ id: 'd-ben', name: 'Ben laptop', here: false, unread: 0 }, { id: 'd-ben2', name: 'Ben desk', here: false, unread: 0 }] },
        { key: 'p-lin', name: 'Lin', role: 'reader', removed: false, computers: 1, you: false, unread: 1, outside: 2, devices: [{ id: 'd-lin', name: 'Lin', here: false, unread: 1, outside: 2 }] },
      ]),
      folderGroupRemoveComputer: vi.fn().mockRejectedValueOnce(inProject()).mockResolvedValue(undefined),
    });
    render(<GroupsPanel core={core} view={view(folderGroup())} />);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Reading group' })).getByRole('button', { name: 'People…' }));
    await screen.findByText(/Lin/);
    // Nothing counted when the window was opened: cut at the first confirmation, refused by the core for the project.
    fireEvent.click(button('Cut Ben desk…'));
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/restricted project/);
    fireEvent.click(button('Cut Ben desk'));
    await screen.findByRole('alert');
    const dialog = screen.getByRole('dialog');
    // The paragraph is chosen from the refusal: the project's, not a wait for an exchange; for a protected person, only
    // being added keeps them.
    expect(dialog).toHaveTextContent(/Some changes that may be that computer’s are in a restricted project this computer is not in/);
    expect(dialog).toHaveTextContent(/add you\); once this computer has exchanged with the group, do this again\./);
    expect(dialog).not.toHaveTextContent(/to do this instead/);
    expect(dialog).not.toHaveTextContent(/try again after that exchange/);
    fireEvent.click(button('Cut Ben desk now'));
    await screen.findByText(/Ben desk was cut/);
    expect(core.folderGroupRemoveComputer).toHaveBeenLastCalledWith('folder-g-1', 'd-ben2', true, false);
    // Both counts above 0: both paragraphs, each with its own advice.
    const lin = () => within(screen.getAllByRole('listitem').find((li) => li.textContent?.startsWith('Lin'))!);
    fireEvent.click(lin().getByRole('button', { name: 'Remove…' }));
    const removing = screen.getByRole('dialog');
    expect(removing).toHaveTextContent(/2 changes that may be theirs are in a restricted project this computer is not in/);
    expect(removing).toHaveTextContent(/cannot read one change yet that may be theirs: another computer of the group holds the keys/);
    // Making a reader a member is not asked about: it sets nothing aside (R6-4g-05).
    fireEvent.click(lin().getByRole('button', { name: 'Make a member' }));
    await waitFor(() => expect(core.folderGroupSetRole).toHaveBeenCalledWith('folder-g-1', 'p-lin', 'member', false, false));
  });
});
