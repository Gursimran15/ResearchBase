// What the application and the group server contain of others, and under which licences (REQ-REL-02, TC-PKG-02).
// It reads the source maps of the builds, so it names what is really bundled, not what is declared.
//
//   node tools/notices.mjs            writes apps/desktop/src/ui/thirdParty.txt and docs/DEPENDENCIES.md
//   node tools/notices.mjs --check    fails when either is not what the builds and the lock file give
//   node tools/notices.mjs --server   writes packages/server/dist/THIRD_PARTY_NOTICES.txt (part of its build)
//
// Build first: the application (`npm run build`, `npm run build:electron`) and the server.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/^\uFEFF/, '');
/** Licences that ask for no more than what is done here: to name them and give their text. */
const SIMPLE = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'OFL-1.1']);

/**
 * What PDF.js brings, looked at on 2026-12-19: each licence text and font by its digest, so that a new one, or another text
 * under an old name, stops this tool until somebody has read it (review M46-B04).
 */
const PDFJS_LOOKED_AT = {
  'cmaps/LICENSE': 'aa92ab5a472974865a96fd4a4e9c13bb41bf6fe1b309cb6b8da48bc9e19839a2',
  'standard_fonts/LICENSE_FOXIT': 'b578cdd2345840ada550bd12519533812320d5f1d21cf4c1c7e1b1b0a31c98b7',
  'standard_fonts/LICENSE_LIBERATION': '93fed46019c38bbe566b479d22148e2e8a1e85ada614accb0211c37b2c61c19b',
  'standard_fonts/LiberationSans-Bold.ttf': '788abee4c806d660e8aee46689dd8540cd4bb98da03dcc9d171ce3efd99a9173',
  'standard_fonts/LiberationSans-BoldItalic.ttf': '698da70fc191cc5f33ad4d6d3fe830fe4624b898ea2e3169955928b7c491f1ee',
  'standard_fonts/LiberationSans-Italic.ttf': 'e5bae5c4cde31f22142753855f4f8fb86da6ff39955ed3c0a11248b0d16948b0',
  'standard_fonts/LiberationSans-Regular.ttf': '76d04c18ea243f426b7de1f3ad208e927008f961dc5945e5aad352d0dfde8ee8',
  'wasm/LICENSE_JBIG2': '9e66b7f1b934a28b37f3bc4dac97915de1674271e79a0a88182a18ed9731b4d1',
  'wasm/LICENSE_OPENJPEG': 'a6af136f3e15038a666b61f376612a07d9a4e48cb7c01adbf3e33b3f14ab49b6',
  'wasm/LICENSE_PDFJS_JBIG2': 'aad3cce09842e00e9e11ad5e8fef8cc02fbc3a3768fe2f007443b9cee37aaee5',
  'wasm/LICENSE_PDFJS_OPENJPEG': '717fc62da03292dbb4dd0c8280bd4ce7bb8550dcf31d772bc93455fb50313425',
  'wasm/LICENSE_PDFJS_QCMS': '508a77d2e7b51d98adeed32648ad124b7b30241a8e70b2e72c99f92d8e5874d1',
  'wasm/LICENSE_QCMS': '36d847ae882f6574ebc72f56a4f354e4f104fde4a584373496482e97d52d31bc',
};
/** Files that the licence text in the same folder covers: character maps, Foxit's fonts, and these decoders. */
const PDFJS_COVERED = /^(cmaps\/[\w-]+\.bcmap|standard_fonts\/Foxit\w+\.pfb|wasm\/(jbig2|openjpeg)(\.wasm|_nowasm_fallback\.js)|wasm\/qcms_bg\.wasm)$/;
const digest = (text) => createHash('sha256').update(text).digest('hex');

