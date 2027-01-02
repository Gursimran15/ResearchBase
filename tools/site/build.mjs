// Builds ResearchBase's website into site/ from the repository's own files (REQ-UX-13, REQ-UX-14; ADR 0066):
//
//   node tools/site/build.mjs            writes site/
//   node tools/site/build.mjs --check    builds in memory and exits 1 if site/ differs from it (a Markdown file
//                                        changed without the site being built again, or site/ edited by hand)
//   node tools/site/build.mjs --videos <release's tutorials folder>
//                                        takes the videos' titles, descriptions and lengths from a recording
//                                        (apps/desktop/release/<version>/tutorials) into tools/site/videos.json, and
//                                        their captions and a picture of each into site/media/ (the chapters are in the MP4 files), then builds
//   node tools/site/build.mjs --stills   makes site/img/ from the application's screenshots
//                                        (apps/desktop/tutorials/scripts/stills.tutorial.ts), then builds
//   node tools/site/build.mjs --icons    draws Apple's touch icon from the application's logo in a browser (Edge,
//                                        through apps/desktop's Playwright), then builds
//
// site/img/ and site/media/ are kept as they are made, not built: the build checks that every picture, caption and
// page a page names is there, and that each kept file is named by a page or a README.
//
// The browser icons are the application's own logo, never redrawn: favicon.svg is electron/icon/icon.svg, the PNGs
// are the sizes the Linux package ships, favicon.ico holds those three. Each is named with a version made from its
// content (?v=…), so a browser that kept an older icon fetches the new one.
//
// The documentation pages are made from the Markdown files the repository keeps (docs/*.md), as the public snapshot
// holds them: a file under tools/public/replacements/<path> is taken instead of <path>, and a link to a file that is
// not public keeps only its text (tools/public/make_snapshot.py does the same). So the site built here is the one built
// from the public repository's own files, and a guide is changed in one place.
//
// The version and the release's files come from apps/desktop/package.json and DOWNLOADS below: nothing else names a
// version. No page loads anything from elsewhere except a video, from the release on GitHub, when it is played.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { Marked } from 'marked';
import { DOCS, VIDEO_FOR, HOME, page as layout, tutorials, doc, docsIndex } from './content.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const OUT = path.join(ROOT, 'site');
const HERE = path.join(ROOT, 'tools', 'site');
/** The public repository, named by its address (the account's handle is public only inside its GitHub addresses). */
export const REPO = new URL('https://github.com/Gursimran15/ResearchBase').pathname.slice(1);
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'desktop', 'package.json'), 'utf8'));
export const VERSION = pkg.version;
export const TAG = `v${VERSION}`;
const RELEASE = `https://github.com/${REPO}/releases/download/${TAG}`;
const BLOB = `https://github.com/${REPO}/blob/main`;

/** The release's files, by system: the one recommended first (site.js picks by the visitor's system). */
export const DOWNLOADS = [
  { os: 'windows', system: 'Windows 10 or 11', arch: '64-bit (x64); tried on Windows 11', files: [
    { label: 'Installer', file: `ResearchBase-${VERSION}-windows-x64-setup.exe`, note: 'Installs for you alone; no administrator rights needed' },
    { label: 'ZIP', file: `ResearchBase-${VERSION}-windows-x64.zip`, note: 'Unpack and start, without installing' }],
    first: 'Windows warns that the publisher is unknown: choose More info, then Run anyway.' },
  { os: 'mac', system: 'macOS', arch: 'Apple silicon (M1 and later); macOS 13 or later', files: [
    { label: 'Disk image', file: `ResearchBase-${VERSION}-mac-arm64.dmg`, note: 'Drag ResearchBase to Applications' },
    { label: 'ZIP', file: `ResearchBase-${VERSION}-mac-arm64.zip`, note: '' }],
    first: 'macOS refuses the first start: open System Settings › Privacy & Security and choose Open Anyway.' },
  { os: 'mac-intel', system: 'macOS', arch: 'Intel; macOS 13 or later', files: [
    { label: 'Disk image', file: `ResearchBase-${VERSION}-mac-x64.dmg`, note: '' },
    { label: 'ZIP', file: `ResearchBase-${VERSION}-mac-x64.zip`, note: '' }],
    first: 'As for Apple silicon.' },
  { os: 'linux', system: 'Debian, Ubuntu and related', arch: '64-bit (x64)', files: [
    { label: '.deb package', file: `ResearchBase-${VERSION}-linux-amd64.deb`, note: `sudo apt install ./ResearchBase-${VERSION}-linux-amd64.deb` }],
    first: 'Start ResearchBase from the applications menu, as yourself. Recommended on Linux: it keeps Chromium’s sandbox on, on Ubuntu 20.04, 22.04 and 24.04.' },
  { os: 'linux-other', system: 'Other Linux distributions', arch: '64-bit (x64)', files: [
    { label: 'AppImage', file: `ResearchBase-${VERSION}-linux-x86_64.AppImage`, note: 'Make it executable and start it; needs FUSE 2' }],
    first: 'Where the system refuses Chromium’s sandbox to ordinary programs (Ubuntu 24.04 and later), it says so before starting and recommends the .deb.' },
];
export const download = (file) => `${RELEASE}/${file}`;

