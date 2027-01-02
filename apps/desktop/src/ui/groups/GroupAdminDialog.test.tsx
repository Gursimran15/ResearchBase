import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GroupAdminChange, GroupAdminView, GroupMember, GroupProjectAccess } from '@researchbase/domain/groupAdmin';
import type { GroupView } from '@researchbase/domain/groups';
import type { Role } from '@researchbase/domain/types';
import { GroupAdminDialog, type GroupAdminCore } from './GroupAdminDialog';

const group: GroupView = { workspaceId: 'ws_1', name: 'Synthetic lab', origin: 'https://lab.example.org', state: 'open', waiting: 0, held: 0, conflicts: 0, leftOut: 0, last: null, lastDone: null };
const member = (id: string, role: Role, over: Partial<GroupMember> = {}): GroupMember => ({ id, name: `${id} Test`, email: `${id}@example.org`, role, status: 'active', ...over });
const project = (over: Partial<GroupProjectAccess> = {}): GroupProjectAccess => ({ id: 'p_1', name: 'Shared', ownerId: 'ada', visibility: 'group', role: 'owner', canRead: true, ownerActive: true, filePolicy: 'none', onlineOnly: false, aiRule: 'local-only', internalReading: false, readingOffered: true, selectedMemberIds: [], roleOverrides: {}, version: 3, ...over });
const view = (over: Partial<GroupAdminView> = {}): GroupAdminView => ({ workspaceId: 'ws_1', memberId: 'ada', members: [member('ada', 'owner'), member('ben', 'researcher')], invitations: [], projects: [project()], ...over });
const fake = (v: GroupAdminView = view(), over: Partial<Record<keyof GroupAdminCore, unknown>> = {}) => ({
  groupAdmin: vi.fn(async () => v), groupAdminChange: vi.fn(async (_w: string, _c: GroupAdminChange) => undefined),
  groupInvite: vi.fn(async () => ({ invitation: 'researchbase-invite/1#synthetic', expiresAt: '2030-01-02T10:00:00.000Z' })), ...over,
}) as unknown as GroupAdminCore;
const show = async (core: GroupAdminCore) => {
  const onClose = vi.fn();
  render(<GroupAdminDialog core={core} group={group} onClose={onClose} />);
  await screen.findByRole('list', { name: 'Members' });
  return onClose;
};
const row = (name: string) => screen.getByRole('listitem', { name });
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('members, invitations and projects of a group', () => {
  it('says that the server could not be asked, and asks again', async () => {
    const groupAdmin = vi.fn().mockRejectedValueOnce(new Error('The group server could not be reached.')).mockResolvedValue(view());
    render(<GroupAdminDialog core={fake(view(), { groupAdmin })} group={group} onClose={() => undefined} />);
    expect(screen.getByRole('status')).toHaveTextContent('Asking');
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be reached');
    expect(screen.queryByRole('list')).toBeNull();
    fireEvent.click(button('Try again'));
    await screen.findByRole('list', { name: 'Members' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('approves a person who waits, and shows what the server has afterwards', async () => {
    const waiting = view({ members: [...view().members, member('cyd', 'viewer', { status: 'pending' })] });
    const core = fake(waiting, { groupAdmin: vi.fn().mockResolvedValueOnce(waiting).mockResolvedValue(view({ members: [...view().members, member('cyd', 'viewer')] })) });
    await show(core);
    expect(within(row('cyd Test')).getByText('Waiting for approval as viewer')).toBeInTheDocument();
    expect(within(row('ben Test')).queryByRole('button', { name: 'Approve' })).toBeNull();
    fireEvent.click(within(row('cyd Test')).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(within(row('cyd Test')).getByRole('combobox')).toHaveValue('viewer'));
    expect(core.groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'approve', memberId: 'cyd' });
    expect(screen.getByRole('status')).toHaveTextContent('cyd Test is a member now.');
  });

  it('lets the project’s administrator allow files, and tells everyone else what holds', async () => {
    const other = { id: 'p_2', name: 'Theirs', role: 'researcher' as const, filePolicy: 'any-audience' as const };
    const core = fake(view({ projects: [project(), project(other), project({ id: 'p_3', name: 'Unseen', role: null, canRead: false })] }));
    await show(core);
    fireEvent.change(screen.getByRole('combobox', { name: 'Files in Shared' }), { target: { value: 'any-audience' } });
    expect(row('Shared')).toHaveTextContent('Files members save a copy of cannot be taken back.');
    expect(core.groupAdminChange).not.toHaveBeenCalled();
    fireEvent.click(button('Change whether files may be shared in Shared'));
    await waitFor(() => expect(core.groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'file-policy', projectId: 'p_1', policy: 'any-audience' }));
    expect(screen.queryByRole('combobox', { name: 'Files in Theirs' })).toBeNull();
    expect(within(row('Theirs')).getByText('Files may be shared')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Files in Unseen' })).toBeNull();
  });

  it('turns Internal Research Group Reading on after saying what it means; an older server does not offer it (D-235, R7-1-01)', async () => {
    const other = { id: 'p_2', name: 'Theirs', role: 'researcher' as const, internalReading: true };
    const old = { id: 'p_4', name: 'Older', readingOffered: false };
    const core = fake(view({ projects: [project(), project(other), project(old)] }));
    await show(core);
    fireEvent.change(screen.getByRole('combobox', { name: 'Internal Research Group Reading in Shared' }), { target: { value: 'on' } });
    expect(row('Shared')).toHaveTextContent('for internal research reading only');
    expect(core.groupAdminChange).not.toHaveBeenCalled();
    fireEvent.click(button('Change whether Shared shares PDFs for internal reading'));
    await waitFor(() => expect(core.groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'internal-reading', projectId: 'p_1', on: true }));
    expect(screen.queryByRole('combobox', { name: 'Internal Research Group Reading in Theirs' })).toBeNull();
    expect(within(row('Theirs')).getByText('Internal reading: licensed and unknown-rights PDFs for members')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Internal Research Group Reading in Older' })).toBeNull();
    expect(within(row('Older')).getByText(/not offered by this group’s server yet/)).toBeInTheDocument();
  });

  it('M25-01: going through a list changes nothing; only the button beside it does', async () => {
    const core = fake(view({ projects: [project({ filePolicy: 'any-audience' })] }));
    await show(core);
    expect(button('Change the role of ben Test')).toBeDisabled();
    for (const value of ['admin', 'contributor', 'viewer', 'researcher', 'admin']) fireEvent.change(screen.getByRole('combobox', { name: 'Role of ben Test' }), { target: { value } });
    for (const value of ['none', 'selected-members', 'none']) fireEvent.change(screen.getByRole('combobox', { name: 'Files in Shared' }), { target: { value } });
    expect(core.groupAdminChange).not.toHaveBeenCalled();
    // What the choices mean is said before they are taken (M25-07).
    expect(row('ben Test')).toHaveTextContent('An admin sees everyone’s address');
    expect(row('Shared')).toHaveTextContent('Nobody can open the files shared in it any more');
    fireEvent.click(button('Change the role of ben Test'));
    await waitFor(() => expect(core.groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'set-role', memberId: 'ben', role: 'admin' }));
    expect(core.groupAdminChange).toHaveBeenCalledTimes(1);
    // What the server has afterwards is shown, not what was chosen: here it kept the old role.
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Role of ben Test' })).toHaveValue('researcher'));
  });

  it('M25-08: Escape answers the question asked, and leaves the dialog behind it open', async () => {
    const onClose = await show(fake());
    fireEvent.click(within(row('ben Test')).getByRole('button', { name: 'Remove…' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Remove ben Test from the group?' })).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('changes a role, but asks before it makes an owner', async () => {
    const core = fake();
    await show(core);
    const role = () => screen.getByRole('combobox', { name: 'Role of ben Test' });
    fireEvent.change(role(), { target: { value: 'viewer' } });
    fireEvent.click(button('Change the role of ben Test'));
    await waitFor(() => expect(core.groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'set-role', memberId: 'ben', role: 'viewer' }));
    await waitFor(() => expect(role()).toBeEnabled());
    fireEvent.change(role(), { target: { value: 'owner' } });
    fireEvent.click(button('Change the role of ben Test'));
    const sure = screen.getByRole('dialog', { name: 'Make ben Test owner?' });
    expect(core.groupAdminChange).toHaveBeenCalledTimes(1);
    fireEvent.click(within(sure).getByRole('button', { name: 'Cancel' }));
    expect(core.groupAdminChange).toHaveBeenCalledTimes(1);
    expect(role()).toHaveValue('researcher');
    // The only owner can neither step down nor leave.
    expect(screen.queryByRole('combobox', { name: 'Role of ada Test' })).toBeNull();
    expect(within(row('ada Test')).queryByRole('button')).toBeNull();
  });

  it('asks before it removes someone, and says why when the server refuses', async () => {
    const core = fake(view(), { groupAdminChange: vi.fn(async () => { throw new Error('Not found. Check the invitation, or ask whoever invited you.'); }) });
    await show(core);
    fireEvent.click(within(row('ben Test')).getByRole('button', { name: 'Remove…' }));
    const sure = screen.getByRole('dialog', { name: 'Remove ben Test from the group?' });
    expect(sure).toHaveTextContent('cannot be taken back');
    expect(core.groupAdminChange).not.toHaveBeenCalled();
    fireEvent.click(within(sure).getByRole('button', { name: 'Remove from the group' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not found. Check the invitation, or ask whoever invited you.');
    expect(core.groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'remove-member', memberId: 'ben' });
    // Read again: someone else may have been faster.
    expect(core.groupAdmin).toHaveBeenCalledTimes(2);
  });

  it('makes an invitation, shows it once, and withdraws an open one', async () => {
    const open = { id: 'i_1', role: 'viewer' as const, boundEmail: null, createdAt: '2030-01-01T10:00:00.000Z', expiresAt: '2030-01-02T10:00:00.000Z', state: 'open' as const, usedBy: null };
    const core = fake(view({ projects: [], invitations: [open, { ...open, id: 'i_2', state: 'used', usedBy: 'cyd Test' }] }));
    await show(core);
    fireEvent.change(screen.getByLabelText('New project'), { target: { value: 'Second' } });
    fireEvent.click(button('Create the project'));
    await screen.findByText('The project “Second” was created.');
    await waitFor(() => expect(button('Make an invitation')).toBeEnabled());
    fireEvent.change(screen.getByLabelText(/Only for this email address/), { target: { value: ' cyd@example.org ' } });
    fireEvent.change(screen.getByLabelText('Valid for'), { target: { value: '2' } });
    fireEvent.click(button('Make an invitation'));
    expect(await screen.findByLabelText('Invitation link, shown only now')).toHaveValue('researchbase-invite/1#synthetic');
    expect(core.groupInvite).toHaveBeenCalledWith('ws_1', { role: 'researcher', days: 2, email: 'cyd@example.org' });
    // What an earlier change said is not left standing beside it.
    expect(screen.queryByText(/was created/)).toBeNull();
    const list = screen.getByRole('list', { name: 'Invitations' });
    expect(list).toHaveTextContent('Used by cyd Test');
    expect(within(list).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(within(list).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(core.groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'withdraw-invitation', invitationId: 'i_1' }));
  });

  it('M25-04: an admin is not offered to withdraw an owner’s invitation, nor to give away an owner’s project', async () => {
    const open = { id: 'i_1', role: 'owner' as const, boundEmail: null, createdAt: '2030-01-01T10:00:00.000Z', expiresAt: '2030-01-02T10:00:00.000Z', state: 'open' as const, usedBy: null };
    const core = fake(view({ memberId: 'ben', members: [member('ada', 'owner'), member('ben', 'admin'), member('cyd', 'researcher')], invitations: [open, { ...open, id: 'i_2', role: 'viewer' }], projects: [project({ role: 'admin' }), project({ id: 'p_2', name: 'Cyd’s', ownerId: 'cyd', role: 'admin' })] }));
    await show(core);
    const [owners, viewers] = within(screen.getByRole('list', { name: 'Invitations' })).getAllByRole('listitem');
    expect(within(owners!).queryByRole('button')).toBeNull();
    expect(within(viewers!).getByRole('button', { name: 'Withdraw' })).toBeEnabled();
    fireEvent.click(within(row('Shared')).getByRole('button', { name: 'Who sees it…' }));
    expect(within(screen.getByRole('dialog', { name: 'Who sees “Shared”' })).getByLabelText('Owner')).toBeDisabled();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Who sees “Shared”' })).getByRole('button', { name: 'Cancel' }));

    // Given to someone else only after asking; and refusing the question leaves the form as it was.
    fireEvent.click(within(row('Cyd’s')).getByRole('button', { name: 'Who sees it…' }));
    const d = within(screen.getByRole('dialog', { name: 'Who sees “Cyd’s”' }));
    fireEvent.change(d.getByLabelText('Owner'), { target: { value: 'ben' } });
    fireEvent.click(d.getByRole('button', { name: 'Save' }));
    const sure = () => within(screen.getByRole('dialog', { name: 'Give “Cyd’s” to yourself?' }));
    fireEvent.click(sure().getByRole('button', { name: 'Cancel' }));
    expect(core.groupAdminChange).not.toHaveBeenCalled();
    expect(d.getByLabelText('Owner')).toHaveValue('ben');
    fireEvent.click(d.getByRole('button', { name: 'Save' }));
    fireEvent.click(sure().getByRole('button', { name: 'Give the project' }));
    await waitFor(() => expect(core.groupAdminChange).toHaveBeenCalledWith('ws_1', expect.objectContaining({ do: 'project-access', projectId: 'p_2', ownerId: 'ben' })));
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
  });

  it('M25-07: says what opening a project does to the files shared in it', async () => {
    await show(fake(view({ projects: [project({ visibility: 'selected', filePolicy: 'any-audience' }), project({ id: 'p_2', name: 'Without files', visibility: 'private' })] })));
    const says = (name: string) => {
      fireEvent.click(within(row(name)).getByRole('button', { name: 'Who sees it…' }));
      const d = screen.getByRole('dialog', { name: `Who sees “${name}”` });
      expect(d).not.toHaveTextContent('cannot be opened any more');
      fireEvent.change(within(d).getByLabelText('Who sees it'), { target: { value: 'group' } });
      const said = d.textContent!.includes('cannot be opened any more');
      fireEvent.click(within(d).getByRole('button', { name: 'Cancel' }));
      return said;
    };
    expect([says('Shared'), says('Without files')]).toEqual([true, false]);
  });

  it('a researcher creates projects and may leave, and is offered nothing else', async () => {
    const core = fake(view({ memberId: 'ben', members: [member('ada', 'owner', { email: null }), member('ben', 'researcher', { email: null })], invitations: null, projects: [project({ role: 'researcher' })] }));
    await show(core);
    expect(screen.queryByRole('heading', { name: 'Invitations' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Who sees it…/ })).toBeNull();
    expect(within(row('ada Test')).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('combobox', { name: /^Role of/ })).toBeNull();
    expect(within(row('ben Test')).getByRole('button', { name: 'Leave…' })).toBeEnabled();
    expect(button('Create the project')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('New project'), { target: { value: ' Synthetic project ' } });
    fireEvent.change(screen.getByLabelText('Who sees it'), { target: { value: 'private' } });
    fireEvent.click(button('Create the project'));
    await waitFor(() => expect(core.groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'create-project', name: 'Synthetic project', visibility: 'private' }));
    await waitFor(() => expect(screen.getByLabelText('New project')).toHaveValue(''));
  });

  it('changes who sees a project with the version shown, and keeps the dialog when the server refuses', async () => {
    const groupAdminChange = vi.fn().mockRejectedValueOnce(new Error('This project’s access was changed meanwhile.')).mockResolvedValue(undefined);
    const core = fake(view({ projects: [project({ roleOverrides: { ben: 'viewer' } })] }), { groupAdminChange });
    await show(core);
    fireEvent.click(button('Who sees it…'));
    const d = screen.getByRole('dialog', { name: 'Who sees “Shared”' });
    fireEvent.change(within(d).getByLabelText('Who sees it'), { target: { value: 'selected' } });
    fireEvent.click(within(d).getByRole('checkbox', { name: 'ben Test' }));
    fireEvent.change(within(d).getByRole('combobox', { name: 'Role of ben Test in this project' }), { target: { value: 'contributor' } });
    fireEvent.click(within(d).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(d).getByRole('alert')).toHaveTextContent('changed meanwhile'));
    expect(groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'project-access', projectId: 'p_1', version: 3, ownerId: 'ada', visibility: 'selected', selectedMemberIds: ['ben'], roleOverrides: { ben: 'contributor' } });
    await waitFor(() => expect(within(d).getByRole('button', { name: 'Save' })).toBeEnabled());
    fireEvent.click(within(d).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Who sees “Shared”' })).toBeNull());
  });

  it('says what a project one administers without seeing it is, and that its owner left', async () => {
    await show(fake(view({ memberId: 'ben', members: [member('ada', 'owner'), member('ben', 'admin')], projects: [project({ role: null, canRead: false, ownerId: 'gone', ownerActive: false })] })));
    expect(row('Shared')).toHaveTextContent('You administer it without seeing its papers');
    expect(row('Shared')).toHaveTextContent('Its owner left the group');
    fireEvent.click(button('Who sees it…'));
    expect(within(screen.getByRole('dialog', { name: 'Who sees “Shared”' })).getByRole('option', { name: 'Someone who left the group' })).toBeInTheDocument();
  });
});

describe('copies on members’ computers, and what was recorded', () => {
  it('whoever decides about the project’s files decides whether computers keep copies; the others are told', async () => {
    const theirs = project({ id: 'p_2', name: 'Theirs', role: 'researcher', onlineOnly: true });
    const core = fake(view({ projects: [project(), theirs, project({ id: 'p_3', name: 'Open one', role: 'viewer' })] }));
    await show(core);
    expect(within(row('Theirs')).getByText('Online only: no copies are kept')).toBeInTheDocument();
    expect(within(row('Open one')).queryByText(/Online only/)).toBeNull();
    const mine = within(row('Shared'));
    fireEvent.change(mine.getByLabelText('Copies of Shared on members’ computers'), { target: { value: 'online' } });
    expect(core.groupAdminChange).not.toHaveBeenCalled();
    expect(mine.getByText(/removes the copies from members’ computers at their next exchange; an older version/)).toBeInTheDocument();
    fireEvent.click(mine.getByRole('button', { name: 'Change whether computers may keep copies of Shared' }));
    await waitFor(() => expect(core.groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'online-only', projectId: 'p_1', onlineOnly: true }));
  });

  it('whoever decides about the project’s files decides where a model may read its papers; the others are told', async () => {
    const core = fake(view({ projects: [project(), project({ id: 'p_2', name: 'Theirs', role: 'researcher', aiRule: 'disabled' })] }));
    await show(core);
    expect(within(row('Theirs')).getByText('AI: not for its papers')).toBeInTheDocument();
    expect(within(row('Theirs')).queryByLabelText(/^AI for the papers/)).toBeNull();
    const mine = within(row('Shared'));
    const choice = mine.getByLabelText('AI for the papers of Shared');
    expect(choice).toHaveValue('local-only');
    fireEvent.change(choice, { target: { value: 'cloud-confirm' } });
    expect(mine.getByText(/may also go to the cloud service a member chose, after they confirmed each request\. .*a copy they saved is not reached by it/)).toBeInTheDocument();
    expect(core.groupAdminChange).not.toHaveBeenCalled();
    fireEvent.click(mine.getByRole('button', { name: 'Change where a model may read the papers of Shared' }));
    await waitFor(() => expect(core.groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'ai-rule', projectId: 'p_1', rule: 'cloud-confirm' }));
  });

  const entry = (seq: number, over: object = {}) => ({ seq, at: '2026-12-01T10:00:00.000Z', actor: { id: 'ada', name: 'ada Test' }, action: 'create-project', about: 'Shared', project: null, outcome: 'ok', ...over });
  it('the record is asked for only when wanted, of the group or of one project, and older entries after', async () => {
    const groupAudit = vi.fn(async (_w: string, _p: string | null, before: number | null) => (before ? { entries: [entry(1, { actor: null, action: 'restore-backup' })], next: null } : { entries: [entry(7), entry(5, { actor: { id: 'ben', name: 'ben Test' }, action: 'leave' })], next: 3 }));
    await show(fake(view(), { groupAudit }));
    expect(groupAudit).not.toHaveBeenCalled();
    expect(screen.getByText(/That a member fetched a file is recorded once a day; only that member and those who decide/)).toBeInTheDocument();
    fireEvent.click(button('Show the record'));
    const list = await screen.findByRole('list', { name: 'Recorded' });
    expect(within(list).getAllByRole('listitem').map((l) => l.textContent!.replace(/^.*?(You|ben)/, '$1'))).toEqual(['You created the project “Shared”.', 'ben Test left the group.']);
    fireEvent.click(button('Show older'));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3));
    expect(groupAudit.mock.calls).toEqual([['ws_1', null, null], ['ws_1', null, 3]]);
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    // What is shown is always of what is chosen.
    fireEvent.change(screen.getByLabelText('Record of'), { target: { value: 'p_1' } });
    expect(screen.queryByRole('list', { name: 'Recorded' })).toBeNull();
    fireEvent.click(button('Show the record'));
    await waitFor(() => expect(groupAudit).toHaveBeenLastCalledWith('ws_1', 'p_1', null));
  });

  it('a part of the record without anything for this member is said, and the older ones can still be asked for (review M30-08)', async () => {
    const groupAudit = vi.fn(async (_w: string, _p: string | null, before: number | null) => (before === null ? { entries: [], next: 40 } : before === 40 ? { entries: [], next: 20 } : { entries: [entry(7)], next: null }));
    await show(fake(view(), { groupAudit }));
    fireEvent.click(button('Show the record'));
    expect(await screen.findByText(/newest part of the record. Older parts follow/)).toBeInTheDocument();
    fireEvent.click(button('Show older'));
    await waitFor(() => expect(groupAudit).toHaveBeenLastCalledWith('ws_1', null, 40));
    await waitFor(() => expect(button('Show older')).toBeEnabled());
    fireEvent.click(button('Show older'));
    expect(await screen.findByText(/You created the project/)).toBeInTheDocument();
    expect(screen.queryByText(/Older parts follow/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  });

  it('a member without rights over the group is offered the projects only, and told why when it cannot be read', async () => {
    const groupAudit = vi.fn(async () => { throw new Error('The group server could not be reached.'); });
    await show(fake(view({ memberId: 'ben' }), { groupAudit }));
    expect(within(screen.getByLabelText('Record of')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Shared']);
    fireEvent.click(button('Show the record'));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be reached');
    expect(groupAudit).toHaveBeenCalledWith('ws_1', 'p_1', null);
  });
});
