import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, CloudCopy } from '@researchbase/domain/client';
import { CoreProvider } from '../core';
import { remoteFake } from '../groups/testCore';
import { OneDrive } from './OneDrive';

const saved = vi.hoisted(() => ({ answer: true, files: [] as [string, string][] }));
vi.mock('../dialogs/common', async (real) => ({
  ...(await real<object>()),
  saveBytes: async (name: string, parts: Uint8Array[]) => { saved.files.push([name, new TextDecoder().decode(parts[0])]); return saved.answer; },
}));
beforeEach(() => { saved.answer = true; saved.files = []; });

type M = AppSettings['microsoft'];
const APP = '11111111-2222-3333-4444-555555555555';
const show = (m: Partial<M> = {}, calls: Record<string, unknown> = {}) => {
  const base = remoteFake({}).getSnapshot();
  const core = remoteFake({ settings: { ...base.settings, microsoft: { ...base.settings.microsoft, ...m } } }, calls);
  render(<CoreProvider core={core} demo={false}><OneDrive core={core} /></CoreProvider>);
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const keyFile = () => screen.getByLabelText('Use a key file from another computer');
const ready: Partial<M> = { clientId: APP, connected: true, account: 'ada@example.org', keyKept: true };
const copy = (id: string, more: Partial<CloudCopy> = {}): CloudCopy => ({ id, createdAt: '2026-12-19T10:00:00.000Z', bytes: 3 * 2 ** 20, otherLibrary: false, here: false, ...more });

describe('copies of backups in OneDrive (REQ-MS-01)', () => {
  it('with a registration of the installation it asks for no identifier, and keeps the field for an institution\'s (U-30)', async () => {
    const setOneDrive = vi.fn().mockResolvedValue(undefined);
    show({ builtIn: true }, { setOneDrive });
    expect(screen.getByText(/ResearchBase brings its own registration at Microsoft\. You need no identifier/)).toBeInTheDocument();
    expect(button('Sign in with Microsoft…')).toBeEnabled();
    expect(screen.getByText('A registration of your own or of your institution').closest('details')).not.toHaveAttribute('open');
    expect(screen.queryByText(/brings no registration/)).toBeNull();
    // Who may sign in is the installation's registration's own until one's own identifier is given (review M53-B-10).
    expect(screen.getByLabelText('Who may sign in')).toBeDisabled();
    expect(button('Save')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Application identifier'), { target: { value: APP } });
    expect(screen.getByLabelText('Who may sign in')).toBeEnabled();
  });

  it('says which registration is used when the person named one beside the installation\'s', () => {
    show({ builtIn: true, clientId: APP });
    expect(screen.getByText(/ResearchBase brings its own registration at Microsoft, but the one below is used/)).toBeInTheDocument();
    expect(screen.getByText('A registration of your own or of your institution').closest('details')).toHaveAttribute('open');
  });

  it('asks for the registration first, and says that the part was not tried with Microsoft itself', async () => {
    const setOneDrive = vi.fn().mockRejectedValueOnce(new Error('This is not an application identifier.')).mockResolvedValue(undefined);
    show({}, { setOneDrive });
    expect(screen.queryByRole('button', { name: /Sign in/ })).toBeNull();
    expect(screen.getByText(/not yet with the service itself/)).toBeInTheDocument();
    expect(button('Save')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Application identifier'), { target: { value: 'x' } });
    fireEvent.click(button('Save'));
    expect(await screen.findByRole('alert')).toHaveTextContent('This is not an application identifier.');
    fireEvent.change(screen.getByLabelText('Application identifier'), { target: { value: APP } });
    fireEvent.change(screen.getByLabelText('Who may sign in'), { target: { value: 'one' } });
    expect(button('Save')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Identifier of the organisation'), { target: { value: ' org ' } });
    fireEvent.click(button('Save'));
    expect(await screen.findByText('Saved. You can sign in now.')).toBeInTheDocument();
    expect(setOneDrive).toHaveBeenLastCalledWith({ clientId: APP, tenant: 'org' });
  });

  it('offers copies only after the key file was saved, not when its dialog was closed', async () => {
    const [backupKeyKept, backupKey] = [vi.fn(async () => undefined), vi.fn(async () => 'ResearchBase backup key 12ab9f\n\nk-e-y')];
    show({ ...ready, keyKept: false }, { backupKey, backupKeyKept });
    expect(screen.queryByRole('button', { name: 'Back up and copy now' })).toBeNull();
    saved.answer = false;
    fireEvent.click(button('Save the backup key…'));
    await waitFor(() => expect(saved.files).toEqual([['ResearchBase backup key 12ab9f.txt', 'ResearchBase backup key 12ab9f\n\nk-e-y']]));
    await waitFor(() => expect(button('Save the backup key…')).toBeEnabled());
    expect(backupKeyKept).not.toHaveBeenCalled();
    saved.answer = true;
    fireEvent.click(button('Save the backup key…'));
    expect(await screen.findByText(/Keep it where the copies are not/)).toBeInTheDocument();
    expect(backupKeyKept).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toContain('k-e-y');
  });

  it('takes a key file from another computer', async () => {
    const useBackupKey = vi.fn(async (_text: string) => undefined);
    show({ ...ready, keyKept: false }, { useBackupKey });
    fireEvent.change(keyFile(), { target: { files: [new File(['x'.repeat(20_000)], 'big.txt')] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('holds no backup key');
    const file = Object.assign(new File(['words of it'], 'key.txt'), { text: async () => 'words of it' });
    fireEvent.change(keyFile(), { target: { files: [file] } });
    expect(await screen.findByText('This key is used on this computer now.')).toBeInTheDocument();
    expect(useBackupKey.mock.calls).toEqual([['words of it']]);
  });

  it('lists the copies, brings one here, and removes one only when asked twice', async () => {
    const [fetchFromOneDrive, removeFromOneDrive] = [vi.fn(async () => 'backup-1'), vi.fn(async () => undefined)];
    const oneDriveCopies = vi.fn(async () => [copy('a'), copy('b', { createdAt: '2026-12-18T10:00:00.000Z', otherLibrary: true, here: true })]);
    show(ready, { oneDriveCopies, fetchFromOneDrive, removeFromOneDrive });
    fireEvent.click(button('Show the copies in OneDrive'));
    const [a, b] = within(await screen.findByRole('list', { name: 'Copies in OneDrive' })).getAllByRole('listitem');
    expect(a).toHaveTextContent('3.0 MB');
    expect(b).toHaveTextContent(/another library.*on this computer too/);
    expect(within(b!).queryByRole('button', { name: /Bring here/ })).toBeNull();
    await waitFor(() => expect(within(a!).getByRole('button', { name: /Bring here/ })).toBeEnabled());
    fireEvent.click(within(a!).getByRole('button', { name: /Bring here/ }));
    expect(await screen.findByText(/Restore it under Backup and restore/)).toBeInTheDocument();
    expect(fetchFromOneDrive).toHaveBeenCalledWith('a');
    const remove = () => fireEvent.click(within(screen.getAllByRole('listitem')[0]!).getByRole('button', { name: /^Remove…: / }));
    remove();
    expect(removeFromOneDrive).not.toHaveBeenCalled();
    fireEvent.click(button('Keep it'));
    remove();
    fireEvent.click(button('Remove it from OneDrive'));
    expect(await screen.findByText(/^Removed\. OneDrive may keep it in its recycle bin/)).toBeInTheDocument();
    expect(removeFromOneDrive).toHaveBeenCalledWith('a');
  });

  it('shows what is under way and lets it be stopped; nothing else can be begun meanwhile', () => {
    const stopOneDrive = vi.fn();
    show({ ...ready, busy: { what: 'copying', part: 0.25 } }, { stopOneDrive });
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '0.25');
    for (const n of ['Back up and copy now', 'Sign out', 'Show the copies in OneDrive']) expect(button(n)).toBeDisabled();
    fireEvent.click(button('Stop'));
    expect(stopOneDrive).toHaveBeenCalledOnce();
  });

  it('says what went wrong last time, and signs out', async () => {
    const disconnectOneDrive = vi.fn(async () => undefined);
    show({ ...ready, lastError: 'There is no room left.' }, { disconnectOneDrive });
    expect(screen.getByText(/did not succeed: There is no room left\./)).toBeInTheDocument();
    expect(screen.getByText('Signed in as ada@example.org')).toBeInTheDocument();
    fireEvent.click(button('Sign out'));
    expect(await screen.findByText(/The copies stay in OneDrive/)).toBeInTheDocument();
  });
});
