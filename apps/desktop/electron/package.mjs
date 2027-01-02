// Packages the desktop application twice (ADR 0008): "release" with every D-49 fuse, and "test", identical except
// that EnableNodeCliInspectArguments stays on because Playwright's Electron driver attaches through the inspector.
// Needs `npm run build` and `npm run build:electron` first. Writes release/<variant>/ and release/sizes.json.
import { packager } from '@electron/packager';
import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses';
import { noticesOf, read } from '../../../tools/notices.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const stage = path.join(root, 'build', 'app');
const variants = process.argv.slice(2).length ? process.argv.slice(2) : ['release', 'test'];

const fuses = (inspect) => ({
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: inspect,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
});

function copyDir(from, to, skip = () => false) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, e.name);
    if (skip(s)) continue;
    if (e.isDirectory()) copyDir(s, path.join(to, e.name), skip);
    else fs.copyFileSync(s, path.join(to, e.name));
  }
}

function size(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    n += e.isDirectory() ? size(p) : fs.statSync(p).size;
  }
  return n;
}

const serverDist = path.resolve(root, '..', '..', 'packages', 'server', 'dist');
for (const need of ['../../packages/server/dist/server.mjs', '../../packages/server/dist/trial.mjs', '../../packages/server/dist/worker.mjs', '../../packages/server/dist/cloudflare/deploy.mjs']) {
  if (!fs.existsSync(path.join(root, need))) throw new Error(`${need} is missing: run npm run build -w @researchbase/server first`);
}
for (const need of ['dist/index.html', 'dist-electron/main.cjs', 'dist-electron/preload.cjs', 'dist-electron/core.cjs', 'dist-electron/extractor.cjs', 'dist-electron/pdfjs/cmaps', 'dist-electron/researchbase.mcpb']) {
  if (!fs.existsSync(path.join(root, need))) throw new Error(`${need} is missing: run npm run build and npm run build:electron first`);
}

// The texts that go with the package are those of the very builds that go into it (review M46-B01).
const texts = noticesOf(path.resolve(root, '..', '..')).desktop();
// Those shown under Settings were built into the interface, and may be older than the file they were made from (review M47-01).
const shown = fs.readdirSync(path.join(root, 'dist', 'assets')).filter((f) => /^thirdParty-.*\.js$/.test(f));
const built = shown.length === 1 ? (await import(pathToFileURL(path.join(root, 'dist', 'assets', shown[0])).href)).default : null;
if (read(path.join(root, 'src', 'ui', 'thirdParty.txt')) !== texts || built !== texts) throw new Error('The licence texts are not those of this build: run node tools/notices.mjs in the top folder, then npm run build, then this again');