/**
 * A heading's anchor, as GitHub makes it (github-slugger): the heading's text, tags removed to nothing, in lower case,
 * without punctuation, each space a hyphen. So a link written for GitHub (GUIDE.md#a-section) works here too.
 */
export function slugOf(html, seen = new Map()) {
  const text = decode(html.replace(/<[^>]+>/g, ''));
  let s = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
  const n = seen.get(s) ?? 0;
  seen.set(s, n + 1);
  return n ? `${s}-${n}` : s;
}

export const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const plain = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

/** The public files: the allowlist where this is the development repository, else every file that is here. */
function publicFiles() {
  const list = path.join(ROOT, 'tools', 'public', 'allowlist.txt');
  if (fs.existsSync(list)) return new Set(fs.readFileSync(list, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));
  return new Set(execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean));
}

/** A document as the public repository holds it. */
export function source(rel) {
  const replaced = path.join(ROOT, 'tools', 'public', 'replacements', rel);
  return fs.readFileSync(fs.existsSync(replaced) ? replaced : path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
}

/** Where a link in docs/<file> leads on the site: another page of it, the file on GitHub, or nowhere (text only). */
export function linkTarget(href, from, files) {
  // Only the web's and e-mail's links leave the site; javascript:, data: and the like keep only their text.
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return /^(https?|mailto):/i.test(href) ? href : null;
  if (href.startsWith('#')) return href;
  const [rel, hash] = href.split('#');
  const parts = path.posix.dirname(from).split('/');
  for (const p of rel.split('/')) { if (p === '..') parts.pop(); else if (p && p !== '.') parts.push(p); }
  const target = parts.join('/');
  const doc = DOCS.flatMap((g) => g.pages).find((p) => p.file === target);
  if (doc) return `${doc.slug}.html${hash ? `#${hash}` : ''}`;
  // A file opens as a file on GitHub, a folder as a folder.
  if (files.has(target)) return `${BLOB}/${target}${hash ? `#${hash}` : ''}`;
  if ([...files].some((f) => f.startsWith(`${target}/`))) return `https://github.com/${REPO}/tree/main/${target}`;
  return null;
}

/** One document: its title, its HTML, its sections for the search and the page's own contents. */
export function renderDoc(p, files, read = source) {
  // A page is made only from a file the public repository has: site/ is published whole.
  if (!files.has(p.file)) throw new Error(`${p.file} is not a public file: the site cannot be made from it`);
  const seen = new Map();
  const toc = [];
  const sections = [];
  let title = p.title;
  const marked = new Marked({ gfm: true });
  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const id = slugOf(inner, seen);
        if (depth === 1) { title = plain(inner); return ''; }
        if (depth <= 3) toc.push({ id, text: plain(inner), depth });
        sections.push({ id, heading: plain(inner), text: '' });
        return `<h${depth} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true" tabindex="-1">#</a>${inner}</h${depth}>\n`;
      },
      link({ href, title: t, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const to = linkTarget(href, p.file, files);
        if (to === null) return inner;
        return `<a href="${escape(to)}"${t ? ` title="${escape(t)}"` : ''}>${inner}</a>`;
      },
      table(token) {
        const head = token.header.map((c) => `<th scope="col"${c.align ? ` class="al-${c.align}"` : ''}>${this.parser.parseInline(c.tokens)}</th>`).join('');
        const body = token.rows.map((r) => `<tr>${r.map((c) => `<td${c.align ? ` class="al-${c.align}"` : ''}>${this.parser.parseInline(c.tokens)}</td>`).join('')}</tr>`).join('\n');
        return `<div class="table"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>\n`;
      },
      html({ text }) {
        // A document's own HTML is kept only as bare harmless tags, without attributes; the rest is shown as text.
        return /^\s*<\/?(kbd|br|sup|sub|details|summary)\s*\/?>\s*$/i.test(text) ? text : escape(text);
      },
    },
  });
  const html = marked.parse(read(p.file));
  // The text under each heading, for the search.
  const chunks = html.split(/<h[2-6] id="/);
  let intro = plain(chunks[0]);
  chunks.slice(1).forEach((c, i) => { if (sections[i]) sections[i].text = plain(c.slice(c.indexOf('>') + 1)); });
  return { title, html, toc, sections, intro };
}

