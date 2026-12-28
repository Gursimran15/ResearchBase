import type { Id, WikiPage } from '../types';

/**
 * Wiki links (REQ-WIKI-01/03). Links are written [[Title]] or [[Title|label]], links to papers [[paper:id]] or
 * [[paper:id#p2]], embeds with ! before them. Backlinks are computed; a rename rewrites the links that led to the
 * page. What stands in code or in a formula is shown as it is and is no link.
 *
 * Every question about all pages is asked often, so what it needs is worked out once for each state of them: pages and
 * lists of pages are never changed in place, a changed page is a new object.
 */

const LINK = /(!?)\[\[([^\]|#\0]+)(#[^\]|\0]+)?(?:\|([^\]]+))?\]\]/g;

export interface ParsedLink {
  embed: boolean;
  target: string;
  fragment: string | null;
  label: string | null;
  index: number;
  length: number;
}

const blank = (s: string) => s.replace(/[^\n]/g, '\0');

/** Whichever begins first holds the others, as on the page shown: a link, code, or a formula. */
// An escaped sign (review R4-2-01) opens no code, no formula and no link (R4-2b-02): it is blanked like code, and its place kept.
const FIRST = /(!?\[\[[^\]|#]+(?:#[^\]|]+)?(?:\|[^\]]+)?\]\])|(\\[!-/:-@[-`{-~])|`[^`]+`|(?<!\\)\$(?!\s)[^$\n]*[^\s$\\]\$(?!\d)/g;

/** The text with everything in code and formulas replaced by signs of the same length, so that places stay the same. */
function plainText(body: string): string {
  let inside: '' | '```' | '$$' = '';
  return body.split('\n').map((l) => {
    const t = l.trim();
    if (inside) {
      if (inside === '```' ? t.startsWith('```') : t.includes('$$')) inside = '';
      return blank(l);
    }
    if (t.startsWith('```')) inside = '```';
    else if (t.startsWith('$$') && !(t.length >= 4 && t.endsWith('$$'))) inside = '$$';
    if (inside || t.startsWith('$$')) return blank(l);
    return l.replace(FIRST, (m, link?: string) => (link ? m : blank(m)));
  }).join('\n');
}

/** What is worked out from something that does not change, kept as long as that is. */
function once<K extends object, V>(work: (k: K) => V): (k: K) => V {
  const kept = new WeakMap<K, { v: V }>();
  return (k) => {
    let x = kept.get(k);
    if (!x) kept.set(k, (x = { v: work(k) }));
    return x.v;
  };
}

/** Its links, worked out once for each state of it. */
export const linksOf = once((p: WikiPage) => parseLinks(p.body));
/** Where a mention can stand: outside code, formulas, links and addresses. */
const wordsOf = once((p: WikiPage) => wordsIn(p.body));

export function parseLinks(body: string): ParsedLink[] {
  return [...plainText(body).matchAll(LINK)].map((m) => ({
    embed: m[1] === '!',
    target: m[2]!.trim(),
    fragment: m[3] ? m[3].slice(1) : null,
    // As it stands, with code in it.
    label: m[4] === undefined ? null : body.slice(m.index + m[0].length - 2 - m[4].length, m.index + m[0].length - 2),
    index: m.index,
    length: m[0].length,
  }));
}

const PAPER = 'paper:';
/** The paper a link leads to, or null when it leads to a page. */
export const paperOf = (target: string): Id | null => (target.startsWith(PAPER) ? target.slice(PAPER.length).trim() : null);

/** The pages that link to one of these papers (Run 4 W9): a paper and the ones merged into it. */
export const pagesOnPapers = (pages: readonly WikiPage[], workIds: ReadonlySet<Id>): WikiPage[] =>
  pages.filter((p) => linksOf(p).some((l) => { const id = paperOf(l.target); return id !== null && workIds.has(id); }));

const norm = (title: string): string => title.trim().toLowerCase();
/** The text with other words for some of its links; null keeps a link as it is. */
export function replaceLinks(body: string, by: (l: ParsedLink) => string | null): string {
  let out = '';
  let at = 0;
  for (const l of parseLinks(body)) {
    const x = by(l);
    if (x === null) continue;
    out += body.slice(at, l.index) + x;
    at = l.index + l.length;
  }
  return out + body.slice(at);
}

type Audience = WikiPage['audience'];
const same = (a: Audience, b: Audience) => (a.kind === 'project' ? b.kind === 'project' && a.projectId === b.projectId : b.kind === 'private');

const keyOf = (a: Audience) => (a.kind === 'project' ? a.projectId : '');
/** The first page of each title, for each audience and for all. */
const titlesOf = once((pages: readonly WikiPage[]) => {
  const here = new Map<string, WikiPage>();
  const all = new Map<string, WikiPage>();
  for (const p of pages) {
    const t = norm(p.title);
    const k = `${keyOf(p.audience)}\n${t}`;
    if (!here.has(k)) here.set(k, p);
    if (!all.has(t)) all.set(t, p);
  }
  return { here, all };
});

/** The page with this title among those of one audience: there a title stands once. */
export const pageIn = (pages: readonly WikiPage[], title: string, audience: Audience): WikiPage | undefined =>
  titlesOf(pages).here.get(`${keyOf(audience)}\n${norm(title)}`);

/**
 * The page a title leads to, read on a page of this audience. One's own pages lead to each other first and then to
 * shared ones. A shared page leads only to pages of its project: the other members have no other.
 */
export const findPageByTitle = (pages: readonly WikiPage[], title: string, from: Audience = { kind: 'private' }): WikiPage | undefined =>
  pageIn(pages, title, from) ?? (from.kind === 'private' ? titlesOf(pages).all.get(norm(title)) : undefined);

const leadsTo = (pages: readonly WikiPage[], from: WikiPage, target: WikiPage) => {
  const title = norm(target.title);
  return (l: ParsedLink) => paperOf(l.target) === null && norm(l.target) === title && findPageByTitle(pages, l.target, from.audience)?.id === target.id;
};

const linkingTo = once((pages: readonly WikiPage[]) => {
  const out = new Map<Id, Set<WikiPage>>();
  for (const p of pages) for (const l of linksOf(p)) {
    const to = paperOf(l.target) === null ? findPageByTitle(pages, l.target, p.audience) : undefined;
    if (!to || to.id === p.id) continue;
    const from = out.get(to.id);
    if (from) from.add(p);
    else out.set(to.id, new Set([p]));
  }
  return out;
});

export const backlinks = (pages: readonly WikiPage[], target: WikiPage): WikiPage[] => [...(linkingTo(pages).get(target.id) ?? [])];

const wordsIn = (body: string) => plainText(body).replace(LINK, blank).replace(/\[[^\]]*\]\([^)]*\)|https?:\/\/\S+/g, blank);

/** The first place where a title stands as words of its own, outside code, formulas and links. */
function mention(body: string, title: string, plain = wordsIn(body)): { at: number; text: string } | null {
  const t = title.trim();
  // A title of an older library that no link can hold cannot be linked.
  if (t.length < 3 || !holdable(t)) return null;
  const m = new RegExp(`(?<![\\p{L}\\p{N}_])${t.replace(/[\\^$.*+?()[\]{}|/-]/g, (c) => (c === '-' ? '\\x2d' : `\\${c}`))}(?![\\p{L}\\p{N}_])`, 'iu').exec(plain);
  return m && { at: m.index, text: body.slice(m.index, m.index + m[0].length) };
}

/** Pages that name this one in plain text, do not link it, and could. */
export function unlinkedMentions(pages: readonly WikiPage[], target: WikiPage): WikiPage[] {
  const linked = linkingTo(pages).get(target.id);
  return pages.filter((p) => p.id !== target.id && !linked?.has(p) && findPageByTitle(pages, target.title, p.audience)?.id === target.id
    && mention(p.body, target.title, wordsOf(p)) !== null);
}

/** The text with the first mention of a title made a link; null when there is none. */
export function linkMention(body: string, title: string): string | null {
  const m = mention(body, title);
  return m && `${body.slice(0, m.at)}[[${title}${m.text === title ? '' : `|${m.text}`}]]${body.slice(m.at + m.text.length)}`;
}

/** Links rewritten after a rename, given the pages as they were. Returns only the pages that changed. */
export function renameLinks(pages: readonly WikiPage[], pageId: Id, newTitle: string): WikiPage[] {
  const target = pages.find((p) => p.id === pageId);
  if (!target) return [];
  return pages.flatMap((p) => {
    const here = leadsTo(pages, p, target);
    const body = replaceLinks(p.body, (l) => (here(l) ? `${l.embed ? '!' : ''}[[${newTitle}${l.fragment === null ? '' : `#${l.fragment}`}${l.label === null ? '' : `|${l.label}`}]]` : null));
    return body === p.body ? [] : [{ ...p, body }];
  });
}

export function missingTargets(pages: readonly WikiPage[], page: WikiPage): string[] {
  return linksOf(page).filter((l) => !l.embed && paperOf(l.target) === null && !findPageByTitle(pages, l.target, page.audience)).map((l) => l.target);
}

/** The page that already has this title, for the same readers. */
export const pageCalled = (pages: readonly WikiPage[], page: { id?: Id; audience: Audience }, title: string): WikiPage | undefined =>
  pages.find((p) => p.id !== page.id && norm(p.title) === norm(title.trim()) && same(p.audience, page.audience));

const holdable = (title: string) => !/[[\]|#\n]/.test(title) && paperOf(title) === null;

/** Why a page cannot have this title, or null. Links are written with titles, so they must be able to hold it. */
export function titleProblem(pages: readonly WikiPage[], page: { id?: Id; audience: Audience }, title: string): string | null {
  const t = title.trim();
  if (!t) return 'Give the page a title.';
  if (!holdable(t)) return 'A title cannot hold [ ] | # or begin with “paper:”, because links to the page could not be written. Choose another title.';
  return pageCalled(pages, page, t) ? 'A page with this title already exists. Choose another title.' : null;
}

const ABC = new Intl.Collator();
const childrenOf = once((pages: readonly WikiPage[]) => {
  const out = new Map<Id, WikiPage[]>();
  for (const p of pages) if (p.parentId) {
    const l = out.get(p.parentId);
    if (l) l.push(p);
    else out.set(p.parentId, [p]);
  }
  return out;
});

/** The page and everything below it. Ends also where an old library holds a circle. */
export function pageAndBelow(pages: readonly WikiPage[], id: Id): Set<Id> {
  const out = new Set([id]);
  const under = childrenOf(pages);
  // A set gives also what is added while it is walked through.
  for (const x of out) for (const p of under.get(x) ?? []) out.add(p.id);
  return out;
}

/** The pages this one can stand under, by title. */
export function pagesAbove<P extends WikiPage>(pages: readonly P[], page: WikiPage): P[] {
  const below = pageAndBelow(pages, page.id);
  return pages.filter((p) => !below.has(p.id) && same(p.audience, page.audience)).sort((a, b) => ABC.compare(a.title, b.title));
}

/** Why a page cannot stand under another, or null. `id` is missing for a new page. */
export function parentProblem(pages: readonly WikiPage[], page: { id?: Id; audience: Audience }, parentId: Id | null): string | null {
  if (parentId === null) return null;
  const parent = pages.find((p) => p.id === parentId);
  if (!parent) return 'The page above is not there any more. Choose another.';
  if (!same(parent.audience, page.audience)) return 'A page can stand only under one that the same people see. Choose another page above it.';
  return page.id && pageAndBelow(pages, page.id).has(parentId) ? 'A page cannot stand under itself or a page below it. Choose another page above it.' : null;
}

/**
 * The pages in the order of their tree, each with its depth. A page whose place is lost stands at the top, and one in
 * a circle of an old library is there once. With `show`, only pages it takes and those above them.
 */
export function pageTree<P extends WikiPage>(pages: readonly P[], show: (p: P) => boolean = () => true): { page: P; depth: number }[] {
  const sorted = [...pages].sort((a, b) => ABC.compare(a.title, b.title));
  const known = new Set(pages.map((p) => p.id));
  const below = new Map<Id, P[]>();
  for (const p of sorted) if (p.parentId) { const l = below.get(p.parentId); if (l) l.push(p); else below.set(p.parentId, [p]); }
  const seen = new Set<Id>();
  const walk = (page: P, depth: number): { page: P; depth: number }[] => {
    if (seen.has(page.id)) return [];
    seen.add(page.id);
    const under = (below.get(page.id) ?? []).flatMap((p) => walk(p, depth + 1));
    return under.length || show(page) ? [{ page, depth }, ...under] : [];
  };
  return [...sorted.filter((p) => !p.parentId || !known.has(p.parentId)), ...sorted].flatMap((p) => walk(p, 0));
}

/** A title made of words that links can hold. */
export const linkableTitle = (title: string): string => title.replace(/[[\]|#\s]+/g, ' ').replace(/^\s*(paper:\s*)+/, '').trim();
