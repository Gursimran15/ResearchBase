import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GroupAdminChange, GroupAdminView, GroupMember } from '@researchbase/domain/groupAdmin';
import type { GroupsView, GroupView } from '@researchbase/domain/groups';
import { KEY_ISSUER } from '@researchbase/domain/keyAccounts';
import { GroupsPanel, type GroupsCore } from './GroupsPanel';
import { GroupAdminDialog, type GroupAdminCore } from './GroupAdminDialog';

/** Groups joined with this computer's own key (ADR 0052 §2): the screens of joining, waiting and approving. */
const ORIGIN = 'https://lab.example.org';
const group = (over: Partial<GroupView> = {}): GroupView => ({ workspaceId: 'ws_1', name: 'Synthetic lab', origin: ORIGIN, state: 'open', waiting: 0, held: 0, conflicts: 0, leftOut: 0, last: null, lastDone: null, ...over });
const view = (...groups: GroupView[]): GroupsView => ({ groups, schedule: { frequency: 'automatic', minutes: 15 } });
const fake = (over: Record<string, unknown> = {}) => ({
  groupKeysUnreadable: vi.fn(async () => null), groupStartKeysAgain: vi.fn(async () => undefined),
  groupLook: vi.fn(async () => ({ origin: ORIGIN, providers: [], key: true })), groupJoinWithKey: vi.fn(async () => group({ state: 'pending', key: true })), groupJoin: vi.fn(),
  groupCheckCode: vi.fn(async () => '1234-5678-9012-3456'), groupWays: vi.fn(async () => ({ providers: [], key: true })), groupAttach: vi.fn(async () => ['Synthetic lab']), groupSignInAgain: vi.fn(async () => undefined),
  groupCancelSignIn: vi.fn(async () => undefined), groupExchange: vi.fn(), groupSetSchedule: vi.fn(), groupIssues: vi.fn(async () => ({ held: [], conflicts: [] })), groupDecide: vi.fn(), ...over,
}) as unknown as GroupsCore;
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('a group joined with this computer’s key', () => {
  it('joins with a name and no browser; Join waits for the name', async () => {
    const core = fake();
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Join with an invitation'));
    fireEvent.change(screen.getByLabelText('Invitation link'), { target: { value: 'rb-invite' } });
    fireEvent.click(button('Continue'));
    expect(await screen.findByText(/no account anywhere else is needed/)).toBeInTheDocument();
    expect(button('Join')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Your name, as the group will see it'), { target: { value: '  Ben ' } });
    fireEvent.click(button('Join'));
    await waitFor(() => expect(core.groupJoinWithKey).toHaveBeenCalledWith('rb-invite', 'Ben'));
    expect(core.groupJoin).not.toHaveBeenCalled();
    expect(screen.queryByText(/Continue in your browser/)).toBeNull();
  });

  it('where the server takes a provider too, the person chooses; the key asks for the name', async () => {
    const core = fake({ groupLook: vi.fn(async () => ({ origin: ORIGIN, providers: [{ issuer: 'https://login.example.org', clientId: 'c' }], key: true })) });
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Join with an invitation'));
    fireEvent.change(screen.getByLabelText('Invitation link'), { target: { value: 'rb-invite' } });
    fireEvent.click(button('Continue'));
    const keyWay = await screen.findByRole('radio', { name: /This computer/ });
    expect(screen.queryByLabelText('Your name, as the group will see it')).toBeNull();
    fireEvent.click(keyWay);
    expect(screen.getByLabelText('Your name, as the group will see it')).toBeInTheDocument();
  });

  it('where this computer cannot keep a key, joining says why, and offers a provider if there is one (review R4-W5S2-05)', async () => {
    const why = 'This computer cannot keep a key for the group safely: the Secret Service is not available here. Join from a computer where it is, or ask for a group with a sign-in provider.';
    const only = fake({ groupLook: vi.fn(async () => ({ origin: ORIGIN, providers: [], key: false, keyProblem: why })) });
    const { unmount } = render(<GroupsPanel core={only} view={view()} />);
    fireEvent.click(button('Join with an invitation'));
    fireEvent.change(screen.getByLabelText('Invitation link'), { target: { value: 'rb-invite' } });
    fireEvent.click(button('Continue'));
    expect(await screen.findByRole('alert')).toHaveTextContent(why);
    expect(screen.getByRole('alert')).not.toHaveTextContent('sign-in provider below');
    expect(button('Sign in and join')).toBeDisabled();
    expect(screen.queryByRole('radio')).toBeNull();
    unmount();
    const both = fake({ groupLook: vi.fn(async () => ({ origin: ORIGIN, providers: [{ issuer: 'https://login.example.org', clientId: 'c' }], key: false, keyProblem: why })) });
    render(<GroupsPanel core={both} view={view()} />);
    fireEvent.click(button('Join with an invitation'));
    fireEvent.change(screen.getByLabelText('Invitation link'), { target: { value: 'rb-invite' } });
    fireEvent.click(button('Continue'));
    expect(await screen.findByRole('alert')).toHaveTextContent(`${why} You can still join with a sign-in provider below.`);
    expect(screen.queryByRole('radio', { name: /This computer/ })).toBeNull();
    expect(button('Sign in and join')).toBeEnabled();
  });

  it('a pending key group shows its check code, to be read out by speaking', async () => {
    render(<GroupsPanel core={fake()} view={view(group({ state: 'pending', key: true }))} />);
    expect(await screen.findByText('1234-5678-9012-3456')).toBeInTheDocument();
    // The code is read inside a group named by what it is for (review R4-W5S2-08).
    expect(within(screen.getByRole('group', { name: /by speaking to them, not in the message/ })).getByText('1234-5678-9012-3456')).toBeInTheDocument();
    // A key account is one computer: no list of computers to remove.
    expect(screen.queryByRole('button', { name: 'Your computers…' })).toBeNull();
  });

  it('says when another computer used this computer’s key', () => {
    render(<GroupsPanel core={fake()} view={view(group({ key: true, usedElsewhere: { at: new Date().toISOString(), deviceName: 'Laptop' } }))} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/opened with your key on another computer \(Laptop/);
  });

  it('names that other computer by its system, not “This computer”, also when an earlier version sent that name', () => {
    render(<GroupsPanel core={fake()} view={view(group({ key: true, usedElsewhere: { at: new Date().toISOString(), deviceName: 'This computer (Linux)' } }))} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/opened with your key on another computer \(A Linux computer,/);
    expect(screen.getByRole('alert')).not.toHaveTextContent('This computer (');
  });

  it('creates a group with this computer’s key and the creator’s code, which is not shown as typed (ADR 0052 §3)', async () => {
    const core = fake({ groupCreate: vi.fn(async () => group({ key: true })) });
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Create a group on a server'));
    fireEvent.change(screen.getByLabelText('Server address'), { target: { value: ORIGIN } });
    fireEvent.change(screen.getByLabelText('Name of the group'), { target: { value: 'Reading group' } });
    fireEvent.click(button('Continue'));
    const code = await screen.findByLabelText('Creator’s code');
    expect(code).toHaveAttribute('type', 'password');
    expect(button('Create')).toBeDisabled();
    fireEvent.change(code, { target: { value: ' secret-code ' } });
    fireEvent.change(screen.getByLabelText('Your name, as the group will see it'), { target: { value: 'Ada' } });
    fireEvent.click(button('Create'));
    await waitFor(() => expect(core.groupCreate).toHaveBeenCalledWith(ORIGIN, 'Reading group', KEY_ISSUER, { creatorCode: 'secret-code', personName: 'Ada' }));
  });

  it('signing in again and adding a group offer this computer’s key', async () => {
    const core = fake();
    render(<GroupsPanel core={core} view={view(group({ key: true, last: { at: new Date().toISOString(), status: 'signed-out', message: null } }))} />);
    fireEvent.click(button('Sign in again'));
    fireEvent.click(button('Continue'));
    expect(await screen.findByRole('radio', { name: /This computer/ })).toBeChecked();
    fireEvent.click(button('Sign in'));
    await waitFor(() => expect(core.groupSignInAgain).toHaveBeenCalledWith(ORIGIN, KEY_ISSUER));
  });

  it('a recovery code from the server’s administrator makes this computer an owner again, with a name (ADR 0052 §3)', async () => {
    const core = fake({ groupRecover: vi.fn(async () => group({ key: true })) });
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Add a group you belong to'));
    fireEvent.change(screen.getByLabelText('Server address'), { target: { value: ORIGIN } });
    fireEvent.click(button('Continue'));
    const asked = await screen.findByLabelText('I have a recovery code from the server’s administrator');
    expect(button('Add')).toBeEnabled();
    fireEvent.click(asked);
    const become = button('Become its owner');
    expect(become).toBeDisabled();
    const code = screen.getByLabelText('Recovery code');
    expect(code).toHaveAttribute('type', 'password');
    fireEvent.change(code, { target: { value: 'a-recovery-code-of-the-administrator' } });
    expect(become).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Your name, as the group will see it'), { target: { value: 'Cyd' } });
    fireEvent.click(become);
    await waitFor(() => expect(core.groupRecover).toHaveBeenCalledWith(ORIGIN, 'a-recovery-code-of-the-administrator', 'Cyd'));
    expect(core.groupAttach).not.toHaveBeenCalled();
  });
});

describe('approving a member who joined with their computer’s key', () => {
  const member = (id: string, over: Partial<GroupMember> = {}): GroupMember => ({ id, name: `${id} Test`, email: null, role: 'researcher', status: 'active', ...over });
  const admin: GroupAdminView = { workspaceId: 'ws_1', memberId: 'ada', members: [member('ada', { role: 'owner' }), member('ben', { status: 'pending', kind: 'key', checkReady: true })], invitations: [], projects: [] };
  const core = () => ({ groupAdmin: vi.fn(async () => admin), groupAdminChange: vi.fn(async (_w: string, _c: GroupAdminChange) => undefined), groupInvite: vi.fn() }) as unknown as GroupAdminCore;

  it('asks for the code read out, and approves only with sixteen digits, sending them', async () => {
    const c = core();
    render(<GroupAdminDialog core={c} group={group()} onClose={() => undefined} />);
    await screen.findByRole('list', { name: 'Members' });
    const ben = screen.getByRole('listitem', { name: 'ben Test' });
    expect(within(ben).getByText(/no address checked/)).toBeInTheDocument();
    expect(within(ben).queryByRole('button', { name: 'Approve' })).toBeNull();
    fireEvent.click(within(ben).getByRole('button', { name: 'Approve…' }));
    const field = within(ben).getByLabelText(/read you the check code/);
    const approve = within(ben).getByRole('button', { name: 'Approve' });
    expect(approve).toBeDisabled();
    expect(field).toHaveAccessibleDescription('The code has sixteen digits.');
    fireEvent.change(field, { target: { value: '1234 5678 9012 345' } });
    expect(approve).toBeDisabled();
    fireEvent.change(field, { target: { value: '1234 5678 9012 3456' } });
    fireEvent.click(approve);
    await waitFor(() => expect(c.groupAdminChange).toHaveBeenCalledWith('ws_1', { do: 'approve', memberId: 'ben', checkCode: '1234 5678 9012 3456' }));
  });

  it('the approver sees the computer’s name, and that another member has the same name (review R4-W5S2-04)', async () => {
    const twins: GroupAdminView = { ...admin, members: [member('ada', { role: 'owner' }), member('ben', { name: 'Ben' }), member('mal', { name: ' ben ', status: 'pending', kind: 'key', checkReady: true, device: 'This computer (Linux) 2' }), member('cyd', { name: 'Cyd', status: 'pending', kind: 'key', checkReady: true, device: null })] };
    render(<GroupAdminDialog core={{ ...core(), groupAdmin: vi.fn(async () => twins) } as unknown as GroupAdminCore} group={group()} onClose={() => undefined} />);
    await screen.findByRole('list', { name: 'Members' });
    const of = (name: string) => within(screen.getByRole('listitem', { name }));
    // The system's own name of a computer is said as the system's kind, as in the computers' list.
    expect(of('ben').getByText('Joined with their computer (“A Linux computer 2”); no address checked')).toBeInTheDocument();
    expect(of('Cyd').getByText('Joined with their computer; no address checked')).toBeInTheDocument();
    expect(of('ben').getByText('Another member has this name')).toBeInTheDocument();
    expect(of('Ben').getByText('Another member has this name')).toBeInTheDocument();
    expect(of('Cyd').queryByText('Another member has this name')).toBeNull();
    expect(of('ada Test').queryByText('Another member has this name')).toBeNull();
  });

  it('removing a key member says their key no longer opens anything; removing another member does not (review R4-W5S2-08)', async () => {
    const both: GroupAdminView = { ...admin, members: [member('ada', { role: 'owner' }), member('ben', { kind: 'key' }), member('cyd')] };
    render(<GroupAdminDialog core={{ ...core(), groupAdmin: vi.fn(async () => both) } as unknown as GroupAdminCore} group={group()} onClose={() => undefined} />);
    await screen.findByRole('list', { name: 'Members' });
    fireEvent.click(within(screen.getByRole('listitem', { name: 'ben Test' })).getByRole('button', { name: 'Remove…' }));
    expect(await screen.findByText(/The key on their computer no longer opens anything in the group/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(screen.getByRole('listitem', { name: 'cyd Test' })).getByRole('button', { name: 'Remove…' }));
    expect(await screen.findByText(/Their access ends now/)).toBeInTheDocument();
    expect(screen.queryByText(/The key on their computer/)).toBeNull();
  });

  it('a refused code leaves the field with what was typed, to correct it', async () => {
    const c = { ...core(), groupAdminChange: vi.fn().mockRejectedValueOnce(new Error('This is not the check code this person’s computer shows.')).mockResolvedValue(undefined) } as unknown as GroupAdminCore;
    render(<GroupAdminDialog core={c} group={group()} onClose={() => undefined} />);
    await screen.findByRole('list', { name: 'Members' });
    fireEvent.click(screen.getByRole('button', { name: 'Approve…' }));
    fireEvent.change(screen.getByLabelText(/read you the check code/), { target: { value: '0000-0000-0000-0000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('not the check code');
    expect(screen.getByLabelText(/read you the check code/)).toHaveValue('0000-0000-0000-0000');
  });

  it('says when their computer has not finished joining', async () => {
    const c = { ...core(), groupAdmin: vi.fn(async () => ({ ...admin, members: [admin.members[0]!, { ...admin.members[1]!, checkReady: false }] })) } as unknown as GroupAdminCore;
    render(<GroupAdminDialog core={c} group={group()} onClose={() => undefined} />);
    await screen.findByRole('list', { name: 'Members' });
    fireEvent.click(screen.getByRole('button', { name: 'Approve…' }));
    expect(screen.getByText(/has not finished joining/)).toBeInTheDocument();
  });
});
