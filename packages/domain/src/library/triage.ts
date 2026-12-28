// Many papers at a time (READ-TRI-01, READ-TRI-03, READ-PRIN-06): each is compared with what the reader has read and works on, by plain
// rules on this computer, without a model. Every place in the order has its reason, and what the order would hide is named.
import { normTitle } from '../biblio/zoteroPlan';
import { drawn } from '../discovery/rank';
import type { Author, Id } from '../types';
import { asWritten, wordsOf } from './related';

/** How the reader knows a paper: by its reading status, or only because they kept a nugget of it. */
export type KnownAs = 'read' | 'reading' | 'skimmed' | 'reference' | 'kept';

/** Something the reader has read, a project of theirs, or a problem they keep open. */
export interface Interest {
  kind: 'read' | 'project' | 'problem';
  /** Of a paper; where it is not said, it was read. */
  as?: KnownAs;
  id: Id;
  title: string;
  /** An abstract, a description, and what the reader kept of it. */
  text: string;
  topics: readonly string[];
  authors: readonly Author[];
}
export interface TriagePaper {
  id: Id;
  title: string;
  abstract: string;
  topics: readonly string[];
  authors: readonly Author[];
  citations: number | null;
  /** Papers the reader has read that it cites, or that cite it. */
  links: readonly { to: Id; how: 'cites' | 'cited'; /** Found by details that nobody confirmed. */ unchecked?: boolean }[];
  /** The same paper among what the reader has read, where it has another name there: no reason for itself. */
  same?: Id;
}
export interface Fit {
  id: Id;
  /** From 0 to 1; 0 where nothing is in common. */
  score: number;
  /** Never empty: also that there is nothing in common is said. */
  reasons: string[];
}

export const NOTHING = 'nothing in common with what you have read or work on';
const KNOWN: Record<KnownAs, string> = { read: 'which you read', reading: 'which you are reading', skimmed: 'which you skimmed', reference: 'which you saved for reference', kept: 'of which you kept a nugget' };
const said = (x: Interest): string => (x.kind === 'project' ? `your project “${x.title}”` : x.kind === 'problem' ? `your open problem “${x.title}”` : `“${x.title}”, ${KNOWN[x.as ?? 'read']}`);
const quoted = (xs: readonly string[]) => xs.map((x) => `“${x}”`).join(', ');
const some = (xs: readonly string[]) => (xs.length < 2 ? xs.join('') : xs.length === 2 ? `${xs[0]} and ${xs[1]}` : `${xs[0]} and ${xs.length - 1} more`);
/** A name as it is compared: the family name and the first letter of the given one. Two people can share it. */
export const person = (a: Author): string | null => { const [f, g] = [normTitle(a.family), normTitle(a.given)]; return f && g ? `${f}|${g[0]}` : null; };

/** What a reader has read and works on, made once for many papers. */
export class Interests {
  private readonly byId = new Map<Id, Interest>();
  private readonly words = new Map<string, number[]>();
  private readonly heads: Set<string>[] = [];
  private readonly topics = new Map<string, Interest[]>();
  private readonly people = new Map<string, Interest[]>();

  private readonly sum: Float64Array;
  /** How many words are shared with each; nought again after every paper. */
  private readonly shared: Uint32Array;
  private readonly headed: Uint8Array;
  private readonly touched: number[] = [];

  constructor(readonly all: readonly Interest[]) {
    [this.sum, this.shared, this.headed] = [new Float64Array(all.length), new Uint32Array(all.length), new Uint8Array(all.length)];
    all.forEach((x, i) => {
      this.byId.set(x.id, x);
      const head = wordsOf(x.title);
      this.heads.push(head);
      for (const w of new Set([...head, ...wordsOf(x.text)])) { const l = this.words.get(w); if (l) l.push(i); else this.words.set(w, [i]); }
      for (const t of x.topics) { const k = normTitle(t); if (k) { const l = this.topics.get(k); if (l) l.push(x); else this.topics.set(k, [x]); } }
      for (const a of x.authors) { const k = person(a); if (k) { const l = this.people.get(k); if (l) l.push(x); else this.people.set(k, [x]); } }
    });
  }

