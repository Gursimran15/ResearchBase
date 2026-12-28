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
