// The website in a real browser (REQ-UX-13, REQ-UX-14; review R7-W1): every page at a phone's, a tablet's and a
// desktop's width, light and dark, without console errors, failed requests or sideways scrolling; the search shows
// results and leads to them with the contents folded on a small screen; the download recommended for Windows, a Mac,
// Linux and a phone; the keyboard's first stop; and the browser icons. Uses apps/desktop's Playwright, with Edge on
// Windows.
//
//   node tools/site/check_browser.mjs                       site/, served here under /ResearchBase/
//   node tools/site/check_browser.mjs --url https://gursimran15.github.io/ResearchBase/
//                                                           the published site: also that each icon it serves is
//                                                           the one in site/
// Writes one JSON line per check and exits 1 if any failed. --shots DIR keeps a picture of each page and width.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SITE = path.join(ROOT, 'site');
const { chromium } = createRequire(path.join(ROOT, 'apps', 'desktop', 'package.json'))('playwright');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const shots = arg('--shots');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.vtt': 'text/vtt' };

let base = arg('--url');
let server = null;
if (!base) {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const rel = decodeURIComponent(url.pathname).replace(/^\/ResearchBase\//, '');
    const file = path.join(SITE, rel || 'index.html');
    if (!url.pathname.startsWith('/ResearchBase/') || !file.startsWith(SITE) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  base = `http://127.0.0.1:${server.address().port}/ResearchBase/`;
}

const results = [];
const report = (check, ok, detail = {}) => { results.push({ check, ok, ...detail }); process.stdout.write(`${JSON.stringify({ check, ok, ...detail })}\n`); };
const browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});

async function open(url, { width = 1440, scheme = 'light', ua } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, ...(ua ? { userAgent: ua } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('requestfailed', (r) => errors.push(`failed: ${r.url()}`));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()}: ${r.url()}`); });
  await page.goto(url, { waitUntil: 'load' });
  return { page, context, errors };
}

const PAGES = ['index.html', 'tutorials.html', 'docs/index.html', 'docs/install.html', 'docs/shared-folder-groups.html', 'docs/release-status.html'];
for (const width of [390, 800, 1440]) {
  for (const scheme of ['light', 'dark']) {
    for (const p of PAGES) {
      const { page, context, errors } = await open(base + p, { width, scheme });
      // Every lazy picture loaded: scroll to the end first.
      await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 600) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 40)); } window.scrollTo(0, 0); });
      await page.waitForLoadState('networkidle').catch(() => {});
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const broken = await page.evaluate(() => [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.currentSrc || i.src));
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${p.replace(/\W+/g, '_')}-${width}-${scheme}.png`), fullPage: true }); }
      report('page', !errors.length && overflow <= 0 && !broken.length, { page: p, width, scheme, errors, overflow, broken });
      await context.close();
    }
  }
}

// The search, at each width, with the contents as they first are (folded on a small screen).
for (const width of [390, 800, 1440]) {
  const { page, context, errors } = await open(`${base}docs/install.html`, { width });
  await page.fill('#q', 'keychain');
  const shown = await page.locator('#search-results a').first().isVisible().catch(() => false);
  const count = await page.locator('#search-results a').count();
  const status = await page.locator('form.search [role="status"]').textContent();
  let landed = null;
  if (shown) {
    const href = await page.locator('#search-results a').first().getAttribute('href');
    await page.locator('#search-results a').first().click();
    await page.waitForLoadState('load');
    const hash = href.includes('#') ? href.split('#')[1] : '';
    landed = { href, target: hash ? await page.locator(`[id="${hash}"]`).count() : 1 };
  }
  // A word of the last paragraph of a long section is found (the index holds whole sections).
  await page.goto(`${base}docs/install.html`);
  await page.fill('#q', 'pkexec');
  const deep = await page.locator('#search-results a').count();
  report('search', shown && count > 0 && landed?.target === 1 && deep > 0 && !errors.length, { width, count, status, landed, deep, errors });
  await context.close();
}

// The download recommended for each kind of visitor.
const UAS = {
  windows: ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0', 'Download for Windows', ['windows-x64-setup.exe']],
  mac: ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', 'Download for Mac', ['mac-arm64.dmg', 'mac-x64.dmg']],
  linux: ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36', 'Download for Linux', ['linux-amd64.deb']],
  android: ['Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36', 'Download ResearchBase', []],
};
for (const [who, [ua, label, files]] of Object.entries(UAS)) {
  const { page, context, errors } = await open(base, { ua, width: who === 'android' ? 390 : 1440 });
  const button = (await page.locator('#get').textContent()).trim();
  const hrefs = await page.locator('#recommend a.button').evaluateAll((as) => as.map((a) => a.href));
  const text = await page.locator('#recommend').textContent();
  const sums = await page.locator('#recommend a[href$="SHA256SUMS.txt"]').count();
  const ok = button === label && hrefs.length === files.length && files.every((f, i) => hrefs[i].endsWith(f)) && (files.length === 0 || sums === 1) && !errors.length;
  report('recommend', ok, { who, button, hrefs, sums, text: text.trim().slice(0, 120), errors });
  await context.close();
}

// The keyboard's first stop is the link past the header.
{
  const { page, context } = await open(base);
  await page.keyboard.press('Tab');
  const first = await page.evaluate(() => ({ text: document.activeElement.textContent.trim(), href: document.activeElement.getAttribute('href') }));
  report('keyboard', first.href === '#main', first);
  await context.close();
}

// The browser icons each page names: served, of their type, and (for a published site) the bytes of site/.
for (const p of ['index.html', 'docs/install.html']) {
  const { page, context } = await open(base + p);
  const links = await page.locator('link[rel="icon"], link[rel="apple-touch-icon"]').evaluateAll((ls) => ls.map((l) => ({ rel: l.rel, href: l.href, type: l.type, sizes: l.getAttribute('sizes') })));
  for (const l of links) {
    const r = await page.request.get(l.href);
    const body = await r.body();
    const rel = new URL(l.href).pathname.replace(/^\/ResearchBase\//, '');
    const local = path.join(SITE, rel);
    const same = fs.existsSync(local) && crypto.createHash('sha256').update(fs.readFileSync(local)).digest('hex') === crypto.createHash('sha256').update(body).digest('hex');
    const type = r.headers()['content-type'] ?? '';
    const okType = rel.endsWith('.svg') ? type.startsWith('image/svg') : rel.endsWith('.ico') ? /icon/.test(type) : type.startsWith('image/png');
    report('icon', r.status() === 200 && same && okType && /\?v=[0-9a-f]{10}$/.test(l.href) && new URL(l.href).pathname.startsWith('/ResearchBase/'), { page: p, rel: l.rel, sizes: l.sizes, href: l.href, status: r.status(), type, same });
  }
  // What the browser took as the page's icon: it asks for one of these, never the domain's own /favicon.ico.
  const asked = [];
  const c2 = await browser.newContext();
  const p2 = await c2.newPage();
  p2.on('request', (r) => { if (/favicon|touch-icon/.test(r.url())) asked.push(new URL(r.url()).pathname); });
  await p2.goto(base + p, { waitUntil: 'load' });
  await p2.waitForTimeout(1500);
  report('icon-request', !asked.includes('/favicon.ico'), { page: p, asked });
  await c2.close();
  await context.close();
}

await browser.close();
server?.close();
const failed = results.filter((r) => !r.ok);
process.stdout.write(`${JSON.stringify({ checks: results.length, failed: failed.length, base })}\n`);
process.exit(failed.length ? 1 : 0);