// Stage only what ships: the four bundles, PDF.js's resources and the production interface, without source maps.
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
for (const f of ['main.cjs', 'preload.cjs', 'core.cjs', 'extractor.cjs']) fs.copyFileSync(path.join(root, 'dist-electron', f), path.join(stage, f));
copyDir(path.join(root, 'dist-electron', 'pdfjs'), path.join(stage, 'pdfjs'));
copyDir(path.join(root, 'dist'), path.join(stage, 'ui'), (p) => p.endsWith('.map'));
// The project's own registration at Microsoft, when the person who makes the package has one (U-30): an identifier
// is public, not a secret. Without it, OneDrive asks for a registration of the person's own.
const msApp = (process.env.RB_MICROSOFT_APP_ID ?? '').trim();
if (msApp) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(msApp)) throw new Error('RB_MICROSOFT_APP_ID is not an application identifier of Microsoft (a GUID).');
  fs.writeFileSync(path.join(stage, 'microsoft-app.json'), JSON.stringify({ clientId: msApp, tenant: (process.env.RB_MICROSOFT_APP_TENANT ?? '').trim() || 'common' }));
  console.log(`OneDrive: the registration ${msApp} is built in`);
}
// The rehearsal of an update on an installed package (ADR 0064 §9.6): a package of a lower version, never published,
// that takes its updates from a stand-in on this computer, signed with a key made for the run. Its version is
// 0.0.0-rehearsal, below every release and a prerelease, in a form Windows takes as a file's version (at most four
// parts). Only that version carries it, and it must; the release run never uploads it, and neither a release's record
// nor its draft takes a file of another version than the tag's.
const rehearsalKey = (process.env.RB_REHEARSAL_KEY ?? '').trim();
const rehearsalPort = Number(process.env.RB_REHEARSAL_PORT);
const REHEARSAL_VERSION = '0.0.0-rehearsal';
if (rehearsalKey || pkg.version.includes('rehearsal')) {
  if (pkg.version !== REHEARSAL_VERSION) throw new Error(`A rehearsal build has the version ${REHEARSAL_VERSION} and RB_REHEARSAL_KEY; this is ${pkg.version}${rehearsalKey ? ' with' : ' without'} a key.`);
  if (!/^[A-Za-z0-9+/]{43}=$/.test(rehearsalKey)) throw new Error('A rehearsal build needs RB_REHEARSAL_KEY, the base64 of an Ed25519 public key.');
  if (!Number.isInteger(rehearsalPort) || rehearsalPort <= 1024 || rehearsalPort >= 65536) throw new Error('A rehearsal build needs RB_REHEARSAL_PORT, the port of the stand-in on this computer.');
  fs.writeFileSync(path.join(stage, 'rehearsal.json'), JSON.stringify({ publicKey: rehearsalKey, port: rehearsalPort }));
  console.log(`REHEARSAL build ${pkg.version}: updates from 127.0.0.1:${rehearsalPort} only, with a test key. Never publish it.`);
}
fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({
  name: 'researchbase', productName: 'ResearchBase', desktopName: 'researchbase.desktop', version: pkg.version, description: 'ResearchBase: local-first research knowledge platform', main: 'main.cjs', private: true,
}, null, 2));

// macOS takes its icon as .icns, made here from the PNG with the system's own tools (review R5-6-13); elsewhere the
// .ico and .png are in the repository.
const iconBase = path.join(root, 'electron', 'icon', 'icon');
if (process.platform === 'darwin') {
  const set = path.join(root, 'build', 'icon.iconset');
  fs.rmSync(set, { recursive: true, force: true });
  fs.mkdirSync(set, { recursive: true });
  for (const n of [16, 32, 128, 256, 512]) {
    execFileSync('sips', ['-z', String(n), String(n), `${iconBase}.png`, '--out', path.join(set, `icon_${n}x${n}.png`)], { stdio: 'ignore' });
    execFileSync('sips', ['-z', String(2 * n), String(2 * n), `${iconBase}.png`, '--out', path.join(set, `icon_${n}x${n}@2x.png`)], { stdio: 'ignore' });
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(root, 'build', 'icon.icns')]);
}
const repository = path.resolve(root, '..', '..');
const authors = 'Copyright 2026 The ResearchBase Authors';

