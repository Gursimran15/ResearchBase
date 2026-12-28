import type { Id } from '../types';

/**
 * What a reader already has in their library for another paper (READ-PRIN-02): the papers that have to do with it and
 * what the reader wrote about them. Found by plain rules, without AI and without a network; the reader is told why
 * each paper is there.
 */
export type RelatedWhy = 'linked' | 'cited' | 'tag' | 'project' | 'words';
export interface RelatedItem {
  kind: 'nugget' | 'note' | 'highlight' | 'five-c' | 'rebuild' | 'link' | 'problem';
  /** The reader's own words, or the passage they marked when they wrote nothing beside it. */
  text: string;
  quote?: string;
  page?: number;
  /** Other papers and projects it is about too: it goes nowhere their rules forbid. */
  about?: Id[];
}
export interface RelatedPaper {
  workId: Id;
  title: string;
  year: number | null;
  why: RelatedWhy[];
  /** Words both have, the rarest first. */
  words: string[];
  items: RelatedItem[];
  /** How many more the reader wrote about it. */
  more: number;
  /** Terms the reader marked as known there. */
  known: string[];
  /** Of those a model named with notes about other papers: which papers, by the term. */
  termAbout?: Record<string, Id[]>;
}
export interface ReaderContext {
  papers: RelatedPaper[];
  /** Every term the reader marked as known for another paper, by its identifier. */
  known: { bgId: string; workId: Id; title: string }[];
}

export interface RelatedTo {
  title: string;
  abstract: string;
  tags: readonly Id[];
  projects: readonly Id[];
  /** The text of the paper, where it was read: its list of references is in it. */
  text: string;
}
export interface RelatedCandidate extends Pick<RelatedPaper, 'workId' | 'title' | 'year' | 'known' | 'termAbout'> {
  doi?: string;
  abstract: string;
  tags: readonly Id[];
  projects: readonly Id[];
  /** The reader linked the two papers themselves. */
  linked?: boolean;
  items: readonly RelatedItem[];
}

export const RELATED = { papers: 8, items: 6, words: 5, chars: 600 } as const;

/** Words that say nothing about what a paper is about. */
const COMMON = new Set(('about above across after also among analysis approach approaches based been before being between both could data does during each effect effects efficient evaluation ' +
  'evidence existing experiment experimental first found framework from general give given have high however important improve improved improving including into introduction its large less many may method ' +
  'methods model models more most much multiple need novel number only other over paper papers performance possible present presents problem problems propose proposed provide provides recent related research result ' +
  'results same several show shown shows significant simple since small some state studies study such system systems technique techniques than that their them then there these they this those through time toward towards ' +
  'under used using very well what when where whether which while will with within without work works would your').split(' '));

const plain = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
/** Letters and digits only: so a title looks the same in every print, also where a line or a word is broken. */
const letters = (s: string) => plain(s).replace(/[^\p{L}\p{N}]+/gu, '');
/** Shorter titles stand in many texts by chance. */
const TITLE = 20;

/** Most texts are plain ASCII, where the simple pattern finds the same in less time. */
const tokens = (s: string): string[] => (/^[\x00-\x7f]*$/.test(s) ? s.toLowerCase().match(/[a-z][a-z0-9]*/g) : plain(s).match(/\p{L}[\p{L}\p{N}]*/gu)) ?? [];
/** One form for singular and plural. */
export const wordForm = (w: string) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

/** The words of a text that say what it is about, one form for singular and plural. */
export function wordsOf(s: string): Set<string> {
  return new Set(tokens(s).filter((w) => w.length >= (/^[a-z0-9]+$/.test(w) ? 4 : 2) && !COMMON.has(w)).map(wordForm));
}
/** A word as it stands in the text, for one of `wordsOf`: what is quoted is never the form it was compared in. */
export function asWritten(s: string, word: string): string {
  const all = tokens(s);
  const i = all.findIndex((w) => wordForm(w) === word);
  if (i < 0) return word;
  // With its accents, in small letters.
  const there = all[i] !== undefined && /[^\x00-\x7f]/.test(s) ? s.normalize('NFC').match(/\p{L}[\p{L}\p{N}\p{M}]*/gu)?.[i] : undefined;
  return there !== undefined && plain(there) === all[i] ? there.toLowerCase() : all[i]!;
}

/** Which of these words a text has. Nothing else of it matters, and a library has many texts. */
function wordsIn(s: string, of: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const w of tokens(s)) {
    const f = wordForm(w);
    if (of.has(f)) out.add(f);
  }
  return out;
}

/** Identifiers in a text: without the spaces where a line ends, each with where its characters stand. */
function doisIn(s: string): { raw: string; chars: string; at: number[] }[] {
  const lower = s.toLowerCase();
  return [...lower.matchAll(/1\s*0\s*\.(?:\s*\d){4}/g)].map((m) => {
    const raw = lower.slice(m.index, m.index + 400);
    const at = [...raw.matchAll(/\S/g)].map((c) => c.index);
    return { raw, chars: at.map((i) => raw[i]!).join(''), at };
  });
}
/** Whether an identifier goes on here: in `10.1/abcd` or `10.1/abc.suppl` the shorter one is not named (review M34-06). */
const goesOn = (rest: string) => /^(?:[-._/:]*[\p{L}\p{N}]|[-_/]\s)/u.test(rest);

