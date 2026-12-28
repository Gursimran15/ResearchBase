/**
 * What protects keys on this computer, in the words of its own system (D-130): Windows protects them for each account,
 * macOS in the keychain, a Linux desktop in a keyring such as GNOME Keyring or KDE Wallet. A message that named Windows
 * on every system told a Linux user to look for something their computer does not have.
 */
export type Platform = NodeJS.Platform;

/** The protection itself, as the subject of "is not available here". */
export function keyProtection(platform: Platform = process.platform): string {
  if (platform === 'win32') return 'the protection Windows gives each account';
  if (platform === 'darwin') return 'the keychain macOS gives each account';
  if (platform === 'linux') return 'a keyring of the desktop, such as GNOME Keyring or KDE Wallet,';
  return 'the protection the operating system gives each account';
}

/** What to do when storing a key failed once already. */
export function protectionAnew(platform: Platform = process.platform): string {
  if (platform === 'win32') return 'sign in to Windows anew, which protects the keys';
  if (platform === 'darwin') return 'sign out of macOS and in again, which unlocks the keychain';
  if (platform === 'linux') return 'sign out of the desktop and in again, which unlocks its keyring';
  return 'sign out of this computer and in again, which unlocks the protection of the keys';
}
