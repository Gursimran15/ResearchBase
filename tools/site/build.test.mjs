// Tests of the website's build (node --test tools/site/). The browser behaviour, search and the download
// recommendation, is checked by tools/site/check_browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { slugOf, renderDoc, linkTarget, ico, missing, icons, context, source } from './build.mjs';
import { HOME, tutorials } from './content.mjs';

test('anchors are GitHub’s, also for headings with code, emphasis, links and punctuation', () => {
  const seen = new Map();
  assert.equal(slugOf('Import PDFs (Window test: <code>app.spec.ts</code>, <code>details.spec.ts</code>)', seen), 'import-pdfs-window-test-appspects-detailsspects');
  assert.equal(slugOf('<em>Sync and storage</em> › <a href="x">Create</a>', seen), 'sync-and-storage--create');
  assert.equal(slugOf('What’s new in 1.0.0-rc.7?', seen), 'whats-new-in-100-rc7');
  assert.equal(slugOf('Install', seen), 'install');
  assert.equal(slugOf('Install', seen), 'install-1');
  assert.equal(slugOf(' Leading &amp; trailing ', seen), '-leading--trailing-');
});

const page = { slug: 'guide', file: 'docs/GUIDE.md', title: 'Guide' };
const files = new Set(['docs/GUIDE.md', 'docs/OTHER.md', 'LICENSE']);
const render = (md) => renderDoc(page, files, () => md);

test('a guide’s raw HTML is shown as text, except bare harmless tags', () => {
  const { html } = render('Press <kbd>Ctrl</kbd>.\n\n<script>alert(1)</script>\n\nA <img src=x onerror="alert(1)"> and <kbd onclick="x()">K</kbd>.\n');
  assert.match(html, /<kbd>Ctrl<\/kbd>/);
  assert.doesNotMatch(html, /<script|<img|onerror="|onclick="/);
  assert.match(html, /&lt;script&gt;/);
});

test('links: to the site’s pages, to public files on GitHub, text only for private files and unsafe schemes', () => {
  const { html } = render('[a](OTHER.md#x) [b](../LICENSE) [c](PRIVATE.md) [d](javascript:alert(1)) [e](data:text/html,x) [f](https://example.org/) [g](mailto:a@example.org)\n');
  assert.ok(html.includes('href="https://github.com/Gursimran15/ResearchBase/blob/main/LICENSE"'), html);
  assert.ok(html.includes('</a> c d e <a'));
  assert.doesNotMatch(html, /PRIVATE|javascript:|data:text/);
  assert.match(html, /href="https:\/\/example.org\/"/);
  assert.match(html, /href="mailto:a@example.org"/);
  assert.equal(linkTarget('vbscript:x', 'docs/GUIDE.md', files), null);
});

test('a page is never made from a file that is not public', () => {
  assert.throws(() => renderDoc({ slug: 'x', file: 'docs/PRIVATE.md', title: 'X' }, files, () => '# X\n'), /not a public file/);
});

test('the search holds each section’s whole text', () => {
  const long = 'word '.repeat(400) + 'needle at the end';
  const { sections } = render(`# Guide\n\n## Long\n\n${long}\n`);
  assert.match(sections[0].text, /needle at the end$/);
});

test('an anchor that is not on the page it names is reported', () => {
  const built = new Map([['index.html', '<a href="docs/x.html#gone">x</a> <a href="docs/x.html#here">y</a>'], ['docs/x.html', '<h2 id="here">Here</h2>']]);
  const problems = missing(built);
  assert.ok(problems.some((p) => p.includes('#gone')), problems.join('\n'));
  assert.ok(!problems.some((p) => p.includes('#here')));
});

test('favicon.ico holds the three PNGs, and every icon link carries a version from its content', () => {
  const png = (n) => Buffer.from([0x89, 0x50, 0x4e, 0x47, n]);
  const out = ico([{ size: 16, data: png(1) }, { size: 48, data: png(2) }]);
  assert.equal(out.readUInt16LE(2), 1);
  assert.equal(out.readUInt16LE(4), 2);
  assert.equal(out.readUInt8(6), 16);
  assert.equal(out.readUInt32LE(6 + 12), 6 + 32);
  assert.deepEqual(out.subarray(out.readUInt32LE(22 + 12)), png(2));
  const { files: f, links } = icons();
  assert.deepEqual([...f.keys()].sort(), ['favicon-16.png', 'favicon-32.png', 'favicon-48.png', 'favicon.ico', 'favicon.svg']);
  for (const l of links) assert.match(l.href, /\?v=[0-9a-f]{10}$/);
});

test('the introduction is embedded on the home page when there is one, and is not a tutorial', () => {
  const v = (id, title) => ({ id, file: `tutorial-${id}.mp4`, title, description: `About ${title}.`, seconds: 84 });
  const without = HOME(context([v('walkthrough', 'All'), v('00-overview', 'Overview')]));
  assert.doesNotMatch(without, /id="intro"|tutorial-intro\.mp4/);
  assert.match(without, /href="tutorials\.html#00-overview">Watch the demo/);
  const vids = [v('walkthrough', 'All'), v('00-overview', 'Overview'), v('intro', 'Introduction')];
  const home = HOME(context(vids));
  assert.match(home, /href="#intro">Watch the introduction/);
  assert.match(home, /<section id="intro"[^>]*>[\s\S]*?releases\/download\/v[^"]+\/tutorial-intro\.mp4[\s\S]*?media\/intro\.en\.vtt/);
  assert.doesNotMatch(tutorials(context(vids)).body, /tutorial-intro\.mp4|id="intro"/);
});

// D-258: the README and the home page hold what a person using ResearchBase needs, lead to reporting a problem and to
// the known limitations, and stay short. Words are counted in the text a reader sees.
const words = (s) => s.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\]\([^)]*\)/g, ']').match(/[\p{L}\p{N}][\p{L}\p{N}’'.-]*/gu)?.length ?? 0;
export function d258(readme, home) {
  const problems = [];
  for (const [name, text, most, limits] of [['README', readme, 1100, /\(docs\/RELEASE_STATUS\.md#known-limitations\)/], ['home page', home, 1000, /href="docs\/release-status\.html#known-limitations"/]]) {
    if (!/github\.com\/[^/"\s)]+\/ResearchBase\/issues\/new/.test(text)) problems.push(`${name}: no link to report a problem`);
    if (!limits.test(text)) problems.push(`${name}: no link to the known limitations`);
    const n = words(text);
    if (n > most) problems.push(`${name}: ${n} words, more than ${most}`);
  }
  return problems;
}

test('the README and the home page stay short and lead to reporting a problem (D-258)', () => {
  // The README as the public repository holds it: here its replacement, in the public repository the file itself.
  const readme = source('README.md');
  const home = HOME(context([]));
  assert.deepEqual(d258(readme, home), []);
  // It notices each thing it is for.
  assert.match(d258(readme.replaceAll('/issues/new', '/issues'), home).join(), /README: no link to report a problem/);
  assert.match(d258(readme, home.replace(/<section id="help"[\s\S]*?<\/section>/, '').replaceAll('/issues/new', '/issues')).join(), /home page: no link to report a problem/);
  assert.match(d258(readme, home.replaceAll('#known-limitations', '')).join(), /home page: no link to the known limitations/);
  assert.match(d258(readme + ' word'.repeat(1100), home).join(), /README: \d+ words, more than 1100/);
});
