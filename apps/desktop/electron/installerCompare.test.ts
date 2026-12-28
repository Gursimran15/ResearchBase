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
