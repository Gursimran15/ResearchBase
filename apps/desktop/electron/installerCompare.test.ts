// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error a script without types
import { differences, DMG_EXTRA, packagedFiles } from './installerCompare.mjs';

// What installer.mjs compares a package with, in each system's layout, tested on every system (review R5-6-01): on
// macOS the .dmg and the .zip hold ResearchBase.app alone, so only the bundle's files are wanted, keyed below it.
let root: string;
const write = (base: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(base, f)), { recursive: true });
    fs.writeFileSync(path.join(base, f), text);
  }
};
const BUNDLE = {
  'ResearchBase.app/Contents/Info.plist': 'plist',
  'ResearchBase.app/Contents/MacOS/ResearchBase': 'binary',
  'ResearchBase.app/Contents/Resources/app.asar': 'asar',
  'ResearchBase.app/Contents/Resources/LICENSE': 'electron licence',
  'ResearchBase.app/Contents/Resources/THIRD_PARTY_NOTICES.txt': 'notices',
  'ResearchBase.app/Contents/_CodeSignature/CodeResources': 'seal',
};
// What packaging leaves beside the bundle, which is not installed.
const BESIDE = { LICENSE: 'electron licence', 'LICENSES.chromium.html': 'chromium', version: '45.8.2', 'THIRD_PARTY_NOTICES.txt': 'notices' };
type Wanted = Map<string, string>;
const compare = (wanted: Wanted, to: string, prefix = '', extra?: (f: string) => boolean) => differences(wanted, to, prefix, extra) as { got: string[]; wrong: string[]; more: string[] };

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-installer-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('a macOS package compared with the packaged bundle', () => {
  const packed = () => path.join(root, 'packed');
  const result = () => path.join(root, 'unpacked');
  const prefix = `ResearchBase.app${path.sep}`;
  beforeEach(() => {
    write(packed(), { ...BUNDLE, ...BESIDE });
    write(result(), BUNDLE);
  });

  it('wants the bundle’s files only, keyed below the bundle', () => {
    const wanted: Wanted = packagedFiles(packed(), 'darwin');
    expect([...wanted.keys()].map((f) => f.split(path.sep).join('/'))).toEqual([
      'Contents/Info.plist', 'Contents/MacOS/ResearchBase', 'Contents/Resources/LICENSE', 'Contents/Resources/THIRD_PARTY_NOTICES.txt', 'Contents/Resources/app.asar', 'Contents/_CodeSignature/CodeResources',
    ]);
  });

  it('an identical .zip passes', () => {
    const { wrong, more } = compare(packagedFiles(packed(), 'darwin'), result(), prefix);
    expect([wrong, more]).toEqual([[], []]);
  });

  it('a .dmg passes with its link to Applications and its window’s files, and nothing else besides', () => {
    write(result(), { '.DS_Store': 'x', '.background/back.png': 'png', '.VolumeIcon.icns': 'icns' });
    expect(compare(packagedFiles(packed(), 'darwin'), result(), prefix, DMG_EXTRA)).toMatchObject({ wrong: [], more: [] });
    write(result(), { 'Read me.txt': 'added' });
    expect(compare(packagedFiles(packed(), 'darwin'), result(), prefix, DMG_EXTRA).more).toEqual(['Read me.txt']);
  });

  it('a .dmg’s link to Applications is not followed, nor is any link to a folder (release run 52303950286)', () => {
    // Outside the volume: what /Applications holds on the computer that mounts it.
    write(path.join(root, 'outside'), { 'Xcode.app/Contents/Info.plist': 'not ours', 'Other.app/x': 'not ours' });
    write(result(), { '.DS_Store': 'x' });
    // A junction on Windows, which needs no right to make links; a symbolic link elsewhere.
    fs.symlinkSync(path.join(root, 'outside'), path.join(result(), 'Applications'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.symlinkSync(path.join(root, 'outside'), path.join(result(), 'ResearchBase.app', 'Contents', 'Linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const r = compare(packagedFiles(packed(), 'darwin'), result(), prefix, DMG_EXTRA);
    expect(r).toMatchObject({ wrong: [], more: [] });
    expect(r.got.some((f) => f.includes('Xcode') || f.includes('Other.app'))).toBe(false);
    // A file the bundle has in place of the same name is still compared, and an added one still fails.
    write(result(), { 'ResearchBase.app/Contents/Resources/extra.js': 'added' });
    expect(compare(packagedFiles(packed(), 'darwin'), result(), prefix, DMG_EXTRA).more.map((f: string) => f.split(path.sep).join('/'))).toEqual(['ResearchBase.app/Contents/Resources/extra.js']);
  });

  it('a .dmg made by dmgbuild, with its background as one file at the root, passes; other root files do not (R5-6b-01)', () => {
    write(result(), { '.DS_Store': 'x', '.background.tiff': 'tiff' });
    expect(compare(packagedFiles(packed(), 'darwin'), result(), prefix, DMG_EXTRA)).toMatchObject({ wrong: [], more: [] });
    for (const f of ['.background', '.backgroundX.tiff', '.background.tiff.js', 'background.tiff', '.hidden']) {
      expect(DMG_EXTRA(f), f).toBe(false);
    }
    write(result(), { '.background.tiff.js': 'x' });
    expect(compare(packagedFiles(packed(), 'darwin'), result(), prefix, DMG_EXTRA).more).toEqual(['.background.tiff.js']);
  });

  it('a changed, a missing and an added file inside the bundle each fail', () => {
    const wanted = packagedFiles(packed(), 'darwin');
    fs.writeFileSync(path.join(result(), 'ResearchBase.app/Contents/Resources/app.asar'), 'other');
    fs.rmSync(path.join(result(), 'ResearchBase.app/Contents/Info.plist'));
    write(result(), { 'ResearchBase.app/Contents/Resources/extra.js': 'more' });
    const { wrong, more } = compare(wanted, result(), prefix);
    expect(wrong.map((f: string) => f.split(path.sep).join('/'))).toEqual(['Contents/Info.plist', 'Contents/Resources/app.asar']);
    expect(more.map((f: string) => f.split(path.sep).join('/'))).toEqual(['ResearchBase.app/Contents/Resources/extra.js']);
  });

  it('as it was before review R5-6 (the whole packaged folder wanted), even an identical package failed', () => {
    const before = packagedFiles(packed(), 'linux');
    const { wrong, more } = compare(before, result(), prefix);
    expect(wrong.length).toBe(Object.keys(BUNDLE).length + Object.keys(BESIDE).length);
    expect(more.length).toBe(Object.keys(BUNDLE).length);
  });
});

describe('Windows and Linux compare with the whole packaged folder', () => {
  it('an identical tree passes under its prefix, a changed byte fails', () => {
    const files = { 'ResearchBase.exe': 'exe', 'resources/app.asar': 'asar', LICENSE: 'electron licence' };
    write(path.join(root, 'packed'), files);
    write(path.join(root, 'deb', 'opt', 'ResearchBase'), files);
    write(path.join(root, 'deb'), { 'usr/share/applications/researchbase.desktop': 'entry' });
    const wanted = packagedFiles(path.join(root, 'packed'), 'linux');
    const prefix = path.join('opt', 'ResearchBase') + path.sep;
    const menu = (f: string) => /^usr\/share\/applications\/researchbase\.desktop$/.test(f);
    expect(compare(wanted, path.join(root, 'deb'), prefix, menu)).toMatchObject({ wrong: [], more: [] });
    fs.writeFileSync(path.join(root, 'deb', 'opt', 'ResearchBase', 'LICENSE'), 'changed');
    expect(compare(wanted, path.join(root, 'deb'), prefix, menu).wrong).toEqual(['LICENSE']);
  });
});

// @ts-expect-error a script without types
import { DEB_DEPENDS, missingDepends, openModes, unusableEntries } from './installerCompare.mjs';

describe('a .deb an ordinary user can start (release run 53263079474)', () => {
  it('finds the private program folder of rc.6 and of rc.7’s first build, and passes a usable listing', () => {
    const listing = [
      'drwxr-xr-x 0/0               0 2027-01-02 00:58 ./opt/',
      'drwx------ 0/0               0 2027-01-02 00:58 ./opt/ResearchBase/',
      '-rwxr-xr-x 0/0           15216 2027-01-02 00:57 ./opt/ResearchBase/chrome-sandbox',
      '-rwxr-xr-x 0/0       235674952 2027-01-02 00:57 ./opt/ResearchBase/researchbase',
      '-rw-r--r-- 0/0            1227 2027-01-02 00:57 ./usr/share/polkit-1/actions/org.researchbase.update.policy',
      'lrwxrwxrwx 0/0               0 2027-01-02 00:58 ./opt/ResearchBase/libfoo.so -> libfoo.so.1',
    ].join('\n');
    const few = { least: 6 };
    expect(unusableEntries(listing, few)).toEqual(['./opt/ResearchBase/ (drwx------)']);
    expect(unusableEntries(listing.replace('drwx------', 'drwxr-xr-x'), few)).toEqual([]);
    // What it cannot read is refused, not passed (R7-6d-05): too few entries, a line of another form, no program
    // folder, and an entry not owned by root.
    expect(unusableEntries(listing.replace('drwx------', 'drwxr-xr-x'))).toEqual(['the listing: only 6 entries read, at least 30 expected']);
    expect(unusableEntries(`${listing.replace('drwx------', 'drwxr-xr-x')}\n?rw-r--r-- 0/0 1 2027-01-02 00:57 ./x`, few)).toEqual([expect.stringMatching(/^a line of the listing that could not be read/)]);
    expect(unusableEntries(listing.replace('drwx------', 'drwxr-xr-x').replace('./opt/ResearchBase/\n', './opt/Other/\n'), few)).toEqual(['the listing: no ./opt/ResearchBase/']);
    expect(unusableEntries(listing.replace('drwx------', 'drwxr-xr-x').replace('-rwxr-xr-x 0/0       235674952', '-rwxr-xr-x 1000/1000 235674952'), few)).toEqual(['./opt/ResearchBase/researchbase (owned by 1000/1000, not root)']);
    // A file others cannot read, a program they cannot run, and anything they may change.
    expect(unusableEntries([
      '-rw------- 0/0 10 2027-01-02 00:57 ./opt/ResearchBase/resources/app.asar',
      '-rwxr--r-- 0/0 10 2027-01-02 00:57 ./opt/ResearchBase/researchbase',
      '-rw-rw-rw- 0/0 10 2027-01-02 00:57 ./usr/share/applications/researchbase.desktop',
      'drwxrwxr-x 0/0 0 2027-01-02 00:57 ./usr/share/doc/researchbase/',
      'drwxr-xr-x 0/0 0 2027-01-02 00:57 ./opt/ResearchBase/',
    ].join('\n'), { least: 5 })).toHaveLength(4);
  });

  it('names what Electron needs that the Depends field leaves out', () => {
    const builderDefault = 'libgtk-3-0, libnotify4, libnss3, libxss1, libxtst6, xdg-utils, libatspi2.0-0, libuuid1, libsecret-1-0';
    expect(missingDepends(builderDefault)).toEqual(expect.arrayContaining(['libgbm1', 'libasound2']));
    expect(missingDepends(DEB_DEPENDS.join(', '))).toEqual([]);
    expect(missingDepends(`${DEB_DEPENDS.join(', ').replace('libasound2', 'libasound2t64 | libasound2')}`)).toEqual([]);
    // libasound2 must carry its version: the bare name is also provided by an emulation on Ubuntu 24.04 (R7-6d-02).
    expect(missingDepends(DEB_DEPENDS.join(', ').replace('libasound2 (>= 1.0.17)', 'libasound2'))).toEqual(['libasound2']);
    expect(missingDepends(DEB_DEPENDS.join(', ').replace('libasound2 (>= 1.0.17)', 'libasound2 (>=1.0.17)'))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('opens a folder made private, keeping which files run', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-modes-'));
    try {
      const top = path.join(dir, 'ResearchBase-linux-x64');
      fs.mkdirSync(path.join(top, 'resources'), { recursive: true });
      fs.writeFileSync(path.join(top, 'researchbase'), 'x');
      fs.writeFileSync(path.join(top, 'resources', 'app.asar'), 'x');
      fs.chmodSync(path.join(top, 'researchbase'), 0o700);
      fs.chmodSync(path.join(top, 'resources', 'app.asar'), 0o600);
      fs.chmodSync(path.join(top, 'resources'), 0o777);
      fs.chmodSync(top, 0o700);
      expect(openModes(top)).toBe(4);
      const mode = (p: string) => fs.statSync(path.join(top, p)).mode & 0o7777;
      expect([mode(''), mode('resources'), mode('researchbase'), mode('resources/app.asar')]).toEqual([0o755, 0o755, 0o755, 0o644]);
      expect(openModes(top)).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
