// Makes what a person installs from release/release, the folder that `npm run package` made and the tests ran on
// (REQ-REL-01, docs/adr/0039-installer-and-licences.md). electron-builder wraps that folder as it is, so fuses and
// archive stay what was tested; afterwards each result is unpacked and compared with it, file by file.
//
//   Windows: an installer for one person, without administrator rights, and a .zip to unpack and start
//   Linux:   an AppImage and a .deb      macOS: a .dmg and a .zip       (each on its own system)
//
// Nothing is signed: a certificate is the owner's. Nothing is published. Writes release/installer/ with SHA256SUMS.txt.
import { build, Platform, Arch } from 'electron-builder';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { checkGuard } from './installerGuard.mjs';
import { DEB_DEPENDS, differences, digest, DMG_EXTRA, missingDepends, openModes, packagedFiles, unusableEntries } from './installerCompare.mjs';
import { commonJsCache } from './builderCache.mjs';

const root = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const here = { win32: 'windows', darwin: 'mac', linux: 'linux' }[process.platform];
// A rehearsal build (ADR 0064 §9.6, version 0.0.0-rehearsal, never published) is made from the test variant, which the
// rehearsal's driver can reach; every other version from the release variant only.
if (process.env.RB_INSTALLER_VARIANT && !(process.env.RB_INSTALLER_VARIANT === 'test' && pkg.version === '0.0.0-rehearsal')) {
  throw new Error('RB_INSTALLER_VARIANT=test is for the rehearsal build (0.0.0-rehearsal) only.');
}
const variant = process.env.RB_INSTALLER_VARIANT === 'test' ? 'test' : 'release';
const packed = path.join(root, 'release', variant, `ResearchBase-${process.platform}-${process.arch}`);
if (!fs.existsSync(packed)) throw new Error(`${path.relative(root, packed)} is missing: run npm run package first`);
const out = path.join(root, 'release', 'installer');
fs.rmSync(out, { recursive: true, force: true, maxRetries: 5 });

// The tool's own downloads (NSIS, 7-Zip) stay in this folder, which Git ignores, unless the caller names another.
process.env.ELECTRON_BUILDER_CACHE ??= path.join(root, 'build', 'electron-builder');
// Its tools are CommonJS scripts; this folder lies under a "type": "module" package (see builderCache.mjs).
commonJsCache(process.env.ELECTRON_BUILDER_CACHE);
process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
const project = path.join(root, 'build', 'installer');
fs.mkdirSync(project, { recursive: true });
// A Linux package must name the project's home page. Where ResearchBase is published is the owner's choice (K-100):
// until RB_HOMEPAGE names it, the address is one under .invalid, a name reserved never to exist (RFC 2606).
const homepage = process.env.RB_HOMEPAGE || 'https://researchbase.invalid/';
if (!process.env.RB_HOMEPAGE && process.platform === 'linux') console.warn(`warning: RB_HOMEPAGE is not set; the .deb names ${homepage} as its home page (K-100)`);
// `desktopName` is what electron-builder names the menu entry's StartupWMClass after: without it, `ResearchBase`, which
// is not the window's class, `researchbase` (the desktopName electron/package.mjs gives the application; ADR 0065 H2,
// evidence RUN7_LINUX_BASELINE.md).
fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({
  name: 'researchbase', productName: 'ResearchBase', version: pkg.version, description: 'Collect papers, read them critically and link what you learn', author: 'The ResearchBase Authors', license: 'Apache-2.0', private: true, homepage,
  desktopName: 'researchbase.desktop',
}));

// An installed program is everyone's to read and run: the packaged folder's top was 0700, as the temporary folder
// @electron/packager made it in, and the .debs of rc.6 and of rc.7's first build installed /opt/ResearchBase so, which
// only root could start (release run 53263079474).
if (process.platform === 'linux') console.log(`packaged folder opened for reading and running: ${openModes(packed)} entries changed`);

// Read before the tool runs: it may add to the folder it is given. On macOS, the bundle's files only (review R5-6-01).
const wanted = packagedFiles(packed);

