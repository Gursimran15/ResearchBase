import type { PageTextMap } from '../pdftext';
import type { Id, Work } from '../types';

/**
 * Citations from a paper's own reference list (REQ-GRF-01, REQ-GRF-02): the papers of the library are looked for in it,
 * without any network. What is found is a citation; what is not found says nothing, since a list can be unreadable.
 */
export interface ReferenceList {
  text: string;
  /** Where each page's part begins in `text`. */
  pages: { page: number; at: number }[];
}

const HEADING = /^(?:(?:\d{1,2}|[IVX]{1,5})\.?\s+)?(?:references(?: and notes| cited)?|bibliography|literature cited|works cited)\s*:?$/i;
const AFTER = /^(?:(?:[A-Z]|\d{1,2})\.?\s+)?(?:appendi(?:x|ces)\b.{0,80}|supplementary (?:material|information)s?)$/i;

/** The end of the last heading of a reference list. */
function listStart(map: PageTextMap): { page: number; at: number } | null {
  let from: { page: number; at: number } | null = null;
  for (const p of map.pages) for (const l of linesOf(p.text)) if (HEADING.test(l.text)) from = { page: p.page, at: l.end };
  return from;
}

/** The text of the first pages as far as it is the paper's own: an identifier in its references is another paper's. */
export function ownBeginning(map: PageTextMap, pages: number): string {
  const from = listStart(map);
  return map.pages.slice(0, pages).filter((p) => !from || p.page <= from.page).map((p) => (p.page === from?.page ? p.text.slice(0, from.at) : p.text)).join('\n');
}

/** What is longer is no list: the only heading stood in an early chapter, or the file is made to hold the program. */
export const LONGEST_LIST = 400_000;

/** The reference list of a paper, or null where none is recognised: that is unknown, and not "no references". */
export function referenceList(map: PageTextMap): ReferenceList | null {
  const from = listStart(map);
  if (!from) return null;
  let text = '';
  const pages: ReferenceList['pages'] = [];
  for (const p of map.pages) {
    if (p.page < from.page) continue;
    const begin = p.page === from.page ? from.at : 0;
    const end = linesOf(p.text).find((l) => l.start >= begin && AFTER.test(l.text));
    pages.push({ page: p.page, at: text.length });
    text += `${p.text.slice(begin, end?.start)}\n`;
    if (text.length > LONGEST_LIST) return null;
    if (end) break;
  }
  return text.trim() ? { text, pages } : null;
}

function linesOf(text: string): { text: string; start: number; end: number }[] {
  let at = 0;
  return text.split('\n').map((l) => { const start = at; at += l.length + 1; return { text: l.trim(), start, end: start + l.length }; });
}

export type CitableWork = Pick<Work, 'id' | 'title' | 'authors' | 'year' | 'doi' | 'arxiv'>;
export interface Citation {
  to: Id;
  by: 'doi' | 'arxiv' | 'title';
  page: number;
}

/**
 * Letters and digits alone: a title is the same over a line break, a hyphen at its end, a ligature or other spacing.
 * `at` leads back to the text.
 */
function compact(s: string): { text: string; at: number[] } {
  let text = '';
  const at: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    const code = s.charCodeAt(i);
    // Most characters are plain: the way through Unicode is only for the others.
    const folded = code < 128 ? (/[a-z0-9]/i.test(c) ? c.toLowerCase() : '') : c.normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
    for (const f of folded) { text += f; for (let k = 0; k < f.length; k++) at.push(i); }
  }
  return { text, at };
}

/** A title is looked up by its beginning. */
const KEY = 14;
/** Shorter ones are words that stand in many references. */
const LEAST_WORDS = 4;
/** How far from the title its authors and its year stand in one entry, at most. */
const NEAR = 300;

const doiOf = (s: string | undefined) => s?.trim().toLowerCase().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)/, '') || null;
const arxivOf = (s: string | undefined) => s?.trim().toLowerCase().replace(/^(?:https?:\/\/arxiv\.org\/(?:abs|pdf)\/|arxiv:)/, '').replace(/v\d+$/, '') || null;

