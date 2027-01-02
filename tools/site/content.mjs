// The website's pages: the layout every page shares, the home page's text, the tutorials page, and the documentation's
// order (tools/site/build.mjs builds them). Written for researchers deciding whether to use ResearchBase: what it does
// first, the technical detail one link away. Every claim here must hold for the release the site names; what was
// tested, and what was not, is in docs/RELEASE_STATUS.md, which the site and the README both link to.

/** The documentation, by what a reader wants to do. `file` is the Markdown the page is made from. */
export const DOCS = [
  { title: 'Get started', pages: [
    { slug: 'quickstart', file: 'docs/USER_QUICKSTART.md', title: 'Quick start' },
    { slug: 'install', file: 'docs/INSTALL.md', title: 'Install and update' },
    { slug: 'release-status', file: 'docs/RELEASE_STATUS.md', title: 'What this release was tested on' },
    { slug: 'changelog', file: 'docs/CHANGELOG.md', title: 'Release notes' },
  ] },
  { title: 'Use ResearchBase', pages: [
    { slug: 'guide', file: 'docs/USER_GUIDE.md', title: 'User guide' },
    { slug: 'zotero', file: 'docs/ZOTERO.md', title: 'Zotero' },
    { slug: 'backups', file: 'docs/BACKUP_AND_RECOVERY.md', title: 'Backups and recovery' },
    { slug: 'troubleshooting', file: 'docs/TROUBLESHOOTING.md', title: 'Troubleshooting' },
  ] },
  { title: 'Research groups', pages: [
    { slug: 'shared-folder-groups', file: 'docs/SHARED_FOLDER_GROUPS.md', title: 'A group in a shared folder' },
    { slug: 'group-admin', file: 'docs/GROUP_ADMIN_GUIDE.md', title: 'Running a group on a server' },
    { slug: 'microsoft', file: 'docs/MICROSOFT_SETUP.md', title: 'Microsoft sign-in and storage' },
  ] },
  { title: 'Host a group server', pages: [
    { slug: 'self-hosting', file: 'docs/SELF_HOSTING.md', title: 'A server of your own' },
    { slug: 'cloudflare', file: 'docs/CLOUDFLARE_SETUP.md', title: 'A server at Cloudflare' },
  ] },
  { title: 'Privacy and security', pages: [
    { slug: 'privacy', file: 'docs/PRIVACY.md', title: 'Privacy' },
    { slug: 'security', file: 'docs/SECURITY.md', title: 'Security' },
  ] },
  { title: 'Developers', pages: [
    { slug: 'development', file: 'docs/DEVELOPMENT.md', title: 'Building and testing' },
    { slug: 'portable-format', file: 'docs/PORTABLE_FORMAT.md', title: 'The portable library format' },
    { slug: 'dependencies', file: 'docs/DEPENDENCIES.md', title: 'Dependencies' },
  ] },
];

/** The tutorial videos shown beside each documentation page. */
export const VIDEO_FOR = {
  quickstart: ['00-overview', '01-first-start'],
  install: ['01-first-start', '22-updates'],
  guide: ['02-import', '03-details', '04-reading', '05-citations', '06-discover', '07-graphs', '08-wiki-ideas', '09-ai', '11-settings'],
  backups: ['12-backups', '14-recovery'],
  troubleshooting: ['14-recovery'],
  'shared-folder-groups': ['19-folder-group', '20-folder-group-work', '21-internal-reading'],
  'group-admin': ['13-group-admin', '10-group-work', '18-joining', '17-keep-and-why', '16-shared-storage', '21-internal-reading'],
  privacy: ['09-ai', '15-ai-applications'],
};

const GH = (c) => `https://github.com/${c.REPO}`;
const time = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
const minutes = (s) => `${Math.round(s / 60)} min`;
/** At most `n` characters, cut between words. */
const words = (s, n) => (s.length <= n ? s : `${s.slice(0, s.lastIndexOf(' ', n - 1)).replace(/[,;:.]$/, '')}…`);