const icon = (name) => path.join(root, 'electron', 'icon', name);
await build({
  targets: Platform.current().createTarget(undefined, process.arch === 'arm64' ? Arch.arm64 : Arch.x64),
  projectDir: project,
  prepackaged: process.platform === 'darwin' ? path.join(packed, 'ResearchBase.app') : packed,
  publish: 'never',
  config: {
    appId: 'org.researchbase.desktop', productName: 'ResearchBase', copyright: 'Copyright 2026 The ResearchBase Authors', publish: null,
    electronVersion: pkg.devDependencies.electron, npmRebuild: false, directories: { output: out },
    artifactName: `ResearchBase-\${version}-${here}-\${arch}.\${ext}`,
    win: { target: ['nsis', 'zip'], icon: icon('icon.ico'), signAndEditExecutable: false },
    // For one person, where no library can lie: see installer.nsh. Uninstalling never touches the library.
    nsis: {
      oneClick: false, perMachine: false, allowElevation: false, allowToChangeInstallationDirectory: false, deleteAppDataOnUninstall: false,
      differentialPackage: false, packElevateHelper: false, include: path.join(root, 'electron', 'installer.nsh'), artifactName: 'ResearchBase-${version}-windows-${arch}-setup.${ext}',
    },
    // Linux (ADR 0065 §6): every icon size, since older menus look in hicolor's listed sizes only (up to 512); the menu
    // entry's class said outright; the package's own install and remove scripts in place of electron-builder's (a plain
    // /usr/bin link, the sandbox helper always made ready, nothing optional able to fail the install), and the polkit
    // action that lets the update helper ask for the administrator's password (ADR 0064 §9.8).
    linux: {
      target: ['AppImage', 'deb'], icon: path.join(root, 'electron', 'icon', 'linux'), category: 'Science', synopsis: 'Collect papers, read them critically and link what you learn', syncDesktopName: true, maintainer: 'The ResearchBase Authors', executableName: 'researchbase',
      // `category` writes the entry's Categories (Science, a main category of the freedesktop menu specification).
      desktop: { entry: { StartupWMClass: 'researchbase' } },
    },
    // electron-builder writes `--no-sandbox` into the AppImage's own menu entry unless arguments are given (found in M5's
    // first Linux build). None are: the entry starts it like any program. Its AppRun still adds the flag where an ordinary
    // user may not make user namespaces (Ubuntu 24.04's restriction), since an AppImage cannot carry the set-uid helper:
    // ADR 0065 §6.3's stated limit, which the container check reports.
    appImage: { executableArgs: [] },
    deb: {
      afterInstall: path.join(root, 'electron', 'linux', 'after-install.sh'), afterRemove: path.join(root, 'electron', 'linux', 'after-remove.sh'),
      fpm: [`${path.join(root, 'electron', 'linux', 'org.researchbase.update.policy')}=/usr/share/polkit-1/actions/org.researchbase.update.policy`],
      // The updater asks for the password through pkexec (ADR 0065 §7.4); 20.04 has it in policykit-1. Recommended, not
      // required: without it the window says so and the person installs by hand.
      recommends: ['pkexec | policykit-1'],
      // electron-builder's list, and the libraries Electron's program needs that it does not bring (libgbm1, libasound2…).
      depends: DEB_DEPENDS,
    },
    mac: { target: ['dmg', 'zip'], icon: icon('icon.png'), category: 'public.app-category.education', identity: null },
  },
});

const results = fs.readdirSync(out).filter((f) => /\.(exe|zip|AppImage|deb|dmg)$/.test(f)).sort();
/**
 * Compares what a result unpacks to with the packaged folder: every packaged file is there, byte for byte, under
 * `prefix`; nothing else is there except what the format itself adds (`extra`, e.g. a .deb's menu entry).
 */
/**
 * The format's own files, named so that each run records them (review R5-6b-01): in full when there are at most twelve,
 * otherwise by their first three folders. (electron-builder's .deb step itself adds `resources/apparmor-profile` to the
 * packaged folder, so a second run on the same folder counts it among the application's files.)
 */
