import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CreateGroupDialog } from './GroupDialogs';
import { caddyfile, Command, firstFolder, ps, psFolder, serverCommands, shFolder, trialCommand } from './RunServerGuide';
import type { GroupsCore } from './GroupsPanel';

// Running a group server oneself (step 9 of the Run 3 plan, D-114).

const FILES = 'C:\\Program Files\\ResearchBase\\resources\\server';
const coreWith = (more: Partial<GroupsCore> = {}) => ({
  groupCheckServer: vi.fn().mockResolvedValue({ origin: 'http://127.0.0.1:8787', signIn: true }),
  groupProviders: vi.fn().mockResolvedValue([{ issuer: 'http://127.0.0.1:8788', clientId: 'researchbase-desktop' }]),
  groupCreate: vi.fn().mockResolvedValue({}),
  groupCancelSignIn: vi.fn().mockResolvedValue(undefined),
  // The wizard, the first way, asks which servers this computer prepared as it opens.
  serverPrepared: vi.fn().mockResolvedValue([]),
  ...more,
}) as unknown as GroupsCore & Record<string, ReturnType<typeof vi.fn>>;
const open = (core: GroupsCore, files: string | null = FILES) => {
  const onClose = vi.fn();
  render(<CreateGroupDialog core={core} serverFiles={files} onClose={onClose} />);
  return onClose;
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('creating a group: somebody runs a server, or one runs it oneself (D-114)', () => {
  it('asks first, and with an address as before nothing about running a server is shown', () => {
    open(coreWith());
    expect(screen.getByRole('group', { name: 'Does somebody run a group server for you?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Yes, I have its address')).toBeChecked();
    expect(screen.getByLabelText('Server address')).toBeInTheDocument();
    expect(screen.queryByText(/Node\.js/)).toBeNull();
  });

  it('to try it on this computer: the commands with this installation\'s files, a check, then the group with the code', async () => {
    const core = coreWith();
    const onClose = open(core);
    fireEvent.click(screen.getByLabelText('No, I want to run one'));
    // The way the wizard prepares comes first (ADR 0052 §4); the trial is chosen.
    expect(screen.getByLabelText('At Cloudflare, prepared by ResearchBase (recommended for a group)')).toBeChecked();
    fireEvent.click(screen.getByLabelText('Only this computer, to try it'));
    expect(screen.getByLabelText('Only this computer, to try it')).toBeChecked();
    expect(screen.getByLabelText('Node check').textContent).toBe('node --version');
    expect(screen.getByLabelText('Trial command').textContent).toBe(`node '${FILES}\\trial.mjs' (Join-Path $HOME 'ResearchBase trial')`);
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: 'D:\\Try "it"' } });
    expect(screen.getByLabelText('Trial command').textContent).toBe(`node '${FILES}\\trial.mjs' 'D:\\Try "it"'`);
    // Nothing to create before the check found a server with a sign-in.
    expect(button('Sign in and create')).toBeDisabled();
    expect(screen.queryByLabelText('Name of the group')).toBeNull();
    fireEvent.click(button('Check the server'));
    expect(await screen.findByText('A ResearchBase group server answers at http://127.0.0.1:8787, and people can sign in there.')).toBeInTheDocument();
    expect(core.groupCheckServer).toHaveBeenCalledWith('http://127.0.0.1:8787');
    expect(screen.getByText(/asks for the sign-in code that the trial server shows/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Name of the group'), { target: { value: 'Reading group' } });
    fireEvent.click(button('Sign in and create'));
    await waitFor(() => expect(core.groupCreate).toHaveBeenCalledWith('http://127.0.0.1:8787', 'Reading group', 'http://127.0.0.1:8788'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('says what the check found wrong, and that a server without sign-in needs it set', async () => {
    const core = coreWith({
      groupCheckServer: vi.fn()
        .mockRejectedValueOnce(new Error('Nothing answers at http://127.0.0.1:8787. Start the server with the command shown, keep its window open, and check that the port is the one it shows.'))
        .mockResolvedValueOnce({ origin: 'http://127.0.0.1:8787', signIn: false }),
    } as never);
    open(core);
    fireEvent.click(screen.getByLabelText('No, I want to run one'));
    fireEvent.click(screen.getByLabelText('Only this computer, to try it'));
    fireEvent.click(button('Check the server'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing answers at http://127.0.0.1:8787. Start the server with the command shown');
    fireEvent.click(button('Check the server'));
    expect(await screen.findByText(/has no sign-in\. Set RB_SERVER_OIDC_ISSUER and RB_SERVER_OIDC_CLIENT_ID/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Name of the group')).toBeNull();
  });

  it('for several computers: the commands appear only when the provider, an https address and the creators are given', async () => {
    const core = coreWith({ groupCheckServer: vi.fn().mockResolvedValue({ origin: 'https://rb.example.org', signIn: true }) } as never);
    open(core);
    fireEvent.click(screen.getByLabelText('No, I want to run one'));
    fireEvent.click(screen.getByLabelText('Several computers, with a sign-in provider I have'));
    expect(screen.queryByLabelText('Server commands')).toBeNull();
    fireEvent.change(screen.getByLabelText('Issuer'), { target: { value: 'http://login.example.org' } });
    expect(screen.getByRole('alert')).toHaveTextContent('An issuer is an address starting with https://');
    fireEvent.change(screen.getByLabelText('Issuer'), { target: { value: 'https://login.example.org/?a=1' } });
    expect(screen.getByRole('alert')).toHaveTextContent('An issuer is an address starting with https://');
    fireEvent.change(screen.getByLabelText('Issuer'), { target: { value: 'https://login.example.org/#f' } });
    expect(screen.getByRole('alert')).toHaveTextContent('An issuer is an address starting with https://');
    fireEvent.change(screen.getByLabelText('Issuer'), { target: { value: 'https://login.example.org' } });
    fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'rb-desktop' } });
    fireEvent.change(screen.getByLabelText('Address of the server'), { target: { value: 'http://rb.example.org' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Other computers reach a group server over https:// only');
    fireEvent.change(screen.getByLabelText('Address of the server'), { target: { value: 'https://rb.example.org' } });
    fireEvent.change(screen.getByLabelText('Creators'), { target: { value: 'ada@example.org' } });
    expect(screen.getByLabelText('Caddyfile').textContent).toBe('rb.example.org {\n    reverse_proxy 127.0.0.1:8787\n}');
    expect(screen.getByLabelText('Server commands').textContent).toContain("$env:RB_SERVER_OIDC_ISSUER = 'https://login.example.org'");
    expect(screen.getByLabelText('Server commands').textContent).toContain(`node '${FILES}\\server.mjs'`);
    // An address with a fragment is not a server's address, whatever it carries.
    fireEvent.change(screen.getByLabelText('Address of the server'), { target: { value: 'https://rb.example.org/#$(calc)' } });
    expect(screen.queryByLabelText('Server commands')).toBeNull();
    fireEvent.change(screen.getByLabelText('Address of the server'), { target: { value: 'https://rb.example.org' } });
    fireEvent.click(button('Check the server'));
    await screen.findByText(/answers at https:\/\/rb\.example\.org, and people can sign in there/);
    expect(core.groupCheckServer).toHaveBeenCalledWith('https://rb.example.org');
    // Files in the group's shared storage, typed in the field: the commands name it and make the key (R5-4b-16).
    expect(screen.getByLabelText('Server commands').textContent).not.toContain('RB_FILES');
    fireEvent.change(screen.getByLabelText('Files in our shared storage (optional)'), { target: { value: 'G:\\My Drive\\rb' } });
    expect(screen.getByLabelText('Server commands').textContent).toContain("$env:RB_FILES_FOLDER = 'G:\\My Drive\\rb'");
    expect(screen.getByLabelText('Server commands').textContent).toContain('backup-key');
    expect(screen.getByText(/Use a folder of its own, set to be kept on that computer/)).toBeInTheDocument();
  });

  it('without the server\'s files says where they come from', () => {
    open(coreWith(), null);
    fireEvent.click(screen.getByLabelText('No, I want to run one'));
    fireEvent.click(screen.getByLabelText('Only this computer, to try it'));
    expect(screen.getByText(/This installation brings no server files/)).toBeInTheDocument();
    expect(screen.getByLabelText('Trial command').textContent).toBe("node 'trial.mjs' (Join-Path $HOME 'ResearchBase trial')");
  });

  it('take an issuer with a path, as institutions have them, exactly as typed (review M53-B-02)', () => {
    for (const issuer of ['https://login.microsoftonline.com/0f1e2d3c-0000-4000-8000-000000000000/v2.0', 'https://id.example.org/realms/research', 'https://example.okta.com/oauth2/default']) {
      cleanup();
      open(coreWith());
      fireEvent.click(screen.getByLabelText('No, I want to run one'));
      fireEvent.click(screen.getByLabelText('Several computers, with a sign-in provider I have'));
      fireEvent.change(screen.getByLabelText('Issuer'), { target: { value: issuer } });
      fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'rb-desktop' } });
      fireEvent.change(screen.getByLabelText('Address of the server'), { target: { value: 'https://rb.example.org' } });
      fireEvent.change(screen.getByLabelText('Creators'), { target: { value: 'ada@example.org' } });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByLabelText('Server commands').textContent).toContain(`$env:RB_SERVER_OIDC_ISSUER = '${issuer}'`);
    }
  });
});

describe('the commands shown', () => {
  it('quote every value for PowerShell, and the Caddyfile takes the name of the address', () => {
    expect(trialCommand('C:\\x', 'D:\\a b')).toBe("node 'C:\\x\\trial.mjs' 'D:\\a b'");
    expect(serverCommands(null, { folder: 'D:\\s', address: 'https://rb.example.org/', issuer: 'https://id.example.org', clientId: 'c', creators: 'a@example.org, b@example.org' }).split('\n'))
      .toEqual(["$env:RB_SERVER_DATA = 'D:\\s'", "$env:RB_SERVER_PUBLIC_ORIGIN = 'https://rb.example.org'", "$env:RB_SERVER_OIDC_ISSUER = 'https://id.example.org'", "$env:RB_SERVER_OIDC_CLIENT_ID = 'c'", "$env:RB_WORKSPACE_CREATORS = 'a@example.org, b@example.org'", "$env:RB_SERVER_PROXY = '1'", "node 'server.mjs'"]);
    expect(caddyfile('not an address')).toContain('rb.example.org {');
  });

  it('with files in the group’s shared storage, make the key once in the server’s folder and name both (ADR 0058 §7)', () => {
    const o = { folder: 'D:\\s', address: 'https://rb.example.org/', issuer: 'https://id.example.org', clientId: 'c', creators: 'a', shared: "G:\\My Drive\\Lab's files" };
    expect(serverCommands('C:\\rb', o).split('\n').slice(0, 4)).toEqual([
      "if (-not (Test-Path -LiteralPath (Join-Path 'D:\\s' 'files.key'))) { node 'C:\\rb\\server.mjs' backup-key (Join-Path 'D:\\s' 'files.key') }",
      "$env:RB_FILES_FOLDER = 'G:\\My Drive\\Lab''s files'",
      "$env:RB_FILES_KEY_FILE = (Join-Path 'D:\\s' 'files.key')",
      "$env:RB_SERVER_DATA = 'D:\\s'",
    ]);
    expect(serverCommands(null, { ...o, folder: '/srv/rb', shared: '~/Dropbox/rb files' }, 'linux').split('\n').slice(0, 3)).toEqual([
      "[ -e '/srv/rb'/files.key ] || node 'server.mjs' backup-key '/srv/rb'/files.key",
      `export RB_FILES_FOLDER="$HOME"/'Dropbox/rb files'`,
      "export RB_FILES_KEY_FILE='/srv/rb'/files.key",
    ]);
    // Empty, or only spaces: the files stay in the server's folder, as before.
    expect(serverCommands(null, { ...o, shared: '  ' })).not.toContain('RB_FILES');
  });

  it('let nothing typed run as a command or be expanded (review M53-B-03)', () => {
    expect(ps('$(Write-Output x)')).toBe("'$(Write-Output x)'");
    expect(ps('x`"; calc; "')).toBe("'x`\"; calc; \"'");
    expect(ps("it's")).toBe("'it''s'");
    expect(ps('it\u2019s; calc')).toBe("'it\u2019\u2019s; calc'");
    expect(psFolder('D:\\$data')).toBe("'D:\\$data'");
    expect(psFolder('D:\\a b\\')).toBe("'D:\\a b'");
    expect(psFolder('D:\\')).toBe("'D:\\'");
    expect(psFolder('$HOME\\x $(calc)')).toBe("(Join-Path $HOME 'x $(calc)')");
    expect(psFolder('~')).toBe('$HOME');
    expect(serverCommands(null, { folder: 'D:\\s', address: 'https://rb.example.org', issuer: "https://id.example.org/'+(calc)+'", clientId: '$(calc)', creators: 'a' }).split('\n').slice(2, 4))
      .toEqual(["$env:RB_SERVER_OIDC_ISSUER = 'https://id.example.org/''+(calc)+'''", "$env:RB_SERVER_OIDC_CLIENT_ID = '$(calc)'"]);
  });
});

describe('the commands on macOS and Linux (ADR 0056 §7)', () => {
  it('are for a POSIX shell, with the installation\'s path joined by a slash', () => {
    expect(trialCommand('/opt/ResearchBase/resources/server', '~/ResearchBase trial', 'linux'))
      .toBe(`node '/opt/ResearchBase/resources/server/trial.mjs' "$HOME"/'ResearchBase trial'`);
    expect(serverCommands('/Applications/ResearchBase.app/Contents/Resources/server', { folder: '/srv/rb', address: 'https://rb.example.org/', issuer: 'https://id.example.org', clientId: 'c', creators: 'a@example.org, b@example.org' }, 'mac').split('\n'))
      .toEqual(["export RB_SERVER_DATA='/srv/rb'", "export RB_SERVER_PUBLIC_ORIGIN='https://rb.example.org'", "export RB_SERVER_OIDC_ISSUER='https://id.example.org'", "export RB_SERVER_OIDC_CLIENT_ID='c'", "export RB_WORKSPACE_CREATORS='a@example.org, b@example.org'", 'export RB_SERVER_PROXY=1', "node '/Applications/ResearchBase.app/Contents/Resources/server/server.mjs'"]);
    expect(firstFolder('trial', 'mac')).toBe('~/ResearchBase trial');
    expect(firstFolder('several', 'windows')).toBe('D:\\ResearchBase server');
  });

  it('let nothing typed run as a command or be expanded', () => {
    expect(shFolder('/srv/$(touch x)')).toBe("'/srv/$(touch x)'");
    expect(shFolder("/srv/it's; echo hacked")).toBe("'/srv/it'\\''s; echo hacked'");
    expect(shFolder('~/a `b`/')).toBe(`"$HOME"/'a \`b\`'`);
    expect(shFolder('$HOME')).toBe('"$HOME"');
    expect(shFolder('/')).toBe("'/'");
    expect(serverCommands(null, { folder: '/s', address: 'https://rb.example.org', issuer: "https://id.example.org/'$(id)'", clientId: '`id`', creators: 'a' }, 'linux').split('\n').slice(2, 4))
      .toEqual(["export RB_SERVER_OIDC_ISSUER='https://id.example.org/'\\''$(id)'\\'''", "export RB_SERVER_OIDC_CLIENT_ID='`id`'"]);
  });
});

describe('a command shown to copy', () => {
  it('can be scrolled by keyboard when it is wider than its box (axe: scrollable-region-focusable)', () => {
    render(<Command label="Trial command" text="node 'C:\\a very long folder\\trial.mjs'" />);
    expect(screen.getByLabelText('Trial command')).toHaveAttribute('tabindex', '0');
    cleanup();
  });
});
