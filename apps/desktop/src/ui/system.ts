/**
 * The person's operating system, for the few places where the application tells them to do something outside it, such as
 * running a script in a terminal (ADR 0056). Windows is assumed where the system does not say.
 */
export type System = 'windows' | 'mac' | 'linux';

export function systemOf(platform: string): System {
  if (/^Mac/i.test(platform)) return 'mac';
  if (/Linux|X11|BSD/i.test(platform)) return 'linux';
  return 'windows';
}

export const SYSTEM: System = systemOf(typeof navigator !== 'undefined' ? navigator.platform || '' : '');

/** A value for a POSIX shell, taken literally: in single quotes nothing is expanded, and a quote is closed, escaped and reopened. */
export const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Where to type a command, and how to open it in a folder, on each system. */
export const TERMINAL: Record<System, { name: string; openIn: string }> = {
  windows: { name: 'PowerShell', openIn: 'in File Explorer, right-click the folder and choose Open in Terminal' },
  mac: { name: 'Terminal', openIn: 'in Finder, right-click the folder, then choose New Terminal at Folder under Services' },
  linux: { name: 'a terminal', openIn: 'in your file manager, right-click the folder and choose Open in Terminal' },
};