function formatFiles(got, prefix) {
  const own = got.filter((f) => !(f.startsWith(prefix) && wanted.has(f.slice(prefix.length)))).map((f) => f.split(path.sep).join('/'));
  const names = own.length <= 12 ? own : [...new Set(own.map((f) => { const p = f.split('/'); return p.length > 3 ? `${p.slice(0, 3).join('/')}/…` : f; }))];
  return names.sort().slice(0, 12).join(', ') + (names.length > 12 ? ', …' : '');
}
function compareWith(name, to, prefix, extra = () => false) {
  const { got, wrong, more } = differences(wanted, to, prefix, extra);
  if (wrong.length || more.length) throw new Error(`${name} is not what was tested: ${[...wrong, ...more].slice(0, 8).join(', ')}`);
  console.log(`${name}: ${(fs.statSync(path.join(out, name)).size / 1048576).toFixed(1)} MB, its ${wanted.size} files of the application are those that were packaged${got.length > wanted.size ? `, with ${got.length - wanted.size} of its format: ${formatFiles(got, prefix)}` : ''}`);
}
/**
 * The menu entry and its icons as a Linux package carries them (ADR 0065 §6, H2): the window's class, the command, and
 * the icon in every size hicolor lists, and never `--no-sandbox`. `entry` is the entry's path inside what was unpacked;
 * `exec` what its command must be (the program, or the AppImage's own AppRun).
 */
