import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PreparedServer } from '@researchbase/domain/serverPrep';
import { CreateGroupDialog } from './GroupDialogs';
import type { GroupsCore } from './GroupsPanel';

// The administrator's wizard (ADR 0052 §4, §5) in the dialog that creates a group. The core's side, the folder and
// the script are tested in packages/core (serverFolder.test.ts) and packages/server (cloudflareDeploy.test.ts).

const FOLDER = "D:\\Servers\\Ann's\\reading-group";
const PREPARED: PreparedServer = { id: 'p1', kind: 'cloudflare', name: 'reading-group', folder: FOLDER, at: '2026-12-21T10:00:00.000Z', creatorCode: true };
const ORIGIN = 'https://reading-group.example-account.workers.dev';

const coreWith = (more: Record<string, unknown> = {}) => ({
  groupCheckServer: vi.fn(), groupProviders: vi.fn(), groupCreate: vi.fn(), groupCancelSignIn: vi.fn().mockResolvedValue(undefined),
  serverPrepared: vi.fn().mockResolvedValue([]),
  serverPrepare: vi.fn().mockResolvedValue(PREPARED),
  serverUpgrade: vi.fn().mockResolvedValue({ folder: FOLDER, kind: 'cloudflare', name: 'reading-group' }),
  serverFinish: vi.fn().mockResolvedValue({ workspaceId: 'w1', name: 'Reading group', origin: ORIGIN }),
  serverForget: vi.fn().mockResolvedValue(undefined),
  ...more,
}) as unknown as GroupsCore & Record<string, ReturnType<typeof vi.fn>>;

