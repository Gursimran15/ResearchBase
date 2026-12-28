import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsScreen } from './Settings';
import { render } from '@testing-library/react';
import { renderWithCore } from '../wiki/testUtils';
import { SimulatedCore } from '../../demo/simulatedCore';
import { CoreProvider } from '../core';
import { NavProvider } from '../nav';
import { remoteFake } from '../groups/testCore';

beforeEach(() => localStorage.clear());

describe('SettingsScreen', () => {
  it('opens the section named in the parameters', () => {
    renderWithCore(<SettingsScreen params={{ section: 'ai' }} />);
    expect(screen.getByTestId('settings-ai')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'AI and privacy' })).toBeInTheDocument();
  });

  it('Devices names where one’s other computers are removed, which the application has (K-101 withdrawn)', () => {
    render(<CoreProvider core={remoteFake({})} demo={false}><NavProvider><SettingsScreen params={{ section: 'devices' }} /></NavProvider></CoreProvider>);
    const devices = screen.getByRole('heading', { name: 'Devices' }).closest('section') ?? document.body;
    expect(devices.textContent).toContain('Your computers…');
    expect(devices.textContent).not.toMatch(/not in this version/);
  });

  it('falls back to Appearance for an unknown section', () => {
    renderWithCore(<SettingsScreen params={{ section: 'nope' }} />);
    expect(screen.getByTestId('settings-general')).toBeInTheDocument();
  });

  it('changes the name on the spot, and says why when it cannot (U-28)', async () => {
    const setDisplayName = vi.fn().mockRejectedValueOnce(new Error('This name is too long.')).mockResolvedValue(undefined);
    const core = remoteFake({}, { setDisplayName });
    render(<CoreProvider core={core} demo={false}><NavProvider><SettingsScreen /></NavProvider></CoreProvider>);
    const field = screen.getByLabelText('Your name');
    const save = within(field.closest('form')!).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.change(field, { target: { value: '  ' } });
    expect(save).toBeDisabled();
    fireEvent.change(field, { target: { value: 'Ada Example' } });
    fireEvent.click(save);
    expect(await screen.findByText('This name is too long.')).toBeInTheDocument();
    fireEvent.click(save);
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(setDisplayName).toHaveBeenLastCalledWith('Ada Example');
  });

  it('makes, changes and removes kinds of mark of one’s own, and brings back the original colours (U-25)', async () => {
    const { core } = renderWithCore(<SettingsScreen />);
    const kinds = () => core.getSnapshot().settings.markKinds ?? [];
    fireEvent.change(screen.getByLabelText('Name of the new kind'), { target: { value: 'Method' } });
    fireEvent.change(screen.getByLabelText('Sign of the new kind'), { target: { value: 'M' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add kind' }));
    await waitFor(() => expect(kinds()).toMatchObject([{ name: 'Method', sign: 'M' }]));
    // A name there is already, also one of the five, is refused with the reason.
    for (const name of ['method', 'Claim']) {
      fireEvent.change(screen.getByLabelText('Name of the new kind'), { target: { value: name } });
      fireEvent.click(screen.getByRole('button', { name: 'Add kind' }));
      expect((await screen.findByRole('alert')).textContent).toBeTruthy();
      expect(kinds()).toHaveLength(1);
    }
    const name = await screen.findByLabelText<HTMLInputElement>('Name of Method');
    fireEvent.change(name, { target: { value: 'Methods' } });
    fireEvent.blur(name);
    await waitFor(() => expect(kinds()).toMatchObject([{ name: 'Methods' }]));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Methods' }));
    await waitFor(() => expect(kinds()).toEqual([]));
  });

  it('changes the theme and density', async () => {
    const { core } = renderWithCore(<SettingsScreen />);
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Theme' })).getByRole('radio', { name: 'Dark' }));
    await waitFor(() => expect(core.getSnapshot().settings.theme).toBe('dark'));
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Density' })).getByRole('radio', { name: 'Compact' }));
    await waitFor(() => expect(core.getSnapshot().settings.density).toBe('compact'));
  });

  it('shows the licences of what the application contains (REQ-REL-02)', async () => {
    renderWithCore(<SettingsScreen params={{ section: 'about' }} />);
    // The demonstration is an example already (REQ-REL-03).
    expect(screen.queryByRole('button', { name: 'Look at an example' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Licences' }));
    const texts = await screen.findByLabelText('Licence texts');
    await waitFor(() => expect(texts).toHaveTextContent('react '));
    for (const named of ['pdfjs-dist', 'katex', 'lucide-react', 'Fonts of KaTeX', 'SIL OPEN FONT LICENSE', 'LICENSES.chromium.html']) expect(texts).toHaveTextContent(named);
    expect(texts).not.toHaveTextContent('GNU GENERAL PUBLIC LICENSE');
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(screen.queryByLabelText('Licence texts')).not.toBeInTheDocument();
  });

  it('turning AI off disables the privacy choices and every project shows Off', async () => {
    const { core } = renderWithCore(<SettingsScreen params={{ section: 'ai' }} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /AI features enabled/ }));
    await waitFor(() => expect(core.getSnapshot().settings.aiEnabled).toBe(false));
    for (const r of within(screen.getByRole('radiogroup', { name: 'AI privacy mode' })).getAllByRole('radio')) expect(r).toBeDisabled();
    const table = screen.getByRole('table', { name: 'Project AI policies' });
    const rows = within(table).getAllByRole('row').slice(1);
    for (const row of rows) expect(within(row).getAllByText('Off').length).toBeGreaterThan(0);
  });

  it('a project policy narrows the personal AI mode', async () => {
    const { core } = renderWithCore(<SettingsScreen params={{ section: 'ai' }} />);
    await act(() => core.updateSettings({ aiEnabled: true, aiMode: 'cloud-allowed' }));
    const table = screen.getByRole('table', { name: 'Project AI policies' });
    const cacheRow = within(table).getByText('Adaptive Edge Caching').closest('tr')!;
    expect(within(cacheRow as HTMLElement).getAllByText('Local only')).toHaveLength(2);
  });

  it('a researcher cannot manage members; an owner can invite', async () => {
    const { core } = renderWithCore(<SettingsScreen params={{ section: 'members' }} />);
    expect(screen.queryByRole('button', { name: 'Invite member' })).toBeNull();
    expect(screen.queryByRole('table', { name: 'Audit log' })).toBeNull();
    await act(() => core.switchPersona('m-chandra'));
    fireEvent.click(screen.getByRole('button', { name: 'Invite member' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite a member' });
    const create = within(dialog).getByRole('button', { name: 'Create invitation' });
    fireEvent.change(within(dialog).getByLabelText('E-mail of the person'), { target: { value: 'not-an-email' } });
    expect(create).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('E-mail of the person'), { target: { value: 'new.member@example.org' } });
    fireEvent.click(create);
    await act(() => core.syncNow());
    await waitFor(() => expect(core.getSnapshot().invitations.some((i) => i.intendedEmail === 'new.member@example.org' && i.state === 'pending')).toBe(true));
  });

  it('switches persona from the demonstration section', async () => {
    const { core } = renderWithCore(<SettingsScreen params={{ section: 'demo' }} />);
    const target = core.getSnapshot().personas.find((p) => p.id !== core.getSnapshot().me.id)!;
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(target.name) }));
    await waitFor(() => expect(core.getSnapshot().me.id).toBe(target.id));
  });

  it('offers no restore without a backup, then lists the backup and restores the one chosen (REQ-GEN-10)', async () => {
    const { core } = renderWithCore(<SettingsScreen params={{ section: 'backup' }} />);
    expect(await screen.findByText('No backup yet. Back up now to have one to restore.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Restore…/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Back up now' }));
    await waitFor(() => expect(core.getSnapshot().settings.backup.lastBackup).not.toBeNull());
    const choice = await within(await screen.findByRole('group', { name: 'Choose a backup to restore' })).findByRole('radio');
    expect(choice).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /Restore…/ }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Restore this backup?' })).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(core.getSnapshot().notices.some((n) => n.kind === 'success' && /Restored the backup/.test(n.text))).toBe(true));
    // The dialog closes when the call's promise settles, which can be a task after the notice is posted.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Restore this backup?' })).toBeNull());
  });

  it('shows a backup that cannot be restored with its reason, and a refusal in the dialog', async () => {
    const c = new SimulatedCore({ persist: false });
    {
      c.listBackups = async () => [
        { name: 'backup-2026-12-18T10-00-00-000Z', createdAt: '2026-12-18T10:00:00.000Z', application: '0.1.0', files: 2, bytes: 3_200_000, otherLibrary: true, problem: null },
        { name: 'backup-2026-12-17T10-00-00-000Z', createdAt: null, application: null, files: 0, bytes: 0, otherLibrary: false, problem: 'This backup has no readable manifest.' },
      ];
      c.restoreBackup = () => Promise.reject(new Error('This backup is incomplete: files/x is missing.'));
    }
    const { core } = renderWithCore(<SettingsScreen params={{ section: 'backup' }} />, c);
    const group = await screen.findByRole('group', { name: 'Choose a backup to restore' });
    const radios = await within(group).findAllByRole('radio');
    expect(radios[0]).toBeChecked();
    expect(radios[1]).toBeDisabled();
    expect(group.textContent).toMatch(/2 PDF files, 3\.1 MB · ResearchBase 0\.1\.0 · another library/);
    expect(group.textContent).toMatch(/cannot be restored: This backup has no readable manifest\./);
    fireEvent.click(screen.getByRole('button', { name: /Restore…/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Restore this backup?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('This backup is incomplete: files/x is missing.');
    expect(core).toBeTruthy();
  });
});

describe('SettingsScreen in the application (D-55)', () => {
  it('says that Zotero is read when you import, with nothing to connect or simulate, and that an installation without Microsoft lacks nothing', () => {
    const sim = new SimulatedCore({ persist: false });
    const snap0 = sim.getSnapshot.bind(sim);
    let base: ReturnType<typeof snap0> | null = null;
    let view: ReturnType<typeof snap0> | null = null;
    sim.getSnapshot = () => {
      const s = snap0();
      if (s !== base || !view) { base = s; view = { ...s, capabilities: { zotero: true, microsoft: false } }; }
      return view;
    };
    render(
      <CoreProvider core={sim} demo={false}>
        <NavProvider persist={false}><SettingsScreen params={{ section: 'integrations' }} /></NavProvider>
      </CoreProvider>,
    );
    const section = screen.getByRole('region', { name: 'Zotero and Microsoft' });
    expect(section.textContent).toMatch(/Nothing to connect: ResearchBase reads Zotero when you import/);
    expect(section.textContent).toMatch(/cannot reach Microsoft\. Not needed for local use/);
    expect(section.textContent).not.toMatch(/simulat|Connect|Disconnect|Keep linked/);
    expect(within(section).getByRole('button', { name: 'Import from Zotero…' })).toBeInTheDocument();
  });
});