/** Every page: the same header, footer and policy. `depth` is how far below the site's root the page is. */
export function page(c, { title, description, body, depth = 0, current = '', search = false }) {
  const up = depth ? '../'.repeat(depth) : '';
  const nav = [['Features', `${up}index.html#features`, 'features'], ['Groups', `${up}index.html#groups`, 'groups'], ['Tutorials', `${up}tutorials.html`, 'tutorials'], ['Docs', `${up}docs/index.html`, 'docs']];
  // Videos come from the release on GitHub, and only when played; nothing else is loaded from elsewhere.
  // The policy tools/check_site.py requires, exactly (ADR 0066).
  const csp = `default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; media-src 'self' https://github.com/${c.REPO}/releases/download/ https://release-assets.githubusercontent.com https://objects.githubusercontent.com; base-uri 'none'; form-action 'none'`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>${c.escape(title)}</title>
<meta name="description" content="${c.escape(description)}">
${c.icons.map((i) => `<link rel="${i.rel}" href="${up}${i.href}"${i.type ? ` type="${i.type}"` : ''}${i.sizes ? ` sizes="${i.sizes}"` : ''}>`).join('\n')}
<link rel="stylesheet" href="${up}${c.css}">
${search ? `<script src="${up}docs/search-index.js" defer></script>\n` : ''}<script src="${up}${c.js}" defer></script>
</head>
<body data-version="${c.VERSION}" data-release="${c.RELEASE}">
<a class="skip" href="#main">Skip to the content</a>
<header class="top">
  <div class="wrap bar">
    <a class="brand" href="${up}index.html"><img src="${up}${c.logo}" width="28" height="28" alt=""> ResearchBase</a>
    <nav aria-label="Site">
      ${nav.map(([t, h, k]) => `<a href="${h}"${k === current ? ' aria-current="page"' : ''}>${t}</a>`).join('\n      ')}
      <a href="${GH(c)}" class="gh">GitHub</a>
    </nav>
    <a class="button small" href="${up}index.html#download">Download</a>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="foot">
  <div class="wrap cols">
    <div><p class="brand"><img src="${up}${c.logo}" width="22" height="22" alt=""> ResearchBase</p><p class="muted">A research library for your own computer, and a shared workspace for research groups. Free and open source under the <a href="${GH(c)}/blob/main/LICENSE">Apache License 2.0</a>.</p></div>
    <div><h2>Product</h2><ul><li><a href="${up}index.html#download">Download</a></li><li><a href="${up}tutorials.html">Tutorials</a></li><li><a href="${up}docs/changelog.html">Release notes</a></li><li><a href="${up}docs/release-status.html">What was tested</a></li></ul></div>
    <div><h2>Documentation</h2><ul><li><a href="${up}docs/quickstart.html">Quick start</a></li><li><a href="${up}docs/install.html">Install and update</a></li><li><a href="${up}docs/guide.html">User guide</a></li><li><a href="${up}docs/shared-folder-groups.html">Research groups</a></li></ul></div>
    <div><h2>Project</h2><ul><li><a href="${GH(c)}">Source on GitHub</a></li><li><a href="${GH(c)}/issues/new">Report a problem</a></li><li><a href="${up}docs/security.html">Security</a></li><li><a href="${up}docs/privacy.html">Privacy</a></li></ul></div>
  </div>
  <div class="wrap fine"><p>Version ${c.VERSION}. This site sets no cookies and has no analytics; GitHub serves it, under <a href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement">GitHub’s privacy statement</a>. Inspired by <a href="https://github.com/HongyuHe/Paperbraid">Paperbraid</a> and <a href="https://scholaris.study/">Scholaris</a>; no code or assets are copied from either.</p></div>
</footer>
</body>
</html>
`;
}

const picture = (up, name, alt, { eager = false } = {}) => `<picture>
      <source media="(prefers-color-scheme: dark)" srcset="${up}img/${name}-dark.webp">
      <img src="${up}img/${name}-light.webp" width="1600" height="900" alt="${alt}"${eager ? '' : ' loading="lazy"'} decoding="async">
    </picture>`;

function videoCard(c, v, up = '') {
  return `<li class="video-card">
        <a href="${up}tutorials.html#${v.id}"><img src="${up}media/${v.id}.jpg" width="960" height="540" alt="" loading="lazy" decoding="async">
        <span class="title">${c.escape(v.title)}</span></a>
        <p class="muted small">${time(v.seconds)}</p>
      </li>`;
}

function player(c, v, up = '') {
  return `<figure class="player">
        <video controls preload="none" poster="${up}media/${v.id}.jpg" width="1920" height="1080">
          <source src="${c.download(v.file)}" type="video/mp4">
          <track kind="captions" srclang="en" label="English" src="${up}media/${v.id}.en.vtt" default>
        </video>
        <figcaption><a href="${c.download(v.file)}">Download the video</a> (MP4, with captions and chapters inside) · ${time(v.seconds)}</figcaption>
      </figure>`;
}

function downloads(c) {
  return c.DOWNLOADS.map((d) => `<tr data-os="${d.os}">
          <th scope="row">${c.escape(d.system)}<span class="muted small block">${c.escape(d.arch)}</span></th>
          <td>${d.files.map((f) => `<a class="file" href="${c.download(f.file)}">${c.escape(f.label)}</a>${f.note ? `<span class="muted small block">${f.note.startsWith('sudo ') ? `<code>${c.escape(f.note)}</code>` : c.escape(f.note)}</span>` : ''}`).join('\n            ')}</td>
          <td class="small">${c.escape(d.first)}</td>
        </tr>`).join('\n        ');
}

export function HOME(c) {
  const v = (id) => c.videos.find((x) => x.id === id);
  const walk = v('walkthrough');
  const intro = v('intro');
  const shown = ['00-overview', '04-reading', '19-folder-group', '09-ai'].map(v).filter(Boolean);
  const body = `
  <section class="hero">
    <div class="wrap">
      <p class="eyebrow">Free and open source · Windows, macOS and Linux</p>
      <h1>Read, understand and connect your research.</h1>
      <p class="lead">Organize papers, annotate PDFs, explore how they connect and work with your research group. Your library stays on your own computer, and you share only what you choose.</p>
      <p class="actions">
        <a class="button" id="get" href="#download">Download ResearchBase</a>
        <a class="button ghost" href="${intro ? '#intro' : 'tutorials.html#00-overview'}">${intro ? 'Watch the introduction' : 'Watch the demo'}</a>
        <a class="button ghost" href="${GH(c)}">GitHub</a>
      </p>
      <p class="muted small" id="get-note">Version ${c.VERSION}, a release candidate. No account needed. <a href="#download">All systems and files</a></p>
    </div>
    <div class="wrap shot">
      ${picture('', 'reader', 'A paper open in ResearchBase: highlights of different kinds in the text, a note beside a passage, and the paper’s notes listed on the right.', { eager: true })}
    </div>
  </section>

  ${intro ? `<section id="intro" class="wrap section intro" aria-labelledby="intro-title">
    <h2 id="intro-title">See it at work</h2>
    <p class="lead narrow">${c.escape(intro.description)}</p>
    ${player(c, intro)}
  </section>

  ` : ''}<section id="features" class="wrap section">
    <h2>Your papers, your reading and your thinking, together</h2>

    <div class="feature">
      <div class="text">
        <h3>Read with purpose</h3>
        <p>Highlight passages by kind, such as a claim, evidence or an assumption, keep notes beside them, and follow a guided three-pass reading.</p>
        <p><a href="docs/guide.html">Reading and marking</a></p>
      </div>
      ${picture('', 'reader-marks', 'Selecting a passage shows its actions: highlight by kind, underline, add a note, keep as a nugget, copy with citation.')}
    </div>

    <div class="feature flip">
      <div class="text">
        <h3>A library that stays yours</h3>
        <p>Import PDFs, BibTeX and RIS files, papers by DOI or arXiv ID, or your Zotero library. Organize them in projects, folders and tags, and search the full text.</p>
        <p><a href="docs/guide.html">The library</a> · <a href="docs/zotero.html">Zotero</a></p>
      </div>
      ${picture('', 'library', 'The library: all papers, with their authors, years and reading state.')}
    </div>

    <div class="feature">
      <div class="text">
        <h3>See how papers connect</h3>
        <p>A citation graph of your papers, and Discover to find related ones in public scholarly services, only when you search.</p>
        <p><a href="tutorials.html#07-graphs">Graphs</a> · <a href="tutorials.html#06-discover">Discover</a></p>
      </div>
      ${picture('', 'graph', 'The graph of the library: papers as points, with lines for citations and other links between them.')}
    </div>

    <div class="feature flip">
      <div class="text">
        <h3>Keep what you learn</h3>
        <p>Linked wiki pages, research ideas with the papers they rest on, and citations for LaTeX and other reference managers.</p>
        <p><a href="tutorials.html#08-wiki-ideas">Wiki and ideas</a> · <a href="tutorials.html#05-citations">Citations</a></p>
      </div>
      ${picture('', 'wiki', 'A wiki page of your own, with a formula and links to other pages.')}
    </div>

    <div class="feature">
      <div class="text">
        <h3>AI, only if you want it</h3>
        <p>Off until you turn it on. You choose the model, one on your own computer included, and can see each request before it is sent.</p>
        <p><a href="tutorials.html#09-ai">AI in ResearchBase</a> · <a href="docs/privacy.html">Privacy</a></p>
      </div>
      ${picture('', 'ai', 'Settings, AI and privacy: AI is off, with the choice of a model on this computer, an institution’s server or a cloud service.')}
    </div>

    <ul class="facts">
      <li><strong>Works offline.</strong> No account or network needed for your own work.</li>
      <li><strong>Private by default.</strong> No statistics; nothing leaves your computer unless you ask.</li>
      <li><strong>Yours to keep.</strong> Backups, with encrypted copies in a second place, an open format, and exports.</li>
    </ul>
  </section>

  <section id="groups" class="band">
    <div class="wrap section">
      <h2>Read together with your group</h2>
      <p class="lead narrow">Share projects, papers, notes and wiki pages, while your own library and private notes stay on your computer. Work goes on offline.</p>
      <div class="two">
        <div class="option">
          <h3>In a folder you already share</h3>
          <p>Google Drive, OneDrive, SharePoint or a network folder. No server to run; ResearchBase encrypts what it puts there.</p>
          <p><a href="docs/shared-folder-groups.html">Set up a group in a shared folder</a></p>
        </div>
        <div class="option">
          <h3>Through a group server</h3>
          <p>A server your group sets up, for an access log and stricter rules for files and AI.</p>
          <p><a href="docs/group-admin.html">Run a group on a server</a></p>
        </div>
      </div>
      ${picture('', 'group', 'Creating a group in a shared folder: the choice of Google Drive, OneDrive, SharePoint or a network folder, and the steps.')}
    </div>
  </section>

  <section id="tutorials" class="wrap section">
    <h2>Learn it by watching</h2>
    <p class="lead narrow">Short narrated videos with captions, recorded from the application with invented data.</p>
    <ul class="video-grid">
      ${shown.map((x) => videoCard(c, x)).join('\n      ')}
    </ul>
    <p><a class="button ghost" href="tutorials.html">All videos</a></p>
  </section>

  <section id="download" class="band">
    <div class="wrap section">
      <h2>Download</h2>
      <p class="lead narrow">Version ${c.VERSION} is a release candidate: tested automatically on Windows, macOS and Linux, but not yet tried by hand, and never by hand on a Mac. Keep copies of your papers elsewhere too. <a href="docs/release-status.html#known-limitations">Known limitations</a>.</p>
      <p id="recommend" class="recommend" hidden></p>
      <div class="table">
      <table class="downloads">
        <thead><tr><th scope="col">System</th><th scope="col">Files</th><th scope="col">The first start</th></tr></thead>
        <tbody>
        ${downloads(c)}
        </tbody>
      </table>
      </div>
      <p class="small">The files are not code-signed by Apple or Microsoft yet, so the first start shows a warning. You can check a file against <a id="sums" href="${c.download('SHA256SUMS.txt')}">SHA256SUMS.txt</a> first. Step by step: <a href="docs/install.html">Install and update</a>. Earlier versions: <a href="${GH(c)}/releases">releases on GitHub</a>.</p>
      <p>Installed? The <a href="docs/quickstart.html">quick start</a> takes you to your first paper in a few minutes.</p>
    </div>
  </section>

  <section id="faq" class="wrap section">
    <h2>Questions</h2>
    <div class="faq">
      <details><summary>Is ResearchBase free?</summary><p>Yes. It is open source under the Apache License 2.0, with no paid tier and no account.</p></details>
      <details><summary>Where is my library stored?</summary><p>In a folder of your user account on your computer. Keep it out of folders that OneDrive, Dropbox or similar services synchronize; use backups for copies.</p></details>
      <details><summary>Does my library follow me to my other computers?</summary><p>No. Your own library stays on the computer where it is; a group’s shared papers are exchanged, your own are not. To move your library, make a backup and restore it on the other computer.</p></details>
      <details><summary>Do I need AI, or an internet connection?</summary><p>No. Only online lookups, discovery, cloud AI, updates and group exchange go online.</p></details>
      <details><summary>Why does my computer warn when I first start it?</summary><p>The files are not code-signed yet. <a href="docs/install.html">Install and update</a> shows what to do on each system.</p></details>
    </div>
  </section>

  <section id="help" class="wrap section help">
    <h2>Something not working?</h2>
    <p class="actions"><a class="button" href="${GH(c)}/issues/new">Report a problem on GitHub</a> <a class="button ghost" href="docs/troubleshooting.html">Troubleshooting</a></p>
    <p class="muted small">Say what you did and what happened, with the version from <em>Settings › About</em>, and leave out your papers and notes. A security problem goes privately: see <a href="docs/security.html">Security</a>.</p>
  </section>`;
  return page(c, { title: 'ResearchBase: read, understand and connect your research', description: 'A free, open-source research library for your own computer and a shared workspace for research groups: papers, PDF annotation, citation graphs, a wiki, groups through a shared folder or a server, and AI only if you want it.', body });
}

export function tutorials(c) {
  const walk = c.videos.find((v) => v.id === 'walkthrough');
  const rest = c.videos.filter((v) => v.id !== 'walkthrough' && v.id !== 'intro');
  const body = `
  <section class="wrap section">
    <h1>Tutorials</h1>
    <p class="lead narrow">Narrated tutorials, recorded from the application with invented example data. Each has captions and chapters, and is a file of the release on GitHub: it starts loading from GitHub only when you press play.</p>
    <nav class="toc-inline" aria-label="Tutorials">
      <ul>${rest.map((v) => `<li><a href="#${v.id}">${c.escape(v.title)}</a></li>`).join('')}</ul>
    </nav>
    ${walk ? `<article id="walkthrough" class="tutorial wide"><h2>The complete walkthrough</h2>${walk.description ? `<p class="muted">${c.escape(walk.description)}</p>` : `<p class="muted">All the tutorials below in one file, with a chapter for each.</p>`}${player(c, walk)}</article>` : ''}
    <div class="tutorial-grid">
    ${rest.map((v) => `<article id="${v.id}" class="tutorial">
      <h2>${c.escape(v.title)}</h2>
      <p class="muted">${c.escape(v.description)}</p>
      ${player(c, v)}
    </article>`).join('\n    ')}
    </div>
  </section>`;
  return { title: 'Tutorials · ResearchBase', description: 'Narrated video tutorials of ResearchBase, and a complete walkthrough.', body, current: 'tutorials' };
}

function sidebar(current) {
  return `<nav class="docnav" aria-label="Documentation">
      <form class="search" role="search" hidden><label for="q" class="vh">Search the documentation</label><input id="q" name="q" type="search" placeholder="Search the documentation" autocomplete="off"></form>
      ${DOCS.map((g) => `<p class="group">${g.title}</p><ul>${g.pages.map((p) => `<li><a href="${p.slug}.html"${p.slug === current ? ' aria-current="page"' : ''}>${p.title}</a></li>`).join('')}</ul>`).join('\n      ')}
    </nav>`;
}

export function doc(c, { p, d, prev, next, vs }) {
  const body = `
  <div class="wrap docs">
    <button class="docnav-toggle" type="button" aria-expanded="false" aria-controls="docnav" hidden>Contents</button>
    <div id="docnav">${sidebar(p.slug)}</div>
    <article class="doc">
      <p class="crumb muted small">${c.escape(p.group)}</p>
      <h1>${c.escape(p.title)}</h1>
      ${d.toc.filter((t) => t.depth === 2).length > 2 ? `<details class="onpage"><summary>On this page</summary><ul>${d.toc.filter((t) => t.depth === 2).map((t) => `<li><a href="#${t.id}">${c.escape(t.text)}</a></li>`).join('')}</ul></details>` : ''}
      <div class="prose">
${d.html}
      </div>
      ${vs.length ? `<section class="videos" aria-labelledby="watch"><h2 id="watch">Watch it</h2>${vs.map((v) => `<h3>${c.escape(v.title)}</h3>${player(c, v, '../')}`).join('\n')}</section>` : ''}
      <p class="source small muted">This page is made from <a href="${c.BLOB}/${p.file}">${p.file}</a> on GitHub.</p>
      <nav class="pager" aria-label="Previous and next">
        ${prev ? `<a class="prev" href="${prev.slug}.html"><span class="muted small">Previous</span>${c.escape(prev.title)}</a>` : '<span></span>'}
        ${next ? `<a class="next" href="${next.slug}.html"><span class="muted small">Next</span>${c.escape(next.title)}</a>` : '<span></span>'}
      </nav>
    </article>
  </div>`;
  return { title: `${p.title} · ResearchBase documentation`, description: words(d.intro, 160), body, depth: 1, current: 'docs', search: true };
}

export function docsIndex(c) {
  const body = `
  <div class="wrap docs">
    <button class="docnav-toggle" type="button" aria-expanded="false" aria-controls="docnav" hidden>Contents</button>
    <div id="docnav">${sidebar('')}</div>
    <article class="doc">
      <h1>Documentation</h1>
      <p class="lead">Start with the quick start, then the user guide. Groups, hosting and development each have their own guides. Search looks through the text of every guide.</p>
      <div class="doc-groups">
      ${DOCS.map((g) => `<section><h2>${g.title}</h2><ul>${g.pages.map((p) => `<li><a href="${p.slug}.html">${p.title}</a></li>`).join('')}</ul></section>`).join('\n      ')}
      </div>
      <p class="small muted">Every page here is made from a Markdown file in the repository’s <a href="${c.BLOB}/docs">docs folder</a>, the same text GitHub shows. The application’s Help includes the main guides, so they open without a network.</p>
    </article>
  </div>`;
  return { title: 'Documentation · ResearchBase', description: 'Guides for installing and using ResearchBase, running a research group, hosting a group server and developing ResearchBase.', body, depth: 1, current: 'docs', search: true };
}