const videos = () => JSON.parse(fs.readFileSync(path.join(HERE, 'videos.json'), 'utf8'));

const ICON = path.join(ROOT, 'apps', 'desktop', 'electron', 'icon');
const hash = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 10);
/** A text file as the repository holds it: Git on Windows may check it out with CRLF, and a version taken from those
 *  bytes would then differ from the one GitHub's runner makes (seen in a Windows clone of snapshot 28fd0f7). */
const text = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

/** An .ico holding PNG images, as every browser since 2011 and Windows reads it. */
export function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let at = head.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e); head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(data.length, e + 8); head.writeUInt32LE(at, e + 12);
    at += data.length;
  });
  return Buffer.concat([head, ...pngs.map((p) => p.data)]);
}

/** The browser icons, from the application's logo: files to add to the site, and the links every page carries. */
export function icons() {
  const files = new Map();
  files.set('favicon.svg', text(path.join(ICON, 'icon.svg')));
  const pngs = [16, 32, 48].map((size) => ({ size, data: fs.readFileSync(path.join(ICON, 'linux', `${size}x${size}.png`)) }));
  for (const { size, data } of pngs) files.set(`favicon-${size}.png`, data);
  files.set('favicon.ico', ico(pngs));
  const touch = path.join(OUT, 'img', 'apple-touch-icon.png');
  const v = (f) => `${f}?v=${hash(files.get(f) ?? fs.readFileSync(path.join(OUT, f)))}`;
  const links = [
    { rel: 'icon', href: v('favicon.ico'), sizes: '16x16 32x32 48x48' },
    { rel: 'icon', href: v('favicon.svg'), type: 'image/svg+xml' },
    ...[16, 32, 48].map((s) => ({ rel: 'icon', href: v(`favicon-${s}.png`), type: 'image/png', sizes: `${s}x${s}` })),
    ...(fs.existsSync(touch) ? [{ rel: 'apple-touch-icon', href: v('img/apple-touch-icon.png'), sizes: '180x180' }] : []),
  ];
  return { files, links, logo: v('favicon.svg') };
}

/** Every file of the site, path to content, built in memory. */
/** What every page is made with: the release, the downloads, the videos, the icons and the versioned assets. */
export function context(vids = videos(), ic = icons()) {
  const asset = (f) => `${f}?v=${hash(text(path.join(HERE, 'assets', f)))}`;
  return { VERSION, TAG, REPO, RELEASE, BLOB, DOWNLOADS, download, escape, videos: vids, icons: ic.links, logo: ic.logo, css: asset('style.css'), js: asset('site.js') };
}

export function build() {
  const files = publicFiles();
  const out = new Map();
  const vids = videos();
  const ic = icons();
  const ctx = context(vids, ic);
  out.set('index.html', HOME(ctx));
  out.set('tutorials.html', layout(ctx, tutorials(ctx)));
  const all = DOCS.flatMap((g) => g.pages.map((p) => ({ ...p, group: g.title })));
  const index = [];
  all.forEach((p, i) => {
    const d = renderDoc(p, files);
    const vs = (VIDEO_FOR[p.slug] ?? []).map((id) => vids.find((v) => v.id === id)).filter(Boolean);
    out.set(`docs/${p.slug}.html`, layout(ctx, doc(ctx, { p, d, prev: all[i - 1], next: all[i + 1], vs })));
    index.push({ p: p.slug, t: p.title ?? d.title, g: p.group, s: [{ h: '', a: '', x: d.intro }, ...d.sections.map((s) => ({ h: s.heading, a: s.id, x: s.text }))] });
  });
  out.set('docs/index.html', layout(ctx, docsIndex(ctx)));
  out.set('docs/search-index.js', `// The documentation's text, for the search on these pages (made by tools/site/build.mjs).\nglobalThis.RB_SEARCH = ${JSON.stringify(index)};\n`);
  for (const f of ['style.css', 'site.js']) out.set(f, text(path.join(HERE, 'assets', f)));
  for (const [f, data] of ic.files) out.set(f, data);
  return out;
}