const sizes = {};
for (const variant of variants) {
  const out = path.join(root, 'release', variant);
  fs.rmSync(out, { recursive: true, force: true, maxRetries: 5 });
  const [dir] = await packager({
    dir: stage, out, overwrite: true, asar: true, prune: false, name: 'ResearchBase', executableName: process.platform === 'linux' ? 'researchbase' : 'ResearchBase',
    icon: process.platform === 'darwin' ? path.join(root, 'build', 'icon.icns') : iconBase,
    appVersion: pkg.version, appCopyright: authors,
    win32metadata: { CompanyName: 'The ResearchBase Authors', ProductName: 'ResearchBase', FileDescription: 'ResearchBase' },
  });
  fs.copyFileSync(path.join(root, 'src', 'ui', 'thirdParty.txt'), path.join(dir, 'THIRD_PARTY_NOTICES.txt'));
  // ResearchBase's own licence and notice, in every package (review R5-6-13). On macOS only the bundle is installed, so
  // the notices and Electron's licences beside it are copied into it as well, before its signature is renewed (R5-6-03).
  const resources = path.join(dir, process.platform === 'darwin' ? 'ResearchBase.app/Contents/Resources' : 'resources');
  fs.copyFileSync(path.join(repository, 'LICENSE'), path.join(resources, 'LICENSE.ResearchBase.txt'));
  fs.copyFileSync(path.join(repository, 'NOTICE'), path.join(resources, 'NOTICE.ResearchBase.txt'));
  if (process.platform === 'darwin') for (const f of ['LICENSE', 'LICENSES.chromium.html', 'THIRD_PARTY_NOTICES.txt']) fs.copyFileSync(path.join(dir, f), path.join(resources, f));
  // Linux (ADR 0065 §6): the `.deb`'s update helper, which pkexec runs as root (ADR 0064 §9.8), made executable here so
  // that the file the tests ran is the file installed; and the icons in every size, which an AppImage copies into the
  // menu's theme when the person adds it to the menu (electron/linuxMenu.ts).
  if (process.platform === 'linux') {
    fs.copyFileSync(path.join(root, 'electron', 'linux', 'update-helper'), path.join(resources, 'update-helper'));
    fs.chmodSync(path.join(resources, 'update-helper'), 0o755);
    fs.cpSync(path.join(root, 'electron', 'icon', 'linux'), path.join(resources, 'icons'), { recursive: true });
  }
  // The group server, to run one or try one on this computer (step 9 of the Run 3 plan), with its own notices.
  const serverOut = path.join(dir, process.platform === 'darwin' ? 'ResearchBase.app/Contents/Resources' : 'resources', 'server');
  fs.mkdirSync(serverOut, { recursive: true });
  for (const f of ['server.mjs', 'trial.mjs', 'THIRD_PARTY_NOTICES.txt']) fs.copyFileSync(path.join(serverDist, f), path.join(serverOut, f));
  // What the administrator's wizard writes into a folder for Cloudflare (ADR 0052 §4): the worker and the constant files.
  fs.copyFileSync(path.join(serverDist, 'worker.mjs'), path.join(serverOut, 'worker.mjs'));
  fs.cpSync(path.join(serverDist, 'cloudflare'), path.join(serverOut, 'cloudflare'), { recursive: true });
  // The desktop extension for an AI application on this computer, outside the archive (ADR 0051 §6, review R4-M7-03).
  fs.copyFileSync(path.join(root, 'dist-electron', 'researchbase.mcpb'), path.join(path.dirname(serverOut), 'researchbase.mcpb'));
  // Keep only the English locale of Chromium; the interface is English (E0 measured the saving).
  const locales = path.join(dir, process.platform === 'darwin' ? 'ResearchBase.app/Contents/Frameworks/Electron Framework.framework/Resources' : 'locales');
  if (process.platform !== 'darwin' && fs.existsSync(locales)) for (const f of fs.readdirSync(locales)) if (!/^en-US\.pak$/.test(f)) fs.rmSync(path.join(locales, f));
  const exe = process.platform === 'win32' ? 'ResearchBase.exe' : process.platform === 'darwin' ? 'ResearchBase.app' : 'researchbase';
  // Changing fuses invalidates a macOS signature; arm64 Macs refuse to start an unsigned binary, so the ad-hoc
  // signature is renewed (review M1-15). A Developer ID signature replaces it at release.
  await flipFuses(path.join(dir, exe), { ...fuses(variant === 'test'), resetAdHocDarwinSignature: process.platform === 'darwin' });
  sizes[variant] = { dir: path.relative(root, dir), bytes: size(dir) };
  console.log(`${variant}: ${path.relative(root, path.join(dir, exe))} (${(sizes[variant].bytes / 1048576).toFixed(1)} MB unpacked)`);
}
fs.writeFileSync(path.join(root, 'release', 'sizes.json'), JSON.stringify(sizes, null, 2));
