// What a package must hold, and how what it unpacks to is compared with it (installer.mjs; review R5-6-01). Apart from
// installer.mjs so that the comparison is tested on every system, without a Mac, a .deb or an installer.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Every regular file below `dir`, by its path relative to it, sorted. A symbolic link is neither listed nor followed:
 * Node's recursive listing follows links to folders, and the .dmg's link to /Applications led the comparison into the
 * runner's own applications until a name was too long (release run 52303950286, 2026-12-28). The two sides of a
 * comparison are listed alike, so the links inside a macOS bundle (its frameworks' `Versions/Current`) drop out of
 * both; `codesign --verify --deep --strict` checks the bundle with its links (installer.mjs, checkMacApp).
 */
export function filesOf(dir) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) out.push(r);
    }
  };
  walk('');
  return out.sort();
}

export const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * The files a package of this system must hold, each with its digest, from the folder `npm run package` made. On macOS
 * that is the application bundle alone, keyed below it: only `ResearchBase.app` goes into the .dmg and the .zip, so
 * files packaging leaves beside it are not part of what is installed (the licences are copied into the bundle).
 */
export function packagedFiles(packed, platform = process.platform) {
  const base = platform === 'darwin' ? path.join(packed, 'ResearchBase.app') : packed;
  return new Map(filesOf(base).map((f) => [f, digest(path.join(base, f))]));
}

/**
 * Compares what a result unpacked to (`to`) with `wanted`: every wanted file is there under `prefix`, byte for byte
 * (`wrong` lists those missing or different), and nothing else is there (`more`) except what the format itself adds,
 * which `extra` recognises by its path with forward slashes.
 */
export function differences(wanted, to, prefix = '', extra = () => false) {
  const got = filesOf(to);
  const inside = new Set(got.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length)));
  const wrong = [...wanted].filter(([f, sum]) => !inside.has(f) || digest(path.join(to, prefix, f)) !== sum).map(([f]) => f);
  const more = got.filter((f) => !(f.startsWith(prefix) && wanted.has(f.slice(prefix.length))) && !extra(f.split(path.sep).join('/')));
  return { got, wrong, more };
}

/** What a macOS .dmg adds beside the application: the link to Applications and the window's own files. */
// The window's background: a folder in older electron-builder layouts, a file `.background.<ext>` at the volume's root
// where dmg-builder 26 hands the image to the vendored dmgbuild (review R5-6b-01).
export const DMG_EXTRA = (f) => /^(Applications|\.background(?:\.[A-Za-z0-9]+|\/.+)|\.DS_Store|\.VolumeIcon\.icns|\.fseventsd\/.+)$/.test(f);

/**
 * What the .deb depends on: electron-builder's own list, and the libraries Electron's program names that this list
 * does not bring (`readelf -d` of 1.0.0-rc.7's program: libgbm.so.1, libasound.so.2 and others). Without libgbm1 and
 * libasound2 the program does not load on a system that lacks them (release run 53263079474: the 22.04 and 24.04
 * containers). Ubuntu 24.04's renamed packages (libasound2t64 and the like) provide the old names. libasound2 carries a
 * version, as Chrome's and VS Code's packages write it: on 24.04 the name is also provided, without a version, by an OSS
 * emulation (liboss4-salsa-asound2), which only the real library's versioned name excludes (review R7-6d-02).
 */
export const DEB_DEPENDS = [
  'libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0',
  'libgbm1', 'libasound2 (>= 1.0.17)', 'libdrm2', 'libxkbcommon0', 'libcups2', 'libdbus-1-3', 'libexpat1', 'libudev1', 'libnspr4',
  'libatk1.0-0', 'libatk-bridge2.0-0', 'libxcomposite1', 'libxdamage1', 'libxfixes3', 'libxrandr2', 'libpango-1.0-0', 'libcairo2',
];

/** The names of DEB_DEPENDS a .deb's Depends field leaves out; one with a version must carry that version. */
export function missingDepends(field) {
  const squeeze = (s) => s.replace(/\s+/g, '');
  const alternatives = String(field ?? '').split(',').flatMap((d) => d.split('|')).map((d) => d.trim()).filter(Boolean);
  const named = new Set(alternatives.map((d) => d.split(/\s|\(/)[0]));
  const exact = new Set(alternatives.map(squeeze));
  const name = (d) => d.split(/\s|\(/)[0];
  return DEB_DEPENDS.filter((d) => (d.includes('(') ? !exact.has(squeeze(d)) : !named.has(d))).map(name);
}

/**
 * Entries of a package listing (`dpkg-deb -c`, the lines of `tar -tv`) that an ordinary user could not use: a folder
 * that is not drwxr-xr-x, a file others cannot read, a program others cannot run, or anything others may change. The
 * .debs of 1.0.0-rc.6 and of rc.7's first build held `drwx------ ./opt/ResearchBase/`, so only root could start the
 * program (release run 53263079474). A set-uid bit is not expected in the listing: the install script sets it. Every
 * entry must belong to root; and a listing it cannot read is refused, not passed: fewer than `least` entries read, a line
 * of another form, or no ./opt/ResearchBase/ (review R7-6d-05).
 */
export function unusableEntries(listing, { least = 30 } = {}) {
  const bad = [];
  let read = 0;
  let program = false;
  for (const line of String(listing).split('\n')) {
    if (!line.trim()) continue;
    const m = /^([dlhcbp-])([r-][w-][xsS-])([r-][w-][xsS-])([r-][w-][xtT-])\s+(\S+)\s+\d+\s+\S+\s+\S+\s+(.+?)(?: -> .*)?$/.exec(line.trim());
    if (!m) { bad.push(`a line of the listing that could not be read: ${line.trim().slice(0, 120)}`); continue; }
    const [, kind, user, group, other, owner, name] = m;
    read += 1;
    if (name === './opt/ResearchBase/') program = true;
    if (owner !== '0/0' && owner !== 'root/root') bad.push(`${name} (owned by ${owner}, not root)`);
    if (kind === 'l') continue;
    if (kind === 'd') { if (`${user}${group}${other}` !== 'rwxr-xr-x') bad.push(`${name} (${kind}${user}${group}${other})`); continue; }
    const runs = user[2] === 'x';
    if (other[0] !== 'r' || group[0] !== 'r' || other[1] === 'w' || group[1] === 'w' || (runs && (other[2] !== 'x' || group[2] !== 'x'))) bad.push(`${name} (${kind}${user}${group}${other})`);
  }
  if (read < least) bad.push(`the listing: only ${read} entries read, at least ${least} expected`);
  if (!program) bad.push('the listing: no ./opt/ResearchBase/');
  return bad;
}

/**
 * Opens a packaged folder to everyone for reading and running, as an installed program must be: folders 0755, files
 * 0644, or 0755 where their owner may run them; nothing writable by others. @electron/packager leaves its output's top
 * folder as private as the temporary folder it was made in (0700), and electron-builder keeps that mode in the .deb.
 * For Linux, before electron-builder runs; returns how many entries it changed.
 */
export function openModes(dir) {
  let changed = 0;
  const set = (p, mode) => { if ((fs.statSync(p).mode & 0o7777) !== mode) { fs.chmodSync(p, mode); changed += 1; } };
  const walk = (d) => {
    set(d, 0o755);
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) set(p, (fs.statSync(p).mode & 0o100) ? 0o755 : 0o644);
    }
  };
  walk(dir);
  return changed;
}
