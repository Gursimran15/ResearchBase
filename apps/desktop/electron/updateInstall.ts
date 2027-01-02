import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseVersion, releaseFileName, type UpdateTarget } from '@researchbase/domain/update/version';

/**
 * The main process's part of an update (ADR 0064 §9.4, §9.7 to §9.10): which installation this is, the second check of
 * the downloaded file just before it is used, and replacing an AppImage in place. Nothing here reaches Electron, so it
 * is tested on its own; `main.ts` starts the installer, opens the disk image or relaunches.
 */

/** A refusal the core says in words (`UPDATE_REFUSALS`); nothing else is passed on. */
export type UpdateRefusal = 'not-checked' | 'changed' | 'not-writable' | 'no-helper' | 'not-installed' | 'cancelled' | 'not-authorized' | 'busy' | 'not-newer' | 'not-readable' | 'not-started' | 'install-failed';
export class UpdateInstallError extends Error {
  constructor(readonly code: UpdateRefusal) {
    super(code);
  }
}

/**
 * What the core says for each refusal. Each says itself whether anything was installed: the core adds only where the
 * backup is (review R7-4-09), since after a package system's failure that is not known.
 */
export const UPDATE_REFUSALS: Record<UpdateRefusal, string> = {
  'not-checked': 'The downloaded file is not the one that was checked, so nothing was installed. Check for updates again.',
  changed: 'The downloaded file changed after it was checked, so it was not used and nothing was installed. Check for updates again; the file is downloaded anew.',
  'not-writable': 'ResearchBase cannot replace itself in the folder it runs from, because that folder cannot be written. Nothing was replaced. The new version is downloaded; move it in place of the old one, or download it from the releases page.',
  'no-helper': 'This system has no pkexec, through which ResearchBase asks for the administrator\'s password. Nothing was installed. Download the new version from the releases page and install it as before.',
  'not-installed': 'This copy of ResearchBase was not installed from a release file, so it does not update itself. Nothing was installed.',
  cancelled: 'The installation was cancelled at the password prompt. Nothing was installed; choose Install again when you are ready.',
  'not-authorized': 'Your system did not allow the installation: the password was not accepted, or this account may not install software. Nothing was installed. Ask an administrator, or install the downloaded package with your package manager.',
  busy: 'The package system is busy with another installation. Nothing was installed; try again when it has finished.',
  'not-newer': 'The downloaded package is not newer than the installed one, so it was not installed.',
  'not-readable': 'The system\'s installer could not read the downloaded package where it was saved (a home folder on a network drive can refuse the administrator). Nothing was installed. Install the downloaded package with your package manager, or download it to another folder.',
  'not-started': 'The system\'s authorization prompt (pkexec) could not be started. Nothing was installed. Install the downloaded package with your package manager.',
  'install-failed': 'The package system could not finish installing the update, so the installed program may be the old version or partly changed. Your library was not changed. Install the new version from the releases page with your package manager (sudo apt install ./ and the file\'s name), which finishes or repairs it.',
};

/** The .deb's update helper, run only through pkexec (ADR 0064 §9.8); the package installs it as root's own. */
export const DEB_HELPER = '/opt/ResearchBase/resources/update-helper';

/** What running a program ended with: its exit code, or the error that kept it from starting. */
export type RunResult = { code: number | null; error?: NodeJS.ErrnoException; output: string };

/**
 * Installs a checked `.deb` through the system's authorization prompt (ADR 0064 §9.8, REQ-UPD-04): `pkexec` runs the
 * helper as root, which copies the file where only root writes, checks its digest again and installs it with apt-get.
 * Each way it can end is said: pkexec's 126 (the prompt dismissed) and 127 (not authorized, or no agent to ask), and the
 * helper's own codes. Nothing is installed in any of them.
 */
export async function installDeb(file: string, sha256: string, run: (command: string, args: string[]) => Promise<RunResult>): Promise<void> {
  const r = await run('pkexec', [DEB_HELPER, file, sha256]);
  if (r.error) throw new UpdateInstallError(r.error.code === 'ENOENT' ? 'no-helper' : 'not-started');
  switch (r.code) {
    case 0: return;
    case 126: throw new UpdateInstallError('cancelled');
    case 127: throw new UpdateInstallError('not-authorized');
    case 64: throw new UpdateInstallError('not-readable');
    case 65: throw new UpdateInstallError('changed');
    case 66: throw new UpdateInstallError('not-newer');
    case 75: throw new UpdateInstallError('busy');
    default: throw new UpdateInstallError('install-failed');
  }
}

/**
 * How this copy was installed (§9.7: by what is there, not by its path): the uninstaller beside a Windows executable
 * means the installer, else the ZIP; dpkg's record of the package, with the executable where the package puts it, a
 * `.deb`; an AppImage by `APPIMAGE` only when this executable runs from inside the mounted image, `APPDIR`. An AppImage
 * runtime passes both variables on to every program it starts, so a `.deb` started from one inherits them; believed
 * alone, they made it replace the other program's file (review R7-3-02). An unpacked development build is none.
 */