/** Up to this many papers are looked for one by one, which is quicker than a look at every place of a list. */
const FEW = 60;

/** The papers of a library, to be looked for in many lists. */
export class CitableIndex {
  private readonly works = new Map<Id, CitableWork>();
  private readonly titles = new Map<string, { work: CitableWork; title: string }[]>();
  private readonly dois = new Map<string, CitableWork[]>();
  private readonly arxivs = new Map<string, CitableWork[]>();
  /** The beginnings of what is looked for, as a folded list would hold them. */
  private readonly begins = new Set<string>();
  private lengths: readonly number[] = [];

  /** A list as letters and digits alone, to be kept and asked with `perhapsIn`. */
  static folded(list: ReferenceList): string {
    return compact(list.text).text;
  }

  /** False only where none of the papers can stand in the list: a quick question before the list itself is read. */
  perhapsIn(folded: string): boolean {
    if (this.begins.size <= FEW) return [...this.begins].some((b) => folded.includes(b));
    for (const n of this.lengths) for (let i = 0; i + n <= folded.length; i++) if (this.begins.has(folded.slice(i, i + n))) return true;
    return false;
  }

  constructor(works: Iterable<CitableWork>) {
    this.now(works);
  }

  /** Takes over what is different in the papers; what was found under an older title or identifier counts no more. */
  now(works: Iterable<CitableWork>): this {
    const add = <T>(m: Map<string, T[]>, k: string, v: T) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
    const gone = new Set(this.works.keys());
    for (const w of works) {
      gone.delete(w.id);
      if (this.works.get(w.id) === w) continue;
      this.works.set(w.id, w);
      const doi = doiOf(w.doi);
      const arxiv = arxivOf(w.arxiv);
      for (const id of [doi, arxiv]) if (id) this.begins.add(compact(id).text.slice(0, KEY));
      if (doi) add(this.dois, doi, w);
      if (arxiv) add(this.arxivs, arxiv, w);
      const title = compact(w.title).text;
      if (title.length >= KEY && w.title.trim().split(/\s+/).length >= LEAST_WORDS) {
        this.begins.add(title.slice(0, KEY));
        add(this.titles, title.slice(0, KEY), { work: w, title });
      }
    }
    for (const id of gone) this.works.delete(id);
    this.lengths = [...new Set([...this.begins].map((b) => b.length))];
    return this;
  }

  /** Which of them a list names: by identifier, or by the whole title beside its first author or its year. */
  citedIn(list: ReferenceList, self: Id | null): Citation[] {
    const out = new Map<Id, Citation>();
    const found = (w: CitableWork, by: Citation['by'], at: number) => { if (this.works.get(w.id) === w && w.id !== self && !out.has(w.id)) out.set(w.id, { to: w.id, by, page: pageAt(list, at) }); };
    for (const m of list.text.matchAll(/\b10\.\d{4,9}\/(?:[^\s"<>]|(?<=[-/.])\n)+/g)) {
      for (const doi of asDoi(m[0], list.text.slice(m.index + m[0].length, m.index + m[0].length + 4))) {
        const some = this.dois.get(doi);
        if (some) { for (const w of some) found(w, 'doi', m.index); break; }
      }
    }
    for (const m of list.text.matchAll(/\b(?:arxiv\s*:\s*|arxiv\.org\/(?:abs|pdf)\/|abs\/)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?!\d)/gi)) for (const w of this.arxivs.get(m[1]!.toLowerCase()) ?? []) found(w, 'arxiv', m.index);
    if (this.titles.size) {
      const c = compact(list.text);
      for (let i = 0; i + KEY <= c.text.length; i++) {
        const some = this.titles.get(c.text.slice(i, i + KEY));
        if (!some) continue;
        for (const { work, title } of some) {
          if (out.has(work.id) || !c.text.startsWith(title, i)) continue;
          const [start, end] = [c.at[i]!, c.at[i + title.length - 1]! + 1];
          if (alone(list.text, start, end, work.title) && confirmed(list.text, start, end, work)) found(work, 'title', start);
        }
      }
    }
    return [...out.values()];
  }
}

const BARE = (s: string) => s.toLowerCase().replace(/[.,;:)\]}'”’]+$/, '');

/**
 * What an identifier in a list can be: all of it, or what stands before a mark that ends it. It is not cut anywhere else:
 * “10.1145/3292500.3330701” is a paper in the proceedings “10.1145/3292500”, and not these.
 */
function asDoi(found: string, after: string): string[] {
  const lines = found.split('\n');
  const out = [BARE(lines.join(''))];
  for (let n = lines.length - 1; n > 0; n--) {
    // A long one is broken over lines at a mark of its own. Where the next line begins another entry, it was not broken.
    const next = lines.slice(n).join('') + after;
    if (/^(?:[[(“"]|\p{Lu}|\d{1,3}[.)]\s)/u.test(next)) out.push(BARE(lines.slice(0, n).join('')));
  }
  const whole = lines.join('');
  const mark = whole.search(/[,;\]}”]/);
  if (mark > 0) out.push(BARE(whole.slice(0, mark)));
  return out;
}

/** What may stand before a title: the end of its authors or a year, an opening quotation mark, the number of the entry. */
const BEFORE = /(?:^|[.;]|\d[a-z]?\)|\beds?\.?\)|\]|(?:[.)\]]|(?<!\p{L})\p{Lu}{1,2}|\bal|\b\d{4}[a-z]?)\s*[,:]|\b(?:19|20)\d\d[a-z]?)\s*$/u;
const QUOTED = /[,)]\s*$/;