/** Made, not built: the pictures and the videos' captions. */
const KEPT = (f) => f.startsWith('img/') || f.startsWith('media/');

/** Every file of the site a page names (src, srcset, href), which must be among the built or kept files. */
export function missing(built) {
  const problems = [];
  for (const [f, content] of built) {
    if (!f.endsWith('.html')) continue;
    const refs = [...content.matchAll(/\b(?:src|href|poster|srcset)="([^"]+)"/g)].flatMap((m) => m[1].split(',').map((s) => s.trim().split(' ')[0]));
    for (const ref of refs) {
      if (!ref || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(ref) || ref === '#') continue;
      const [file, hash] = ref.split('?')[0].split('#');
      const target = file ? path.posix.normalize(path.posix.join(path.posix.dirname(f), file)) : f;
      if (!built.has(target) && !(KEPT(target) && fs.existsSync(path.join(OUT, target)))) problems.push(`${f} names ${ref}, which the site does not have`);
      else if (hash && target.endsWith('.html') && !new RegExp(`\\bid="${hash.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`).test(built.get(target))) problems.push(`${f} names ${ref}, whose #${hash} is not on that page`);
    }
  }
  // And the other way: a picture or caption kept in site/ that no page and no README names is not kept.
  const named = new Set();
  for (const [f, content] of built) {
    if (!f.endsWith('.html')) continue;
    for (const m of content.matchAll(/\b(?:src|href|poster|srcset)="([^"]+)"/g)) for (const s of m[1].split(',')) named.add(path.posix.normalize(path.posix.join(path.posix.dirname(f), s.trim().split(' ')[0].split(/[?#]/)[0])));
  }
  for (const readme of ['README.md', 'tools/public/replacements/README.md']) {
    const at = path.join(ROOT, readme);
    if (fs.existsSync(at)) for (const m of fs.readFileSync(at, 'utf8').matchAll(/site\/((?:img|media)\/[^\s")]+)/g)) named.add(m[1]);
  }
  for (const f of listFiles(OUT).filter(KEPT)) if (!named.has(f)) problems.push(`site/${f} is named by no page and no README`);
  return [...new Set(problems)];
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true }).map((f) => f.split(path.sep).join('/')).filter((f) => fs.statSync(path.join(dir, f)).isFile());
}

function same(a, b) { return Buffer.isBuffer(a) || Buffer.isBuffer(b) ? Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0 : a === b; }

/** The videos' data, captions and pictures from a recording's folder. */
function takeVideos(folder) {
  const ffmpeg = JSON.parse(fs.readFileSync(path.join(ROOT, '.tools', 'tools.json'), 'utf8')).ffmpeg;
  const media = path.join(OUT, 'media');
  fs.mkdirSync(media, { recursive: true });
  const list = [];
  const ids = fs.readdirSync(folder).filter((f) => /^\d\d-.+\.json$/.test(f) || f === 'walkthrough.json' || f === 'intro.json').map((f) => f.replace(/\.json$/, '')).sort((a, b) => (a === 'walkthrough' ? -1 : b === 'walkthrough' ? 1 : a.localeCompare(b)));
  for (const id of ids) {
    const meta = JSON.parse(fs.readFileSync(path.join(folder, `${id}.json`), 'utf8'));
    const seconds = Math.round(meta.seconds ?? meta.duration ?? 0);
    // The poster: the middle of the second chapter, where the video shows what it is about, not its first screen.
    const ch = meta.chapters ?? [];
    const picture = meta.poster ?? (ch.length > 1 ? (ch[1].at + (ch[2]?.at ?? seconds)) / 2 : seconds / 3);
    const width = id === 'walkthrough' || id === 'intro' ? 1600 : 960;
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-ss', picture.toFixed(1), '-i', path.join(folder, `${id}.mp4`), '-frames:v', '1', '-vf', `scale=${width}:-2:flags=lanczos`, '-q:v', '4', path.join(media, `${id}.jpg`)]);
    fs.copyFileSync(path.join(folder, `${id}.en.vtt`), path.join(media, `${id}.en.vtt`));
    list.push({ id, file: `tutorial-${id}.mp4`, title: meta.title, description: meta.summary ?? meta.description ?? '', seconds });
  }
  fs.writeFileSync(path.join(HERE, 'videos.json'), `${JSON.stringify(list, null, 1)}\n`);
  console.log(`videos: ${list.length} taken from ${folder}`);
}

/** The site's pictures from the screenshots the application took (apps/desktop/tutorials/scripts/stills.tutorial.ts). */
function takeStills() {
  const ffmpeg = JSON.parse(fs.readFileSync(path.join(ROOT, '.tools', 'tools.json'), 'utf8')).ffmpeg;
  const from = path.join(ROOT, 'apps', 'desktop', 'release', 'site-stills');
  const img = path.join(OUT, 'img');
  fs.mkdirSync(img, { recursive: true });
  const pngs = fs.readdirSync(from).filter((f) => f.endsWith('.png'));
  for (const f of pngs) execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', path.join(from, f), '-vf', 'scale=1600:-2:flags=lanczos', '-c:v', 'libwebp', '-quality', '82', '-compression_level', '6', path.join(img, f.replace(/\.png$/, '.webp'))]);
  console.log(`stills: ${pngs.length} pictures made from ${from}`);
}

/** Apple's touch icon: the logo drawn at 180 pixels with its corners filled, since the system rounds them itself. */
async function drawTouchIcon() {
  const { createRequire } = await import('node:module');
  const { chromium } = createRequire(path.join(ROOT, 'apps', 'desktop', 'package.json'))('playwright');
  const svg = fs.readFileSync(path.join(ICON, 'icon.svg'), 'utf8').replace(/ rx="\d+"/, '').replace(/width="64" height="64"/, 'width="180" height="180"');
  const browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
  const page = await browser.newPage({ viewport: { width: 180, height: 180 }, deviceScaleFactor: 1 });
  await page.setContent(`<html><body style="margin:0">${svg}</body></html>`);
  fs.mkdirSync(path.join(OUT, 'img'), { recursive: true });
  await page.screenshot({ path: path.join(OUT, 'img', 'apple-touch-icon.png'), clip: { x: 0, y: 0, width: 180, height: 180 } });
  await browser.close();
  console.log('icons: img/apple-touch-icon.png drawn from electron/icon/icon.svg');
}

async function main(argv) {
  if (argv[0] === '--icons') await drawTouchIcon();
  if (argv[0] === '--videos') takeVideos(path.resolve(argv[1]));
  if (argv[0] === '--stills') takeStills();
  const built = build();
  const present = listFiles(OUT).filter((f) => !KEPT(f));
  const gaps = missing(built);
  if (gaps.length) { console.error(gaps.join('\n')); process.exit(1); }
  if (argv[0] === '--check') {
    const problems = [];
    for (const [f, content] of built) {
      const at = path.join(OUT, f);
      if (!fs.existsSync(at)) problems.push(`missing: site/${f}`);
      else if (Buffer.isBuffer(content) ? !same(fs.readFileSync(at), content) : fs.readFileSync(at, 'utf8').replace(/\r\n/g, '\n') !== content.replace(/\r\n/g, '\n')) problems.push(`differs from its sources: site/${f}`);
    }
    for (const f of present) if (!built.has(f)) problems.push(`not made by the build: site/${f}`);
    if (problems.length) { console.error(`${problems.join('\n')}\nRun: node tools/site/build.mjs`); process.exit(1); }
    console.log(`site/ is what tools/site/build.mjs makes: ${built.size} files`);
    return;
  }
  for (const f of present) if (!built.has(f)) fs.rmSync(path.join(OUT, f));
  for (const [f, content] of built) {
    fs.mkdirSync(path.dirname(path.join(OUT, f)), { recursive: true });
    fs.writeFileSync(path.join(OUT, f), content);
  }
  console.log(`site/ built: ${built.size} files, version ${VERSION}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) await main(process.argv.slice(2));