export function installKindOf(o: { packaged: boolean; platform: NodeJS.Platform; arch: string; execPath: string; env: NodeJS.ProcessEnv; exists: (p: string) => boolean }): UpdateTarget | null {
  if (!o.packaged) return null;
  if (o.platform === 'win32') {
    if (o.arch !== 'x64') return null;
    return o.exists(path.win32.join(path.win32.dirname(o.execPath), 'Uninstall ResearchBase.exe')) ? 'windows-installer' : 'windows-zip';
  }
  if (o.platform === 'darwin') return o.arch === 'arm64' ? 'mac-arm64' : o.arch === 'x64' ? 'mac-x64' : null;
  if (o.platform === 'linux' && o.arch === 'x64') {
    if (o.execPath.startsWith('/opt/ResearchBase/')) return o.exists('/var/lib/dpkg/info/researchbase.list') ? 'linux-deb' : null;
    const { APPIMAGE: image, APPDIR: mounted } = o.env;
    const inside = !!mounted && path.posix.isAbsolute(mounted) && mounted !== '/' && o.execPath.startsWith(`${mounted.replace(/\/+$/, '')}/`);
    if (inside && image && path.posix.isAbsolute(image) && o.exists(image)) return 'linux-appimage';
  }
  return null;
}

/** What the core asks main to install: the file it downloaded and checked, and what it checked it against. */
export interface InstallAsk { path: string; target: UpdateTarget; sha256: string; size: number; version: string }

/** The SHA-256 of a file, read in parts. */
export async function fileDigest(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/**
 * The second check (§9.4), just before the file is used: it is the release file of that version and kind, in the
 * folder of downloads, of the signed size and digest. Returns its path; anything else is refused.
 */
export async function checkDownloaded(ask: InstallAsk, o: { dir: string; target: UpdateTarget | null }): Promise<string> {
  if (!o.target || ask.target !== o.target) throw new UpdateInstallError('not-installed');
  const version = parseVersion(ask.version);
  if (!version || typeof ask.path !== 'string' || !/^[0-9a-f]{64}$/.test(ask.sha256) || !Number.isSafeInteger(ask.size) || ask.size <= 0) throw new UpdateInstallError('not-checked');
  const file = path.resolve(ask.path);
  if (path.dirname(file) !== path.resolve(o.dir) || path.basename(file) !== releaseFileName(ask.version, o.target)) throw new UpdateInstallError('not-checked');
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(file);
  } catch {
    throw new UpdateInstallError('changed');
  }
  if (!stat.isFile() || stat.size !== ask.size || (await fileDigest(file)) !== ask.sha256) throw new UpdateInstallError('changed');
  return file;
}

/**
 * Puts a checked AppImage in place of the running one (§9.9), under the running file's name, so the menu entry stays
 * right; the old one is kept beside it as `.previous`. The copy is checked again where it lies before the swap. A folder
 * that cannot be written is refused, and nothing is changed.
 */
export async function replaceAppImage(checked: string, running: string, sha256: string, rename: (from: string, to: string) => void = fs.renameSync): Promise<{ previous: string }> {
  const dir = path.dirname(running);
  try {
    fs.accessSync(dir, fs.constants.W_OK);
  } catch {
    throw new UpdateInstallError('not-writable');
  }
  const next = `${running}.new`;
  const previous = `${running}.previous`;
  try {
    fs.copyFileSync(checked, next);
    fs.chmodSync(next, 0o755);
  } catch {
    fs.rmSync(next, { force: true });
    throw new UpdateInstallError('not-writable');
  }
  if ((await fileDigest(next)) !== sha256) {
    fs.rmSync(next, { force: true });
    throw new UpdateInstallError('changed');
  }
  fs.rmSync(previous, { force: true });
  try {
    rename(running, previous);
  } catch {
    // Nothing was moved: only the copy is taken away (review R7-3-09).
    fs.rmSync(next, { force: true });
    throw new UpdateInstallError('not-writable');
  }
  try {
    rename(next, running);
  } catch {
    // Put back as it was.
    rename(previous, running);
    fs.rmSync(next, { force: true });
    throw new UpdateInstallError('not-writable');
  }
  return { previous };
}

/** The installer's arguments on Windows (§9.7): silent, as an update, and started again when done. */
export const WINDOWS_INSTALLER_ARGS = ['/S', '--updated', '--force-run'] as const;

/** What the person is told where they finish it themselves. */
export const MAC_GUIDE = 'The new version’s disk image is open. Quit ResearchBase, then drag ResearchBase from the disk image into Applications and choose to replace it. Your library stays as it is.';
export const ZIP_GUIDE = 'The new version is downloaded and shown in its folder. Quit ResearchBase, unpack it, and put its folder in place of this one. Your library stays as it is.';

/** The marker written before an installer starts (§9.7), so the next start can say whether the update took place. */
export interface UpdateMarker { version: string; from: string; at: string }

export function writeMarker(file: string, m: UpdateMarker): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(m));
}

/**
 * Read once at a start, and removed: the update took place when this is its version; it did not when this is still the
 * version it started from. A marker of anything else (an older version started by hand) says nothing.
 */
export function readMarker(file: string, running: string): { kind: 'current' | 'failed'; text: string } | null {
  let m: Partial<UpdateMarker>;
  try {
    m = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<UpdateMarker>;
  } catch {
    return null;
  } finally {
    fs.rmSync(file, { force: true });
  }
  if (typeof m?.version !== 'string' || typeof m.from !== 'string' || !parseVersion(m.version)) return null;
  if (running === m.version) return { kind: 'current', text: `ResearchBase was updated from ${m.from} to ${m.version}. Your library, settings and groups are as they were.` };
  if (running === m.from) return { kind: 'failed', text: `The update to ${m.version} did not take place, and this version is still installed. Install it again from Check for updates; the checked file is used again. If it fails again, download it from the releases page.` };
  return null;
}
