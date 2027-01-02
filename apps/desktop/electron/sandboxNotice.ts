// Chromium's sandbox, never turned off in silence (ADR 0065 §6.3, D-242). An AppImage's AppRun adds `--no-sandbox` where an
// ordinary user may not make user namespaces (Ubuntu 24.04's default, or a kernel setting), because an AppImage cannot
// carry Chromium's set-uid helper; without the flag Chromium would stop before anything could be said. So the flag stays,
// and before any window or page is made the person is told why, is pointed to the .deb, which keeps the sandbox, and
// chooses whether to start without it. The same is asked of any packaged start on Linux with the flag, whoever gave it.

/**
 * Why the sandbox is off at this start, or null when it is on. `appimage`: AppRun turned it off, because this system does
 * not let an ordinary user make user namespaces (it tests exactly that, `unshare -Ur true`). `flag`: someone gave
 * `--no-sandbox`, in any of its forms, where the sandbox could have been on (review R7-4-07).
 */
export type SandboxOff = 'appimage' | 'flag';

/** `--no-sandbox`, with or without a value, as Chromium takes it. */
const NO_SANDBOX = /^--no-sandbox(=.*)?$/;

export function sandboxOff(o: { platform: NodeJS.Platform; packaged: boolean; argv: readonly string[]; hasSwitch: (name: string) => boolean; appImage: boolean; userNamespaces: () => boolean }): SandboxOff | null {
  if (o.platform !== 'linux' || !o.packaged) return null;
  if (!o.argv.some((a) => NO_SANDBOX.test(a)) && !o.hasSwitch('no-sandbox')) return null;
  // In an AppImage the flag is AppRun's only where its own test fails; where it passes, the person gave it.
  return o.appImage && !o.userNamespaces() ? 'appimage' : 'flag';
}

/**
 * The arguments a relaunch gives the program again: all but the debugging switches (a test's driver gives them; a
 * release build refuses to start with them, review R7-4-04) and `--no-sandbox` (an AppImage's AppRun adds it again
 * where it must, and the person is asked again; review R7-4-07).
 */
export function relaunchArgs(args: readonly string[]): string[] {
  return args.filter((a) => !/^--(inspect|inspect-brk|inspect-port|remote-debugging-[a-z-]+)(=.*)?$/.test(a) && !NO_SANDBOX.test(a));
}

/**
 * How an AppImage starts its successor (release run 53275035213, D-254): a shell from the system waits until this process
 * has ended, then starts the AppImage file. Not Electron's `app.relaunch`: its helper is this program's own file, which
 * lives in the AppImage's mount (or the folder it was unpacked to), and that is taken away when this process ends, so the
 * helper can die before it starts anything. The shell and `sleep` are the system's, outside the AppImage; waiting for the
 * end also keeps the new start from meeting this one's single-instance lock.
 */
export function appImageRestart(pid: number, appImage: string, args: readonly string[], longestSeconds = 60): { command: string; args: string[] } {
  // At most `longestSeconds`: a process its parent never reaps answers `kill -0` for good (review R7-6e-07).
  const rounds = Math.max(1, Math.round(longestSeconds / 0.2));
  const wait = `n=0; while kill -0 "$0" 2>/dev/null && [ "$n" -lt ${rounds} ]; do sleep 0.2; n=$((n + 1)); done; exec "$@"`;
  return { command: '/bin/sh', args: ['-c', wait, String(pid), appImage, ...relaunchArgs(args)] };
}

/** The question's titles, which the container check looks for as the window's name. */
export const SANDBOX_TITLE = 'ResearchBase cannot use its sandbox here';
export const SANDBOX_FLAG_TITLE = 'ResearchBase was started without its sandbox';

/** The buttons, in order: the recommended one first, which is also the default; closing the question quits. */
export const SANDBOX_BUTTONS = ['Get the .deb package (recommended)', 'Start without the sandbox', 'Quit'] as const;
export const SANDBOX_FLAG_BUTTONS = ['Restart with the sandbox (recommended)', 'Start without the sandbox', 'Quit'] as const;

export function sandboxQuestion(why: SandboxOff): { title: string; message: string; detail: string; buttons: readonly string[] } {
  const what = 'Chromium\'s sandbox keeps what ResearchBase shows (papers\' pages, notes, web content) apart from your files and the rest of the system, so that a flaw in showing one cannot reach them.';
  if (why === 'appimage') {
    return {
      title: SANDBOX_TITLE,
      message: 'This system does not let the AppImage use Chromium\'s sandbox, so it was started with the sandbox off.',
      detail: `${what} It needs user namespaces, which this system does not allow ordinary programs (Ubuntu 24.04 restricts them by default), or a helper that must belong to the administrator, which an AppImage cannot carry.\n\nRecommended: install the .deb package from the releases page. It carries that helper and keeps the sandbox on. You can also start without the sandbox this time; you will be asked again at the next start.`,
      buttons: SANDBOX_BUTTONS,
    };
  }
  return {
    title: SANDBOX_FLAG_TITLE,
    message: 'ResearchBase was started with --no-sandbox, which turns Chromium\'s sandbox off, though this system allows it.',
    detail: `${what}\n\nRecommended: restart with the sandbox; ResearchBase starts again without that option. Remove --no-sandbox from the command or launcher that started it, or you will be asked again at the next start.`,
    buttons: SANDBOX_FLAG_BUTTONS,
  };
}
