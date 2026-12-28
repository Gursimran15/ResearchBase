import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@researchbase/domain/client';
import { CoreProvider } from '../core';
import { remoteFake } from '../groups/testCore';
import { BackupFolder } from './BackupFolder';

type F = AppSettings['backupFolder'];
const show = (f: Partial<F> = {}, calls: Record<string, unknown> = {}) => {
  const base = remoteFake({}).getSnapshot();
  const core = remoteFake({ settings: { ...base.settings, backupFolder: { ...base.settings.backupFolder, ...f } } }, calls);
  const onFetched = vi.fn();
  render(<CoreProvider core={core} demo={false}><BackupFolder core={core} onFetched={onFetched} /></CoreProvider>);
  return onFetched;
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const used: Partial<F> = { path: 'E:\\copies', keyKept: true };

describe('copies of backups in a folder (D-104)', () => {
  it('asks for the folder first, and says why a folder was refused', async () => {
    const chooseBackupFolder = vi.fn().mockRejectedValueOnce(new Error('This folder belongs to the library itself.')).mockResolvedValue(false);
    show({}, { chooseBackupFolder });
    expect(screen.queryByRole('button', { name: /backup key/ })).toBeNull();
    fireEvent.click(button('Choose a folder…'));
    expect(await screen.findByRole('alert')).toHaveTextContent('belongs to the library itself');
    fireEvent.click(button('Choose a folder…'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('offers copies only with the key file, and warns of the same disk', () => {
    show({ ...used, keyKept: false, sameDisk: true });
    expect(screen.getByText(/on the same disk as your library/)).toBeInTheDocument();
    expect(button('Save the backup key…')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Back up and copy now' })).toBeNull();
  });

  it('copies, lists, brings a copy here and tells the list of backups, and stops using the folder', async () => {
    const calls = {
      copyToBackupFolder: vi.fn(async () => undefined), setBackupFolder: vi.fn(async () => undefined), fetchFromBackupFolder: vi.fn(async () => 'backup-1'), forgetBackupFolder: vi.fn(async () => undefined),
      backupFolderCopies: vi.fn(async () => [{ id: 'a.rbb', createdAt: '2026-12-19T10:00:00.000Z', bytes: 2 ** 21, otherLibrary: false, here: false }]),
    };
    const onFetched = show(used, calls);
    expect(screen.queryByText(/on the same disk/)).toBeNull();
    fireEvent.click(button('Back up and copy now'));
    await waitFor(() => expect(button('Show the copies in the folder')).toBeEnabled());
    expect(calls.copyToBackupFolder).toHaveBeenCalledOnce();
    fireEvent.click(button('Show the copies in the folder'));
    await waitFor(() => expect(button(/^Bring here/)).toBeEnabled());
    fireEvent.click(button(/^Bring here/));
    expect(await screen.findByText(/Choose it under Restore below/)).toBeInTheDocument();
    expect([calls.fetchFromBackupFolder.mock.calls, onFetched.mock.calls.length]).toEqual([[['a.rbb']], 1]);
    fireEvent.change(screen.getByLabelText('Copies to keep'), { target: { value: '10' } });
    await waitFor(() => expect(calls.setBackupFolder).toHaveBeenCalledWith({ keep: 10 }));
    await waitFor(() => expect(button('Stop using it')).toBeEnabled());
    fireEvent.click(button('Stop using it'));
    expect(await screen.findByText(/The copies stay where they are/)).toBeInTheDocument();
  });

  it('shows what is under way and what failed last', () => {
    const stopBackupFolder = vi.fn();
    show({ ...used, busy: { what: 'copying', part: 0.5 } }, { stopBackupFolder });
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '0.5');
    expect(button('Back up and copy now')).toBeDisabled();
    fireEvent.click(button('Stop'));
    expect(stopBackupFolder).toHaveBeenCalledOnce();
  });
});
