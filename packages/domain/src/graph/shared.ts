// What chosen papers have in common without any reference list (Run 4 W8, REQ-GRF-01, REQ-GRF-07): an author, a venue, and
// the words of their titles and abstracts. Worked out on this computer from what the library holds; nothing is sent, nothing kept.
import { normTitle } from '../biblio/zoteroPlan';
import type { Author, CitationEdge, Id } from '../types';

export interface PaperFacts { id: Id; title: string; abstract?: string; authors: readonly Author[]; venue: string }

/** Past so many papers with one author or venue, each is linked to the first of them only: a crowd of lines says nothing. */
export const ALL_PAIRS = 12;

/** One person however a list writes them: the family name and the first initial. A body (an organisation) by its whole name. */
export function personKey(a: Author): string | null {
  const family = normTitle(a.family);
  if (!family) return null;
  return a.corporate ? `org:${family}` : `${family}|${normTitle(a.given).charAt(0)}`;
}
const shortName = (a: Author) => (a.corporate || !a.given.trim() ? a.family : `${a.given.trim().charAt(0)}. ${a.family}`);

/** A venue that says something about a paper: not empty, and not a preprint server, where everyone publishes. */
export function venueKey(venue: string): string | null {
  const v = normTitle(venue);
  return v.length < 3 || /^(arxiv|corr|biorxiv|medrxiv|ssrn|preprints?|research square|techrxiv|chemrxiv|osf preprints)\b/.test(v) ? null : v;
}

/** Pairs of the papers in each group, all of them for a small group, else each to the first. */
function pairs(groups: Map<string, { ids: Id[]; name: string }>, kind: 'author' | 'venue', source: string, label: (names: string[]) => string): CitationEdge[] {
  const by = new Map<string, { from: Id; to: Id; names: string[] }>();
  for (const { ids, name } of groups.values()) {
    const list = [...new Set(ids)];
    if (list.length < 2) continue;
    const add = (a: Id, b: Id) => {
      const [from, to] = a < b ? [a, b] : [b, a];
      const k = `${from}\u0000${to}`;
      const was = by.get(k);
      if (!was) by.set(k, { from, to, names: [name] });
      else if (!was.names.includes(name)) was.names.push(name);
    };
    if (list.length <= ALL_PAIRS) list.forEach((a, i) => { for (const b of list.slice(i + 1)) add(a, b); });
    else for (const b of list.slice(1)) add(list[0]!, b);
  }
  return [...by.values()].sort((a, b) => (a.from + a.to < b.from + b.to ? -1 : 1))
    .map(({ from, to, names }) => ({ id: `${kind}:${from}:${to}`, from, to, kind, source, evidence: 'computed', score: names.length, label: label(names) }));
}

/** Papers by the same person, once per pair, naming whom they share. */
export function authorLinks(papers: readonly PaperFacts[]): CitationEdge[] {
  const groups = new Map<string, { ids: Id[]; name: string }>();
  for (const p of papers) for (const a of p.authors.slice(0, 50)) {
    const k = personKey(a);
    if (!k) continue;
    const g = groups.get(k) ?? { ids: [], name: shortName(a) };
    g.ids.push(p.id);
    groups.set(k, g);
  }
  return pairs(groups, 'author', 'their authors', (names) => `both by ${names.length > 2 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(' and ')}`);
}

/** Papers that appeared at the same place. */
export function venueLinks(papers: readonly PaperFacts[]): CitationEdge[] {
  const groups = new Map<string, { ids: Id[]; name: string }>();
  for (const p of papers) {
    const k = venueKey(p.venue);
    if (!k) continue;
    const g = groups.get(k) ?? { ids: [], name: p.venue.trim() };
    g.ids.push(p.id);
    groups.set(k, g);
  }
  return pairs(groups, 'venue', 'their venue', (names) => `both in ${names[0]}`);
}

