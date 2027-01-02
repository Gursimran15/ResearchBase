// ResearchBase's website: the download recommended for the visitor's system, the documentation's search, and the
// documentation's contents on a small screen. Every page works without it. It connects nowhere and stores nothing:
// the site's policy forbids both (tools/check_site.py), and it builds what it shows from text, never from HTML.
'use strict';


function el(tag, attrs, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
  for (const c of children) e.append(c);
  return e;
}

/** The visitor's system, as far as the browser tells it: windows, mac, linux, mobile or unknown. */
function system() {
  const ua = navigator.userAgent || '';
  const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  if (/Android|iPhone|iPad|iPod/i.test(ua) || (navigator.userAgentData && navigator.userAgentData.mobile)) return 'mobile';
  if (/Win/i.test(platform) || /Windows/i.test(ua)) return 'windows';
  if (/Mac/i.test(platform) || /Mac OS X/i.test(ua)) return navigator.maxTouchPoints > 1 ? 'mobile' : 'mac';
  if (/Linux|X11|CrOS/i.test(platform + ua)) return 'linux';
  return 'unknown';
}

function recommend() {
  const box = document.getElementById('recommend');
  const get = document.getElementById('get');
  if (!box || !get) return;
  // The links are the table's own: the file names are written in one place, the page.
  const file = (os) => { const a = document.querySelector(`tr[data-os="${os}"] a.file`); return a ? a.href : null; };
  const sums = document.getElementById('sums');
  const os = system();
  const mark = (...rows) => rows.forEach((r) => { const tr = document.querySelector(`tr[data-os="${r}"]`); if (tr) tr.classList.add('mine'); });
  const show = (text, links) => {
    const parts = [el('strong', {}, text), el('br'), ...links.filter(([, href]) => href).map(([label, href]) => el('a', { class: 'button', href }, label))];
    if (links.length && sums) parts.push(el('span', { class: 'small block muted' }, 'Compare the file with ', el('a', { href: sums.href }, 'SHA256SUMS.txt'), ' before the first start.'));
    box.replaceChildren(...parts);
    box.hidden = false;
  };
  // The hero's button leads to this box, with the checksum beside the file, whatever the system.
  if (os === 'windows') {
    get.textContent = 'Download for Windows';
    mark('windows');
    show('For this Windows computer: the installer.', [['Download the installer', file('windows')]]);
  } else if (os === 'mac') {
    // A browser on a Mac does not reliably say which chip it has: both are offered, the newer first.
    get.textContent = 'Download for Mac';
    mark('mac', 'mac-intel');
    show('For this Mac: choose by its chip. The Apple menu › About This Mac shows it.', [['Apple silicon (M1 and later)', file('mac')], ['Intel', file('mac-intel')]]);
  } else if (os === 'linux') {
    get.textContent = 'Download for Linux';
    mark('linux');
    show('For Debian, Ubuntu and related systems: the .deb package. For other distributions, the AppImage below.', [['Download the .deb package', file('linux')]]);
  } else if (os === 'mobile') {
    show('ResearchBase runs on desktop and laptop computers: Windows, macOS and Linux. The files below are for those.', []);
  }
}

/** The documentation's search, over the index the build wrote (docs/search-index.js). */
function search() {
  const form = document.querySelector('form.search');
  const input = document.getElementById('q');
  if (!form || !input || !globalThis.RB_SEARCH) return;
  form.hidden = false;
  // Inside the form, so the results show wherever the form does (also with the contents folded on a small screen).
  const list = el('ul', { class: 'results', id: 'search-results', hidden: '' });
  const status = el('p', { class: 'vh', role: 'status' });
  form.append(status, list);
  input.setAttribute('aria-controls', 'search-results');
  form.addEventListener('submit', (e) => { e.preventDefault(); const first = list.querySelector('a'); if (first) first.click(); });
  // One character for one: a match found in the normalised text is at the same place in the text itself.
  const norm = (s) => Array.from(s, (ch) => (ch.length > 1 ? ch : (ch.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '') || ch)[0])).join('');
  const pages = globalThis.RB_SEARCH.map((p) => ({ ...p, s: p.s.map((s) => ({ ...s, n: norm(`${s.h} ${s.x}`), nh: norm(s.h) })), nt: norm(p.t) }));
  const snippet = (text, words) => {
    const low = norm(text);
    let at = -1;
    for (const w of words) { at = low.indexOf(w); if (at >= 0) break; }
    const start = Math.max(0, at - 50);
    const part = text.slice(start, start + 160);
    const out = el('span', { class: 'snippet' });
    if (start > 0) out.append('…');
    let rest = part;
    while (rest) {
      const l = norm(rest);
      let best = -1, len = 0;
      for (const w of words) { const i = l.indexOf(w); if (i >= 0 && (best < 0 || i < best)) { best = i; len = w.length; } }
      if (best < 0) { out.append(rest); break; }
      out.append(rest.slice(0, best), el('mark', {}, rest.slice(best, best + len)));
      rest = rest.slice(best + len);
    }
    if (start + 160 < text.length) out.append('…');
    return out;
  };
  const run = () => {
    const words = norm(input.value).split(/\s+/).filter((w) => w.length > 1);
    list.replaceChildren();
    if (!words.length) { list.hidden = true; status.textContent = ''; return; }
    const hits = [];
    for (const p of pages) for (const s of p.s) {
      if (!words.every((w) => s.n.includes(w) || p.nt.includes(w))) continue;
      let score = 0;
      for (const w of words) score += (p.nt.includes(w) ? 4 : 0) + (s.nh.includes(w) ? 3 : 0) + (s.n.includes(w) ? 1 : 0);
      hits.push({ p, s, score });
    }
    hits.sort((a, b) => b.score - a.score);
    for (const { p, s } of hits.slice(0, 12)) {
      const a = el('a', { href: `${p.p}.html${s.a ? `#${s.a}` : ''}` }, el('span', { class: 'where' }, s.h ? `${p.t} › ${s.h}` : p.t), snippet(s.x || s.h, words));
      list.append(el('li', {}, a));
    }
    if (!hits.length) list.append(el('li', { class: 'none' }, 'Nothing found. Try fewer or other words.'));
    status.textContent = hits.length ? `${Math.min(hits.length, 12)} of ${hits.length} results shown` : 'Nothing found';
    list.hidden = false;
  };
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { input.value = ''; run(); } });
  const q = new URLSearchParams(location.search).get('q');
  if (q) { input.value = q; run(); }
}

/** On a small screen, the documentation's contents fold away behind a button. */
function contents() {
  const button = document.querySelector('.docnav-toggle');
  const nav = document.getElementById('docnav');
  if (!button || !nav) return;
  button.hidden = false;
  button.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    button.setAttribute('aria-expanded', String(open));
  });
}

recommend();
search();
contents();
