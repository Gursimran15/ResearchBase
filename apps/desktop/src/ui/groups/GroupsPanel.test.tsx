import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { removalSignIn } from '@researchbase/domain/groups';
import { describe, expect, it, vi } from 'vitest';
import type { GroupIssues, GroupsView, GroupView } from '@researchbase/domain/groups';
import { groupsBrief, GroupsPanel, groupStatus, type GroupsCore } from './GroupsPanel';

const ORIGIN = 'https://lab.example.org';
const group = (over: Partial<GroupView> = {}): GroupView => ({ workspaceId: 'ws_1', name: 'Synthetic lab', origin: ORIGIN, state: 'open', waiting: 0, held: 0, conflicts: 0, leftOut: 0, last: null, lastDone: null, ...over });
const view = (...groups: GroupView[]): GroupsView => ({ groups, schedule: { frequency: 'automatic', minutes: 15 } });
const providers = [{ issuer: 'https://login.example.org', clientId: 'c' }, { issuer: 'https://other.example.org', clientId: 'd' }];
const fake = (over: Partial<Record<keyof GroupsCore, unknown>> = {}) => ({
  groupKeysUnreadable: vi.fn(async () => null), groupStartKeysAgain: vi.fn(async () => undefined),
  groupLook: vi.fn(async () => ({ origin: ORIGIN, providers })), groupProviders: vi.fn(async () => providers), groupWays: vi.fn(async () => ({ providers, key: false })), groupJoin: vi.fn(async () => group()), groupCreate: vi.fn(async () => group()),
  groupSignInAgain: vi.fn(async () => undefined), groupAttach: vi.fn(async () => ['Synthetic lab']), groupSignOut: vi.fn(async () => true), groupComputers: vi.fn(async () => computers), groupRemoveComputer: vi.fn(async () => undefined), groupRemove: vi.fn(async () => undefined), groupCancelSignIn: vi.fn(async () => undefined), groupExchange: vi.fn(async () => undefined), groupSetSchedule: vi.fn(async () => undefined),
  groupIssues: vi.fn(async () => ({ held: [], conflicts: [] })), groupDecide: vi.fn(async () => undefined), ...over,
}) as unknown as GroupsCore;
const computer = (over: object) => ({ id: 'device_1', name: 'Desk', since: '2026-01-02T10:00:00.000Z', state: 'in-use', here: false, ...over });
const computers = { account: 'ada@example.org', computers: [computer({ id: 'device_2', name: 'Laptop' }), computer({ here: true }), computer({ id: 'device_0', name: 'Old', state: 'signed-out' })] };
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('the groups of this computer', () => {
  it('shows where an invitation leads before it signs in, and joins with the chosen sign-in', async () => {
    let finish!: () => void;
    const core = fake({ groupJoin: vi.fn(() => new Promise((r) => { finish = () => r(group()); })) });
    render(<GroupsPanel core={core} view={view()} />);
    expect(screen.getByText(/have not joined a group/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Exchange now' })).toBeNull();
    fireEvent.click(button('Join with an invitation'));
    expect(button('Continue')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Invitation link'), { target: { value: '  rb-invite \n' } });
    fireEvent.click(button('Continue'));
    expect(await screen.findByText('lab.example.org')).toBeInTheDocument();
    expect(core.groupLook).toHaveBeenCalledWith('rb-invite');
    expect(core.groupJoin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: 'other.example.org' }));
    expect(screen.queryByText(/Continue in your browser/)).toBeNull();
    fireEvent.click(button('Sign in and join'));
    expect(screen.getByText(/Continue in your browser/)).toBeInTheDocument();
    expect(button('Sign in and join')).toBeDisabled();
    finish();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(core.groupJoin).toHaveBeenCalledWith('rb-invite', 'https://other.example.org');
    expect(core.groupCancelSignIn).not.toHaveBeenCalled();
  });

  it('cancelling while the browser is open ends the sign-in; before that there is none to end', async () => {
    const core = fake({ groupJoin: vi.fn(() => new Promise(() => undefined)) });
    render(<GroupsPanel core={core} view={view()} />);
    const upToSignIn = async () => {
      fireEvent.click(button('Join with an invitation'));
      fireEvent.change(screen.getByLabelText('Invitation link'), { target: { value: 'rb-invite' } });
      fireEvent.click(button('Continue'));
      return screen.findByRole('button', { name: 'Sign in and join' });
    };
    await upToSignIn();
    fireEvent.click(button('Cancel'));
    expect(core.groupCancelSignIn).not.toHaveBeenCalled();
    fireEvent.click(await upToSignIn());
    fireEvent.click(button('Cancel'));
    expect(core.groupCancelSignIn).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says in the dialog why it did not work, and looks again when the invitation is changed', async () => {
    const core = fake({ groupJoin: vi.fn(async () => { throw new Error('The sign-in was cancelled.'); }) });
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Join with an invitation'));
    fireEvent.change(screen.getByLabelText('Invitation link'), { target: { value: 'one' } });
    fireEvent.click(button('Continue'));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in and join' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The sign-in was cancelled.');
    expect(button('Sign in and join')).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Invitation link'), { target: { value: 'two' } });
    expect(screen.queryByRole('button', { name: 'Sign in and join' })).toBeNull();
    expect(button('Continue')).toBeEnabled();
  });

  it('creates a group on a server, after asking that server how one signs in', async () => {
    const core = fake();
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Create a group on a server'));
    fireEvent.change(screen.getByLabelText('Server address'), { target: { value: ORIGIN } });
    expect(button('Continue')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Name of the group'), { target: { value: ' Lab ' } });
    fireEvent.click(button('Continue'));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in and create' }));
    await waitFor(() => expect(core.groupCreate).toHaveBeenCalledWith(ORIGIN, 'Lab', 'https://login.example.org'));
  });

  it('tells how each group stands, and offers to sign in again only when signed out', async () => {
    const at = new Date().toISOString();
    const core = fake();
    render(
      <GroupsPanel
        core={core}
        view={view(
          group({ last: { at, status: 'done', message: null }, waiting: 1 }),
          group({ workspaceId: 'ws_2', name: 'Away', last: { at, status: 'signed-out', message: null }, lastDone: at, waiting: 2 }),
          group({ workspaceId: 'ws_3', name: 'Ended', state: 'locked' }),
          group({ workspaceId: 'ws_4', name: 'New', state: 'pending' }),
        )}
      />,
    );
    const of = (name: string) => within(screen.getByRole('listitem', { name }));
    expect(of('Synthetic lab').getByRole('status')).toHaveTextContent('Exchanged just now. 1 change waits to be sent.');
    expect(of('Ended').getByText(/Your access to this group ended/)).toBeInTheDocument();
    expect(of('New').getByText(/has to approve you/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Sign in again' })).toHaveLength(1);
    fireEvent.click(of('Away').getByRole('button', { name: 'Sign in again' }));
    fireEvent.click(button('Continue'));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(core.groupSignInAgain).toHaveBeenCalledWith(ORIGIN, 'https://login.example.org'));
  });

  it('a project that ended is told with what went with it, until the person has seen it', async () => {
    const at = new Date().toISOString();
    const core = fake();
    const ended = [
      { projectId: 'p_1', name: 'Closing', at, removed: true, unsent: 2 },
      { projectId: 'p_2', name: 'Waiting', at, removed: false, unsent: 0 },
      { projectId: 'p_3', name: '', at, removed: true, unsent: 1 },
    ];
    const { rerender } = render(<GroupsPanel core={core} view={view(group({ ended }))} />);
    expect(screen.getByText(/access to the project “Closing” ended; this computer learned of it just now.*removed from this computer, with 2 changes of yours that were not sent\. Copies you saved elsewhere/)).toBeInTheDocument();
    expect(screen.getByText(/no longer see the project “Waiting”.*locked on this computer until the server confirms/)).toBeInTheDocument();
    expect(screen.getByText(/access to a project ended.*with 1 change of yours that was not sent/)).toBeInTheDocument();
    fireEvent.click(button('Understood: Closing'));
    await waitFor(() => expect(core.groupDecide).toHaveBeenCalledWith('ws_1', { do: 'seen-ended', projectId: 'p_1' }));
    rerender(<GroupsPanel core={core} view={view(group())} />);
    expect(screen.queryByText(/ended/)).toBeNull();
  });

  it('M26-06: says when a file is still being removed, and what an earlier membership took along', async () => {
    const at = new Date().toISOString();
    const core = fake();
    render(<GroupsPanel core={core} view={view(group({ ended: [{ projectId: 'p_1', name: 'Closing', at, removed: true, removing: true, unsent: 0 }, { projectId: null, name: 'Synthetic lab', at, removed: true, unsent: 2 }] }))} />);
    expect(screen.getByText(/Its papers are removed; a file of it that another program is using goes at the next exchange/)).toBeInTheDocument();
    expect(screen.getByText(/earlier membership in this group ended.*was removed, with 2 changes of yours that were not sent/)).toBeInTheDocument();
    fireEvent.click(button('Understood: your earlier membership'));
    await waitFor(() => expect(core.groupDecide).toHaveBeenCalledWith('ws_1', { do: 'seen-ended', projectId: null }));
  });

  it('a group that ended, and one locked until its server answers, are told apart', () => {
    const at = new Date().toISOString();
    const gone = group({ state: 'locked', ended: [{ projectId: null, name: 'Synthetic lab', at, removed: true, unsent: 1 }] });
    expect(groupStatus(gone)).toMatch(/access to this group ended.*removes its papers and files from this computer, with 1 change of yours that was not sent\./);
    expect(groupStatus(group({ state: 'locked' }))).not.toMatch(/not sent/);
    const away = group({ state: 'away', away: 'offline-period-ended', waiting: 1, lastDone: at });
    expect(groupStatus(away)).toMatch(/has not answered for longer.*nothing was removed; it opens again when the server answers\. Last exchanged just now\./);
    expect(groupStatus({ ...away, away: 'clock-set-back', last: { at, status: 'signed-out', message: null } })).toMatch(/clock is earlier.*Sign in again first/);
    expect(groupsBrief(view(away))).toEqual({ text: 'A group needs your attention', warn: true });
    render(<GroupsPanel core={fake()} view={view(away)} />);
    expect(screen.getByText('Locked until the server answers')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Members and projects…' })).toBeNull();
    fireEvent.click(button('Remove from this computer…'));
    expect(screen.getByText(/deleted, with 1 change that was not sent, which cannot be brought back\. You stay a member/)).toBeInTheDocument();
  });

  it('a server that cannot be reached is told with the last time it worked', () => {
    const at = new Date().toISOString();
    expect(groupStatus(group({ last: { at, status: 'later', message: 'The service could not be reached. Check the network, then try again.' }, lastDone: at }))).toBe('The service could not be reached. Check the network, then try again. Last exchanged just now.');
    expect(groupStatus(group())).toBe('Not exchanged yet.');
    expect(groupStatus(group({ last: { at, status: 'failed', message: null } }))).toMatch(/^The exchange did not work\. Try again; if this stays, start ResearchBase again\./);
    expect(groupStatus(group({ state: 'opening' }))).toMatch(/being opened/);
  });

  it('M23-02: waiting for approval says when the server cannot be asked, and offers to sign in again', () => {
    const at = new Date().toISOString();
    const pending = (last: GroupView['last']) => group({ state: 'pending', last });
    expect(groupStatus(pending({ at, status: 'pending', message: null }))).toBe('An administrator of the group has to approve you first.');
    expect(groupStatus(pending({ at, status: 'later', message: 'The group server is busy.' }))).toMatch(/could not ask the server about it: The group server is busy/);
    expect(groupStatus(pending({ at, status: 'signed-out', message: null }))).toMatch(/signed out.*Sign in again/);
    render(<GroupsPanel core={fake()} view={view(pending({ at, status: 'signed-out', message: null }))} />);
    expect(button('Sign in again')).toBeInTheDocument();
  });

  it('M23-05: signs out and removes only after asking, and says what that means and whether the server knows', async () => {
    const core = fake({ groupSignOut: vi.fn(async () => false), groupRemove: vi.fn().mockRejectedValueOnce(new Error('Another program is using the files.')).mockResolvedValueOnce(undefined) });
    render(<GroupsPanel core={core} view={view(group({ waiting: 2, held: 1 }), group({ workspaceId: 'ws_2', name: 'Ended', state: 'locked', last: { at: '', status: 'locked', message: null } }))} />);
    const of = (name: string) => within(screen.getByRole('listitem', { name }));
    expect(of('Ended').queryByRole('button', { name: 'Sign out…' })).toBeNull();
    fireEvent.click(of('Synthetic lab').getByRole('button', { name: 'Sign out…' }));
    let d = within(screen.getByRole('dialog', { name: 'Sign out of lab.example.org?' }));
    expect(d.getByText(/copies of their papers stay here and can be read/)).toBeInTheDocument();
    fireEvent.click(d.getByRole('button', { name: 'Cancel' }));
    expect(core.groupSignOut).not.toHaveBeenCalled();
    fireEvent.click(of('Synthetic lab').getByRole('button', { name: 'Sign out…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText(/The server could not be told/)).toBeInTheDocument();
    expect(core.groupSignOut).toHaveBeenCalledWith(ORIGIN);
    fireEvent.click(of('Synthetic lab').getByRole('button', { name: 'Remove from this computer…' }));
    d = within(screen.getByRole('dialog'));
    expect(d.getByText(/2 changes that were not sent and 1 change that waits for your decision, which cannot be brought back/)).toBeInTheDocument();
    fireEvent.click(d.getByRole('button', { name: 'Remove the copy' }));
    expect(await d.findByRole('alert')).toHaveTextContent('Another program is using the files.');
    fireEvent.click(d.getByRole('button', { name: 'Remove the copy' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(core.groupRemove).toHaveBeenCalledWith('ws_1', false);
    fireEvent.click(of('Ended').getByRole('button', { name: 'Remove from this computer…' }));
    expect(screen.getByText(/what is left of its copy is deleted/)).toBeInTheDocument();
  });

  it('keys kept with a protection that is not available now: its words, the groups waiting, and no offer to start again (review R4-W5S2b-01)', async () => {
    const message = 'This computer’s keys for groups are kept with the Secret Service, which is not available now, so the groups joined with them cannot sign in. Unlock it, or sign in to this computer as you usually do, then start ResearchBase again. Nothing was changed.';
    render(<GroupsPanel core={fake({ groupKeysUnreadable: vi.fn(async () => ({ groups: ['Synthetic lab'], reason: 'no-protection', message })) })} view={view(group({ key: true }))} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(`${message} Groups waiting for it: “Synthetic lab”.`);
    expect(screen.queryByRole('button', { name: 'Start again with a new key…' })).toBeNull();
    expect(screen.queryByText(/cannot be read here/)).toBeNull();
  });

  it('keys that cannot be read here: says so, names the groups, and starts again only after asking (review R4-W5S2-01)', async () => {
    const core = fake({ groupKeysUnreadable: vi.fn().mockResolvedValueOnce({ groups: ['Synthetic lab', 'Second lab'], reason: 'unreadable' }).mockResolvedValue(null) });
    render(<GroupsPanel core={core} view={view(group({ key: true }))} />);
    const notice = await screen.findByText(/keys for groups cannot be read here/);
    expect(notice).toHaveTextContent('These groups can no longer be opened from this computer: “Synthetic lab”, “Second lab”.');
    fireEvent.click(button('Start again with a new key…'));
    let d = within(screen.getByRole('dialog', { name: 'Start again with a new key on this computer?' }));
    expect(d.getByText(/set aside, not deleted/)).toHaveTextContent(/“Synthetic lab”, “Second lab”.*new invitation.*approved again/);
    fireEvent.click(d.getByRole('button', { name: 'Cancel' }));
    expect(core.groupStartKeysAgain).not.toHaveBeenCalled();
    fireEvent.click(button('Start again with a new key…'));
    d = within(screen.getByRole('dialog'));
    fireEvent.click(d.getByRole('button', { name: 'Start again' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(core.groupStartKeysAgain).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/keys for groups cannot be read here/)).toBeNull();
    expect(screen.getByText(/were set aside. Join each group again with a new invitation/)).toBeInTheDocument();
  });

  it('the last group joined with this computer’s key at its server may take the key along, said with what that means (review R4-W5S2-03)', async () => {
    const core = fake();
    const { rerender } = render(<GroupsPanel core={core} view={view(group({ key: true }), group({ workspaceId: 'ws_2', name: 'Provider group', origin: 'https://other.example.org' }))} />);
    const of = (name: string) => within(screen.getByRole('listitem', { name }));
    fireEvent.click(of('Synthetic lab').getByRole('button', { name: 'Remove from this computer…' }));
    let d = within(screen.getByRole('dialog'));
    const box = d.getByRole('checkbox', { name: 'Also delete this computer’s key for this server' });
    expect(box).not.toBeChecked();
    expect(d.getByText(/The key stays, so “Add a group you belong to” brings the group back as the same member/)).toBeInTheDocument();
    fireEvent.click(box);
    expect(d.getByText(/no longer be able to open this group.*new invitation.*approves you again as a new member/)).toBeInTheDocument();
    fireEvent.click(d.getByRole('button', { name: 'Remove the copy' }));
    await waitFor(() => expect(core.groupRemove).toHaveBeenCalledWith('ws_1', true));
    expect(await screen.findByText(/was removed from this computer, with this computer’s key for its server/)).toBeInTheDocument();
    // Not offered for a group joined with a sign-in provider, nor while another group of the server uses the key.
    fireEvent.click(of('Provider group').getByRole('button', { name: 'Remove from this computer…' }));
    expect(within(screen.getByRole('dialog')).queryByRole('checkbox')).toBeNull();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    rerender(<GroupsPanel core={core} view={view(group({ key: true }), group({ workspaceId: 'ws_3', name: 'Second lab', key: true }))} />);
    fireEvent.click(of('Synthetic lab').getByRole('button', { name: 'Remove from this computer…' }));
    d = within(screen.getByRole('dialog'));
    expect(d.queryByRole('checkbox')).toBeNull();
  });

  it('shows one’s computers at the server, and removes another one only after saying what that means, with a sign-in', async () => {
    let refuse!: (e: Error) => void;
    const core = fake({
      groupComputers: vi.fn().mockRejectedValueOnce(new Error('The group server could not be reached.')).mockResolvedValueOnce(computers).mockResolvedValue({ ...computers, computers: [computer({ id: 'device_2', name: 'Laptop', state: 'removed' }), computer({ here: true })] }),
      groupRemoveComputer: vi.fn().mockImplementationOnce(() => new Promise((_, no) => { refuse = no; })).mockResolvedValueOnce(undefined),
    });
    render(<GroupsPanel core={core} view={view(group(), group({ workspaceId: 'ws_2', name: 'Out', last: { at: '', status: 'signed-out', message: null } }))} />);
    const of = (name: string) => within(screen.getByRole('listitem', { name }));
    expect(of('Out').queryByRole('button', { name: 'Your computers…' })).toBeNull();
    fireEvent.click(of('Synthetic lab').getByRole('button', { name: 'Your computers…' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be reached');
    fireEvent.click(button('Try again'));
    const list = within(await screen.findByRole('list', { name: 'Signed in' }));
    expect(core.groupComputers).toHaveBeenCalledWith(ORIGIN);
    expect(list.getAllByRole('listitem').map((i) => i.textContent)).toEqual([expect.stringMatching(/^Laptop.*Remove…$/), expect.stringMatching(/^Desk \(this computer\)signed in [^R]*$/)]);
    expect(screen.getByText(/ada@example.org/)).toBeInTheDocument();
    expect(screen.getByText(/^Old, .*copies of papers may still be on it/)).toBeInTheDocument();
    fireEvent.click(button(/^Remove… Laptop/));
    const d = within(await screen.findByRole('dialog', { name: 'Remove “Laptop”?' }));
    expect(d.getByText(/Until then, whoever has it can read what is on it/)).toBeInTheDocument();
    expect(core.groupRemoveComputer).not.toHaveBeenCalled();
    fireEvent.click(d.getByRole('button', { name: 'Sign in and remove it' }));
    expect(d.getByRole('status')).toHaveTextContent('Continue in your browser');
    refuse(new Error('You signed in with another account.'));
    expect(await d.findByRole('alert')).toHaveTextContent('another account');
    expect(d.getByRole('status')).toHaveTextContent('');
    expect(core.groupCancelSignIn).not.toHaveBeenCalled();
    fireEvent.click(d.getByRole('radio', { name: 'other.example.org' }));
    fireEvent.click(d.getByRole('button', { name: 'Sign in and remove it' }));
    expect(await screen.findByText(/“Laptop” was removed/)).toBeInTheDocument();
    expect(core.groupRemoveComputer).toHaveBeenLastCalledWith(ORIGIN, 'device_2', 'https://other.example.org');
    expect(screen.queryByRole('button', { name: /^Remove… / })).toBeNull();
    expect(screen.getByText(/^Laptop, .*: removed$/)).toBeInTheDocument();
  });

  it('two computers of one person are not both “This computer”: names sent by earlier versions are shown by system', async () => {
    const core = fake({ groupComputers: vi.fn().mockResolvedValue({ ...computers, computers: [computer({ id: 'device_2', name: 'This computer (Windows)' }), computer({ here: true, name: 'This computer (Windows)' }), computer({ id: 'device_3', name: 'This computer (macOS) (only to remove a computer)', state: 'signed-out' })] }) });
    render(<GroupsPanel core={core} view={view(group())} />);
    fireEvent.click(button('Your computers…'));
    const list = within(await screen.findByRole('list', { name: 'Signed in' }));
    expect(list.getAllByRole('listitem').map((i) => i.textContent)).toEqual([expect.stringMatching(/^A Windows computersigned in.*Remove…$/), expect.stringMatching(/^A Windows computer \(this computer\)signed in [^R]*$/)]);
    expect(screen.getByText(/^A Mac \(only to remove a computer\), .*no papers were copied with it/)).toBeInTheDocument();
    expect(screen.queryByText(/This computer \(/)).toBeNull();
    fireEvent.click(button(/^Remove… A Windows computer, signed in/));
    expect(await screen.findByRole('dialog', { name: 'Remove “A Windows computer”?' })).toBeInTheDocument();
  });

  it('a sign-in made only to remove a computer is not said to have copies of papers (review M33-08)', async () => {
    const name = removalSignIn('A desk with a very long name '.repeat(4));
    expect(name.length).toBeLessThanOrEqual(80);
    const core = fake({ groupComputers: vi.fn().mockResolvedValue({ ...computers, computers: [computer({ id: 'device_9', name, state: 'signed-out' }), computer({ here: true })] }) });
    render(<GroupsPanel core={core} view={view(group())} />);
    fireEvent.click(button('Your computers…'));
    expect(await screen.findByText(/only to remove a computer.*: signed out; no papers were copied with it$/)).toBeInTheDocument();
    expect(screen.queryByText(/copies of papers may still be on it/)).toBeNull();
  });

  it('going back or closing while the browser waits gives that sign-in up', async () => {
    let cancel!: () => void;
    const core = fake({
      groupRemoveComputer: vi.fn(() => new Promise((_, no) => { cancel = () => no(new Error('The sign-in was cancelled.')); })),
      groupCancelSignIn: vi.fn(async () => cancel()),
    });
    render(<GroupsPanel core={core} view={view(group())} />);
    for (const [i, leave] of [() => fireEvent.click(button('Back')), () => fireEvent.keyDown(document.body, { key: 'Escape' })].entries()) {
      if (i === 0) fireEvent.click(button('Your computers…'));
      fireEvent.click(await screen.findByRole('button', { name: /^Remove… Laptop/ }));
      if (i === 0) {
        // Nothing waits in the browser yet, so there is nothing to give up.
        fireEvent.click(await screen.findByRole('button', { name: 'Back' }));
        expect(core.groupCancelSignIn).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: /^Remove… Laptop/ }));
      }
      fireEvent.click(await screen.findByRole('button', { name: 'Sign in and remove it' }));
      expect(core.groupCancelSignIn).toHaveBeenCalledTimes(i);
      leave();
      expect(core.groupCancelSignIn).toHaveBeenCalledTimes(i + 1);
    }
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('adds the groups one already belongs to, after asking that server how one signs in', async () => {
    const core = fake();
    render(<GroupsPanel core={core} view={view()} />);
    fireEvent.click(button('Add a group you belong to'));
    fireEvent.change(screen.getByLabelText('Server address'), { target: { value: ` ${ORIGIN} ` } });
    fireEvent.click(button('Continue'));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in and add' }));
    await waitFor(() => expect(core.groupAttach).toHaveBeenCalledWith(ORIGIN, 'https://login.example.org'));
    // The server is asked for its ways, the trimmed address (ADR 0052 §6).
    expect(core.groupWays).toHaveBeenCalledWith(ORIGIN);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says when records of the group are not shown', () => {
    render(<GroupsPanel core={fake()} view={view(group({ leftOut: 2 }))} />);
    expect(screen.getByText(/2 records of the group are not shown/)).toBeInTheDocument();
  });

  it('the status bar names what matters most among all groups', () => {
    const at = new Date().toISOString();
    const old = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const done = group({ last: { at, status: 'done', message: null }, lastDone: at });
    expect(groupsBrief(view())).toBeNull();
    expect(groupsBrief(view(done))).toEqual({ text: 'Group exchanged just now', warn: false });
    expect(groupsBrief(view(done, { ...done, lastDone: old }))!.text).not.toContain('just now');
    expect(groupsBrief(view(group({ state: 'pending' })))).toEqual({ text: 'Group: waiting for approval', warn: false });
    expect(groupsBrief(view(done, group({ last: { at, status: 'later', message: 'x' }, lastDone: old })))).toEqual({ text: 'Group not exchanged', warn: true });
    for (const over of [{ held: 1 }, { conflicts: 1 }, { last: { at, status: 'signed-out' as const, message: null } }]) {
      expect(groupsBrief(view(done, group(over))), JSON.stringify(over)).toEqual({ text: 'A group needs your attention', warn: true });
    }
    // An ended access never hides what another group needs (M23-05).
    const ended = group({ state: 'locked', last: { at, status: 'locked', message: null } });
    expect(groupsBrief(view(done, ended))).toEqual({ text: 'Group access ended', warn: true });
    expect(groupsBrief(view(group({ conflicts: 1 }), ended))).toEqual({ text: 'Group access ended; another group needs your attention', warn: true });
    expect(groupsBrief(view(group({ last: { at, status: 'later', message: 'x' } }), ended))).toEqual({ text: 'Group access ended; another group not exchanged', warn: true });
  });

  it('M25-03: a locked copy is not opened by signing in again, so that is not offered', () => {
    const last = { at: '', status: 'signed-out' as const, message: null };
    render(<GroupsPanel core={fake()} view={view(group({ state: 'locked', last }), group({ workspaceId: 'ws_2', name: 'Other', last }))} />);
    const of = (name: string) => within(screen.getByRole('listitem', { name })).getAllByRole('button').map((b) => b.textContent);
    expect(of('Synthetic lab')).toEqual(['Remove from this computer…']);
    expect(of('Other')).toEqual(['Sign in again', 'Remove from this computer…']);
  });

  it('M25-08: members and their addresses are on the screen only while the group is open here', async () => {
    const admin = { workspaceId: 'ws_1', memberId: 'm', members: [{ id: 'm', name: 'Ada Test', email: 'ada@example.org', role: 'owner', status: 'active' }], invitations: [], projects: [] };
    const core = fake({ groupAdmin: vi.fn(async () => admin) });
    const { rerender } = render(<GroupsPanel core={core} view={view(group())} />);
    fireEvent.click(button('Members and projects…'));
    expect(await screen.findByText('ada@example.org')).toBeInTheDocument();
    rerender(<GroupsPanel core={core} view={view(group({ waiting: 1 }))} />);
    expect(screen.getByText('ada@example.org')).toBeInTheDocument();
    rerender(<GroupsPanel core={core} view={view(group({ state: 'locked' }))} />);
    expect(screen.queryByText('ada@example.org')).toBeNull();
    // Open again, it does not come back by itself.
    rerender(<GroupsPanel core={core} view={view(group())} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('M24-03, M25-06: offers to take out a paper where the core says so, and asks first', async () => {
    const held = (id: number, title: string, takeOut?: boolean) => ({ id, kind: 'refused' as const, reason: 'No.', at: '', records: [{ id: `w${id}`, kind: 'work', title }], ...(takeOut ? { takeOut } : {}) });
    const core = fake({ groupIssues: vi.fn(async () => ({ held: [held(1, 'Elsewhere too', true), held(2, 'Other')], conflicts: [] })) });
    render(<GroupsPanel core={core} view={view(group({ held: 2 }))} />);
    fireEvent.click(button('Show'));
    const one = within(await screen.findByRole('group', { name: 'paper “Elsewhere too”' }));
    expect(within(screen.getByRole('group', { name: 'paper “Other”' })).queryByRole('button', { name: /Take it out/ })).toBeNull();
    await waitFor(() => expect(one.getByRole('button', { name: /Take it out/ })).toBeEnabled());
    fireEvent.click(one.getByRole('button', { name: 'Take it out of the projects I can change…' }));
    expect(core.groupDecide).not.toHaveBeenCalled();
    const sure = within(screen.getByRole('dialog', { name: 'Take it out of your projects?' }));
    expect(sure.getByText(/paper “Elsewhere too” leaves the projects you can change, and stays in the others/)).toBeInTheDocument();
    fireEvent.click(sure.getByRole('button', { name: 'Take it out' }));
    await waitFor(() => expect(core.groupDecide).toHaveBeenCalledWith('ws_1', { do: 'take-out', id: 1 }));
  });

  it('offers “Keep both” for a text, and not for a title (Run 4 W5.5)', async () => {
    const issues: GroupIssues = {
      held: [],
      conflicts: [
        { id: 7, recordId: 'w2', kind: 'work', title: 'Theirs', field: 'title', mine: 'Mine', theirs: 'Theirs', at: '', mark: 'm1' },
        { id: 8, recordId: 'n1', kind: 'shared-annotation', title: 'A note', field: 'text', mine: 'My words', theirs: 'Their words', at: '', mark: 'm2' },
      ],
    };
    const core = fake({ groupIssues: vi.fn(async () => issues) });
    render(<GroupsPanel core={core} view={view(group({ conflicts: 2 }))} />);
    fireEvent.click(button('Show'));
    const text = within(await screen.findByRole('group', { name: 'Text of note “A note”' }));
    const title = within(screen.getByRole('group', { name: 'Title of paper “Theirs”' }));
    expect(title.queryByRole('button', { name: 'Keep both' })).toBeNull();
    await waitFor(() => expect(text.getByRole('button', { name: 'Keep both' })).toBeEnabled());
    fireEvent.click(text.getByRole('button', { name: 'Keep both' }));
    await waitFor(() => expect(core.groupDecide).toHaveBeenLastCalledWith('ws_1', { do: 'keep-both', id: 8, mark: 'm2' }));
  });

  it('M24-06: says that it does not know what is lost with a copy it could not open', () => {
    render(<GroupsPanel core={fake()} view={view(group({ state: 'unavailable' }))} />);
    fireEvent.click(button('Remove from this computer…'));
    expect(screen.getByRole('dialog')).toHaveTextContent('could not look into it');
  });

  it('asks for decisions with both versions in view; what discards one’s own text is asked twice', async () => {
    const issues: GroupIssues = {
      held: [{ id: 3, kind: 'deleted-there', reason: 'This was deleted for everyone while you changed it.', at: '', records: [{ id: 'w1', kind: 'work', title: 'A paper' }] }],
      conflicts: [{ id: 7, recordId: 'w2', kind: 'work', title: 'Theirs', field: 'title', mine: 'Mine', theirs: 'Theirs', at: '', mark: 'm1' }],
    };
    const core = fake({ groupIssues: vi.fn(async () => issues) });
    const { rerender } = render(<GroupsPanel core={core} view={view(group({ held: 1, conflicts: 1 }))} />);
    expect(core.groupIssues).not.toHaveBeenCalled();
    fireEvent.click(button('Show'));
    const held = within(await screen.findByRole('group', { name: 'paper “A paper”' }));
    await waitFor(() => expect(held.getByRole('button', { name: 'Accept the deletion…' })).toBeEnabled());
    fireEvent.click(held.getByRole('button', { name: 'Accept the deletion…' }));
    expect(core.groupDecide).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Accept the deletion?' })).getByRole('button', { name: 'Accept and discard my changes' }));
    await waitFor(() => expect(core.groupDecide).toHaveBeenCalledWith('ws_1', { do: 'discard', id: 3 }));
    const conflict = within(screen.getByRole('group', { name: 'Title of paper “Theirs”' }));
    expect(conflict.getByText('Mine')).toBeInTheDocument();
    await waitFor(() => expect(conflict.getByRole('button', { name: 'Use mine' })).toBeEnabled());
    fireEvent.click(conflict.getByRole('button', { name: 'Use mine' }));
    await waitFor(() => expect(core.groupDecide).toHaveBeenLastCalledWith('ws_1', { do: 'use-mine', id: 7, mark: 'm1' }));
    await waitFor(() => expect(conflict.getByRole('button', { name: 'Keep theirs…' })).toBeEnabled());
    // Their value came again, newer: the decision on the old one is refused, and the new one is shown.
    issues.conflicts[0] = { ...issues.conflicts[0]!, theirs: 'Newer', mark: 'm2' };
    (core.groupDecide as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('This was changed again meanwhile.'));
    fireEvent.click(conflict.getByRole('button', { name: 'Keep theirs…' }));
    expect(core.groupDecide).toHaveBeenCalledTimes(2);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Keep theirs?' })).getByRole('button', { name: 'Keep theirs' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed again meanwhile');
    expect(core.groupDecide).toHaveBeenLastCalledWith('ws_1', { do: 'keep-theirs', id: 7, mark: 'm1' });
    expect(await screen.findByText('Newer')).toBeInTheDocument();
    // Another one came with an exchange: the list read before says so.
    rerender(<GroupsPanel core={core} view={view(group({ held: 2, conflicts: 1 }))} />);
    expect(button('Show again')).toBeInTheDocument();
  });

  it('a server restored from a backup is told, with what waits and what is on no server, until the person has seen it', async () => {
    const core = fake();
    const restored = { at: new Date().toISOString(), backupAt: '2026-12-18T10:00:00.000Z', waits: false, lost: 0 };
    const { rerender } = render(<GroupsPanel core={core} view={view(group({ restored }))} />);
    expect(screen.getByText(/^This group’s server was restored just now from a backup of .*18[^.]*\.$/)).toBeInTheDocument();
    rerender(<GroupsPanel core={core} view={view(group({ restored: { ...restored, waits: true } }))} />);
    expect(screen.getByText(/\. What this computer has and the backup does not stays here and waits for your decision\.$/)).toBeInTheDocument();
    rerender(<GroupsPanel core={core} view={view(group({ restored: { ...restored, lost: 1 } }))} />);
    expect(screen.getByText(/1 thing others wrote in shared work is not in that backup\. You can still read it here, marked “Not on the server”, until its author sends it again\.$/)).toBeInTheDocument();
    rerender(<GroupsPanel core={core} view={view(group({ restored: { ...restored, lost: 3 } }))} />);
    expect(screen.getByText(/3 things others wrote in shared work are not in that backup\. You can still read them here, marked “Not on the server”, until their authors send them again\.$/)).toBeInTheDocument();
    fireEvent.click(button('Understood: the server was restored'));
    await waitFor(() => expect(core.groupDecide).toHaveBeenCalledWith('ws_1', { do: 'seen-restored' }));
    // A locked copy says nothing of what it holds.
    rerender(<GroupsPanel core={core} view={view(group({ restored, state: 'locked' }))} />);
    expect(screen.queryByText(/was restored/)).toBeNull();
  });

  it('what is newer here than the backup is one decision; the restored state is taken only after asking', async () => {
    const records = [{ id: 'w1', kind: 'work', title: 'A paper' }, { id: 'd1', kind: 'discussion', title: 'A lemma' }];
    const issues: GroupIssues = { held: [{ id: 9, kind: 'restored', reason: 'The group’s server was restored from a backup that does not have this.', at: '', records, more: 4 }], conflicts: [] };
    const core = fake({ groupIssues: vi.fn(async () => issues) });
    render(<GroupsPanel core={core} view={view(group({ held: 1 }))} />);
    fireEvent.click(button('Show'));
    const held = within(await screen.findByRole('group', { name: 'paper “A paper”, discussion “A lemma” and 4 more' }));
    await waitFor(() => expect(held.getByRole('button', { name: 'Send to the group again' })).toBeEnabled());
    expect(held.getByText(/and 4 more: The group’s server was restored/)).toBeInTheDocument();
    expect(held.queryByRole('button', { name: /Restore|Send again|Discard/ })).toBeNull();
    fireEvent.click(held.getByRole('button', { name: 'Take the group’s state…' }));
    const sure = within(screen.getByRole('dialog', { name: 'Take the group’s state?' }));
    expect(sure.getByText(/What is only here about .* is lost on this computer, and what the group’s server has now takes its place\. What the server does not have moves to Trash\./)).toBeInTheDocument();
    expect(core.groupDecide).not.toHaveBeenCalled();
    fireEvent.click(sure.getByRole('button', { name: 'Take the group’s state' }));
    await waitFor(() => expect(core.groupDecide).toHaveBeenCalledWith('ws_1', { do: 'discard', id: 9 }));
    await waitFor(() => expect(held.getByRole('button', { name: 'Send to the group again' })).toBeEnabled());
    fireEvent.click(held.getByRole('button', { name: 'Send to the group again' }));
    await waitFor(() => expect(core.groupDecide).toHaveBeenLastCalledWith('ws_1', { do: 'retry', id: 9 }));
  });

  it('exchanges when asked, and keeps the choice of when', async () => {
    const core = fake();
    const { rerender } = render(<GroupsPanel core={core} view={view(group())} />);
    fireEvent.click(button('Exchange now'));
    await waitFor(() => expect(button('Exchange now')).toBeEnabled());
    expect(core.groupExchange).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('radio', { name: 'Every…' }));
    expect(core.groupSetSchedule).toHaveBeenCalledWith({ frequency: 'scheduled', minutes: 15 });
    rerender(<GroupsPanel core={core} view={{ groups: [group()], schedule: { frequency: 'scheduled', minutes: 15 } }} />);
    fireEvent.change(screen.getByLabelText('Interval'), { target: { value: '30' } });
    expect(core.groupSetSchedule).toHaveBeenLastCalledWith({ frequency: 'scheduled', minutes: 30 });
  });
});

describe('what this computer keeps of groups', () => {
  it('shows the files here, what is to come and why not, and removes copies when asked', async () => {
    const core = fake({ groupDropCopies: vi.fn(async () => undefined) });
    render(<GroupsPanel core={core} view={view(group({ copies: { files: 2, bytes: 3_400_000, missing: 1, problem: 'one.pdf: it is damaged.' } }))} />);
    expect(screen.getByText('2 files of the group on this computer, 3.4 MB. 1 more is to come. one.pdf: it is damaged.')).toBeInTheDocument();
    fireEvent.click(button('Remove copies of files: Synthetic lab'));
    expect(await screen.findByText(/Copies kept because they were opened are gone/)).toBeInTheDocument();
    expect(core.groupDropCopies).toHaveBeenCalledWith('ws_1');
  });

  it('nothing is said of files where there are none, and none is offered to be removed', () => {
    const { rerender } = render(<GroupsPanel core={fake()} view={view(group())} />);
    expect(screen.queryByText(/of the group on this computer/)).toBeNull();
    rerender(<GroupsPanel core={fake()} view={view(group({ copies: { files: 0, bytes: 0, missing: 2, problem: null } }))} />);
    expect(screen.getByText('No file of the group is on this computer. 2 more are to come.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove copies/ })).toBeNull();
  });

  it('the setting for all groups and the kinds of content change one at a time; a refusal is said', async () => {
    const groupKeepDefaults = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('The disk is full.'));
    render(<GroupsPanel core={fake({ groupKeepDefaults })} view={{ ...view(group()), keep: { all: 'offline', pdfs: true, supplements: false, words: true } }} />);
    expect(screen.getByText('What this computer keeps of groups: always available offline')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Where a group, project, folder or paper has no setting/), { target: { value: 'metadata' } });
    expect(groupKeepDefaults).toHaveBeenLastCalledWith({ all: 'metadata', pdfs: true, supplements: false, words: true });
    fireEvent.click(screen.getByRole('checkbox', { name: /Shared notes/ }));
    expect(groupKeepDefaults).toHaveBeenLastCalledWith({ all: 'offline', pdfs: true, supplements: false, words: false });
    expect(await screen.findByRole('alert')).toHaveTextContent('The disk is full.');
  });
});
