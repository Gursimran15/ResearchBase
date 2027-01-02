import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { UpdateView } from '@researchbase/domain/update/view';
import { INSTALL_WORDS, Updates, type UpdatesCore } from './Updates';

// ADR 0064 §6, REQ-UPD-01 to 04: Settings › Updates with a stand-in for the desktop's core. Nothing is fetched.
const view = (o: Partial<UpdateView> = {}): UpdateView => ({
  running: '1.0.0-rc.6', target: 'windows-installer', channel: 'prerelease', chosen: null, auto: false, lastCheck: null, lastCheckMissed: false, busy: null,
  offer: null, said: null, page: 'https://github.com/example/releases', keys: true, ...o,
});
const offer = (ready = false) => ({ version: '1.0.0-rc.7', notes: 'Internal reading.\n<b>not a tag</b>', fileName: 'ResearchBase-1.0.0-rc.7-windows-x64-setup.exe', size: 104_857_600, ready });
function fake(fail?: string): UpdatesCore & { [k: string]: ReturnType<typeof vi.fn> } {
  const answer = async () => { if (fail) throw new Error(fail); return view(); };
  return { updateCheck: vi.fn(answer), updateDownload: vi.fn(answer), updateInstall: vi.fn(answer), updateSettings: vi.fn(async () => { if (fail) throw new Error(fail); }) } as never;
}