const said = (i: RelatedItem) => `${i.text}\n${i.quote ?? ''}`;
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** The papers that have to do with another, the nearest first. */
export function relatedPapers(to: RelatedTo, candidates: readonly RelatedCandidate[]): RelatedPaper[] {
  const title = wordsOf(to.title);
  const subject = new Set([...title, ...wordsOf(to.abstract)]);
  const own = letters(to.title);
  const text = letters(to.text);
  const dois = doisIn(to.text);
  const read = candidates.map((c) => {
    const all = [c.title, c.abstract, ...c.known, ...c.items.map(said)].join('\n');
    return { c, heads: wordsIn(c.title, subject), all: wordsIn(all, subject) };
  });
  const seen = new Map<string, number>();
  for (const w of subject) seen.set(w, read.reduce((n, r) => n + (r.all.has(w) ? 1 : 0), 0));
  const weight = (w: string) => Math.log(1 + candidates.length / seen.get(w)!);

  const found: { score: number; c: RelatedCandidate; why: RelatedWhy[]; words: string[] }[] = [];
  for (const { c, heads, all } of read) {
    const name = letters(c.title);
    const doi = c.doi?.toLowerCase();
    const cited = (name !== own && name.length >= TITLE && text.includes(name)) || (!!doi && dois.some((d) => d.chars.startsWith(doi) && !goesOn(d.raw.slice(d.at[doi.length - 1]! + 1))));
    const tags = c.tags.filter((t) => to.tags.includes(t)).length;
    const project = c.projects.some((p) => to.projects.includes(p));
    // In more than half of many papers a word tells nothing apart.
    const shared = [...subject].filter((w) => all.has(w) && (candidates.length < 8 || seen.get(w)! <= candidates.length / 2)).sort((a, b) => seen.get(a)! - seen.get(b)! || (a < b ? -1 : 1));
    const words = shared.length >= 2 || shared.some((w) => title.has(w) && heads.has(w)) ? shared : [];
    const why: RelatedWhy[] = [...(c.linked ? ['linked' as const] : []), ...(cited ? ['cited' as const] : []), ...(tags ? ['tag' as const] : []), ...(project ? ['project' as const] : []), ...(words.length ? ['words' as const] : [])];
    if (!why.length) continue;
    found.push({
      c, why, words: words.slice(0, RELATED.words).map((w) => asWritten(`${to.title}\n${to.abstract}`, w)),
      score: (c.linked ? 16 : 0) + (cited ? 8 : 0) + tags * 2 + (project ? 1 : 0) + Math.min(8, words.reduce((n, w) => n + weight(w) * (title.has(w) ? 2 : 1), 0) / 2) + (c.items.length ? 1 : 0),
    });
  }
  return found.sort((a, b) => b.score - a.score || (a.c.workId < b.c.workId ? -1 : 1)).slice(0, RELATED.papers).map(({ c, why, words }) => {
    const items = c.items.map((i, at) => ({ i, at, n: wordsIn(said(i), subject).size })).sort((a, b) => b.n - a.n || a.at - b.at).slice(0, RELATED.items);
    return {
      workId: c.workId, title: c.title, year: c.year, why, words, known: c.known, ...(c.termAbout ? { termAbout: c.termAbout } : {}), more: c.items.length - items.length,
      items: items.map(({ i }) => ({ ...i, text: cut(i.text, RELATED.chars), ...(i.quote !== undefined ? { quote: cut(i.quote, RELATED.chars) } : {}) })),
    };
  });
}

/** The same as text for a model, whole papers only and as far as there is room; `used` names those that are in it, `about` also what else their notes are about. */
export function contextText(papers: readonly RelatedPaper[], room: number): { text: string; used: Id[]; about: Id[] } {
  const used: Id[] = [];
  const about: Id[] = [];
  const parts: string[] = [];
  for (const p of papers) {
    if (!p.items.length && !p.known.length) continue;
    const t = [
      `About “${p.title}”${p.year ? ` (${p.year})` : ''}:`,
      ...p.items.map((i) => `- ${i.text}${i.quote && i.quote !== i.text ? ` [marked there: “${i.quote}”]` : ''}`),
      ...(p.known.length ? [`- Known terms: ${p.known.join(', ')}`] : []),
    ].join('\n');
    if (t.length + 1 > room) continue;
    room -= t.length + 1;
    used.push(p.workId);
    about.push(p.workId, ...p.items.flatMap((i) => i.about ?? []), ...p.known.flatMap((k) => p.termAbout?.[k] ?? []));
    parts.push(t);
  }
  return { text: parts.join('\n'), used, about: [...new Set(about)] };
}