/**
 * Whether a title stands alone: “Cross-Attention is all you need”, “Comment on ‘Attention is all you need’” and “Attention
 * is all you need: a survey” are other papers. Where this cannot be told it is not found, which says nothing.
 */
function alone(text: string, start: number, end: number, title: string): boolean {
  const before = text.slice(Math.max(0, start - 80), start);
  const opening = /[“"„«‘'`]+\s*$/.exec(before);
  const ahead = opening ? before.slice(0, opening.index) : before;
  if (!BEFORE.test(ahead) && !(opening && QUOTED.test(ahead))) return false;
  const after = text.slice(end, end + 40);
  // A question mark ends it only where the title is a question.
  const mark = /^\s*(?:([?!])|[.,;"”’'\]]|\((?=\s*(?:\d|in\b|eds?\b|vol))|\[|$)/i.exec(after);
  return !!mark && (!mark[1] || title.trimEnd().endsWith(mark[1])) && !/^['’]s\b/.test(after) && !/^\s*,\s+(?:and|or|but|with|for|from|by|when|why|how|revisited)\b/.test(after);
}

/** Where one entry of a list ends and the next begins: at its number, or at a line that begins anew after a full stop. */
const ENTRY = /\n\s*(?=\[[^\]\n]{1,12}\]|\d{1,3}\.\s)|(?<=[.\d)/])\n(?=\s*\p{Lu})/gu;

/** A title of so many words is hardly another paper's. */
const SPEAKS_FOR_ITSELF = 6;

/** The first author before it or its year, in the same entry. A paper of which neither is known counts by a long title alone (U-22). */
function confirmed(text: string, start: number, end: number, w: CitableWork): boolean {
  const before = text.slice(Math.max(0, start - NEAR), start).split(ENTRY).at(-1)!;
  const after = text.slice(end, end + NEAR).split(ENTRY)[0]!;
  if (w.year && new RegExp(`(?<!\\d)${w.year}(?!\\d)`).test(`${before}\n${after}`)) return true;
  if (!w.year && !w.authors.length) return w.title.trim().split(/\s+/).length >= SPEAKS_FOR_ITSELF;
  const family = words(w.authors[0]?.family ?? '');
  return family.length > 3 && words(before.replace(/-\n/g, '')).includes(family);
}

/** The words of a text with one space around each, for looking up whole ones. */
const words = (s: string) => ` ${s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `;

function pageAt(list: ReferenceList, at: number): number {
  let page = list.pages[0]!.page;
  for (const p of list.pages) if (p.at <= at) page = p.page;
  return page;
}