function filesIn(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesIn(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

/** The texts and the list for a repository; the tests give one of their own. */
export function noticesOf(root) {
const at = (...p) => path.join(root, ...p);

/** The packages whose code is in the bundles of a folder. Every script needs a map, or must be known to come whole from one package. */
function bundled(dir, whole, own = []) {
  if (!fs.existsSync(at(dir))) throw new Error(`${dir} is missing: build first`);
  const found = new Set();
  for (const file of filesIn(at(dir)).filter((f) => /\.[cm]?js$/.test(f))) {
    const known = whole.find(([name]) => name.test(path.basename(file)));
    if (known) { found.add(known[1]); continue; }
    // Our own files copied as written, not bundled: they may import Node's own modules only, which is checked.
    if (own.includes(path.relative(at(dir), file).split(path.sep).join('/'))) {
      const imports = [...read(file).matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm), ...read(file).matchAll(/\b(?:import|require)\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
      const others = imports.filter((m) => !m.startsWith('node:'));
      if (others.length) throw new Error(`${path.relative(root, file)} imports ${others.join(', ')}: it is copied as written, so it may import node: modules only`);
      continue;
    }
    if (!fs.existsSync(`${file}.map`)) throw new Error(`${path.relative(root, file)} has no source map, so what is in it cannot be told`);
    for (const source of JSON.parse(read(`${file}.map`)).sources) {
      const i = source.lastIndexOf('node_modules/');
      if (i < 0) continue;
      const parts = source.slice(i + 'node_modules/'.length).split('/');
      const name = parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
      if (!name.startsWith('@researchbase')) found.add(name);
    }
  }
  return found;
}
const desktop = () => new Set([...bundled('apps/desktop/dist', [[/^pdf\.worker/, 'pdfjs-dist']]), ...bundled('apps/desktop/dist-electron', [[/_nowasm_fallback\.js$/, 'pdfjs-dist']])]);
// deploy.mjs is the wizard's script (ADR 0052 §4), copied as written; wrangler, which it installs, is not shipped.
const server = () => bundled('packages/server/dist', [], ['cloudflare/deploy.mjs']);

const line = '='.repeat(78);
function packageText(name) {
  const dir = at('node_modules', name);
  const p = JSON.parse(read(path.join(dir, 'package.json')));
  const own = fs.readdirSync(dir).find((f) => /^licen[cs]e(\.\w+)?$/i.test(f));
  // A package that names its licence but ships no text has it supplied in tools/licences (see its README).
  const supplied = at('tools', 'licences', `${name.replace('/', '__')}.txt`);
  const file = own ? path.join(dir, own) : fs.existsSync(supplied) ? supplied : null;
  if (!file) throw new Error(`${name} has no licence file`);
  if (!SIMPLE.has(p.license)) throw new Error(`${name} is under ${p.license}: look at what that asks for before it ships`);
  const notice = fs.readdirSync(dir).find((f) => /^notice(\.\w+)?$/i.test(f));
  return `${line}\n${name} ${p.version} (${p.license})\n\n${read(file).trim()}\n${notice ? `\n${read(path.join(dir, notice)).trim()}\n` : ''}`;
}

/** KaTeX's fonts say in themselves that they are under the Open Font License; its full text comes with the Liberation fonts. */
function katexFonts() {
  const liberation = read(at('apps/desktop/electron/fonts/LICENSE_LIBERATION'));
  const from = liberation.indexOf('SIL OPEN FONT LICENSE');
  if (from < 0) throw new Error('the text of the Open Font License is no longer where it was');
  const other = filesIn(at('apps/desktop/dist')).filter((f) => /\.(woff2?|ttf|otf|eot|pfb)$/i.test(f) && !/^KaTeX_[A-Za-z0-9]+-/.test(path.basename(f)));
  if (other.length) throw new Error(`${path.basename(other[0])}: a font that nobody has looked at`);
  const fonts = filesIn(at('apps/desktop/dist')).map((f) => /^(KaTeX_[A-Za-z0-9]+)-.*\.woff2$/.exec(path.basename(f))?.[1]).filter(Boolean);
  const names = [...new Set(fonts)].sort();
  if (!names.length) throw new Error('no KaTeX font in the build');
  return `${line}\nFonts of KaTeX (OFL-1.1)\n\nCopyright (c) 2009-2010, Design Science, Inc. (<www.mathjax.org>)\nCopyright (c) 2014-2018 Khan Academy (<www.khanacademy.org>),\nwith Reserved Font Names ${names.join(', ')}.\n\n${liberation.slice(from).trim()}\n`;
}

/** Character maps, fonts and decoders for PDF.js, each with its own licence file. */
function pdfResources() {
  const dir = at('apps/desktop/dist-electron/pdfjs');
  const name = (f) => path.relative(dir, f).split(path.sep).join('/');
  const all = filesIn(dir).sort();
  const texts = all.filter((f) => /^LICENSE/.test(path.basename(f)));
  for (const f of all) {
    const own = texts.includes(f);
    if (own || /\.ttf$/.test(f)) {
      if (PDFJS_LOOKED_AT[name(f)] !== digest(own ? read(f) : fs.readFileSync(f))) throw new Error(`${name(f)}: nobody has looked at this one, or it has changed. Read its licence, then add it here`);
    } else if (!PDFJS_COVERED.test(name(f))) throw new Error(`${name(f)}: nobody has looked at the licence of this one`);
  }
  const gone = Object.keys(PDFJS_LOOKED_AT).filter((n) => !all.some((f) => name(f) === n));
  if (gone.length) throw new Error(`${gone[0]} is no longer there`);
  return texts.map((f) => `${line}\nFor PDF.js: ${name(f)}\n\n${read(f).trim()}\n`).join('\n');
}

const desktopNotices = () => `ResearchBase contains the following work of others. Each is under its own licence.

Electron, with Chromium and Node.js, is not part of this list. Its licences are in the files
LICENSE and LICENSES.chromium.html beside the application; on macOS, inside it, in
ResearchBase.app/Contents/Resources.

${[...desktop()].sort().map(packageText).join('\n')}
${katexFonts()}
${pdfResources()}`;

const serverNotices = () => `The ResearchBase group server contains the following work of others. Each is under its own licence.

${[...server()].sort().map(packageText).join('\n')}`;

function inventory() {
  const lock = JSON.parse(read(at('package-lock.json'))).packages;
  const inApp = desktop(), inServer = server();
  const version = (n) => lock[`node_modules/${n}`];
  const shipped = [...new Set([...inApp, ...inServer])].sort();
  const dev = new Map();
  let count = 0;
  for (const [key, p] of Object.entries(lock)) {
    const i = key.lastIndexOf('node_modules/');
    if (i < 0 || p.link) continue;
    const name = key.slice(i + 'node_modules/'.length);
    if (shipped.includes(name)) continue;
    count++;
    const licence = p.license ?? 'not stated';
    dev.set(licence, [...(dev.get(licence) ?? []), name]);
  }
  const electron = version('electron');
  const rows = shipped.map((n) => `| ${n} | ${version(n).version} | ${version(n).license} | ${[inApp.has(n) && 'application', inServer.has(n) && 'group server'].filter(Boolean).join(', ')} |`);
  const others = [...dev].sort(([a], [b]) => (a < b ? -1 : 1)).map(([licence, names]) => {
    const own = [...new Set(names)].sort();
    return `| ${licence} | ${own.length} | ${SIMPLE.has(licence) ? '' : own.join(', ')} |`;
  });
  return `# Dependencies and their licences

Made by \`node tools/notices.mjs\` from the source maps of the builds and from the lock file. Do not edit it by hand: \`npm run check:notices\` fails when it is out of date.

## What ships

| Package | Version | Licence | In |
|---|---|---|---|
| electron | ${electron.version} | ${electron.license} | application |
${rows.join('\n')}

- Electron contains Chromium, Node.js and SQLite. Their licences lie beside the application in \`LICENSES.chromium.html\`; on macOS, inside it, in \`ResearchBase.app/Contents/Resources\`. FFmpeg, one of them, is under the LGPL 2.1 and is a library file of its own (\`ffmpeg.dll\` on Windows, \`libffmpeg.so\` on Linux, \`libffmpeg.dylib\` inside the bundle's Electron framework on macOS), as that licence asks.
- The fonts of KaTeX are under the SIL Open Font License 1.1.
- PDF.js needs character maps, fonts and decoders, which have licences of their own. Its Liberation Sans 1, under the GPL 2, does not ship: version 2.1.5 under the SIL Open Font License takes its place.
- All texts are in the application under **Settings › About › Licences**, beside it in \`THIRD_PARTY_NOTICES.txt\` (on macOS in \`Contents/Resources\`), and beside the built server.
- No code of Paperbraid or Scholaris is in ResearchBase.

ResearchBase itself is under the Apache License 2.0 (\`LICENSE\`, \`NOTICE\`; Q-11). As far as the implementer can judge, none of these licences stands against it. This is not legal advice.

## What is used only to build and test

- **Tutorial videos (ADR 0055), on the computer that makes them, never shipped:**
  - FFmpeg 9.1, the essentials build of gyan.dev, under GPL-3.0;
  - Kokoro-82M v1.0, under Apache-2.0, through kokoro-onnx 0.6.1 (MIT) and the packages of \`tools/tutorials/tts-requirements.txt\`, which include phonemizer and espeak-ng (GPL-3.0) for pronunciation.
  
  \`tools/tutorials/setup_tools.py\` fetches them into \`.tools/\`, ignored by Git, and checks each file by SHA-256. The videos made with them carry none of their code.

${count} packages that are in no build. Those under a licence that may ask for more than its text are named.

| Licence | Packages | Names |
|---|---|---|
${others.join('\n')}
`;
}

return { desktop: desktopNotices, server: serverNotices, inventory };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
const root = path.resolve(import.meta.dirname, '..');
const at = (...p) => path.join(root, ...p);
const own = noticesOf(root);
const mode = process.argv[2];
if (mode === '--server') {
  fs.writeFileSync(at('packages/server/dist/THIRD_PARTY_NOTICES.txt'), own.server());
} else {
  const results = [['apps/desktop/src/ui/thirdParty.txt', own.desktop()], ['docs/DEPENDENCIES.md', own.inventory()]];
  let old = 0;
  for (const [file, text] of results) {
    if (mode !== '--check') { fs.writeFileSync(at(file), text); console.log(`wrote ${file}`); continue; }
    if (!fs.existsSync(at(file)) || read(at(file)) !== text) { console.error(`${file} is out of date: run node tools/notices.mjs after building`); old++; }
  }
  if (mode === '--check') console.log(old ? `${old} out of date` : 'notices and inventory are up to date');
  process.exit(old ? 1 : 0);
}
}