function checkLinuxMenu(name, dir, entry = 'usr/share/applications/researchbase.desktop', exec = /^\/opt\/ResearchBase\/researchbase( %U)?$/) {
  const text = fs.readFileSync(path.join(dir, entry), 'utf8');
  const field = (k) => text.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1];
  const wrong = [];
  if (field('StartupWMClass') !== 'researchbase') wrong.push(`StartupWMClass=${field('StartupWMClass')}`);
  if (field('Icon') !== 'researchbase') wrong.push(`Icon=${field('Icon')}`);
  if (!exec.test(field('Exec') ?? '') || /--no-sandbox/.test(text)) wrong.push(`Exec=${field('Exec')}`);
  if (!/(^|;)Science;/.test(field('Categories') ?? '')) wrong.push(`Categories=${field('Categories')}`);
  const icons = path.join(dir, 'usr', 'share', 'icons', 'hicolor');
  for (const n of [16, 24, 32, 48, 64, 128, 256, 512]) if (!fs.existsSync(path.join(icons, `${n}x${n}`, 'apps', 'researchbase.png'))) wrong.push(`no ${n}x${n} icon`);
  if (wrong.length) throw new Error(`${name}: its menu entry or icons are not right: ${wrong.join(', ')}`);
  console.log(`${name}: menu entry StartupWMClass=researchbase, Exec=${field('Exec')}, icons 16 to 512`);
}
const scratch = path.join(root, 'build', 'unpacked');
if (process.platform === 'linux') {
  for (const name of results) {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
    fs.mkdirSync(scratch, { recursive: true });
    if (name.endsWith('.AppImage')) {
      // The AppImage unpacks itself without FUSE or root; the application lies at the top of what it unpacks.
      fs.chmodSync(path.join(out, name), 0o755);
      execFileSync(path.join(out, name), ['--appimage-extract'], { cwd: scratch, stdio: 'ignore' });
      compareWith(name, path.join(scratch, 'squashfs-root'), '', (f) => /^(AppRun|\.DirIcon|researchbase\.desktop|researchbase\.png|usr\/share\/icons\/.+|usr\/lib\/.+)$/.test(f));
      checkLinuxMenu(name, path.join(scratch, 'squashfs-root'), 'researchbase.desktop', /^AppRun( %U)?$/);
    } else if (name.endsWith('.deb')) {
      // dpkg-deb unpacks without installing: the application goes to /opt/ResearchBase, a menu entry and icons beside.
      execFileSync('dpkg-deb', ['-x', path.join(out, name), scratch]);
      // Besides the menu entry and icons, the profile that lets Chromium's sandbox start under AppArmor (Ubuntu 24.04 and later).
      compareWith(name, scratch, path.join('opt', 'ResearchBase') + path.sep, (f) => /^(usr\/share\/(applications\/researchbase\.desktop|icons\/.+|doc\/researchbase\/.+|polkit-1\/actions\/org\.researchbase\.update\.policy)|opt\/ResearchBase\/resources\/apparmor-profile)$/.test(f));
      checkLinuxMenu(name, scratch);
      const control = path.join(scratch, 'DEBIAN');
      execFileSync('dpkg-deb', ['-e', path.join(out, name), control]);
      const fields = fs.readFileSync(path.join(control, 'control'), 'utf8');
      const postinst = fs.existsSync(path.join(control, 'postinst')) ? fs.readFileSync(path.join(control, 'postinst'), 'utf8') : '';
      if (!/^Package: researchbase$/m.test(fields)) throw new Error(`${name}: its package is not named researchbase`);
      const missing = missingDepends(/^Depends: (.*)$/m.exec(fields)?.[1]);
      if (missing.length) throw new Error(`${name}: it does not depend on ${missing.join(', ')}, which the program needs`);
      // Every folder and file usable by an ordinary user, as dpkg will install them.
      const unusable = unusableEntries(execFileSync('dpkg-deb', ['-c', path.join(out, name)], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }));
      if (unusable.length) throw new Error(`${name}: an ordinary user could not use ${unusable.length} of its entries: ${unusable.slice(0, 5).join(', ')}`);
      console.log(`${name}: every entry usable by an ordinary user; depends on ${DEB_DEPENDS.length} packages`);
      // The licence the repository states, not "unknown" (review R5-6-04).
      const docs = path.join(scratch, 'usr', 'share', 'doc', 'researchbase');
      const stated = [fields, ...(fs.existsSync(docs) ? fs.readdirSync(docs).filter((f) => !f.endsWith('.gz')).map((f) => fs.readFileSync(path.join(docs, f), 'utf8')) : [])].join('\n');
      const licence = stated.match(/^License: .*$/m)?.[0] ?? (/Apache-2\.0/.test(stated) ? 'Apache-2.0 in its documentation' : null);
      if (!licence || !/Apache-2\.0/.test(licence)) throw new Error(`${name}: the package does not declare the Apache License 2.0 (${licence ?? 'no licence stated'})`);
      console.log(`${name}: ${licence}`);
      // Chromium's sandbox helper needs its setuid bit, which the package sets when it is installed.
      if (!/chrome-sandbox/.test(postinst)) throw new Error(`${name}: the package does not set up Chromium's sandbox helper`);
      // Its own scripts (ADR 0065 §6.4): a plain link, not update-alternatives; and a removal that keeps the link during
      // an upgrade. electron-builder's template placeholders must all have been filled.
      const postrm = fs.existsSync(path.join(control, 'postrm')) ? fs.readFileSync(path.join(control, 'postrm'), 'utf8') : '';
      if (!/ln -sfn "\$app\/\$exe" "\/usr\/bin\/\$exe"/.test(postinst) || !/upgrade\|failed-upgrade\|abort-upgrade\) exit 0/.test(postrm)) throw new Error(`${name}: the install and remove scripts are not ResearchBase's own`);
      if (/\$\{[A-Za-z]+\}/.test(postinst + postrm) || !postinst.includes("app='/opt/ResearchBase'") || !postinst.includes("exe='researchbase'")) throw new Error(`${name}: a name in the install scripts was not filled in`);
      const helper = path.join(scratch, 'opt', 'ResearchBase', 'resources', 'update-helper');
      if (!fs.existsSync(helper) || (fs.statSync(helper).mode & 0o777) !== 0o755) throw new Error(`${name}: the update helper is missing or not executable`);
      if (!fs.existsSync(path.join(scratch, 'usr', 'share', 'polkit-1', 'actions', 'org.researchbase.update.policy'))) throw new Error(`${name}: the update helper's polkit action is missing`);
      if (!/apparmor/.test(postinst)) throw new Error(`${name}: the package does not install its AppArmor profile`);
      // The profile allows user namespaces to this one root-owned program and nothing else (D-149, review R5-6j-09): a
      // wider template in a later electron-builder stops the build here. `#include` is an include to AppArmor, not a
      // comment, so it is compared too (review R5-6k-04).
      const profile = fs.readFileSync(path.join(scratch, 'opt', 'ResearchBase', 'resources', 'apparmor-profile'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && (!l.startsWith('#') || l.startsWith('#include')));
      const expected = ['abi <abi/4.0>,', 'include <tunables/global>', 'profile "researchbase" "/opt/ResearchBase/researchbase" flags=(unconfined) {', 'userns,', 'include if exists <local/researchbase>', '}'];
      if (JSON.stringify(profile) !== JSON.stringify(expected)) throw new Error(`${name}: its AppArmor profile is not the one reviewed: ${JSON.stringify(profile)}`);
      if (!/^Recommends: .*pkexec \| policykit-1/m.test(fields)) throw new Error(`${name}: it does not recommend pkexec, through which the updater asks for the password`);
      console.log(`${name}: ${fields.match(/^Depends: .*$/m)?.[0] ?? 'Depends: none'}`);
      console.log(`${name}: ${fields.match(/^Recommends: .*$/m)?.[0]}`);
    }
  }
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
/**
 * A macOS application as a person would get it: its seal intact, so that Apple silicon does not call it damaged (review
 * R5-6-09), and the licence texts the notices name inside it (review R5-6-03).
 */
