// The AppImage's place in the applications menu (ADR 0065 §3, REQ-REL-10). An AppImage is one file a person put
// somewhere; nothing adds it to the menu. On request this writes the menu entry for the person's account, with
// `Exec` naming the AppImage where it is, and the icons beside it under hicolor; and removes both on request. The entry
// carries a mark of its own, so an entry this did not write (the .deb's, or the person's) is never changed or removed.
// The file name is the application's desktopName, which Wayland desktops match the window to (ADR 0065 §6.2).
import fs from 'node:fs';
import path from 'node:path';

export const DESKTOP_FILE = 'researchbase.desktop';
export const ICON_NAME = 'researchbase';
export const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256, 512] as const;
/** The line that marks an entry as written by the AppImage's own menu item. */
export const MARK = 'X-ResearchBase-AppImage=true';

export interface MenuPlaces {
  /** Where the person's own menu entries are: $XDG_DATA_HOME/applications, or ~/.local/share/applications. */
  applications: string;
  /** The person's own hicolor icon theme folder. */
  icons: string;
}

export function menuPlaces(env: NodeJS.ProcessEnv, home: string): MenuPlaces {
  const data = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(home, '.local', 'share');
  return { applications: path.join(data, 'applications'), icons: path.join(data, 'icons', 'hicolor') };
}

/** A value of type string as a desktop entry writes it: a backslash doubled (the specification's general rule). */
const stringValue = (s: string): string => s.replace(/\\/g, '\\\\');
/** The reverse, for reading a value back. */
const readString = (s: string): string => s.replace(/\\(.)/g, (m, c: string) => ({ s: ' ', n: '\n', t: '\t', r: '\r', '\\': '\\' })[c] ?? m);

/**
 * A path as Exec's first argument, as the Desktop Entry Specification says: `%` doubled (field codes), the path in double
 * quotes with a backslash before `"`, `` ` ``, `$` and `\\`, and then the general rule for strings over all of it.
 */
export function execQuoted(file: string): string {
  if (/[\n\r\0]/.test(file)) throw new Error('an AppImage whose path holds a line break cannot be named in a menu entry');
  return stringValue(`"${file.replace(/%/g, '%%').replace(/[\\"`$]/g, (c) => `\\${c}`)}"`);
}

/** The entry's text. Its strings are the Desktop Entry Specification's; `desktop-file-validate` accepts it. */
export function desktopEntry(appImage: string, version: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=ResearchBase',
    'Comment=Collect papers, read them critically and link what you learn',
    `Exec=${execQuoted(appImage)} %U`,
    `TryExec=${stringValue(appImage)}`,
    `Icon=${ICON_NAME}`,
    'Terminal=false',
    'Categories=Science;',
    'StartupWMClass=researchbase',
    `X-AppImage-Version=${version.replace(/[^0-9A-Za-z.~+-]/g, '')}`,
    MARK,
    '',
  ].join('\n');
}

/** The AppImage an entry this module wrote names, or null for an entry it did not write (or none). */
export function ownEntry(places: MenuPlaces): { appImage: string } | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(places.applications, DESKTOP_FILE), 'utf8');
  } catch {
    return null;
  }
  if (!text.split('\n').includes(MARK)) return null;
  const tryExec = /^TryExec=(.+)$/m.exec(text);
  return tryExec ? { appImage: readString(tryExec[1]!) } : null;
}

export type MenuState = 'absent' | 'this' | 'other-appimage' | 'not-ours';

/** Whether the menu has this AppImage, another AppImage's entry written here, or an entry that is not this module's. */
export function menuState(places: MenuPlaces, appImage: string): MenuState {
  if (!fs.existsSync(path.join(places.applications, DESKTOP_FILE))) return 'absent';
  const own = ownEntry(places);
  if (!own) return 'not-ours';
  return own.appImage === appImage ? 'this' : 'other-appimage';
}

/**
 * Adds this AppImage to the menu: the icons first, then the entry, written whole to a temporary name and renamed, so a
 * menu never reads half an entry. Refuses to replace an entry it did not write. `iconDir` holds <n>x<n>.png.
 */
export function addToMenu(o: { places: MenuPlaces; appImage: string; version: string; iconDir: string }): void {
  if (!path.isAbsolute(o.appImage)) throw new Error('the AppImage is not named by an absolute path');
  if (menuState(o.places, o.appImage) === 'not-ours') throw new Error(`${path.join(o.places.applications, DESKTOP_FILE)} was not written by ResearchBase's AppImage, and is left as it is`);
  for (const n of ICON_SIZES) {
    const from = path.join(o.iconDir, `${n}x${n}.png`);
    if (!fs.existsSync(from)) continue;
    const to = path.join(o.places.icons, `${n}x${n}`, 'apps', `${ICON_NAME}.png`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  fs.mkdirSync(o.places.applications, { recursive: true });
  const file = path.join(o.places.applications, DESKTOP_FILE);
  const part = `${file}.part`;
  fs.writeFileSync(part, desktopEntry(o.appImage, o.version), { mode: 0o644 });
  fs.renameSync(part, file);
}

/** Removes the entry and icons this module wrote; an entry it did not write stays, and so do its icons. */
export function removeFromMenu(places: MenuPlaces): boolean {
  if (!ownEntry(places)) return false;
  fs.rmSync(path.join(places.applications, DESKTOP_FILE), { force: true });
  for (const n of ICON_SIZES) fs.rmSync(path.join(places.icons, `${n}x${n}`, 'apps', `${ICON_NAME}.png`), { force: true });
  return true;
}

/**
 * At a start: where the entry this module wrote names an AppImage that is no longer there, and this one runs, the entry
 * follows it (the person moved the file). Returns whether it did.
 */
export function followMovedAppImage(o: { places: MenuPlaces; appImage: string; version: string; iconDir: string; exists: (p: string) => boolean }): boolean {
  const own = ownEntry(o.places);
  if (!own || own.appImage === o.appImage || o.exists(own.appImage)) return false;
  addToMenu(o);
  return true;
}