/** Words that say nothing about what a paper is about. */
const LITTLE = new Set(('a an and are as at be based been but by can could do for from has have how in into is it its of on or our over such than that the their them these this those through to towards toward under up use used using via was we were what when where which while who why will with within without new novel paper study approach method methods results show propose proposed present').split(' '));
// As in the order of a search: “edges” is “edge”, “classes” is “class” (review R4-2-11).
const stem = (w: string) => w.replace(/isation/g, 'ization').replace(/ies$/, 'y').replace(/(ss|x|z|ch|sh)es$/, '$1').replace(/(ing|ed)$/, '').replace(/([^s])s$/, '$1').slice(0, 10);
/** The words of a text that count, each as its stem with how it was written first. */
export const spelled = (s: string): [string, string][] => normTitle(s).split(' ').filter((w) => w.length > 2 && !LITTLE.has(w) && !/^\d+$/.test(w)).map((w): [string, string] => [stem(w), w]).filter(([w]) => w.length > 2);
export const wordsOf = (s: string): string[] => spelled(s).map(([w]) => w);

/** So alike, from 0 to 1, two papers' words must be to be linked; and so many words they must share. */
export const WORDS_ALIKE = 0.2;
const WORDS_SHARED = 2;
/** More papers than these are not compared word by word: pairs grow as their square. */
export const MOST_COMPARED = 600;

/**
 * Papers whose titles and abstracts use the same words, weighed by how rare each word is among them (cosine of TF-IDF);
 * the title counts twice. Works without reference lists. Each link names the words that count most.
 */
export function wordLinks(papers: readonly PaperFacts[], alike = WORDS_ALIKE): CitationEdge[] {
  const some = papers.slice(0, MOST_COMPARED);
  if (some.length < 2) return [];
  const said = new Map<string, string>();
  const counts = some.map((p) => {
    const c = new Map<string, number>();
    for (const [w, as] of spelled(p.title)) { c.set(w, (c.get(w) ?? 0) + 2); if (!said.has(w)) said.set(w, as); }
    for (const [w, as] of spelled((p.abstract ?? '').slice(0, 20_000))) { c.set(w, (c.get(w) ?? 0) + 1); if (!said.has(w)) said.set(w, as); }
    return c;
  });
  const df = new Map<string, number>();
  for (const c of counts) for (const w of c.keys()) df.set(w, (df.get(w) ?? 0) + 1);
  // With two papers every shared word is in all of them: the plain weight of a word then counts.
  const idf = (w: string) => Math.log(1 + some.length / df.get(w)!);
  const vectors = counts.map((c) => { const v = new Map([...c].map(([w, n]) => [w, (1 + Math.log(n)) * idf(w)])); const norm = Math.hypot(...v.values()) || 1; return { v, norm }; });
  const out: CitationEdge[] = [];
  for (let i = 0; i < some.length; i++) {
    for (let j = i + 1; j < some.length; j++) {
      const [a, b] = [vectors[i]!, vectors[j]!];
      const shared = [...a.v.keys()].filter((w) => b.v.has(w));
      if (shared.length < WORDS_SHARED) continue;
      const score = shared.reduce((s, w) => s + a.v.get(w)! * b.v.get(w)!, 0) / (a.norm * b.norm);
      if (score < alike) continue;
      const [from, to] = some[i]!.id < some[j]!.id ? [some[i]!.id, some[j]!.id] : [some[j]!.id, some[i]!.id];
      const top = shared.sort((x, y) => a.v.get(y)! * b.v.get(y)! - a.v.get(x)! * b.v.get(x)! || (x < y ? -1 : 1)).slice(0, 3);
      out.push({ id: `words:${from}:${to}`, from, to, kind: 'similar', source: 'their words', evidence: 'computed', score: Math.round(score * 100) / 100, label: `words in common: ${top.map((w) => said.get(w) ?? w).join(', ')}` });
    }
  }
  return out.sort((x, y) => y.score! - x.score! || (x.id < y.id ? -1 : 1));
}