  fit(p: TriagePaper): Fit {
    const reasons: string[] = [];
    const self = p.same ?? p.id;
    let score = 0;
    const linked = (how: 'cites' | 'cited') => [...new Map(p.links.filter((l) => l.how === how && l.to !== self).map((l) => [l.to, l])).values()].flatMap((l) => { const of = this.byId.get(l.to); return of ? [{ of, unchecked: l.unchecked }] : []; });
    const why = (how: string, xs: { of: Interest; unchecked: boolean | undefined }[]) => {
      const as = new Set(xs.map((x) => KNOWN[x.of.as ?? 'read']));
      const doubt = xs.filter((x) => x.unchecked).length;
      return `${how} ${some(xs.map((x) => `“${x.of.title}”`))}, ${as.size === 1 ? [...as][0]! : 'which you read, saved or kept something of'}${doubt ? (doubt === xs.length ? ' (by details nobody has confirmed)' : ' (some by details nobody has confirmed)') : ''}`;
    };
    const [cites, cited] = [linked('cites'), linked('cited')];
    const links = new Set([...cites, ...cited].map((x) => x.of)).size;
    if (cites.length) reasons.push(why('cites', cites));
    if (cited.length) reasons.push(why('cited by', cited));
    score += 0.45 * [0, 0.6, 0.8, 1][Math.min(3, links)]!;

    const near = this.nearest(p, self);
    if (near) {
      score += 0.35 * near.strength;
      reasons.push(`shares ${quoted(near.words.slice(0, 3).map((w) => asWritten(`${p.title}\n${p.abstract}`, w)))} with ${said(near.of)}`);
    }
    for (const t of p.topics) {
      const of = this.topics.get(normTitle(t))?.find((x) => x.id !== self);
      if (!of) continue;
      score += 0.1;
      reasons.push(`about “${t}”, as ${said(of)}`);
      break;
    }
    for (const a of p.authors) {
      const k = person(a);
      const of = k && this.people.get(k)?.find((x) => x.id !== self);
      if (!of) continue;
      score += 0.1;
      reasons.push(`by ${a.given} ${a.family}, a name that is also on “${of.title}”`);
      break;
    }
    return { id: p.id, score: Math.round(score * 100) / 100, reasons: reasons.length ? reasons : [NOTHING] };
  }

  /** The one it has the most telling words in common with. A word that half of them have tells nothing apart. */
  private nearest(p: TriagePaper, self: Id): { of: Interest; words: string[]; strength: number } | null {
    const n = this.all.length;
    const title = wordsOf(p.title);
    const own = [...new Set([...title, ...wordsOf(p.abstract)])].flatMap((w) => { const at = this.words.get(w); return at && (n < 8 || at.length <= n / 2) ? [{ w, at, weight: Math.log(1 + n / at.length) / Math.log(1 + n) }] : []; });
    // One sum for each interest, in fields that are used again: many papers are compared with many (review M41-03).
    const { sum, shared, headed, touched } = this;
    touched.length = 0;
    for (const { w, at, weight } of own) {
      const inTitle = title.has(w);
      for (const i of at) {
        if (shared[i] === 0) { touched.push(i); sum[i] = 0; headed[i] = 0; }
        sum[i]! += weight;
        shared[i]!++;
        if (inTitle && headed[i] === 0 && this.heads[i]!.has(w)) headed[i] = 1;
      }
    }
    let best: { i: number; s: number } | null = null;
    for (const i of touched) {
      const s = sum[i]!;
      if ((!best || s > best.s || (s === best.s && i < best.i)) && this.all[i]!.id !== self && (shared[i]! >= 2 || headed[i] === 1)) best = { i, s };
      shared[i] = 0;
    }
    if (!best) return null;
    const words = own.filter((o) => o.at.includes(best.i)).sort((a, b) => b.weight - a.weight || (a.w < b.w ? -1 : 1)).map((o) => o.w);
    return { of: this.all[best.i]!, words, strength: Math.min(1, best.s / 4) };
  }
}

/**
 * Papers in order, the nearest first. `far`: the most cited of those below the cut that have nothing in common with the reader's
 * interests; `below`: some of the others, drawn at random.
 */
export function triage(papers: readonly TriagePaper[], interests: Pick<Interests, 'fit'>, o: Cut): Order {
  const work = inOrder(papers, interests, o);
  for (;;) { const r = work.next(); if (r.done) return r.value; }
}
interface Cut { cut: number; far: number; below: number; random: () => number }
interface Order { ranked: Fit[]; far: Id[]; below: Id[] }
/** The same a few papers at a time, so that something else can go on between them. */
export function* inOrder(papers: readonly TriagePaper[], interests: Pick<Interests, 'fit'>, o: Cut): Generator<undefined, Order> {
  const cited = new Map(papers.map((p) => [p.id, p.citations ?? 0]));
  const ranked: Fit[] = [];
  for (const p of papers) {
    ranked.push(interests.fit(p));
    if (ranked.length % 16 === 0) yield;
  }
  ranked.sort((a, b) => b.score - a.score || cited.get(b.id)! - cited.get(a.id)! || (a.id < b.id ? -1 : 1));
  const low = ranked.slice(o.cut);
  const far = low.filter((f) => f.score === 0 && cited.get(f.id)! > 0).sort((a, b) => cited.get(b.id)! - cited.get(a.id)!).slice(0, o.far).map((f) => f.id);
  return { ranked, far, below: drawn(low.map((f) => f.id).filter((id) => !far.includes(id)), o.below, o.random) };
}