function open(core: GroupsCore) {
  const onClose = vi.fn();
  render(<CreateGroupDialog core={core} serverFiles="C:\\RB\\resources\\server" onClose={onClose} />);
  fireEvent.click(screen.getByLabelText('No, I want to run one'));
  return onClose;
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('the wizard at Cloudflare', () => {
  it('is the first way and chosen; it prepares, shows the script, and creates the group with the pasted address', async () => {
    const core = coreWith();
    const onClose = open(core);
    expect(screen.getByLabelText('At Cloudflare, prepared by ResearchBase (recommended for a group)')).toBeChecked();
    // The dialog's own button is not there: the wizard has its steps.
    expect(screen.queryByRole('button', { name: 'Sign in and create' })).toBeNull();
    const prepare = button('Choose a folder and prepare…');
    expect(prepare).toBeDisabled();
    expect(prepare).toHaveAccessibleDescription('Give the server a name first.');
    fireEvent.change(screen.getByLabelText('Name of the server'), { target: { value: 'Reading' } });
    expect(screen.getByRole('alert')).toHaveTextContent('lower-case letters, digits and dashes only');
    expect(prepare).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Name of the server'), { target: { value: 'reading-group' } });
    fireEvent.change(screen.getByLabelText('Storage for files, in GB'), { target: { value: '0' } });
    expect(prepare).toHaveAccessibleDescription('Give the storage limit in whole gigabytes.');
    fireEvent.change(screen.getByLabelText('Storage for files, in GB'), { target: { value: '9' } });
    expect(prepare).toBeEnabled();
    fireEvent.click(prepare);
    await waitFor(() => expect(core.serverPrepare).toHaveBeenCalledWith({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 }));
    expect(await screen.findByText(/The folder is ready/)).toHaveTextContent(FOLDER);
    // The commands take the folder literally: the quote in it is doubled for PowerShell.
    expect(screen.getByLabelText('Deploy commands').textContent).toBe("Set-Location -LiteralPath 'D:\\Servers\\Ann''s\\reading-group'\nnode deploy.mjs");
    expect(screen.getByText(/Cloudflare’s own sign-in page; ResearchBase never sees it/)).toBeInTheDocument();
    const create = button('Create the group');
    expect(create).toHaveAccessibleDescription('Paste the address first.');
    fireEvent.change(screen.getByLabelText('Address of the server'), { target: { value: 'http://reading-group.example-account.workers.dev' } });
    expect(screen.getByRole('alert')).toHaveTextContent('starts with https://');
    fireEvent.change(screen.getByLabelText('Address of the server'), { target: { value: ORIGIN } });
    expect(create).toHaveAccessibleDescription('Give the group a name.');
    fireEvent.change(screen.getByLabelText('Name of the group'), { target: { value: 'Reading group' } });
    expect(create).toHaveAccessibleDescription('Give your name as the group will see it.');
    fireEvent.change(screen.getByLabelText('Your name, as the group will see it'), { target: { value: 'Ada' } });
    expect(create).toBeEnabled();
    fireEvent.click(create);
    await waitFor(() => expect(core.serverFinish).toHaveBeenCalledWith('p1', ORIGIN, 'Reading group', 'Ada'));
    const done = await screen.findByRole('region', { name: 'The group was created' });
    expect(within(done).getByRole('status')).toHaveTextContent(`The group Reading group was created at ${ORIGIN}`);
    expect(done).toHaveTextContent('Make a second owner as soon as one member is approved');
    expect(done).toHaveTextContent('Make an invitation');
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(button('Done'));
    expect(onClose).toHaveBeenCalled();
  });

  it('a closed folder dialog changes nothing; a refused folder says why', async () => {
    const core = coreWith({ serverPrepare: vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('This folder is synchronised with a cloud service, which would copy the server’s key and token there. Choose a folder that no service synchronises.')) });
    open(core);
    fireEvent.change(screen.getByLabelText('Name of the server'), { target: { value: 'reading-group' } });
    fireEvent.click(button('Choose a folder and prepare…'));
    await waitFor(() => expect(core.serverPrepare).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button('Choose a folder and prepare…')).toBeEnabled());
    expect(screen.queryByText(/The folder is ready/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(button('Choose a folder and prepare…'));
    expect(await screen.findByRole('alert')).toHaveTextContent('synchronised with a cloud service');
    expect(screen.queryByText(/The folder is ready/)).toBeNull();
  });

  it('a server prepared earlier is continued, or forgotten', async () => {
    const core = coreWith({ serverPrepared: vi.fn().mockResolvedValue([PREPARED, { ...PREPARED, id: 'p2', name: 'done-group', creatorCode: false, origin: ORIGIN }]) });
    open(core);
    const list = await screen.findByRole('region', { name: 'Servers you prepared' });
    // One whose code was used already is not offered.
    expect(within(list).queryByText('done-group')).toBeNull();
    // Forgetting drops the only copy of the creator's code: it asks again, and says so (review R4-3-07).
    fireEvent.click(within(list).getByRole('button', { name: 'Forget reading-group' }));
    const ask = within(list).getByRole('group', { name: 'Forget reading-group?' });
    expect(ask).toHaveTextContent('the only copy of the creator’s code of reading-group');
    expect(ask).toHaveTextContent('The folder stays where it is.');
    expect(core.serverForget).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole('button', { name: 'Keep it' }));
    expect(within(list).queryByRole('group', { name: 'Forget reading-group?' })).toBeNull();
    fireEvent.click(within(list).getByRole('button', { name: 'Forget reading-group' }));
    fireEvent.click(within(list).getByRole('button', { name: 'Forget reading-group and its code' }));
    await waitFor(() => expect(core.serverForget).toHaveBeenCalledWith('p1'));
    fireEvent.click(within(list).getByRole('button', { name: 'Continue with reading-group' }));
    expect(await screen.findByText(/The folder is ready/)).toHaveTextContent(FOLDER);
  });

  it('upgrades a prepared folder and says what to run', async () => {
    const core = coreWith();
    open(core);
    fireEvent.click(button('Upgrade a server I prepared…'));
    expect(await screen.findByText(/has this version now/)).toHaveTextContent(/The server reading-group in .* has this version now; its key and settings are as they were\. Run node deploy\.mjs there again/);
    expect(core.serverUpgrade).toHaveBeenCalledTimes(1);
  });

  it('a group not created says why, and the address and names stay', async () => {
    const core = coreWith({ serverPrepared: vi.fn().mockResolvedValue([PREPARED]), serverFinish: vi.fn().mockRejectedValue(new Error('This creator’s code was already used by another computer. Delete the database and the bucket at Cloudflare and prepare the server again, as the guide says.')) });
    open(core);
    fireEvent.click(await screen.findByRole('button', { name: 'Continue with reading-group' }));
    fireEvent.change(screen.getByLabelText('Address of the server'), { target: { value: ORIGIN } });
    fireEvent.change(screen.getByLabelText('Name of the group'), { target: { value: 'Reading group' } });
    fireEvent.change(screen.getByLabelText('Your name, as the group will see it'), { target: { value: 'Ada' } });
    fireEvent.click(button('Create the group'));
    expect(await screen.findByRole('alert')).toHaveTextContent('already used by another computer');
    expect(screen.getByLabelText('Address of the server')).toHaveValue(ORIGIN);
    expect(screen.queryByRole('region', { name: 'The group was created' })).toBeNull();
  });
});

describe('the wizard for a computer of the group', () => {
  it('asks for the address members will use, and shows how to start the server', async () => {
    const core = coreWith({ serverPrepare: vi.fn().mockResolvedValue({ ...PREPARED, kind: 'self-hosted' }) });
    open(core);
    fireEvent.click(screen.getByLabelText('On a computer of the group, prepared by ResearchBase'));
    fireEvent.change(screen.getByLabelText('Name of the server'), { target: { value: 'reading-group' } });
    expect(button('Choose a folder and prepare…')).toHaveAccessibleDescription('Give the address members will use.');
    fireEvent.change(screen.getByLabelText('Address members will use'), { target: { value: 'https://rb.example.org' } });
    fireEvent.click(button('Choose a folder and prepare…'));
    await waitFor(() => expect(core.serverPrepare).toHaveBeenCalledWith({ kind: 'self-hosted', name: 'reading-group', storageGb: 9, origin: 'https://rb.example.org' }));
    expect(await screen.findByLabelText('Start command')).toHaveTextContent('node --env-file=server.env server/server.mjs');
    expect(screen.getByLabelText('Address of the server')).toHaveValue('https://rb.example.org');
  });
});