describe('Settings › Updates (ADR 0064 §6)', () => {
  it('says so plainly when this is a rehearsal build (§9.6), and only then', () => {
    const { unmount } = render(<Updates core={fake()} view={view({ running: '0.0.0-rehearsal' })} />);
    expect(screen.getByTestId('update-rehearsal')).toHaveTextContent('A rehearsal build, never published');
    unmount();
    render(<Updates core={fake()} view={view()} />);
    expect(screen.queryByTestId('update-rehearsal')).toBeNull();
  });

  it('says this version and how it was installed; checks by hand; sets the channel and automatic checks', async () => {
    const core = fake();
    render(<Updates core={core} view={view()} />);
    expect(screen.getByText('ResearchBase 1.0.0-rc.6 · Windows, installed with the installer')).toBeInTheDocument();
    expect(screen.getByText('Not checked yet.')).toBeInTheDocument();
    expect(screen.getByText('Prerelease is the default for this version.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(core.updateCheck).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('radio', { name: /Stable/ }));
    expect(core.updateSettings).toHaveBeenLastCalledWith({ updates: { channel: 'stable', auto: false } });
    fireEvent.click(screen.getByRole('checkbox', { name: /automatically, at most once a day/ }));
    expect(core.updateSettings).toHaveBeenLastCalledWith({ updates: { channel: null, auto: true } });
  });

  it('goes back to the default channel when asked', () => {
    const core = fake();
    render(<Updates core={core} view={view({ chosen: 'stable', channel: 'stable', auto: true })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Use the default' }));
    expect(core.updateSettings).toHaveBeenLastCalledWith({ updates: { channel: null, auto: true } });
  });

  it('shows the release notes as text, downloads, then says what installing does before it is pressed', () => {
    const core = fake();
    const { rerender } = render(<Updates core={core} view={view({ offer: offer() })} />);
    const card = screen.getByTestId('update-offer');
    expect(within(card).getByRole('heading', { name: 'ResearchBase 1.0.0-rc.7 is available' })).toBeInTheDocument();
    // The notes are not signed: shown as written, never as markup.
    expect(within(card).getByRole('region', { name: 'What is new' }).textContent).toBe('Internal reading.\n<b>not a tag</b>');
    // Said to come from the release page, outside what is signed (review R7-3-10).
    expect(within(card).getByRole('region', { name: 'What is new' })).toHaveAccessibleDescription('What is new, from the release page. The notes are not part of what is signed.');
    expect(card.querySelector('b')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Download (100 MB)' }));
    expect(core.updateDownload).toHaveBeenCalledTimes(1);
    rerender(<Updates core={core} view={view({ offer: offer(true) })} />);
    expect(screen.getByText(INSTALL_WORDS['windows-installer'].before)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Install and restart' }));
    expect(core.updateInstall).toHaveBeenCalledTimes(1);
  });

  it('says a check that did not reach GitHub was a try, not a check (review R7-3-10)', () => {
    const at = new Date(Date.now() - 60_000).toISOString();
    // A refusal (403, 429) is not said to be a network failure: the check's own sentence says why (review R7-4, R7-3b-04).
    const { unmount } = render(<Updates core={fake()} view={view({ lastCheck: at, lastCheckMissed: true, said: { kind: 'later', text: 'GitHub asks to be asked again later. Try again in an hour, or look at the releases page.' } })} />);
    expect(screen.getByTestId('update-last').textContent).toMatch(/^Last tried .+; that check did not get an answer it could use\.$/);
    expect(document.body.textContent).toContain('GitHub asks to be asked again later.');
    expect(document.body.textContent).not.toContain('could not be reached');
    unmount();
    render(<Updates core={fake()} view={view({ lastCheck: at, said: { kind: 'current', text: 'ResearchBase 1.0.0-rc.6 is the newest version.' } })} />);
    expect(screen.getByTestId('update-last').textContent).toMatch(/^Last checked /);
  });

  it('says the last check reached GitHub when only the download did not finish (review R7-3b-04)', () => {
    render(<Updates core={fake()} view={view({ lastCheck: new Date().toISOString(), offer: { version: '1.0.0-rc.7', notes: '', fileName: 'f', size: 1, ready: false }, said: { kind: 'later', text: 'The download did not finish. Try again later.' } })} />);
    expect(screen.getByTestId('update-last').textContent).toMatch(/^Last checked /);
  });

  it('names the step of each kind of installation', () => {
    for (const [target, button] of [['mac-arm64', 'Open the new version…'], ['windows-zip', 'Show the new version…'], ['linux-appimage', 'Install and restart']] as const) {
      const { unmount } = render(<Updates core={fake()} view={view({ target, offer: offer(true) })} />);
      expect(screen.getByRole('button', { name: button })).toBeInTheDocument();
      unmount();
    }
  });

  it('shows what the last step ended with, and offers the releases page when it failed', () => {
    const open = vi.fn();
    render(<Updates core={fake()} view={view({ said: { kind: 'failed', text: 'The installer could not be started. Nothing was installed.' } })} openPage={open} />);
    const said = screen.getByTestId('update-said');
    expect(said).toHaveTextContent('The installer could not be started. Nothing was installed. You can also download it from the releases page.');
    fireEvent.click(within(said).getByRole('button', { name: 'the releases page' }));
    expect(open).toHaveBeenCalledWith('https://github.com/example/releases');
  });

  it('while a step runs, nothing else can be started', () => {
    render(<Updates core={fake()} view={view({ busy: 'downloading', offer: offer() })} />);
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Downloading…' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /Stable/ })).toBeDisabled();
  });

  it('cannot check without a key, and says to download by hand; nor install where the copy was not installed from a release', () => {
    render(<Updates core={fake()} view={view({ keys: false, target: null })} />);
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: /automatically/ })).toBeDisabled();
    expect(screen.getByRole('note')).toHaveTextContent('This build carries no key to check updates with');
    expect(screen.getByText(/was not installed from a release file, so it does not install updates itself/)).toBeInTheDocument();
  });

  it('says a refusal of the core in its own words', async () => {
    render(<Updates core={fake('ResearchBase is already checking for updates. Wait for it to finish.')} view={view()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('ResearchBase is already checking for updates. Wait for it to finish.'));
  });

  it('outside the desktop application, says where updates come from', () => {
    render(<Updates core={null} view={undefined} />);
    expect(screen.getByText(/Updates are checked by the ResearchBase desktop application/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