function checkMacApp(name, app) {
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  const resources = path.join(app, 'Contents', 'Resources');
  const missing = ['LICENSE', 'LICENSES.chromium.html', 'THIRD_PARTY_NOTICES.txt', 'LICENSE.ResearchBase.txt', 'NOTICE.ResearchBase.txt'].filter((f) => !fs.existsSync(path.join(resources, f)));
  if (missing.length) throw new Error(`${name}: ${missing.join(', ')} not in ResearchBase.app/Contents/Resources`);
  console.log(`${name}: the signature holds (ad hoc, not a Developer ID), and the licence texts are inside the application`);
}
if (process.platform === 'darwin') {
  checkMacApp('the packaged application', path.join(packed, 'ResearchBase.app'));
  for (const name of results) {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
    fs.mkdirSync(scratch, { recursive: true });
    if (name.endsWith('.zip')) {
      execFileSync('ditto', ['-x', '-k', path.join(out, name), scratch]);
      compareWith(name, scratch, `ResearchBase.app${path.sep}`);
      checkMacApp(name, path.join(scratch, 'ResearchBase.app'));
    } else if (name.endsWith('.dmg')) {
      const mount = path.join(scratch, 'mounted');
      fs.mkdirSync(mount);
      execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount, path.join(out, name)], { stdio: 'ignore' });
      try {
        compareWith(name, mount, `ResearchBase.app${path.sep}`, DMG_EXTRA);
        checkMacApp(name, path.join(mount, 'ResearchBase.app'));
      } finally {
        execFileSync('hdiutil', ['detach', mount, '-quiet']);
      }
    }
  }
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
if (process.platform === 'win32') {
  const find = (name) => fs.readdirSync(process.env.ELECTRON_BUILDER_CACHE, { recursive: true }).map(String).find((f) => path.basename(f) === name);
  const tool = find('7za.exe');
  if (!tool) throw new Error('7za.exe is not in the cache, so the installer cannot be compared with what was tested');
  const makensis = find('makensis.exe');
  if (!makensis) throw new Error('makensis.exe is not in the cache, so the rules of the installer cannot be tried');
  const held = checkGuard(path.join(process.env.ELECTRON_BUILDER_CACHE, makensis), path.join(root, 'electron', 'installer.nsh'), path.join(root, 'build', 'guard'));
  console.log(`the installer's rules about folders hold in ${held} cases`);
  for (const name of results) {
    const to = path.join(root, 'build', 'unpacked');
    fs.rmSync(to, { recursive: true, force: true, maxRetries: 5 });
    execFileSync(path.join(process.env.ELECTRON_BUILDER_CACHE, tool), ['x', '-y', `-o${to}`, path.join(out, name)], { stdio: 'ignore' });
    const { got, wrong, more } = differences(wanted, to);
    if (wrong.length || more.length) throw new Error(`${name} is not what was tested: ${[...wrong, ...more].slice(0, 8).join(', ')}`);
    console.log(`${name}: ${(fs.statSync(path.join(out, name)).size / 1048576).toFixed(1)} MB, its ${got.length} files are those that were packaged`);
    fs.rmSync(to, { recursive: true, force: true, maxRetries: 5 });
  }
}
fs.writeFileSync(path.join(out, 'SHA256SUMS.txt'), results.map((f) => `${digest(path.join(out, f))}  ${f}\n`).join(''));
for (const f of fs.readdirSync(out)) if (!results.includes(f) && f !== 'SHA256SUMS.txt') fs.rmSync(path.join(out, f), { recursive: true, force: true });
