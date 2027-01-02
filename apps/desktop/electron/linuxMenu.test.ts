import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DESKTOP_FILE, MARK, addToMenu, desktopEntry, execQuoted, followMovedAppImage, menuPlaces, menuState, ownEntry, removeFromMenu, type MenuPlaces } from './linuxMenu';

// ADR 0065 §3, REQ-REL-10: the AppImage adds itself to the person's menu and removes itself, touching nothing else.
let home: string;
let places: MenuPlaces;
let icons: string;
const image = '/home/ada/Applications/ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage';
const entryFile = () => path.join(places.applications, DESKTOP_FILE);
const iconFile = (n: number) => path.join(places.icons, `${n}x${n}`, 'apps', 'researchbase.png');

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-menu-'));
  places = menuPlaces({}, home);
  icons = path.join(home, 'app-icons');
  fs.mkdirSync(icons);
  for (const n of [16, 48, 512]) fs.writeFileSync(path.join(icons, `${n}x${n}.png`), `icon ${n}`);
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe('the AppImage in the applications menu (ADR 0065 §3)', () => {
  it('finds the person’s own menu folders, with XDG_DATA_HOME only when it is absolute', () => {
    expect(menuPlaces({}, '/home/ada')).toEqual({ applications: '/home/ada/.local/share/applications'.split('/').join(path.sep), icons: path.join('/home/ada/.local/share', 'icons', 'hicolor') });
    expect(menuPlaces({ XDG_DATA_HOME: '/data/ada' }, '/home/ada').applications).toBe(path.join('/data/ada', 'applications'));
    expect(menuPlaces({ XDG_DATA_HOME: 'relative' }, '/home/ada').applications).toBe(path.join('/home/ada', '.local', 'share', 'applications'));
  });

  it('quotes the path in Exec as the Desktop Entry Specification says, at both of its levels', () => {
    expect(execQuoted('/home/ada/ResearchBase.AppImage')).toBe('"/home/ada/ResearchBase.AppImage"');
    expect(execQuoted('/home/ada/My Apps/Research Base.AppImage')).toBe('"/home/ada/My Apps/Research Base.AppImage"');
    // `"`, `$` and `` ` `` get a backslash, which the string rule doubles; a backslash becomes four; `%` is doubled.
    expect(execQuoted('/a/"b"/$c/`d`/e\\f/100%.AppImage')).toBe('"/a/\\\\"b\\\\"/\\\\$c/\\\\`d\\\\`/e\\\\\\\\f/100%%.AppImage"');
    expect(() => execQuoted('/a/b\nc')).toThrow(/line break/);
  });

  it('writes an entry that starts this AppImage, with its icon and window class, marked as its own', () => {
    const text = desktopEntry(image, '1.0.0-rc.7');
    expect(text.split('\n')).toEqual(expect.arrayContaining([
      '[Desktop Entry]', 'Type=Application', 'Name=ResearchBase', `Exec="${image}" %U`, `TryExec=${image}`, 'Icon=researchbase',
      'Terminal=false', 'Categories=Science;', 'StartupWMClass=researchbase', 'X-AppImage-Version=1.0.0-rc.7', MARK,
    ]));
    expect(text.startsWith('[Desktop Entry]\n')).toBe(true);
  });

  it('adds itself with the icons there are, replaces its own entry for another AppImage, and removes both', () => {
    expect(menuState(places, image)).toBe('absent');
    addToMenu({ places, appImage: image, version: '1.0.0-rc.7', iconDir: icons });
    expect(menuState(places, image)).toBe('this');
    expect(fs.readFileSync(iconFile(48), 'utf8')).toBe('icon 48');
    expect(fs.existsSync(iconFile(24))).toBe(false);
    expect(fs.existsSync(`${entryFile()}.part`)).toBe(false);
    const other = '/home/ada/Downloads/ResearchBase-1.0.0-rc.8-linux-x86_64.AppImage';
    expect(menuState(places, other)).toBe('other-appimage');
    addToMenu({ places, appImage: other, version: '1.0.0-rc.8', iconDir: icons });
    expect(ownEntry(places)).toEqual({ appImage: other });
    expect(removeFromMenu(places)).toBe(true);
    expect(fs.existsSync(entryFile())).toBe(false);
    expect(fs.existsSync(iconFile(48))).toBe(false);
    expect(menuState(places, other)).toBe('absent');
    expect(removeFromMenu(places)).toBe(false);
  });

  it('reads back an AppImage whose path needs escaping', () => {
    const odd = '/home/ada/My "Apps"/a\\b/$HOME/ResearchBase.AppImage';
    addToMenu({ places, appImage: odd, version: '1.0.0-rc.7', iconDir: icons });
    expect(ownEntry(places)).toEqual({ appImage: odd });
    expect(menuState(places, odd)).toBe('this');
  });

  it('never changes or removes an entry it did not write, such as the .deb’s or the person’s', () => {
    fs.mkdirSync(places.applications, { recursive: true });
    const theirs = '[Desktop Entry]\nType=Application\nName=ResearchBase\nExec=/opt/ResearchBase/researchbase %U\n';
    fs.writeFileSync(entryFile(), theirs);
    fs.mkdirSync(path.dirname(iconFile(48)), { recursive: true });
    fs.writeFileSync(iconFile(48), 'their icon');
    expect(menuState(places, image)).toBe('not-ours');
    expect(() => addToMenu({ places, appImage: image, version: '1.0.0-rc.7', iconDir: icons })).toThrow(/not written by ResearchBase's AppImage/);
    expect(removeFromMenu(places)).toBe(false);
    expect(fs.readFileSync(entryFile(), 'utf8')).toBe(theirs);
    expect(fs.readFileSync(iconFile(48), 'utf8')).toBe('their icon');
    expect(followMovedAppImage({ places, appImage: image, version: '1.0.0-rc.7', iconDir: icons, exists: () => false })).toBe(false);
  });

  it('follows the AppImage when the person moved it, and only then', () => {
    addToMenu({ places, appImage: image, version: '1.0.0-rc.7', iconDir: icons });
    const moved = '/home/ada/Apps/ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage';
    // The old file is still there: it may be another copy the person keeps; the entry stays.
    expect(followMovedAppImage({ places, appImage: moved, version: '1.0.0-rc.7', iconDir: icons, exists: () => true })).toBe(false);
    expect(ownEntry(places)).toEqual({ appImage: image });
    expect(followMovedAppImage({ places, appImage: moved, version: '1.0.0-rc.7', iconDir: icons, exists: (p) => p !== image })).toBe(true);
    expect(ownEntry(places)).toEqual({ appImage: moved });
    expect(followMovedAppImage({ places, appImage: moved, version: '1.0.0-rc.7', iconDir: icons, exists: () => false })).toBe(false);
  });
});
